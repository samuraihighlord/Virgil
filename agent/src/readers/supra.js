// Coarse witness reader: Supra push feed, HBAR_USD pair 432 (testnet, SPEC §3, §4.2).
// Supra's `time` is in MILLISECONDS and its price has `decimals` decimals (18 for this pair).

import { toUnits18, toSeconds } from "../units.js";
import { okResult, failResult } from "./result.js";

// Source: docs.supra.com → Push Oracle (ISupraSValueFeed). Verified on testnet 2026-12-03.
export const SUPRA_ABI = [
  "function getSvalue(uint256 _pairIndex) view returns (tuple(uint256 round, uint256 decimals, uint256 time, uint256 price))",
];

/**
 * @param supra   ethers Contract (SUPRA_ABI) on testnet
 * @param pairId  BigInt pair index (432 = HBAR_USD)
 */
export async function readSupra(supra, pairId) {
  const feed = await supra.getSvalue(pairId);
  if (feed.price === 0n || feed.time === 0n) {
    return failResult("supra", "Supra returned an empty feed", { round: feed.round });
  }
  const price = toUnits18(feed.price, feed.decimals);
  const updatedAt = toSeconds(feed.time, "ms"); // ms → s (SPEC §14)
  return okResult("supra", price, updatedAt, { round: feed.round });
}
