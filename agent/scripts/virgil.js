// Virgil — the always-on defender (SPEC §9, §16).
// Run from /agent:
//   npm run virgil                       → DRY RUN: judges and plans, sends nothing, posts nothing
//   npm run virgil -- --execute          → live: rescues and posts Match Reports
// Options (SPEC §9 ranges are enforced; invalid values refuse to start):
//   --calm 60   --watch 20   --pressure 10   --frozen 10   (seconds)
//   --wake-pct 3   --no-wake
//   --wallets 0xA,0xB      (default: the borrower from .env)
// Stop with Ctrl+C (or `npm run service -- stop`): it finishes the current check, saves state, and exits cleanly.

import { ethers } from "ethers";
import { loadConfig, loadKeys } from "../src/config.js";
import { createReaders, readLoanFor } from "../src/readers/index.js";
import { readSaucerSwapWithFallback } from "../src/readers/saucerswap.js";
import { createActors, clearanceTick, DEFAULT_DECISIONS_DIR } from "../src/actions.js";
import { loadState, saveState } from "../src/state.js";
import { createHcsClient } from "../src/hcs.js";
import { reportTick, walletIdOf, flushOutbox } from "../src/reporter.js";
import { defaultIntervals, validateIntervals } from "../src/schedule.js";
import { runLoop } from "../src/loop.js";
import { format18 } from "../src/units.js";
import { snapshotOf, writeStatus } from "../src/status.js";
import { createReasoner } from "../src/reason.js";
import { createNotifier } from "../src/notify.js";
import { createTelegram } from "../src/telegram.js";
import { acquireLock } from "../src/lock.js";
import { refereeTick, refereeSummary } from "../src/refereeRun.js";
import { computeCard, fetchMatchReports, cardText } from "../src/card.js";
import { highlightPng } from "../src/highlight.js";
import { DEFAULT_GAME_PATH } from "../src/game.js";
import fs from "node:fs";
import { computeFingerprint } from "../src/fingerprint.js";
import { powerOf, powerTick } from "../src/powerRun.js";
import { levelName, effectiveRules } from "../src/earnedPower.js";

const flag = (name) => process.argv.includes(`--${name}`);
const opt = (name) => { const i = process.argv.indexOf(`--${name}`); return i > -1 ? process.argv[i + 1] : undefined; };

// ── Startup: validate everything; this is the only place Virgil may exit on its own (§16) ──
const execute = flag("execute");
const config = loadConfig();
const keys = loadKeys();
const intervals = defaultIntervals();
for (const k of ["calm", "watch", "pressure", "frozen"]) if (opt(k)) intervals[k] = Number(opt(k));
if (opt("wake-pct")) intervals.wakePct = Number(opt("wake-pct"));
if (flag("no-wake")) intervals.wakeOn = false;
validateIntervals(intervals);
if (execute && !config.hcsTopicId) throw new Error("HCS_TOPIC_ID missing: run `npm run topic:create` first");
// One Virgil at a time: two copies could both act on the same loan (and fight over Telegram updates).
let releaseLock;
try { releaseLock = acquireLock(); } catch (err) { console.error(err.message); process.exit(1); }
process.on("exit", releaseLock);

const readers = createReaders(config);
const actors = createActors(readers, keys, config);
const wallets = (opt("wallets") ?? new ethers.Wallet(keys.borrower).address)
  .split(",").map((a) => ethers.getAddress(a.trim()));
const state = loadState();
// Brain fingerprint (SPEC §18.4): declared to the pool with every Drop Deep; the borrower consented to it.
const { fingerprint } = computeFingerprint();
const owner = new ethers.Wallet(keys.operator).address; // the owner: the only one who can raise Earned Power
const powerInfo = () => { const p = powerOf(state); return { level: p.level, name: levelName(p.level), since: p.since }; };
const hcs = execute ? createHcsClient(keys) : null;
const reasoner = createReasoner(); // null without ANTHROPIC_API_KEY → template reasons
const ids = new Map();
const latest = {}; // last report per wallet, for the dashboard (agent/data/status.json)

