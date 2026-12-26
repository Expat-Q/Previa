import { createHash } from "node:crypto";
import {
  STELLAR_ASSETS,
  type RiskFlag,
  type RiskReport,
  type RiskSeverity,
  type StellarIntelSnapshot,
  type SwapQuote,
  type TransactionIntent,
} from "@evidencebudget/shared";

export interface EvaluateTransactionRiskInput {
  intent: TransactionIntent;
  quote?: SwapQuote | null;
  intel: StellarIntelSnapshot | null;
  hasBalanceCheckFailed?: boolean;
  hasSimulationFailed?: boolean;
}

export interface TransactionRiskReport extends RiskReport {
  hardRedFlag: boolean;
  ambiguityBps: number;
  verified: boolean;
  missingSignals: string[];
}

const SEVERITY_WEIGHT_BPS: Record<RiskSeverity, number> = {
  CRITICAL: 8_500,
  HIGH: 2_500,
  MEDIUM: 1_000,
  LOW: 250,
};

function clampBps(value: number): number {
  return Math.max(0, Math.min(10_000, Math.round(value)));
}

function deriveOverallSeverity(
  flags: RiskFlag[],
  riskScoreBps: number,
): RiskSeverity {
  if (flags.some((f) => f.severity === "CRITICAL")) {
    return "CRITICAL";
  }
  if (flags.some((f) => f.severity === "HIGH") || riskScoreBps >= 5_000) {
    return "HIGH";
  }
  if (flags.some((f) => f.severity === "MEDIUM") || riskScoreBps >= 1_000) {
    return "MEDIUM";
  }
  return "LOW";
}

/**
 * Deterministic, action-aware Stellar transaction risk engine.
 * Evaluates Horizon, Soroban RPC, SEP-1 stellar.toml, StellarExpert Directory,
 * and SDEX/AMM liquidity signals into a RiskReport with explicit missingSignals
 * and hardRedFlag indicators.
 */
