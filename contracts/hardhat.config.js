// Hardhat config for Virgil's test contracts (SPEC §2, §3).
// Hardhat 2 (the "hh2" line): mature, and what most Hedera examples use.

require("@nomicfoundation/hardhat-toolbox"); // ethers, chai, mocha, gas reporter, etc.
const path = require("path");

// .env lives in the repo root, one folder up from /contracts.
require("dotenv").config({ path: path.resolve(__dirname, "../.env") });

const RPC_URL = process.env.HEDERA_JSON_RPC_URL;
const OPERATOR_KEY = process.env.HEDERA_OPERATOR_KEY; // 0x + 64 hex (ECDSA)

module.exports = {
  solidity: {
    version: "0.8.24",
    settings: { optimizer: { enabled: true, runs: 200 } },
  },

  networks: {
    // Local in-memory chain for `npm test` (default, no config needed).
    hardhat: {},

    // Hedera testnet through the JSON-RPC relay (Hashio). Chain ID 296 = 0x128,
    // confirmed with eth_chainId on 2026-12-02.
    hederaTestnet: {
      url: RPC_URL || "",
      chainId: 296,
      // Operator pays deploy fees. Empty list if missing, so local tests still run.
      accounts: OPERATOR_KEY ? [OPERATOR_KEY] : [],
    },
  },
};
