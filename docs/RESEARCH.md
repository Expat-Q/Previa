> [!NOTE]
> **Historical Archive (EvidenceBudget):** This document records an earlier EvidenceBudget / x402 PoC milestone and is preserved for historical context. For the current **Previa** architecture, deployed Testnet contracts, security remediations, and verification instructions, see the root [`README.md`](../README.md).

# Hackathon & Ecosystem Research — EvidenceBudget

*Last verified: 2026-12-21*

## 1. Stellar Hacks: Full Orbit — Verified Rules & Logistics

**Primary sources verified:**
- Rise In official program page: `https://www.risein.com/programs/stellar-hacks-full-orbit`
- DoraHacks detail & rules (verified via indexed search snippets; direct HTTP blocked by AWS WAF CAPTCHA): `https://dorahacks.io/hackathon/stellar-hacks-full-orbit/detail` and `/rules`

| Item | Confirmed Detail |
|---|---|
| **Opens** | December 14, 2026 |
| **Submission Deadline** | **December 29, 2026 at 12:00 PM UTC-8 (20:00 UTC)** — DoraHacks countdown is official; no late submissions |
| **Prize Pool** | \$10,000 in XLM for Top 10 (1st: \$3,000; 2nd: \$2,000; 3rd: \$1,250; 4th: \$1,000; 5th: \$750; 6th–10th: \$400) |
| **Judging Criteria (100 pts)** | **Working Product: 30%** (also tie-breaker) · **Innovation: 25%** · **Market Fit: 25%** · **Code Quality: 20%** |
| **Required Deliverables** | Public open-source repo with full source + clear `README.md` (what it does, target user, setup/env vars, honest disclosure of mocked/unfinished parts); live deployment proof on Stellar Testnet or Mainnet (verifiable contract IDs / tx hashes); working live URL or run instructions. Demo video is optional (strongly recommended). |
| **Existing Code / AI Tools** | Original work or properly licensed third-party libraries; only hackathon-window work is judged. AI dev tooling is encouraged. |
| **Overdone Categories Warning** | Explicitly flagged as "already built (a lot)": shielded pools/mixers, **x402 paywalls**, **agent registries/marketplaces**, ZK KYC gates, proof-of-reserves demos, battleship/poker clones. |

### Strategic Implication for EvidenceBudget
1. **Working Product (30%, tie-breaker)** means every single claim in our README must run end-to-end and be verifiable in under 60 seconds with real Stellar Testnet transaction receipts.
2. Because **x402 paywalls** and **agent registries** are explicitly called out as overdone, EvidenceBudget must lead with its **Value-of-Information (VOI) + Optimal Stopping decision engine** ("teaching agents when *not* to pay") and use x402 + Soroban Smart Accounts as the verifiable settlement and enforcement rails underneath.

---

## 2. Stellar 2026 Ecosystem Capabilities (Confirmed)

### 2.1 x402 Machine-to-Machine Payments on Stellar
*Sources: `https://www.x402.org/facilitator/supported`, `https://developers.stellar.org/docs/build/agentic-payments/x402`, `https://github.com/stellar/x402-stellar`.*

- **Network identifier**: `stellar:testnet` (Soroban RPC: `https://soroban-testnet.stellar.org`).
- **Canonical packages**: `@x402/stellar` (`@x402/stellar/exact/client`, `@x402/stellar/exact/server`), `@x402/core`, `@x402/express`, `@x402/fetch`.
- **Supported payment scheme**: `exact` (v2) is live on `stellar:testnet` with fee sponsorship (`areFeesSponsored: true`). The buyer signs a Soroban authorization entry for `transfer(from, to, amount)`; the facilitator wraps, sequences, sponsors fees, and submits.
- **`upto` scheme status**: **Not supported** for `stellar:testnet` as of 2026-12-21 (`stellar/x402-stellar#72` remains an open design discussion). MVP will strictly use `exact`.
- **Public Testnet Facilitators**:
  - `https://www.x402.org/facilitator` (confirmed live for `stellar:testnet`, `exact`, `areFeesSponsored: true`).
  - `https://channels.openzeppelin.com/x402/testnet` (OpenZeppelin Channels testnet facilitator; free Bearer key available).

