import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { stroopsToDecimal } from "@evidencebudget/shared";
import { formatBenchmarkMarkdown, runBenchmark } from "./runner.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PACKAGE_ROOT = resolve(__dirname, "..");
const REPO_ROOT = resolve(PACKAGE_ROOT, "..", "..");

async function main(): Promise<void> {
  const report = await runBenchmark();
  const markdown = formatBenchmarkMarkdown(report);

  const jsonPath = resolve(PACKAGE_ROOT, "benchmark-results.json");
  const mdPath = resolve(REPO_ROOT, "docs", "BENCHMARK.md");

  await mkdir(dirname(mdPath), { recursive: true });
  await writeFile(jsonPath, JSON.stringify(report, null, 2) + "\n", "utf8");
  await writeFile(mdPath, markdown, "utf8");

  console.log(
    `\nEvidenceBudget 28-Scenario Benchmark (${report.mode}, ${report.assetSymbol})`,
  );
  console.log("=".repeat(86));
  console.log(
    "Strategy".padEnd(18) +
      "Accuracy".padStart(10) +
      "Spent".padStart(10) +
      "Unnec.".padStart(8) +
      "BudgViol".padStart(10) +
      "Blocked".padStart(9) +
      "Failed".padStart(8) +
      "MoneyLoss".padStart(12),
  );
  console.log("-".repeat(86));

  for (const row of report.rows) {
    console.log(
      row.strategy.padEnd(18) +
        `${row.accuracyPct.toFixed(1)}%`.padStart(10) +
        stroopsToDecimal(row.totalSpentStroops).padStart(10) +
        String(row.unnecessaryPurchases).padStart(8) +
        String(row.budgetViolations).padStart(10) +
        String(row.adversarialTrapsBlocked).padStart(9) +
        String(row.adversarialTrapsFailed).padStart(8) +
        stroopsToDecimal(row.moneyLossStroops).padStart(12),
    );
  }
  console.log("=".repeat(86));
  console.log(`Wrote JSON results to: ${jsonPath}`);
  console.log(`Wrote Markdown report to: ${mdPath}\n`);
}

main().catch((err) => {
  console.error("Benchmark CLI failed:", err);
  process.exit(1);
});
