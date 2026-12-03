// readAll(): reads all three price sources at once. NEVER throws (SPEC §16):
// each source is wrapped in a timeout; any failure becomes { ok: false, error }.

import { ethers } from "ethers";
import { ADAPTER_ABI, readProtocol } from "./protocol.js";
import { POOL_ABI, mirrorPool, readSaucerSwapWithFallback } from "./saucerswap.js";
import { SUPRA_ABI, readSupra } from "./supra.js";
import { POOL_ABI as LENDING_POOL_ABI, readLoanSafe } from "./loan.js";
import { safeRead } from "./result.js";
import { nowSec } from "../units.js";

/**
 * Build providers and contracts once from config.
 * staticNetwork: skip repeated chain detection (and its retry loop if an RPC is down).
 * batchMaxCount 1: SaucerSwap docs' workaround for Hedera relays with ethers v6.
 */
export function createReaders(config) {
  const testnet = new ethers.JsonRpcProvider(config.testnetRpcUrl, config.spec.testnetChainId, {
    staticNetwork: true, batchMaxCount: 1,
  });
  const mainnet = new ethers.JsonRpcProvider(config.mainnetRpcUrl, config.spec.mainnetChainId, {
    staticNetwork: true, batchMaxCount: 1,
  });
  return {
    testnet, // provider, reused by signers (actions) so everything shares one connection
    spec: config.spec,
    supraPairId: config.supraPairId,
    adapter: new ethers.Contract(config.adapterAddress, ADAPTER_ABI, testnet),
    saucerswapPool: new ethers.Contract(config.saucerswapPoolAddress, POOL_ABI, mainnet),
    // Second, independent route to the same read-only pool calls (SPEC §3): the mainnet mirror node.
    saucerswapMirror: mirrorPool(config.spec.mainnetMirrorUrl, config.saucerswapPoolAddress),
    saucerswapCache: {}, // token order, verified once
    supra: new ethers.Contract(config.supraAddress, SUPRA_ABI, testnet),
    lendingPool: new ethers.Contract(config.poolAddress, LENDING_POOL_ABI, testnet),
  };
}

/** Read one borrower's loan from the test lending pool. Never throws. */
export function readLoanFor(readers, user) {
  return readLoanSafe(readers.lendingPool, user, readers.spec.readTimeoutMs);
}

/**
 * Read every source in parallel.
 * @returns { protocol, reference, supra, readAt } — each a reader result
 */
export async function readAll(readers) {
  const t = readers.spec.readTimeoutMs;
  const [protocol, reference, supra] = await Promise.all([
    safeRead("protocol", () => readProtocol(readers.adapter), t),
    // relay (≤ 5 s) → mirror (≤ 5 s); the whole read still fits the 10 s budget per attempt
    safeRead("saucerswap", () => readSaucerSwapWithFallback(
      readers.saucerswapPool, readers.saucerswapMirror, readers.spec, readers.saucerswapCache, t / 2), t + 1_000),
    safeRead("supra", () => readSupra(readers.supra, readers.supraPairId), t),
  ]);
  return { protocol, reference, supra, readAt: nowSec() };
}
