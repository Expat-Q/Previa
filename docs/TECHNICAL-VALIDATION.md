> [!NOTE]
> **Historical Archive (EvidenceBudget):** This document records an earlier EvidenceBudget / x402 PoC milestone and is preserved for historical context. For the current **Previa** architecture, deployed Testnet contracts, security remediations, and verification instructions, see the root [`README.md`](../README.md).

# Technical Validation — Soroban Smart Account + x402 on Stellar Testnet

*Executed live on Stellar Testnet: 2026-12-21*

## 1. Objective & Verdict

**Objective:** Validate whether an autonomous AI agent holding a restricted delegated Ed25519 key can execute HTTP 402 (`@x402/stellar`) payments from an OpenZeppelin `v0.8.0` Soroban Smart Account (`C...`) while the smart account independently enforces on-chain spending limits, token scope, method scope, and admin separation.

**Verdict: FEASIBLE — PROVEN LIVE ON STELLAR TESTNET (with a clean, self-contained Smart-Account-Aware Facilitator adapter).**

End-to-end HTTP `402 -> 200` settlement from a Soroban Smart Account (`C...`) with on-chain `SpendingLimit` enforcement succeeded on Stellar Testnet (`Ledger 6370151`), and all over-budget, wrong-asset, non-transfer, and privilege-escalation attempts were rejected on-chain by Soroban `__check_auth`.

---

## 2. Verified Environment & Package Versions

| Package | Verified Version |
|---|---|
| Node.js | `v22.19.0` (ESM `"type": "module"` required for `smart-account-kit`) |
| `@stellar/stellar-sdk` | `17.5.0` |
| `@x402/core` | `2.34.0` |
| `@x402/express` | `2.34.0` |
| `@x402/fetch` | `2.34.0` |
| `@x402/stellar` | `2.34.0` |
| `smart-account-kit` | `0.11.1` (bundles `smart-account-kit-bindings@0.6.0`) |
| `express` | `5.3.0` |

### Canonical Stellar Testnet Contract IDs (Verified Live)

| Component | Testnet Identifier |
|---|---|
| OZ Smart Account WASM (`v0.8.0`, `preimage-v1`) | `c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1` |
| Ed25519 Verifier Contract | `CAAVTMCBXEIBPR64EAASKFXERVPYFZA2JYP5A3BG6PESWEFUJX5IHKN4` |
| WebAuthn Verifier Contract | `CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F` |
| SpendingLimit Policy Contract (`v0.8.0`) | `CC3CEYQAP6NPNFIYSWL5MVZRCPJZGWX4XO7WDEJOUVGO2FZX5OONYPA5` |
| Native XLM SAC (used in PoC) | `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC` |
| Official Testnet USDC SAC (`GBBD47...FLA5`) | `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA` |

---

## 3. Critical Ecosystem Discovery: Two Upstream `@x402/stellar@2.34.0` Facilitator Gaps

While `@x402/stellar/exact/client` explicitly supports Soroban Smart Accounts via `ClientStellarSigner.authorizeEntry`, live testing uncovered **two real upstream incompatibilities** in `@x402/stellar@2.34.0`'s facilitator when settling from an OZ `v0.8.0` Smart Account with `SpendingLimit`:

1. **Fee ceiling too low on the public facilitator (`https://www.x402.org/facilitator`):**
   - `@x402/stellar` defaults to `DEFAULT_MAX_TRANSACTION_FEE_STROOPS = 50_000` (0.005 XLM).
   - A Smart Account `transfer` invoking `__check_auth` + `Ed25519Verifier` + `SpendingLimit` requires a measured `minResourceFee` of **`3,988,337` stroops (~0.399 XLM)**.
   - The public facilitator rejected Test 1 with: `{"error":"invalid_exact_stellar_payload_fee_exceeds_maximum"}`.
2. **Event validator rejects policy contract events (`validateSimulationEvents`):**
   - During `__check_auth`, the `SpendingLimit` policy contract (`CC3CEY...NYPA5`) legitimately emits a Soroban contract event with topic `spending_limit_enforced`.
   - `@x402/stellar/dist/esm/exact/facilitator/index.mjs:468-472` iterates over *every* contract event in the simulation and immediately returns `invalid_exact_stellar_payload_event_not_transfer` if any contract event's `topic[0]` is not `"transfer"`.

### Proven Solution
We run a **Smart-Account-Aware Stellar x402 Facilitator** (a thin adapter around `ExactStellarFacilitatorScheme`) that:
- Sets `maxTransactionFeeStroops: 10_000_000` (1.0 XLM) to cover Smart Account Soroban resource fees.
- Permits non-`transfer` contract events **only** when emitted by the payer Smart Account (`fromAddress`), the canonical `SpendingLimit` policy (`CC3CEY...NYPA5`), or the canonical `Ed25519Verifier` (`CAAVTM...HKN4`), while delegating all remaining verification (exact single `transfer` event on `expectedAsset`, exact `from`, `to`, `amount`, simulation, submission, and finality) directly to `ExactStellarFacilitatorScheme`.

This preserves 100% standard x402 HTTP protocol compatibility (`HTTP 402` → `PAYMENT-REQUIRED` → `PAYMENT-SIGNATURE` → `PAYMENT-RESPONSE`) and real Soroban Smart Account settlement on Stellar Testnet.

---

## 4. Live Testnet Experiment Results (Run `task-65`)

