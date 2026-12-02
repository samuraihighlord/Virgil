// Switches the OracleAdapter DEMO mode on testnet (owner only, SPEC §3).
// Run from /contracts, e.g.:
//   MODE=WRONG_PRICE PARAM=-500 npm run adapter:mode   (Chainlink −5%: scenarios B, F)
//   MODE=ZERO npm run adapter:mode                     (scenario C)
//   MODE=STALE PARAM=3600 npm run adapter:mode         (scenario C, 1 h old)
//   MODE=NORMAL npm run adapter:mode                   (end the drill)
const { ethers, network } = require("hardhat");
const { requireEnv, requireTestnet } = require("./lib/env");

const MODES = { NORMAL: 0, WRONG_PRICE: 1, ZERO: 2, STALE: 3 };

async function main() {
  requireTestnet(network);
  const name = (process.env.MODE || "").toUpperCase();
  if (!(name in MODES)) throw new Error(`Set MODE to one of: ${Object.keys(MODES).join(", ")}`);
  const param = BigInt(process.env.PARAM || "0");

  const adapter = await ethers.getContractAt("OracleAdapter", requireEnv("ORACLE_ADAPTER_ADDRESS"));
  const tx = await adapter.setMode(MODES[name], param); // contract validates param
  await tx.wait();

  const [price, updatedAt, demo] = await adapter.getPrice();
  console.log(`Mode → ${name} (param ${param}). tx ${tx.hash}`);
  console.log(`Adapter now: $${ethers.formatUnits(price, 18)}  updatedAt=${updatedAt}  demoMode=${demo}`);
}

main().catch((err) => {
  console.error(err.shortMessage ?? err.message);
  process.exitCode = 1;
});
