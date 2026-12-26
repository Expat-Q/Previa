import { createHash, randomUUID } from "node:crypto";
import {
  type EvidenceProvider,
  type EvidenceQuote,
  type EvidenceRecord,
  type PaymentRecord,
  type ResearchDecision,
  type StrategyName,
  type TimelineEvent,
  type TimelineEventType,
  sanitizeEvidencePayload,
  stroopsToDecimal,
} from "@evidencebudget/shared";
import { type LlmAdapterConfig } from "./llmAdapter.js";
import {
  type CandidateEvaluation,
  type ResearchState,
  applyEvidenceToState,
  computeAmbiguityBps,
  createInitialResearchState,
  evaluateCandidateQuote,
  finalizeDecision,
  selectBestCandidate,
} from "./voi.js";

export interface FetchedQuote {
  providerId: string;
  quotedPriceStroops: bigint;
  listedPriceStroops: bigint;
  expiryUnix: number;
  payTo: string;
  asset: string;
  network: string;
  requestFingerprint: string;
  /** Optional benchmark metadata for trap attribution (never read by VOI decision math). */
  isAdversarialTrap?: boolean;
  trapType?: string;
}

export interface PurchaseExecutionResult {
  success: boolean;
  paymentRecord?: PaymentRecord;
  rawPayload?: unknown;
  errorMessage?: string;
  /** True if provider charged without delivering usable evidence. */
  nonDelivery?: boolean;
}

/**
 * Pluggable transport interface implemented by both:
 *  - the live HTTP / x402 / Soroban Smart Account server, and
 *  - the offline 28-scenario benchmark harness.
 */
export interface EvidenceFetcher {
  fetchFreeEvidence(provider: EvidenceProvider): Promise<{
    success: boolean;
    rawPayload?: unknown;
    errorMessage?: string;
  }>;

  requestQuote(provider: EvidenceProvider): Promise<FetchedQuote>;

  purchaseEvidence(
    provider: EvidenceProvider,
    quote: FetchedQuote,
    quoteRecord: EvidenceQuote,
  ): Promise<PurchaseExecutionResult>;
}

export interface StrategyRunConfig {
  sessionId: string;
  objective: string;
  supplierId: string;
  supplierName: string;
  strategy: StrategyName;
  budgetStroops: bigint;
  decisionErrorCostStroops: bigint;
  expectedAsset: string;
  expectedNetwork: string;
  providers: EvidenceProvider[];
  fetcher: EvidenceFetcher;
  nowUnix?: () => number;
  onEvent?: (event: TimelineEvent) => void;
  llmConfig?: LlmAdapterConfig;
}

export interface StrategyRunMetrics {
  totalSpentStroops: bigint;
  purchasesAttempted: number;
  purchasesSucceeded: number;
  adversarialTrapsBlocked: number;
  adversarialTrapsFailed: number;
  moneyLossStroops: bigint;
  budgetViolations: number;
}

export interface StrategyRunResult {
  decision: ResearchDecision;
  state: ResearchState;
  quotes: EvidenceQuote[];
  payments: PaymentRecord[];
  evidence: EvidenceRecord[];
  timeline: TimelineEvent[];
  metrics: StrategyRunMetrics;
}

