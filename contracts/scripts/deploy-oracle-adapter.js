// Deploys OracleAdapter to Hedera testnet, pointing at the real Chainlink HBAR/USD feed (SPEC §3).
// Run from /contracts:  npm run deploy:adapter
// Then copy the printed address into .env as ORACLE_ADAPTER_ADDRESS.
const { ethers, network } = require("hardhat");
const { requireEnv, requireTestnet } = require("./lib/env");

async function main() {
  requireTestnet(network);
  const feedAddress = requireEnv("CHAINLINK_HBAR_USD_ADDRESS");

  const [deployer] = await ethers.getSigners();
  console.log(`Deployer (owner): ${deployer.address}`);
  console.log(`Chainlink feed:   ${feedAddress}`);

  const adapter = await ethers.deployContract("OracleAdapter", [feedAddress]);
  await adapter.waitForDeployment(); // wait for receipt (SPEC §10)
  const address = await adapter.getAddress();

  // Read back through the adapter to prove the whole path works.
  const [price, updatedAt, demo] = await adapter.getPrice();
  const age = Math.floor(Date.now() / 1000) - Number(updatedAt);

  console.log(`\nOracleAdapter deployed at: ${address}`);
  console.log(`HashScan: https://hashscan.io/testnet/contract/${address}`);
  console.log(`Feed decimals: ${await adapter.feedDecimals()}  Mode: ${await adapter.mode()} (0 = NORMAL)`);
  console.log(`Price: $${ethers.formatUnits(price, 18)}  age: ${age}s  demoMode: ${demo}`);
  console.log(`\nAdd to .env:  ORACLE_ADAPTER_ADDRESS=${address}`);
}

main().catch((err) => {
  console.error(err.shortMessage ?? err.message);
  process.exitCode = 1;
});
