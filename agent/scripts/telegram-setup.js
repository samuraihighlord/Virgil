// Telegram setup helper. Run from /agent:  npm run telegram:setup
// 1. Without TELEGRAM_CHAT_ID: lists the chats that have messaged your bot, so you can copy the ID.
// 2. With TELEGRAM_CHAT_ID: sends a test message.
// The bot token is read from .env and never printed.

import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { createTelegram } from "../src/telegram.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, "../../.env"), quiet: true });

const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
if (!token) {
  console.log(`No TELEGRAM_BOT_TOKEN in .env.
1. In Telegram, open @BotFather → /newbot → copy the token.
2. Add it to .env:  TELEGRAM_BOT_TOKEN=123456:ABC...
3. Send any message to your new bot, then run this again.`);
  process.exit(1);
}

if (!process.env.TELEGRAM_CHAT_ID?.trim()) {
  const res = await fetch(`https://api.telegram.org/bot${token}/getUpdates`, { signal: AbortSignal.timeout(10_000) });
  const body = await res.json().catch(() => ({}));
  if (!body.ok) { console.log(`Telegram refused the token (${body.description ?? `HTTP ${res.status}`}).`); process.exit(1); }
  const chats = new Map();
  for (const u of body.result ?? []) {
    const c = (u.message ?? u.channel_post ?? u.my_chat_member)?.chat;
    if (c) chats.set(c.id, c.title ?? ([c.first_name, c.last_name].filter(Boolean).join(" ") || c.username));
  }
  if (!chats.size) { console.log("No messages yet. Send any message to your bot in Telegram, then run this again."); process.exit(1); }
  console.log("Chats that messaged your bot:");
  for (const [id, name] of chats) console.log(`  TELEGRAM_CHAT_ID=${id}   (${name})`);
  console.log("Add the right line to .env, then run this again to send a test message.");
  process.exit(0);
}

const bot = createTelegram({ token, ownerChatId: process.env.TELEGRAM_CHAT_ID.trim(), watched: [], state: { wallets: {} } });
const r = await bot.send(bot.ownerChatId, "✅ Virgil test: Telegram alerts are working.");
console.log(r.ok ? `Test message sent to chat ${bot.ownerChatId}.` : `Send failed: ${r.error}`);
process.exit(r.ok ? 0 : 1);
