// Consent v2 from the borrower's side (SPEC §18.3): grant, check, revoke. The pool enforces it.
// Demo consent: Drop Deep up to 1,000 HBAR per call (scenario D sells ~113), valid 30 days,
// for Virgil's current brain fingerprint (§18.4).

import { ethers } from "ethers";

export const CONSENT_ABI = [
  "function setGuardian(address guardian, uint256 maxTinybarsPerCall, uint64 expiry, bytes32 fingerprint)",
  "function revokeGuardian()",
  "function guardianStatus(address user) view returns (address guardian, uint256 maxTinybarsPerCall, uint64 expiry, bytes32 fingerprint, bool paused)",
];
export const DEMO_CONSENT = Object.freeze({ maxHbar: 1_000, days: 30 });
const RENEW_BEFORE_SEC = 24 * 60 * 60; // re-grant when less than a day is left

/** What (if anything) is wrong with the current consent, for this agent + fingerprint. PURE. */
export function consentProblem(st, { agent, fingerprint, now }) {
  if (st.guardian.toLowerCase() !== agent.toLowerCase()) return "Virgil isn't your guardian";
  if (Number(st.expiry) <= now) return "selling consent expired";
  if (Number(st.expiry) - now < RENEW_BEFORE_SEC) return "selling consent expires within a day";
  if (st.fingerprint.toLowerCase() !== fingerprint.toLowerCase()) return "Virgil's decision code changed (new fingerprint)";
  return null;
}

/**
 * Borrower signs: make sure Virgil (agent) has consent for `fingerprint`. Returns the tx hash or null.
 * @param pool ethers.Contract(CONSENT_ABI) connected to the BORROWER
 */
export async function ensureConsent(pool, { borrower, agent, fingerprint, maxHbar = DEMO_CONSENT.maxHbar, days = DEMO_CONSENT.days, log = () => {}, force = false }) {
  const now = Math.floor(Date.now() / 1000);
  const problem = consentProblem(await pool.guardianStatus(borrower), { agent, fingerprint, now });
  if (!problem && !force) return null;
  const expiry = now + days * 24 * 60 * 60;
  log(`  consent → Virgil ${agent.slice(0, 10)}… · Drop Deep ≤ ${maxHbar} HBAR per call · ${days} days · fingerprint ${fingerprint.slice(0, 10)}…${problem ? ` (${problem})` : ""}`);
  const tx = await pool.setGuardian(agent, ethers.parseUnits(String(maxHbar), 8), expiry, fingerprint);
  await tx.wait();
  return tx.hash;
}

export function describeConsent(st, now = Math.floor(Date.now() / 1000)) {
  if (st.guardian === ethers.ZeroAddress) return "No guardian.";
  const left = Number(st.expiry) - now;
  return [`Guardian ${st.guardian}${st.paused ? " — PAUSED by the Captain" : ""}`,
    `Drop Deep ≤ ${ethers.formatUnits(st.maxTinybarsPerCall, 8)} HBAR per call`,
    left > 0 ? `expires in ${(left / 86400).toFixed(1)} days` : "selling consent EXPIRED (Bench still allowed)",
    `fingerprint ${st.fingerprint}`].join(" · ");
}
