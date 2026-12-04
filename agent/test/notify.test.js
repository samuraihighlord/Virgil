// Telegram notifier tests (offline: fake fetch, no network).
import { test } from "node:test";
import assert from "node:assert/strict";
import { messagesFor as rawMessages, createNotifier, alertKey, alertText } from "../src/notify.js";
const messagesFor = (...a) => rawMessages(...a).map((m) => m.text);

const E18 = 10n ** 18n;
const USER = "0x39956DDcA7777DcC8Ca1c6F5d035c3abA1f93f78";
const base = (over = {}) => ({
  user: USER, time: 1_000_000, alerts: [], action: null, review: null, reviewEvent: null,
  verdict: { state: "CALM", score: 17n * E18 / 10n, gapBps: 10n, demoMode: false }, ...over,
});

test("first calm check sends nothing; a later state change does", () => {
  const mem = new Map();
  assert.deepEqual(messagesFor(base(), mem), []);
  assert.deepEqual(messagesFor(base({ time: 1_000_010 }), mem), []);
  const out = messagesFor(base({ verdict: { state: "FROZEN", score: 17n * E18 / 10n, demoMode: false } }), mem);
  assert.equal(out.length, 1);
  assert.match(out[0], /Red Card/);
  assert.match(out[0], /0x3995…3f78/);
  const back = messagesFor(base(), mem);
  assert.match(back[0], /Holding the Line/);
});

test("first check that is not calm is announced", () => {
  const out = messagesFor(base({ verdict: { state: "REAL_DROP", score: 125n * E18 / 100n } }), new Map());
  assert.match(out[0], /Under Pressure · health 1.25/);
});

test("a sent rescue includes amounts, scores and the HashScan link", () => {
  const mem = new Map();
  messagesFor(base({ verdict: { state: "REAL_DROP", score: 125n * E18 / 100n } }), mem);
  const out = messagesFor(base({
    verdict: { state: "REAL_DROP", score: 125n * E18 / 100n },
    action: { sent: true, kind: "BENCH", tinybars: 11_199_996_781n, usd: 556n * E18 / 100n, txHash: "0x7cf0", scoreAfter: 16n * E18 / 10n, mirror: { confirmed: true } },
  }), mem);
  assert.equal(out.length, 1);
  assert.match(out[0], /added 112.00 HBAR \(\$5.56\) from your Bench/);
  assert.match(out[0], /Health 1.25 → 1.60 · confirmed/);
  assert.match(out[0], /hashscan.io\/testnet\/transaction\/0x7cf0/);
});

test("VAR Review is sent once per review, with the deadline; decisions are sent", () => {
  const mem = new Map();
  const review = { id: "r1", status: "PENDING", tinybars: 17_453_787_023n, amountUsd: 835n * E18 / 100n, gapBps: 484n, expiresAt: 1_000_600 };
  const v = { state: "SUSPICIOUS", score: 126n * E18 / 100n, gapBps: 484n };
  const first = messagesFor(base({ verdict: v, review, alerts: ["VAR_REVIEW_REQUIRED"] }), mem);
  assert.equal(first.length, 2); // state change + review (the alert itself is not repeated)
  assert.match(first[1], /VAR Review needed: add 174.54 HBAR \(\$8.35\)/);
  assert.match(first[1], /within 10 min/);
  assert.deepEqual(messagesFor(base({ time: 1_000_010, verdict: v, review, alerts: ["VAR_REVIEW_REQUIRED"] }), mem), []);
  const done = messagesFor(base({ time: 1_000_700, verdict: v, review: { ...review, status: "TIMEOUT" }, reviewEvent: "TIMEOUT" }), mem);
  assert.match(done[0], /timed out/);
});

test("alerts: new ones sent, persisting ones repeated hourly, cleared ones can fire again", () => {
  const mem = new Map();
  const r = (time, alerts) => messagesFor(base({ time, alerts }), mem);
  assert.match(r(1_000_000, ["BENCH_EMPTY_TOP_UP", "AGENT_LOW_FEES"])[0], /Bench .* is empty[\s\S]*below 20 HBAR/);
  assert.deepEqual(r(1_000_100, ["BENCH_EMPTY_TOP_UP", "AGENT_LOW_FEES"]), []);
  assert.equal(r(1_003_700, ["BENCH_EMPTY_TOP_UP"]).length, 1); // an hour later
  assert.deepEqual(r(1_003_710, []), []);
  assert.equal(r(1_003_720, ["BENCH_EMPTY_TOP_UP"]).length, 1); // came back
});

