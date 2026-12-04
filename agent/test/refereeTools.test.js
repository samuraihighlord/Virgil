import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRefereeTools } from "../src/refereeTools.js";
import { SPEC } from "../src/config.js";

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64");
const config = { spec: SPEC, mirrorUrl: "https://m", publicFeedTopicId: "0.0.9", poolAddress: "0xpool" };
const mirror = (msgs) => async () => ({ ok: true, json: async () => ({ messages: msgs.map((m, i) => ({ sequence_number: i + 1, consensus_timestamp: "1.0", message: b64(m) })) }) });

test("the MCP server can't reach anything that sends a transaction", () => {
  for (const f of ["src/refereeTools.js", "scripts/mcp.js"]) {
    const src = fs.readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
    assert.doesNotMatch(src, /actions\.js|drills\.js|demoChain|loadKeys|writeDecision|game\.js/, f);
  }
});

test("track record counts only VERDICT messages; empty feed says so", async () => {
  const tools = createRefereeTools({ config, readers: {}, fetchFn: mirror([
    { type: "VERDICT", verdict: "CORRECT" }, { type: "ALERT", state: "FAULT_SUSPECTED" },
    { type: "VERDICT", verdict: "FALSE_ALARM" }, { type: "VERDICT", verdict: "UNRESOLVED" }]) });
  const t = await tools.trackRecord();
  assert.deepEqual([t.correct, t.falseAlarm, t.unresolved, t.n], [1, 1, 1, 2]);
  const empty = createRefereeTools({ config, readers: {}, fetchFn: mirror([]) });
  assert.match((await empty.refereeFeed(500)).note, /No oracle faults/);
});

test("loan_status rejects a malformed wallet before any read", async () => {
  const tools = createRefereeTools({ config, readers: {} });
  await assert.rejects(tools.loanStatus("not-a-wallet"), /EVM address/);
});
