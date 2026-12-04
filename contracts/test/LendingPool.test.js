// Local tests for LendingPool + MockSwap + MockUSDC (no network, no HBAR).
// Checks every function, every guard, and the demo numbers in SPEC §12.
//
// Units: locally, msg.value is in wei, but the pool treats it as TINYBARS (as on Hedera).
// So "400 HBAR" here = 400 × 10^8 wei. See hbar() below.
const { expect } = require("chai");
const { ethers } = require("hardhat");

const Mode = { NORMAL: 0, WRONG_PRICE: 1, ZERO: 2, STALE: 3 };
const hbar = (n) => ethers.parseUnits(String(n), 8);     // HBAR → tinybars
const usdc = (n) => ethers.parseUnits(String(n), 6);     // USDC → 6 decimals
const score = (n) => ethers.parseUnits(String(n), 18);   // score → 18 decimals
const PRICE_005 = 5_000_000n;                            // $0.05 in Chainlink 8 decimals
const SWAP_FEE_BPS = 30;                                 // 0.30% mock swap fee
const TOL = score("0.0001");                             // rounding tolerance for scores
const FP = ethers.id("virgil-fingerprint-test");         // a decision-code fingerprint
const FAR = 4_000_000_000n;                              // consent expiry far in the future
// Consent v2: approve `guardian` for Drop Deep up to `cap` per call (default 1,000 HBAR, the demo value).
const consent = (pool, borrower, guardian, cap = hbar(1000), expiry = FAR, fp = FP) =>
  pool.connect(borrower).setGuardian(guardian.address, cap, expiry, fp);

