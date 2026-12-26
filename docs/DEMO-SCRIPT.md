# Demo Script — EvidenceBudget (2-Minute Walkthrough)

*Target duration: ~120 seconds*
*Routes covered: `/` → `/gate` → `/policy` → `/activity`*

---

## 0:00 – 0:20 · Hook & Positioning (`/`)

**Visual:** Open `http://localhost:3000/` and highlight the headline and Signed Evidence Memo.
**Narration:**
> "Most agent wallets only ask: *Can I afford this?*
>
> **EvidenceBudget** is a policy-controlled risk gate for AI agents on Stellar. It asks: *Should I do this at all?* — and enforces the answer deterministically and on-chain.
>
> Before any `SEND` or `SWAP`, EvidenceBudget runs a 5-step gate: **Intent → Quote → Risk → Policy → Approve, Block, or Human Approval**."

---

## 0:20 – 0:55 · Scenario A — Clean Autonomous `SWAP` / `SEND` (`/gate`)

**Visual:** Navigate to `/gate`.
1. Select a clean **Testnet `USDC → XLM` `SWAP`** (or `SEND` within the `1.00` autonomous threshold, e.g., `0.10 USDC`).
2. Click **Scan & Execute**.
3. Show the 5-step trace:
   - Horizon `/paths/strict-send` quote with exact integer `minBuyStroops` (`destMin`).
   - Live Stellar intel (`tomlVerified` / StellarExpert clean, `0` critical flags).
   - Policy Engine passes all 9 `BLOCK` rules and 3 `ESCALATE` rules → **`APPROVE`**.
   - On-chain execution returns a real Testnet TX hash (`pathPaymentStrictSend` for `SWAP`, or OZ `v0.8.0` Smart Account `transfer` for `SEND`).
4. *(Optional transparency callout)* Note that for `USDC → AQUA` where Testnet lacks native liquidity, `/gate` transparently labels the preview quote as `source: "mainnet_reference_quote"`.

**Narration:**
> "In Scenario A, an agent proposes a `0.10 USDC` swap within its autonomous threshold. EvidenceBudget fetches a live Horizon SDEX quote, computes exact integer `destMin` slippage bounds, verifies Stellar telemetry, passes all 12 policy checks, and settles on Testnet with a verifiable TX hash."

---

## 0:55 – 1:25 · Scenario B — Hard Risk `REJECT` (`/gate`)

**Visual:** Stay on `/gate`.
1. Submit a **`SWAP` or `SEND` targeting a clawback-enabled asset** (e.g., `AUTH_CLAWBACK_ENABLED` with `blockClawbackAssets: true`) or an **unfunded destination account** (`UNFUNDED_TARGET`).
2. Show the Policy Engine immediately failing on `CLAWBACK_ASSET_BLOCKED` or `UNFUNDED_DESTINATION` → **`REJECT`**, `CANCELLED` receipt, zero funds moved, and target added to the **Blocklist**.

**Narration:**
> "In Scenario B, the agent targets a clawback-enabled asset or an unfunded account. Hard-reject rules fire before any signature is created, blocking execution and blocklisting the target."

---

## 1:25 – 1:45 · Scenario C — Human Approval Escalation (`/gate` → `/activity`)

**Visual:** On `/gate`, submit an intent **above `humanApprovalThresholdStroops`** (e.g., `1.50` vs `1.00` threshold) or with **missing risk metadata** (`MISSING_RISK_METADATA`).
1. Show the status pause at **`AWAITING_HUMAN_APPROVAL`** with a 300-second `ApprovalRequest` bound to a SHA-256 `approvalDigest`.
2. Approve or Block from the approval card (or `/activity`), demonstrating idempotent resolution.

**Narration:**
> "In Scenario C, the amount exceeds the autonomous threshold or telemetry is incomplete. EvidenceBudget fails closed into `AWAITING_HUMAN_APPROVAL` with a SHA-256 `approvalDigest` binding the exact asset, amount, and `minBuyStroops` until a human operator approves or blocks."

---

## 1:45 – 2:00 · Policy, On-Chain Guard & Activity (`/policy` & `/activity`)

**Visual:**
1. Open `/policy` — show `PolicyConfig` synced with the OpenZeppelin `v0.8.0` Smart Account `SpendingLimit` (`5.00 USDC` on-chain ceiling) and trigger a live on-chain attack proof (`Attempt Over-Budget Transfer` → `HostError: Error(Auth, InvalidAction)`).
2. Open `/activity` — show the unified audit trail of intents, verdicts, approvals, Stellar Expert TX links, and address registry.

**Narration:**
> "On `/policy`, operators tighten caps bounded by the on-chain Soroban `SpendingLimit`, which rejects overspend and admin escalation directly in `__check_auth`. And `/activity` gives a complete, auditable ledger of every intent, verdict, and on-chain receipt."
