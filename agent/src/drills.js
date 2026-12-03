// DEMO drills (SPEC §3): switch the OracleAdapter fault mode. Owner only = the operator key
// that deployed the adapter. Every switch emits ModeChanged on-chain and sets demoMode, so drills
// are always labelled in the Match Report.

import { ethers } from "ethers";

export const MODES = Object.freeze({ NORMAL: 0, WRONG_PRICE: 1, ZERO: 2, STALE: 3 });
const ADAPTER_ABI = ["function setMode(uint8 newMode, int256 newParam)", "function mode() view returns (uint8)", "function param() view returns (int256)"];

const adapterFor = (rpcUrl, key, address) => {
  const provider = new ethers.JsonRpcProvider(rpcUrl, 296, { staticNetwork: true, batchMaxCount: 1 });
  return new ethers.Contract(address, ADAPTER_ABI, key ? new ethers.Wallet(key, provider) : provider);
};

/** @returns { txHash } — throws on failure (the dashboard shows the error). */
export async function setDrill(rpcUrl, operatorKey, adapterAddress, modeName, param = 0) {
  if (!(modeName in MODES)) throw new Error(`mode must be one of ${Object.keys(MODES).join(", ")}`);
  const adapter = adapterFor(rpcUrl, operatorKey, adapterAddress);
  const tx = await adapter.setMode(MODES[modeName], BigInt(param)); // contract validates param
  await tx.wait();
  return { txHash: tx.hash };
}

/** Current drill mode (read-only). */
export async function getDrill(rpcUrl, adapterAddress) {
  const adapter = adapterFor(rpcUrl, null, adapterAddress);
  const [mode, param] = await Promise.all([adapter.mode(), adapter.param()]);
  return { mode: Object.keys(MODES)[Number(mode)], param: Number(param) };
}
