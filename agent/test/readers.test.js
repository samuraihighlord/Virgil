// Reader tests with fake contracts (offline). Checks the maths, the safety checks,
// and that readers NEVER throw (SPEC §16).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readProtocol } from "../src/readers/protocol.js";
import { readSaucerSwap } from "../src/readers/saucerswap.js";
import { readSupra } from "../src/readers/supra.js";
import { safeRead } from "../src/readers/result.js";
import { SPEC } from "../src/config.js";
import { gapBps, nowSec } from "../src/units.js";

const P005 = 5n * 10n ** 16n; // $0.05, 18 decimals
const OTHER = "0x" + "ab".repeat(20);

function isqrt(n) {
  if (n < 2n) return n;
  let x = n, y = (x + 1n) / 2n;
  while (y < x) { x = y; y = (x + n / x) / 2n; }
  return x;
}

// Fake SaucerSwap pool: WHBAR = token0 at $0.05 unless overridden.
function fakePool({ liquidity = 10n ** 15n, token0 = SPEC.whbarMainnet, token1 = SPEC.usdcMainnet } = {}) {
  const sqrtPriceX96 = isqrt((5n * 2n ** 192n) / 10_000n);
  return {
    slot0: async () => ({ sqrtPriceX96, tick: -76000n }),
    liquidity: async () => liquidity,
    token0: async () => token0,
    token1: async () => token1,
  };
}

test("protocol: passes adapter price and demo flag through", async () => {
  const t = nowSec() - 100n;
  const r = await readProtocol({ getPrice: async () => [P005, t, true] });
  assert.equal(r.ok, true);
  assert.equal(r.price, P005);
  assert.equal(r.meta.demoMode, true);
  assert.ok(r.ageSec >= 100n);
});

test("protocol: zero price is still a successful read (judge decides FROZEN)", async () => {
  const r = await readProtocol({ getPrice: async () => [0n, nowSec(), true] });
  assert.equal(r.ok, true);
  assert.equal(r.price, 0n);
});

test("saucerswap: $0.05 pool reads as $0.05, age 0", async () => {
  const r = await readSaucerSwap(fakePool(), SPEC);
  assert.equal(r.ok, true);
  assert.ok(gapBps(r.price, P005) <= 1n);
  assert.ok(r.ageSec <= 1n);
});

test("saucerswap: shallow pool (< $1,000 per 1% move) → not a valid witness", async () => {
  const r = await readSaucerSwap(fakePool({ liquidity: 10n ** 9n }), SPEC);
  assert.equal(r.ok, false);
  assert.match(r.error, /too shallow/);
});

test("saucerswap: deep pool reports its depth in meta", async () => {
  const r = await readSaucerSwap(fakePool(), SPEC);
  assert.equal(r.ok, true);
  assert.ok(r.meta.depthUsd >= SPEC.saucerswapMinDepthUsd);
});

test("saucerswap: wrong pool (not WHBAR/USDC) is rejected", async () => {
  const r = await readSaucerSwap(fakePool({ token1: OTHER }), SPEC);
  assert.equal(r.ok, false);
  assert.match(r.error, /not WHBAR\/USDC/);
});

test("supra: 18-decimal price and millisecond time are converted", async () => {
  const r = await readSupra({
    getSvalue: async () => ({ round: 1n, decimals: 18n, time: 1796251545149n, price: 50163500000000000n }),
  }, 432n);
  assert.equal(r.ok, true);
  assert.equal(r.price, 50163500000000000n);
  assert.equal(r.updatedAt, 1796251545n);
});

test("supra: empty feed → not ok", async () => {
  const r = await readSupra({ getSvalue: async () => ({ round: 0n, decimals: 18n, time: 0n, price: 0n }) }, 432n);
  assert.equal(r.ok, false);
});

test("safeRead: a throwing reader becomes ok:false, never throws", async () => {
  const r = await safeRead("protocol", async () => { throw new Error("RPC down"); }, 1000, { retries: 0 });
  assert.equal(r.ok, false);
  assert.equal(r.error, "RPC down");
});

test("safeRead: a hanging reader times out", async () => {
  const r = await safeRead("saucerswap", () => new Promise(() => {}), 50, { retries: 0 });
  assert.equal(r.ok, false);
  assert.match(r.error, /timed out/);
});

test("safeRead: retries once after a blip and succeeds (SPEC §16)", async () => {
  let calls = 0;
  const r = await safeRead("saucerswap", async () => {
    calls += 1;
    if (calls === 1) throw new Error("request timeout");
    return { source: "saucerswap", ok: true, price: 1n };
  }, 1000, { retries: 1, backoffMs: 10 });
  assert.equal(r.ok, true);
  assert.equal(calls, 2);
});

test("safeRead: still failing after retries → failed read, says how many attempts", async () => {
  let calls = 0;
  const r = await safeRead("saucerswap", async () => { calls += 1; throw new Error("429"); }, 1000, { retries: 2, backoffMs: 5 });
  assert.equal(r.ok, false);
  assert.equal(calls, 3);
  assert.match(r.error, /after 3 attempts/);
});

test("safeRead: an ok:false answer (e.g. shallow pool) is NOT retried", async () => {
  let calls = 0;
  const r = await safeRead("saucerswap", async () => { calls += 1; return { source: "saucerswap", ok: false, error: "pool too shallow" }; }, 1000, { retries: 2, backoffMs: 5 });
  assert.equal(r.ok, false);
  assert.equal(calls, 1);
});
