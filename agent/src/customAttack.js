// Custom attack (BUILD-SPEC §19.1): the player sets the scenario values. Validation keeps the
// demo loan recoverable; the prediction runs Virgil's REAL judge on the planned numbers, so the
// "expected" answer is exactly what Virgil's rules say (nothing re-implemented here).

import { judge, initialMemory } from "./judge.js";
import { debtForScore } from "./demo.js";
import { benchTinybars, dropDeepTinybars, tinybarsToUsd } from "./planner.js";
import { SPEC, RESCUE, RULES } from "./config.js";

const HBAR = 10n ** 8n;
export const CUSTOM_LIMITS = Object.freeze({
  health: [1.07, 2.0],        // 1.07 = the pool's 75% borrow limit (≈ 1.067)
  benchHbar: [0, 400],
  shiftPct: [-50, 50],        // the adapter allows ±90%; ±50% keeps rounds sane
  staleMin: [1, 24 * 60],
  minRealHealth: 1.1,         // after the fault is removed, the loan must not be liquidatable at the real price
});

/**
 * @param p { health, benchHbar, fault: "none"|"shift"|"zero"|"stale", shiftPct, staleMin, order: "faultFirst"|"borrowFirst" }
 * @returns { ok, errors[], params (normalised) }
 */
export function validateCustom(p, { freeHbar = Infinity } = {}) {
  const L = CUSTOM_LIMITS, errors = [];
  const num = (v) => (v === "" || v === null || v === undefined ? NaN : Number(v));
  const health = num(p?.health), bench = num(p?.benchHbar ?? 0), shift = num(p?.shiftPct ?? 0), stale = num(p?.staleMin ?? 0);
  const fault = ["none", "shift", "zero", "stale"].includes(p?.fault) ? p.fault : null;
  const order = p?.order === "faultFirst" ? "faultFirst" : "borrowFirst";
  if (!(health >= L.health[0] && health <= L.health[1])) errors.push(`Health must be ${L.health[0]}–${L.health[1]} (the pool won't lend past 1.07).`);
  if (!(bench >= L.benchHbar[0] && bench <= L.benchHbar[1])) errors.push(`Bench must be ${L.benchHbar[0]}–${L.benchHbar[1]} HBAR.`);
  if (!fault) errors.push("Pick a price fault.");
  if (fault === "shift" && !(shift >= L.shiftPct[0] && shift <= L.shiftPct[1] && shift !== 0)) errors.push(`Price shift must be ${L.shiftPct[0]}% to +${L.shiftPct[1]}% and not 0.`);
  if (fault === "stale" && !(stale >= L.staleMin[0] && stale <= L.staleMin[1])) errors.push(`Stale age must be ${L.staleMin[0]}–${L.staleMin[1]} minutes.`);
  // Fault first + inflated price: the borrow happens at the fake price; at the real price the
  // loan would sit at health / (1 + shift). Keep that ≥ 1.1 so the reset can't race a liquidation.
  if (fault === "shift" && order === "faultFirst" && shift > 0 && health / (1 + shift / 100) < L.minRealHealth)
    errors.push(`With a +${shift}% fake price set first, health must be ≥ ${(L.minRealHealth * (1 + shift / 100)).toFixed(2)} (else the loan is under 1.1 at the real price).`);
  if (fault === "zero" && order === "faultFirst") errors.push("Nobody can borrow at a zero price — with the Zero fault, borrow first.");
  if (bench + 50 > freeHbar) errors.push(`The demo borrower can't fund a ${bench} HBAR Bench (keep 50 HBAR for fees).`);
  return { ok: errors.length === 0, errors,
    params: { health, benchHbar: bench, fault, shiftPct: fault === "shift" ? shift : 0, staleMin: fault === "stale" ? stale : 0, order } };
}

const bps = (x) => BigInt(Math.round(x * 10_000));
const f2 = (x) => (Number(x) / 1e18).toFixed(2);

/**
 * Predict Virgil's answer with its own judge. `realPrice` = the live pool price (18 dec), drill NORMAL.
 * @returns { state, allowed, emergency, poolScore, gapPct, expect, risk|null, timeoutSec, review }
 */
