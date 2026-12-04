// "Ask the referee" (BUILD-SPEC §19.3): read-only answers for other AI agents (MCP tools).
// Uses only readers, the judge and public data. It never imports the actions module, so it
// cannot trigger a rescue, answer a VAR Review, run a drill or change a rule.

import { ethers } from "ethers";
import { readAll, readLoanFor } from "./readers/index.js";
import { judge, initialMemory } from "./judge.js";
import { observeFeed, accuracy, FEED } from "./referee.js";
import { format18 } from "./units.js";

const MAX = ethers.MaxUint256;
const usd = (p) => (p === null || p === undefined ? null : Number(format18(p, 6)));
const score = (s) => (s === null || s === undefined ? null : s === MAX ? "no debt" : Number(format18(s, 4)));

/** Decode a mirror-node topic page into JSON bodies (newest first). */
async function topicMessages(mirrorUrl, topicId, limit, fetchFn) {
  const res = await fetchFn(`${mirrorUrl}/api/v1/topics/${topicId}/messages?order=desc&limit=${limit}`, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`mirror HTTP ${res.status}`);
  const { messages = [] } = await res.json();
  return messages.flatMap((m) => {
    try { return [{ seq: m.sequence_number, consensusAt: m.consensus_timestamp, ...JSON.parse(Buffer.from(m.message, "base64").toString("utf8")) }]; }
    catch { return []; }
  });
}

/**
 * @param deps { config, readers, readState?: () => state|null, fetchFn?, now? }
 */
export function createRefereeTools({ config, readers, readState = () => null, fetchFn = fetch, now = () => Math.floor(Date.now() / 1000) }) {
  const asOf = () => new Date(now() * 1000).toISOString();

  async function priceCheck() {
    const prices = await readAll(readers);
    const { protocol: p, reference: r, supra: s } = prices;
    const o = observeFeed(prices, config.spec);
    const verdict = o.skip ? `UNVERIFIABLE (${o.skip})` : o.feed === FEED.OK ? "AGREE" : o.feed;
    const feedState = readState()?.referee?.feed?.state ?? null;
    return {
      asOf: asOf(), feed: "HBAR/USD",
      prices: {
        chainlink: p.ok ? { usd: usd(p.price), ageSec: Number(p.ageSec) } : { error: p.error },
        saucerswap: r.ok ? { usd: usd(r.price) } : { error: r.error },
        supra: s.ok ? { usd: usd(s.price), ageSec: Number(s.ageSec) } : { error: s.error ?? "unavailable" },
      },
      gapPct: o.gap === null || o.gap === undefined ? null : Number(o.gap) / 100,
      verdict,
      meaning: {
        AGREE: "Chainlink is within 2% of the live market (SaucerSwap). Safe to act on.",
        FAULT_SUSPECTED: "Chainlink is 2–10% away from the market. Don't sell on it; adding collateral is safe.",
        FAULT_CONFIRMED: "Chainlink is broken (zero, stale or > 10% off). Don't act on it.",
      }[verdict] ?? "Virgil can't verify the price right now (its own data problem, not necessarily the oracle's).",
      refereeFeedState: feedState,
      demoMode: Boolean(p.meta?.demoMode),
      note: p.meta?.demoMode ? "A labelled DEMO drill is active on Virgil's test adapter: this Chainlink price is deliberately wrong." : undefined,
    };
  }

  async function loanStatus(wallet) {
    let addr;
    try { addr = ethers.getAddress(String(wallet).trim()); } catch { throw new Error("wallet must be an EVM address (0x…)"); }
    const [prices, loan] = await Promise.all([readAll(readers), readLoanFor(readers, addr)]);
    if (!loan.ok) throw new Error(`can't read the loan: ${loan.error}`);
    const ws = readState()?.wallets?.[addr.toLowerCase()];
    const v = judge(prices, loan, ws?.memory ?? initialMemory(), config.spec);
    return {
      asOf: asOf(), wallet: addr, pool: config.poolAddress, network: "hedera-testnet",
      watchedByVirgil: Boolean(ws),
      state: v.state, allowed: v.allowed, band: v.band,
      poolScore: score(v.score), referenceScore: score(v.refScore),
      collateralHbar: Number(loan.collateralTinybars) / 1e8, debtUsdc: Number(loan.debtUsdc) / 1e6,
      benchHbar: Number(loan.benchTinybars ?? 0n) / 1e8,
      gapPct: v.gapBps === null ? null : Number(v.gapBps) / 100, demoMode: v.demoMode, reasons: v.reasons,
    };
  }

  async function refereeFeed(limit = 10) {
    const n = Math.max(1, Math.min(50, Math.floor(Number(limit) || 10)));
    if (!config.publicFeedTopicId) return { asOf: asOf(), topicId: null, items: [], note: "The referee feed is off." };
    const items = await topicMessages(config.mirrorUrl, config.publicFeedTopicId, n, fetchFn);
    return { asOf: asOf(), topicId: config.publicFeedTopicId, items,
      note: items.length ? undefined : "No oracle faults published yet — Chainlink has been healthy. Drills are never published." };
  }

  async function trackRecord() {
    if (!config.publicFeedTopicId) return { asOf: asOf(), topicId: null, ...accuracy([]) };
    const items = await topicMessages(config.mirrorUrl, config.publicFeedTopicId, 100, fetchFn);
    const verdicts = items.filter((m) => m.type === "VERDICT").map((m) => m.verdict);
    return { asOf: asOf(), topicId: config.publicFeedTopicId, ...accuracy(verdicts) };
  }

  return { priceCheck, loanStatus, refereeFeed, trackRecord };
}