### Disposable Smart Account Setup
- **Smart Account Contract ID:** `CCJ7YAYG64RDITA5BFLK4ANX4KY3RVJNMBGO7FIYCHTZAWTURYBQ3XXO`
- **Deploy TX:** [`8350995064dded2ecec978c4c3cefa1047b83138ea59a59a887e243bfa7cc84f`](https://stellar.expert/explorer/testnet/tx/8350995064dded2ecec978c4c3cefa1047b83138ea59a59a887e243bfa7cc84f) (Ledger `6370144`)
- **Fund 10 XLM (XLM SAC) TX:** [`152b62adcdd1a372db15d311d0673724379bdb905623840f58f6f9bcdd6ac04b`](https://stellar.expert/explorer/testnet/tx/152b62adcdd1a372db15d311d0673724379bdb905623840f58f6f9bcdd6ac04b) (Ledger `6370145`)
- **Install Context Rule #1** (`CallContract(XLM_SAC)`, Delegated Agent Ed25519 signer, `SpendingLimit` = `2.0 XLM` / `17,280` ledgers) TX: [`7d1dcd2f09687683c99aa40d3199de9e0c98981101a60959c23714afe6a29fc7`](https://stellar.expert/explorer/testnet/tx/7d1dcd2f09687683c99aa40d3199de9e0c98981101a60959c23714afe6a29fc7) (Ledger `6370147`)

### Six-Scenario Verification Matrix

| # | Scenario | Expected | Actual Result | On-Chain Proof / Exact Error |
|---|---|---|---|---|
| **1** | Authorized x402 payment (`1.2 XLM <= 2.0 XLM` budget) | `HTTP 402` → `HTTP 200`, on-chain settlement, `cached_total_spent = 12000000` | **PASS** (via Smart-Account-Aware Facilitator; public facilitator failed on 50k fee cap) | TX [`18102f6e825f34e506fbe914b5b36ea4631c9cbd737ac0e9765c383f68b6db5f`](https://stellar.expert/explorer/testnet/tx/18102f6e825f34e506fbe914b5b36ea4631c9cbd737ac0e9765c383f68b6db5f) (Ledger `6370151`, `SUCCESS`); Smart Account `10.0 -> 8.8 XLM`; `SpendingLimitData.cached_total_spent = 12000000` |
| **2** | x402 payment exceeding remaining budget (`1.0 XLM > 0.8 XLM` remaining) | Rejected on-chain by `SpendingLimit` | **PASS** | `Stellar simulation failed with error message: HostError: Error(Auth, InvalidAction)` |
| **3a** | Direct XLM transfer bypassing Express/x402 (`1.5 XLM > 0.8 XLM` remaining) | Rejected on-chain by Smart Account | **PASS** | `Simulation failed: HostError: Error(Auth, InvalidAction)` |
| **3b** | Direct transfer on unauthorized asset (`USDC SAC` instead of `XLM SAC`) | Rejected (no matching Context Rule) | **PASS** | `No auth entries for public key "CCJ7YAYG..."` |
| **4a** | Agent calls non-`transfer` method (`approve`) on allowed `XLM SAC` | Rejected on-chain by `SpendingLimit` | **PASS** | `Simulation failed: HostError: Error(Auth, InvalidAction)` |
| **4b** | Agent invokes arbitrary contract via `smartAccount.execute` | Rejected (admin-only) | **PASS** | `No auth entries for public key "CCJ7YAYG..."` |
| **5a/b/c** | Agent attempts `add_signer` (via SDK guard and raw bypass with rule `0` & `1`) | Blocked client-side AND rejected on-chain | **PASS** | 5a: `Refusing a smart-account mutation on a generic signing path`; 5b & 5c: `Simulation failed: HostError: Error(Auth, InvalidAction)` |
| **6** | Replay of already-used `PAYMENT-SIGNATURE` from Test 1 | Rejected (Soroban nonce replay + app idempotency) | **PASS (LIVE VERIFIED)** | Verified in `packages/stellar/test/smart-account.integration.test.ts` (`RUN_LIVE_STELLAR_TESTS=1 npm run test:stellar`, 7/7 pass): replaying the captured `PAYMENT-SIGNATURE` header from Test 1 is rejected on-chain with `HostError: Error(Auth, InvalidAction)` (single-use Soroban address nonce). |

---

## 5. Confirmed Limitations of Built-In OZ `SpendingLimit` Policy

1. **Cumulative rolling window only** (no separate per-transaction cap on-chain). Per-transaction caps are enforced by our deterministic Authorization Policy layer before signing.
2. **No recipient allowlist in `SpendingLimit`**: `SpendingLimit` inspects `args[2]` (`amount`) and `fn_name == "transfer"`, not `args[1]` (`to`). Recipient allowlisting is enforced by our deterministic Authorization Policy layer (and optionally composable with OZ's `recipient_guard` policy contract).
3. **Asset choice (Testnet USDC vs Testnet XLM SAC)**: Both work identically via SEP-41 `transfer`. Testnet USDC (`CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA`) requires funding via Circle's web faucet (`faucet.circle.com`), whereas XLM SAC (`CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC`) is programmatically fundable via Friendbot for zero-friction judge/CI reproducibility. Our architecture supports **both** via configuration (`PAYMENT_ASSET_CONTRACT_ID`), defaulting to Testnet USDC when funded or XLM SAC for instant automated bootstrapping.
