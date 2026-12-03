// Reference price reader: SaucerSwap V2 HBAR/USDC pool on Hedera MAINNET (read-only, SPEC §1, §3).
// Reads slot0 (current price) + liquidity directly; the QuoterV2 contract is blocked on
// the public Hashio relay (SPEC §14).

import { sqrtPriceX96ToPrice18, poolDepthUsd18For1Pct, nowSec } from "../units.js";
import { okResult, failResult } from "./result.js";

// SaucerSwap V2 is a Uniswap-V3-style pool.
export const POOL_ABI = [
  "function slot0() view returns (uint160 sqrtPriceX96, int24 tick, uint16 observationIndex, uint16 observationCardinality, uint16 observationCardinalityNext, uint8 feeProtocol, bool unlocked)",
  "function liquidity() view returns (uint128)",
  "function token0() view returns (address)",
  "function token1() view returns (address)",
];

/**
 * @param pool  ethers Contract (POOL_ABI) on mainnet
 * @param spec  SPEC numbers (token addresses, decimals, min liquidity)
 */
export async function readSaucerSwap(pool, spec) {
  const [slot0, liquidity, token0, token1] = await Promise.all([
    pool.slot0(), pool.liquidity(), pool.token0(), pool.token1(),
  ]);

  // Safety: make sure this really is the WHBAR/USDC pool, in either token order.
  const t0 = token0.toLowerCase();
  const t1 = token1.toLowerCase();
  const whbar = spec.whbarMainnet.toLowerCase();
  const usdc = spec.usdcMainnet.toLowerCase();
  const isPair = (t0 === whbar && t1 === usdc) || (t0 === usdc && t1 === whbar);
  if (!isPair) return failResult("saucerswap", `pool is not WHBAR/USDC (${token0}, ${token1})`);

  const whbarIsToken0 = t0 === whbar;

  // SPEC §3: the pool must be deep enough that one trade can't easily fake the price.
  // Measured in USD needed to move the price 1% (raw `liquidity` swings too much to use directly).
  const depthUsd = poolDepthUsd18For1Pct(slot0.sqrtPriceX96, liquidity, !whbarIsToken0, spec.usdcDecimals);
  const meta = { liquidity, depthUsd, tick: Number(slot0.tick) };
  if (depthUsd < spec.saucerswapMinDepthUsd) {
    return failResult("saucerswap", `pool too shallow: ~$${depthUsd / 10n ** 18n} to move price 1% (minimum $${spec.saucerswapMinDepthUsd / 10n ** 18n})`, meta);
  }

  const price = sqrtPriceX96ToPrice18(slot0.sqrtPriceX96, spec.whbarDecimals, spec.usdcDecimals, whbarIsToken0);
  if (price === 0n) return failResult("saucerswap", "pool price is zero", meta);

  // A pool price is live: it's the price as of the block we just read.
  return okResult("saucerswap", price, nowSec(), meta);
}
