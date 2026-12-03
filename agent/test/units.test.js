// Unit tests for the one conversion module (SPEC §4). Offline, fixed numbers.
import { test } from "node:test";
import assert from "node:assert/strict";
import { toUnits18, toSeconds, sqrtPriceX96ToPrice18, poolDepthUsd18For1Pct, gapBps, format18, ONE } from "../src/units.js";

test("toUnits18: Chainlink 8 decimals → 18", () => {
  assert.equal(toUnits18(5_000_000n, 8), 5n * 10n ** 16n); // $0.05
});

test("toUnits18: 18 decimals pass through; 6 decimals (USDC) scale up", () => {
  assert.equal(toUnits18(123n, 18), 123n);
  assert.equal(toUnits18(1_000_000n, 6), ONE); // 1 USDC
});

test("toUnits18: more than 18 decimals scale down", () => {
  assert.equal(toUnits18(10n ** 20n, 20), ONE);
});

test("toUnits18: rejects nonsense decimals", () => {
  assert.throws(() => toUnits18(1n, -1));
  assert.throws(() => toUnits18(1n, 1.5));
});

test("toSeconds: Supra milliseconds → seconds; seconds untouched", () => {
  assert.equal(toSeconds(1796251545149n, "ms"), 1796251545n);
  assert.equal(toSeconds(1796253706n, "s"), 1796253706n);
  assert.throws(() => toSeconds(1n, "minutes"));
});

test("gapBps: 5% fake-low price = 500 bps; zero reference → null", () => {
  const ref = 5n * 10n ** 16n;
  assert.equal(gapBps((ref * 95n) / 100n, ref), 500n);
  assert.equal(gapBps(ref, ref), 0n);
  assert.equal(gapBps(ref, 0n), null);
});

test("format18 for display", () => {
  assert.equal(format18(49_965_000_000_000_000n, 6), "0.049965");
  assert.equal(format18(-ONE, 2), "-1.00");
});

// Integer square root (Newton) to build exact pool test values.
function isqrt(n) {
  if (n < 2n) return n;
  let x = n, y = (x + 1n) / 2n;
  while (y < x) { x = y; y = (x + n / x) / 2n; }
  return x;
}

test("sqrtPriceX96 → price: WHBAR as token0 (8 dec) priced in USDC (6 dec)", () => {
  // Human price $0.05 → raw token1/token0 = 0.05 × 10^(6−8) = 0.0005 = 5/10000
  const sqrtP = isqrt((5n * 2n ** 192n) / 10_000n);
  const price = sqrtPriceX96ToPrice18(sqrtP, 8, 6, true);
  assert.ok(gapBps(price, 5n * 10n ** 16n) <= 1n, `got ${format18(price, 9)}`);
});

test("sqrtPriceX96 → price: WHBAR as token1 gives the same human price", () => {
  // USDC is token0 now: raw token1/token0 = WHBAR per USDC = 1/0.0005 = 2000
  const sqrtP = isqrt(2000n * 2n ** 192n);
  const price = sqrtPriceX96ToPrice18(sqrtP, 8, 6, false);
  assert.ok(gapBps(price, 5n * 10n ** 16n) <= 1n, `got ${format18(price, 9)}`);
});

test("pool depth: today's live pool (USDC = token0, $0.048, L = 4.995e13) ≈ $5,472 per 1%", () => {
  // USDC token0, WHBAR token1: raw token1/token0 = WHBAR per USDC = (1/0.048) × 10^(8−6) ≈ 2083.33
  const sqrtP = isqrt((208_333n * 2n ** 192n) / 100n);
  const depth = poolDepthUsd18For1Pct(sqrtP, 49_952_646_439_235n, true, 6);
  assert.ok(gapBps(depth, 5_472n * ONE) <= 50n, `got $${format18(depth, 0)}`); // within 0.5%
});

test("pool depth: same pool with tokens swapped gives the same depth", () => {
  // WHBAR token0, USDC token1: raw token1/token0 = USDC per WHBAR = 0.048 × 10^(6−8) = 0.00048
  const sqrtP = isqrt((48n * 2n ** 192n) / 100_000n);
  const depth = poolDepthUsd18For1Pct(sqrtP, 49_952_646_439_235n, false, 6);
  assert.ok(gapBps(depth, 5_472n * ONE) <= 50n, `got $${format18(depth, 0)}`);
});

test("pool depth: zero liquidity or price → 0", () => {
  assert.equal(poolDepthUsd18For1Pct(0n, 10n, true, 6), 0n);
  assert.equal(poolDepthUsd18For1Pct(10n ** 20n, 0n, true, 6), 0n);
});

test("sqrtPriceX96 = 0 → price 0 (no divide-by-zero)", () => {
  assert.equal(sqrtPriceX96ToPrice18(0n, 8, 6, false), 0n);
});
