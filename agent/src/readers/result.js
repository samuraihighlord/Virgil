// Shared result shape for every price reader, plus the "never throw" wrapper.
//
// Every reader returns:
//   { source, ok, price, updatedAt, ageSec, meta, error }
//   - price:     18-decimal BigInt (0n if not ok)
//   - updatedAt: unix seconds (BigInt) the price refers to
//   - ageSec:    now − updatedAt (BigInt)
//   - ok:false + error string on ANY failure (SPEC §16 fail closed: the judge decides)

import { nowSec } from "../units.js";

export function okResult(source, price, updatedAt, meta = {}) {
  return { source, ok: true, price, updatedAt, ageSec: nowSec() - updatedAt, meta, error: null };
}

export function failResult(source, error, meta = {}) {
  const message = error?.shortMessage ?? error?.message ?? String(error);
  return { source, ok: false, price: 0n, updatedAt: 0n, ageSec: null, meta, error: message };
}

/** Reject if `promise` takes longer than `ms`. */
export function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label}: timed out after ${ms} ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Run a reader so it can NEVER throw: timeouts and errors become failResult.
 * @param source  name used in the result
 * @param fn      async () => okResult | failResult
 */
export async function safeRead(source, fn, timeoutMs) {
  try {
    return await withTimeout(fn(), timeoutMs, source);
  } catch (err) {
    return failResult(source, err);
  }
}
