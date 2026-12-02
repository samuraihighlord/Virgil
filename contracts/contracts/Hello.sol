// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title Hello — toolchain smoke test
/// @notice Proves compile → test → deploy to Hedera testnet works before
///         writing the real oracle adapter and lending pool. Safe to delete later.
contract Hello {
    /// @notice A message anyone can read.
    string public message;

    /// @notice Who deployed the contract (should be the operator's EVM address).
    address public immutable deployer;

    /// @notice Emitted when the message changes.
    event MessageChanged(string newMessage);

    constructor(string memory initialMessage) {
        message = initialMessage;
        deployer = msg.sender;
    }

    /// @notice Change the message (anyone can call; it's only a test).
    function setMessage(string calldata newMessage) external {
        message = newMessage;
        emit MessageChanged(newMessage);
    }
}
