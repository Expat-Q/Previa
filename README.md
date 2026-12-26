# Previa

> **Most agent wallets only ask "Can I afford this?"**
> **Previa asks "Should I do this at all?" — and enforces the answer on-chain.**

**Previa is a policy-controlled risk gate for AI agents on Stellar.** Before any agent executes a `SEND` or `SWAP`, Previa evaluates live counterparty, asset, and liquidity telemetry, runs a deterministic policy engine, and routes the transaction to one of three outcomes: **Approve & Execute**, **Block & Blocklist**, or **Pause for Human Approval**.

---

## 1. Supported Transaction Types

| Action | Execution Mechanism | On-Chain & Atomic Protections |
|---|---|---|
| **`SEND`** | **OpenZeppelin `v0.8.0` Soroban Smart Account** (`executeVerifiedPayout`) | Enforced on-chain by `SpendingLimit` (`CC3CEY…NYPA5`) + `Ed25519Verifier` (`CAAVTM…IHKN4`) — caps daily spend, restricts calls to `transfer()` on the scoped SAC token, and rejects admin escalation (`add_signer`) via `__check_auth`. |
| **`SWAP`** | **Classic Stellar SDEX** (`Operation.pathPaymentStrictSend` via `executeSdexSwap`) | Quoted via Horizon `/paths/strict-send` (`getSwapQuote`), protected on-ledger by exact integer-stroops `destMin` (`minBuyStroops` from `calculateMinBuyStroops`), with automatic trustline creation (`ensureTrustlineIfNeeded`). |

---

## 2. The 5-Step Transaction Risk Gate

Every agent transaction submitted to `POST /api/transactions/scan` (`scanAndProcessTransaction`) passes through five deterministic stages:

1. **Intent (`INTENT_VALIDATED`)** — Validates `TransactionScanRequestSchema` (`SEND` or `SWAP`, source/destination assets, integer stroops amount, optional `maxSlippageBps`).
2. **Quote (`QUOTE_OBTAINED`, `SWAP` only)** — Queries Horizon `/paths/strict-send`, computes `minBuyStroops = (expectedBuyStroops * (10000n - BigInt(maxSlippageBps))) / 10000n`, and pins a 120-second quote expiry (`expiryUnix`).
3. **Risk (`RISK_ASSESSMENT_PENDING`)** — Fetches live Stellar telemetry (`fetchStellarIntel`: Horizon, Soroban RPC, SEP-1 `stellar.toml`, StellarExpert Directory, SDEX/AMM depth) and runs `evaluateTransactionRisk` (`packages/engine/src/riskEngine.ts`) to emit a `RiskReport` with `hardRedFlag`, `ambiguityBps`, `verified`, and `missingSignals`.
4. **Policy (`POLICY_EVALUATION_PENDING`)** — Evaluates `evaluateTransactionPolicy` (`packages/server/src/policy.ts`) in strict precedence order:
   - **9 Hard-Reject (`BLOCK` → `REJECT`) rules:** `AGENT_PERMISSION_EXPIRED`, `BLOCKLISTED_TARGET`, `HARD_RISK_VIOLATION`, `CLAWBACK_ASSET_BLOCKED`, `UNFUNDED_DESTINATION`, `PER_TX_CAP_EXCEEDED`, `DAILY_CAP_EXCEEDED`, `INSUFFICIENT_BALANCE`, `HARD_SLIPPAGE_EXCEEDED`.
   - **3 Human-Escalation (`ESCALATE` → `REQUIRE_HUMAN_APPROVAL`) rules:** `EXCEEDS_HUMAN_THRESHOLD`, `MISSING_RISK_METADATA`, `UNVERIFIED_ASSET_REVIEW`.
   - **Autonomous Pass:** `APPROVE` only when all 12 checks pass.
5. **Approve / Block / Human Approval:**
   - **`APPROVE`** → Executes on-chain (`executeVerifiedPayout` or `executeSdexSwap`), allowlists the target, and records an `ExecutionReceipt`.
   - **`REJECT`** → Cancels execution (`CANCELLED`), records the block reason, and blocklists high-risk targets.
   - **`REQUIRE_HUMAN_APPROVAL`** → Pauses in `AWAITING_HUMAN_APPROVAL` with a 300-second `ApprovalRequest` bound to a SHA-256 `approvalDigest` (`computeApprovalDigest`), resolved via `POST /api/approvals/:id/decide`.

---

## 3. Honest Transparency

