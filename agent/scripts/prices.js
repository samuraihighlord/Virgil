// Live check: read all three price sources once and print them with the gaps.
// Read-only (no transactions, no keys). Run from /agent:  npm run prices

import { loadConfig } from "../src/config.js";
import { createReaders, readAll } from "../src/readers/index.js";
import { format18, gapBps } from "../src/units.js";

const bpsToPct = (bps) => (bps === null ? "n/a" : `${(Number(bps) / 100).toFixed(2)}%`);

function line(r, maxAgeSec) {
  if (!r.ok) return `${r.source.padEnd(11)} FAILED  ${r.error}`;
  const stale = maxAgeSec !== undefined && r.ageSec > BigInt(maxAgeSec) ? "  STALE" : "";
  const demo = r.meta.demoMode ? "  DEMO MODE" : "";
  const depth = r.meta.depthUsd !== undefined ? `  depth ~$${format18(r.meta.depthUsd, 0)} per 1%` : "";
  return `${r.source.padEnd(11)} $${format18(r.price, 6)}  age ${r.ageSec}s${stale}${demo}${depth}`;
}

const config = loadConfig();
const readers = createReaders(config);
const { protocol, reference, supra } = await readAll(readers);
const spec = config.spec;

console.log(line(protocol, spec.chainlinkMaxAgeSec) + "   ← pool trusts this (Chainlink via adapter)");
console.log(line(reference) + "   ← reference (SaucerSwap V2, mainnet)");
console.log(line(supra, spec.supraMaxAgeSec) + "   ← coarse check (Supra)");

if (protocol.ok && reference.ok) {
  console.log(`\nGap protocol vs reference: ${bpsToPct(gapBps(protocol.price, reference.price))}` +
    `  (agree ≤ ${bpsToPct(spec.agreeGapBps)}, FROZEN > ${bpsToPct(spec.frozenGapBps)})`);
}
if (supra.ok && reference.ok) {
  console.log(`Gap Supra vs reference:    ${bpsToPct(gapBps(supra.price, reference.price))}` +
    `  (SUSPICIOUS > ${bpsToPct(spec.supraCoarseGapBps)})`);
}
