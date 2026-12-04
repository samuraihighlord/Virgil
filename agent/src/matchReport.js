// Match Report (SPEC §11): one public HCS message per STATE CHANGE or ACTION.
// PURE helpers: build the message, decide whether to post, write a plain reason.
// The LLM will later replace templateReason(); until then (and whenever the LLM fails,
// SPEC §16) the template is used. The LLM never decides anything.

import { HCS_MAX_BYTES } from "./hcs.js";

const MAX_UINT = 2n ** 256n - 1n;

/** 18-decimal BigInt → JS number rounded to `digits` (display/log only, never used in decisions). */
function num(value, digits) {
  if (value === null || value === undefined) return null;
  if (value === MAX_UINT) return null; // "no debt" score
  const scale = 10n ** BigInt(18 - digits);
  return Number((value + scale / 2n) / scale) / 10 ** digits; // round half up (was truncating: 1.2564 → 1.25)
}

const ACTION_CODE = { BENCH: "BENCH_ADD_COLLATERAL", DROP_DEEP: "DROP_DEEP_DELEVERAGE" };

/** Approval field (SPEC §11). */
function approvalOf(report) {
  if (report.action?.sent) {
    if (report.approvalUsed) return "APPROVED";
    return report.decision?.reason === "EMERGENCY_OVERRIDE" ? "AUTO_EMERGENCY" : "AUTO";
  }
  if (report.reviewEvent === "REJECTED") return "REJECTED";
  if (report.reviewEvent === "TIMEOUT") return "TIMEOUT";
  if (report.decision?.decision === "NEEDS_REVIEW") return "PENDING_REVIEW";
  return "N/A";
}

/** One plain-English sentence (template; the LLM will rewrite it later). */
export function templateReason(report) {
  const v = report.verdict;
  if (!v) return `No check: ${report.decision?.reason ?? "unknown"}.`;
  const gap = v.gapBps === null ? "unknown" : `${(Number(v.gapBps) / 100).toFixed(2)}%`;
  const score = num(v.score, 2);
  const a = report.action;
  if (a?.sent) {
    const hbar = (Number(a.tinybars) / 1e8).toFixed(2);
    const what = a.kind === "BENCH" ? `added ${hbar} HBAR from your Bench` : `sold ${hbar} HBAR and repaid debt`;
    const after = num(a.scoreAfter, 2);
    const tail = `; score is now ${after ?? "unknown"}.`;
    if (v.state === "FROZEN") {
      return `Red Card: the protocol price looks broken (${v.reasons[0] ?? "unknown"}), but the pool still trusts it and the score there was ${score}, below 1.1; so Virgil ${what} to stop a liquidation (Emergency, no selling)${tail}`;
    }
    if (v.state === "SUSPICIOUS") {
      // Bench at a possibly-wrong price: only with the human's approval or the Emergency override.
      const who = report.approvalUsed ? "you approved, so" : "the score fell below 1.1 (Emergency), so";
      return `Prices don't agree (gap ${gap}) and the score was ${score}; ${who} Virgil ${what} (no selling at a suspect price)${tail}`;
    }
    return `Prices agree (gap ${gap}) and the score was ${score}, so Virgil ${what}${tail}`;
  }
  switch (v.state) {
    case "FROZEN":
      return `Red Card: the protocol price looks broken (${v.reasons[0] ?? "unknown"}), so Virgil is taking no action.`;
    case "SUSPICIOUS":
      if (v.gapBps === null || v.gapBps === undefined) {
        // Not a disagreement: the reference price couldn't be read, so Virgil can't verify.
        return `VAR Check: the market reference price couldn't be read, so Virgil can't verify prices; ` +
          (report.decision?.decision === "NEEDS_REVIEW" ? "asking for a review before adding collateral." : `score ${score ?? "n/a"} is safe, so no action.`);
      }
      return report.decision?.decision === "NEEDS_REVIEW"
        ? `VAR Check: prices don't agree (gap ${gap}), so Virgil asks for a review before adding collateral.`
        : `VAR Check: prices don't agree (gap ${gap}); score ${score ?? "n/a"} is safe, so no action.`;
    case "REAL_DROP":
      return `Under Pressure: score ${score}, but no action now (${report.decision?.reason ?? "blocked"}).`;
    default:
      return score === null ? "Holding the Line: no debt to protect." : `Holding the Line: score ${score}, prices agree (gap ${gap}).`;
  }
}

/**
 * Build the SPEC §11 message (v4). Always < 1024 bytes: `reason` is truncated if needed.
 * @param walletId  "0.0.x" if known, else the EVM address
 */
export function buildMessage(report, walletId, reason = templateReason(report), reasonBy = "template") {
  const v = report.verdict;
  const p = report.prices;
  const msg = {
    v: 4,
    time: new Date(report.time * 1000).toISOString(),
    wallet: walletId,
    score: num(v?.score, 4),
    refScore: num(v?.refScore, 4),
    prices: {
      chainlink: p?.protocol?.ok ? num(p.protocol.price, 6) : null,
      saucerswap: p?.reference?.ok ? num(p.reference.price, 6) : null,
      supra: p?.supra?.ok ? num(p.supra.price, 6) : null,
    },
    gapPct: v?.gapBps === null || v?.gapBps === undefined ? null : Number(v.gapBps) / 100,
    state: v?.state ?? "UNKNOWN",
    action: report.action?.sent ? ACTION_CODE[report.action.kind] : "NONE",
    amountUsd: report.action?.sent ? num(report.action.usd, 2) : null,
    approval: approvalOf(report),
    reason,
    reasonBy, // "llm" or "template" (SPEC §11)
    codes: (v?.reasons ?? []).slice(0, 4).map((c) => c.slice(0, 40)),
    tx: report.action?.txHash ?? null,
    demoMode: Boolean(v?.demoMode),
  };
  // Enforce the size limit by shortening the reason, never by dropping facts.
  let text = JSON.stringify(msg);
  while (Buffer.byteLength(text, "utf8") > HCS_MAX_BYTES && msg.reason.length > 20) {
    msg.reason = msg.reason.slice(0, msg.reason.length - 20) + "…";
    text = JSON.stringify(msg);
  }
  return text;
}

/** SPEC §11: post on a state change or an action — not on every check. */
export function shouldPost(lastPosted, report) {
  if (report.action?.sent) return true;
  if (report.reviewCreated || report.reviewEvent === "REJECTED" || report.reviewEvent === "TIMEOUT") return true; // review opened/closed
  if (!report.verdict) return false;
  return lastPosted?.state !== report.verdict.state;
}
