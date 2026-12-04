// Demo baseline + reset (BUILD-SPEC §19.0). Pure planning here (tested offline); the
// script `npm run demo` sends the borrower's own transactions. Never calls a rescue function.
//
// Baseline: 400 HBAR collateral · pool score 1.50 · Bench 210 HBAR · drill NORMAL.
// Order keeps the score ≥ the target at every step (repay before withdraw, deposit before
// borrow), so Virgil never sees a dip during a reset.

import { tinybarsToUsd } from "./planner.js";

export const BASELINE = Object.freeze({
  collateralTinybars: 400n * 10n ** 8n,
  scoreBps: 15_000n,
  benchTinybars: 210n * 10n ** 8n,
});
export const LT_BPS = 8_000n;                   // liquidation threshold 0.80 (SPEC §2)
const HBAR = 10n ** 8n;
const TOL_TINYBARS = HBAR;                      // differences under 1 HBAR are left alone
const TOL_SCORE_BPS = 50n;                      // ±0.005 around the target score

/** Debt (USDC, 6 decimals) that puts `collateralTinybars` at `scoreBps` at `poolPrice` (18 dec). */
export function debtForScore(collateralTinybars, poolPrice, scoreBps) {
  const valueUsd = tinybarsToUsd(collateralTinybars, poolPrice); // 18 decimals
  return (valueUsd * LT_BPS) / (scoreBps * 10n ** 12n);         // → 6 decimals, rounded down (safe side)
}

/** Pool score (bps) for a collateral/debt pair at a price. */
export function scoreBpsOf(collateralTinybars, debtUsdc, poolPrice) {
  if (debtUsdc === 0n) return null;
  return (tinybarsToUsd(collateralTinybars, poolPrice) * LT_BPS) / (debtUsdc * 10n ** 12n);
}

/**
 * Plan the borrower transactions that bring `loan` to `target`.
 * @param loan { collateralTinybars, debtUsdc, benchTinybars, poolPrice }
 * @returns [{ op: benchWithdraw|repay|withdraw|deposit|borrow|benchDeposit, amount }]
 */
export function planReset(loan, target = BASELINE) {
  const steps = [];
  const price = loan.poolPrice;
  if (!(price > 0n)) throw new Error("pool price is zero: switch the drill to NORMAL first");
  const wantDebt = debtForScore(target.collateralTinybars, price, target.scoreBps);
  const debtTol = (wantDebt * TOL_SCORE_BPS) / target.scoreBps;

  if (loan.benchTinybars > target.benchTinybars + TOL_TINYBARS)
    steps.push({ op: "benchWithdraw", amount: loan.benchTinybars - target.benchTinybars });
  if (loan.debtUsdc > wantDebt + debtTol)
    steps.push({ op: "repay", amount: loan.debtUsdc - wantDebt });
  if (loan.collateralTinybars > target.collateralTinybars + TOL_TINYBARS)
    steps.push({ op: "withdraw", amount: loan.collateralTinybars - target.collateralTinybars });
  if (loan.collateralTinybars + TOL_TINYBARS < target.collateralTinybars)
    steps.push({ op: "deposit", amount: target.collateralTinybars - loan.collateralTinybars });
  if (loan.debtUsdc + debtTol < wantDebt)
    steps.push({ op: "borrow", amount: wantDebt - loan.debtUsdc });
  if (loan.benchTinybars + TOL_TINYBARS < target.benchTinybars)
    steps.push({ op: "benchDeposit", amount: target.benchTinybars - loan.benchTinybars });
  return steps;
}

/** Plan a borrow (or repay) that moves the CURRENT collateral to `scoreBps` (game attacks). */
export function planToScore(loan, scoreBps) {
  const want = debtForScore(loan.collateralTinybars, loan.poolPrice, scoreBps);
  if (want > loan.debtUsdc) return [{ op: "borrow", amount: want - loan.debtUsdc }];
  if (want < loan.debtUsdc) return [{ op: "repay", amount: loan.debtUsdc - want }];
  return [];
}

/** HBAR the borrower must hold (free) to run `steps`, plus a fee reserve. */
export function hbarNeeded(steps, feeReserveTinybars = 5n * HBAR) {
  let need = 0n, freed = 0n;
  for (const s of steps) {
    if (s.op === "benchWithdraw" || s.op === "withdraw") freed += s.amount;
    if (s.op === "deposit" || s.op === "benchDeposit") need += s.amount;
  }
  return need > freed ? need - freed + feeReserveTinybars : feeReserveTinybars;
}
