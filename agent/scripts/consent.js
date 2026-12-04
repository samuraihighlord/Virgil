// Consent v2 + Captain (SPEC §18.3). Run from /agent:
//   npm run consent                          show the borrower's consent for Virgil
//   npm run consent -- grant [--max 1000] [--days 30]   borrower signs: guardian + Drop Deep cap + expiry + current fingerprint
//   npm run consent -- revoke                borrower removes Virgil entirely (Bench too)
//   npm run consent -- pause | unpause       Captain (owner) stops / restarts Virgil for every loan
import { ethers } from "ethers";
import { loadConfig, loadKeys } from "../src/config.js";
import { CONSENT_ABI, ensureConsent, describeConsent, DEMO_CONSENT } from "../src/consent.js";
import { computeFingerprint } from "../src/fingerprint.js";

const CAPTAIN_ABI = ["function pauseGuardian(address)", "function unpauseGuardian(address)", "function captain() view returns (address)"];
const opt = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > -1 ? process.argv[i + 1] : d; };
const cmd = process.argv[2] && !process.argv[2].startsWith("--") ? process.argv[2] : "show";

const config = loadConfig();
const keys = loadKeys();
const provider = new ethers.JsonRpcProvider(config.testnetRpcUrl);
const borrower = new ethers.Wallet(keys.borrower, provider);
const agent = new ethers.Wallet(keys.agent).address;
const pool = new ethers.Contract(config.poolAddress, CONSENT_ABI, borrower);
const { fingerprint } = computeFingerprint();

try {
  if (cmd === "grant") {
    const maxHbar = Number(opt("max", DEMO_CONSENT.maxHbar)), days = Number(opt("days", DEMO_CONSENT.days));
    if (!(maxHbar >= 0 && days > 0 && days <= 365)) throw new Error("--max must be ≥ 0 HBAR (0 = Bench only) and --days 1–365");
    const tx = await ensureConsent(pool, { borrower: borrower.address, agent, fingerprint, maxHbar, days, log: console.log, force: true });
    console.log(`Granted · tx ${tx}`);
  } else if (cmd === "revoke") {
    const tx = await pool.revokeGuardian(); await tx.wait();
    console.log(`Revoked · tx ${tx.hash}`);
  } else if (cmd === "pause" || cmd === "unpause") {
    const captain = new ethers.Contract(config.poolAddress, CAPTAIN_ABI, new ethers.Wallet(keys.operator, provider));
    const tx = cmd === "pause" ? await captain.pauseGuardian(agent) : await captain.unpauseGuardian(agent);
    await tx.wait();
    console.log(`Virgil ${cmd}d by the Captain · tx ${tx.hash}`);
  } else if (cmd !== "show") throw new Error(`unknown command ${cmd}`);
  const st = await pool.guardianStatus(borrower.address);
  console.log(`Pool ${config.poolAddress} · borrower ${borrower.address}\n${describeConsent(st)}`);
  console.log(`Virgil's fingerprint now: ${fingerprint}${st.fingerprint === fingerprint ? " (matches)" : " (DIFFERENT → no Drop Deep until you grant again; Bench still works)"}`);
} catch (err) {
  console.error(err.shortMessage ?? err.message);
  process.exitCode = 1;
}
