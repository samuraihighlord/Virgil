// Sends the borrower's own demo transactions (BUILD-SPEC §19.0/§19.1). Shared by
// `npm run demo` and the dashboard's game mode. Only borrower functions — never a rescue.

import fs from "node:fs";
import { ethers } from "ethers";
import { readLoanFor } from "./readers/index.js";
import { setDrill, getDrill } from "./drills.js";
import { planReset, planToScore, hbarNeeded, BASELINE } from "./demo.js";
import { DEFAULT_STATUS_PATH } from "./status.js";
import { CONSENT_ABI, ensureConsent } from "./consent.js";
import { computeFingerprint } from "./fingerprint.js";

const POOL_ABI = [
  "function deposit() payable", "function withdraw(uint256 tinybars)",
  "function borrow(uint256 usdcAmount)", "function repay(uint256 usdcAmount)",
  "function benchDeposit() payable", "function benchWithdraw(uint256 tinybars)",
  ...CONSENT_ABI,
  "function usdc() view returns (address)",
];
const ERC20_ABI = ["function balanceOf(address) view returns (uint256)",
  "function allowance(address,address) view returns (uint256)", "function approve(address,uint256) returns (bool)"];
const WEIBAR = 10n ** 10n; // tinybar → weibar (EVM value on Hedera)
const fmtH = (t) => `${ethers.formatUnits(t, 8)} HBAR`;
const fmtU = (u) => `${ethers.formatUnits(u, 6)} mUSDC`;
export const describeStep = (s) => `${s.op} ${["repay", "borrow"].includes(s.op) ? fmtU(s.amount) : fmtH(s.amount)}`;

export function createDemoChain({ config, keys, readers, log = console.log }) {
  const borrower = new ethers.Wallet(keys.borrower, readers.testnet);
  const pool = new ethers.Contract(config.poolAddress, POOL_ABI, borrower);
  const agentAddress = new ethers.Wallet(keys.agent).address;

  async function loan() {
    const l = await readLoanFor(readers, borrower.address);
    if (!l.ok) throw new Error(`can't read the loan: ${l.error}`);
    return l;
  }

  async function freeHbar() {
    return (await readers.testnet.getBalance(borrower.address)) / WEIBAR; // tinybars
  }

  /** Send steps in order; each is confirmed before the next. Returns tx hashes. */
  async function run(steps) {
    const need = hbarNeeded(steps);
    const have = await freeHbar();
    if (have < need) throw new Error(`borrower has ${fmtH(have)} free; this needs ${fmtH(need)} (incl. 5 HBAR fees)`);
    const txs = [];
    for (const s of steps) {
      log(`  ${describeStep(s)}…`);
      let tx;
      if (s.op === "deposit") tx = await pool.deposit({ value: s.amount * WEIBAR });
      else if (s.op === "benchDeposit") tx = await pool.benchDeposit({ value: s.amount * WEIBAR });
      else if (s.op === "withdraw") tx = await pool.withdraw(s.amount);
      else if (s.op === "benchWithdraw") tx = await pool.benchWithdraw(s.amount);
      else if (s.op === "borrow") tx = await pool.borrow(s.amount);
      else if (s.op === "repay") {
        const usdc = new ethers.Contract(await pool.usdc(), ERC20_ABI, borrower);
        const bal = await usdc.balanceOf(borrower.address);
        if (bal < s.amount) throw new Error(`repay needs ${fmtU(s.amount)} but the borrower holds ${fmtU(bal)}`);
        if ((await usdc.allowance(borrower.address, config.poolAddress)) < s.amount)
          await (await usdc.approve(config.poolAddress, ethers.MaxUint256)).wait();
        tx = await pool.repay(s.amount);
      } else throw new Error(`unknown step ${s.op}`);
      const rc = await tx.wait();
      if (rc.status !== 1) throw new Error(`${s.op} failed (tx ${tx.hash})`);
      txs.push({ ...s, txHash: tx.hash });
    }
    return txs;
  }

  async function ensureGuardian() {
    // Consent v2 (SPEC §18.3): guardian + Drop Deep cap + expiry + Virgil's current fingerprint.
    await ensureConsent(pool, { borrower: borrower.address, agent: agentAddress, fingerprint: computeFingerprint().fingerprint, log });
  }

  async function drill(mode, param = 0) {
    const cur = await getDrill(config.testnetRpcUrl, config.adapterAddress);
    if (cur.mode === mode && cur.param === Number(param)) return null;
    log(`  drill ${mode}${param ? ` ${param}` : ""}…`);
    return setDrill(config.testnetRpcUrl, keys.operator, config.adapterAddress, mode, param);
  }

  async function usdcBalance() {
    const usdc = new ethers.Contract(await pool.usdc(), ERC20_ABI, borrower);
    return usdc.balanceOf(borrower.address);
  }

  /** Back to the baseline: drill NORMAL, guardian set, 400 HBAR · 1.50 · Bench 210 (or `benchTinybars`). */
  async function reset({ dryRun = false, benchTinybars = BASELINE.benchTinybars } = {}) {
    const target = { ...BASELINE, benchTinybars };
    if (!dryRun) {
      // While a fault is on, the real-price health can be anything: repay the debt FIRST so that
      // switching the price back can't leave the loan under 1.3 (Virgil would race the reset).
      const cur = await getDrill(config.testnetRpcUrl, config.adapterAddress);
      if (cur.mode !== "NORMAL") {
        const l = await loan(), bal = await usdcBalance();
        const amount = l.debtUsdc < bal ? l.debtUsdc : bal;
        if (amount > 0n) await run([{ op: "repay", amount }]);
      }
    }
    const drillTx = dryRun ? null : await drill("NORMAL");
    const steps = planReset(await loan(), target);
    if (dryRun) return { steps, txs: [] };
    await ensureGuardian();
    const txs = await run(steps);
    return { steps, txs, drillChanged: Boolean(drillTx), loan: await loan() };
  }

  /** Borrow or repay so the current collateral sits at `scoreBps` (game attacks). */
  async function toScore(scoreBps) {
    return run(planToScore(await loan(), scoreBps));
  }

  return { borrower, loan, freeHbar, run, drill, reset, toScore, ensureGuardian };
}

/** Virgil's last status for `wallet` (written by the running agent), or null. */
export function readAgentStatus(wallet, file = DEFAULT_STATUS_PATH) {
  try {
    const s = JSON.parse(fs.readFileSync(file, "utf8"));
    const w = Object.entries(s.wallets ?? {}).find(([k]) => k.toLowerCase() === wallet.toLowerCase());
    return w ? { updatedAt: s.updatedAt, mode: s.mode, ...w[1] } : null;
  } catch { return null; }
}

/** Wait until the running Virgil reports CALM for `wallet` (checked after `since`). */
export async function waitForCalm(wallet, { since, timeoutSec = 180, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const until = Date.now() + timeoutSec * 1000;
  while (Date.now() < until) {
    const st = readAgentStatus(wallet);
    if (st && st.time >= since && st.verdict?.state === "CALM") return st;
    await sleep(2_000);
  }
  return null;
}
