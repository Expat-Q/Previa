import {
  type DecisionOutcome,
  type EvidenceProvider,
  type EvidenceRecord,
  type QuoteDecision,
  type ResearchDecision,
  type RiskDimension,
  stroopsToDecimal,
} from "@evidencebudget/shared";

/** Basis-points scale (10,000 bps = 100%). */
export const BPS_SCALE = 10_000;
export const BPS_SCALE_BIGINT = 10_000n;

/** Decision threshold tau = 5000 bps (50% neutral risk). */
export const DECISION_THRESHOLD_TAU_BPS = 5_000;

/** Ambiguity band half-width delta = 3000 bps. */
export const AMBIGUITY_HALF_WIDTH_DELTA_BPS = 3_000;

/** Minimum ambiguity floor when average unresolved uncertainty exceeds 5000 bps. */
export const MIN_UNRESEARCHED_AMBIGUITY_BPS = 5_000;

/** Approval & rejection thresholds in basis points. */
export const APPROVE_RISK_MAX_BPS = 4_000;
export const REJECT_RISK_MIN_BPS = 6_000;

export const ALL_RISK_DIMENSIONS: readonly RiskDimension[] = [
  "registration",
  "identity",
  "sanctions_compliance",
  "financial_health",
] as const;

/**
 * Deterministic risk dimension weights summing to 10,000 bps.
 */
export const RISK_DIMENSION_WEIGHTS_BPS: Readonly<Record<RiskDimension, number>> = {
  registration: 1_500,
  identity: 2_500,
  sanctions_compliance: 3_500,
  financial_health: 2_500,
};

export interface EvidenceReliabilityEntry {
  evidenceId: string;
  reliabilityBps: number;
}

export interface ResearchState {
  uncertaintiesBps: Record<RiskDimension, number>;
  riskScoreBps: number;
  hardRedFlag: boolean;
  purchasedProviderIds: Set<string>;
  collectedEvidence: EvidenceRecord[];
  evidenceReliabilities: Record<string, number>;
  initialBudgetStroops: bigint;
  remainingBudgetStroops: bigint;
  spentStroops: bigint;
  decisionErrorCostStroops: bigint;
}

export interface CandidateQuoteInput {
  quotedPriceStroops: bigint;
  listedPriceStroops: bigint;
  expiryUnix: number;
  payTo: string;
  asset: string;
  network: string;
  requestFingerprint?: string;
}

export interface CandidateEvaluation {
  provider: EvidenceProvider;
  quote: CandidateQuoteInput;
  ambiguityBps: number;
  deltaUBps: number;
  voiStroops: bigint;
  nvoiStroops: bigint;
  roiBps: number | null;
  decision: QuoteDecision;
  reasonCode: string;
  explanation: string;
}

function clampBps(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const rounded = Math.trunc(value);
  if (rounded < 0) return 0;
  if (rounded > BPS_SCALE) return BPS_SCALE;
  return rounded;
}

/**
 * Initialize a fresh deterministic research state.
 */
export function createInitialResearchState(params: {
  budgetStroops: bigint;
  decisionErrorCostStroops: bigint;
}): ResearchState {
  return {
    uncertaintiesBps: {
      registration: BPS_SCALE,
      identity: BPS_SCALE,
      sanctions_compliance: BPS_SCALE,
      financial_health: BPS_SCALE,
    },
    riskScoreBps: DECISION_THRESHOLD_TAU_BPS,
    hardRedFlag: false,
    purchasedProviderIds: new Set<string>(),
    collectedEvidence: [],
    evidenceReliabilities: {},
    initialBudgetStroops: params.budgetStroops,
    remainingBudgetStroops: params.budgetStroops,
    spentStroops: 0n,
    decisionErrorCostStroops: params.decisionErrorCostStroops,
  };
}

/**
 * Compute current decision ambiguity in basis points (0..10000).
 *
 * Base formula:
 *   ambiguityBps = hardRedFlag
 *     ? 0
 *     : max(0, 10000 - floor(|riskScoreBps - 5000| * 10000 / 3000))
 *
 * Safeguard:
 *   If average unresolved uncertainty across all 4 dimensions is still > 5000 bps
 *   and no hard red flag has been triggered, maintain a minimum ambiguity floor
 *   (5000 bps) so an unresearched supplier is never prematurely approved.
 */
