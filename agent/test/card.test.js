import { test } from "node:test";
import assert from "node:assert/strict";
import { computeCard, cardText, fetchMatchReports } from "../src/card.js";

const at = (h, m = 0) => `2026-12-04T${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:00.000Z`;
const rep = (time, o = {}) => ({ v: 4, time, wallet: "0.0.1", score: 1.4, state: "CALM", action: "NONE", approval: "N/A", demoMode: false, ...o });
const sec = (iso) => Date.parse(iso) / 1000;

test("a rescue is a save only when the next report confirms ≥ 1.55; drills and game rounds don't count", () => {
  const msgs = [
    rep(at(10), { state: "REAL_DROP", score: 1.25, action: "BENCH_ADD_COLLATERAL", amountUsd: 5.3, tx: "0xa" }),
    rep(at(10, 1), { score: 1.6 }),                                                              // save ✓
    rep(at(11), { state: "REAL_DROP", score: 1.25, action: "BENCH_ADD_COLLATERAL" }),
    rep(at(11, 1), { state: "REAL_DROP", score: 1.4 }),                                           // not confirmed
    rep(at(12), { state: "SUSPICIOUS", score: 1.09, action: "BENCH_ADD_COLLATERAL", demoMode: true }),
    rep(at(12, 1), { score: 1.6, demoMode: true }),                                               // drill
    rep(at(13), { state: "REAL_DROP", score: 1.25, action: "BENCH_ADD_COLLATERAL" }),
    rep(at(13, 1), { score: 1.6 }),                                                               // inside a game round
    rep(at(14), { state: "SUSPICIOUS", approval: "PENDING_REVIEW", score: 1.26 }),                 // VAR call
    rep(at(15), { state: "FROZEN", score: 1.5 }), rep(at(15, 1), { state: "FROZEN" }),              // one Red Card
    rep(at(16), { state: "REAL_DROP", score: 1.2, action: "DROP_DEEP_DELEVERAGE" }),               // awaiting next report
  ];
  const c = computeCard(msgs, { rounds: [{ startedAt: sec(at(12, 59)), endedAt: sec(at(13, 2)) }], now: sec("2026-12-06T09:00:00Z") });
  assert.deepEqual([c.saves, c.pendingSaves, c.varCalls, c.redCards, c.cleanSheets], [1, 1, 1, 1, 2]);
  assert.deepEqual([c.highlights[0].before, c.highlights[0].after, c.highlights[0].tx], [1.25, 1.6, "0xa"]);
  assert.match(cardText(c), /Saves 1 \(\+1 confirming\) · Clean sheets 2/);
});

test("a day with a real report below 1.0 is not a clean sheet", () => {
  const c = computeCard([rep(at(9), { score: 0.98 }), rep("2026-12-05T09:00:00.000Z")], { now: sec("2026-12-06T01:00:00Z") });
  assert.equal(c.cleanSheets, 1);
});

test("mirror node pages are followed and non-JSON messages skipped", async () => {
  const b64 = (o) => Buffer.from(typeof o === "string" ? o : JSON.stringify(o)).toString("base64");
  const pages = {
    "https://m/api/v1/topics/0.0.9/messages?order=asc&limit=100": { messages: [{ message: b64(rep(at(1))) }, { message: b64("hello") }], links: { next: "/api/v1/next" } },
    "https://m/api/v1/next": { messages: [{ message: b64(rep(at(2))) }], links: { next: null } },
  };
  const got = await fetchMatchReports("https://m", "0.0.9", { fetchFn: async (u) => ({ ok: true, json: async () => pages[u] }) });
  assert.deepEqual(got.map((m) => m.time), [at(1), at(2)]);
});
