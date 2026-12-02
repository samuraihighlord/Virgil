// Local tests for OracleAdapter.sol using Pyth's official MockPyth (no network, no HBAR).
// Covers every mode in SPEC §3 and the demo numbers in SPEC §12.
const { expect } = require("chai");
const { ethers } = require("hardhat");
const { time } = require("@nomicfoundation/hardhat-network-helpers");

// Mode enum order must match the contract.
const Mode = { NORMAL: 0, WRONG_PRICE: 1, ZERO: 2, STALE: 3 };
const FEED_ID = "0x3728e591097635310e6341af53db8b7ee42da9b3a8d918f9463ce9cca886dfbd"; // HBAR/USD
const EXPO = -8;

// $0.05 with Pyth's 8 decimals = 5_000_000; with 18 decimals = 0.05e18.
const PYTH_PRICE = 5_000_000n;
const PRICE_18 = ethers.parseUnits("0.05", 18);

describe("OracleAdapter", function () {
  // Deploy MockPyth + adapter, then push one price into MockPyth.
  async function deploy(pythPrice = PYTH_PRICE) {
    const [owner, stranger] = await ethers.getSigners();
    // MockPyth(validTimePeriod seconds, fee per update in wei)
    const pyth = await ethers.deployContract("MockPyth", [60, 1]);
    const adapter = await ethers.deployContract("OracleAdapter", [await pyth.getAddress(), FEED_ID]);

    const publishTime = await time.latest();
    await pushPrice(pyth, pythPrice, publishTime);
    return { pyth, adapter, owner, stranger, publishTime };
  }

  // Simulates Virgil posting a Pyth update (SPEC §3 pull model).
  async function pushPrice(pyth, price, publishTime) {
    const data = await pyth.createPriceFeedUpdateData(
      FEED_ID, price, 1000, EXPO, price, 1000, publishTime, publishTime - 1
    );
    const fee = await pyth.getUpdateFee([data]);
    await pyth.updatePriceFeeds([data], { value: fee });
  }

  describe("NORMAL mode", function () {
    it("passes the real price through, converted to 18 decimals", async function () {
      const { adapter, publishTime } = await deploy();
      const [price, updatedAt, demo] = await adapter.getPrice();
      expect(price).to.equal(PRICE_18);
      expect(updatedAt).to.equal(publishTime);
      expect(demo).to.equal(false);
      expect(await adapter.isDemoMode()).to.equal(false);
    });

    it("reports a zero/negative Pyth price as 0 instead of reverting", async function () {
      const { adapter } = await deploy(-5n);
      const [price] = await adapter.getPrice();
      expect(price).to.equal(0n);
    });
  });

  describe("DEMO fault modes", function () {
    it("WRONG_PRICE −5% gives exactly 95% of the real price (scenarios B, F)", async function () {
      const { adapter } = await deploy();
      await adapter.setMode(Mode.WRONG_PRICE, -500);
      const [price, , demo] = await adapter.getPrice();
      expect(price).to.equal((PRICE_18 * 9500n) / 10000n); // $0.0475
      expect(demo).to.equal(true);
    });

    it("ZERO reports price 0 with a normal timestamp (scenario C)", async function () {
      const { adapter, publishTime } = await deploy();
      await adapter.setMode(Mode.ZERO, 0);
      const [price, updatedAt, demo] = await adapter.getPrice();
      expect(price).to.equal(0n);
      expect(updatedAt).to.equal(publishTime);
      expect(demo).to.equal(true);
    });

    it("STALE keeps the price but ages the timestamp (scenario C)", async function () {
      const { adapter, publishTime } = await deploy();
      await adapter.setMode(Mode.STALE, 3600);
      const [price, updatedAt] = await adapter.getPrice();
      expect(price).to.equal(PRICE_18);
      expect(updatedAt).to.equal(BigInt(publishTime) - 3600n);
    });

    it("STALE larger than the timestamp floors at 0 (no underflow)", async function () {
      const { adapter } = await deploy();
      await adapter.setMode(Mode.STALE, ethers.MaxInt256);
      const [, updatedAt] = await adapter.getPrice();
      expect(updatedAt).to.equal(0n);
    });

    it("back to NORMAL restores the real price and clears demo flag", async function () {
      const { adapter } = await deploy();
      await adapter.setMode(Mode.ZERO, 0);
      await adapter.setMode(Mode.NORMAL, 0);
      const [price, , demo] = await adapter.getPrice();
      expect(price).to.equal(PRICE_18);
      expect(demo).to.equal(false);
    });

    it("emits ModeChanged on every switch (public drill record)", async function () {
      const { adapter, owner } = await deploy();
      await expect(adapter.setMode(Mode.WRONG_PRICE, -500))
        .to.emit(adapter, "ModeChanged")
        .withArgs(Mode.WRONG_PRICE, -500, owner.address);
    });
  });

  describe("Access control and input checks", function () {
    it("only the owner can switch modes", async function () {
      const { adapter, stranger } = await deploy();
      await expect(adapter.connect(stranger).setMode(Mode.ZERO, 0))
        .to.be.revertedWithCustomError(adapter, "NotOwner");
    });

    it("rejects bad params", async function () {
      const { adapter } = await deploy();
      const bad = [
        [Mode.WRONG_PRICE, 0],      // no shift
        [Mode.WRONG_PRICE, 9001],   // > +90%
        [Mode.WRONG_PRICE, -9001],  // < −90%
        [Mode.STALE, 0],            // no ageing
        [Mode.STALE, -1],           // negative
        [Mode.NORMAL, 5],           // NORMAL takes no param
        [Mode.ZERO, 5],             // ZERO takes no param
      ];
      for (const [m, p] of bad) {
        await expect(adapter.setMode(m, p)).to.be.revertedWithCustomError(adapter, "InvalidParam");
      }
    });

    it("rejects a zero Pyth address at deploy", async function () {
      await expect(ethers.deployContract("OracleAdapter", [ethers.ZeroAddress, FEED_ID]))
        .to.be.revertedWithCustomError(await ethers.getContractFactory("OracleAdapter"), "ZeroAddress");
    });
  });
});
