// Chainlink heartbeat logger (SPEC §3: "measure the heartbeat").
//
// Reads the Chainlink HBAR/USD feed on Hedera testnet every 60 s and logs
// the price and `updatedAt`. When `updatedAt` changes, Chainlink pushed a new
// price; the time between two pushes is a "gap". The largest gap seen over
// several hours ≈ the feed's heartbeat. Staleness limit = maxGap × 1.1.
//
// Read-only: no private key, no transactions, no HBAR spent.
//
// Usage (from /agent):
//   npm run heartbeat          -> runs until Ctrl+C
//   npm run heartbeat:once     -> one check, then exit (quick test)
//   caffeinate -i npm run heartbeat   -> keeps the Mac awake for long runs

import { ethers } from "ethers";
import dotenv from "dotenv";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// ── 1. CONFIG ────────────────────────────────────────────────────────────
// .env lives in the repo root; this file is in agent/scripts/, so go up two.
const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, "../../.env") });

const RPC_URL = process.env.HEDERA_JSON_RPC_URL;
const FEED_ADDRESS = process.env.CHAINLINK_HBAR_USD_ADDRESS;
const INTERVAL_MS = 60_000; // 60 s between checks
const RUN_ONCE = process.argv.includes("--once");
const LOG_DIR = path.resolve(__dirname, "../logs");
const LOG_FILE = path.join(LOG_DIR, "chainlink-heartbeat.log"); // ignored by *.log

// Fail loudly if config is missing — never fall back to a hard-coded value.
for (const [name, value] of Object.entries({
  HEDERA_JSON_RPC_URL: RPC_URL,
  CHAINLINK_HBAR_USD_ADDRESS: FEED_ADDRESS,
})) {
  if (!value) {
    console.error(`Missing env var ${name} in .env`);
    process.exit(1);
  }
}

// ── 2. CONTRACT INTERFACE (ABI) ─────────────────────────────────────────
// Only the 3 read functions we need from Chainlink's AggregatorV3Interface.
// Source: docs.chain.link → Data Feeds → Using Data Feeds.
const ABI = [
  "function decimals() view returns (uint8)",
  "function description() view returns (string)",
  "function latestRoundData() view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)",
];

// ── 3. CONNECT ──────────────────────────────────────────────────────────
// Provider = our line to Hedera via the JSON-RPC relay (Hashio).
// No wallet: reads are free and need no signature.
const provider = new ethers.JsonRpcProvider(RPC_URL);
const feed = new ethers.Contract(FEED_ADDRESS, ABI, provider);

// ── 5. MEMORY BETWEEN CHECKS ────────────────────────────────────────────
let decimals = null;      // set in sanity check
let lastUpdatedAt = null; // last `updatedAt` seen (unix seconds, BigInt)
let maxGap = 0n;          // longest quiet period seen so far (seconds)
let updatesSeen = 0;      // number of new prices observed

// Write one line to the log file and to the terminal.
function log(line) {
  fs.appendFileSync(LOG_FILE, line + "\n");
  console.log(line);
}

// ── 4. SANITY CHECK (once, at start) ────────────────────────────────────
// Proves the address is the HBAR/USD feed the spec expects before we
// spend hours logging it.
async function sanityCheck() {
  const desc = await feed.description();
  decimals = Number(await feed.decimals());
  log(`# ${new Date().toISOString()} start | feed=${FEED_ADDRESS} | "${desc}" | decimals=${decimals}`);
  if (!desc.includes("HBAR") || decimals !== 8) {
    console.error("WARNING: this is not the HBAR/USD 8-decimal feed the spec expects. Stopping.");
    process.exit(1);
  }
  log("# time,roundId,price_usd,updatedAt,age_s,note");
}

// ── 6. ONE CHECK ────────────────────────────────────────────────────────
async function check() {
  try {
    const [roundId, answer, , updatedAt] = await feed.latestRoundData();

    // ethers v6 returns BigInt; formatUnits converts safely (no float overflow).
    const price = ethers.formatUnits(answer, decimals);
    // updatedAt is unix SECONDS; Date.now() is MILLISECONDS — convert.
    const now = BigInt(Math.floor(Date.now() / 1000));
    const age = now - updatedAt;

    let note;
    if (lastUpdatedAt === null) {
      note = "first reading";
    } else if (updatedAt !== lastUpdatedAt) {
      // Chainlink pushed a new price: measure the exact gap between pushes.
      const gap = updatedAt - lastUpdatedAt;
      if (gap > maxGap) maxGap = gap;
      updatesSeen += 1;
      note = `NEW UPDATE gap=${gap}s maxGap=${maxGap}s updates=${updatesSeen}`;
    } else {
      note = "no change";
    }
    lastUpdatedAt = updatedAt;

    log(`${new Date().toISOString()},${roundId},${price},${updatedAt},${age},${note}`);
  } catch (err) {
    // One failed call (rate limit, network blip) must not stop a long run.
    log(`${new Date().toISOString()},ERROR,${err.shortMessage ?? err.message}`);
  }
}

// ── 7. RUN ──────────────────────────────────────────────────────────────
// Print a summary on Ctrl+C so the result is visible without reading the log.
process.on("SIGINT", () => {
  log(`# ${new Date().toISOString()} stop | updates=${updatesSeen} | maxGap=${maxGap}s | suggested limit=${Math.ceil(Number(maxGap) * 1.1)}s`);
  process.exit(0);
});

async function main() {
  fs.mkdirSync(LOG_DIR, { recursive: true });
  await sanityCheck();
  await check(); // run once immediately, don't wait 60 s
  if (RUN_ONCE) return;

  // Loop with a wait (instead of setInterval) so slow calls never overlap.
  while (true) {
    await new Promise((resolve) => setTimeout(resolve, INTERVAL_MS));
    await check();
  }
}

main().catch((err) => {
  console.error("Fatal:", err.shortMessage ?? err.message);
  process.exit(1);
});
