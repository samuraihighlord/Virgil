// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title MockAggregator — test-only stand-in for a Chainlink price feed.
/// @notice Lets local tests set any answer and timestamp. Never deployed to testnet.
contract MockAggregator {
    uint8 public immutable decimals;
    int256 private answer_;
    uint256 private updatedAt_;
    uint80 private roundId_;

    constructor(uint8 decimals_, int256 answer, uint256 updatedAt) {
        decimals = decimals_;
        setRound(answer, updatedAt);
    }

    /// @notice Simulates Chainlink publishing a new round.
    function setRound(int256 answer, uint256 updatedAt) public {
        roundId_ += 1;
        answer_ = answer;
        updatedAt_ = updatedAt;
    }

    function latestRoundData()
        external
        view
        returns (uint80, int256, uint256, uint256, uint80)
    {
        return (roundId_, answer_, updatedAt_, updatedAt_, roundId_);
    }
}
