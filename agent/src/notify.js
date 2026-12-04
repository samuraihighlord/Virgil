// Telegram notifier: tells the borrower when Virgil acts, asks for a VAR Review, or hits a problem.
// - Decides WHAT to say; telegram.js decides WHO hears it (owner chat + chats linked to the wallet).
// - VAR Reviews go out with Approve / Reject buttons; the buttons are removed once it's decided.
// - Never sends keys; wallet shown shortened.
// - Never throws, never blocks a rescue: called AFTER the check, with a short timeout (SPEC §16).
// - No repeats: an event is sent once; an alert that persists is re-sent at most once an hour.

import { format18 } from "./units.js";

const ALERT_REPEAT_SEC = 60 * 60;
const MAX_SCORE = 2n ** 256n - 1n; // "no debt" sentinel (ethers.MaxUint256)
const txUrl = (hash) => `https://hashscan.io/testnet/transaction/${hash}`;

const STATE_NAME = {
  CALM: "🟢 Holding the Line", WATCH: "🟡 Watch", REAL_DROP: "🟠 Under Pressure",
  SUSPICIOUS: "🔵 VAR Check", FROZEN: "🔴 Red Card",
};

/** Plain-English text for each alert code (actions.js). Unknown codes are sent as-is. */
const ALERT_TEXT = {
  AGENT_LOW_FEES: "Virgil's agent wallet is below 20 HBAR. Top it up so it can keep paying fees.",
  VAR_REVIEW_REQUIRED: "Prices disagree; Virgil needs your approval before adding collateral.",
  BENCH_LOW_TOP_UP: "The Bench (your rescue buffer) ran short: only part of the rescue was possible. Top it up.",
  BENCH_EMPTY_TOP_UP: "The Bench (your rescue buffer) is empty. Top it up.",
  BENCH_FAILED: "Adding collateral from the Bench failed.",
  NO_FURTHER_OPTION_IN_RED_CARD: "Red Card: the price looks broken and the Bench couldn't cover it, so Virgil can't do more (it never sells at a broken price). Check your loan NOW.",
  NO_FURTHER_OPTION_IN_SUSPICIOUS: "Prices disagree and the Bench can't help, so Virgil can't do anything more. Check your loan.",
  SWAP_UNREADABLE: "The swap could not be read, so Drop Deep was skipped.",
  QUOTE_FAILED: "The swap quote failed, so Drop Deep was skipped.",
  SLIPPAGE_TOO_HIGH: "The swap price was too poor (slippage above 1%), so Drop Deep was skipped.",
  DROP_DEEP_FAILED: "Drop Deep (selling collateral to repay) failed.",
  CLEARANCE_FAILED_ALERT_USER: "⚠️ Every rescue option failed. Your loan needs your attention NOW.",
  RESCUE_NOT_CONFIRMED: "A rescue was sent but the health score did not recover as expected. Check your loan.",
  // Consent v2 (SPEC §18.3)
  GUARDIAN_PAUSED_BY_CAPTAIN: "⏸ Virgil is paused by the Captain: it will take no action until unpaused. Watch your loan yourself.",
  NOT_GUARDIAN_FOR_THIS_LOAN: "Virgil isn't the guardian of this loan, so it can't act. Grant it on the dashboard or with `npm run consent -- grant`.",
  CONSENT_UNREADABLE: "Virgil couldn't read your consent from the pool, so it took no action this check.",
  CONSENT_EXPIRED: "Your consent for Virgil to sell collateral (Drop Deep) has expired. The Bench still works; renew with `npm run consent -- grant`.",
  NO_SELLING_CONSENT: "You haven't allowed Virgil to sell collateral (Drop Deep). Only the Bench can be used.",
  CONSENT_BENCH_ONLY: "Your consent is Bench only (Drop Deep cap 0), so Virgil can't sell collateral.",
  FINGERPRINT_CHANGED_RECONSENT: "Virgil's decision code changed (new fingerprint). Drop Deep is off until you approve the new version; the Bench still works.",
  DROP_DEEP_NOT_ALLOWED_BY_CONSENT: "Drop Deep was skipped: your on-chain consent doesn't allow it right now.",
  DROP_DEEP_CAPPED_BY_CONSENT: "Drop Deep was limited by your consent cap; Virgil continues after the cooldown.",
  MIRROR: "A rescue transaction could not be confirmed yet; Virgil will keep checking.",
};

