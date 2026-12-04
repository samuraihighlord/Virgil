// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

interface IOracleAdapter {
    function getPrice() external view returns (uint256 price, uint256 updatedAt, bool demo);
    function isDemoMode() external view returns (bool);
}

interface IMockSwap {
    function swapHbarForUsdc(uint256 minUsdcOut) external payable returns (uint256 usdcOut);
    function quote(uint256 hbarTinybars) external view returns (uint256 usdcOut);
}

/// @title LendingPool — Virgil's TEST lending pool (SPEC §2)
/// @notice Deposit HBAR as collateral, borrow (mock) USDC. Aave-style functions so Virgil's
///         adapter can later point at Bonzo. Testnet only, no interest, worthless tokens.
///
///         DELIBERATELY NAIVE (documented, not a bug):
///         - Trusts whatever price the oracle adapter returns, however old. Only Virgil
///           checks freshness — that's the problem Virgil exists to solve.
///         - Exception: a ZERO price blocks liquidation, so a broken feed can't wipe a loan.
///
/// @dev Units (Hedera): HBAR in TINYBARS (8 decimals) — msg.value inside the Hedera EVM is
///      in tinybars, even though JSON-RPC clients send weibars (×10^10). Price: 18 decimals.
///      USDC: 6 decimals. Health factor ("Backline Score"): 18 decimals (1e18 = 1.0).
contract LendingPool is ReentrancyGuard {
    using SafeERC20 for IERC20;

    // ── Parameters (SPEC §2) ─────────────────────────────────────────────
    uint256 public constant BPS = 10_000;
    uint256 public constant LTV_BPS = 7_500;                // max borrow 75% of collateral value
    uint256 public constant LIQUIDATION_THRESHOLD_BPS = 8_000; // score uses 80%
    uint256 public constant LIQUIDATION_BONUS_BPS = 500;     // liquidator gets +5%
    uint256 public constant ONE = 1e18;                      // score 1.0

    // ── Wiring ───────────────────────────────────────────────────────────
    IERC20 public immutable usdc;
    IOracleAdapter public immutable oracle;
    IMockSwap public immutable swap;

    // ── Loans ────────────────────────────────────────────────────────────
    mapping(address => uint256) public collateral; // tinybars
    mapping(address => uint256) public debt;       // USDC, 6 decimals
    mapping(address => address) public guardianOf; // borrower → approved guardian (Virgil)
    /// @notice The Bench: each borrower's prepaid rescue buffer (tinybars). NOT collateral — it
    ///         doesn't count in the score. Only the borrower can withdraw it; only their guardian
    ///         can move it into their collateral (SPEC §2, §7).
    mapping(address => uint256) public bench;

    /// @notice Consent v2 (SPEC §18.3): what the borrower allows their guardian to SELL (Drop Deep).
    ///         Signed by the borrower's own transaction. The Bench needs no extra consent.
    struct Consent {
        uint256 maxTinybarsPerCall; // Drop Deep size cap per call (0 = no selling at all)
        uint64 expiry;              // unix seconds; Drop Deep refused from then on
        bytes32 fingerprint;        // the guardian's decision-code fingerprint the borrower approved
    }
    mapping(address => Consent) public consentOf;     // borrower → consent
    /// @notice A paused guardian can do nothing for anyone (a deliberate human stop, SPEC §18.3).
    mapping(address => bool) public guardianPaused;   // guardian → paused
    /// @notice The Captain: pauses/unpauses guardians. The deployer (owner-controlled for now, §18.2).
    address public immutable captain;

    // ── Events (Virgil and the dashboard read these) ──────────────────────
    event Deposited(address indexed user, address indexed from, uint256 tinybars);
    event Withdrawn(address indexed user, uint256 tinybars);
    event Borrowed(address indexed user, uint256 usdcAmount);
    event Repaid(address indexed user, address indexed from, uint256 usdcAmount);
    event GuardianSet(address indexed user, address indexed guardian);
    event ConsentSet(address indexed user, address indexed guardian, uint256 maxTinybarsPerCall, uint64 expiry, bytes32 fingerprint);
    event GuardianPaused(address indexed guardian, bool paused, address indexed by);
    event BenchDeposited(address indexed user, uint256 tinybars);
    event BenchWithdrawn(address indexed user, uint256 tinybars);
    event BenchUsed(address indexed user, address indexed guardian, uint256 tinybars);
    event Deleveraged(address indexed user, address indexed guardian, uint256 tinybarsSold, uint256 usdcRepaid, uint256 usdcRefunded);
    event Liquidated(address indexed user, address indexed liquidator, uint256 debtRepaid, uint256 tinybarsSeized);

    // ── Errors ───────────────────────────────────────────────────────────
    error ZeroAmount();
    error InsufficientBench();
    error ZeroAddress();
    error ZeroPrice();
    error ExceedsBorrowLimit();
    error InsufficientCollateral();
    error NotGuardian();
    error DemoModeActive();
    error Slippage(uint256 repaid, uint256 minRepaid);
    error ScoreWouldDrop(uint256 before, uint256 afterScore);
    error NotLiquidatable(uint256 score);
    error TransferFailed();
    error NotCaptain();
    error GuardianIsPaused();
    error ConsentExpired(uint64 expiry);
    error ExceedsConsentCap(uint256 tinybars, uint256 cap);
    error FingerprintMismatch(bytes32 declared, bytes32 consented);
    error BadExpiry();

    constructor(address usdc_, address oracle_, address swap_) {
        if (usdc_ == address(0) || oracle_ == address(0) || swap_ == address(0)) revert ZeroAddress();
        usdc = IERC20(usdc_);
        oracle = IOracleAdapter(oracle_);
        swap = IMockSwap(swap_);
        captain = msg.sender;
    }

    // ═════════════════════════════════════════════════════════════════════
    // Borrower functions
    // ═════════════════════════════════════════════════════════════════════

    /// @notice Add HBAR collateral to your own loan.
    function deposit() external payable nonReentrant {
        _deposit(msg.sender);
    }

    /// @notice Add HBAR collateral to SOMEONE ELSE's loan (Aave "onBehalfOf").
    ///         It can only help the user, so anyone may call it. This is The Bench:
    ///         Virgil's reserve wallet tops up the loan (SPEC §7).
    function depositFor(address user) external payable nonReentrant {
        if (user == address(0)) revert ZeroAddress();
        _deposit(user);
    }

    /// @notice Borrow USDC. Debt must stay ≤ 75% of collateral value.
    function borrow(uint256 usdcAmount) external nonReentrant {
        if (usdcAmount == 0) revert ZeroAmount();
        uint256 price = _price();
        uint256 newDebt = debt[msg.sender] + usdcAmount;
        if (_debtUsd(newDebt) > (_valueUsd(collateral[msg.sender], price) * LTV_BPS) / BPS) {
            revert ExceedsBorrowLimit();
        }
        debt[msg.sender] = newDebt;
        usdc.safeTransfer(msg.sender, usdcAmount);
        emit Borrowed(msg.sender, usdcAmount);
    }

    /// @notice Repay USDC (capped at your debt). Needs a USDC approval first.
    function repay(uint256 usdcAmount) external nonReentrant {
        uint256 amount = usdcAmount > debt[msg.sender] ? debt[msg.sender] : usdcAmount;
        if (amount == 0) revert ZeroAmount();
        debt[msg.sender] -= amount;
        usdc.safeTransferFrom(msg.sender, address(this), amount);
        emit Repaid(msg.sender, msg.sender, amount);
    }

    /// @notice Withdraw HBAR. Any remaining debt must stay ≤ 75% of the remaining collateral value.
    function withdraw(uint256 tinybars) external nonReentrant {
        if (tinybars == 0) revert ZeroAmount();
        if (tinybars > collateral[msg.sender]) revert InsufficientCollateral();
        uint256 remaining = collateral[msg.sender] - tinybars;
        if (debt[msg.sender] > 0) {
            uint256 price = _price();
            if (_debtUsd(debt[msg.sender]) > (_valueUsd(remaining, price) * LTV_BPS) / BPS) {
                revert ExceedsBorrowLimit();
            }
        }
        collateral[msg.sender] = remaining;
        _sendHbar(payable(msg.sender), tinybars);
        emit Withdrawn(msg.sender, tinybars);
    }

    /// @notice Consent v2 (SPEC §18.3): approve a guardian (Virgil's agent) with limits on selling.
    ///         Bench rescues need only this approval; Drop Deep also needs an unexpired consent,
    ///         a size within `maxTinybarsPerCall`, and the guardian's matching `fingerprint`.
    function setGuardian(address guardian, uint256 maxTinybarsPerCall, uint64 expiry, bytes32 fingerprint) external {
        if (guardian == address(0)) revert ZeroAddress();
        if (expiry <= block.timestamp) revert BadExpiry();
        guardianOf[msg.sender] = guardian;
        consentOf[msg.sender] = Consent(maxTinybarsPerCall, expiry, fingerprint);
        emit GuardianSet(msg.sender, guardian);
        emit ConsentSet(msg.sender, guardian, maxTinybarsPerCall, expiry, fingerprint);
    }

    /// @notice Remove your guardian and its consent.
    function revokeGuardian() external {
        guardianOf[msg.sender] = address(0);
        delete consentOf[msg.sender];
        emit GuardianSet(msg.sender, address(0));
    }

    /// @notice Captain only: stop / restart a guardian for everyone (SPEC §18.3). Can only make it do LESS.
    function pauseGuardian(address guardian) external {
        if (msg.sender != captain) revert NotCaptain();
        guardianPaused[guardian] = true;
        emit GuardianPaused(guardian, true, msg.sender);
    }

    function unpauseGuardian(address guardian) external {
        if (msg.sender != captain) revert NotCaptain();
        guardianPaused[guardian] = false;
        emit GuardianPaused(guardian, false, msg.sender);
    }

    /// @notice Everything Virgil needs to know about its permission for `user`, in one read.
    function guardianStatus(address user) external view
        returns (address guardian, uint256 maxTinybarsPerCall, uint64 expiry, bytes32 fingerprint, bool paused)
    {
        guardian = guardianOf[user];
        Consent memory c = consentOf[user];
        return (guardian, c.maxTinybarsPerCall, c.expiry, c.fingerprint, guardian != address(0) && guardianPaused[guardian]);
    }

    // ═════════════════════════════════════════════════════════════════════
    // The Bench: borrower's prepaid rescue buffer (SPEC §2, §7)
    // ═════════════════════════════════════════════════════════════════════

    /// @notice Set HBAR aside in your Bench for Virgil's rescues. Not collateral until used.
    function benchDeposit() external payable nonReentrant {
        if (msg.value == 0) revert ZeroAmount();
        bench[msg.sender] += msg.value; // tinybars on Hedera
        emit BenchDeposited(msg.sender, msg.value);
    }

    /// @notice Take HBAR back out of your Bench, any time.
    function benchWithdraw(uint256 tinybars) external nonReentrant {
        if (tinybars == 0) revert ZeroAmount();
        if (tinybars > bench[msg.sender]) revert InsufficientBench();
        bench[msg.sender] -= tinybars;
        _sendHbar(payable(msg.sender), tinybars);
        emit BenchWithdrawn(msg.sender, tinybars);
    }

    /// @notice The Bench rescue: move `tinybars` from `user`'s Bench into `user`'s collateral.
    ///         Guardian only. The HBAR never leaves the pool. Allowed in every state (including
    ///         DEMO drills and a zero price): adding collateral sells nothing, so it can't be
    ///         exploited by a bad price, and it can only raise the score.
    function guardianBench(address user, uint256 tinybars) external nonReentrant {
        if (msg.sender != guardianOf[user] || msg.sender == address(0)) revert NotGuardian();
        if (guardianPaused[msg.sender]) revert GuardianIsPaused();
        if (tinybars == 0) revert ZeroAmount();
        if (tinybars > bench[user]) revert InsufficientBench();
        bench[user] -= tinybars;
        collateral[user] += tinybars;
        emit BenchUsed(user, msg.sender, tinybars);
    }

    // ═════════════════════════════════════════════════════════════════════
    // Guardian: Drop Deep (SPEC §2, §7)
    // ═════════════════════════════════════════════════════════════════════

    /// @notice Sell some of `user`'s HBAR via the mock swap and repay their debt, in ONE
    ///         transaction. The HBAR and USDC never reach the guardian. Needs consent v2.
    /// @param fingerprint the guardian's declared decision-code fingerprint (must match the consent)
    /// @param tinybarsToSell  collateral to sell
    /// @param minUsdcRepaid   slippage guard: revert if less debt would be repaid
    /// @dev Extra on-chain guards (belt and braces; Virgil also refuses these):
    ///      no forced sale during a DEMO drill or at price 0, and the score must not drop.
    function guardianDeleverage(address user, uint256 tinybarsToSell, uint256 minUsdcRepaid, bytes32 fingerprint)
        external
        nonReentrant
    {
        if (msg.sender != guardianOf[user] || msg.sender == address(0)) revert NotGuardian();
        // Consent v2 (SPEC §18.3): the borrower's limits on selling, enforced here, not by Virgil.
        if (guardianPaused[msg.sender]) revert GuardianIsPaused();
        Consent memory c = consentOf[user];
        if (block.timestamp >= c.expiry) revert ConsentExpired(c.expiry);
        if (tinybarsToSell > c.maxTinybarsPerCall) revert ExceedsConsentCap(tinybarsToSell, c.maxTinybarsPerCall);
        if (fingerprint != c.fingerprint) revert FingerprintMismatch(fingerprint, c.fingerprint);
        if (tinybarsToSell == 0) revert ZeroAmount();
        if (tinybarsToSell > collateral[user]) revert InsufficientCollateral();
        if (oracle.isDemoMode()) revert DemoModeActive();
        uint256 price = _price();
        if (price == 0) revert ZeroPrice();

        uint256 scoreBefore = _score(collateral[user], debt[user], price);

        // 1. Take the collateral out of the loan and sell it.
        collateral[user] -= tinybarsToSell;
        uint256 usdcOut = swap.swapHbarForUsdc{value: tinybarsToSell}(0);

        // 2. Repay as much debt as the proceeds cover; refund any excess USDC to the user.
        uint256 repaid = usdcOut > debt[user] ? debt[user] : usdcOut;
        if (repaid < minUsdcRepaid) revert Slippage(repaid, minUsdcRepaid);
        debt[user] -= repaid;
        uint256 refund = usdcOut - repaid;
        if (refund > 0) usdc.safeTransfer(user, refund);

        // 3. The rescue must never make the loan worse.
        uint256 scoreAfter = _score(collateral[user], debt[user], price);
        if (scoreAfter < scoreBefore) revert ScoreWouldDrop(scoreBefore, scoreAfter);

        emit Deleveraged(user, msg.sender, tinybarsToSell, repaid, refund);
    }

    // ═════════════════════════════════════════════════════════════════════
    // Liquidation ("goal conceded", SPEC §2)
    // ═════════════════════════════════════════════════════════════════════

    /// @notice If `user`'s score < 1.0, the caller repays ALL their debt and receives
    ///         collateral worth the debt + 5%. Blocked at price 0 (broken feed).
    function liquidate(address user) external nonReentrant {
        uint256 price = _price();
        if (price == 0) revert ZeroPrice(); // a broken price must not wipe a loan
        uint256 userDebt = debt[user];
        uint256 score = _score(collateral[user], userDebt, price);
        if (userDebt == 0 || score >= ONE) revert NotLiquidatable(score);

        // Collateral to seize = debt value × 1.05, converted to tinybars, capped at what exists.
        uint256 seizeUsd = (_debtUsd(userDebt) * (BPS + LIQUIDATION_BONUS_BPS)) / BPS;
        uint256 seize = (seizeUsd * 1e8) / price; // USD(18) → tinybars(8)
        if (seize > collateral[user]) seize = collateral[user];

        debt[user] = 0;
        collateral[user] -= seize;
        usdc.safeTransferFrom(msg.sender, address(this), userDebt);
        _sendHbar(payable(msg.sender), seize);
        emit Liquidated(user, msg.sender, userDebt, seize);
    }

    // ═════════════════════════════════════════════════════════════════════
    // Reads (Virgil calls getAccountData every check)
    // ═════════════════════════════════════════════════════════════════════

    /// @notice Everything Virgil needs about one loan, in one call.
    /// @return collateralTinybars  HBAR collateral (8 decimals)
    /// @return collateralUsd       its value at the pool's price (18 decimals)
    /// @return debtUsdc            debt (6 decimals)
    /// @return healthFactor        Backline Score (18 decimals; max uint if no debt)
    /// @return availableBorrowUsdc how much more can be borrowed (6 decimals)
    /// @return price               the price the pool used (18 decimals)
    /// @return priceUpdatedAt      that price's timestamp (unix seconds)
    /// @return demoMode            true if a DEMO drill is active on the oracle adapter
    function getAccountData(address user)
        external
        view
        returns (
            uint256 collateralTinybars,
            uint256 collateralUsd,
            uint256 debtUsdc,
            uint256 healthFactor,
            uint256 availableBorrowUsdc,
            uint256 price,
            uint256 priceUpdatedAt,
            bool demoMode
        )
    {
        (price, priceUpdatedAt, demoMode) = oracle.getPrice();
        collateralTinybars = collateral[user];
        debtUsdc = debt[user];
        collateralUsd = _valueUsd(collateralTinybars, price);
        healthFactor = _score(collateralTinybars, debtUsdc, price);
        uint256 maxDebtUsd = (collateralUsd * LTV_BPS) / BPS;
        uint256 debtUsd = _debtUsd(debtUsdc);
        availableBorrowUsdc = maxDebtUsd > debtUsd ? (maxDebtUsd - debtUsd) / 1e12 : 0;
    }

    /// @notice Backline Score for a user at the current pool price (18 decimals).
    function healthFactorOf(address user) external view returns (uint256) {
        return _score(collateral[user], debt[user], _price());
    }

    // ═════════════════════════════════════════════════════════════════════
    // Internal maths — integers only, never floats (SPEC §5)
    // ═════════════════════════════════════════════════════════════════════

    function _deposit(address user) internal {
        if (msg.value == 0) revert ZeroAmount();
        collateral[user] += msg.value; // tinybars on Hedera
        emit Deposited(user, msg.sender, msg.value);
    }

    /// @dev Pool price from the adapter. No freshness check (deliberately naive).
    function _price() internal view returns (uint256 price) {
        (price, , ) = oracle.getPrice();
    }

    /// @dev tinybars(8) × price(18) / 1e8 → USD with 18 decimals.
    function _valueUsd(uint256 tinybars, uint256 price) internal pure returns (uint256) {
        return (tinybars * price) / 1e8;
    }

    /// @dev USDC(6) → USD with 18 decimals.
    function _debtUsd(uint256 usdcAmount) internal pure returns (uint256) {
        return usdcAmount * 1e12;
    }

    /// @dev Score = collateral value × 80% / debt. No debt → max. Price 0 with debt → 0.
    function _score(uint256 tinybars, uint256 usdcDebt, uint256 price) internal pure returns (uint256) {
        if (usdcDebt == 0) return type(uint256).max;
        uint256 weighted = (_valueUsd(tinybars, price) * LIQUIDATION_THRESHOLD_BPS) / BPS;
        return (weighted * ONE) / _debtUsd(usdcDebt);
    }

    function _sendHbar(address payable to, uint256 tinybars) internal {
        (bool ok, ) = to.call{value: tinybars}("");
        if (!ok) revert TransferFailed();
    }
}
