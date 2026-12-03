// Run loop + schedule tests (SPEC §9, §16) with a fake clock. Offline.
import { test } from "node:test";
import assert from "node:assert/strict";
import { runLoop } from "../src/loop.js";
import { nextIntervalSec, validateIntervals, defaultIntervals, shouldWake } from "../src/schedule.js";

const S = defaultIntervals(); // calm 900, watch 20, pressure 10, frozen 10, wake 3%
const rep = (state, band = "HOLDING", sent = false) => ({ verdict: { state, band }, action: sent ? { sent: true } : null });

test("intervals follow SPEC §9", () => {
  assert.equal(nextIntervalSec(rep("CALM", "HOLDING"), S), 900);
  assert.equal(nextIntervalSec(rep("CALM", "WATCH"), S), 20);
  assert.equal(nextIntervalSec(rep("REAL_DROP", "ACT"), S), 10);
  assert.equal(nextIntervalSec(rep("SUSPICIOUS", "ACT"), S), 10);
  assert.equal(nextIntervalSec(rep("FROZEN", null), S), 10);
  assert.equal(nextIntervalSec(rep("CALM", "HOLDING", true), S), 10); // just acted → re-check soon
  assert.equal(nextIntervalSec(null, S), 10);                         // error → retry soon
});

test("interval settings outside SPEC §9 ranges refuse to start", () => {
  assert.throws(() => validateIntervals({ ...S, calm: 30 }), /calm/);       // < 1 min
  assert.throws(() => validateIntervals({ ...S, pressure: 120 }), /pressure/);
  assert.throws(() => validateIntervals({ ...S, wakePct: 20 }), /wakePct/);
  assert.throws(() => validateIntervals({ ...S, calm: 3600, wakeOn: false }), /wake-up/);
  assert.doesNotThrow(() => validateIntervals({ ...S, calm: 60 }));          // demo setting
  assert.doesNotThrow(() => validateIntervals({ ...S, calm: 3600 }));        // 1 h with alarm on
});

test("wake-up alarm: ≥ 3% move wakes, 2.9% doesn't, missing data doesn't", () => {
  const p = 5n * 10n ** 16n;
  assert.equal(shouldWake(p, (p * 97n) / 100n, 3), true);
  assert.equal(shouldWake(p, (p * 971n) / 1000n, 3), false);
  assert.equal(shouldWake(null, p, 3), false);
  assert.equal(shouldWake(p, null, 3), false);
});

/** Fake clock: sleep advances time instantly. Stop after `seconds` of fake time. */
function harness({ wallets, tick, glance = async () => null, seconds, intervals = S }) {
  let t = 1_000;
  const logs = [];
  return {
    logs,
    run: () => runLoop({
      wallets, intervals, tick, glance,
      now: () => t, sleep: async (ms) => { t += ms / 1000; },
      log: (l) => logs.push(l), shouldStop: () => t > 1_000 + seconds,
    }),
  };
}

test("each wallet is checked on its own schedule", async () => {
  const calls = { a: 0, b: 0 };
  const h = harness({
    wallets: ["0xa", "0xb"], seconds: 60,
    tick: async (w) => { calls[w.slice(2)]++; return w === "0xa" ? rep("REAL_DROP", "ACT") : rep("CALM", "HOLDING"); },
  });
  await h.run();
  assert.ok(calls.a >= 6 && calls.a <= 7, `pressure wallet checked ${calls.a}× in 60 s`); // every 10 s
  assert.equal(calls.b, 1);                                                               // calm: once (900 s)
});

test("one wallet throwing never stops the others or the loop (SPEC §16)", async () => {
  let good = 0;
  const h = harness({
    wallets: ["0xbad", "0xgood"], seconds: 40,
    tick: async (w) => { if (w === "0xbad") throw new Error("RPC exploded"); good++; return rep("REAL_DROP", "ACT"); },
  });
  await h.run();
  assert.ok(good >= 4);
  assert.ok(h.logs.some((l) => l.includes("ERROR checking 0xbad") && l.includes("will retry")));
});

test("wake-up alarm checks a CALM wallet immediately after a big move", async () => {
  const p = 5n * 10n ** 16n;
  let checks = 0;
  let glances = 0;
  let market = p;
  const h = harness({
    wallets: ["0xa"], seconds: 100,
    // a full check sees the current market price, so after the woken check the alarm resets
    tick: async () => { checks++; return { ...rep("CALM", "HOLDING"), prices: { reference: { ok: true, price: market } } }; },
    glance: async () => { glances++; if (glances >= 2) market = (p * 95n) / 100n; return market; }, // −5% from the 2nd glance
  });
  await h.run();
  assert.equal(checks, 2); // initial + woken (calm interval alone would give 1)
  assert.ok(h.logs.some((l) => l.startsWith("WAKE-UP ALARM")));
});

test("a failing glance is logged, not fatal", async () => {
  const h = harness({ wallets: ["0xa"], seconds: 70, tick: async () => rep("CALM"), glance: async () => { throw new Error("mainnet down"); } });
  await h.run();
  assert.ok(h.logs.some((l) => l.includes("wake-up glance failed")));
});
