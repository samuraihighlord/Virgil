# Judging Virgil — a 10-minute guide

Virgil is an AI defender for crypto loans on Hedera **testnet**. It checks the lending protocol's
price against independent sources before it acts: real drops get rescued, fake or broken prices
don't. Everything below can be checked **without running anything** (part 1) or with two commands
and no keys (part 2).

---

## 1. Check the evidence on Hedera (no install, ~5 min)

Every decision Virgil makes is posted to a public Hedera Consensus Service topic — the **Match
Report**. Each message says the state, the three prices, the action, who approved it, a one-line
reason, the transaction, and `demoMode` (true when a drill was on).

| What to open | What it proves |
|---|---|
| [Match Report topic `0.0.11713321`](https://hashscan.io/testnet/topic/0.0.11713321) | Every decision, in order, tamper-proof |
| [Autonomous rescue tx `0x2303c09b…`](https://hashscan.io/testnet/transaction/0x2303c09b89d240cf66d6a4b478f9d498480cb897afeb68cb33126f29efa291a1) | A **real** price drop (no drill): Virgil, unattended, moved 120.6 HBAR from the borrower's Bench → health 1.29 → 1.60 |
| [Drop Deep tx `0xb2f0630c…`](https://hashscan.io/testnet/transaction/0xb2f0630c006008c5d7d408b069d87744a4c57df2d6f101ba99297b8d63848c8f) | Bench empty → Virgil sold 112.7 HBAR and repaid debt in **one atomic transaction**, ≈ 0.3% slippage (limit 1%) |
| [Emergency tx `0xd986506e…`](https://hashscan.io/testnet/transaction/0xd986506e6a9cf5631509de71a9a20d19618a7bb35e60ab9db18377ccf57ffd0b) | A **fake** −5% price and health 1.09: Virgil added collateral without asking (Emergency) but **sold nothing** at the suspect price |
| [Red Card Emergency `0xa52f82a5…`](https://hashscan.io/testnet/transaction/0xa52f82a58b1dac3ff74cff5c68810612a36fd7d1855c4dc0738df34e3da753f5) · Match Report #45 | A **broken** price (−30%) would have made the loan liquidatable at 1.05: Virgil added the Bench without asking and **sold nothing** → 1.60 |
| Match Reports #5–#7 (scenario B) | Fake price → Virgil refused to sell and **asked the human** first |
| Match Reports #8–#11 (scenario C) | Zero / stale price → **Red Card**: no action at all, recovered after 3 good checks |
| [Captain pause → unpause `0x60eb3303…`](https://hashscan.io/testnet/transaction/0x60eb33037f87ae0a73ba391ab1749526a6d31c7a3269e9e19ed3d818aa4391bb) then [rescue `0x3bfb5105…`](https://hashscan.io/testnet/transaction/0x3bfb5105094c8927f32a4a50c527f80a55b43587ea51295ac774281d34368b8c) | **Consent v2**: the loan sat at 1.25 while Virgil was paused and it did nothing; ~10 s after unpause it rescued. The pool, not Virgil, enforces the borrower's cap, expiry and the fingerprint they approved |
| [Referee feed topic `0.0.11734308`](https://hashscan.io/testnet/topic/0.0.11734308) | Public oracle-fault alerts anyone can follow. **Empty = Chainlink has been healthy**; drills are never published here |
| [OracleAdapter on HashScan](https://hashscan.io/testnet/contract/0x836145c0b8587818dBDc9389a6681490C1B886f1) — `ModeChanged` events | Every drill is public and labelled; only the owner can switch them |

Read a Match Report message: open the topic → any message → the JSON. `"demoMode": true` means a
drill was on; `"approval": "APPROVED" | "AUTO" | "AUTO_EMERGENCY" | "REJECTED" | "TIMEOUT"` says
who decided; `"reasonBy": "llm" | "template"` says who wrote the sentence (the AI never decides).

---

## 2. Run the tests (no keys, no wallet, ~3 min)

```bash
git clone https://github.com/samuraihighlord/Virgil.git && cd Virgil
cd agent && npm install && npm test          # 177 tests, offline
cd ../contracts && npm install && npm test   # 48 tests, local Hardhat chain
cd ../agent && npm run fingerprint           # Virgil's brain fingerprint, from the code
```

Worth reading while they run:
- `agent/src/judge.js` — the four states and their priority (the whole decision in ~150 lines)
- `agent/src/guardrails.js` — the Discipline Rules ($100 / action, $300 / day, review above $50)
- `contracts/contracts/LendingPool.sol` — `guardianBench` and `guardianDeleverage`: the guardian
  can never receive the borrower's funds, can't sell during a drill or at price 0, can't go past the
  borrower's consent (cap, expiry, fingerprint) or act while paused, and a rescue can't lower the score
- `agent/src/earnedPower.js` — limits that drop automatically after a mistake and only the owner can raise
- `specs/SPEC.md` — every number with its reason

---

## 3. See it live (demo video / live session)

The dashboard runs locally next to the agent (it holds testnet keys, so it isn't hosted). In a
live session or the demo video you'll see:

1. **The pitch** — the ball is the loan's health; Virgil's players move with its state; rescues
   are animated and replayable.
2. **Telegram** — link a phone in one scan; get alerts and **Approve / Reject** a VAR Review from
   the chat. `/status`, `/card`.
3. **Try to score on Virgil** — the judge plays the market: preset attacks or a **Custom attack**
   (choose health, Bench, a fake price of ±50%, a zero or stale price, and the order). Virgil's own
   judge predicts its answer before you shoot; then the live Virgil defends on testnet.
4. **Ask the referee (MCP)** — any AI agent can call `price_check` / `loan_status` before it acts:
   `claude mcp add virgil-referee -- node agent/scripts/mcp.js` (read-only, no keys).
5. **Player card** — pack-style reveal of Virgil's real stats (drills and game rounds excluded),
   downloadable as a PNG, plus highlight images of each rescue.

**Try to break it**: the custom attack found a real gap — a fake drop > 10% is a Red Card, where
Virgil used to take no action at all while the pool would still liquidate at the fake price. We
closed it (Red Card Emergency: Bench only, below 1.1, never sells) and document what remains in the
README ("Known limitations"): a fake drop that lands straight below 1.0, or an empty Bench.

---

## What's new vs reused

New: all contracts, the agent, the dashboard, the bot, the game, the spec. Reused: OpenZeppelin,
Hardhat, ethers, the Hedera SDK, public oracles (Chainlink, Supra), SaucerSwap's mainnet pool
(read-only), the mirror node. Full list and AI-use disclosure: [`README.md`](README.md),
[`docs/AI_USAGE.md`](docs/AI_USAGE.md).
