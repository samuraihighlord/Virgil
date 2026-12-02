// Deploys Hello.sol to Hedera testnet to prove the toolchain works.
// Run from /contracts:  npm run deploy:hello
// Costs a small amount of HBAR from the operator account.
const { ethers, network } = require("hardhat");

async function main() {
  // Safety: this script is only for Hedera testnet (SPEC §1).
  if (network.name !== "hederaTestnet") {
    throw new Error(`Refusing to deploy to "${network.name}". Use --network hederaTestnet.`);
  }

  const [deployer] = await ethers.getSigners();
  if (!deployer) throw new Error("No signer: is HEDERA_OPERATOR_KEY set in .env?");

  const balance = await ethers.provider.getBalance(deployer.address);
  // Hedera's relay reports HBAR balance with 18 decimals (like ETH), so formatEther works.
  console.log(`Deployer: ${deployer.address}  balance: ${ethers.formatEther(balance)} HBAR`);

  const hello = await ethers.deployContract("Hello", ["Holding the Line"]);
  await hello.waitForDeployment(); // wait for the receipt — never assume success (SPEC §10)

  const address = await hello.getAddress();
  console.log(`Hello deployed at: ${address}`);
  console.log(`Read back message: "${await hello.message()}"`);
  console.log(`HashScan: https://hashscan.io/testnet/contract/${address}`);
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
