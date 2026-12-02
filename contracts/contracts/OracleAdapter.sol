// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "@pythnetwork/pyth-sdk-solidity/IPyth.sol";
import "@pythnetwork/pyth-sdk-solidity/PythStructs.sol";

/// @title OracleAdapter — the price the test lending pool trusts (SPEC §3)
/// @notice Read-only wrapper around Pyth HBAR/USD.
///         NORMAL mode passes the real Pyth price through.
///         DEMO fault modes (owner only, clearly flagged) fake a wrong, zero or stale
///         price so Virgil's oracle checks can be demonstrated safely.
/// @dev    Never reverts on bad prices: it reports them (zero, old timestamp) so the
///         pool and Virgil can decide what to do (SPEC §2 naive pool, §16 fail closed).
///         It only reverts if Pyth itself reverts (e.g. feed never updated on-chain).
contract OracleAdapter {
    // ── Types ────────────────────────────────────────────────────────────
    /// @notice NORMAL = real price. Every other mode is a labelled DEMO fault.
    enum Mode {
        NORMAL,      // real Pyth price
        WRONG_PRICE, // real price shifted by `param` basis points (−500 = −5%)
        ZERO,        // price reported as 0
        STALE        // real price, timestamp aged by `param` seconds
    }

    // ── Constants ────────────────────────────────────────────────────────
    uint256 public constant BPS = 10_000;  // 100% in basis points
    int256 public constant MAX_SHIFT_BPS = 9_000; // a fake shift can't exceed ±90%
    uint8 public constant DECIMALS = 18;   // all prices returned with 18 decimals

    // ── Immutable config (set once at deploy) ─────────────────────────────
    IPyth public immutable pyth;   // Pyth contract on Hedera testnet
    bytes32 public immutable priceId; // HBAR/USD feed ID
    address public immutable owner;   // operator account — never Virgil's agent account

    // ── DEMO state ───────────────────────────────────────────────────────
    Mode public mode;   // current mode (starts NORMAL)
    int256 public param; // WRONG_PRICE: shift in bps; STALE: seconds; else 0

    // ── Events / errors ──────────────────────────────────────────────────
    /// @notice Public on-chain record of every drill switch (SPEC §3).
    event ModeChanged(Mode indexed mode, int256 param, address indexed by);

    error NotOwner();
    error InvalidParam();
    error ZeroAddress();
    error UnsupportedExponent(int32 expo);

    // ── Setup ────────────────────────────────────────────────────────────
    constructor(address pyth_, bytes32 priceId_) {
        if (pyth_ == address(0)) revert ZeroAddress();
        pyth = IPyth(pyth_);
        priceId = priceId_;
        owner = msg.sender;
        // mode defaults to NORMAL, param to 0
    }

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    // ── Owner: switch DEMO mode ──────────────────────────────────────────
    /// @param newMode  NORMAL, WRONG_PRICE, ZERO or STALE
    /// @param newParam WRONG_PRICE: shift in bps, non-zero, within ±9000 (±90%)
    ///                 STALE: seconds to age the timestamp, > 0
    ///                 NORMAL / ZERO: must be 0
    function setMode(Mode newMode, int256 newParam) external onlyOwner {
        if (newMode == Mode.WRONG_PRICE) {
            if (newParam == 0 || newParam > MAX_SHIFT_BPS || newParam < -MAX_SHIFT_BPS) {
                revert InvalidParam();
            }
        } else if (newMode == Mode.STALE) {
            if (newParam <= 0) revert InvalidParam();
        } else if (newParam != 0) {
            revert InvalidParam();
        }
        mode = newMode;
        param = newParam;
        emit ModeChanged(newMode, newParam, msg.sender);
    }

    // ── Reads ────────────────────────────────────────────────────────────
    /// @notice True if any DEMO fault is active. Feeds `demoMode` in the Match Report.
    function isDemoMode() external view returns (bool) {
        return mode != Mode.NORMAL;
    }

    /// @notice The price the pool uses.
    /// @return price     HBAR/USD with 18 decimals (0 if Pyth price ≤ 0 or ZERO mode)
    /// @return updatedAt unix seconds of the price (aged in STALE mode)
    /// @return demo      true if a DEMO fault is active
    function getPrice() external view returns (uint256 price, uint256 updatedAt, bool demo) {
        // getPriceUnsafe = latest stored price with no age check; freshness is
        // Virgil's job (SPEC §4) and the pool is deliberately naive (SPEC §2).
        PythStructs.Price memory p = pyth.getPriceUnsafe(priceId);

        price = _to18Decimals(p.price, p.expo);
        updatedAt = p.publishTime;
        demo = mode != Mode.NORMAL;

        if (mode == Mode.WRONG_PRICE) {
            // param is within ±9000 bps, so (BPS + param) is always positive.
            price = (price * uint256(int256(BPS) + param)) / BPS;
        } else if (mode == Mode.ZERO) {
            price = 0;
        } else if (mode == Mode.STALE) {
            uint256 age = uint256(param);
            updatedAt = updatedAt > age ? updatedAt - age : 0; // no underflow
        }
    }

    // ── Internal ─────────────────────────────────────────────────────────
    /// @dev Pyth price = value × 10^expo (HBAR/USD: expo = −8).
    ///      Converts to 18 decimals. Zero/negative Pyth prices become 0 (= broken, SPEC §4.5).
    function _to18Decimals(int64 value, int32 expo) internal pure returns (uint256) {
        if (value <= 0) return 0;
        // Guard: only exponents that can't overflow or lose all precision.
        if (expo < -18 || expo > 0) revert UnsupportedExponent(expo);
        // e.g. expo −8 → multiply by 10^(18 − 8) = 10^10
        return uint256(uint64(value)) * (10 ** uint256(int256(18) + int256(expo)));
    }
}
