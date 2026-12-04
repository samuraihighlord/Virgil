// Virgil configuration: .env values + spec numbers, in ONE place.
// SPEC §16: "Startup is the only allowed exit" — loadConfig() throws a clear error if
// anything is missing or malformed, so Virgil refuses to start instead of guessing.

import dotenv from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENV_PATH = path.resolve(__dirname, "../../.env"); // repo root

/** Hedera token IDs → "long-zero" EVM addresses (0.0.N → 0x000…N). */
export function hederaIdToEvm(id) {
  const num = BigInt(id.split(".")[2]);
  return "0x" + num.toString(16).padStart(40, "0");
}

// ── Spec numbers (SPEC §3, §4) ──────────────────────────────────────────
// Change them in the spec first, then here.
export const SPEC = Object.freeze({
  readTimeoutMs: 10_000,                 // §16: a read slower than 10 s counts as failed
  chainlinkMaxAgeSec: 66 * 60,           // §3: INTERIM (pending heartbeat measurement)
  supraMaxAgeSec: 66 * 60,               // §3: 1 h frequency + 10%
  saucerswapMinDepthUsd: 1_000n * 10n ** 18n, // §3: ≥ $1,000 to move the pool price 1% (18 decimals)
  agreeGapBps: 200n,                     // §4: ≤ 2% → prices agree
  frozenGapBps: 1_000n,                  // §4: > 10% → FROZEN
  supraCoarseGapBps: 600n,               // §4.2: > 6% from SaucerSwap → SUSPICIOUS
  // Mainnet tokens in the SaucerSwap V2 HBAR/USDC pool (SaucerSwap docs, contract deployments)
  whbarMainnet: hederaIdToEvm("0.0.1456986"), // WHBAR, 8 decimals
  usdcMainnet: hederaIdToEvm("0.0.456858"),   // USDC, 6 decimals
  whbarDecimals: 8,
  usdcDecimals: 6,
  testnetChainId: 296,
  mainnetChainId: 295,
  mirrorConfirmTimeoutMs: 30_000,        // §10: wait up to 30 s for the mirror node
  // §3: fallback route for SaucerSwap reads (public mainnet mirror node, read-only; used in SaucerSwap's docs)
  mainnetMirrorUrl: "https://mainnet-public.mirrornode.hedera.com",
});

// ── Rescue maths (SPEC §2, §5) ──────────────────────────────────────────
export const RESCUE = Object.freeze({
  targetScoreBps: 16_000n,  // target 1.6 after Clearance
  benchSizeBps: 7_500n,     // recommended Bench ≥ 0.75 × debt (SPEC §2): one rescue from 1.0 to 1.6
  confirmScoreBps: 15_500n, // rescue confirmed if re-read score ≥ 1.55
  ltBps: 8_000n,            // liquidation threshold 80%
});

// ── Discipline Rules (SPEC §8) — user-adjustable defaults, USD in 18 decimals ──
const USD = (n) => BigInt(n) * 10n ** 18n;
export const RULES = Object.freeze({
  maxPerActionUsd: USD(100),
  maxPerDayUsd: USD(300),      // rolling 24 h, applies to Emergency too
  reviewAboveUsd: USD(50),     // VAR Review needed above this (not in Emergency)
  reviewTimeoutSec: 600,       // 10 min → no action
  cooldownSec: 60,             // between Clearances per wallet (§7)
  maxSlippageBps: 100n,        // Drop Deep: 1%
  lowFeeTinybars: 20n * 10n ** 8n, // agent wallet alert below 20 HBAR
});

// ── Check intervals (SPEC §9) — defaults and allowed ranges, in seconds ──
export const INTERVALS = Object.freeze({
  calm:     { default: 15 * 60, min: 60, max: 60 * 60 }, // 1 h only with wake-up alarm on
  watch:    { default: 20, min: 10, max: 120 },
  pressure: { default: 10, min: 5, max: 60 },          // REAL_DROP and SUSPICIOUS
  frozen:   { default: 10, min: 5, max: 60 },
  wakeGlance: 30,                                       // wake-up alarm glance, fixed
  wakePct:  { default: 3, min: 1, max: 10 },           // move that triggers an immediate check
  loanGlance: 10,                                       // §9: score glance for wallets not due soon, fixed
});