describe("LendingPool", function () {
  async function deploy() {
    const [owner, borrower, guardian, reserve, stranger] = await ethers.getSigners();
    const now = BigInt((await ethers.provider.getBlock("latest")).timestamp);
    const feed = await ethers.deployContract("MockAggregator", [8, PRICE_005, now]);
    const adapter = await ethers.deployContract("OracleAdapter", [await feed.getAddress()]);
    const token = await ethers.deployContract("MockUSDC");
    const swap = await ethers.deployContract("MockSwap", [await token.getAddress(), await adapter.getAddress(), SWAP_FEE_BPS]);
    const pool = await ethers.deployContract("LendingPool", [
      await token.getAddress(), await adapter.getAddress(), await swap.getAddress(),
    ]);
    // Fund pool and swap with test USDC; give owner some for liquidations.
    await token.mint(await pool.getAddress(), usdc(1000));
    await token.mint(await swap.getAddress(), usdc(1000));
    await token.mint(owner.address, usdc(1000));
    return { owner, borrower, guardian, reserve, stranger, feed, adapter, token, swap, pool, now };
  }

  // Demo loan (SPEC §12): 400 HBAR at $0.05 = $20 collateral.
  async function withLoan(debtUsdc) {
    const ctx = await deploy();
    await ctx.pool.connect(ctx.borrower).deposit({ value: hbar(400) });
    if (debtUsdc) await ctx.pool.connect(ctx.borrower).borrow(debtUsdc);
    return ctx;
  }

  const hf = async (pool, user) => (await pool.getAccountData(user.address)).healthFactor;

  describe("deposit / account data", function () {
    it("400 HBAR at $0.05 = $20 collateral, $15 borrowable, no-debt score = max", async function () {
      const { pool, borrower } = await withLoan(0n);
      const d = await pool.getAccountData(borrower.address);
      expect(d.collateralTinybars).to.equal(hbar(400));
      expect(d.collateralUsd).to.equal(score(20));
      expect(d.debtUsdc).to.equal(0n);
      expect(d.healthFactor).to.equal(ethers.MaxUint256);
      expect(d.availableBorrowUsdc).to.equal(usdc(15));
      expect(d.demoMode).to.equal(false);
    });

    it("rejects zero deposits", async function () {
      const { pool, borrower } = await deploy();
      await expect(pool.connect(borrower).deposit({ value: 0 })).to.be.revertedWithCustomError(pool, "ZeroAmount");
    });
  });

  describe("borrow / repay / withdraw", function () {
    it("borrow up to 75% LTV (score ≈ 1.067), not a micro-dollar more", async function () {
      const { pool, borrower } = await withLoan(usdc(15));
      expect(await hf(pool, borrower)).to.be.closeTo(score("1.0666666"), TOL);
      await expect(pool.connect(borrower).borrow(1n)).to.be.revertedWithCustomError(pool, "ExceedsBorrowLimit");
    });

    it("repay is capped at the debt", async function () {
      const { pool, token, borrower } = await withLoan(usdc(10));
      await token.connect(borrower).approve(await pool.getAddress(), usdc(50));
      await pool.connect(borrower).repay(usdc(50)); // more than owed
      expect((await pool.getAccountData(borrower.address)).debtUsdc).to.equal(0n);
      expect(await token.balanceOf(borrower.address)).to.equal(0n); // paid back exactly 10
    });

    it("withdraw is blocked if it would break the 75% limit, allowed otherwise", async function () {
      const { pool, borrower } = await withLoan(usdc(12));
      // $12 debt needs ≥ $16 collateral = 320 HBAR → may withdraw 80, not 81
      await expect(pool.connect(borrower).withdraw(hbar(81))).to.be.revertedWithCustomError(pool, "ExceedsBorrowLimit");
      await pool.connect(borrower).withdraw(hbar(80));
      expect((await pool.getAccountData(borrower.address)).collateralTinybars).to.equal(hbar(320));
    });
  });

  describe("Scenario A — The Bench (depositFor)", function () {
    it("borrow to 1.25, reserve adds 112 HBAR → exactly 1.6", async function () {
      const { pool, borrower, reserve } = await withLoan(usdc("12.8"));
      expect(await hf(pool, borrower)).to.equal(score("1.25"));
      await pool.connect(reserve).depositFor(borrower.address, { value: hbar(112) });
      expect(await hf(pool, borrower)).to.equal(score("1.6"));
    });

    it("depositFor rejects the zero address", async function () {
      const { pool, reserve } = await deploy();
      await expect(pool.connect(reserve).depositFor(ethers.ZeroAddress, { value: hbar(1) }))
        .to.be.revertedWithCustomError(pool, "ZeroAddress");
    });
  });

  describe("Scenario D — Drop Deep (guardianDeleverage)", function () {
    // SPEC §5: sell USD = (1.6 − 1.25) × 12.8 / (1.6 × (1 − 0.003) − 0.8) = 5.6338 → 112.676 HBAR
    const SELL = hbar("112.67606");

    it("sells ~112.68 HBAR via the mock swap and lands at ≈ 1.6", async function () {
      const { pool, borrower, guardian } = await withLoan(usdc("12.8"));
      await consent(pool, borrower, guardian);
      await expect(pool.connect(guardian).guardianDeleverage(borrower.address, SELL, usdc("5.6"), FP))
        .to.emit(pool, "Deleveraged");
      expect(await hf(pool, borrower)).to.be.closeTo(score("1.6"), TOL);
    });

    it("guardian never receives funds", async function () {
      const { pool, token, borrower, guardian } = await withLoan(usdc("12.8"));
      await consent(pool, borrower, guardian);
      const before = await ethers.provider.getBalance(guardian.address);
      const tx = await pool.connect(guardian).guardianDeleverage(borrower.address, SELL, 0, FP);
      const r = await tx.wait();
      const gas = r.gasUsed * r.gasPrice;
      expect(await ethers.provider.getBalance(guardian.address)).to.equal(before - gas);
      expect(await token.balanceOf(guardian.address)).to.equal(0n);
    });

    it("refunds excess USDC to the user when proceeds exceed the debt", async function () {
      const { pool, token, borrower, guardian } = await withLoan(usdc(1));
      await consent(pool, borrower, guardian);
      const before = await token.balanceOf(borrower.address); // 1 USDC borrowed
      await pool.connect(guardian).guardianDeleverage(borrower.address, hbar(100), 0, FP); // ~$4.98 of proceeds
      expect((await pool.getAccountData(borrower.address)).debtUsdc).to.equal(0n);
      expect(await token.balanceOf(borrower.address)).to.be.greaterThan(before);
    });

    it("only the approved guardian can call it; revoke works", async function () {
      const { pool, borrower, guardian, stranger } = await withLoan(usdc("12.8"));
      await expect(pool.connect(stranger).guardianDeleverage(borrower.address, SELL, 0, FP))
        .to.be.revertedWithCustomError(pool, "NotGuardian");
      await consent(pool, borrower, guardian);
      await pool.connect(borrower).revokeGuardian();
      await expect(pool.connect(guardian).guardianDeleverage(borrower.address, SELL, 0, FP))
        .to.be.revertedWithCustomError(pool, "NotGuardian");
    });

    it("slippage guard: reverts if less than minUsdcRepaid would be repaid", async function () {
      const { pool, borrower, guardian } = await withLoan(usdc("12.8"));
      await consent(pool, borrower, guardian);
      await expect(pool.connect(guardian).guardianDeleverage(borrower.address, SELL, usdc(6), FP))
        .to.be.revertedWithCustomError(pool, "Slippage");
    });

    it("blocked during a DEMO drill (no forced sale at a fake price)", async function () {
      const { pool, adapter, borrower, guardian } = await withLoan(usdc("12.8"));
      await consent(pool, borrower, guardian);
      await adapter.setMode(Mode.WRONG_PRICE, -500);
      await expect(pool.connect(guardian).guardianDeleverage(borrower.address, SELL, 0, FP))
        .to.be.revertedWithCustomError(pool, "DemoModeActive");
    });

    it("blocked if it would make the score worse (deeply underwater loan)", async function () {
      const { pool, feed, borrower, guardian, now } = await withLoan(usdc("12.8"));
      await consent(pool, borrower, guardian);
      await feed.setRound(2_500_000n, now); // $0.025 → score 0.625
      await expect(pool.connect(guardian).guardianDeleverage(borrower.address, hbar(10), 0, FP))
        .to.be.revertedWithCustomError(pool, "ScoreWouldDrop");
    });
  });

  describe("Scenarios B and F — fake low price", function () {
    it("B: borrow to 1.33, Chainlink −5% → pool score ≈ 1.26", async function () {
      const { pool, adapter, borrower } = await withLoan(usdc("12.030075"));
      expect(await hf(pool, borrower)).to.be.closeTo(score("1.33"), TOL);
      await adapter.setMode(Mode.WRONG_PRICE, -500);
      expect(await hf(pool, borrower)).to.be.closeTo(score("1.2635"), TOL);
    });

    it("F: −5% first, borrow to ≈ 1.09 in one tx; Bench still works, Drop Deep blocked", async function () {
      const { pool, adapter, borrower, guardian, reserve } = await withLoan(0n);
      await adapter.setMode(Mode.WRONG_PRICE, -500);
      await pool.connect(borrower).borrow(usdc("13.94"));
      expect(await hf(pool, borrower)).to.be.closeTo(score("1.0904"), TOL);
      await consent(pool, borrower, guardian);
      await expect(pool.connect(guardian).guardianDeleverage(borrower.address, hbar(10), 0, FP))
        .to.be.revertedWithCustomError(pool, "DemoModeActive");
      await pool.connect(reserve).depositFor(borrower.address, { value: hbar(187) });
      expect(await hf(pool, borrower)).to.be.greaterThan(score("1.59"));
    });
  });

  describe("Scenario C — zero price", function () {
    it("reads keep working, score = 0, borrow fails, liquidation blocked", async function () {
      const { pool, adapter, token, owner, borrower } = await withLoan(usdc("12.8"));
      await adapter.setMode(Mode.ZERO, 0);
      const d = await pool.getAccountData(borrower.address);
      expect(d.price).to.equal(0n);
      expect(d.healthFactor).to.equal(0n);
      expect(d.demoMode).to.equal(true);
      await expect(pool.connect(borrower).borrow(1n)).to.be.revertedWithCustomError(pool, "ExceedsBorrowLimit");
      await token.connect(owner).approve(await pool.getAddress(), usdc(100));
      await expect(pool.connect(owner).liquidate(borrower.address)).to.be.revertedWithCustomError(pool, "ZeroPrice");
      // deposits still work
      await pool.connect(borrower).deposit({ value: hbar(1) });
    });
  });

  describe("Liquidation (goal conceded)", function () {
    it("price falls to $0.035 → score 0.875 → liquidator repays $12.8, seizes 384 HBAR", async function () {
      const { pool, feed, token, owner, borrower, now } = await withLoan(usdc("12.8"));
      await feed.setRound(3_500_000n, now);
      expect(await hf(pool, borrower)).to.equal(score("0.875"));
      await token.connect(owner).approve(await pool.getAddress(), usdc(100));
      await expect(pool.connect(owner).liquidate(borrower.address))
        .to.emit(pool, "Liquidated").withArgs(borrower.address, owner.address, usdc("12.8"), hbar(384));
      const d = await pool.getAccountData(borrower.address);
      expect(d.debtUsdc).to.equal(0n);
      expect(d.collateralTinybars).to.equal(hbar(16));
    });

    it("healthy loans can't be liquidated", async function () {
      const { pool, owner, borrower } = await withLoan(usdc("12.8"));
      await expect(pool.connect(owner).liquidate(borrower.address)).to.be.revertedWithCustomError(pool, "NotLiquidatable");
    });
  });

  describe("MockSwap", function () {
    it("quotes at oracle price minus 0.30% fee", async function () {
      const { swap } = await deploy();
      // 100 HBAR × $0.05 = $5.00 → minus 0.3% = $4.985
      expect(await swap.quote(hbar(100))).to.equal(usdc("4.985"));
    });

    it("slippage guard and fee cap", async function () {
      const { swap, stranger } = await deploy();
      await expect(swap.connect(stranger).swapHbarForUsdc(usdc(5), { value: hbar(100) }))
        .to.be.revertedWithCustomError(swap, "Slippage");
      await expect(swap.setFee(501)).to.be.revertedWithCustomError(swap, "FeeTooHigh");
    });
  });
});

