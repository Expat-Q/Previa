import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import {
  DEFAULT_POLICY_CONFIG,
  canonicalizeBase64Url,
  type ActionExecutionRecord,
  type AddressRegistryEntry,
  type AddressRegistryStatus,
  type ApprovalRequest,
  type ApprovalStatus,
  type AssetRef,
  type DecisionOutcome,
  type EvidenceQuote,
  type EvidenceRecord,
  type EvidenceType,
  type ExecutionReceipt,
  type PaymentRecord,
  type PaymentStatus,
  type PolicyConfig,
  type PolicyDecision,
  type PolicyRuleCheck,
  type PolicyVerdict,
  type QuoteDecision,
  type ResearchDecision,
  type ResearchSession,
  type RiskDimension,
  type RiskFlag,
  type RiskReport,
  type RiskSeverity,
  type SessionMode,
  type SessionStatus,
  type StellarIntelSnapshot,
  type StellarNetwork,
  type StrategyName,
  type SupplierEvidencePayload,
  type SwapQuote,
  type TimelineEvent,
  type TimelineEventType,
  type TransactionIntent,
  type TxActionType,
  type TxLifecycleState,
} from "@evidencebudget/shared";

export interface ReserveBudgetParams {
  sessionId: string;
  quoteId: string;
  providerId: string;
  supplierId: string;
  idempotencyKey: string;
  amountStroops: string;
  asset: string;
  network: string;
  payer: string;
  recipient: string;
  nowIso?: string;
}

export type ReserveBudgetFailureCode =
  | "SESSION_NOT_FOUND"
  | "DUPLICATE_IDEMPOTENCY_KEY"
  | "DUPLICATE_PAYMENT"
  | "INVALID_AMOUNT"
  | "INSUFFICIENT_BUDGET";

export type ReserveBudgetResult =
  | {
      ok: true;
      payment: PaymentRecord;
    }
  | {
      ok: false;
      reasonCode: ReserveBudgetFailureCode;
      reason: string;
      existingPayment?: PaymentRecord;
    };

export interface ReleaseReservationResult {
  released: boolean;
  reason?: string;
  payment: PaymentRecord;
}

export interface SessionDetailRecord {
  session: ResearchSession;
  quotes: EvidenceQuote[];
  payments: PaymentRecord[];
  evidence: EvidenceRecord[];
  decision: ResearchDecision | null;
  timeline: TimelineEvent[];
}

export class IdempotencyConflictError extends Error {
  public readonly code = "IDEMPOTENCY_CONFLICT" as const;

  constructor(message: string) {
    super(message);
    this.name = "IdempotencyConflictError";
  }
}

export type TransactionIntentWithMode = TransactionIntent & {
  mode?: SessionMode;
  requestHash?: string | null;
};

export type ApprovalRequestWithDigest = ApprovalRequest & {
  approvalDigest?: string | null;
};

export const CURRENT_SCHEMA_VERSION = 3;

export type SmartAccountDeployStatus = "PENDING" | "CONFIRMED" | "FAILED";

export type SettlementStage =
  | "AUTHORIZED"
  | "SUBMITTED_UNKNOWN"
  | "FUNDING_PENDING"
  | "FUNDING_CONFIRMED"
  | "SWAP_PENDING"
  | "SWAP_CONFIRMED"
  | "DELIVERY_PENDING"
  | "DELIVERY_CONFIRMED"
  | "REFUND_PENDING"
  | "REFUND_CONFIRMED"
  | "RECOVERY_REQUIRED"
  | "FAILED_BEFORE_FUNDS_MOVED";

export type ExecutionReceiptWithSaga = ExecutionReceipt & {
  settlementStage?: SettlementStage | null;
  fundingTxHash?: string | null;
  swapTxHash?: string | null;
  deliveryTxHash?: string | null;
  refundTxHash?: string | null;
  recoveryNotes?: string | null;
};

export interface DailyExecutedStroopsOptions {
  mode?: SessionMode;
  assetSacContractId?: string | null;
  assetCode?: string | null;
}

export type DeployOperationKind = "deploy" | "attach_rule";

export interface DeployOperationRecord {
  opId: string;
  ownerPublicKey: string;
  smartAccountId: string;
  kind: DeployOperationKind;
  expectedXdrHash: string;
  expiresAtUnix: number;
  usedAt: string | null;
  createdAt: string;
}

export type ConsumeDeployOperationResult =
  | { ok: true; operation: DeployOperationRecord }
  | {
      ok: false;
      reasonCode:
        | "NOT_FOUND"
        | "OWNER_MISMATCH"
        | "ACCOUNT_MISMATCH"
        | "XDR_HASH_MISMATCH"
        | "ALREADY_USED"
        | "EXPIRED";
      reason: string;
    };

export const ALLOWED_TX_INTENT_TRANSITIONS: Readonly<
  Record<TxLifecycleState, readonly TxLifecycleState[]>
> = Object.freeze({
  INTENT_RECEIVED: ["INTENT_VALIDATED", "REJECTED", "TX_CANCELLED"],
  INTENT_VALIDATED: [
    "QUOTE_OBTAINED",
    "RISK_ASSESSMENT_PENDING",
    "REJECTED",
    "TX_CANCELLED",
  ],
  QUOTE_OBTAINED: ["RISK_ASSESSMENT_PENDING", "REJECTED", "TX_CANCELLED"],
  RISK_ASSESSMENT_PENDING: [
    "POLICY_EVALUATION_PENDING",
    "REJECTED",
    "TX_CANCELLED",
  ],
  POLICY_EVALUATION_PENDING: [
    "APPROVED",
    "REJECTED",
    "AWAITING_HUMAN_APPROVAL",
  ],
  APPROVED: ["EXECUTION_PENDING", "REJECTED", "TX_CANCELLED"],
  REJECTED: [],
  AWAITING_HUMAN_APPROVAL: [
    "HUMAN_APPROVAL_GRANTED",
    "HUMAN_APPROVAL_DENIED",
    "APPROVAL_EXPIRED",
    "TX_CANCELLED",
  ],
  HUMAN_APPROVAL_GRANTED: [
    "EXECUTION_PENDING",
    "APPROVAL_EXPIRED",
    "TX_FAILED",
    "TX_CANCELLED",
  ],
  HUMAN_APPROVAL_DENIED: ["TX_CANCELLED"],
  APPROVAL_EXPIRED: [],
  EXECUTION_PENDING: ["TX_SUBMITTED", "TX_CONFIRMED", "TX_FAILED", "TX_CANCELLED"],
  TX_SUBMITTED: ["TX_CONFIRMED", "TX_FAILED"],
  TX_CONFIRMED: [],
  TX_FAILED: [],
  TX_CANCELLED: [],
});

export interface ActivityIntentBundle {
  intent: TransactionIntentWithMode;
  quote: SwapQuote | null;
  riskReport: RiskReport | null;
  policyVerdict: PolicyVerdict | null;
  approval: ApprovalRequestWithDigest | null;
  execution: ExecutionReceiptWithSaga | null;
}

export interface ApprovalWithIntentRecord {
  approval: ApprovalRequestWithDigest;
  intent: TransactionIntentWithMode;
}

export interface UserSmartAccountRecord {
  smartAccountId: string;
  ownerPublicKey: string;
  ruleAttached: boolean;
  authType: "freighter" | "passkey";
  credentialId: string | null;
  passkeyPublicKeyHex: string | null;
  agentPublicKey: string | null;
  deployStatus: SmartAccountDeployStatus;
  authenticatorCounter: number;
  createdAt: string;
}

export interface AuthChallengeRecord {
  nonce: string;
  kind: string;
  subject: string;
  payload: Record<string, unknown>;
  expiresAtUnix: number;
  usedAt: string | null;
  createdAt: string;
}

export type ConsumeAuthChallengeResult =
  | { ok: true; challenge: AuthChallengeRecord }
  | {
      ok: false;
      reasonCode: "NOT_FOUND" | "KIND_MISMATCH" | "ALREADY_USED" | "EXPIRED";
      reason: string;
    };

export interface ReadinessCheckResult {
  ok: boolean;
  path: string;
  writable: boolean;
  schemaVersion: number;
}

export type ResolveApprovalResult =
  | {
      ok: true;
      approval: ApprovalRequestWithDigest;
      intent: TransactionIntentWithMode;
    }
  | {
      ok: false;
      reasonCode: "ALREADY_RESOLVED_NEEDS_RESUME";
      reason: string;
      approval: ApprovalRequestWithDigest;
      intent: TransactionIntentWithMode;
    }
  | {
      ok: false;
      reasonCode: "NOT_FOUND" | "ALREADY_RESOLVED" | "EXPIRED";
      reason: string;
      approval?: ApprovalRequestWithDigest;
    };

interface SessionRow {
  id: string;
  objective: string;
  scenario_id: string;
  supplier_id: string;
  supplier_name: string;
  strategy: string;
  budget_stroops: string;
  reserved_stroops: string;
  spent_stroops: string;
  decision_error_cost_stroops: string;
  payment_asset: string;
  asset_symbol: string;
  network: string;
  mode: string;
  status: string;
  target_address: string | null;
  stellar_intel_json: string | null;
  created_at: string;
  updated_at: string;
}

interface ActionExecutionRow {
  id: string;
  session_id: string;
  target_address: string;
  action_type: string;
  amount_stroops: string | null;
  asset_symbol: string;
  transaction_hash: string | null;
  ledger_sequence: number | null;
  status: string;
  reason: string;
  created_at: string;
}

interface AddressRegistryRow {
  address: string;
  label: string;
  status: string;
  last_session_id: string | null;
  last_outcome: string | null;
  notes: string;
  updated_at: string;
}

interface AccountAddressRegistryRow {
  smart_account_id: string;
  address: string;
  list_type: string;
  reason: string;
  added_by: string;
  created_at: string;
  updated_at: string;
}

interface AuthChallengeRow {
  nonce: string;
  kind: string;
  subject: string;
  payload_json: string;
  expires_at_unix: number;
  used_at: string | null;
  created_at: string;
}

interface DeployOperationRow {
  op_id: string;
  owner_public_key: string;
  smart_account_id: string;
  kind: string;
  expected_xdr_hash: string;
  expires_at_unix: number;
  used_at: string | null;
  created_at: string;
}

interface QuoteRow {
  id: string;
  session_id: string;
  provider_id: string;
  quoted_price_stroops: string;
  listed_price_stroops: string;
  request_fingerprint: string;
  voi_stroops: string;
  nvoi_stroops: string;
  roi_bps: number | null;
  decision: string;
  reason_code: string;
  explanation: string;
  expiry_unix: number;
  pay_to: string;
  asset: string;
  network: string;
  created_at: string;
}

interface PaymentRow {
  id: string;
  session_id: string;
  quote_id: string;
  provider_id: string;
  supplier_id: string;
  idempotency_key: string;
  amount_stroops: string;
  asset: string;
  network: string;
  payer: string;
  recipient: string;
  transaction_hash: string | null;
  ledger_sequence: number | null;
  status: string;
  error_message: string | null;
  created_at: string;
  updated_at: string;
}

interface EvidenceRow {
  id: string;
  session_id: string;
  provider_id: string;
  evidence_type: string;
  structured_result_json: string;
  content_hash: string;
  sanitized: number;
  injection_flags_json: string;
  provenance: string;
  payment_record_id: string | null;
  created_at: string;
}

interface DecisionRow {
  session_id: string;
  outcome: string;
  risk_score_bps: number;
  ambiguity_bps: number;
  supporting_evidence_ids_json: string;
  unresolved_dimensions_json: string;
  reasoning_summary: string;
  llm_enhanced: number;
  total_spent_stroops: string;
  remaining_budget_stroops: string;
  created_at: string;
}

interface TimelineRow {
  id: string;
  session_id: string;
  step: number;
  type: string;
  title: string;
  detail: string;
  provider_id: string | null;
  amount_stroops: string | null;
  voi_stroops: string | null;
  nvoi_stroops: string | null;
  remaining_budget_stroops: string | null;
  transaction_hash: string | null;
  metadata_json: string | null;
  timestamp: string;
}

