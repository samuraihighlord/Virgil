// Clearance (SPEC §7): one rescue attempt for one wallet — read → judge → plan → Discipline
// Rules → execute → confirm → record. Order: The Bench, then Drop Deep, then alert.
//
// Fail closed (SPEC §16): every step can fail without throwing; failures become alerts and
// NO further action. Unconfirmed transactions block new actions for that wallet.

import { ethers } from "ethers";
import { readAll, readLoanFor } from "./readers/index.js";
import { judge, ALLOWED } from "./judge.js";
import { benchTinybars, benchRecommendedTinybars, dropDeepTinybars, tinybarsToUsd, usdToTinybarsFloor, capPrice, checkQuote } from "./planner.js";
import { checkRules, DECISION } from "./guardrails.js";
import { walletState, recordAction, saveState } from "./state.js";
import { confirmOnMirror } from "./mirror.js";
import { effectiveRules } from "./earnedPower.js";
import { openReview, resolveReview, supersedeByEmergency, approvalFor, takeDecision, REVIEW } from "./review.js";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** Where the dashboard drops VAR Review decisions (agent/data/decisions). */
export const DEFAULT_DECISIONS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../data/decisions");

const WEIBAR_PER_TINYBAR = 10n ** 10n; // JSON-RPC value (18 dec) vs EVM msg.value (8 dec), SPEC §2

export const POOL_WRITE_ABI = [
  "function guardianBench(address user, uint256 tinybars)",
  "function guardianDeleverage(address user, uint256 tinybarsToSell, uint256 minUsdcRepaid, bytes32 fingerprint)",
];
/** Consent v2 (SPEC §18.3): the borrower's on-chain limits for this guardian, in one read. */
export const POOL_CONSENT_ABI = [
  "function guardianStatus(address user) view returns (address guardian, uint256 maxTinybarsPerCall, uint64 expiry, bytes32 fingerprint, bool paused)",
];
export const SWAP_ABI = [
  "function quote(uint256 hbarTinybars) view returns (uint256)",
  "function feeBps() view returns (uint256)",
];

/** Build signers + write contracts once. Keys never leave this process except as signatures. */
export function createActors(readers, keys, config) {
  const agent = new ethers.Wallet(keys.agent, readers.testnet);
  return {
    agent,
    poolAsAgent: new ethers.Contract(config.poolAddress, POOL_WRITE_ABI, agent),
    poolConsent: new ethers.Contract(config.poolAddress, POOL_CONSENT_ABI, readers.testnet),
    swap: new ethers.Contract(config.swapAddress, SWAP_ABI, readers.testnet),
  };
}

const balanceTinybars = async (provider, address) => (await provider.getBalance(address)) / WEIBAR_PER_TINYBAR;
const nowSec = () => Math.floor(Date.now() / 1000);

/** Send a tx, wait for the receipt, confirm on the mirror node. Never throws. */
async function sendAndConfirm(sendFn, mirrorUrl, timeoutMs) {
  try {
    const tx = await sendFn();
    const receipt = await tx.wait();
    if (receipt.status !== 1) return { ok: false, txHash: tx.hash, error: "receipt status FAILED" };
    const mirror = await confirmOnMirror(mirrorUrl, tx.hash, timeoutMs);
    return { ok: true, txHash: tx.hash, mirror };
  } catch (err) {
    return { ok: false, txHash: err?.transaction?.hash ?? err?.receipt?.hash ?? null, error: err.shortMessage ?? err.message };
  }
}

/**
 * Consent v2 for Drop Deep (SPEC §18.3), PURE. The pool enforces the same rules; checking here
 * first means Virgil says WHY in plain words instead of sending a transaction that reverts.
 * @returns { ok, reason?, capTinybars }
 */
