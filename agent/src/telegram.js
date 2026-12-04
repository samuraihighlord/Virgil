// Virgil's Telegram bot: sends alerts, routes them to the right chats, and takes VAR Review
// decisions from buttons.
//
// - Who hears about a wallet: ONLY chats linked to it from the dashboard with a signed code
//   (see telegramLink.js). Unlinked chats get no messages and no replies, except an answer to a
//   /start <code> link attempt.
// - Buttons can ONLY answer an open VAR Review for a wallet that chat is linked to. A tap writes the
//   same decision file as the dashboard; the agent applies it on its next check and re-checks prices.
//   Telegram can never start a rescue, move funds, change limits or run drills.
// - Long polling (getUpdates): no public server needed. Never throws; errors back off and retry.

import fs from "node:fs";
import path from "node:path";
import { ethers } from "ethers";
import { writeDecision, REVIEW } from "./review.js";
import { takePending, loadLinks, saveLinks, DEFAULT_TELEGRAM_DIR } from "./telegramLink.js";
import { format18 } from "./units.js";

const API = "https://api.telegram.org";
const SEND_TIMEOUT_MS = 5_000;
const POLL_SEC = 25;
const MAX_SCORE = 2n ** 256n - 1n;
const short = (w) => `${w.slice(0, 6)}…${w.slice(-4)}`;
const STATE_NAME = { CALM: "🟢 Holding the Line", REAL_DROP: "🟠 Under Pressure", SUSPICIOUS: "🔵 VAR Check", FROZEN: "🔴 Red Card" };

const HELP = [
  "I'm Virgil, your loan's last line of defence.",
  "",
  "• To link a loan: open the Virgil dashboard → Connect Telegram, sign with your wallet, then tap the link it gives you.",
  "• /status — your loan's state and health",
  "• /card — Virgil's player card (saves, VAR calls, accuracy)",
  "• /unlink — stop alerts for this chat",
  "",
  "When I need your approval (VAR Review) I'll send Approve / Reject buttons.",
].join("\n");

/**
 * @param opts {
 *   token,
 *   watched: string[],                           // wallets this agent protects
 *   state,                                       // agent saved state (to find reviews)
 *   latest: () => { [wallet]: snapshot },        // last report per wallet (for /status)
 *   decisionsDir, dir?, fetchFn?, log?, now?
 * }
 */
