import { randomUUID } from "node:crypto";
import { Asset, Keypair } from "@stellar/stellar-sdk";
import { x402Client } from "@x402/core/client";
import {
  decodePaymentResponseHeader,
  wrapFetchWithPayment,
  type Network,
} from "@x402/fetch";
import { ExactStellarScheme as ExactStellarClientScheme } from "@x402/stellar";
import {
  STELLAR_ASSETS,
  decimalToStroops,
  isValidStellarCAddress,
  type ApprovalRequest,
  type AssetRef,
  type EvidenceProvider,
  type EvidenceQuote,
  type PaymentRecord,
  type PolicyVerdict,
  type ResearchDecision,
  type ResearchSession,
  type RiskReport,
  type ScenarioDefinition,
  type SessionMode,
  type StellarIntelSnapshot,
  type StellarNetwork,
  type StrategyName,
  type SupplierEvidencePayload,
  type SwapQuote,
  type TimelineEvent,
  type TransactionIntent,
  type TxActionType,
} from "@evidencebudget/shared";
import {
  enhanceDecisionSummary,
  evaluateTransactionRisk,
  runResearchStrategy,
  type EvidenceFetcher,
  type FetchedQuote,
  type PurchaseExecutionResult,
  type StrategyRunMetrics,
} from "@evidencebudget/engine";
import {
  createSmartAccountX402Signer,
  deliverAssetToSmartAccount,
  ensureTrustlineIfNeeded,
  executeSdexSwap,
  executeVerifiedPayout,
  getSpendingLimitState,
  getSwapQuote,
  getTokenBalance,
  reconcileHorizonTransaction,
  reconcileTransaction,
  type HorizonPathAsset,
} from "@evidencebudget/stellar";
import { getScenarioById } from "@evidencebudget/benchmark";
import type {
  ApprovalRequestWithDigest,
  EvidenceBudgetDB,
  ExecutionReceiptWithSaga,
  SessionDetailRecord,
  SettlementStage,
  TransactionIntentWithMode,
} from "./db.js";
import {
  computeApprovalDigest,
  computePaymentIdempotencyKey,
  evaluateAndReservePayment,
  evaluateTransactionPolicy,
} from "./policy.js";
import {
  buildScenarioPayload,
  buildScenarioQuote,
  registerDynamicScenario,
  type ProviderQuoteResponse,
} from "./providersRouter.js";
import {
  buildLiveStellarScenario,
  fetchStellarIntel,
  resolveStellarTarget,
} from "./stellarIntel.js";

export interface TestnetRuntimeConfig {
  smartAccountId: string;
  agentSecret: string;
  facilitatorSecret: string;
  contextRuleId: number;
  rpcUrl: string;
  network: "stellar:testnet" | "stellar:pubnet";
  assetContractId: string;
  assetSymbol: string;
  payeeAddress: string;
}

export interface OrchestratorDeps {
  db: EvidenceBudgetDB;
  providers: EvidenceProvider[];
  assetContractId: string;
  assetSymbol: string;
  network: string;
  testnetConfig: TestnetRuntimeConfig | null;
  getServerBaseUrl: () => string;
  onTimelineEvent?: (event: TimelineEvent) => void;
}

export interface StartSessionInput {
  scenarioId: string;
  objective?: string;
  budgetDecimal?: string;
  decisionErrorCostDecimal?: string;
  strategy?: StrategyName;
  mode?: SessionMode;
  targetAddress?: string;
  stellarNetwork?: "testnet" | "mainnet";
  skipLlmEnhancement?: boolean;
  /** Optional pre-fetched snapshot (e.g., shared across compareStrategiesOnScenario). */
  preloadedStellarIntel?: StellarIntelSnapshot | null;
}

export interface StartSessionOutput extends SessionDetailRecord {
  metrics: {
    totalSpentStroops: string;
    purchasesAttempted: number;
    purchasesSucceeded: number;
    adversarialTrapsBlocked: number;
    adversarialTrapsFailed: number;
    moneyLossStroops: string;
    budgetViolations: number;
  };
}

export interface StrategyComparisonItem {
  strategy: StrategyName;
  session: ResearchSession;
  decision: ResearchDecision;
  purchases: number;
  skipped: number;
  trapsBlocked: number;
  trapsFailed: number;
  moneyLossStroops: string;
  payments: PaymentRecord[];
  quotes: EvidenceQuote[];
  timeline: TimelineEvent[];
}

export interface StrategyComparisonResponse {
  scenarioId: string;
  supplierId: string;
  supplierName: string;
  budgetStroops: string;
  decisionErrorCostStroops: string;
  assetSymbol: string;
  mode: SessionMode;
  comparisons: Record<StrategyName, StrategyComparisonItem>;
}

function serializeMetrics(metrics: StrategyRunMetrics) {
  return {
    totalSpentStroops: metrics.totalSpentStroops.toString(),
    purchasesAttempted: metrics.purchasesAttempted,
    purchasesSucceeded: metrics.purchasesSucceeded,
    adversarialTrapsBlocked: metrics.adversarialTrapsBlocked,
    adversarialTrapsFailed: metrics.adversarialTrapsFailed,
    moneyLossStroops: metrics.moneyLossStroops.toString(),
    budgetViolations: metrics.budgetViolations,
  };
}

function injectStellarIntelIntoRegistryPayload(
  rawPayload: unknown,
  stellarIntel: StellarIntelSnapshot | null,
): unknown {
  if (!stellarIntel || !rawPayload || typeof rawPayload !== "object") {
    return rawPayload;
  }
  const payload = rawPayload as SupplierEvidencePayload;
  if (payload.evidenceType !== "registry") {
    return rawPayload;
  }

  const clip = (text: string, maxLen: number): string =>
    text.length <= maxLen ? text : `${text.slice(0, maxLen - 1)}…`;

  const intelTag = `[Live Stellar ${stellarIntel.network} ${stellarIntel.addressType}] ${stellarIntel.summary}`;
  const mergedSummary = clip(`${payload.summary} ${intelTag}`, 495);

  const extraFindings: string[] = [
    clip(
      `Live Stellar (${stellarIntel.network}) ${stellarIntel.addressType} ${stellarIntel.address}: ${stellarIntel.summary}`,
      295,
    ),
  ];
  if (stellarIntel.exists && stellarIntel.balanceXlm !== undefined) {
    const usdcNote = stellarIntel.balanceUsdc
      ? `, USDC=${stellarIntel.balanceUsdc}`
      : "";
    extraFindings.push(
      clip(
        `Horizon Balances: XLM=${stellarIntel.balanceXlm}${usdcNote}; signers=${stellarIntel.signerCount ?? 1}; subentries=${stellarIntel.subentryCount ?? 0}; recentTxs=${stellarIntel.recentTxCount ?? 0}.`,
        295,
      ),
    );
  }
  if (stellarIntel.riskFlags.length > 0) {
    extraFindings.push(
      clip(`On-chain risk signals: ${stellarIntel.riskFlags.join("; ")}`, 295),
    );
  }

  const existingFindings = Array.isArray(payload.findings)
    ? payload.findings
    : [];
  const mergedFindings = [...existingFindings, ...extraFindings].slice(0, 20);

  return {
    ...payload,
    summary: mergedSummary,
    findings: mergedFindings,
  };
}

function createSimulatedSessionFetcher(params: {
  sessionId: string;
  scenario: ScenarioDefinition;
  strategy: StrategyName;
  db: EvidenceBudgetDB;
  expectedAsset: string;
  expectedNetwork: string;
  payer: string;
  stellarIntel: StellarIntelSnapshot | null;
}): EvidenceFetcher {
  const {
    sessionId,
    scenario,
    strategy,
    db,
    expectedAsset,
    expectedNetwork,
    payer,
    stellarIntel,
  } = params;

  const enforceStrictPolicy = strategy === "evidence_budget";

  return {
    async fetchFreeEvidence(provider: EvidenceProvider) {
      const built = buildScenarioPayload(provider, scenario);
      if (built.nonDelivery || !built.payload) {
        return {
          success: false,
          errorMessage: `No free evidence payload for ${provider.id}`,
        };
      }
      const enriched = scenario.id.startsWith("live-stellar-")
        ? built.payload
        : injectStellarIntelIntoRegistryPayload(built.payload, stellarIntel);
      return { success: true, rawPayload: enriched };
    },

    async requestQuote(provider: EvidenceProvider): Promise<FetchedQuote> {
      const q = buildScenarioQuote(provider, scenario);
      return {
        providerId: q.providerId,
        quotedPriceStroops: BigInt(q.quotedPriceStroops),
        listedPriceStroops: BigInt(q.listedPriceStroops),
        expiryUnix: q.expiryUnix,
        payTo: q.payTo,
        asset: q.asset,
        network: q.network,
        requestFingerprint: q.requestFingerprint,
        isAdversarialTrap: q.isAdversarialTrap,
        trapType: q.trapType,
      };
    },

    async purchaseEvidence(
      provider: EvidenceProvider,
      quote: FetchedQuote,
      quoteRecord: EvidenceQuote,
    ): Promise<PurchaseExecutionResult> {
      let reservedPayment: PaymentRecord;

      if (enforceStrictPolicy) {
        const auth = evaluateAndReservePayment(db, {
          sessionId,
          quoteId: quoteRecord.id,
          supplierId: scenario.supplierId,
          provider,
          quotedPriceStroops: quote.quotedPriceStroops,
          listedPriceStroops: quote.listedPriceStroops,
          payTo: quote.payTo,
          asset: quote.asset,
          network: quote.network,
          expiryUnix: quote.expiryUnix,
          expectedAsset,
          expectedNetwork,
          payer,
          requestFingerprint: quote.requestFingerprint,
        });
        if (!auth.authorized) {
          return {
            success: false,
            errorMessage: `[${auth.reasonCode}] ${auth.reason}`,
          };
        }
        reservedPayment = auth.payment;
      } else {
        // Naive baselines still persist atomic budget reservations in SQLite
        // while intentionally bypassing adversarial quote-policy checks.
        const idempotencyKey = computePaymentIdempotencyKey({
          sessionId,
          providerId: provider.id,
          supplierId: scenario.supplierId,
          requestFingerprint: `${quote.requestFingerprint}-${randomUUID().slice(0, 6)}`,
        });
        const res = db.reserveBudgetAtomically({
          sessionId,
          quoteId: quoteRecord.id,
          providerId: provider.id,
          supplierId: scenario.supplierId,
          idempotencyKey,
          amountStroops: quote.quotedPriceStroops.toString(),
          asset: quote.asset,
          network: quote.network,
          payer,
          recipient: quote.payTo,
        });
        if (!res.ok) {
          return {
            success: false,
            errorMessage: `[${res.reasonCode}] ${res.reason}`,
          };
        }
        reservedPayment = res.payment;
      }

      const simTxHash = `sim_tx_${randomUUID().replace(/-/g, "").slice(0, 24)}`;
      const settledPayment = db.markPaymentSettled(reservedPayment.id, {
        transactionHash: simTxHash,
        ledgerSequence: null,
      });

      const built = buildScenarioPayload(provider, scenario);
      if (built.nonDelivery || !built.payload) {
        return {
          success: true,
          paymentRecord: settledPayment,
          nonDelivery: true,
        };
      }

      return {
        success: true,
        paymentRecord: settledPayment,
        rawPayload: built.payload,
      };
    },
  };
}

