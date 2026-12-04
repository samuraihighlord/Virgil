import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ethers } from "ethers";
import { RULES } from "../src/config.js";
import { effectiveRules, demotionReason, demote, emptyPower, signRaise, applyRaise } from "../src/earnedPower.js";
import { computeFingerprint } from "../src/fingerprint.js";
import { consentForDropDeep } from "../src/actions.js";
import { consentProblem } from "../src/consent.js";
import { powerTick } from "../src/powerRun.js";

const USD = (n) => BigInt(n) * 10n ** 18n;

test("limits per level: Veteran $200/$600, Starter $100/$300, Rookie $50/$150; review stays $50", () => {
  for (const [lvl, a, d] of [["VETERAN", 200, 600], ["STARTER", 100, 300], ["ROOKIE", 50, 150]]) {
    const r = effectiveRules(RULES, lvl);
    assert.deepEqual([r.maxPerActionUsd, r.maxPerDayUsd, r.reviewAboveUsd], [USD(a), USD(d), USD(50)]);
  }
  assert.equal(effectiveRules(RULES, "NONSENSE").maxPerActionUsd, USD(50)); // unknown → tightest
});

test("demotion: failed or unconfirmed rescues count; partial ones (small Bench, caps) don't", () => {
  const sent = (extra = {}, alerts = []) => ({ alerts, decision: {}, action: { sent: true, mirror: { confirmed: true }, rescueConfirmed: true, ...extra } });
  assert.equal(demotionReason(sent()), null);
  assert.equal(demotionReason({ alerts: ["DROP_DEEP_FAILED: reverted"] }), "DROP_DEEP_FAILED");
  assert.equal(demotionReason(sent({ mirror: { confirmed: false } })), "TX_NOT_CONFIRMED_ON_MIRROR");
  assert.equal(demotionReason(sent({ rescueConfirmed: false })), "RESCUE_NOT_CONFIRMED");
  assert.equal(demotionReason(sent({ rescueConfirmed: false }, ["BENCH_LOW_TOP_UP"])), null); // custom game round 1.20 + Bench 50
  assert.equal(demotionReason({ ...sent({ rescueConfirmed: false }), decision: { capped: true } }), null);
  assert.equal(demotionReason({ alerts: ["VAR_REVIEW_REQUIRED"] }), null);
});

test("down one level at a time, never below Rookie", () => {
  let p = { level: "VETERAN", since: 0, history: [] };
  p = demote(p, "X", 10).power; assert.equal(p.level, "STARTER");
  p = demote(p, "X", 20).power; assert.equal(p.level, "ROOKIE");
  const r = demote(p, "X", 30); assert.equal(r.power.level, "ROOKIE"); assert.equal(r.changed, false);
});

test("only the owner's fresh signature for THIS agent can change the level; no replay", async () => {
  const owner = ethers.Wallet.createRandom(), other = ethers.Wallet.createRandom();
  const agent = ethers.Wallet.createRandom().address;
  const p = { level: "ROOKIE", since: 1000, history: [] };
  const now = 2000;
  const good = await signRaise(owner, { level: "STARTER", agent, issuedAt: 1990 });
  const ok = applyRaise(p, good, { owner: owner.address, agent, now });
  assert.equal(ok.power.level, "STARTER");
  assert.match(applyRaise(ok.power, good, { owner: owner.address, agent, now }).error, /replay/);
  assert.match(applyRaise(p, await signRaise(other, { level: "VETERAN", agent, issuedAt: 1990 }), { owner: owner.address, agent, now }).error, /not signed by the owner/);
  assert.match(applyRaise(p, { ...good, level: "VETERAN" }, { owner: owner.address, agent, now }).error, /owner/); // tampered
  assert.match(applyRaise(p, good, { owner: owner.address, agent: other.address, now }).error, /another agent/);
  assert.match(applyRaise(p, good, { owner: owner.address, agent, now: 1990 + 601 }).error, /expired/);
});

