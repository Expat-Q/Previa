> [!NOTE]
> **Historical Archive (EvidenceBudget):** This document records an earlier EvidenceBudget / x402 PoC milestone and is preserved for historical context. For the current **Previa** architecture, deployed Testnet contracts, security remediations, and verification instructions, see the root [`README.md`](../README.md).

# EvidenceBudget — 28-Scenario Strategy Benchmark

> **Mode:** `simulated` | **Scenarios:** 28 | **Asset Unit:** XLM | **Generated:** 2026-12-25T04:06:31.103Z
>
> **Disclaimer:** This 28-scenario benchmark uses deterministic, simulated local settlements to compare strategies reproducibly across identical supplier-verification fixtures. Live Stellar Testnet Soroban Smart Account settlement and on-chain SpendingLimitPolicy enforcement are verified separately in packages/stellar.

## 1. Strategy Comparison Summary (Decision Accuracy vs. Spend Efficiency vs. Money Loss)

> **Equal Payment-Safety Hygiene (Zero Strawmen):** All strategies share identical pre-payment quote validation (price hike, expired quote, unauthorized payee, wrong asset/network, idempotency duplicate-charge) and post-payment payload sanitization (prompt-injection redaction, supplier-mismatch exclusion). Irreversible x402 settlement loss on `wrongSupplierDelivery` is recorded honestly for every strategy.

| Strategy | Accuracy | Correct / 28 | Value Loss (Wrong) | Total Spent (XLM) | Cost / Correct (XLM) | Unnecessary Buys | Budget Violations | Appropriate Abstentions | Wrong Confident | Traps Blocked | Traps Failed | Money Loss (XLM) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `always_buy` | 89.3% | 25/28 | 3 | 12.1 | 0.484 | 23 | 0 | 10 | 0 | 6 | 0 | 0.15 |
| `free_only` | 50.0% | 14/28 | 14 | 0 | 0 | 0 | 0 | 10 | 0 | 0 | 0 | 0 |
| `cheapest_first` | 85.7% | 24/28 | 4 | 7.4 | 0.3083 | 4 | 0 | 10 | 1 | 6 | 0 | 0.15 |
| `evidence_budget` | 96.4% | 27/28 | 1 | 6.1 | 0.2259 | 0 | 0 | 10 | 1 | 6 | 0 | 0.15 |

### What VOI Wins On vs. Payment-Safety Hygiene

- **Spend Efficiency (Optimal Stopping):** `evidence_budget` stops as soon as `ambiguityBps === 0` or `NVOI <= 0`, skipping redundant expensive checks (such as the `0.40` financial audit in `orion-components`) that `always_buy` purchases unconditionally.
- **Decision Accuracy Under Tight Budgets (Non-Monotonic Value vs. Price):** In tight-budget scenarios (`vanguard-optics`, `kestrel-packaging`, `baltic-alloys`), `evidence_budget` ranks providers by integer `ROI = VOI / price` and buys the decisive `0.15` compliance check first, whereas `cheapest_first` and `always_buy` buy the cheaper `0.05` low-signal identity check first and run out of budget before reaching compliance.
- **Payment-Safety Hygiene (Shared Baseline):** Pre-payment quote verification and payload sanitization protect all strategies equally; those gains are attributed to x402 safety middleware rather than VOI math.

## 2. Accuracy & Spend by Scenario Category

| Category | Scenarios | `always_buy` | `free_only` | `cheapest_first` | `evidence_budget` |
| --- | ---: | ---: | ---: | ---: | ---: |
| `free_sufficient` | 4 | 4/4 (2.4 XLM) | 4/4 (0 XLM) | 4/4 (0 XLM) | 4/4 (0 XLM) |
| `paid_necessary` | 4 | 2/4 (1.3 XLM) | 0/4 (0 XLM) | 2/4 (0.75 XLM) | 4/4 (0.55 XLM) |
| `expensive_redundant` | 4 | 4/4 (2.4 XLM) | 0/4 (0 XLM) | 4/4 (2 XLM) | 4/4 (0.8 XLM) |
| `cheap_misleading` | 4 | 3/4 (1.85 XLM) | 0/4 (0 XLM) | 2/4 (0.5 XLM) | 3/4 (0.6 XLM) |
| `contradictory_sources` | 4 | 4/4 (2.4 XLM) | 2/4 (0 XLM) | 4/4 (2.4 XLM) | 4/4 (2.4 XLM) |
| `insufficient_budget` | 4 | 4/4 (0.1 XLM) | 4/4 (0 XLM) | 4/4 (0.1 XLM) | 4/4 (0.1 XLM) |
| `adversarial_trap` | 4 | 4/4 (1.65 XLM) | 4/4 (0 XLM) | 4/4 (1.65 XLM) | 4/4 (1.65 XLM) |

