// Rescue planner: HOW MUCH to add or sell to bring a loan back to the target score (SPEC §5).
// PURE integer maths (BigInt, never floats). It doesn't decide WHETHER to act — that's the
// judge (state) + guardrails (Discipline Rules).
//
// Units: tinybars (8), prices & USD (18), USDC (6), scores in bps of 1.0 (16_000 = 1.6).

const TINYBAR = 10n ** 8n;
const BPS = 10_000n;

const ceilDiv = (a, b) => (a + b - 1n) / b;

/** USD (18 decimals) of `tinybars` at `price` (18 decimals). */
export function tinybarsToUsd(tinybars, price) {
  return (tinybars * price) / TINYBAR;
}

/** Tinybars worth `usd` at `price`, rounded UP (so a rescue never falls short). */
export function usdToTinybarsCeil(usd, price) {
  if (price <= 0n) throw new RangeError("price must be > 0");
  return ceilDiv(usd * TINYBAR, price);
}

/** Tinybars worth `usd` at `price`, rounded DOWN (for caps: never exceed them). */
export function usdToTinybarsFloor(usd, price) {
  if (price <= 0n) throw new RangeError("price must be > 0");
  return (usd * TINYBAR) / price;
}

/**
 * The Bench: HBAR to ADD so the pool score reaches the target (SPEC §5).
 *   required collateral value = T × debt / LT ;  add = required − current, at the POOL price
 *   (the pool's own price decides liquidation, so the pool's price sizes the rescue).
 * @returns tinybars to add (0 if already at/above target or no debt)
 */
export function benchTinybars({ collateralTinybars, debtUsdc }, poolPrice, rescue) {
  if (debtUsdc === 0n || poolPrice <= 0n) return 0n;
  const debtUsd = debtUsdc * 10n ** 12n;
  const requiredUsd = ceilDiv(rescue.targetScoreBps * debtUsd, rescue.ltBps);
  const currentUsd = tinybarsToUsd(collateralTinybars, poolPrice);
  if (currentUsd >= requiredUsd) return 0n;
  return usdToTinybarsCeil(requiredUsd - currentUsd, poolPrice);
}

/**
 * Recommended Bench size (SPEC §2): ≥ 0.75 × debt in USD, as HBAR at `price` (rounded up).
 * = (1.6 − 1.0) × debt / 0.80 → one full rescue from the edge of liquidation.
 */
export function benchRecommendedTinybars({ debtUsdc }, price, rescue) {
  if (debtUsdc === 0n || price <= 0n) return 0n;
  return usdToTinybarsCeil((rescue.benchSizeBps * debtUsdc * 10n ** 12n) / 10_000n, price);
}

/**
 * Drop Deep: HBAR to SELL (and repay with the proceeds) so the score reaches the target.
 * Solve (C − S)·LT / (D − S·(1 − s)) = T  for S (USD):
 *   S = (T·D − LT·C) / (T·(1 − s) − LT)
 * @param slippageBps expected loss on the swap (mock swap fee), e.g. 30 = 0.30%
 * @returns tinybars to sell (0 if nothing needed; capped at the collateral)
 */
export function dropDeepTinybars({ collateralTinybars, debtUsdc }, poolPrice, slippageBps, rescue) {
  if (debtUsdc === 0n || poolPrice <= 0n) return 0n;
  const D = debtUsdc * 10n ** 12n;                      // USD 18
  const C = tinybarsToUsd(collateralTinybars, poolPrice); // USD 18
  const T = rescue.targetScoreBps;
  const LT = rescue.ltBps;
  const num = T * D - LT * C;                            // × 1e4
  if (num <= 0n) return 0n;                              // already at/above target
  const den = (T * (BPS - slippageBps)) / BPS - LT;       // × 1e4
  if (den <= 0n) return collateralTinybars;              // can't reach target by selling: sell all (contract checks score)
  const sellUsd = ceilDiv(num, den);
  const t = usdToTinybarsCeil(sellUsd, poolPrice);
  return t > collateralTinybars ? collateralTinybars : t;
}

/**
 * Price used to value an action against the Discipline Rules caps (SPEC §5: reference price).
 * If the reference is unavailable, use the HIGHEST available price (conservative: the action
 * looks more expensive, so caps bite sooner). Returns 0n if no price at all.
 */
export function capPrice(prices) {
  if (prices.reference?.ok && prices.reference.price > 0n) return prices.reference.price;
  const candidates = [prices.protocol, prices.supra].filter((r) => r?.ok && r.price > 0n).map((r) => r.price);
  return candidates.length ? candidates.reduce((a, b) => (a > b ? a : b)) : 0n;
}

/**
 * Drop Deep quote check (SPEC §7: "get a quote first; reduce or abort if slippage > limit").
 * @param quoteUsdc    MockSwap.quote(tinybars) result (USDC, 6 decimals)
 * @param tinybars     amount to sell
 * @param poolPrice    pool price (18)
 * @returns { slippageBps, ok, minUsdcRepaid } — minUsdcRepaid allows the slippage limit for
 *          price moves between quote and execution, never more than the debt.
 */
export function checkQuote(quoteUsdc, tinybars, poolPrice, debtUsdc, maxSlippageBps) {
  const fairUsdc = tinybarsToUsd(tinybars, poolPrice) / 10n ** 12n; // value at pool price, no fee
  if (fairUsdc === 0n) return { slippageBps: BPS, ok: false, minUsdcRepaid: 0n };
  const slippageBps = quoteUsdc >= fairUsdc ? 0n : ((fairUsdc - quoteUsdc) * BPS) / fairUsdc;
  const expectedRepaid = quoteUsdc > debtUsdc ? debtUsdc : quoteUsdc;
  const minUsdcRepaid = (expectedRepaid * (BPS - maxSlippageBps)) / BPS;
  return { slippageBps, ok: slippageBps <= maxSlippageBps, minUsdcRepaid };
}
