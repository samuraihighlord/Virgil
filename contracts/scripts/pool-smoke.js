// Testnet round trip on the LendingPool with a tiny loan, using the operator account:
// deposit 5 HBAR → borrow 0.05 mUSDC → read score → repay → withdraw.
// Proves the Hedera tinybar/weibar conversion and the whole path work.
// Run from /contracts:  npm run pool:smoke     (costs a few cents of HBAR in fees)
const { ethers, network } = require("hardhat");
const { requireEnv, requireTestnet } = require("./lib/env");

const DEPOSIT_HBAR = "5";
const BORROW_USDC = ethers.parseUnits("0.05", 6);
const TINYBARS_PER_HBAR = 10n ** 8n;

async function main() {
  requireTestnet(network);
  const [me] = await ethers.getSigners();
  const pool = await ethers.getContractAt("LendingPool", requireEnv("LENDING_POOL_ADDRESS"));
  const usdc = await ethers.getContractAt("MockUSDC", requireEnv("MOCK_USDC_ADDRESS"));

  const show = async (label) => {
    const d = await pool.getAccountData(me.address);
    const hf = d.healthFactor === ethers.MaxUint256 ? "max (no debt)" : ethers.formatUnits(d.healthFactor, 18);
    console.log(`${label.padEnd(10)} collateral ${ethers.formatUnits(d.collateralTinybars, 8)} HBAR` +
      ` ($${ethers.formatUnits(d.collateralUsd, 18)})  debt ${ethers.formatUnits(d.debtUsdc, 6)} mUSDC` +
      `  score ${hf}  price $${ethers.formatUnits(d.price, 18)}  demo ${d.demoMode}`);
    return d;
  };

  const start = await show("start");

  // Deposit: ethers sends WEIBARS (18 decimals); the contract receives TINYBARS (8 decimals).
  await (await pool.deposit({ value: ethers.parseEther(DEPOSIT_HBAR) })).wait();
  const afterDeposit = await show("deposit");
  const added = afterDeposit.collateralTinybars - start.collateralTinybars;
  const expected = BigInt(DEPOSIT_HBAR) * TINYBARS_PER_HBAR;
  if (added !== expected) throw new Error(`Unit check FAILED: expected +${expected} tinybars, got +${added}`);
  console.log(`✔ unit check: ${DEPOSIT_HBAR} HBAR sent → ${added} tinybars recorded`);

  await (await pool.borrow(BORROW_USDC)).wait();
  await show("borrow");

  await (await usdc.approve(await pool.getAddress(), BORROW_USDC)).wait();
  await (await pool.repay(BORROW_USDC)).wait();
  await show("repay");

  await (await pool.withdraw(expected)).wait(); // contract amount is in tinybars
  await show("withdraw");
  console.log("✔ round trip complete");
}

main().catch((err) => {
  console.error(err.shortMessage ?? err.message);
  process.exitCode = 1;
});
