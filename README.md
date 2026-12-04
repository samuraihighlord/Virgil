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
| **Fully autonomous real-market rescue** (2026-12-04): HBAR fell, the loan crossed 1.30, and Virgil — running unattended as a background service — moved 120.6 HBAR from the Bench → 1.60 | [tx 0x2303c09b…](https://hashscan.io/testnet/transaction/0x2303c09b89d240cf66d6a4b478f9d498480cb897afeb68cb33126f29efa291a1) · Match Report #22 |
| **Scenario D — Drop Deep live**: Bench empty, loan at 1.25 → Virgil sold 112.7 HBAR via the mock swap (≈ 0.3% slippage, limit 1%) and repaid 5.20 mUSDC → 1.60 | [tx 0xb2f0630c…](https://hashscan.io/testnet/transaction/0xb2f0630c006008c5d7d408b069d87744a4c57df2d6f101ba99297b8d63848c8f) · Match Report #24 |
| **Game rounds** ("Try to score on Virgil"): Press high → Bench [0x62528cc7…](https://hashscan.io/testnet/transaction/0x62528cc73f5d8f1f943707d746d311ee7774477242aca5b79284dd57882192d8); All-out attack → Emergency Bench [0xd986506e…](https://hashscan.io/testnet/transaction/0xd986506e6a9cf5631509de71a9a20d19618a7bb35e60ab9db18377ccf57ffd0b); custom (1.20, Bench 50) → partial Bench to 1.35, no selling [0x5436ce02…](https://hashscan.io/testnet/transaction/0x5436ce0205dbcbf57323fd8c8d98f5631c25c53e7476e88c8df50510c8f0808c) | Match Reports #26–#37 |
| **Consent v2 live** (new pool): scenario A → Bench 1.25 → 1.60 [0x5f7a9919…](https://hashscan.io/testnet/transaction/0x5f7a9919c04c729fa3444daf5160c01541abb22b4a9e201479a3e1ff093388c8); scenario D → Drop Deep with the fingerprint declared on-chain [0xa5bceb52…](https://hashscan.io/testnet/transaction/0xa5bceb5291cfff83ef9ae8b5adbf55ce5067262fc703b8795a25c3b5b6b1a6a7); **Captain pause**: loan at 1.25, Virgil refused to act while paused, then rescued ~10 s after [unpause 0x60eb3303…](https://hashscan.io/testnet/transaction/0x60eb33037f87ae0a73ba391ab1749526a6d31c7a3269e9e19ed3d818aa4391bb) → [0x3bfb5105…](https://hashscan.io/testnet/transaction/0x3bfb5105094c8927f32a4a50c527f80a55b43587ea51295ac774281d34368b8c) | Agent log; pool events `ConsentSet`, `GuardianPaused` |
| **Red Card Emergency** (game, custom attack): health 1.50, then a fake −30% price → Red Card at 1.05. Virgil moved 209.5 HBAR from the Bench without asking and sold nothing → 1.60 | [tx 0xa52f82a5…](https://hashscan.io/testnet/transaction/0xa52f82a58b1dac3ff74cff5c68810612a36fd7d1855c4dc0738df34e3da753f5) · Match Report #45 (`AUTO_EMERGENCY`) |
| **Public referee feed** (oracle fault alerts + verdicts; silent while Chainlink is healthy, drills never published) | HCS topic [`0.0.11734308`](https://hashscan.io/testnet/topic/0.0.11734308) |
| First (manual) rescue, 1.25 → 1.60 | [tx 0xbb27906c…](https://hashscan.io/testnet/transaction/0xbb27906cce6ee86c0c4b591079aaaa65df17484c9a8c0234ae0432b332579352) |

| Contract (testnet) | Address |
|--------------------|---------|
| LendingPool (Bench + consent v2 + pause) | `0x6fA66D52dA4a00189Ae01e93eEBA66E7DCAaeF78` |
| OracleAdapter (Chainlink + DEMO faults) | `0x836145c0b8587818dBDc9389a6681490C1B886f1` |
| MockSwap (labelled) | `0xb126E4B94CFc6bF556B6f74c477FE06F888Fa9aA` |
| MockUSDC (worthless) | `0x12f74CDa738651D4a0f4227E4EdE6EB5e2D7a228` |

Earlier evidence ran on earlier pools: scenarios A–F on `0xA016…e703` (before the Bench moved from
Virgil's reserve into the pool), the autonomous rescue, scenario D and the game rounds on
`0x2FEC…C203` (before consent v2). The rescue logic is the same; the new pool only adds the
borrower's limits.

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
    REF[(HCS referee feed<br/>0.0.11734308)]
  end
  subgraph Mainnet["Hedera mainnet (read-only)"]
    SS[SaucerSwap V2<br/>HBAR/USDC pool]
  end
  subgraph Agent["Virgil agent (Node.js)"]
    R[Readers] --> J[Judge] --> P[Planner] --> G[Discipline Rules] --> A[Actions]
    A --> MR[Match Report]
    J --> RF[Referee feed<br/>read + publish only]
    TG[Telegram bot]
  end
  LP -- loan + price --> R
  SS -- reference price --> R
  SU -- coarse check --> R
  A -- Bench: depositFor --> LP
  A -- Drop Deep: guardianDeleverage --> LP
  MR --> HCS
  RF --> REF
  TG <-- alerts, Approve/Reject, /status, /card --> U((Borrower's phone))
  D[Dashboard<br/>127.0.0.1<br/>game · player card] -- reads status, VAR Review --> Agent
  HCS -- mirror node --> D
```

| Folder | What's in it |
|--------|--------------|
| [`/contracts`](contracts) | Test lending pool, oracle adapter with DEMO fault modes, mock swap, mock USDC (Solidity + Hardhat) |
| [`/agent`](agent) | Price readers, judge, planner, Discipline Rules, actions, HCS Match Report, VAR Review, run loop, Telegram bot, referee feed, game engine, player card, background service |
| [`/dashboard`](dashboard) | Local web page: live pitch, state card, prices, score gauge, VAR Review, Match Report feed, Telegram connect, **Try to score on Virgil**, **Player card** |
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
   | `FROZEN` (**Red Card**) | protocol price zero, stale, unreadable, or > 10% off the reference | **never sell**; alert. Only if score < 1.1 at a non-zero price: add the Bench without approval (**Red Card Emergency**). Exits after 3 valid checks in a row |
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

## What's around the core

All of these only read, publish, or use labelled drills and the borrower's own transactions —
none of them changes a state, an amount, a threshold or a Discipline Rule.

**Telegram** — `@Virgil_theloanbot`. The borrower links a chat from the dashboard (one wallet
signature → a one-time code or QR → tap Start). Linked chats get state changes, rescues (with a
highlight image), alerts, and **VAR Review with Approve / Reject buttons**; `/status` and `/card`
work there too. Unlinked chats get no messages at all.

**Always on** — `npm run service -- install` runs Virgil and the dashboard as macOS background
services: they start at login, restart after a crash, and stay stopped after a clean stop. A
second copy of Virgil refuses to start (two could act on the same loan).

**Try to score on Virgil** — a game on the dashboard: you are the market and attack the demo loan;
the *running* Virgil defends with its normal rules. Four preset attacks (scenarios B, C, A, F)
plus a **Custom attack** where you set health, Bench, the price fault (±50% shift, zero, stale)
and the order — Virgil's own judge predicts its answer before you shoot. Virgil saves if the loan
stays out of liquidation and nothing is sold at a fake price. Every round starts and ends at the
same baseline (400 HBAR · health 1.50 · Bench 210) via `npm run demo -- reset`.

**Public referee feed + track record** (SPEC §17) — Virgil publishes oracle fault calls
(`FAULT_SUSPECTED` / `FAULT_CONFIRMED` / `OK`) to a public HCS topic anyone can follow, then
checks each call 10 minutes later (`CORRECT` / `FALSE_ALARM` / `UNRESOLVED`). The dashboard shows
the call accuracy once n ≥ 5. Drills and Virgil's own data problems are never published.

**Player card** — Virgil's stats from the public Match Reports (saves confirmed ≥ 1.55, clean
sheets, VAR calls, Red Cards, call accuracy), real-market events only. Opens with a card reveal
and downloads as a PNG; each rescue gets a shareable highlight image.

**Consent v2 + Captain pause** (SPEC §18.3) — enforced by the pool, not by Virgil. The borrower
signs `setGuardian(agent, maxTinybarsPerCall, expiry, fingerprint)`: Drop Deep is refused on-chain
above the cap, after the expiry, or if Virgil declares a different decision-code fingerprint. The
Bench needs no extra consent (it can only move the borrower's own Bench into their own loan). The
Captain (owner) can pause Virgil for every loan; a paused Virgil can do nothing, and it can't
unpause itself. `npm run consent -- show | grant [--max 1000 --days 30] | revoke | pause | unpause`.

**Brain fingerprint** (SPEC §18.4) — `npm run fingerprint`: keccak256 of the four files that decide
(`judge`, `planner`, `guardrails`, `actions`) plus every number in `config.js`. Anyone can recompute
it from the repo and compare it with the borrower's consent on-chain. The LLM's prompt is not in it
(the LLM never decides). New code → new fingerprint → Drop Deep off until the borrower re-approves.

**Earned Power** (SPEC §18.5) — Virgil's caps follow its record: Veteran $200 / $600, **Starter
$100 / $300** (default), Rookie $50 / $150 per action / day. It drops one level **automatically**
after a failed or unconfirmed rescue or a `FALSE_ALARM` referee verdict; going up needs the owner's
signature (`npm run level -- set STARTER`), which Virgil verifies — its own key can't raise its
limits. The VAR Review threshold stays $50. Every demo action is $5–$10, under Rookie limits.

**Ask the referee (MCP)** — Virgil as a tool for *other* AI agents. `npm run mcp` starts a
read-only [Model Context Protocol](https://modelcontextprotocol.io) server (stdio) with four tools:
`price_check` (is Chainlink's HBAR/USD price trustworthy right now?), `loan_status(wallet)`,
`referee_feed(limit)` and `track_record`. It loads no private keys and can't send a transaction,
answer a VAR Review or run a drill. Connect it to any MCP client, e.g. Claude Code:
```bash
claude mcp add virgil-referee -- node /path/to/Virgil/agent/scripts/mcp.js
```
or a JSON config: `{ "mcpServers": { "virgil-referee": { "command": "node", "args": ["/path/to/Virgil/agent/scripts/mcp.js"] } } }`.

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
npm test                    # 48 tests: pool, adapter, mock swap, consent v2, demo scenarios
npm run deploy:adapter      # → ORACLE_ADAPTER_ADDRESS in .env
npm run deploy:pool         # → LENDING_POOL_ADDRESS, MOCK_USDC_ADDRESS, MOCK_SWAP_ADDRESS
```

**2. Agent**
```bash
cd ../agent && npm install
npm test                    # 177 tests: readers, judge, planner, rules, review, report, loop, Telegram, referee, game, card
npm run topic:create        # → HCS_TOPIC_ID in .env
npm run topic:create -- --name referee   # → PUBLIC_FEED_TOPIC_ID in .env (optional)
npm run prices              # live: Chainlink, SaucerSwap, Supra and the gaps
npm run judge               # live: judge the borrower's loan once (read-only)
```

**3. Run**
```bash
npm run virgil                              # dry run: judges and plans, sends nothing
npm run virgil -- --execute                 # live (loan glance reacts to changes within ~10 s)
cd ../dashboard && npm run start:drills     # http://127.0.0.1:8787
```
Or keep both running in the background (macOS): `cd agent && npm run service -- install`
(`status`, `stop`, `start`, `restart`, `logs`, `uninstall`).

**4. Optional**
- Telegram: put `TELEGRAM_BOT_TOKEN` (from @BotFather) in `.env`, `npm run telegram:setup`, then
  link a chat from the dashboard (✈ Connect Telegram).
- Demo loan: `npm run demo -- status | reset | score 1.25 | bench 0` (reset also grants consent v2).

## Demo scenarios (SPEC §12)

| # | Setup | Expected | Status |
|---|-------|----------|--------|
| A | `npm run setup:loan -- --score 1.25` | REAL_DROP → Bench → 1.6 → Match Report | ✅ live on testnet |
| B | score 1.33, dashboard drill **−5%** | VAR Check → no selling → VAR Review → Approve → Bench | ✅ live on testnet |
| C | drill **Zero** or **Stale 3 h** | Red Card → no action; pool blocks liquidation at zero | ✅ live on testnet |
| D | Bench empty, score 1.25 | Drop Deep within 1% slippage → 1.6 | ✅ live on testnet |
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
- Dashboard: `dashboard/server.js` and `dashboard/public/index.html` (incl. the game and player card).
- The spec (`specs/SPEC.md`).

**Reused (libraries and public infrastructure):**
- [OpenZeppelin Contracts 5](https://github.com/OpenZeppelin/openzeppelin-contracts) — ERC-20,
  `Ownable`, `ReentrancyGuard`, `SafeERC20`.
- [Hardhat 2](https://hardhat.org) + toolbox, [ethers v6](https://docs.ethers.org/v6/),
  [@hashgraph/sdk](https://github.com/hashgraph/hedera-sdk-js), dotenv.
- Interfaces written from official docs: Chainlink `AggregatorV3Interface`, Supra `getSvalue`,
  Uniswap-V3-style pool `slot0`/`liquidity` (SaucerSwap V2).
- Public services: Chainlink and Supra feeds on Hedera testnet, SaucerSwap V2 pool on mainnet
  (read-only), Hashio JSON-RPC relay, Hedera mirror node, Telegram Bot API.
- [qrcode](https://github.com/soldair/node-qrcode) (Telegram link QR) and
  [@resvg/resvg-js](https://github.com/yisibl/resvg-js) (SVG → PNG for highlights and the player card).

---

## Known limitations

- Chainlink's freshness limit is an **interim 66 min** until the heartbeat measurement finishes (SPEC §3, §15).
- The public mainnet relay sometimes times out on SaucerSwap reads; Virgil then fails safe into VAR Check.
- Drop Deep uses a **labelled mock swap** (testnet SaucerSwap pools don't track the real price).
- In the demo the operator and borrower are the same account; the agent is separate.
- **Testnet, own pool only**: Virgil protects loans in its test lending pool; it is not connected
  to a mainnet lending protocol. The dashboard runs locally (127.0.0.1), not hosted.
- **Red Card Emergency** (closes a gap found with the custom game attack): the pool still
  liquidates at the price it trusts, even a broken one. So in a Red Card with score < 1.1 at a
  non-zero price, Virgil now adds the borrower's Bench without asking (never sells). What it still
  can't stop: a fake drop that lands straight below 1.0 (a liquidator can strike before the next
  check), or an empty Bench.
- The wake-up alarm (scenario E) is tested in code; its live run is waiting for a market move.
- The fingerprint is what Virgil *declares*: the pool can pause an old consent cleanly, but it can't
  prove what code a stolen agent key runs. The real protections stay the cap, expiry, revoke, pause
  and the pool's own guards (no drill, no zero price, score can't drop).
- In the demo the owner (Captain), operator and borrower are one account.
- Planned (SPEC §18): ENS identity, agent registry, offline backtest.
- The MCP server runs over stdio (local); a hosted HTTP endpoint and x402 paid calls are not built.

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
