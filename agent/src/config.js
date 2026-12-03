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
    spec: SPEC,
  });
}
