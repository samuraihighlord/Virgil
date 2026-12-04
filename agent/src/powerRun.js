// Earned Power in the run loop (SPEC §18.5). Never throws; never touches the rescue path.
//   - down one level after a failed/unconfirmed rescue or a FALSE_ALARM referee verdict (automatic)
//   - a level change from the owner arrives as a signed file (npm run level) and is checked here;
//     the agent key alone can never raise its own limits.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { emptyPower, demotionReason, demote, applyRaise, levelName } from "./earnedPower.js";
import { saveState } from "./state.js";

export const DEFAULT_RAISE_PATH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../data/level-raise.json");

export function powerOf(state, now = Math.floor(Date.now() / 1000)) {
  state.power ??= emptyPower(now);
  return state.power;
}

/**
 * @param ctx { state, owner, agent, execute, log, now, raisePath, save }
 * @param report the wallet's check; newVerdicts = referee verdicts made in this check
 * @returns { events: [{ kind: "DOWN"|"SET"|"REFUSED", text }] }
 */
export function powerTick(ctx, report, newVerdicts = []) {
  const events = [];
  if (!ctx.execute) return { events };
  try {
    const now = ctx.now?.() ?? Math.floor(Date.now() / 1000);
    let power = powerOf(ctx.state, now);
    let changed = false;

    // 1. Owner's signed level change, if one was dropped off. Used once, valid or not.
    const file = ctx.raisePath ?? DEFAULT_RAISE_PATH;
    if (fs.existsSync(file)) {
      let raise = null;
      try { raise = JSON.parse(fs.readFileSync(file, "utf8")); } catch { /* unreadable → refused below */ }
      fs.rmSync(file, { force: true });
      const r = applyRaise(power, raise ?? {}, { owner: ctx.owner, agent: ctx.agent, now });
      if (r.ok) { power = r.power; changed = true; events.push({ kind: "SET", text: `Earned Power set to ${levelName(power.level)} by the owner` }); }
      else events.push({ kind: "REFUSED", text: `Level change refused: ${r.error}` });
    }

    // 2. Automatic, down only.
    const reasons = [demotionReason(report), ...newVerdicts.filter((v) => v === "FALSE_ALARM").map(() => "REFEREE_FALSE_ALARM")].filter(Boolean);
    for (const reason of reasons) {
      const d = demote(power, reason, now);
      power = d.power; changed = true;
      if (d.changed) events.push({ kind: "DOWN", text: `Earned Power down to ${levelName(power.level)} (${reason}): limits now tighter until the owner restores them` });
    }

    if (changed) { ctx.state.power = power; (ctx.save ?? saveState)(ctx.state); }
    for (const e of events) ctx.log?.(e.text);
  } catch (err) {
    ctx.log?.(`Earned Power check skipped: ${err.message}`);
  }
  return { events };
}