/** Stable key for an alert: drop details after ":" and number suffixes (e.g. SLIPPAGE_TOO_HIGH_120bps). */
export function alertKey(alert) {
  const base = String(alert).split(":")[0].trim().replace(/_\d+(bps|s)?$/, "");
  return base.startsWith("MIRROR_") ? "MIRROR" : base;
}

export function alertText(alert) {
  const key = alertKey(alert);
  const detail = String(alert).includes(":") ? ` (${String(alert).split(":").slice(1).join(":").trim()})` : "";
  return (ALERT_TEXT[key] ?? alert) + (ALERT_TEXT[key] ? detail : "");
}

const n18 = (x) => (x === undefined || x === null ? null : Number(BigInt(x)) / 1e18);
const scoreText = (s) => (s === undefined || s === null ? "n/a" : BigInt(s) === MAX_SCORE ? "no debt" : format18(BigInt(s), 2));
const hbar = (tinybars) => (Number(BigInt(tinybars ?? 0n)) / 1e8).toFixed(2);
const usd = (v18) => format18(BigInt(v18 ?? 0n), 2);

/**
 * Decide which messages one report deserves. Pure: updates `memory` (per-wallet, in-process).
 * @returns [{ text, reviewId? }] (may be empty)
 */
export function messagesFor(report, memory, { dryRun = false } = {}) {
  const out = [];
  const m = memory.get(report.user) ?? { state: undefined, reviewId: null, alerts: new Map() };
  memory.set(report.user, m);
  const v = report.verdict;
  const demo = v?.demoMode ? "🧪 DEMO · " : "";
  const head = `${dryRun ? "[DRY RUN] " : ""}${demo}Virgil · ${report.user.slice(0, 6)}…${report.user.slice(-4)}`;

  // 1. State change (first check after start: only if not calm).
  if (v?.state && v.state !== m.state && (m.state !== undefined || v.state !== "CALM")) {
    const why = v.state === "FROZEN" ? "\nPrice data looks wrong, so Virgil has stopped itself from acting. Your loan is not frozen."
      : v.state === "SUSPICIOUS" ? `\nPrices disagree (gap ${(Number(v.gapBps ?? 0) / 100).toFixed(2)}%).`
      : v.state === "REAL_DROP" ? "\nThe price really dropped; Virgil may add collateral."
      : "";
    out.push({ text: `${head}\n${STATE_NAME[v.state] ?? v.state} · health ${scoreText(v.score)}${why}` });
  }
  if (v?.state) m.state = v.state;

  // 2. Rescue sent.
  const a = report.action;
  if (a?.sent) {
    const what = a.kind === "BENCH" ? `added ${hbar(a.tinybars)} HBAR ($${usd(a.usd)}) from your Bench as collateral`
      : `sold ${hbar(a.tinybars)} HBAR ($${usd(a.usd)}) to repay debt (Drop Deep)`;
    const ok = a.mirror?.confirmed ? "confirmed" : "not yet confirmed";
    // A confirmed rescue (re-read ≥ 1.55) also gets a highlight image (BUILD-SPEC §19.2).
    const highlight = a.rescueConfirmed ? { state: v?.state, kind: a.kind, before: n18(v?.score), after: n18(a.scoreAfter),
      hbar: Number(a.tinybars) / 1e8, usd: n18(a.usd), time: new Date(report.time * 1000).toISOString(), tx: a.txHash,
      approval: report.approvalUsed ? "APPROVED" : report.decision?.reason === "EMERGENCY_OVERRIDE" ? "AUTO_EMERGENCY" : "AUTO",
      label: v?.demoMode ? "DEMO" : null } : null;
    out.push({ text: `${head}\n🛡️ Virgil ${what}.\nHealth ${scoreText(v?.score)} → ${scoreText(a.scoreAfter)} · ${ok}\n${txUrl(a.txHash)}`, highlight });
  }

  // 3. VAR Review opened / decided.
  const r = report.review;
  if (r?.status === "PENDING" && r.id !== m.reviewId) {
    m.reviewId = r.id;
    const mins = Math.max(0, Math.round((r.expiresAt - report.time) / 60));
    out.push({ reviewId: r.id, text: `${head}\n🟦 VAR Review needed: add ${hbar(r.tinybars)} HBAR ($${usd(r.amountUsd)}) from your Bench?\n` +
      `Prices disagree by ${(Number(r.gapBps ?? 0) / 100).toFixed(2)}%. Tap Approve or Reject below (or use the dashboard) within ${mins} min.\n` +
      "No answer = no action. Virgil re-checks prices before acting." });
  }
  if (report.reviewEvent) {
    const text = { APPROVED: "✅ VAR Review approved.", REJECTED: "❌ VAR Review rejected: no collateral added.",
      TIMEOUT: "⏱️ VAR Review timed out: no collateral added." }[report.reviewEvent] ?? `VAR Review ${report.reviewEvent}.`;
    out.push({ text: `${head}\n${text}`, closesReview: report.review?.id ?? null, event: report.reviewEvent });
  }

  // 4. Alerts: new ones now, persisting ones again after an hour. VAR_REVIEW_REQUIRED is covered by 3.
  const seen = new Set();
  const lines = [];
  for (const alert of report.alerts ?? []) {
    const key = alertKey(alert);
    if (key === "VAR_REVIEW_REQUIRED" || seen.has(key)) continue;
    seen.add(key);
    const last = m.alerts.get(key);
    if (last === undefined || report.time - last >= ALERT_REPEAT_SEC) {
      lines.push(`• ${alertText(alert)}`);
      m.alerts.set(key, report.time);
    }
  }
  for (const key of [...m.alerts.keys()]) if (!seen.has(key)) m.alerts.delete(key); // cleared → alert again if it returns
  if (lines.length) out.push({ text: `${head}\n⚠️ Alert\n${lines.join("\n")}` });

  return out;
}