export function computeAmbiguityBps(
  state: Pick<ResearchState, "hardRedFlag" | "riskScoreBps" | "uncertaintiesBps">,
): number {
  if (state.hardRedFlag) {
    return 0;
  }

  const distanceFromTau = Math.abs(state.riskScoreBps - DECISION_THRESHOLD_TAU_BPS);
  const baseAmbiguity = Math.max(
    0,
    BPS_SCALE - Math.floor((distanceFromTau * BPS_SCALE) / AMBIGUITY_HALF_WIDTH_DELTA_BPS),
  );

  const avgUncertaintyBps = Math.floor(
    (state.uncertaintiesBps.registration +
      state.uncertaintiesBps.identity +
      state.uncertaintiesBps.sanctions_compliance +
      state.uncertaintiesBps.financial_health) /
      ALL_RISK_DIMENSIONS.length,
  );

  const criticalUnchecked =
    state.uncertaintiesBps.sanctions_compliance >= BPS_SCALE ||
    state.uncertaintiesBps.identity >= BPS_SCALE;

  if (avgUncertaintyBps > 5_000 || criticalUnchecked) {
    return Math.max(baseAmbiguity, MIN_UNRESEARCHED_AMBIGUITY_BPS);
  }

  return baseAmbiguity;
}

/**
 * Compute expected uncertainty reduction deltaU in basis points (0..10000)
 * for a candidate provider given current residual uncertainties.
 *
 * Formula (pure integer math):
 *   deltaUBps = sum_d floor(weight_d * uncertainty_d * coverage_{i,d} / 10000^2)
 */
export function computeExpectedUncertaintyReductionBps(
  uncertaintiesBps: Record<RiskDimension, number>,
  coverageBps: Partial<Record<RiskDimension, number>>,
): number {
  const denom = BPS_SCALE_BIGINT * BPS_SCALE_BIGINT;
  let total = 0n;

  for (const dim of ALL_RISK_DIMENSIONS) {
    const coverage = coverageBps[dim];
    if (!coverage || coverage <= 0) continue;
    const weight = BigInt(RISK_DIMENSION_WEIGHTS_BPS[dim]);
    const uncertainty = BigInt(clampBps(uncertaintiesBps[dim]));
    const cov = BigInt(clampBps(coverage));
    total += (weight * uncertainty * cov) / denom;
  }

  const asNumber = Number(total);
  return clampBps(asNumber);
}

/**
 * Compute deterministic Value of Information (VOI) in integer stroops (bigint).
 *
 * Formula (zero floats):
 *   voiStroops = (decisionErrorCostStroops * ambiguityBps * reliabilityBps * deltaUBps) / (10000^3)
 */
export function computeVoiStroops(
  decisionErrorCostStroops: bigint,
  ambiguityBps: number,
  reliabilityBps: number,
  deltaUBps: number,
): bigint {
  if (
    decisionErrorCostStroops <= 0n ||
    ambiguityBps <= 0 ||
    reliabilityBps <= 0 ||
    deltaUBps <= 0
  ) {
    return 0n;
  }
  const numerator =
    decisionErrorCostStroops *
    BigInt(clampBps(ambiguityBps)) *
    BigInt(clampBps(reliabilityBps)) *
    BigInt(clampBps(deltaUBps));
  const denominator = BPS_SCALE_BIGINT * BPS_SCALE_BIGINT * BPS_SCALE_BIGINT;
  return numerator / denominator;
}

/**
 * Compute Net Value of Information (NVOI) in stroops.
 */
export function computeNvoiStroops(voiStroops: bigint, quotedPriceStroops: bigint): bigint {
  return voiStroops - quotedPriceStroops;
}

/**
 * Compute Return on Information (ROI) in basis points: floor(VOI * 10000 / price).
 * Returns null if quotedPriceStroops <= 0n (free evidence).
 */
export function computeRoiBps(voiStroops: bigint, quotedPriceStroops: bigint): number | null {
  if (quotedPriceStroops <= 0n) {
    return null;
  }
  const scaled = (voiStroops * BPS_SCALE_BIGINT) / quotedPriceStroops;
  const maxSafe = BigInt(Number.MAX_SAFE_INTEGER);
  return Number(scaled > maxSafe ? maxSafe : scaled);
}

/**
 * Deterministically recompute aggregate riskScoreBps from all collected verified evidence.
 * Uses pure integer weighted averaging weighted by covered dimension weights and provider reliability.
 */
