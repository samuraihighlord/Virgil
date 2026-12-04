// Demo tools (BUILD-SPEC §19.0). Run from /agent:
//   npm run demo -- status            loan, Bench, free HBAR, drill, Virgil's last state
//   npm run demo -- reset             back to the baseline: drill NORMAL · 400 HBAR · score 1.50 · Bench 210
//   npm run demo -- reset --plan      show the transactions without sending them
//   npm run demo -- score 1.25        borrow/repay so the loan sits at that score (scenario setups)
//   npm run demo -- bench 0           set the Bench to that many HBAR (scenario D: Bench empty)
// Borrower transactions only (and the operator's drill switch); never a rescue.

import { ethers } from "ethers";
import { loadConfig, loadKeys } from "../src/config.js";
import { createReaders } from "../src/readers/index.js";
import { getDrill } from "../src/drills.js";
import { format18 } from "../src/units.js";
import { createDemoChain, describeStep, readAgentStatus, waitForCalm } from "../src/demoChain.js";

const [cmd = "status", value] = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const has = (f) => process.argv.includes(`--${f}`);
const config = loadConfig();
const keys = loadKeys();
const readers = createReaders(config);
const demo = createDemoChain({ config, keys, readers });
const wallet = demo.borrower.address;

async function show() {
  const l = await demo.loan();
  const d = await getDrill(config.testnetRpcUrl, config.adapterAddress);
  const st = readAgentStatus(wallet);
  const age = st ? Math.floor(Date.now() / 1000) - st.time : null;
  console.log(`Borrower ${wallet}`);
  console.log(`  collateral ${ethers.formatUnits(l.collateralTinybars, 8)} HBAR · debt ${ethers.formatUnits(l.debtUsdc, 6)} mUSDC · ` +
    `score ${l.healthFactor === ethers.MaxUint256 ? "no debt" : format18(l.healthFactor, 4)} · Bench ${ethers.formatUnits(l.benchTinybars ?? 0n, 8)} HBAR`);
  console.log(`  free HBAR ${ethers.formatUnits(await demo.freeHbar(), 8)} · drill ${d.mode}${d.param ? ` ${d.param}` : ""} · pool price $${format18(l.poolPrice, 6)}`);
  console.log(`  Virgil: ${st ? `${st.verdict?.state ?? "?"} (${st.mode}, ${age}s ago)` : "no status yet — is it running? (npm run service -- status)"}`);
}

async function main() {
  if (cmd === "status") return show();
  if (cmd === "reset") {
    if (has("plan")) {
      const { steps } = await demo.reset({ dryRun: true });
      console.log(steps.length ? steps.map(describeStep).join("\n") : "Already at the baseline.");
      return;
    }
    const started = Math.floor(Date.now() / 1000);
    console.log("Resetting to the baseline (400 HBAR · score 1.50 · Bench 210 · drill NORMAL)…");
    const { txs, drillChanged } = await demo.reset();
    console.log(txs.length ? `${txs.length} transaction(s) confirmed.` : "Loan already at the baseline.");
    await show();
    process.stdout.write("Waiting for Virgil to report CALM… ");
    // After a drill switch Virgil must re-check (a Red Card needs 3 good checks); otherwise the
    // reset only moved the score within/into Holding the Line, so its last CALM still holds.
    const st = await waitForCalm(wallet, { since: drillChanged ? started : 0 });
    console.log(st ? "CALM ✓" : "not yet (is Virgil running? a Red Card needs 3 good checks to clear)");
    return;
  }
  if (cmd === "score") {
    const bps = BigInt(Math.round(Number(value) * 10_000));
    if (!(bps >= 10_700n && bps <= 30_000n)) throw new Error("score must be between 1.07 and 3.0");
    const txs = await demo.toScore(bps);
    console.log(txs.length ? `Moved to score ${value}.` : "Already there.");
    return show();
  }
  if (cmd === "bench") {
    const want = ethers.parseUnits(String(value ?? ""), 8);
    const l = await demo.loan();
    const b = l.benchTinybars ?? 0n;
    if (want < b) await demo.run([{ op: "benchWithdraw", amount: b - want }]);
    if (want > b) await demo.run([{ op: "benchDeposit", amount: want - b }]);
    return show();
  }
  throw new Error("usage: npm run demo -- status | reset [--plan] | score <1.07–3.0> | bench <HBAR>");
}

main().then(() => process.exit(0), (err) => { console.error(`Error: ${err.shortMessage ?? err.message}`); process.exit(1); });
