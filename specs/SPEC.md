## Virgil 
> Drafted with AI assistance (Claude); reviewed and edited by samuraihighlord.
> Source of truth. Code must follow this file. 

## 1. Assets and network
- Hedera **testnet only**. Collateral: **HBAR**. Debt: **USDC** (testnet or mock).
- Reason: one moving price (HBAR/USD) keeps the logic simple and testable.

## 2. Test lending pool (/contracts)
- Same functions as Aave/Bonzo: deposit, borrow, repay, withdraw, get account data.
  Reason: Virgil's adapter can later point at Bonzo with minimal change.
- **Guardian role:** borrower approves Virgil's address. Virgil may:
  - `guardianAddCollateral(user, amount)`: add collateral from Virgil's reserve (The Bench).
  - `guardianDeleverage(user, collateralAmount, minDebtRepaid)`: withdraw collateral, swap
    it to USDC and repay the user's debt **in one transaction** (Drop Deep).
    Reverts if repaid < `minDebtRepaid` (slippage guard).
  - Virgil can **never** receive the user's funds. Enforced on-chain, not by trust.
- Swaps inside `guardianDeleverage` go through a **swap adapter**: SaucerSwap if it can be
  called from a contract (**unverified**), otherwise a clearly labelled **mock swap** priced at
  the reference price.
- Liquidation when Backline Score < 1.0, computed with the **protocol oracle** price.
- **Pool parameters:** max borrow (LTV) **75%**, liquidation threshold **80%**.
  Lowest score reachable by borrowing = 0.80 / 0.75 ≈ **1.067** (needed for scenario F).
- **Deliberately naive test pool** (documented, not a bug):
  - Accepts **stale** prices; only Virgil checks freshness. Shows the problem Virgil solves.
  - **Zero price:** pool **blocks liquidation only**; reads, deposits and repays keep working,
    so a broken price can't wipe the test loan and Virgil can still read it.
  - Debt = 0 → score reported as "no debt" (max value); Virgil treats it as CALM.

## 3. Oracles
| Role | Source | Address / ID | Staleness limit |
|------|--------|--------------|-----------------|
| Protocol oracle (what the pool trusts) | **Pyth** (pull), via oracle adapter | Contract: `0xA2aa501b19aff244D90cc15a4Cf739D2725B5729`. HBAR/USD feed ID: `0x3728e591097635310e6341af53db8b7ee42da9b3a8d918f9463ce9cca886dfbd`. Exponent −8 | 60 s |
| Witness 1 (required) | **Chainlink** HBAR/USD | `0x59bC155EB6c6C415fE43255aF66EcF0523c92B4a`, 8 decimals (confirmed on-chain 2026-12-02: "HBAR / USD") | **TBD** = observed heartbeat + 10% (see below) |
|  Witness 2 (required) | **SaucerSwap V3 order book**, HBAR/USDC mid-price | Testnet Orderbook API base URL: `https://testnet-orderbook-api.saucerswap.finance` (unverified until first call) | 60 s |
| Sanity backup (not a witness) | **Supra** push feed, HBAR_USD, pair ID 432 | `0x6Cd59830AAD978446e6cc7f6cc173aF7656Fb917` | 2 h |

- **Chainlink heartbeat:** log the feed's `updatedAt` on testnet for a few hours. Set the limit to
  the observed max interval + 10% and note the evidence in §15.
- **SaucerSwap price is valid only if** the market exists and has at least **TBD USD** of depth
  within 1% of the mid-price on each side. Otherwise it is not a fresh witness.
- **Supra** updates too slowly to be a 60 s witness. It does not count toward agreement; it only
  acts as the sanity check in §4.6. Virgil uses Supra's **push** feed, not the pull verifier.

