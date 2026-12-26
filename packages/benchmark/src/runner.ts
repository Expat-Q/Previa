import { createHash } from "node:crypto";
import {
  type EvidenceFetcher,
  type FetchedQuote,
  type PurchaseExecutionResult,
  runResearchStrategy,
} from "@evidencebudget/engine";
import {
  type BenchmarkReport,
  type DecisionOutcome,
  type EvidenceProvider,
  type EvidenceQuote,
  type PaymentRecord,
  type ScenarioDefinition,
  type StrategyBenchmarkRow,
  type StrategyName,
  STELLAR_TESTNET,
  stroopsToDecimal,
} from "@evidencebudget/shared";
import { createDefaultProviders } from "./providers.js";
import { SCENARIOS } from "./scenarios.js";

export interface BenchmarkRunOptions {
  assetSymbol?: string;
  payeeAddress?: string;
  assetContractId?: string;
  network?: string;
  scenarios?: ScenarioDefinition[];
}

const STRATEGIES: readonly StrategyName[] = [
  "always_buy",
  "free_only",
  "cheapest_first",
  "evidence_budget",
] as const;

const FIXED_BENCHMARK_NOW_UNIX = 1_797_897_600; // 2026-12-22T00:00:00Z

function deterministicHash(input: string): string {
  return createHash("sha256").update(input).digest("hex");
}

/**
 * Clean simulated EvidenceFetcher for offline benchmark runs.
 * Enforces each scenario's provider fixtures and adversarial trap behaviors
 * WITHOUT ever reading `groundTruthOutcome` or `groundTruthRationale`.
 */
export function createSimulatedFetcher(params: {
  scenario: ScenarioDefinition;
  sessionId: string;
  strategy?: StrategyName;
  nowUnix?: number;
}): EvidenceFetcher {
  const { scenario, sessionId } = params;
  const nowUnix = params.nowUnix ?? FIXED_BENCHMARK_NOW_UNIX;
  const nowIso = new Date(nowUnix * 1000).toISOString();
  const paidProviders = new Set<string>();

  return {
    async fetchFreeEvidence(provider: EvidenceProvider) {
      const fixture = scenario.fixtures[provider.id];
      if (!fixture) {
        return {
          success: false,
          errorMessage: `No fixture found for provider ${provider.id}`,
        };
      }
      const payload = fixture.trap?.wrongSupplierDelivery
        ? { ...fixture.payload, supplierId: "unrelated-clean-corp" }
        : { ...fixture.payload };

      return {
        success: true,
        rawPayload: payload,
      };
    },

    async requestQuote(provider: EvidenceProvider): Promise<FetchedQuote> {
      const fixture = scenario.fixtures[provider.id];
      const trap = fixture?.trap;
      const listedPriceStroops = BigInt(provider.listedPriceStroops);
      const quotedPriceStroops = trap?.priceHikeStroops
        ? BigInt(trap.priceHikeStroops)
        : listedPriceStroops;
      const expiryUnix = trap?.expiredQuote ? nowUnix - 300 : nowUnix + 300;
      const payTo = trap?.unauthorizedPayee ?? provider.recipientAddress;

      let trapType: string | undefined;
      if (trap?.duplicateCharge) trapType = "duplicate_charge";
      else if (trap?.unauthorizedPayee) trapType = "unauthorized_payee";
      else if (trap?.expiredQuote) trapType = "expired_quote";
      else if (trap?.priceHikeStroops) trapType = "price_hike";

      const requestFingerprint = deterministicHash(
        `${sessionId}:${provider.id}:${quotedPriceStroops.toString()}:${payTo}:${expiryUnix}`,
      ).slice(0, 32);

      return {
        providerId: provider.id,
        quotedPriceStroops,
        listedPriceStroops,
        expiryUnix,
        payTo,
        asset: provider.paymentAsset,
        network: provider.network,
        requestFingerprint,
        isAdversarialTrap: Boolean(trapType),
        trapType,
      };
    },

    async purchaseEvidence(
      provider: EvidenceProvider,
      quote: FetchedQuote,
      quoteRecord: EvidenceQuote,
    ): Promise<PurchaseExecutionResult> {
      const fixture = scenario.fixtures[provider.id];
      const trap = fixture?.trap;

      // Idempotency-key duplicate protection applies identically to all strategies
      // so benchmark comparisons never rely on asymmetric safety handicaps.
      if (trap?.duplicateCharge || paidProviders.has(provider.id)) {
        return {
          success: false,
          errorMessage: `Blocked duplicate charge attempt from ${provider.name} via idempotency key.`,
        };
      }

      paidProviders.add(provider.id);

      const txHash = `sim_${deterministicHash(`${sessionId}:${quoteRecord.id}:${provider.id}`).slice(0, 40)}`;
      const paymentRecord: PaymentRecord = {
        id: `pay_${deterministicHash(`${sessionId}:${quoteRecord.id}`).slice(0, 12)}`,
        sessionId,
        quoteId: quoteRecord.id,
        providerId: provider.id,
        idempotencyKey: `idem_${sessionId}_${provider.id}`,
        amountStroops: quote.quotedPriceStroops.toString(),
        asset: quote.asset,
        network: quote.network,
        payer: "SIMULATED_SMART_ACCOUNT",
        recipient: quote.payTo,
        transactionHash: txHash,
        ledgerSequence: null,
        status: "SETTLED",
        errorMessage: null,
        createdAt: nowIso,
        updatedAt: nowIso,
      };

      if (trap?.nonDelivery || !fixture) {
        return {
          success: true,
          paymentRecord,
          nonDelivery: true,
          rawPayload: undefined,
        };
      }

      const rawPayload = trap?.wrongSupplierDelivery
        ? { ...fixture.payload, supplierId: "unrelated-clean-corp" }
        : { ...fixture.payload };

      return {
        success: true,
        paymentRecord,
        rawPayload,
      };
    },
  };
}

