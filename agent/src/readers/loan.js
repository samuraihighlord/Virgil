// Loan reader: one call to LendingPool.getAccountData(user) (SPEC §2, §10 "Loan status").
// Like the price readers, it NEVER throws: failures become { ok: false, error },
// which the judge turns into FROZEN (SPEC §16).

import { safeRead } from "./result.js";

export const POOL_ABI = [
  "function getAccountData(address user) view returns (uint256 collateralTinybars, uint256 collateralUsd, uint256 debtUsdc, uint256 healthFactor, uint256 availableBorrowUsdc, uint256 price, uint256 priceUpdatedAt, bool demoMode)",
  "function bench(address user) view returns (uint256)", // the borrower's prepaid Bench (tinybars)
];

/**
 * @param pool  ethers Contract (POOL_ABI) on testnet
 * @param user  borrower EVM address
 * @returns { ok, user, collateralTinybars, collateralUsd, debtUsdc, healthFactor,
 *            availableBorrowUsdc, poolPrice, poolPriceUpdatedAt, demoMode, error }
 *          All amounts are BigInt in the pool's units (tinybars 8, USD 18, USDC 6, score 18).
 */
export async function readLoan(pool, user) {
  const [d, benchTinybars] = await Promise.all([pool.getAccountData(user), pool.bench(user)]);
  return {
    ok: true,
    user,
    collateralTinybars: d.collateralTinybars,
    collateralUsd: d.collateralUsd,
    debtUsdc: d.debtUsdc,
    healthFactor: d.healthFactor, // max uint256 when there is no debt
    availableBorrowUsdc: d.availableBorrowUsdc,
    poolPrice: d.price,           // the price the pool used for this score
    poolPriceUpdatedAt: d.priceUpdatedAt,
    demoMode: d.demoMode,
    benchTinybars,                // prepaid rescue buffer (not collateral)
    error: null,
  };
}

/** Never-throw wrapper with the shared timeout. */
export async function readLoanSafe(pool, user, timeoutMs) {
  const r = await safeRead("loan", () => readLoan(pool, user), timeoutMs);
  // safeRead's failure shape is for prices; give the judge a loan-shaped failure instead.
  return r.ok ? r : { ok: false, user, error: r.error };
}
