// Public referee feed (SPEC §17.1) + public track record (SPEC §17.2).
// Golden rule (§17): this module only READS price checks Virgil already made and PUBLISHES.
// It never changes a state, an action, an amount, a threshold or a Discipline Rule.
// Pure functions here; virgil.js queues the messages in the same durable outbox as the Match Report.

import { gapBps } from "./units.js";

export const FEED = Object.freeze({ OK: "OK", SUSPECTED: "FAULT_SUSPECTED", CONFIRMED: "FAULT_CONFIRMED" });
export const VERDICT = Object.freeze({ CORRECT: "CORRECT", FALSE_ALARM: "FALSE_ALARM", UNRESOLVED: "UNRESOLVED" });
const OK_CHECKS_TO_CLEAR = 3;      // same rule as the FROZEN exit (SPEC §6)
export const FOLLOW_UP_SEC = 600;  // verdict 10 min after each published fault (SPEC §17.2)
const AGREE_BPS = 200n;            // "within 2%"

const price6 = (p) => (p === null || p === undefined ? null : Number(p) / 1e18);
const pct = (bps) => (bps === null ? null : Number(bps) / 100);

/**
 * What one price check says about the PROTOCOL ORACLE (not about Virgil's own data).
 * @returns { feed, gap } | { skip: reason }   — skipped checks are never published (§17.1)
 */
export function observeFeed(prices, spec) {
  const { protocol, reference, supra } = prices;
  if (!protocol?.ok) return { skip: "PROTOCOL_UNREADABLE" };              // RPC error: Virgil's problem
  if (protocol.meta?.demoMode) return { skip: "DEMO" };                    // drills are never published
  if (protocol.price <= 0n || protocol.ageSec > BigInt(spec.chainlinkMaxAgeSec))
    return { feed: FEED.CONFIRMED, gap: null };                            // zero/negative/stale: no witness needed
  if (!reference?.ok) return { skip: "REFERENCE_UNAVAILABLE" };            // main witness invalid (§4.1)
  if (supra?.ok && supra.ageSec <= BigInt(spec.supraMaxAgeSec) &&
      gapBps(supra.price, reference.price) > spec.supraCoarseGapBps) return { skip: "SUPRA_DISAGREES" }; // §4.2 failed
  const gap = gapBps(protocol.price, reference.price);
  if (gap > spec.frozenGapBps) return { feed: FEED.CONFIRMED, gap };
  if (gap > spec.agreeGapBps) return { feed: FEED.SUSPECTED, gap };
  return { feed: FEED.OK, gap };
}

export const initialFeed = () => ({ state: FEED.OK, since: null, okStreak: 0 });

/**
 * Advance the feed state with one check. One message per feed STATE CHANGE only.
 * @returns { memory, message|null }
 */
export function stepFeed(memory, prices, spec, nowSec) {
  const m = { ...(memory ?? initialFeed()) };
  const o = observeFeed(prices, spec);
  if (o.skip) { if (m.state !== FEED.OK) m.okStreak = 0; return { memory: m, message: null, observation: o }; }
  let next = null;
  if (o.feed === FEED.OK) {
    if (m.state !== FEED.OK) { m.okStreak += 1; if (m.okStreak >= OK_CHECKS_TO_CLEAR) next = FEED.OK; }
  } else {
    m.okStreak = 0;
    if (o.feed !== m.state) next = o.feed;
  }
  if (!next) return { memory: m, message: null, observation: o };
  m.state = next; m.since = nowSec; m.okStreak = 0;
  const message = {
    v: 1, type: "ALERT", time: new Date(nowSec * 1000).toISOString(), feed: "HBAR/USD", protocolOracle: "chainlink",
    state: next, gapPct: pct(o.gap),
    prices: { chainlink: price6(prices.protocol?.price), saucerswap: prices.reference?.ok ? price6(prices.reference.price) : null,
      supra: prices.supra?.ok ? price6(prices.supra.price) : null },
    since: new Date(nowSec * 1000).toISOString(),
  };
  // A fault gets a follow-up verdict 10 min later (§17.2); r and p are kept exactly (strings, 18 dec).
  const followUp = next === FEED.OK ? null : {
    eventTime: message.time, dueAt: nowSec + FOLLOW_UP_SEC, gapPct: message.gapPct,
    r: prices.reference?.ok ? String(prices.reference.price) : null, p: String(prices.protocol.price),
  };
  return { memory: m, message, followUp, observation: o };
}

/**
 * Track-record verdict (§17.2): r = reference at the event, p = protocol price at the event,
 * rNow = reference now (from one price-only read). Pure.
 */
export function verdictFor(followUp, rNow) {
  const r = followUp.r === null ? null : BigInt(followUp.r), p = BigInt(followUp.p);
  if (r === null || rNow === null || rNow === undefined || r <= 0n) return VERDICT.UNRESOLVED;
  const nearR = gapBps(rNow, r) <= AGREE_BPS;
  const nearP = p > 0n && gapBps(rNow, p) <= AGREE_BPS;
  if (nearR && !nearP) return VERDICT.CORRECT;
  if (nearP && !nearR) return VERDICT.FALSE_ALARM;
  return VERDICT.UNRESOLVED;
}

export function verdictMessage(followUp, verdict) {
  return { v: 1, type: "VERDICT", eventTime: followUp.eventTime, verdict, gapPct: followUp.gapPct };
}

/** "Call accuracy: X% (n = N)" = CORRECT / (CORRECT + FALSE_ALARM); UNRESOLVED shown apart. */
export function accuracy(verdicts) {
  const c = verdicts.filter((v) => v === VERDICT.CORRECT).length;
  const f = verdicts.filter((v) => v === VERDICT.FALSE_ALARM).length;
  const u = verdicts.filter((v) => v === VERDICT.UNRESOLVED).length;
  const n = c + f;
  return { correct: c, falseAlarm: f, unresolved: u, n, pct: n ? Math.round((100 * c) / n) : null,
    text: n < 5 ? `not enough data yet (n = ${n})` : `Call accuracy: ${Math.round((100 * c) / n)}% (n = ${n})` };
}
