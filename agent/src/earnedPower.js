// Earned Power (SPEC §18.5): Virgil's spending limits follow its record. DOWN-ONLY automatically.
//   Veteran  $200 / $600   owner only
//   Starter  $100 / $300   default; owner can restore
//   Rookie    $50 / $150   automatic after a failed/unconfirmed rescue or a FALSE_ALARM verdict
// Going up always needs the owner's signature (a hacked agent key can't raise its own limits).
// The VAR Review threshold ($50) never changes. Every demo action is $5–$10: under Rookie limits.

import { ethers } from "ethers";

export const LEVELS = Object.freeze({
  VETERAN: { name: "Veteran", rank: 3, mulBps: 20_000n },
  STARTER: { name: "Starter", rank: 2, mulBps: 10_000n },
  ROOKIE: { name: "Rookie", rank: 1, mulBps: 5_000n },
});
export const DEFAULT_LEVEL = "STARTER";
const BELOW = { VETERAN: "STARTER", STARTER: "ROOKIE", ROOKIE: "ROOKIE" };
export const RAISE_MAX_AGE_SEC = 10 * 60; // an owner raise must be used within 10 minutes

export function emptyPower(now = 0) {
  return { level: DEFAULT_LEVEL, since: now, history: [] };
}

/** Effective Discipline Rules: the caps × the level (SPEC §18.5). Only the caps change. */
export function effectiveRules(rules, level = DEFAULT_LEVEL) {
  const m = (LEVELS[level] ?? LEVELS.ROOKIE).mulBps; // unknown level → the tightest
  return Object.freeze({
    ...rules,
    maxPerActionUsd: (rules.maxPerActionUsd * m) / 10_000n,
    maxPerDayUsd: (rules.maxPerDayUsd * m) / 10_000n,
  });
}

/**
 * Should this Clearance report demote Virgil? (PURE)
 * A failed or unconfirmed rescue counts; a partial one does not — a Bench that was too small, or a
 * Discipline-Rules cap, is the plan working as designed, not a mistake.
 * @returns reason string or null
 */
export function demotionReason(report) {
  const alerts = report?.alerts ?? [];
  const failed = alerts.find((a) => /^(BENCH|DROP_DEEP)_FAILED/.test(a));
  if (failed) return failed.split(":")[0];
  const a = report?.action;
  if (!a?.sent) return null;
  if (!a.mirror?.confirmed) return "TX_NOT_CONFIRMED_ON_MIRROR";
  const partial = report.decision?.capped || alerts.includes("BENCH_LOW_TOP_UP");
  if (!a.rescueConfirmed && !partial) return "RESCUE_NOT_CONFIRMED";
  return null;
}

/** Move one level down (never below Rookie). Returns { power, changed }. */
export function demote(power, reason, now) {
  const from = power.level;
  const to = BELOW[from] ?? "ROOKIE";
  const entry = { time: now, from, to, reason, by: "auto" };
  if (to === from) return { power: { ...power, history: [...power.history, { ...entry, note: "already the lowest level" }].slice(-50) }, changed: false };
  return { power: { level: to, since: now, history: [...power.history, entry].slice(-50) }, changed: true };
}

// ── Owner raise: a signed message, checked against the owner's address ──
export const raiseMessage = ({ level, issuedAt, agent }) =>
  `Virgil Earned Power\nSet level: ${level}\nAgent: ${agent.toLowerCase()}\nIssued at: ${issuedAt}`;

/** Owner side (npm run level): sign a level change with the owner (operator) key. */
export async function signRaise(ownerWallet, { level, agent, issuedAt }) {
  if (!LEVELS[level]) throw new Error(`unknown level ${level} (VETERAN, STARTER, ROOKIE)`);
  return { level, agent, issuedAt, signature: await ownerWallet.signMessage(raiseMessage({ level, issuedAt, agent })) };
}

/**
 * Agent side: accept a level change only with a valid, fresh owner signature for THIS agent,
 * newer than the last change (no replay). Returns { ok, power?, error? } (PURE apart from ecrecover).
 */
export function applyRaise(power, raise, { owner, agent, now }) {
  try {
    if (!LEVELS[raise?.level]) return { ok: false, error: "unknown level" };
    if (String(raise.agent).toLowerCase() !== agent.toLowerCase()) return { ok: false, error: "signed for another agent" };
    const age = now - Number(raise.issuedAt);
    if (!(age >= -60 && age <= RAISE_MAX_AGE_SEC)) return { ok: false, error: "expired or from the future" };
    if (Number(raise.issuedAt) <= Number(power.since)) return { ok: false, error: "older than the current level (replay)" };
    const signer = ethers.verifyMessage(raiseMessage(raise), raise.signature);
    if (signer.toLowerCase() !== owner.toLowerCase()) return { ok: false, error: "not signed by the owner" };
    const entry = { time: now, from: power.level, to: raise.level, reason: "OWNER_SET", by: "owner" };
    return { ok: true, power: { level: raise.level, since: Number(raise.issuedAt), history: [...power.history, entry].slice(-50) } };
  } catch (e) {
    return { ok: false, error: `bad signature: ${e.shortMessage ?? e.message}` };
  }
}

export const levelName = (level) => (LEVELS[level] ?? LEVELS.ROOKIE).name;
