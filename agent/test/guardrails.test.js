// Discipline Rules tests (SPEC §8): every branch, offline.
import { test } from "node:test";
import assert from "node:assert/strict";
import { checkRules, spentLast24h, DECISION } from "../src/guardrails.js";
import { ALLOWED, STATE } from "../src/judge.js";
import { RULES } from "../src/config.js";

const USD = (n) => BigInt(Math.round(n * 100)) * 10n ** 16n;
const NOW = 1_800_000_000;
const RICH = 100n * 10n ** 8n; // agent has 100 HBAR
const v = (allowed, emergency = false, state = STATE.REAL_DROP) => ({ allowed, emergency, state });
const run = (o) => checkRules({ history: { actions: [], lastActionAt: null }, agentBalanceTinybars: RICH, now: NOW, rules: RULES, ...o });

test("A: REAL_DROP, $5.60 → EXECUTE automatically (under $50)", () => {
  const d = run({ verdict: v(ALLOWED.CLEARANCE), amountUsd: USD(5.6) });
  assert.equal(d.decision, DECISION.EXECUTE);
  assert.equal(d.reason, "WITHIN_AUTO_LIMIT");
  assert.equal(d.capped, false);
});

test("REAL_DROP above $50 → NEEDS_REVIEW; in Emergency → EXECUTE", () => {
  assert.equal(run({ verdict: v(ALLOWED.CLEARANCE), amountUsd: USD(60) }).decision, DECISION.NEEDS_REVIEW);
  const e = run({ verdict: v(ALLOWED.CLEARANCE, true), amountUsd: USD(60) });
  assert.equal(e.decision, DECISION.EXECUTE);
  assert.equal(e.reason, "EMERGENCY_OVERRIDE");
});

test("B: SUSPICIOUS Bench → always NEEDS_REVIEW, even when small", () => {
  const d = run({ verdict: v(ALLOWED.BENCH_WITH_REVIEW, false, STATE.SUSPICIOUS), amountUsd: USD(5) });
  assert.equal(d.decision, DECISION.NEEDS_REVIEW);
});

test("F: SUSPICIOUS + score < 1.1 → Emergency Bench EXECUTE", () => {
  const d = run({ verdict: v(ALLOWED.BENCH_EMERGENCY, true, STATE.SUSPICIOUS), amountUsd: USD(9.35) });
  assert.equal(d.decision, DECISION.EXECUTE);
});

test("allowed NONE or nothing to do → BLOCKED", () => {
  assert.equal(run({ verdict: v(ALLOWED.NONE, false, STATE.FROZEN), amountUsd: USD(5) }).decision, DECISION.BLOCKED);
  assert.equal(run({ verdict: v(ALLOWED.CLEARANCE), amountUsd: 0n }).reason, "NOTHING_TO_DO");
});

test("per-action cap $100: a $150 emergency action is capped to $100", () => {
  const d = run({ verdict: v(ALLOWED.CLEARANCE, true), amountUsd: USD(150) });
  assert.equal(d.decision, DECISION.EXECUTE);
  assert.equal(d.amountUsd, USD(100));
  assert.equal(d.capped, true);
});

test("daily cap $300 rolling 24 h: $280 spent → max $20 now; $300 spent → BLOCKED; old spend expires", () => {
  const h = (usd, ago) => ({ actions: [{ time: NOW - ago, usd: USD(usd) }], lastActionAt: NOW - ago });
  const partial = run({ verdict: v(ALLOWED.CLEARANCE, true), amountUsd: USD(50), history: h(280, 3_600) });
  assert.equal(partial.amountUsd, USD(20));
  assert.equal(partial.capped, true);
  assert.equal(run({ verdict: v(ALLOWED.CLEARANCE, true), amountUsd: USD(5), history: h(300, 3_600) }).reason, "DAILY_CAP_REACHED");
  assert.equal(run({ verdict: v(ALLOWED.CLEARANCE, true), amountUsd: USD(5), history: h(300, 90_000) }).decision, DECISION.EXECUTE);
});

test("cooldown 60 s between Clearances", () => {
  const d = run({ verdict: v(ALLOWED.CLEARANCE), amountUsd: USD(5), history: { actions: [], lastActionAt: NOW - 20 } });
  assert.equal(d.decision, DECISION.BLOCKED);
  assert.equal(d.reason, "COOLDOWN_40s_LEFT");
  assert.equal(run({ verdict: v(ALLOWED.CLEARANCE), amountUsd: USD(5), history: { actions: [], lastActionAt: NOW - 60 } }).decision, DECISION.EXECUTE);
});

test("agent below 20 HBAR → BLOCKED (can't pay fees)", () => {
  const d = run({ verdict: v(ALLOWED.CLEARANCE, true), amountUsd: USD(5), agentBalanceTinybars: 19n * 10n ** 8n });
  assert.equal(d.reason, "AGENT_LOW_FEES");
});

test("spentLast24h sums only the last 24 h", () => {
  const h = { actions: [{ time: NOW - 100, usd: USD(10) }, { time: NOW - 90_000, usd: USD(99) }] };
  assert.equal(spentLast24h(h, NOW), USD(10));
});
