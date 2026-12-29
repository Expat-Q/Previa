# Demo Script — Previa (2-Minute Walkthrough)

*Target duration: ~120 seconds*
*Routes covered: `/` → `/demo` → `/judge` → `/policy` → `/activity`*
*Live URL: `https://previa.expatq.lol` (local dev: `http://localhost:3005/demo`)*

---

## 0:00 – 0:20 · Hook & Positioning (`/`)

**Visual:** Open `https://previa.expatq.lol/` (or `http://localhost:3005/`) and highlight the headline and 3-outcome pre-execution gate preview.
**Narration:**
> "Most agent wallets only ask: *Can I afford this?*
>
> **Previa** is a pre-execution risk gate and Soroban-enforced spending guard for autonomous AI agents on Stellar. It asks: *Should I do this at all?* — and enforces the answer deterministically and on-chain.
>
> Before any `SEND` or `SWAP`, Previa runs a 5-step gate: **Intent & Balance → Quote & Slippage → Counterparty Risk → Policy & Cap → Approve, Block, or Human Approval**."

---

## 0:20 – 0:55 · Scenario A — Clean Autonomous `SWAP` / `SEND` (`/demo`)

**Visual:** Navigate to `/demo` (Zero-Wallet Demo Sandbox backed by Testnet Smart Account `CATY2J…QNYY` with **`105.00 USDC` balance / `100.00 USDC` 24h cap**, gas sponsored).
1. Select a clean **Testnet `USDC → XLM` `SWAP`** (e.g., `0.20 USDC`) or a `SEND` within the `1.00 USDC` auto-approval threshold.
2. Click **Scan & Execute**.
3. Show the 5-step trace:
   - Horizon `/paths/strict-send` quote with exact integer `minBuyStroops` (`destMin`).
   - Live Stellar intel (SSRF-hardened SEP-1 `stellar.toml` / StellarExpert clean, `0` critical flags).
   - Policy Engine passes all 9 `BLOCK` rules and 3 `ESCALATE` rules → **`APPROVE`**.
   - On-chain execution settles on Testnet with a verifiable Stellar Expert TX hash (`pathPaymentStrictSend` durable 3-leg saga for `SWAP`, or OZ `v0.8.0` Smart Account `transfer` for `SEND`).
4. *(Optional transparency callout)* Note that for pairs without Testnet SDEX liquidity, Previa transparently labels the preview quote as `source: "mainnet_reference_quote"` and simulates execution.

**Narration:**
> "In Scenario A on `/demo`, an agent proposes a small swap within its autonomous threshold. Previa fetches a live Horizon SDEX quote, computes exact integer `destMin` slippage bounds, verifies Stellar telemetry, passes all 12 policy checks, and settles on Testnet with a verifiable TX hash."

---

## 0:55 – 1:20 · Scenario B — Hard Risk `REJECT` (`/demo`)

**Visual:** Stay on `/demo`.
1. Submit a **`SEND` or `SWAP` targeting the Testnet clawback issuer** (`GDYD5D…ULUYD`, `AUTH_CLAWBACK_ENABLED` with `blockClawbackAssets: true`) or an amount above the `2.50 USDC` per-tx max.
2. Show the Policy Engine immediately failing on `CLAWBACK_ASSET_BLOCKED` or `PER_TX_CAP_EXCEEDED` → **`REJECT`**, `CANCELLED` receipt, zero funds moved, and **no human override button**.

**Narration:**
> "In Scenario B, the agent targets a clawback-enabled issuer or breaches the per-transaction cap. Hard-reject rules fire before any signature is created, halting execution with zero override path."

---

## 1:20 – 1:40 · Scenario C — Human Approval Escalation (`/demo` → `/activity`)

**Visual:** On `/demo`, submit a clean intent **above the `1.00 USDC` auto-approval threshold** (e.g., `1.50 USDC` vs `1.00 USDC` auto-limit, under the `2.50 USDC` per-tx max) or with **missing risk metadata** (`MISSING_RISK_METADATA`).
1. Show the status pause at **`AWAITING_HUMAN_APPROVAL`** with a 300-second `ApprovalRequest` bound to a SHA-256 `approvalDigest`.
2. Approve or Block from the approval card (or `/activity`), demonstrating idempotent resolution.

**Narration:**
> "In Scenario C, the amount exceeds the autonomous threshold or telemetry is incomplete. Previa fails closed into `AWAITING_HUMAN_APPROVAL` with a SHA-256 `approvalDigest` binding the exact asset, amount, and `minBuyStroops` until a human operator approves or blocks."

---

## 1:40 – 2:00 · Adversarial Judge Verification, Policy Guard & Activity (`/judge`, `/policy`, `/activity`)

**Visual:**
1. Open `/judge` — run the 6-check verification suite: 3/3 pre-execution policy gates (`REJECTED`, `REJECTED`, `AWAITING_HUMAN_APPROVAL`) + 3/3 live Soroban `__check_auth` refusals (`overspend`, `admin_escalation`, `unauthorized_method` → `HostError: Error(Auth, InvalidAction)`).
2. Open `/policy` — show the live `105.00 USDC` balance / `100.00 USDC` 24h cap synced with the OpenZeppelin `v0.8.0` Smart Account `SpendingLimit` (`CATY2J…QNYY`).
3. Open `/activity` — show the unified audit trail of intents, verdicts, approvals, and clickable Stellar Expert TX links.

**Narration:**
> "On `/judge`, anyone can verify all 6 adversarial checks live — including 3 on-chain Soroban `__check_auth` refusals directly against the `100.00 USDC` daily cap. On `/policy`, operators manage caps bounded by the Smart Account ceiling, and `/activity` gives a complete, auditable ledger of every decision and on-chain receipt."
