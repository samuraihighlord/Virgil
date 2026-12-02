// Posts a fresh HBAR/USD price to Pyth on Hedera testnet, then reads it back
// directly from Pyth and through the OracleAdapter (SPEC §3 pull model).
// This is what Virgil will do before judging; here it's a manual test.
// Run from /contracts:  npm run pyth:update
// Costs a small Pyth update fee + gas from the operator account.
const { ethers, network } = require("hardhat");
const { requireEnv, feedId, requireTestnet } = require("./lib/env");

const HERMES_URL = "https://hermes.pyth.network/v2/updates/price/latest";
const PYTH_ABI = [
  "function getUpdateFee(bytes[] updateData) view returns (uint256)",
  "function updatePriceFeeds(bytes[] updateData) payable",
  "function getPriceUnsafe(bytes32 id) view returns (tuple(int64 price, uint64 conf, int32 expo, uint256 publishTime))",
];
// Hedera: inside the EVM, value is in tinybars (8 decimals); the JSON-RPC relay
// takes value in weibars (18 decimals). So a fee read on-chain must be × 10^10
// when sent. Hedera-specific — verified when this script succeeds on testnet.
const TINYBAR_TO_WEIBAR = 10n ** 10n;

async function main() {
  requireTestnet(network);
  const id = feedId();
  const pyth = new ethers.Contract(requireEnv("PYTH_CONTRACT_ADDRESS"), PYTH_ABI, (await ethers.getSigners())[0]);

  // 1. Fetch signed update data from Pyth's Hermes service.
  // Since the Pyth Core upgrade (Aug 2026) Hermes requires an API key sent as
  // "Authorization: Bearer <key>" (docs.pyth.network → Getting Started).
  // 401 = no key sent; 403 = key rejected.
  const apiKey = requireEnv("PYTH_HERMES_API_KEY");
  const res = await fetch(`${HERMES_URL}?ids[]=${id}`, {
    headers: { Authorization: `Bearer ${apiKey}` },
  });
  if (!res.ok) throw new Error(`Hermes HTTP ${res.status} ${await res.text()}`);
  const body = await res.json();
  const updateData = body.binary.data.map((hex) => `0x${hex}`);
  const hermesPrice = body.parsed?.[0]?.price;
  console.log(`Hermes: price=${hermesPrice?.price} expo=${hermesPrice?.expo} publishTime=${hermesPrice?.publish_time}`);

  // 2. Ask Pyth for the fee and post the update.
  const feeTinybar = await pyth.getUpdateFee(updateData);
  console.log(`Update fee: ${feeTinybar} tinybar`);
  const tx = await pyth.updatePriceFeeds(updateData, { value: feeTinybar * TINYBAR_TO_WEIBAR });
  const receipt = await tx.wait(); // never assume success (SPEC §10)
  console.log(`Update tx: ${receipt.hash} (status ${receipt.status})`);

  // 3. Read back directly from Pyth.
  const p = await pyth.getPriceUnsafe(id);
  const age = Math.floor(Date.now() / 1000) - Number(p.publishTime);
  console.log(`Pyth on-chain: $${ethers.formatUnits(p.price, -Number(p.expo))}  age=${age}s`);

  // 4. Read through the adapter, if deployed.
  const adapterAddress = process.env.ORACLE_ADAPTER_ADDRESS;
  if (!adapterAddress) {
    console.log("ORACLE_ADAPTER_ADDRESS not set — skipping adapter read.");
    return;
  }
  const adapter = await ethers.getContractAt("OracleAdapter", adapterAddress);
  const [price, updatedAt, demo] = await adapter.getPrice();
  console.log(`Adapter: $${ethers.formatUnits(price, 18)}  updatedAt=${updatedAt}  demoMode=${demo}`);
}

main().catch((err) => {
  console.error(err.shortMessage ?? err.message);
  process.exitCode = 1;
});