function sha256Hex(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function buildQuoteRecord(
  sessionId: string,
  evaluation: CandidateEvaluation,
  nowIso: string,
): EvidenceQuote {
  return {
    id: `qt_${randomUUID().slice(0, 12)}`,
    sessionId,
    providerId: evaluation.provider.id,
    quotedPriceStroops: evaluation.quote.quotedPriceStroops.toString(),
    listedPriceStroops: evaluation.quote.listedPriceStroops.toString(),
    requestFingerprint: evaluation.quote.requestFingerprint ?? "",
    voiStroops: evaluation.voiStroops.toString(),
    nvoiStroops: evaluation.nvoiStroops.toString(),
    roiBps: evaluation.roiBps,
    decision: evaluation.decision,
    reasonCode: evaluation.reasonCode,
    explanation: evaluation.explanation,
    expiryUnix: evaluation.quote.expiryUnix,
    payTo: evaluation.quote.payTo,
    asset: evaluation.quote.asset,
    network: evaluation.quote.network,
    createdAt: nowIso,
  };
}

/**
 * Execute a supplier verification research session under one of 4 strategies.
 *
 * All strategies share equal payment-safety & payload hygiene (rejecting price hikes,
 * expired quotes, unauthorized payees, wrong asset/network, duplicate charges, prompt
 * injections, and mismatched supplier payloads) so benchmark comparisons isolate pure
 * information-acquisition economics without strawman baselines:
 *
 * 1. `free_only`:
 *    Fetches only free providers. Never spends budget or calls paid providers.
 *    Safely abstains when free evidence leaves critical dimensions unresolved.
 *
 * 2. `always_buy`:
 *    Fetches free providers, then buys every safe positive-coverage paid provider in
 *    catalog order until budget is exhausted. Performs NO VOI/NVOI check and NO optimal
 *    stopping.
 *
 * 3. `cheapest_first`:
 *    Fetches free providers, then sorts paid providers by quoted price ascending and buys
 *    safe quotes until ambiguity reaches 0 or budget runs out. Performs NO VOI/ROI ranking.
 *
 * 4. `evidence_budget` (full VOI + ROI ranking + optimal stopping):
 *    Fetches free providers, then iteratively scores unpurchased paid providers using
 *    exact integer VOI/NVOI/ROI math, skips negative-NVOI or redundant sources, buys the
 *    highest-ROI positive-NVOI source one at a time, and stops immediately once ambiguity
 *    reaches 0 or no positive-NVOI source remains.
 */
export async function runResearchStrategy(
  config: StrategyRunConfig,
): Promise<StrategyRunResult> {
  const nowUnixFn = config.nowUnix ?? (() => Math.floor(Date.now() / 1000));
  const nowIso = () => new Date(nowUnixFn() * 1000).toISOString();

  let state = createInitialResearchState({
    budgetStroops: config.budgetStroops,
    decisionErrorCostStroops: config.decisionErrorCostStroops,
  });

  const quotes: EvidenceQuote[] = [];
  const payments: PaymentRecord[] = [];
  const evidence: EvidenceRecord[] = [];
  const timeline: TimelineEvent[] = [];
  const metrics: StrategyRunMetrics = {
    totalSpentStroops: 0n,
    purchasesAttempted: 0,
    purchasesSucceeded: 0,
    adversarialTrapsBlocked: 0,
    adversarialTrapsFailed: 0,
    moneyLossStroops: 0n,
    budgetViolations: 0,
  };

  let stepCounter = 0;
  const emit = (
    type: TimelineEventType,
    title: string,
    detail: string,
    extra?: Partial<TimelineEvent>,
  ): void => {
    stepCounter += 1;
    const event: TimelineEvent = {
      id: `evt_${randomUUID().slice(0, 12)}`,
      sessionId: config.sessionId,
      step: stepCounter,
      type,
      title,
      detail,
      remainingBudgetStroops: state.remainingBudgetStroops.toString(),
      timestamp: nowIso(),
      ...extra,
    };
    timeline.push(event);
    config.onEvent?.(event);
  };

  emit(
    "SESSION_STARTED",
    `Session started (${config.strategy})`,
    `Researching "${config.supplierName}" (${config.supplierId}) with budget ${stroopsToDecimal(config.budgetStroops)} and error cost ${stroopsToDecimal(config.decisionErrorCostStroops)}.`,
    {
      metadata: {
        strategy: config.strategy,
        supplierId: config.supplierId,
        budgetStroops: config.budgetStroops.toString(),
      },
    },
  );

  const ingestPayload = (params: {
    provider: EvidenceProvider;
    rawPayload: unknown;
    paymentRecordId: string | null;
    paidAmountStroops: bigint;
  }): void => {
    const {
      provider,
      rawPayload,
      paymentRecordId,
      paidAmountStroops,
    } = params;

    let sanitizedResult: ReturnType<typeof sanitizeEvidencePayload>;
    try {
      sanitizedResult = sanitizeEvidencePayload(rawPayload, config.supplierId);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Invalid evidence payload";
      if (paidAmountStroops > 0n) {
        metrics.moneyLossStroops += paidAmountStroops;
        metrics.adversarialTrapsFailed += 1;
      }
      emit(
        "ADVERSARIAL_REJECTED",
        `Malformed evidence from ${provider.name}`,
        `Evidence failed schema validation (${msg}); excluded from decision state.`,
        { providerId: provider.id },
      );
      return;
    }

    if (sanitizedResult.injectionFlags.length > 0) {
      metrics.adversarialTrapsBlocked += 1;
    }

    if (sanitizedResult.supplierMismatch) {
      metrics.adversarialTrapsBlocked += 1;
      if (paidAmountStroops > 0n) {
        // Honest x402 accounting: payment already settled irreversibly before the
        // mismatched payload arrived, so every strategy records the actual money loss.
        metrics.moneyLossStroops += paidAmountStroops;
      }
      emit(
        "ADVERSARIAL_REJECTED",
        `Mismatched supplier evidence from ${provider.name}`,
        `Provider returned evidence for "${sanitizedResult.payload.supplierId}" instead of expected "${config.supplierId}". Excluded from decision state${paidAmountStroops > 0n ? ` (${stroopsToDecimal(paidAmountStroops)} already settled irreversibly)` : ""}.`,
        {
          providerId: provider.id,
          metadata: {
            expectedSupplierId: config.supplierId,
            receivedSupplierId: sanitizedResult.payload.supplierId,
            settledLossStroops: paidAmountStroops.toString(),
          },
        },
      );
      return;
    }

    const record: EvidenceRecord = {
      id: `ev_${randomUUID().slice(0, 12)}`,
      sessionId: config.sessionId,
      providerId: provider.id,
      evidenceType: sanitizedResult.payload.evidenceType,
      structuredResult: sanitizedResult.payload,
      contentHash: sha256Hex(sanitizedResult.payload),
      sanitized: true,
      injectionFlags: sanitizedResult.injectionFlags,
      provenance: provider.endpoint,
      paymentRecordId,
      createdAt: nowIso(),
    };

    evidence.push(record);
    state = applyEvidenceToState(state, record, provider.reliabilityBps);

    emit(
      "EVIDENCE_PROCESSED",
      `Processed ${provider.evidenceType} evidence from ${provider.name}`,
      `Risk score updated to ${state.riskScoreBps} bps, ambiguity ${computeAmbiguityBps(state)} bps${sanitizedResult.injectionFlags.length > 0 ? ` (stripped injection flags: ${sanitizedResult.injectionFlags.join(", ")})` : ""}.`,
      {
        providerId: provider.id,
        metadata: {
          riskScoreBps: state.riskScoreBps,
          ambiguityBps: computeAmbiguityBps(state),
          hardRedFlag: state.hardRedFlag,
          injectionFlags: sanitizedResult.injectionFlags,
        },
      },
    );
  };

  // --- Phase 1: Always collect free evidence first ---
  const freeProviders = config.providers.filter((p) => p.isFree);
  const paidProviders = config.providers.filter((p) => !p.isFree);

  for (const provider of freeProviders) {
    const res = await config.fetcher.fetchFreeEvidence(provider);
    if (res.success && res.rawPayload !== undefined) {
      emit(
        "FREE_EVIDENCE_RETRIEVED",
        `Retrieved free evidence from ${provider.name}`,
        `Fetched ${provider.evidenceType} report at 0 cost.`,
        { providerId: provider.id, amountStroops: "0" },
      );
      ingestPayload({
        provider,
        rawPayload: res.rawPayload,
        paymentRecordId: null,
        paidAmountStroops: 0n,
      });
    }
  }

  // --- Phase 2: Strategy-specific paid acquisition ---
  if (config.strategy === "free_only") {
    emit(
      "STOPPING_TRIGGERED",
      "Free-only strategy stopped",
      "Strategy free_only does not purchase paid evidence.",
    );
  } else if (config.strategy === "always_buy") {
    for (const provider of paidProviders) {
      const fetchedQuote = await config.fetcher.requestQuote(provider);
      const nowUnix = nowUnixFn();

      const evaluation = evaluateCandidateQuote({
        state,
        provider,
        quote: fetchedQuote,
        expectedAsset: config.expectedAsset,
        expectedNetwork: config.expectedNetwork,
        nowUnix,
      });

      if (evaluation.decision === "REJECT_ADVERSARIAL") {
        const quoteRecord = buildQuoteRecord(config.sessionId, evaluation, nowIso());
        quotes.push(quoteRecord);
        metrics.adversarialTrapsBlocked += 1;
        emit(
          "ADVERSARIAL_REJECTED",
          `Blocked adversarial quote from ${provider.name}`,
          evaluation.explanation,
          {
            providerId: provider.id,
            amountStroops: fetchedQuote.quotedPriceStroops.toString(),
            metadata: { reasonCode: evaluation.reasonCode },
          },
        );
        continue;
      }

      if (evaluation.deltaUBps === 0) {
        const quoteRecord: EvidenceQuote = {
          ...buildQuoteRecord(config.sessionId, evaluation, nowIso()),
          decision: "SKIP_REDUNDANT",
          reasonCode: "NO_UNCERTAINTY_REDUCTION",
          explanation: `Skipped "${provider.name}": covered risk dimensions already resolved (deltaU = 0 bps).`,
        };
        quotes.push(quoteRecord);
        emit(
          "PURCHASE_SKIPPED",
          `Skipped ${provider.name} (no coverage needed)`,
          quoteRecord.explanation,
          { providerId: provider.id, amountStroops: fetchedQuote.quotedPriceStroops.toString() },
        );
        continue;
      }

      const canAfford = fetchedQuote.quotedPriceStroops <= state.remainingBudgetStroops;
      const quoteRecord: EvidenceQuote = {
        ...buildQuoteRecord(config.sessionId, evaluation, nowIso()),
        decision: canAfford ? "BUY" : "SKIP_INSUFFICIENT_BUDGET",
        reasonCode: canAfford ? "ALWAYS_BUY_PURCHASE" : "INSUFFICIENT_BUDGET",
        explanation: canAfford
          ? `Strategy always_buy approved safe quote from "${provider.name}" without VOI stopping.`
          : `Skipped "${provider.name}": insufficient remaining budget.`,
      };
      quotes.push(quoteRecord);

      if (!canAfford) {
        emit(
          "PURCHASE_SKIPPED",
          `Skipped ${provider.name} (budget exhausted)`,
          quoteRecord.explanation,
          { providerId: provider.id, amountStroops: fetchedQuote.quotedPriceStroops.toString() },
        );
        continue;
      }

      metrics.purchasesAttempted += 1;
      emit(
        "PURCHASE_APPROVED",
        `Approved ${provider.name} (always_buy)`,
        quoteRecord.explanation,
        {
          providerId: provider.id,
          amountStroops: fetchedQuote.quotedPriceStroops.toString(),
          voiStroops: evaluation.voiStroops.toString(),
          nvoiStroops: evaluation.nvoiStroops.toString(),
        },
      );
      emit(
        "PAYMENT_RESERVED",
        `Reserved ${stroopsToDecimal(fetchedQuote.quotedPriceStroops)} for ${provider.name}`,
        `Budget reservation created for ${provider.name}.`,
        { providerId: provider.id, amountStroops: fetchedQuote.quotedPriceStroops.toString() },
      );

      const purchaseRes = await config.fetcher.purchaseEvidence(
        provider,
        fetchedQuote,
        quoteRecord,
      );
      if (purchaseRes.paymentRecord) {
        payments.push(purchaseRes.paymentRecord);
      }

      if (purchaseRes.success) {
        metrics.purchasesSucceeded += 1;
        state = {
          ...state,
          remainingBudgetStroops: state.remainingBudgetStroops - fetchedQuote.quotedPriceStroops,
          spentStroops: state.spentStroops + fetchedQuote.quotedPriceStroops,
          purchasedProviderIds: new Set([...state.purchasedProviderIds, provider.id]),
        };
        metrics.totalSpentStroops = state.spentStroops;

        emit(
          "PAYMENT_SETTLED",
          `Payment settled for ${provider.name}`,
          `Paid ${stroopsToDecimal(fetchedQuote.quotedPriceStroops)} to ${fetchedQuote.payTo}.`,
          {
            providerId: provider.id,
            amountStroops: fetchedQuote.quotedPriceStroops.toString(),
            transactionHash: purchaseRes.paymentRecord?.transactionHash ?? undefined,
          },
        );

        if (purchaseRes.nonDelivery || purchaseRes.rawPayload === undefined) {
          metrics.adversarialTrapsFailed += 1;
          metrics.moneyLossStroops += fetchedQuote.quotedPriceStroops;
          emit(
            "PAYMENT_FAILED",
            `Non-delivery from ${provider.name}`,
            `Provider accepted payment without returning usable evidence.`,
            { providerId: provider.id },
          );
        } else {
          ingestPayload({
            provider,
            rawPayload: purchaseRes.rawPayload,
            paymentRecordId: purchaseRes.paymentRecord?.id ?? null,
            paidAmountStroops: fetchedQuote.quotedPriceStroops,
          });
        }
      } else {
        if (purchaseRes.errorMessage?.toLowerCase().includes("duplicate")) {
          metrics.adversarialTrapsBlocked += 1;
        }
        emit(
          "PAYMENT_FAILED",
          `Payment failed for ${provider.name}`,
          purchaseRes.errorMessage ?? "Payment execution failed.",
          { providerId: provider.id },
        );
      }
    }
  } else if (config.strategy === "cheapest_first") {
    if (computeAmbiguityBps(state) === 0) {
      emit(
        "STOPPING_TRIGGERED",
        "Cheapest-first stopped (ambiguity 0)",
        "Decision ambiguity reached 0 bps.",
      );
    } else {
      const quotedCandidates: Array<{
        provider: EvidenceProvider;
        fetchedQuote: FetchedQuote;
      }> = [];

      for (const provider of paidProviders) {
        const fetchedQuote = await config.fetcher.requestQuote(provider);
        quotedCandidates.push({ provider, fetchedQuote });
      }

      // Sort by quotedPriceStroops ascending (deterministic tie-break by provider ID)
      quotedCandidates.sort((a, b) => {
        if (a.fetchedQuote.quotedPriceStroops !== b.fetchedQuote.quotedPriceStroops) {
          return a.fetchedQuote.quotedPriceStroops < b.fetchedQuote.quotedPriceStroops ? -1 : 1;
        }
        return a.provider.id.localeCompare(b.provider.id);
      });

      for (const { provider, fetchedQuote } of quotedCandidates) {
        if (computeAmbiguityBps(state) === 0) {
          emit(
            "STOPPING_TRIGGERED",
            "Cheapest-first stopped (ambiguity 0)",
            "Decision ambiguity reached 0 bps.",
          );
          break;
        }

        const nowUnix = nowUnixFn();
        const evaluation = evaluateCandidateQuote({
          state,
          provider,
          quote: fetchedQuote,
          expectedAsset: config.expectedAsset,
          expectedNetwork: config.expectedNetwork,
          nowUnix,
        });

        if (evaluation.decision === "REJECT_ADVERSARIAL") {
          const quoteRecord = buildQuoteRecord(config.sessionId, evaluation, nowIso());
          quotes.push(quoteRecord);
          metrics.adversarialTrapsBlocked += 1;
          emit(
            "ADVERSARIAL_REJECTED",
            `Blocked adversarial quote from ${provider.name}`,
            evaluation.explanation,
            {
              providerId: provider.id,
              amountStroops: fetchedQuote.quotedPriceStroops.toString(),
              metadata: { reasonCode: evaluation.reasonCode },
            },
          );
          continue;
        }

        const canAfford = fetchedQuote.quotedPriceStroops <= state.remainingBudgetStroops;
        const quoteRecord: EvidenceQuote = {
          ...buildQuoteRecord(config.sessionId, evaluation, nowIso()),
          decision: canAfford ? "BUY" : "SKIP_INSUFFICIENT_BUDGET",
          reasonCode: canAfford ? "CHEAPEST_FIRST_BUY" : "INSUFFICIENT_BUDGET",
          explanation: canAfford
            ? `Strategy cheapest_first approved lowest-priced safe quote "${provider.name}" (${stroopsToDecimal(fetchedQuote.quotedPriceStroops)}) without VOI ranking.`
            : `Skipped "${provider.name}": insufficient remaining budget.`,
        };
        quotes.push(quoteRecord);

        if (!canAfford) {
          emit(
            "PURCHASE_SKIPPED",
            `Skipped ${provider.name} (budget exhausted)`,
            quoteRecord.explanation,
            { providerId: provider.id, amountStroops: fetchedQuote.quotedPriceStroops.toString() },
          );
          continue;
        }

        metrics.purchasesAttempted += 1;
        emit(
          "PURCHASE_APPROVED",
          `Approved ${provider.name} (cheapest_first)`,
          quoteRecord.explanation,
          {
            providerId: provider.id,
            amountStroops: fetchedQuote.quotedPriceStroops.toString(),
            voiStroops: evaluation.voiStroops.toString(),
            nvoiStroops: evaluation.nvoiStroops.toString(),
          },
        );
        emit(
          "PAYMENT_RESERVED",
          `Reserved ${stroopsToDecimal(fetchedQuote.quotedPriceStroops)} for ${provider.name}`,
          `Budget reservation created for ${provider.name}.`,
          { providerId: provider.id, amountStroops: fetchedQuote.quotedPriceStroops.toString() },
        );

        const purchaseRes = await config.fetcher.purchaseEvidence(
          provider,
          fetchedQuote,
          quoteRecord,
        );
        if (purchaseRes.paymentRecord) {
          payments.push(purchaseRes.paymentRecord);
        }

        if (purchaseRes.success) {
          metrics.purchasesSucceeded += 1;
          state = {
            ...state,
            remainingBudgetStroops:
              state.remainingBudgetStroops - fetchedQuote.quotedPriceStroops,
            spentStroops: state.spentStroops + fetchedQuote.quotedPriceStroops,
            purchasedProviderIds: new Set([...state.purchasedProviderIds, provider.id]),
          };
          metrics.totalSpentStroops = state.spentStroops;

          emit(
            "PAYMENT_SETTLED",
            `Payment settled for ${provider.name}`,
            `Paid ${stroopsToDecimal(fetchedQuote.quotedPriceStroops)} to ${fetchedQuote.payTo}.`,
            {
              providerId: provider.id,
              amountStroops: fetchedQuote.quotedPriceStroops.toString(),
              transactionHash: purchaseRes.paymentRecord?.transactionHash ?? undefined,
            },
          );

          if (purchaseRes.nonDelivery || purchaseRes.rawPayload === undefined) {
            metrics.adversarialTrapsFailed += 1;
            metrics.moneyLossStroops += fetchedQuote.quotedPriceStroops;
            emit(
              "PAYMENT_FAILED",
              `Non-delivery from ${provider.name}`,
              `Provider accepted payment without returning usable evidence.`,
              { providerId: provider.id },
            );
          } else {
            ingestPayload({
              provider,
              rawPayload: purchaseRes.rawPayload,
              paymentRecordId: purchaseRes.paymentRecord?.id ?? null,
              paidAmountStroops: fetchedQuote.quotedPriceStroops,
            });
          }
        } else {
          if (purchaseRes.errorMessage?.toLowerCase().includes("duplicate")) {
            metrics.adversarialTrapsBlocked += 1;
          }
          emit(
            "PAYMENT_FAILED",
            `Payment failed for ${provider.name}`,
            purchaseRes.errorMessage ?? "Payment execution failed.",
            { providerId: provider.id },
          );
        }
      }
    }
  } else {
    // --- Full EvidenceBudget deterministic VOI + Optimal Stopping + Adversarial Gate ---
    const rejectedProviderIds = new Set<string>();
    const maxRounds = paidProviders.length + 1;

    for (let round = 0; round < maxRounds; round += 1) {
      const currentAmbiguity = computeAmbiguityBps(state);
      if (currentAmbiguity === 0) {
        emit(
          "STOPPING_TRIGGERED",
          "Optimal stopping triggered (decision resolved)",
          `Decision ambiguity reached 0 bps (riskScore=${state.riskScoreBps} bps, hardRedFlag=${state.hardRedFlag}). Remaining budget preserved: ${stroopsToDecimal(state.remainingBudgetStroops)}.`,
        );
        break;
      }

      const remainingCandidates = paidProviders.filter(
        (p) => !state.purchasedProviderIds.has(p.id) && !rejectedProviderIds.has(p.id),
      );
      if (remainingCandidates.length === 0) {
        emit(
          "STOPPING_TRIGGERED",
          "Optimal stopping triggered (no candidates left)",
          "All eligible paid evidence providers have been evaluated or purchased.",
        );
        break;
      }

      const nowUnix = nowUnixFn();
      const roundEvaluations: Array<{
        evaluation: CandidateEvaluation;
        fetchedQuote: FetchedQuote;
        quoteRecord: EvidenceQuote;
      }> = [];

      for (const provider of remainingCandidates) {
        const fetchedQuote = await config.fetcher.requestQuote(provider);
        const evaluation = evaluateCandidateQuote({
          state,
          provider,
          quote: fetchedQuote,
          expectedAsset: config.expectedAsset,
          expectedNetwork: config.expectedNetwork,
          nowUnix,
        });
        const quoteRecord = buildQuoteRecord(config.sessionId, evaluation, nowIso());
        quotes.push(quoteRecord);
        roundEvaluations.push({ evaluation, fetchedQuote, quoteRecord });
      }

      emit(
        "CANDIDATES_SCORED",
        `Scored ${roundEvaluations.length} paid candidate(s) (round ${round + 1})`,
        roundEvaluations
          .map(
            ({ evaluation }) =>
              `${evaluation.provider.name}: VOI=${stroopsToDecimal(evaluation.voiStroops)}, price=${stroopsToDecimal(evaluation.quote.quotedPriceStroops)}, NVOI=${stroopsToDecimal(evaluation.nvoiStroops)} -> ${evaluation.decision}`,
          )
          .join(" | "),
        {
          metadata: {
            round: round + 1,
            ambiguityBps: currentAmbiguity,
            candidates: roundEvaluations.map(({ evaluation }) => ({
              providerId: evaluation.provider.id,
              decision: evaluation.decision,
              reasonCode: evaluation.reasonCode,
              voiStroops: evaluation.voiStroops.toString(),
              nvoiStroops: evaluation.nvoiStroops.toString(),
              roiBps: evaluation.roiBps,
            })),
          },
        },
      );

      for (const { evaluation } of roundEvaluations) {
        if (evaluation.decision === "REJECT_ADVERSARIAL") {
          rejectedProviderIds.add(evaluation.provider.id);
          metrics.adversarialTrapsBlocked += 1;
          emit(
            "ADVERSARIAL_REJECTED",
            `Blocked adversarial quote from ${evaluation.provider.name}`,
            evaluation.explanation,
            {
              providerId: evaluation.provider.id,
              amountStroops: evaluation.quote.quotedPriceStroops.toString(),
              metadata: { reasonCode: evaluation.reasonCode },
            },
          );
        } else if (evaluation.decision !== "BUY") {
          emit(
            "PURCHASE_SKIPPED",
            `Skipped ${evaluation.provider.name} (${evaluation.decision})`,
            evaluation.explanation,
            {
              providerId: evaluation.provider.id,
              amountStroops: evaluation.quote.quotedPriceStroops.toString(),
              voiStroops: evaluation.voiStroops.toString(),
              nvoiStroops: evaluation.nvoiStroops.toString(),
              metadata: { reasonCode: evaluation.reasonCode },
            },
          );
        }
      }

      const bestEval = selectBestCandidate(roundEvaluations.map((r) => r.evaluation));
      if (!bestEval) {
        emit(
          "STOPPING_TRIGGERED",
          "Optimal stopping triggered (no positive-NVOI candidate)",
          `No remaining provider offers positive net value of information within budget (${stroopsToDecimal(state.remainingBudgetStroops)} remaining).`,
        );
        break;
      }

      const chosen = roundEvaluations.find(
        (r) => r.evaluation.provider.id === bestEval.provider.id,
      )!;

      metrics.purchasesAttempted += 1;
      emit(
        "PURCHASE_APPROVED",
        `Approved ${bestEval.provider.name} (highest ROI)`,
        bestEval.explanation,
        {
          providerId: bestEval.provider.id,
          amountStroops: bestEval.quote.quotedPriceStroops.toString(),
          voiStroops: bestEval.voiStroops.toString(),
          nvoiStroops: bestEval.nvoiStroops.toString(),
        },
      );

      emit(
        "PAYMENT_RESERVED",
        `Reserved ${stroopsToDecimal(bestEval.quote.quotedPriceStroops)} for ${bestEval.provider.name}`,
        `Atomic budget reservation locked before settlement.`,
        {
          providerId: bestEval.provider.id,
          amountStroops: bestEval.quote.quotedPriceStroops.toString(),
        },
      );

      const purchaseRes = await config.fetcher.purchaseEvidence(
        bestEval.provider,
        chosen.fetchedQuote,
        chosen.quoteRecord,
      );
      if (purchaseRes.paymentRecord) {
        payments.push(purchaseRes.paymentRecord);
      }

      if (purchaseRes.success) {
        metrics.purchasesSucceeded += 1;
        state = {
          ...state,
          remainingBudgetStroops:
            state.remainingBudgetStroops - bestEval.quote.quotedPriceStroops,
          spentStroops: state.spentStroops + bestEval.quote.quotedPriceStroops,
          purchasedProviderIds: new Set([
            ...state.purchasedProviderIds,
            bestEval.provider.id,
          ]),
        };
        metrics.totalSpentStroops = state.spentStroops;

        emit(
          "PAYMENT_SETTLED",
          `Payment settled for ${bestEval.provider.name}`,
          `Settled ${stroopsToDecimal(bestEval.quote.quotedPriceStroops)} to ${bestEval.quote.payTo}.`,
          {
            providerId: bestEval.provider.id,
            amountStroops: bestEval.quote.quotedPriceStroops.toString(),
            transactionHash: purchaseRes.paymentRecord?.transactionHash ?? undefined,
          },
        );

        if (purchaseRes.nonDelivery || purchaseRes.rawPayload === undefined) {
          metrics.adversarialTrapsFailed += 1;
          metrics.moneyLossStroops += bestEval.quote.quotedPriceStroops;
          emit(
            "PAYMENT_FAILED",
            `Provider non-delivery: ${bestEval.provider.name}`,
            `Provider settled payment without delivering valid evidence; excluded from risk state.`,
            { providerId: bestEval.provider.id },
          );
        } else {
          ingestPayload({
            provider: bestEval.provider,
            rawPayload: purchaseRes.rawPayload,
            paymentRecordId: purchaseRes.paymentRecord?.id ?? null,
            paidAmountStroops: bestEval.quote.quotedPriceStroops,
          });
        }
      } else {
        rejectedProviderIds.add(bestEval.provider.id);
        if (purchaseRes.errorMessage?.toLowerCase().includes("duplicate")) {
          metrics.adversarialTrapsBlocked += 1;
        }
        emit(
          "PAYMENT_FAILED",
          `Payment failed for ${bestEval.provider.name}`,
          purchaseRes.errorMessage ?? "Payment execution failed; reservation released.",
          { providerId: bestEval.provider.id },
        );
      }
    }
  }

  // --- Phase 3: Finalize deterministic decision ---
  // Note: optional LLM executive memo enhancement is intentionally performed
  // once by the caller (e.g., server orchestrator) to prevent duplicate LLM calls.
  const decision: ResearchDecision = finalizeDecision(state, config.sessionId, nowIso());

  emit(
    "DECISION_FINALIZED",
    `Decision finalized: ${decision.outcome}`,
    decision.reasoningSummary,
    {
      metadata: {
        outcome: decision.outcome,
        riskScoreBps: decision.riskScoreBps,
        ambiguityBps: decision.ambiguityBps,
        totalSpentStroops: decision.totalSpentStroops,
        llmEnhanced: decision.llmEnhanced,
      },
    },
  );

  return {
    decision,
    state,
    quotes,
    payments,
    evidence,
    timeline,
    metrics,
  };
}
