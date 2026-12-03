// LLM reason tests (SPEC §8, §11, §16) with a fake client (offline, no API calls).
import { test } from "node:test";
import assert from "node:assert/strict";
import { writeReason, validateSentence, factsFor, createReasoner } from "../src/reason.js";
import { buildMessage } from "../src/matchReport.js";
import { LLM } from "../src/config.js";

const E18 = 10n ** 18n;
// Scenario A as it happened (score 1.25 → 1.60, Bench 143.36 HBAR, gap 0.42%).
const report = {
  user: "0x39956DDcA7777DcC8Ca1c6F5d035c3abA1f93f78", time: 1_796_300_560,
  prices: { protocol: { ok: true, price: 47_943n * 10n ** 12n }, reference: { ok: true, price: 47_740n * 10n ** 12n }, supra: { ok: false } },
  verdict: { state: "REAL_DROP", score: 125n * E18 / 100n, refScore: 12446n * E18 / 10000n, gapBps: 42n, demoMode: false, reasons: [] },
  decision: { decision: "EXECUTE", reason: "WITHIN_AUTO_LIMIT" },
  action: { sent: true, kind: "BENCH", tinybars: 14_336_000_000n, usd: 684n * E18 / 100n, txHash: "0xabc", scoreAfter: 16n * E18 / 10n },
};
const message = JSON.parse(buildMessage(report, "0.0.11638829"));
const facts = factsFor(message, report);

/** Fake Anthropic client returning `reply` (or throwing). Records the request. */
function fakeClient(reply, { stop = "end_turn", throws } = {}) {
  const calls = [];
  return {
    calls,
    messages: { create: async (req) => { calls.push(req); if (throws) throw new Error(throws); return { stop_reason: stop, content: [{ type: "text", text: reply }] }; } },
  };
}

const GOOD = "Prices agreed (gap 0.42%) and the score fell to 1.25, so Virgil moved 143.36 HBAR from your Bench into collateral, lifting it to 1.6.";

test("a good sentence is used, marked llm; request uses Haiku at low effort and only the facts", async () => {
  const c = fakeClient(GOOD);
  const r = await writeReason(c, message, report);
  assert.deepEqual(r, { text: GOOD, by: "llm" });
  assert.equal(c.calls[0].model, "claude-haiku-5-5");
  assert.deepEqual(c.calls[0].output_config, { effort: "low" });
  assert.ok(!c.calls[0].messages[0].content.includes("0x39956")); // no wallet address sent
  assert.ok(!c.calls[0].messages[0].content.includes("0xabc"));   // no tx hash sent
});

test("no API key → template (no call made)", async () => {
  assert.equal(createReasoner({}), null);
  assert.deepEqual(await writeReason(null, message, report), { text: null, by: "template", error: "no API key" });
});

test("API error, timeout or refusal → template, never throws", async () => {
  assert.equal((await writeReason(fakeClient("", { throws: "Request timed out." }), message, report)).by, "template");
  assert.equal((await writeReason(fakeClient(GOOD, { stop: "refusal" }), message, report)).error, "refusal");
});

test("validation rejects empty, multi-line, markdown and too-long replies", () => {
  assert.equal(validateSentence("", facts), null);
  assert.equal(validateSentence("Line one.\nLine two.", facts), null);
  assert.equal(validateSentence("**Virgil** added collateral.", facts), null);
  assert.equal(validateSentence("x".repeat(LLM.maxChars + 1), facts), null);
});

test("validation rejects a number that isn't in the facts (no hallucinated amounts)", () => {
  assert.equal(validateSentence("Virgil added 500 HBAR from its reserve and the score rose to 1.6.", facts), null);
  assert.equal(validateSentence("The gap was 7.5% so Virgil acted to protect the loan.", facts), null);
});

test("validation allows rounding (143 vs 143.36, 1.6 vs 1.60) and small counts", () => {
  assert.ok(validateSentence("Virgil added about 143 HBAR and the score went from 1.25 to 1.6.", facts));
  assert.ok(validateSentence("After 3 valid checks Virgil is Holding the Line again at score 1.25.", facts));
});

test("the Match Report records who wrote the reason", () => {
  assert.equal(JSON.parse(buildMessage(report, "0.0.1")).reasonBy, "template");
  assert.equal(JSON.parse(buildMessage(report, "0.0.1", GOOD, "llm")).reasonBy, "llm");
  assert.ok(Buffer.byteLength(buildMessage(report, "0.0.1", GOOD, "llm")) <= 1024);
});