/**
 * @param telegram the bot from telegram.js (or null → no messages)
 * @returns notifier { notify(report), broadcast(text) } or null
 */
export function createNotifier(telegram, { log = () => {}, dryRun = false, isGame = () => false, renderPng = null } = {}) {
  if (!telegram) return null;
  const memory = new Map();
  const failed = (r) => { if (!r.ok) log(`Telegram send failed (${r.error})`); return r; };

  async function notify(report) {
    const results = [];
    for (const m of messagesFor(report, memory, { dryRun })) {
      if (m.reviewId) { results.push(...(await telegram.sendReview(report.user, m.reviewId, m.text)).map(failed)); continue; }
      if (m.closesReview) {
        const label = { APPROVED: "✅ Approved", REJECTED: "❌ Rejected", TIMEOUT: "⏱️ Timed out — no action" }[m.event] ?? m.event;
        await telegram.closeReview(m.closesReview, `${label}.`);
      }
      let png = null;
      if (m.highlight && renderPng && telegram.sendPhoto) {
        try { png = await renderPng({ ...m.highlight, label: isGame() ? "GAME" : m.highlight.label }); }
        catch (err) { log(`Highlight image failed (${err.message}); sending text`); }
      }
      for (const chatId of telegram.chatsFor(report.user)) {
        const r = png ? await telegram.sendPhoto(chatId, png, m.text) : null;
        results.push(failed(r?.ok ? r : await telegram.send(chatId, m.text))); // photo failed → plain text
      }
    }
    return results;
  }

  /** Agent-level news (started / stopped) to every chat. */
  async function broadcast(text) {
    const results = [];
    for (const chatId of telegram.allChats()) results.push(failed(await telegram.send(chatId, text)));
    return results;
  }

  return { notify, broadcast };
}
