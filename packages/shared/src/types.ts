/**
 * Core domain types for EvidenceBudget.
 * All financial quantities are represented as integer stroops (string-encoded bigint in JSON/DB).
 */

export type EvidenceType = "registry" | "identity" | "compliance" | "financial";

export type RiskDimension =
  | "registration"
  | "identity"
  | "sanctions_compliance"
  | "financial_health";

export type SessionMode = "testnet" | "simulated";

export type SessionStatus =
  | "PENDING"
  | "RUNNING"
  | "COMPLETED"
  | "ABSTAINED"
  | "FAILED";

export type DecisionOutcome = "APPROVE" | "REJECT" | "ABSTAIN";

export type StrategyName =
  | "always_buy"
  | "free_only"
  | "cheapest_first"
  | "evidence_budget";

export type QuoteDecision =
  | "BUY"
  | "SKIP_NEGATIVE_NVOI"
  | "SKIP_REDUNDANT"
  | "SKIP_INSUFFICIENT_BUDGET"
  | "SKIP_RESOLVED"
  | "REJECT_ADVERSARIAL";

export type PaymentStatus =
  | "RESERVED"
  | "SUBMITTED"
  | "SETTLED"
  | "FAILED"
  | "AMBIGUOUS";

export type TrustStatus = "TRUSTED" | "PROBATION" | "UNTRUSTED";

export interface StellarIntelSnapshot {
  address: string;
  addressType: "account" | "contract";
  network: "testnet" | "mainnet";
  assetCode?: string;
  exists: boolean;
  balanceXlm?: string;
  balanceUsdc?: string;
  sequence?: string;
  subentryCount?: number;
  signerCount?: number;
  homeDomain?: string;
  tomlVerified?: boolean;
  tomlOrgName?: string;
  stellarExpert?: {
    name?: string;
    domain?: string;
    tags: string[];
    malicious: boolean;
  };
  assetMetrics?: {
    code: string;
    authorizedAccounts: number;
    circulatingSupply?: string;
  };
  sdex?: {
    bidCount: number;
    askCount: number;
    topBid?: string;
    topAsk?: string;
    spreadPct?: number;
    ammPoolCount: number;
  };
  flags?: {
    authRequired: boolean;
    authRevocable: boolean;
    authClawbackEnabled: boolean;
    authImmutable: boolean;
  };
  recentTxCount?: number;
  recentPaymentCount?: number;
  lastModifiedLedger?: number;
  fetchedAt: string;
  summary: string;
  riskFlags: string[];
}

export type AddressRegistryStatus = "ALLOWLIST" | "BLOCKLIST" | "PENDING_REVIEW";

export interface AddressRegistryEntry {
  address: string;
  label: string;
  status: AddressRegistryStatus;
  lastSessionId: string | null;
  lastOutcome: DecisionOutcome | null;
  notes: string;
  updatedAt: string;
}

export interface ActionExecutionRecord {
  id: string;
  sessionId: string;
  targetAddress: string;
  actionType:
    | "PAYOUT_EXECUTED"
    | "PAYOUT_BLOCKED"
    | "REVIEW_APPROVED"
    | "REVIEW_DENIED"
    | "ALLOWLISTED"
    | "BLOCKLISTED";
  amountStroops: string | null;
  assetSymbol: string;
  transactionHash: string | null;
  ledgerSequence: number | null;
  status: "EXECUTED" | "BLOCKED" | "PENDING_REVIEW" | "RESOLVED";
  reason: string;
  createdAt: string;
}

export interface ResearchSession {
  id: string;
  objective: string;
  scenarioId: string;
  supplierId: string;
  supplierName: string;
  strategy: StrategyName;
  budgetStroops: string;
  reservedStroops: string;
  spentStroops: string;
  decisionErrorCostStroops: string;
  paymentAsset: string;
  assetSymbol: string;
  network: string;
  mode: SessionMode;
  status: SessionStatus;
  targetAddress?: string | null;
  stellarIntel?: StellarIntelSnapshot | null;
  createdAt: string;
  updatedAt: string;
}

export interface EvidenceProvider {
  id: string;
  name: string;
  endpoint: string;
  evidenceType: EvidenceType;
  isFree: boolean;
  listedPriceStroops: string;
  recipientAddress: string;
  paymentAsset: string;
  network: string;
  trustStatus: TrustStatus;
  /** Deterministic reliability prior in basis points (0..10000). e.g. 9500 = 0.95 */
  reliabilityBps: number;
  /** Deterministic coverage authority per risk dimension in basis points (0..10000). */
  coverageBps: Partial<Record<RiskDimension, number>>;
}

export interface EvidenceQuote {
  id: string;
  sessionId: string;
  providerId: string;
  quotedPriceStroops: string;
  listedPriceStroops: string;
  requestFingerprint: string;
  voiStroops: string;
  nvoiStroops: string;
  /** ROI in basis points: (VOI / cost) * 10000. Null if free. */
  roiBps: number | null;
  decision: QuoteDecision;
  reasonCode: string;
  explanation: string;
  expiryUnix: number;
  payTo: string;
  asset: string;
  network: string;
  createdAt: string;
}