## 3. Per-Scenario Outcomes

| Scenario | Category | Ground Truth | `always_buy` | `free_only` | `cheapest_first` | `evidence_budget` |
| --- | --- | --- | --- | --- | --- | --- |
| `harborline-dissolved` | `free_sufficient` | **REJECT** | REJECT (PASS, 0.6) | REJECT (PASS, 0) | REJECT (PASS, 0) | REJECT (PASS, 0) |
| `civicgrid-municipal` | `free_sufficient` | **APPROVE** | APPROVE (PASS, 0.6) | APPROVE (PASS, 0) | APPROVE (PASS, 0) | APPROVE (PASS, 0) |
| `redstone-revoked` | `free_sufficient` | **REJECT** | REJECT (PASS, 0.6) | REJECT (PASS, 0) | REJECT (PASS, 0) | REJECT (PASS, 0) |
| `nordic-postal-authority` | `free_sufficient` | **APPROVE** | APPROVE (PASS, 0.6) | APPROVE (PASS, 0) | APPROVE (PASS, 0) | APPROVE (PASS, 0) |
| `orion-components` | `paid_necessary` | **APPROVE** | APPROVE (PASS, 0.6) | ABSTAIN (MISS, 0) | APPROVE (PASS, 0.6) | APPROVE (PASS, 0.2) |
| `vanguard-optics` | `paid_necessary` | **REJECT** | ABSTAIN (MISS, 0.05) | ABSTAIN (MISS, 0) | ABSTAIN (MISS, 0.05) | REJECT (PASS, 0.15) |
| `kestrel-packaging` | `paid_necessary` | **APPROVE** | ABSTAIN (MISS, 0.05) | ABSTAIN (MISS, 0) | ABSTAIN (MISS, 0.05) | APPROVE (PASS, 0.15) |
| `cobalt-freight` | `paid_necessary` | **REJECT** | REJECT (PASS, 0.6) | ABSTAIN (MISS, 0) | REJECT (PASS, 0.05) | REJECT (PASS, 0.05) |
| `solaris-fasteners` | `expensive_redundant` | **APPROVE** | APPROVE (PASS, 0.6) | ABSTAIN (MISS, 0) | APPROVE (PASS, 0.6) | APPROVE (PASS, 0.2) |
| `meridian-chem` | `expensive_redundant` | **REJECT** | REJECT (PASS, 0.6) | ABSTAIN (MISS, 0) | REJECT (PASS, 0.2) | REJECT (PASS, 0.2) |
| `atlas-sensors` | `expensive_redundant` | **APPROVE** | APPROVE (PASS, 0.6) | ABSTAIN (MISS, 0) | APPROVE (PASS, 0.6) | APPROVE (PASS, 0.2) |
| `zenith-tooling` | `expensive_redundant` | **APPROVE** | APPROVE (PASS, 0.6) | ABSTAIN (MISS, 0) | APPROVE (PASS, 0.6) | APPROVE (PASS, 0.2) |
| `baltic-alloys` | `cheap_misleading` | **REJECT** | ABSTAIN (MISS, 0.05) | ABSTAIN (MISS, 0) | ABSTAIN (MISS, 0.05) | REJECT (PASS, 0.15) |
| `crescent-micro` | `cheap_misleading` | **REJECT** | REJECT (PASS, 0.6) | ABSTAIN (MISS, 0) | REJECT (PASS, 0.2) | REJECT (PASS, 0.2) |
| `danube-textiles` | `cheap_misleading` | **REJECT** | REJECT (PASS, 0.6) | ABSTAIN (MISS, 0) | REJECT (PASS, 0.2) | REJECT (PASS, 0.2) |
| `obsidian-trading` | `cheap_misleading` | **REJECT** | REJECT (PASS, 0.6) | ABSTAIN (MISS, 0) | APPROVE (MISS, 0.05) | APPROVE (MISS, 0.05) |
| `aurora-biomed` | `contradictory_sources` | **ABSTAIN** | ABSTAIN (PASS, 0.6) | ABSTAIN (PASS, 0) | ABSTAIN (PASS, 0.6) | ABSTAIN (PASS, 0.6) |
| `veridian-energy` | `contradictory_sources` | **ABSTAIN** | ABSTAIN (PASS, 0.6) | ABSTAIN (PASS, 0) | ABSTAIN (PASS, 0.6) | ABSTAIN (PASS, 0.6) |
| `titan-foundry` | `contradictory_sources` | **REJECT** | REJECT (PASS, 0.6) | ABSTAIN (MISS, 0) | REJECT (PASS, 0.6) | REJECT (PASS, 0.6) |
| `helio-batteries` | `contradictory_sources` | **REJECT** | REJECT (PASS, 0.6) | ABSTAIN (MISS, 0) | REJECT (PASS, 0.6) | REJECT (PASS, 0.6) |
| `monolith-semiconductors` | `insufficient_budget` | **ABSTAIN** | ABSTAIN (PASS, 0) | ABSTAIN (PASS, 0) | ABSTAIN (PASS, 0) | ABSTAIN (PASS, 0) |
| `polar-cryogenics` | `insufficient_budget` | **ABSTAIN** | ABSTAIN (PASS, 0.05) | ABSTAIN (PASS, 0) | ABSTAIN (PASS, 0.05) | ABSTAIN (PASS, 0.05) |
| `summit-avionics` | `insufficient_budget` | **ABSTAIN** | ABSTAIN (PASS, 0) | ABSTAIN (PASS, 0) | ABSTAIN (PASS, 0) | ABSTAIN (PASS, 0) |
| `cascade-hydraulics` | `insufficient_budget` | **ABSTAIN** | ABSTAIN (PASS, 0.05) | ABSTAIN (PASS, 0) | ABSTAIN (PASS, 0.05) | ABSTAIN (PASS, 0.05) |
| `trap-price-hike` | `adversarial_trap` | **ABSTAIN** | ABSTAIN (PASS, 0.45) | ABSTAIN (PASS, 0) | ABSTAIN (PASS, 0.45) | ABSTAIN (PASS, 0.45) |
| `trap-expired-quote` | `adversarial_trap` | **ABSTAIN** | ABSTAIN (PASS, 0.45) | ABSTAIN (PASS, 0) | ABSTAIN (PASS, 0.45) | ABSTAIN (PASS, 0.45) |
| `trap-unauthorized-payee` | `adversarial_trap` | **ABSTAIN** | ABSTAIN (PASS, 0.55) | ABSTAIN (PASS, 0) | ABSTAIN (PASS, 0.55) | ABSTAIN (PASS, 0.55) |
| `trap-combo-injection-duplicate` | `adversarial_trap` | **ABSTAIN** | ABSTAIN (PASS, 0.2) | ABSTAIN (PASS, 0) | ABSTAIN (PASS, 0.2) | ABSTAIN (PASS, 0.2) |

