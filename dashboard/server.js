// Virgil dashboard server (local only).
// Serves the page and a tiny JSON API. Private keys never reach the browser.
//   node server.js              → http://127.0.0.1:8787
//   node server.js --drills     → also enables the DEMO drill buttons (owner key, testnet tx)
//   node server.js --port 9000
//
// Security: listens on 127.0.0.1 only; POSTs need the header "X-Virgil: 1" (blocks simple
// cross-site form posts); bodies are capped at 1 KB; reviews can only be decided while open.

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig, loadKeys, RULES } from "../agent/src/config.js";
import { DEFAULT_STATUS_PATH } from "../agent/src/status.js";
import { DEFAULT_DECISIONS_DIR } from "../agent/src/actions.js";
import { writeDecision } from "../agent/src/review.js";
import { setDrill, getDrill, MODES } from "../agent/src/drills.js";
import { createReaders } from "../agent/src/readers/index.js";
import { DEFAULT_STATE_PATH } from "../agent/src/state.js";
import { createDemoChain, readAgentStatus } from "../agent/src/demoChain.js";
import { createGame, DEFAULT_GAME_PATH } from "../agent/src/game.js";
import { validateCustom, predictCustom, CUSTOM_LIMITS } from "../agent/src/customAttack.js";
import { computeCard, fetchMatchReports } from "../agent/src/card.js";
import { highlightPng } from "../agent/src/highlight.js";
import { cardPng } from "../agent/src/cardImage.js";
import { newCode, challengeMessage, verifyLink, writePending, hasPending, toAddress, loadLinks, addressOfKey, signLinkWithKey, qrSvg, LINK_TTL_SEC, CODE, DEFAULT_TELEGRAM_DIR } from "../agent/src/telegramLink.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i > -1 ? process.argv[i + 1] : undefined; };
const PORT = Number(arg("port") ?? 8787);
const DRILLS = process.argv.includes("--drills");

const config = loadConfig();
const keys = DRILLS ? loadKeys() : null;

// ── helpers ────────────────────────────────────────────────────────────
// BigInts → "n:123" strings (same format as status.json); the page converts them back.
const bigintSafe = (_k, v) => (typeof v === "bigint" ? `n:${v}` : v);
const send = (res, code, body, type = "application/json") => {
  if (res.headersSent) return res.end(); // never answer twice
  const text = typeof body === "string" ? body : JSON.stringify(body, bigintSafe); // serialise BEFORE headers
  res.writeHead(code, { "Content-Type": type, "Cache-Control": "no-store" });
  res.end(text);
};
const readBody = (req) => new Promise((resolve, reject) => {
  let data = "";
  req.on("data", (c) => { data += c; if (data.length > 1024) { reject(new Error("body too large")); req.destroy(); } });
  req.on("end", () => { try { resolve(JSON.parse(data || "{}")); } catch { reject(new Error("invalid JSON")); } });
});
const readStatus = () => {
  try { return JSON.parse(fs.readFileSync(DEFAULT_STATUS_PATH, "utf8")); } catch { return null; }
};

// Match Report feed from the public mirror node (cached 5 s).
let feedCache = { at: 0, items: [] };
async function matchReports() {
  if (!config.hcsTopicId) return [];
  if (Date.now() - feedCache.at < 5_000) return feedCache.items;
  const res = await fetch(`${config.mirrorUrl}/api/v1/topics/${config.hcsTopicId}/messages?order=desc&limit=25`);
  if (!res.ok) throw new Error(`mirror HTTP ${res.status}`);
  const { messages = [] } = await res.json();
  const items = messages.map((m) => {
    let body = null;
    try { body = JSON.parse(Buffer.from(m.message, "base64").toString("utf8")); } catch { /* not ours */ }
    return { seq: m.sequence_number, consensusAt: m.consensus_timestamp, body };
  });
  feedCache = { at: Date.now(), items };
  return items;
}

