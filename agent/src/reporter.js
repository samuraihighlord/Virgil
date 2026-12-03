// Reporter: posts Match Reports to HCS with a durable outbox (SPEC §16).
// - Messages are queued in saved state FIRST, then sent; a failure leaves them queued
//   and they're retried next time. Logging failures never cause an action to be repeated.
// - Never throws.

import { buildMessage, shouldPost } from "./matchReport.js";
import { writeReason } from "./reason.js";
import { submitMessage } from "./hcs.js";
import { saveState, walletState } from "./state.js";

/** Resolve an EVM address to a Hedera "0.0.x" via the mirror node; fall back to the address. */
export async function walletIdOf(mirrorUrl, evmAddress, cache = new Map()) {
  if (cache.has(evmAddress)) return cache.get(evmAddress);
  let id = evmAddress;
  try {
    const res = await fetch(`${mirrorUrl}/api/v1/accounts/${evmAddress}`);
    if (res.ok) id = (await res.json()).account ?? evmAddress;
  } catch { /* keep EVM address */ }
  cache.set(evmAddress, id);
  return id;
}

/**
 * Queue (if needed) and flush Match Reports for one wallet's report.
 * @returns { queued: boolean, sent: [{ sequenceNumber }], failed: number, pending: number }
 */
export async function reportTick(ctx, report, walletId) {
  const { state, hcs, config } = ctx;
  state.outbox ??= [];
  const wallet = walletState(state, report.user);
  let queued = false;

  if (shouldPost(wallet.lastPosted, report)) {
    // Template first (always available), then try the LLM sentence; any failure keeps the template (SPEC §16).
    const draft = JSON.parse(buildMessage(report, walletId));
    const llm = await writeReason(ctx.reasoner ?? null, draft, report);
    if (llm.error && ctx.reasoner) ctx.log?.(`LLM reason unavailable (${llm.error}); using template`);
    const text = llm.text ? buildMessage(report, walletId, llm.text, "llm") : buildMessage(report, walletId);
    state.outbox.push({ topicId: config.hcsTopicId, text, createdAt: report.time });
    wallet.lastPosted = { state: report.verdict?.state ?? null, time: report.time };
    queued = true;
    if (ctx.execute) saveState(state, ctx.statePath); // queued before sending = durable
  }

  return { queued, ...(await flushOutbox(ctx)) };
}

/** Send every queued message in order; stop at the first failure (keeps order, retries later). */
export async function flushOutbox(ctx) {
  const { state, hcs } = ctx;
  const sent = [];
  if (!ctx.execute || !hcs) return { sent, failed: 0, pending: state.outbox?.length ?? 0 };
  while (state.outbox?.length) {
    const m = state.outbox[0];
    const r = await submitMessage(hcs, m.topicId, m.text);
    if (!r.ok) {
      saveState(state, ctx.statePath);
      return { sent, failed: 1, error: r.error, pending: state.outbox.length };
    }
    state.outbox.shift();
    sent.push({ sequenceNumber: r.sequenceNumber, transactionId: r.transactionId, topicId: m.topicId });
    saveState(state, ctx.statePath);
  }
  return { sent, failed: 0, pending: 0 };
}
