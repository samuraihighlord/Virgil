// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

// Test-only: makes Hardhat compile Pyth's official MockPyth so local tests can
// stand in for the real Pyth contract. Never deployed to testnet.
import "@pythnetwork/pyth-sdk-solidity/MockPyth.sol";
