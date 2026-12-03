// Discipline Rules (SPEC §8): may Virgil execute this action now, and how much?
// PURE: takes the verdict, the planned amount, the wallet's history and the time.
//
//   checkRules({ verdict, amountUsd, history, agentBalanceTinybars, now, rules })
//     → { decision: "EXECUTE" | "NEEDS_REVIEW" | "BLOCKED", amountUsd, capped, reason }
//
// amountUsd may come back SMALLER than asked (per-action or daily cap). The caller then
// does a partial rescue and, after the cooldown, tries again (SPEC §7).

import { ALLOWED } from "./judge.js";

export const DECISION = Object.freeze({
  EXECUTE: "EXECUTE",
  NEEDS_REVIEW: "NEEDS_REVIEW", // VAR Review: ask the human; no answer within timeout = no action
  BLOCKED: "BLOCKED",
});

const DAY_SEC = 24 * 60 * 60;

/** USD spent by this wallet in the last 24 h (rolling, SPEC §8). */
export function spentLast24h(history, now) {
  return (history?.actions ?? [])
    .filter((a) => now - a.time < DAY_SEC)
    .reduce((sum, a) => sum + BigInt(a.usd), 0n);
}

const min = (a, b) => (a < b ? a : b);

/**
 * @param verdict  judge() output (uses .allowed and .emergency)
 * @param amountUsd planned action value, USD 18 decimals, at the cap price
 * @param history  { actions: [{ time, usd }], lastActionAt } for this wallet (saved state)
 * @param agentBalanceTinybars agent wallet HBAR (pays the fees)
 * @param now      unix seconds (number)
 * @param rules    RULES from config.js
 */
export function checkRules({ verdict, amountUsd, history, agentBalanceTinybars, now, rules, approval = null }) {
  const blocked = (reason) => ({ decision: DECISION.BLOCKED, amountUsd: 0n, capped: false, reason });

  // 1. Is any action allowed by the state at all?
  if (verdict.allowed === ALLOWED.NONE) return blocked(`STATE_${verdict.state}_ALLOWS_NONE`);
  if (amountUsd <= 0n) return blocked("NOTHING_TO_DO");

  // 2. Cooldown between Clearances (SPEC §7).
  if (history?.lastActionAt && now - history.lastActionAt < rules.cooldownSec) {
    return blocked(`COOLDOWN_${rules.cooldownSec - (now - history.lastActionAt)}s_LEFT`);
  }

  // 3. Fees: the agent must be able to pay (SPEC §8 low-fee alert).
  if (agentBalanceTinybars < rules.lowFeeTinybars) return blocked("AGENT_LOW_FEES");

  // 4. Caps: per action, then rolling 24 h (applies to Emergency too).
  const remainingToday = rules.maxPerDayUsd - spentLast24h(history, now);
  if (remainingToday <= 0n) return blocked("DAILY_CAP_REACHED");
  const allowedUsd = min(amountUsd, min(rules.maxPerActionUsd, remainingToday));
  const capped = allowedUsd < amountUsd;

  // 5. Who has to approve?
  // A valid human approval (review.js) turns NEEDS_REVIEW into EXECUTE, capped at the approved amount.
  const approved = (reason) => {
    const usd = min(allowedUsd, approval.amountUsd);
    return { decision: DECISION.EXECUTE, amountUsd: usd, capped: usd < amountUsd, reason: "APPROVED_BY_USER", approvalId: approval.id, wouldHaveBeen: reason };
  };
  if (verdict.allowed === ALLOWED.BENCH_WITH_REVIEW) {
    if (approval) return approved("SUSPICIOUS_PRICES_NEED_REVIEW");
    return { decision: DECISION.NEEDS_REVIEW, amountUsd: allowedUsd, capped, reason: "SUSPICIOUS_PRICES_NEED_REVIEW" };
  }
  if (verdict.allowed === ALLOWED.BENCH_EMERGENCY) {
    return { decision: DECISION.EXECUTE, amountUsd: allowedUsd, capped, reason: "EMERGENCY_OVERRIDE" };
  }
  // CLEARANCE (REAL_DROP)
  if (!verdict.emergency && allowedUsd > rules.reviewAboveUsd) {
    if (approval) return approved("ABOVE_REVIEW_THRESHOLD");
    return { decision: DECISION.NEEDS_REVIEW, amountUsd: allowedUsd, capped, reason: "ABOVE_REVIEW_THRESHOLD" };
  }
  return {
    decision: DECISION.EXECUTE, amountUsd: allowedUsd, capped,
    reason: verdict.emergency ? "EMERGENCY_OVERRIDE" : "WITHIN_AUTO_LIMIT",
  };
}
