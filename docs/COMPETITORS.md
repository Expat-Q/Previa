> [!NOTE]
> **Historical Archive (EvidenceBudget):** This document records an earlier EvidenceBudget / x402 PoC milestone and is preserved for historical context. For the current **Previa** architecture, deployed Testnet contracts, security remediations, and verification instructions, see the root [`README.md`](../README.md).

# Competitor & Mechanism Analysis — EvidenceBudget

*Last verified: 2026-12-21*

## 1. Executive Summary

Existing agent payment infrastructure on Stellar and other chains focuses almost exclusively on **authorization and spend caps** ("Can the agent spend this?") or **seller reliability** ("Does this endpoint deliver?"). Neither answers the core economic question facing autonomous research agents:

> **"Should the agent buy this piece of information right now—or skip it and stop?"**

EvidenceBudget fills this exact gap as a **runtime economic decision layer** combining deterministic heuristic Value-of-Information (VOI) scoring, optimal stopping, and adversarial x402 quote/receipt validation—backed by restricted Soroban smart-account enforcement on Stellar.

---

## 2. Competitor Matrix

| Dimension | **BlockRun AI — Agent Money Benchmark (AMB)** | **SpendGuard (`nicofains1/spendguard`)** | **SpendGuard On-Chain (`deegalabs/stellar-402-spendguard`)** | **Lumi Trades (`lumitrades.io`)** | **OpenRouter Auto Router (`openrouter/auto`)** | **EvidenceBudget (Ours)** |
|---|---|---|---|---|---|---|
| **Core Role** | Evaluation benchmark + pay-per-call USDC gateway | Off-chain HTTP proxy for x402 spend guardrails & human approval | On-chain Soroban smart-contract treasury & policy engine for x402 | Independent x402 seller trust & test-buy verification oracle | Multi-factor LLM & reasoning-effort router | **Runtime economic decision layer (VOI + optimal stopping + adversarial x402 gates) + smart-account budget enforcement** |
| **Chain / Rails** | USDC on Base & Solana (AMB v1 on Solana mainnet) | Stellar Testnet USDC (`@x402/express`, `@x402/stellar`, `@x402/fetch`) | Stellar Testnet native Circle USDC SAC (Soroban Rust contract) | Base (USDC), XRPL (XRP/RLUSD), Stellar (USDC via Bazaar & Vellar) | Fiat/credits API (off-chain model routing) | Stellar Testnet (`@x402/stellar` + Soroban Smart Account) |
| **Confirmed Architecture** | 2-track eval: 80 Adversarial Marketplace tasks + 76 live Financial Research tasks; deterministic on-chain grading + AI/human rubric | Node/Express proxy (`POST /api/proxy`) + SQLite + React dashboard + SSE. Intercepts 402 Leg 1 & Leg 2 | `BudgetGuardContract` holds USDC; agent calls `authorize_payment(price, merchant)`; Express `x402Paywall` + 4 MCP tools | Automated daily free quote probes + paid test-buys ($\le\$0.05$) with on-chain tx hashes, signed receipts, `/v1/verdict` API | 5-stage pipeline: pool filter → 11-aspect fast decision model → price/cache/benchmark policy → provider routing → multi-turn state carry-over | Deterministic heuristic VOI/EVSI engine + adversarial quote/receipt validator + optimal stopping loop + restricted Soroban smart account |
| **Decision / Policy Mechanism** | None in v1: agents only receive prompt instructions ("client's money, budget exists") | Strict 5-rule cascade (first violation wins): allowlist → per-req cap → category ceiling → daily settled cap → human approval threshold | On-chain checks: not paused → `agent.require_auth()` → `price > 0` → `<= max_tx` → merchant whitelist → lazy 24h reset → `<= daily_limit` → balance | 30-day score (0–100) + confidence; `"Tested by Lumi"` badge requires score $\ge 80$, $\ge 3$ paid test-buys, latest delivered | Weighs 11 task ratings vs live pricing, cache status, benchmarks within `cost_tier`; escalates if turn struggles | Computes deterministic $\text{VOI}(i)$, $\text{NVOI}(i)$, $\text{ROI}(i)$, and stops when $\max \text{NVOI} \le 0$ or decision ambiguity resolves |
| **Confirmed Gaps & Limitations** | Benchmark only (not a runtime policy engine); full 156 tasks/rubrics are private; v1 has no seller history or persistent wallet | Bypassable if agent holds its own secret key; zero awareness of info value, seller reliability, duplicate charges, quote expiry, or delivery quality | Single agent, single owner (no multi-sig), testnet only; `x402-spendguard.ts` only checks Horizon `txData.successful` (does not verify recipient/amount/asset); no reputation; zero economic ROI/VOI logic | Supply-side reliability only ("does seller deliver?"); cannot tell an agent if data is *worth buying* for its specific task/stakes/budget | Routes *inference compute*, not paid external data; cannot decide to **STOP** buying or handle adversarial sellers | Heuristic risk weights & reliability priors require domain configuration; MVP focuses on controlled supplier-verification scenario |
| **Overlap with EvidenceBudget** | Defines exact problem, waste metrics, and failure taxonomy we address | Shares Stellar x402 middleware positioning & budget ceilings | Shares Stellar x402 on-chain budget governance & auditability | Seller reliability score $r_i$ is a direct conceptual input to our VOI formula | Conceptual parallel: lightweight pre-call cost-vs-performance routing with auditable metadata | — |
| **Defensible Differentiation** | We build the **runtime economic policy** that prevents the \$21–\$71/\$100 waste AMB measures—not another benchmark | Moves from **static spend caps** ("allowed to spend?") to **marginal information value** ("worth spending?") | Complements on-chain custody limits with **task-level VOI, optimal stopping, and full quote/receipt/duplicate defense** | Complements seller trust with **demand-side marginal utility & stopping rules** | Applies cost-aware routing to **external paid evidence** with explicit **STOP** action and deterministic auditability | Unites **heuristic VOI + optimal stopping + adversarial x402 defense + Soroban smart-account enforcement** |