// ── LLM reason writer (SPEC §8, §11, §16) — writes text only, never decides ──
export const LLM = Object.freeze({
  model: "claude-haiku-5-5", // chosen by the author (current Haiku)
  effort: "low",        // one sentence: no deep reasoning needed
  maxTokens: 4000,      // headroom for adaptive thinking; the reply itself is ~50 tokens
  timeoutMs: 10_000,    // per attempt
  maxRetries: 1,        // worst case ~20 s, always AFTER the action
  maxChars: 220,        // longer replies → template
});

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

/** Read a required env var, or throw. */
function required(env, name, pattern) {
  const value = env[name];
  if (!value) throw new Error(`Config: missing ${name} in .env`);
  if (pattern && !pattern.test(value)) throw new Error(`Config: ${name} has an invalid format`);
  return value;
}

/**
 * Load and validate config. Pass `env` in tests; defaults to the repo .env.
 * @returns frozen config object (no secrets needed for reading prices)
 */
export function loadConfig(env) {
  if (!env) {
    dotenv.config({ path: ENV_PATH, quiet: true });
    env = process.env;
  }
  return Object.freeze({
    testnetRpcUrl: required(env, "HEDERA_JSON_RPC_URL", /^https:\/\//),
    mainnetRpcUrl: required(env, "HEDERA_MAINNET_JSON_RPC_URL", /^https:\/\//),
    adapterAddress: required(env, "ORACLE_ADAPTER_ADDRESS", ADDRESS),
    poolAddress: required(env, "LENDING_POOL_ADDRESS", ADDRESS),
    saucerswapPoolAddress: required(env, "SAUCERSWAP_V2_POOL_ADDRESS", ADDRESS),
    supraAddress: required(env, "SUPRA_PUSH_CONTRACT_ADDRESS", ADDRESS),
    supraPairId: BigInt(required(env, "SUPRA_HBAR_USD_PAIR_ID", /^\d+$/)),
    mirrorUrl: required(env, "HEDERA_MIRROR_NODE_URL", /^https:\/\/\S+[^/]$/),
    swapAddress: required(env, "MOCK_SWAP_ADDRESS", ADDRESS),
    // Match Report topic (SPEC §11). Optional at load so `create-topic` can run before it exists;
    // the reporter refuses to post without it.
    hcsTopicId: env.HCS_TOPIC_ID && /^0\.0\.\d+$/.test(env.HCS_TOPIC_ID) ? env.HCS_TOPIC_ID : null,
    // Public referee feed topic (SPEC §17.1). Optional: no topic → the feed is off.
    publicFeedTopicId: env.PUBLIC_FEED_TOPIC_ID && /^0\.0\.\d+$/.test(env.PUBLIC_FEED_TOPIC_ID) ? env.PUBLIC_FEED_TOPIC_ID : null,
    spec: SPEC,
    rescue: RESCUE,
    rules: RULES,
  });
}

const KEY = /^(0x)?[0-9a-fA-F]{64}$/;
const withPrefix = (k) => (k.startsWith("0x") ? k : `0x${k}`);

/**
 * Private keys for the accounts that SIGN (never logged, never sent anywhere but the RPC).
 * Separate from loadConfig() so read-only tools never touch keys.
 */
export function loadKeys(env = process.env) {
  if (!env.AGENT_PRIVATE_KEY) dotenv.config({ path: ENV_PATH, quiet: true });
  return Object.freeze({
    agentAccountId: required(env, "AGENT_ACCOUNT_ID", /^0\.0\.\d+$/), // signs HCS messages (native Hedera)
    borrower: withPrefix(required(env, "BORROWER_PRIVATE_KEY", KEY)),
    agent: withPrefix(required(env, "AGENT_PRIVATE_KEY", KEY)),     // guardian (Drop Deep)
    operator: withPrefix(required(env, "HEDERA_OPERATOR_KEY", KEY)), // owns the OracleAdapter (DEMO drills)
  });
}