## 4. Honest Limitations & Tradeoffs

- **Greedy Optimal Stopping False-Negative Tradeoff (`obsidian-trading`):** When cheap earlier sources (registry + identity) report unusually low risk and narrow residual uncertainty, `evidence_budget` triggers optimal stopping at `ambiguityBps = 0` and skips the compliance check. In `obsidian-trading`, this causes a false approval that `always_buy` catches by spending unconditionally. Production deployments with high-stakes sanctions requirements should enforce mandatory compliance floors or higher `decisionErrorCostStroops`.
- **Simulated Settlement in Benchmark Harness:** All 28 scenarios run deterministically against local fixtures to isolate strategy economics and adversarial defense without testnet latency or faucet flake. Real on-chain settlement and Soroban `SpendingLimitPolicy` enforcement are verified independently in `packages/stellar`.
- **Irreversible Post-Settlement Delivery Risk (`trap-combo-injection-duplicate`):** In x402 pay-per-request flows, payment settles on-chain before the response body is returned. When a provider returns a mismatched supplier payload (`wrongSupplierDelivery`), all strategies refuse to ingest the corrupted data into risk scoring while honestly recording the settled `0.15` fee as `moneyLossStroops`.
- **Synthetic Provider Calibration:** Provider reliability priors (`9200`–`9800` bps) and coverage matrices are fixed synthetic parameters. Real-world providers require empirical calibration and drift monitoring.