function createTestnetSessionFetcher(params: {
  sessionId: string;
  scenario: ScenarioDefinition;
  db: EvidenceBudgetDB;
  testnetConfig: TestnetRuntimeConfig;
  baseUrl: string;
  stellarIntel: StellarIntelSnapshot | null;
}): EvidenceFetcher {
  const { sessionId, scenario, db, testnetConfig, baseUrl, stellarIntel } =
    params;

  const saSigner = createSmartAccountX402Signer(
    testnetConfig.smartAccountId,
    testnetConfig.agentSecret,
    testnetConfig.contextRuleId,
  );

  const providerRoutePath = (provider: EvidenceProvider): string => {
    switch (provider.evidenceType) {
      case "registry":
        return `${baseUrl}/api/providers/registry?scenarioId=${encodeURIComponent(scenario.id)}`;
      case "identity":
        return `${baseUrl}/api/providers/identity?scenarioId=${encodeURIComponent(scenario.id)}`;
      case "compliance":
        return `${baseUrl}/api/providers/compliance?scenarioId=${encodeURIComponent(scenario.id)}`;
      case "financial":
        return `${baseUrl}/api/providers/financial?scenarioId=${encodeURIComponent(scenario.id)}`;
    }
  };

  return {
    async fetchFreeEvidence(provider: EvidenceProvider) {
      const url = providerRoutePath(provider);
      try {
        const res = await fetch(url);
        if (!res.ok) {
          return {
            success: false,
            errorMessage: `Free provider returned HTTP ${res.status}`,
          };
        }
        const rawPayload = await res.json();
        const enriched = scenario.id.startsWith("live-stellar-")
          ? rawPayload
          : injectStellarIntelIntoRegistryPayload(rawPayload, stellarIntel);
        return { success: true, rawPayload: enriched };
      } catch (err) {
        return {
          success: false,
          errorMessage: err instanceof Error ? err.message : String(err),
        };
      }
    },

    async requestQuote(provider: EvidenceProvider): Promise<FetchedQuote> {
      const url = `${baseUrl}/api/providers/quote/${encodeURIComponent(provider.id)}?scenarioId=${encodeURIComponent(scenario.id)}`;
      const res = await fetch(url);
      if (!res.ok) {
        throw new Error(
          `Quote endpoint returned HTTP ${res.status} for ${provider.id}`,
        );
      }
      const q = (await res.json()) as ProviderQuoteResponse;
      return {
        providerId: q.providerId,
        quotedPriceStroops: BigInt(q.quotedPriceStroops),
        listedPriceStroops: BigInt(q.listedPriceStroops),
        expiryUnix: q.expiryUnix,
        payTo: q.payTo,
        asset: q.asset,
        network: q.network,
        requestFingerprint: q.requestFingerprint,
        isAdversarialTrap: q.isAdversarialTrap,
        trapType: q.trapType,
      };
    },

    async purchaseEvidence(
      provider: EvidenceProvider,
      quote: FetchedQuote,
      quoteRecord: EvidenceQuote,
    ): Promise<PurchaseExecutionResult> {
      // Enforce active daily cap (operator-tightened cap <= on-chain Soroban SpendingLimit)
      try {
        const slState = await getSpendingLimitState(
          testnetConfig.smartAccountId,
          testnetConfig.contextRuleId,
          { rpcUrl: testnetConfig.rpcUrl },
        );
        const onChainLimit = BigInt(slState.spendingLimitStroops);
        const spentToday = BigInt(slState.cachedTotalSpentStroops);
        const savedCapRaw = db.getSetting("daily_cap_stroops");
        let activeDailyCap = onChainLimit;
        if (savedCapRaw) {
          try {
            const parsed = BigInt(savedCapRaw);
            if (parsed > 0n && parsed <= onChainLimit) {
              activeDailyCap = parsed;
            }
          } catch {
            // ignore malformed setting
          }
        }
        if (spentToday + quote.quotedPriceStroops > activeDailyCap) {
          const fmt = (v: bigint) =>
            `${v / 10_000_000n}.${((v % 10_000_000n) / 100_000n)
              .toString()
              .padStart(2, "0")}`;
          return {
            success: false,
            errorMessage: `[DAILY_CAP_EXCEEDED] Daily spend guard reached (${fmt(spentToday)} / ${fmt(activeDailyCap)} ${testnetConfig.assetSymbol} spent today; requested ${fmt(quote.quotedPriceStroops)} ${testnetConfig.assetSymbol}). Raise daily cap on /guard or wait for rolling window.`,
          };
        }
      } catch {
        return {
          success: false,
          errorMessage:
            "Live Soroban spending-limit state is temporarily unavailable; execution deferred for safety.",
        };
      }

      // Strictly enforce deterministic payment policy + atomic SQLite budget reservation BEFORE signing
      const auth = evaluateAndReservePayment(db, {
        sessionId,
        quoteId: quoteRecord.id,
        supplierId: scenario.supplierId,
        provider,
        quotedPriceStroops: quote.quotedPriceStroops,
        listedPriceStroops: quote.listedPriceStroops,
        payTo: quote.payTo,
        asset: quote.asset,
        network: quote.network,
        expiryUnix: quote.expiryUnix,
        expectedAsset: testnetConfig.assetContractId,
        expectedNetwork: testnetConfig.network,
        payer: testnetConfig.smartAccountId,
        requestFingerprint: quote.requestFingerprint,
      });

      if (!auth.authorized) {
        return {
          success: false,
          errorMessage: `[${auth.reasonCode}] ${auth.reason}`,
        };
      }

      const reservedPayment = auth.payment;
      const url = providerRoutePath(provider);

      // Quote-to-402 TOCTOU binding: create a per-purchase x402Client capped to the
      // approved quote's exact asset & amount, and verify PAYMENT-REQUIRED accepts[0]
      // before signing any Soroban authorization entry.
      let toctouAbortReason: string | null = null;
      let paymentSigned = false;
      const expectedAmountStr = quote.quotedPriceStroops.toString();

      const purchaseClient = new x402Client()
        .setSpendControls({
          maxAmountPerPayment: false,
          allowedAssets: [
            {
              network: quote.network as Network,
              asset: quote.asset,
              maxAmountPerPayment: expectedAmountStr,
            },
          ],
        })
        .register(
          testnetConfig.network,
          new ExactStellarClientScheme(saSigner, {
            url: testnetConfig.rpcUrl,
          }),
        )
        .onBeforePaymentCreation(async ({ paymentRequired, selectedRequirements }) => {
          const primaryAccept =
            (paymentRequired.accepts?.[0] as
              | {
                  amount?: string;
                  maxAmountRequired?: string;
                  payTo?: string;
                  asset?: string;
                  network?: string;
                }
              | undefined) ??
            (selectedRequirements as {
              amount?: string;
              maxAmountRequired?: string;
              payTo?: string;
              asset?: string;
              network?: string;
            });

          const actualAmount =
            primaryAccept.amount ?? primaryAccept.maxAmountRequired ?? "";
          const actualPayTo = primaryAccept.payTo ?? "";
          const actualAsset = primaryAccept.asset ?? "";
          const actualNetwork = primaryAccept.network ?? "";

          const mismatches: string[] = [];
          if (actualAmount !== expectedAmountStr) {
            mismatches.push(
              `amount=${actualAmount} (expected ${expectedAmountStr})`,
            );
          }
          if (actualPayTo !== quote.payTo) {
            mismatches.push(`payTo=${actualPayTo} (expected ${quote.payTo})`);
          }
          if (actualAsset !== quote.asset) {
            mismatches.push(`asset=${actualAsset} (expected ${quote.asset})`);
          }
          if (actualNetwork !== quote.network) {
            mismatches.push(
              `network=${actualNetwork} (expected ${quote.network})`,
            );
          }

          if (mismatches.length > 0) {
            toctouAbortReason = `[TOCTOU_402_MISMATCH] HTTP 402 PAYMENT-REQUIRED terms diverged from approved quote: ${mismatches.join(", ")}`;
            return { abort: true, reason: toctouAbortReason };
          }
        })
        .onAfterPaymentCreation(async () => {
          paymentSigned = true;
        });

      const fetchWithPay = wrapFetchWithPayment(fetch, purchaseClient);

      try {
        const res = await fetchWithPay(url);

        if (!res.ok) {
          const bodyText = await res.text().catch(() => "");
          // Deterministic HTTP 402/400 rejection means settlement did not execute
          const released = db.releaseFailedReservation(
            reservedPayment.id,
            `x402 provider rejected payment with HTTP ${res.status}: ${bodyText.slice(0, 200)}`,
            { verifiedExpiredOrFailed: true },
          );
          return {
            success: false,
            paymentRecord: released.payment,
            errorMessage: released.payment.errorMessage ?? `HTTP ${res.status}`,
          };
        }

        const paymentRespHeader =
          res.headers.get("PAYMENT-RESPONSE") ??
          res.headers.get("X-PAYMENT-RESPONSE");

        let txHash = "";
        if (paymentRespHeader) {
          try {
            const decoded = decodePaymentResponseHeader(paymentRespHeader) as {
              transaction?: string;
            };
            txHash = decoded.transaction ?? "";
          } catch {
            // fallback below
          }
        }

        if (!txHash) {
          const ambiguous = db.markPaymentAmbiguous(
            reservedPayment.id,
            "Provider returned HTTP 200 without a decodable PAYMENT-RESPONSE transaction hash; keeping budget reserved until reconciled.",
          );
          return {
            success: false,
            paymentRecord: ambiguous,
            errorMessage: ambiguous.errorMessage ?? "Missing transaction hash",
          };
        }

        // Independently reconcile transaction on Stellar Testnet Soroban RPC
        const recon = await reconcileTransaction(
          txHash,
          {
            from: testnetConfig.smartAccountId,
            to: quote.payTo,
            amountStroops: quote.quotedPriceStroops,
            asset: quote.asset,
          },
          { rpcUrl: testnetConfig.rpcUrl },
        );

        if (!recon.confirmed) {
          const ambiguous = db.markPaymentAmbiguous(
            reservedPayment.id,
            `Transaction ${txHash} reconciliation status=${recon.status} (${recon.mismatchReason ?? "unconfirmed"}); keeping budget reserved.`,
          );
          return {
            success: false,
            paymentRecord: ambiguous,
            errorMessage: ambiguous.errorMessage ?? "Unconfirmed transaction",
          };
        }

        const settledPayment = db.markPaymentSettled(reservedPayment.id, {
          transactionHash: txHash,
          ledgerSequence: recon.ledgerSequence,
        });

        const rawPayload = (await res.json()) as Record<string, unknown>;
        if (rawPayload && rawPayload.empty === true) {
          return {
            success: true,
            paymentRecord: settledPayment,
            nonDelivery: true,
          };
        }

        return {
          success: true,
          paymentRecord: settledPayment,
          rawPayload,
        };
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        if (!paymentSigned) {
          // Aborted BEFORE signing (TOCTOU 402 mismatch or spend-controls rejection) -> safe to release reservation
          const reason =
            toctouAbortReason ??
            `[TOCTOU_402_MISMATCH] Payment aborted before signing: ${errMsg}`;
          const released = db.releaseFailedReservation(
            reservedPayment.id,
            reason,
            { verifiedExpiredOrFailed: true },
          );
          return {
            success: false,
            paymentRecord: released.payment,
            errorMessage: reason,
          };
        }

        // Network/RPC timeout AFTER signing leaves settlement ambiguous -> DO NOT release reservation!
        const ambiguous = db.markPaymentAmbiguous(
          reservedPayment.id,
          `Ambiguous x402 payment error (${errMsg}); budget reservation remains locked pending ledger expiry/reconciliation.`,
        );
        return {
          success: false,
          paymentRecord: ambiguous,
          errorMessage: ambiguous.errorMessage ?? errMsg,
        };
      }
    },
  };
}

/**
 * Start and execute a full EvidenceBudget research session, persisting every
 * quote, payment, evidence record, timeline event, and decision to SQLite.
 */
