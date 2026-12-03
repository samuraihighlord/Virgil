// Saved-state tests (SPEC §16): BigInt round trip, atomic save, history trimming.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { emptyState, walletState, loadState, saveState, recordAction } from "../src/state.js";

const tmpFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), "virgil-state-")), "state.json");

test("missing file → fresh state", () => {
  assert.deepEqual(loadState(tmpFile()), emptyState());
});

test("save + load keeps BigInts, caps history and cooldown across a restart", () => {
  const file = tmpFile();
  const s = emptyState();
  const w = walletState(s, "0xABC");
  recordAction(w, { time: 1000, usd: 5_600_000_000_000_000_000n, kind: "BENCH", txHash: "0x1", tinybars: 11_200_000_000n });
  w.memory = { frozen: true, validStreak: 2 };
  saveState(s, file);
  const back = loadState(file);
  const bw = walletState(back, "0xabc"); // addresses are case-insensitive
  assert.equal(bw.actions[0].usd, 5_600_000_000_000_000_000n);
  assert.equal(bw.lastActionAt, 1000);
  assert.deepEqual(bw.memory, { frozen: true, validStreak: 2 });
  assert.equal(fs.existsSync(`${file}.tmp`), false); // temp file renamed away
});

test("a corrupt state file is NOT silently reset (would wipe caps)", () => {
  const file = tmpFile();
  fs.writeFileSync(file, "{not json");
  assert.throws(() => loadState(file));
});

test("recordAction keeps only ~2 days of history", () => {
  const s = emptyState();
  const w = walletState(s, "0x1");
  recordAction(w, { time: 0, usd: 1n, kind: "BENCH" });
  recordAction(w, { time: 3 * 86_400, usd: 2n, kind: "BENCH" });
  assert.equal(w.actions.length, 1);
});