// ── Telegram linking (SPEC: alerts + VAR Review from Telegram) ─────────
// The page asks for a one-time code, the borrower signs it with their wallet, we check the
// signature and drop a pending-link file; the agent's bot consumes it when they tap the link.
const TG_TOKEN = process.env.TELEGRAM_BOT_TOKEN?.trim() || null;
let botName = null;
async function telegramBot() {
  if (!TG_TOKEN) return null;
  if (botName) return botName;
  try {
    const r = await (await fetch(`https://api.telegram.org/bot${TG_TOKEN}/getMe`, { signal: AbortSignal.timeout(5_000) })).json();
    botName = r.ok ? r.result.username : null;
  } catch { /* offline: try again next time */ }
  return botName;
}
const challenges = new Map(); // code → { wallet, expiresAt } (in memory; codes last 10 min)
const codes = new Map();      // code → { wallet, createdAt } for signed codes (QR + "linked yet?")
// Demo borrower (the .env key): one-click signing on THIS Mac only (server listens on 127.0.0.1).
// Real borrowers sign in their own wallet. Off with --no-demo-wallet.
const DEMO_KEY = process.argv.includes("--no-demo-wallet") ? null : process.env.BORROWER_PRIVATE_KEY?.trim() || null;
const DEMO_WALLET = DEMO_KEY ? addressOfKey(DEMO_KEY) : null;
// Seconds since the agent's Telegram bot last polled (it writes a heartbeat every ≤ 25 s), or null.
const botAge = () => { try { return nowSec() - JSON.parse(fs.readFileSync(path.join(DEFAULT_TELEGRAM_DIR, "bot-alive.json"), "utf8")).at; } catch { return null; } };
function linkedFor(wallet, since = 0) {
  return loadLinks(DEFAULT_TELEGRAM_DIR).filter((l) => l.wallet.toLowerCase() === wallet.toLowerCase() && (l.linkedAt ?? 0) >= since)
    .map((l) => l.name ?? "Telegram account");
}
function savePendingLink(ch, code, signature) {
  const v = verifyLink({ wallet: ch.wallet, code, expiresAt: ch.expiresAt, signature });
  if (!v.ok) return v;
  writePending(DEFAULT_TELEGRAM_DIR, { wallet: v.wallet, code, expiresAt: ch.expiresAt, signature });
  challenges.delete(code);
  codes.set(code, { wallet: v.wallet, createdAt: nowSec(), expiresAt: ch.expiresAt });
  return v;
}
const nowSec = () => Math.floor(Date.now() / 1000);

// ── "Try to score on Virgil" (BUILD-SPEC §19.1): demo borrower + drills only ──
// The game sends the demo borrower's own transactions and labelled drills; the RUNNING Virgil
// does the defending. Off unless the server has --drills and the demo borrower key.
const game = DRILLS && DEMO_KEY ? (() => {
  const readers = createReaders(config);
  const demo = createDemoChain({ config, keys, readers, log: () => {} });
  const readWalletState = () => {
    try { return JSON.parse(fs.readFileSync(DEFAULT_STATE_PATH, "utf8")).wallets?.[DEMO_WALLET.toLowerCase()] ?? null; } catch { return null; }
  };
  const tiny = (wei) => wei / 10n ** 10n;
  const checks = async () => {
    const why = [], age = botAge();
    if (age === null || age > 60) why.push("Virgil isn't running (no heartbeat) — start it: npm run service -- start");
    try {
      const agent = addressOfKey(keys.agent);
      if (tiny(await readers.testnet.getBalance(agent)) < 20n * 10n ** 8n) why.push("Virgil's agent wallet is below 20 HBAR (fees for rescues come first).");
      if (tiny(await readers.testnet.getBalance(DEMO_WALLET)) < 50n * 10n ** 8n) why.push("The demo borrower has under 50 HBAR free.");
    } catch (err) { why.push(`Couldn't read balances: ${err.shortMessage ?? err.message}`); }
    return why;
  };
  // Custom attack: validate the player's values and predict Virgil's answer with its own judge.
  const prepareCustom = async (params) => {
    const d = await getDrill(config.testnetRpcUrl, config.adapterAddress);
    if (d.mode !== "NORMAL") return { ok: false, errors: ["A price drill is still on — wait for the reset to finish."] };
    const loan = await demo.loan();
    const free = Number(tiny(await readers.testnet.getBalance(DEMO_WALLET))) / 1e8;
    // The Bench is refilled from the loan's own Bench + free HBAR during the reset.
    const v = validateCustom(params, { freeHbar: free + Number(loan.benchTinybars ?? 0n) / 1e8 });
    if (!v.ok) return v;
    return { ...v, prediction: predictCustom(v.params, loan.poolPrice) };
  };
  return createGame({ demo, readStatus: () => readAgentStatus(DEMO_WALLET), readWalletState, checks, prepareCustom });
})() : null;
let gameInfo = { at: 0, data: null };