- **Testnet `USDC/AQUA` Liquidity:** Stellar Testnet lacks native `USDC/AQUA` SDEX/AMM liquidity. Live Testnet swaps execute `USDC ↔ XLM` or `XLM → AQUA`, while `USDC → AQUA` quotes gracefully fall back to live **Mainnet Horizon** `/paths/strict-send` reference paths explicitly labeled `source: "mainnet_reference_quote"`.
- **`SpendingLimit` Scope:** OpenZeppelin `v0.8.0` `SpendingLimit` enforces `transfer()` only on-chain (covering `SEND` payouts and `x402` USDC settlements). Classic SDEX swaps (`pathPaymentStrictSend` via `executeSdexSwap`) are gated off-chain by our deterministic Policy Engine and enforced on-ledger via atomic `destMin` slippage bounds.
- **Supporting & Archived Components:**
  - **Smart-Account-Aware `@x402/stellar` Facilitator (`packages/stellar/src/facilitator.ts`):** Remains mounted and reusable — solves two upstream `@x402/stellar@2.34.0` bugs (raising the `50,000`-stroop fee ceiling and filtering `spending_limit_enforced` events from the Smart Account, `SpendingLimit`, and `Ed25519Verifier`).
  - **Archived 28-Scenario VOI Benchmark (`packages/benchmark`):** Retained for reproducibility (`npm run benchmark` — `96.4%` accuracy / `27/28`, `0` unnecessary buys, `0` budget violations).

---

## 4. Verified Live Stellar Testnet Contracts & TX Proofs