function mapSessionRow(row: SessionRow): ResearchSession {
  return {
    id: row.id,
    objective: row.objective,
    scenarioId: row.scenario_id,
    supplierId: row.supplier_id,
    supplierName: row.supplier_name,
    strategy: row.strategy as StrategyName,
    budgetStroops: row.budget_stroops,
    reservedStroops: row.reserved_stroops,
    spentStroops: row.spent_stroops,
    decisionErrorCostStroops: row.decision_error_cost_stroops,
    paymentAsset: row.payment_asset,
    assetSymbol: row.asset_symbol,
    network: row.network,
    mode: row.mode as SessionMode,
    status: row.status as SessionStatus,
    ...(row.target_address !== undefined
      ? { targetAddress: row.target_address }
      : {}),
    ...(row.stellar_intel_json
      ? {
          stellarIntel: JSON.parse(
            row.stellar_intel_json,
          ) as StellarIntelSnapshot,
        }
      : { stellarIntel: null }),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapActionExecutionRow(row: ActionExecutionRow): ActionExecutionRecord {
  return {
    id: row.id,
    sessionId: row.session_id,
    targetAddress: row.target_address,
    actionType: row.action_type as ActionExecutionRecord["actionType"],
    amountStroops: row.amount_stroops,
    assetSymbol: row.asset_symbol,
    transactionHash: row.transaction_hash,
    ledgerSequence: row.ledger_sequence,
    status: row.status as ActionExecutionRecord["status"],
    reason: row.reason,
    createdAt: row.created_at,
  };
}

function mapAddressRegistryRow(row: AddressRegistryRow): AddressRegistryEntry {
  return {
    address: row.address,
    label: row.label,
    status: row.status as AddressRegistryStatus,
    lastSessionId: row.last_session_id,
    lastOutcome: row.last_outcome as DecisionOutcome | null,
    notes: row.notes,
    updatedAt: row.updated_at,
  };
}

function mapAccountAddressRegistryRow(
  row: AccountAddressRegistryRow,
): AddressRegistryEntry {
  return {
    address: row.address,
    label: row.added_by,
    status: row.list_type as AddressRegistryStatus,
    lastSessionId: null,
    lastOutcome: null,
    notes: row.reason,
    updatedAt: row.updated_at,
  };
}

function mapAuthChallengeRow(row: AuthChallengeRow): AuthChallengeRecord {
  let payload: Record<string, unknown> = {};
  try {
    payload = JSON.parse(row.payload_json) as Record<string, unknown>;
  } catch {
    payload = {};
  }
  return {
    nonce: row.nonce,
    kind: row.kind,
    subject: row.subject,
    payload,
    expiresAtUnix: Number(row.expires_at_unix),
    usedAt: row.used_at ?? null,
    createdAt: row.created_at,
  };
}

function mapDeployOperationRow(
  row: DeployOperationRow,
): DeployOperationRecord {
  return {
    opId: row.op_id,
    ownerPublicKey: row.owner_public_key,
    smartAccountId: row.smart_account_id,
    kind: row.kind === "attach_rule" ? "attach_rule" : "deploy",
    expectedXdrHash: row.expected_xdr_hash,
    expiresAtUnix: Number(row.expires_at_unix),
    usedAt: row.used_at ?? null,
    createdAt: row.created_at,
  };
}

function mapQuoteRow(row: QuoteRow): EvidenceQuote {
  return {
    id: row.id,
    sessionId: row.session_id,
    providerId: row.provider_id,
    quotedPriceStroops: row.quoted_price_stroops,
    listedPriceStroops: row.listed_price_stroops,
    requestFingerprint: row.request_fingerprint,
    voiStroops: row.voi_stroops,
    nvoiStroops: row.nvoi_stroops,
    roiBps: row.roi_bps,
    decision: row.decision as QuoteDecision,
    reasonCode: row.reason_code,
    explanation: row.explanation,
    expiryUnix: row.expiry_unix,
    payTo: row.pay_to,
    asset: row.asset,
    network: row.network,
    createdAt: row.created_at,
  };
}

function mapPaymentRow(row: PaymentRow): PaymentRecord {
  return {
    id: row.id,
    sessionId: row.session_id,
    quoteId: row.quote_id,
    providerId: row.provider_id,
    idempotencyKey: row.idempotency_key,
    amountStroops: row.amount_stroops,
    asset: row.asset,
    network: row.network,
    payer: row.payer,
    recipient: row.recipient,
    transactionHash: row.transaction_hash,
    ledgerSequence: row.ledger_sequence,
    status: row.status as PaymentStatus,
    errorMessage: row.error_message,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapEvidenceRow(row: EvidenceRow): EvidenceRecord {
  return {
    id: row.id,
    sessionId: row.session_id,
    providerId: row.provider_id,
    evidenceType: row.evidence_type as EvidenceType,
    structuredResult: JSON.parse(
      row.structured_result_json,
    ) as SupplierEvidencePayload,
    contentHash: row.content_hash,
    sanitized: row.sanitized === 1,
    injectionFlags: JSON.parse(row.injection_flags_json) as string[],
    provenance: row.provenance,
    paymentRecordId: row.payment_record_id,
    createdAt: row.created_at,
  };
}

function mapDecisionRow(row: DecisionRow): ResearchDecision {
  return {
    sessionId: row.session_id,
    outcome: row.outcome as DecisionOutcome,
    riskScoreBps: row.risk_score_bps,
    ambiguityBps: row.ambiguity_bps,
    supportingEvidenceIds: JSON.parse(
      row.supporting_evidence_ids_json,
    ) as string[],
    unresolvedDimensions: JSON.parse(
      row.unresolved_dimensions_json,
    ) as RiskDimension[],
    reasoningSummary: row.reasoning_summary,
    llmEnhanced: row.llm_enhanced === 1,
    totalSpentStroops: row.total_spent_stroops,
    remainingBudgetStroops: row.remaining_budget_stroops,
    createdAt: row.created_at,
  };
}

function mapTimelineRow(row: TimelineRow): TimelineEvent {
  return {
    id: row.id,
    sessionId: row.session_id,
    step: row.step,
    type: row.type as TimelineEventType,
    title: row.title,
    detail: row.detail,
    ...(row.provider_id ? { providerId: row.provider_id } : {}),
    ...(row.amount_stroops !== null ? { amountStroops: row.amount_stroops } : {}),
    ...(row.voi_stroops !== null ? { voiStroops: row.voi_stroops } : {}),
    ...(row.nvoi_stroops !== null ? { nvoiStroops: row.nvoi_stroops } : {}),
    ...(row.remaining_budget_stroops !== null
      ? { remainingBudgetStroops: row.remaining_budget_stroops }
      : {}),
    ...(row.transaction_hash ? { transactionHash: row.transaction_hash } : {}),
    ...(row.metadata_json
      ? { metadata: JSON.parse(row.metadata_json) as Record<string, unknown> }
      : {}),
    timestamp: row.timestamp,
  };
}

interface TxIntentRow {
  id: string;
  action_type: string;
  network: string;
  source_address: string;
  destination_address: string | null;
  source_asset_json: string;
  destination_asset_json: string | null;
  amount_stroops: string;
  max_slippage_bps: number | null;
  memo: string | null;
  state: string;
  mode?: string | null;
  idempotency_key: string;
  request_hash?: string | null;
  created_at: string;
  updated_at: string;
}

interface TxQuoteRow {
  id: string;
  intent_id: string;
  source_asset_json: string;
  destination_asset_json: string;
  source_amount_stroops: string;
  expected_dest_amount_stroops: string;
  min_dest_amount_stroops: string;
  price_impact_bps: number;
  slippage_bps: number;
  route_summary: string;
  venue: string;
  expires_at: string;
  raw_quote_json: string | null;
  created_at: string;
}

interface TxRiskReportRow {
  id: string;
  intent_id: string;
  risk_score_bps: number;
  severity: string;
  flags_json: string;
  intel_snapshot_json: string | null;
  summary: string;
  created_at: string;
}

interface TxPolicyVerdictRow {
  id: string;
  intent_id: string;
  decision: string;
  checks_json: string;
  reason: string;
  policy_snapshot_json: string;
  created_at: string;
}

interface TxApprovalRow {
  id: string;
  intent_id: string;
  status: string;
  requested_reason: string;
  reviewer: string | null;
  decision_notes: string | null;
  approval_digest?: string | null;
  expires_at: string;
  resolved_at: string | null;
  created_at: string;
}

interface TxExecutionRow {
  id: string;
  intent_id: string;
  status: string;
  transaction_hash: string | null;
  ledger_sequence: number | null;
  fee_charged_stroops: string | null;
  executed_amount_stroops: string;
  error_message: string | null;
  settlement_stage?: string | null;
  funding_tx_hash?: string | null;
  swap_tx_hash?: string | null;
  delivery_tx_hash?: string | null;
  refund_tx_hash?: string | null;
  recovery_notes?: string | null;
  created_at: string;
}

interface PolicyConfigRow {
  id: string;
  daily_cap_stroops: string;
  per_tx_cap_stroops: string;
  human_approval_threshold_stroops: string;
  max_slippage_bps: number;
  block_clawback_assets: number;
  require_verified_toml_for_unknown: number;
  updated_at: string;
}

interface UserSmartAccountRow {
  smart_account_id: string;
  owner_public_key: string;
  rule_attached: number;
  auth_type: string;
  credential_id: string | null;
  passkey_public_key_hex?: string | null;
  agent_public_key?: string | null;
  deploy_status?: string | null;
  authenticator_counter?: number | null;
  created_at: string;
}

function mapUserSmartAccountRow(
  row: UserSmartAccountRow,
): UserSmartAccountRecord {
  const deployStatus: SmartAccountDeployStatus =
    row.deploy_status === "PENDING" || row.deploy_status === "FAILED"
      ? row.deploy_status
      : "CONFIRMED";
  return {
    smartAccountId: row.smart_account_id,
    ownerPublicKey: row.owner_public_key,
    ruleAttached: row.rule_attached === 1,
    authType: row.auth_type === "passkey" ? "passkey" : "freighter",
    credentialId: row.credential_id ?? null,
    passkeyPublicKeyHex: row.passkey_public_key_hex ?? null,
    agentPublicKey: row.agent_public_key ?? null,
    deployStatus,
    authenticatorCounter: Number(row.authenticator_counter ?? 0),
    createdAt: row.created_at,
  };
}

function mapTxIntentRow(row: TxIntentRow): TransactionIntentWithMode {
  return {
    id: row.id,
    actionType: row.action_type as TxActionType,
    network: row.network as StellarNetwork,
    sourceAddress: row.source_address,
    destinationAddress: row.destination_address,
    sourceAsset: JSON.parse(row.source_asset_json) as AssetRef,
    destinationAsset: row.destination_asset_json
      ? (JSON.parse(row.destination_asset_json) as AssetRef)
      : null,
    amountStroops: row.amount_stroops,
    maxSlippageBps: row.max_slippage_bps,
    memo: row.memo,
    state: row.state as TxLifecycleState,
    mode: (row.mode === "testnet" ? "testnet" : "simulated") as SessionMode,
    idempotencyKey: row.idempotency_key,
    requestHash: row.request_hash ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapTxQuoteRow(row: TxQuoteRow): SwapQuote {
  return {
    id: row.id,
    intentId: row.intent_id,
    sourceAsset: JSON.parse(row.source_asset_json) as AssetRef,
    destinationAsset: JSON.parse(row.destination_asset_json) as AssetRef,
    sourceAmountStroops: row.source_amount_stroops,
    expectedDestAmountStroops: row.expected_dest_amount_stroops,
    minDestAmountStroops: row.min_dest_amount_stroops,
    priceImpactBps: row.price_impact_bps,
    slippageBps: row.slippage_bps,
    routeSummary: row.route_summary,
    venue: row.venue as SwapQuote["venue"],
    expiresAt: row.expires_at,
    rawQuoteJson: row.raw_quote_json
      ? (JSON.parse(row.raw_quote_json) as Record<string, unknown>)
      : null,
    createdAt: row.created_at,
  };
}

function mapTxRiskReportRow(row: TxRiskReportRow): RiskReport {
  return {
    id: row.id,
    intentId: row.intent_id,
    riskScoreBps: row.risk_score_bps,
    severity: row.severity as RiskSeverity,
    flags: JSON.parse(row.flags_json) as RiskFlag[],
    intelSnapshot: row.intel_snapshot_json
      ? (JSON.parse(row.intel_snapshot_json) as StellarIntelSnapshot)
      : null,
    summary: row.summary,
    createdAt: row.created_at,
  };
}

function mapTxPolicyVerdictRow(row: TxPolicyVerdictRow): PolicyVerdict {
  return {
    id: row.id,
    intentId: row.intent_id,
    decision: row.decision as PolicyDecision,
    checks: JSON.parse(row.checks_json) as PolicyRuleCheck[],
    reason: row.reason,
    policySnapshot: JSON.parse(row.policy_snapshot_json) as PolicyConfig,
    createdAt: row.created_at,
  };
}

function mapTxApprovalRow(row: TxApprovalRow): ApprovalRequestWithDigest {
  return {
    id: row.id,
    intentId: row.intent_id,
    status: row.status as ApprovalStatus,
    requestedReason: row.requested_reason,
    reviewer: row.reviewer,
    decisionNotes: row.decision_notes,
    approvalDigest: row.approval_digest ?? null,
    expiresAt: row.expires_at,
    resolvedAt: row.resolved_at,
    createdAt: row.created_at,
  };
}

function mapTxExecutionRow(row: TxExecutionRow): ExecutionReceiptWithSaga {
  return {
    id: row.id,
    intentId: row.intent_id,
    status: row.status as ExecutionReceipt["status"],
    transactionHash: row.transaction_hash,
    ledgerSequence: row.ledger_sequence,
    feeChargedStroops: row.fee_charged_stroops,
    executedAmountStroops: row.executed_amount_stroops,
    errorMessage: row.error_message,
    settlementStage: (row.settlement_stage as SettlementStage | null) ?? null,
    fundingTxHash: row.funding_tx_hash ?? null,
    swapTxHash: row.swap_tx_hash ?? null,
    deliveryTxHash: row.delivery_tx_hash ?? null,
    refundTxHash: row.refund_tx_hash ?? null,
    recoveryNotes: row.recovery_notes ?? null,
    createdAt: row.created_at,
  };
}

function mapPolicyConfigRow(row: PolicyConfigRow): PolicyConfig {
  return {
    id: row.id,
    dailyCapStroops: row.daily_cap_stroops,
    perTxCapStroops: row.per_tx_cap_stroops,
    humanApprovalThresholdStroops: row.human_approval_threshold_stroops,
    maxSlippageBps: row.max_slippage_bps,
    blockClawbackAssets: row.block_clawback_assets === 1,
    requireVerifiedTomlForUnknown:
      row.require_verified_toml_for_unknown === 1,
    updatedAt: row.updated_at,
  };
}

/**
 * SQLite persistence layer using Node 22 built-in `node:sqlite` (`DatabaseSync`).
 * Enforces ACID atomic budget reservations via `BEGIN IMMEDIATE` transactions.
 */
export class EvidenceBudgetDB {
  private readonly db: DatabaseSync;
  public readonly dbPath: string;

  constructor(
    dbPath: string = process.env.DATABASE_PATH ?? "./data/evidencebudget.db",
  ) {
    this.dbPath = dbPath;
    if (dbPath !== ":memory:") {
      const parentDir = path.dirname(path.resolve(dbPath));
      fs.mkdirSync(parentDir, { recursive: true });
    }

    this.db = new DatabaseSync(dbPath);
    if (dbPath !== ":memory:") {
      this.db.exec("PRAGMA journal_mode = WAL;");
    }
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.db.exec("PRAGMA busy_timeout = 5000;");

    this.runMigrations();
  }

  private getSchemaVersion(): number {
    const row = this.db.prepare("PRAGMA user_version").get() as unknown as
      | { user_version: number }
      | undefined;
    return Number(row?.user_version ?? 0);
  }

  private getColumnNames(tableName: string): Set<string> {
    const cols = this.db
      .prepare(`PRAGMA table_info(${tableName})`)
      .all() as Array<{ name: string }>;
    return new Set(cols.map((c) => c.name));
  }

  private addColumnIfMissing(
    tableName: string,
    columnName: string,
    columnDef: string,
  ): void {
    const cols = this.getColumnNames(tableName);
    if (!cols.has(columnName)) {
      this.db.exec(
        `ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${columnDef};`,
      );
    }
  }

  /**
   * Idempotent, non-destructive versioned SQLite migrations driven by `PRAGMA user_version`.
   * Preserves all existing rows when upgrading from pre-versioned (v0) or v1 databases.
   */
  private runMigrations(): void {
    const currentVersion = this.getSchemaVersion();

    if (currentVersion < 1) {
      this.db.exec("BEGIN IMMEDIATE");
      try {
        this.applyMigrationV1();
        this.db.exec("PRAGMA user_version = 1;");
        this.db.exec("COMMIT");
      } catch (err) {
        try {
          this.db.exec("ROLLBACK");
        } catch {
          // already rolled back
        }
        throw err;
      }
    }

    if (this.getSchemaVersion() < 2) {
      this.db.exec("BEGIN IMMEDIATE");
      try {
        this.applyMigrationV2();
        this.db.exec("PRAGMA user_version = 2;");
        this.db.exec("COMMIT");
      } catch (err) {
        try {
          this.db.exec("ROLLBACK");
        } catch {
          // already rolled back
        }
        throw err;
      }
    }

    if (this.getSchemaVersion() < 3) {
      this.db.exec("BEGIN IMMEDIATE");
      try {
        this.applyMigrationV3();
        this.db.exec("PRAGMA user_version = 3;");
        this.db.exec("COMMIT");
      } catch (err) {
        try {
          this.db.exec("ROLLBACK");
        } catch {
          // already rolled back
        }
        throw err;
      }
    }
  }

  private applyMigrationV1(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        objective TEXT NOT NULL,
        scenario_id TEXT NOT NULL,
        supplier_id TEXT NOT NULL,
        supplier_name TEXT NOT NULL,
        strategy TEXT NOT NULL,
        budget_stroops TEXT NOT NULL,
        reserved_stroops TEXT NOT NULL DEFAULT '0',
        spent_stroops TEXT NOT NULL DEFAULT '0',
        decision_error_cost_stroops TEXT NOT NULL,
        payment_asset TEXT NOT NULL,
        asset_symbol TEXT NOT NULL,
        network TEXT NOT NULL,
        mode TEXT NOT NULL,
        status TEXT NOT NULL,
        target_address TEXT,
        stellar_intel_json TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS quotes (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        provider_id TEXT NOT NULL,
        quoted_price_stroops TEXT NOT NULL,
        listed_price_stroops TEXT NOT NULL,
        request_fingerprint TEXT NOT NULL,
        voi_stroops TEXT NOT NULL,
        nvoi_stroops TEXT NOT NULL,
        roi_bps INTEGER,
        decision TEXT NOT NULL,
        reason_code TEXT NOT NULL,
        explanation TEXT NOT NULL,
        expiry_unix INTEGER NOT NULL,
        pay_to TEXT NOT NULL,
        asset TEXT NOT NULL,
        network TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS payments (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        quote_id TEXT NOT NULL,
        provider_id TEXT NOT NULL,
        supplier_id TEXT NOT NULL,
        idempotency_key TEXT NOT NULL UNIQUE,
        amount_stroops TEXT NOT NULL,
        asset TEXT NOT NULL,
        network TEXT NOT NULL,
        payer TEXT NOT NULL,
        recipient TEXT NOT NULL,
        transaction_hash TEXT,
        ledger_sequence INTEGER,
        status TEXT NOT NULL,
        error_message TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_payments_session_provider_supplier
        ON payments (session_id, provider_id, supplier_id, status);

      CREATE TABLE IF NOT EXISTS evidence (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        provider_id TEXT NOT NULL,
        evidence_type TEXT NOT NULL,
        structured_result_json TEXT NOT NULL,
        content_hash TEXT NOT NULL,
        sanitized INTEGER NOT NULL,
        injection_flags_json TEXT NOT NULL,
        provenance TEXT NOT NULL,
        payment_record_id TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS decisions (
        session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
        outcome TEXT NOT NULL,
        risk_score_bps INTEGER NOT NULL,
        ambiguity_bps INTEGER NOT NULL,
        supporting_evidence_ids_json TEXT NOT NULL,
        unresolved_dimensions_json TEXT NOT NULL,
        reasoning_summary TEXT NOT NULL,
        llm_enhanced INTEGER NOT NULL,
        total_spent_stroops TEXT NOT NULL,
        remaining_budget_stroops TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS timeline_events (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        step INTEGER NOT NULL,
        type TEXT NOT NULL,
        title TEXT NOT NULL,
        detail TEXT NOT NULL,
        provider_id TEXT,
        amount_stroops TEXT,
        voi_stroops TEXT,
        nvoi_stroops TEXT,
        remaining_budget_stroops TEXT,
        transaction_hash TEXT,
        metadata_json TEXT,
        timestamp TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_timeline_session_step
        ON timeline_events (session_id, step);

      CREATE TABLE IF NOT EXISTS action_executions (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        target_address TEXT NOT NULL,
        action_type TEXT NOT NULL,
        amount_stroops TEXT,
        asset_symbol TEXT NOT NULL,
        transaction_hash TEXT,
        ledger_sequence INTEGER,
        status TEXT NOT NULL,
        reason TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_action_executions_session
        ON action_executions (session_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS address_registry (
        address TEXT PRIMARY KEY,
        label TEXT NOT NULL,
        status TEXT NOT NULL,
        last_session_id TEXT,
        last_outcome TEXT,
        notes TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS app_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS tx_intents (
        id TEXT PRIMARY KEY,
        action_type TEXT NOT NULL,
        network TEXT NOT NULL,
        source_address TEXT NOT NULL,
        destination_address TEXT,
        source_asset_json TEXT NOT NULL,
        destination_asset_json TEXT,
        amount_stroops TEXT NOT NULL,
        max_slippage_bps INTEGER,
        memo TEXT,
        state TEXT NOT NULL,
        mode TEXT NOT NULL DEFAULT 'simulated',
        idempotency_key TEXT NOT NULL UNIQUE,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_tx_intents_created
        ON tx_intents (created_at DESC);

      CREATE TABLE IF NOT EXISTS tx_quotes (
        id TEXT PRIMARY KEY,
        intent_id TEXT NOT NULL REFERENCES tx_intents(id) ON DELETE CASCADE,
        source_asset_json TEXT NOT NULL,
        destination_asset_json TEXT NOT NULL,
        source_amount_stroops TEXT NOT NULL,
        expected_dest_amount_stroops TEXT NOT NULL,
        min_dest_amount_stroops TEXT NOT NULL,
        price_impact_bps INTEGER NOT NULL,
        slippage_bps INTEGER NOT NULL,
        route_summary TEXT NOT NULL,
        venue TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        raw_quote_json TEXT,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_tx_quotes_intent
        ON tx_quotes (intent_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS tx_risk_reports (
        id TEXT PRIMARY KEY,
        intent_id TEXT NOT NULL REFERENCES tx_intents(id) ON DELETE CASCADE,
        risk_score_bps INTEGER NOT NULL,
        severity TEXT NOT NULL,
        flags_json TEXT NOT NULL,
        intel_snapshot_json TEXT,
        summary TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_tx_risk_reports_intent
        ON tx_risk_reports (intent_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS tx_policy_verdicts (
        id TEXT PRIMARY KEY,
        intent_id TEXT NOT NULL REFERENCES tx_intents(id) ON DELETE CASCADE,
        decision TEXT NOT NULL,
        checks_json TEXT NOT NULL,
        reason TEXT NOT NULL,
        policy_snapshot_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_tx_policy_verdicts_intent
        ON tx_policy_verdicts (intent_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS tx_approvals (
        id TEXT PRIMARY KEY,
        intent_id TEXT NOT NULL REFERENCES tx_intents(id) ON DELETE CASCADE,
        status TEXT NOT NULL,
        requested_reason TEXT NOT NULL,
        reviewer TEXT,
        decision_notes TEXT,
        approval_digest TEXT,
        expires_at TEXT NOT NULL,
        resolved_at TEXT,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_tx_approvals_intent
        ON tx_approvals (intent_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS tx_executions (
        id TEXT PRIMARY KEY,
        intent_id TEXT NOT NULL REFERENCES tx_intents(id) ON DELETE CASCADE,
        status TEXT NOT NULL,
        transaction_hash TEXT,
        ledger_sequence INTEGER,
        fee_charged_stroops TEXT,
        executed_amount_stroops TEXT NOT NULL,
        error_message TEXT,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_tx_executions_intent
        ON tx_executions (intent_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS policy_config (
        id TEXT PRIMARY KEY,
        daily_cap_stroops TEXT NOT NULL,
        per_tx_cap_stroops TEXT NOT NULL,
        human_approval_threshold_stroops TEXT NOT NULL,
        max_slippage_bps INTEGER NOT NULL,
        block_clawback_assets INTEGER NOT NULL,
        require_verified_toml_for_unknown INTEGER NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS user_smart_accounts (
        smart_account_id TEXT PRIMARY KEY,
        owner_public_key TEXT NOT NULL,
        rule_attached INTEGER NOT NULL DEFAULT 0,
        auth_type TEXT NOT NULL DEFAULT 'freighter',
        credential_id TEXT,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_user_smart_accounts_owner
        ON user_smart_accounts (owner_public_key, created_at DESC);
    `);

    const nowIso = new Date().toISOString();
    this.db
      .prepare(
        `INSERT OR IGNORE INTO policy_config (
          id, daily_cap_stroops, per_tx_cap_stroops,
          human_approval_threshold_stroops, max_slippage_bps,
          block_clawback_assets, require_verified_toml_for_unknown, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        DEFAULT_POLICY_CONFIG.id,
        DEFAULT_POLICY_CONFIG.dailyCapStroops,
        DEFAULT_POLICY_CONFIG.perTxCapStroops,
        DEFAULT_POLICY_CONFIG.humanApprovalThresholdStroops,
        DEFAULT_POLICY_CONFIG.maxSlippageBps,
        DEFAULT_POLICY_CONFIG.blockClawbackAssets ? 1 : 0,
        DEFAULT_POLICY_CONFIG.requireVerifiedTomlForUnknown ? 1 : 0,
        nowIso,
      );

    // Safe column migration for pre-existing SQLite databases (v0 -> v1)
    this.addColumnIfMissing("sessions", "target_address", "TEXT");
    this.addColumnIfMissing("sessions", "stellar_intel_json", "TEXT");
    this.addColumnIfMissing(
      "tx_intents",
      "mode",
      "TEXT DEFAULT 'simulated'",
    );
    this.addColumnIfMissing("tx_approvals", "approval_digest", "TEXT");
    this.addColumnIfMissing(
      "user_smart_accounts",
      "auth_type",
      "TEXT NOT NULL DEFAULT 'freighter'",
    );
    this.addColumnIfMissing("user_smart_accounts", "credential_id", "TEXT");
    this.db.exec(
      `CREATE INDEX IF NOT EXISTS idx_user_smart_accounts_credential
         ON user_smart_accounts (credential_id);`,
    );
  }

  private applyMigrationV2(): void {
    // 1. Passkey & Smart Account table hardening (DB-01 / DB-03 / DB-06 / BE-01)
    this.addColumnIfMissing(
      "user_smart_accounts",
      "passkey_public_key_hex",
      "TEXT",
    );
    this.addColumnIfMissing(
      "user_smart_accounts",
      "agent_public_key",
      "TEXT",
    );
    this.addColumnIfMissing(
      "user_smart_accounts",
      "deploy_status",
      "TEXT NOT NULL DEFAULT 'CONFIRMED'",
    );
    this.addColumnIfMissing(
      "user_smart_accounts",
      "authenticator_counter",
      "INTEGER NOT NULL DEFAULT 0",
    );

    // Canonicalize existing credential_id values and deduplicate before creating UNIQUE partial index
    const existingCredRows = this.db
      .prepare(
        `SELECT smart_account_id, credential_id
         FROM user_smart_accounts
         WHERE credential_id IS NOT NULL
         ORDER BY created_at DESC`,
      )
      .all() as Array<{ smart_account_id: string; credential_id: string }>;

    const seenCredentials = new Set<string>();
    const updateCredStmt = this.db.prepare(
      `UPDATE user_smart_accounts SET credential_id = ? WHERE smart_account_id = ?`,
    );
    for (const row of existingCredRows) {
      const canonical = canonicalizeBase64Url(row.credential_id);
      if (!canonical || seenCredentials.has(canonical)) {
        updateCredStmt.run(null, row.smart_account_id);
      } else {
        seenCredentials.add(canonical);
        if (canonical !== row.credential_id) {
          updateCredStmt.run(canonical, row.smart_account_id);
        }
      }
    }

    this.db.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_user_smart_accounts_credential_unique
        ON user_smart_accounts(credential_id)
        WHERE credential_id IS NOT NULL;
    `);

    // 2. Challenge-response table for Freighter & Passkey auth (BE-02)
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS auth_challenges (
        nonce TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        subject TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        expires_at_unix INTEGER NOT NULL,
        used_at TEXT,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_auth_challenges_expires
        ON auth_challenges (expires_at_unix);
    `);

    // 3. Account-scoped address registry (DB-08)
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS account_address_registry (
        smart_account_id TEXT NOT NULL,
        address TEXT NOT NULL,
        list_type TEXT NOT NULL,
        reason TEXT NOT NULL,
        added_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (smart_account_id, address)
      );

      CREATE INDEX IF NOT EXISTS idx_account_address_registry_account
        ON account_address_registry (smart_account_id, updated_at DESC);
    `);

    // 4. Durable swap saga columns on tx_executions (DB-10 / SEC-04)
    this.addColumnIfMissing("tx_executions", "settlement_stage", "TEXT");
    this.addColumnIfMissing("tx_executions", "refund_tx_hash", "TEXT");
    this.addColumnIfMissing("tx_executions", "recovery_notes", "TEXT");

    // 5. Missing performance indexes (DB-11) — guard with sqlite_master check so partial v1 DBs migrate safely
    const tableExists = (table: string): boolean => {
      const row = this.db
        .prepare(
          `SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?`,
        )
        .get(table) as { name?: string } | undefined;
      return Boolean(row?.name);
    };

    if (tableExists("quotes")) {
      this.db.exec(
        `CREATE INDEX IF NOT EXISTS idx_quotes_session ON quotes (session_id, created_at ASC);`,
      );
    }
    if (tableExists("evidence")) {
      this.db.exec(
        `CREATE INDEX IF NOT EXISTS idx_evidence_session ON evidence (session_id, created_at ASC);`,
      );
    }
    if (tableExists("tx_intents")) {
      this.db.exec(
        `CREATE INDEX IF NOT EXISTS idx_tx_intents_source ON tx_intents (source_address, created_at DESC);`,
      );
    }
    if (tableExists("tx_executions")) {
      this.db.exec(
        `CREATE INDEX IF NOT EXISTS idx_tx_executions_status_created ON tx_executions (status, created_at DESC);`,
      );
    }
  }

  private applyMigrationV3(): void {
    // 1. Account-scoped idempotency + request parameter hash on tx_intents (P1-01)
    this.addColumnIfMissing("tx_intents", "request_hash", "TEXT");
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_tx_intents_source_idem
        ON tx_intents (source_address, idempotency_key);
    `);

    // 2. Per-leg settlement transaction hashes on tx_executions (P0-04 / P0-05)
    this.addColumnIfMissing("tx_executions", "funding_tx_hash", "TEXT");
    this.addColumnIfMissing("tx_executions", "swap_tx_hash", "TEXT");
    this.addColumnIfMissing("tx_executions", "delivery_tx_hash", "TEXT");

    // 3. Server-tracked deploy / attach_rule operations (P0-03)
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS deploy_operations (
        op_id TEXT PRIMARY KEY,
        owner_public_key TEXT NOT NULL,
        smart_account_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        expected_xdr_hash TEXT NOT NULL,
        expires_at_unix INTEGER NOT NULL,
        used_at TEXT,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_deploy_operations_account
        ON deploy_operations (smart_account_id, owner_public_key, created_at DESC);

      CREATE INDEX IF NOT EXISTS idx_deploy_operations_expires
        ON deploy_operations (expires_at_unix);
    `);
  }

  public createSession(session: ResearchSession): ResearchSession {
    this.db
      .prepare(
        `INSERT INTO sessions (
          id, objective, scenario_id, supplier_id, supplier_name, strategy,
          budget_stroops, reserved_stroops, spent_stroops, decision_error_cost_stroops,
          payment_asset, asset_symbol, network, mode, status,
          target_address, stellar_intel_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        session.id,
        session.objective,
        session.scenarioId,
        session.supplierId,
        session.supplierName,
        session.strategy,
        session.budgetStroops,
        session.reservedStroops,
        session.spentStroops,
        session.decisionErrorCostStroops,
        session.paymentAsset,
        session.assetSymbol,
        session.network,
        session.mode,
        session.status,
        session.targetAddress ?? null,
        session.stellarIntel ? JSON.stringify(session.stellarIntel) : null,
        session.createdAt,
        session.updatedAt,
      );
    return session;
  }

  public updateSessionStatus(
    sessionId: string,
    status: SessionStatus,
    nowIso: string = new Date().toISOString(),
  ): void {
    this.db
      .prepare(`UPDATE sessions SET status = ?, updated_at = ? WHERE id = ?`)
      .run(status, nowIso, sessionId);
  }

  public getSession(sessionId: string): ResearchSession | null {
    const row = this.db
      .prepare(`SELECT * FROM sessions WHERE id = ?`)
      .get(sessionId) as unknown as SessionRow | undefined;
    return row ? mapSessionRow(row) : null;
  }

  public listSessions(limit = 50): ResearchSession[] {
    const rows = this.db
      .prepare(`SELECT * FROM sessions ORDER BY created_at DESC LIMIT ?`)
      .all(limit) as unknown as SessionRow[];
    return rows.map(mapSessionRow);
  }

  /**
   * ACID atomic budget reservation inside `BEGIN IMMEDIATE` ... `COMMIT`.
   * Guarantees:
   *  1. `spent + reserved + amount <= budget` (prevents cumulative & concurrent overspend)
   *  2. Unique `idempotencyKey` (prevents duplicate settlement)
   *  3. No prior active/settled/ambiguous payment for `(sessionId, providerId, supplierId)`
   */
  public reserveBudgetAtomically(
    params: ReserveBudgetParams,
  ): ReserveBudgetResult {
    const nowIso = params.nowIso ?? new Date().toISOString();
    let amount: bigint;
    try {
      amount = BigInt(params.amountStroops);
    } catch {
      return {
        ok: false,
        reasonCode: "INVALID_AMOUNT",
        reason: `Invalid stroops amount: "${params.amountStroops}"`,
      };
    }

    if (amount <= 0n) {
      return {
        ok: false,
        reasonCode: "INVALID_AMOUNT",
        reason: `Reservation amount must be strictly positive (got ${amount.toString()}).`,
      };
    }

    this.db.exec("BEGIN IMMEDIATE");
    try {
      const sessionRow = this.db
        .prepare(`SELECT * FROM sessions WHERE id = ?`)
        .get(params.sessionId) as unknown as SessionRow | undefined;

      if (!sessionRow) {
        this.db.exec("ROLLBACK");
        return {
          ok: false,
          reasonCode: "SESSION_NOT_FOUND",
          reason: `Session "${params.sessionId}" not found.`,
        };
      }

      const existingByKey = this.db
        .prepare(`SELECT * FROM payments WHERE idempotency_key = ?`)
        .get(params.idempotencyKey) as unknown as PaymentRow | undefined;

      if (existingByKey) {
        this.db.exec("ROLLBACK");
        return {
          ok: false,
          reasonCode: "DUPLICATE_IDEMPOTENCY_KEY",
          reason: `Duplicate payment idempotency key "${params.idempotencyKey}" already exists (status=${existingByKey.status}).`,
          existingPayment: mapPaymentRow(existingByKey),
        };
      }

      const existingForProvider = this.db
        .prepare(
          `SELECT * FROM payments
           WHERE session_id = ? AND provider_id = ? AND supplier_id = ?
             AND status IN ('RESERVED', 'SUBMITTED', 'SETTLED', 'AMBIGUOUS')
           LIMIT 1`,
        )
        .get(
          params.sessionId,
          params.providerId,
          params.supplierId,
        ) as unknown as PaymentRow | undefined;

      if (existingForProvider) {
        this.db.exec("ROLLBACK");
        return {
          ok: false,
          reasonCode: "DUPLICATE_PAYMENT",
          reason: `Active or settled payment already exists for provider "${params.providerId}" on supplier "${params.supplierId}" (status=${existingForProvider.status}).`,
          existingPayment: mapPaymentRow(existingForProvider),
        };
      }

      const budget = BigInt(sessionRow.budget_stroops);
      const reserved = BigInt(sessionRow.reserved_stroops);
      const spent = BigInt(sessionRow.spent_stroops);

      if (spent + reserved + amount > budget) {
        this.db.exec("ROLLBACK");
        return {
          ok: false,
          reasonCode: "INSUFFICIENT_BUDGET",
          reason: `Budget ceiling exceeded: spent(${spent.toString()}) + reserved(${reserved.toString()}) + amount(${amount.toString()}) > budget(${budget.toString()}).`,
        };
      }

      const paymentId = `pay_${randomUUID().slice(0, 12)}`;
      this.db
        .prepare(
          `INSERT INTO payments (
            id, session_id, quote_id, provider_id, supplier_id, idempotency_key,
            amount_stroops, asset, network, payer, recipient,
            transaction_hash, ledger_sequence, status, error_message,
            created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, 'RESERVED', NULL, ?, ?)`,
        )
        .run(
          paymentId,
          params.sessionId,
          params.quoteId,
          params.providerId,
          params.supplierId,
          params.idempotencyKey,
          amount.toString(),
          params.asset,
          params.network,
          params.payer,
          params.recipient,
          nowIso,
          nowIso,
        );

      const nextReserved = (reserved + amount).toString();
      this.db
        .prepare(
          `UPDATE sessions SET reserved_stroops = ?, updated_at = ? WHERE id = ?`,
        )
        .run(nextReserved, nowIso, params.sessionId);

      this.db.exec("COMMIT");

      const payment: PaymentRecord = {
        id: paymentId,
        sessionId: params.sessionId,
        quoteId: params.quoteId,
        providerId: params.providerId,
        idempotencyKey: params.idempotencyKey,
        amountStroops: amount.toString(),
        asset: params.asset,
        network: params.network,
        payer: params.payer,
        recipient: params.recipient,
        transactionHash: null,
        ledgerSequence: null,
        status: "RESERVED",
        errorMessage: null,
        createdAt: nowIso,
        updatedAt: nowIso,
      };

      return { ok: true, payment };
    } catch (err) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // already rolled back
      }
      throw err;
    }
  }

  /**
   * Transition a RESERVED / SUBMITTED / AMBIGUOUS payment to SETTLED,
   * moving `amount_stroops` from `sessions.reserved_stroops` to `sessions.spent_stroops`.
   */
  public markPaymentSettled(
    paymentId: string,
    settlement: {
      transactionHash: string;
      ledgerSequence: number | null;
      nowIso?: string;
    },
  ): PaymentRecord {
    const nowIso = settlement.nowIso ?? new Date().toISOString();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const paymentRow = this.db
        .prepare(`SELECT * FROM payments WHERE id = ?`)
        .get(paymentId) as unknown as PaymentRow | undefined;

      if (!paymentRow) {
        this.db.exec("ROLLBACK");
        throw new Error(`Payment "${paymentId}" not found.`);
      }

      if (paymentRow.status === "SETTLED") {
        this.db.exec("COMMIT");
        return mapPaymentRow(paymentRow);
      }

      if (paymentRow.status === "FAILED") {
        this.db.exec("ROLLBACK");
        throw new Error(
          `Cannot mark FAILED payment "${paymentId}" as SETTLED.`,
        );
      }

      const sessionRow = this.db
        .prepare(`SELECT * FROM sessions WHERE id = ?`)
        .get(paymentRow.session_id) as unknown as SessionRow;

      const amount = BigInt(paymentRow.amount_stroops);
      const reserved = BigInt(sessionRow.reserved_stroops);
      const spent = BigInt(sessionRow.spent_stroops);
      const nextReserved = reserved >= amount ? reserved - amount : 0n;
      const nextSpent = spent + amount;

      this.db
        .prepare(
          `UPDATE payments
           SET status = 'SETTLED', transaction_hash = ?, ledger_sequence = ?,
               error_message = NULL, updated_at = ?
           WHERE id = ?`,
        )
        .run(
          settlement.transactionHash,
          settlement.ledgerSequence,
          nowIso,
          paymentId,
        );

      this.db
        .prepare(
          `UPDATE sessions
           SET reserved_stroops = ?, spent_stroops = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(
          nextReserved.toString(),
          nextSpent.toString(),
          nowIso,
          paymentRow.session_id,
        );

      this.db.exec("COMMIT");

      return {
        ...mapPaymentRow(paymentRow),
        status: "SETTLED",
        transactionHash: settlement.transactionHash,
        ledgerSequence: settlement.ledgerSequence,
        errorMessage: null,
        updatedAt: nowIso,
      };
    } catch (err) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // already rolled back
      }
      throw err;
    }
  }

  /**
   * Mark an in-flight payment as AMBIGUOUS (e.g. RPC/network timeout after signing).
   * CRITICAL INVARIANT: Keeps `sessions.reserved_stroops` LOCKED until reconciled
   * on-chain or proven expired past `expirationLedger`.
   */
  public markPaymentAmbiguous(
    paymentId: string,
    errorMessage: string,
    nowIso: string = new Date().toISOString(),
  ): PaymentRecord {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const paymentRow = this.db
        .prepare(`SELECT * FROM payments WHERE id = ?`)
        .get(paymentId) as unknown as PaymentRow | undefined;

      if (!paymentRow) {
        this.db.exec("ROLLBACK");
        throw new Error(`Payment "${paymentId}" not found.`);
      }

      if (paymentRow.status === "SETTLED" || paymentRow.status === "FAILED") {
        this.db.exec("ROLLBACK");
        throw new Error(
          `Cannot mark ${paymentRow.status} payment "${paymentId}" as AMBIGUOUS.`,
        );
      }

      this.db
        .prepare(
          `UPDATE payments SET status = 'AMBIGUOUS', error_message = ?, updated_at = ? WHERE id = ?`,
        )
        .run(errorMessage, nowIso, paymentId);

      this.db.exec("COMMIT");

      return {
        ...mapPaymentRow(paymentRow),
        status: "AMBIGUOUS",
        errorMessage,
        updatedAt: nowIso,
      };
    } catch (err) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // already rolled back
      }
      throw err;
    }
  }

  /**
   * Release reserved budget for a payment that failed before settlement OR for an
   * AMBIGUOUS payment ONLY when `verifiedExpiredOrFailed: true` is explicitly passed
   * after on-chain verification (e.g. `checkAmbiguousPaymentWindow().canReleaseReservedBudget`).
   */
  public releaseFailedReservation(
    paymentId: string,
    errorMessage: string,
    options: { verifiedExpiredOrFailed?: boolean; nowIso?: string } = {},
  ): ReleaseReservationResult {
    const nowIso = options.nowIso ?? new Date().toISOString();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const paymentRow = this.db
        .prepare(`SELECT * FROM payments WHERE id = ?`)
        .get(paymentId) as unknown as PaymentRow | undefined;

      if (!paymentRow) {
        this.db.exec("ROLLBACK");
        throw new Error(`Payment "${paymentId}" not found.`);
      }

      if (paymentRow.status === "SETTLED") {
        this.db.exec("ROLLBACK");
        return {
          released: false,
          reason: "Cannot release reservation for an already SETTLED payment.",
          payment: mapPaymentRow(paymentRow),
        };
      }

      if (paymentRow.status === "FAILED") {
        this.db.exec("COMMIT");
        return {
          released: false,
          reason: "Reservation was already released.",
          payment: mapPaymentRow(paymentRow),
        };
      }

      if (
        paymentRow.status === "AMBIGUOUS" &&
        options.verifiedExpiredOrFailed !== true
      ) {
        this.db.exec("ROLLBACK");
        return {
          released: false,
          reason:
            "AMBIGUOUS payment reservation cannot be released until on-chain failure or authorization expiry is verified.",
          payment: mapPaymentRow(paymentRow),
        };
      }

      const sessionRow = this.db
        .prepare(`SELECT * FROM sessions WHERE id = ?`)
        .get(paymentRow.session_id) as unknown as SessionRow;

      const amount = BigInt(paymentRow.amount_stroops);
      const reserved = BigInt(sessionRow.reserved_stroops);
      const nextReserved = reserved >= amount ? reserved - amount : 0n;

      this.db
        .prepare(
          `UPDATE payments SET status = 'FAILED', error_message = ?, updated_at = ? WHERE id = ?`,
        )
        .run(errorMessage, nowIso, paymentId);

      this.db
        .prepare(
          `UPDATE sessions SET reserved_stroops = ?, updated_at = ? WHERE id = ?`,
        )
        .run(nextReserved.toString(), nowIso, paymentRow.session_id);

      this.db.exec("COMMIT");

      return {
        released: true,
        payment: {
          ...mapPaymentRow(paymentRow),
          status: "FAILED",
          errorMessage,
          updatedAt: nowIso,
        },
      };
    } catch (err) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // already rolled back
      }
      throw err;
    }
  }

  public getPayment(paymentId: string): PaymentRecord | null {
    const row = this.db
      .prepare(`SELECT * FROM payments WHERE id = ?`)
      .get(paymentId) as unknown as PaymentRow | undefined;
    return row ? mapPaymentRow(row) : null;
  }

  public getPaymentById(id: string): PaymentRecord | null {
    return this.getPayment(id);
  }

  public listRecentPayments(limit = 50): PaymentRecord[] {
    const rows = this.db
      .prepare(`SELECT * FROM payments ORDER BY created_at DESC LIMIT ?`)
      .all(limit) as unknown as PaymentRow[];
    return rows.map(mapPaymentRow);
  }

  public insertActionExecution(
    action: ActionExecutionRecord,
  ): ActionExecutionRecord {
    this.db
      .prepare(
        `INSERT INTO action_executions (
          id, session_id, target_address, action_type, amount_stroops,
          asset_symbol, transaction_hash, ledger_sequence, status, reason, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        action.id,
        action.sessionId,
        action.targetAddress,
        action.actionType,
        action.amountStroops,
        action.assetSymbol,
        action.transactionHash,
        action.ledgerSequence,
        action.status,
        action.reason,
        action.createdAt,
      );
    return action;
  }

  public listActionExecutions(limit = 50): ActionExecutionRecord[] {
    const rows = this.db
      .prepare(`SELECT * FROM action_executions ORDER BY created_at DESC LIMIT ?`)
      .all(limit) as unknown as ActionExecutionRow[];
    return rows.map(mapActionExecutionRow);
  }

  public getExecutedPayoutBySession(
    sessionId: string,
  ): ActionExecutionRecord | null {
    const row = this.db
      .prepare(
        `SELECT * FROM action_executions
         WHERE session_id = ? AND action_type = 'PAYOUT_EXECUTED' AND status = 'EXECUTED'
         ORDER BY created_at DESC LIMIT 1`,
      )
      .get(sessionId) as unknown as ActionExecutionRow | undefined;
    return row ? mapActionExecutionRow(row) : null;
  }

  public getSetting(key: string): string | null {
    const row = this.db
      .prepare(`SELECT value FROM app_settings WHERE key = ?`)
      .get(key) as unknown as { value: string } | undefined;
    return row ? row.value : null;
  }

  public setSetting(
    key: string,
    value: string,
    nowIso: string = new Date().toISOString(),
  ): void {
    this.db
      .prepare(
        `INSERT INTO app_settings (key, value, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET
           value = excluded.value,
           updated_at = excluded.updated_at`,
      )
      .run(key, value, nowIso);
  }

  public upsertAddressRegistry(
    entry: AddressRegistryEntry,
    smartAccountId?: string,
    addedBy?: string,
  ): AddressRegistryEntry {
    return this.upsertAddressRegistryEntry(entry, smartAccountId, addedBy);
  }

  public upsertAddressRegistryEntry(
    entry: AddressRegistryEntry,
    smartAccountId?: string,
    addedBy?: string,
  ): AddressRegistryEntry {
    const cleanAccount = smartAccountId?.trim();
    if (cleanAccount) {
      const nowIso = entry.updatedAt || new Date().toISOString();
      const actor = addedBy?.trim() || entry.label || "account_owner";
      this.db
        .prepare(
          `INSERT INTO account_address_registry (
            smart_account_id, address, list_type, reason, added_by, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(smart_account_id, address) DO UPDATE SET
            list_type = excluded.list_type,
            reason = excluded.reason,
            added_by = excluded.added_by,
            updated_at = excluded.updated_at`,
        )
        .run(
          cleanAccount,
          entry.address,
          entry.status,
          entry.notes,
          actor,
          nowIso,
          nowIso,
        );
      return {
        ...entry,
        label: actor,
        updatedAt: nowIso,
      };
    }

    this.db
      .prepare(
        `INSERT INTO address_registry (
          address, label, status, last_session_id, last_outcome, notes, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(address) DO UPDATE SET
          label = excluded.label,
          status = excluded.status,
          last_session_id = excluded.last_session_id,
          last_outcome = excluded.last_outcome,
          notes = excluded.notes,
          updated_at = excluded.updated_at`,
      )
      .run(
        entry.address,
        entry.label,
        entry.status,
        entry.lastSessionId,
        entry.lastOutcome,
        entry.notes,
        entry.updatedAt,
      );
    return entry;
  }

  public getAddressRegistryEntry(
    address: string,
    smartAccountId?: string,
  ): AddressRegistryEntry | null {
    const cleanAccount = smartAccountId?.trim();
    if (cleanAccount) {
      const row = this.db
        .prepare(
          `SELECT * FROM account_address_registry
           WHERE smart_account_id = ? AND address = ?`,
        )
        .get(cleanAccount, address) as unknown as
        | AccountAddressRegistryRow
        | undefined;
      return row ? mapAccountAddressRegistryRow(row) : null;
    }

    const row = this.db
      .prepare(`SELECT * FROM address_registry WHERE address = ?`)
      .get(address) as unknown as AddressRegistryRow | undefined;
    return row ? mapAddressRegistryRow(row) : null;
  }

  public listAddressRegistry(smartAccountId?: string): AddressRegistryEntry[] {
    const cleanAccount = smartAccountId?.trim();
    if (cleanAccount) {
      const rows = this.db
        .prepare(
          `SELECT * FROM account_address_registry
           WHERE smart_account_id = ?
           ORDER BY updated_at DESC`,
        )
        .all(cleanAccount) as unknown as AccountAddressRegistryRow[];
      return rows.map(mapAccountAddressRegistryRow);
    }

    const rows = this.db
      .prepare(`SELECT * FROM address_registry ORDER BY updated_at DESC`)
      .all() as unknown as AddressRegistryRow[];
    return rows.map(mapAddressRegistryRow);
  }

  public deleteAddressRegistryEntry(
    address: string,
    smartAccountId?: string,
  ): boolean {
    const cleanAccount = smartAccountId?.trim();
    const res = cleanAccount
      ? this.db
          .prepare(
            `DELETE FROM account_address_registry
             WHERE smart_account_id = ? AND address = ?`,
          )
          .run(cleanAccount, address)
      : this.db
          .prepare(`DELETE FROM address_registry WHERE address = ?`)
          .run(address);
    return Number(res.changes ?? 0) > 0;
  }

  public getLedgerSummaryStats(): {
    totalSettledStroops: string;
    totalSavedStroops: string;
    settledPaymentsCount: number;
    trapsBlockedCount: number;
    executedPayoutsCount: number;
    pendingReviewsCount: number;
  } {
    const settledRows = this.db
      .prepare(`SELECT amount_stroops FROM payments WHERE status = 'SETTLED'`)
      .all() as Array<{ amount_stroops: string }>;

    let totalSettled = 0n;
    for (const r of settledRows) {
      totalSettled += BigInt(r.amount_stroops);
    }

    const quoteRows = this.db
      .prepare(
        `SELECT session_id, provider_id, quoted_price_stroops, decision
         FROM quotes
         WHERE decision IN (
           'SKIP_NEGATIVE_NVOI',
           'SKIP_REDUNDANT',
           'SKIP_INSUFFICIENT_BUDGET',
           'SKIP_RESOLVED',
           'REJECT_ADVERSARIAL'
         )`,
      )
      .all() as Array<{
      session_id: string;
      provider_id: string;
      quoted_price_stroops: string;
      decision: string;
    }>;

    const settledKeys = new Set(
      (
        this.db
          .prepare(
            `SELECT session_id, provider_id FROM payments WHERE status = 'SETTLED'`,
          )
          .all() as Array<{ session_id: string; provider_id: string }>
      ).map((r) => `${r.session_id}:${r.provider_id}`),
    );

    const countedSavedKeys = new Set<string>();
    let totalSaved = 0n;
    let trapsBlockedCount = 0;

    for (const q of quoteRows) {
      if (q.decision === "REJECT_ADVERSARIAL") {
        trapsBlockedCount += 1;
      }
      const key = `${q.session_id}:${q.provider_id}`;
      if (!settledKeys.has(key) && !countedSavedKeys.has(key)) {
        countedSavedKeys.add(key);
        totalSaved += BigInt(q.quoted_price_stroops);
      }
    }

    const payoutRow = this.db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM action_executions WHERE action_type = 'PAYOUT_EXECUTED' AND status = 'EXECUTED'`,
      )
      .get() as { cnt: number };

    const pendingRow = this.db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM address_registry WHERE status = 'PENDING_REVIEW'`,
      )
      .get() as { cnt: number };

    return {
      totalSettledStroops: totalSettled.toString(),
      totalSavedStroops: totalSaved.toString(),
      settledPaymentsCount: settledRows.length,
      trapsBlockedCount,
      executedPayoutsCount: Number(payoutRow?.cnt ?? 0),
      pendingReviewsCount: Number(pendingRow?.cnt ?? 0),
    };
  }

  public getPaymentsBySession(sessionId: string): PaymentRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM payments WHERE session_id = ? ORDER BY created_at ASC`,
      )
      .all(sessionId) as unknown as PaymentRow[];
    return rows.map(mapPaymentRow);
  }

  public hasPriorBlockingPayment(
    sessionId: string,
    providerId: string,
    supplierId: string,
  ): PaymentRecord | null {
    const row = this.db
      .prepare(
        `SELECT * FROM payments
         WHERE session_id = ? AND provider_id = ? AND supplier_id = ?
           AND status IN ('RESERVED', 'SUBMITTED', 'SETTLED', 'AMBIGUOUS')
         LIMIT 1`,
      )
      .get(sessionId, providerId, supplierId) as unknown as
      | PaymentRow
      | undefined;
    return row ? mapPaymentRow(row) : null;
  }

  public insertQuote(quote: EvidenceQuote): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO quotes (
          id, session_id, provider_id, quoted_price_stroops, listed_price_stroops,
          request_fingerprint, voi_stroops, nvoi_stroops, roi_bps,
          decision, reason_code, explanation, expiry_unix, pay_to, asset, network, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        quote.id,
        quote.sessionId,
        quote.providerId,
        quote.quotedPriceStroops,
        quote.listedPriceStroops,
        quote.requestFingerprint,
        quote.voiStroops,
        quote.nvoiStroops,
        quote.roiBps,
        quote.decision,
        quote.reasonCode,
        quote.explanation,
        quote.expiryUnix,
        quote.payTo,
        quote.asset,
        quote.network,
        quote.createdAt,
      );
  }

  public getQuotesBySession(sessionId: string): EvidenceQuote[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM quotes WHERE session_id = ? ORDER BY created_at ASC`,
      )
      .all(sessionId) as unknown as QuoteRow[];
    return rows.map(mapQuoteRow);
  }

  public insertEvidence(record: EvidenceRecord): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO evidence (
          id, session_id, provider_id, evidence_type, structured_result_json,
          content_hash, sanitized, injection_flags_json, provenance,
          payment_record_id, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        record.id,
        record.sessionId,
        record.providerId,
        record.evidenceType,
        JSON.stringify(record.structuredResult),
        record.contentHash,
        record.sanitized ? 1 : 0,
        JSON.stringify(record.injectionFlags),
        record.provenance,
        record.paymentRecordId,
        record.createdAt,
      );
  }

  public getEvidenceBySession(sessionId: string): EvidenceRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM evidence WHERE session_id = ? ORDER BY created_at ASC`,
      )
      .all(sessionId) as unknown as EvidenceRow[];
    return rows.map(mapEvidenceRow);
  }

  public upsertDecision(decision: ResearchDecision): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO decisions (
          session_id, outcome, risk_score_bps, ambiguity_bps,
          supporting_evidence_ids_json, unresolved_dimensions_json,
          reasoning_summary, llm_enhanced, total_spent_stroops,
          remaining_budget_stroops, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        decision.sessionId,
        decision.outcome,
        decision.riskScoreBps,
        decision.ambiguityBps,
        JSON.stringify(decision.supportingEvidenceIds),
        JSON.stringify(decision.unresolvedDimensions),
        decision.reasoningSummary,
        decision.llmEnhanced ? 1 : 0,
        decision.totalSpentStroops,
        decision.remainingBudgetStroops,
        decision.createdAt,
      );
  }

  public getDecisionBySession(sessionId: string): ResearchDecision | null {
    const row = this.db
      .prepare(`SELECT * FROM decisions WHERE session_id = ?`)
      .get(sessionId) as unknown as DecisionRow | undefined;
    return row ? mapDecisionRow(row) : null;
  }

  public insertTimelineEvent(event: TimelineEvent): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO timeline_events (
          id, session_id, step, type, title, detail, provider_id,
          amount_stroops, voi_stroops, nvoi_stroops,
          remaining_budget_stroops, transaction_hash, metadata_json, timestamp
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        event.id,
        event.sessionId,
        event.step,
        event.type,
        event.title,
        event.detail,
        event.providerId ?? null,
        event.amountStroops ?? null,
        event.voiStroops ?? null,
        event.nvoiStroops ?? null,
        event.remainingBudgetStroops ?? null,
        event.transactionHash ?? null,
        event.metadata ? JSON.stringify(event.metadata) : null,
        event.timestamp,
      );
  }

  public getTimelineBySession(sessionId: string): TimelineEvent[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM timeline_events WHERE session_id = ? ORDER BY step ASC`,
      )
      .all(sessionId) as unknown as TimelineRow[];
    return rows.map(mapTimelineRow);
  }

  public getFullSessionDetail(sessionId: string): SessionDetailRecord | null {
    const session = this.getSession(sessionId);
    if (!session) return null;
    return {
      session,
      quotes: this.getQuotesBySession(sessionId),
      payments: this.getPaymentsBySession(sessionId),
      evidence: this.getEvidenceBySession(sessionId),
      decision: this.getDecisionBySession(sessionId),
      timeline: this.getTimelineBySession(sessionId),
    };
  }

  public createTxIntent(
    intent: TransactionIntentWithMode,
    requestHash?: string,
  ): TransactionIntentWithMode {
    const effectiveRequestHash = requestHash ?? intent.requestHash ?? null;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const existing = this.db
        .prepare(`SELECT * FROM tx_intents WHERE idempotency_key = ?`)
        .get(intent.idempotencyKey) as unknown as TxIntentRow | undefined;

      if (existing) {
        if (existing.source_address !== intent.sourceAddress) {
          this.db.exec("ROLLBACK");
          throw new IdempotencyConflictError(
            "Idempotency key is already bound to a different account.",
          );
        }
        if (
          effectiveRequestHash &&
          existing.request_hash &&
          existing.request_hash !== effectiveRequestHash
        ) {
          this.db.exec("ROLLBACK");
          throw new IdempotencyConflictError(
            "Idempotency key reused with conflicting transaction parameters.",
          );
        }
        this.db.exec("COMMIT");
        return mapTxIntentRow(existing);
      }

      const mode: SessionMode = intent.mode ?? "simulated";
      this.db
        .prepare(
          `INSERT INTO tx_intents (
            id, action_type, network, source_address, destination_address,
            source_asset_json, destination_asset_json, amount_stroops,
            max_slippage_bps, memo, state, mode, idempotency_key, request_hash,
            created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          intent.id,
          intent.actionType,
          intent.network,
          intent.sourceAddress,
          intent.destinationAddress,
          JSON.stringify(intent.sourceAsset),
          intent.destinationAsset
            ? JSON.stringify(intent.destinationAsset)
            : null,
          intent.amountStroops,
          intent.maxSlippageBps,
          intent.memo,
          intent.state,
          mode,
          intent.idempotencyKey,
          effectiveRequestHash,
          intent.createdAt,
          intent.updatedAt,
        );

      this.db.exec("COMMIT");
      return { ...intent, mode, requestHash: effectiveRequestHash };
    } catch (err) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // already rolled back
      }
      throw err;
    }
  }

  public getTxIntent(intentId: string): TransactionIntentWithMode | null {
    const row = this.db
      .prepare(`SELECT * FROM tx_intents WHERE id = ?`)
      .get(intentId) as unknown as TxIntentRow | undefined;
    return row ? mapTxIntentRow(row) : null;
  }

  public updateTxIntentState(
    intentId: string,
    nextState: TxLifecycleState,
    nowIso: string = new Date().toISOString(),
  ): TransactionIntentWithMode {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const row = this.db
        .prepare(`SELECT * FROM tx_intents WHERE id = ?`)
        .get(intentId) as unknown as TxIntentRow | undefined;

      if (!row) {
        this.db.exec("ROLLBACK");
        throw new Error(`TransactionIntent "${intentId}" not found.`);
      }

      const currentState = row.state as TxLifecycleState;
      const allowedNext = ALLOWED_TX_INTENT_TRANSITIONS[currentState] ?? [];
      if (!allowedNext.includes(nextState)) {
        this.db.exec("ROLLBACK");
        throw new Error(
          `Illegal TransactionIntent state transition for "${intentId}": ${currentState} -> ${nextState}.`,
        );
      }

      this.db
        .prepare(
          `UPDATE tx_intents SET state = ?, updated_at = ? WHERE id = ?`,
        )
        .run(nextState, nowIso, intentId);

      this.db.exec("COMMIT");
      return {
        ...mapTxIntentRow(row),
        state: nextState,
        updatedAt: nowIso,
      };
    } catch (err) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // already rolled back
      }
      throw err;
    }
  }

  public saveSwapQuote(quote: SwapQuote): SwapQuote {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO tx_quotes (
          id, intent_id, source_asset_json, destination_asset_json,
          source_amount_stroops, expected_dest_amount_stroops, min_dest_amount_stroops,
          price_impact_bps, slippage_bps, route_summary, venue, expires_at,
          raw_quote_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        quote.id,
        quote.intentId,
        JSON.stringify(quote.sourceAsset),
        JSON.stringify(quote.destinationAsset),
        quote.sourceAmountStroops,
        quote.expectedDestAmountStroops,
        quote.minDestAmountStroops,
        quote.priceImpactBps,
        quote.slippageBps,
        quote.routeSummary,
        quote.venue,
        quote.expiresAt,
        quote.rawQuoteJson ? JSON.stringify(quote.rawQuoteJson) : null,
        quote.createdAt,
      );
    return quote;
  }

  public getSwapQuoteByIntent(intentId: string): SwapQuote | null {
    const row = this.db
      .prepare(
        `SELECT * FROM tx_quotes WHERE intent_id = ? ORDER BY created_at DESC LIMIT 1`,
      )
      .get(intentId) as unknown as TxQuoteRow | undefined;
    return row ? mapTxQuoteRow(row) : null;
  }

  public saveRiskReport(report: RiskReport): RiskReport {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO tx_risk_reports (
          id, intent_id, risk_score_bps, severity, flags_json,
          intel_snapshot_json, summary, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        report.id,
        report.intentId,
        report.riskScoreBps,
        report.severity,
        JSON.stringify(report.flags),
        report.intelSnapshot ? JSON.stringify(report.intelSnapshot) : null,
        report.summary,
        report.createdAt,
      );
    return report;
  }

  public getRiskReportByIntent(intentId: string): RiskReport | null {
    const row = this.db
      .prepare(
        `SELECT * FROM tx_risk_reports WHERE intent_id = ? ORDER BY created_at DESC LIMIT 1`,
      )
      .get(intentId) as unknown as TxRiskReportRow | undefined;
    return row ? mapTxRiskReportRow(row) : null;
  }

  public savePolicyVerdict(verdict: PolicyVerdict): PolicyVerdict {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO tx_policy_verdicts (
          id, intent_id, decision, checks_json, reason, policy_snapshot_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        verdict.id,
        verdict.intentId,
        verdict.decision,
        JSON.stringify(verdict.checks),
        verdict.reason,
        JSON.stringify(verdict.policySnapshot),
        verdict.createdAt,
      );
    return verdict;
  }

  public getPolicyVerdictByIntent(intentId: string): PolicyVerdict | null {
    const row = this.db
      .prepare(
        `SELECT * FROM tx_policy_verdicts WHERE intent_id = ? ORDER BY created_at DESC LIMIT 1`,
      )
      .get(intentId) as unknown as TxPolicyVerdictRow | undefined;
    return row ? mapTxPolicyVerdictRow(row) : null;
  }

  public createApprovalRequest(
    approval: ApprovalRequestWithDigest,
  ): ApprovalRequestWithDigest {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO tx_approvals (
          id, intent_id, status, requested_reason, reviewer,
          decision_notes, approval_digest, expires_at, resolved_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        approval.id,
        approval.intentId,
        approval.status,
        approval.requestedReason,
        approval.reviewer,
        approval.decisionNotes,
        approval.approvalDigest ?? null,
        approval.expiresAt,
        approval.resolvedAt,
        approval.createdAt,
      );
    return approval;
  }

  public getApprovalByIntent(
    intentId: string,
  ): ApprovalRequestWithDigest | null {
    const row = this.db
      .prepare(
        `SELECT * FROM tx_approvals WHERE intent_id = ? ORDER BY created_at DESC LIMIT 1`,
      )
      .get(intentId) as unknown as TxApprovalRow | undefined;
    return row ? mapTxApprovalRow(row) : null;
  }

  public getApprovalWithIntentById(
    approvalId: string,
  ): ApprovalWithIntentRecord | null {
    const approvalRow = this.db
      .prepare(`SELECT * FROM tx_approvals WHERE id = ?`)
      .get(approvalId) as unknown as TxApprovalRow | undefined;
    if (!approvalRow) return null;
    const intentRow = this.db
      .prepare(`SELECT * FROM tx_intents WHERE id = ?`)
      .get(approvalRow.intent_id) as unknown as TxIntentRow | undefined;
    if (!intentRow) return null;
    return {
      approval: mapTxApprovalRow(approvalRow),
      intent: mapTxIntentRow(intentRow),
    };
  }

  /**
   * Atomically resolve a PENDING human approval request inside `BEGIN IMMEDIATE`.
   * Prevents double-approval / race conditions and enforces expiration.
   */
  public resolveApprovalAtomic(params: {
    approvalId: string;
    decision: "APPROVED" | "DENIED";
    reviewer: string;
    decisionNotes?: string | null;
    nowIso?: string;
  }): ResolveApprovalResult {
    const nowIso = params.nowIso ?? new Date().toISOString();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const approvalRow = this.db
        .prepare(`SELECT * FROM tx_approvals WHERE id = ?`)
        .get(params.approvalId) as unknown as TxApprovalRow | undefined;

      if (!approvalRow) {
        this.db.exec("ROLLBACK");
        return {
          ok: false,
          reasonCode: "NOT_FOUND",
          reason: `Approval request "${params.approvalId}" not found.`,
        };
      }

      if (approvalRow.status !== "PENDING") {
        if (
          approvalRow.status === "APPROVED" &&
          params.decision === "APPROVED"
        ) {
          const existingExec = this.db
            .prepare(
              `SELECT id FROM tx_executions WHERE intent_id = ? LIMIT 1`,
            )
            .get(approvalRow.intent_id) as { id?: string } | undefined;

          if (!existingExec) {
            const intentRow = this.db
              .prepare(`SELECT * FROM tx_intents WHERE id = ?`)
              .get(approvalRow.intent_id) as unknown as
              | TxIntentRow
              | undefined;

            if (intentRow) {
              this.db.exec("ROLLBACK");
              return {
                ok: false,
                reasonCode: "ALREADY_RESOLVED_NEEDS_RESUME",
                reason:
                  "Approval was granted but execution was interrupted before receipt creation.",
                approval: mapTxApprovalRow(approvalRow),
                intent: mapTxIntentRow(intentRow),
              };
            }
          }
        }

        this.db.exec("ROLLBACK");
        return {
          ok: false,
          reasonCode: "ALREADY_RESOLVED",
          reason: `Approval request "${params.approvalId}" is already ${approvalRow.status}.`,
          approval: mapTxApprovalRow(approvalRow),
        };
      }

      if (Date.parse(approvalRow.expires_at) <= Date.parse(nowIso)) {
        this.db
          .prepare(
            `UPDATE tx_approvals SET status = 'EXPIRED', resolved_at = ? WHERE id = ?`,
          )
          .run(nowIso, params.approvalId);
        this.db
          .prepare(
            `UPDATE tx_intents SET state = 'APPROVAL_EXPIRED', updated_at = ? WHERE id = ?`,
          )
          .run(nowIso, approvalRow.intent_id);
        this.db.exec("COMMIT");
        return {
          ok: false,
          reasonCode: "EXPIRED",
          reason: `Approval request "${params.approvalId}" expired at ${approvalRow.expires_at}.`,
          approval: {
            ...mapTxApprovalRow(approvalRow),
            status: "EXPIRED",
            resolvedAt: nowIso,
          },
        };
      }

      const nextIntentState: TxLifecycleState =
        params.decision === "APPROVED"
          ? "HUMAN_APPROVAL_GRANTED"
          : "HUMAN_APPROVAL_DENIED";
      const notes = params.decisionNotes ?? null;

      this.db
        .prepare(
          `UPDATE tx_approvals
           SET status = ?, reviewer = ?, decision_notes = ?, resolved_at = ?
           WHERE id = ?`,
        )
        .run(params.decision, params.reviewer, notes, nowIso, params.approvalId);

      this.db
        .prepare(
          `UPDATE tx_intents SET state = ?, updated_at = ? WHERE id = ?`,
        )
        .run(nextIntentState, nowIso, approvalRow.intent_id);

      const intentRow = this.db
        .prepare(`SELECT * FROM tx_intents WHERE id = ?`)
        .get(approvalRow.intent_id) as unknown as TxIntentRow;

      this.db.exec("COMMIT");

      return {
        ok: true,
        approval: {
          ...mapTxApprovalRow(approvalRow),
          status: params.decision,
          reviewer: params.reviewer,
          decisionNotes: notes,
          resolvedAt: nowIso,
        },
        intent: mapTxIntentRow(intentRow),
      };
    } catch (err) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // already rolled back
      }
      throw err;
    }
  }

  public saveExecutionReceipt(
    receipt: ExecutionReceiptWithSaga,
  ): ExecutionReceiptWithSaga {
    this.db
      .prepare(
        `INSERT INTO tx_executions (
          id, intent_id, status, transaction_hash, ledger_sequence,
          fee_charged_stroops, executed_amount_stroops, error_message,
          settlement_stage, funding_tx_hash, swap_tx_hash, delivery_tx_hash,
          refund_tx_hash, recovery_notes, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          intent_id = excluded.intent_id,
          status = excluded.status,
          transaction_hash = excluded.transaction_hash,
          ledger_sequence = excluded.ledger_sequence,
          fee_charged_stroops = excluded.fee_charged_stroops,
          executed_amount_stroops = excluded.executed_amount_stroops,
          error_message = excluded.error_message,
          settlement_stage = COALESCE(excluded.settlement_stage, tx_executions.settlement_stage),
          funding_tx_hash = COALESCE(excluded.funding_tx_hash, tx_executions.funding_tx_hash),
          swap_tx_hash = COALESCE(excluded.swap_tx_hash, tx_executions.swap_tx_hash),
          delivery_tx_hash = COALESCE(excluded.delivery_tx_hash, tx_executions.delivery_tx_hash),
          refund_tx_hash = COALESCE(excluded.refund_tx_hash, tx_executions.refund_tx_hash),
          recovery_notes = COALESCE(excluded.recovery_notes, tx_executions.recovery_notes)`,
      )
      .run(
        receipt.id,
        receipt.intentId,
        receipt.status,
        receipt.transactionHash,
        receipt.ledgerSequence,
        receipt.feeChargedStroops,
        receipt.executedAmountStroops,
        receipt.errorMessage,
        receipt.settlementStage ?? null,
        receipt.fundingTxHash ?? null,
        receipt.swapTxHash ?? null,
        receipt.deliveryTxHash ?? null,
        receipt.refundTxHash ?? null,
        receipt.recoveryNotes ?? null,
        receipt.createdAt,
      );
    return receipt;
  }

  public getExecutionReceiptByIntent(
    intentId: string,
  ): ExecutionReceiptWithSaga | null {
    const row = this.db
      .prepare(
        `SELECT * FROM tx_executions WHERE intent_id = ? ORDER BY created_at DESC LIMIT 1`,
      )
      .get(intentId) as unknown as TxExecutionRow | undefined;
    return row ? mapTxExecutionRow(row) : null;
  }

  public updateExecutionSettlementStage(
    executionId: string,
    stage: SettlementStage,
    patch: {
      status?: ExecutionReceipt["status"];
      transactionHash?: string | null;
      ledgerSequence?: number | null;
      feeChargedStroops?: string | null;
      fundingTxHash?: string | null;
      swapTxHash?: string | null;
      deliveryTxHash?: string | null;
      refundTxHash?: string | null;
      recoveryNotes?: string | null;
      errorMessage?: string | null;
    } = {},
  ): ExecutionReceiptWithSaga | null {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const existing = this.db
        .prepare(`SELECT * FROM tx_executions WHERE id = ?`)
        .get(executionId) as unknown as TxExecutionRow | undefined;

      if (!existing) {
        this.db.exec("ROLLBACK");
        return null;
      }

      const nextStatus = patch.status ?? existing.status;
      const nextTxHash =
        patch.transactionHash !== undefined
          ? patch.transactionHash
          : existing.transaction_hash;
      const nextLedger =
        patch.ledgerSequence !== undefined
          ? patch.ledgerSequence
          : existing.ledger_sequence;
      const nextFee =
        patch.feeChargedStroops !== undefined
          ? patch.feeChargedStroops
          : existing.fee_charged_stroops;
      const nextFundingHash =
        patch.fundingTxHash !== undefined
          ? patch.fundingTxHash
          : (existing.funding_tx_hash ?? null);
      const nextSwapHash =
        patch.swapTxHash !== undefined
          ? patch.swapTxHash
          : (existing.swap_tx_hash ?? null);
      const nextDeliveryHash =
        patch.deliveryTxHash !== undefined
          ? patch.deliveryTxHash
          : (existing.delivery_tx_hash ?? null);
      const nextRefundHash =
        patch.refundTxHash !== undefined
          ? patch.refundTxHash
          : (existing.refund_tx_hash ?? null);
      const nextRecoveryNotes =
        patch.recoveryNotes !== undefined
          ? patch.recoveryNotes
          : (existing.recovery_notes ?? null);
      const nextError =
        patch.errorMessage !== undefined
          ? patch.errorMessage
          : existing.error_message;

      this.db
        .prepare(
          `UPDATE tx_executions
           SET status = ?,
               transaction_hash = ?,
               ledger_sequence = ?,
               fee_charged_stroops = ?,
               settlement_stage = ?,
               funding_tx_hash = ?,
               swap_tx_hash = ?,
               delivery_tx_hash = ?,
               refund_tx_hash = ?,
               recovery_notes = ?,
               error_message = ?
           WHERE id = ?`,
        )
        .run(
          nextStatus,
          nextTxHash,
          nextLedger,
          nextFee,
          stage,
          nextFundingHash,
          nextSwapHash,
          nextDeliveryHash,
          nextRefundHash,
          nextRecoveryNotes,
          nextError,
          executionId,
        );

      const updated = this.db
        .prepare(`SELECT * FROM tx_executions WHERE id = ?`)
        .get(executionId) as unknown as TxExecutionRow;

      this.db.exec("COMMIT");
      return mapTxExecutionRow(updated);
    } catch (err) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // already rolled back
      }
      throw err;
    }
  }

  public listUnresolvedExecutions(
    smartAccountId?: string,
  ): ExecutionReceiptWithSaga[] {
    const cleanAccount = smartAccountId?.trim();
    const rows = (
      cleanAccount
        ? this.db
            .prepare(
              `SELECT e.*
               FROM tx_executions e
               JOIN tx_intents i ON i.id = e.intent_id
               WHERE i.source_address = ?
                 AND (
                   e.status = 'SUBMITTED'
                   OR e.settlement_stage IN (
                     'AUTHORIZED',
                     'SUBMITTED_UNKNOWN',
                     'FUNDING_PENDING',
                     'FUNDING_CONFIRMED',
                     'SWAP_PENDING',
                     'SWAP_CONFIRMED',
                     'DELIVERY_PENDING',
                     'REFUND_PENDING',
                     'RECOVERY_REQUIRED'
                   )
                 )
               ORDER BY e.created_at ASC`,
            )
            .all(cleanAccount)
        : this.db
            .prepare(
              `SELECT * FROM tx_executions
               WHERE status = 'SUBMITTED'
                  OR settlement_stage IN (
                    'AUTHORIZED',
                    'SUBMITTED_UNKNOWN',
                    'FUNDING_PENDING',
                    'FUNDING_CONFIRMED',
                    'SWAP_PENDING',
                    'SWAP_CONFIRMED',
                    'DELIVERY_PENDING',
                    'REFUND_PENDING',
                    'RECOVERY_REQUIRED'
                  )
               ORDER BY created_at ASC`,
            )
            .all()
    ) as unknown as TxExecutionRow[];

    return rows.map(mapTxExecutionRow);
  }

  public listActivityIntents(
    limit = 50,
    smartAccountId?: string,
  ): ActivityIntentBundle[] {
    const cleanAccount = smartAccountId?.trim();
    const rows = (
      cleanAccount
        ? this.db
            .prepare(
              `SELECT * FROM tx_intents
               WHERE source_address = ?
               ORDER BY created_at DESC
               LIMIT ?`,
            )
            .all(cleanAccount, limit)
        : this.db
            .prepare(
              `SELECT * FROM tx_intents
               ORDER BY created_at DESC
               LIMIT ?`,
            )
            .all(limit)
    ) as unknown as TxIntentRow[];

    if (rows.length === 0) {
      return [];
    }

    const intents = rows.map(mapTxIntentRow);
    const intentIds = intents.map((i) => i.id);
    const placeholders = intentIds.map(() => "?").join(", ");

    const quoteMap = new Map<string, SwapQuote>();
    const quoteRows = this.db
      .prepare(
        `SELECT * FROM tx_quotes
         WHERE intent_id IN (${placeholders})
         ORDER BY created_at DESC`,
      )
      .all(...intentIds) as unknown as TxQuoteRow[];
    for (const r of quoteRows) {
      if (!quoteMap.has(r.intent_id)) {
        quoteMap.set(r.intent_id, mapTxQuoteRow(r));
      }
    }

    const riskMap = new Map<string, RiskReport>();
    const riskRows = this.db
      .prepare(
        `SELECT * FROM tx_risk_reports
         WHERE intent_id IN (${placeholders})
         ORDER BY created_at DESC`,
      )
      .all(...intentIds) as unknown as TxRiskReportRow[];
    for (const r of riskRows) {
      if (!riskMap.has(r.intent_id)) {
        riskMap.set(r.intent_id, mapTxRiskReportRow(r));
      }
    }

    const verdictMap = new Map<string, PolicyVerdict>();
    const verdictRows = this.db
      .prepare(
        `SELECT * FROM tx_policy_verdicts
         WHERE intent_id IN (${placeholders})
         ORDER BY created_at DESC`,
      )
      .all(...intentIds) as unknown as TxPolicyVerdictRow[];
    for (const r of verdictRows) {
      if (!verdictMap.has(r.intent_id)) {
        verdictMap.set(r.intent_id, mapTxPolicyVerdictRow(r));
      }
    }

    const approvalMap = new Map<string, ApprovalRequestWithDigest>();
    const approvalRows = this.db
      .prepare(
        `SELECT * FROM tx_approvals
         WHERE intent_id IN (${placeholders})
         ORDER BY created_at DESC`,
      )
      .all(...intentIds) as unknown as TxApprovalRow[];
    for (const r of approvalRows) {
      if (!approvalMap.has(r.intent_id)) {
        approvalMap.set(r.intent_id, mapTxApprovalRow(r));
      }
    }

    const executionMap = new Map<string, ExecutionReceiptWithSaga>();
    const executionRows = this.db
      .prepare(
        `SELECT * FROM tx_executions
         WHERE intent_id IN (${placeholders})
         ORDER BY created_at DESC`,
      )
      .all(...intentIds) as unknown as TxExecutionRow[];
    for (const r of executionRows) {
      if (!executionMap.has(r.intent_id)) {
        executionMap.set(r.intent_id, mapTxExecutionRow(r));
      }
    }

    return intents.map((intent) => ({
      intent,
      quote: quoteMap.get(intent.id) ?? null,
      riskReport: riskMap.get(intent.id) ?? null,
      policyVerdict: verdictMap.get(intent.id) ?? null,
      approval: approvalMap.get(intent.id) ?? null,
      execution: executionMap.get(intent.id) ?? null,
    }));
  }

  public listApprovalRequests(
    options?:
      | {
          status?: ApprovalStatus;
          smartAccountId?: string;
          limit?: number;
        }
      | string,
  ): ApprovalWithIntentRecord[] {
    const normalized =
      typeof options === "string"
        ? { smartAccountId: options }
        : (options ?? {});
    const cleanAccount = normalized.smartAccountId?.trim();
    const limit = normalized.limit ?? 50;

    const conditions: string[] = [];
    const args: Array<string | number> = [];

    if (normalized.status) {
      conditions.push("a.status = ?");
      args.push(normalized.status);
    }
    if (cleanAccount) {
      conditions.push("i.source_address = ?");
      args.push(cleanAccount);
    }

    const whereClause =
      conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    args.push(limit);

    const rows = this.db
      .prepare(
        `SELECT
           a.id AS a_id,
           a.intent_id AS a_intent_id,
           a.status AS a_status,
           a.requested_reason AS a_requested_reason,
           a.reviewer AS a_reviewer,
           a.decision_notes AS a_decision_notes,
           a.approval_digest AS a_approval_digest,
           a.expires_at AS a_expires_at,
           a.resolved_at AS a_resolved_at,
           a.created_at AS a_created_at,
           i.id AS i_id,
           i.action_type AS i_action_type,
           i.network AS i_network,
           i.source_address AS i_source_address,
           i.destination_address AS i_destination_address,
           i.source_asset_json AS i_source_asset_json,
           i.destination_asset_json AS i_destination_asset_json,
           i.amount_stroops AS i_amount_stroops,
           i.max_slippage_bps AS i_max_slippage_bps,
           i.memo AS i_memo,
           i.state AS i_state,
           i.mode AS i_mode,
           i.idempotency_key AS i_idempotency_key,
           i.request_hash AS i_request_hash,
           i.created_at AS i_created_at,
           i.updated_at AS i_updated_at
         FROM tx_approvals a
         JOIN tx_intents i ON i.id = a.intent_id
         ${whereClause}
         ORDER BY a.created_at DESC
         LIMIT ?`,
      )
      .all(...args) as Array<Record<string, unknown>>;

    return rows.map((r) => ({
      approval: mapTxApprovalRow({
        id: r.a_id as string,
        intent_id: r.a_intent_id as string,
        status: r.a_status as string,
        requested_reason: r.a_requested_reason as string,
        reviewer: (r.a_reviewer as string | null) ?? null,
        decision_notes: (r.a_decision_notes as string | null) ?? null,
        approval_digest: (r.a_approval_digest as string | null) ?? null,
        expires_at: r.a_expires_at as string,
        resolved_at: (r.a_resolved_at as string | null) ?? null,
        created_at: r.a_created_at as string,
      }),
      intent: mapTxIntentRow({
        id: r.i_id as string,
        action_type: r.i_action_type as string,
        network: r.i_network as string,
        source_address: r.i_source_address as string,
        destination_address: (r.i_destination_address as string | null) ?? null,
        source_asset_json: r.i_source_asset_json as string,
        destination_asset_json:
          (r.i_destination_asset_json as string | null) ?? null,
        amount_stroops: r.i_amount_stroops as string,
        max_slippage_bps: (r.i_max_slippage_bps as number | null) ?? null,
        memo: (r.i_memo as string | null) ?? null,
        state: r.i_state as string,
        mode: (r.i_mode as string | null) ?? null,
        idempotency_key: r.i_idempotency_key as string,
        request_hash: (r.i_request_hash as string | null) ?? null,
        created_at: r.i_created_at as string,
        updated_at: r.i_updated_at as string,
      }),
    }));
  }

  public getPolicyConfig(smartAccountId?: string): PolicyConfig {
    const cleanAccount = smartAccountId?.trim();
    if (cleanAccount) {
      const scopedRaw = this.getSetting(`policy_config:${cleanAccount}`);
      if (scopedRaw) {
        try {
          const parsed = JSON.parse(scopedRaw) as PolicyConfig;
          if (parsed && typeof parsed.dailyCapStroops === "string") {
            return parsed;
          }
        } catch {
          // fall through to global defaults
        }
      }
    }

    const row = this.db
      .prepare(`SELECT * FROM policy_config WHERE id = 'default'`)
      .get() as unknown as PolicyConfigRow | undefined;

    if (!row) {
      return {
        ...DEFAULT_POLICY_CONFIG,
        updatedAt: new Date().toISOString(),
      };
    }

    return mapPolicyConfigRow(row);
  }

  public upsertPolicyConfig(
    patch: Partial<Omit<PolicyConfig, "id" | "updatedAt">>,
    nowIso: string = new Date().toISOString(),
    smartAccountId?: string,
  ): PolicyConfig {
    const cleanAccount = smartAccountId?.trim();
    const current = this.getPolicyConfig(cleanAccount);
    const next: PolicyConfig = {
      id: cleanAccount ? `account:${cleanAccount}` : "default",
      dailyCapStroops: patch.dailyCapStroops ?? current.dailyCapStroops,
      perTxCapStroops: patch.perTxCapStroops ?? current.perTxCapStroops,
      humanApprovalThresholdStroops:
        patch.humanApprovalThresholdStroops ??
        current.humanApprovalThresholdStroops,
      maxSlippageBps: patch.maxSlippageBps ?? current.maxSlippageBps,
      blockClawbackAssets:
        patch.blockClawbackAssets ?? current.blockClawbackAssets,
      requireVerifiedTomlForUnknown:
        patch.requireVerifiedTomlForUnknown ??
        current.requireVerifiedTomlForUnknown,
      updatedAt: nowIso,
    };

    if (cleanAccount) {
      this.setSetting(`policy_config:${cleanAccount}`, JSON.stringify(next));
      return next;
    }

    this.db
      .prepare(
        `INSERT INTO policy_config (
          id, daily_cap_stroops, per_tx_cap_stroops,
          human_approval_threshold_stroops, max_slippage_bps,
          block_clawback_assets, require_verified_toml_for_unknown, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          daily_cap_stroops = excluded.daily_cap_stroops,
          per_tx_cap_stroops = excluded.per_tx_cap_stroops,
          human_approval_threshold_stroops = excluded.human_approval_threshold_stroops,
          max_slippage_bps = excluded.max_slippage_bps,
          block_clawback_assets = excluded.block_clawback_assets,
          require_verified_toml_for_unknown = excluded.require_verified_toml_for_unknown,
          updated_at = excluded.updated_at`,
      )
      .run(
        next.id,
        next.dailyCapStroops,
        next.perTxCapStroops,
        next.humanApprovalThresholdStroops,
        next.maxSlippageBps,
        next.blockClawbackAssets ? 1 : 0,
        next.requireVerifiedTomlForUnknown ? 1 : 0,
        next.updatedAt,
      );

    return next;
  }

  public getDailyExecutedStroops(
    sinceIso: string,
    smartAccountId?: string,
    options?: DailyExecutedStroopsOptions,
  ): string {
    const cleanAccount = smartAccountId?.trim();
    const conditions: string[] = [
      "e.status IN ('SUBMITTED', 'CONFIRMED')",
      "e.created_at >= ?",
    ];
    const args: string[] = [sinceIso];

    if (cleanAccount) {
      conditions.push("i.source_address = ?");
      args.push(cleanAccount);
    }
    if (options?.mode) {
      conditions.push("i.mode = ?");
      args.push(options.mode);
    }
    const cleanSac = options?.assetSacContractId?.trim();
    const cleanCode = options?.assetCode?.trim();
    if (cleanSac) {
      conditions.push(
        "json_extract(i.source_asset_json, '$.sacContractId') = ?",
      );
      args.push(cleanSac);
    } else if (cleanCode) {
      conditions.push("json_extract(i.source_asset_json, '$.code') = ?");
      args.push(cleanCode);
    }

    const rows = this.db
      .prepare(
        `SELECT e.executed_amount_stroops
         FROM tx_executions e
         JOIN tx_intents i ON i.id = e.intent_id
         WHERE ${conditions.join(" AND ")}`,
      )
      .all(...args) as Array<{ executed_amount_stroops: string }>;

    let total = 0n;
    for (const r of rows) {
      total += BigInt(r.executed_amount_stroops);
    }
    return total.toString();
  }

  /**
   * Atomically reserve daily spend capacity in `tx_executions` inside `BEGIN IMMEDIATE`
   * before submitting a transaction, preventing concurrent TOCTOU daily-cap overspend.
   */
  public reserveDailySpendAtomic(params: {
    intentId: string;
    amountStroops: string;
    dailyCapStroops: string;
    sinceIso: string;
    smartAccountId?: string;
    mode?: SessionMode;
    assetSacContractId?: string | null;
    assetCode?: string | null;
    onChainSpentStroops?: string;
    nowIso?: string;
  }):
    | { ok: true; executionId: string }
    | { ok: false; reason: string; dailySpentStroops: string } {
    const nowIso = params.nowIso ?? new Date().toISOString();
    const amount = BigInt(params.amountStroops);
    const cap = BigInt(params.dailyCapStroops);
    const cleanAccount = params.smartAccountId?.trim();
    const cleanSac = params.assetSacContractId?.trim();
    const cleanCode = params.assetCode?.trim();

    this.db.exec("BEGIN IMMEDIATE");
    try {
      const conditions: string[] = [
        "e.status IN ('SUBMITTED', 'CONFIRMED')",
        "e.created_at >= ?",
      ];
      const args: string[] = [params.sinceIso];

      if (cleanAccount) {
        conditions.push("i.source_address = ?");
        args.push(cleanAccount);
      }
      if (params.mode) {
        conditions.push("i.mode = ?");
        args.push(params.mode);
      }
      if (cleanSac) {
        conditions.push(
          "json_extract(i.source_asset_json, '$.sacContractId') = ?",
        );
        args.push(cleanSac);
      } else if (cleanCode) {
        conditions.push("json_extract(i.source_asset_json, '$.code') = ?");
        args.push(cleanCode);
      }

      const rows = this.db
        .prepare(
          `SELECT e.executed_amount_stroops
           FROM tx_executions e
           JOIN tx_intents i ON i.id = e.intent_id
           WHERE ${conditions.join(" AND ")}`,
        )
        .all(...args) as Array<{ executed_amount_stroops: string }>;

      let dbSpent = 0n;
      for (const r of rows) {
        dbSpent += BigInt(r.executed_amount_stroops);
      }
      const onChainSpent = params.onChainSpentStroops
        ? BigInt(params.onChainSpentStroops)
        : 0n;
      const effectiveSpent = onChainSpent > dbSpent ? onChainSpent : dbSpent;

      if (effectiveSpent + amount > cap) {
        this.db.exec("ROLLBACK");
        return {
          ok: false,
          reason: `Daily spend cap exceeded: ${effectiveSpent.toString()} + ${amount.toString()} > ${cap.toString()} stroops.`,
          dailySpentStroops: effectiveSpent.toString(),
        };
      }

      const executionId = `exec_${randomUUID().slice(0, 12)}`;
      this.db
        .prepare(
          `INSERT INTO tx_executions (
            id, intent_id, status, transaction_hash, ledger_sequence,
            fee_charged_stroops, executed_amount_stroops, error_message, created_at
          ) VALUES (?, ?, 'SUBMITTED', NULL, NULL, NULL, ?, NULL, ?)`,
        )
        .run(executionId, params.intentId, amount.toString(), nowIso);

      this.db.exec("COMMIT");
      return { ok: true, executionId };
    } catch (err) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // already rolled back
      }
      throw err;
    }
  }

  /**
   * Guarded release of a daily-spend reservation in `tx_executions`.
   * NEVER releases daily spend if submission outcome is unknown (`SUBMITTED_UNKNOWN`),
   * if funds already moved on-chain (`FUNDING_CONFIRMED` or later), or if the execution
   * is already `CONFIRMED` / `FAILED` / `CANCELLED`.
   */
  public releaseFailedExecution(
    executionId: string,
    errorMessage: string,
  ): boolean {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const res = this.db
        .prepare(
          `UPDATE tx_executions
           SET status = 'FAILED',
               executed_amount_stroops = '0',
               error_message = ?,
               settlement_stage = COALESCE(settlement_stage, 'FAILED_BEFORE_FUNDS_MOVED')
           WHERE id = ?
             AND status = 'SUBMITTED'
             AND (settlement_stage IS NULL OR settlement_stage = 'FAILED_BEFORE_FUNDS_MOVED')`,
        )
        .run(errorMessage, executionId);
      this.db.exec("COMMIT");
      return Number(res.changes ?? 0) > 0;
    } catch (err) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // already rolled back
      }
      throw err;
    }
  }

  public purgeLegacyB2BRegistryEntries(): number {
    const res = this.db
      .prepare(
        `DELETE FROM address_registry
         WHERE address IN ('orion-components', 'aurora-biomed', 'vanguard-optics', 'helios-logistics', 'nexus-semiconductor', 'apex-freight')`,
      )
      .run();
    return Number(res.changes ?? 0);
  }

  public upsertUserSmartAccount(params: {
    smartAccountId: string;
    ownerPublicKey?: string;
    ruleAttached?: boolean;
    authType?: "freighter" | "passkey";
    credentialId?: string | null;
    passkeyPublicKeyHex?: string | null;
    agentPublicKey?: string | null;
    deployStatus?: SmartAccountDeployStatus;
    authenticatorCounter?: number;
    createdAt?: string;
  }): UserSmartAccountRecord {
    const nowIso = params.createdAt ?? new Date().toISOString();
    const ruleAttachedInt = params.ruleAttached ? 1 : 0;
    const authType = params.authType ?? "freighter";
    const deployStatus: SmartAccountDeployStatus =
      params.deployStatus ?? "CONFIRMED";
    const authenticatorCounter =
      typeof params.authenticatorCounter === "number" &&
      Number.isInteger(params.authenticatorCounter) &&
      params.authenticatorCounter >= 0
        ? params.authenticatorCounter
        : 0;

    let normalizedCredentialId: string | null = null;
    if (params.credentialId) {
      const canon = canonicalizeBase64Url(params.credentialId);
      if (!canon) {
        throw new Error("Invalid credentialId format (must be valid base64url).");
      }
      normalizedCredentialId = canon;
    }

    // NEVER store the server agent key as owner_public_key for passkey accounts
    const rawOwner = params.ownerPublicKey?.trim() ?? "";
    const ownerPublicKey =
      authType === "passkey"
        ? ""
        : rawOwner;

    const passkeyPublicKeyHex = params.passkeyPublicKeyHex?.trim() || null;
    const agentPublicKey = params.agentPublicKey?.trim() || null;

    this.db
      .prepare(
        `INSERT INTO user_smart_accounts (
          smart_account_id, owner_public_key, rule_attached, auth_type,
          credential_id, passkey_public_key_hex, agent_public_key,
          deploy_status, authenticator_counter, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(smart_account_id) DO UPDATE SET
          rule_attached = MAX(user_smart_accounts.rule_attached, excluded.rule_attached),
          deploy_status = CASE
            WHEN ? IS NOT NULL THEN excluded.deploy_status
            ELSE user_smart_accounts.deploy_status
          END,
          passkey_public_key_hex = COALESCE(
            user_smart_accounts.passkey_public_key_hex,
            excluded.passkey_public_key_hex
          ),
          agent_public_key = COALESCE(
            excluded.agent_public_key,
            user_smart_accounts.agent_public_key
          ),
          authenticator_counter = MAX(
            user_smart_accounts.authenticator_counter,
            excluded.authenticator_counter
          ),
          credential_id = COALESCE(
            user_smart_accounts.credential_id,
            excluded.credential_id
          )`,
      )
      .run(
        params.smartAccountId,
        ownerPublicKey,
        ruleAttachedInt,
        authType,
        normalizedCredentialId,
        passkeyPublicKeyHex,
        agentPublicKey,
        deployStatus,
        authenticatorCounter,
        nowIso,
        params.deployStatus ?? null,
      );

    const row = this.db
      .prepare(
        `SELECT smart_account_id, owner_public_key, rule_attached, auth_type,
                credential_id, passkey_public_key_hex, agent_public_key,
                deploy_status, authenticator_counter, created_at
         FROM user_smart_accounts
         WHERE smart_account_id = ?`,
      )
      .get(params.smartAccountId) as unknown as UserSmartAccountRow;

    return mapUserSmartAccountRow(row);
  }

  public registerPendingUserSmartAccount(params: {
    smartAccountId: string;
    authType: "freighter" | "passkey";
    ownerPublicKey?: string;
    credentialId?: string | null;
    passkeyPublicKeyHex?: string | null;
    agentPublicKey?: string | null;
    createdAt?: string;
  }): UserSmartAccountRecord {
    return this.upsertUserSmartAccount({
      smartAccountId: params.smartAccountId,
      ownerPublicKey:
        params.authType === "passkey" ? "" : (params.ownerPublicKey ?? ""),
      ruleAttached: false,
      authType: params.authType,
      credentialId: params.credentialId ?? null,
      passkeyPublicKeyHex: params.passkeyPublicKeyHex ?? null,
      agentPublicKey: params.agentPublicKey ?? null,
      deployStatus: "PENDING",
      authenticatorCounter: 0,
      createdAt: params.createdAt,
    });
  }

  public finalizeUserSmartAccount(params: {
    smartAccountId: string;
    deployStatus: "CONFIRMED" | "FAILED";
    ruleAttached?: boolean;
    agentPublicKey?: string | null;
    passkeyPublicKeyHex?: string | null;
  }): UserSmartAccountRecord | null {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const existing = this.db
        .prepare(
          `SELECT smart_account_id, owner_public_key, rule_attached, auth_type,
                  credential_id, passkey_public_key_hex, agent_public_key,
                  deploy_status, authenticator_counter, created_at
           FROM user_smart_accounts
           WHERE smart_account_id = ?`,
        )
        .get(params.smartAccountId) as unknown as
        | UserSmartAccountRow
        | undefined;

      if (!existing) {
        this.db.exec("ROLLBACK");
        return null;
      }

      const nextRuleAttached =
        params.ruleAttached !== undefined
          ? Math.max(existing.rule_attached, params.ruleAttached ? 1 : 0)
          : existing.rule_attached;
      const nextAgentKey =
        params.agentPublicKey?.trim() || existing.agent_public_key || null;
      const nextPasskeyHex =
        existing.passkey_public_key_hex ||
        params.passkeyPublicKeyHex?.trim() ||
        null;

      this.db
        .prepare(
          `UPDATE user_smart_accounts
           SET deploy_status = ?,
               rule_attached = ?,
               agent_public_key = ?,
               passkey_public_key_hex = ?
           WHERE smart_account_id = ?`,
        )
        .run(
          params.deployStatus,
          nextRuleAttached,
          nextAgentKey,
          nextPasskeyHex,
          params.smartAccountId,
        );

      const updated = this.db
        .prepare(
          `SELECT smart_account_id, owner_public_key, rule_attached, auth_type,
                  credential_id, passkey_public_key_hex, agent_public_key,
                  deploy_status, authenticator_counter, created_at
           FROM user_smart_accounts
           WHERE smart_account_id = ?`,
        )
        .get(params.smartAccountId) as unknown as UserSmartAccountRow;

      this.db.exec("COMMIT");
      return mapUserSmartAccountRow(updated);
    } catch (err) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // already rolled back
      }
      throw err;
    }
  }

  public updatePasskeyCounter(
    smartAccountId: string,
    newCounter: number,
  ): UserSmartAccountRecord | null {
    if (!Number.isInteger(newCounter) || newCounter < 0) {
      throw new Error(
        `Invalid passkey authenticator counter: ${String(newCounter)}`,
      );
    }

    this.db.exec("BEGIN IMMEDIATE");
    try {
      const existing = this.db
        .prepare(
          `SELECT smart_account_id, owner_public_key, rule_attached, auth_type,
                  credential_id, passkey_public_key_hex, agent_public_key,
                  deploy_status, authenticator_counter, created_at
           FROM user_smart_accounts
           WHERE smart_account_id = ? AND auth_type = 'passkey'`,
        )
        .get(smartAccountId) as unknown as UserSmartAccountRow | undefined;

      if (!existing) {
        this.db.exec("ROLLBACK");
        return null;
      }

      const prevCounter = Number(existing.authenticator_counter ?? 0);
      if (prevCounter > 0 && newCounter <= prevCounter) {
        this.db.exec("ROLLBACK");
        throw new Error(
          `Passkey authenticator counter regression detected for "${smartAccountId}" (stored=${prevCounter}, received=${newCounter}).`,
        );
      }

      this.db
        .prepare(
          `UPDATE user_smart_accounts
           SET authenticator_counter = ?
           WHERE smart_account_id = ? AND auth_type = 'passkey'`,
        )
        .run(newCounter, smartAccountId);

      const updated = this.db
        .prepare(
          `SELECT smart_account_id, owner_public_key, rule_attached, auth_type,
                  credential_id, passkey_public_key_hex, agent_public_key,
                  deploy_status, authenticator_counter, created_at
           FROM user_smart_accounts
           WHERE smart_account_id = ?`,
        )
        .get(smartAccountId) as unknown as UserSmartAccountRow;

      this.db.exec("COMMIT");
      return mapUserSmartAccountRow(updated);
    } catch (err) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // already rolled back
      }
      throw err;
    }
  }

  public recoverPasskeySmartAccount(params: {
    smartAccountId: string;
    credentialId: string;
    passkeyPublicKeyHex: string;
    agentPublicKey?: string | null;
    ruleAttached?: boolean;
    deployStatus?: SmartAccountDeployStatus;
    createdAt?: string;
  }): UserSmartAccountRecord {
    const canonCred = canonicalizeBase64Url(params.credentialId);
    if (!canonCred) {
      throw new Error("Invalid credentialId format for passkey recovery.");
    }
    const cleanPubKeyHex = params.passkeyPublicKeyHex.trim();
    if (!cleanPubKeyHex) {
      throw new Error("passkeyPublicKeyHex is required for passkey recovery.");
    }
    const nowIso = params.createdAt ?? new Date().toISOString();
    const deployStatus: SmartAccountDeployStatus =
      params.deployStatus ?? "CONFIRMED";
    const ruleAttachedInt = params.ruleAttached === false ? 0 : 1;
    const agentPublicKey = params.agentPublicKey?.trim() || null;

    this.db.exec("BEGIN IMMEDIATE");
    try {
      const existing = this.db
        .prepare(
          `SELECT smart_account_id, auth_type FROM user_smart_accounts WHERE smart_account_id = ?`,
        )
        .get(params.smartAccountId) as unknown as
        | { smart_account_id: string; auth_type: string }
        | undefined;

      if (existing && existing.auth_type !== "passkey") {
        this.db.exec("ROLLBACK");
        throw new Error(
          `Cannot recover smart account "${params.smartAccountId}" as passkey: account is registered as "${existing.auth_type}".`,
        );
      }

      this.db
        .prepare(
          `INSERT INTO user_smart_accounts (
            smart_account_id, owner_public_key, rule_attached, auth_type,
            credential_id, passkey_public_key_hex, agent_public_key,
            deploy_status, authenticator_counter, created_at
          ) VALUES (?, '', ?, 'passkey', ?, ?, ?, ?, 0, ?)
          ON CONFLICT(smart_account_id) DO UPDATE SET
            credential_id = COALESCE(user_smart_accounts.credential_id, excluded.credential_id),
            passkey_public_key_hex = COALESCE(user_smart_accounts.passkey_public_key_hex, excluded.passkey_public_key_hex),
            agent_public_key = COALESCE(excluded.agent_public_key, user_smart_accounts.agent_public_key),
            rule_attached = MAX(user_smart_accounts.rule_attached, excluded.rule_attached),
            deploy_status = excluded.deploy_status`,
        )
        .run(
          params.smartAccountId,
          ruleAttachedInt,
          canonCred,
          cleanPubKeyHex,
          agentPublicKey,
          deployStatus,
          nowIso,
        );

      const row = this.db
        .prepare(
          `SELECT smart_account_id, owner_public_key, rule_attached, auth_type,
                  credential_id, passkey_public_key_hex, agent_public_key,
                  deploy_status, authenticator_counter, created_at
           FROM user_smart_accounts
           WHERE smart_account_id = ?`,
        )
        .get(params.smartAccountId) as unknown as UserSmartAccountRow;

      this.db.exec("COMMIT");
      return mapUserSmartAccountRow(row);
    } catch (err) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // already rolled back
      }
      throw err;
    }
  }

  public listUserSmartAccountsByOwner(
    ownerPublicKey: string,
  ): UserSmartAccountRecord[] {
    const cleanOwner = ownerPublicKey.trim();
    if (!cleanOwner) {
      return [];
    }
    const rows = this.db
      .prepare(
        `SELECT smart_account_id, owner_public_key, rule_attached, auth_type,
                credential_id, passkey_public_key_hex, agent_public_key,
                deploy_status, authenticator_counter, created_at
         FROM user_smart_accounts
         WHERE owner_public_key = ?
           AND auth_type = 'freighter'
         ORDER BY created_at DESC`,
      )
      .all(cleanOwner) as unknown as UserSmartAccountRow[];

    return rows.map(mapUserSmartAccountRow);
  }

  public getUserSmartAccountByCredentialId(
    credentialId: string,
  ): UserSmartAccountRecord | null {
    const canonical = canonicalizeBase64Url(credentialId);
    if (!canonical) {
      return null;
    }
    const row = this.db
      .prepare(
        `SELECT smart_account_id, owner_public_key, rule_attached, auth_type,
                credential_id, passkey_public_key_hex, agent_public_key,
                deploy_status, authenticator_counter, created_at
         FROM user_smart_accounts
         WHERE credential_id = ?
         ORDER BY created_at DESC
         LIMIT 1`,
      )
      .get(canonical) as unknown as UserSmartAccountRow | undefined;

    return row ? mapUserSmartAccountRow(row) : null;
  }

  public getUserSmartAccount(
    smartAccountId: string,
  ): UserSmartAccountRecord | null {
    const row = this.db
      .prepare(
        `SELECT smart_account_id, owner_public_key, rule_attached, auth_type,
                credential_id, passkey_public_key_hex, agent_public_key,
                deploy_status, authenticator_counter, created_at
         FROM user_smart_accounts
         WHERE smart_account_id = ?
         LIMIT 1`,
      )
      .get(smartAccountId) as unknown as UserSmartAccountRow | undefined;

    return row ? mapUserSmartAccountRow(row) : null;
  }

  /**
   * Create a single-use authentication challenge (Freighter / Passkey challenge-response).
   */
  public createAuthChallenge(params: {
    nonce: string;
    kind: string;
    subject: string;
    payload?: Record<string, unknown>;
    expiresAtUnix: number;
    createdAt?: string;
  }): AuthChallengeRecord {
    const createdAt = params.createdAt ?? new Date().toISOString();
    const payload = params.payload ?? {};
    this.db
      .prepare(
        `INSERT INTO auth_challenges (
          nonce, kind, subject, payload_json, expires_at_unix, used_at, created_at
        ) VALUES (?, ?, ?, ?, ?, NULL, ?)`,
      )
      .run(
        params.nonce,
        params.kind,
        params.subject,
        JSON.stringify(payload),
        params.expiresAtUnix,
        createdAt,
      );

    return {
      nonce: params.nonce,
      kind: params.kind,
      subject: params.subject,
      payload,
      expiresAtUnix: params.expiresAtUnix,
      usedAt: null,
      createdAt,
    };
  }

  /**
   * Atomically consume a single-use auth challenge inside `BEGIN IMMEDIATE`.
   * Rejects missing, kind-mismatched, already-used, or expired challenges.
   */
  public consumeAuthChallenge(
    nonce: string,
    expectedKind: string,
    nowUnixSec?: number,
  ): ConsumeAuthChallengeResult {
    const nowUnix = nowUnixSec ?? Math.floor(Date.now() / 1000);
    const usedAt = new Date(nowUnix * 1000).toISOString();

    this.db.exec("BEGIN IMMEDIATE");
    try {
      const row = this.db
        .prepare(`SELECT * FROM auth_challenges WHERE nonce = ?`)
        .get(nonce) as unknown as AuthChallengeRow | undefined;

      if (!row) {
        this.db.exec("ROLLBACK");
        return {
          ok: false,
          reasonCode: "NOT_FOUND",
          reason: "Authentication challenge not found.",
        };
      }

      if (row.kind !== expectedKind) {
        this.db.exec("ROLLBACK");
        return {
          ok: false,
          reasonCode: "KIND_MISMATCH",
          reason: `Challenge kind mismatch (expected "${expectedKind}").`,
        };
      }

      if (row.used_at !== null) {
        this.db.exec("ROLLBACK");
        return {
          ok: false,
          reasonCode: "ALREADY_USED",
          reason: "Authentication challenge has already been consumed.",
        };
      }

      if (Number(row.expires_at_unix) <= nowUnix) {
        this.db.exec("ROLLBACK");
        return {
          ok: false,
          reasonCode: "EXPIRED",
          reason: "Authentication challenge has expired.",
        };
      }

      const res = this.db
        .prepare(
          `UPDATE auth_challenges
           SET used_at = ?
           WHERE nonce = ? AND used_at IS NULL AND expires_at_unix > ?`,
        )
        .run(usedAt, nonce, nowUnix);

      if (Number(res.changes ?? 0) !== 1) {
        this.db.exec("ROLLBACK");
        return {
          ok: false,
          reasonCode: "ALREADY_USED",
          reason: "Authentication challenge could not be consumed atomically.",
        };
      }

      this.db.exec("COMMIT");
      return {
        ok: true,
        challenge: {
          ...mapAuthChallengeRow(row),
          usedAt,
        },
      };
    } catch (err) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // already rolled back
      }
      throw err;
    }
  }

  public pruneExpiredAuthChallenges(nowUnixSec?: number): number {
    const nowUnix = nowUnixSec ?? Math.floor(Date.now() / 1000);
    const res = this.db
      .prepare(`DELETE FROM auth_challenges WHERE expires_at_unix <= ?`)
      .run(nowUnix);
    return Number(res.changes ?? 0);
  }

  /**
   * Create a server-tracked deploy or attach_rule operation bound to an owner,
   * smart account, and expected unsigned/prepared transaction XDR hash (P0-03).
   */
  public createDeployOperation(params: {
    opId: string;
    ownerPublicKey: string;
    smartAccountId: string;
    kind: DeployOperationKind;
    expectedXdrHash: string;
    expiresAtUnix: number;
    createdAt?: string;
  }): DeployOperationRecord {
    const createdAt = params.createdAt ?? new Date().toISOString();
    const ownerPublicKey = params.ownerPublicKey.trim();
    const smartAccountId = params.smartAccountId.trim();
    this.db
      .prepare(
        `INSERT INTO deploy_operations (
          op_id, owner_public_key, smart_account_id, kind,
          expected_xdr_hash, expires_at_unix, used_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, NULL, ?)`,
      )
      .run(
        params.opId,
        ownerPublicKey,
        smartAccountId,
        params.kind,
        params.expectedXdrHash,
        params.expiresAtUnix,
        createdAt,
      );

    return {
      opId: params.opId,
      ownerPublicKey,
      smartAccountId,
      kind: params.kind,
      expectedXdrHash: params.expectedXdrHash,
      expiresAtUnix: params.expiresAtUnix,
      usedAt: null,
      createdAt,
    };
  }

  /**
   * Atomically verify and consume a server-tracked deploy / attach_rule operation
   * inside `BEGIN IMMEDIATE`. Rejects missing, mismatched owner/account/XDR hash,
   * already-used, or expired operations.
   */
  public consumeDeployOperation(params: {
    opId?: string;
    smartAccountId: string;
    ownerPublicKey: string;
    xdrHash?: string;
    nowUnixSec?: number;
  }): ConsumeDeployOperationResult {
    const nowUnix = params.nowUnixSec ?? Math.floor(Date.now() / 1000);
    const usedAt = new Date(nowUnix * 1000).toISOString();
    const cleanOpId = params.opId?.trim();
    const cleanAccount = params.smartAccountId.trim();
    const cleanOwner = params.ownerPublicKey.trim();
    const cleanXdrHash = params.xdrHash?.trim();

    this.db.exec("BEGIN IMMEDIATE");
    try {
      let row: DeployOperationRow | undefined;
      if (cleanOpId) {
        row = this.db
          .prepare(`SELECT * FROM deploy_operations WHERE op_id = ?`)
          .get(cleanOpId) as unknown as DeployOperationRow | undefined;
      } else if (cleanXdrHash) {
        row = this.db
          .prepare(
            `SELECT * FROM deploy_operations
             WHERE smart_account_id = ? AND owner_public_key = ? AND expected_xdr_hash = ?
             ORDER BY created_at DESC LIMIT 1`,
          )
          .get(cleanAccount, cleanOwner, cleanXdrHash) as unknown as
          | DeployOperationRow
          | undefined;
      } else {
        row = this.db
          .prepare(
            `SELECT * FROM deploy_operations
             WHERE smart_account_id = ? AND owner_public_key = ?
             ORDER BY created_at DESC LIMIT 1`,
          )
          .get(cleanAccount, cleanOwner) as unknown as
          | DeployOperationRow
          | undefined;
      }

      if (!row) {
        this.db.exec("ROLLBACK");
        return {
          ok: false,
          reasonCode: "NOT_FOUND",
          reason: "Deploy operation not found.",
        };
      }

      if (row.owner_public_key !== cleanOwner) {
        this.db.exec("ROLLBACK");
        return {
          ok: false,
          reasonCode: "OWNER_MISMATCH",
          reason: "Deploy operation is bound to a different owner public key.",
        };
      }

      if (row.smart_account_id !== cleanAccount) {
        this.db.exec("ROLLBACK");
        return {
          ok: false,
          reasonCode: "ACCOUNT_MISMATCH",
          reason: "Deploy operation is bound to a different smart account.",
        };
      }

      if (cleanXdrHash && row.expected_xdr_hash !== cleanXdrHash) {
        this.db.exec("ROLLBACK");
        return {
          ok: false,
          reasonCode: "XDR_HASH_MISMATCH",
          reason:
            "Submitted transaction XDR hash does not match server-prepared deploy operation.",
        };
      }

      if (row.used_at !== null) {
        this.db.exec("ROLLBACK");
        return {
          ok: false,
          reasonCode: "ALREADY_USED",
          reason: "Deploy operation has already been consumed.",
        };
      }

      if (Number(row.expires_at_unix) <= nowUnix) {
        this.db.exec("ROLLBACK");
        return {
          ok: false,
          reasonCode: "EXPIRED",
          reason: "Deploy operation has expired.",
        };
      }

      const res = this.db
        .prepare(
          `UPDATE deploy_operations
           SET used_at = ?
           WHERE op_id = ? AND used_at IS NULL AND expires_at_unix > ?`,
        )
        .run(usedAt, row.op_id, nowUnix);

      if (Number(res.changes ?? 0) !== 1) {
        this.db.exec("ROLLBACK");
        return {
          ok: false,
          reasonCode: "ALREADY_USED",
          reason: "Deploy operation could not be consumed atomically.",
        };
      }

      this.db.exec("COMMIT");
      return {
        ok: true,
        operation: {
          ...mapDeployOperationRow(row),
          usedAt,
        },
      };
    } catch (err) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // already rolled back
      }
      throw err;
    }
  }

  public checkReadiness(): ReadinessCheckResult {
    let schemaVersion = 0;
    let writable = false;
    try {
      schemaVersion = this.getSchemaVersion();
      this.db.exec("BEGIN IMMEDIATE");
      this.db.exec("ROLLBACK");
      writable = true;
    } catch {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // ignore
      }
      writable = false;
    }
    return {
      ok: writable && schemaVersion >= CURRENT_SCHEMA_VERSION,
      path: this.dbPath,
      writable,
      schemaVersion,
    };
  }

  public checkpointWal(): void {
    if (this.dbPath !== ":memory:") {
      this.db.exec("PRAGMA wal_checkpoint(PASSIVE);");
    }
  }

  public close(): void {
    this.db.close();
  }
}