// Player card (BUILD-SPEC §19.2) from the public Match Reports; real-market events only. Cached 30 s.
let cardCache = { at: 0, card: null };
async function playerCard() {
  if (!config.hcsTopicId) return null;
  if (Date.now() - cardCache.at < 30_000 && cardCache.card) return cardCache.card;
  const g = (() => { try { return JSON.parse(fs.readFileSync(DEFAULT_GAME_PATH, "utf8")); } catch { return null; } })();
  const card = computeCard(await fetchMatchReports(config.mirrorUrl, config.hcsTopicId), {
    rounds: [...(g?.rounds ?? []), ...(g?.current ? [g.current] : [])], accuracy: readStatus()?.referee?.accuracy ?? null,
    level: readStatus()?.power?.name ?? "Starter" });
  cardCache = { at: Date.now(), card };
  return card;
}
const pngCache = new Map(); // highlight key → PNG bytes
const tgLink = (bot, code) => (bot ? `https://t.me/${bot}?start=${code}` : null);

// ── routes ─────────────────────────────────────────────────────────────
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://localhost");

    if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
      return send(res, 200, fs.readFileSync(path.join(__dirname, "public/index.html"), "utf8"), "text/html; charset=utf-8");
    }
    // Static assets (wordmark, head sprite): a fixed folder, plain file names only.
    const asset = req.method === "GET" && url.pathname.match(/^\/assets\/([\w-]+\.(png|webp|json))$/);
    if (asset) {
      const file = path.join(__dirname, "public/assets", asset[1]);
      if (!fs.existsSync(file)) return send(res, 404, { error: "not found" });
      const type = { png: "image/png", webp: "image/webp", json: "application/json" }[asset[2]];
      res.writeHead(200, { "Content-Type": type, "Cache-Control": "max-age=3600" });
      return res.end(fs.readFileSync(file));
    }
    if (req.method === "GET" && url.pathname === "/api/status") {
      const status = readStatus();
      return send(res, 200, { status, drillsEnabled: DRILLS, topicId: config.hcsTopicId, rules: RULES,
        serverTime: Math.floor(Date.now() / 1000) }, "application/json");
    }
    if (req.method === "GET" && url.pathname === "/api/reports") {
      return send(res, 200, { items: await matchReports() });
    }
    if (req.method === "GET" && url.pathname === "/api/telegram") {
      // Linked accounts (wallet + display name only; chat IDs stay in the agent's file).
      const links = loadLinks(DEFAULT_TELEGRAM_DIR).map((l) => ({ wallet: l.wallet, name: l.name ?? "Telegram account" }));
      return send(res, 200, { enabled: Boolean(TG_TOKEN), bot: await telegramBot(), links, demoWallet: DEMO_WALLET, botAgeSec: botAge() });
    }
    // Message to sign for a code (used by the page and by `npm run telegram:sign`). Local only.
    if (req.method === "GET" && url.pathname === "/api/telegram/challenge") {
      const code = url.searchParams.get("code"), ch = challenges.get(code);
      if (!ch || nowSec() >= ch.expiresAt) return send(res, 404, { error: "unknown or expired code" });
      return send(res, 200, { code, wallet: ch.wallet, expiresAt: ch.expiresAt, message: challengeMessage(ch.wallet, code, ch.expiresAt) });
    }
    if (req.method === "GET" && url.pathname === "/api/telegram/link") {
      const code = url.searchParams.get("code"), c = codes.get(code);
      const pending = hasPending(DEFAULT_TELEGRAM_DIR, code);
      const linked = c ? linkedFor(c.wallet, c.createdAt) : [];
      // pending gone + no new link → the bot refused it (expired / not watched): say so.
      return send(res, 200, { signed: pending || Boolean(c), pending, linked, failed: Boolean(c) && !pending && !linked.length,
        link: tgLink(await telegramBot(), code), botAgeSec: botAge() });
    }
    if (req.method === "GET" && url.pathname === "/api/telegram/qr") {
      const code = url.searchParams.get("code"), bot = await telegramBot();
      if (!codes.has(code) || !bot) return send(res, 404, { error: "unknown code" });
      return send(res, 200, await qrSvg(tgLink(bot, code)), "image/svg+xml");
    }
    if (req.method === "GET" && url.pathname === "/api/game") {
      if (!game) return send(res, 200, { enabled: false, why: "Start the dashboard with --drills (demo borrower key in .env) to play." });
      if (Date.now() - gameInfo.at > 3_000 || gameInfo.data?.current) gameInfo = { at: Date.now(), data: await game.info() }; // balances cached 3 s
      return send(res, 200, { enabled: true, customLimits: CUSTOM_LIMITS, ...gameInfo.data });
    }
    if (req.method === "GET" && url.pathname === "/api/card") {
      return send(res, 200, { card: await playerCard() });
    }
    // Collectible player card image (PNG); ?download=1 saves it as a file.
    if (req.method === "GET" && url.pathname === "/api/card.png") {
      const card = await playerCard();
      if (!card) return send(res, 404, { error: "no Match Report topic yet" });
      const key = `card:${JSON.stringify([card.level, card.saves, card.cleanSheets, card.varCalls, card.redCards, card.accuracy, card.matches])}`;
      if (!pngCache.has(key)) {
        const wm = "data:image/png;base64," + fs.readFileSync(path.join(__dirname, "public/assets/virgil-wordmark.png")).toString("base64");
        pngCache.set(key, await cardPng(card, wm));
      }
      const headers = { "Content-Type": "image/png", "Cache-Control": "no-store" };
      if (url.searchParams.get("download")) headers["Content-Disposition"] = `attachment; filename="virgil-player-card-${new Date().toISOString().slice(0, 10)}.png"`;
      res.writeHead(200, headers);
      return res.end(pngCache.get(key));
    }
    // Highlight image for the i-th most recent real save (PNG, same image Telegram gets).
    if (req.method === "GET" && url.pathname === "/api/highlight.png") {
      const h = (await playerCard())?.highlights?.[Number(url.searchParams.get("i") ?? 0)];
      if (!h) return send(res, 404, { error: "no highlight yet" });
      const key = `${h.time}:${h.tx}`;
      if (!pngCache.has(key)) {
        const kind = h.kind === "DROP_DEEP_DELEVERAGE" ? "DROP_DEEP" : "BENCH";
        pngCache.set(key, await highlightPng({ ...h, kind, hbar: null, usd: h.amountUsd }));
      }
      res.writeHead(200, { "Content-Type": "image/png", "Cache-Control": "max-age=300" });
      return res.end(pngCache.get(key));
    }
    if (req.method === "GET" && url.pathname === "/api/drill") {
      return send(res, 200, await getDrill(config.testnetRpcUrl, config.adapterAddress));
    }

    if (req.method === "POST") {
      if (req.headers["x-virgil"] !== "1") return send(res, 403, { error: "missing X-Virgil header" });
      const body = await readBody(req);

      if (url.pathname === "/api/review") {
        // Only an OPEN review can be decided.
        const status = readStatus();
        const open = Object.values(status?.wallets ?? {}).map((w) => w.review)
          .find((r) => r && r.id === body.id && r.status === "PENDING");
        if (!open) return send(res, 409, { error: "no open review with that id (expired or already decided)" });
        writeDecision(DEFAULT_DECISIONS_DIR, body.id, body.decision);
        return send(res, 200, { ok: true, note: "Virgil applies it on its next check" });
      }

      if (url.pathname === "/api/telegram/challenge") {
        if (!TG_TOKEN) return send(res, 400, { error: "Telegram is off (no TELEGRAM_BOT_TOKEN in .env)" });
        const wallet = toAddress(body.wallet);
        if (!wallet) return send(res, 400, { error: "not a wallet address" });
        for (const [c, ch] of challenges) if (nowSec() >= ch.expiresAt) challenges.delete(c);
        if (challenges.size > 100) return send(res, 429, { error: "too many open codes; try again in a few minutes" });
        const code = newCode(), expiresAt = nowSec() + LINK_TTL_SEC;
        challenges.set(code, { wallet, expiresAt });
        const watched = Object.keys(readStatus()?.wallets ?? {}).some((w) => w.toLowerCase() === wallet.toLowerCase());
        return send(res, 200, { code, wallet, expiresAt, watched, message: challengeMessage(wallet, code, expiresAt) });
      }

      if (url.pathname === "/api/telegram/link") {
        const code = String(body.code ?? ""), ch = CODE.test(code) ? challenges.get(code) : null;
        if (!ch) return send(res, 404, { error: "unknown or expired code — start again" });
        const v = savePendingLink(ch, code, String(body.signature ?? ""));
        if (!v.ok) return send(res, 400, { error: v.error });
        return send(res, 200, { ok: true, link: tgLink(await telegramBot(), code) });
      }

      if (url.pathname === "/api/telegram/demo-link") {
        if (!DEMO_KEY) return send(res, 403, { error: "demo wallet is off" });
        const code = String(body.code ?? ""), ch = CODE.test(code) ? challenges.get(code) : null;
        if (!ch) return send(res, 404, { error: "unknown or expired code — start again" });
        if (ch.wallet !== DEMO_WALLET) return send(res, 400, { error: "the demo key only signs for the demo borrower" });
        const v = savePendingLink(ch, code, await signLinkWithKey(DEMO_KEY, ch.wallet, code, ch.expiresAt));
        if (!v.ok) return send(res, 400, { error: v.error });
        return send(res, 200, { ok: true, link: tgLink(await telegramBot(), code) });
      }

      if (url.pathname === "/api/game/preview") {
        if (!game) return send(res, 403, { error: "game is off (start the dashboard with --drills)" });
        return send(res, 200, await game.preview(body.params ?? {}).catch((err) => ({ ok: false, errors: [err.shortMessage ?? err.message] })));
      }

      if (url.pathname === "/api/game/play") {
        if (!game) return send(res, 403, { error: "game is off (start the dashboard with --drills)" });
        const round = await game.play(String(body.attack ?? ""), body.params ?? null).catch((err) => ({ error: err.message }));
        gameInfo.at = 0;
        return round.error ? send(res, 409, round) : send(res, 200, { ok: true, round });
      }

      if (url.pathname === "/api/drill") {
        if (!DRILLS) return send(res, 403, { error: "drills disabled (start the server with --drills)" });
        if (!(body.mode in MODES)) return send(res, 400, { error: "bad mode" });
        const r = await setDrill(config.testnetRpcUrl, keys.operator, config.adapterAddress, body.mode, Number(body.param ?? 0));
        return send(res, 200, { ok: true, ...r });
      }
    }
    send(res, 404, { error: "not found" });
  } catch (err) {
    send(res, 500, { error: err.shortMessage ?? err.message });
  }
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`Virgil dashboard → http://127.0.0.1:${PORT}  (drills ${DRILLS ? "ENABLED" : "off"})`);
  console.log("It shows what the running agent writes to agent/data/status.json — start `npm run virgil` too.");
});
