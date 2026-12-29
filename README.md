<p align="center">
  <img src="apps/web/public/previa-logo.jpg" alt="Previa" width="84" height="84" />
</p>

<h1 align="center">Previa</h1>

<p align="center">
  <strong>We gave AI agents wallets. Previa gives them a pause button.</strong>
</p>

<p align="center">
  Pre-execution transaction risk gate and Soroban-enforced spending guard for autonomous agents and Stellar users.<br/>
  Screen every swap and transfer before authorization — clean executes, risky blocks, uncertain waits for a human.
</p>

<p align="center">
  <a href="https://previa.expatq.lol"><strong>Live App</strong></a> ·
  <a href="https://previa.expatq.lol/demo"><strong>Interactive Demo</strong></a> ·
  <a href="https://previa.expatq.lol/judge"><strong>Judge Verification (6 Checks)</strong></a> ·
  <a href="https://x.com/ExpatQ3/status/2137107697396842819?WB=as7VphInujtV0w36qFo&s=20"><strong>Demo Video</strong></a> ·
  <a href="apps/web/public/llms.txt"><strong>Agent API Spec (<code>llms.txt</code>)</strong></a>
</p>

<p align="center">
  <img src="docs/screenshots/home.png" alt="Previa landing page showing the three-outcome pre-execution gate" width="900" />
</p>
<p align="center">
  <sub>Previa landing page with an illustrative 3-outcome gate preview. Live Testnet settlement runs on <code>https://previa.expatq.lol/demo</code> (pre-funded Testnet Smart Account, zero wallet required).</sub>
</p>

---

## The Story

**Having enough money to execute a transaction does not mean the transaction should be executed.**

Imagine Max, an automated agent managing routine vendor payouts and token swaps for an online business. *(Illustrative scenario — not an existing live customer integration.)*

His owner gives him a wallet and permission to handle small, day-to-day transfers and swaps. Everything runs smoothly until Max is asked to swap into a token labeled `USDC` — issued by an unfamiliar Stellar account with `AUTH_CLAWBACK_ENABLED` turned on.

The ticker looks legitimate. The transaction is valid. The wallet has enough balance.  
Should that swap execute?

Later, Max prepares a legitimate payment that exceeds his automatic spending allowance. Should it be rejected outright, or should his owner be asked to approve it?

Giving automated agents wallets solves the easy half of autonomous finance: **moving money**.  
It leaves the dangerous half wide open: **knowing when not to**.

**That is why we built Previa.**

Previa sits between a structured **Swap** or **Send** request and transaction signing. It screens every counterparty and asset against live Stellar intelligence, evaluates deterministic risk and spending policies, and enforces the delegated agent's daily spending ceiling on-chain through an OpenZeppelin Soroban Smart Account.

Routine transactions execute automatically. Hard security violations stop before signing. Uncertain or above-limit transactions pause and wait for a human.

---

## The Problem

When a business owner or developer delegates financial tasks to an automated system, they face three structural failures:

### 1. Transaction validity is not transaction safety
On an open ledger, a transaction can be syntactically valid and fully funded while targeting an impersonated token ticker, an issuer with `AUTH_CLAWBACK_ENABLED` or `AUTH_REVOCABLE` flags, a community-flagged malicious account, or thin SDEX liquidity with severe slippage.

### 2. Instructions are not enforceable spending boundaries
Writing *"never spend more than \$10 a day"* in an AI prompt or application config is not a cryptographic boundary. Without protocol-level spending ceilings and role separation, a misconfigured or manipulated agent with a raw signing key can drain the wallet.

### 3. Manual approval does not scale
Wallet owners are forced into an uncomfortable tradeoff: either grant broad signing authority and accept the risk, or manually approve every \$0.20 routine payout and lose the benefit of automation. A low-risk routine transfer should not require the same human friction as an unfamiliar token or an above-threshold payment.

---

## Introducing Previa

Previa is a **deterministic pre-execution risk gate and spending authorization layer** for structured **Swap** and **Send** workflows on Stellar.

It does **not** use a chatbot or natural-language prompt to authorize transactions. Users and supported REST callers submit structured transaction parameters (action type, asset code/issuer, amount, recipient or destination asset, max slippage), and Previa runs the same deterministic pipeline every time:

