// Virgil's run loop: checks every watched wallet on its own schedule (SPEC §9), forever.
// SPEC §16: one wallet's failure never stops the others; an unexpected error never stops
// the loop. Dependencies are injected so the loop can be tested with a fake clock.

import { nextIntervalSec, shouldWake } from "./schedule.js";
import { bandOf } from "./judge.js";

const LOAN_GLANCE_SEC = 10; // SPEC §9 loan glance

/**
 * @param deps {
 *   wallets: string[],
 *   intervals,                          // validated SPEC §9 settings
 *   tick(user) → report,                // clearance + Match Report for one wallet
 *   glance() → bigint|null,             // wake-up alarm price (SaucerSwap), null if unavailable
 *   glanceLoan(user) → bigint|null,     // (optional) loan score only, cheap; null if unreadable
 *   now() → seconds, sleep(ms),
 *   log(line), shouldStop() → boolean,
 * }
 */
export async function runLoop(deps) {
  const { wallets, intervals, tick, glance, glanceLoan, now, sleep, log, shouldStop } = deps;
  const nextAt = new Map(wallets.map((w) => [w, 0])); // check everyone immediately
  let lastReference = null;
  let nextGlanceAt = now() + 30;
  const lastBand = new Map();                       // band seen at each wallet's last full check
  let nextLoanGlanceAt = now() + LOAN_GLANCE_SEC;

  while (!shouldStop()) {
    const t = now();

    // Wake-up alarm (SPEC §9): big market move → check every wallet now.
    if (intervals.wakeOn && t >= nextGlanceAt) {
      nextGlanceAt = t + 30;
      try {
        const price = await glance();
        if (shouldWake(lastReference, price, intervals.wakePct)) {
          log(`WAKE-UP ALARM: market moved ≥ ${intervals.wakePct}% — checking all wallets now`);
          for (const w of wallets) nextAt.set(w, t);
        }
      } catch (err) {
        log(`wake-up glance failed: ${err.message}`); // not fatal
      }
    }

    // Loan glance (SPEC §9): a wallet not due for a while gets a cheap score read; if its band
    // changed (e.g. someone borrowed more), check it now instead of waiting up to 15 min.
    if (glanceLoan && t >= nextLoanGlanceAt) {
      nextLoanGlanceAt = t + LOAN_GLANCE_SEC;
      for (const w of wallets) {
        if (shouldStop()) break;
        if (nextAt.get(w) - t <= LOAN_GLANCE_SEC || !lastBand.has(w)) continue; // due soon anyway
        try {
          const score = await glanceLoan(w);
          if (score === null || score === undefined) continue;
          const band = bandOf(score);
          if (band !== lastBand.get(w)) {
            log(`LOAN GLANCE: ${w.slice(0, 10)}… band ${lastBand.get(w)} → ${band} — checking now`);
            nextAt.set(w, now());
          }
        } catch (err) {
          log(`loan glance failed for ${w.slice(0, 10)}…: ${err.message}`); // not fatal
        }
      }
    }

    // Due wallets, one at a time, isolated from each other.
    for (const w of wallets) {
      if (shouldStop()) break;
      if (now() < nextAt.get(w)) continue;
      let report = null;
      try {
        report = await tick(w);
        if (report?.prices?.reference?.ok) lastReference = report.prices.reference.price;
        if (report?.verdict?.band) lastBand.set(w, report.verdict.band);
      } catch (err) {
        log(`ERROR checking ${w}: ${err.message} — will retry`); // SPEC §16: isolated
      }
      const wait = nextIntervalSec(report, intervals);
      nextAt.set(w, now() + wait);
      log(`${w.slice(0, 10)}… ${report?.verdict?.state ?? "NO_VERDICT"} → next check in ${wait}s`);
    }

    await sleep(1_000);
  }
}