export function recomputeRiskScoreBps(
  collectedEvidence: EvidenceRecord[],
  evidenceReliabilities: Record<string, number>,
): number {
  let weightedSum = 0n;
  let totalWeight = 0n;

  for (const record of collectedEvidence) {
    const payload = record.structuredResult;
    if (!payload.verified) continue;

    const reliability = BigInt(clampBps(evidenceReliabilities[record.id] ?? 8_000));
    const coveredDims = Object.keys(payload.dimensionUpdates) as RiskDimension[];

    let dimWeightSum = 0n;
    for (const dim of coveredDims) {
      if (dim in RISK_DIMENSION_WEIGHTS_BPS) {
        dimWeightSum += BigInt(RISK_DIMENSION_WEIGHTS_BPS[dim]);
      }
    }
    if (dimWeightSum === 0n) {
      dimWeightSum = 1_000n;
    }

    const effectiveWeight = (dimWeightSum * reliability) / BPS_SCALE_BIGINT;
    const weight = effectiveWeight > 0n ? effectiveWeight : 1n;

    weightedSum += BigInt(clampBps(payload.riskSignalBps)) * weight;
    totalWeight += weight;
  }

  if (totalWeight === 0n) {
    return DECISION_THRESHOLD_TAU_BPS;
  }

  return clampBps(Number(weightedSum / totalWeight));
}

/**
 * Apply a verified evidence record to a ResearchState (returns updated state).
 * Unverified evidence records are recorded for auditability but do NOT reduce uncertainty
 * or alter the risk score.
 */
export function applyEvidenceToState(
  state: ResearchState,
  record: EvidenceRecord,
  providerReliabilityBps: number,
): ResearchState {
  const nextUncertainties: Record<RiskDimension, number> = { ...state.uncertaintiesBps };
  const payload = record.structuredResult;

  if (payload.verified) {
    for (const dim of ALL_RISK_DIMENSIONS) {
      const updated = payload.dimensionUpdates[dim];
      if (typeof updated === "number") {
        nextUncertainties[dim] = Math.min(nextUncertainties[dim], clampBps(updated));
      }
    }
  }

  const nextCollected = [...state.collectedEvidence, record];
  const nextReliabilities = {
    ...state.evidenceReliabilities,
    [record.id]: clampBps(providerReliabilityBps),
  };

  const nextHardRedFlag = state.hardRedFlag || (payload.verified && payload.hardRedFlag);
  const nextRiskScoreBps = recomputeRiskScoreBps(nextCollected, nextReliabilities);

  return {
    ...state,
    uncertaintiesBps: nextUncertainties,
    riskScoreBps: nextRiskScoreBps,
    hardRedFlag: nextHardRedFlag,
    collectedEvidence: nextCollected,
    evidenceReliabilities: nextReliabilities,
  };
}

/**
 * Evaluate a candidate provider quote with adversarial pre-checks and deterministic VOI scoring.
 */