export function consentForDropDeep(consent, { fingerprint, now }) {
  if (!consent) return { ok: false, reason: "CONSENT_UNREADABLE" };
  if (Number(consent.expiry) <= now) return { ok: false, reason: Number(consent.expiry) === 0 ? "NO_SELLING_CONSENT" : "CONSENT_EXPIRED" };
  if (consent.maxTinybarsPerCall === 0n) return { ok: false, reason: "CONSENT_BENCH_ONLY" };
  if (String(consent.fingerprint).toLowerCase() !== String(fingerprint).toLowerCase()) return { ok: false, reason: "FINGERPRINT_CHANGED_RECONSENT" };
  return { ok: true, capTinybars: consent.maxTinybarsPerCall };
}

/**
 * One Clearance attempt for `user`.
 * @param ctx { config, readers, actors, state, statePath, execute, fingerprint, level }  execute=false → dry run (plans only)
 *        level = Earned Power level (SPEC §18.5): the caps are config.rules × the level.
 * @returns report object for logging / Match Report
 */
export async function clearanceTick(ctx, user) {
  const { config, readers, actors, state, execute } = ctx;
  const rules = effectiveRules(config.rules, ctx.level);
  const report = { user, time: nowSec(), dryRun: !execute, alerts: [], action: null };
  const wallet = walletState(state, user);
  const persist = () => { if (execute) saveState(state, ctx.statePath); };

  // 0. Unconfirmed transaction from before? Re-check; while unknown, take no new action (SPEC §16).
  if (wallet.unconfirmed.length) {
    const still = [];
    for (const u of wallet.unconfirmed) {
      const m = await confirmOnMirror(config.mirrorUrl, u.txHash, 5_000);
      if (!m.confirmed) still.push(u);
    }
    wallet.unconfirmed = still;
    persist();
    if (still.length) {
      report.decision = { decision: DECISION.BLOCKED, reason: "UNCONFIRMED_TX_PENDING" };
      return report;
    }
  }

  // 1. Read + judge.
  const [prices, loan] = await Promise.all([readAll(readers), readLoanFor(readers, user)]);
  const verdict = judge(prices, loan, wallet.memory, config.spec);
  wallet.memory = verdict.memory;
  persist();
  Object.assign(report, { prices, loan, verdict });

  // 1b. VAR Review housekeeping (SPEC §8): apply the human's decision / the clock / Emergency.
  const decisionsDir = ctx.decisionsDir ?? DEFAULT_DECISIONS_DIR;
  if (wallet.review) {
    const d = wallet.review.status === REVIEW.PENDING ? takeDecision(decisionsDir, wallet.review.id) : null;
    report.reviewEvent = resolveReview(wallet.review, d, report.time);
    if (verdict.emergency) report.reviewEvent = supersedeByEmergency(wallet.review) ?? report.reviewEvent;
    persist();
  }
  const approval = approvalFor(wallet.review, verdict, report.time);
  report.review = wallet.review ?? null;

  if (verdict.allowed === ALLOWED.NONE) {
    report.decision = { decision: DECISION.BLOCKED, reason: `STATE_${verdict.state}_ALLOWS_NONE` };
    return report;
  }

  // 1c. Who may act (SPEC §18.3): Virgil must be this borrower's guardian and not paused by the Captain.
  let consent = null;
  try {
    const g = await actors.poolConsent.guardianStatus(user);
    consent = { guardian: g.guardian, maxTinybarsPerCall: g.maxTinybarsPerCall, expiry: g.expiry, fingerprint: g.fingerprint, paused: g.paused };
  } catch (e) {
    report.alerts.push(`CONSENT_UNREADABLE: ${e.shortMessage ?? e.message}`);
    report.decision = { decision: DECISION.BLOCKED, reason: "CONSENT_UNREADABLE" };
    return report; // fail closed (SPEC §16)
  }
  report.consent = consent;
  if (consent.guardian.toLowerCase() !== actors.agent.address.toLowerCase()) {
    report.alerts.push("NOT_GUARDIAN_FOR_THIS_LOAN");
    report.decision = { decision: DECISION.BLOCKED, reason: "NOT_GUARDIAN" };
    return report;
  }
  if (consent.paused) {
    report.alerts.push("GUARDIAN_PAUSED_BY_CAPTAIN");
    report.decision = { decision: DECISION.BLOCKED, reason: "GUARDIAN_PAUSED" };
    return report;
  }

  const poolPrice = loan.poolPrice;
  const priceForCaps = capPrice(prices);
  if (priceForCaps === 0n) {
    report.decision = { decision: DECISION.BLOCKED, reason: "NO_PRICE_FOR_CAPS" };
    return report;
  }
  const agentBalance = await balanceTinybars(readers.testnet, actors.agent.address).catch(() => 0n);
  if (agentBalance < rules.lowFeeTinybars) report.alerts.push("AGENT_LOW_FEES");

  // Plan an action of `tinybars`, apply Discipline Rules, shrink to caps.
  const decide = (tinybars) => {
    const amountUsd = tinybarsToUsd(tinybars, priceForCaps);
    const d = checkRules({ verdict, amountUsd, history: wallet, agentBalanceTinybars: agentBalance, now: nowSec(), rules, approval });
    const finalTinybars = d.capped ? usdToTinybarsFloor(d.amountUsd, priceForCaps) : tinybars;
    return { ...d, tinybars: finalTinybars };
  };

  // NEEDS_REVIEW → open (or keep) a VAR Review; no answer = no action. BLOCKED → just report.
  const needsReviewOrBlocked = (rep, d, kind) => {
    if (d.decision === DECISION.NEEDS_REVIEW) {
      const { review, created, suppressed } = openReview(wallet, {
        now: rep.time, verdict, kind, tinybars: d.tinybars, amountUsd: d.amountUsd, timeoutSec: rules.reviewTimeoutSec,
      });
      rep.review = review;
      if (suppressed) { // the borrower said no recently: respect it, keep watching, don't ask again yet
        rep.decision = { ...d, decision: DECISION.BLOCKED, reason: "REJECTED_RECENTLY" };
        return rep;
      }
      rep.reviewCreated = created;
      rep.alerts.push("VAR_REVIEW_REQUIRED");
      persist();
    }
    return rep;
  };
  // An executed action that used an approval consumes it (one use only).
  const useApproval = (d) => {
    if (d.approvalId && wallet.review?.id === d.approvalId) { wallet.review.status = REVIEW.USED; report.approvalUsed = true; }
  };

  // 2. The Bench — the borrower's own prepaid buffer in the pool (SPEC §2, §7). Allowed in every
  //    non-NONE state (it sells nothing). Amount = smallest of: needed for 1.6, the Bench balance,
  //    and the Discipline Rules caps (decide()).
  const benchNeed = benchTinybars(loan, poolPrice, config.rescue);
  const benchBalance = loan.benchTinybars ?? 0n;
  const benchUse = benchNeed < benchBalance ? benchNeed : benchBalance;
  report.plan = { benchTinybars: benchNeed, benchBalance, benchRecommended: benchRecommendedTinybars(loan, poolPrice, config.rescue), poolPrice, priceForCaps };

  if (benchUse > 0n) {
    const bench = decide(benchUse);
    report.decision = bench;
    if (bench.decision !== DECISION.EXECUTE) return needsReviewOrBlocked(report, bench, "BENCH");
    if (benchUse < benchNeed) report.alerts.push("BENCH_LOW_TOP_UP"); // partial now; next step after cooldown
    if (!execute) { report.action = { kind: "BENCH", tinybars: bench.tinybars, usd: bench.amountUsd, sent: false }; return report; }
    const r = await sendAndConfirm(
      () => actors.poolAsAgent.guardianBench(user, bench.tinybars), // moves Bench → collateral; never leaves the pool
      config.mirrorUrl, config.spec.mirrorConfirmTimeoutMs,
    );
    if (r.ok) { useApproval(bench); return finish(ctx, report, wallet, { kind: "BENCH", tinybars: bench.tinybars, usd: bench.amountUsd, ...r }, user); }
    report.alerts.push(`BENCH_FAILED: ${r.error}`);
  } else {
    report.alerts.push("BENCH_EMPTY_TOP_UP");
  }

  // 3. Drop Deep — only in REAL_DROP (never at a possibly-fake price, SPEC §6).
  if (verdict.allowed !== ALLOWED.CLEARANCE) {
    report.alerts.push(verdict.state === "FROZEN" ? "NO_FURTHER_OPTION_IN_RED_CARD" : "NO_FURTHER_OPTION_IN_SUSPICIOUS");
    return report;
  }
  // Consent v2: selling needs the borrower's unexpired consent for THIS fingerprint, within its cap.
  const c = consentForDropDeep(consent, { fingerprint: ctx.fingerprint, now: nowSec() });
  if (!c.ok) {
    report.alerts.push(c.reason, "DROP_DEEP_NOT_ALLOWED_BY_CONSENT");
    return report;
  }
  let feeBps;
  try { feeBps = await actors.swap.feeBps(); } catch (e) { report.alerts.push(`SWAP_UNREADABLE: ${e.message}`); return report; }
  const sellNeed = dropDeepTinybars(loan, poolPrice, feeBps, config.rescue);
  let sell = decide(sellNeed);
  if (sell.tinybars > c.capTinybars) { // consent cap: sell the cap now, repeat after the cooldown (§18.3)
    sell = { ...sell, tinybars: c.capTinybars, amountUsd: tinybarsToUsd(c.capTinybars, priceForCaps), capped: true };
    report.alerts.push("DROP_DEEP_CAPPED_BY_CONSENT");
  }
  report.plan.dropDeepTinybars = sellNeed;
  report.decision = sell;
  if (sell.decision !== DECISION.EXECUTE) return needsReviewOrBlocked(report, sell, "DROP_DEEP");
  let quote;
  try { quote = await actors.swap.quote(sell.tinybars); } catch (e) { report.alerts.push(`QUOTE_FAILED: ${e.message}`); return report; }
  const q = checkQuote(quote, sell.tinybars, poolPrice, loan.debtUsdc, rules.maxSlippageBps);
  report.plan.quote = { usdc: quote, ...q };
  if (!q.ok) { report.alerts.push(`SLIPPAGE_TOO_HIGH_${q.slippageBps}bps`); return report; }

  if (!execute) { report.action = { kind: "DROP_DEEP", tinybars: sell.tinybars, usd: sell.amountUsd, sent: false }; return report; }
  const r = await sendAndConfirm(
    () => actors.poolAsAgent.guardianDeleverage(user, sell.tinybars, q.minUsdcRepaid, ctx.fingerprint),
    config.mirrorUrl, config.spec.mirrorConfirmTimeoutMs,
  );
  if (r.ok) { useApproval(sell); return finish(ctx, report, wallet, { kind: "DROP_DEEP", tinybars: sell.tinybars, usd: sell.amountUsd, ...r }, user); }
  report.alerts.push(`DROP_DEEP_FAILED: ${r.error}`, "CLEARANCE_FAILED_ALERT_USER");
  return report;
}

/** After a sent action: record it (caps, cooldown), track confirmation, re-read the loan (SPEC §10). */
async function finish(ctx, report, wallet, action, user) {
  const time = nowSec();
  recordAction(wallet, { time, usd: action.usd, kind: action.kind, txHash: action.txHash, tinybars: action.tinybars });
  if (!action.mirror?.confirmed) {
    wallet.unconfirmed.push({ txHash: action.txHash, time });
    report.alerts.push(`MIRROR_${action.mirror?.reason ?? "UNCONFIRMED"}`);
  }
  saveState(ctx.state, ctx.statePath);

  const after = await readLoanFor(ctx.readers, user);
  const confirmScore = (ctx.config.rescue.confirmScoreBps * 10n ** 18n) / 10_000n;
  action.scoreAfter = after.ok ? after.healthFactor : null;
  action.rescueConfirmed = after.ok && after.healthFactor >= confirmScore;
  if (!action.rescueConfirmed && !report.decision?.capped) report.alerts.push("RESCUE_NOT_CONFIRMED");
  report.action = { ...action, sent: true };
  return report;
}
