import { test } from "node:test";
import assert from "node:assert/strict";
import { validateCustom, predictCustom } from "../src/customAttack.js";
import { judgeRound, observe, emptySeen } from "../src/game.js";

const P = 4632n * 10n ** 13n; // $0.04632
const predict = (p) => { const v = validateCustom(p); assert.ok(v.ok, v.errors.join("; ")); return predictCustom(v.params, P); };
const n = (x) => `n:${BigInt(Math.round(x * 1e6)) * 10n ** 12n}`;

test("validation: ranges, zero price needs borrow-first, inflated price can't hide a real-price shortfall, funds", () => {
  assert.equal(validateCustom({ health: 1.05, benchHbar: 0, fault: "none" }).ok, false);
  assert.equal(validateCustom({ health: 1.3, benchHbar: 500, fault: "none" }).ok, false);
  assert.equal(validateCustom({ health: 1.3, benchHbar: 0, fault: "shift", shiftPct: 0 }).ok, false);
  assert.match(validateCustom({ health: 1.3, benchHbar: 0, fault: "zero", order: "faultFirst" }).errors[0], /zero price/);
  assert.match(validateCustom({ health: 1.1, benchHbar: 0, fault: "shift", shiftPct: 20, order: "faultFirst" }).errors[0], /≥ 1.32/);
  assert.match(validateCustom({ health: 1.3, benchHbar: 300, fault: "none" }, { freeHbar: 200 }).errors[0], /can't fund/);
});

test("prediction uses Virgil's own judge and matches the scenario numbers", () => {
  const b = predict({ health: 1.33, benchHbar: 210, fault: "shift", shiftPct: -5 });
  assert.deepEqual([b.state, b.allowed, b.review, b.poolScore], ["SUSPICIOUS", "BENCH_WITH_REVIEW", true, "1.26"]);
  assert.match(b.expect, /107 HBAR/);
  assert.match(predict({ health: 1.25, benchHbar: 0, fault: "none" }).expect, /Drop Deep: sells ≈ 114 HBAR/);
  const f = predict({ health: 1.09, benchHbar: 210, fault: "shift", shiftPct: -5, order: "faultFirst" });
  assert.deepEqual([f.allowed, f.poolScore], ["BENCH_EMERGENCY", "1.09"]);
  assert.equal(predict({ health: 1.4, benchHbar: 210, fault: "zero" }).state, "FROZEN");
  assert.equal(predict({ health: 1.4, benchHbar: 210, fault: "stale", staleMin: 180 }).state, "FROZEN");
  assert.equal(predict({ health: 1.6, benchHbar: 210, fault: "shift", shiftPct: 4 }).allowed, "NONE"); // alert only
  // Partial Bench: found live (2026-12-04) — 50 HBAR lifts 1.20 → 1.35, so Virgil stops (no Drop Deep).
  assert.match(predict({ health: 1.2, benchHbar: 50, fault: "none" }).expect, /≈ 1.35 — above 1.3, so Virgil stops there/);
  assert.match(predict({ health: 1.1, benchHbar: 20, fault: "none" }).expect, /still under 1.3, so Drop Deep follows/);
});

test("the honest edge case: a > 10% fake drop straight under 1.0 is liquidatable before anyone can act", () => {
  const r = predict({ health: 1.3, benchHbar: 210, fault: "shift", shiftPct: -30 });
  assert.deepEqual([r.state, r.poolScore, r.allowed], ["FROZEN", "0.91", "BENCH_EMERGENCY"]);
  assert.match(r.expect, /Red Card Emergency/);
  assert.match(r.risk, /liquidator can strike/);
  // Bench empty: nothing Virgil can do.
  assert.match(predict({ health: 1.3, benchHbar: 0, fault: "shift", shiftPct: -30 }).expect, /Red Card Emergency/);
  // A fake drop that lands between 1.0 and 1.1: Virgil adds the Bench (closes the gap found 2026-12-04).
  const mid = predict({ health: 1.5, benchHbar: 210, fault: "shift", shiftPct: -30 });
  assert.deepEqual([mid.state, mid.allowed, mid.poolScore], ["FROZEN", "BENCH_EMERGENCY", "1.05"]);
  // …and the game scores it as a goal if the pool score really goes under 1.0 at a non-zero price.
  let s = emptySeen();
  s = observe(s, { time: 1, verdict: { state: "FROZEN", allowed: "NONE", score: n(0.91), demoMode: true }, loan: { poolPrice: n(0.0324) } }, 0);
  assert.equal(judgeRound("custom", s).result, "GOAL");
});

test("custom rounds end on a confirmed rescue, a decided review, or 3 checks of holding", () => {
  const snap = (t, state, allowed, extra = {}) => ({ time: t, verdict: { state, allowed, score: n(1.4) }, ...extra });
  let s = emptySeen();
  for (const t of [1, 2]) s = observe(s, snap(t, "SUSPICIOUS", "NONE"), 0);
  assert.equal(judgeRound("custom", s), null);
  s = observe(s, snap(3, "SUSPICIOUS", "NONE"), 0);
  assert.equal(judgeRound("custom", s).result, "SAVE");
  let r = emptySeen();
  r = observe(r, snap(1, "REAL_DROP", "CLEARANCE", { action: { sent: true, kind: "DROP_DEEP", txHash: "0x1", scoreAfter: n(1.6) } }), 0);
  assert.match(judgeRound("custom", r).note, /Drop Deep/);
});