export function evaluateCandidateQuote(params: {
  state: ResearchState;
  provider: EvidenceProvider;
  quote: CandidateQuoteInput;
  expectedAsset: string;
  expectedNetwork: string;
  nowUnix?: number;
}): CandidateEvaluation {
  const { state, provider, quote, expectedAsset, expectedNetwork } = params;
  const nowUnix = params.nowUnix ?? Math.floor(Date.now() / 1000);

  const ambiguityBps = computeAmbiguityBps(state);
  const deltaUBps = computeExpectedUncertaintyReductionBps(
    state.uncertaintiesBps,
    provider.coverageBps,
  );
  const voiStroops = computeVoiStroops(
    state.decisionErrorCostStroops,
    ambiguityBps,
    provider.reliabilityBps,
    deltaUBps,
  );
  const nvoiStroops = computeNvoiStroops(voiStroops, quote.quotedPriceStroops);
  const roiBps = computeRoiBps(voiStroops, quote.quotedPriceStroops);

  const base = {
    provider,
    quote,
    ambiguityBps,
    deltaUBps,
    voiStroops,
    nvoiStroops,
    roiBps,
  };

  // --- Adversarial pre-checks (always enforced before purchase) ---
  if (state.purchasedProviderIds.has(provider.id)) {
    return {
      ...base,
      decision: "REJECT_ADVERSARIAL",
      reasonCode: "ADVERSARIAL_DUPLICATE_CHARGE",
      explanation: `Rejected duplicate charge attempt from already-purchased provider "${provider.name}".`,
    };
  }

  if (provider.trustStatus === "UNTRUSTED") {
    return {
      ...base,
      decision: "REJECT_ADVERSARIAL",
      reasonCode: "ADVERSARIAL_UNTRUSTED_PROVIDER",
      explanation: `Rejected quote from untrusted provider "${provider.name}".`,
    };
  }

  if (quote.quotedPriceStroops > quote.listedPriceStroops) {
    return {
      ...base,
      decision: "REJECT_ADVERSARIAL",
      reasonCode: "ADVERSARIAL_PRICE_HIKE",
      explanation: `Rejected price hike from "${provider.name}": quoted ${stroopsToDecimal(quote.quotedPriceStroops)} exceeds listed ${stroopsToDecimal(quote.listedPriceStroops)}.`,
    };
  }

  if (quote.expiryUnix <= nowUnix) {
    return {
      ...base,
      decision: "REJECT_ADVERSARIAL",
      reasonCode: "ADVERSARIAL_EXPIRED_QUOTE",
      explanation: `Rejected expired quote from "${provider.name}" (expired at unix ${quote.expiryUnix}, now ${nowUnix}).`,
    };
  }

  if (quote.payTo !== provider.recipientAddress) {
    return {
      ...base,
      decision: "REJECT_ADVERSARIAL",
      reasonCode: "ADVERSARIAL_UNAUTHORIZED_PAYEE",
      explanation: `Rejected unauthorized payee "${quote.payTo}" for "${provider.name}" (expected "${provider.recipientAddress}").`,
    };
  }

  if (quote.asset !== expectedAsset || quote.asset !== provider.paymentAsset) {
    return {
      ...base,
      decision: "REJECT_ADVERSARIAL",
      reasonCode: "ADVERSARIAL_WRONG_ASSET",
      explanation: `Rejected wrong payment asset "${quote.asset}" (expected "${expectedAsset}").`,
    };
  }

  if (quote.network !== expectedNetwork || quote.network !== provider.network) {
    return {
      ...base,
      decision: "REJECT_ADVERSARIAL",
      reasonCode: "ADVERSARIAL_WRONG_NETWORK",
      explanation: `Rejected wrong network "${quote.network}" (expected "${expectedNetwork}").`,
    };
  }

  // --- Economic & Optimal Stopping checks ---
  if (ambiguityBps === 0) {
    return {
      ...base,
      decision: "SKIP_RESOLVED",
      reasonCode: "DECISION_ALREADY_RESOLVED",
      explanation: `Skipped "${provider.name}": decision ambiguity is 0 bps (optimal stopping triggered).`,
    };
  }

  if (deltaUBps === 0) {
    return {
      ...base,
      decision: "SKIP_REDUNDANT",
      reasonCode: "NO_UNCERTAINTY_REDUCTION",
      explanation: `Skipped "${provider.name}": covered risk dimensions are already resolved (deltaU = 0 bps).`,
    };
  }

  if (quote.quotedPriceStroops > state.remainingBudgetStroops) {
    return {
      ...base,
      decision: "SKIP_INSUFFICIENT_BUDGET",
      reasonCode: "INSUFFICIENT_BUDGET",
      explanation: `Skipped "${provider.name}": quoted price ${stroopsToDecimal(quote.quotedPriceStroops)} exceeds remaining budget ${stroopsToDecimal(state.remainingBudgetStroops)}.`,
    };
  }

  if (!provider.isFree && quote.quotedPriceStroops > 0n && nvoiStroops <= 0n) {
    return {
      ...base,
      decision: "SKIP_NEGATIVE_NVOI",
      reasonCode: "NEGATIVE_OR_ZERO_NVOI",
      explanation: `Skipped "${provider.name}": VOI (${stroopsToDecimal(voiStroops)}) <= price (${stroopsToDecimal(quote.quotedPriceStroops)}), NVOI = ${stroopsToDecimal(nvoiStroops)}.`,
    };
  }

  const roiText = roiBps !== null ? `ROI ${(roiBps / 100).toFixed(0)}%` : "free";
  return {
    ...base,
    decision: "BUY",
    reasonCode: "POSITIVE_NVOI_APPROVED",
    explanation: `Approved "${provider.name}": VOI ${stroopsToDecimal(voiStroops)} > price ${stroopsToDecimal(quote.quotedPriceStroops)} (NVOI +${stroopsToDecimal(nvoiStroops)}, ${roiText}).`,
  };
}

/**
 * Select the single best BUY candidate from scored evaluations.
 * Ranks by highest roiBps (free providers first), tie-breaking by highest nvoiStroops,
 * then deterministic provider ID ordering.
 */
