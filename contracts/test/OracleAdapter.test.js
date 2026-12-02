// Local tests for OracleAdapter.sol using MockAggregator (no network, no HBAR).
// Covers every mode in SPEC §3 and the demo numbers in SPEC §12.
const { expect } = require("chai");
const { ethers } = require("hardhat");

// Mode enum order must match the contract.
const Mode = { NORMAL: 0, WRONG_PRICE: 1, ZERO: 2, STALE: 3 };

// $0.05 with Chainlink's 8 decimals = 5_000_000; with 18 decimals = 0.05e18.
const FEED_DECIMALS = 8;
const ANSWER = 5_000_000n;
const PRICE_18 = ethers.parseUnits("0.05", 18);
const UPDATED_AT = 1_796_250_000n; // fixed unix seconds for repeatable tests

describe("OracleAdapter", function () {
  // Deploy a mock Chainlink feed + the adapter pointing at it.
  async function deploy(answer = ANSWER, decimals = FEED_DECIMALS) {
    const [owner, stranger] = await ethers.getSigners();
    const feed = await ethers.deployContract("MockAggregator", [decimals, answer, UPDATED_AT]);
    const adapter = await ethers.deployContract("OracleAdapter", [await feed.getAddress()]);
    return { feed, adapter, owner, stranger };
  }

  describe("NORMAL mode", function () {
    it("passes the real price through, converted to 18 decimals", async function () {
      const { adapter } = await deploy();
      const [price, updatedAt, demo] = await adapter.getPrice();
      expect(price).to.equal(PRICE_18);
      expect(updatedAt).to.equal(UPDATED_AT);
      expect(demo).to.equal(false);
      expect(await adapter.isDemoMode()).to.equal(false);
      expect(await adapter.feedDecimals()).to.equal(FEED_DECIMALS);
    });

    it("follows new Chainlink rounds", async function () {
      const { feed, adapter } = await deploy();
      await feed.setRound(4_800_000n, UPDATED_AT + 600n); // $0.048, 10 min later
      const [price, updatedAt] = await adapter.getPrice();
      expect(price).to.equal(ethers.parseUnits("0.048", 18));
      expect(updatedAt).to.equal(UPDATED_AT + 600n);
    });

    it("reports a zero/negative Chainlink answer as 0 instead of reverting", async function () {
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
      const { adapter } = await deploy();
      await adapter.setMode(Mode.ZERO, 0);
      const [price, updatedAt, demo] = await adapter.getPrice();
      expect(price).to.equal(0n);
      expect(updatedAt).to.equal(UPDATED_AT);
      expect(demo).to.equal(true);
    });

    it("STALE keeps the price but ages the timestamp (scenario C)", async function () {
      const { adapter } = await deploy();
      await adapter.setMode(Mode.STALE, 7200);
      const [price, updatedAt] = await adapter.getPrice();
      expect(price).to.equal(PRICE_18);
      expect(updatedAt).to.equal(UPDATED_AT - 7200n);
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

    it("rejects a zero feed address at deploy", async function () {
      const factory = await ethers.getContractFactory("OracleAdapter");
      await expect(factory.deploy(ethers.ZeroAddress)).to.be.revertedWithCustomError(factory, "ZeroAddress");
    });

    it("rejects a feed with more than 18 decimals", async function () {
      const feed = await ethers.deployContract("MockAggregator", [19, ANSWER, UPDATED_AT]);
      const factory = await ethers.getContractFactory("OracleAdapter");
      await expect(factory.deploy(await feed.getAddress()))
        .to.be.revertedWithCustomError(factory, "UnsupportedDecimals");
    });
  });
});
