> [!NOTE]
> **Historical Archive (EvidenceBudget):** This document records an earlier EvidenceBudget / x402 PoC milestone and is preserved for historical context. For the current **Previa** architecture, deployed Testnet contracts, security remediations, and verification instructions, see the root [`README.md`](../README.md).

# System Architecture — EvidenceBudget

*Status: Implemented & Verified Architecture (Updated 2026-12-25)*

## 1. Architectural Thesis

EvidenceBudget separates **agent intent** (proposing a `SEND` or `SWAP`), **deterministic risk & policy evaluation** (live Stellar telemetry, integer-stroops risk scoring, and strict precedence policy rules), and **financial custody** (an OpenZeppelin `v0.8.0` Soroban Smart Account with on-chain `SpendingLimit` for `transfer()` and atomic `destMin` bounds for SDEX swaps).

```mermaid
flowchart TB
    UI["Web UI (Next.js App Router: /, /gate, /policy, /activity)"]
    API["Express API Server (packages/server/src/app.ts)"]
    Orch["Transaction Gate Orchestrator (scanAndProcessTransaction)"]
    Quote["SDEX Quote Engine (getSwapQuote / Horizon /paths/strict-send)"]
    Intel["Live Stellar Intel (Horizon, Soroban RPC, SEP-1 stellar.toml, StellarExpert, SDEX/AMM)"]
    Risk["Deterministic Risk Engine (evaluateTransactionRisk)"]
    Policy["Deterministic Policy Engine (evaluateTransactionPolicy + computeApprovalDigest)"]
    DB[("SQLite Persistence (node:sqlite: intents, quotes, risk_reports, verdicts, approvals, receipts)")]
    ExecSend["SEND Executor (executeVerifiedPayout -> OZ v0.8.0 Smart Account)"]
    ExecSwap["SWAP Executor (executeSdexSwap -> Classic SDEX pathPaymentStrictSend)"]

    UI --> API
    API --> Orch
    Orch -->|"1. Validate Intent"| DB
    Orch -->|"2. SWAP Quote + minBuyStroops"| Quote
    Orch -->|"3. Fetch Counterparty / Asset Telemetry"| Intel
    Intel --> Risk
    Risk -->|"4. 9 BLOCK + 3 ESCALATE Rules"| Policy
    Policy -->|"REJECT"| DB
    Policy -->|"REQUIRE_HUMAN_APPROVAL (300s + approvalDigest)"| DB
    Policy -->|"APPROVE (SEND)"| ExecSend
    Policy -->|"APPROVE (SWAP)"| ExecSwap
```

---

## 2. The 5-Step Gate Pipeline (`scanAndProcessTransaction`)

Implemented in `packages/server/src/orchestrator.ts`:

1. **Intent Validation (`INTENT_VALIDATED`)**:
   - Parses `TransactionScanRequestSchema` (`actionType: "SEND" | "SWAP"`, `sourceAsset`, `destinationAsset`, `recipientAddress`, `amountStroops`, `maxSlippageBps`).
   - Enforces idempotency via `idempotencyKey` if supplied.
2. **Quote Resolution (`QUOTE_OBTAINED`, `SWAP` only)**:
   - Calls `getSwapQuote` (`packages/stellar/src/swap.ts`) against Horizon `/paths/strict-send`.
   - Computes `minBuyStroops = (expectedBuyStroops * (10000n - BigInt(maxSlippageBps))) / 10000n` using exact integer `bigint` math (`calculateMinBuyStroops`).
   - On Testnet, if 0 paths exist for a pair like `USDC → AQUA`, `getSwapQuote` queries Mainnet Horizon `/paths/strict-send` and labels the quote `source: "mainnet_reference_quote"`.
3. **Risk Assessment (`RISK_ASSESSMENT_PENDING`)**:
   - `fetchStellarIntel` (`packages/server/src/stellarIntel.ts`) queries Horizon, Soroban RPC, SEP-1 `stellar.toml`, StellarExpert Directory, and SDEX/AMM orderbooks/pools.
   - `evaluateTransactionRisk` (`packages/engine/src/riskEngine.ts`) computes `riskScoreBps`, `ambiguityBps`, `hardRedFlag`, `verified`, and `missingSignals` (`MISSING_INTEL`, `MISSING_TOML_OR_EXPERT`).
4. **Deterministic Policy Evaluation (`POLICY_EVALUATION_PENDING`)**:
   - `evaluateTransactionPolicy` (`packages/server/src/policy.ts`) checks 9 `BLOCK` rules before 3 `ESCALATE` rules:
     - `BLOCK` (`REJECT`): `AGENT_PERMISSION_EXPIRED`, `BLOCKLISTED_TARGET`, `HARD_RISK_VIOLATION`, `CLAWBACK_ASSET_BLOCKED`, `UNFUNDED_DESTINATION`, `PER_TX_CAP_EXCEEDED`, `DAILY_CAP_EXCEEDED`, `INSUFFICIENT_BALANCE`, `HARD_SLIPPAGE_EXCEEDED`.
     - `ESCALATE` (`REQUIRE_HUMAN_APPROVAL`): `EXCEEDS_HUMAN_THRESHOLD`, `MISSING_RISK_METADATA`, `UNVERIFIED_ASSET_REVIEW`.
     - `APPROVE`: All 12 checks pass.