export function createTelegram(opts) {
  const { token, watched, state, decisionsDir, fetchFn = globalThis.fetch, log = () => {} } = opts;
  if (!/^\d+:[\w-]{30,}$/.test(token ?? "")) throw new Error("Config: TELEGRAM_BOT_TOKEN has an invalid format");
  const dir = opts.dir ?? DEFAULT_TELEGRAM_DIR;
  const now = opts.now ?? (() => Math.floor(Date.now() / 1000));
  const watchedSet = new Set(watched.map((w) => ethers.getAddress(w)));
  let links = loadLinks(dir);
  const reviewMsgs = new Map(); // reviewId → [{ chatId, messageId, text }]
  const decided = new Set();    // reviewIds answered from Telegram (one tap wins)
  let offset = 0;

  async function api(method, body, timeoutMs = SEND_TIMEOUT_MS) {
    try {
      const res = await fetchFn(`${API}/bot${token}/${method}`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j.ok) return { ok: false, error: j.description ?? `HTTP ${res.status}`, code: res.status };
      return { ok: true, result: j.result };
    } catch (err) {
      return { ok: false, error: err.name === "TimeoutError" ? "timeout" : err.message }; // never includes the token
    }
  }

  /** Photo (PNG bytes) with a caption; multipart upload. Never throws. */
  async function sendPhoto(chatId, png, caption) {
    try {
      const form = new FormData();
      form.append("chat_id", String(chatId));
      form.append("caption", caption.slice(0, 1024));
      form.append("photo", new Blob([png], { type: "image/png" }), "highlight.png");
      const res = await fetchFn(`${API}/bot${token}/sendPhoto`, { method: "POST", body: form, signal: AbortSignal.timeout(15_000) });
      const j = await res.json().catch(() => ({}));
      return res.ok && j.ok ? { ok: true, result: j.result } : { ok: false, error: j.description ?? `HTTP ${res.status}` };
    } catch (err) {
      return { ok: false, error: err.name === "TimeoutError" ? "timeout" : err.message };
    }
  }

  const send = (chatId, text, buttons) => api("sendMessage", {
    chat_id: chatId, text, disable_web_page_preview: true,
    ...(buttons ? { reply_markup: { inline_keyboard: [buttons] } } : {}),
  });

  /** Chats that hear about `wallet` (linked from the dashboard). */
  const chatsFor = (wallet) => {
    const w = ethers.getAddress(wallet);
    return [...new Set(links.filter((l) => l.wallet === w).map((l) => l.chatId))];
  };
  const allChats = () => [...new Set(links.map((l) => l.chatId))];
  const walletsOf = (chatId) => [...new Set(links.filter((l) => l.chatId === String(chatId)).map((l) => l.wallet))];

  /** Send a VAR Review with buttons to every chat for the wallet; remembers the messages. */
  async function sendReview(wallet, reviewId, text) {
    const results = [];
    for (const chatId of chatsFor(wallet)) {
      const r = await send(chatId, text, [
        { text: "✅ Approve", callback_data: `a:${reviewId}` }, { text: "❌ Reject", callback_data: `r:${reviewId}` },
      ]);
      if (r.ok) reviewMsgs.set(reviewId, [...(reviewMsgs.get(reviewId) ?? []), { chatId, messageId: r.result.message_id, text }]);
      results.push(r);
    }
    return results;
  }

  /** Remove the buttons from a review's messages once it's decided / timed out. */
  async function closeReview(reviewId, footer) {
    for (const m of reviewMsgs.get(reviewId) ?? []) {
      await api("editMessageText", { chat_id: m.chatId, message_id: m.messageId, text: `${m.text}\n\n${footer}`, disable_web_page_preview: true });
    }
    reviewMsgs.delete(reviewId);
  }

  /** Find the wallet holding review `id`. */
  function reviewById(id) {
    for (const [key, w] of Object.entries(state.wallets ?? {})) if (w.review?.id === id) return { wallet: ethers.getAddress(key), review: w.review };
    return null;
  }

  async function onButton(q) {
    const chatId = String(q.message?.chat?.id ?? q.from?.id);
    const m = /^([ar]):(r\d+)$/.exec(q.data ?? "");
    const answer = (text) => api("answerCallbackQuery", { callback_query_id: q.id, text, show_alert: true });
    if (!m) return answer("Unknown button.");
    const decision = m[1] === "a" ? "approve" : "reject", id = m[2];
    const found = reviewById(id);
    if (!found) return answer("This review no longer exists.");
    if (!chatsFor(found.wallet).includes(chatId)) { log(`Telegram: chat ${chatId} tried to answer ${id} for a wallet it isn't linked to`); return answer("This chat isn't linked to that loan."); }
    if (found.review.status !== REVIEW.PENDING || now() >= found.review.expiresAt) return answer("This review is already closed.");
    if (decided.has(id)) return answer("Already answered — Virgil applies it on its next check.");
    try { writeDecision(decisionsDir, id, decision); } catch (err) { return answer(`Couldn't record it: ${err.message}`); }
    decided.add(id);
    const who = q.from?.username ? `@${q.from.username}` : q.from?.first_name ?? "you";
    const at = new Date(now() * 1000).toISOString().slice(11, 16);
    log(`Telegram: VAR Review ${id} → ${decision} by chat ${chatId}`);
    await closeReview(id, `${decision === "approve" ? "✅ Approved" : "❌ Rejected"} by ${who} at ${at} UTC — Virgil applies it on its next check.`);
    return answer(decision === "approve" ? "Approved. Virgil re-checks prices, then adds the collateral." : "Rejected. No collateral will be added.");
  }

  function statusText(chatId) {
    const ws = walletsOf(chatId);
    if (!ws.length) return "No loan is linked to this chat yet.\n\n" + HELP;
    const latest = opts.latest?.() ?? {};
    return ws.map((w) => {
      const r = latest[w] ?? latest[w.toLowerCase()];
      if (!r) return `${short(w)}: no check yet.`;
      const v = r.verdict ?? {};
      const sc = v.score == null ? "n/a" : BigInt(v.score) === MAX_SCORE ? "no debt" : format18(BigInt(v.score), 2);
      const gap = v.gapBps == null ? "n/a" : (Number(v.gapBps) / 100).toFixed(2) + "%";
      const bench = r.loan?.ok ? (Number(BigInt(r.loan.benchTinybars ?? 0n)) / 1e8).toFixed(2) + " HBAR" : "n/a";
      const ago = now() - r.time;
      return `${short(w)} · ${STATE_NAME[v.state] ?? v.state ?? "—"}\nHealth ${sc} · price gap ${gap} · Bench ${bench}\nChecked ${ago < 120 ? ago + " s" : Math.round(ago / 60) + " min"} ago` +
        (r.review?.status === "PENDING" ? "\n🟦 A VAR Review is waiting for you." : "");
    }).join("\n\n");
  }

  async function onMessage(msg) {
    const chatId = String(msg.chat.id);
    const text = (msg.text ?? "").trim();
    const start = /^\/start(?:@\w+)?(?:\s+(\S+))?$/.exec(text);
    if (start && start[1]) {
      const r = takePending(dir, start[1], now());
      if (!r.ok) {
        log(`Telegram: link attempt with code ${start[1]} failed: ${r.error}`);
        return send(chatId, `❌ Couldn't link: ${r.error}. Make a new code on the dashboard (codes last 10 minutes and work once).`);
      }
      if (!watchedSet.has(r.wallet)) {
        log(`Telegram: link attempt for ${r.wallet} refused: not a watched wallet`);
        return send(chatId, `❌ Virgil isn't protecting ${short(r.wallet)} yet, so there's nothing to link.`);
      }
      // Display name for the dashboard (username if set, else first name). Re-linking refreshes it.
      const name = msg.from?.username ? `@${msg.from.username}` : (msg.from?.first_name ?? null);
      links = [...links.filter((l) => !(l.chatId === chatId && l.wallet === r.wallet)), { chatId, wallet: r.wallet, name, linkedAt: now() }];
      saveLinks(dir, links);
      log(`Telegram: chat ${chatId} linked to ${r.wallet}`);
      return send(chatId, `✅ Connected to loan ${short(r.wallet)}.\nYou'll get Virgil's alerts here, and you can approve or reject VAR Reviews with the buttons.\n\n${statusText(chatId)}`);
    }
    // Not linked → stay silent (only a /start <code> attempt above gets an answer).
    if (!walletsOf(chatId).length) return null;
    if (/^\/status/.test(text)) return send(chatId, statusText(chatId));
    if (/^\/card/.test(text)) {
      const card = await (opts.cardText?.() ?? Promise.resolve(null)).catch(() => null);
      return send(chatId, card ?? "The player card isn't available right now — try again in a minute.");
    }
    if (/^\/unlink/.test(text)) {
      links = links.filter((l) => l.chatId !== chatId); saveLinks(dir, links);
      log(`Telegram: chat ${chatId} unlinked`);
      return send(chatId, "Unlinked. You won't get alerts here any more. Link again from the dashboard any time.");
    }
    return send(chatId, HELP);
  }

  /** Handle one update from Telegram. Exported for tests. Never throws. */
  async function handleUpdate(u) {
    try {
      if (u.callback_query) return await onButton(u.callback_query);
      if (u.message?.chat && u.message.chat.type === "private") return await onMessage(u.message);
    } catch (err) { log(`Telegram update failed: ${err.message}`); }
  }

  /** Long-poll until shouldStop() is true. */
  async function poll(shouldStop, sleep = (ms) => new Promise((r) => setTimeout(r, ms))) {
    await api("deleteWebhook", {}); // polling and webhooks can't both be on
    while (!shouldStop()) {
      // Heartbeat for the dashboard ("is the bot listening?"); best effort.
      try { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, "bot-alive.json"), JSON.stringify({ at: now() })); } catch { /* ignore */ }
      const r = await api("getUpdates", { offset, timeout: POLL_SEC, allowed_updates: ["message", "callback_query"] }, (POLL_SEC + 10) * 1000);
      if (!r.ok) { if (r.error !== "timeout") log(`Telegram polling: ${r.error} — retrying`); await sleep(5_000); continue; }
      for (const u of r.result) { offset = u.update_id + 1; await handleUpdate(u); }
    }
  }

  /** The bot's @username (for logs), or null. */
  const botName = async () => { const r = await api("getMe", {}); return r.ok ? r.result.username : null; };

  return { api, send, sendPhoto, sendReview, closeReview, chatsFor, allChats, handleUpdate, poll, statusText, botName, links: () => links };
}