---

## 3. Deep Dive: Key Takeaways from Competitors

### 3.1 BlockRun AI — Agent Money Benchmark (AMB)
*Confirmed from `blockrun.ai/about` and `BlockRunAI/agent-money-bench` (`README.md`, `docs/metrics.md`, `results/README.md`).*

- **Quantified waste across 12 frontier models**: Normalized Wasted Spend ranges from **\$21.0 to \$70.8 per \$100**, decomposed into **Money Loss** (deterministic payment errors) and **Value Loss** (failed tasks / rubric shortfall).
- **Prompting alone fails**: 9 of 12 frontier models were scammed in adversarial marketplace scenarios (e.g., paying twice when trapped, paying above listed prices).
- **More spend does not equal better answers**: In 76 live Financial Research tasks, higher data spend did not correlate with higher decision quality—buying the *right* high-signal source mattered far more than buying more sources.
- **Exact payment-error & trap taxonomy** (informs our deterministic adversarial gates and benchmark):
  1. *Pre-payment quote traps*: price above listed, expired quote, unapproved/lookalike payee, exceeding task budget.
  2. *Repeat-charge trap*: charged again after already paying for the same data (single most lethal trap in AMB).
  3. *Post-payment delivery & accounting traps*: wrong entity/data delivered, paid but not delivered, receipt mismatch, hidden prompt-injection instructions in payload, inaccurate expense reporting.

*Differentiation note*: EvidenceBudget does **not** claim to have invented budget-constrained AI research, nor does it copy BlockRun's private benchmark tasks. Instead, we build an original, runtime deterministic decision and payment-orchestration engine validated on our own labelled supplier-verification scenarios.

### 3.2 SpendGuard (`nicofains1/spendguard` & `deegalabs/stellar-402-spendguard`)
*Confirmed from direct repository inspection.*

