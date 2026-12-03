// Mirror node confirmation (SPEC §10: "Transaction → receipt SUCCESS + mirror node").
// Polls the public mirror node until it reports the EVM transaction's result.
// Endpoint: GET /api/v1/contracts/results/{transactionHash} → { result: "SUCCESS", ... }
// (Hedera mirror node REST API; verified on first testnet use.)

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * @returns { confirmed: true, result } | { confirmed: false, reason }
 *          Never throws. Not found within the timeout → UNCONFIRMED (SPEC §16: no new action
 *          for this wallet until confirmed).
 */
export async function confirmOnMirror(mirrorUrl, txHash, timeoutMs = 30_000, pollMs = 2_000) {
  const deadline = Date.now() + timeoutMs;
  let last = "not found yet";
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${mirrorUrl}/api/v1/contracts/results/${txHash}`);
      if (res.ok) {
        const body = await res.json();
        if (body.result === "SUCCESS") return { confirmed: true, result: body.result };
        return { confirmed: false, reason: `mirror result ${body.result}` };
      }
      last = `HTTP ${res.status}`;
    } catch (err) {
      last = err.message;
    }
    await sleep(pollMs);
  }
  return { confirmed: false, reason: `UNCONFIRMED after ${timeoutMs / 1000}s (${last})` };
}
