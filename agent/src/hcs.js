// Hedera Consensus Service (HCS) access for the Match Report (SPEC §11).
// HCS is native Hedera (not EVM), so it uses the official @hashgraph/sdk.
// The AGENT account signs: it is the topic's submit key, so only Virgil can post (SPEC §17.1).

import { Client, AccountId, PrivateKey, TopicCreateTransaction, TopicMessageSubmitTransaction } from "@hashgraph/sdk";

/** HCS limit: 1024 bytes per message chunk (SPEC §11). We never send more than one chunk. */
export const HCS_MAX_BYTES = 1024;

/** Client that signs as the agent account (pays HCS fees from the agent's HBAR). */
export function createHcsClient(keys) {
  const key = PrivateKey.fromStringECDSA(keys.agent.replace(/^0x/, ""));
  const client = Client.forTestnet().setOperator(AccountId.fromString(keys.agentAccountId), key);
  return { client, publicKey: key.publicKey };
}

/** Create a topic whose submit key is the agent's key. Returns "0.0.x". */
export async function createTopic(hcs, memo) {
  const tx = await new TopicCreateTransaction()
    .setTopicMemo(memo)
    .setSubmitKey(hcs.publicKey) // only Virgil can post
    .execute(hcs.client);
  const receipt = await tx.getReceipt(hcs.client);
  return receipt.topicId.toString();
}

/**
 * Submit one message. Never throws.
 * @returns { ok: true, sequenceNumber, transactionId } | { ok: false, error }
 */
export async function submitMessage(hcs, topicId, text) {
  try {
    const bytes = Buffer.byteLength(text, "utf8");
    if (bytes > HCS_MAX_BYTES) return { ok: false, error: `message is ${bytes} bytes (> ${HCS_MAX_BYTES})` };
    const tx = await new TopicMessageSubmitTransaction().setTopicId(topicId).setMessage(text).execute(hcs.client);
    const receipt = await tx.getReceipt(hcs.client);
    return { ok: true, sequenceNumber: Number(receipt.topicSequenceNumber), transactionId: tx.transactionId.toString() };
  } catch (err) {
    return { ok: false, error: err.message ?? String(err) };
  }
}

/**
 * SPEC §10 "Match Report saved: HCS sequence number + mirror node".
 * GET /api/v1/topics/{topicId}/messages/{sequenceNumber}. Never throws.
 */
export async function confirmTopicMessage(mirrorUrl, topicId, sequenceNumber, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${mirrorUrl}/api/v1/topics/${topicId}/messages/${sequenceNumber}`);
      if (res.ok) return { confirmed: true };
    } catch { /* retry */ }
    await new Promise((r) => setTimeout(r, 2_000));
  }
  return { confirmed: false };
}