| Artifact / Proof | Verified Testnet Identifier |
|---|---|
| Canonical OZ `v0.8.0` Smart Account WASM | `c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1` |
| Canonical OZ `SpendingLimit` Policy | [`CC3CEYQAP6NPNFIYSWL5MVZRCPJZGWX4XO7WDEJOUVGO2FZX5OONYPA5`](https://stellar.expert/explorer/testnet/contract/CC3CEYQAP6NPNFIYSWL5MVZRCPJZGWX4XO7WDEJOUVGO2FZX5OONYPA5) |
| **Custom Rust `SwapGuardPolicy` Contract** | [`CBJZALG7S36FPI7RISUHVFUD46QYVONEJRFDTPQXBKUX5EPCAP3M7T5L`](https://stellar.expert/explorer/testnet/contract/CBJZALG7S36FPI7RISUHVFUD46QYVONEJRFDTPQXBKUX5EPCAP3M7T5L) (Deploy TX [`ee6c6159…88930`](https://stellar.expert/explorer/testnet/tx/ee6c6159e164147f49f629f4b190ea115c59f0b8155c15a9d2334477dff88930)) |
| **Testnet Clawback-Enabled Issuer (`AUTH_CLAWBACK_ENABLED`)** | [`GDYD5D2GMI2JAEVIWLI3QTQ2US76QIXWYMQ5MMR3ZGLFXZO32ARULUYD`](https://stellar.expert/explorer/testnet/account/GDYD5D2GMI2JAEVIWLI3QTQ2US76QIXWYMQ5MMR3ZGLFXZO32ARULUYD) (Flag TX [`8b741086…b77578`](https://stellar.expert/explorer/testnet/tx/8b7410865ce466ea0b0491059cbc25cf07f7c5b749a9ea798d9d5edc2bb77578)) |
| Canonical `Ed25519Verifier` | [`CAAVTMCBXEIBPR64EAASKFXERVPYFZA2JYP5A3BG6PESWEFUJX5IHKN4`](https://stellar.expert/explorer/testnet/contract/CAAVTMCBXEIBPR64EAASKFXERVPYFZA2JYP5A3BG6PESWEFUJX5IHKN4) |
| Verified USDC-Scoped Smart Account (`100.0 USDC` limit) | [`CATY2JNOVHI6BTRREFWXVPXZPXA6WRB2XGMHLBX7YNCVOA2EC372QNYY`](https://stellar.expert/explorer/testnet/contract/CATY2JNOVHI6BTRREFWXVPXZPXA6WRB2XGMHLBX7YNCVOA2EC372QNYY) |
| Verified XLM Demo Smart Account | [`CAPOAGF5ZCPD3KNJACFJQP73NCGCH3367C7N2FBOXBTM2SRMHYSUKMLP`](https://stellar.expert/explorer/testnet/contract/CAPOAGF5ZCPD3KNJACFJQP73NCGCH3367C7N2FBOXBTM2SRMHYSUKMLP) |
| **Live x402 `0.05 USDC` Identity Probe (Ledger `6430055`)** | [`31499e12…0e6fc0d5`](https://stellar.expert/explorer/testnet/tx/31499e126ed4822a30929a161aed3b6493908e9a7fe9aa32c78579da0e6fc0d5) |
| **Live x402 `0.15 USDC` Compliance Probe (Ledger `6430057`)** | [`9710d6ca…642b78e1`](https://stellar.expert/explorer/testnet/tx/9710d6ca20c51714ca6acc5cc19e518b6dedc3911cd5f1432283e54e642b78e1) |
| **Live Post-Verdict `0.10 USDC` Verified Payout (Ledger `6430058`)** | [`3ce04c89…20e1f313`](https://stellar.expert/explorer/testnet/tx/3ce04c89ac3dcb0bca83a4142afd5084de0be0aa5ff46c77c3700cc220e1f313) |
| Live XLM PoC Settlement Proof (Ledger `6370151`) | [`18102f6e…8b6db5f`](https://stellar.expert/explorer/testnet/tx/18102f6e825f34e506fbe914b5b36ea4631c9cbd737ac0e9765c383f68b6db5f) |
| Live Enforcement Suite (Overspend, Bypass, `approve()`, `add_signer()`, Replay) | **6/6 verified** rejected on-chain (`HostError: Error(Auth, InvalidAction)`) via `RUN_LIVE_STELLAR_TESTS=1 npm run test:stellar` |

---

## 5. Quickstart & Route Map

**Prerequisites:** Node.js `>= 22.13` (uses built-in `node:sqlite`), npm `>= 10`.

```bash
# 1. Install dependencies & build all workspace packages
npm install
npm run build

# 2. Run all 64 offline unit, policy, security, ACID persistence, and benchmark tests
npm test

# 3. Start API server (port 4000) and Next.js web UI (port 3000)
npm run dev:server   # Terminal 1
npm run dev:web      # Terminal 2
```

### Web Route Map (`http://localhost:3000`)

| Route | Purpose |
|---|---|
| `/` | Landing page, positioning, and interactive Signed Evidence Memo |
| `/gate` | **Transaction Risk Gate** — submit `SEND` or `SWAP` intents, preview quotes, inspect the 5-step risk & policy trace, and resolve human approvals |
| `/policy` | **Policy & On-Chain Guard** — edit `PolicyConfig` bounds (synced with on-chain `SpendingLimit` ceiling) and run live on-chain attack proofs (`overspend`, `admin_escalation`, `unauthorized_method`) |
| `/activity` | **Activity & Audit Ledger** — unified transaction intents, execution receipts, Stellar Expert TX links, and address allowlist/blocklist registry |

### Enable Live Stellar Testnet Smart Account (Optional)

```bash
# Option A: Instant XLM SAC Smart Account (Friendbot-funded)
npm run setup:testnet

# Option B: Circle Testnet USDC Smart Account
npm run setup:testnet:usdc
npm run sweep:usdc

# Run the live 6-case Stellar Testnet Smart Account + x402 + Replay suite
RUN_LIVE_STELLAR_TESTS=1 npm run test:stellar
```

---

## 6. Automated Test Coverage (`64` Offline + `8` Stellar Offline + `6` Live Testnet)

- `@evidencebudget/shared`: **7/7** (stroops math, global `/g` prompt-injection sanitization, `STELLAR_ASSETS`, `TransactionScanRequestSchema`, strict domain schemas)
- `@evidencebudget/engine`: **21/21** (VOI/NVOI/ROI math, optimal stopping, LLM fallback, and 9 `evaluateTransactionRisk` fail-closed & telemetry tests)
- `@evidencebudget/server`: **32/32** (11 `evaluateTransactionPolicy` matrix tests, 15 security/ACID/reconciliation tests, 6 `scanAndProcessTransaction` & `/api/approvals` integration tests)
- `@evidencebudget/benchmark`: **4/4** (28 balanced scenarios, ground-truth isolation, equal safety hygiene)
- `@evidencebudget/stellar`: **8** offline tests (`ScMap` canonical order, `calculateMinBuyStroops`, `getSwapQuote` Testnet/Mainnet fallback, `reconcileHorizonTransaction`) + **6/6** live Stellar Testnet Smart Account & replay tests

---

## 7. Documentation Index

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) · [docs/SECURITY.md](docs/SECURITY.md) · [docs/DEMO-SCRIPT.md](docs/DEMO-SCRIPT.md)
- [docs/RESEARCH.md](docs/RESEARCH.md) · [docs/COMPETITORS.md](docs/COMPETITORS.md) · [docs/BENCHMARK.md](docs/BENCHMARK.md)
- [docs/TECHNICAL-VALIDATION.md](docs/TECHNICAL-VALIDATION.md) · [docs/IMPLEMENTATION-PLAN.md](docs/IMPLEMENTATION-PLAN.md)