const stamp = () => new Date().toISOString().slice(11, 19);
const log = (line) => console.log(`[${stamp()}] ${line}`);
// Telegram (optional): alerts + VAR Review buttons, only to chats linked from the dashboard.
// Game log (dashboard): rounds are excluded from the player card; rescues inside one are labelled GAME.
const readGame = () => { try { return JSON.parse(fs.readFileSync(DEFAULT_GAME_PATH, "utf8")); } catch { return null; } };
// Player card (/card): from the public Match Reports, cached 60 s; real-market events only.
let cardCache = { at: 0, text: null };
async function playerCardText() {
  if (!config.hcsTopicId) return null;
  if (Date.now() - cardCache.at < 60_000 && cardCache.text) return cardCache.text;
  const msgs = await fetchMatchReports(config.mirrorUrl, config.hcsTopicId);
  const g = readGame();
  const c = computeCard(msgs, { rounds: [...(g?.rounds ?? []), ...(g?.current ? [g.current] : [])], level: powerInfo().name,
    accuracy: config.publicFeedTopicId ? refereeSummary(state, config.publicFeedTopicId).accuracy : null });
  cardCache = { at: Date.now(), text: cardText(c) };
  return cardCache.text;
}
const telegram = process.env.TELEGRAM_BOT_TOKEN?.trim() ? createTelegram({
  token: process.env.TELEGRAM_BOT_TOKEN.trim(), watched: wallets, state, latest: () => latest,
  decisionsDir: DEFAULT_DECISIONS_DIR, log, cardText: playerCardText,
}) : null;
const notifier = createNotifier(telegram, { log, dryRun: !execute, // null without a token → no messages
  isGame: () => Boolean(readGame()?.current), renderPng: highlightPng });

// ── Never let an unexpected error kill the loop (SPEC §16) ──
process.on("unhandledRejection", (err) => log(`unhandled rejection: ${err?.message ?? err} — continuing`));
process.on("uncaughtException", (err) => log(`uncaught exception: ${err?.message ?? err} — continuing`));
let stopping = false;
// Ctrl+C (SIGINT) and a service stop (SIGTERM, launchd) both finish the current check and save state.
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => { if (!stopping) log("stopping after the current check…"); stopping = true; });

// ── One check of one wallet: Clearance + Match Report ──
async function tick(user) {
  const r = await clearanceTick({ config, readers, actors, state, execute, fingerprint, level: powerOf(state).level }, user);
  const v = r.verdict;
  const score = v?.score === undefined || v?.score === null ? "n/a"
    : v.score === ethers.MaxUint256 ? "no debt" : format18(v.score, 4);
  log(`${user.slice(0, 10)}… ${v?.state ?? "—"} score ${score} gap ${v?.gapBps ?? "n/a"}bps · ` +
    `${r.decision?.decision ?? "—"} (${r.decision?.reason ?? "—"})` +
    (r.action?.sent ? ` · ${r.action.kind} tx ${r.action.txHash} score→${format18(r.action.scoreAfter ?? 0n, 4)}` : "") +
    (r.alerts.length ? ` · ALERTS: ${r.alerts.join(", ")}` : ""));
  if (execute) {
    if (!ids.has(user)) ids.set(user, await walletIdOf(config.mirrorUrl, user));
    const out = await reportTick({ config, state, hcs, execute, reasoner, log }, r, ids.get(user));
    for (const s of out.sent) log(`Match Report #${s.sequenceNumber} posted to ${s.topicId}`);
    if (out.failed) log(`Match Report send failed (${out.error}); ${out.pending} queued`);
    // Extensions run AFTER the loan check (SPEC §17): referee feed + track record, read/publish only.
    const verdicts = await refereeTick({ config, readers, state, execute, log }, r);
    const power = powerTick({ state, owner, agent: actors.agent.address, execute, log }, r, verdicts);
    if (notifier) for (const e of power.events) await notifier.broadcast(`🎖 ${e.text}`);
    if (state.outbox?.length) {
      const f = await flushOutbox({ state, hcs, execute });
      for (const s of f.sent) log(`Posted #${s.sequenceNumber} to ${s.topicId}`);
    }
  }
  if (r.review?.status === "PENDING") log(`VAR REVIEW open: ${r.review.kind} $${format18(r.review.amountUsd, 2)} — approve on the dashboard (expires in ${r.review.expiresAt - r.time}s)`);
  if (r.reviewEvent) log(`VAR REVIEW ${r.reviewEvent}`);
  latest[user] = snapshotOf(r);
  try {
    writeStatus({ updatedAt: Math.floor(Date.now() / 1000), mode: execute ? "LIVE" : "DRY_RUN", intervals,
      topicId: config.hcsTopicId, wallets: latest, walletIds: Object.fromEntries(ids),
      referee: config.publicFeedTopicId ? refereeSummary(state, config.publicFeedTopicId) : null,
      power: powerInfo(), fingerprint });
  } catch (err) { log(`status write failed: ${err.message}`); } // dashboard only; never fatal
  if (notifier) await notifier.notify(r); // after the action; never throws
  return r;
}

