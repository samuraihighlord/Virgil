# AI Usage Log

Built by samuraihighlord with Claude (Anthropic) via Claude Code. The author set the goals and
design decisions, chose between options, ran and approved the live tests, and committed every
change. Claude reviewed and drafted the spec and researched oracles. Specific code contributions
are listed in the table below.

| Date | File(s) | What the AI did |
|------|---------|-----------------|
| 2026-12-02 | (whole repo) | Inspected repo structure; listed what exists vs. the brief; proposed next step. No changes. |
| 2026-12-02 | `specs/SPEC.md` | Reviewed the author's spec v2: flagged fake-low-price liquidation risk, Guardian/Drop Deep conflict, and ambiguities. |
| 2026-12-02 | `specs/SPEC.md` | Drafted spec v3 text from the author's research (oracle addresses, Supra as backup, SaucerSwap order book, HCS limit) plus the review fixes. The author pasted, edited, and committed it. |
| 2026-12-02 | `specs/SPEC.md` | Checked the author's GitHub commits (file name, heading, header lines). No changes. |
| 2026-12-02 | `.gitignore`, `.env.example`, `docs/AI_USAGE.md` | Created on the author's request: secret/build ignores, env variable template (names only, no values), this log. |
| 2026-12-02 | `.env` (local, not committed) | Checked value formats only (never printed secrets); pointed to official sources for oracle addresses. The author filled all values. |
| 2026-12-02 | `specs/SPEC.md` | Showed where oracle values go in §3/§15 and reviewed the author's GitHub edits (table and checkbox fixes). |
| 2026-12-02 | (git) | On request: rebased and pushed; updated `origin` to the renamed repo URL. |
| 2026-12-02 | `.env.example` | Added `HEDERA_JSON_RPC_URL` and `HEDERA_MIRROR_NODE_URL` (names only) on the author's request. |
| 2026-12-02 | (explanation) | Explained the Hedera JSON-RPC relay vs. the mirror node and tested both public testnet endpoints. |
| 2026-12-02 | `specs/SPEC.md` | Oracle adapter design; options with pros/cons for the pool's stale/zero-price handling and scenario F setup; numbers balance check (LTV 75%, liquidation threshold 80%, scenario amounts); drafted §16 robustness (fail closed). |
| 2026-12-03 | `specs/SPEC.md` | While building the judge, identified six ambiguities in the state rules and drafted their resolution in §6/§16 (no-debt handling, unavailable reference, exact boundaries, emergency flag, FROZEN exit, future timestamps). |
| 2026-12-03 | `contracts/contracts/OracleAdapter.sol`, `contracts/contracts/test/MockAggregator.sol`, `contracts/test/OracleAdapter.test.js` | On the author's instructions, wrote the oracle adapter (first for Pyth, then rewritten for Chainlink after Pyth dropped Hedera testnet), its mock feed and tests. |
| 2026-12-03 | `agent/src/judge.js`, `agent/test/judge.test.js` | On the author's instructions, wrote the judge (state classifier) and its tests for demo scenarios A–F, boundaries and the FROZEN exit rule. |
| 2026-12-03 | `agent/src/hcs.js`, `agent/src/matchReport.js`, `agent/src/reporter.js`, `agent/scripts/create-topic.js` | On the author's instructions, wrote the HCS Match Report: topic creation, message builder (< 1024 bytes), durable outbox, and tests. |
| 2026-12-03 | `agent/src/review.js`, `agent/src/status.js`, `agent/src/drills.js`, `dashboard/` | On the author's instructions, wrote the dashboard and VAR Review flow (local server, page, approvals, demo drills) and tests. |
| 2026-12-04 | `dashboard/` | On the author's design (sketch, wordmark, reference images), rebuilt the dashboard: live pitch, state card, animated head, liquid-glass styling. |
| 2026-12-04 | `agent/src/telegram*.js`, `agent/src/notify.js` | On the author's request, wrote the Telegram bot: alerts, VAR Review Approve/Reject buttons, wallet-signed linking with QR; "a Reject sticks" rule after a live test. |
| 2026-12-04 | `agent/scripts/service.js`, `agent/src/lock.js`, `agent/src/demo*.js` | Background service with crash restart, single-instance lock, demo baseline/reset tool; ran scenario D live. |
| 2026-12-04 | `agent/src/game.js`, `agent/src/customAttack.js` | "Try to score on Virgil" game incl. custom attacks; live rounds found a wrong prediction (partial Bench) and a Red Card gap, both reported to the author. |
| 2026-12-04 | `agent/src/referee*.js`, `agent/src/card*.js`, `agent/src/highlight.js` | Public referee feed + track record (SPEC §17), player card, highlight images, card reveal and download. |
| 2026-12-04 | `README.md`, `JUDGES.md` | Updated the README and wrote the judges' guide. |
