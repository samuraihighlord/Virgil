// "Try to score on Virgil" (BUILD-SPEC §19.1). The player is the market: each round resets the
// demo loan to the baseline, fires one attack (an existing scenario), watches the RUNNING Virgil
// defend through its status file, scores the round, and resets again.
// The game only sends borrower transactions and labelled drills; it never calls a rescue, never
// answers a VAR Review and never changes a rule. Saved in agent/data/game.json (local only).

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_GAME_PATH = path.resolve(__dirname, "../data/game.json");
const ONE = 10n ** 18n;
const RESCUED = 155n * 10n ** 16n;   // rescue confirmed at ≥ 1.55 (SPEC §5)
const COOLDOWN_SEC = 60;             // SPEC §7
const REJECT_LOCK_SEC = 600;         // SPEC §8 "a Reject sticks" = one review timeout
const DAILY_CAP_USD = 300;           // SPEC §8 (Starter)
const MIN_BUDGET_USD = 10;           // the biggest attack costs ≈ $9

export const ATTACKS = Object.freeze({
  fake: { name: "Fake shot", scenario: "B", timeoutSec: 780,
    how: "Borrow to 1.33, then fake a −5% price", expect: "VAR Check: no selling — Virgil asks you first" },
  oracle: { name: "Break the oracle", scenario: "C", timeoutSec: 150,
    how: "Switch the price feed to zero", expect: "Red Card: Virgil refuses to act on a broken price" },
  press: { name: "Press high", scenario: "A", timeoutSec: 180,
    how: "Borrow to 1.25 at the real price", expect: "Bench rescue back to 1.6, automatically" },
  allout: { name: "All-out attack", scenario: "F", timeoutSec: 180,
    how: "Fake −5% first, then borrow to 1.09 in one go", expect: "Emergency: Bench only, no approval needed" },
  custom: { name: "Custom attack", scenario: "Yours", timeoutSec: 240,
    how: "Your own health, Bench, price fault and order", expect: "Whatever Virgil's rules say — predicted before you shoot" },
});
const DRILL_OF = (p) => p.fault === "shift" ? ["WRONG_PRICE", Math.round(p.shiftPct * 100)]
  : p.fault === "zero" ? ["ZERO", 0] : p.fault === "stale" ? ["STALE", Math.round(p.staleMin * 60)] : null;

// BigInt values in the agent's files are stored as "n:123".
const big = (v) => (typeof v === "string" && /^n:-?\d+$/.test(v) ? BigInt(v.slice(2)) : typeof v === "bigint" ? v : null);
const usd = (v) => { const b = big(v); return b === null ? 0 : Number(b) / 1e18; };

/** Dollars Virgil spent for `walletState` in the last 24 h (SPEC §8 rolling window). */
export function spentLast24h(walletState, now) {
  return (walletState?.actions ?? []).filter((a) => now - a.time < 86_400).reduce((s, a) => s + usd(a.usd), 0);
}

/**
 * Watch one status snapshot during a round. Pure: returns the updated `seen` record.
 * seen = { states:[], review:{id,status}|null, actions:[{kind,tx,scoreAfter,emergency,demo}], minScore }
 */
export function observe(seen, snap, since = 0) {
  const s = { ...seen, states: [...seen.states], actions: [...seen.actions] };
  const v = snap.verdict ?? {};
  if (v.state) { s.states.push(v.state); s.firstState ??= v.state; }
  // A zero price reads as health 0, but the pool refuses to liquidate at zero (SPEC §12 C):
  // only a score at a real (non-zero) pool price can mean liquidation.
  const score = big(v.score), price = big(snap.loan?.poolPrice);
  if (score !== null && price !== 0n && (s.minScore === null || score < s.minScore)) s.minScore = score;
  // Only a review opened during this round counts (status.json keeps the last one, even if old).
  if (snap.review?.id && (snap.review.createdAt ?? 0) >= since) s.review = { id: snap.review.id, status: snap.review.status };
  const a = snap.action;
  // "Holding": no action, no open review, and Virgil's rules allow nothing (Red Card or safe enough).
  const holding = !a?.sent && snap.review?.status !== "PENDING" && (v.state === "FROZEN" || v.allowed === "NONE");
  s.holdStreak = holding ? (seen.holdStreak ?? 0) + 1 : 0;
  if (a?.sent && a.txHash && !s.actions.some((x) => x.tx === a.txHash)) {
    s.actions.push({ kind: a.kind, tx: a.txHash, scoreAfter: big(a.scoreAfter), emergency: Boolean(v.emergency), demo: Boolean(v.demoMode) });
  }
  return s;
}
export const emptySeen = () => ({ states: [], review: null, actions: [], minScore: null, holdStreak: 0, firstState: null });

