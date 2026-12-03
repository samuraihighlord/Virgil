// SaucerSwap second route (mirror node) + loan glance tests (SPEC §3, §9, §14). Offline.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ethers } from "ethers";
import { readSaucerSwap, readSaucerSwapWithFallback, mirrorPool, POOL_ABI } from "../src/readers/saucerswap.js";
import { runLoop } from "../src/loop.js";
import { defaultIntervals } from "../src/schedule.js";
import { SPEC } from "../src/config.js";
import { gapBps } from "../src/units.js";

const P005 = 5n * 10n ** 16n;
function isqrt(n) { if (n < 2n) return n; let x = n, y = (x + 1n) / 2n; while (y < x) { x = y; y = (x + n / x) / 2n; } return x; }
const SQRT = isqrt((5n * 2n ** 192n) / 10_000n); // WHBAR token0 at $0.05

/** Fake pool; counts calls; can fail or hang. */
function fakePool({ fail = false, hang = false } = {}) {
  const calls = { token: 0, price: 0 };
  const go = (v, kind) => async () => {
    calls[kind]++;
    if (hang) return new Promise(() => {});
    if (fail) throw new Error("request timeout");
    return v;
  };
  return {
    calls,
    slot0: go({ sqrtPriceX96: SQRT, tick: -76000n }, "price"),
    liquidity: go(10n ** 15n, "price"),
    token0: go(SPEC.whbarMainnet, "token"),
    token1: go(SPEC.usdcMainnet, "token"),
  };
}

test("token pair is verified once, then cached (2 reads per check instead of 4)", async () => {
  const pool = fakePool();
  const cache = {};
  await readSaucerSwap(pool, SPEC, cache);
  await readSaucerSwap(pool, SPEC, cache);
  assert.equal(pool.calls.token, 2); // token0 + token1, first check only
  assert.equal(cache.whbarIsToken0, true);
});

test("relay works → used, route=relay; fallback untouched", async () => {
  const relay = fakePool(), mirror = fakePool();
  const r = await readSaucerSwapWithFallback(relay, mirror, SPEC, {}, 1000);
  assert.equal(r.ok, true);
  assert.equal(r.meta.route, "relay");
  assert.equal(mirror.calls.price, 0);
});

test("relay times out → mirror answers, route=mirror, same price", async () => {
  const r = await readSaucerSwapWithFallback(fakePool({ hang: true }), fakePool(), SPEC, {}, 50);
  assert.equal(r.ok, true);
  assert.equal(r.meta.route, "mirror");
  assert.ok(gapBps(r.price, P005) <= 1n);
});

test("both routes fail → throws with both reasons (safeRead turns it into ok:false)", async () => {
  await assert.rejects(readSaucerSwapWithFallback(fakePool({ fail: true }), fakePool({ fail: true }), SPEC, {}, 100),
    /relay: request timeout; mirror: request timeout/);
});

test("mirrorPool encodes the call and decodes the result like a contract", async () => {
  const iface = new ethers.Interface(POOL_ABI);
  const sent = [];
  const fakeFetch = async (url, init) => {
    const body = JSON.parse(init.body);
    sent.push({ url, body });
    const fn = iface.getFunction(body.data.slice(0, 10)).name;
    const value = { liquidity: [123n], token0: [SPEC.whbarMainnet] }[fn];
    return { ok: true, json: async () => ({ result: iface.encodeFunctionResult(fn, value) }) };
  };
  const pool = mirrorPool("https://mirror.example", "0x" + "c5".repeat(20), fakeFetch);
  assert.equal(await pool.liquidity(), 123n);
  assert.equal((await pool.token0()).toLowerCase(), SPEC.whbarMainnet.toLowerCase());
  assert.equal(sent[0].url, "https://mirror.example/api/v1/contracts/call");
  assert.equal(sent[0].body.estimate, false);
});

test("mirrorPool: HTTP 429 → error (so the read fails closed)", async () => {
  const pool = mirrorPool("https://m", "0x" + "00".repeat(20), async () => ({ ok: false, status: 429 }));
  await assert.rejects(pool.liquidity(), /HTTP 429/);
});

