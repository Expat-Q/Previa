> [!NOTE]
> **Historical Archive (EvidenceBudget):** This document records an earlier EvidenceBudget / x402 PoC milestone and is preserved for historical context. For the current **Previa** architecture, deployed Testnet contracts, security remediations, and verification instructions, see the root [`README.md`](../README.md).

# Security Architecture & Threat Model — EvidenceBudget

*Last verified: 2026-12-25*

## 1. Core Security Principles

1. **Strict LLM / Signer Isolation**: The optional LLM adapter (`packages/engine/src/llmAdapter.ts`) never holds Stellar secret keys, never builds XDR, and never overrides the deterministic Risk or Policy Engines.
2. **Deterministic Policy Precedence (`packages/server/src/policy.ts`)**: `evaluateTransactionPolicy` evaluates **9 non-overridable `BLOCK` rules** before **3 `ESCALATE` rules**. A hard red flag or cap breach always produces `REJECT`, even if human-approval thresholds are also exceeded.
3. **Fail-Closed Missing Telemetry (`packages/engine/src/riskEngine.ts`)**:
   - If `intel === null`, `evaluateTransactionRisk` records `MISSING_INTEL` and sets `ambiguityBps = 10_000` (maximum ambiguity), forcing `MISSING_RISK_METADATA` escalation (`REQUIRE_HUMAN_APPROVAL`).
   - If neither SEP-1 `stellar.toml` nor StellarExpert Directory metadata is present, it records `MISSING_TOML_OR_EXPERT` (`ambiguityBps = 5_000`), triggering `MISSING_RISK_METADATA` escalation.
   - If `hasBalanceCheckFailed` or `hasSimulationFailed` is true, it emits `SIMULATION_OR_BALANCE_FAILED` (`CRITICAL` `hardRedFlag`) → immediate `REJECT`.
   - For `SWAP` intents without a quote (`!quote`), it emits `NO_LIQUIDITY_ROUTE` (`CRITICAL` `hardRedFlag`) → immediate `REJECT`.
4. **SHA-256 `approvalDigest` Binding (`computeApprovalDigest`)**:
   - Every `AWAITING_HUMAN_APPROVAL` request binds a deterministic SHA-256 digest over `{ chainId, smartAccountId, intentId, quoteId, action, sellAssetCode, buyAssetCode, recipientAddress, amountStroops, minBuyStroops, approvalExpiryUnix }`.
   - `decideTransactionApproval` (`packages/server/src/orchestrator.ts`) enforces atomic SQLite resolution (`resolveApprovalAtomic`), rejects expired approvals (`410 APPROVAL_EXPIRED`), handles duplicate `APPROVE` retries idempotently, and re-verifies quote freshness before execution.

---

## 2. 18-Vector Threat Model & Verification Matrix

### A. Transaction Gate, Policy & Persistence Vectors (12 Offline Verified)

| # | Threat / Attack Vector | Enforcement Layer & Rule | Status |
|---|---|---|---|
| 1 | Expired agent delegation/session | `AGENT_PERMISSION_EXPIRED` (`BLOCK`) | **PASS** |
| 2 | Counterparty on blocklist | `BLOCKLISTED_TARGET` (`BLOCK`) | **PASS** |
| 3 | Malicious StellarExpert target or failed pre-flight simulation/balance | `HARD_RISK_VIOLATION` / `SIMULATION_OR_BALANCE_FAILED` (`BLOCK`) | **PASS** |
| 4 | Asset with `AUTH_CLAWBACK_ENABLED` | `CLAWBACK_ASSET_BLOCKED` (`BLOCK` when `blockClawbackAssets: true`) | **PASS** |
| 5 | Unfunded / non-existent Stellar destination | `UNFUNDED_DESTINATION` (`BLOCK`) | **PASS** |
| 6 | Single transaction exceeding `perTxCapStroops` | `PER_TX_CAP_EXCEEDED` (`BLOCK`) | **PASS** |
| 7 | Cumulative 24h spend exceeding `activeDailyCapStroops` | `DAILY_CAP_EXCEEDED` (`BLOCK`) + on-chain `SpendingLimit` | **PASS** |
| 8 | Balance below requested amount | `INSUFFICIENT_BALANCE` (`BLOCK`) | **PASS** |
| 9 | Slippage tolerance or price impact above policy/intent limit | `HARD_SLIPPAGE_EXCEEDED` + `EXCESSIVE_SLIPPAGE` (`BLOCK`) + on-ledger `destMin` | **PASS** |
| 10 | Missing risk telemetry (`MISSING_INTEL`, `MISSING_TOML_OR_EXPERT`) or high-value tx | `MISSING_RISK_METADATA`, `EXCEEDS_HUMAN_THRESHOLD`, `UNVERIFIED_ASSET_REVIEW` (`ESCALATE`) | **PASS** |
| 11 | Concurrent budget reservation race & duplicate settlement | SQLite `BEGIN IMMEDIATE` ACID lock + unique `idempotencyKey` | **PASS** |
| 12 | Prompt injection / TOCTOU price hike / expired approval replay | `scanAndSanitizeText` (`/g` redaction), quote pinning, `approvalDigest` + `APPROVAL_EXPIRED` | **PASS** |

