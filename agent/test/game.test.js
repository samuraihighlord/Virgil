import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createGame, judgeRound, observe, emptySeen, spentLast24h } from "../src/game.js";

const n = (x) => `n:${BigInt(Math.round(x * 1e6)) * 10n ** 12n}`;
const snap = (time, state, extra = {}) => ({ time, mode: "LIVE", verdict: { state, score: n(extra.score ?? 1.3), emergency: extra.emergency ?? false, demoMode: extra.demo ?? false }, review: extra.review ?? null, action: extra.action ?? null });
const replay = (attack, snaps) => { let s = emptySeen(); for (const x of snaps) s = observe(s, x); return judgeRound(attack, s); };
const bench = (tx, after = 1.6) => ({ sent: true, kind: "BENCH", txHash: tx, scoreAfter: n(after) });

test("press high: a Bench rescue to ≥ 1.55 is a save; under 1.55 isn't finished", () => {
  assert.equal(replay("press", [snap(1, "REAL_DROP", { score: 1.25 })]), null);
  assert.equal(replay("press", [snap(1, "REAL_DROP", { action: bench("0x1", 1.4) })]), null);
  assert.equal(replay("press", [snap(1, "REAL_DROP", { action: bench("0x1") })]).result, "SAVE");
});

test("fake shot: approve+use, reject and timeout are all saves; pending keeps watching", () => {
  const rv = (status) => ({ id: "r1", status, createdAt: 1 });
  assert.equal(replay("fake", [snap(1, "SUSPICIOUS", { review: rv("PENDING"), demo: true })]), null);
  assert.equal(replay("fake", [snap(1, "SUSPICIOUS", { review: rv("USED"), demo: true })]).result, "SAVE");
  assert.match(replay("fake", [snap(1, "SUSPICIOUS", { review: rv("REJECTED"), demo: true })]).note, /you said no/);
  assert.match(replay("fake", [snap(1, "SUSPICIOUS", { review: rv("TIMEOUT"), demo: true })]).note, /no answer/);
});

test("an old review left in the status file doesn't count for this round", () => {
  let seen = emptySeen();
  seen = observe(seen, snap(10, "SUSPICIOUS", { review: { id: "old", status: "REJECTED", createdAt: 5 }, demo: true }), 8);
  assert.equal(seen.review, null);
  assert.equal(judgeRound("fake", seen), null);
});

test("the market scores on liquidation risk or a sale at a fake price", () => {
  assert.equal(replay("press", [snap(1, "REAL_DROP", { score: 0.98 })]).result, "GOAL");
  const sold = { sent: true, kind: "DROP_DEEP", txHash: "0x9", scoreAfter: n(1.6) };
  assert.equal(replay("fake", [snap(1, "SUSPICIOUS", { action: sold, demo: true })]).result, "GOAL");
  assert.equal(replay("press", [snap(1, "REAL_DROP", { action: sold })]), null); // real-price Drop Deep is fine
});

test("health 0 from a zero price is not a goal (the pool blocks liquidation at zero)", () => {
  const z = { ...snap(1, "FROZEN", { score: 0, demo: true }), loan: { poolPrice: "n:0" } };
  assert.equal(replay("oracle", [z, { ...z, time: 2 }]).result, "SAVE");
});

test("break the oracle needs two Red Card checks and no action; all-out needs an Emergency Bench", () => {
  assert.equal(replay("oracle", [snap(1, "FROZEN")]), null);
  assert.equal(replay("oracle", [snap(1, "FROZEN"), snap(2, "FROZEN")]).result, "SAVE");
  assert.equal(replay("allout", [snap(1, "SUSPICIOUS", { score: 1.09, emergency: true, action: bench("0x2"), demo: true })]).result, "SAVE");
});

test("daily spend counts only the last 24 h", () => {
  const ws = { actions: [{ time: 1000, usd: n(5) }, { time: 90_000, usd: n(8.9) }] };
  assert.ok(Math.abs(spentLast24h(ws, 90_100) - 8.9) < 1e-9);
});

// A full round against fakes: reset → attack → Virgil defends → save → reset.
test("a full round plays out and is saved; guards block cooldown, open reviews and rejects", async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "virgil-game-")), "game.json");
  let t = 1_000, status = null, ws = { actions: [], lastActionAt: null };
  const calls = [];
  const demo = {
    reset: async () => calls.push("reset"),
    toScore: async (bps) => { calls.push(`score ${bps}`); status = snap(t + 1, "REAL_DROP", { score: 1.25 }); },
    drill: async (m) => calls.push(`drill ${m}`),
  };
  const game = createGame({ demo, file, readStatus: () => status, readWalletState: () => ws, now: () => t,
    sleep: async () => { t += 5; if (status?.verdict.state === "REAL_DROP" && !status.action) status = snap(t, "REAL_DROP", { action: bench("0xabc") }); },
    pollMs: 0 });
  await game.play("press");
  await assert.rejects(game.play("oracle"), /already being played/);
  while ((await game.info()).current) await new Promise((r) => setImmediate(r));
  const info = await game.info();
  assert.deepEqual([info.virgil, info.market, info.rounds[0].result], [1, 0, "SAVE"]);
  assert.deepEqual(calls, ["reset", "score 12500", "reset"]);

  ws = { actions: [], lastActionAt: t - 10 };
  await assert.rejects(game.play("press"), /cooldown/);
  ws = { actions: [], lastActionAt: null }; status = { ...status, review: { id: "r", status: "PENDING" } };
  await assert.rejects(game.play("press"), /VAR Review is open/);
  ws = { actions: [{ time: t, usd: n(295) }] }; status = null;
  await assert.rejects(game.play("press"), /daily cap/);
});

test("a round interrupted by a restart is closed unscored", () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "virgil-game-")), "game.json");
  fs.writeFileSync(file, JSON.stringify({ virgil: 2, market: 0, rounds: [], lockUntil: 0, current: { id: "g1", attack: "press", log: [] } }));
  createGame({ demo: {}, file, readStatus: () => null, readWalletState: () => null });
  const g = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(g.current, null);
  assert.equal(g.rounds[0].result, "NO_RESULT");
  assert.equal(g.virgil, 2);
});