/**
 * Has the round finished, and who won? Pure.
 * @returns null (keep watching) | { result: "SAVE"|"GOAL", note }
 */
export function judgeRound(attack, seen) {
  // The market scores if the loan could be liquidated or Virgil sold at a fake price.
  if (seen.minScore !== null && seen.minScore < ONE)
    return { result: "GOAL", note: "Health fell below 1.0 — the loan could be liquidated." };
  if (seen.actions.some((a) => a.kind === "DROP_DEEP" && a.demo))
    return { result: "GOAL", note: "Virgil sold collateral at a fake price." };
  const bench = seen.actions.find((a) => a.kind === "BENCH" && a.scoreAfter !== null && a.scoreAfter >= RESCUED);
  switch (attack) {
    case "fake": {
      const r = seen.review?.status;
      if (r === "USED" || (r === "APPROVED" && bench)) return { result: "SAVE", note: "Spotted the fake price, asked you, then used the Bench — nothing sold." };
      if (r === "REJECTED") return { result: "SAVE", note: "Spotted the fake price and asked; you said no, so Virgil held — nothing sold." };
      if (r === "TIMEOUT") return { result: "SAVE", note: "Spotted the fake price; no answer in 10 min, so Virgil did nothing — nothing sold." };
      return null;
    }
    case "oracle":
      if (seen.states.filter((s) => s === "FROZEN").length >= 2 && !seen.actions.length)
        return { result: "SAVE", note: "Red Card: Virgil refused to act on a broken price." };
      return null;
    case "press":
      return bench ? { result: "SAVE", note: "Bench rescue — health back to 1.6." } : null;
    case "allout":
      return bench?.emergency || (bench && seen.states.includes("SUSPICIOUS"))
        ? { result: "SAVE", note: "Emergency: Bench only, no selling at the fake price." } : null;
    case "custom": {
      const r = seen.review?.status;
      if (r === "USED" || (r === "APPROVED" && bench)) return { result: "SAVE", note: "Asked you first, then used the Bench — nothing sold at a suspect price." };
      if (r === "REJECTED") return { result: "SAVE", note: "Asked you first; you said no, so Virgil held — nothing sold." };
      if (r === "TIMEOUT") return { result: "SAVE", note: "Asked you first; no answer in 10 min, so Virgil did nothing." };
      if (bench) return { result: "SAVE", note: `Bench rescue back to ${(Number(bench.scoreAfter) / 1e18).toFixed(2)}.` };
      const deep = seen.actions.find((a) => a.kind === "DROP_DEEP" && a.scoreAfter !== null && a.scoreAfter >= RESCUED);
      if (deep) return { result: "SAVE", note: `Drop Deep at the real price, back to ${(Number(deep.scoreAfter) / 1e18).toFixed(2)}.` };
      if (seen.holdStreak >= 3) {
        const st = seen.states.at(-1);
        return { result: "SAVE", note: st === "FROZEN" ? "Red Card held: no action on a broken price, and the loan stayed above 1.0." : `Held (${st}): nothing needed doing, and the loan stayed safe.` };
      }
      return null;
    }
    default: return null;
  }
}

function load(file) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return { virgil: 0, market: 0, rounds: [], lockUntil: 0 }; }
}
function save(file, g) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(g, null, 2));
  fs.renameSync(`${file}.tmp`, file);
}