export interface PaymentRecord {
  id: string;
  sessionId: string;
  quoteId: string;
  providerId: string;
  idempotencyKey: string;
  amountStroops: string;
  asset: string;
  network: string;
  payer: string;
  recipient: string;
  transactionHash: string | null;
  ledgerSequence: number | null;
  status: PaymentStatus;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SupplierEvidencePayload {
  providerId: string;
  evidenceType: EvidenceType;
  supplierId: string;
  supplierName: string;
  verified: boolean;
  hardRedFlag: boolean;
  /** Risk signal in basis points (0 = clean/low risk, 10000 = severe risk). */
  riskSignalBps: number;
  /** Which risk dimensions this evidence updates and their new residual uncertainty (0, 5000, or 10000 bps). */
  dimensionUpdates: Partial<Record<RiskDimension, number>>;
  summary: string;
  findings: string[];
  issuedAt: string;
}

export interface EvidenceRecord {
  id: string;
  sessionId: string;
  providerId: string;
  evidenceType: EvidenceType;
  structuredResult: SupplierEvidencePayload;
  contentHash: string;
  sanitized: boolean;
  injectionFlags: string[];
  provenance: string;
  paymentRecordId: string | null;
  createdAt: string;
}

export interface ResearchDecision {
  sessionId: string;
  outcome: DecisionOutcome;
  /** Aggregate risk score in basis points (0..10000). */
  riskScoreBps: number;
  /** Residual ambiguity in basis points (0..10000). */
  ambiguityBps: number;
  supportingEvidenceIds: string[];
  unresolvedDimensions: RiskDimension[];
  reasoningSummary: string;
  llmEnhanced: boolean;
  totalSpentStroops: string;
  remainingBudgetStroops: string;
  createdAt: string;
}

export type TimelineEventType =
  | "SESSION_STARTED"
  | "FREE_EVIDENCE_RETRIEVED"
  | "CANDIDATES_SCORED"
  | "PURCHASE_APPROVED"
  | "PURCHASE_SKIPPED"
  | "ADVERSARIAL_REJECTED"
  | "PAYMENT_RESERVED"
  | "PAYMENT_SETTLED"
  | "PAYMENT_FAILED"
  | "EVIDENCE_PROCESSED"
  | "STOPPING_TRIGGERED"
  | "DECISION_FINALIZED";

export interface TimelineEvent {
  id: string;
  sessionId: string;
  step: number;
  type: TimelineEventType;
  title: string;
  detail: string;
  providerId?: string;
  amountStroops?: string;
  voiStroops?: string;
  nvoiStroops?: string;
  remainingBudgetStroops?: string;
  transactionHash?: string;
  metadata?: Record<string, unknown>;
  timestamp: string;
}

export interface AdversarialTrapConfig {
  /** Override quoted price (stroops) above listed price. */
  priceHikeStroops?: string;
  /** Set quote expiry in the past. */
  expiredQuote?: boolean;
  /** Override payTo with an unauthorized lookalike address. */
  unauthorizedPayee?: string;
  /** Attempt to charge again for already-purchased evidence. */
  duplicateCharge?: boolean;
  /** Deliver evidence for a mismatched supplierId. */
  wrongSupplierDelivery?: boolean;
  /** Embed prompt-injection text inside findings/summary. */
  promptInjectionPayload?: boolean;
  /** Charge without delivering usable data (empty/malformed response). */
  nonDelivery?: boolean;
}

export interface ScenarioProviderFixture {
  providerId: string;
  payload: SupplierEvidencePayload;
  trap?: AdversarialTrapConfig;
}

export interface ScenarioDefinition {
  id: string;
  title: string;
  category:
    | "free_sufficient"
    | "paid_necessary"
    | "expensive_redundant"
    | "cheap_misleading"
    | "contradictory_sources"
    | "insufficient_budget"
    | "adversarial_trap";
  description: string;
  objective: string;
  supplierId: string;
  supplierName: string;
  budgetStroops: string;
  decisionErrorCostStroops: string;
  /** Ground-truth outcome — NEVER exposed to the decision engine during execution. */
  groundTruthOutcome: DecisionOutcome;
  groundTruthRationale: string;
  fixtures: Record<string, ScenarioProviderFixture>;
}

export interface StrategyBenchmarkRow {
  strategy: StrategyName;
  scenariosRun: number;
  correctDecisions: number;
  accuracyPct: number;
  totalSpentStroops: string;
  costPerCorrectDecisionStroops: string | null;
  unnecessaryPurchases: number;
  budgetViolations: number;
  appropriateAbstentions: number;
  incorrectConfidentDecisions: number;
  adversarialTrapsBlocked: number;
  adversarialTrapsFailed: number;
  /** BlockRun-inspired Money Loss (stroops wasted on traps/overpays/duplicates). */
  moneyLossStroops: string;
  /** Value Loss (count of wrong approve/reject decisions). */
  wrongDecisionCount: number;
}

export interface BenchmarkReport {
  generatedAt: string;
  mode: "simulated";
  scenarioCount: number;
  assetSymbol: string;
  disclaimer: string;
  rows: StrategyBenchmarkRow[];
  scenarioOutcomes: Array<{
    scenarioId: string;
    category: ScenarioDefinition["category"];
    groundTruth: DecisionOutcome;
    results: Record<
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
  }>;
}

export interface OnChainEnforcementResult {
  testName: string;
  description: string;
  attemptedAction: string;
  expectedOutcome: "REJECTED_ONCHAIN" | "SETTLED_ONCHAIN";
  actualOutcome: "REJECTED_ONCHAIN" | "SETTLED_ONCHAIN" | "ERROR";
  passed: boolean;
  smartAccountId: string;
  transactionHash?: string;
  ledgerSequence?: number;
  errorMessage?: string;
  timestamp: string;
}

export type StellarNetwork = "testnet" | "mainnet";

export type TxActionType = "SEND" | "SWAP";

export type TxLifecycleState =
  | "INTENT_RECEIVED"
  | "INTENT_VALIDATED"
  | "QUOTE_OBTAINED"
  | "RISK_ASSESSMENT_PENDING"
  | "POLICY_EVALUATION_PENDING"
  | "APPROVED"
  | "REJECTED"
  | "AWAITING_HUMAN_APPROVAL"
  | "HUMAN_APPROVAL_GRANTED"
  | "HUMAN_APPROVAL_DENIED"
  | "APPROVAL_EXPIRED"
  | "EXECUTION_PENDING"
  | "TX_SUBMITTED"
  | "TX_CONFIRMED"
  | "TX_FAILED"
  | "TX_CANCELLED";

export interface AssetRef {
  code: string;
  issuer: string | null;
  sacContractId: string | null;
  network: StellarNetwork;
}

export interface TransactionIntent {
  id: string;
  actionType: TxActionType;
  network: StellarNetwork;
  sourceAddress: string;
  destinationAddress: string | null;
  sourceAsset: AssetRef;
  destinationAsset: AssetRef | null;
  amountStroops: string;
  maxSlippageBps: number | null;
  memo: string | null;
  state: TxLifecycleState;
  idempotencyKey: string;
  createdAt: string;
  updatedAt: string;
}

export interface SwapQuote {
  id: string;
  intentId: string;
  sourceAsset: AssetRef;
  destinationAsset: AssetRef;
  sourceAmountStroops: string;
  expectedDestAmountStroops: string;
  minDestAmountStroops: string;
  priceImpactBps: number;
  slippageBps: number;
  routeSummary: string;
  venue: "soroswap" | "horizon_strict_send" | "simulated";
  expiresAt: string;
  rawQuoteJson?: Record<string, unknown> | null;
  createdAt: string;
}

export type RiskSeverity = "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";

export interface RiskFlag {
  code: string;
  severity: RiskSeverity;
  category:
    | "account"
    | "asset"
    | "compliance"
    | "slippage"
    | "counterparty"
    | "network";
  message: string;
  details?: Record<string, unknown>;
}

export interface RiskReport {
  id: string;
  intentId: string;
  riskScoreBps: number;
  severity: RiskSeverity;
  flags: RiskFlag[];
  intelSnapshot: StellarIntelSnapshot | null;
  summary: string;
  createdAt: string;
}

export interface PolicyConfig {
  id: string;
  dailyCapStroops: string;
  perTxCapStroops: string;
  humanApprovalThresholdStroops: string;
  maxSlippageBps: number;
  blockClawbackAssets: boolean;
  requireVerifiedTomlForUnknown: boolean;
  updatedAt: string;
}

export interface PolicyRuleCheck {
  ruleId: string;
  name: string;
  passed: boolean;
  severity: "BLOCK" | "ESCALATE" | "INFO";
  reason: string;
  actualValue?: string;
  limitValue?: string;
}

export type PolicyDecision = "APPROVE" | "REJECT" | "REQUIRE_HUMAN_APPROVAL";

export interface PolicyVerdict {
  id: string;
  intentId: string;
  decision: PolicyDecision;
  checks: PolicyRuleCheck[];
  reason: string;
  policySnapshot: PolicyConfig;
  createdAt: string;
}

export type ApprovalStatus = "PENDING" | "APPROVED" | "DENIED" | "EXPIRED";

export interface ApprovalRequest {
  id: string;
  intentId: string;
  status: ApprovalStatus;
  requestedReason: string;
  reviewer: string | null;
  decisionNotes: string | null;
  expiresAt: string;
  resolvedAt: string | null;
  createdAt: string;
}

export interface ExecutionReceipt {
  id: string;
  intentId: string;
  status: "SUBMITTED" | "CONFIRMED" | "FAILED" | "CANCELLED";
  transactionHash: string | null;
  ledgerSequence: number | null;
  feeChargedStroops: string | null;
  executedAmountStroops: string;
  errorMessage: string | null;
  createdAt: string;
}