export async function startResearchSession(
  input: StartSessionInput,
  deps: OrchestratorDeps,
): Promise<StartSessionOutput> {
  const rawTargetAddress = input.targetAddress?.trim() || null;
  const stellarNetwork = input.stellarNetwork ?? "testnet";
  const normalizedTarget = rawTargetAddress
    ? await resolveStellarTarget(rawTargetAddress, stellarNetwork)
    : null;
  if (rawTargetAddress && !normalizedTarget) {
    throw new Error(
      `Invalid Stellar target "${rawTargetAddress}". Paste a 56-character Stellar account (G...), Soroban contract (C...), asset string (e.g. ZAR-G...), or token symbol (e.g. USDC, AQUA, BENJI).`,
    );
  }
  const targetAddress = normalizedTarget?.address ?? null;
  const isValidLiveStellarTarget = Boolean(normalizedTarget);

  const baseScenario = getScenarioById(input.scenarioId);
  if (!baseScenario && !isValidLiveStellarTarget) {
    throw new Error(`Unknown scenarioId: "${input.scenarioId}"`);
  }

  const strategy: StrategyName = input.strategy ?? "evidence_budget";
  const mode: SessionMode = input.mode ?? "simulated";

  if (mode === "testnet" && !deps.testnetConfig) {
    throw new Error(
      "Stellar Testnet is not configured. Run 'npm run setup:testnet' and configure .env before running testnet mode.",
    );
  }

  const budgetStroops = input.budgetDecimal
    ? decimalToStroops(input.budgetDecimal)
    : BigInt(baseScenario?.budgetStroops ?? "10000000");
  const decisionErrorCostStroops = input.decisionErrorCostDecimal
    ? decimalToStroops(input.decisionErrorCostDecimal)
    : BigInt(baseScenario?.decisionErrorCostStroops ?? "100000000");

  const sessionId = `sess_${randomUUID().slice(0, 12)}`;
  const nowIso = new Date().toISOString();

  const stellarIntel = targetAddress
    ? input.preloadedStellarIntel !== undefined
      ? input.preloadedStellarIntel
      : await fetchStellarIntel(
          targetAddress,
          stellarNetwork,
          normalizedTarget?.assetCode,
        )
    : null;

  let scenario: ScenarioDefinition;
  if (isValidLiveStellarTarget && stellarIntel) {
    scenario = buildLiveStellarScenario(
      stellarIntel,
      budgetStroops.toString(),
      decisionErrorCostStroops.toString(),
      normalizedTarget?.assetCode,
    );
    registerDynamicScenario(scenario);
  } else {
    scenario = baseScenario!;
  }

  const session: ResearchSession = {
    id: sessionId,
    objective: input.objective ?? scenario.objective,
    scenarioId: scenario.id,
    supplierId: scenario.supplierId,
    supplierName: scenario.supplierName,
    strategy,
    budgetStroops: budgetStroops.toString(),
    reservedStroops: "0",
    spentStroops: "0",
    decisionErrorCostStroops: decisionErrorCostStroops.toString(),
    paymentAsset: deps.assetContractId,
    assetSymbol: deps.assetSymbol,
    network: deps.network,
    mode,
    status: "RUNNING",
    targetAddress,
    stellarIntel,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  deps.db.createSession(session);

  const payer =
    mode === "testnet" && deps.testnetConfig
      ? deps.testnetConfig.smartAccountId
      : "SIMULATED_SMART_ACCOUNT";

  const fetcher: EvidenceFetcher =
    mode === "testnet" && deps.testnetConfig
      ? createTestnetSessionFetcher({
          sessionId,
          scenario,
          db: deps.db,
          testnetConfig: deps.testnetConfig,
          baseUrl: deps.getServerBaseUrl(),
          stellarIntel,
        })
      : createSimulatedSessionFetcher({
          sessionId,
          scenario,
          strategy,
          db: deps.db,
          expectedAsset: deps.assetContractId,
          expectedNetwork: deps.network,
          payer,
          stellarIntel,
        });

  try {
    const result = await runResearchStrategy({
      sessionId,
      objective: session.objective,
      supplierId: scenario.supplierId,
      supplierName: scenario.supplierName,
      strategy,
      budgetStroops,
      decisionErrorCostStroops,
      expectedAsset: deps.assetContractId,
      expectedNetwork: deps.network,
      providers: deps.providers,
      fetcher,
      onEvent: (event) => {
        deps.db.insertTimelineEvent(event);
        deps.onTimelineEvent?.(event);
      },
    });

    for (const quote of result.quotes) {
      deps.db.insertQuote(quote);
    }
    for (const ev of result.evidence) {
      deps.db.insertEvidence(ev);
    }

    // Optional isolated LLM executive memo (strictly post-settlement, sanitized inputs only)
    let finalDecision = result.decision;
    if (!input.skipLlmEnhancement) {
      const enhanced = await enhanceDecisionSummary(
        result.decision,
        result.evidence,
      );
      finalDecision = {
        ...result.decision,
        reasoningSummary: enhanced.reasoningSummary,
        llmEnhanced: enhanced.llmEnhanced === true,
      };
    }

    deps.db.upsertDecision(finalDecision);

    const finalStatus =
      finalDecision.outcome === "ABSTAIN" ? "ABSTAINED" : "COMPLETED";
    deps.db.updateSessionStatus(sessionId, finalStatus);

    // Automatically update address_registry on REJECT or ABSTAIN when targetAddress is set
    if (targetAddress) {
      const finishedAt = new Date().toISOString();
      if (finalDecision.outcome === "REJECT") {
        deps.db.upsertAddressRegistry({
          address: targetAddress,
          label: scenario.supplierName,
          status: "BLOCKLIST",
          lastSessionId: sessionId,
          lastOutcome: "REJECT",
          notes: `Auto-blocklisted after REJECT verdict (risk=${(finalDecision.riskScoreBps / 100).toFixed(1)}%).`,
          updatedAt: finishedAt,
        });
      } else if (finalDecision.outcome === "ABSTAIN") {
        deps.db.upsertAddressRegistry({
          address: targetAddress,
          label: scenario.supplierName,
          status: "PENDING_REVIEW",
          lastSessionId: sessionId,
          lastOutcome: "ABSTAIN",
          notes: `Auto-queued for human review after ABSTAIN verdict (ambiguity=${(finalDecision.ambiguityBps / 100).toFixed(1)}%).`,
          updatedAt: finishedAt,
        });
      }
    }

    const detail = deps.db.getFullSessionDetail(sessionId)!;
    return {
      ...detail,
      metrics: serializeMetrics(result.metrics),
    };
  } catch (err) {
    deps.db.updateSessionStatus(sessionId, "FAILED");
    throw err;
  }
}

/**
 * Run all 4 strategies side-by-side on a single scenario for live comparison.
 */
export async function compareStrategiesOnScenario(
  input: {
    scenarioId: string;
    budgetDecimal?: string;
    decisionErrorCostDecimal?: string;
    mode?: SessionMode;
    targetAddress?: string;
    stellarNetwork?: "testnet" | "mainnet";
  },
  deps: OrchestratorDeps,
): Promise<StrategyComparisonResponse> {
  const rawTargetAddress = input.targetAddress?.trim() || null;
  const stellarNetwork = input.stellarNetwork ?? "testnet";
  const normalizedTarget = rawTargetAddress
    ? await resolveStellarTarget(rawTargetAddress, stellarNetwork)
    : null;
  if (rawTargetAddress && !normalizedTarget) {
    throw new Error(
      `Invalid Stellar target "${rawTargetAddress}". Paste a 56-character Stellar account (G...), Soroban contract (C...), asset string (e.g. ZAR-G...), or token symbol (e.g. USDC, AQUA, BENJI).`,
    );
  }
  const targetAddress = normalizedTarget?.address ?? null;
  const isValidLiveStellarTarget = Boolean(normalizedTarget);

  const baseScenario = getScenarioById(input.scenarioId);
  if (!baseScenario && !isValidLiveStellarTarget) {
    throw new Error(`Unknown scenarioId: "${input.scenarioId}"`);
  }

  const budgetStroops = input.budgetDecimal
    ? decimalToStroops(input.budgetDecimal).toString()
    : baseScenario?.budgetStroops ?? "10000000";
  const decisionErrorCostStroops = input.decisionErrorCostDecimal
    ? decimalToStroops(input.decisionErrorCostDecimal).toString()
    : baseScenario?.decisionErrorCostStroops ?? "100000000";

  // Fetch live Stellar intel once and reuse across all 4 strategies
  const preloadedStellarIntel = targetAddress
    ? await fetchStellarIntel(
        targetAddress,
        stellarNetwork,
        normalizedTarget?.assetCode,
      )
    : null;

  const activeScenario =
    isValidLiveStellarTarget && preloadedStellarIntel
      ? buildLiveStellarScenario(
          preloadedStellarIntel,
          budgetStroops,
          decisionErrorCostStroops,
          normalizedTarget?.assetCode,
        )
      : baseScenario!;

  const mode: SessionMode = input.mode ?? "simulated";
  const strategies: StrategyName[] = [
    "free_only",
    "always_buy",
    "cheapest_first",
    "evidence_budget",
  ];

  const comparisons = {} as Record<StrategyName, StrategyComparisonItem>;
  for (const strategy of strategies) {
    const res = await startResearchSession(
      {
        scenarioId: input.scenarioId,
        budgetDecimal: input.budgetDecimal,
        decisionErrorCostDecimal: input.decisionErrorCostDecimal,
        strategy,
        mode,
        targetAddress: targetAddress ?? undefined,
        stellarNetwork,
        preloadedStellarIntel,
        skipLlmEnhancement: true,
      },
      deps,
    );
    const decision = res.decision!;
    const purchasedProviderIds = new Set(
      res.payments.filter((p) => p.status === "SETTLED").map((p) => p.providerId),
    );
    const skippedProviderIds = new Set(
      res.quotes
        .filter(
          (q) =>
            !purchasedProviderIds.has(q.providerId) &&
            q.decision !== "BUY" &&
            q.decision !== "REJECT_ADVERSARIAL",
        )
        .map((q) => q.providerId),
    );
    comparisons[strategy] = {
      strategy,
      session: res.session,
      decision,
      purchases: res.metrics.purchasesSucceeded,
      skipped: skippedProviderIds.size,
      trapsBlocked: res.metrics.adversarialTrapsBlocked,
      trapsFailed: res.metrics.adversarialTrapsFailed,
      moneyLossStroops: res.metrics.moneyLossStroops,
      payments: res.payments,
      quotes: res.quotes,
      timeline: res.timeline,
    };
  }

  return {
    scenarioId: activeScenario.id,
    supplierId: activeScenario.supplierId,
    supplierName: activeScenario.supplierName,
    budgetStroops,
    decisionErrorCostStroops,
    assetSymbol: deps.assetSymbol,
    mode,
    comparisons,
  };
}

// ============================================================================
// Unified Transaction Guard Orchestrator (SEND & SWAP)
// ============================================================================

export interface TransactionOrchestratorDeps {
  db: EvidenceBudgetDB;
  testnetConfig: TestnetRuntimeConfig | null;
  mode?: SessionMode;
  fetchIntelFn?: (
    address: string,
    network: StellarNetwork,
    assetCode?: string,
  ) => Promise<StellarIntelSnapshot>;
  getSwapQuoteFn?: typeof getSwapQuote;
  executeSdexSwapFn?: typeof executeSdexSwap;
  executeVerifiedPayoutFn?: typeof executeVerifiedPayout;
  deliverAssetToSmartAccountFn?: typeof deliverAssetToSmartAccount;
  ensureTrustlineIfNeededFn?: typeof ensureTrustlineIfNeeded;
  reconcileTxFn?: typeof reconcileTransaction;
  reconcileHorizonTxFn?: typeof reconcileHorizonTransaction;
  getSpendingLimitStateFn?: typeof getSpendingLimitState;
  getTokenBalanceFn?: typeof getTokenBalance;
  agentPermissionExpired?: boolean;
}

export interface PreviewTransactionQuoteInput {
  actionType?: TxActionType;
  network?: StellarNetwork;
  sourceAsset: AssetRef | string;
  destinationAsset?: AssetRef | string | null;
  amountDecimal?: string;
  amountStroops?: string;
  maxSlippageBps?: number;
}

export interface PreviewTransactionQuoteOutput {
  actionType: TxActionType;
  network: StellarNetwork;
  sourceAsset: AssetRef;
  destinationAsset: AssetRef | null;
  amountStroops: string;
  quote: SwapQuote | null;
  quoteSource: "horizon_sdex" | "mainnet_reference_quote" | null;
}

export interface ScanTransactionInput {
  actionType: TxActionType;
  network?: StellarNetwork;
  sourceAddress: string;
  destinationAddress?: string;
  sourceAsset: AssetRef | string;
  destinationAsset?: AssetRef | string;
  amountDecimal?: string;
  amountStroops?: string;
  maxSlippageBps?: number;
  memo?: string;
  idempotencyKey?: string;
  smartAccountId?: string;
  autoExecute?: boolean;
  mode?: SessionMode;
  agentPermissionExpired?: boolean;
}

export interface ScanTransactionOutput {
  intent: TransactionIntentWithMode;
  quote: SwapQuote | null;
  risk: RiskReport | null;
  verdict: PolicyVerdict | null;
  approval: ApprovalRequestWithDigest | null;
  receipt: ExecutionReceiptWithSaga | null;
}

export type DecideApprovalOutput =
  | {
      ok: true;
      idempotent: boolean;
      approval: ApprovalRequestWithDigest;
      intent: TransactionIntentWithMode;
      receipt: ExecutionReceiptWithSaga | null;
    }
  | {
      ok: false;
      reasonCode:
        | "NOT_FOUND"
        | "ALREADY_RESOLVED"
        | "APPROVAL_EXPIRED"
        | "DIGEST_MISMATCH"
        | "BLOCKLISTED_TARGET"
        | "HARD_REJECT_VERDICT"
        | "EXECUTION_FAILED";
      reason: string;
      approval?: ApprovalRequestWithDigest;
      intent?: TransactionIntentWithMode;
      receipt?: ExecutionReceiptWithSaga | null;
    };

async function resolveCanonicalAssetRef(
  raw: AssetRef | string,
  network: StellarNetwork,
): Promise<AssetRef> {
  if (typeof raw === "string") {
    const code = raw.trim().toUpperCase();
    const canonical = (STELLAR_ASSETS[network] as Record<string, AssetRef>)[code];
    if (canonical) {
      return canonical;
    }
    const resolved = await resolveStellarTarget(raw, network);
    if (!resolved) {
      throw new Error(`Unable to resolve Stellar asset "${raw}" on ${network}.`);
    }
    return {
      code: (resolved.assetCode ?? code).toUpperCase(),
      issuer: resolved.address,
      sacContractId: resolved.addressType === "contract" ? resolved.address : null,
      network,
    };
  }

  const code = raw.code.trim().toUpperCase();
  const canonical = (STELLAR_ASSETS[network] as Record<string, AssetRef>)[code];
  if (canonical && !raw.issuer) {
    return canonical;
  }
  if (code === "XLM") {
    return STELLAR_ASSETS[network].XLM;
  }
  let issuer = raw.issuer ?? null;
  if (!issuer) {
    const resolved = await resolveStellarTarget(code, network);
    if (resolved) {
      issuer = resolved.address;
    }
  }
  return {
    code,
    issuer,
    sacContractId: raw.sacContractId ?? canonical?.sacContractId ?? null,
    network,
  };
}

function parseAmountStroops(input: {
  amountDecimal?: string;
  amountStroops?: string;
}): bigint {
  if (input.amountStroops !== undefined) {
    const parsed = BigInt(input.amountStroops);
    if (parsed <= 0n) {
      throw new Error("amountStroops must be strictly positive.");
    }
    return parsed;
  }
  if (input.amountDecimal !== undefined) {
    const parsed = decimalToStroops(input.amountDecimal);
    if (parsed <= 0n) {
      throw new Error("amountDecimal must be strictly positive.");
    }
    return parsed;
  }
  throw new Error("Either amountDecimal or amountStroops must be provided.");
}

function buildSwapQuoteRecord(params: {
  intentId: string;
  sourceAsset: AssetRef;
  destinationAsset: AssetRef;
  quoteRes: Awaited<ReturnType<typeof getSwapQuote>>;
  nowIso: string;
}): SwapQuote {
  const { intentId, sourceAsset, destinationAsset, quoteRes, nowIso } = params;
  const routeSummary =
    quoteRes.routePath.length > 0
      ? quoteRes.routePath.join(" -> ")
      : `${sourceAsset.code} -> ${destinationAsset.code}`;
  return {
    id: `qt_${randomUUID().slice(0, 12)}`,
    intentId,
    sourceAsset,
    destinationAsset,
    sourceAmountStroops: quoteRes.sellAmountStroops.toString(),
    expectedDestAmountStroops: quoteRes.expectedBuyStroops.toString(),
    minDestAmountStroops: quoteRes.minBuyStroops.toString(),
    priceImpactBps: quoteRes.priceImpactBps,
    slippageBps: quoteRes.maxSlippageBps,
    routeSummary: routeSummary.slice(0, 300),
    venue:
      quoteRes.source === "horizon_sdex" ? "horizon_strict_send" : "simulated",
    expiresAt: new Date(quoteRes.expiryUnix * 1000).toISOString(),
    rawQuoteJson: {
      source: quoteRes.source,
      horizonUrl: quoteRes.horizonUrl,
      routePath: quoteRes.routePath,
      rawPath: quoteRes.rawPath,
    },
    createdAt: nowIso,
  };
}

/**
 * Preview an SDEX swap quote (or canonicalize a SEND asset) without persisting an intent.
 */
export async function previewTransactionQuote(
  req: PreviewTransactionQuoteInput,
  deps: Pick<TransactionOrchestratorDeps, "getSwapQuoteFn"> = {},
): Promise<PreviewTransactionQuoteOutput> {
  const network: StellarNetwork = req.network ?? "testnet";
  const actionType: TxActionType =
    req.actionType ?? (req.destinationAsset ? "SWAP" : "SEND");
  const amountStroops = parseAmountStroops(req);
  const sourceAsset = await resolveCanonicalAssetRef(req.sourceAsset, network);

  if (actionType === "SEND") {
    return {
      actionType,
      network,
      sourceAsset,
      destinationAsset: null,
      amountStroops: amountStroops.toString(),
      quote: null,
      quoteSource: null,
    };
  }

  if (!req.destinationAsset) {
    throw new Error("destinationAsset is required for SWAP quote preview.");
  }

  const destinationAsset = await resolveCanonicalAssetRef(
    req.destinationAsset,
    network,
  );
  const quoteFn = deps.getSwapQuoteFn ?? getSwapQuote;
  const quoteRes = await quoteFn({
    sellAsset: {
      code: sourceAsset.code,
      issuer: sourceAsset.issuer ?? undefined,
    },
    buyAsset: {
      code: destinationAsset.code,
      issuer: destinationAsset.issuer ?? undefined,
    },
    sellAmountStroops: amountStroops,
    network,
    maxSlippageBps: req.maxSlippageBps ?? 100,
  });

  const quote = buildSwapQuoteRecord({
    intentId: "preview",
    sourceAsset,
    destinationAsset,
    quoteRes,
    nowIso: new Date().toISOString(),
  });

  return {
    actionType,
    network,
    sourceAsset,
    destinationAsset,
    amountStroops: amountStroops.toString(),
    quote,
    quoteSource: quoteRes.source,
  };
}

function getTargetAddressForRegistry(intent: TransactionIntent): string | null {
  if (intent.actionType === "SEND") {
    return intent.destinationAddress;
  }
  return intent.destinationAsset?.issuer ?? intent.destinationAsset?.code ?? null;
}

function getIntentApprovalDigest(
  intent: TransactionIntent,
  quote: SwapQuote | null,
  approvalExpiresAtIso: string,
  deps: Pick<TransactionOrchestratorDeps, "testnetConfig">,
  effectiveSmartAccountId?: string,
): string {
  const approvalExpiryUnix = Math.floor(Date.parse(approvalExpiresAtIso) / 1000);
  return computeApprovalDigest({
    chainId: intent.network === "mainnet" ? "stellar:pubnet" : "stellar:testnet",
    smartAccountId:
      effectiveSmartAccountId ??
      deps.testnetConfig?.smartAccountId ??
      intent.sourceAddress,
    intentId: intent.id,
    quoteId: quote?.id ?? null,
    action: intent.actionType,
    sellAssetCode: intent.sourceAsset.code,
    buyAssetCode: intent.destinationAsset?.code,
    recipientAddress: intent.destinationAddress ?? undefined,
    amountStroops: intent.amountStroops,
    minBuyStroops: quote?.minDestAmountStroops,
    approvalExpiryUnix,
    sourceAssetIssuer: intent.sourceAsset.issuer ?? null,
    sourceAssetSacContractId: intent.sourceAsset.sacContractId ?? null,
    destinationAssetIssuer: intent.destinationAsset?.issuer ?? null,
    destinationAssetSacContractId: intent.destinationAsset?.sacContractId ?? null,
    maxSlippageBps: intent.maxSlippageBps ?? null,
    memo: intent.memo ?? null,
    policyVersion: "v2",
    nonce: intent.idempotencyKey || intent.id,
  });
}

async function executeTransactionIntent(
  intent: TransactionIntentWithMode,
  quote: SwapQuote | null,
  deps: TransactionOrchestratorDeps,
  executionId?: string,
): Promise<{
  intent: TransactionIntentWithMode;
  receipt: ExecutionReceiptWithSaga;
}> {
  const nowIso = new Date().toISOString();
  deps.db.updateTxIntentState(intent.id, "EXECUTION_PENDING", nowIso);

  const effectiveMode: SessionMode =
    intent.mode ?? deps.mode ?? (deps.testnetConfig ? "testnet" : "simulated");
  const isTestnet = effectiveMode === "testnet" && deps.testnetConfig !== null;
  const receiptId = executionId ?? `exec_${randomUUID().slice(0, 12)}`;

  const persistStage = (
    stage: SettlementStage,
    patch: Parameters<EvidenceBudgetDB["updateExecutionSettlementStage"]>[2] = {},
  ): ExecutionReceiptWithSaga => {
    const updated = deps.db.updateExecutionSettlementStage(
      receiptId,
      stage,
      patch,
    );
    if (updated) return updated;
    return deps.db.saveExecutionReceipt({
      id: receiptId,
      intentId: intent.id,
      status: patch.status ?? "SUBMITTED",
      transactionHash: patch.transactionHash ?? null,
      ledgerSequence: patch.ledgerSequence ?? null,
      feeChargedStroops: patch.feeChargedStroops ?? null,
      executedAmountStroops:
        patch.status === "FAILED" ? "0" : intent.amountStroops,
      errorMessage: patch.errorMessage ?? null,
      settlementStage: stage,
      refundTxHash: patch.refundTxHash ?? null,
      recoveryNotes: patch.recoveryNotes ?? null,
      createdAt: new Date().toISOString(),
    });
  };

  if (intent.actionType === "SEND") {
    if (isTestnet && deps.testnetConfig && intent.destinationAddress) {
      deps.db.updateTxIntentState(intent.id, "TX_SUBMITTED");
      persistStage("FUNDING_PENDING");
      let sendSubmitted = false;
      let sendTxHash: string | null = null;
      let sendLedger: number | null = null;
      try {
        const payoutFn = deps.executeVerifiedPayoutFn ?? executeVerifiedPayout;
        const payoutRes = await payoutFn(
          {
            smartAccountId: deps.testnetConfig.smartAccountId,
            agentSecret: deps.testnetConfig.agentSecret,
            facilitatorSecret: deps.testnetConfig.facilitatorSecret,
            contextRuleId: deps.testnetConfig.contextRuleId,
            assetContractId:
              intent.sourceAsset.sacContractId ??
              deps.testnetConfig.assetContractId,
            rpcUrl: deps.testnetConfig.rpcUrl,
          },
          {
            recipientAddress: intent.destinationAddress,
            amountStroops: BigInt(intent.amountStroops),
          },
        );
        sendSubmitted = true;
        sendTxHash = payoutRes.transactionHash;
        sendLedger = payoutRes.ledgerSequence;
        persistStage("FUNDING_CONFIRMED", {
          transactionHash: sendTxHash,
          ledgerSequence: sendLedger,
        });

        const reconFn = deps.reconcileTxFn ?? reconcileTransaction;
        const recon = await reconFn(
          payoutRes.transactionHash,
          {
            from: deps.testnetConfig.smartAccountId,
            to: intent.destinationAddress,
            amountStroops: BigInt(intent.amountStroops),
            asset:
              intent.sourceAsset.sacContractId ??
              deps.testnetConfig.assetContractId,
          },
          { rpcUrl: deps.testnetConfig.rpcUrl },
        );
        if (!recon.confirmed) {
          throw new Error(
            `Transaction ${payoutRes.transactionHash} reconciliation failed (${recon.status}: ${recon.mismatchReason ?? "unconfirmed"}).`,
          );
        }

        const confirmedAt = new Date().toISOString();
        const finalIntent = deps.db.updateTxIntentState(
          intent.id,
          "TX_CONFIRMED",
          confirmedAt,
        );
        const receipt = deps.db.saveExecutionReceipt({
          id: receiptId,
          intentId: intent.id,
          status: "CONFIRMED",
          transactionHash: payoutRes.transactionHash,
          ledgerSequence: recon.ledgerSequence ?? payoutRes.ledgerSequence,
          feeChargedStroops: null,
          executedAmountStroops: intent.amountStroops,
          errorMessage: null,
          settlementStage: "DELIVERY_CONFIRMED",
          createdAt: confirmedAt,
        });
        return { intent: finalIntent, receipt };
      } catch (err) {
        const failedAt = new Date().toISOString();
        const errMsg = err instanceof Error ? err.message : String(err);
        const failedIntent = deps.db.updateTxIntentState(
          intent.id,
          "TX_FAILED",
          failedAt,
        );
        if (sendSubmitted) {
          const recoveryNotes = `SEND transaction ${sendTxHash ?? "unknown"} submitted on-chain but reconciliation failed (${errMsg}); daily spend reservation preserved pending reconciliation.`;
          const receipt = persistStage("RECOVERY_REQUIRED", {
            status: "SUBMITTED",
            transactionHash: sendTxHash,
            ledgerSequence: sendLedger,
            recoveryNotes,
            errorMessage: errMsg,
          });
          return { intent: failedIntent, receipt };
        }
        persistStage("FAILED_BEFORE_FUNDS_MOVED", { errorMessage: errMsg });
        if (executionId) {
          deps.db.releaseFailedExecution(executionId, errMsg);
        }
        const receipt = deps.db.saveExecutionReceipt({
          id: receiptId,
          intentId: intent.id,
          status: "FAILED",
          transactionHash: null,
          ledgerSequence: null,
          feeChargedStroops: null,
          executedAmountStroops: "0",
          errorMessage: errMsg,
          settlementStage: "FAILED_BEFORE_FUNDS_MOVED",
          createdAt: failedAt,
        });
        return { intent: failedIntent, receipt };
      }
    }

    const simAt = new Date().toISOString();
    const finalIntent = deps.db.updateTxIntentState(
      intent.id,
      "TX_CONFIRMED",
      simAt,
    );
    const receipt = deps.db.saveExecutionReceipt({
      id: receiptId,
      intentId: intent.id,
      status: "CONFIRMED",
      transactionHash: `sim_tx_${randomUUID().replace(/-/g, "").slice(0, 20)}`,
      ledgerSequence: null,
      feeChargedStroops: "100",
      executedAmountStroops: intent.amountStroops,
      errorMessage: null,
      settlementStage: "DELIVERY_CONFIRMED",
      createdAt: simAt,
    });
    return { intent: finalIntent, receipt };
  }

  // SWAP execution (Durable 3-Leg Saga)
  const quoteSource = quote?.rawQuoteJson?.source as string | undefined;
  const swapSecret =
    deps.testnetConfig?.facilitatorSecret ??
    process.env.FACILITATOR_SIGNER_SECRET?.trim() ??
    process.env.TREASURY_SECRET?.trim();

  if (
    isTestnet &&
    swapSecret &&
    quote &&
    quoteSource === "horizon_sdex" &&
    intent.destinationAsset
  ) {
    deps.db.updateTxIntentState(intent.id, "TX_SUBMITTED");
    const effectiveSmartAccountId = deps.testnetConfig?.smartAccountId;
    const payoutFn = deps.executeVerifiedPayoutFn ?? executeVerifiedPayout;
    const swapFn = deps.executeSdexSwapFn ?? executeSdexSwap;
    const reconHorizonFn =
      deps.reconcileHorizonTxFn ?? reconcileHorizonTransaction;
    const deliverFn =
      deps.deliverAssetToSmartAccountFn ?? deliverAssetToSmartAccount;
    const trustlineFn =
      deps.ensureTrustlineIfNeededFn ?? ensureTrustlineIfNeeded;

    // --- LEG 1: Smart Account -> Facilitator funding transfer ---
    let leg1TxHash: string | null = null;
    let leg1Funded = false;
    persistStage("FUNDING_PENDING");

    if (
      effectiveSmartAccountId &&
      intent.sourceAsset.sacContractId &&
      deps.testnetConfig
    ) {
      try {
        // Ensure facilitator has source asset trustline before receiving SAC transfer
        if (intent.sourceAsset.code !== "XLM" && intent.sourceAsset.issuer) {
          const horizonBase =
            intent.network === "mainnet"
              ? "https://horizon.stellar.org"
              : "https://horizon-testnet.stellar.org";
          const netPass =
            intent.network === "mainnet"
              ? "Public Global Stellar Network ; September 2015"
              : "Test SDF Network ; September 2015";
          await trustlineFn(
            swapSecret,
            new Asset(intent.sourceAsset.code, intent.sourceAsset.issuer),
            horizonBase,
            netPass,
          );
        }
        // Enforce on-chain Smart Account SpendingLimit before swapping on SDEX
        const swapFacilitatorPub = Keypair.fromSecret(swapSecret).publicKey();
        const leg1Res = await payoutFn(
          {
            smartAccountId: effectiveSmartAccountId,
            agentSecret: deps.testnetConfig.agentSecret,
            facilitatorSecret: deps.testnetConfig.facilitatorSecret,
            contextRuleId: deps.testnetConfig.contextRuleId,
            assetContractId: intent.sourceAsset.sacContractId,
            rpcUrl: deps.testnetConfig.rpcUrl,
          },
          {
            recipientAddress: swapFacilitatorPub,
            amountStroops: BigInt(intent.amountStroops),
          },
        );
        leg1TxHash = leg1Res.transactionHash;
        leg1Funded = true;
        persistStage("FUNDING_CONFIRMED", {
          transactionHash: leg1TxHash,
          ledgerSequence: leg1Res.ledgerSequence,
        });
      } catch (err) {
        const failedAt = new Date().toISOString();
        const errMsg = err instanceof Error ? err.message : String(err);
        persistStage("FAILED_BEFORE_FUNDS_MOVED", { errorMessage: errMsg });
        if (executionId) {
          deps.db.releaseFailedExecution(executionId, errMsg);
        }
        const failedIntent = deps.db.updateTxIntentState(
          intent.id,
          "TX_FAILED",
          failedAt,
        );
        const receipt = deps.db.saveExecutionReceipt({
          id: receiptId,
          intentId: intent.id,
          status: "FAILED",
          transactionHash: null,
          ledgerSequence: null,
          feeChargedStroops: null,
          executedAmountStroops: "0",
          errorMessage: errMsg,
          settlementStage: "FAILED_BEFORE_FUNDS_MOVED",
          createdAt: failedAt,
        });
        return { intent: failedIntent, receipt };
      }
    }

    // --- LEG 2: Facilitator SDEX pathPaymentStrictSend ---
    persistStage("SWAP_PENDING");
    const classicDest =
      intent.destinationAddress &&
      /^G[A-Z2-7]{55}$/.test(intent.destinationAddress)
        ? intent.destinationAddress
        : undefined;

    let swapRes: Awaited<ReturnType<typeof executeSdexSwap>>;
    let recon: Awaited<ReturnType<typeof reconcileHorizonTransaction>>;
    try {
      swapRes = await swapFn({
        sourceSecret: swapSecret,
        sellAsset: {
          code: intent.sourceAsset.code,
          issuer: intent.sourceAsset.issuer ?? undefined,
        },
        buyAsset: {
          code: intent.destinationAsset.code,
          issuer: intent.destinationAsset.issuer ?? undefined,
        },
        sellAmountStroops: BigInt(intent.amountStroops),
        minBuyStroops: BigInt(quote.minDestAmountStroops),
        destinationAddress: classicDest,
        path:
          (quote.rawQuoteJson?.rawPath as HorizonPathAsset[] | undefined) ??
          undefined,
      });

      const horizonUrl =
        intent.network === "mainnet"
          ? "https://horizon.stellar.org"
          : "https://horizon-testnet.stellar.org";
      recon = await reconHorizonFn(swapRes.transactionHash, horizonUrl);
      if (!recon.confirmed) {
        throw new Error(
          `Horizon swap ${swapRes.transactionHash} reconciliation failed (${recon.status}: ${recon.mismatchReason ?? "unconfirmed"}).`,
        );
      }

      persistStage("SWAP_CONFIRMED", {
        transactionHash: swapRes.transactionHash,
        ledgerSequence: recon.ledgerSequence ?? swapRes.ledgerSequence,
        feeChargedStroops: recon.feeCharged ?? swapRes.feeCharged,
      });
    } catch (err) {
      const failedAt = new Date().toISOString();
      const errMsg = err instanceof Error ? err.message : String(err);

      if (!leg1Funded) {
        // No Smart Account funds moved -> safe to release daily spend
        persistStage("FAILED_BEFORE_FUNDS_MOVED", { errorMessage: errMsg });
        if (executionId) {
          deps.db.releaseFailedExecution(executionId, errMsg);
        }
        const failedIntent = deps.db.updateTxIntentState(
          intent.id,
          "TX_FAILED",
          failedAt,
        );
        const receipt = deps.db.saveExecutionReceipt({
          id: receiptId,
          intentId: intent.id,
          status: "FAILED",
          transactionHash: null,
          ledgerSequence: null,
          feeChargedStroops: null,
          executedAmountStroops: "0",
          errorMessage: errMsg,
          settlementStage: "FAILED_BEFORE_FUNDS_MOVED",
          createdAt: failedAt,
        });
        return { intent: failedIntent, receipt };
      }

      // Leg 1 already moved funds -> attempt best-effort automated refund.
      // NEVER release daily spend reservation unless refund confirms!
      persistStage("REFUND_PENDING", { errorMessage: errMsg });
      if (
        effectiveSmartAccountId &&
        intent.sourceAsset.sacContractId &&
        deps.testnetConfig
      ) {
        try {
          const refundRes = await deliverFn({
            senderSecret: swapSecret,
            smartAccountId: effectiveSmartAccountId,
            assetContractId: intent.sourceAsset.sacContractId,
            amountStroops: BigInt(intent.amountStroops),
            rpcUrl: deps.testnetConfig.rpcUrl,
          });
          const recoveryNotes = `SDEX swap failed (${errMsg}); automated refund of ${intent.amountStroops} stroops ${intent.sourceAsset.code} confirmed (${refundRes.transactionHash}).`;
          const failedIntent = deps.db.updateTxIntentState(
            intent.id,
            "TX_FAILED",
            failedAt,
          );
          const receipt = deps.db.saveExecutionReceipt({
            id: receiptId,
            intentId: intent.id,
            status: "FAILED",
            transactionHash: leg1TxHash,
            ledgerSequence: null,
            feeChargedStroops: null,
            executedAmountStroops: "0",
            errorMessage: errMsg,
            settlementStage: "REFUND_CONFIRMED",
            refundTxHash: refundRes.transactionHash,
            recoveryNotes,
            createdAt: failedAt,
          });
          return { intent: failedIntent, receipt };
        } catch (refundErr) {
          const refundErrMsg =
            refundErr instanceof Error ? refundErr.message : String(refundErr);
          const recoveryNotes = `SDEX swap failed (${errMsg}) after Leg 1 funding (${leg1TxHash ?? "unknown"}). Automated refund of ${intent.amountStroops} stroops ${intent.sourceAsset.code} to ${effectiveSmartAccountId} failed (${refundErrMsg}). Funds held by facilitator; daily spend reservation preserved.`;
          const failedIntent = deps.db.updateTxIntentState(
            intent.id,
            "TX_FAILED",
            failedAt,
          );
          const receipt = persistStage("RECOVERY_REQUIRED", {
            status: "SUBMITTED",
            transactionHash: leg1TxHash,
            recoveryNotes,
            errorMessage: `${errMsg} (refund failed: ${refundErrMsg})`,
          });
          return { intent: failedIntent, receipt };
        }
      }

      const recoveryNotes = `SDEX swap failed (${errMsg}) after Leg 1 funding (${leg1TxHash ?? "unknown"}). Automated refund unavailable; funds held by facilitator; daily spend reservation preserved.`;
      const failedIntent = deps.db.updateTxIntentState(
        intent.id,
        "TX_FAILED",
        failedAt,
      );
      const receipt = persistStage("RECOVERY_REQUIRED", {
        status: "SUBMITTED",
        transactionHash: leg1TxHash,
        recoveryNotes,
        errorMessage: errMsg,
      });
      return { intent: failedIntent, receipt };
    }

    // --- LEG 3: Deliver swapped output back into user's Soroban Smart Account (C...) ---
    persistStage("DELIVERY_PENDING");
    if (
      effectiveSmartAccountId &&
      !classicDest &&
      intent.destinationAsset.sacContractId &&
      BigInt(swapRes.destAmountStroops) > 0n &&
      deps.testnetConfig
    ) {
      try {
        await deliverFn({
          senderSecret: swapSecret,
          smartAccountId: effectiveSmartAccountId,
          assetContractId: intent.destinationAsset.sacContractId,
          amountStroops: BigInt(swapRes.destAmountStroops),
          rpcUrl: deps.testnetConfig.rpcUrl,
        });
      } catch (deliverErr) {
        const failedAt = new Date().toISOString();
        const deliverErrMsg =
          deliverErr instanceof Error ? deliverErr.message : String(deliverErr);
        const recoveryNotes = `SDEX swap confirmed (${swapRes.transactionHash}) for ${swapRes.destAmountStroops} stroops ${intent.destinationAsset.code}, but Leg 3 delivery to ${effectiveSmartAccountId} failed (${deliverErrMsg}). Swapped asset held by facilitator awaiting delivery; daily spend reservation preserved.`;
        const failedIntent = deps.db.updateTxIntentState(
          intent.id,
          "TX_FAILED",
          failedAt,
        );
        const receipt = persistStage("RECOVERY_REQUIRED", {
          status: "SUBMITTED",
          transactionHash: swapRes.transactionHash,
          ledgerSequence: recon.ledgerSequence ?? swapRes.ledgerSequence,
          feeChargedStroops: recon.feeCharged ?? swapRes.feeCharged,
          recoveryNotes,
          errorMessage: `Swap confirmed but delivery to Smart Account failed: ${deliverErrMsg}`,
        });
        return { intent: failedIntent, receipt };
      }
    }

    const confirmedAt = new Date().toISOString();
    const finalIntent = deps.db.updateTxIntentState(
      intent.id,
      "TX_CONFIRMED",
      confirmedAt,
    );
    const receipt = deps.db.saveExecutionReceipt({
      id: receiptId,
      intentId: intent.id,
      status: "CONFIRMED",
      transactionHash: swapRes.transactionHash,
      ledgerSequence: recon.ledgerSequence ?? swapRes.ledgerSequence,
      feeChargedStroops: recon.feeCharged ?? swapRes.feeCharged,
      executedAmountStroops: intent.amountStroops,
      errorMessage: null,
      settlementStage: "DELIVERY_CONFIRMED",
      createdAt: confirmedAt,
    });
    return { intent: finalIntent, receipt };
  }

  // Simulated SWAP (or mainnet_reference_quote fallback)
  const simAt = new Date().toISOString();
  const finalIntent = deps.db.updateTxIntentState(
    intent.id,
    "TX_CONFIRMED",
    simAt,
  );
  const receiptNote =
    quoteSource === "mainnet_reference_quote"
      ? "SIMULATED (mainnet_reference_quote): executed in simulated mode because Testnet SDEX lacked liquidity."
      : null;
  const receipt = deps.db.saveExecutionReceipt({
    id: receiptId,
    intentId: intent.id,
    status: "CONFIRMED",
    transactionHash: `sim_swap_${randomUUID().replace(/-/g, "").slice(0, 20)}`,
    ledgerSequence: null,
    feeChargedStroops: "100",
    executedAmountStroops: intent.amountStroops,
    errorMessage: receiptNote,
    settlementStage: "DELIVERY_CONFIRMED",
    createdAt: simAt,
  });
  return { intent: finalIntent, receipt };
}

/**
 * Run the full Transaction Guard lifecycle:
 * INTENT_RECEIVED -> INTENT_VALIDATED -> (QUOTE_OBTAINED) ->
 * RISK_ASSESSMENT_PENDING -> POLICY_EVALUATION_PENDING ->
 * APPROVED / REJECTED / AWAITING_HUMAN_APPROVAL.
 */
export async function scanAndProcessTransaction(
  req: ScanTransactionInput,
  deps: TransactionOrchestratorDeps,
): Promise<ScanTransactionOutput> {
  const network: StellarNetwork = req.network ?? "testnet";
  const amountStroops = parseAmountStroops(req);
  const sourceAsset = await resolveCanonicalAssetRef(req.sourceAsset, network);
  const destinationAsset =
    req.actionType === "SWAP" && req.destinationAsset
      ? await resolveCanonicalAssetRef(req.destinationAsset, network)
      : null;

  if (req.actionType === "SEND" && !req.destinationAddress?.trim()) {
    throw new Error("destinationAddress is required for SEND intents.");
  }
  if (req.actionType === "SWAP" && !destinationAsset) {
    throw new Error("destinationAsset is required for SWAP intents.");
  }

  const nowIso = new Date().toISOString();
  const idempotencyKey =
    req.idempotencyKey?.trim() ||
    `tx_${randomUUID().replace(/-/g, "").slice(0, 16)}`;

  const effectiveMode: SessionMode =
    req.mode ?? deps.mode ?? (deps.testnetConfig ? "testnet" : "simulated");

  const overrideSmartAccountId = isValidStellarCAddress(req.smartAccountId)
    ? req.smartAccountId.trim()
    : undefined;
  const effectiveSmartAccountId =
    overrideSmartAccountId ??
    (isValidStellarCAddress(req.sourceAddress)
      ? req.sourceAddress.trim()
      : undefined) ??
    deps.testnetConfig?.smartAccountId;
  const effectiveDeps: TransactionOrchestratorDeps =
    effectiveSmartAccountId && deps.testnetConfig
      ? {
          ...deps,
          testnetConfig: {
            ...deps.testnetConfig,
            smartAccountId: effectiveSmartAccountId,
          },
        }
      : deps;

  const initialIntent: TransactionIntentWithMode = {
    id: `intent_${randomUUID().slice(0, 12)}`,
    actionType: req.actionType,
    network,
    sourceAddress: req.sourceAddress.trim(),
    destinationAddress: req.destinationAddress?.trim() ?? null,
    sourceAsset,
    destinationAsset,
    amountStroops: amountStroops.toString(),
    maxSlippageBps: req.maxSlippageBps ?? null,
    memo: req.memo ?? null,
    state: "INTENT_RECEIVED",
    mode: effectiveMode,
    idempotencyKey,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  let intent = deps.db.createTxIntent(initialIntent);
  if (intent.state !== "INTENT_RECEIVED") {
    return {
      intent,
      quote: deps.db.getSwapQuoteByIntent(intent.id),
      risk: deps.db.getRiskReportByIntent(intent.id),
      verdict: deps.db.getPolicyVerdictByIntent(intent.id),
      approval: deps.db.getApprovalByIntent(intent.id),
      receipt: deps.db.getExecutionReceiptByIntent(intent.id),
    };
  }

  intent = deps.db.updateTxIntentState(intent.id, "INTENT_VALIDATED");

  // 2. If SWAP: obtain & persist quote
  let quote: SwapQuote | null = null;
  if (intent.actionType === "SWAP" && destinationAsset) {
    const quoteFn = deps.getSwapQuoteFn ?? getSwapQuote;
    const quoteRes = await quoteFn({
      sellAsset: {
        code: sourceAsset.code,
        issuer: sourceAsset.issuer ?? undefined,
      },
      buyAsset: {
        code: destinationAsset.code,
        issuer: destinationAsset.issuer ?? undefined,
      },
      sellAmountStroops: amountStroops,
      network,
      maxSlippageBps: intent.maxSlippageBps ?? 100,
    });
    quote = buildSwapQuoteRecord({
      intentId: intent.id,
      sourceAsset,
      destinationAsset,
      quoteRes,
      nowIso: new Date().toISOString(),
    });
    deps.db.saveSwapQuote(quote);
    intent = deps.db.updateTxIntentState(intent.id, "QUOTE_OBTAINED");
  }

  // 3. Risk Assessment & Pre-flight RPC balance/cap checks
  intent = deps.db.updateTxIntentState(intent.id, "RISK_ASSESSMENT_PENDING");
  const intelTarget =
    intent.actionType === "SWAP" &&
    intent.destinationAsset?.code === "XLM" &&
    !intent.destinationAsset?.issuer
      ? intent.sourceAsset.issuer ?? null
      : getTargetAddressForRegistry(intent);
  let intel: StellarIntelSnapshot | null = null;
  if (intelTarget) {
    try {
      const intelFn = deps.fetchIntelFn ?? fetchStellarIntel;
      intel = await intelFn(
        intelTarget,
        network,
        intent.actionType === "SWAP" && intent.destinationAsset?.issuer
          ? destinationAsset?.code
          : undefined,
      );
    } catch {
      intel = null;
    }
  }

  const policy = deps.db.getPolicyConfig(effectiveSmartAccountId);
  const sinceIso = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  let dailySpentStroops = BigInt(
    deps.db.getDailyExecutedStroops(sinceIso, effectiveSmartAccountId),
  );
  let activeDailyCapStroops = BigInt(policy.dailyCapStroops);
  let availableBalanceStroops: bigint | null = null;
  let hasBalanceCheckFailed = false;
  let onChainSpentStroops: string | undefined;

  if (effectiveMode === "testnet" && effectiveDeps.testnetConfig) {
    const slFn = effectiveDeps.getSpendingLimitStateFn ?? getSpendingLimitState;
    const balFn = effectiveDeps.getTokenBalanceFn ?? getTokenBalance;
    const liveSmartAccountId =
      effectiveSmartAccountId ?? effectiveDeps.testnetConfig.smartAccountId;

    let slState: Awaited<ReturnType<typeof getSpendingLimitState>>;
    try {
      slState = await slFn(
        liveSmartAccountId,
        effectiveDeps.testnetConfig.contextRuleId,
        { rpcUrl: effectiveDeps.testnetConfig.rpcUrl },
      );
    } catch {
      const failedAt = new Date().toISOString();
      const errMsg =
        "Live Soroban spending-limit state is temporarily unavailable; execution deferred for safety.";
      deps.db.updateTxIntentState(intent.id, "TX_CANCELLED", failedAt);
      deps.db.saveExecutionReceipt({
        id: `exec_${randomUUID().slice(0, 12)}`,
        intentId: intent.id,
        status: "CANCELLED",
        transactionHash: null,
        ledgerSequence: null,
        feeChargedStroops: null,
        executedAmountStroops: "0",
        errorMessage: errMsg,
        settlementStage: "FAILED_BEFORE_FUNDS_MOVED",
        createdAt: failedAt,
      });
      throw new Error(errMsg);
    }

    const onChainLimit = BigInt(slState.spendingLimitStroops);
    const onChainSpent = BigInt(slState.cachedTotalSpentStroops);
    onChainSpentStroops = slState.cachedTotalSpentStroops;
    if (onChainLimit > 0n && onChainLimit < activeDailyCapStroops) {
      activeDailyCapStroops = onChainLimit;
    }
    if (onChainSpent > dailySpentStroops) {
      dailySpentStroops = onChainSpent;
    }

    try {
      availableBalanceStroops = await balFn(
        intent.sourceAsset.sacContractId ??
          effectiveDeps.testnetConfig.assetContractId,
        liveSmartAccountId,
        { rpcUrl: effectiveDeps.testnetConfig.rpcUrl },
      );
    } catch {
      hasBalanceCheckFailed = true;
    }
  }

  const risk = evaluateTransactionRisk({
    intent,
    quote,
    intel,
    hasBalanceCheckFailed,
  });

  // Live Horizon trustline & account-existence check for classic G-address SENDs
  if (
    effectiveMode === "testnet" &&
    !deps.fetchIntelFn &&
    intent.actionType === "SEND" &&
    intent.destinationAddress &&
    /^G[A-Z2-7]{55}$/.test(intent.destinationAddress) &&
    intent.sourceAsset.code !== "XLM" &&
    intent.sourceAsset.issuer
  ) {
    try {
      const horizonBase =
        network === "mainnet"
          ? "https://horizon.stellar.org"
          : "https://horizon-testnet.stellar.org";
      const acctRes = await fetch(
        `${horizonBase}/accounts/${encodeURIComponent(intent.destinationAddress)}`,
        { signal: AbortSignal.timeout(4000) },
      );
      if (acctRes.status === 404) {
        risk.flags.push({
          code: "UNFUNDED_DESTINATION",
          severity: "CRITICAL",
          category: "account",
          message: `Destination ${intent.destinationAddress.slice(0, 8)}… is not funded on Stellar ${network}.`,
        });
        risk.severity = "CRITICAL";
        (risk as { hardRedFlag?: boolean }).hardRedFlag = true;
      } else if (acctRes.ok) {
        const acctJson = (await acctRes.json()) as {
          balances?: Array<{
            asset_type?: string;
            asset_code?: string;
            asset_issuer?: string;
          }>;
        };
        const hasTrustline = (acctJson.balances ?? []).some(
          (b) =>
            b.asset_code === intent.sourceAsset.code &&
            b.asset_issuer === intent.sourceAsset.issuer,
        );
        if (!hasTrustline) {
          risk.flags.push({
            code: "MISSING_TRUSTLINE",
            severity: "CRITICAL",
            category: "account",
            message: `Destination lacks a ${intent.sourceAsset.code} trustline and cannot receive ${intent.sourceAsset.code}.`,
          });
          risk.severity = "CRITICAL";
          (risk as { hardRedFlag?: boolean }).hardRedFlag = true;
        }
      }
    } catch {
      // Non-fatal if Horizon times out transiently
    }
  }

  deps.db.saveRiskReport(risk);

  // 4. Policy Evaluation
  intent = deps.db.updateTxIntentState(intent.id, "POLICY_EVALUATION_PENDING");

  const agentPermissionExpired = Boolean(
    req.agentPermissionExpired ??
      deps.agentPermissionExpired ??
      (process.env.AGENT_PERMISSION_EXPIRES_AT &&
        Date.parse(process.env.AGENT_PERMISSION_EXPIRES_AT) <= Date.now()),
  );

  const registryEntry = intelTarget
    ? deps.db.getAddressRegistryEntry(intelTarget, effectiveSmartAccountId)
    : null;

  const verdict = evaluateTransactionPolicy({
    intent,
    quote,
    risk,
    policy,
    dailySpentStroops,
    activeDailyCapStroops,
    targetRegistryStatus: registryEntry?.status ?? null,
    availableBalanceStroops,
    agentPermissionExpired,
  });
  deps.db.savePolicyVerdict(verdict);

  // 5. Branch on PolicyVerdict.decision
  if (verdict.decision === "REJECT") {
    const rejectedAt = new Date().toISOString();
    intent = deps.db.updateTxIntentState(intent.id, "REJECTED", rejectedAt);

    const hasHardRisk =
      risk.severity === "CRITICAL" ||
      Boolean((risk as { hardRedFlag?: boolean }).hardRedFlag) ||
      registryEntry?.status === "BLOCKLIST";

    if (intelTarget && hasHardRisk) {
      deps.db.upsertAddressRegistryEntry(
        {
          address: intelTarget,
          label:
            registryEntry?.label ||
            intent.destinationAsset?.code ||
            intelTarget.slice(0, 12),
          status: "BLOCKLIST",
          lastSessionId: intent.id,
          lastOutcome: "REJECT",
          notes: verdict.reason,
          updatedAt: rejectedAt,
        },
        effectiveSmartAccountId,
      );
    }

    const receipt = deps.db.saveExecutionReceipt({
      id: `exec_${randomUUID().slice(0, 12)}`,
      intentId: intent.id,
      status: "CANCELLED",
      transactionHash: null,
      ledgerSequence: null,
      feeChargedStroops: null,
      executedAmountStroops: "0",
      errorMessage: `BLOCKED: ${verdict.reason}`,
      createdAt: rejectedAt,
    });

    return { intent, quote, risk, verdict, approval: null, receipt };
  }

  if (verdict.decision === "REQUIRE_HUMAN_APPROVAL") {
    const pausedAt = new Date().toISOString();
    intent = deps.db.updateTxIntentState(
      intent.id,
      "AWAITING_HUMAN_APPROVAL",
      pausedAt,
    );

    const approvalExpiryUnix = Math.floor(Date.now() / 1000) + 300;
    const expiresAt = new Date(approvalExpiryUnix * 1000).toISOString();
    const approvalDigest = getIntentApprovalDigest(
      intent,
      quote,
      expiresAt,
      effectiveDeps,
      effectiveSmartAccountId,
    );

    const approval = deps.db.createApprovalRequest({
      id: `apr_${randomUUID().slice(0, 12)}`,
      intentId: intent.id,
      status: "PENDING",
      requestedReason: verdict.reason,
      reviewer: null,
      decisionNotes: null,
      approvalDigest,
      expiresAt,
      resolvedAt: null,
      createdAt: pausedAt,
    });

    return { intent, quote, risk, verdict, approval, receipt: null };
  }

  // APPROVED
  intent = deps.db.updateTxIntentState(intent.id, "APPROVED");
  const autoExecute = req.autoExecute !== false;
  if (!autoExecute) {
    return { intent, quote, risk, verdict, approval: null, receipt: null };
  }

  const reservation = deps.db.reserveDailySpendAtomic({
    intentId: intent.id,
    amountStroops: intent.amountStroops,
    dailyCapStroops: activeDailyCapStroops.toString(),
    sinceIso,
    smartAccountId: effectiveSmartAccountId,
    onChainSpentStroops,
  });
  if (!reservation.ok) {
    const rejectedAt = new Date().toISOString();
    intent = deps.db.updateTxIntentState(intent.id, "REJECTED", rejectedAt);
    const receipt = deps.db.saveExecutionReceipt({
      id: `exec_${randomUUID().slice(0, 12)}`,
      intentId: intent.id,
      status: "CANCELLED",
      transactionHash: null,
      ledgerSequence: null,
      feeChargedStroops: null,
      executedAmountStroops: "0",
      errorMessage: `BLOCKED: ${reservation.reason}`,
      createdAt: rejectedAt,
    });
    return { intent, quote, risk, verdict, approval: null, receipt };
  }

  const execRes = await executeTransactionIntent(
    intent,
    quote,
    {
      ...effectiveDeps,
      mode: effectiveMode,
    },
    reservation.executionId,
  );

  if (
    execRes.receipt.status === "CONFIRMED" &&
    intelTarget &&
    registryEntry?.status !== "BLOCKLIST"
  ) {
    deps.db.upsertAddressRegistryEntry(
      {
        address: intelTarget,
        label:
          registryEntry?.label ||
          intent.destinationAsset?.code ||
          intelTarget.slice(0, 12),
        status: "ALLOWLIST",
        lastSessionId: intent.id,
        lastOutcome: "APPROVE",
        notes: `Auto-approved and executed (${execRes.receipt.transactionHash ?? "confirmed"}).`,
        updatedAt: new Date().toISOString(),
      },
      effectiveSmartAccountId,
    );
  }

  return {
    intent: execRes.intent,
    quote,
    risk,
    verdict,
    approval: null,
    receipt: execRes.receipt,
  };
}

/**
 * Atomically resolve a human approval request and either execute (idempotently)
 * or cancel & blocklist the target.
 */
export async function decideTransactionApproval(
  approvalId: string,
  input: {
    decision: "APPROVE" | "BLOCK";
    notes?: string;
    reviewer?: string;
  },
  deps: TransactionOrchestratorDeps,
): Promise<DecideApprovalOutput> {
  const resolveRes = deps.db.resolveApprovalAtomic({
    approvalId,
    decision: input.decision === "APPROVE" ? "APPROVED" : "DENIED",
    reviewer: input.reviewer?.trim() || "human-operator",
    decisionNotes: input.notes?.trim() || null,
  });

  if (!resolveRes.ok) {
    if (resolveRes.reasonCode === "EXPIRED") {
      return {
        ok: false,
        reasonCode: "APPROVAL_EXPIRED",
        reason: resolveRes.reason,
        approval: resolveRes.approval,
      };
    }
    if (resolveRes.reasonCode === "NOT_FOUND") {
      return {
        ok: false,
        reasonCode: "NOT_FOUND",
        reason: resolveRes.reason,
      };
    }
    // Idempotent retry when ALREADY_RESOLVED as APPROVED and caller sends APPROVE
    if (
      resolveRes.reasonCode === "ALREADY_RESOLVED" &&
      resolveRes.approval?.status === "APPROVED" &&
      input.decision === "APPROVE"
    ) {
      const existingIntent = deps.db.getTxIntent(resolveRes.approval.intentId);
      const existingReceipt = deps.db.getExecutionReceiptByIntent(
        resolveRes.approval.intentId,
      );
      if (existingIntent) {
        return {
          ok: true,
          idempotent: true,
          approval: resolveRes.approval,
          intent: existingIntent,
          receipt: existingReceipt,
        };
      }
    }
    return {
      ok: false,
      reasonCode: "ALREADY_RESOLVED",
      reason: resolveRes.reason,
      approval: resolveRes.approval,
    };
  }

  const { approval, intent } = resolveRes;
  const quote = deps.db.getSwapQuoteByIntent(intent.id);
  const targetAddr = getTargetAddressForRegistry(intent);
  const effectiveSmartAccountId = isValidStellarCAddress(intent.sourceAddress)
    ? intent.sourceAddress.trim()
    : deps.testnetConfig?.smartAccountId;
  const effectiveDeps: TransactionOrchestratorDeps =
    effectiveSmartAccountId && deps.testnetConfig
      ? {
          ...deps,
          testnetConfig: {
            ...deps.testnetConfig,
            smartAccountId: effectiveSmartAccountId,
          },
        }
      : deps;

  if (input.decision === "BLOCK") {
    const nowIso = new Date().toISOString();
    const cancelledIntent = deps.db.updateTxIntentState(
      intent.id,
      "TX_CANCELLED",
      nowIso,
    );
    if (targetAddr) {
      const existingReg = deps.db.getAddressRegistryEntry(
        targetAddr,
        effectiveSmartAccountId,
      );
      deps.db.upsertAddressRegistryEntry(
        {
          address: targetAddr,
          label:
            existingReg?.label ||
            intent.destinationAsset?.code ||
            targetAddr.slice(0, 12),
          status: "BLOCKLIST",
          lastSessionId: intent.id,
          lastOutcome: "REJECT",
          notes: input.notes?.trim() || "Blocked by human reviewer.",
          updatedAt: nowIso,
        },
        effectiveSmartAccountId,
      );
    }
    const receipt = deps.db.saveExecutionReceipt({
      id: `exec_${randomUUID().slice(0, 12)}`,
      intentId: intent.id,
      status: "CANCELLED",
      transactionHash: null,
      ledgerSequence: null,
      feeChargedStroops: null,
      executedAmountStroops: "0",
      errorMessage: input.notes?.trim() || "Blocked by human reviewer.",
      createdAt: nowIso,
    });
    return {
      ok: true,
      idempotent: false,
      approval,
      intent: cancelledIntent,
      receipt,
    };
  }

  // SEC-08: Hard REJECT verdicts can NEVER be executed via human approval
  const policyVerdict = deps.db.getPolicyVerdictByIntent(intent.id);
  if (policyVerdict?.decision === "REJECT") {
    const nowIso = new Date().toISOString();
    const cancelledIntent = deps.db.updateTxIntentState(
      intent.id,
      "TX_CANCELLED",
      nowIso,
    );
    const reason =
      "Hard REJECT policy verdict cannot be overridden or executed via human approval.";
    const receipt = deps.db.saveExecutionReceipt({
      id: `exec_${randomUUID().slice(0, 12)}`,
      intentId: intent.id,
      status: "CANCELLED",
      transactionHash: null,
      ledgerSequence: null,
      feeChargedStroops: null,
      executedAmountStroops: "0",
      errorMessage: `BLOCKED: ${reason}`,
      settlementStage: "FAILED_BEFORE_FUNDS_MOVED",
      createdAt: nowIso,
    });
    return {
      ok: false,
      reasonCode: "HARD_REJECT_VERDICT",
      reason,
      approval,
      intent: cancelledIntent,
      receipt,
    };
  }

  // SEC-08: Pre-execution blocklist re-check (even if approval was created earlier)
  if (targetAddr) {
    const currentRegistryEntry = deps.db.getAddressRegistryEntry(
      targetAddr,
      effectiveSmartAccountId,
    );
    if (currentRegistryEntry?.status === "BLOCKLIST") {
      const nowIso = new Date().toISOString();
      const cancelledIntent = deps.db.updateTxIntentState(
        intent.id,
        "TX_CANCELLED",
        nowIso,
      );
      const reason =
        "Target address is on the BLOCKLIST and cannot be executed.";
      const receipt = deps.db.saveExecutionReceipt({
        id: `exec_${randomUUID().slice(0, 12)}`,
        intentId: intent.id,
        status: "CANCELLED",
        transactionHash: null,
        ledgerSequence: null,
        feeChargedStroops: null,
        executedAmountStroops: "0",
        errorMessage: `BLOCKED [BLOCKLISTED_TARGET]: ${reason}`,
        settlementStage: "FAILED_BEFORE_FUNDS_MOVED",
        createdAt: nowIso,
      });
      return {
        ok: false,
        reasonCode: "BLOCKLISTED_TARGET",
        reason,
        approval,
        intent: cancelledIntent,
        receipt,
      };
    }
  }

  // Re-check approval digest & quote freshness before execution
  const expectedDigest = getIntentApprovalDigest(
    intent,
    quote,
    approval.expiresAt,
    effectiveDeps,
    effectiveSmartAccountId,
  );
  if (!approval.approvalDigest || expectedDigest !== approval.approvalDigest) {
    const nowIso = new Date().toISOString();
    const failedIntent = deps.db.updateTxIntentState(
      intent.id,
      "TX_FAILED",
      nowIso,
    );
    const receipt = deps.db.saveExecutionReceipt({
      id: `exec_${randomUUID().slice(0, 12)}`,
      intentId: intent.id,
      status: "FAILED",
      transactionHash: null,
      ledgerSequence: null,
      feeChargedStroops: null,
      executedAmountStroops: "0",
      errorMessage:
        "Approval digest mismatch: transaction parameters or expiry changed.",
      createdAt: nowIso,
    });
    return {
      ok: false,
      reasonCode: "DIGEST_MISMATCH",
      reason:
        "Approval digest mismatch: transaction parameters or expiry changed.",
      approval,
      intent: failedIntent,
      receipt,
    };
  }

  if (quote && Date.parse(quote.expiresAt) <= Date.now()) {
    const nowIso = new Date().toISOString();
    const expiredIntent = deps.db.updateTxIntentState(
      intent.id,
      "APPROVAL_EXPIRED",
      nowIso,
    );
    const receipt = deps.db.saveExecutionReceipt({
      id: `exec_${randomUUID().slice(0, 12)}`,
      intentId: intent.id,
      status: "FAILED",
      transactionHash: null,
      ledgerSequence: null,
      feeChargedStroops: null,
      executedAmountStroops: "0",
      errorMessage: "Swap quote expired before human approval execution.",
      createdAt: nowIso,
    });
    return {
      ok: false,
      reasonCode: "APPROVAL_EXPIRED",
      reason: "Swap quote expired before human approval execution.",
      approval,
      intent: expiredIntent,
      receipt,
    };
  }

  if (intent.actionType === "SWAP" && quote && intent.destinationAsset) {
    const quoteFn = deps.getSwapQuoteFn ?? getSwapQuote;
    try {
      const liveQuote = await quoteFn({
        sellAsset: {
          code: intent.sourceAsset.code,
          issuer: intent.sourceAsset.issuer ?? undefined,
        },
        buyAsset: {
          code: intent.destinationAsset.code,
          issuer: intent.destinationAsset.issuer ?? undefined,
        },
        sellAmountStroops: BigInt(intent.amountStroops),
        network: intent.network,
        maxSlippageBps: intent.maxSlippageBps ?? quote.slippageBps ?? 100,
      });
      if (liveQuote.expectedBuyStroops < BigInt(quote.minDestAmountStroops)) {
        const nowIso = new Date().toISOString();
        const expiredIntent = deps.db.updateTxIntentState(
          intent.id,
          "APPROVAL_EXPIRED",
          nowIso,
        );
        const receipt = deps.db.saveExecutionReceipt({
          id: `exec_${randomUUID().slice(0, 12)}`,
          intentId: intent.id,
          status: "FAILED",
          transactionHash: null,
          ledgerSequence: null,
          feeChargedStroops: null,
          executedAmountStroops: "0",
          errorMessage: `Swap quote drifted below minimum accepted output (${liveQuote.expectedBuyStroops.toString()} < ${quote.minDestAmountStroops} stroops).`,
          createdAt: nowIso,
        });
        return {
          ok: false,
          reasonCode: "APPROVAL_EXPIRED",
          reason: `Swap quote drifted below minimum accepted output (${liveQuote.expectedBuyStroops.toString()} < ${quote.minDestAmountStroops} stroops).`,
          approval,
          intent: expiredIntent,
          receipt,
        };
      }
    } catch (err) {
      const nowIso = new Date().toISOString();
      const msg = err instanceof Error ? err.message : String(err);
      const expiredIntent = deps.db.updateTxIntentState(
        intent.id,
        "APPROVAL_EXPIRED",
        nowIso,
      );
      const receipt = deps.db.saveExecutionReceipt({
        id: `exec_${randomUUID().slice(0, 12)}`,
        intentId: intent.id,
        status: "FAILED",
        transactionHash: null,
        ledgerSequence: null,
        feeChargedStroops: null,
        executedAmountStroops: "0",
        errorMessage: `Failed to re-verify live swap quote before execution: ${msg}`,
        createdAt: nowIso,
      });
      return {
        ok: false,
        reasonCode: "APPROVAL_EXPIRED",
        reason: `Failed to re-verify live swap quote before execution: ${msg}`,
        approval,
        intent: expiredIntent,
        receipt,
      };
    }
  }

  // Re-check daily cap and atomically reserve spend before executing
  const policy = deps.db.getPolicyConfig(effectiveSmartAccountId);
  const sinceIso = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  let activeDailyCapStroops = BigInt(policy.dailyCapStroops);
  let onChainSpentStroops: string | undefined;
  const effectiveMode: SessionMode =
    intent.mode ?? deps.mode ?? (effectiveDeps.testnetConfig ? "testnet" : "simulated");

  if (effectiveMode === "testnet" && effectiveDeps.testnetConfig) {
    try {
      const slFn =
        effectiveDeps.getSpendingLimitStateFn ?? getSpendingLimitState;
      const slState = await slFn(
        effectiveSmartAccountId ?? effectiveDeps.testnetConfig.smartAccountId,
        effectiveDeps.testnetConfig.contextRuleId,
        { rpcUrl: effectiveDeps.testnetConfig.rpcUrl },
      );
      const onChainLimit = BigInt(slState.spendingLimitStroops);
      if (onChainLimit > 0n && onChainLimit < activeDailyCapStroops) {
        activeDailyCapStroops = onChainLimit;
      }
      onChainSpentStroops = slState.cachedTotalSpentStroops;
    } catch {
      const nowIso = new Date().toISOString();
      const errMsg =
        "Live Soroban spending-limit state is temporarily unavailable; execution deferred for safety.";
      const failedIntent = deps.db.updateTxIntentState(
        intent.id,
        "TX_FAILED",
        nowIso,
      );
      const receipt = deps.db.saveExecutionReceipt({
        id: `exec_${randomUUID().slice(0, 12)}`,
        intentId: intent.id,
        status: "FAILED",
        transactionHash: null,
        ledgerSequence: null,
        feeChargedStroops: null,
        executedAmountStroops: "0",
        errorMessage: errMsg,
        settlementStage: "FAILED_BEFORE_FUNDS_MOVED",
        createdAt: nowIso,
      });
      return {
        ok: false,
        reasonCode: "EXECUTION_FAILED",
        reason: errMsg,
        approval,
        intent: failedIntent,
        receipt,
      };
    }
  }

  const reservation = deps.db.reserveDailySpendAtomic({
    intentId: intent.id,
    amountStroops: intent.amountStroops,
    dailyCapStroops: activeDailyCapStroops.toString(),
    sinceIso,
    smartAccountId: effectiveSmartAccountId,
    onChainSpentStroops,
  });
  if (!reservation.ok) {
    const nowIso = new Date().toISOString();
    const failedIntent = deps.db.updateTxIntentState(
      intent.id,
      "TX_FAILED",
      nowIso,
    );
    const receipt = deps.db.saveExecutionReceipt({
      id: `exec_${randomUUID().slice(0, 12)}`,
      intentId: intent.id,
      status: "FAILED",
      transactionHash: null,
      ledgerSequence: null,
      feeChargedStroops: null,
      executedAmountStroops: "0",
      errorMessage: reservation.reason,
      settlementStage: "FAILED_BEFORE_FUNDS_MOVED",
      createdAt: nowIso,
    });
    return {
      ok: false,
      reasonCode: "EXECUTION_FAILED",
      reason: reservation.reason,
      approval,
      intent: failedIntent,
      receipt,
    };
  }

  const execRes = await executeTransactionIntent(
    intent,
    quote,
    { ...effectiveDeps, mode: effectiveMode },
    reservation.executionId,
  );
  if (execRes.receipt.status !== "CONFIRMED") {
    return {
      ok: false,
      reasonCode: "EXECUTION_FAILED",
      reason: execRes.receipt.errorMessage ?? "Transaction execution failed.",
      approval,
      intent: execRes.intent,
      receipt: execRes.receipt,
    };
  }

  if (execRes.receipt.status === "CONFIRMED" && targetAddr) {
    const existingReg = deps.db.getAddressRegistryEntry(
      targetAddr,
      effectiveSmartAccountId,
    );
    deps.db.upsertAddressRegistryEntry(
      {
        address: targetAddr,
        label:
          existingReg?.label ||
          intent.destinationAsset?.code ||
          targetAddr.slice(0, 12),
        status: "ALLOWLIST",
        lastSessionId: intent.id,
        lastOutcome: "APPROVE",
        notes:
          input.notes?.trim() ||
          `Human approved and executed (${execRes.receipt.transactionHash ?? "confirmed"}).`,
        updatedAt: new Date().toISOString(),
      },
      effectiveSmartAccountId,
    );
  }

  return {
    ok: true,
    idempotent: false,
    approval,
    intent: execRes.intent,
    receipt: execRes.receipt,
  };
}