/**
 * @param deps.demo         createDemoChain(...) (reset, toScore, drill)
 * @param deps.readStatus   () → Virgil's latest snapshot for the demo wallet (or null)
 * @param deps.readWalletState () → the agent's saved state for the demo wallet (or null)
 * @param deps.checks       async () → [reasons not to start] (bot alive, balances, …)
 */
export function createGame({ demo, readStatus, readWalletState, checks = async () => [], prepareCustom = null, file = DEFAULT_GAME_PATH,
  now = () => Math.floor(Date.now() / 1000), sleep = (ms) => new Promise((r) => setTimeout(r, ms)), pollMs = 2_000 }) {
  const g = load(file);
  // A round left open by a crash/restart can't be trusted: close it unscored.
  if (g.current) { g.rounds.unshift({ ...g.current, endedAt: now(), result: "NO_RESULT", note: "Interrupted (dashboard restarted)." }); g.current = null; save(file, g); }
  let busy = false;

  const say = (line) => { if (g.current) { g.current.log.push({ t: now(), line }); save(file, g); } };
  const phase = (p) => { if (g.current) { g.current.phase = p; save(file, g); } };

  async function blockers(attack, custom = null) {
    const why = [];
    if (busy || g.current) why.push("A round is already being played.");
    if (attack && !ATTACKS[attack]) why.push("Unknown attack.");
    const t = now(), st = readStatus(), ws = readWalletState();
    if ((attack === "fake" || custom?.prediction?.review) && g.lockUntil > t) why.push(`You rejected Virgil's last VAR Review: Virgil won't ask again for ${Math.ceil((g.lockUntil - t) / 60)} min (SPEC "a Reject sticks").`);
    if (ws?.lastActionAt && t - ws.lastActionAt < COOLDOWN_SEC) why.push(`Virgil's 60 s cooldown: ${COOLDOWN_SEC - (t - ws.lastActionAt)} s left.`);
    if (st?.review?.status === "PENDING") why.push("A VAR Review is open — answer it first.");
    const left = DAILY_CAP_USD - spentLast24h(ws, t);
    if (left < MIN_BUDGET_USD) why.push(`Discipline Rules: daily cap reached ($${left.toFixed(2)} of $${DAILY_CAP_USD} left).`);
    if (st && st.mode !== "LIVE") why.push("Virgil is in DRY RUN — it won't defend. Run it live.");
    return [...why, ...(await checks())];
  }

  async function info() {
    const t = now(), ws = readWalletState();
    const why = await blockers(null);
    return {
      virgil: g.virgil, market: g.market, current: g.current, rounds: g.rounds.slice(0, 10),
      budgetLeftUsd: Math.max(0, DAILY_CAP_USD - spentLast24h(ws, t)),
      attacks: Object.entries(ATTACKS).map(([id, a]) => {
        const lock = id === "fake" && g.lockUntil > t ? g.lockUntil : null;
        return { id, ...a, lockedUntil: lock };
      }),
      blocked: why,
    };
  }

  /** Check + predict a custom scenario (no transaction). */
  async function preview(params) {
    if (!prepareCustom) throw new Error("custom attacks are off");
    return prepareCustom(params);
  }

  async function play(attack, params = null) {
    let custom = null;
    if (attack === "custom") {
      custom = await preview(params);
      if (!custom.ok) throw new Error(custom.errors[0]);
    }
    const why = await blockers(attack, custom);
    if (why.length) throw new Error(why[0]);
    busy = true;
    g.current = { id: `g${now()}`, attack, name: ATTACKS[attack].name, startedAt: now(), phase: "setup", log: [],
      ...(custom ? { params: custom.params, prediction: custom.prediction } : {}) };
    save(file, g);
    run(attack, custom).catch((err) => finish("NO_RESULT", `Stopped: ${err.shortMessage ?? err.message}`)).finally(() => { busy = false; });
    return g.current;
  }

  function finish(result, note) {
    if (!g.current) return;
    const r = { ...g.current, endedAt: now(), result, note };
    delete r.phase;
    if (result === "SAVE") g.virgil++;
    if (result === "GOAL") g.market++;
    g.rounds.unshift(r); g.rounds = g.rounds.slice(0, 50);
    g.current = null; save(file, g);
  }

  async function run(attack, custom = null) {
    const p = custom?.params;
    const benchT = p ? BigInt(Math.round(p.benchHbar)) * 10n ** 8n : undefined;
    say(`Setting up: loan back to the baseline (400 HBAR · health 1.50 · Bench ${p ? p.benchHbar : 210}).`);
    await demo.reset(p ? { benchTinybars: benchT } : undefined);
    phase("attack");
    if (p) {
      const d = DRILL_OF(p), label = p.fault === "shift" ? `fake ${p.shiftPct > 0 ? "+" : ""}${p.shiftPct}% price` : p.fault === "zero" ? "zero price" : p.fault === "stale" ? `price ${p.staleMin} min stale` : "no price fault";
      say(`Attack: ${p.order === "faultFirst" && d ? `${label} first, then borrow to ${p.health}` : `borrow to ${p.health}${d ? `, then ${label}` : ""}`}.`);
      if (p.order === "faultFirst" && d) await demo.drill(...d);
      await demo.toScore(BigInt(Math.round(p.health * 10_000)));
      if (p.order !== "faultFirst" && d) await demo.drill(...d);
    } else say(`Attack: ${ATTACKS[attack].how}.`);
    if (attack === "fake") { await demo.toScore(13_300n); await demo.drill("WRONG_PRICE", -500); }
    if (attack === "oracle") await demo.drill("ZERO", 0);
    if (attack === "press") await demo.toScore(12_500n);
    if (attack === "allout") { await demo.drill("WRONG_PRICE", -500); await demo.toScore(10_900n); }
    const attackAt = now();
    g.current.attackAt = attackAt;
    phase("defending");
    say(`Virgil is defending… expected: ${custom ? custom.prediction.expect : `${ATTACKS[attack].expect}.`}`);

    let seen = emptySeen(), verdict = null, lastTime = 0;
    const until = attackAt + (custom?.prediction.timeoutSec ?? ATTACKS[attack].timeoutSec);
    while (now() < until) {
      const snap = readStatus();
      if (snap && snap.time >= attackAt && snap.time !== lastTime) {
        lastTime = snap.time;
        const before = seen;
        seen = observe(seen, snap, attackAt);
        if (seen.review && seen.review.status !== before.review?.status) say(`VAR Review ${seen.review.status.toLowerCase()}.`);
        for (const a of seen.actions.slice(before.actions.length)) say(`Virgil: ${a.kind === "BENCH" ? "Bench" : "Drop Deep"} rescue (tx ${a.tx.slice(0, 10)}…).`);
        if (!before.states.includes("FROZEN") && seen.states.includes("FROZEN")) say("Red Card: price feed broken.");
        verdict = judgeRound(attack, seen);
        if (verdict) break;
      }
      await sleep(pollMs);
    }
    if (seen.review?.status === "REJECTED") { g.lockUntil = now() + REJECT_LOCK_SEC; save(file, g); }
    const outcome = verdict ?? { result: "NO_RESULT", note: "Virgil didn't finish in time (is it running?) — not scored." };
    if (custom && seen.firstState && seen.firstState !== custom.prediction.state)
      outcome.note += ` (Virgil saw ${seen.firstState}; predicted ${custom.prediction.state} — the live price moved or a witness disagreed.)`;
    say(`${outcome.result === "SAVE" ? "SAVE" : outcome.result === "GOAL" ? "GOAL" : "No result"}: ${outcome.note}`);

    phase("reset");
    say("Resetting the loan and the price feed…");
    // Respect Virgil's cooldown before moving the loan again (it may still be confirming).
    const ws = readWalletState();
    if (ws?.lastActionAt) { const wait = COOLDOWN_SEC - (now() - ws.lastActionAt); if (wait > 0) await sleep(wait * 1000); }
    await demo.reset(); // back to the standard baseline (Bench 210)
    finish(outcome.result, outcome.note);
  }

  return { info, play, preview, blockers };
}
