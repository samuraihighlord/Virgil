// Runs the referee feed + track record after a wallet's check (SPEC §17). Never throws;
// never touches the rescue path. Messages go into the same durable outbox as the Match Report,
// so a failed send is retried and never repeats anything.

import { readAll } from "./readers/index.js";
import { saveState } from "./state.js";
import { stepFeed, initialFeed, verdictFor, verdictMessage, accuracy } from "./referee.js";

const MAX_SAVED_VERDICTS = 500;

export function refereeSummary(state, topicId) {
  const ref = state.referee ?? { feed: initialFeed(), verdicts: [], followUps: [] };
  return { topicId, feed: ref.feed.state, since: ref.feed.since, pendingVerdicts: ref.followUps.length,
    accuracy: accuracy(ref.verdicts.map((v) => v.verdict)), recent: ref.verdicts.slice(-5).reverse() };
}

/**
 * @param ctx { config, readers, state, execute, log, now }
 * @param report the wallet's check (prices + alerts)
 * @returns verdicts made in this check (e.g. ["FALSE_ALARM"]) — Earned Power reads them (§18.5)
 */
export async function refereeTick(ctx, report) {
  const { config, readers, state, execute, log } = ctx;
  const topicId = config.publicFeedTopicId;
  const made = [];
  if (!execute || !topicId) return made;
  try {
    if (report.alerts?.includes("AGENT_LOW_FEES")) return made; // rescue fees come first (§17)
    state.referee ??= { feed: initialFeed(), followUps: [], verdicts: [] };
    const ref = state.referee;
    let changed = false;

    const out = stepFeed(ref.feed, report.prices, config.spec, report.time);
    if (JSON.stringify(out.memory) !== JSON.stringify(ref.feed)) { ref.feed = out.memory; changed = true; }
    if (out.message) {
      state.outbox ??= [];
      state.outbox.push({ topicId, text: JSON.stringify(out.message), createdAt: report.time });
      log?.(`Referee feed: ${out.message.state}${out.message.gapPct === null ? "" : ` (gap ${out.message.gapPct}%)`} → queued for ${topicId}`);
      if (out.followUp) ref.followUps.push(out.followUp);
    }

    // Track record: one price-only read per due follow-up (no transaction).
    const now = ctx.now?.() ?? report.time;
    const due = ref.followUps.filter((f) => f.dueAt <= now);
    if (due.length) {
      const prices = await readAll(readers);
      const rNow = prices.reference?.ok ? prices.reference.price : null;
      for (const f of due) {
        const verdict = verdictFor(f, rNow);
        state.outbox.push({ topicId, text: JSON.stringify(verdictMessage(f, verdict)), createdAt: now });
        ref.verdicts.push({ eventTime: f.eventTime, verdict, gapPct: f.gapPct, at: now });
        made.push(verdict);
        log?.(`Referee verdict for ${f.eventTime}: ${verdict}`);
      }
      ref.followUps = ref.followUps.filter((f) => f.dueAt > now);
      ref.verdicts = ref.verdicts.slice(-MAX_SAVED_VERDICTS);
      changed = true;
    }
    if (changed) saveState(state);
  } catch (err) {
    log?.(`Referee feed skipped this check: ${err.message}`); // extension failure: rescues unaffected
  }
  return made;
}
