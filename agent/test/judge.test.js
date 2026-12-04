// Judge tests: every demo scenario (SPEC §12) + boundaries + FROZEN exit, offline.
import { test } from "node:test";
import assert from "node:assert/strict";
import { judge, initialMemory, STATE, ALLOWED, bandOf, referenceScore } from "../src/judge.js";
import { SPEC } from "../src/config.js";
import { ONE } from "../src/units.js";

// ── Helpers ─────────────────────────────────────────────────────────────
const usd = (s) => BigInt(Math.round(Number(s) * 1e6)) * 10n ** 12n; // "$0.05" → 18 decimals
const score = (s) => BigInt(Math.round(Number(s) * 1e6)) * 10n ** 12n;
const P = usd("0.05");

const ok = (source, price, ageSec = 10n, meta = {}) =>
  ({ source, ok: true, price, updatedAt: 0n, ageSec, meta, error: null });
const fail = (source, error = "down") =>
  ({ source, ok: false, price: 0n, updatedAt: 0n, ageSec: null, meta: {}, error });

/** Prices: all at $0.05 unless overridden. */
function prices({ protocol = ok("protocol", P), reference = ok("saucerswap", P, 0n), supra = ok("supra", P, 600n) } = {}) {
  return { protocol, reference, supra };
}
/** Demo loan: 400 HBAR; debt chosen to give the wanted score at $0.05. */
function loan(hf, debtUsdc = 12_800_000n) {
  return { ok: true, healthFactor: hf, collateralTinybars: 400n * 10n ** 8n, debtUsdc, error: null };
}
const run = (p, l, m = initialMemory()) => judge(p, l, m, SPEC);

// ── Demo scenarios (SPEC §12) ───────────────────────────────────────────
test("A: real price, score 1.25 → REAL_DROP, CLEARANCE, not emergency", () => {
  const r = run(prices(), loan(score("1.25")));
  assert.equal(r.state, STATE.REAL_DROP);
  assert.equal(r.allowed, ALLOWED.CLEARANCE);
  assert.equal(r.emergency, false);
  assert.equal(r.band, "ACT");
  assert.equal(r.gapBps, 0n);
  assert.equal(r.refScore, score("1.25")); // 400 × 0.05 × 0.8 / 12.8
});

test("B: Chainlink −5%, score 1.2635 → SUSPICIOUS, BENCH_WITH_REVIEW, demo flagged", () => {
  const p = prices({ protocol: ok("protocol", (P * 95n) / 100n, 10n, { demoMode: true }) });
  const r = run(p, loan(score("1.2635")));
  assert.equal(r.state, STATE.SUSPICIOUS);
  assert.equal(r.allowed, ALLOWED.BENCH_WITH_REVIEW);
  assert.equal(r.gapBps, 500n);
  assert.equal(r.demoMode, true);
});

test("C: zero Chainlink price → FROZEN, NONE", () => {
  const r = run(prices({ protocol: ok("protocol", 0n) }), loan(0n));
  assert.equal(r.state, STATE.FROZEN);
  assert.equal(r.allowed, ALLOWED.NONE);
  assert.ok(r.reasons.includes("PROTOCOL_PRICE_ZERO"));
});

test("C: stale Chainlink (3 h drill, above the limit) → FROZEN", () => {
  const r = run(prices({ protocol: ok("protocol", P, 10_800n) }), loan(score("1.6")));
  assert.equal(r.state, STATE.FROZEN);
  assert.ok(r.reasons.some((x) => x.startsWith("PROTOCOL_STALE")));
});

test("D: same as A for the judge (Bench vs Drop Deep is chosen later) → CLEARANCE", () => {
  assert.equal(run(prices(), loan(score("1.25"))).allowed, ALLOWED.CLEARANCE);
});

test("F: Chainlink −5%, score 1.09 → SUSPICIOUS, BENCH_EMERGENCY", () => {
  const p = prices({ protocol: ok("protocol", (P * 95n) / 100n) });
  const r = run(p, loan(score("1.09"), 13_940_000n));
  assert.equal(r.state, STATE.SUSPICIOUS);
  assert.equal(r.allowed, ALLOWED.BENCH_EMERGENCY);
  assert.equal(r.emergency, true);
  assert.equal(r.band, "EMERGENCY");
});

test("REAL_DROP below 1.1 → CLEARANCE with emergency flag", () => {
  const r = run(prices(), loan(score("1.05")));
  assert.equal(r.state, STATE.REAL_DROP);
  assert.equal(r.allowed, ALLOWED.CLEARANCE);
  assert.equal(r.emergency, true);
});