1. **Submit a structured Swap or Send** via the web workbench (`/demo`, `/gate`) or REST API (`POST /api/transactions/scan`).
2. **Gather live Stellar intelligence** from Horizon (account existence, flags, signers, order books, SDEX paths), SEP-1 `stellar.toml`, StellarExpert Directory, and Soroban RPC.
3. **Score counterparty and market risk** deterministically (`riskEngine.ts`) without any LLM in the authorization loop.
4. **Evaluate spending & security policies** (`policy.ts` — 9 hard `BLOCK` rules and 3 `ESCALATE` rules, evaluated without short-circuiting so every reason is surfaced).
5. **Enforce the verdict** and record the decision and available settlement evidence.

| Outcome | What Happens | Can a Human Override It in Previa? |
|---|---|---|
| **Approve** | Passes all mandatory risk checks and sits within the automatic spending threshold. Executes through the delegated Soroban Smart Account ceiling. | Automatic (within configured limits) |
| **Reject** | Violates a mandatory security or hard spending rule (e.g., malicious tag, blocked clawback issuer, token impersonation, excessive slippage, per-tx or daily cap exceeded). Halted before signing. | **No.** Previa never creates an approval request for a hard `BLOCK`. *(A Rule #0 owner who holds their own wallet key outside Previa retains independent on-chain custody.)* |
| **Human Approval Required** | No hard violation, but exceeds the automatic threshold or carries reviewable ambiguity (e.g., unverified domain metadata). Pauses on an `ApprovalRequest` bound to a SHA-256 `approvalDigest` (300s expiry). | **Yes** — authenticated account owner/operator can approve or block before expiry. |

---

## See It Working (2-Minute Judge Walkthrough)

No wallet, extension, or Testnet faucet is required. The hosted Demo Sandbox runs on a pre-funded Stellar Testnet Smart Account (`CATY2J…QNYY` — **`105.00 USDC` balance**, **`100.00 USDC` 24h on-chain ceiling**, gas sponsored by the facilitator).

- **Interactive Demo Sandbox:** [https://previa.expatq.lol/demo](https://previa.expatq.lol/demo)
- **Judge Verification Suite (6 Live Checks):** [https://previa.expatq.lol/judge](https://previa.expatq.lol/judge)
- **Demo Video:** [Watch on 𝕏](https://x.com/ExpatQ3/status/2137107697396842819?WB=as7VphInujtV0w36qFo&s=20)
- **Policy & Soroban Guard:** [https://previa.expatq.lol/policy](https://previa.expatq.lol/policy)
- **Activity & Audit Log:** [https://previa.expatq.lol/activity](https://previa.expatq.lol/activity)
- **Sample Printable Receipt:** [https://previa.expatq.lol/receipt/sample](https://previa.expatq.lol/receipt/sample)

<p align="center">
  <img src="docs/screenshots/demo-sandbox.png" alt="Previa Demo Sandbox with Swap/Send workbench, live SDEX quote, and 5-step verification checklist" width="900" />
</p>
<p align="center">
  <sub>Demo Sandbox (<code>/demo</code>): traditional Swap & Send workbench with live Horizon SDEX quotes and 5-step deterministic checklist.</sub>
</p>

### 2-Minute Judge Flow
1. **Clean transaction (Approve):** Open `/demo`, select **Scenario A** (`Swap 0.20 USDC → XLM` or `Send ≤ 1.00 USDC`), and click **Scan & Evaluate**. All 5 checks pass.
2. **Hard security block (Reject):** Select **Scenario B** (clawback-enabled Testnet issuer `GDYD5D…ULUYD`) or enter an amount above the `2.50 USDC` per-tx cap. Execution is blocked before signing with every triggered reason listed.
3. **Human review gate (Escalate):** Select **Scenario C** (`Send` above the `1.00 USDC` auto-limit and within the `2.50 USDC` per-tx cap). Execution pauses on `AWAITING_HUMAN_APPROVAL` with a 300-second SHA-256 `approvalDigest`.
4. **On-chain authorization proof:** Open `/judge` and click **Run all 6 checks** to observe 3 pre-execution policy outcomes (`REJECTED`, `REJECTED`, `AWAITING_HUMAN_APPROVAL`) plus 3 live Soroban `__check_auth` simulation refusals (`HostError: Error(Auth, InvalidAction)`).
5. **Inspect evidence:** Open `/policy` to view live Soroban balances and limits, and `/activity` to inspect recorded verdicts and StellarExpert links.

---

## Proof That It Works

### Proof A — Legitimate Testnet Smart Account Operations
The Demo Smart Account [`CATY2JNOVHI6BTRREFWXVPXZPXA6WRB2XGMHLBX7YNCVOA2EC372QNYY`](https://stellar.expert/explorer/testnet/contract/CATY2JNOVHI6BTRREFWXVPXZPXA6WRB2XGMHLBX7YNCVOA2EC372QNYY) is deployed on Stellar Testnet with OpenZeppelin v0.8.0 `SpendingLimit` attached to Rule #1 (`100.00 USDC` / 24h rolling window) and holds **`105.00 USDC` + `50.00 XLM`** (so an over-ceiling test of `101.00 USDC` hits the on-chain `SpendingLimit` policy rather than insufficient balance).
- **Deploy TX:** [`7e2e385f…67872`](https://stellar.expert/explorer/testnet/tx/7e2e385f3b93a68101c61594d7195f1b375953f45aea2fb7b47b79c409767872) · **Rule #1 Attach TX:** [`dca33e50…76ace`](https://stellar.expert/explorer/testnet/tx/dca33e503d2ca2d11b25a8dc0ad09bda34b18cafb56b009928ae64ea26a76ace) · **Funding TXs:** [`19a7cd44…10575`](https://stellar.expert/explorer/testnet/tx/19a7cd4423cf77441c73739a265d67b84768e7a878668b87fb9da469c7210575), [`227614c2…dde07a`](https://stellar.expert/explorer/testnet/tx/227614c28b0539cdfdd84d32e9440c40167c3d38649365d32d31353509dde07a)

### Proof B — Risky Transactions Blocked Before Signing
Sending to Testnet clawback issuer [`GDYD5D…ULUYD`](https://stellar.expert/explorer/testnet/account/GDYD5D2GMI2JAEVIWLI3QTQ2US76QIXWYMQ5MMR3ZGLFXZO32ARULUYD) (flag TX [`8b741086…b77578`](https://stellar.expert/explorer/testnet/tx/8b7410865ce466ea0b0491059cbc25cf07f7c5b749a9ea798d9d5edc2bb77578)) triggers `CLAWBACK_ASSET_BLOCKED` in `policy.ts`. Signing is prevented, **no transaction is submitted to Stellar**, and the rejection record is persisted in SQLite (`tx_intents`, `tx_policy_verdicts`) and visible in `/activity`.

### Proof C — Human Approval Bound to Canonical Parameters
Transactions exceeding the automatic threshold (e.g., `1.50 USDC` when auto-limit is `1.00 USDC` and per-tx max is `2.50 USDC`) transition to `AWAITING_HUMAN_APPROVAL` and generate a `previa-approval-v2` SHA-256 `approvalDigest` binding source Smart Account, network, recipient, asset code/issuer/SAC ID, exact amount, `minBuyStroops`, `maxSlippageBps`, memo, quote ID, policy version, nonce, and 300-second expiry. Before execution, Previa re-verifies the digest, expiry, live SDEX quote slippage, blocklist status, and hard-reject status.

<p align="center">
  <img src="docs/screenshots/scenario-c-human.png" alt="Previa Scenario C paused on AWAITING_HUMAN_APPROVAL with SHA-256 approval digest" width="900" />
</p>

### Proof D — Soroban `__check_auth` Refuses Unauthorized Delegated Actions
On `/judge` (`POST /api/stellar/enforce-demo`), Previa runs live Soroban RPC simulations signed by the delegated agent key (`Rule #1`) against `CATY2J…QNYY`:
- **Overspend (`101.00 USDC` > `100.00 USDC` cap):** Refused by `SpendingLimit` (`HostError: Error(Auth, InvalidAction)`).
- **Admin escalation (`add_signer`):** Refused by Smart Account `__check_auth` (`HostError: Error(Auth, InvalidAction)`).
- **Unauthorized method (`approve()` on SAC):** Refused by `SpendingLimit` (`HostError: Error(Auth, InvalidAction)`).

*(These are live Soroban RPC authorization simulations against the deployed Testnet Smart Account — no invalid transaction is committed to the ledger because Soroban rejects it during `__check_auth`.)*

<p align="center">
  <img src="docs/screenshots/judge.png" alt="Previa /judge verification page showing 3 pre-execution policy checks and 3 Soroban __check_auth refusals" width="900" />
</p>
<p align="center">
  <sub><code>/judge</code> verification suite: 3 pre-execution policy checks (2 <code>REJECTED</code>, 1 <code>AWAITING_HUMAN_APPROVAL</code>) + 3 live Soroban <code>__check_auth</code> refusals.</sub>
</p>

---

## Why Previa Is Different

Existing tools solve individual pieces of the problem:
- **Conventional wallets** (e.g., Freighter) give users full manual signing control, not delegated autonomous execution with automated risk gating.
- **Transaction screening & simulation engines** (e.g., Blockaid, Blowfish) warn wallets about malicious dApps and drainers, but do not enforce protocol-level delegated spending caps or structured human-approval workflows on Stellar.
- **Smart account spending policies** (e.g., Safe modules, Coinbase CDP Policy Engine, OpenZeppelin Stellar Smart Accounts) enforce hard on-chain spend limits, but do not evaluate live Horizon issuer flags, SEP-1 `stellar.toml` domain proof, StellarExpert tags, or SDEX slippage before signing.

Previa combines **live Stellar counterparty intelligence**, **deterministic no-short-circuit policy evaluation**, **digest-bound human escalation**, and **OpenZeppelin Soroban Smart Account spending ceilings** in one workflow.

| Capability | Conventional Wallet | Prompt-Only Agent Controls | Transaction Screening Tools | Smart Account Spending Policies | **Previa** |
|---|---|---|---|---|---|
| Structured Swap & Send workflow | Yes | Varies | Embedded in wallet/RPC | Via SDK/contract calls | **Yes (web workbench + REST)** |
| Live Stellar issuer & `stellar.toml` screening | Manual | Unreliable | Mostly EVM-focused | No | **Yes (Horizon + SEP-1 + StellarExpert)** |
| Deterministic risk & policy rules (no LLM auth) | No | No | Yes | Partial (spend/allowlist) | **Yes (9 BLOCK + 3 ESCALATE)** |
| Selective human approval with digest & TTL | Every TX manually | Unreliable | Warning UI | Multisig / threshold | **Yes (SHA-256 v2 digest, 300s TTL)** |
| On-chain delegated spending ceiling | No | No | No | Yes | **Yes (OZ v0.8.0 `SpendingLimit`)** |
| Printable, explainable decision receipts | TX hash only | No | Alert summary | On-chain events | **Yes (`/receipt/[id]` + `/activity`)** |

---

## How It Works: Screen → Enforce → Settle & Prove

```mermaid
flowchart LR
    U[User or REST Caller<br/>Demo · Passkey · Freighter] --> UI[Swap / Send Form or REST API]
    UI --> SCR[1. Screen<br/>Horizon · SEP-1 · StellarExpert · RPC · SDEX]
    SCR --> RISK[Deterministic Risk Engine<br/>riskEngine.ts]
    RISK --> POL[2. Enforce<br/>9 BLOCK · 3 ESCALATE · SQLite BEGIN IMMEDIATE]
    POL -->|Hard BLOCK| REJ[REJECTED<br/>Blocked Before Signing]
    POL -->|Over Auto-Limit or Uncertain| HUM[AWAITING HUMAN APPROVAL<br/>SHA-256 Digest · 300s TTL]
    HUM -->|Authenticated Owner Approves| EXEC[3. Settle & Prove<br/>Soroban Smart Account + Facilitator]
    POL -->|Clean & Within Auto-Limit| EXEC
    EXEC --> LEDGER[Stellar Testnet<br/>Explorer TX & Audit Receipt]
```

- **Screen (`stellarIntel.ts`, `riskEngine.ts`):** Resolves `G...`, `C...`, and `CODE:ISSUER` targets; fetches Horizon account flags, signers, and order-book depth; runs an SSRF-hardened structural SEP-1 `stellar.toml` parser (blocking private DNS/IPs and redirects); checks StellarExpert malicious tags; and quotes Horizon SDEX `/paths/strict-send` with exact bigint `destMin`.
- **Enforce (`policy.ts`, `db.ts`, OZ `SpendingLimit`):** Runs 9 hard `BLOCK` rules and 3 `ESCALATE` rules without short-circuiting. Reserves daily spend atomically in SQLite (`BEGIN IMMEDIATE`), binds escalated requests to a canonical `previa-approval-v2` SHA-256 digest, and relies on Soroban `__check_auth` + OZ `SpendingLimit` as the hard on-chain ceiling for the delegated agent key.
- **Settle & Prove (`orchestrator.ts`, `smartAccount.ts`, `swap.ts`):** Direct `SEND` transfers settle from the Smart Account via delegated Ed25519 signing under `SpendingLimit`. Live Testnet `SWAP` orders run a durable 3-leg saga (Smart Account → Facilitator transfer under `SpendingLimit` → Classic SDEX `pathPaymentStrictSend` with `destMin` → delivery back to Smart Account) with persisted refund and recovery states. When Testnet liquidity is absent, `mainnet_reference_quote` runs explicitly as a simulated swap (`sim_swap_*`).

---

## Why Stellar?

Remove Stellar and Previa's core security and usability guarantees disappear:

| Stellar Capability | Where Implemented | Product Benefit |
|---|---|---|
| **OpenZeppelin v0.8.0 Smart Accounts + `__check_auth`** | `packages/stellar/src/smartAccount.ts` | Protocol-level separation between Owner (Rule #0 / Passkey Rule #2) and Delegated Agent (Rule #1) |
| **OZ `SpendingLimit` Policy** | `smartAccount.ts` (`CC3CEY…NYPA5`) | Hard rolling 24h `transfer()` ceiling enforced by Soroban even if the backend or agent misbehaves |
| **Horizon Account & Issuer Flags** | `packages/server/src/stellarIntel.ts` | Native exposure of `auth_clawback_enabled`, `auth_revocable`, `auth_required`, and signer counts before signing |
| **SEP-1 `stellar.toml` & StellarExpert** | `packages/server/src/stellarIntel.ts` | Domain-proof issuer verification and community malicious-account tags |
| **Horizon SDEX `/paths/strict-send`** | `packages/stellar/src/swap.ts` | Native path-payment quoting and `pathPaymentStrictSend` with exact bigint `destMin` slippage floor |
| **WebAuthn Passkeys & Freighter** | `apps/web/src/lib/passkey.ts`, `freighter.ts` | Seedless biometric Smart Account creation alongside non-custodial Freighter wallet ownership |
| **Gas Sponsorship** | `packages/server/src/app.ts` | Facilitator covers Soroban fees so judges and Passkey users can test with zero XLM setup |

*Honest scope disclosure on `SwapGuardPolicy`:* Our custom Rust contract [`CBJZAL…M7T5L`](https://stellar.expert/explorer/testnet/contract/CBJZALG7S36FPI7RISUHVFUD46QYVONEJRFDTPQXBKUX5EPCAP3M7T5L) (`contracts/swap-guard-policy/src/lib.rs`) is deployed on Testnet and hardened with **30 passing Rust unit tests** (including non-mocked auth checks, router contract verification, path/deadline checks, and storage TTL extensions). However, **it is not yet invoked by the live classic SDEX swap path**, which currently settles via the facilitator after an OZ `SpendingLimit`-gated transfer.

---

## Who Is Previa For?

- **Initial target users — Developers building automated Stellar payment/treasury agents:** Need bounded execution and counterparty screening without trusting raw hot wallets or prompt-only guardrails. Supported today via the REST API (`POST /api/transactions/scan`, `GET /api/stellar/spending-limit`) and Soroban Smart Accounts; a dedicated TypeScript SDK and webhook approval callbacks are planned next.
- **Businesses automating routine payouts:** Want small, verified vendor transfers to clear automatically while pausing above-limit or ambiguous payments for human sign-off. Supported today via `/policy`, `/gate`, and `/activity`.
- **Everyday Stellar users:** Want pre-execution screening of custom `CODE:ISSUER` tokens, clawback flags, and slippage before signing via Passkey or Freighter.

*(These describe target use cases and supported capabilities, not existing commercial customers or partnerships.)*

---

## Designed for Everyday Users

- **Traditional Swap & Send Workbench (`/demo`, `/gate`):** Familiar asset selectors, custom `CODE:ISSUER` / `G...` / `C...` screening, live SDEX quote preview, and explicit `Auto-Execute` control.
- **Passkey & Freighter Onboarding (`/login`):** Create a hardware-backed Passkey Smart Account (Face ID / Touch ID / Windows Hello) with WebAuthn challenge-response login and on-chain signer recovery, or connect Freighter as Rule #0 Owner.
- **Clear Spending Controls (`/policy`):** Configure off-chain daily cap, per-tx max, human-approval threshold, max slippage, clawback blocking, and inspect live Soroban balances and on-chain ceilings.
- **Explainable Receipts & History (`/activity`, `/receipt/[id]`):** Every decision records all 5 verification steps, triggered flags, and clickable StellarExpert explorer links.

<p align="center">
  <img src="docs/screenshots/policy-guard.png" alt="Previa Policy and Soroban Guard page showing live balances, daily ceiling, and risk controls" width="900" />
</p>
<p align="center">
  <img src="docs/screenshots/receipt.png" alt="Previa printable transaction audit receipt" width="760" />
</p>

---

## Architecture & Trust Model

Previa uses a **hybrid trust model**: Soroban enforces hard spending ceilings and role separation on-chain, while the Express + SQLite backend enforces rich risk screening, human approval digests, and multi-step swap coordination off-chain.

| Security Mechanism | Off-Chain (Previa Backend / SQLite) | On-Chain (Stellar / Soroban) | Key Limitation |
|---|---|---|---|
| **Daily spending ceiling** | Atomic `BEGIN IMMEDIATE` reservation (`db.ts`) | **OZ `SpendingLimit` inside `__check_auth`** | Off-chain cap can be tighter; on-chain cap is the hard protocol ceiling |
| **Delegated signer permissions** | Scoped session & operator auth (`app.ts`) | **Rule #1 `CallContract(SAC)` only** | Leaked `AGENT_SIGNER_SECRET` can bypass backend screening up to on-chain `SpendingLimit` |
| **Owner authority** | Freighter Ed25519 / Passkey WebAuthn challenge-response | **Rule #0 (Freighter) / Rule #2 (Passkey)** | Passkey on-chain Rule #2 admin tx signing is not yet wired in the browser |
| **Per-tx cap, clawback, issuer, malicious tags, human approval & 300s expiry** | **Enforced in `policy.ts` & `orchestrator.ts`** | Not enforced on-chain | Compromised backend could bypass off-chain screening up to the on-chain ceiling |
| **Slippage protection (`destMin`)** | Pre-screened against `maxSlippageBps` | **`pathPaymentStrictSend` `destMin` on Horizon SDEX** | Only applies to live `horizon_sdex` quotes; `mainnet_reference_quote` is simulated |
| **Swap settlement custody** | Durable 3-leg saga (`FUNDING` → `SWAP` → `DELIVERY` / `REFUND` / `RECOVERY_REQUIRED`) | Leg 1 governed by OZ `SpendingLimit` | **Facilitator temporarily custodies sell asset between Leg 1 and Leg 3** (non-atomic) |

---

## Security, Reliability & Limitations

- **Implemented hardening:** Freighter Ed25519 & Passkey WebAuthn P-256 single-use challenge-response auth (`/api/auth/challenge`, `/api/auth/freighter/verify`, `/api/auth/passkey/verify`, `/api/stellar/passkey/recover`); fail-closed production secrets (`SESSION_HMAC_SECRET`, `OPERATOR_API_KEY`); per-account data isolation (`account_address_registry`, scoped `/api/activity`, `/api/approvals`, `/api/policy`); SSRF-hardened DNS/redirect/size-capped SEP-1 TOML parser; Soroban `rpcUrl` allowlist; durable 3-leg swap saga with guarded reservation release; and 30 Rust tests on `SwapGuardPolicy`.
- **Known limitations (disclosed honestly):**
  - **Testnet-only live settlement:** Real-money Mainnet execution is disabled. Mainnet is read-only for Horizon/Soroban intelligence and SDEX reference quotes.
  - **Not independently audited:** Automated tests (**151 passing**) are not a substitute for a third-party smart-contract and application security audit. Do not use with real production funds.
  - **Facilitator custody window on swaps:** Classic SDEX swaps are 3-leg non-atomic operations; a compromised facilitator could misuse funds in transit between Leg 1 and Leg 3.
  - **Custom `SwapGuardPolicy` not yet wired into live swaps:** Deployed standalone on Testnet; atomic Soroban DEX router integration is planned.
  - **External agent integration is REST-only today:** No published SDK, MCP server, or webhook push notifications yet.
  - **Legacy routes:** Earlier EvidenceBudget/x402 prototype endpoints (`/api/scenarios`, `/api/providers*`, `/api/research/*`, `/api/benchmark`, `/guard`, `/ledger`) remain in the repo and are archived in `docs/`.

---

## Current Implementation Status

| Feature | Implementation Status | Verification Status |
|---|---|---|
| Traditional Swap & Send workbench (`/demo`, `/gate`) | Implemented | Verified locally (`next build`) & live on `previa.expatq.lol` |
| Deterministic risk screening & 9 `BLOCK` / 3 `ESCALATE` rules | Implemented | Verified offline (**121 Node tests**) & live Testnet |
| Live Stellar intelligence (Horizon, SEP-1, StellarExpert, RPC) | Implemented | Verified offline (mocked) & live Testnet/Mainnet read-only |
| Human approval queue (SHA-256 v2 digest, 300s TTL) | Implemented | Verified offline (regression tests) & live `/demo` / `/judge` |
| On-chain OZ v0.8.0 `SpendingLimit` & delegated signer | Implemented & deployed | Verified live on Testnet (`CATY2J…QNYY`, `/judge`) |
| Freighter & Passkey challenge-response auth + Passkey recovery | Implemented | Verified offline (Ed25519 + P-256 WebAuthn tests); live deploy pending |
| External agent REST API (`POST /api/transactions/scan`, `llms.txt`) | Implemented (REST only; no SDK) | Verified offline & read-only live checks |
| Live Testnet `SEND` & `horizon_sdex` `SWAP` (3-leg saga) | Implemented | Tested offline (saga/refund tests) & Testnet transfers |
| Simulated `mainnet_reference_quote` swaps (`sim_swap_*`) | Implemented (explicitly labeled) | Verified offline & live `/demo` |
| Custom Rust `SwapGuardPolicy` (`CBJZAL…M7T5L`) | Deployed standalone (not wired into classic SDEX) | Verified via **30 Rust unit tests** (`cargo test`) |
| Passkey on-chain Rule #2 admin tx signing | Planned | Not yet implemented |
| Mainnet financial execution | **Disabled** | Disabled by design |

---

<details>
<summary><strong>Supporting Proof Manifest (Verified Testnet Contracts & Transactions)</strong></summary>

| Artifact | Address / Hash | Network | Status |
|---|---|---|---|
| Demo Smart Account (`105.00 USDC` / `100.00 USDC` 24h cap) | [`CATY2JNOVHI6BTRREFWXVPXZPXA6WRB2XGMHLBX7YNCVOA2EC372QNYY`](https://stellar.expert/explorer/testnet/contract/CATY2JNOVHI6BTRREFWXVPXZPXA6WRB2XGMHLBX7YNCVOA2EC372QNYY) | Testnet | Live |
| OZ v0.8.0 `SpendingLimit` Policy | [`CC3CEYQAP6NPNFIYSWL5MVZRCPJZGWX4XO7WDEJOUVGO2FZX5OONYPA5`](https://stellar.expert/explorer/testnet/contract/CC3CEYQAP6NPNFIYSWL5MVZRCPJZGWX4XO7WDEJOUVGO2FZX5OONYPA5) | Testnet | Active on Rule #1 |
| Canonical `Ed25519Verifier` | [`CAAVTMCBXEIBPR64EAASKFXERVPYFZA2JYP5A3BG6PESWEFUJX5IHKN4`](https://stellar.expert/explorer/testnet/contract/CAAVTMCBXEIBPR64EAASKFXERVPYFZA2JYP5A3BG6PESWEFUJX5IHKN4) | Testnet | Active |
| Custom Rust `SwapGuardPolicy` | [`CBJZALG7S36FPI7RISUHVFUD46QYVONEJRFDTPQXBKUX5EPCAP3M7T5L`](https://stellar.expert/explorer/testnet/contract/CBJZALG7S36FPI7RISUHVFUD46QYVONEJRFDTPQXBKUX5EPCAP3M7T5L) · Deploy [`ee6c6159…88930`](https://stellar.expert/explorer/testnet/tx/ee6c6159e164147f49f629f4b190ea115c59f0b8155c15a9d2334477dff88930) | Testnet | Deployed standalone |
| Testnet Clawback Issuer (Scenario B) | [`GDYD5D2GMI2JAEVIWLI3QTQ2US76QIXWYMQ5MMR3ZGLFXZO32ARULUYD`](https://stellar.expert/explorer/testnet/account/GDYD5D2GMI2JAEVIWLI3QTQ2US76QIXWYMQ5MMR3ZGLFXZO32ARULUYD) · Flag TX [`8b741086…b77578`](https://stellar.expert/explorer/testnet/tx/8b7410865ce466ea0b0491059cbc25cf07f7c5b749a9ea798d9d5edc2bb77578) | Testnet | Live |
| Historical x402 PoC Settlements | [`31499e12…`](https://stellar.expert/explorer/testnet/tx/31499e126ed4822a30929a161aed3b6493908e9a7fe9aa32c78579da0e6fc0d5) · [`9710d6ca…`](https://stellar.expert/explorer/testnet/tx/9710d6ca20c51714ca6acc5cc19e518b6dedc3911cd5f1432283e54e642b78e1) | Testnet | Historical prototype |

</details>

---

## Getting Started

**Requirements:** Node.js `>= 22.13` (uses built-in `node:sqlite`), npm `>= 10`, and optionally Rust/Cargo for Soroban contract tests.

*(Note: internal workspace packages still retain `@evidencebudget/*` names from an earlier prototype to avoid unnecessary churn.)*

```bash
git clone https://github.com/Expat-Q/Previa.git
cd Previa
npm ci
cp .env.example .env   # set STELLAR_RPC_URL, SMART_ACCOUNT_ID, SESSION_HMAC_SECRET, OPERATOR_API_KEY
npm run build
npm test               # 121 offline Node tests across shared, engine, stellar, server, benchmark
npm run test:contracts # 30 Rust unit tests for contracts/swap-guard-policy
```

Run locally (two terminals):

```bash
# Terminal 1 — API server (http://localhost:4000)
npm --workspace=@evidencebudget/server run start

# Terminal 2 — Web UI (http://localhost:3005)
npm --workspace=@evidencebudget/web exec -- next start -p 3005
```

### External Agent REST Example (Dry-Run Screen)

```bash
# 1. Read live Soroban SpendingLimit headroom
curl -s "https://previa-78tw.onrender.com/api/stellar/spending-limit?smartAccountId=CATY2JNOVHI6BTRREFWXVPXZPXA6WRB2XGMHLBX7YNCVOA2EC372QNYY"

# 2. Screen a structured SEND without executing (autoExecute: false)
curl -s -X POST "https://previa-78tw.onrender.com/api/transactions/scan" \
  -H "Content-Type: application/json" \
  -d '{
    "actionType": "SEND",
    "network": "testnet",
    "sourceAddress": "CATY2JNOVHI6BTRREFWXVPXZPXA6WRB2XGMHLBX7YNCVOA2EC372QNYY",
    "destinationAddress": "GDYD5D2GMI2JAEVIWLI3QTQ2US76QIXWYMQ5MMR3ZGLFXZO32ARULUYD",
    "sourceAsset": {
      "code": "USDC",
      "issuer": "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
      "sacContractId": "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA",
      "network": "testnet"
    },
    "amountDecimal": "0.50",
    "smartAccountId": "CATY2JNOVHI6BTRREFWXVPXZPXA6WRB2XGMHLBX7YNCVOA2EC372QNYY",
    "autoExecute": false
  }'
```

---

## Roadmap & Vision *(Planned Future Work)*

- **Atomic Soroban DEX swaps under `SwapGuardPolicy`:** Wire live swaps directly into a Soroban AMM router so `SwapGuardPolicy` enforces slippage and recipient locks on-chain without facilitator custody.
- **On-chain Passkey Rule #2 signing:** Enable browser WebAuthn assertions to sign Soroban admin transactions (limit updates, withdrawals, agent revocation) directly.
- **Agent SDK & approval webhooks:** Publish a lightweight TypeScript client and webhook notifications for autonomous agent runtimes.
- **Independent security audit & Mainnet rollout:** Third-party audit of contracts, session auth, and custody boundaries prior to any Mainnet activation.

> **Autonomous finance should give agents the freedom to transact, not the freedom to ignore financial boundaries.**

---

## License & Credits

- **License:** MIT ([`LICENSE`](LICENSE))
- **Built with:** Stellar Soroban, OpenZeppelin Stellar Contracts `v0.8.0`, Horizon SDEX, SEP-1, StellarExpert, Next.js 15, Node.js `node:sqlite`.
- **Team:** <!-- TODO: Replace with contributor names & handles before DoraHacks submission -->
