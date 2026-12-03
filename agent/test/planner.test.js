// Planner tests: the rescue amounts in SPEC §12 must come out exactly (offline).
import { test } from "node:test";
import assert from "node:assert/strict";
import { benchTinybars, benchRecommendedTinybars, dropDeepTinybars, capPrice, checkQuote, tinybarsToUsd, usdToTinybarsFloor } from "../src/planner.js";
import { RESCUE } from "../src/config.js";

const HBAR = 10n ** 8n;
const P005 = 5n * 10n ** 16n;          // $0.05
const P00475 = 475n * 10n ** 14n;      // $0.0475 (−5% drill)
const loan = (debtUsdc, hbar = 400n) => ({ collateralTinybars: hbar * HBAR, debtUsdc });

test("A: score 1.25 (debt $12.8) → Bench exactly 112 HBAR", () => {
  assert.equal(benchTinybars(loan(12_800_000n), P005, RESCUE), 112n * HBAR);
});

test("F: drill price $0.0475, debt $13.94 → Bench ≈ 186.95 HBAR (rounded up)", () => {
  const t = benchTinybars(loan(13_940_000n), P00475, RESCUE);
  // required $27.88 − current $19.00 = $8.88 → /0.0475 = 186.947368… HBAR
  assert.equal(t, 18_694_736_843n);
});

test("D: Drop Deep at 0.30% fee → sell ≈ 112.676 HBAR", () => {
  const t = dropDeepTinybars(loan(12_800_000n), P005, 30n, RESCUE);
  // S = (1.6×12.8 − 0.8×20) / (1.6×0.997 − 0.8) = 4.48 / 0.7952 = 5.633803 USD → 112.676 HBAR
  assert.ok(t >= 11_267_605_600n && t <= 11_267_605_700n, `got ${t}`);
});

test("already at/above 1.6, or no debt → nothing to do", () => {
  assert.equal(benchTinybars(loan(10_000_000n), P005, RESCUE), 0n);   // score 1.6
  assert.equal(benchTinybars(loan(0n), P005, RESCUE), 0n);
  assert.equal(dropDeepTinybars(loan(10_000_000n), P005, 30n, RESCUE), 0n);
  assert.equal(dropDeepTinybars(loan(0n), P005, 30n, RESCUE), 0n);
});

test("zero price → 0 (never divide by zero)", () => {
  assert.equal(benchTinybars(loan(12_800_000n), 0n, RESCUE), 0n);
  assert.equal(dropDeepTinybars(loan(12_800_000n), 0n, 30n, RESCUE), 0n);
});

test("Drop Deep never sells more than the collateral", () => {
  // deeply underwater: debt $30 on $20 collateral
  assert.ok(dropDeepTinybars(loan(30_000_000n), P005, 30n, RESCUE) <= 400n * HBAR);
});

test("caps use the reference price; if missing, the HIGHEST available (conservative)", () => {
  const ok = (price) => ({ ok: true, price });
  const bad = { ok: false, price: 0n };
  assert.equal(capPrice({ reference: ok(P005), protocol: ok(P00475), supra: ok(6n * 10n ** 16n) }), P005);
  assert.equal(capPrice({ reference: bad, protocol: ok(P00475), supra: ok(6n * 10n ** 16n) }), 6n * 10n ** 16n);
  assert.equal(capPrice({ reference: bad, protocol: bad, supra: bad }), 0n);
});

test("USD ↔ tinybars round trip; floor never exceeds a cap", () => {
  assert.equal(tinybarsToUsd(112n * HBAR, P005), 56n * 10n ** 17n); // $5.60
  const capUsd = 100n * 10n ** 18n;
  assert.ok(tinybarsToUsd(usdToTinybarsFloor(capUsd, P005), P005) <= capUsd);
});

test("quote check: 0.30% fee passes a 1% limit; min repaid allows 1% and never exceeds debt", () => {
  const sell = 11_267_605_634n; // 112.676 HBAR → fair $5.633803
  const quote = 5_616_901n;     // fair × 0.997
  const q = checkQuote(quote, sell, P005, 12_800_000n, 100n);
  assert.equal(q.ok, true);
  assert.equal(q.slippageBps, 29n); // 0.29–0.30% (integer floor)
  assert.equal(q.minUsdcRepaid, (quote * 9_900n) / 10_000n);
  const big = checkQuote(20_000_000n, 400n * HBAR, P005, 12_800_000n, 100n); // proceeds > debt
  assert.equal(big.minUsdcRepaid, (12_800_000n * 9_900n) / 10_000n);
});

test("quote check: 2% slippage fails a 1% limit", () => {
  const q = checkQuote(4_900_000n, 100n * HBAR, P005, 12_800_000n, 100n); // fair $5.00, quote $4.90
  assert.equal(q.ok, false);
  assert.equal(q.slippageBps, 200n);
});

test("recommended Bench = 0.75 × debt: $12.80 debt at $0.05 → 192 HBAR (covers 1.0 → 1.6)", () => {
  assert.equal(benchRecommendedTinybars(loan(12_800_000n), P005, RESCUE), 192n * HBAR);
  assert.equal(benchRecommendedTinybars(loan(0n), P005, RESCUE), 0n);
  // and it really covers a full rescue from score 1.0 at the same price
  const atOne = { collateralTinybars: 320n * HBAR, debtUsdc: 12_800_000n }; // 320 × 0.05 × 0.8 / 12.8 = 1.0
  assert.equal(benchTinybars(atOne, P005, RESCUE), 192n * HBAR);
});