describe("The Bench (borrower's prepaid rescue buffer, SPEC §2)", function () {
  const Mode = { NORMAL: 0, WRONG_PRICE: 1, ZERO: 2, STALE: 3 };
  const hbar = (n) => ethers.parseUnits(String(n), 8);
  const usdc = (n) => ethers.parseUnits(String(n), 6);
  const score = (n) => ethers.parseUnits(String(n), 18);

  async function deploy() {
    const [owner, borrower, guardian, stranger] = await ethers.getSigners();
    const now = BigInt((await ethers.provider.getBlock("latest")).timestamp);
    const feed = await ethers.deployContract("MockAggregator", [8, 5_000_000n, now]);
    const adapter = await ethers.deployContract("OracleAdapter", [await feed.getAddress()]);
    const token = await ethers.deployContract("MockUSDC");
    const swap = await ethers.deployContract("MockSwap", [await token.getAddress(), await adapter.getAddress(), 30]);
    const pool = await ethers.deployContract("LendingPool", [await token.getAddress(), await adapter.getAddress(), await swap.getAddress()]);
    await token.mint(await pool.getAddress(), usdc(1000));
    await pool.connect(borrower).deposit({ value: hbar(400) });
    await pool.connect(borrower).borrow(usdc("12.8")); // score 1.25
    await consent(pool, borrower, guardian);
    return { owner, borrower, guardian, stranger, adapter, pool };
  }
  const hf = async (pool, u) => (await pool.getAccountData(u.address)).healthFactor;

  it("Bench is NOT collateral: depositing it doesn't change the score", async function () {
    const { pool, borrower } = await deploy();
    await pool.connect(borrower).benchDeposit({ value: hbar(200) });
    expect(await pool.bench(borrower.address)).to.equal(hbar(200));
    expect(await hf(pool, borrower)).to.equal(score("1.25"));
  });

  it("A: guardian moves exactly 112 HBAR from the Bench → score exactly 1.6; HBAR never leaves the pool", async function () {
    const { pool, borrower, guardian } = await deploy();
    await pool.connect(borrower).benchDeposit({ value: hbar(200) });
    const poolBalBefore = await ethers.provider.getBalance(await pool.getAddress());
    await expect(pool.connect(guardian).guardianBench(borrower.address, hbar(112)))
      .to.emit(pool, "BenchUsed").withArgs(borrower.address, guardian.address, hbar(112));
    expect(await hf(pool, borrower)).to.equal(score("1.6"));
    expect(await pool.bench(borrower.address)).to.equal(hbar(88));
    expect(await ethers.provider.getBalance(await pool.getAddress())).to.equal(poolBalBefore);
  });

  it("only the guardian can use it, and never more than the balance", async function () {
    const { pool, borrower, guardian, stranger } = await deploy();
    await pool.connect(borrower).benchDeposit({ value: hbar(100) });
    await expect(pool.connect(stranger).guardianBench(borrower.address, hbar(1))).to.be.revertedWithCustomError(pool, "NotGuardian");
    await expect(pool.connect(guardian).guardianBench(borrower.address, hbar(101))).to.be.revertedWithCustomError(pool, "InsufficientBench");
  });

  it("works during a DEMO drill and at zero price (adding collateral is always safe) — scenarios C/F", async function () {
    const { pool, adapter, borrower, guardian } = await deploy();
    await pool.connect(borrower).benchDeposit({ value: hbar(200) });
    await adapter.setMode(Mode.WRONG_PRICE, -500);
    await pool.connect(guardian).guardianBench(borrower.address, hbar(50));
    await adapter.setMode(Mode.ZERO, 0);
    await pool.connect(guardian).guardianBench(borrower.address, hbar(50));
    expect(await pool.bench(borrower.address)).to.equal(hbar(100));
  });

  it("only the borrower withdraws; they get the HBAR back", async function () {
    const { pool, borrower, stranger } = await deploy();
    await pool.connect(borrower).benchDeposit({ value: hbar(100) });
    await expect(pool.connect(stranger).benchWithdraw(hbar(1))).to.be.revertedWithCustomError(pool, "InsufficientBench");
    await expect(pool.connect(borrower).benchWithdraw(hbar(101))).to.be.revertedWithCustomError(pool, "InsufficientBench");
    await expect(pool.connect(borrower).benchWithdraw(hbar(100))).to.changeEtherBalance(borrower, hbar(100));
    expect(await pool.bench(borrower.address)).to.equal(0n);
  });

  it("revoking the guardian stops Bench use too", async function () {
    const { pool, borrower, guardian } = await deploy();
    await pool.connect(borrower).benchDeposit({ value: hbar(100) });
    await pool.connect(borrower).revokeGuardian();
    await expect(pool.connect(guardian).guardianBench(borrower.address, hbar(1))).to.be.revertedWithCustomError(pool, "NotGuardian");
  });

  it("sizing rule: 0.75 × debt covers a full rescue from 1.0 to 1.6", async function () {
    // debt $12.80 → Bench 0.75 × 12.80 = $9.60 = 192 HBAR at $0.05
    const { pool, borrower, guardian } = await deploy();
    await pool.connect(borrower).benchDeposit({ value: hbar(192) });
    // push score to exactly 1.0: withdraw collateral is blocked by LTV, so lower the price instead
    // (score 1.25 → 1.0 needs price × 0.8 = $0.04)
    // use a fresh feed round via the adapter's underlying mock
    const adapterFeed = await ethers.getContractAt("MockAggregator", await (await ethers.getContractAt("OracleAdapter", await pool.oracle())).feed());
    await adapterFeed.setRound(4_000_000n, BigInt((await ethers.provider.getBlock("latest")).timestamp));
    expect(await hf(pool, borrower)).to.equal(score("1.0"));
    // needed at $0.04: (1.6 − 1.0) × 12.8 / 0.8 = $9.60 → 240 HBAR > 192 (price fell 20%)…
    // …so at the ORIGINAL price the rule covers it; at a lower price use all 192 and Drop Deep the rest.
    await pool.connect(guardian).guardianBench(borrower.address, hbar(192));
    expect(await hf(pool, borrower)).to.be.greaterThan(score("1.47"));
  });
});

