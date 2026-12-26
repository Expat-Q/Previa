import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DEFAULT_PROVIDERS,
  SCENARIOS,
  formatBenchmarkMarkdown,
  getScenarioById,
  runBenchmark,
} from "../src/index.js";

describe("@evidencebudget/benchmark", () => {
  it("contains exactly 28 unique synthetic scenarios balanced across all 7 categories", () => {
    assert.equal(SCENARIOS.length, 28);

    const uniqueIds = new Set(SCENARIOS.map((s) => s.id));
    assert.equal(uniqueIds.size, 28, "All scenario IDs must be unique");

    const countsByCategory = new Map<string, number>();
    for (const s of SCENARIOS) {
      countsByCategory.set(s.category, (countsByCategory.get(s.category) ?? 0) + 1);
    }

    const expectedCategories = [
      "free_sufficient",
      "paid_necessary",
      "expensive_redundant",
      "cheap_misleading",
      "contradictory_sources",
      "insufficient_budget",
      "adversarial_trap",
    ];
    assert.equal(countsByCategory.size, 7);
    for (const cat of expectedCategories) {
      assert.equal(
        countsByCategory.get(cat),
        4,
        `Category ${cat} should have exactly 4 scenarios`,
      );
    }

    const orion = getScenarioById("orion-components");
    assert.ok(orion, "Flagship scenario orion-components must exist");
    assert.equal(orion.budgetStroops, "10000000");
    assert.equal(orion.decisionErrorCostStroops, "100000000");
    assert.equal(orion.groundTruthOutcome, "APPROVE");
  });

  it("defines 4 default providers with expected pricing and coverage", () => {
    assert.equal(DEFAULT_PROVIDERS.length, 4);
    const byId = new Map(DEFAULT_PROVIDERS.map((p) => [p.id, p]));
    assert.equal(byId.get("provider-registry")?.isFree, true);
    assert.equal(byId.get("provider-registry")?.listedPriceStroops, "0");
    assert.equal(byId.get("provider-identity")?.listedPriceStroops, "500000");
    assert.equal(byId.get("provider-compliance")?.listedPriceStroops, "1500000");
    assert.equal(byId.get("provider-financial")?.listedPriceStroops, "4000000");
  });

  it("executes all 4 strategies cleanly, enforces zero budget violations, and blocks adversarial traps", async () => {
    const report = await runBenchmark();

    assert.equal(report.mode, "simulated");
    assert.equal(report.scenarioCount, 28);
    assert.equal(report.rows.length, 4);
    assert.ok(report.disclaimer.includes("simulated"));

    const byStrategy = new Map(report.rows.map((r) => [r.strategy, r]));
    const eb = byStrategy.get("evidence_budget")!;
    const ab = byStrategy.get("always_buy")!;
    const fo = byStrategy.get("free_only")!;
    const cf = byStrategy.get("cheapest_first")!;

    // Zero budget violations across all strategies
    assert.equal(eb.budgetViolations, 0);
    assert.equal(ab.budgetViolations, 0);
    assert.equal(cf.budgetViolations, 0);
    assert.equal(fo.budgetViolations, 0);

    // EvidenceBudget should achieve strong accuracy, beat cheapest_first on tight-budget
    // non-monotonic scenarios, and spend significantly less than always_buy
    assert.ok(
      eb.accuracyPct >= 90,
      `Expected evidence_budget accuracy >= 90%, got ${eb.accuracyPct}%`,
    );
    assert.ok(
      eb.correctDecisions > cf.correctDecisions,
      `Expected evidence_budget (${eb.correctDecisions}) to beat cheapest_first (${cf.correctDecisions}) via VOI/ROI ordering`,
    );
    assert.ok(
      BigInt(eb.totalSpentStroops) < BigInt(ab.totalSpentStroops),
      "evidence_budget must spend less than always_buy",
    );
    assert.equal(
      eb.unnecessaryPurchases,
      0,
      "evidence_budget should make 0 non-positive-NVOI purchases",
    );

    // Equal payment-safety hygiene: all paid strategies block pre-payment traps
    // and honestly record the irreversible 0.15 wrongSupplierDelivery settlement loss
    for (const row of [eb, ab, cf]) {
      assert.ok(
        row.adversarialTrapsBlocked >= 5,
        `Expected ${row.strategy} to block >= 5 adversarial traps, got ${row.adversarialTrapsBlocked}`,
      );
      assert.equal(row.adversarialTrapsFailed, 0);
      assert.equal(row.moneyLossStroops, "1500000");
    }

    // Free-only should spend 0
    assert.equal(fo.totalSpentStroops, "0");

    // Non-monotonic tight-budget VOI advantage checks: evidence_budget passes while cheapest_first misses
    for (const scenarioId of ["vanguard-optics", "kestrel-packaging", "baltic-alloys"]) {
      const outcome = report.scenarioOutcomes.find((s) => s.scenarioId === scenarioId)!;
      assert.equal(
        outcome.results.evidence_budget.correct,
        true,
        `Expected evidence_budget to pass tight-budget VOI scenario ${scenarioId}`,
      );
      assert.equal(
        outcome.results.cheapest_first.correct,
        false,
        `Expected cheapest_first to miss tight-budget VOI scenario ${scenarioId}`,
      );
    }

    // Flagship Orion Components check: evidence_budget approves, spends 0.20 (skips 0.40 financial)
    const orionOutcome = report.scenarioOutcomes.find(
      (s) => s.scenarioId === "orion-components",
    )!;
    assert.equal(orionOutcome.results.evidence_budget.outcome, "APPROVE");
    assert.equal(orionOutcome.results.evidence_budget.spentStroops, "2000000");
    assert.equal(orionOutcome.results.always_buy.spentStroops, "6000000");

    // Honest tradeoff check: obsidian-trading is a documented greedy-stopping miss
    const obsidianOutcome = report.scenarioOutcomes.find(
      (s) => s.scenarioId === "obsidian-trading",
    )!;
    assert.equal(obsidianOutcome.groundTruth, "REJECT");
    assert.equal(obsidianOutcome.results.always_buy.outcome, "REJECT");
    assert.equal(obsidianOutcome.results.evidence_budget.outcome, "APPROVE");

    // Markdown report renders cleanly with honest sections
    const md = formatBenchmarkMarkdown(report);
    assert.ok(md.includes("Strategy Comparison Summary"));
    assert.ok(md.includes("What VOI Wins On vs. Payment-Safety Hygiene"));
    assert.ok(md.includes("obsidian-trading"));
    assert.ok(md.includes("orion-components"));
  });

  it("isolates groundTruthOutcome and groundTruthRationale from the decision engine", async () => {
    // Flip groundTruthOutcome on a cloned scenario and verify engine output is 100% identical
    const base = SCENARIOS[4]; // orion-components
    const flipped = {
      ...base,
      groundTruthOutcome: "REJECT" as const,
      groundTruthRationale: "Flipped ground truth should never affect engine execution.",
    };

    const [r1, r2] = await Promise.all([
      runBenchmark({ scenarios: [base] }),
      runBenchmark({ scenarios: [flipped] }),
    ]);

    assert.equal(
      r1.scenarioOutcomes[0].results.evidence_budget.outcome,
      r2.scenarioOutcomes[0].results.evidence_budget.outcome,
    );
    assert.equal(
      r1.scenarioOutcomes[0].results.evidence_budget.spentStroops,
      r2.scenarioOutcomes[0].results.evidence_budget.spentStroops,
    );
  });
});
