// Reference price reader: SaucerSwap V2 HBAR/USDC pool on Hedera MAINNET (read-only, SPEC §1, §3).
// Reads slot0 (current price) + liquidity directly; the QuoterV2 contract is blocked on
// the public Hashio relay (SPEC §14).
//
// Two independent routes to the same read-only calls (SPEC §3, §14):
//   1. Hashio JSON-RPC relay (primary)
//   2. Hedera mainnet mirror node `/api/v1/contracts/call` (fallback when Hashio times out)
// The pool's token addresses never change, so they're checked once and cached.

import { ethers } from "ethers";
import { sqrtPriceX96ToPrice18, poolDepthUsd18For1Pct, nowSec } from "../units.js";
import { okResult, failResult, withTimeout } from "./result.js";

// SaucerSwap V2 is a Uniswap-V3-style pool.
export const POOL_ABI = [
  "function slot0() view returns (uint160 sqrtPriceX96, int24 tick, uint16 observationIndex, uint16 observationCardinality, uint16 observationCardinalityNext, uint8 feeProtocol, bool unlocked)",
  "function liquidity() view returns (uint128)",
  "function token0() view returns (address)",
  "function token1() view returns (address)",
];
const IFACE = new ethers.Interface(POOL_ABI);

/**
 * Same interface as an ethers Contract (slot0/liquidity/token0/token1), but each call goes
 * through the mirror node's contracts/call endpoint (read-only simulation, no gas, no key).
 */
export function mirrorPool(mirrorUrl, address, fetchFn = fetch) {
  const call = async (fn) => {
    const res = await fetchFn(`${mirrorUrl}/api/v1/contracts/call`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ to: address, data: IFACE.encodeFunctionData(fn, []), block: "latest", estimate: false }),
    });
    if (!res.ok) throw new Error(`mirror ${fn}: HTTP ${res.status}`);
    const { result } = await res.json();
    const decoded = IFACE.decodeFunctionResult(fn, result);
    return decoded.length === 1 ? decoded[0] : decoded;
  };
  return { slot0: () => call("slot0"), liquidity: () => call("liquidity"), token0: () => call("token0"), token1: () => call("token1") };
}

/**
 * @param pool   anything with slot0/liquidity/token0/token1 (ethers Contract or mirrorPool)
 * @param spec   SPEC numbers (token addresses, decimals, min depth)
 * @param cache  optional { whbarIsToken0 } — set after the first verified read
 */
export async function readSaucerSwap(pool, spec, cache = {}) {
  // Token check only until it has passed once (tokens of a pool can't change).
  if (cache.whbarIsToken0 === undefined) {
    const [token0, token1] = await Promise.all([pool.token0(), pool.token1()]);
    const t0 = token0.toLowerCase();
    const t1 = token1.toLowerCase();
    const whbar = spec.whbarMainnet.toLowerCase();
    const usdc = spec.usdcMainnet.toLowerCase();
    const isPair = (t0 === whbar && t1 === usdc) || (t0 === usdc && t1 === whbar);
    if (!isPair) return failResult("saucerswap", `pool is not WHBAR/USDC (${token0}, ${token1})`);
    cache.whbarIsToken0 = t0 === whbar;
  }
  const whbarIsToken0 = cache.whbarIsToken0;
  const [slot0, liquidity] = await Promise.all([pool.slot0(), pool.liquidity()]);

  // SPEC §3: the pool must be deep enough that one trade can't easily fake the price.
  // Measured in USD needed to move the price 1% (raw `liquidity` swings too much to use directly).
  const depthUsd = poolDepthUsd18For1Pct(slot0.sqrtPriceX96 ?? slot0[0], liquidity, !whbarIsToken0, spec.usdcDecimals);
  const meta = { liquidity, depthUsd, tick: Number(slot0.tick ?? slot0[1]) };
  if (depthUsd < spec.saucerswapMinDepthUsd) {
    return failResult("saucerswap", `pool too shallow: ~$${depthUsd / 10n ** 18n} to move price 1% (minimum $${spec.saucerswapMinDepthUsd / 10n ** 18n})`, meta);
  }

  const price = sqrtPriceX96ToPrice18(slot0.sqrtPriceX96 ?? slot0[0], spec.whbarDecimals, spec.usdcDecimals, whbarIsToken0);
  if (price === 0n) return failResult("saucerswap", "pool price is zero", meta);

  // A pool price is live: it's the price as of the block we just read.
  return okResult("saucerswap", price, nowSec(), meta);
}

/**
 * Primary route first; if it errors or takes longer than `routeTimeoutMs`, the mirror route.
 * A pool that ANSWERS "too shallow"/"not the pair" is not retried on the other route.
 * Throws only if both routes fail (safeRead turns that into ok:false).
 */
export async function readSaucerSwapWithFallback(primary, fallback, spec, cache, routeTimeoutMs) {
  try {
    const r = await withTimeout(readSaucerSwap(primary, spec, cache), routeTimeoutMs, "saucerswap via relay");
    r.meta.route = "relay";
    return r;
  } catch (primaryErr) {
    if (!fallback) throw primaryErr;
    try {
      const r = await withTimeout(readSaucerSwap(fallback, spec, cache), routeTimeoutMs, "saucerswap via mirror");
      r.meta.route = "mirror";
      return r;
    } catch (fallbackErr) {
      throw new Error(`relay: ${primaryErr.message}; mirror: ${fallbackErr.message}`);
    }
  }
}