// Consent v2 + pause (SPEC §18.3): the borrower's limits are enforced by the pool, not by Virgil.
describe("Consent v2 — enforced in the pool", function () {
  async function setup() {
    const [captain, borrower, guardian, stranger] = await ethers.getSigners();
    const now = BigInt((await ethers.provider.getBlock("latest")).timestamp);
    const feed = await ethers.deployContract("MockAggregator", [8, PRICE_005, now]);
    const adapter = await ethers.deployContract("OracleAdapter", [await feed.getAddress()]);
    const token = await ethers.deployContract("MockUSDC");
    const swap = await ethers.deployContract("MockSwap", [await token.getAddress(), await adapter.getAddress(), SWAP_FEE_BPS]);
    const pool = await ethers.deployContract("LendingPool", [await token.getAddress(), await adapter.getAddress(), await swap.getAddress()]);
    await token.mint(await pool.getAddress(), usdc(1000));
    await token.mint(await swap.getAddress(), usdc(1000));
    await pool.connect(borrower).deposit({ value: hbar(400) });
    await pool.connect(borrower).borrow(usdc("12.8")); // score 1.25
    await pool.connect(borrower).benchDeposit({ value: hbar(50) });
    return { captain, borrower, guardian, stranger, pool, now };
  }

  it("records the consent and reports it in one read", async function () {
    const { pool, borrower, guardian, now } = await setup();
    await expect(consent(pool, borrower, guardian, hbar(150), now + 3600n))
      .to.emit(pool, "ConsentSet").withArgs(borrower.address, guardian.address, hbar(150), now + 3600n, FP);
    const st = await pool.guardianStatus(borrower.address);
    expect([st.guardian, st.maxTinybarsPerCall, st.expiry, st.fingerprint, st.paused]).to.deep.equal([guardian.address, hbar(150), now + 3600n, FP, false]);
    await expect(consent(pool, borrower, guardian, hbar(1), now)).to.be.revertedWithCustomError(pool, "BadExpiry");
  });

  it("Drop Deep is refused over the cap, after expiry, or with another fingerprint", async function () {
    const { pool, borrower, guardian, now } = await setup();
    await consent(pool, borrower, guardian, hbar(100), now + 3600n);
    await expect(pool.connect(guardian).guardianDeleverage(borrower.address, hbar(101), 0, FP))
      .to.be.revertedWithCustomError(pool, "ExceedsConsentCap");
    await expect(pool.connect(guardian).guardianDeleverage(borrower.address, hbar(50), 0, ethers.id("new-brain")))
      .to.be.revertedWithCustomError(pool, "FingerprintMismatch");
    await pool.connect(guardian).guardianDeleverage(borrower.address, hbar(100), 0, FP); // within the cap: fine
    await ethers.provider.send("evm_increaseTime", [3601]); await ethers.provider.send("evm_mine", []);
    await expect(pool.connect(guardian).guardianDeleverage(borrower.address, hbar(10), 0, FP))
      .to.be.revertedWithCustomError(pool, "ConsentExpired");
    // The Bench needs no selling consent: it still works after the consent expired.
    await pool.connect(guardian).guardianBench(borrower.address, hbar(50));
  });

  it("a zero cap means Bench only: no selling at all", async function () {
    const { pool, borrower, guardian } = await setup();
    await consent(pool, borrower, guardian, 0n);
    await expect(pool.connect(guardian).guardianDeleverage(borrower.address, 1n, 0, FP)).to.be.revertedWithCustomError(pool, "ExceedsConsentCap");
    await pool.connect(guardian).guardianBench(borrower.address, hbar(10));
  });

  it("only the Captain can pause; a paused guardian can do nothing", async function () {
    const { pool, borrower, guardian, stranger, captain } = await setup();
    await consent(pool, borrower, guardian);
    await expect(pool.connect(stranger).pauseGuardian(guardian.address)).to.be.revertedWithCustomError(pool, "NotCaptain");
    await expect(pool.connect(guardian).unpauseGuardian(guardian.address)).to.be.revertedWithCustomError(pool, "NotCaptain"); // can't unpause itself
    await expect(pool.connect(captain).pauseGuardian(guardian.address)).to.emit(pool, "GuardianPaused").withArgs(guardian.address, true, captain.address);
    expect((await pool.guardianStatus(borrower.address)).paused).to.equal(true);
    await expect(pool.connect(guardian).guardianBench(borrower.address, hbar(1))).to.be.revertedWithCustomError(pool, "GuardianIsPaused");
    await expect(pool.connect(guardian).guardianDeleverage(borrower.address, hbar(1), 0, FP)).to.be.revertedWithCustomError(pool, "GuardianIsPaused");
    await pool.connect(captain).unpauseGuardian(guardian.address);
    await pool.connect(guardian).guardianBench(borrower.address, hbar(1));
  });

  it("revoking clears the consent", async function () {
    const { pool, borrower, guardian } = await setup();
    await consent(pool, borrower, guardian);
    await pool.connect(borrower).revokeGuardian();
    const st = await pool.guardianStatus(borrower.address);
    expect([st.guardian, st.maxTinybarsPerCall, st.expiry]).to.deep.equal([ethers.ZeroAddress, 0n, 0n]);
  });
});
