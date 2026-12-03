// Check scheduling (SPEC §9): how long until the next check of a wallet, plus the
// wake-up alarm. PURE functions — the loop supplies the clock.

import { INTERVALS } from "./config.js";
import { gapBps } from "./units.js";

/**
 * Validate interval settings against SPEC §9 ranges. Throws (startup is the only allowed exit, §16).
 * @param s { calm, watch, pressure, frozen, wakePct, wakeOn }  seconds / percent
 */
export function validateIntervals(s) {
  for (const k of ["calm", "watch", "pressure", "frozen", "wakePct"]) {
    const { min, max } = INTERVALS[k];
    if (!Number.isFinite(s[k]) || s[k] < min || s[k] > max) {
      throw new Error(`Interval ${k}=${s[k]} outside allowed range ${min}–${max}`);
    }
  }
  if (s.calm >= 60 * 60 && !s.wakeOn) throw new Error("CALM interval of 1 h requires the wake-up alarm (SPEC §9)");
  return s;
}

export function defaultIntervals() {
  return {
    calm: INTERVALS.calm.default, watch: INTERVALS.watch.default,
    pressure: INTERVALS.pressure.default, frozen: INTERVALS.frozen.default,
    wakePct: INTERVALS.wakePct.default, wakeOn: true,
  };
}

/**
 * Seconds until the next check, from the last report (SPEC §9).
 * FROZEN → frozen · REAL_DROP/SUSPICIOUS → pressure · after an action → pressure
 * (the rescue is re-checked soon) · CALM in the Watch zone → watch · otherwise → calm.
 */
export function nextIntervalSec(report, s) {
  const v = report?.verdict;
  if (!v) return s.frozen; // nothing judged (e.g. blocked by unconfirmed tx) → check again soon
  if (report.action?.sent) return s.pressure;
  if (v.state === "FROZEN") return s.frozen;
  if (v.state === "REAL_DROP" || v.state === "SUSPICIOUS") return s.pressure;
  if (v.band === "WATCH") return s.watch;
  return s.calm;
}

/**
 * Loan glance (SPEC §9): should a wallet that isn't due soon be checked NOW?
 * @param last   { band, demoMode, state } from the wallet's last full check
 * @param glance { band, priceUpdatedAt, demoMode } from one cheap pool read
 * @returns a reason string, or null (no check needed)
 */
export function glanceReason(last, glance, nowSec, maxPriceAgeSec) {
  if (!last || !glance) return null;
  if (glance.band !== last.band) return `band ${last.band} → ${glance.band}`;
  if (glance.demoMode !== last.demoMode) return `drill ${glance.demoMode ? "switched on" : "switched off"}`;
  const age = nowSec - Number(glance.priceUpdatedAt ?? 0);
  if (last.state !== "FROZEN" && glance.priceUpdatedAt != null && age > maxPriceAgeSec) return `pool price is stale (${age}s old)`;
  return null;
}

/** Wake-up alarm (SPEC §9): has the market moved ≥ wakePct since the last full check? */
export function shouldWake(lastReferencePrice, glancePrice, wakePct) {
  if (!lastReferencePrice || !glancePrice) return false;
  const g = gapBps(glancePrice, lastReferencePrice);
  return g !== null && g >= BigInt(Math.round(wakePct * 100));
}
