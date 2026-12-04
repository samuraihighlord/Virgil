// Earned Power (SPEC §18.5). Run from /agent:
//   npm run level                     show the level, limits and history
//   npm run level -- set STARTER      owner signs a level change (VETERAN / STARTER / ROOKIE)
// The signed change is dropped off for the running Virgil, which checks the owner's signature
// and applies it at its next check. Going up ALWAYS needs this signature; going down is automatic.
import fs from "node:fs";
import { ethers } from "ethers";
import { loadConfig, loadKeys } from "../src/config.js";
import { loadState } from "../src/state.js";
import { signRaise, effectiveRules, levelName, LEVELS, DEFAULT_LEVEL } from "../src/earnedPower.js";
import { DEFAULT_RAISE_PATH } from "../src/powerRun.js";
import { format18 } from "../src/units.js";

const config = loadConfig();
const keys = loadKeys();
const [cmd = "show", arg] = process.argv.slice(2);
const p = loadState().power ?? { level: DEFAULT_LEVEL, history: [] };
const limits = (lvl) => {
  const r = effectiveRules(config.rules, lvl);
  return `$${format18(r.maxPerActionUsd, 0)} / action · $${format18(r.maxPerDayUsd, 0)} / day`;
};

if (cmd === "set") {
  const level = String(arg ?? "").toUpperCase();
  if (!LEVELS[level]) { console.error("Usage: npm run level -- set VETERAN | STARTER | ROOKIE"); process.exit(1); }
  const owner = new ethers.Wallet(keys.operator);
  const raise = await signRaise(owner, { level, agent: new ethers.Wallet(keys.agent).address, issuedAt: Math.floor(Date.now() / 1000) });
  fs.writeFileSync(DEFAULT_RAISE_PATH, JSON.stringify(raise, null, 2));
  console.log(`Signed by the owner ${owner.address}: ${levelName(level)} (${limits(level)}).\nVirgil applies it at its next check (valid 10 minutes).`);
} else {
  console.log(`Earned Power: ${levelName(p.level)} · ${limits(p.level)} · VAR Review above $${format18(config.rules.reviewAboveUsd, 0)}`);
  for (const h of p.history.slice(-10)) console.log(`  ${new Date(h.time * 1000).toISOString()} ${h.from} → ${h.to} · ${h.reason} (${h.by})`);
}