### B. Live Stellar Testnet On-Chain & Replay Vectors (6 Live Verified)

| # | On-Chain Vector (`packages/stellar/test/smart-account.integration.test.ts`) | Expected | Actual Result |
|---|---|---|---|
| 13 | Authorized x402 payment (`1.2 XLM <= 2.0 XLM`) | Settle on-chain + increment `cached_total_spent` | **PASS** (HTTP 402 → 200) |
| 14 | Over-budget x402 payment (`1.0 XLM > 0.8 XLM` remaining) | Rejected on-chain by `SpendingLimit` | **PASS** (`HostError: Error(Auth, InvalidAction)`) |
| 15 | Direct `transfer()` bypassing Express/Policy | Rejected on-chain by Smart Account | **PASS** (`HostError: Error(Auth, InvalidAction)`) |
| 16 | Non-`transfer` token method (`approve()`) on allowed token | Rejected on-chain by `SpendingLimit` | **PASS** (`HostError: Error(Auth, InvalidAction)`) |
| 17 | Delegated agent admin escalation (`add_signer` on rule `0`) | Rejected on-chain by `__check_auth` | **PASS** (`HostError: Error(Auth, InvalidAction)`) |
| 18 | Replay of captured `PAYMENT-SIGNATURE` header | Rejected on-chain (single-use Soroban nonce) | **PASS** (`HostError: Error(Auth, InvalidAction)`) |

---

## 3. Ambiguous Timeout & Reconciliation Protocol

If an HTTP or Soroban RPC call times out after signing:
1. Payment reservations remain `AMBIGUOUS` with `reserved_stroops` **locked** in SQLite (`releaseFailedReservation` refuses release unless `verifiedExpiredOrFailed: true`).
2. `checkAmbiguousPaymentWindow` (`packages/stellar/src/reconciler.ts`) queries Soroban RPC against `signatureExpirationLedger`, and `reconcileHorizonTransaction` queries Horizon for `path_payment_strict_send` execution outcomes.

---

## 4. Honest MVP Limitations

- **On-Chain `SpendingLimit` Applies to `transfer()` Only**: OpenZeppelin `v0.8.0` `SpendingLimit` enforces Soroban SAC `transfer()` calls (`SEND` payouts and `x402` settlements). Classic SDEX swaps (`Operation.pathPaymentStrictSend`) are gated off-chain by `evaluateTransactionPolicy` and protected on-ledger by `destMin` (`minBuyStroops`).
- **Testnet `USDC/AQUA` Liquidity**: Testnet lacks native `USDC/AQUA` SDEX/AMM pools; live Testnet swaps execute `USDC ↔ XLM` or `XLM → AQUA`, while `USDC → AQUA` quotes use Mainnet Horizon reference paths (`source: "mainnet_reference_quote"`).
- **Single-Operator Approval Auth**: `POST /api/approvals/:id/decide` records `reviewer` and validates `approvalDigest` / expiry, but does not yet require a hardware/WebAuthn signature from the human operator on-chain.
- **Disposable Testnet Keys**: All `.env` keys are Testnet-only disposable accounts; `.env` and `*.db` are excluded via `.gitignore`.
