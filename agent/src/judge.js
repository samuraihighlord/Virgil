// The judge: turns prices + one loan into ONE state (SPEC §4, §5, §6).
//
// PURE function: no network, no clock, no randomness. Same inputs → same output,
// so every demo scenario can be tested offline. It never picks amounts or sends
// transactions — that's the actions + Discipline Rules layer.
//
//   judge(prices, loan, memory, spec) → { state, allowed, emergency, band, gapBps,
//                                         supraGapBps, refScore, demoMode, reasons, memory }

import { gapBps, ONE } from "./units.js";

export const STATE = Object.freeze({
  FROZEN: "FROZEN",         // Red Card
  SUSPICIOUS: "SUSPICIOUS", // VAR Check
  REAL_DROP: "REAL_DROP",   // Under Pressure
  CALM: "CALM",             // Holding the Line
});

export const ALLOWED = Object.freeze({
  NONE: "NONE",
  BENCH_WITH_REVIEW: "BENCH_WITH_REVIEW", // add collateral, only after human approval
  BENCH_EMERGENCY: "BENCH_EMERGENCY",     // add collateral without approval (score < 1.1)
  CLEARANCE: "CLEARANCE",                 // Bench, then Drop Deep (SPEC §7)
});

// Score thresholds (SPEC §5), 18 decimals.
export const SCORE = Object.freeze({
  HOLDING: (15n * ONE) / 10n,  // 1.5
  ACT: (13n * ONE) / 10n,      // 1.3
  EMERGENCY: (11n * ONE) / 10n,// 1.1
  CONCEDED: ONE,               // 1.0
});

const FUTURE_TOLERANCE_SEC = 60n;  // timestamps > 60 s in the future = broken data
const VALID_CHECKS_TO_EXIT = 3;    // FROZEN exit rule (SPEC §6)
const LT_BPS = 8_000n;             // liquidation threshold 80% (SPEC §2)

/** A fresh memory for a wallet Virgil has never judged. */
export function initialMemory() {
  return { frozen: false, validStreak: 0 };
}

/** Score band for check intervals (SPEC §6, §9). */
export function bandOf(score) {
  if (score < SCORE.CONCEDED) return "CONCEDED";
  if (score < SCORE.EMERGENCY) return "EMERGENCY";
  if (score < SCORE.ACT) return "ACT";
  if (score < SCORE.HOLDING) return "WATCH";
  return "HOLDING";
}

/**
 * Reference score: the same formula as the pool, but at the reference price (logged only).
 * collateral tinybars(8) × price(18) / 1e8 → USD(18); × 80%; ÷ debt USD(18) → score(18).
 */
export function referenceScore(collateralTinybars, debtUsdc, refPrice) {
  if (debtUsdc === 0n) return null;
  const valueUsd = (collateralTinybars * refPrice) / 10n ** 8n;
  return (valueUsd * LT_BPS * ONE) / (10_000n * debtUsdc * 10n ** 12n);
}

/**
 * Judge one loan.
 * @param prices  { protocol, reference, supra } reader results (see readers/result.js)
 * @param loan    { ok, healthFactor, collateralTinybars, debtUsdc, error } from the pool (18-dec score)
 * @param memory  { frozen, validStreak } from the previous check of this wallet
 * @param spec    SPEC numbers from config.js
 */
