// Deploys OracleAdapter to Hedera testnet, pointing at the real Pyth contract (SPEC §3).
// Run from /contracts:  npm run deploy:adapter
// Then copy the printed address into .env as ORACLE_ADAPTER_ADDRESS.
const { ethers, network } = require("hardhat");
const { requireEnv, feedId, requireTestnet } = require("./lib/env");

async function main() {
  requireTestnet(network);
  const pythAddress = requireEnv("PYTH_CONTRACT_ADDRESS");
  const id = feedId();

  const [deployer] = await ethers.getSigners();
  console.log(`Deployer (owner): ${deployer.address}`);
  console.log(`Pyth: ${pythAddress}\nFeed: ${id}`);

  const adapter = await ethers.deployContract("OracleAdapter", [pythAddress, id]);
  await adapter.waitForDeployment(); // wait for receipt (SPEC §10)
  const address = await adapter.getAddress();

  console.log(`\nOracleAdapter deployed at: ${address}`);
  console.log(`HashScan: https://hashscan.io/testnet/contract/${address}`);
  console.log(`Mode: ${await adapter.mode()} (0 = NORMAL)`);
  console.log(`\nAdd to .env:  ORACLE_ADAPTER_ADDRESS=${address}`);
  console.log(`Then run:     npm run pyth:update   (posts a fresh Pyth price and reads it back)`);
}

main().catch((err) => {
  console.error(err.shortMessage ?? err.message);
  process.exitCode = 1;
});
