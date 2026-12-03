// THE one conversion module (SPEC §4): every price and amount becomes an
// 18-decimal BigInt before any maths. No floating point anywhere in decisions.

export const ONE = 10n ** 18n; // 1.0 in 18-decimal fixed point
const Q192 = 2n ** 192n;       // (2^96)^2, for Uniswap-style sqrtPriceX96

/**
 * Scale an integer with `decimals` decimals to 18 decimals.
 * e.g. toUnits18(5_000_000n, 8) → 0.05 × 10^18
 */
export function toUnits18(value, decimals) {
  const v = BigInt(value);
  const d = Number(decimals);
  if (!Number.isInteger(d) || d < 0 || d > 77) throw new RangeError(`bad decimals: ${decimals}`);
  return d <= 18 ? v * 10n ** BigInt(18 - d) : v / 10n ** BigInt(d - 18);
}

/**
 * Normalise a timestamp to unix SECONDS.
 * Chainlink and our adapter use seconds; Supra uses MILLISECONDS (SPEC §14).
 */
export function toSeconds(timestamp, unit) {
  const t = BigInt(timestamp);
  if (unit === "s") return t;
  if (unit === "ms") return t / 1000n;
  throw new Error(`unknown timestamp unit: ${unit}`);
}

/** Current unix time in seconds, as BigInt. */
export function nowSec() {
  return BigInt(Math.floor(Date.now() / 1000));
}

/**
 * Price of `base` in `quote`, 18 decimals, from a Uniswap-V3-style pool's sqrtPriceX96.
 * The pool stores sqrt(token1/token0) × 2^96 in RAW units (no decimals).
 * @param baseIsToken0  true if the asset we're pricing (WHBAR) is the pool's token0
 */
export function sqrtPriceX96ToPrice18(sqrtPriceX96, baseDecimals, quoteDecimals, baseIsToken0) {
  const s2 = BigInt(sqrtPriceX96) ** 2n; // raw token1/token0 × 2^192
  if (s2 === 0n) return 0n;
  // human price = raw ratio × 10^(baseDecimals − quoteDecimals); then × 10^18
  const exp = 18 + Number(baseDecimals) - Number(quoteDecimals);
  const scale = 10n ** BigInt(Math.abs(exp));
  if (baseIsToken0) {
    // base = token0 → raw ratio = token1/token0 = s2 / 2^192
    return exp >= 0 ? (s2 * scale) / Q192 : s2 / (Q192 * scale);
  }
  // base = token1 → raw ratio = token0/token1 = 2^192 / s2
  return exp >= 0 ? (Q192 * scale) / s2 : Q192 / (s2 * scale);
}

/**
 * Pool depth: ≈ USD of trading needed to move a Uniswap-V3-style pool's price by 1% (SPEC §3).
 * A 1% price move ≈ a 0.5% move in √P (√1.01 − 1 ≈ 0.4988%; we use 0.5%).
 * Within the current range, the stablecoin amount for that move is:
 *   USDC is token1:  Δy = L × Δ√P            = L × √P × 0.5%
 *   USDC is token0:  Δx = L × Δ(1/√P)        = L / √P × 0.5%
 * with √P = sqrtPriceX96 / 2^96 in raw units. Result: USD with 18 decimals.
 * It's an estimate (ignores tick boundaries) — good enough for a "is this pool deep?" check.
 */
export function poolDepthUsd18For1Pct(sqrtPriceX96, liquidity, usdcIsToken0, usdcDecimals) {
  const s = BigInt(sqrtPriceX96);
  const L = BigInt(liquidity);
  if (s === 0n || L === 0n) return 0n;
  const Q96 = 2n ** 96n;
  const usdcRaw = usdcIsToken0
    ? (L * Q96 * 50n) / (s * 10_000n) // L / √P × 0.5%
    : (L * s * 50n) / (Q96 * 10_000n); // L × √P × 0.5%
  return toUnits18(usdcRaw, usdcDecimals);
}

/**
 * Relative gap |a − b| / b in basis points (1% = 100 bps). b = 0 → null (undefined gap).
 */
export function gapBps(a, b) {
  const x = BigInt(a);
  const y = BigInt(b);
  if (y === 0n) return null;
  const diff = x > y ? x - y : y - x;
  return (diff * 10_000n) / y;
}

/** Display helper only (never used in decisions): 18-decimal BigInt → "0.049965". */
export function format18(value, digits = 6) {
  const v = BigInt(value);
  const neg = v < 0n;
  const abs = neg ? -v : v;
  const whole = abs / ONE;
  const frac = (abs % ONE).toString().padStart(18, "0").slice(0, digits);
  return `${neg ? "-" : ""}${whole}${digits > 0 ? "." + frac : ""}`;
}
