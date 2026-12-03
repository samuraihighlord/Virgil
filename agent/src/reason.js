// LLM reason writer (SPEC §8, §11, §16): turns a decision's FACTS into one plain sentence.
//
// - Called AFTER the decision and any action. Its text goes only into the Match Report's
//   `reason`; no decision code ever reads it. The LLM never decides anything.
// - Fail closed to the template: any error, timeout, refusal, empty, multi-line, too long,
//   or a number that isn't in the facts → null, and the caller uses templateReason().
// - Sends only the decision facts (no keys, no private data).

import Anthropic from "@anthropic-ai/sdk";
import { LLM } from "./config.js";

const SYSTEM = [
  "You write the one-sentence 'reason' for Virgil's public decision log (the Match Report).",
  "Virgil is an agent that protects a crypto loan on Hedera. It checks the lending pool's price",
  "(Chainlink) against a market reference (SaucerSwap) and a coarse check (Supra) before acting.",
  "States: CALM = 'Holding the Line', REAL_DROP = 'Under Pressure', SUSPICIOUS = 'VAR Check',",
  "FROZEN = 'Red Card'. 'The Bench' = the borrower's own prepaid rescue HBAR, moved into collateral; 'Drop Deep' = selling",
  "some collateral to repay debt. The score is the loan's health factor (liquidation below 1.0).",
  "",
  "Rules:",
  "- Exactly one sentence, plain English, at most 200 characters, no line breaks, no markdown.",
  "- Use ONLY the facts given. Do not invent or change numbers; round at most to 2 decimals.",
  "- Say what Virgil saw and what it did (or why it did nothing). No advice, no predictions.",
  "- If demoMode is true, say it was a demo drill.",
  "- If approval is APPROVED, say the user approved it; if AUTO_EMERGENCY, say the Emergency override applied.",
  "- 'The Bench' is the borrower's own prepaid HBAR: say 'moved X HBAR from your Bench into collateral'.",
  "- Red Card / FROZEN means Virgil stops itself from acting; the loan is NOT frozen.",
  "Reply with the sentence only.",
].join("\n");

/** Create the client, or null if no API key (then every reason uses the template). */
export function createReasoner(env = process.env) {
  if (!env.ANTHROPIC_API_KEY) return null;
  return new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, timeout: LLM.timeoutMs, maxRetries: LLM.maxRetries });
}

/** The facts the LLM may use: exactly what the Match Report states, plus the action details. */
export function factsFor(message, report) {
  const a = report.action?.sent ? report.action : null;
  return {
    state: message.state,
    score: message.score,
    referenceScore: message.refScore,
    prices: message.prices,
    gapPct: message.gapPct,
    action: message.action,
    actionHbar: a ? Number(a.tinybars) / 1e8 : null,
    scoreAfter: a?.scoreAfter != null ? Number(a.scoreAfter / 10n ** 14n) / 1e4 : null,
    amountUsd: message.amountUsd,
    approval: message.approval,
    codes: message.codes,
    demoMode: message.demoMode,
  };
}

/** All numbers appearing anywhere in the facts. */
function factNumbers(facts) {
  const out = [];
  const walk = (v) => {
    if (typeof v === "number" && Number.isFinite(v)) out.push(v);
    else if (typeof v === "string") for (const m of v.match(/-?\d+(\.\d+)?/g) ?? []) out.push(Number(m));
    else if (v && typeof v === "object") Object.values(v).forEach(walk);
  };
  walk(facts);
  return out;
}

/**
 * Check the LLM's sentence. Every number in it must match a fact (within 1%, or a rounding of
 * it), except small counting words like "3 valid checks" (integers ≤ 10).
 * @returns cleaned sentence or null
 */
export function validateSentence(text, facts) {
  if (typeof text !== "string") return null;
  const s = text.trim();
  if (s.length < 15 || s.length > LLM.maxChars) return null;
  if (/[\r\n]/.test(s) || /[`*#]/.test(s)) return null;
  const known = factNumbers(facts);
  for (const m of s.replace(/,/g, "").match(/\d+(\.\d+)?/g) ?? []) {
    const n = Number(m);
    if (Number.isInteger(n) && n <= 10) continue;
    const ok = known.some((k) => k === n || (k !== 0 && Math.abs(Math.abs(k) - n) / Math.abs(k) <= 0.01));
    if (!ok) return null; // a number we never gave it → don't publish
  }
  return s;
}

/**
 * Ask the LLM for the sentence. Never throws.
 * @returns { text, by: "llm" } or { text: null, by: "template", error }
 */
export async function writeReason(client, message, report) {
  if (!client) return { text: null, by: "template", error: "no API key" };
  const facts = factsFor(message, report);
  try {
    const res = await client.messages.create({
      model: LLM.model,
      max_tokens: LLM.maxTokens,
      output_config: { effort: LLM.effort },
      system: SYSTEM,
      messages: [{ role: "user", content: `Facts (JSON):\n${JSON.stringify(facts)}` }],
    });
    if (res.stop_reason === "refusal") return { text: null, by: "template", error: "refusal" };
    const text = res.content.filter((b) => b.type === "text").map((b) => b.text).join(" ");
    const ok = validateSentence(text, facts);
    return ok ? { text: ok, by: "llm" } : { text: null, by: "template", error: "failed validation" };
  } catch (err) {
    return { text: null, by: "template", error: err?.message ?? String(err) };
  }
}
