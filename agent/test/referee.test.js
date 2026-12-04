import { test } from "node:test";
import assert from "node:assert/strict";
import { observeFeed, stepFeed, initialFeed, verdictFor, verdictMessage, accuracy, FEED, VERDICT, FOLLOW_UP_SEC } from "../src/referee.js";
import { SPEC } from "../src/config.js";

const $ = (x) => BigInt(Math.round(x * 1e6)) * 10n ** 12n; // dollars → 18 decimals
const px = (chainlink, saucer, { supra = null, age = 60, demo = false, refOk = true, protoOk = true } = {}) => ({
  protocol: protoOk ? { ok: true, price: $(chainlink), ageSec: BigInt(age), meta: { demoMode: demo } } : { ok: false, error: "rpc" },
  reference: refOk ? { ok: true, price: $(saucer) } : { ok: false, error: "timeout" },
  supra: supra === null ? { ok: false } : { ok: true, price: $(supra), ageSec: 100n },
});

test("observation: gap bands, zero/stale confirmed without a witness, Virgil's own problems skipped", () => {
  assert.equal(observeFeed(px(0.05, 0.0505), SPEC).feed, FEED.OK);
  assert.equal(observeFeed(px(0.0475, 0.05), SPEC).feed, FEED.SUSPECTED);       // 5%
  assert.equal(observeFeed(px(0.044, 0.05), SPEC).feed, FEED.CONFIRMED);        // 12%
  assert.equal(observeFeed(px(0, 0.05, { refOk: false }), SPEC).feed, FEED.CONFIRMED);
  assert.equal(observeFeed(px(0.05, 0.05, { age: 5000 }), SPEC).feed, FEED.CONFIRMED);
  assert.equal(observeFeed(px(0.0475, 0.05, { refOk: false }), SPEC).skip, "REFERENCE_UNAVAILABLE");
  assert.equal(observeFeed(px(0.0475, 0.05, { supra: 0.04 }), SPEC).skip, "SUPRA_DISAGREES");
  assert.equal(observeFeed(px(0.0475, 0.05, { protoOk: false }), SPEC).skip, "PROTOCOL_UNREADABLE");
  assert.equal(observeFeed(px(0.0475, 0.05, { demo: true }), SPEC).skip, "DEMO");     // drills never published
});

test("one message per state change; OK needs 3 valid checks in a row; no wallet IDs", () => {
  let m = initialFeed(), out, msgs = [];
  const step = (p, t) => { out = stepFeed(m, p, SPEC, t); m = out.memory; if (out.message) msgs.push(out.message); return out; };
  step(px(0.05, 0.05), 1);                      // OK while OK → nothing
  const s = step(px(0.0475, 0.05), 2);          // → SUSPECTED
  step(px(0.0475, 0.05), 3);                    // same state → nothing
  assert.equal(s.followUp.dueAt, 2 + FOLLOW_UP_SEC);
  step(px(0.05, 0.05), 4); step(px(0.05, 0.05), 5);
  step(px(0.05, 0.05, { refOk: false }), 6);    // a skipped check breaks the streak
  step(px(0.05, 0.05), 7); step(px(0.05, 0.05), 8);
  assert.equal(msgs.length, 1);
  step(px(0.05, 0.05), 9);                      // 3rd valid OK in a row → OK
  assert.deepEqual(msgs.map((x) => x.state), [FEED.SUSPECTED, FEED.OK]);
  assert.equal(msgs[0].gapPct, 5);
  assert.deepEqual(Object.keys(msgs[0]).sort(), ["feed", "gapPct", "prices", "protocolOracle", "since", "state", "time", "type", "v"]);
  assert.ok(Buffer.byteLength(JSON.stringify(msgs[0])) < 1024);
});

test("verdicts: witnesses held → CORRECT; protocol was right → FALSE_ALARM; otherwise UNRESOLVED", () => {
  const fu = { eventTime: "t", gapPct: 5, r: String($(0.05)), p: String($(0.0475)) };
  assert.equal(verdictFor(fu, $(0.0502)), VERDICT.CORRECT);
  assert.equal(verdictFor(fu, $(0.0476)), VERDICT.FALSE_ALARM);
  assert.equal(verdictFor(fu, $(0.0488)), VERDICT.UNRESOLVED);   // within 2% of both
  assert.equal(verdictFor(fu, $(0.04)), VERDICT.UNRESOLVED);     // neither
  assert.equal(verdictFor(fu, null), VERDICT.UNRESOLVED);        // data unavailable
  assert.equal(verdictFor({ ...fu, p: "0" }, $(0.05)), VERDICT.CORRECT); // zero price: the witnesses were right
  assert.deepEqual(verdictMessage(fu, "CORRECT"), { v: 1, type: "VERDICT", eventTime: "t", verdict: "CORRECT", gapPct: 5 });
});

test("call accuracy ignores UNRESOLVED and needs n ≥ 5", () => {
  assert.match(accuracy(["CORRECT", "FALSE_ALARM", "UNRESOLVED"]).text, /not enough data yet \(n = 2\)/);
  const a = accuracy(["CORRECT", "CORRECT", "CORRECT", "FALSE_ALARM", "CORRECT", "UNRESOLVED"]);
  assert.deepEqual([a.pct, a.n, a.unresolved, a.text], [80, 5, 1, "Call accuracy: 80% (n = 5)"]);
});
