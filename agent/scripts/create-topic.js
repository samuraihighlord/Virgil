// Creates an HCS topic for Virgil on testnet, with the AGENT key as submit key
// (only Virgil can post; anyone can read). Run once per topic.
//   npm run topic:create                      → Match Report topic (SPEC §11)
//   npm run topic:create -- --name referee    → public referee feed (SPEC §17.1)
// Costs a small HBAR fee from the agent account.

import { loadConfig, loadKeys } from "../src/config.js";
import { createHcsClient, createTopic } from "../src/hcs.js";

const i = process.argv.indexOf("--name");
const name = i > -1 ? process.argv[i + 1] : "match-report";
const MEMOS = {
  "match-report": "Virgil Match Report v4: every decision of the Virgil loan defender (SPEC §11)",
  referee: "Virgil referee feed v1: public oracle fault alerts for HBAR/USD (SPEC §17.1)",
};
if (!MEMOS[name]) throw new Error(`--name must be one of: ${Object.keys(MEMOS).join(", ")}`);

loadConfig(); // validates .env before spending anything
const hcs = createHcsClient(loadKeys());
try {
  const topicId = await createTopic(hcs, MEMOS[name]);
  console.log(`Created ${name} topic: ${topicId}`);
  console.log(`HashScan: https://hashscan.io/testnet/topic/${topicId}`);
  console.log(`\nAdd to .env:  ${name === "referee" ? "PUBLIC_FEED_TOPIC_ID" : "HCS_TOPIC_ID"}=${topicId}`);
} finally {
  hcs.client.close();
}