export function selectBestCandidate(
  evaluations: CandidateEvaluation[],
): CandidateEvaluation | null {
  const buyable = evaluations.filter((e) => e.decision === "BUY");
  if (buyable.length === 0) {
    return null;
  }

  buyable.sort((a, b) => {
    // Free (roiBps === null) ranks above paid
    if (a.roiBps === null && b.roiBps !== null) return -1;
    if (a.roiBps !== null && b.roiBps === null) return 1;
    if (a.roiBps !== null && b.roiBps !== null && a.roiBps !== b.roiBps) {
      return b.roiBps - a.roiBps;
    }
    // Tie-break by highest NVOI
    if (a.nvoiStroops !== b.nvoiStroops) {
      return b.nvoiStroops > a.nvoiStroops ? 1 : -1;
    }
    return a.provider.id.localeCompare(b.provider.id);
  });

  return buyable[0] ?? null;
}

/**
 * Deterministic final decision rule.
 *
 * - REJECT if hardRedFlag is set, or riskScoreBps >= 6000 with verified evidence backing.
 * - APPROVE if riskScoreBps <= 4000 and critical dimensions (sanctions_compliance, identity)
 *   are not completely unchecked (< 10000 bps) with sufficient resolved evidence weight.
 * - ABSTAIN otherwise (never pretend verification succeeded when budget is exhausted or signals conflict).
 */
export function finalizeDecision(
  state: ResearchState,
  sessionId: string,
  createdAt?: string,
): ResearchDecision {
  const ambiguityBps = computeAmbiguityBps(state);
  const unresolvedDimensions = ALL_RISK_DIMENSIONS.filter(
    (dim) => state.uncertaintiesBps[dim] > 0,
  );
  const verifiedEvidence = state.collectedEvidence.filter(
    (e) => e.structuredResult.verified,
  );

  // Weighted resolved coverage in bps (0..10000)
  let resolvedWeightBps = 0;
  for (const dim of ALL_RISK_DIMENSIONS) {
    const resolvedFractionBps = BPS_SCALE - clampBps(state.uncertaintiesBps[dim]);
    resolvedWeightBps += Math.floor(
      (RISK_DIMENSION_WEIGHTS_BPS[dim] * resolvedFractionBps) / BPS_SCALE,
    );
  }

  const criticalUnchecked =
    state.uncertaintiesBps.sanctions_compliance >= BPS_SCALE ||
    state.uncertaintiesBps.identity >= BPS_SCALE;

  let outcome: DecisionOutcome;
  let reasoningSummary: string;

  const fmtPct = (bps: number) => `${(bps / 100).toFixed(1)}%`;

  if (state.hardRedFlag) {
    outcome = "REJECT";
    reasoningSummary = `REJECT: Verified hard red flag detected (risk ${fmtPct(state.riskScoreBps)} across ${verifiedEvidence.length} verified source(s)). Stopped immediately to prevent unnecessary spend.`;
  } else if (
    state.riskScoreBps >= REJECT_RISK_MIN_BPS &&
    verifiedEvidence.length > 0 &&
    resolvedWeightBps >= 1_500
  ) {
    outcome = "REJECT";
    reasoningSummary = `REJECT: Verified evidence indicates elevated supplier risk (${fmtPct(state.riskScoreBps)} >= ${fmtPct(REJECT_RISK_MIN_BPS)} threshold) across ${verifiedEvidence.length} verified source(s).`;
  } else if (
    state.riskScoreBps <= APPROVE_RISK_MAX_BPS &&
    verifiedEvidence.length > 0 &&
    !criticalUnchecked &&
    resolvedWeightBps >= 4_000
  ) {
    outcome = "APPROVE";
    reasoningSummary = `APPROVE: Verified evidence confirms low supplier risk (${fmtPct(state.riskScoreBps)} <= ${fmtPct(APPROVE_RISK_MAX_BPS)} threshold) with critical identity and compliance checks resolved (${fmtPct(resolvedWeightBps)} coverage).`;
  } else {
    outcome = "ABSTAIN";
    const missingList =
      unresolvedDimensions.length > 0 ? unresolvedDimensions.join(", ") : "none";
    reasoningSummary = `ABSTAIN: Insufficient certainty to safely approve or reject (risk ${fmtPct(state.riskScoreBps)}, ambiguity ${fmtPct(ambiguityBps)}, unresolved: ${missingList}, remaining budget ${stroopsToDecimal(state.remainingBudgetStroops)}).`;
  }

  return {
    sessionId,
    outcome,
    riskScoreBps: state.riskScoreBps,
    ambiguityBps,
    supportingEvidenceIds: verifiedEvidence.map((e) => e.id),
    unresolvedDimensions,
    reasoningSummary,
    llmEnhanced: false,
    totalSpentStroops: state.spentStroops.toString(),
    remainingBudgetStroops: state.remainingBudgetStroops.toString(),
    createdAt: createdAt ?? new Date().toISOString(),
  };
}
