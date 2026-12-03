// Saved state (SPEC §16): survives restarts so caps and cooldowns can't be reset by a crash.
// Stored as JSON in agent/data/state.json (gitignored). Written atomically (temp file + rename)
// so a crash mid-write can't leave a half-written file.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { initialMemory } from "./judge.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_STATE_PATH = path.resolve(__dirname, "../data/state.json");

// BigInt isn't valid JSON: store as strings tagged "n:123".
const replacer = (_k, v) => (typeof v === "bigint" ? `n:${v}` : v);
const reviver = (_k, v) => (typeof v === "string" && /^n:-?\d+$/.test(v) ? BigInt(v.slice(2)) : v);

export function emptyState() {
  return { version: 1, wallets: {} };
}

/** Per-wallet record: judge memory + action history + unconfirmed transactions. */
export function walletState(state, user) {
  const key = user.toLowerCase();
  state.wallets[key] ??= { memory: initialMemory(), actions: [], lastActionAt: null, unconfirmed: [] };
  return state.wallets[key];
}

/** Load state; a missing file means a fresh start. A corrupt file is NOT silently reset. */
export function loadState(file = DEFAULT_STATE_PATH) {
  if (!fs.existsSync(file)) return emptyState();
  return JSON.parse(fs.readFileSync(file, "utf8"), reviver);
}

export function saveState(state, file = DEFAULT_STATE_PATH) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, replacer, 2));
  fs.renameSync(tmp, file); // atomic on the same filesystem
}

/** Record an executed action (counts toward caps; starts the cooldown). Keeps 24 h + margin. */
export function recordAction(wallet, { time, usd, kind, txHash, tinybars }) {
  wallet.actions.push({ time, usd, kind, txHash, tinybars });
  wallet.lastActionAt = time;
  wallet.actions = wallet.actions.filter((a) => time - a.time < 2 * 24 * 60 * 60);
}
