// Sign a Telegram link code with the .env borrower key — for the demo borrower, who has no
// browser wallet. Real borrowers sign in their own wallet on the dashboard instead.
//   npm run telegram:sign -- <CODE>          (CODE is shown on the dashboard's Connect Telegram panel)
//   npm run telegram:sign -- <CODE> --port 9000
// Signs only the exact link message (free, no transaction). The key never leaves this machine.

import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { ethers } from "ethers";
import { challengeMessage } from "../src/telegramLink.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, "../../.env"), quiet: true });

const code = process.argv[2];
const i = process.argv.indexOf("--port");
const base = `http://127.0.0.1:${i > -1 ? process.argv[i + 1] : 8787}`;
if (!code) { console.log("Usage: npm run telegram:sign -- <CODE>"); process.exit(1); }

const key = process.env.BORROWER_PRIVATE_KEY?.trim();
if (!key) { console.log("No BORROWER_PRIVATE_KEY in .env."); process.exit(1); }
const signer = new ethers.Wallet(key.startsWith("0x") ? key : `0x${key}`);

const ch = await fetch(`${base}/api/telegram/challenge?code=${encodeURIComponent(code)}`).then((r) => r.json()).catch(() => null);
if (!ch?.message) { console.log(`Dashboard says: ${ch?.error ?? "unreachable — is it running?"}`); process.exit(1); }
if (ch.wallet !== signer.address) {
  console.log(`This code is for ${ch.wallet}, but the .env borrower is ${signer.address}. Nothing signed.`);
  process.exit(1);
}
// Sign only what we would have built ourselves — never an arbitrary message from the server.
const message = challengeMessage(ch.wallet, code, ch.expiresAt);
if (message !== ch.message) { console.log("Unexpected message from the dashboard. Nothing signed."); process.exit(1); }

const signature = await signer.signMessage(message);
const r = await fetch(`${base}/api/telegram/link`, {
  method: "POST", headers: { "Content-Type": "application/json", "X-Virgil": "1" }, body: JSON.stringify({ code, signature }),
}).then((x) => x.json()).catch((e) => ({ error: e.message }));
if (!r.ok) { console.log(`Link failed: ${r.error}`); process.exit(1); }
console.log(`Signed ✔  Now open this in Telegram (or press the button on the dashboard):\n  ${r.link ?? "(bot name unavailable)"}`);