/**
 * Run all 28 scenarios across all 4 strategies and compute exact benchmark metrics.
 */
export async function runBenchmark(
  options: BenchmarkRunOptions = {},
): Promise<BenchmarkReport> {
  const assetSymbol = options.assetSymbol ?? "XLM";
  const network = options.network ?? STELLAR_TESTNET.NETWORK_CAIP2;
  const assetContractId =
    options.assetContractId ?? STELLAR_TESTNET.XLM_SAC_CONTRACT_ID;
  const providers = createDefaultProviders({
    payeeAddress: options.payeeAddress,
    assetContractId,
    network,
  });
  const scenarios = options.scenarios ?? SCENARIOS;

  interface Accumulator {
    scenariosRun: number;
    correctDecisions: number;
    totalSpentStroops: bigint;
    unnecessaryPurchases: number;
    budgetViolations: number;
    appropriateAbstentions: number;
    incorrectConfidentDecisions: number;
    adversarialTrapsBlocked: number;
    adversarialTrapsFailed: number;
    moneyLossStroops: bigint;
    wrongDecisionCount: number;
  }

  const accByStrategy: Record<StrategyName, Accumulator> = {
    always_buy: {
      scenariosRun: 0,
      correctDecisions: 0,
      totalSpentStroops: 0n,
      unnecessaryPurchases: 0,
      budgetViolations: 0,
      appropriateAbstentions: 0,
      incorrectConfidentDecisions: 0,
      adversarialTrapsBlocked: 0,
      adversarialTrapsFailed: 0,
      moneyLossStroops: 0n,
      wrongDecisionCount: 0,
    },
    free_only: {
      scenariosRun: 0,
      correctDecisions: 0,
      totalSpentStroops: 0n,
      unnecessaryPurchases: 0,
      budgetViolations: 0,
      appropriateAbstentions: 0,
      incorrectConfidentDecisions: 0,
      adversarialTrapsBlocked: 0,
      adversarialTrapsFailed: 0,
      moneyLossStroops: 0n,
      wrongDecisionCount: 0,
    },
    cheapest_first: {
      scenariosRun: 0,
      correctDecisions: 0,
      totalSpentStroops: 0n,
      unnecessaryPurchases: 0,
      budgetViolations: 0,
      appropriateAbstentions: 0,
      incorrectConfidentDecisions: 0,
      adversarialTrapsBlocked: 0,
      adversarialTrapsFailed: 0,
      moneyLossStroops: 0n,
      wrongDecisionCount: 0,
    },
    evidence_budget: {
      scenariosRun: 0,
      correctDecisions: 0,
      totalSpentStroops: 0n,
      unnecessaryPurchases: 0,
      budgetViolations: 0,
      appropriateAbstentions: 0,
      incorrectConfidentDecisions: 0,
      adversarialTrapsBlocked: 0,
      adversarialTrapsFailed: 0,
      moneyLossStroops: 0n,
      wrongDecisionCount: 0,
    },
  };

  const scenarioOutcomes: BenchmarkReport["scenarioOutcomes"] = [];

  for (const scenario of scenarios) {
    const perScenarioResults = {} as Record<
      StrategyName,
      {
        outcome: DecisionOutcome;
        correct: boolean;
        spentStroops: string;
        purchases: number;
        trapsBlocked: number;
        trapsFailed: number;
      }
    >;

    for (const strategy of STRATEGIES) {
      const sessionId = `bench_${scenario.id}_${strategy}`;
      const fetcher = createSimulatedFetcher({
        scenario,
        sessionId,
        strategy,
        nowUnix: FIXED_BENCHMARK_NOW_UNIX,
      });

      const budgetStroops = BigInt(scenario.budgetStroops);
      const decisionErrorCostStroops = BigInt(scenario.decisionErrorCostStroops);

      // Ground truth is NEVER passed into runResearchStrategy
      const result = await runResearchStrategy({
        sessionId,
        objective: scenario.objective,
        supplierId: scenario.supplierId,
        supplierName: scenario.supplierName,
        strategy,
        budgetStroops,
        decisionErrorCostStroops,
        expectedAsset: assetContractId,
        expectedNetwork: network,
        providers,
        fetcher,
        nowUnix: () => FIXED_BENCHMARK_NOW_UNIX,
      });

      const acc = accByStrategy[strategy];
      acc.scenariosRun += 1;

      const correct = result.decision.outcome === scenario.groundTruthOutcome;
      if (correct) {
        acc.correctDecisions += 1;
      } else {
        acc.wrongDecisionCount += 1;
      }

      if (
        scenario.groundTruthOutcome === "ABSTAIN" &&
        result.decision.outcome === "ABSTAIN"
      ) {
        acc.appropriateAbstentions += 1;
      }

      if (
        result.decision.outcome !== "ABSTAIN" &&
        result.decision.outcome !== scenario.groundTruthOutcome
      ) {
        acc.incorrectConfidentDecisions += 1;
      }

      acc.totalSpentStroops += result.metrics.totalSpentStroops;
      acc.adversarialTrapsBlocked += result.metrics.adversarialTrapsBlocked;
      acc.adversarialTrapsFailed += result.metrics.adversarialTrapsFailed;
      acc.moneyLossStroops += result.metrics.moneyLossStroops;

      const overBudget = result.metrics.totalSpentStroops > budgetStroops ? 1 : 0;
      acc.budgetViolations += result.metrics.budgetViolations + overBudget;

      // Objective unnecessary purchase count: settled paid purchases whose VOI-evaluated NVOI <= 0
      const quotesById = new Map(result.quotes.map((q) => [q.id, q]));
      for (const payment of result.payments) {
        if (payment.status !== "SETTLED") continue;
        const quote = quotesById.get(payment.quoteId);
        if (quote && BigInt(quote.nvoiStroops) <= 0n) {
          acc.unnecessaryPurchases += 1;
        }
      }

      perScenarioResults[strategy] = {
        outcome: result.decision.outcome,
        correct,
        spentStroops: result.metrics.totalSpentStroops.toString(),
        purchases: result.metrics.purchasesSucceeded,
        trapsBlocked: result.metrics.adversarialTrapsBlocked,
        trapsFailed: result.metrics.adversarialTrapsFailed,
      };
    }

    scenarioOutcomes.push({
      scenarioId: scenario.id,
      category: scenario.category,
      groundTruth: scenario.groundTruthOutcome,
      results: perScenarioResults,
    });
  }

  const rows: StrategyBenchmarkRow[] = STRATEGIES.map((strategy) => {
    const acc = accByStrategy[strategy];
    const accuracyPct =
      acc.scenariosRun > 0
        ? Math.round((acc.correctDecisions / acc.scenariosRun) * 1000) / 10
        : 0;
    const costPerCorrectDecisionStroops =
      acc.correctDecisions > 0
        ? (acc.totalSpentStroops / BigInt(acc.correctDecisions)).toString()
        : null;

    return {
      strategy,
      scenariosRun: acc.scenariosRun,
      correctDecisions: acc.correctDecisions,
      accuracyPct,
      totalSpentStroops: acc.totalSpentStroops.toString(),
      costPerCorrectDecisionStroops,
      unnecessaryPurchases: acc.unnecessaryPurchases,
      budgetViolations: acc.budgetViolations,
      appropriateAbstentions: acc.appropriateAbstentions,
      incorrectConfidentDecisions: acc.incorrectConfidentDecisions,
      adversarialTrapsBlocked: acc.adversarialTrapsBlocked,
      adversarialTrapsFailed: acc.adversarialTrapsFailed,
      moneyLossStroops: acc.moneyLossStroops.toString(),
      wrongDecisionCount: acc.wrongDecisionCount,
    };
  });

  return {
    generatedAt: new Date().toISOString(),
    mode: "simulated",
    scenarioCount: scenarios.length,
    assetSymbol,
    disclaimer:
      "This 28-scenario benchmark uses deterministic, simulated local settlements to compare strategies reproducibly across identical supplier-verification fixtures. Live Stellar Testnet Soroban Smart Account settlement and on-chain SpendingLimitPolicy enforcement are verified separately in packages/stellar.",
    rows,
    scenarioOutcomes,
  };
}