// Wake-up glance: one cheap SaucerSwap read (no loan reads, no transactions).
async function glance() {
  const r = await readSaucerSwapWithFallback(readers.saucerswapPool, readers.saucerswapMirror, config.spec,
    readers.saucerswapCache, config.spec.readTimeoutMs / 2);
  return r.ok ? r.price : null;
}

log(`Virgil starting · ${execute ? "LIVE (--execute)" : "DRY RUN"} · wallets ${wallets.join(", ")}`);
if (telegram) {
  const n = telegram.links().length;
  log(`Telegram: on · @${(await telegram.botName()) ?? "?"} · ${n} linked chat(s)${n ? "" : " — link one from the dashboard (✈ Connect Telegram)"}`);
  const r = await notifier.broadcast(`${execute ? "" : "[DRY RUN] "}Virgil started · watching ${wallets.length} wallet(s)`);
  if (r.some((x) => !x.ok)) log("Telegram start message failed for some chats — continuing");
  telegram.poll(() => stopping); // listens for link codes, buttons and commands; never throws
} else log("Telegram: off (set TELEGRAM_BOT_TOKEN)");
log(`Referee feed: ${config.publicFeedTopicId ? `on · topic ${config.publicFeedTopicId}` : "off (create one: npm run topic:create -- --name referee)"}`);
{ const p = powerInfo(); const er = effectiveRules(config.rules, p.level);
  log(`Fingerprint: ${fingerprint.slice(0, 10)}… · Earned Power: ${p.name} ($${format18(er.maxPerActionUsd, 0)} / action, $${format18(er.maxPerDayUsd, 0)} / day)`); }
log(`Reasons: ${reasoner ? "LLM (claude-haiku-5-5), template fallback" : "template (no ANTHROPIC_API_KEY)"}`);
log(`Intervals: calm ${intervals.calm}s · watch ${intervals.watch}s · pressure ${intervals.pressure}s · ` +
  `frozen ${intervals.frozen}s · wake-up ${intervals.wakeOn ? `≥ ${intervals.wakePct}% every 30s` : "off"} · loan glance every 10s`);

// Loan glance: one cheap score read (testnet view call). Unreadable → null (the full check handles it).
async function glanceLoan(user) {
  const l = await readLoanFor(readers, user);
  return l.ok ? { score: l.healthFactor, priceUpdatedAt: l.poolPriceUpdatedAt, demoMode: l.demoMode } : null;
}

await runLoop({
  wallets, intervals, tick, glance, glanceLoan, log, maxPriceAgeSec: config.spec.chainlinkMaxAgeSec,
  now: () => Math.floor(Date.now() / 1000),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  shouldStop: () => stopping,
});

if (execute) saveState(state);
if (notifier) await notifier.broadcast(`${execute ? "" : "[DRY RUN] "}Virgil stopped. Your loan is no longer being watched.`);
hcs?.client.close();
log(execute ? "Virgil stopped. State saved." : "Virgil stopped (dry run: nothing was saved or sent).");
process.exit(0);
