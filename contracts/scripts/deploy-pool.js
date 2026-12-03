// Deploys MockUSDC, MockSwap and LendingPool to Hedera testnet and funds them (SPEC §2).
// Needs ORACLE_ADAPTER_ADDRESS in .env (the Chainlink adapter).
// Run from /contracts:  npm run deploy:pool
// Then copy the three printed addresses into .env.
const { ethers, network } = require("hardhat");
const { requireEnv, requireTestnet } = require("./lib/env");

const SWAP_FEE_BPS = 30;                         // 0.30% mock swap fee (SPEC §2)
const FUND_USDC = ethers.parseUnits("1000", 6);  // test USDC for the pool and the swap (≥ 20 needed, §12)

async function main() {
  requireTestnet(network);
  const adapterAddress = requireEnv("ORACLE_ADAPTER_ADDRESS");
  const [deployer] = await ethers.getSigners();
  console.log(`Deployer: ${deployer.address}\nAdapter:  ${adapterAddress}\n`);

  // 1. Test USDC (plain ERC-20, 6 decimals)
  const usdc = await ethers.deployContract("MockUSDC");
  await usdc.waitForDeployment();
  const usdcAddress = await usdc.getAddress();
  console.log(`MockUSDC:    ${usdcAddress}`);

  // 2. Labelled mock swap, priced by the adapter
  const swap = await ethers.deployContract("MockSwap", [usdcAddress, adapterAddress, SWAP_FEE_BPS]);
  await swap.waitForDeployment();
  const swapAddress = await swap.getAddress();
  console.log(`MockSwap:    ${swapAddress}`);

  // 3. The pool
  const pool = await ethers.deployContract("LendingPool", [usdcAddress, adapterAddress, swapAddress]);
  await pool.waitForDeployment();
  const poolAddress = await pool.getAddress();
  console.log(`LendingPool: ${poolAddress}`);

  // 4. Fund pool (borrowable USDC) and swap (USDC to pay for HBAR). Wait for each receipt.
  await (await usdc.mint(poolAddress, FUND_USDC)).wait();
  await (await usdc.mint(swapAddress, FUND_USDC)).wait();
  console.log(`\nFunded pool and swap with ${ethers.formatUnits(FUND_USDC, 6)} mUSDC each.`);

  console.log(`\nAdd to .env:`);
  console.log(`LENDING_POOL_ADDRESS=${poolAddress}`);
  console.log(`MOCK_USDC_ADDRESS=${usdcAddress}`);
  console.log(`MOCK_SWAP_ADDRESS=${swapAddress}`);
  console.log(`\nThen run:  npm run pool:smoke`);
}

main().catch((err) => {
  console.error(err.shortMessage ?? err.message);
  process.exitCode = 1;
});