export function evaluateTransactionRisk(
  input: EvaluateTransactionRiskInput,
): TransactionRiskReport {
  const {
    intent,
    quote = null,
    intel,
    hasBalanceCheckFailed = false,
    hasSimulationFailed = false,
  } = input;

  const flags: RiskFlag[] = [];
  const missingSignals: string[] = [];

  // 1. CRITICAL hard red flags
  if (intel?.stellarExpert?.malicious) {
    flags.push({
      code: "STELLAR_EXPERT_MALICIOUS",
      severity: "CRITICAL",
      category: "counterparty",
      message:
        "Target or asset is flagged as malicious in StellarExpert Directory.",
      details: {
        tags: intel.stellarExpert.tags,
        domain: intel.stellarExpert.domain,
      },
    });
  }

  if (hasBalanceCheckFailed || hasSimulationFailed) {
    flags.push({
      code: "SIMULATION_OR_BALANCE_FAILED",
      severity: "CRITICAL",
      category: "account",
      message:
        "Pre-flight balance verification or Soroban transaction simulation failed.",
      details: {
        hasBalanceCheckFailed,
        hasSimulationFailed,
      },
    });
  }

  if (
    quote &&
    intent.maxSlippageBps !== null &&
    quote.priceImpactBps > intent.maxSlippageBps
  ) {
    flags.push({
      code: "EXCESSIVE_SLIPPAGE",
      severity: "CRITICAL",
      category: "slippage",
      message: `Quoted price impact (${quote.priceImpactBps} bps) exceeds intent max slippage (${intent.maxSlippageBps} bps).`,
      details: {
        priceImpactBps: quote.priceImpactBps,
        maxSlippageBps: intent.maxSlippageBps,
      },
    });
  }

  if (intent.actionType === "SWAP" && !quote) {
    flags.push({
      code: "NO_LIQUIDITY_ROUTE",
      severity: "CRITICAL",
      category: "network",
      message: "No swap liquidity route or quote available for SWAP intent.",
    });
  }

  for (const asset of [intent.sourceAsset, intent.destinationAsset]) {
    if (!asset) continue;
    const upperCode = asset.code.trim().toUpperCase();
    if (upperCode === "USDC" || upperCode === "AQUA") {
      const canonical = STELLAR_ASSETS[intent.network]?.[upperCode];
      if (canonical && asset.issuer !== canonical.issuer) {
        flags.push({
          code: "TOKEN_IMPERSONATION",
          severity: "CRITICAL",
          category: "asset",
          message: `Asset ${upperCode} uses non-canonical issuer (${asset.issuer ?? "none"}) instead of canonical ${intent.network} issuer (${canonical.issuer}).`,
          details: {
            assetCode: upperCode,
            actualIssuer: asset.issuer,
            canonicalIssuer: canonical.issuer,
            network: intent.network,
          },
        });
        break;
      }
    }
  }

  // 2. HIGH risk flags
  if (intel?.flags?.authClawbackEnabled) {
    flags.push({
      code: "AUTH_CLAWBACK_ENABLED",
      severity: "HIGH",
      category: "asset",
      message: "Asset issuer has AUTH_CLAWBACK_ENABLED flag set.",
    });
  }

  if (intel && !intel.exists) {
    flags.push({
      code: "UNFUNDED_TARGET",
      severity: "HIGH",
      category: "account",
      message: "Target Stellar account does not exist / is unfunded on-ledger.",
      details: { address: intel.address },
    });
  }

  if (
    intent.actionType === "SWAP" &&
    intel?.sdex &&
    intel.sdex.bidCount === 0 &&
    intel.sdex.askCount === 0 &&
    intel.sdex.ammPoolCount === 0
  ) {
    flags.push({
      code: "ZERO_SDEX_LIQUIDITY",
      severity: "HIGH",
      category: "asset",
      message: "Asset has zero SDEX orderbook depth and zero AMM pools.",
    });
  }

  // 3. MEDIUM flags & missingSignals
  if (intel?.flags?.authRevocable) {
    flags.push({
      code: "AUTH_REVOCABLE",
      severity: "MEDIUM",
      category: "asset",
      message: "Asset issuer has AUTH_REVOCABLE flag set.",
    });
  }

  if (intel?.exists && (intel.signerCount ?? 1) <= 1) {
    flags.push({
      code: "SINGLE_SIGNER",
      severity: "MEDIUM",
      category: "account",
      message: "Target account has only a single signer.",
      details: { signerCount: intel.signerCount ?? 1 },
    });
  }

  const isNativeXlmSwap =
    intent.actionType === "SWAP" &&
    intent.destinationAsset?.code === "XLM" &&
    !intent.destinationAsset?.issuer;

  if (!intel && !isNativeXlmSwap) {
    missingSignals.push("MISSING_INTEL");
    flags.push({
      code: "MISSING_INTEL",
      severity: "MEDIUM",
      category: "network",
      message: "No Stellar intelligence snapshot available for target/asset.",
    });
  } else if (
    intel &&
    !isNativeXlmSwap &&
    !intel.tomlVerified &&
    !intel.stellarExpert
  ) {
    missingSignals.push("MISSING_TOML_OR_EXPERT");
    flags.push({
      code: "MISSING_TOML_OR_EXPERT",
      severity: "MEDIUM",
      category: "counterparty",
      message:
        "Neither SEP-1 stellar.toml verification nor StellarExpert directory metadata is present.",
    });
  }

  const hardRedFlag = flags.some((f) => f.severity === "CRITICAL");

  const rawScore = flags.reduce(
    (sum, flag) => sum + SEVERITY_WEIGHT_BPS[flag.severity],
    0,
  );
  const riskScoreBps = clampBps(rawScore);

  let ambiguityBps = 0;
  if (!intel) {
    ambiguityBps = 10_000;
  } else if (!intel.tomlVerified && !intel.stellarExpert) {
    ambiguityBps = 5_000;
  }
  ambiguityBps = clampBps(ambiguityBps);

  const verified = Boolean(
    intel &&
      !intel.stellarExpert?.malicious &&
      (intel.tomlVerified === true || Boolean(intel.stellarExpert)),
  );

  const severity = deriveOverallSeverity(flags, riskScoreBps);

  const summary =
    flags.length === 0
      ? `Low risk (${riskScoreBps} bps): all Stellar intelligence checks passed.`
      : `${severity} risk (${riskScoreBps} bps, ambiguity ${ambiguityBps} bps): ${flags.map((f) => f.code).join(", ")}.`;

  const idDigest = createHash("sha256")
    .update(`${intent.id}|${intent.actionType}|${intent.amountStroops}`)
    .digest("hex")
    .slice(0, 16);

  return {
    id: `risk_${idDigest}`,
    intentId: intent.id,
    riskScoreBps,
    ambiguityBps,
    severity,
    hardRedFlag,
    verified,
    missingSignals,
    flags,
    intelSnapshot: intel,
    summary,
    createdAt: new Date().toISOString(),
  };
}
