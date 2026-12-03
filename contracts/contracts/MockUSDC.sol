// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import "@openzeppelin/contracts/access/Ownable.sol";

/// @title MockUSDC — test-only USDC for Virgil's lending pool (SPEC §1, §2)
/// @notice Plain ERC-20 with 6 decimals like real USDC. Not an HTS token, so wallets
///         need no token association. Clearly labelled: worthless, testnet only.
contract MockUSDC is ERC20, Ownable {
    constructor() ERC20("Mock USDC (Virgil test, worthless)", "mUSDC") Ownable(msg.sender) {}

    /// @notice USDC uses 6 decimals.
    function decimals() public pure override returns (uint8) {
        return 6;
    }

    /// @notice Owner mints test USDC (to fund the pool and the mock swap).
    function mint(address to, uint256 amount) external onlyOwner {
        _mint(to, amount);
    }
}
