> [!NOTE]
> **Historical Archive (EvidenceBudget):** This document records an earlier EvidenceBudget / x402 PoC milestone and is preserved for historical context. For the current **Previa** architecture, deployed Testnet contracts, security remediations, and verification instructions, see the root [`README.md`](../README.md).

# EvidenceBudget — Final Implementation Plan

**Updated:** December 25, 2026  
**Hackathon Deadline:** December 29, 2026 at 20:00 UTC (12:00 PM UTC-8 / PST) — ~4 days, 16 hours remaining  
**Status:** Ready for Approval (no source-code edits started yet)  
**Locked Scope:** **EvidenceBudget — "Wallet + Brain + Payments Ledger"** for **Live Stellar Account / Token / Contract Risk Due Diligence** (plain-English, professional, light theme throughout, with real post-verdict **execution**).

---

## 1. Plain-English Product Loop (Complete End-to-End)

Every user — technical or non-technical — should understand this within 5 seconds:

1. **You provide a target & stakes:** Paste a real Stellar wallet (`G...`), token issuer, or smart contract (`C...`) — or pick 1 of 3 presets — and set *"How much is at stake?"* + *"Max research budget"*.
2. **Free check runs first (`$0.00`):** Live data from **Stellar Horizon & Soroban RPC** checks existence, age, balance, signers, issuer control flags (`auth_required`, `auth_revocable`, `auth_clawback_enabled`), and recent activity.
3. **The Brain decides what to buy (and what to skip):** Only if the free check leaves doubt, EvidenceBudget scores 3 paid `x402` risk probes (*Counterparty Graph `0.05`*, *Issuer & Control Audit `0.15`*, *Deep Historical Scan `0.40`*), **blocks tricks** (price hikes, expired quotes, lookalike payees, duplicate charges), pays **only** when expected value exceeds cost, and **stops early** once the answer is clear.
4. **The Agent actually executes an outcome after the verdict:**
   - **`APPROVE` (Low Risk):** Unlocks a real one-click **Execute Verified Testnet Action** — sends a small capped Testnet payout (e.g., `0.10 USDC` from the Smart Account to the verified address) **AND** adds it to the persistent **Verified Allowlist**, returning a clickable Stellar Expert TX hash.
   - **`ABSTAIN` (Uncertain / Underfunded):** Automatically **pauses execution** and creates a live **Human Review Queue item** — an operator can click *Approve Override* or *Deny* (persisted in SQLite with audit note).
   - **`REJECT` (High Risk):** Automatically **blocks the target** and writes it to a persistent **Blocked Addresses Registry** — trying to pay it again is visibly refused by both app policy and the review gate.
5. **Every payment & saving shows up in the Payments Ledger:** Total settled, total **saved by skipping**, traps blocked, live Testnet transaction links, executed payouts, and downloadable Audit JSON.

*(Full CLI plugin is skipped as approved; a clean 5-line `curl` developer snippet is included in the audit drawer instead.)*

---

## 2. Circle Testnet USDC Deposit Instructions

Current `.env` Smart Account (currently scoped to **`XLM_SAC`**, NOT `USDC_SAC`):
- **Current Smart Account (`C...`):** `CAPOAGF5ZCPD3KNJACFJQP73NCGCH3367C7N2FBOXBTM2SRMHYSUKMLP`
- **Current Provider Payee (`G...`):** `GC6PGNLEWX77MOVKHUV2RNCJCEQRIFMKE3UHIGHI4VMIV7NX75U4E2OJ`
- **Official Testnet USDC Issuer:** `GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5`
- **Official Testnet USDC SAC:** `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA`

