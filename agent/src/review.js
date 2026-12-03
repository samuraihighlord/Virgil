// VAR Review (SPEC §8): human approval for actions the rules won't do automatically.
//
// Lifecycle:  PENDING → APPROVED → USED        (approved and executed)
//                     → REJECTED               (human said no)
//                     → TIMEOUT                (no answer in 10 min, or Emergency took over)
// Safety:
// - No answer = no action.
// - An approval is used ONCE, only while unexpired, and only if Virgil re-judges the SAME kind of
//   situation (same allowed action). It caps the amount at what the human approved.
// - The dashboard never touches saved state directly: it drops a small decision file that the
//   agent reads on its next check (no two processes writing the same file).

import fs from "node:fs";
import path from "node:path";

export const REVIEW = Object.freeze({
  PENDING: "PENDING", APPROVED: "APPROVED", REJECTED: "REJECTED", TIMEOUT: "TIMEOUT", USED: "USED",
});

/** Open a review for this wallet, or keep the existing live one (no duplicates every 10 s). */
export function openReview(wallet, { now, verdict, kind, tinybars, amountUsd, timeoutSec }) {
  const r = wallet.review;
  if (r && (r.status === REVIEW.PENDING || r.status === REVIEW.APPROVED) && now < r.expiresAt) {
    return { review: r, created: false };
  }
  wallet.review = {
    id: `r${now}`, createdAt: now, expiresAt: now + timeoutSec, status: REVIEW.PENDING,
    allowed: verdict.allowed, state: verdict.state, kind, tinybars, amountUsd,
    gapBps: verdict.gapBps, score: verdict.score,
  };
  return { review: wallet.review, created: true };
}

/**
 * Apply a human decision and/or the clock. Mutates the review.
 * @param decision "approve" | "reject" | null
 * @returns event "APPROVED" | "REJECTED" | "TIMEOUT" | null
 */
export function resolveReview(review, decision, now) {
  if (!review) return null;
  const live = review.status === REVIEW.PENDING || review.status === REVIEW.APPROVED;
  if (live && now >= review.expiresAt) { review.status = REVIEW.TIMEOUT; return REVIEW.TIMEOUT; }
  if (review.status !== REVIEW.PENDING || !decision) return null;
  if (decision === "approve") { review.status = REVIEW.APPROVED; review.decidedAt = now; return REVIEW.APPROVED; }
  if (decision === "reject") { review.status = REVIEW.REJECTED; review.decidedAt = now; return REVIEW.REJECTED; }
  return null;
}

/** SPEC §8: if the score falls below 1.1 while a review is open, Emergency takes over; review closes as TIMEOUT. */
export function supersedeByEmergency(review) {
  if (review && (review.status === REVIEW.PENDING || review.status === REVIEW.APPROVED)) {
    review.status = REVIEW.TIMEOUT;
    return "TIMEOUT";
  }
  return null;
}

/** A usable approval for the CURRENT verdict, or null. */
export function approvalFor(review, verdict, now) {
  if (!review || review.status !== REVIEW.APPROVED || now >= review.expiresAt) return null;
  if (review.allowed !== verdict.allowed) return null; // situation changed → approval doesn't apply
  return { id: review.id, amountUsd: review.amountUsd };
}

// ── Decision files written by the dashboard ─────────────────────────────
const fileFor = (dir, id) => path.join(dir, `${id.replace(/[^a-z0-9]/gi, "")}.json`);

export function writeDecision(dir, id, decision) {
  if (!["approve", "reject"].includes(decision)) throw new Error("decision must be approve or reject");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(fileFor(dir, id), JSON.stringify({ decision, at: Math.floor(Date.now() / 1000) }));
}

/** Read and consume (delete) the decision for `id`. Never throws. */
export function takeDecision(dir, id) {
  try {
    const f = fileFor(dir, id);
    if (!fs.existsSync(f)) return null;
    const { decision } = JSON.parse(fs.readFileSync(f, "utf8"));
    fs.unlinkSync(f);
    return decision === "approve" || decision === "reject" ? decision : null;
  } catch {
    return null;
  }
}
