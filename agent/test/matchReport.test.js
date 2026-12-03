// Match Report tests (SPEC §11): fields, size limit, when to post, plain reasons. Offline.
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildMessage, shouldPost, templateReason } from "../src/matchReport.js";

const E18 = 10n ** 18n;
const ok = (price) => ({ ok: true, price });

// Scenario A, as it really happened on testnet (2026-12-03).
const rescue = {
  user: "0x39956DDcA7777DcC8Ca1c6F5d035c3abA1f93f78",
  time: 1_796_299_169,
  prices: { protocol: ok(47_730_000_000_000_000n), reference: ok(47_745_000_000_000_000n), supra: { ok: false } },
  verdict: { state: "REAL_DROP", score: 125n * E18 / 100n, refScore: 125n * E18 / 100n, gapBps: 3n, demoMode: false, reasons: [] },
  decision: { decision: "EXECUTE", reason: "WITHIN_AUTO_LIMIT" },
  action: { sent: true, kind: "BENCH", tinybars: 11_199_990_000n, usd: 54_013n * E18 / 10_000n,
    txHash: "0xbb27906cce6ee86c0c4b591079aaaa65df17484c9a8c0234ae0432b332579352", scoreAfter: 16n * E18 / 10n },
};

test("rescue message has every SPEC §11 field with readable numbers", () => {
  const m = JSON.parse(buildMessage(rescue, "0.0.1234"));
  assert.equal(m.v, 4);
  assert.equal(m.wallet, "0.0.1234");
  assert.equal(m.score, 1.25);
  assert.equal(m.prices.chainlink, 0.04773);
  assert.equal(m.prices.supra, null);
  assert.equal(m.gapPct, 0.03);
  assert.equal(m.state, "REAL_DROP");
  assert.equal(m.action, "BENCH_ADD_COLLATERAL");
  assert.equal(m.amountUsd, 5.4);
  assert.equal(m.approval, "AUTO");
  assert.equal(m.tx, rescue.action.txHash);
  assert.equal(m.demoMode, false);
  assert.match(m.reason, /added 112\.00 HBAR from the reserve; score is now 1\.6/);
  assert.equal(m.time, "2026-12-03T11:59:29.000Z");
});

test("messages always fit in one HCS chunk (< 1024 bytes); long reasons are truncated", () => {
  const long = buildMessage(rescue, "0.0.1234", "x".repeat(5000));
  assert.ok(Buffer.byteLength(long) <= 1024);
  assert.ok(JSON.parse(long).reason.endsWith("…"));
  assert.ok(Buffer.byteLength(buildMessage(rescue, "0.0.1234")) <= 1024);
});

test("numbers are rounded, not truncated (scenario B run: 1.2564 must show 1.26)", () => {
  const b = { ...rescue, action: null, decision: { decision: "BLOCKED" }, verdict: { ...rescue.verdict, score: 12564n * E18 / 10000n } };
  assert.match(templateReason(b), /score 1\.26/);
  assert.equal(JSON.parse(buildMessage(b, "0.0.1")).score, 1.2564);
});

test("no-debt score (max uint) is logged as null, not a giant number", () => {
  const calm = { ...rescue, action: null, decision: { decision: "BLOCKED" },
    verdict: { ...rescue.verdict, state: "CALM", score: 2n ** 256n - 1n, refScore: null } };
  const m = JSON.parse(buildMessage(calm, "0.0.1"));
  assert.equal(m.score, null);
  assert.equal(m.action, "NONE");
  assert.equal(m.approval, "N/A");
});

test("demo drills are flagged; SUSPICIOUS needing review says PENDING_REVIEW", () => {
  const b = { ...rescue, action: null, decision: { decision: "NEEDS_REVIEW" },
    verdict: { ...rescue.verdict, state: "SUSPICIOUS", gapBps: 500n, demoMode: true, reasons: ["GAP_500bps_OVER_200"] } };
  const m = JSON.parse(buildMessage(b, "0.0.1"));
  assert.equal(m.demoMode, true);
  assert.equal(m.approval, "PENDING_REVIEW");
  assert.deepEqual(m.codes, ["GAP_500bps_OVER_200"]);
  assert.match(m.reason, /VAR Check.*review/);
});

test("post only on a state change or an action (SPEC §11)", () => {
  const calm = { verdict: { state: "CALM" }, action: null };
  assert.equal(shouldPost(undefined, calm), true);             // first ever
  assert.equal(shouldPost({ state: "CALM" }, calm), false);    // same state, no action
  assert.equal(shouldPost({ state: "CALM" }, { verdict: { state: "FROZEN" } }), true);
  assert.equal(shouldPost({ state: "REAL_DROP" }, { verdict: { state: "REAL_DROP" }, action: { sent: true } }), true);
  assert.equal(shouldPost({ state: "CALM" }, { verdict: null }), false); // nothing judged
});

test("template reasons cover every state in plain English", () => {
  const base = { ...rescue, action: null, decision: { decision: "BLOCKED", reason: "X" } };
  assert.match(templateReason({ ...base, verdict: { ...rescue.verdict, state: "FROZEN", reasons: ["PROTOCOL_PRICE_ZERO"] } }), /Red Card.*PROTOCOL_PRICE_ZERO/);
  assert.match(templateReason({ ...base, verdict: { ...rescue.verdict, state: "CALM" } }), /Holding the Line/);
  assert.match(templateReason({ ...base, verdict: { ...rescue.verdict, state: "SUSPICIOUS", gapBps: 500n } }), /VAR Check.*5\.00%/);
  // Scenario B live run found this: an APPROVED Bench in SUSPICIOUS must not say "prices agree"
  const approvedB = { ...rescue, approvalUsed: true, verdict: { ...rescue.verdict, state: "SUSPICIOUS", gapBps: 508n } };
  assert.match(templateReason(approvedB), /Prices don't agree \(gap 5\.08%\).*you approved.*added 112\.00 HBAR/);
  const emergencyF = { ...rescue, verdict: { ...rescue.verdict, state: "SUSPICIOUS", gapBps: 500n } };
  assert.match(templateReason(emergencyF), /Emergency/);
  // Live demo found this: reference unreadable is NOT "prices don't agree"
  assert.match(templateReason({ ...base, verdict: { ...rescue.verdict, state: "SUSPICIOUS", gapBps: null } }), /reference price couldn't be read/);
});