5. **Branching & Execution**:
   - **`REJECT`** → Transitions intent to `REJECTED`, writes a `CANCELLED` `ExecutionReceipt`, and blocklists targets with critical risk.
   - **`REQUIRE_HUMAN_APPROVAL`** → Transitions intent to `AWAITING_HUMAN_APPROVAL`, creates a 300-second `ApprovalRequest` bound to `computeApprovalDigest` (SHA-256 over `chainId`, `smartAccountId`, `intentId`, `quoteId`, `action`, `sellAssetCode`, `buyAssetCode`, `recipientAddress`, `amountStroops`, `minBuyStroops`, `approvalExpiryUnix`), and waits for `POST /api/approvals/:id/decide`.
   - **`APPROVE`** → Executes `executeVerifiedPayout` (`SEND`, via OZ `v0.8.0` Smart Account) or `executeSdexSwap` (`SWAP`, via Classic SDEX `pathPaymentStrictSend` with `destMin`), updates the address registry, and persists a `CONFIRMED` `ExecutionReceipt`.

---

## 3. Repository Structure & Package Boundaries

```text
evidencebudget/
├── package.json                  # npm workspaces root + scripts (dev, build, test, benchmark)
├── .env.example                  # Documented env vars (never secrets)
├── README.md                     # Positioning, 5-step gate, transparency, live proofs, quickstart
├── docs/                         # ARCHITECTURE, SECURITY, DEMO-SCRIPT, RESEARCH, BENCHMARK, etc.
├── packages/
│   ├── shared/                   # Types, Zod schemas (TransactionScanRequestSchema, PolicyConfig), stroops math
│   ├── engine/                   # Deterministic Risk Engine (evaluateTransactionRisk), VOI Engine, LLM adapter
│   ├── stellar/                  # OZ v0.8.0 Smart Account client, SDEX swap/quote (swap.ts),
│   │                             #   Smart-Account-Aware x402 Facilitator (facilitator.ts), reconcilers
│   ├── benchmark/                # Archived 28-scenario VOI benchmark harness & CLI runner
│   └── server/                   # Express API (app.ts), orchestrator.ts, policy.ts, node:sqlite DB (db.ts)
└── apps/
    └── web/                      # Next.js App Router + Tailwind UI (/, /gate, /policy, /activity)
```

---

## 4. API Surface (`packages/server/src/app.ts`)

| Endpoint | Role |
|---|---|
| `GET /api/health` | Server mode (`testnet` vs `simulated`), Smart Account ID, asset, LLM status |
| `POST /api/transactions/quote` | Preview SDEX swap quote (`getSwapQuote`) or canonicalize `SEND` asset |
| `POST /api/transactions/scan` | Run the 5-step Gate (`Intent → Quote → Risk → Policy → Execute/Block/Pause`) |
| `GET /api/approvals` | List pending/resolved `ApprovalRequest` bundles |
| `POST /api/approvals/:id/decide` | Atomically `APPROVE` or `BLOCK` a pending human approval (with expiry & digest checks) |
| `GET / POST /api/policy` | Read/update `PolicyConfig`, bounded by on-chain Smart Account `SpendingLimit` |
| `GET /api/activity` | Unified intents, policy config, spending limit state, and address registry |
| `GET / POST /api/stellar/spending-limit` | Read live Soroban `SpendingLimit` state or tighten active daily cap |
| `POST /api/stellar/enforce-demo` | Run live on-chain attack proofs (`overspend`, `admin_escalation`, `unauthorized_method`) |
| `GET /api/stellar/intel` | Live Horizon / Soroban RPC / SEP-1 / StellarExpert / SDEX lookup |

---

## 5. Supporting & Archived Components

- **Smart-Account-Aware `@x402/stellar` Facilitator (`packages/stellar/src/facilitator.ts`)**: Still mounted at `/api/facilitator` when `FACILITATOR_SIGNER_SECRET` is configured. Fixes `@x402/stellar@2.34.0`'s `50,000`-stroop fee ceiling and `validateSimulationEvents` rejection of `spending_limit_enforced` events.
- **28-Scenario VOI Benchmark (`packages/benchmark`) & Legacy Research Routes (`/api/research/*`, `/api/benchmark`)**: Retained for reproducibility (`96.4%` accuracy / `27/28`) alongside the v2 Transaction Risk Gate.
