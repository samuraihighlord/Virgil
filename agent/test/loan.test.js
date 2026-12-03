// Loan reader tests with a fake pool (offline).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readLoanSafe } from "../src/readers/loan.js";

const USER = "0x" + "11".repeat(20);

test("loan: maps getAccountData fields", async () => {
  const pool = {
    getAccountData: async () => ({
      collateralTinybars: 40_000_000_000n, collateralUsd: 20n * 10n ** 18n, debtUsdc: 12_800_000n,
      healthFactor: 125n * 10n ** 16n, availableBorrowUsdc: 2_200_000n,
      price: 5n * 10n ** 16n, priceUpdatedAt: 1_796_250_000n, demoMode: false,
    }),
    bench: async () => 20_000_000_000n, // 200 HBAR prepaid Bench
  };
  const r = await readLoanSafe(pool, USER, 1000);
  assert.equal(r.ok, true);
  assert.equal(r.healthFactor, 125n * 10n ** 16n);
  assert.equal(r.debtUsdc, 12_800_000n);
  assert.equal(r.poolPrice, 5n * 10n ** 16n);
  assert.equal(r.benchTinybars, 20_000_000_000n);
});

test("loan: RPC failure → ok:false with error, never throws", async () => {
  const r = await readLoanSafe({ getAccountData: async () => { throw new Error("pool read failed"); }, bench: async () => 0n }, USER, 1000);
  assert.equal(r.ok, false);
  assert.match(r.error, /^pool read failed \(after 2 attempts\)$/); // retried once (SPEC §16)
});

test("loan: hanging call times out", async () => {
  const r = await readLoanSafe({ getAccountData: () => new Promise(() => {}), bench: async () => 0n }, USER, 50);
  assert.equal(r.ok, false);
  assert.match(r.error, /timed out/);
});