// ── CALM and bands ──────────────────────────────────────────────────────
test("CALM: score 1.6 → HOLDING; 1.4 → WATCH; both NONE", () => {
  const a = run(prices(), loan(score("1.6")));
  const b = run(prices(), loan(score("1.4")));
  assert.equal(a.state, STATE.CALM); assert.equal(a.band, "HOLDING"); assert.equal(a.allowed, ALLOWED.NONE);
  assert.equal(b.state, STATE.CALM); assert.equal(b.band, "WATCH");
});

test("SUSPICIOUS with score ≥ 1.3 → alert only (NONE)", () => {
  const r = run(prices({ protocol: ok("protocol", (P * 95n) / 100n) }), loan(score("1.4")));
  assert.equal(r.state, STATE.SUSPICIOUS);
  assert.equal(r.allowed, ALLOWED.NONE);
});

test("bands: exact boundaries", () => {
  assert.equal(bandOf(score("1.5")), "HOLDING");
  assert.equal(bandOf(score("1.3")), "WATCH");
  assert.equal(bandOf(score("1.1")), "ACT");
  assert.equal(bandOf(ONE), "EMERGENCY");
  assert.equal(bandOf(score("0.99")), "CONCEDED");
});

// ── Gap boundaries (SPEC §6) ────────────────────────────────────────────
const at = (bps) => prices({ protocol: ok("protocol", (P * (10_000n - bps)) / 10_000n) });

test("gap exactly 2.00% → agree (REAL_DROP); 2.01% → SUSPICIOUS", () => {
  assert.equal(run(at(200n), loan(score("1.25"))).state, STATE.REAL_DROP);
  assert.equal(run(at(201n), loan(score("1.25"))).state, STATE.SUSPICIOUS);
});

test("gap exactly 10.00% → SUSPICIOUS; 10.01% → FROZEN", () => {
  assert.equal(run(at(1_000n), loan(score("1.25"))).state, STATE.SUSPICIOUS);
  assert.equal(run(at(1_001n), loan(score("1.25"))).state, STATE.FROZEN);
});

// ── Witnesses ───────────────────────────────────────────────────────────
test("SaucerSwap unavailable → SUSPICIOUS (gap can't be measured)", () => {
  const r = run(prices({ reference: fail("saucerswap", "pool too shallow") }), loan(score("1.25")));
  assert.equal(r.state, STATE.SUSPICIOUS);
  assert.equal(r.allowed, ALLOWED.BENCH_WITH_REVIEW);
  assert.equal(r.gapBps, null);
});

test("SaucerSwap unavailable AND zero protocol price → FROZEN wins", () => {
  const r = run(prices({ protocol: ok("protocol", 0n), reference: fail("saucerswap") }), loan(0n));
  assert.equal(r.state, STATE.FROZEN);
});

test("Supra exactly 6% off → OK; 6.01% → SUSPICIOUS", () => {
  const s6 = prices({ supra: ok("supra", (P * 10_600n) / 10_000n, 600n) });
  const s601 = prices({ supra: ok("supra", (P * 10_601n) / 10_000n, 600n) });
  assert.equal(run(s6, loan(score("1.25"))).state, STATE.REAL_DROP);
  assert.equal(run(s601, loan(score("1.25"))).state, STATE.SUSPICIOUS);
});

test("Supra unavailable or stale → skipped, not SUSPICIOUS", () => {
  const down = run(prices({ supra: fail("supra") }), loan(score("1.25")));
  const stale = run(prices({ supra: ok("supra", P * 2n, 5_000n) }), loan(score("1.25"))); // 2× off but stale
  assert.equal(down.state, STATE.REAL_DROP);
  assert.ok(down.reasons.includes("SUPRA_SKIPPED_UNAVAILABLE"));
  assert.equal(stale.state, STATE.REAL_DROP);
  assert.ok(stale.reasons.some((x) => x.startsWith("SUPRA_SKIPPED_STALE")));
});

// ── Read failures (SPEC §16) ────────────────────────────────────────────
test("protocol read fails → FROZEN", () => {
  assert.equal(run(prices({ protocol: fail("protocol", "RPC down") }), loan(score("1.25"))).state, STATE.FROZEN);
});

test("loan read fails → FROZEN, NONE", () => {
  const r = run(prices(), { ok: false, error: "pool read failed" });
  assert.equal(r.state, STATE.FROZEN);
  assert.equal(r.allowed, ALLOWED.NONE);
  assert.equal(r.band, null);
});

