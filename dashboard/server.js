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
