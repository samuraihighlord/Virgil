## Virgil 
> Drafted with AI assistance (Claude); reviewed and edited by samuraihighlord.
> Source of truth. Code must follow this file. 

## 1. Assets and network
- Hedera **testnet** for every transaction. Collateral: **HBAR**. Debt: **USDC** (testnet or mock).
- **Witness reads may come from Hedera mainnet (read-only, no transactions, no keys).**
  Reason: testnet markets don't track the real HBAR price; mainnet's main HBAR/USDC pool does.
- Reason for one asset pair: one moving price (HBAR/USD) keeps the logic simple and testable.

## 2. Test lending pool (/contracts)
- Same functions as Aave/Bonzo: deposit, borrow, repay, withdraw, get account data.
  Reason: Virgil's adapter can later point at Bonzo with minimal change.
- **The Bench = the borrower's own prepaid rescue buffer, held in the pool** (decision 2026-12-03):
  - `benchDeposit()` (payable): the borrower sets HBAR aside for rescues. It is **not collateral**
    (doesn't change the score) and is **withdrawable any time** with `benchWithdraw(tinybars)` (borrower only).
  - `guardianBench(user, tinybars)`: **guardian only**; moves HBAR from the user's Bench into the
    user's collateral, capped at the Bench balance. The HBAR **never leaves the pool**; allowed in
    every state (it sells nothing, so it is safe even at a suspect price).
  - **Sizing rule:** Bench ≥ **0.75 × debt (USD)** in HBAR — enough for one rescue from 1.0 to 1.6
    (= (1.6 − 1.0) × debt / 0.80), or about two normal rescues (1.25 → 1.6 = 0.4375 × debt).
  - `depositFor(user)` (Aave "onBehalfOf") stays: anyone may add collateral directly (sponsors);
    Virgil no longer needs its own reserve wallet.
- **Guardian role:** borrower approves Virgil's agent address with consent v2 (§18.3:
  `setGuardian(guardian, maxTinybarsPerCall, expiry, fingerprint)`, `revokeGuardian`). Virgil may:
  - `guardianDeleverage(user, tinybarsToSell, minUsdcRepaid, fingerprint)`: sell collateral via the mock swap
    and repay the user's debt **in one transaction** (Drop Deep). Excess USDC is refunded to the user.
  - On-chain guards (Virgil also refuses these): reverts if repaid < `minUsdcRepaid` (slippage),
    if a DEMO drill is active, if price is 0, or if the score would **drop**.
  - Virgil can **never** receive the user's funds. Enforced on-chain, not by trust.
- `liquidate(user)`: anyone, if score < 1.0 — repays all debt, takes collateral worth debt + **5%**.
- **No interest** (demo numbers stay exact). Debt token = **MockUSDC**, a plain ERC-20 with 6 decimals
  (not HTS, so no token association needed). Clearly labelled worthless.