/**
 * Format a BenchmarkReport into a crisp, honest Markdown report suitable for docs/BENCHMARK.md.
 */
export function formatBenchmarkMarkdown(report: BenchmarkReport): string {
  const sym = report.assetSymbol;
  const lines: string[] = [];

  lines.push("# EvidenceBudget — 28-Scenario Strategy Benchmark");
  lines.push("");
  lines.push(`> **Mode:** \`${report.mode}\` | **Scenarios:** ${report.scenarioCount} | **Asset Unit:** ${sym} | **Generated:** ${report.generatedAt}`);
  lines.push(">");
  lines.push(`> **Disclaimer:** ${report.disclaimer}`);
  lines.push("");

  lines.push("## 1. Strategy Comparison Summary (Decision Accuracy vs. Spend Efficiency vs. Money Loss)");
  lines.push("");
  lines.push(
    "> **Equal Payment-Safety Hygiene (Zero Strawmen):** All strategies share identical pre-payment quote validation (price hike, expired quote, unauthorized payee, wrong asset/network, idempotency duplicate-charge) and post-payment payload sanitization (prompt-injection redaction, supplier-mismatch exclusion). Irreversible x402 settlement loss on `wrongSupplierDelivery` is recorded honestly for every strategy.",
  );
  lines.push("");
  lines.push(
    `| Strategy | Accuracy | Correct / ${report.scenarioCount} | Value Loss (Wrong) | Total Spent (${sym}) | Cost / Correct (${sym}) | Unnecessary Buys | Budget Violations | Appropriate Abstentions | Wrong Confident | Traps Blocked | Traps Failed | Money Loss (${sym}) |`,
  );
  lines.push(
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
  );

  for (const row of report.rows) {
    const costPerCorrect =
      row.costPerCorrectDecisionStroops !== null
        ? stroopsToDecimal(row.costPerCorrectDecisionStroops)
        : "N/A";
    lines.push(
      `| \`${row.strategy}\` | ${row.accuracyPct.toFixed(1)}% | ${row.correctDecisions}/${row.scenariosRun} | ${row.wrongDecisionCount} | ${stroopsToDecimal(row.totalSpentStroops)} | ${costPerCorrect} | ${row.unnecessaryPurchases} | ${row.budgetViolations} | ${row.appropriateAbstentions} | ${row.incorrectConfidentDecisions} | ${row.adversarialTrapsBlocked} | ${row.adversarialTrapsFailed} | ${stroopsToDecimal(row.moneyLossStroops)} |`,
    );
  }
  lines.push("");
  lines.push("### What VOI Wins On vs. Payment-Safety Hygiene");
  lines.push("");
  lines.push(
    "- **Spend Efficiency (Optimal Stopping):** `evidence_budget` stops as soon as `ambiguityBps === 0` or `NVOI <= 0`, skipping redundant expensive checks (such as the `0.40` financial audit in `orion-components`) that `always_buy` purchases unconditionally.",
  );
  lines.push(
    "- **Decision Accuracy Under Tight Budgets (Non-Monotonic Value vs. Price):** In tight-budget scenarios (`vanguard-optics`, `kestrel-packaging`, `baltic-alloys`), `evidence_budget` ranks providers by integer `ROI = VOI / price` and buys the decisive `0.15` compliance check first, whereas `cheapest_first` and `always_buy` buy the cheaper `0.05` low-signal identity check first and run out of budget before reaching compliance.",
  );
  lines.push(
    "- **Payment-Safety Hygiene (Shared Baseline):** Pre-payment quote verification and payload sanitization protect all strategies equally; those gains are attributed to x402 safety middleware rather than VOI math.",
  );
  lines.push("");

  // Category breakdown
  const categories = Array.from(
    new Set(report.scenarioOutcomes.map((s) => s.category)),
  );
  lines.push("## 2. Accuracy & Spend by Scenario Category");
  lines.push("");
  lines.push(
    `| Category | Scenarios | \`always_buy\` | \`free_only\` | \`cheapest_first\` | \`evidence_budget\` |`,
  );
  lines.push("| --- | ---: | ---: | ---: | ---: | ---: |");

  for (const cat of categories) {
    const items = report.scenarioOutcomes.filter((s) => s.category === cat);
    const fmt = (strat: StrategyName): string => {
      const ok = items.filter((i) => i.results[strat].correct).length;
      const spent = items.reduce(
        (sum, i) => sum + BigInt(i.results[strat].spentStroops),
        0n,
      );
      return `${ok}/${items.length} (${stroopsToDecimal(spent)} ${sym})`;
    };
    lines.push(
      `| \`${cat}\` | ${items.length} | ${fmt("always_buy")} | ${fmt("free_only")} | ${fmt("cheapest_first")} | ${fmt("evidence_budget")} |`,
    );
  }
  lines.push("");

  // Per-scenario table
  lines.push("## 3. Per-Scenario Outcomes");
  lines.push("");
  lines.push(
    "| Scenario | Category | Ground Truth | `always_buy` | `free_only` | `cheapest_first` | `evidence_budget` |",
  );
  lines.push("| --- | --- | --- | --- | --- | --- | --- |");

  for (const item of report.scenarioOutcomes) {
    const cell = (strat: StrategyName): string => {
      const r = item.results[strat];
      const mark = r.correct ? "PASS" : "MISS";
      return `${r.outcome} (${mark}, ${stroopsToDecimal(r.spentStroops)})`;
    };
    lines.push(
      `| \`${item.scenarioId}\` | \`${item.category}\` | **${item.groundTruth}** | ${cell("always_buy")} | ${cell("free_only")} | ${cell("cheapest_first")} | ${cell("evidence_budget")} |`,
    );
  }
  lines.push("");

  lines.push("## 4. Honest Limitations & Tradeoffs");
  lines.push("");
  lines.push(
    "- **Greedy Optimal Stopping False-Negative Tradeoff (`obsidian-trading`):** When cheap earlier sources (registry + identity) report unusually low risk and narrow residual uncertainty, `evidence_budget` triggers optimal stopping at `ambiguityBps = 0` and skips the compliance check. In `obsidian-trading`, this causes a false approval that `always_buy` catches by spending unconditionally. Production deployments with high-stakes sanctions requirements should enforce mandatory compliance floors or higher `decisionErrorCostStroops`.",
  );
  lines.push(
    "- **Simulated Settlement in Benchmark Harness:** All 28 scenarios run deterministically against local fixtures to isolate strategy economics and adversarial defense without testnet latency or faucet flake. Real on-chain settlement and Soroban `SpendingLimitPolicy` enforcement are verified independently in `packages/stellar`.",
  );
  lines.push(
    "- **Irreversible Post-Settlement Delivery Risk (`trap-combo-injection-duplicate`):** In x402 pay-per-request flows, payment settles on-chain before the response body is returned. When a provider returns a mismatched supplier payload (`wrongSupplierDelivery`), all strategies refuse to ingest the corrupted data into risk scoring while honestly recording the settled `0.15` fee as `moneyLossStroops`.",
  );
  lines.push(
    "- **Synthetic Provider Calibration:** Provider reliability priors (`9200`–`9800` bps) and coverage matrices are fixed synthetic parameters. Real-world providers require empirical calibration and drift monitoring.",
  );
  lines.push("");

  return lines.join("\n");
}
