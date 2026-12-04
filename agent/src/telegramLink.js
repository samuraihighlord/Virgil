// Linking a Telegram chat to a loan wallet (shared by the dashboard server and the agent).
//
// Flow:  dashboard → challenge (one-time code) → the borrower SIGNS it with their wallet
//        → dashboard checks the signature and drops a "pending link" file
//        → borrower opens t.me/<bot>?start=<code> → the agent's bot re-checks the signature,
//          consumes the file (once) and links that chat to that wallet.
// Signing proves wallet ownership; it is free and sends no transaction.
// Two processes never write the same file: the dashboard writes pending files, the agent
// consumes them and alone writes links.json (same pattern as VAR Review decisions).

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { ethers } from "ethers";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_TELEGRAM_DIR = path.resolve(__dirname, "../data/telegram");
export const LINK_TTL_SEC = 10 * 60;

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no 0/O/1/I
export const CODE = /^[A-Z2-9]{8}$/;

export function newCode() {
  const bytes = crypto.randomBytes(8);
  return Array.from(bytes, (b) => ALPHABET[b % ALPHABET.length]).join("");
}

/** Checksummed address, or null. */
export function toAddress(x) {
  try { return ethers.getAddress(String(x ?? "")); } catch { return null; }
}

/** The exact text the borrower signs. Rebuilt on every check, so no other message is accepted. */
export function challengeMessage(wallet, code, expiresAt) {
  return [
    "Virgil: link Telegram alerts to this wallet.",
    `Wallet: ${ethers.getAddress(wallet)}`,
    `Code: ${code}`,
    `Expires: ${new Date(expiresAt * 1000).toISOString()}`,
    "Signing is free and does not send a transaction.",
  ].join("\n");
}

/**
 * Check a signed link request. Never throws.
 * @returns { ok: true, wallet } | { ok: false, error }
 */
export function verifyLink({ wallet, code, expiresAt, signature }, now = Math.floor(Date.now() / 1000)) {
  try {
    if (!CODE.test(code ?? "")) return { ok: false, error: "bad code" };
    if (!Number.isInteger(expiresAt) || now >= expiresAt) return { ok: false, error: "code expired" };
    if (expiresAt - now > LINK_TTL_SEC + 60) return { ok: false, error: "bad expiry" };
    const w = ethers.getAddress(wallet);
    const signer = ethers.verifyMessage(challengeMessage(w, code, expiresAt), signature);
    if (signer !== w) return { ok: false, error: "signature is not from this wallet" };
    return { ok: true, wallet: w };
  } catch {
    return { ok: false, error: "invalid signature" };
  }
}

const pendingFile = (dir, code) => path.join(dir, "pending", `${code}.json`);

/** Dashboard side: store a verified request for the bot to consume. */
export function writePending(dir, req) {
  if (!CODE.test(req.code)) throw new Error("bad code");
  fs.mkdirSync(path.join(dir, "pending"), { recursive: true });
  fs.writeFileSync(pendingFile(dir, req.code), JSON.stringify(req));
}

export function hasPending(dir, code) {
  return CODE.test(code ?? "") && fs.existsSync(pendingFile(dir, code));
}

/** Agent side: read and delete (one use). Re-verifies the signature. Never throws. */
export function takePending(dir, code, now) {
  if (!CODE.test(code ?? "")) return { ok: false, error: "bad code" };
  const f = pendingFile(dir, code);
  let req;
  try { req = JSON.parse(fs.readFileSync(f, "utf8")); } catch { return { ok: false, error: "unknown or used code" }; }
  try { fs.unlinkSync(f); } catch { /* already gone */ }
  if (req.code !== code) return { ok: false, error: "bad code" };
  return verifyLink(req, now);
}

// ── Links (agent only) ────────────────────────────────────────────────
export function loadLinks(dir) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(dir, "links.json"), "utf8"));
    return Array.isArray(j.links) ? j.links : [];
  } catch { return []; }
}

export function saveLinks(dir, links) {
  fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, "links.json");
  fs.writeFileSync(`${f}.tmp`, JSON.stringify({ links }, null, 2));
  fs.renameSync(`${f}.tmp`, f);
}

// ── Helpers for the dashboard (it has no node_modules of its own) ─────
/** Address of a private key, or null. */
export function addressOfKey(key) {
  try { return new ethers.Wallet(key.startsWith("0x") ? key : `0x${key}`).address; } catch { return null; }
}

/** Sign the link challenge with a local key (demo borrower only — real borrowers sign in their wallet). */
export async function signLinkWithKey(key, wallet, code, expiresAt) {
  const w = new ethers.Wallet(key.startsWith("0x") ? key : `0x${key}`);
  if (w.address !== ethers.getAddress(wallet)) throw new Error("this code is for a different wallet");
  return w.signMessage(challengeMessage(wallet, code, expiresAt));
}

/** QR code (SVG text) for a t.me link. */
export async function qrSvg(text) {
  const QR = (await import("qrcode")).default;
  return QR.toString(text, { type: "svg", margin: 1, errorCorrectionLevel: "M", color: { dark: "#04101e", light: "#ffffff" } });
}
