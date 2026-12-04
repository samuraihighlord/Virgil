// VAR Review tests (SPEC §8): lifecycle, one-use approvals, timeouts, Emergency, decision files.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openReview, resolveReview, supersedeByEmergency, approvalFor, writeDecision, takeDecision, recentlyRejected, REVIEW } from "../src/review.js";
import { checkRules, DECISION } from "../src/guardrails.js";
import { ALLOWED, STATE } from "../src/judge.js";
import { RULES } from "../src/config.js";

const USD = (n) => BigInt(n) * 10n ** 18n;
const NOW = 1_800_000_000;
const suspicious = { state: STATE.SUSPICIOUS, allowed: ALLOWED.BENCH_WITH_REVIEW, emergency: false, gapBps: 500n, score: 1n };
const open = (wallet = {}) => openReview(wallet, { now: NOW, verdict: suspicious, kind: "BENCH", tinybars: 1n, amountUsd: USD(5), timeoutSec: 600 });

test("a review opens once; repeated checks don't create duplicates", () => {
  const w = {};
  const a = open(w);
  const b = openReview(w, { now: NOW + 10, verdict: suspicious, kind: "BENCH", tinybars: 1n, amountUsd: USD(6), timeoutSec: 600 });
  assert.equal(a.created, true);
  assert.equal(b.created, false);
  assert.equal(w.review.amountUsd, USD(5)); // original request kept
});

test("approve → usable once for the same situation; reject → nothing", () => {
  const w = {}; open(w);
  assert.equal(resolveReview(w.review, "approve", NOW + 30), REVIEW.APPROVED);
  assert.deepEqual(approvalFor(w.review, suspicious, NOW + 40), { id: w.review.id, amountUsd: USD(5) });
  const w2 = {}; open(w2);
  assert.equal(resolveReview(w2.review, "reject", NOW + 30), REVIEW.REJECTED);
  assert.equal(approvalFor(w2.review, suspicious, NOW + 40), null);
});

test("no answer in 10 min = TIMEOUT = no action; approvals also expire", () => {
  const w = {}; open(w);
  assert.equal(resolveReview(w.review, null, NOW + 600), REVIEW.TIMEOUT);
  const w2 = {}; open(w2);
  resolveReview(w2.review, "approve", NOW + 10);
  assert.equal(approvalFor(w2.review, suspicious, NOW + 600), null);
  assert.equal(resolveReview(w2.review, null, NOW + 600), REVIEW.TIMEOUT);
});

test("approval doesn't apply if the situation changed (different allowed action)", () => {
  const w = {}; open(w); resolveReview(w.review, "approve", NOW + 10);
  assert.equal(approvalFor(w.review, { ...suspicious, allowed: ALLOWED.CLEARANCE }, NOW + 20), null);
});

test("Emergency (< 1.1) closes an open review as TIMEOUT (SPEC §8)", () => {
  const w = {}; open(w);
  assert.equal(supersedeByEmergency(w.review), "TIMEOUT");
  assert.equal(w.review.status, REVIEW.TIMEOUT);
});

test("guardrails: approval turns NEEDS_REVIEW into EXECUTE, capped at the approved amount", () => {
  const base = { history: { actions: [], lastActionAt: null }, agentBalanceTinybars: 10n ** 12n, now: NOW, rules: RULES };
  const d = checkRules({ ...base, verdict: suspicious, amountUsd: USD(7), approval: { id: "r1", amountUsd: USD(5) } });
  assert.equal(d.decision, DECISION.EXECUTE);
  assert.equal(d.reason, "APPROVED_BY_USER");
  assert.equal(d.amountUsd, USD(5));
  assert.equal(d.approvalId, "r1");
  // approval never bypasses hard limits (cooldown here)
  const blocked = checkRules({ ...base, history: { actions: [], lastActionAt: NOW - 5 }, verdict: suspicious, amountUsd: USD(5), approval: { id: "r1", amountUsd: USD(5) } });
  assert.equal(blocked.decision, DECISION.BLOCKED);
});

test("decision files: written by the dashboard, consumed once by the agent", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "virgil-dec-"));
  writeDecision(dir, "r123", "approve");
  assert.equal(takeDecision(dir, "r123"), "approve");
  assert.equal(takeDecision(dir, "r123"), null); // consumed
  assert.throws(() => writeDecision(dir, "r1", "maybe"));
  assert.equal(takeDecision(dir, "../../etc/passwd"), null); // ids are sanitised
});

// ── A rejection sticks (no re-asking every 10 s) ───────────────────────
const ask = (w, now, verdict = suspicious) => openReview(w, { now, verdict, kind: "BENCH", tinybars: 1n, amountUsd: USD(5), timeoutSec: 600 });

test("after Reject, the same situation isn't asked again for 10 minutes", () => {
  const w = {}; ask(w, NOW);
  resolveReview(w.review, "reject", NOW + 20);
  for (const t of [NOW + 30, NOW + 300, NOW + 619]) {
    const r = ask(w, t);
    assert.equal(r.created, false); assert.equal(r.suppressed, true);
    assert.equal(w.review.status, REVIEW.REJECTED); // still the rejected one, nothing new opened
  }
});

test("after the 10 minutes, Virgil asks once more (fresh numbers)", () => {
  const w = {}; ask(w, NOW);
  resolveReview(w.review, "reject", NOW + 20);
  const r = ask(w, NOW + 620);
  assert.equal(r.created, true); assert.equal(r.suppressed, false);
  assert.equal(w.review.status, REVIEW.PENDING);
  assert.equal(w.review.id, `r${NOW + 620}`);
});

test("a different situation asks at once, even right after a Reject", () => {
  const w = {}; ask(w, NOW);
  resolveReview(w.review, "reject", NOW + 20);
  const realDrop = { state: STATE.REAL_DROP, allowed: ALLOWED.CLEARANCE, emergency: false, gapBps: 10n, score: 1n };
  const r = ask(w, NOW + 30, realDrop);
  assert.equal(r.created, true); assert.equal(r.suppressed, false);
});

test("Emergency (< 1.1) needs no review, so a recent Reject can't block it", () => {
  const w = {}; ask(w, NOW);
  resolveReview(w.review, "reject", NOW + 20);
  const emergency = { state: STATE.SUSPICIOUS, allowed: ALLOWED.BENCH_EMERGENCY, emergency: true, gapBps: 500n, score: 105n * 10n ** 16n };
  assert.equal(recentlyRejected(w.review, emergency, NOW + 30, 600), false);
  const d = checkRules({ verdict: emergency, amountUsd: USD(20), history: { actions: [], lastActionAt: null }, agentBalanceTinybars: 100n * 10n ** 8n, now: NOW + 30, rules: RULES, approval: null });
  assert.equal(d.decision, DECISION.EXECUTE);
});

test("a timeout (no answer) doesn't count as a Reject", () => {
  const w = {}; ask(w, NOW);
  resolveReview(w.review, null, NOW + 600);
  assert.equal(w.review.status, REVIEW.TIMEOUT);
  assert.equal(ask(w, NOW + 610).created, true);
});