export function judge(prices, loan, memory, spec) {
  const { protocol, reference, supra } = prices;
  const reasons = [];
  const frozenFaults = [];   // anything here → FROZEN
  const suspicious = [];     // anything here → SUSPICIOUS

  // ── 1. Can we read the loan and the protocol price at all? (SPEC §16) ──
  if (!loan?.ok) frozenFaults.push(`LOAN_UNREADABLE${loan?.error ? `: ${loan.error}` : ""}`);
  if (!protocol.ok) frozenFaults.push(`PROTOCOL_UNREADABLE: ${protocol.error}`);

  // ── 2. Is the protocol price broken? (SPEC §4.5) ──
  if (protocol.ok) {
    if (protocol.price <= 0n) frozenFaults.push("PROTOCOL_PRICE_ZERO");
    if (protocol.ageSec > BigInt(spec.chainlinkMaxAgeSec)) frozenFaults.push(`PROTOCOL_STALE_${protocol.ageSec}s`);
    if (protocol.ageSec < -FUTURE_TOLERANCE_SEC) frozenFaults.push("PROTOCOL_FUTURE_TIMESTAMP");
  }

  // ── 3. Main witness: SaucerSwap (SPEC §4.1) ──
  if (!reference.ok) suspicious.push(`REFERENCE_UNAVAILABLE: ${reference.error}`);

  // ── 4. Gap protocol vs reference (SPEC §4.4) ──
  let gap = null;
  if (protocol.ok && reference.ok && protocol.price > 0n) {
    gap = gapBps(protocol.price, reference.price);
    if (gap > spec.frozenGapBps) frozenFaults.push(`GAP_${gap}bps_OVER_${spec.frozenGapBps}`);
    else if (gap > spec.agreeGapBps) suspicious.push(`GAP_${gap}bps_OVER_${spec.agreeGapBps}`);
  }

  // ── 5. Coarse witness: Supra (SPEC §4.2) — optional ──
  let supraGap = null;
  if (!supra.ok) {
    reasons.push("SUPRA_SKIPPED_UNAVAILABLE");
  } else if (supra.ageSec > BigInt(spec.supraMaxAgeSec)) {
    reasons.push(`SUPRA_SKIPPED_STALE_${supra.ageSec}s`);
  } else if (reference.ok) {
    supraGap = gapBps(supra.price, reference.price);
    if (supraGap > spec.supraCoarseGapBps) suspicious.push(`SUPRA_DISAGREES_${supraGap}bps`);
  }

  // ── 6. Raw state from this check alone (priority FROZEN > SUSPICIOUS > REAL_DROP > CALM) ──
  const score = loan?.ok ? loan.healthFactor : null;
  const hasDebt = loan?.ok && loan.debtUsdc > 0n;
  let state;
  if (frozenFaults.length) state = STATE.FROZEN;
  else if (suspicious.length) state = STATE.SUSPICIOUS;
  else if (hasDebt && score < SCORE.ACT) state = STATE.REAL_DROP;
  else state = STATE.CALM;
  reasons.unshift(...frozenFaults, ...suspicious);

  // ── 7. FROZEN exit rule: 3 valid checks in a row (SPEC §6) ──
  let nextMemory;
  if (state === STATE.FROZEN) {
    nextMemory = { frozen: true, validStreak: 0 };
  } else if (memory?.frozen) {
    const streak = (memory.validStreak ?? 0) + 1;
    if (streak < VALID_CHECKS_TO_EXIT) {
      reasons.push(`RECOVERING_${streak}/${VALID_CHECKS_TO_EXIT}`, `WOULD_BE_${state}`);
      state = STATE.FROZEN;
      nextMemory = { frozen: true, validStreak: streak };
    } else {
      reasons.push(`RECOVERED_${streak}/${VALID_CHECKS_TO_EXIT}`);
      nextMemory = { frozen: false, validStreak: 0 };
    }
  } else {
    nextMemory = { frozen: false, validStreak: 0 };
  }

  // ── 8. What may Virgil do? (SPEC §6, §8) ──
  let allowed = ALLOWED.NONE;
  let emergency = false;
  if (hasDebt && state === STATE.SUSPICIOUS && score < SCORE.ACT) {
    emergency = score < SCORE.EMERGENCY;
    allowed = emergency ? ALLOWED.BENCH_EMERGENCY : ALLOWED.BENCH_WITH_REVIEW;
  } else if (hasDebt && state === STATE.REAL_DROP) {
    emergency = score < SCORE.EMERGENCY;
    allowed = ALLOWED.CLEARANCE;
  } else if (hasDebt && state === STATE.FROZEN && protocol.ok && protocol.price > 0n && score > 0n && score < SCORE.EMERGENCY) {
    // Red Card Emergency (SPEC §6, decided 2026-12-04): the pool still liquidates at the price it
    // trusts, even a broken one. Below 1.1 at a NON-ZERO price, the Bench may move in (it sells
    // nothing, it's the borrower's own HBAR into their own loan). Selling stays blocked. At a zero
    // price the pool already blocks liquidation, so Virgil still does nothing.
    emergency = true;
    allowed = ALLOWED.BENCH_EMERGENCY;
    reasons.push("RED_CARD_EMERGENCY_BENCH_ONLY");
  }
  if (!hasDebt && loan?.ok) reasons.push("NO_DEBT");

  return {
    state,
    allowed,
    emergency,
    band: score === null ? null : bandOf(score),
    score,
    refScore: loan?.ok && reference.ok ? referenceScore(loan.collateralTinybars, loan.debtUsdc, reference.price) : null,
    gapBps: gap,
    supraGapBps: supraGap,
    demoMode: Boolean(protocol.meta?.demoMode),
    reasons,
    memory: nextMemory,
  };
}
