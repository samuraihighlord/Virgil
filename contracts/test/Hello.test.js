// Local tests for Hello.sol — run on Hardhat's in-memory chain (no HBAR, no network).
const { expect } = require("chai");
const { ethers } = require("hardhat");

describe("Hello", function () {
  // Deploy a fresh contract before each test.
  async function deploy() {
    const [owner] = await ethers.getSigners();
    const hello = await ethers.deployContract("Hello", ["Holding the Line"]);
    return { hello, owner };
  }

  it("stores the initial message and deployer", async function () {
    const { hello, owner } = await deploy();
    expect(await hello.message()).to.equal("Holding the Line");
    expect(await hello.deployer()).to.equal(owner.address);
  });

  it("updates the message and emits an event", async function () {
    const { hello } = await deploy();
    await expect(hello.setMessage("Clearance"))
      .to.emit(hello, "MessageChanged")
      .withArgs("Clearance");
    expect(await hello.message()).to.equal("Clearance");
  });
});