test("powerTick: a FALSE_ALARM demotes; a dropped-off raise is used once; dry run changes nothing", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "virgil-power-"));
  const raisePath = path.join(dir, "raise.json");
  const owner = ethers.Wallet.createRandom(), agent = ethers.Wallet.createRandom().address;
  const state = { version: 1, wallets: {}, power: emptyPower(100) };
  let saves = 0;
  const ctx = { state, owner: owner.address, agent, execute: true, raisePath, now: () => 200, save: () => saves++ };
  assert.equal(powerTick({ ...ctx, execute: false }, { alerts: [] }, ["FALSE_ALARM"]).events.length, 0);
  assert.equal(state.power.level, "STARTER");
  assert.equal(powerTick(ctx, { alerts: [] }, ["CORRECT", "FALSE_ALARM"]).events[0].kind, "DOWN");
  assert.equal(state.power.level, "ROOKIE");
  fs.writeFileSync(raisePath, JSON.stringify(await signRaise(owner, { level: "STARTER", agent, issuedAt: 210 })));
  const ev = powerTick({ ...ctx, now: () => 220 }, { alerts: [] }).events;
  assert.deepEqual([ev[0].kind, state.power.level, fs.existsSync(raisePath)], ["SET", "STARTER", false]);
  fs.writeFileSync(raisePath, "not json");
  assert.equal(powerTick({ ...ctx, now: () => 230 }, { alerts: [] }).events[0].kind, "REFUSED");
  assert.equal(saves, 2);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("fingerprint: changes with decision code or numbers, ignores line endings", () => {
  const files = { "judge.js": "a", "planner.js": "b", "guardrails.js": "c", "actions.js": "d" };
  const fp = (f, numbers = { x: 1n }) => computeFingerprint({ read: (n) => f[n], numbers }).fingerprint;
  const base = fp(files);
  assert.match(base, /^0x[0-9a-f]{64}$/);
  assert.equal(fp({ ...files, "judge.js": "a" }), base);
  assert.notEqual(fp({ ...files, "actions.js": "d2" }), base);
  assert.notEqual(fp(files, { x: 2n }), base);
  assert.equal(fp({ ...files, "planner.js": "b\r\n" }), fp({ ...files, "planner.js": "b\n" }));
});

test("consent for Drop Deep: expired, Bench-only, new fingerprint → no selling; else the cap", () => {
  const FP = "0x" + "ab".repeat(32);
  const c = { maxTinybarsPerCall: 1000n * 10n ** 8n, expiry: 5000n, fingerprint: FP };
  assert.deepEqual(consentForDropDeep(c, { fingerprint: FP, now: 4000 }), { ok: true, capTinybars: c.maxTinybarsPerCall });
  assert.equal(consentForDropDeep(c, { fingerprint: FP, now: 5000 }).reason, "CONSENT_EXPIRED");
  assert.equal(consentForDropDeep({ ...c, expiry: 0n }, { fingerprint: FP, now: 1 }).reason, "NO_SELLING_CONSENT");
  assert.equal(consentForDropDeep({ ...c, maxTinybarsPerCall: 0n }, { fingerprint: FP, now: 1 }).reason, "CONSENT_BENCH_ONLY");
  assert.equal(consentForDropDeep(c, { fingerprint: "0x" + "cd".repeat(32), now: 1 }).reason, "FINGERPRINT_CHANGED_RECONSENT");
  assert.equal(consentForDropDeep(c, { fingerprint: undefined, now: 1 }).reason, "FINGERPRINT_CHANGED_RECONSENT"); // fail closed
  const st = { guardian: "0xA", expiry: 1_000_000n, fingerprint: FP };
  assert.equal(consentProblem(st, { agent: "0xa", fingerprint: FP, now: 0 }), null);
  assert.match(consentProblem(st, { agent: "0xa", fingerprint: FP, now: 1_000_000 - 3600 }), /within a day/);
});
