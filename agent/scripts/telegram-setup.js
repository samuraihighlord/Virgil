// Telegram setup check. Run from /agent:  npm run telegram:setup
// Checks TELEGRAM_BOT_TOKEN and prints the bot's name. Chats are linked from the dashboard
// (✈ Connect Telegram) — Virgil only messages chats linked there. The token is never printed.

import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { createTelegram } from "../src/telegram.js";
import { loadLinks, DEFAULT_TELEGRAM_DIR } from "../src/telegramLink.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, "../../.env"), quiet: true });

const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
if (!token) {
  console.log(`No TELEGRAM_BOT_TOKEN in .env.
1. In Telegram, open @BotFather → /newbot → copy the token.
2. Add it to .env:  TELEGRAM_BOT_TOKEN=123456:ABC...
3. Run this again.`);
  process.exit(1);
}

let bot;
try { bot = createTelegram({ token, watched: [], state: { wallets: {} } }); } catch (err) { console.log(err.message); process.exit(1); }
const name = await bot.botName();
if (!name) { console.log("Telegram refused the token (or is unreachable). Copy it again from @BotFather."); process.exit(1); }
const links = loadLinks(DEFAULT_TELEGRAM_DIR);
console.log(`Bot OK: @${name}
Linked chats: ${links.length}${links.map((l) => `\n  ${l.name ?? "Telegram account"} → ${l.wallet}`).join("")}
To link: start Virgil (npm run virgil -- --execute), open the dashboard → ✈ Connect Telegram.`);