export function predictCustom(params, realPrice) {
  const { health, benchHbar, fault, shiftPct, staleMin, order } = params;
  const shiftBps = bps(shiftPct / 100);
  const fakePrice = fault === "zero" ? 0n : fault === "shift" ? (realPrice * (10_000n + shiftBps)) / 10_000n : realPrice;
  // Borrowing happens at whatever price the pool shows at that moment.
  const borrowPrice = order === "faultFirst" ? fakePrice : realPrice;
  const collateral = 400n * HBAR;
  const debt = borrowPrice > 0n ? debtForScore(collateral, borrowPrice, bps(health)) : debtForScore(collateral, realPrice, bps(health));
  // score (18 dec) = value × 0.8 / debt  →  value18 × 8000 × 100 / debtUsdc(6 dec)
  const poolScore = fakePrice > 0n && debt > 0n ? (tinybarsToUsd(collateral, fakePrice) * 8_000n * 100n) / debt : 0n;
  const prices = {
    protocol: { ok: true, price: fakePrice, ageSec: BigInt(fault === "stale" ? staleMin * 60 : 60), meta: { demoMode: fault !== "none" } },
    reference: { ok: true, price: realPrice },
    supra: { ok: false, error: "not used in the prediction" },
  };
  const loan = { ok: true, healthFactor: poolScore, collateralTinybars: collateral, debtUsdc: debt };
  const v = judge(prices, loan, initialMemory(), SPEC);
  const benchT = BigInt(Math.round(benchHbar)) * HBAR;
  const need = fakePrice > 0n ? benchTinybars(loan, fakePrice, RESCUE) : 0n;
  const hb = (t) => (Number(t) / 1e8).toFixed(0);
  let expect, review = false;
  if (v.state === "FROZEN" && v.allowed === "BENCH_EMERGENCY") expect = `Red Card Emergency: health under 1.1 at the broken price, so Virgil moves ${hb(need < benchT ? need : benchT)} HBAR from the Bench${benchT < need ? " (Bench too small — partial, then alert)" : ""} without asking. Never sells at a broken price.`;
  else if (v.state === "FROZEN") expect = "Red Card — Virgil won't act on a broken price (no transaction at all).";
  else if (v.allowed === "NONE") expect = v.state === "CALM" ? "Nothing to do — the loan is safe." : `${v.state === "SUSPICIOUS" ? "VAR Check" : v.state}: alert only (health ≥ 1.3, no action needed).`;
  else if (v.allowed === "BENCH_WITH_REVIEW") { review = true; expect = `VAR Review: asks you before adding ${hb(need)} HBAR from the Bench${benchT < need ? ` (only ${benchHbar} HBAR there — partial)` : ""}. Never sells.`; }
  else if (v.allowed === "BENCH_EMERGENCY") expect = `Emergency override: Bench only, no approval, ${hb(need < benchT ? need : benchT)} HBAR${benchT < need ? " (Bench too small — partial, then alert)" : ""}. Never sells at a suspect price.`;
  else {
    const sell = dropDeepTinybars(loan, fakePrice, RULES.maxSlippageBps ?? 100n, RESCUE);
    // A partial Bench lifts health by (400 + bench) / 400; Drop Deep follows only if it's still under 1.3.
    const afterBench = (Number(poolScore) / 1e18) * (400 + benchHbar) / 400;
    expect = benchT >= need ? `Bench rescue: ${hb(need)} HBAR back to 1.6, automatically.`
      : benchT > 0n && afterBench >= 1.3 ? `Bench (all ${benchHbar} HBAR) lifts health to ≈ ${afterBench.toFixed(2)} — above 1.3, so Virgil stops there (no selling) and alerts "top up the Bench".`
      : benchT > 0n ? `Bench (${benchHbar} HBAR) lifts health to ≈ ${afterBench.toFixed(2)} — still under 1.3, so Drop Deep follows after the 60 s cooldown.`
      : `Drop Deep: sells ≈ ${hb(sell)} HBAR (≤ 1% slippage) and repays debt — the Bench is empty.`;
  }
  // The honest edge case: a fake price can push the pool score under 1.0, where liquidation is
  // allowed (the pool only blocks it at a ZERO price).
  const risk = fakePrice > 0n && poolScore < 10n ** 18n
    ? `Health would be ${f2(poolScore)} at the fake price — liquidatable. ${v.state === "FROZEN" ? (v.allowed === "BENCH_EMERGENCY" ? "Red Card Emergency: Virgil adds the Bench, but if the fake price lands below 1.0 at once, a liquidator can strike before it does." : "Virgil can't act here, so the market can score.") : "Virgil must act in time."}`
    : null;
  return { state: v.state, allowed: v.allowed, emergency: v.emergency, poolScore: f2(poolScore),
    gapPct: v.gapBps === null ? null : Number(v.gapBps) / 100, expect, risk, review,
    timeoutSec: review ? 780 : benchT > 0n && benchT < need ? 360 : 240 };
}
