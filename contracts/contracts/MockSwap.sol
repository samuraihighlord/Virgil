// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import "@openzeppelin/contracts/access/Ownable.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

interface IPriceAdapter {
    function getPrice() external view returns (uint256 price, uint256 updatedAt, bool demo);
}

/// @title MockSwap — labelled mock HBAR→USDC swap for Drop Deep (SPEC §2)
/// @notice Testnet SaucerSwap pools don't track the real HBAR price, so Drop Deep swaps here:
///         HBAR is bought at the protocol (oracle adapter) price minus a fixed fee.
///         The fee makes the §7 slippage guard meaningful. NOT a real market.
/// @dev    Units: HBAR in tinybars (8 decimals — msg.value on Hedera), price 18 decimals,
///         USDC 6 decimals. usdcOut = tinybars × price / 10^20, then minus fee.
contract MockSwap is Ownable, ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint256 public constant BPS = 10_000;
    uint256 public constant MAX_FEE_BPS = 500; // fee can't exceed 5%

    IERC20 public immutable usdc;
    IPriceAdapter public immutable oracle;
    uint256 public feeBps; // e.g. 30 = 0.30%

    event Swapped(address indexed caller, uint256 hbarIn, uint256 usdcOut, uint256 price);
    event FeeChanged(uint256 feeBps);

    error ZeroAmount();
    error ZeroPrice();
    error Slippage(uint256 out, uint256 minOut);
    error FeeTooHigh();
    error ZeroAddress();
    error TransferFailed();

    constructor(address usdc_, address oracle_, uint256 feeBps_) Ownable(msg.sender) {
        if (usdc_ == address(0) || oracle_ == address(0)) revert ZeroAddress();
        if (feeBps_ > MAX_FEE_BPS) revert FeeTooHigh();
        usdc = IERC20(usdc_);
        oracle = IPriceAdapter(oracle_);
        feeBps = feeBps_;
    }

    /// @notice How much USDC `hbarTinybars` would buy right now (Virgil "quotes first", SPEC §7).
    function quote(uint256 hbarTinybars) public view returns (uint256 usdcOut) {
        (uint256 price, , ) = oracle.getPrice();
        if (price == 0) revert ZeroPrice();
        uint256 gross = (hbarTinybars * price) / 1e20; // tinybar(8) × price(18) → USDC(6)
        usdcOut = (gross * (BPS - feeBps)) / BPS;
    }

    /// @notice Sell the attached HBAR for USDC, sent to the caller.
    /// @param minUsdcOut reverts if the output would be lower (slippage guard)
    function swapHbarForUsdc(uint256 minUsdcOut) external payable nonReentrant returns (uint256 usdcOut) {
        if (msg.value == 0) revert ZeroAmount();
        usdcOut = quote(msg.value);
        if (usdcOut < minUsdcOut) revert Slippage(usdcOut, minUsdcOut);
        usdc.safeTransfer(msg.sender, usdcOut); // reverts if the swap has too little USDC
        (uint256 price, , ) = oracle.getPrice();
        emit Swapped(msg.sender, msg.value, usdcOut, price);
    }

    // ── Owner admin ──────────────────────────────────────────────────────
    function setFee(uint256 feeBps_) external onlyOwner {
        if (feeBps_ > MAX_FEE_BPS) revert FeeTooHigh();
        feeBps = feeBps_;
        emit FeeChanged(feeBps_);
    }

    /// @notice Owner recovers HBAR collected from swaps (testnet housekeeping).
    function withdrawHbar(address payable to, uint256 tinybars) external onlyOwner {
        (bool ok, ) = to.call{value: tinybars}("");
        if (!ok) revert TransferFailed();
    }
}