test("protocol timestamp > 60 s in the future → FROZEN", () => {
  assert.equal(run(prices({ protocol: ok("protocol", P, -120n) }), loan(score("1.6"))).state, STATE.FROZEN);
});

// ── No debt ─────────────────────────────────────────────────────────────
test("no debt: CALM + NONE; price faults still reported but no action", () => {
  const noDebt = { ok: true, healthFactor: 2n ** 256n - 1n, collateralTinybars: 400n * 10n ** 8n, debtUsdc: 0n };
  const calm = run(prices(), noDebt);
  const susp = run(at(500n), noDebt);
  assert.equal(calm.state, STATE.CALM);
  assert.equal(calm.allowed, ALLOWED.NONE);
  assert.equal(calm.refScore, null);
  assert.equal(susp.state, STATE.SUSPICIOUS);
  assert.equal(susp.allowed, ALLOWED.NONE);
});

// ── FROZEN exit rule ────────────────────────────────────────────────────
test("FROZEN exits only after 3 valid checks in a row; a fault resets the count", () => {
  const bad = prices({ protocol: ok("protocol", 0n) });
  const good = prices();
  const l = loan(score("1.25"));

  let r = run(bad, l);                           // fault
  assert.equal(r.state, STATE.FROZEN);
  r = run(good, l, r.memory);                    // valid 1/3
  assert.equal(r.state, STATE.FROZEN);
  assert.equal(r.allowed, ALLOWED.NONE);
  assert.ok(r.reasons.includes("RECOVERING_1/3"));
  r = run(good, l, r.memory);                    // valid 2/3
  assert.equal(r.state, STATE.FROZEN);
  r = run(bad, l, r.memory);                     // fault → reset
  assert.equal(r.memory.validStreak, 0);
  r = run(good, l, r.memory);                    // 1/3
  r = run(good, l, r.memory);                    // 2/3
  r = run(good, l, r.memory);                    // 3/3 → exits to the real state
  assert.equal(r.state, STATE.REAL_DROP);
  assert.equal(r.allowed, ALLOWED.CLEARANCE);
  assert.ok(r.reasons.includes("RECOVERED_3/3"));
  assert.equal(r.memory.frozen, false);
});

test("referenceScore: 400 HBAR × $0.05 × 0.8 / $12.8 = 1.25; no debt → null", () => {
  assert.equal(referenceScore(400n * 10n ** 8n, 12_800_000n, P), score("1.25"));
  assert.equal(referenceScore(1n, 0n, P), null);
});

// Red Card Emergency (decided 2026-12-04): the pool still liquidates at the price it trusts.
test("Red Card + score < 1.1 at a non-zero price → Bench only, no approval; selling stays blocked", () => {
  const fake = prices({ protocol: ok("protocol", (P * 70n) / 100n) }); // −30%: gap > 10% → FROZEN
  const r = run(fake, loan(score("1.05")));
  assert.deepEqual([r.state, r.allowed, r.emergency], [STATE.FROZEN, ALLOWED.BENCH_EMERGENCY, true]);
  assert.ok(r.reasons.includes("RED_CARD_EMERGENCY_BENCH_ONLY"));
  const stale = run(prices({ protocol: ok("protocol", P, 4n * 3600n) }), loan(score("1.08")));
  assert.deepEqual([stale.state, stale.allowed], [STATE.FROZEN, ALLOWED.BENCH_EMERGENCY]);
  // Recovering (FROZEN by the 3-checks rule) but in danger: same rule.
  const rec = run(prices(), loan(score("1.05")), { frozen: true, validStreak: 0 });
  assert.deepEqual([rec.state, rec.allowed], [STATE.FROZEN, ALLOWED.BENCH_EMERGENCY]);
});

test("Red Card stays hands-off: score ≥ 1.1, zero price (pool blocks liquidation), unreadable price or loan", () => {
  const fake = prices({ protocol: ok("protocol", (P * 70n) / 100n) });
  assert.equal(run(fake, loan(score("1.2"))).allowed, ALLOWED.NONE);
  assert.equal(run(prices({ protocol: ok("protocol", 0n) }), loan(0n)).allowed, ALLOWED.NONE);
  assert.equal(run(prices({ protocol: fail("protocol") }), loan(score("1.05"))).allowed, ALLOWED.NONE);
  assert.equal(run(fake, { ok: false, error: "rpc" }).allowed, ALLOWED.NONE);
  assert.equal(run(fake, loan(score("1.05"), 0n)).allowed, ALLOWED.NONE); // no debt
});
