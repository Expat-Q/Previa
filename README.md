<p align="center">
  <img src="apps/web/public/previa-logo.jpg" alt="Previa logo" width="84" height="84" />
</p>

# Previa

> **Pre-execution risk gate and Soroban-enforced spending guard for autonomous AI agents on Stellar.**  
> Screen every swap or transfer before a single signature is produced — clean executes, risky blocks, uncertain waits for a human.  
> *“We gave AI agents wallets. Previa gives them a pause button.”*

[![Stellar](https://img.shields.io/badge/Stellar-Testnet%20%2B%20Mainnet%20Read--Only-black?logo=stellar&logoColor=white)](https://stellar.org)
[![Soroban](https://img.shields.io/badge/Soroban-OpenZeppelin%20Smart%20Accounts%20v0.8.0-7B61FF)](https://github.com/OpenZeppelin/stellar-contracts)
[![Policy](https://img.shields.io/badge/Guard-Rust%20SwapGuardPolicy%20%2B%20SpendingLimit-B68D40)](contracts/swap-guard-policy/src/lib.rs)
[![Wallets](https://img.shields.io/badge/Custody-Passkey%20WebAuthn%20%7C%20Freighter-1C1A16)](apps/web/src/lib/passkey.ts)
[![Next.js](https://img.shields.io/badge/Framework-Next.js%2015%20(App%20Router)-black?logo=next.js)](https://nextjs.org)
[![Node](https://img.shields.io/badge/Runtime-Node.js%20%E2%89%A5%2022.13%20(SQLite)-339933?logo=node.js&logoColor=white)](package.json)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

---

### Official Links & Verified Contracts

* **Hackathon**: Stellar Hacks: Full Orbit (2026)
* **Live App**: [`https://previa.expatq.lol`](https://previa.expatq.lol) *(local dev: `http://localhost:3005/demo`)*
* **Judge Verification Page**: `/judge` (6 live checks) · **`/llms.txt`** (AI agent integration spec) · **`/receipt/sample`** (printable audit receipt)
* **Demo Video**: [Watch on 𝕏](https://x.com/ExpatQ3/status/2137107697396842819?WB=as7VphInujtV0w36qFo&s=20)
* **Live Testnet Demo Smart Account (`100.00 USDC` cap / `105.00 USDC` balance)**: [`CATY2JNOVHI6BTRREFWXVPXZPXA6WRB2XGMHLBX7YNCVOA2EC372QNYY`](https://stellar.expert/explorer/testnet/contract/CATY2JNOVHI6BTRREFWXVPXZPXA6WRB2XGMHLBX7YNCVOA2EC372QNYY)
* **OpenZeppelin v0.8.0 `SpendingLimit` Policy**: [`CC3CEYQAP6NPNFIYSWL5MVZRCPJZGWX4XO7WDEJOUVGO2FZX5OONYPA5`](https://stellar.expert/explorer/testnet/contract/CC3CEYQAP6NPNFIYSWL5MVZRCPJZGWX4XO7WDEJOUVGO2FZX5OONYPA5)
* **Custom Rust `SwapGuardPolicy` Contract**: [`CBJZALG7S36FPI7RISUHVFUD46QYVONEJRFDTPQXBKUX5EPCAP3M7T5L`](https://stellar.expert/explorer/testnet/contract/CBJZALG7S36FPI7RISUHVFUD46QYVONEJRFDTPQXBKUX5EPCAP3M7T5L)
* **Canonical `Ed25519Verifier`**: [`CAAVTMCBXEIBPR64EAASKFXERVPYFZA2JYP5A3BG6PESWEFUJX5IHKN4`](https://stellar.expert/explorer/testnet/contract/CAAVTMCBXEIBPR64EAASKFXERVPYFZA2JYP5A3BG6PESWEFUJX5IHKN4)

> **Status & honesty note:** Previa runs live on **Stellar Testnet** (with Mainnet read-only Horizon/Soroban intel and SDEX reference quotes). Internal workspace packages still carry `@evidencebudget/*` names from an earlier prototype. Real-money mainnet execution is disabled.

<p align="center">
  <img src="docs/screenshots/home.png" alt="Previa landing page — Decide before automation moves money" width="900" />
</p>
<p align="center">
  <sub>Previa landing page showing the 3-outcome pre-execution gate preview (illustrative preview card; live Demo Sandbox uses <code>CATY2J…QNYY</code> at <code>100.00 USDC</code>).</sub>
</p>

---

## Table of Contents

- [What Previa Does & The Problem It Solves](#what-previa-does--the-problem-it-solves)
  - [The Problem](#the-problem)
  - [The Previa Solution](#the-previa-solution)
  - [Why Previa Is Technically Unique (The Secret Sauce)](#why-previa-is-technically-unique-the-secret-sauce)
- [The Core Architecture: Screen → Enforce → Settle & Prove](#the-core-architecture-screen--enforce--settle--prove)
  - [1. Screen: Live Stellar Intelligence & Deterministic Risk Engine](#1-screen-live-stellar-intelligence--deterministic-risk-engine)
  - [2. Enforce: Hybrid Policy Gate + On-Chain Soroban Guard](#2-enforce-hybrid-policy-gate--on-chain-soroban-guard)
  - [3. Settle & Prove: Authorized Execution & Verifiable Receipts](#3-settle--prove-authorized-execution--verifiable-receipts)
- [How Stellar Powers Every Layer of Previa](#how-stellar-powers-every-layer-of-previa)
- [Threat Model: Who Holds Which Key vs. What They Can Do](#threat-model-who-holds-which-key-vs-what-they-can-do)
- [Key Features](#key-features)
- [Supported Standards & Protocols](#supported-standards--protocols)
- [Verification & Proof Manifest](#verification--proof-manifest)
- [User Guide: How to Use Previa](#user-guide-how-to-use-previa)
  - [1. For Judges (2-Minute Zero-Wallet Demo)](#1-for-judges-2-minute-zero-wallet-demo)
  - [2. For Real Users (Passkey Smart Account or Freighter)](#2-for-real-users-passkey-smart-account-or-freighter)
- [Quick Start & Local Verification](#quick-start--local-verification)
- [Security, Scope & Known Limitations](#security-scope--known-limitations)
- [License & Credits](#license--credits)

---

## What Previa Does & The Problem It Solves

### The Problem

Giving AI agents and automated workflows access to crypto wallets solves the easy half of autonomous finance — **moving money**. It leaves the dangerous half wide open — **knowing when not to**.

Most agent wallets ask only one question before signing: *"Does this account have enough balance?"* That creates three failure traps:

1. **The Blind-Signing Trap (Hidden Counterparty Risk)**  
   On an open ledger, **anyone can mint a lookalike ticker** called `USDC` or `AQUA`. Worse, an issuer can enable **`AUTH_CLAWBACK_ENABLED`** or **`AUTH_REVOCABLE`** so tokens can be frozen or pulled back *after* you paid for them, or carry malicious tags on StellarExpert. A normal wallet simply puts up a *Sign* button.

2. **The Prompt-Is-Not-a-Vault Trap (Soft Limits Fail Under Pressure)**  
   Writing *"never spend more than \$10 a day"* inside an AI prompt is not a security boundary. Prompts can be misunderstood, ignored, or manipulated by untrusted text. Without deterministic rules and an on-chain spending ceiling, a single bad call can drain the wallet.

3. **The All-or-Nothing UX Trap (Friction vs. Risk)**  
   Traditional wallets force a broken tradeoff: either hand an automated agent full signing keys and hope nothing goes wrong, or force a human to manually approve every 20-cent transfer — killing the point of automation. On top of that, thin SDEX liquidity can silently turn small swaps into heavy slippage losses.

---

### The Previa Solution

> **“We gave AI agents wallets. Previa gives them a pause button.”**

**Previa** is a **pre-execution risk gate and Soroban-enforced spending guard** built natively on Stellar. It sits between *wanting to send or swap* and *signing the transaction*.

Every requested action — whether initiated from the zero-wallet Demo Sandbox, a WebAuthn Passkey Smart Account, or a Freighter wallet — runs through a **5-step deterministic verification pipeline** and produces one of three clear, enforced outcomes:

* **APPROVE (Clean & Inside Limits)** — Counterparty passes risk screening, slippage is inside bounds, and the amount is within your auto-approval limit. Previa settles automatically inside the Smart Account's delegated signer ceiling.
* **REJECT (Hard Security or Policy Violation)** — A mandatory flag or hard cap trips (e.g., malicious StellarExpert tag, blocked clawback issuer, or exceeding your per-transaction max). Execution is **halted before signing**, every triggered reason is reported at once, and **humans cannot override a hard block**.
* **HUMAN APPROVAL REQUIRED (Uncertain or Above Auto-Limit)** — Nothing is broken enough to hard-block, but the amount exceeds your automatic threshold or carries reviewable ambiguity. Previa pauses execution and creates an `ApprovalRequest` bound to the exact SHA-256 `approvalDigest` (300-second expiry).

---

### Why Previa Is Technically Unique (The Secret Sauce)

* **Zero LLM in the Authorization Path:** The Swap/Send workbench (`TransactionGateWorkbench.tsx`) is a purely deterministic interface. An optional LLM adapter (`packages/engine/src/llmAdapter.ts`) only writes short prose summaries in legacy flows and holds **zero authority** over risk scoring, policy checks, or signing.
* **No Short-Circuit Evaluation:** Every risk check and policy rule runs even after the first failure, so users and auditors see *every* reason a transaction was blocked — never just the first one.
* **Hard Blocks Cannot Be Overridden:** Unlike dashboards that show a warning banner and a *"Proceed anyway"* button, Previa separates hard `BLOCK` rules (no `ApprovalRequest` is ever created) from reviewable `ESCALATE` rules.
* **Protocol-Level Role Separation:** Owner authority (Rule #0) and delegated agent authority (Rule #1) are enforced inside **OpenZeppelin v0.8.0 Soroban Smart Accounts** via `__check_auth`. Even if the server misbehaved, the Stellar ledger itself enforces the agent's daily cap.

| Capability | Standard Wallet | Prompt-Only AI Guard | Unit Tests | **Previa** |
|---|:---:|:---:|:---:|:---:|
| Verifies exact issuer & `stellar.toml` | Manual | Unreliable | No | **Live Horizon + SEP-1 + StellarExpert** |
| Screens `AUTH_CLAWBACK_ENABLED` & tags | Often buried | No | No | **Deterministic risk rules** |
| Hard daily cap enforced on-chain | No | No | No | **Soroban OZ `SpendingLimit` + `__check_auth`** |
| Escalates uncertain / large TXs cleanly | Every TX | Unreliable | No | **SHA-256 `approvalDigest` (300s TTL)** |
| Blocks human override of hard risks | No | No | No | **Enforced in `policy.ts` & `orchestrator.ts`** |

---

## The Core Architecture: Screen → Enforce → Settle & Prove

```mermaid
flowchart LR
    U[User / Wallet<br/>Passkey · Freighter · Demo] --> UI[Next.js 15 Web UI<br/>/demo · /gate · /policy · /activity]
    UI --> API[Previa Orchestrator<br/>orchestrator.ts]
    API --> INTEL[1. Screen<br/>Horizon · SEP-1 · StellarExpert · RPC · SDEX]
    INTEL --> RISK[Deterministic Risk Engine<br/>riskEngine.ts]
    RISK --> POL[2. Enforce<br/>9 BLOCK · 3 ESCALATE · Atomic SQLite Reserve]
    POL -->|Hard BLOCK| REJ[REJECTED<br/>No Signing · No Override]
    POL -->|Uncertain / Over Auto-Limit| HUM[Human Approval Queue<br/>SHA-256 Digest · 300s TTL]
    HUM -->|Approved| EXEC[3. Settle & Prove<br/>Facilitator + Soroban Smart Account]
    POL -->|APPROVE| EXEC
    EXEC --> ST[Stellar Testnet<br/>Explorer TX Receipt & Audit Log]
```

### 1. Screen: Live Stellar Intelligence & Deterministic Risk Engine
Before any transaction is evaluated against spending rules, `packages/server/src/stellarIntel.ts` and `packages/engine/src/riskEngine.ts` gather live state from Stellar:
* Resolves `G...` accounts, `C...` Soroban contracts, `CODE:ISSUER` / `CODE-ISSUER` custom assets, and well-known tickers.
* Fetches Horizon `/accounts` flags (`auth_required`, `auth_revocable`, `auth_clawback_enabled`, `auth_immutable`), signer count, subentries, `home_domain`, and recent transactions.
* Parses **SEP-1 `stellar.toml`** behind an SSRF-safe public-domain filter (`isSafePublicDomain`).
* Queries **StellarExpert Directory** tags for malicious-account flags (`STELLAR_EXPERT_MALICIOUS`).
* Reads Soroban contract instance entries via RPC `getLedgerEntries`.
* Queries live **Horizon SDEX `/paths/strict-send`** quotes and computes exact bigint `destMin` (`calculateMinBuyStroops`) from max slippage bps (falling back to Mainnet read-only reference quotes when Testnet liquidity is sparse).

### 2. Enforce: Hybrid Policy Gate + On-Chain Soroban Guard
`packages/server/src/policy.ts` runs **9 hard `BLOCK` rules** and **3 `ESCALATE` rules** in strict precedence order:
* **Concurrency protection:** `db.reserveDailySpendAtomic` (`packages/server/src/db.ts:2395`) uses SQLite `BEGIN IMMEDIATE` to check `max(onChainSpent, dbSpent) + amount <= cap` before submitting.
* **Automatic rollback on failure:** `db.releaseFailedExecution` (`db.ts:2473`) restores the reserved allowance if a transaction fails on-chain.
* **Exact-term human approval:** Escalated requests create an `ApprovalRequest` bound to the SHA-256 `approvalDigest` (300-second expiry), re-verified before execution.
* **On-chain ceiling:** OpenZeppelin v0.8.0 `SpendingLimit` (`CC3CEY…NYPA5`) enforces the delegated agent's daily `transfer()` cap directly inside Soroban `__check_auth`.

### 3. Settle & Prove: Authorized Execution & Verifiable Receipts
* **Transfers (`SEND`):** Executed from the Smart Account via delegated Ed25519 signing under the on-chain `SpendingLimit` policy (`executeVerifiedPayout`).
* **Swaps (`SWAP`):** On Testnet with a live `horizon_sdex` quote, Previa transfers the sell token out of the Smart Account (enforcing OZ `SpendingLimit`), executes `Operation.pathPaymentStrictSend` with `destMin` on the facilitator, reconciles via Horizon, and returns the output asset to the Smart Account (`deliverAssetToSmartAccount`). When only a `mainnet_reference_quote` is available, execution is explicitly simulated (`sim_swap_*`).
* **Audit trail:** Every evaluation, triggered flag, verdict, and Stellar Explorer transaction link is stored and surfaced in `/activity`.

---

## How Stellar Powers Every Layer of Previa

Previa does not treat Stellar as a replaceable payment rail. **Remove Stellar and every core guarantee disappears:**

| Stellar Primitive | Where Implemented | Role in Previa |
|---|---|---|
| **OpenZeppelin v0.8.0 Smart Accounts + `__check_auth`** | `packages/stellar/src/smartAccount.ts` | Separates Owner Admin (Rule #0) from Delegated Agent (Rule #1) at the protocol layer |
| **OZ `SpendingLimit` Policy (`CC3CEY…NYPA5`)** | `smartAccount.ts:422,892` | Enforces hard rolling `transfer()` caps on-chain even if the server or agent misbehaves |
| **Custom Rust `SwapGuardPolicy` (`CBJZAL…M7T5L`)** | `contracts/swap-guard-policy/src/lib.rs` | Contract-level swap guard enforcing `max_per_tx`, `amount_out_min > 0`, recipient lock, and rolling period cap (8 Rust snapshot tests) |
| **Horizon Accounts, Assets & Flags** | `packages/server/src/stellarIntel.ts` | Exposes live `auth_clawback_enabled`, `auth_revocable`, `home_domain`, signers, and order-book depth |
| **SEP-1 `stellar.toml` & StellarExpert** | `packages/server/src/stellarIntel.ts` | Domain-proof verification and community malicious-account warnings |
| **Horizon SDEX `/paths/strict-send`** | `packages/stellar/src/swap.ts` | Native path-payment quoting with exact bigint `destMin` slippage enforcement |
| **WebAuthn Passkeys & Freighter** | `apps/web/src/lib/passkey.ts`, `freighter.ts` | Seedless biometric Smart Account onboarding alongside external Stellar wallet control |
| **Facilitator Gas Sponsorship** | `packages/server/src/app.ts` | Covers Soroban/TX fees so judges and Passkey users can test immediately |

*Honest integration note:* Classic SDEX swaps currently execute via `pathPaymentStrictSend` on the facilitator after an OZ `SpendingLimit`-gated transfer from the Smart Account; they do **not** yet invoke the custom `SwapGuardPolicy` contract on-chain.

---

## Threat Model: Who Holds Which Key vs. What They Can Do

| Actor | Key / Authority Held | Can Do | Can Never Do |
|---|---|---|---|
| **User (Passkey / Freighter)** | Owner / Admin (Rule #0) | Deploy Smart Account, fund/withdraw, raise daily ceiling, revoke agent, approve escalated TXs | Override a hard security `BLOCK` rule |
| **Delegated Agent** | Ed25519 signer (Rule #1) | Execute `transfer()` inside the Smart Account's `SpendingLimit` | Raise its cap, add signers, call `approve()`, bypass `__check_auth` |
| **Facilitator (Server)** | Gas-sponsor key | Pay network fees & run approved SDEX swaps | Move user funds outside authorized policy flow |
| **Risk & Policy Gate** | None (pure code) | Read Stellar state, score risk, enforce 9 `BLOCK` + 3 `ESCALATE` rules | Be persuaded or bypassed by an LLM prompt |

---

## Key Features

* **Zero-Wallet Judge Sandbox (`/demo`):** Pre-funded Testnet Smart Account (`CATY2J…QNYY`, `100.00 USDC` daily cap & balance, gas sponsored) so anyone can test Approve, Reject, and Human Approval in under 2 minutes.
* **WebAuthn Passkey Smart Accounts (`/login`):** Create a hardware-backed Smart Account using Face ID, Touch ID, or Windows Hello — no browser extension or seed phrase required.
* **Freighter Wallet Support (`/login`):** Connect an existing Stellar Testnet wallet as Rule #0 Owner to deploy, fund, raise on-chain ceilings, and revoke agents.
* **Custom Asset Screening:** Paste any `G...`, `C...`, or `CODE:ISSUER` asset identifier alongside built-in tokens (`USDC`, `XLM`, `AQUA`).
* **Policy & Spend Control Panel (`/policy`):** Live Soroban balances, on-chain ceiling, active daily cap, per-tx max, human-approval threshold, slippage cap, clawback blocking, and domain-proof toggle.
* **Complete Decision Audit Log (`/activity`):** Inspect every decision, triggered flag, and clickable Stellar Expert transaction hash.

---

## Supported Standards & Protocols

* **Soroban Smart Contracts** & OpenZeppelin Stellar Contracts `v0.8.0` (`SmartAccount`, `SpendingLimit`, `Ed25519Verifier`)
* **SEP-1** (`stellar.toml` domain verification) & **SEP-41** (Soroban token interface)
* **Stellar Horizon SDEX** (`/paths/strict-send`, `pathPaymentStrictSend`)
* **StellarExpert Directory API** (community tags & malicious-account screening)
* **WebAuthn / FIDO2 Passkeys** & **Freighter Wallet API**
* **x402** (retained in legacy/secondary prototype endpoints)

---

## Verification & Proof Manifest

| Claim | Implementation | Verification Evidence | Network | Status |
|---|---|---|---|---|
| OZ v0.8.0 Smart Account WASM | `packages/stellar/src/smartAccount.ts` | `c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1` | Testnet | Verified |
| OZ `SpendingLimit` Policy | `smartAccount.ts:422,892` | [`CC3CEY…NYPA5`](https://stellar.expert/explorer/testnet/contract/CC3CEYQAP6NPNFIYSWL5MVZRCPJZGWX4XO7WDEJOUVGO2FZX5OONYPA5) | Testnet | Verified |
| Custom Rust `SwapGuardPolicy` | `contracts/swap-guard-policy/src/lib.rs` | [`CBJZAL…M7T5L`](https://stellar.expert/explorer/testnet/contract/CBJZALG7S36FPI7RISUHVFUD46QYVONEJRFDTPQXBKUX5EPCAP3M7T5L) · Deploy [`ee6c6159…88930`](https://stellar.expert/explorer/testnet/tx/ee6c6159e164147f49f629f4b190ea115c59f0b8155c15a9d2334477dff88930) · 8 snapshots | Testnet | Deployed (not yet called by classic SDEX path) |
| Testnet Clawback Issuer | `stellarIntel.ts` / `riskEngine.ts` | [`GDYD5D…ULUYD`](https://stellar.expert/explorer/testnet/account/GDYD5D2GMI2JAEVIWLI3QTQ2US76QIXWYMQ5MMR3ZGLFXZO32ARULUYD) · Flag TX [`8b741086…b77578`](https://stellar.expert/explorer/testnet/tx/8b7410865ce466ea0b0491059cbc25cf07f7c5b749a9ea798d9d5edc2bb77578) | Testnet | Verified |
| Demo Smart Account (`100.00 USDC` cap / `105.00 USDC` bal) | `.env` / `apps/web/src/lib/api.ts` | [`CATY2J…QNYY`](https://stellar.expert/explorer/testnet/contract/CATY2JNOVHI6BTRREFWXVPXZPXA6WRB2XGMHLBX7YNCVOA2EC372QNYY) · Deploy [`7e2e385f…67872`](https://stellar.expert/explorer/testnet/tx/7e2e385f3b93a68101c61594d7195f1b375953f45aea2fb7b47b79c409767872) · Rule [`dca33e50…76ace`](https://stellar.expert/explorer/testnet/tx/dca33e503d2ca2d11b25a8dc0ad09bda34b18cafb56b009928ae64ea26a76ace) · Fund [`19a7cd44…10575`](https://stellar.expert/explorer/testnet/tx/19a7cd4423cf77441c73739a265d67b84768e7a878668b87fb9da469c7210575) · Top-up [`227614c2…dde07a`](https://stellar.expert/explorer/testnet/tx/227614c28b0539cdfdd84d32e9440c40167c3d38649365d32d31353509dde07a) | Testnet | Verified |
| Live `/judge` Soroban `__check_auth` Refusals | `packages/stellar/src/smartAccount.ts:709` | `POST /api/stellar/enforce-demo` — `overspend`, `admin_escalation`, `unauthorized_method` all returned `REJECTED_ONCHAIN` (`HostError: Error(Auth, InvalidAction)`) | Testnet | Verified (`3/3` refused) |
| Historical x402 Testnet Proofs | `packages/stellar/src/facilitator.ts` | [`31499e12…`](https://stellar.expert/explorer/testnet/tx/31499e126ed4822a30929a161aed3b6493908e9a7fe9aa32c78579da0e6fc0d5) · [`9710d6ca…`](https://stellar.expert/explorer/testnet/tx/9710d6ca20c51714ca6acc5cc19e518b6dedc3911cd5f1432283e54e642b78e1) · [`3ce04c89…`](https://stellar.expert/explorer/testnet/tx/3ce04c89ac3dcb0bca83a4142afd5084de0be0aa5ff46c77c3700cc220e1f313) | Testnet | Historical (prior x402 prototype) |
| Offline Automated Test Suite | `package.json` workspaces | **86 passed / 0 failed / 86 total** (`shared` 7/7, `engine` 21/21, `server` 42/42, `benchmark` 4/4 via `npm test`; `stellar` offline 12/12 + 1 live suite skipped) | Offline | Verified passing |

---

## User Guide: How to Use Previa

### 1. For Judges (2-Minute Zero-Wallet Demo)
<p align="center">
  <img src="docs/screenshots/demo-sandbox.png" alt="Previa Demo Sandbox — 100 USDC daily cap, Scenarios A/B/C, live SDEX quote" width="900" />
</p>

1. Open **`http://localhost:3005/demo`** — no sign-in or wallet required.
2. **Test Approve:** Run a small `SWAP` (`0.20 USDC → XLM`) or `SEND` `≤ 1.00 USDC` to a clean address. All 5 checks pass and settle on Testnet when a live SDEX route is available.
3. **Test Hard Reject:** Try sending to Testnet clawback issuer `GDYD5D…ULUYD` or enter an amount above the `2.50 USDC` per-tx max. Previa blocks before signing with zero override button.
4. **Test Human Approval:** Submit a clean `SEND` between `1.00 USDC` (auto-limit) and `2.50 USDC` (per-tx max), or an asset with reviewable ambiguity. Execution pauses on a 300-second `approvalDigest`-bound request.
5. Open **`/policy`** to inspect the live `100.00 USDC` on-chain ceiling and **`/activity`** to view recorded verdicts and Explorer links.

<p align="center">
  <img src="docs/screenshots/policy-guard.png" alt="Previa Policy & Soroban Guard — CATY2J…QNYY 100 USDC ceiling" width="900" />
</p>
<p align="center">
  <sub>Live <code>/policy</code> view displaying Soroban Smart Account <code>CATY2J…QNYY</code>, <code>SpendingLimit</code>, <code>SwapGuardPolicy</code>, <code>Ed25519Verifier</code>, <code>100 USDC</code> balance/ceiling, deterministic risk controls, and the 1-click <strong>Try to bypass this</strong> test.</sub>
</p>

<p align="center">
  <img src="docs/screenshots/judge.png" alt="Previa /judge page — All 6 checks refused on-chain and in code" width="900" />
</p>
<p align="center">
  <sub>Verified <code>/judge</code> run: 3/3 pre-execution policy gates (<code>REJECTED</code>, <code>REJECTED</code>, <code>AWAITING_HUMAN_APPROVAL</code>) + 3/3 live Soroban <code>__check_auth</code> refusals (<code>HostError: Error(Auth, InvalidAction)</code>).</sub>
</p>
<p align="center">
  <img src="docs/screenshots/scenario-c-human.png" alt="Previa Scenario C — Human Approval Gate (AWAITING_HUMAN_APPROVAL)" width="900" />
</p>
<p align="center">
  <img src="docs/screenshots/receipt.png" alt="Previa standalone printable receipt" width="760" />
</p>

### 2. For Real Users (Passkey Smart Account or Freighter)
1. Open **`/login`** and choose **Create with Passkey** (no wallet extension needed) or **Connect Freighter** (Stellar Testnet).
2. Configure your starting daily limit and deploy your personal Soroban Smart Account (you hold Rule #0 Admin).
3. Use **`/gate`** to screen and execute swaps/sends against your own Smart Account.
4. Use **`/policy`** to adjust your daily cap, per-tx max, human-approval threshold, slippage cap, or revoke the delegated agent signer at any time.

*(Other routes: `/` landing page · `/guard` and `/ledger` legacy prototype routes.)*

---

## Quick Start & Local Verification

**Prerequisites:** Node.js `>= 22.13` (built-in `node:sqlite`), npm `>= 10`.

```bash
git clone https://github.com/Expat-Q/Previa.git
cd Previa
npm install
cp .env.example .env   # configure Testnet RPC, SMART_ACCOUNT_ID, and signer secrets
npm run build
npm test
```

Start the API server and Web UI (in two terminals):

```bash
# Terminal 1 — API server (http://localhost:4000)
npm --workspace=@evidencebudget/server run start

# Terminal 2 — Web UI (http://localhost:3005)
npm --workspace=@evidencebudget/web exec -- next start -p 3005
```

Read-only check against the running API:

```bash
curl -s http://localhost:4000/api/stellar/spending-limit
```

> **Production env vars (`NODE_ENV=production`):** Set `CORS_ORIGIN=https://previa.expatq.lol` (required — production disables CORS unless explicitly allowlisted) and `OPERATOR_API_KEY=<strong-random-secret>` to lock down operator policy endpoints. Attach a persistent disk for `DATABASE_PATH` so SQLite state survives redeploys.

---

## Security, Scope & Known Limitations

* **Testnet-first prototype:** All live settlement happens on Stellar Testnet. Mainnet is read-only for Horizon/Soroban intel and SDEX reference quotes (`mainnet_reference_quote` simulates execution).
* **Hybrid enforcement:** Daily `transfer()` caps and delegated signer permissions are enforced on-chain via OZ v0.8.0 `SpendingLimit` + `__check_auth`. The 9 `BLOCK` / 3 `ESCALATE` rules, SHA-256 `approvalDigest`, atomic `BEGIN IMMEDIATE` reservation, and failed-TX release run off-chain in SQLite (`packages/server/src/db.ts`).
* **Classic SDEX vs. `SwapGuardPolicy`:** `SwapGuardPolicy` is deployed on Testnet with 8 Rust snapshot tests, but classic SDEX swaps currently settle via `pathPaymentStrictSend` on the facilitator after an OZ `SpendingLimit` transfer.
* **Not audited:** Previa has not undergone a third-party security audit and is not intended for real-money production custody.
* **Legacy endpoints:** Earlier VOI/x402 routes (`/api/scenarios`, `/api/providers*`, `/api/research/*`, `/api/benchmark`) remain mounted in `packages/server/src/app.ts` outside the primary Previa gate flow.

---

## License & Credits

* **License:** Distributed under the **MIT License**. See [`LICENSE`](LICENSE) for details.
* **Built with:** Stellar Soroban, OpenZeppelin Stellar Contracts `v0.8.0`, Stellar Smart Account Kit, Horizon SDEX, SEP-1, StellarExpert, Next.js 15, Node.js `node:sqlite`.
* **Team:** *Add contributor names & handles before final submission.*
