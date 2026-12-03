// Sets up a REAL demo loan on testnet for the borrower (SPEC §12):
//   1. top up collateral to --collateral HBAR (default 400)
//   2. approve Virgil's agent address as guardian (for Drop Deep)
//   3. borrow mUSDC until the pool score ≈ --score (default 1.25 = scenario A)
//   4. top up the borrower's Bench to --bench HBAR (default: the recommended 0.75 × debt, SPEC §2)
// Run from /agent:  npm run setup:loan -- --score 1.25 [--collateral 400] [--bench 200]
// Costs testnet HBAR (the collateral stays in YOUR loan; you can withdraw it later).

import { ethers } from "ethers";
import { loadConfig, loadKeys } from "../src/config.js";
import { createReaders, readLoanFor } from "../src/readers/index.js";
import { format18 } from "../src/units.js";
import { benchRecommendedTinybars } from "../src/planner.js";

const POOL_ABI = [
  "function deposit() payable",
  "function borrow(uint256 usdcAmount)",
  "function setGuardian(address guardian)",
  "function guardianOf(address) view returns (address)",
  "function benchDeposit() payable",
  "function bench(address) view returns (uint256)",
];
const WEIBAR_PER_TINYBAR = 10n ** 10n;

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : fallback;
}

const targetScore = arg("score", "1.25");
const collateralHbar = arg("collateral", "400");
const targetBps = BigInt(Math.round(Number(targetScore) * 10_000));
if (!(targetBps >= 10_700n && targetBps <= 30_000n)) throw new Error("--score must be between 1.07 (75% LTV floor) and 3.0");

const config = loadConfig();
const keys = loadKeys();
const readers = createReaders(config);
const borrower = new ethers.Wallet(keys.borrower, readers.testnet);
const agentAddress = new ethers.Wallet(keys.agent).address;
const pool = new ethers.Contract(config.poolAddress, POOL_ABI, borrower);

const show = (l) => console.log(`  collateral ${format18(l.collateralTinybars * WEIBAR_PER_TINYBAR, 2)} HBAR · debt ` +
  `${format18(l.debtUsdc * 10n ** 12n, 6)} mUSDC · score ${l.healthFactor === ethers.MaxUint256 ? "max" : format18(l.healthFactor, 4)}` +
  ` · Bench ${format18((l.benchTinybars ?? 0n) * WEIBAR_PER_TINYBAR, 2)} HBAR`);

let loan = await readLoanFor(readers, borrower.address);
if (!loan.ok) throw new Error(`Can't read loan: ${loan.error}`);
console.log(`Borrower ${borrower.address}\nBefore:`); show(loan);

// 1. Collateral
const wantTinybars = ethers.parseUnits(collateralHbar, 8);
if (loan.collateralTinybars < wantTinybars) {
  const add = wantTinybars - loan.collateralTinybars;
  console.log(`Depositing ${ethers.formatUnits(add, 8)} HBAR…`);
  await (await pool.deposit({ value: add * WEIBAR_PER_TINYBAR })).wait();
}

// 2. Guardian = Virgil's agent
if ((await pool.guardianOf(borrower.address)).toLowerCase() !== agentAddress.toLowerCase()) {
  console.log(`Setting guardian → agent ${agentAddress}…`);
  await (await pool.setGuardian(agentAddress)).wait();
}

// 3. Borrow to the target score at the pool's current price
loan = await readLoanFor(readers, borrower.address);
// score = value × 0.8 / debt  →  debt = value × 0.8 / score   (USD 18 → USDC 6)
const targetDebtUsdc = (loan.collateralUsd * 8_000n) / (targetBps * 10n ** 12n);
const borrowUsdc = targetDebtUsdc - loan.debtUsdc;
if (borrowUsdc <= 0n) {
  console.log(`Already at or below score ${targetScore} — nothing to borrow (repay to raise it).`);
} else {
  console.log(`Borrowing ${ethers.formatUnits(borrowUsdc, 6)} mUSDC…`);
  await (await pool.borrow(borrowUsdc)).wait();
}

// 4. Bench: the borrower's prepaid rescue buffer (not collateral; withdrawable any time)
loan = await readLoanFor(readers, borrower.address);
const benchArg = arg("bench");
const benchTarget = benchArg !== undefined
  ? ethers.parseUnits(benchArg, 8)
  : ((benchRecommendedTinybars(loan, loan.poolPrice, config.rescue) + 10n ** 8n - 1n) / 10n ** 8n) * 10n ** 8n; // whole HBAR
if (loan.benchTinybars < benchTarget) {
  const add = benchTarget - loan.benchTinybars;
  console.log(`Topping up Bench by ${ethers.formatUnits(add, 8)} HBAR (target ${ethers.formatUnits(benchTarget, 8)}${benchArg ? "" : " = 0.75 × debt"})…`);
  await (await pool.benchDeposit({ value: add * WEIBAR_PER_TINYBAR })).wait();
}

loan = await readLoanFor(readers, borrower.address);
console.log("After:"); show(loan);
console.log(`\nNext: npm run rescue            (dry run: shows what Virgil would do)` +
  `\n      npm run rescue -- --execute (really does it)`);