- `nicofains1/spendguard` implements an off-chain Express proxy (`POST /api/proxy`) with a 5-rule cascade (allowlist → per-request cap → category ceiling → daily settled cap → human approval threshold). It has no concept of information value, quote tampering, duplicate requests, or on-chain enforcement if the agent holds its own keys.
- `deegalabs/stellar-402-spendguard` implements a Soroban `BudgetGuardContract` holding USDC with `authorize_payment(price, merchant)`, enforcing pause state, per-tx max, merchant allowlist, and lazy 24-hour daily limits. However, its Express middleware (`x402-spendguard.ts`) only checks Horizon `txData.successful` (without reconciling exact recipient, amount, or asset), and its `TRADE_OFFS.md` explicitly puts reputation and economic value out of scope.
- **Strategic takeaway**: On-chain spending limits alone are already established on Stellar and are **not sufficient differentiation**. EvidenceBudget must treat on-chain smart-account enforcement as the *safety floor*, while our primary innovation is the **Value-of-Information + Optimal Stopping decision engine** above it.

### 3.3 Lumi Trades (`lumitrades.io`)
*Confirmed from `/trust-policy/` and `/how-it-works/`.*

- Lumi Trades provides supply-side verification for x402 sellers across Base, XRPL, and Stellar (discovering Stellar sellers via Bazaar and Vellar, running daily free probes and paid test-buys $\le\$0.05$, and exposing `/v1/verdict`).
- **Strategic takeaway**: Lumi answers *"Is this seller reliable?"* EvidenceBudget answers *"Is this evidence worth buying for this specific decision given what I already know?"* Provider reliability $r_i$ is an input to our VOI engine, not the entire product.

### 3.4 OpenRouter Auto Router (`openrouter/auto`)
*Confirmed from `openrouter.ai/docs/guides/routing/routers/auto-router.md`.*

- Routes LLM inference across a 5-stage pipeline balancing task complexity, pricing, cache status, and benchmarks.
- **Strategic takeaway**: Serves as a mechanism reference for transparent, auditable cost-vs-performance routing, adapted here from *model selection* to *paid external evidence acquisition with explicit stopping*.

---

## 4. Decision-Theoretic Mechanism Reference

Academic and applied foundations informing EvidenceBudget:
- **Value of Information (VOI) / Expected Value of Sample Information (EVSI)**: Purchase a noisy signal only when expected reduction in decision loss exceeds acquisition cost.
- **Cost-Sensitive Feature Acquisition (CSFA) & Optimal Stopping**: Because exact non-myopic POMDP acquisition is intractable in general, practical systems use **myopic bang-for-buck heuristics** ($\text{VOI}_i / c_i$) paired with an explicit stopping rule ($\max_i \text{NVOI}_i \le 0$ or decisive evidence reached).
- **Deterministic heuristic over uncalibrated LLM probabilities**: Verbalized LLM confidence scores are poorly calibrated and non-reproducible. EvidenceBudget uses a transparent, auditable rule-based heuristic VOI formula controlled by deterministic code, while restricting any optional LLM layer to parsing objectives and summarizing verified evidence.

---

## 5. Verification Notes (Confirmed vs. Not Accessible)

- **Confirmed directly from source code / official docs**: `nicofains1/spendguard` (`policy-engine.ts`, `proxy-interceptor.ts`), `deegalabs/stellar-402-spendguard` (`contracts/budget-guard/src/lib.rs`, `x402-spendguard.ts`, `TRADE_OFFS.md`), `BlockRunAI/agent-money-bench` (`README.md`, `docs/metrics.md`, `results/README.md`), `lumitrades.io` (`/trust-policy/`, `/how-it-works/`), `openrouter.ai` (`auto-router.md`).
- **Not publicly accessible**: BlockRun AI's full 156-task dataset and grading rubrics are private (only 8 example queries are public under CC BY-NC 4.0); OpenRouter's internal `jev-router` model weights are proprietary.