- **Units:** HBAR in **tinybars** inside contracts (8 decimals; Hedera's `msg.value`), price 18 decimals,
  USDC 6 decimals, score 18 decimals. Scripts send value in weibars (× 10^10).
- Swaps inside `guardianDeleverage` go through a **swap adapter**: a clearly labelled **mock swap**
  priced at the protocol (Chainlink) price, because testnet SaucerSwap pools don't track the real
  price. Mock swap applies a configurable fee/slippage so the §7 slippage guard is exercised.
- Liquidation when Backline Score < 1.0, computed with the **protocol oracle** price.
- **Pool parameters:** max borrow (LTV) **75%**, liquidation threshold **80%**.
  Lowest score reachable by borrowing = 0.80 / 0.75 ≈ **1.067** (needed for scenario F).
- **Deliberately naive test pool** (documented, not a bug):
  - Accepts **stale** prices; only Virgil checks freshness. Shows the problem Virgil solves.
  - **Zero price:** pool **blocks liquidation only**; reads, deposits and repays keep working,
    so a broken price can't wipe the test loan and Virgil can still read it.
  - Debt = 0 → score reported as "no debt" (max value); Virgil treats it as CALM.

## 3. Oracles
| Role | Source | Network | Address / ID | Freshness |
|------|--------|---------|--------------|-----------|
| **Protocol oracle** (what the pool trusts) | **Chainlink** HBAR/USD (push), via oracle adapter | testnet | `0x59bC155EB6c6C415fE43255aF66EcF0523c92B4a`, 8 decimals (confirmed on-chain 2026-12-02: "HBAR / USD") | Heartbeat + 10%: **TBD** (measuring; interim **66 min**, see below) |
| **Main witness → reference price** | **SaucerSwap V2** HBAR/USDC pool price (`slot0`) | **mainnet, read-only** | Pool `0xC5B707348dA504E9Be1bD4E21525459830e7B11d` (0.15% fee tier, via V2 factory `0.0.3946833`) | Live: read must succeed within 10 s |
| **Coarse witness** (optional) | **Supra** push feed, HBAR_USD, pair ID 432 | testnet | `0x6Cd59830AAD978446e6cc7f6cc173aF7656Fb917` | ≤ 66 min (1 h frequency + 10%) |

- **Chainlink:** updates when the price moves ~0.5% (observed in our log: three updates, each ±0.5%),
  otherwise on a heartbeat. Its price stays within ~0.5% of market even when its timestamp is old.
  Heartbeat log: max gap so far **44 min** (2026-12-02, 3 updates). Interim limit 66 min assumes a
  1 h heartbeat — replace with measured max gap + 10% and note the evidence in §15.
- **SaucerSwap V2:** price = (sqrtPriceX96 / 2^96)² adjusted for decimals (WHBAR 8, USDC 6; check
  which token is token0). Valid only if the pool is **deep**: it must take **≥ $1,000** of trading
  to move its price by 1% (computed from `liquidity()` and `slot0`). Below that → not valid (§4.1).
  Reason: raw `liquidity()` only counts in-range money and swung 10× in one day (5.13 × 10^14 →
  5.0 × 10^13 while price moved ~4%); depth in USD is stable and readable. Observed 2026-12-03:
  ≈ $56,000 (morning) and ≈ $5,500 (night) per 1%. Faking a 2% move would cost > $2,000.
  First read 2026-12-03: **$0.049965** vs Chainlink $0.04984 (0.25% apart).
  **Two read routes:** the Hashio mainnet relay (≤ 5 s), then Hedera's mainnet mirror node
  `/api/v1/contracts/call` (≤ 5 s) if the relay errors or times out. Token order is verified once and cached.
- **Supra:** testnet settings are **1 h frequency, 5% deviation** (Supra docs), so it can be up to 5%
  off for up to an hour. It is a **coarse** check only (§4.2). `time` is in **milliseconds**;
  `decimals` = 18. Functions: `getSvalue(uint256)` → (round, decimals, time, price).

**Oracle adapter (read-only wrapper around Chainlink):**
- `getPrice()` → (price in 18 decimals, timestamp, demoMode). Converts Chainlink's 8 decimals.
- `setMode(mode, param)` — **owner only** (operator account, never Virgil's agent account):
  `NORMAL` (real Chainlink) · `WRONG_PRICE` (shift by param bps, e.g. −500 = −5%) · `ZERO` ·
  `STALE` (timestamp aged by param seconds).
- `isDemoMode()` → true if any fault mode is on; feeds `demoMode` in every Match Report.
- Emits `ModeChanged` on every switch (public record of drills).
- No refreshes needed: Chainlink and Supra are **push** oracles (no keys, no rate limits).

## 4. Price verification
1. **Main witness required:** SaucerSwap V2 read succeeds and passes the liquidity rule (§3).
   Otherwise → SUSPICIOUS.
2. **Coarse check (Supra):** if Supra is fresh (≤ 66 min) and differs from SaucerSwap by **> 6%**
   (its 5% deviation + 1% margin) → SUSPICIOUS. If Supra is unavailable or stale, skip and log.
3. **Reference price** = SaucerSwap V2 price.
4. **Gap** = |protocol price − reference| / reference.
   - Gap ≤ 2% → prices agree.
   - 2% < gap ≤ 10% → SUSPICIOUS.
   - Gap > 10% → FROZEN.
5. **FROZEN also if** protocol price is zero/negative, or older than its freshness limit (§3).
- All prices and amounts go through **one conversion function** (to 18-decimal fixed point)
  before any maths, with unit tests. Watch Supra's millisecond timestamps.
- Reasons: a 2% gap would have caught Aave's 2.85% oracle error; a > 10% gap is treated as
  broken data; acting needs **two independent sources** to agree (Chainlink feed + SaucerSwap
  market), with Supra as a third, coarse cross-check against a manipulated pool.

## 5. Backline Score bands (health factor)
- **Pool score** = score computed by the pool with the protocol (Chainlink) price. This is what decides liquidation.
- **Reference score** = the same formula with the reference price. Logged for comparison.
- Bands and actions below use the **pool score**. Dollar amounts and caps use the **reference price**.

| Band | Pool score | Behaviour |
|------|------------|-----------|
| Holding the Line | ≥ 1.5 | Watch |
| Watch zone | 1.3 – 1.5 | Watch, dashboard warning |
| Act | < 1.3 | Clearance allowed if prices verified |
| Emergency | < 1.1 | Clearance allowed without VAR Review, up to per-action cap |
| Goal conceded | < 1.0 | Liquidation |
- Target after Clearance: **1.6** (above 1.5 so Virgil doesn't re-trigger on small moves).
- **Formulas** (all in 18-decimal integers, never floats; LT = 0.80, target T = 1.6):
  - Score = (collateral HBAR × pool price × LT) / debt. Debt = 0 → "no debt".
  - **Bench** amount (pool USD) = (T − score) × debt / LT → HBAR = that / **pool price**, rounded **up**.
  - **Drop Deep** collateral to sell (USD) = (T − score) × debt / (T × (1 − slippage) − LT), rounded up.
  - **Caps are checked in USD at the reference price:** amount USD = HBAR amount × reference price.
  - Rescue confirmed if re-read score ≥ 1.55 (tolerance for price moves between quote and receipt).

## 6. States (technical names used in code and logs)
| State (code) | Brand | Condition | Allowed |
|--------------|-------|-----------|---------|
| `FROZEN` | Red Card | §4.4 gap > 10% or §4.5 | Never sell; alert. Only if pool score < 1.1 at a **non-zero** price → Bench under the **Red Card Emergency** (no approval). Otherwise nothing on-chain. Exits only after **3 valid checks in a row** |
| `SUSPICIOUS` | VAR Check | §4.1, §4.2 or gap 2–10% | No Drop Deep. Alert. If pool score < 1.3 → VAR Review for **Bench only**; if pool score < 1.1 → Bench allowed under Emergency override. If pool score ≥ 1.3 → alert only |
| `REAL_DROP` | Under Pressure | Pool score < 1.3 + prices agree + fresh | Clearance (within Discipline Rules) |
| `CALM` | Holding the Line | Pool score ≥ 1.3 + prices agree | Watch |
- Priority: **FROZEN > SUSPICIOUS > REAL_DROP > CALM.** Price checks run on every check, whatever the score.
- **Judge rules in detail** (implemented in `agent/src/judge.js`):
  - **FROZEN also if** the loan (pool) or the protocol price can't be read, or the protocol
    timestamp is > 60 s in the future (broken data).
  - Reference (SaucerSwap) unavailable → gap can't be measured → **SUSPICIOUS** (not FROZEN),
    unless a §4.5 fault already makes it FROZEN.
  - Boundaries: gap exactly 2.00% → agree; exactly 10.00% → SUSPICIOUS; Supra exactly 6.00% → OK.
  - **Allowed actions:** CALM, FROZEN with score ≥ 1.1, or SUSPICIOUS with score ≥ 1.3 → `NONE`;
    SUSPICIOUS 1.1 ≤ score < 1.3 → `BENCH_WITH_REVIEW`; SUSPICIOUS < 1.1 → `BENCH_EMERGENCY`;
    FROZEN < 1.1 with a readable, **non-zero** protocol price and a readable loan → `BENCH_EMERGENCY`
    (zero price, unreadable price or unreadable loan → `NONE`);
    REAL_DROP → `CLEARANCE` (flag `emergency` if < 1.1, so §8 skips VAR Review up to max per action).
  - **No debt:** nothing to protect → allowed `NONE`. The state still reports price faults
    (FROZEN/SUSPICIOUS) for the Match Report and referee feed; otherwise CALM.
  - **FROZEN exit:** a *valid* check = one that would not be FROZEN on its own. While FROZEN,
    Virgil stays FROZEN until 3 valid checks in a row (count shown as 1/3, 2/3); the 3rd one exits
    to whatever state it computes. Any FROZEN-worthy check resets the count to 0.
  - **Band** (for check intervals §9): HOLDING ≥ 1.5 · WATCH 1.3–1.5 · ACT < 1.3 · EMERGENCY < 1.1 · CONCEDED < 1.0.
- Reason for Bench in SUSPICIOUS: the pool trusts Chainlink, so a fake *low* price can still
  liquidate the user. Adding collateral sells nothing at the bad price, so it is safe; Drop Deep is not.
- **Red Card Emergency** (decided 2026-12-04, after the custom game attack found the gap): the
  same is true in a Red Card — the pool liquidates at a stale or > 10%-off price it still trusts.
  So below 1.1 at a non-zero price the Bench may move in without approval (borrower's own HBAR
  into their own loan; caps apply). At a zero price the pool already blocks liquidation, so Virgil
  does nothing. Still not covered: a fake drop that lands straight below 1.0 (a liquidator can act
  before the next check) and an empty Bench. Proven live: −30% fake at 1.50 → 1.05 → Bench → 1.60.

## 7. Clearance
1. **The Bench:** `guardianBench(user, amount)` — moves HBAR from the borrower's own Bench into collateral.
   Amount = smallest of: needed for 1.6 (§5), the Discipline Rules caps, the Bench balance.
2. **Drop Deep** (REAL_DROP only): `guardianDeleverage`. Get a quote first; reduce the size
   or abort if expected slippage > the limit.
3. **Alert user** if both fail.
- Amount: what's needed to reach 1.6 (formulas §5). If that exceeds **max per action**, do
  max per action, confirm, re-read, wait the 60 s cooldown, repeat — until 1.6 or the **daily cap**.
  Daily cap reached → stop and alert.
- Bench empty or fails (revert, timeout) → Drop Deep for the rest (REAL_DROP only) → else alert
  ("Bench low — top up"). A **partial** Bench rescue (Bench too small) is followed, after the 60 s
  cooldown, by Drop Deep **only if the score is still below 1.3** (i.e. still REAL_DROP); if the
  Bench lifted it to ≥ 1.3, Virgil stops there and alerts "top up" (found live 2026-12-04:
  Bench 50 HBAR lifted 1.20 → 1.35, no sale needed).

## 8. Discipline Rules (owner-adjustable within ranges, with defaults; §18.2)
| Rule | Default |
|------|---------|
| Max per action | $100 |
| Max per day per wallet | $300 (rolling 24 h; applies to Emergency override too) |
| VAR Review needed above | $50 |
| VAR Review timeout | 10 min → no action |
| Emergency override | Pool score < 1.1 → act up to max per action without approval (Bench only if SUSPICIOUS or FROZEN; FROZEN needs a non-zero price, §6) |
| Max slippage (Drop Deep) | 1% |
| Agent wallet low-fee alert | < 20 HBAR |
- The **LLM never decides or sets amounts.** Rules decide; the LLM only writes the reason.
  It runs AFTER the decision and any action (model `claude-haiku-5-5`, effort low, 10 s timeout,
  1 retry); its text goes only into the Match Report `reason`, which no decision code reads.
  It receives only the decision facts (no keys, no addresses, no tx hashes). Its sentence is
  published only if it is one line, ≤ 220 characters, and every number in it matches a fact;
  otherwise the template sentence is used (§16).
- If a VAR Review is pending and the pool score falls below 1.1, the Emergency override applies
  immediately (the pending review is closed as `TIMEOUT`, logged).
- **A Reject sticks:** after the borrower rejects a VAR Review, Virgil does not open another one for
  the same kind of situation (same allowed action) for one review timeout (10 min) after the
  "no"; it keeps checking and reports `BLOCKED · REJECTED_RECENTLY`. A different situation asks at
  once; below 1.1 the Emergency override needs no review, so a Reject can't block it. A timeout
  (no answer) is not a Reject. After the 10 min, if still needed, Virgil asks once more with
  fresh numbers. (Found live 2026-12-04: without this, a Reject was re-asked within ~30 s.)
- **Effective limits = the SMALLEST of:** these rules × the Earned Power level multiplier (§18.5),
  and, for Drop Deep, the borrower's on-chain consent (§18.3). Identity features can only make
  limits **tighter**, never looser.

## 9. Check intervals (user-adjustable within limits)
| Situation | Default | Allowed range |
|-----------|---------|---------------|
| CALM | 15 min | 1 min – 1 hr (1 hr only with wake-up alarm on) |
| Watch zone | 20 s | 10 s – 2 min |
| REAL_DROP / SUSPICIOUS | 10 s | 5 s – 1 min |
| FROZEN | 10 s | 5 s – 1 min |
| After an action | On confirmation | Fixed |
| **Wake-up alarm** (SaucerSwap price glance every 30 s, vs. the reference price at the last full check) | 3% move | 1% – 10% |
| **Loan glance** (one pool read every 10 s for wallets not due within 10 s) | band change, drill switched on/off, or pool price older than the freshness limit → check now | Fixed |
- Values outside the ranges are rejected.
- Reasons: long checks when safe save cost; fast checks under pressure prevent
  liquidation; the wake-up alarm catches sudden crashes between long checks.

## 10. Confirmations (Virgil never assumes success)
| Task | Confirmed by |
|------|--------------|
| Loan status | Pool account data |
| Transaction | Receipt = SUCCESS + mirror node |
| Rescue worked | Re-read pool score ≥ 1.55 (§5) |
| Swap fair | Actual result vs quote, within slippage |
| Funds / fees | Mirror node balances |
| Token association | Mirror node token list |
| Approval | Dashboard response within timeout |
| Match Report saved | HCS sequence number + mirror node |

## 11. Match Report (HCS, one message per state change or action)
```json
{ "v":4, "time":"ISO-8601", "wallet":"0.0.x",
  "score":1.27, "refScore":1.31,
  "prices":{"chainlink":0,"saucerswap":0,"supra":null},
  "gapPct":0.4, "state":"REAL_DROP", "action":"BENCH_ADD_COLLATERAL",
  "amountUsd":42.5, "approval":"AUTO|AUTO_EMERGENCY|APPROVED|REJECTED|TIMEOUT|PENDING_REVIEW|N/A",
  "reason":"one sentence", "reasonBy":"llm|template", "tx":"0.0.x@seconds.nanos", "demoMode":false }
```
- HCS limit is 1024 bytes per message (larger messages are split into chunks, each a separate
  transaction). Keep each Match Report **under 1024 bytes**; truncate `reason` if needed.
- `reasonBy` says who wrote the sentence: `llm` or `template` (fallback, §16).
- `demoMode` marks drills honestly.

### 11.1 Alerts and VAR Review on Telegram
- Bot `@Virgil_theloanbot` (optional: `TELEGRAM_BOT_TOKEN`). Messages go **only** to chats linked
  to a watched wallet; unlinked chats get nothing.
- Linking: the borrower signs a challenge with the wallet on the dashboard → one-time code / QR
  (valid 10 min) → taps Start in Telegram. One signature proves the wallet; no keys leave it.
- Sent: state changes, rescues (with a highlight image), alerts (§16), VAR Review with
  **Approve / Reject** buttons (same rules as the dashboard: one use, 10 min, re-judged), start/stop.
  Commands: `/status`, `/card`, `/help`.
- Telegram is a notifier: it never decides. A failed send is logged and never blocks a rescue.

## 12. Demo scenarios (also tests)
Demo loan: 400 HBAR collateral + Bench ≥ 0.75 × debt (≈ 200 HBAR for $12.80). Borrower ≥ 650 HBAR (≥ 660 HBAR free for the dashboard game's baseline: 400 + Bench 210 + fees). Pool ≥ 20 mock USDC.
Amounts below assume HBAR = $0.05; Virgil recomputes from live prices.

| # | Setup | Expected |
|---|-------|----------|
| A | Real price; borrow until pool score ≈ 1.25 | REAL_DROP → Bench (~112 HBAR, AUTO) → ≥ 1.55 → Match Report |
| B | Borrow to ≈ 1.33; then DEMO Chainlink −5% (pool ≈ 1.26) | SUSPICIOUS → no Drop Deep → VAR Review for Bench (≈ 107 HBAR) |
| C | DEMO: zero or stale Chainlink | FROZEN → no action → alert; pool blocks liquidation at zero (score ≥ 1.1; below 1.1 at a stale price → Red Card Emergency, §6) |
| D | Bench empty; borrow to ≈ 1.25 | Bench fails → Drop Deep (~114 HBAR sold, ≤ 1% slippage) → ≥ 1.55 |
| E | Wake-up alarm: ≥ 3% move during a CALM interval | Immediate full check |
| F | DEMO Chainlink −5% **first**; then borrow to ≈ 1.09 **in one transaction** | SUSPICIOUS → Emergency override → Bench only (~187 HBAR) → Match Report |

## 13. Out of scope
- Virgil can't fix a protocol's oracle; it protects the user's loan.
- An inflated fake price harms the protocol, not this borrower; Virgil flags it (FROZEN).
  A deflated fake price harms the borrower; Virgil's answer is Bench-only (§6).
- A true crash with no funds or collateral left can still end in liquidation.

## 14. Pitfalls and fixes
| Pitfall | Fix |
|---------|-----|
| Can't make real oracles lie for the demo | Adapter DEMO mode, flagged in every log |
| Pyth no longer supports Hedera testnet (Core upgrade, Aug 2026) | Protocol oracle is Chainlink (push, no keys) |
| SaucerSwap V3 order book empty/down (testnet 503; mainnet 36% spread) | Use SaucerSwap V2 AMM pool price on mainnet (read-only) |
| SaucerSwap QuoterV2 blacklisted on Hashio mainnet relay | Read pool `slot0` + `liquidity` directly |
| Pool spot price can be pushed by one big trade | Depth minimum: ≥ $1,000 per 1% move (§3); Supra 6% cross-check; Chainlink must also agree within 2% to act |
| Testnet SaucerSwap pools don't track real price | Witness reads from mainnet; Drop Deep uses labelled mock swap (§2) |
| Supra testnet: 5% deviation, 1 h frequency | Coarse check only (6%), optional (§4.2) |
| Supra timestamps in milliseconds | Convert in the one conversion function; unit test |
| Different feed speeds | Per-source freshness limits (measure Chainlink heartbeat) |
| Mainnet relay times out (~1 in 4 reads observed) | Fallback route via the mainnet mirror node (§3); both fail → §16 |
| Loan changes or a stale/drilled price unnoticed during a long CALM interval | Loan glance every 10 s: band change, drill switch or stale price → immediate check (§9) |
| Decimal mismatches | One conversion function + unit tests |
| Virgil lacks permission for Drop Deep | Guardian role with atomic `guardianDeleverage` (§2) |
| Fake low price liquidates user anyway | Bench allowed in SUSPICIOUS (§6) |
| Hedera token association | Test USDC is a plain ERC-20 (no association needed); associate any HTS tokens in setup |
| Tinybars vs weibars (Hedera value units) | Contracts use tinybars; scripts × 10^10; checked by the pool smoke test |
| Double rescue | Confirm, re-read, 60 s cooldown |
| Human silent in a crash | Emergency override < 1.1 |
| LLM hallucinating actions | LLM writes text only |
| Fees run out | Low-balance alert |
| State flicker | FROZEN exits after 3 valid checks |
| Users set unsafe intervals | Enforced ranges + wake-up alarm |
| 2% gap is a guess | Log real gaps; adjust and note the evidence in §15 |
| Leaked keys | .env in .gitignore; .env.example only |
| Demo drill broadcast as a real oracle fault | Drills never published to the referee feed (§17.1) |
| Virgil's own data problem reported as an oracle fault | Referee feed publishes gap/broken-price events only, not witness failures (§17.1) |
| Strangers post fake alerts to the public topic | Topic submit key: only Virgil can post |
| Extensions slow down or starve rescues | Extensions run after loan checks, never block them, pause below 20 HBAR (§17) |
| Inflated accuracy score | Drills excluded; sample size always shown (§17.2) |
| ENS lives on Ethereum; Hedera contracts can't read it | Consent is ENFORCED in the Hedera pool (§18.3); ENS only mirrors it |
| ENS/Sepolia RPC down during a crash | ENS is never on the rescue path; outage pauses publishing only (§18.1) |
| Hacked agent writes a fake track record to raise its limits | Levels can only go DOWN automatically; raising needs the owner (§18.5) |
| Rewording the LLM prompt pauses every consent | Fingerprint covers decision code + numbers only (§18.4) |
| Self-tuning variants change rules live | Evolution loop is offline backtest only (§18.6) |

## 15. Decisions and open questions
**Decisions (v4):**
- Protocol oracle = Chainlink (Pyth dropped Hedera testnet). Adapter wraps Chainlink.
- Reference = SaucerSwap V2 HBAR/USDC pool price, read from mainnet (read-only).
- Supra = optional coarse check (6%); its testnet feed is too slow/coarse for the 2% rule.
- Bands use the pool score; amounts use the reference price.
- Bench allowed in SUSPICIOUS (approval or Emergency); Drop Deep only in REAL_DROP.
- Drop Deep is one atomic pool function so Virgil never holds user funds; swap is a labelled mock.
- The Bench = the borrower's prepaid buffer in the pool (`benchDeposit`/`benchWithdraw`/`guardianBench`), sized ≥ 0.75 × debt; Virgil holds no reserve; no interest; MockUSDC is a plain ERC-20; Drop Deep has on-chain
  guards (no drill, no zero price, score can't drop); `liquidate` with 5% bonus.
- State names in code: CALM, REAL_DROP, SUSPICIOUS, FROZEN.
- Pool: LTV 75%, liquidation threshold 80%; naive on stale prices; blocks liquidation at zero price.
- Scenario F: fake −5% switched on before borrowing to 1.09 in one transaction.
- Caps measured at reference price; rescue confirmed at ≥ 1.55; fail-closed robustness (§16).
- Identity layer (§18): consent enforced on Hedera, ENS as mirror/discovery, ENS outage never
  blocks rescues, Earned Power down-only, fingerprint = decision code + numbers, evolution = backtest only.
  Built after the core (Match Report, run loop, dashboard, README).
- Extensions: public referee feed (§17.1) and public track record (§17.2) are read-only add-ons;
  learning from VAR Reviews is out of scope.

**Open / TBD:**
- [x] Confirm the Chainlink address.
- [ ] Measure the Chainlink heartbeat and record it here (so far: max gap 44 min, 3 updates, 2026-12-02).
- [x] SaucerSwap price tracks real HBAR: V2 mainnet $0.049965 vs Chainlink $0.04984 (0.25%), 2026-12-03.
- [ ] Re-check the SaucerSwap depth minimum ($1,000 per 1%) after a few days of readings.
- [ ] Measured price gaps (evidence for the 2% threshold).
- [x] Bench funding decided: borrower's prepaid Bench in the pool (no Virgil reserve). Borrower ≥ 650 HBAR for the demo.
- [ ] x402 on Hedera (optional, §17.1): unverified — check official docs before building.
- [ ] ERC-8004 deployment on Hedera testnet: unverified. If none, use HCS-14 agent identity (§18.7).
- [ ] ENS network for the demo (Sepolia vs mainnet) and parent name `virgil.<yourname>.eth`.
- [ ] ENS subnames on-chain (NameWrapper) vs off-chain (CCIP-read): unverified tooling — decide before §18.2.

## 16. Robustness — Virgil never stops protecting
**Rule: fail closed.** Any error or unknown → **no on-chain action** + alert + Match Report. Never guess.

| Failure | Virgil's response |
|---------|-------------------|
| SaucerSwap read fails / times out (10 s) / low liquidity | Treated as missing → SUSPICIOUS |
| Supra read fails or stale | Skip the coarse check, log it |
| Adapter or pool read fails | FROZEN |
| Price zero/negative, debt zero, any divide-by-zero | Guarded before maths; zero price → FROZEN, zero debt → allowed NONE (§6) |
| RPC rate limit (Hashio, testnet or mainnet) | Retry with backoff; counts as failed read if still failing |
| Transaction reverts | Log, alert, try next Clearance option (§7) |
| Receipt/mirror node not confirmed in time | Status UNKNOWN → no new action for that wallet until confirmed |
| HCS write fails | Queue locally, retry with backoff; **never repeat an action because logging failed** |
| LLM fails / times out | Fixed template reason (e.g. "…Virgil added 112 HBAR from your Bench…") |
| Agent wallet < 20 HBAR | Alert; skip actions that can't be paid |
| One wallet's check throws | Isolated: logged, other wallets continue, retried next tick |
| ENS / Sepolia RPC unreadable | Publishing to ENS paused + alert; **rescues unaffected** (§18.1) |
| Consent missing, expired, revoked or fingerprint mismatch | No Drop Deep (contract refuses too); Bench still allowed; alert borrower (§18.3) |
| Defender paused by the Captain | Allowed `NONE` for that wallet + alert (§18.3) |
| Unexpected error anywhere | Caught at loop level and by process-level handlers; loop continues |
| Process dies anyway (power, OS) | Process manager restarts it |

- **Saved state** (on disk, written after every change): daily spend, cooldowns, pending reviews,
  FROZEN valid-check counter, unconfirmed transactions, unsent HCS messages,
  referee-feed state and pending track-record follow-ups (§17).
  On restart: load state, **re-read every loan before any action**.
- **Startup is the only allowed exit:** invalid config or ranges (§9) → refuse to start with a clear message.
- Drop Deep is atomic on-chain (§2), so no half-finished rescue can exist.

## 17. Extensions (built after the must-haves)
**Golden rule: extensions only read and publish. They never change a state, an action, an amount,
a threshold or a Discipline Rule.** If an extension fails, the rescue loop carries on untouched.
- Run **after** each tick's loan checks, never before or in between; failures are logged and retried (§16).
- **Pause when the agent wallet is below 20 HBAR** — rescue fees come first (§8).
- Use the existing price checks; no extra on-chain transactions (one price-only read for §17.2).

### 17.1 Public referee feed
- ✅ Built: topic `0.0.11734308` (with the §17.2 track record).
- A **separate public HCS topic** (`PUBLIC_FEED_TOPIC_ID`) that any protocol, wallet or agent can follow.
  **Submit key** on the topic: only Virgil can post.
- **Feed state** (per oracle feed, not per wallet), from the §4 price checks only:
  | Feed state | Condition |
  |------------|-----------|
  | `FAULT_SUSPECTED` | Main witness valid (§4.1), coarse check passed (§4.2), and 2% < gap ≤ 10% |
  | `FAULT_CONFIRMED` | Main witness valid and coarse check passed, and gap > 10%; or protocol price zero/negative/stale |
  | `OK` | Gap ≤ 2%, after **3 valid checks in a row** (same rule as FROZEN exit, §6) |
- **Not published** (Virgil's own data problems, not oracle faults): SaucerSwap read failure or
  low liquidity, Supra disagreement, RPC errors. These stay in the Match Report.
- **Drills are never published** (`demoMode` = true → Match Report only).
- **No wallet IDs.** One message **per feed state change** only, not per check.
- Message (< 1024 bytes):
  `{ "v":1, "type":"ALERT", "time":"ISO-8601", "feed":"HBAR/USD", "protocolOracle":"chainlink",
     "state":"FAULT_SUSPECTED", "gapPct":5.1, "prices":{"chainlink":0,"saucerswap":0,"supra":null}, "since":"ISO-8601" }`
- Optional: x402 paid access to alerts (**unverified on Hedera**, §15).

### 17.2 Public track record
- **10 min** after each published `FAULT_SUSPECTED`/`FAULT_CONFIRMED`, Virgil does one
  price-only read (witnesses + adapter view; no transaction) and records a verdict:
  | Verdict | Condition (r = reference at event, p = protocol price at event, r' = reference now) |
  |---------|------|
  | `CORRECT` | r' within 2% of r, and not within 2% of p — witnesses held; protocol was the outlier |
  | `FALSE_ALARM` | r' within 2% of p, and not within 2% of r — protocol was right; witnesses lagged |
  | `UNRESOLVED` | Both, neither, or data unavailable |
- Verdict posted to the referee topic: `{ "v":1, "type":"VERDICT", "eventTime", "verdict", "gapPct" }`.
- Dashboard: **"Call accuracy: X% (n = N)"** = CORRECT / (CORRECT + FALSE_ALARM). UNRESOLVED shown
  separately. **Drills are never counted.** With n < 5, show "not enough data yet".
- Verdicts never feed back into thresholds or rules (no self-tuning).

## 18. Identity, consent and trust (built after the core)
**Isolation rule: nothing in §18 is on the rescue path except the on-chain consent and pause in the
Hedera pool (§18.3), and those can only make Virgil do LESS.** States, thresholds, formulas, the
Bench/Drop Deep order and every number in §3–§12 are unchanged. If any §18 feature fails, Virgil
keeps protecting loans exactly as before and alerts.

### 18.1 ENS names (discovery only)
- Parent `virgil.<yourname>.eth` (lead agent). Subnames: `d<n>.virgil…` one per guarded loan
  (created when a borrower opts in), `referee.virgil…` (§17.1 alert feed), `captain.virgil…` (risk agent).
- Text records (informational mirrors, never read by the decision loop):
  `agent-context` (what Virgil does), `mcp` (endpoint, when built), `hedera-account`,
  `hcs-match-report`, `hcs-referee`, `payment` ("HBAR or USDC on Hedera"), `fingerprint`,
  `level`, `consent` (mirror of §18.3), `registry` (§18.7).
- **ENS unreadable or write fails → publishing paused + alert. Never blocks a rescue.**
  Reason: ENS lives on Ethereum; tying rescues to an Ethereum RPC adds a new way to get liquidated.
- Subnames are labels: one agent process and one agent key serve all defenders.

### 18.2 Who can change what
| Item | Who | Where enforced |
|------|-----|----------------|
| Limits, consent rules, fingerprint, level raise | **Owner (you)** only | Hedera pool / agent config (signed by owner) |
| Consent (per loan) | **That borrower** only (grant, revoke) | Hedera pool (§18.3) |
| Pause / unpause a defender | **Captain** (owner-controlled for now) | Hedera pool (§18.3) |
| Track record, level DOWN, ENS mirrors | Agent | Off-chain + ENS records (informational) |
- A hacked agent key can't raise limits, extend consent or unpause itself: none of those are agent-writable on Hedera.

### 18.3 Consent v2 — enforced in the Hedera pool (contract change)
- `setGuardian(guardian, maxTinybarsPerCall, expiry, fingerprint)` replaces today's `setGuardian(guardian)`;
  `revokeGuardian()` unchanged. Signed by the borrower's own transaction = their consent.
- `guardianDeleverage` additionally **reverts** if: consent expired, `tinybarsToSell > maxTinybarsPerCall`,
  the agent's declared fingerprint ≠ consented fingerprint, or the guardian is paused.
- `pauseGuardian(guardian)` / `unpauseGuardian` — Captain/owner only.
- **The Bench needs no extra consent**: depositing into your Bench is itself consent for it to be used
  as collateral, and `guardianBench` can only move it into your own loan. So with no/expired consent v2
  Virgil can still rescue by Bench (needs only `setGuardian`); it just can't sell collateral.
- Paused defender → allowed `NONE` (a deliberate human stop; alert says so).
- Balance check: demo consent `maxTinybarsPerCall` = **1,000 HBAR** (scenario D sells ~113 HBAR);
  if a rescue needs more, Drop Deep is capped and repeated after the 60 s cooldown (§7), same as the USD caps.
- Honest limit: the contract can only check the fingerprint the agent *declares*. It pauses a new
  version cleanly; it can't prove what code a hacked key is running. The real protections stay:
  consent cap, expiry, revoke, pause, and the existing guards (no drill, no zero price, score can't drop).

### 18.4 Brain fingerprint
- `fingerprint = keccak256(git commit of agent/src/{judge,planner,guardrails,actions}.js + SPEC numbers in config.js + RULES)`.
- LLM model and prompt are published in ENS as information but are **not** in the fingerprint
  (the LLM never decides, §8; rewording a sentence must not pause every consent).
- New fingerprint → Virgil refuses Drop Deep for loans consented to the old one (contract refuses too)
  and alerts those borrowers to re-approve. Bench continues.

### 18.5 Earned Power (down-only automatic)
| Level | Max per action | Max per day | How reached |
|-------|---------------|-------------|-------------|
| Veteran | $200 | $600 | **Owner only** |
| Starter (default) | $100 | $300 | Start level; owner can restore |
| Rookie | $50 | $150 | **Automatic** after a failed/unconfirmed rescue or a `FALSE_ALARM` verdict (§17.2) |
- Levels only go **down** automatically. Going up always needs the owner. VAR Review threshold stays $50.
- Balance check: every demo action is $5–$10, under Rookie limits, so a demotion never breaks a demo.
- This is the one sanctioned exception to §17's "never change a threshold", and it can only tighten.

### 18.6 Evolution loop — offline backtest only
- Variants with different settings are compared **offline** on recorded prices (Match Report history).
  They never control funds, never change live rules, never change the live fingerprint.
- Results may be published as a report; adopting a variant = owner changes settings → new fingerprint → re-consent.

### 18.7 Registry link
- Each name links to Virgil's entry in an on-chain agent registry: **ERC-8004 on Hedera testnet if an
  official deployment exists (unverified)**, else Hedera's **HCS-14** agent identity. Two-way: the
  registry entry points to the ENS name; the ENS `registry` record points to the entry.

### 18.8 Build order (after the core)
1. ✅ Consent v2 + pause in the pool (redeployed 2026-12-04; scenarios A and D and pause/unpause re-run live).
2. ✅ Fingerprint + Earned Power in the agent (pure functions, tested). Demotion counts a failed or
   unconfirmed rescue, not a partial one (small Bench or a cap: the plan working as designed).
   Owner level changes are signed by the owner key and verified by the agent.
3. ENS parent + records + one defender subname + consent mirror.
4. Registry link (after verifying ERC-8004 vs HCS-14).
5. Evolution backtest (optional, stretch).