**Important requirement:** Receiving Testnet USDC from [faucet.circle.com](https://faucet.circle.com/) requires a **`G...` account with XLM + a `USDC` trustline** to `GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5`. Our existing Smart Account has Rule #1 locked to `XLM_SAC`, and the current payee has no `USDC` trustline.

**Automated setup flow (Phase 1):**
1. Add & run `setup:testnet:usdc` helper creating:
   - A fresh disposable **Funding `G...` address** (Friendbot-funded with XLM + `USDC` trustline added automatically).
   - A fresh **USDC Provider Payee `G...` address** (with `USDC` trustline added automatically).
   - A fresh **OZ `v0.8.0` Smart Account** whose `SpendingLimit` Rule #1 is scoped directly to **`USDC_SAC`** (`CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA`).
2. Paste that **single `G...` Funding address** into [faucet.circle.com](https://faucet.circle.com/) (select **Stellar Testnet** → receive **20 test USDC**).
3. Run `sweep:usdc` to move the 20 USDC into the new Smart Account and switch `.env` to `USDC` (`XLM_SAC` remains the automatic fallback for CI/offline tests).

---

## 3. Light-Theme Design System & Page Blueprint

**Visual Vibe:** **Crisp Editorial Light** (clean, sleek, high-trust fintech feel — not rigid spreadsheet, not dark crypto neon).
- **Palette:**
  - Canvas: `#FAFAF9` / `#F8FAFC`
  - Elevated Cards: `#FFFFFF` with soft layered shadow & `1px #E2E8F0` hairlines
  - Ink: `#0F172A` primary, `#475569` secondary (WCAG AA compliant)
  - Primary Accent: `#2563EB` / `#4F46E5` (calm cobalt/indigo)
  - Semantic Pills: Emerald `#059669` (`Approved` / `Settled` / `Saved`), Amber `#D97706` (`Review` / `Skipped` / `Caution`), Rose `#E11D48` (`Blocked` / `High Risk`)
- **Typography & Motion:** `Inter` / `Plus Jakarta Sans` headings with tight tracking, `IBM Plex Mono` for amounts/hashes (`tabular-nums`), smooth card/progress transitions, responsive down to `360px` with **zero horizontal overflow**.
- **Plain-English Copy Rule:** Keep user-facing labels understandable to non-crypto stakeholders (*"Check Stakes"*, *"Net Value"*, *"Saved by Skipping"*, *"Smart Account Limit"*); keep raw `bps`, `SQLite`, `TOCTOU`, and `stroops` inside the collapsible Developer Details drawer.

### 4 Clean Views

1. **Landing Page (`/`)**
   - Airy light hero: *"We taught AI agents how to spend money. Now we teach them when **not** to."* + 1-line subtitle + **`Try Live Demo`** (primary) + **`See On-Chain Proof`** (outline).
   - Floating side-by-side preview card (`Naive Agent` paid `0.60 USDC` vs `EvidenceBudget` paid `0.20 USDC`, **Saved 67%** + clickable TX badge).
   - 3 concise visual bands:
     - *Why spending caps aren't enough* (Bain: `77%` unexpected agent costs / *only `17%` highly concerned*; BlockRun: `$21–$71` wasted per `$100`).
     - *How it works in 4 steps* (Free Stellar Check → Smart Buy/Skip → Execute Action → Track on Ledger).
     - *Built for Stellar 2026* (OZ `v0.8.0` Smart Accounts + `@x402/stellar` facilitator bugfixes + **Honest Micropayment Economics**: targeting `$0.50–$25+` high-value checks rather than `$0.005` pings).

2. **Live Demo (`/demo`)**
   - Single sleek top control bar: **Paste real Stellar address (`G...` / `C...`)** + optional `Testnet / Mainnet` read-only toggle + **3 preset chips** (*Clean Wallet*, *Risky Token Issuer*, *Price-Hike Trap*) + **Stakes selector** (`Low` / `Medium` / `High`) + **ONE primary CTA: `Run Live Check`**.
   - **Side-by-Side Race (`Always Buy` vs `EvidenceBudget`):** Live step progression, bought/skipped/blocked badges, exact savings percentage, clickable Stellar Expert TX links, optional toggle for `Cheapest First` / `Free Only`.
   - **Open Evidence Memo + Real Action Panel (visible by default):**
     - Untruncated real Horizon/Soroban findings (age, balances, signers, freeze/clawback flags, recent activity).
     - Action Card: `APPROVE` → **"Send Verified 0.10 USDC Payout"** + **"Add to Allowlist"**; `ABSTAIN` → **"Review Queue"** (*Approve Override* / *Block*); `REJECT` → **"Blocked — Prevent Payout"**.
   - **Collapsed Developer Drawer:** Exact integer VOI math inputs, round-numbered evaluation table, raw `HTTP 402` challenge header, **5-line `curl` snippet**, **Export Audit JSON**.

3. **Payments & Benchmark (`/ledger`)**
   - **Agent Payments Ledger (Organizer Idea #4):** Summary KPIs (*Total Settled*, *Saved by Skipping*, *Traps Blocked*, *Pending Reviews*), filterable table of x402 payments & executed payouts, **Allowlist / Blocklist Registry**.
   - **Honest 28-Scenario Benchmark:** Clean KPI strip + bar-integrated comparison table (**zero strawmen**, separate **Money Loss** vs **Value Loss**, non-monotonic pricing scenarios, honest `obsidian-trading` tradeoff).

4. **On-Chain Guard (`/guard`)**
   - Live Smart Account status & rolling `SpendingLimit` meter (clickable Stellar Expert contract link).
   - 3 interactive attack buttons (*Over-Budget Transfer*, *Admin Takeover*, *Unauthorized `approve()`*) — live RPC simulation when Testnet configured, interactive **recorded ledger proof viewer** when unconfigured.
   - **Upstream `@x402/stellar@2.34.0` Contribution** card summarizing the 2 real bugs found and fixed (linking to `TECHNICAL-VALIDATION.md`).

---

## 4. Phased Implementation Plan (~4.5 Days Remaining)

### Phase 1 — Correctness, Security & Benchmark Integrity *(Day 1 — ~6–7 hrs)*
- [ ] **Fix Quote-to-402 TOCTOU binding** (`packages/server/src/orchestrator.ts`): Pin `x402Client` spend controls (`maxAmount`, `payTo`, `asset`, `network`) to the approved quote before signing.
- [ ] **Fix `llmAdapter` bugs** (`packages/engine/src/llmAdapter.ts`, `strategies.ts`, `orchestrator.ts`): Remove duplicate `enhanceDecisionSummary()` call, raise `max_tokens` to `600`, add `GROQ_API_KEY` fallback, log errors cleanly, fix `llmEnhanced` flag. *(Isolated post-decision memo writer only — zero key/policy access.)*
- [ ] **Fix prompt-injection `/g` regex flag** (`packages/shared/src/schemas.ts`).
- [ ] **Tighten `runOnChainEnforcementCheck` error matching** (`packages/stellar/src/smartAccount.ts`) so generic RPC failures cannot false-pass.
- [ ] **Wire `checkAmbiguousPaymentWindow`** to `POST /api/payments/:id/reconcile` (`packages/server/src/app.ts`) so locked `AMBIGUOUS` payments can recover.
- [ ] **Add basic API security hygiene** (`packages/server/src/app.ts`): Configurable CORS origin + rate limit on Testnet-spending & facilitator endpoints.
- [ ] **Fix dynamic HTTP 402 trap handling** (`packages/server/src/providersRouter.ts`).
- [ ] **Honest Benchmark Overhaul** (`packages/engine/src/strategies.ts`, `packages/benchmark/src/`):
  - Equal payment-safety hygiene across all 4 strategies (delete hardcoded `strategy === "evidence_budget"` check in `runner.ts`).
  - Fix `wrongSupplierDelivery` so paid wrong-entity spend counts in `moneyLossStroops`.
  - Separate **Money Loss** vs **Value Loss**.
  - Add **non-monotonic provider pricing scenarios** (pricier high-signal probe beats cheaper noisy probe).
  - Re-run `npm run benchmark` and regenerate `docs/BENCHMARK.md`.
- [ ] **Add `setup:testnet:usdc` + `sweep:usdc` scripts** (`packages/stellar/`) and provide the exact `G...` deposit address for Circle Testnet USDC.

### Phase 2 — Live Stellar Data + Post-Verdict Action Execution *(Day 2 — ~6–7 hrs)*
- [ ] **Live Stellar Free Baseline Service** (`packages/server/src/stellarIntel.ts`): Live Horizon (`Testnet` + optional read-only `Mainnet`) & Soroban RPC lookups for account existence, age, XLM/USDC balances, signers/thresholds, issuer control flags, recent tx/payment burst activity, contract existence.
- [ ] **3 Paid x402 Risk Probes** (`packages/server/src/providersRouter.ts`): Counterparty funding-graph trace (`0.05`), issuer/asset control audit (`0.15`), deep historical behavior scan (`0.40`), plus clearly labeled deterministic trap presets (*Price-Hike Trap*).
- [ ] **Post-Verdict Action Engine & SQLite Registry** (`packages/server/src/db.ts`, `app.ts`):
  - Tables: `action_executions`, `address_registry`.
  - Endpoints: `POST /api/actions/execute` (capped Smart Account payout on `APPROVE`, hard refusal on `REJECT`/blocklisted), `POST /api/actions/review` (resolve `ABSTAIN` queue), `GET /api/ledger` (unified payments + savings + actions + allow/blocklists).
- [ ] **Optional OZ `recipient_guard` check:** Compose on Context Rule #1 if canonical Testnet contract exists (~1–2 hrs max; skip if unavailable).

### Phase 3 — Sleek Light-Theme Landing Page & Redesigned App *(Day 2–3 — ~9–11 hrs)*
- [ ] Implement crisp light-theme design system in `apps/web/src/app/globals.css` & `layout.tsx`.
- [ ] Build **`/`** Landing Page (hero + preview race card + 3 concise story bands).
- [ ] Build **`/demo`** Live Race + Evidence Memo + Real Post-Verdict Action panel + collapsed Dev Audit Trace (`curl` + JSON export).
- [ ] Build **`/ledger`** Agent Payments Ledger + Allow/Blocklist + Honest 28-Scenario Benchmark (fix infinite retry bug, remove duplicate charts, human-readable titles).
- [ ] Build **`/guard`** Soroban On-Chain Guard (Smart Account meter, 3 interactive attack tests + recorded replay fallback, `@x402/stellar` contribution card).
- [ ] Verify WCAG AA contrast, ARIA semantics (`tablist`, `aria-selected`, `aria-expanded`, `role="alert"`), and **0 horizontal overflow** at `360px` / `390px` / `1440px`.

### Phase 4 — Live Deployment, Clean GitHub Repo, Docs & Demo Video *(Day 3–4 — ~6–8 hrs)*
- [ ] Audit `.gitignore` (ensure `.env`, `*.db`, secrets never tracked).
- [ ] `git init`, clean commit, push to public GitHub repository.
- [ ] Deploy `apps/web` + `packages/server` to public HTTPS URLs with rate limiting + pre-funded disposable Testnet Smart Account (`<60s` judge test).
- [ ] Update `README.md` (badges, live URL, screenshots, **real live app TX hashes**, exact `26+ offline + 6 live` test counts, `@x402/stellar` contribution, honest Micropayment Paradox note, `curl` example) and refresh stale headers in `ARCHITECTURE.md`.
- [ ] Record tight **90–115s Demo Video** and run final pre-submission verification before **Dec 29, 20:00 UTC**.

---

## 5. Honest Risk & Trade-Off Mitigations

| Risk | Mitigation |
|---|---|
| Tight 4.5-day clock | Cap live paid probes to fast single-page Horizon/RPC queries if multi-page tracing hits latency/rate limits; keep trap presets deterministic & clearly labeled. |
| Circle USDC faucet delay | Launch smoothly on `XLM_SAC` and swap `.env` to `USDC_SAC` as soon as faucet funds arrive. |
| Public demo drain / fee griefing | Strict per-IP rate limiting (e.g., 5 live Testnet runs/IP/hr), tiny capped payout (`0.10 USDC`), Smart Account rolling `SpendingLimit`. |
| API keys shared earlier in chat | Rotate **Groq** and **OpenRouter** keys after hackathon submission; never commit `.env`. |

---

## 6. Pending Approvals Before Starting Phase 1

1. **Full Plan Approval:** Confirm Phases 1–4 above (including post-verdict **Execute Payout / Review Queue / Blocklist**, **Light-Theme Landing Page + 3 views**, and honest benchmark overhaul).
2. **Default Horizon Network for Live Lookups:** `Testnet` by default with a `Testnet / Mainnet` toggle for *read-only* lookups? *(Recommended: **Yes**.)*
3. **GitHub Repo & Hosting:** Should I run `git init` locally? Confirm preferred repo name and hosting targets (e.g., **Vercel** for `apps/web` + **Render / Railway / Fly.io** for `packages/server`).
4. **Circle Testnet USDC Setup:** Confirm you want me to run the `setup:testnet:usdc` script in Phase 1 and send you the fresh `G...` deposit address for [faucet.circle.com](https://faucet.circle.com/).
