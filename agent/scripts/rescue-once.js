// One Clearance attempt for the borrower (SPEC §7): read → judge → plan → rules → act → confirm.
// Run from /agent:
//   npm run rescue                → DRY RUN: shows the decision and plan, sends nothing
//   npm run rescue -- --execute   → really sends the transaction (testnet HBAR)
//   add an address to target another wallet: npm run rescue -- 0xAddr [--execute]

import { ethers } from "ethers";
import { loadConfig, loadKeys } from "../src/config.js";
import { createReaders } from "../src/readers/index.js";
import { createActors, clearanceTick } from "../src/actions.js";
import { computeFingerprint } from "../src/fingerprint.js";
import { loadState, walletState } from "../src/state.js";
import { format18 } from "../src/units.js";
import { createHcsClient } from "../src/hcs.js";
import { reportTick, walletIdOf } from "../src/reporter.js";
import { buildMessage, shouldPost } from "../src/matchReport.js";
import { createReasoner } from "../src/reason.js";

const execute = process.argv.includes("--execute");
const addrArg = process.argv.slice(2).find((a) => a.startsWith("0x"));

const config = loadConfig();
const keys = loadKeys();
const readers = createReaders(config);
const actors = createActors(readers, keys, config);
const user = addrArg ? ethers.getAddress(addrArg) : new ethers.Wallet(keys.borrower).address;
const state = loadState();

const r = await clearanceTick({ config, readers, actors, state, execute, fingerprint: computeFingerprint().fingerprint, level: state.power?.level }, user);

const hbar = (t) => (t === undefined || t === null ? "—" : `${format18(t * 10n ** 10n, 4)} HBAR`);
const usd = (u) => (u === undefined || u === null ? "—" : `$${format18(u, 4)}`);
const scoreStr = (s) => (s === null || s === undefined ? "n/a" : s === ethers.MaxUint256 ? "max" : format18(s, 4));

console.log(`${execute ? "EXECUTE" : "DRY RUN"} · wallet ${user}`);
if (r.verdict) {
  console.log(`State:     ${r.verdict.state}${r.verdict.demoMode ? " (DEMO)" : ""} · allowed ${r.verdict.allowed}` +
    `${r.verdict.emergency ? " (EMERGENCY)" : ""} · score ${scoreStr(r.verdict.score)} · gap ` +
    `${r.verdict.gapBps === null ? "n/a" : (Number(r.verdict.gapBps) / 100).toFixed(2) + "%"}`);
  console.log(`Reasons:   ${r.verdict.reasons.join(", ") || "—"}`);
}
if (r.plan) {
  console.log(`Plan:      Bench needs ${hbar(r.plan.benchTinybars)}` +
    ` (Bench has ${hbar(r.plan.benchBalance)}, recommended ≥ ${hbar(r.plan.benchRecommended)})` +
    (r.plan.dropDeepTinybars !== undefined ? ` · Drop Deep needs ${hbar(r.plan.dropDeepTinybars)}` : ""));
}
console.log(`Decision:  ${r.decision?.decision ?? "—"} (${r.decision?.reason ?? "—"})` +
  (r.decision?.amountUsd !== undefined ? ` · ${usd(r.decision.amountUsd)}${r.decision.capped ? " CAPPED" : ""}` : ""));
if (r.action) {
  console.log(`Action:    ${r.action.kind} ${hbar(r.action.tinybars)} (${usd(r.action.usd)}) ` +
    (r.action.sent ? `· tx ${r.action.txHash} · mirror ${r.action.mirror?.confirmed ? "CONFIRMED" : "unconfirmed"}` +
      ` · score after ${scoreStr(r.action.scoreAfter)} ${r.action.rescueConfirmed ? "✔ rescue confirmed" : ""}` : "· not sent (dry run)"));
  if (r.action.txHash) console.log(`HashScan:  https://hashscan.io/testnet/transaction/${r.action.txHash}`);
}
console.log(`Alerts:    ${r.alerts.length ? r.alerts.join(", ") : "—"}`);

// ── Match Report (SPEC §11): post on a state change or an action ─────────────
const walletId = await walletIdOf(config.mirrorUrl, user);
if (!execute) {
  const would = shouldPost(walletState(state, user).lastPosted, r);
  console.log(`\nMatch Report (dry run, ${would ? "WOULD post" : "no post: same state, no action"}):`);
  console.log(buildMessage(r, walletId));
} else if (!config.hcsTopicId) {
  console.log("\nMatch Report: HCS_TOPIC_ID not set — run `npm run topic:create` first. (Not posted.)");
} else {
  const hcs = createHcsClient(keys);
  try {
    const out = await reportTick({ config, state, hcs, execute, statePath: undefined, reasoner: createReasoner(), log: console.log }, r, walletId);
    for (const s of out.sent) {
      console.log(`\nMatch Report posted: topic ${s.topicId} #${s.sequenceNumber}` +
        `  https://hashscan.io/testnet/topic/${s.topicId}`);
    }
    if (!out.queued && !out.sent.length) console.log("\nMatch Report: no post (same state, no action).");
    if (out.failed) console.log(`\nMatch Report: send FAILED (${out.error}); ${out.pending} queued for retry.`);
  } finally {
    hcs.client.close();
  }
}
