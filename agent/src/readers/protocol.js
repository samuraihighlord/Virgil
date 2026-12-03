// Protocol price reader: Chainlink HBAR/USD through our OracleAdapter (testnet).
// This is the price the LendingPool trusts (SPEC §3). It also reports the DEMO flag,
// so drills are always labelled in the Match Report.

import { okResult, failResult } from "./result.js";

export const ADAPTER_ABI = [
  "function getPrice() view returns (uint256 price, uint256 updatedAt, bool demo)",
];

/**
 * @param adapter ethers Contract (ADAPTER_ABI) on testnet
 * @returns reader result; price already has 18 decimals (adapter converts)
 */
export async function readProtocol(adapter) {
  const [price, updatedAt, demo] = await adapter.getPrice();
  // A zero price is still a successful READ: it's data, and the judge turns it into FROZEN (§4.5).
  if (updatedAt === 0n && price === 0n) return failResult("protocol", "adapter returned no data", { demoMode: demo });
  return okResult("protocol", price, updatedAt, { demoMode: demo });
}
