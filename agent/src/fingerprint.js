// Brain fingerprint (SPEC §18.4): one hash of the code and numbers that DECIDE.
//   keccak256( judge.js + planner.js + guardrails.js + actions.js + SPEC/RESCUE/RULES numbers )
// The LLM's model and prompt are NOT in it (the LLM never decides, §8): rewording a sentence must
// not pause every consent. Anyone can recompute it from the repo: `npm run fingerprint`.
// A new fingerprint → the pool refuses Drop Deep for loans consented to the old one; Bench continues.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ethers } from "ethers";
import { SPEC, RESCUE, RULES } from "./config.js";

const SRC = path.dirname(fileURLToPath(import.meta.url));
export const DECISION_FILES = Object.freeze(["judge.js", "planner.js", "guardrails.js", "actions.js"]);

const big = (_k, v) => (typeof v === "bigint" ? v.toString() : v);
/** Line endings normalised so a Windows checkout gives the same fingerprint. */
const norm = (s) => s.replace(/\r\n/g, "\n");

/**
 * @param read (name) => file text; default reads agent/src
 * @returns { fingerprint: 0x…32 bytes, short: first 10 chars, files: { name: sha } }
 */
export function computeFingerprint({ read = (f) => fs.readFileSync(path.join(SRC, f), "utf8"), numbers = { SPEC, RESCUE, RULES } } = {}) {
  const files = {};
  const parts = [];
  for (const f of DECISION_FILES) {
    const text = norm(read(f));
    files[f] = ethers.id(text).slice(0, 18);
    parts.push(`${f}\n${text}`);
  }
  parts.push(`numbers\n${JSON.stringify(numbers, big)}`);
  const fingerprint = ethers.id(parts.join("\n\u0000\n"));
  return { fingerprint, short: fingerprint.slice(0, 10), files };
}
