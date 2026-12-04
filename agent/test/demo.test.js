import { test } from "node:test";
import assert from "node:assert/strict";
import { BASELINE, planReset, planToScore, debtForScore, scoreBpsOf, hbarNeeded } from "../src/demo.js";
import { benchTinybars, dropDeepTinybars } from "../src/planner.js";
import { RESCUE } from "../src/config.js";

const HBAR = 10n ** 8n;
const P = 476n * 10n ** 14n;               // $0.0476
const base = () => ({ collateralTinybars: 400n * HBAR, debtUsdc: debtForScore(400n * HBAR, P, 15_000n),
  benchTinybars: 210n * HBAR, poolPrice: P });
const ops = (steps) => steps.map((s) => s.op);
const near = (a, b, tol) => assert.ok((a > b ? a - b : b - a) <= tol, `${a} vs ${b}`);

// Replay a plan on a loan, checking the score never drops below the target on the way.
function apply(loan, steps, floorBps) {
  const l = { ...loan };
  for (const s of steps) {
    if (s.op === "benchWithdraw") l.benchTinybars -= s.amount;
    if (s.op === "benchDeposit") l.benchTinybars += s.amount;
    if (s.op === "deposit") l.collateralTinybars += s.amount;
    if (s.op === "withdraw") l.collateralTinybars -= s.amount;
    if (s.op === "borrow") l.debtUsdc += s.amount;
    if (s.op === "repay") l.debtUsdc -= s.amount;
    const sc = scoreBpsOf(l.collateralTinybars, l.debtUsdc, l.poolPrice);
    if (floorBps && sc !== null) assert.ok(sc >= floorBps - 50n, `score dipped to ${sc} after ${s.op}`);
  }
  return l;
}

test("baseline debt matches the build spec (213.3 × p USD ≈ $10.15)", () => {
  near(debtForScore(400n * HBAR, P, 15_000n), 10_154_666n, 1n);
  assert.deepEqual(planReset(base()), []);
});

test("reset after each attack returns to the baseline without a score dip", () => {
  const after = {
    A: { ...base(), collateralTinybars: 512n * HBAR, benchTinybars: 98n * HBAR, debtUsdc: debtForScore(400n * HBAR, P, 12_500n) },
    F: { ...base(), collateralTinybars: 587n * HBAR, benchTinybars: 23n * HBAR, debtUsdc: debtForScore(400n * HBAR, P, 10_900n) },
    D: { ...base(), collateralTinybars: 286n * HBAR, benchTinybars: 0n, debtUsdc: 5_000_000n },
    empty: { collateralTinybars: 0n, debtUsdc: 0n, benchTinybars: 0n, poolPrice: P },
  };
  for (const [name, loan] of Object.entries(after)) {
    const steps = planReset(loan);
    const end = apply(loan, steps, name === "empty" ? null : 15_000n);
    assert.equal(end.collateralTinybars, BASELINE.collateralTinybars, name);
    assert.equal(end.benchTinybars, BASELINE.benchTinybars, name);
    near(scoreBpsOf(end.collateralTinybars, end.debtUsdc, P), 15_000n, 2n);
  }
  assert.deepEqual(ops(planReset(after.F)), ["repay", "withdraw", "benchDeposit"]);
  assert.deepEqual(ops(planReset(after.D)), ["deposit", "borrow", "benchDeposit"]);
});

test("attack sizes from the baseline match the build spec (A 112, B 107, F 187, D 114 HBAR)", () => {
  const at = (score, price = P) => { const l = base(); return apply(l, planToScore({ ...l, poolPrice: price }, score)); };
  const hb = (t) => Number(t) / 1e8;
  near(hb(benchTinybars(at(12_500n), P, RESCUE)), 112, 0.1);
  const fake = (P * 9_500n) / 10_000n;   // drill −5%
  const b = at(13_300n);                   // borrow to 1.33 at the real price, then the drill
  near(hb(benchTinybars(b, fake, RESCUE)), 106.5, 0.2);
  const f = at(10_900n, fake);             // drill first, then borrow to 1.09 at the fake price
  near(hb(benchTinybars(f, fake, RESCUE)), 187.2, 0.2);
  near(hb(dropDeepTinybars(at(12_500n), P, 100n, RESCUE)), 114.3, 0.2);
  assert.ok(187n * HBAR < BASELINE.benchTinybars); // the Bench covers the biggest attack
});

test("HBAR needed counts what the plan frees first; zero price is refused", () => {
  assert.equal(hbarNeeded([{ op: "deposit", amount: 114n * HBAR }, { op: "benchDeposit", amount: 210n * HBAR }]), 329n * HBAR);
  assert.equal(hbarNeeded([{ op: "withdraw", amount: 187n * HBAR }, { op: "benchDeposit", amount: 187n * HBAR }]), 5n * HBAR);
  assert.throws(() => planReset({ ...base(), poolPrice: 0n }), /NORMAL/);
});