### 2.2 Soroban Smart Accounts (`smart-account-kit` & OpenZeppelin `v0.8.0`)
*Sources: `https://github.com/stellar/smart-account-kit` (`v0.11.1`), `https://github.com/OpenZeppelin/stellar-contracts` (`packages/accounts/src/policies/spending_limit.rs`).*

- **Headless delegated signing**: `smart-account-kit` provides `signAuthEntryWithSigners` specifically for non-browser callers (such as an autonomous AI agent holding a restricted Ed25519 key) to sign a `SorobanAuthorizationEntry` without RPC or WebAuthn, binding `contextRuleIds`, `authDigestScheme`, `networkPassphrase`, and `expiration`. It refuses smart-account admin mutations (`execute`, `upgrade`, signer/rule/policy changes).
- **Confirmed `spending_limit` policy capabilities (OZ `v0.8.0`)**:
  - Enforces a **cumulative rolling-window limit** via a ring buffer of fixed-width ledger buckets (`period_ledgers`, up to 815 entries).
  - Deducts budget at authorization time (`__check_auth`) and rejects overspend with `SpendingLimitExceeded` (`#3221`).
  - Hardcoded to `Context::Contract` with `fn_name == "transfer"` (inspects `args[2]` as `i128` amount) and only installs on `CallContract` rules (`OnlyCallContractAllowed` `#3227`).
  - **Does NOT enforce per-tx caps** separately from the rolling cumulative limit, and **does NOT inspect recipient (`args[1]`)**. Recipient allowlisting on-chain requires pairing with OZ's `recipient_guard` policy (or enforcing in application policy + contract rule).
- **Canonical Testnet OZ `v0.8.0` Deployments**:
  - Smart Account WASM hash: `c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1`
  - Spending-limit policy contract: `CC3CEYQAP6NPNFIYSWL5MVZRCPJZGWX4XO7WDEJOUVGO2FZX5OONYPA5`
  - Threshold policy contract: `CAZ2WFUDXGX265LOEARFEOYYUL6F4BYWXZLGUAWZNJY3MRFPNLSZVS4S`
  - Weighted-threshold policy contract: `CDBYLFLUNPAYGE3AHZSMB4TFWECFCCHX6CJFMFO6HRPKK2W5PFU2LCKE`

### 2.3 Official Stellar Testnet USDC
- **Classic Issuer**: `GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5` (`USDC`, 7 decimals)
- **Soroban SAC Contract ID**: `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA`
- **Funding**: Classic `G...` account funded via Friendbot + USDC trustline + Circle Faucet (`https://faucet.circle.com/`, Stellar Testnet), then transferred to the smart account `C...` address (contracts hold SEP-41 balances directly without classic trustlines).

---

## 3. Target Market & Controlled MVP Scenario

- **Core Problem**: Autonomous research, procurement, and due-diligence agents paying for external APIs via x402 waste significant budget on redundant, low-signal, or adversarial data (as empirically quantified by BlockRun's Agent Money Benchmark: \$21–\$71 wasted per \$100 across frontier models).
- **Target Users**: Autonomous agent developers, procurement/vendor-onboarding automation teams, compliance/due-diligence pipelines, and organizations allocating bounded research budgets to x402 agents.
- **Controlled Hackathon MVP Scenario**: **Supplier Verification** (fictional suppliers, clearly labelled synthetic evidence) — e.g., verifying whether a candidate supplier (like *Orion Components*) satisfies purchasing compliance requirements under a strict testnet budget, with 1 free registry provider and 2+ paid x402 providers (identity verification, compliance/sanctions check, financial/credit deep-dive).

---

## 4. Open / Unconfirmed Items from Rules Check

- Specific open-source license requirement (MIT vs Apache-2.0) was not specified in accessible summaries; we will default to **MIT**.
- Exact maximum team size and video length were not listed in the accessible summaries (demo video is confirmed optional; we will keep any demo video concise, 2–3 minutes).
- Exact 1:1 mapping of the two published OZ testnet verifier IDs (`CC7EKIHQ...` vs `CAAVTMCB...`) is being verified directly during the live smart-account feasibility experiment.