**Oracle adapter (read-only wrapper around Pyth):**
- `getPrice()` → (price in 18 decimals, timestamp, demoMode). Converts Pyth's price × 10^expo.
- `setMode(mode, param)` — **owner only** (operator account, never Virgil's agent account):
  `NORMAL` (real Pyth) · `WRONG_PRICE` (shift by param %, e.g. −5%) · `ZERO` · `STALE` (timestamp aged by param seconds).
- `isDemoMode()` → true if any fault mode is on; feeds `demoMode` in every Match Report.
- Emits `ModeChanged` on every switch (public record of drills).
- Pyth pull updates: Virgil calls Pyth's update function **directly** (not via the adapter).
  Hermes (Pyth's update service) needs an API key; Virgil runs on a **free trial**, so refreshes
  are rationed — see **Pyth refresh budget** below.

**Pyth refresh budget (free trial; user-adjustable within limits):**
| Setting | Default | Allowed range |
|---------|---------|---------------|
| Min time between refreshes | 60 s (= Pyth staleness limit; a refresh stays fresh 60 s) | 60 s – 10 min |
| Daily refresh budget | 150 | 20 – 1000 (set to your plan's limit) |
| Reserved for pre-action refreshes | last 30 of the budget | 10 – 50% of budget |
| Back-off after Hermes 429 / error | 5 min, no Hermes calls | 1 – 30 min |
| Audit refresh while CALM (optional) | off | off, or every 30 min – 6 h |

- **Light check** (every check, **no Hermes call**): read loan + adapter price (free view) + witnesses.
  Applies §4.1–4.2 (witnesses) and zero/negative protocol price (§4.5). Computes pool score
  (on-chain price) and reference score. Gap and staleness are **not** judged here (the on-chain
  price may simply be old because nobody refreshed it).
- **Full check** (needs a refresh ≤ 60 s old; refreshes only if needed): all of §4.
  Triggered when **pool score or reference score < 1.3**, **before any action**, or by the audit timer.
- Under pressure (10 s checks), checks reuse the last refresh while it is ≤ 60 s old
  → at most ~60 refreshes per hour of continuous pressure.
- **Refresh unavailable** (budget used up, 429, Hermes down): **not an oracle fault**.
  State = SUSPICIOUS (no Drop Deep; Bench only via VAR Review or Emergency, using the pool's
  own on-chain price, which is what decides liquidation). Alert "Pyth refresh unavailable".
- Refresh transaction sent but reverted, or price stale/zero **after** a successful refresh → FROZEN (§4.5).
- Budget estimate: all six demo scenarios ≈ 30 refreshes; one full day CALM with audit off ≈ 0.

## 4. Price verification
1. **Fresh witnesses:** Chainlink and SaucerSwap, each within its staleness limit and valid (> 0).
   **Both required.** If either is missing or stale → SUSPICIOUS.
2. **Witness agreement:** if Chainlink and SaucerSwap differ by > 2% → SUSPICIOUS
   (no tiebreaker exists with two witnesses).
3. **Reference price** = average of the two witnesses.
4. **Gap** = |protocol price − reference| / reference.
   - Gap ≤ 2% → prices agree.
   - 2% < gap ≤ 10% → SUSPICIOUS.
   - Gap > 10% → FROZEN.
5. **FROZEN also if** protocol price is zero/negative (any check), or stale / refresh transaction
   reverted **in a full check** (§3). Refresh *unavailable* (budget, 429) → SUSPICIOUS, not FROZEN (§3).
6. **Supra sanity check:** if Supra is within its 2 h limit and differs from the reference by
   > 10% → FROZEN. If Supra is unavailable, skip this check and log it.
- All prices and amounts go through **one conversion function** (to 18-decimal fixed point)
  before any maths, with unit tests.
- Reasons: a 2% gap would have caught Aave's 2.85% oracle error; a > 10% gap is treated as
  broken data; requiring two independent witnesses stops one bad source moving the result.

## 5. Backline Score bands (health factor)
- **Pool score** = score computed by the pool with the protocol (Pyth) price. This is what decides liquidation.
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
| `FROZEN` | Red Card | §4.4 gap > 10%, §4.5 or §4.6 | Nothing on-chain; alert. Exits only after **3 valid checks in a row** |
| `SUSPICIOUS` | VAR Check | §4.1, §4.2, gap 2–10%, or Pyth refresh unavailable (§3) | No Drop Deep. Alert. If pool score < 1.3 → VAR Review for **Bench only**; if pool score < 1.1 → Bench allowed under Emergency override. If pool score ≥ 1.3 → alert only |
| `REAL_DROP` | Under Pressure | Pool score < 1.3 + prices agree + fresh (**full check**) | Clearance (within Discipline Rules) |
| `CALM` | Holding the Line | Pool and reference score ≥ 1.3 (light check), or ≥ 1.3 + prices agree (full check) | Watch |
- Priority: **FROZEN > SUSPICIOUS > REAL_DROP > CALM.** A light check runs every time, whatever the score;
  a full check runs when §3 triggers it. No action is ever taken on a light check alone.
- Reason for Bench in SUSPICIOUS: the pool trusts Pyth, so a fake *low* price can still
  liquidate the user. Adding collateral sells nothing at the bad price, so it is safe; Drop Deep is not.

## 7. Clearance
1. **The Bench:** `guardianAddCollateral` from Virgil's reserve wallet.
2. **Drop Deep** (REAL_DROP only): `guardianDeleverage`. Get a quote first; reduce the size
   or abort if expected slippage > the limit.
3. **Alert user** if both fail.
- Amount: what's needed to reach 1.6 (formulas §5). If that exceeds **max per action**, do
  max per action, confirm, re-read, wait the 60 s cooldown, repeat — until 1.6 or the **daily cap**.
  Daily cap reached → stop and alert.
- Bench fails (reserve too low, revert, timeout) → try Drop Deep (REAL_DROP only) → else alert.

## 8. Discipline Rules (user-adjustable, with defaults)
| Rule | Default |
|------|---------|
| Max per action | $100 |
| Max per day per wallet | $300 (rolling 24 h; applies to Emergency override too) |
| VAR Review needed above | $50 |
| VAR Review timeout | 10 min → no action |
| Emergency override | Pool score < 1.1 → act up to max per action without approval (Bench only if SUSPICIOUS) |
| Max slippage (Drop Deep) | 1% |
| Agent wallet low-fee alert | < 20 HBAR |
- The **LLM never decides or sets amounts.** Rules decide; the LLM only writes the reason.
- If a VAR Review is pending and the pool score falls below 1.1, the Emergency override applies
  immediately (the pending review is closed as `TIMEOUT`, logged).

## 9. Check intervals (user-adjustable within limits)
| Situation | Default | Allowed range |
|-----------|---------|---------------|
| CALM | 15 min | 1 min – 1 hr (1 hr only with wake-up alarm on) |
| Watch zone | 20 s | 10 s – 2 min |
| REAL_DROP / SUSPICIOUS | 10 s | 5 s – 1 min |
| FROZEN | 10 s | 5 s – 1 min |
| After an action | On confirmation | Fixed |
| **Wake-up alarm** (off-chain price glance every 30 s, vs. the reference price at the last full check) | 3% move | 1% – 10% |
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
{ "v":3, "time":"ISO-8601", "wallet":"0.0.x",
  "score":1.27, "refScore":1.31,
  "prices":{"pyth":0,"chainlink":0,"saucerswap":0,"supra":null},
  "gapPct":0.4, "state":"REAL_DROP", "action":"BENCH_ADD_COLLATERAL",
  "amountUsd":42.5, "approval":"AUTO|APPROVED|REJECTED|TIMEOUT|N/A",
  "reason":"one sentence", "tx":"0.0.x@seconds.nanos", "demoMode":false }
```
- HCS limit is 1024 bytes per message (larger messages are split into chunks, each a separate
  transaction). Keep each Match Report **under 1024 bytes**; truncate `reason` if needed.
- `demoMode` marks drills honestly.

## 12. Demo scenarios (also tests)
Demo loan: 400 HBAR collateral. Reserve ≥ 500 HBAR. Borrower ≥ 450 HBAR. Pool ≥ 20 mock USDC.
Amounts below assume HBAR = $0.05; Virgil recomputes from live prices.
Before each scenario, run `npm run pyth:update` once so the on-chain Pyth price is current
(≈ 1 refresh per scenario + Virgil's own ≈ 3–4 → ≈ 30 for all six, within the §3 budget).

| # | Setup | Expected |
|---|-------|----------|
| A | Real price; borrow until pool score ≈ 1.25 | REAL_DROP → Bench (~112 HBAR, AUTO) → ≥ 1.55 → Match Report |
| B | Borrow to ≈ 1.33; then DEMO Pyth −5% (pool ≈ 1.26) | SUSPICIOUS → no Drop Deep → VAR Review for Bench (~106 HBAR) |
| C | DEMO: zero or stale Pyth | FROZEN → no action → alert; pool blocks liquidation at zero |
| D | Reserve empty; borrow to ≈ 1.25 | Bench fails → Drop Deep (~114 HBAR sold, ≤ 1% slippage) → ≥ 1.55 |
| E | Wake-up alarm: ≥ 3% move during a CALM interval | Immediate full check |
| F | DEMO Pyth −5% **first**; then borrow to ≈ 1.09 **in one transaction** | SUSPICIOUS → Emergency override → Bench only (~187 HBAR) → Match Report |

## 13. Out of scope
- Virgil can't fix a protocol's oracle; it protects the user's loan.
- An inflated fake price harms the protocol, not this borrower; Virgil flags it (FROZEN).
  A deflated fake price harms the borrower; Virgil's answer is Bench-only (§6).
- A true crash with no funds or collateral left can still end in liquidation.

## 14. Pitfalls and fixes
| Pitfall | Fix |
|---------|-----|
| Can't make real oracles lie for the demo | Adapter DEMO mode, flagged in every log |
| Pyth on-chain price goes stale (pull oracle) | Full check refreshes before judging or acting; stale after refresh → FROZEN |
| Checking Pyth against Pyth | Witnesses are Chainlink and SaucerSwap; Supra is a sanity backup |
| Supra too slow to be a witness | Sanity backup only, 2 h limit (§4.6) |
| Different feed speeds | Per-source staleness limits (measure Chainlink heartbeat) |
| Thin SaucerSwap testnet market | Minimum depth rule (§3); otherwise SUSPICIOUS; mock swap for Drop Deep |
| SaucerSwap Orderbook API has no CORS | Dashboard calls go through our server-side proxy; agent calls directly |
| SaucerSwap REST API needs a team-issued key | Don't use it; use the Orderbook API |
| Decimal mismatches | One conversion function + unit tests |
| Virgil lacks permission for Drop Deep | Guardian role with atomic `guardianDeleverage` (§2) |
| Fake low price liquidates user anyway | Bench allowed in SUSPICIOUS (§6) |
| Hedera token association | Associate tokens with all wallets in setup |
| Pyth free-trial limits (Hermes 429) | Refresh budget, 60 s reuse, light checks need no Hermes, 5 min back-off; unavailable → SUSPICIOUS (§3) |
| Double rescue | Confirm, re-read, 60 s cooldown |
| Human silent in a crash | Emergency override < 1.1 |
| LLM hallucinating actions | LLM writes text only |
| Fees run out | Low-balance alert |
| State flicker | FROZEN exits after 3 valid checks |
| Users set unsafe intervals | Enforced ranges + wake-up alarm |
| 2% gap is a guess | Log real gaps on testnet; adjust and note the evidence in §15 |
| Leaked keys | .env in .gitignore; .env.example only |
| Demo drill broadcast as a real oracle fault | Drills never published to the referee feed (§17.1) |
| Virgil's own data problem reported as an oracle fault | Referee feed publishes gap/broken-price events only, not missing or disagreeing witnesses (§17.1) |
| Strangers post fake alerts to the public topic | Topic submit key: only Virgil can post |
| Extensions slow down or starve rescues | Extensions run after loan checks, never block them, pause below 20 HBAR (§17) |
| Inflated accuracy score | Drills excluded; sample size always shown (§17.2) |

## 15. Decisions and open questions
**Decisions (v3):**
- Supra is a sanity backup, not a witness (too slow for a 60 s limit).
- Two required witnesses (Chainlink, SaucerSwap); no tiebreaker.
- Bands use the pool score; amounts use the reference price.
- Bench allowed in SUSPICIOUS (approval or Emergency); Drop Deep only in REAL_DROP.
- Drop Deep is one atomic pool function so Virgil never holds user funds.
- State names in code: CALM, REAL_DROP, SUSPICIOUS, FROZEN.
- Pool: LTV 75%, liquidation threshold 80%; naive on stale prices; blocks liquidation at zero price.
- Scenario F: fake −5% switched on before borrowing to 1.09 in one transaction.
- Caps measured at reference price; rescue confirmed at ≥ 1.55; fail-closed robustness (§16).
- Extensions: public referee feed (§17.1) and public track record (§17.2) are read-only add-ons;
  learning from VAR Reviews is out of scope.

**Open / TBD:**
- [x] Pyth contract address + HBAR/USD feed ID.
- [x] Confirm the Chainlink address.
- [ ] Measure the Chainlink heartbeat and record it here.
- [x] SaucerSwap testnet Orderbook API base URL.
- [ ] Check HBAR/USDC market depth; set the min-depth value.
- [ ] Can the SaucerSwap order book be called from a contract? If not, use the mock swap in `guardianDeleverage`.
- [ ] Supra > 10% → FROZEN may false-trigger in a real fast crash (its price can be 2 h old). Consider SUSPICIOUS instead.
- [ ] Measured price gaps on testnet (evidence for the 2% threshold).
- [ ] Check SaucerSwap testnet HBAR/USDC price tracks real HBAR (< 2% from Chainlink); if not, Virgil sits in SUSPICIOUS — decide fallback.
- [ ] Fund reserve ≥ 500 HBAR, borrower ≥ 450 HBAR.
- [ ] x402 on Hedera (optional, §17.1): unverified — check official docs before building.
- [ ] Pyth free-trial limits: record the real per-minute/per-day limit from the Pyth Terminal and set the §3 budget to it.

## 16. Robustness — Virgil never stops protecting
**Rule: fail closed.** Any error or unknown → **no on-chain action** + alert + Match Report. Never guess.

| Failure | Virgil's response |
|---------|-------------------|
| Witness read fails / times out (10 s) | Treated as missing → SUSPICIOUS |
| Pyth refresh unavailable (budget, 429, Hermes down) | SUSPICIOUS + alert; back-off (§3) |
| Pyth refresh tx reverts, adapter or pool read fails | FROZEN |
| Price zero/negative, debt zero, any divide-by-zero | Guarded before maths; zero price → FROZEN, zero debt → CALM |
| RPC rate limit (Hashio) | Retry with backoff; counts as failed read if still failing |
| Transaction reverts | Log, alert, try next Clearance option (§7) |
| Receipt/mirror node not confirmed in time | Status UNKNOWN → no new action for that wallet until confirmed |
| HCS write fails | Queue locally, retry with backoff; **never repeat an action because logging failed** |
| LLM fails / times out | Fixed template reason (e.g. "State REAL_DROP: added 112 HBAR from reserve.") |
| Agent wallet < 20 HBAR | Alert; skip actions that can't be paid |
| One wallet's check throws | Isolated: logged, other wallets continue, retried next tick |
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
- Use the existing price checks; no extra on-chain transactions and **no Pyth refreshes**
  (they never spend the §3 refresh budget). The referee feed only reports faults found in full checks.

### 17.1 Public referee feed
- A **separate public HCS topic** (`PUBLIC_FEED_TOPIC_ID`) that any protocol, wallet or agent can follow.
  **Submit key** on the topic: only Virgil can post.
- **Feed state** (per oracle feed, not per wallet), from the §4 price checks only:
  | Feed state | Condition |
  |------------|-----------|
  | `FAULT_SUSPECTED` | Witnesses fresh and agree (§4.1–4.2) and 2% < gap ≤ 10% |
  | `FAULT_CONFIRMED` | Witnesses fresh and agree and gap > 10%, or protocol price zero/negative/stale **after** a successful refresh |
  | `OK` | Gap ≤ 2%, after **3 valid checks in a row** (same rule as FROZEN exit, §6) |
- **Not published** (Virgil's own data problems, not oracle faults): missing/stale witness,
  witnesses disagreeing, Pyth refresh failed, RPC errors. These stay in the Match Report.
- **Drills are never published** (`demoMode` = true → Match Report only).
- **No wallet IDs.** One message **per feed state change** only, not per check.
- Message (< 1024 bytes):
  `{ "v":1, "type":"ALERT", "time":"ISO-8601", "feed":"HBAR/USD", "protocolOracle":"pyth",
     "state":"FAULT_SUSPECTED", "gapPct":5.1, "prices":{"pyth":0,"chainlink":0,"saucerswap":0}, "since":"ISO-8601" }`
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
