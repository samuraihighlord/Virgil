// Live check: read prices + one loan on testnet and run the judge once. Read-only.
// Run from /agent:
//   npm run judge                 → judges the borrower (address derived from BORROWER_PRIVATE_KEY)
//   npm run judge -- 0xAddress    → judges any address
// The private key is only used locally to derive the public address; it is never printed or sent.

import { ethers } from "ethers";
import { loadConfig } from "../src/config.js";
import { createReaders, readAll, readLoanFor } from "../src/readers/index.js";
import { judge, initialMemory } from "../src/judge.js";
import { format18 } from "../src/units.js";

const config = loadConfig();

function targetAddress() {
  const arg = process.argv[2];
  if (arg) {
    if (!ethers.isAddress(arg)) throw new Error(`Not an EVM address: ${arg}`);
    return ethers.getAddress(arg);
  }
  const key = process.env.BORROWER_PRIVATE_KEY;
  if (!key) throw new Error("Pass an address, or set BORROWER_PRIVATE_KEY in .env");
  return ethers.computeAddress(key.startsWith("0x") ? key : `0x${key}`);
}

const fmtScore = (s) => (s === null ? "n/a" : s === ethers.MaxUint256 ? "max (no debt)" : format18(s, 4));
const fmtBps = (b) => (b === null ? "n/a" : `${(Number(b) / 100).toFixed(2)}%`);

const user = targetAddress();
const readers = createReaders(config);
const [prices, loan] = await Promise.all([readAll(readers), readLoanFor(readers, user)]);
const v = judge(prices, loan, initialMemory(), config.spec);

console.log(`Wallet:      ${user}`);
if (loan.ok) {
  console.log(`Loan:        ${format18(loan.collateralTinybars * 10n ** 10n, 4)} HBAR collateral` +
    ` ($${format18(loan.collateralUsd, 4)}), debt ${format18(loan.debtUsdc * 10n ** 12n, 4)} mUSDC`);
} else {
  console.log(`Loan:        UNREADABLE (${loan.error})`);
}
console.log(`Prices:      Chainlink $${format18(prices.protocol.price, 6)} · SaucerSwap ` +
  `${prices.reference.ok ? "$" + format18(prices.reference.price, 6) : "FAILED"} · Supra ` +
  `${prices.supra.ok ? "$" + format18(prices.supra.price, 6) : "FAILED"}`);
console.log(`Gap:         ${fmtBps(v.gapBps)} (Supra ${fmtBps(v.supraGapBps)})`);
console.log(`Score:       pool ${fmtScore(v.score)} · reference ${fmtScore(v.refScore)} · band ${v.band ?? "n/a"}`);
console.log(`\nSTATE:       ${v.state}${v.demoMode ? "  (DEMO MODE)" : ""}`);
console.log(`Allowed:     ${v.allowed}${v.emergency ? " (EMERGENCY)" : ""}`);
console.log(`Reasons:     ${v.reasons.length ? v.reasons.join(", ") : "—"}`);
