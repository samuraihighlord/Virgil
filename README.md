# Virgil

**An AI defender for crypto loans on Hedera — it checks the price before it acts.**

Virgil watches a borrower's over-collateralised loan and rescues it before liquidation. Unlike
rule-based bots that act on any price they see, Virgil first verifies the lending protocol's price
against independent sources. When the danger is real, it acts fast. When the oracle looks wrong,
stale or broken, it refuses to act and asks the human. Every decision is published to a public,
tamper-proof log on Hedera Consensus Service (HCS) — the **Match Report**.

> Testnet only. All tokens are test tokens (worthless). See [`specs/SPEC.md`](specs/SPEC.md) — the
> single source of truth for every rule and number below.

---

## Live evidence (Hedera testnet)

| What | Link |
|------|------|
| Match Report (public decision log) | HCS topic [`0.0.11713321`](https://hashscan.io/testnet/topic/0.0.11713321) |
| **Scenario A — autonomous rescue**: loan fell to 1.25, Virgil saw prices agree and added 143 HBAR (from the then-reserve; now the borrower's Bench) → 1.60 | [tx 0x03f0a5c4…](https://hashscan.io/testnet/transaction/0x03f0a5c4e93a4bf58f9e84d65cead82407028db897d91d88ca090a69b74ffe9a) · Match Report #3 |
| **Scenario B — fake price caught**: Chainlink drilled −5%, Virgil refused to sell, asked for approval, acted only after the human clicked Approve | [tx 0x600d840f…](https://hashscan.io/testnet/transaction/0x600d840f5f4731ebc72f73dd2aa38611185c6d18feeed3b856999e051b37d3d8) · Match Reports #5–#7 |
| **Scenario C — Red Card**: zero price, then a 3-hour-stale price; Virgil froze itself, took no action, and recovered only after 3 valid checks | Match Reports #8–#11 |
| **Scenario F — Emergency override**: drill −5% then borrow to 1.09; Virgil noticed within ~10 s and added 381 HBAR without asking (`AUTO_EMERGENCY`), still never selling at the suspect price | [tx 0x8a7af2be…](https://hashscan.io/testnet/transaction/0x8a7af2be385d71074de26448a54916fe03810a0ac5f2a5b7be97b9b888cd3fd9) · Match Reports #12–#13 |
| **Bench rescue (current design)**: loan fell to 1.25; the loan glance noticed within ~10 s and Virgil moved exactly 112 HBAR from the borrower's own prepaid **Bench** into collateral → 1.60, automatically (prices agreed within 0.1%) | [tx 0x7cf0bef2…](https://hashscan.io/testnet/transaction/0x7cf0bef27baef7f5aa455a1be559b7838961004238de1517306235cb92d96448) · Match Report #14 |
| First (manual) rescue, 1.25 → 1.60 | [tx 0xbb27906c…](https://hashscan.io/testnet/transaction/0xbb27906cce6ee86c0c4b591079aaaa65df17484c9a8c0234ae0432b332579352) |

| Contract (testnet) | Address |
|--------------------|---------|
| LendingPool (with the Bench) | `0x2FECa0F91b41325550Be5EBFaCa7B06956F6C203` |
| OracleAdapter (Chainlink + DEMO faults) | `0x836145c0b8587818dBDc9389a6681490C1B886f1` |
| MockSwap (labelled) | `0xc72F4Dd7218715b8a6965D833B499cdc2490ADE9` |
| MockUSDC (worthless) | `0x18D25251040015045B995c33F9EfDd85dCF71c62` |

Scenarios A–F ran on the previous pool (`0xA016…e703`), before the Bench moved from Virgil's reserve into the pool.

---

## Architecture

```mermaid
flowchart LR
  subgraph Testnet["Hedera testnet"]
    CL[Chainlink HBAR/USD] --> AD[OracleAdapter<br/>NORMAL / DEMO faults]
    AD --> LP[LendingPool<br/>HBAR collateral, mUSDC debt]
    SW[MockSwap] --- LP
    SU[Supra HBAR/USD]
    HCS[(HCS Match Report<br/>0.0.11713321)]
  end
  subgraph Mainnet["Hedera mainnet (read-only)"]
    SS[SaucerSwap V2<br/>HBAR/USDC pool]
  end
  subgraph Agent["Virgil agent (Node.js)"]
    R[Readers] --> J[Judge] --> P[Planner] --> G[Discipline Rules] --> A[Actions]
    A --> MR[Match Report]
  end
  LP -- loan + price --> R
  SS -- reference price --> R
  SU -- coarse check --> R
  A -- Bench: depositFor --> LP
  A -- Drop Deep: guardianDeleverage --> LP
  MR --> HCS
  D[Dashboard<br/>127.0.0.1] -- reads status, VAR Review --> Agent
  HCS -- mirror node --> D
```

| Folder | What's in it |
|--------|--------------|
| [`/contracts`](contracts) | Test lending pool, oracle adapter with DEMO fault modes, mock swap, mock USDC (Solidity + Hardhat) |
| [`/agent`](agent) | Price readers, judge, planner, Discipline Rules, actions, HCS Match Report, VAR Review, run loop |
| [`/dashboard`](dashboard) | Local web page: score gauge, prices, state, VAR Review box, live Match Report feed, demo drills |
| [`/specs`](specs/SPEC.md) | The spec — every threshold, rule and decision, with reasons |
| [`/docs`](docs) | AI usage log |

---

## How Virgil decides

Every check, for each watched loan (SPEC §4–§9):

1. **Read the loan** from the pool: collateral, debt, **Backline Score** (health factor =
   collateral value × 80% ÷ debt; liquidation below 1.0).
2. **Read three prices**
   - **Protocol price** — Chainlink via the adapter (what the pool trusts).
   - **Reference price** — SaucerSwap V2 HBAR/USDC pool on mainnet (a live market; valid only if
     it takes ≥ $1,000 to move it 1%).
   - **Coarse check** — Supra (must be within 6% of SaucerSwap).
3. **Judge one state** (priority top to bottom):

   | State (brand) | When | Virgil may |
   |---------------|------|-----------|
   | `FROZEN` (**Red Card**) | protocol price zero, stale, unreadable, or > 10% off the reference | nothing; alert. Exits after 3 valid checks in a row |
   | `SUSPICIOUS` (**VAR Check**) | gap 2–10%, reference unavailable, or Supra disagrees | **never sell**; add collateral only with **human approval**, or automatically if score < 1.1 (Emergency) |
   | `REAL_DROP` (**Under Pressure**) | score < 1.3 and prices agree (≤ 2%) | rescue (**Clearance**) |
   | `CALM` (**Holding the Line**) | otherwise | watch |

4. **Clearance** to score 1.6: **The Bench** (move HBAR from the borrower's own prepaid Bench into
   collateral — sells nothing; recommended Bench ≥ 0.75 × debt) →
   **Drop Deep** (sell some collateral and repay, in one atomic transaction; prices must agree) →
   alert.
5. **Discipline Rules**: $100 per action, $300 per rolling 24 h, VAR Review above $50, 60 s
   cooldown, 1% max slippage, agent must keep 20 HBAR for fees. Approvals are one-use, expire after
   10 minutes, and apply only if Virgil re-judges the same situation. **No answer = no action.**
6. **Confirm** (receipt + mirror node + re-read score ≥ 1.55), then **publish** a Match Report on a
   state change or action.

**Safety properties**
- **Fail closed**: any error or unknown → no on-chain action + alert. One wallet's failure never
  stops the others; the loop never stops on an error.
- **The contract enforces the guardian's limits**: Virgil can never receive the user's funds,
  can't sell during a DEMO drill or at price 0, and a rescue can't make the score worse.
- **Drills are honest**: the adapter's fault modes are owner-only, emit `ModeChanged` on-chain,
  and set `demoMode: true` in every Match Report.
- **The LLM never decides** anything: Claude Haiku 5.5 only writes the one-sentence `reason`
  after the decision, from the decision facts. A sentence with any number not in the facts is
  rejected, and any failure falls back to a template (`reasonBy` in each Match Report says which).

---

## Setup

**Prerequisites:** Node.js 20+ (built with 24), and Hedera **testnet** ECDSA accounts from
[portal.hedera.com](https://portal.hedera.com): an operator/borrower, an **agent** (guardian; signs
HCS), each with test HBAR. The borrower also funds their own **Bench** (prepaid rescue HBAR, ≥ 0.75 × debt).

```bash
git clone https://github.com/samuraihighlord/Virgil.git && cd Virgil
cp .env.example .env        # fill in accounts, keys, RPC URLs and oracle addresses (see SPEC §3)
```

**1. Contracts** (Hardhat 2)
```bash
cd contracts && npm install
npm test                    # 36 tests: pool, adapter, mock swap, demo scenarios
npm run deploy:adapter      # → ORACLE_ADAPTER_ADDRESS in .env
npm run deploy:pool         # → LENDING_POOL_ADDRESS, MOCK_USDC_ADDRESS, MOCK_SWAP_ADDRESS
```

**2. Agent**
```bash
cd ../agent && npm install
npm test                    # 95 tests: readers, judge, planner, rules, review, report, loop
npm run topic:create        # → HCS_TOPIC_ID in .env
npm run prices              # live: Chainlink, SaucerSwap, Supra and the gaps
npm run judge               # live: judge the borrower's loan once (read-only)
```

**3. Run**
```bash
npm run virgil                              # dry run: judges and plans, sends nothing
npm run virgil -- --execute                 # live (loan glance reacts to changes within ~10 s)
cd ../dashboard && npm run start:drills     # http://127.0.0.1:8787
```

## Demo scenarios (SPEC §12)

| # | Setup | Expected | Status |
|---|-------|----------|--------|
| A | `npm run setup:loan -- --score 1.25` | REAL_DROP → Bench → 1.6 → Match Report | ✅ live on testnet |
| B | score 1.33, dashboard drill **−5%** | VAR Check → no selling → VAR Review → Approve → Bench | ✅ live on testnet |
| C | drill **Zero** or **Stale 3 h** | Red Card → no action; pool blocks liquidation at zero | ✅ live on testnet |
| D | Bench empty, score 1.25 | Drop Deep within 1% slippage → 1.6 | ✅ tested (contracts + agent) |
| E | market moves ≥ 3% during CALM | wake-up alarm → immediate check | ✅ tested (agent) |
| — | loan or price changes during CALM | loan glance (every 10 s) → immediate check | ✅ live (seen in C and F) |
| F | drill −5% first, borrow to 1.09 | VAR Check + Emergency → Bench without approval | ✅ live on testnet |

---

## New vs reused code

**Written for Virgil (new):**
- Contracts: `OracleAdapter.sol`, `LendingPool.sol`, `MockSwap.sol`, `MockUSDC.sol`,
  `test/MockAggregator.sol`, deploy/drill/smoke scripts, and all contract tests.
- Agent: everything in `agent/src` (readers, judge, planner, guardrails, actions, review, Match
  Report, HCS outbox, saved state, scheduler, run loop) and `agent/scripts`, plus all agent tests.
- Dashboard: `dashboard/server.js` and `dashboard/public/index.html`.
- The spec (`specs/SPEC.md`).

**Reused (libraries and public infrastructure):**
- [OpenZeppelin Contracts 5](https://github.com/OpenZeppelin/openzeppelin-contracts) — ERC-20,
  `Ownable`, `ReentrancyGuard`, `SafeERC20`.
- [Hardhat 2](https://hardhat.org) + toolbox, [ethers v6](https://docs.ethers.org/v6/),
  [@hashgraph/sdk](https://github.com/hashgraph/hedera-sdk-js), dotenv.
- Interfaces written from official docs: Chainlink `AggregatorV3Interface`, Supra `getSvalue`,
  Uniswap-V3-style pool `slot0`/`liquidity` (SaucerSwap V2).
- Public services: Chainlink and Supra feeds on Hedera testnet, SaucerSwap V2 pool on mainnet
  (read-only), Hashio JSON-RPC relay, Hedera mirror node.

---

## Known limitations

- Chainlink's freshness limit is an **interim 66 min** until the heartbeat measurement finishes (SPEC §3, §15).
- The public mainnet relay sometimes times out on SaucerSwap reads; Virgil then fails safe into VAR Check.
- Drop Deep uses a **labelled mock swap** (testnet SaucerSwap pools don't track the real price).
- In the demo the operator and borrower are the same account; the agent is separate.
- Planned (SPEC §17–§18): public referee feed, track record, consent v2 in the pool, ENS identity, agent registry.

---

## AI-use disclosure

This project was built with AI assistance (Claude, by Anthropic, via Claude Code). See
[`docs/AI_USAGE.md`](docs/AI_USAGE.md) for what the AI did.

---

## Glossary

| Brand | Technical term |
|-------|----------------|
| Backline Score | Health factor |
| Goal conceded | Liquidation (score < 1.0) |
| Holding the Line / Under Pressure / VAR Check / Red Card | `CALM` / `REAL_DROP` / `SUSPICIOUS` / `FROZEN` |
| Clearance | Rescue action |
| The Bench | The borrower's prepaid rescue HBAR in the pool, moved into collateral by Virgil |
| Drop Deep | Sell some collateral and repay debt |
| VAR Review | Human approval request |
| Match Report | HCS decision log |
| Discipline Rules | Guardrails (caps, approvals, cooldown, slippage) |