test("alert keys and texts", () => {
  assert.equal(alertKey("SLIPPAGE_TOO_HIGH_120bps"), "SLIPPAGE_TOO_HIGH");
  assert.equal(alertKey("BENCH_FAILED: reverted"), "BENCH_FAILED");
  assert.equal(alertKey("MIRROR_TIMEOUT"), "MIRROR");
  assert.equal(alertText("BENCH_FAILED: reverted"), "Adding collateral from the Bench failed. (reverted)");
  assert.equal(alertText("SOMETHING_NEW"), "SOMETHING_NEW");
});

test("demo drills and dry runs are labelled; no-debt score reads 'no debt'", () => {
  const out = messagesFor(base({ verdict: { state: "FROZEN", score: 2n ** 256n - 1n, demoMode: true } }), new Map(), { dryRun: true });
  assert.match(out[0], /^\[DRY RUN\] 🧪 DEMO · Virgil/);
  assert.match(out[0], /health no debt/);
});

test("VAR Review message carries its review id (for the buttons); decisions say which review they close", () => {
  const mem = new Map();
  const review = { id: "r7", status: "PENDING", tinybars: 1n, amountUsd: E18, gapBps: 400n, expiresAt: 1_000_600 };
  const v = { state: "SUSPICIOUS", score: 126n * E18 / 100n, gapBps: 400n };
  const out = rawMessages(base({ verdict: v, review }), mem);
  assert.equal(out[1].reviewId, "r7");
  assert.match(out[1].text, /Tap Approve or Reject below/);
  const done = rawMessages(base({ time: 1_000_100, verdict: v, review: { ...review, status: "APPROVED" }, reviewEvent: "APPROVED" }), mem);
  assert.equal(done[0].closesReview, "r7");
});

/** A fake bot that records what it was asked to do. */
function fakeBot(chats = ["111"]) {
  const calls = [];
  return {
    calls,
    chatsFor: () => chats, allChats: () => chats,
    send: async (chatId, text) => { calls.push(["send", chatId, text]); return { ok: true }; },
    sendReview: async (w, id, text) => { calls.push(["review", id]); return chats.map(() => ({ ok: true })); },
    closeReview: async (id, footer) => { calls.push(["close", id, footer]); },
  };
}

test("createNotifier: off without a bot", () => {
  assert.equal(createNotifier(null), null);
});

test("notify routes to the wallet's chats; reviews go out with buttons and are closed on decision", async () => {
  const bot = fakeBot(["111", "222"]);
  const n = createNotifier(bot);
  const review = { id: "r9", status: "PENDING", tinybars: 1n, amountUsd: E18, gapBps: 400n, expiresAt: 1_000_600 };
  await n.notify(base({ verdict: { state: "SUSPICIOUS", score: E18, gapBps: 400n }, review }));
  assert.deepEqual(bot.calls.map((c) => c.slice(0, 2)), [["send", "111"], ["send", "222"], ["review", "r9"]]);
  bot.calls.length = 0;
  await n.notify(base({ time: 1_000_100, verdict: { state: "SUSPICIOUS", score: E18, gapBps: 400n }, review: { ...review, status: "TIMEOUT" }, reviewEvent: "TIMEOUT" }));
  assert.deepEqual(bot.calls[0].slice(0, 2), ["close", "r9"]);
  assert.match(bot.calls[0][2], /Timed out/);
  await n.broadcast("hello");
  assert.equal(bot.calls.filter((c) => c[2] === "hello").length, 2);
});

test("failed sends are logged, never thrown", async () => {
  const logs = [];
  const bot = { ...fakeBot(), send: async () => ({ ok: false, error: "Forbidden: bot was blocked by the user" }) };
  const res = await createNotifier(bot, { log: (l) => logs.push(l) }).notify(base({ verdict: { state: "FROZEN", score: E18 } }));
  assert.deepEqual(res, [{ ok: false, error: "Forbidden: bot was blocked by the user" }]);
  assert.match(logs[0], /Telegram send failed/);
});
