// Status snapshot for the dashboard: the latest report per wallet + settings.
// Written by the agent after every check to agent/data/status.json (atomic write).
// Read-only for the dashboard. BigInts are stored as "n:123" strings (same as state.js).

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_STATUS_PATH = path.resolve(__dirname, "../data/status.json");

const replacer = (_k, v) => (typeof v === "bigint" ? `n:${v}` : v);

/** Keep only what the dashboard needs (no contracts, no keys). */
export function snapshotOf(report) {
  return {
    user: report.user, time: report.time, dryRun: report.dryRun,
    prices: report.prices, verdict: report.verdict && { ...report.verdict, memory: undefined },
    loan: report.loan, decision: report.decision, plan: report.plan, action: report.action,
    alerts: report.alerts, review: report.review, reviewEvent: report.reviewEvent ?? null,
  };
}

export function writeStatus(status, file = DEFAULT_STATUS_PATH) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(status, replacer));
  fs.renameSync(tmp, file);
}
