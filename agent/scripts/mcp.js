// "Ask the referee" — Virgil as an MCP server for other AI agents (BUILD-SPEC §19.3).
// Read-only: four tools, no keys used, nothing on-chain is ever sent.
//   npm run mcp            (stdio; add to an MCP client, see README "Ask the referee")
// stdout is the MCP channel: never console.log here (log to stderr).

import fs from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { loadConfig } from "../src/config.js";
import { createReaders } from "../src/readers/index.js";
import { DEFAULT_STATE_PATH } from "../src/state.js";
import { createRefereeTools } from "../src/refereeTools.js";

const config = loadConfig();      // addresses + RPC URLs only (no private keys are loaded)
const readers = createReaders(config);
const readState = () => { try { return JSON.parse(fs.readFileSync(DEFAULT_STATE_PATH, "utf8")); } catch { return null; } };
const tools = createRefereeTools({ config, readers, readState });

const server = new McpServer({ name: "virgil-referee", version: "1.0.0" }, {
  instructions: "Virgil is a referee for crypto-loan prices on Hedera. Ask before you act on an HBAR/USD price " +
    "or a loan: price_check says whether Chainlink agrees with the live market; loan_status judges a loan; " +
    "referee_feed and track_record show Virgil's public oracle-fault calls and how accurate they were. Read-only.",
});

const reply = async (fn) => {
  try {
    const data = await fn();
    return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }], structuredContent: data };
  } catch (err) {
    return { isError: true, content: [{ type: "text", text: `Virgil couldn't answer: ${err.message}` }] };
  }
};

server.registerTool("price_check", {
  title: "Is the HBAR/USD price trustworthy?",
  description: "Compares the Chainlink HBAR/USD price (what lending protocols trust) with the live SaucerSwap market and Supra. " +
    "Returns the three prices, the gap, a verdict (AGREE / FAULT_SUSPECTED / FAULT_CONFIRMED / UNVERIFIABLE) and what it means.",
  inputSchema: {},
  annotations: { readOnlyHint: true, openWorldHint: true },
}, () => reply(() => tools.priceCheck()));

server.registerTool("loan_status", {
  title: "Is this loan safe?",
  description: "Judges a loan in Virgil's Hedera testnet lending pool with Virgil's own rules: state (CALM / REAL_DROP / SUSPICIOUS / FROZEN), " +
    "health at the pool price and at the market price, collateral, debt and Bench.",
  inputSchema: { wallet: z.string().describe("Borrower's EVM address (0x…)") },
  annotations: { readOnlyHint: true, openWorldHint: true },
}, ({ wallet }) => reply(() => tools.loanStatus(wallet)));

server.registerTool("referee_feed", {
  title: "Recent oracle-fault calls",
  description: "Virgil's latest public alerts and verdicts from its Hedera referee topic (no wallet data). Empty means no faults were seen.",
  inputSchema: { limit: z.number().int().min(1).max(50).optional().describe("How many messages (1–50, default 10)") },
  annotations: { readOnlyHint: true, openWorldHint: true },
}, ({ limit }) => reply(() => tools.refereeFeed(limit)));

server.registerTool("track_record", {
  title: "How accurate is Virgil?",
  description: "Call accuracy of Virgil's public oracle-fault alerts, each checked 10 minutes later: CORRECT / FALSE_ALARM / UNRESOLVED. Drills never count.",
  inputSchema: {},
  annotations: { readOnlyHint: true, openWorldHint: true },
}, () => reply(() => tools.trackRecord()));

await server.connect(new StdioServerTransport());
console.error("Virgil referee MCP server ready (stdio, read-only).");