// ── Loan glance (SPEC §9) ─────────────────────────────────────────────
function harness({ tick, glanceLoan, seconds }) {
  let t = 1_000;
  const logs = [];
  return {
    logs,
    run: () => runLoop({
      wallets: ["0xa"], intervals: defaultIntervals(), tick, glance: async () => null, glanceLoan,
      now: () => t, sleep: async (ms) => { t += ms / 1000; }, log: (l) => logs.push(l), shouldStop: () => t > 1_000 + seconds,
    }),
  };
}
const calm = { verdict: { state: "CALM", band: "HOLDING" } };
const score = (s) => BigInt(Math.round(s * 1e4)) * 10n ** 14n;

test("borrowing during a 15-min CALM wait → noticed within ~10 s", async () => {
  let checks = 0;
  let current = score(1.6);
  const h = harness({
    seconds: 60,
    // a full check sees the same pool score the glance sees (both read getAccountData)
    tick: async () => { checks++; return { verdict: { state: current < score(1.3) ? "REAL_DROP" : "CALM", band: current < score(1.3) ? "ACT" : "HOLDING" } }; },
    glanceLoan: async () => { if (checks === 1) current = score(1.25); return { score: current, priceUpdatedAt: null, demoMode: false }; }, // borrower acts after 1st check
  });
  await h.run();
  // initial CALM check, then the glance at ~10 s triggers REAL_DROP checks (every 10 s after that).
  // Without the glance, the 900 s CALM interval would give just 1 check in 60 s.
  assert.ok(checks >= 2, `checks ${checks}`);
  assert.equal(h.logs.filter((l) => l.includes("LOAN GLANCE") && l.includes("HOLDING → ACT")).length, 1); // fires once
  const firstWake = h.logs.findIndex((l) => l.includes("LOAN GLANCE"));
  assert.ok(firstWake > -1);
});

test("same band → no extra checks; glance errors aren't fatal", async () => {
  let checks = 0;
  const h = harness({ seconds: 60, tick: async () => { checks++; return calm; }, glanceLoan: async () => { throw new Error("rpc down"); } });
  await h.run();
  assert.equal(checks, 1);
  assert.ok(h.logs.some((l) => l.startsWith("loan glance failed")));
  let checks2 = 0;
  const h2 = harness({ seconds: 60, tick: async () => { checks2++; return calm; }, glanceLoan: async () => ({ score: score(1.7), priceUpdatedAt: null, demoMode: false }) });
  await h2.run();
  assert.equal(checks2, 1);
});

// ── Glance also catches stale prices and drill switches (scenario C live run found the gap) ──
import { glanceReason } from "../src/schedule.js";

test("glanceReason: band change, drill switch, stale price; nothing otherwise", () => {
  const last = { band: "HOLDING", demoMode: false, state: "CALM" };
  const fresh = { band: "HOLDING", demoMode: false, priceUpdatedAt: 1_000 };
  assert.equal(glanceReason(last, fresh, 1_100, 3_960), null);
  assert.match(glanceReason(last, { ...fresh, band: "ACT" }, 1_100, 3_960), /band HOLDING → ACT/);
  assert.match(glanceReason(last, { ...fresh, demoMode: true }, 1_100, 3_960), /drill switched on/);
  assert.match(glanceReason(last, { ...fresh, priceUpdatedAt: 1_000 - 10_800 }, 1_100, 3_960), /stale/);
  // already FROZEN: a still-stale price doesn't keep re-triggering
  assert.equal(glanceReason({ ...last, state: "FROZEN" }, { ...fresh, priceUpdatedAt: -9_800 }, 1_100, 3_960), null);
});

test("a stale-price drill during a 15-min CALM wait is checked within ~10 s", async () => {
  let checks = 0;
  let updatedAt = 1_000; // fresh at start (fake clock starts at 1000)
  let t = 1_000;
  const logs = [];
  await runLoop({
    wallets: ["0xa"], intervals: defaultIntervals(), glance: async () => null, maxPriceAgeSec: 3_960,
    tick: async () => { checks++; return { verdict: { state: checks === 1 ? "CALM" : "FROZEN", band: "HOLDING", demoMode: checks > 1 } }; },
    glanceLoan: async () => { if (checks === 1) updatedAt = t - 10_800; return { score: 17n * 10n ** 17n, priceUpdatedAt: updatedAt, demoMode: checks === 1 }; },
    now: () => t, sleep: async (ms) => { t += ms / 1000; }, log: (l) => logs.push(l), shouldStop: () => t > 1_030,
  });
  assert.ok(checks >= 2, `checks ${checks}`);
  assert.ok(logs.some((l) => l.includes("LOAN GLANCE") && /drill switched on|stale/.test(l)));
});
