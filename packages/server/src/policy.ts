import { createHash } from "node:crypto";
import type {
  AddressRegistryStatus,
  EvidenceProvider,
  PaymentRecord,
  PolicyConfig,
  PolicyDecision,
  PolicyRuleCheck,
  PolicyVerdict,
  RiskReport,
  SwapQuote,
  TransactionIntent,
} from "@evidencebudget/shared";
import type { EvidenceBudgetDB, ReserveBudgetFailureCode } from "./db.js";

export type PolicyRejectionCode =
  | "UNTRUSTED_PROVIDER"
  | "INVALID_RECIPIENT"
  | "INVALID_ASSET"
  | "INVALID_NETWORK"
  | "PRICE_HIKE"
  | "EXPIRED_QUOTE"
  | "DUPLICATE_PAYMENT"
  | "DUPLICATE_IDEMPOTENCY_KEY"
  | "INSUFFICIENT_BUDGET"
  | "INVALID_AMOUNT"
  | "SESSION_NOT_FOUND";

export interface PaymentAuthorizationRequest {
  sessionId: string;
  quoteId: string;
  supplierId: string;
  provider: EvidenceProvider;
  quotedPriceStroops: bigint;
  listedPriceStroops: bigint;
  payTo: string;
  asset: string;
  network: string;
  expiryUnix: number;
  expectedAsset: string;
  expectedNetwork: string;
  payer: string;
  requestFingerprint?: string;
  idempotencyKey?: string;
  nowUnix?: number;
}

export type PaymentAuthorizationResult =
  | {
      authorized: true;
      payment: PaymentRecord;
    }
  | {
      authorized: false;
      reasonCode: PolicyRejectionCode;
      reason: string;
    };

/**
 * Derive a deterministic idempotency key for a payment attempt.
 */
export function computePaymentIdempotencyKey(params: {
  sessionId: string;
  providerId: string;
  supplierId: string;
  requestFingerprint?: string;
}): string {
  const payload = [
    params.sessionId,
    params.providerId,
    params.supplierId,
    params.requestFingerprint ?? "",
  ].join("|");
  return `idem_${createHash("sha256").update(payload).digest("hex").slice(0, 24)}`;
}

/**
 * Deterministic Payment Authorization Policy (strictly isolated from any LLM).
 *
 * Validates every proposed purchase BEFORE any Soroban / x402 signing:
 *  1. Provider is allowlisted (`trustStatus !== "UNTRUSTED"`)
 *  2. `payTo` matches expected `provider.recipientAddress`
 *  3. `asset` matches `expectedAsset`
 *  4. `network` matches `expectedNetwork`
 *  5. `quotedPriceStroops <= listedPriceStroops` (blocks price hikes)
 *  6. `expiryUnix > nowUnix` (blocks expired quotes)
 *  7. No prior SETTLED, AMBIGUOUS, RESERVED, or SUBMITTED payment for `(sessionId, providerId, supplierId)`
 *  8. Atomic SQLite budget reservation succeeds (`spent + reserved + amount <= budget`)
 */
export function evaluateAndReservePayment(
  db: EvidenceBudgetDB,
  req: PaymentAuthorizationRequest,
): PaymentAuthorizationResult {
  const nowUnix = req.nowUnix ?? Math.floor(Date.now() / 1000);

  // 1. Provider allowlist check
  if (req.provider.trustStatus === "UNTRUSTED") {
    return {
      authorized: false,
      reasonCode: "UNTRUSTED_PROVIDER",
      reason: `Provider "${req.provider.id}" is UNTRUSTED and blocked by policy.`,
    };
  }

  // 2. Recipient address pinning
  if (req.payTo !== req.provider.recipientAddress) {
    return {
      authorized: false,
      reasonCode: "INVALID_RECIPIENT",
      reason: `Payment recipient "${req.payTo}" does not match allowlisted provider recipient "${req.provider.recipientAddress}".`,
    };
  }

  // 3. Payment asset pinning
  if (req.asset !== req.expectedAsset) {
    return {
      authorized: false,
      reasonCode: "INVALID_ASSET",
      reason: `Payment asset "${req.asset}" does not match session asset "${req.expectedAsset}".`,
    };
  }

  // 4. Network pinning
  if (req.network !== req.expectedNetwork) {
    return {
      authorized: false,
      reasonCode: "INVALID_NETWORK",
      reason: `Payment network "${req.network}" does not match session network "${req.expectedNetwork}".`,
    };
  }

  // 5. Price hike check
  if (req.quotedPriceStroops <= 0n) {
    return {
      authorized: false,
      reasonCode: "INVALID_AMOUNT",
      reason: `Quoted price must be strictly positive (got ${req.quotedPriceStroops.toString()}).`,
    };
  }

  if (req.quotedPriceStroops > req.listedPriceStroops) {
    return {
      authorized: false,
      reasonCode: "PRICE_HIKE",
      reason: `Quoted price (${req.quotedPriceStroops.toString()} stroops) exceeds listed catalog price (${req.listedPriceStroops.toString()} stroops).`,
    };
  }

  // 6. Quote expiry check
  if (req.expiryUnix <= nowUnix) {
    return {
      authorized: false,
      reasonCode: "EXPIRED_QUOTE",
      reason: `Payment quote expired at unix ${req.expiryUnix} (now=${nowUnix}).`,
    };
  }

  // 7. Duplicate charge check (fast-path before atomic lock; re-checked inside BEGIN IMMEDIATE)
  const prior = db.hasPriorBlockingPayment(
    req.sessionId,
    req.provider.id,
    req.supplierId,
  );
  if (prior) {
    return {
      authorized: false,
      reasonCode: "DUPLICATE_PAYMENT",
      reason: `Prior ${prior.status} payment (${prior.id}) already exists for provider "${req.provider.id}" and supplier "${req.supplierId}".`,
    };
  }

  // 8. Atomic SQLite budget reservation
  const idempotencyKey =
    req.idempotencyKey ??
    computePaymentIdempotencyKey({
      sessionId: req.sessionId,
      providerId: req.provider.id,
      supplierId: req.supplierId,
      requestFingerprint: req.requestFingerprint,
    });

  const reserveRes = db.reserveBudgetAtomically({
    sessionId: req.sessionId,
    quoteId: req.quoteId,
    providerId: req.provider.id,
    supplierId: req.supplierId,
    idempotencyKey,
    amountStroops: req.quotedPriceStroops.toString(),
    asset: req.asset,
    network: req.network,
    payer: req.payer,
    recipient: req.payTo,
  });

  if (!reserveRes.ok) {
    const codeMap: Record<ReserveBudgetFailureCode, PolicyRejectionCode> = {
      SESSION_NOT_FOUND: "SESSION_NOT_FOUND",
      DUPLICATE_IDEMPOTENCY_KEY: "DUPLICATE_IDEMPOTENCY_KEY",
      DUPLICATE_PAYMENT: "DUPLICATE_PAYMENT",
      INVALID_AMOUNT: "INVALID_AMOUNT",
      INSUFFICIENT_BUDGET: "INSUFFICIENT_BUDGET",
    };
    return {
      authorized: false,
      reasonCode: codeMap[reserveRes.reasonCode],
      reason: reserveRes.reason,
    };
  }

  return {
    authorized: true,
    payment: reserveRes.payment,
  };
}

export interface ApprovalDigestParams {
  chainId: string;
  smartAccountId: string;
  intentId: string;
  quoteId: string | null;
  action: "SEND" | "SWAP";
  sellAssetCode: string;
  buyAssetCode?: string;
  recipientAddress?: string;
  amountStroops: string;
  minBuyStroops?: string;
  approvalExpiryUnix: number;
  sourceAssetIssuer?: string | null;
  sourceAssetSacContractId?: string | null;
  destinationAssetIssuer?: string | null;
  destinationAssetSacContractId?: string | null;
  maxSlippageBps?: number | null;
  memo?: string | null;
  policyVersion?: string | null;
  nonce?: string | null;
}

export const APPROVAL_DIGEST_VERSION = "previa-approval-v2" as const;

/**
 * Compute a deterministic SHA-256 approval digest using versioned canonical JSON
 * (sorted keys, explicit field names, no delimiter-collision concatenation)
 * binding the exact transaction parameters, asset issuers/SAC IDs, slippage,
 * memo, policy version, nonce, smart account, chain, quote, and expiry.
 */
export function computeApprovalDigest(params: ApprovalDigestParams): string {
  const fields: Record<string, string | number | null> = {
    action: params.action,
    amountStroops: params.amountStroops,
    approvalExpiryUnix: params.approvalExpiryUnix,
    buyAssetCode: params.buyAssetCode ?? null,
    chainId: params.chainId,
    destinationAssetIssuer: params.destinationAssetIssuer ?? null,
    destinationAssetSacContractId: params.destinationAssetSacContractId ?? null,
    intentId: params.intentId,
    maxSlippageBps: params.maxSlippageBps ?? null,
    memo: params.memo ?? null,
    minBuyStroops: params.minBuyStroops ?? null,
    nonce: params.nonce ?? null,
    policyVersion: params.policyVersion ?? null,
    quoteId: params.quoteId ?? null,
    recipientAddress: params.recipientAddress ?? null,
    sellAssetCode: params.sellAssetCode,
    smartAccountId: params.smartAccountId,
    sourceAssetIssuer: params.sourceAssetIssuer ?? null,
    sourceAssetSacContractId: params.sourceAssetSacContractId ?? null,
    version: APPROVAL_DIGEST_VERSION,
  };

  const ordered: Record<string, string | number | null> = {};
  for (const key of Object.keys(fields).sort()) {
    ordered[key] = fields[key];
  }

  const canonical = JSON.stringify(ordered);
  return createHash("sha256").update(canonical).digest("hex");
}

export interface EvaluateTransactionPolicyInput {
  intent: TransactionIntent;
  quote?: SwapQuote | null;
  risk: RiskReport & {
    hardRedFlag?: boolean;
    ambiguityBps?: number;
    verified?: boolean;
    missingSignals?: string[];
  };
  policy: PolicyConfig;
  dailySpentStroops: bigint;
  activeDailyCapStroops: bigint;
  targetRegistryStatus?: AddressRegistryStatus | null;
  availableBalanceStroops?: bigint | null;
  agentPermissionExpired?: boolean;
}

/**
 * Deterministic Transaction Policy Engine.
 * Evaluates all hard-reject rules first, then human-approval escalation rules,
 * and finally approves only if every check passes.
 */
export function evaluateTransactionPolicy(
  input: EvaluateTransactionPolicyInput,
): PolicyVerdict {
  const {
    intent,
    quote = null,
    risk,
    policy,
    dailySpentStroops,
    activeDailyCapStroops,
    targetRegistryStatus = null,
    availableBalanceStroops = null,
    agentPermissionExpired = false,
  } = input;

  const amountStroops = BigInt(intent.amountStroops);
  const perTxCapStroops = BigInt(policy.perTxCapStroops);
  const humanThresholdStroops = BigInt(policy.humanApprovalThresholdStroops);
  const projectedDailyStroops = dailySpentStroops + amountStroops;

  const hardRedFlag =
    risk.hardRedFlag ?? risk.flags.some((f) => f.severity === "CRITICAL");
  const hasClawbackFlag = risk.flags.some(
    (f) => f.code === "AUTH_CLAWBACK_ENABLED",
  );
  const hasUnfundedTarget = risk.flags.some(
    (f) => f.code === "UNFUNDED_TARGET",
  );
  const missingSignals = risk.missingSignals ?? [];
  const verified =
    risk.verified ?? Boolean(risk.intelSnapshot?.tomlVerified);

  const checks: PolicyRuleCheck[] = [];

  // 1. Hard Reject rules (non-overridable)
  checks.push({
    ruleId: "AGENT_PERMISSION_EXPIRED",
    name: "Agent Permission Active",
    passed: !agentPermissionExpired,
    severity: "BLOCK",
    reason: agentPermissionExpired
      ? "Agent delegation/session permission has expired."
      : "Agent delegation/session permission is active.",
    actualValue: String(agentPermissionExpired),
    limitValue: "false",
  });

  checks.push({
    ruleId: "BLOCKLISTED_TARGET",
    name: "Target Not Blocklisted",
    passed: targetRegistryStatus !== "BLOCKLIST",
    severity: "BLOCK",
    reason:
      targetRegistryStatus === "BLOCKLIST"
        ? "Destination address or counterparty is on the BLOCKLIST."
        : "Target is not blocklisted.",
    actualValue: targetRegistryStatus ?? "NONE",
    limitValue: "NOT_BLOCKLIST",
  });

  checks.push({
    ruleId: "HARD_RISK_VIOLATION",
    name: "No Critical Risk Red Flags",
    passed: !hardRedFlag,
    severity: "BLOCK",
    reason: hardRedFlag
      ? `Critical hard red flag detected in risk report (${risk.flags
          .filter((f) => f.severity === "CRITICAL")
          .map((f) => f.code)
          .join(", ") || "CRITICAL"}).`
      : "No critical hard red flags detected.",
    actualValue: String(hardRedFlag),
    limitValue: "false",
  });

  const clawbackBlocked = hasClawbackFlag && policy.blockClawbackAssets;
  checks.push({
    ruleId: "CLAWBACK_ASSET_BLOCKED",
    name: "Clawback Asset Policy",
    passed: !clawbackBlocked,
    severity: "BLOCK",
    reason: clawbackBlocked
      ? "Asset has AUTH_CLAWBACK_ENABLED and policy blocks clawback assets."
      : "Clawback asset check passed.",
    actualValue: String(hasClawbackFlag),
    limitValue: String(!policy.blockClawbackAssets),
  });

  checks.push({
    ruleId: "UNFUNDED_DESTINATION",
    name: "Destination Account Funded",
    passed: !hasUnfundedTarget,
    severity: "BLOCK",
    reason: hasUnfundedTarget
      ? "Destination Stellar account is unfunded / does not exist on-ledger."
      : "Destination account exists on-ledger.",
    actualValue: String(!hasUnfundedTarget),
    limitValue: "true",
  });

  const perTxExceeded = amountStroops > perTxCapStroops;
  checks.push({
    ruleId: "PER_TX_CAP_EXCEEDED",
    name: "Per-Transaction Cap",
    passed: !perTxExceeded,
    severity: "BLOCK",
    reason: perTxExceeded
      ? `Amount (${amountStroops.toString()} stroops) exceeds per-tx cap (${perTxCapStroops.toString()} stroops).`
      : "Amount is within per-tx cap.",
    actualValue: amountStroops.toString(),
    limitValue: perTxCapStroops.toString(),
  });

  const dailyCapExceeded = projectedDailyStroops > activeDailyCapStroops;
  checks.push({
    ruleId: "DAILY_CAP_EXCEEDED",
    name: "Daily Spend Cap",
    passed: !dailyCapExceeded,
    severity: "BLOCK",
    reason: dailyCapExceeded
      ? `Projected daily spend (${projectedDailyStroops.toString()} stroops) exceeds active daily cap (${activeDailyCapStroops.toString()} stroops).`
      : "Projected daily spend is within active daily cap.",
    actualValue: projectedDailyStroops.toString(),
    limitValue: activeDailyCapStroops.toString(),
  });

  const insufficientBalance =
    availableBalanceStroops !== null &&
    availableBalanceStroops !== undefined &&
    availableBalanceStroops < amountStroops;
  checks.push({
    ruleId: "INSUFFICIENT_BALANCE",
    name: "Available Balance Sufficiency",
    passed: !insufficientBalance,
    severity: "BLOCK",
    reason: insufficientBalance
      ? `Available balance (${availableBalanceStroops.toString()} stroops) is less than required amount (${amountStroops.toString()} stroops).`
      : "Available balance is sufficient (or not constrained).",
    actualValue:
      availableBalanceStroops !== null && availableBalanceStroops !== undefined
        ? availableBalanceStroops.toString()
        : "UNCHECKED",
    limitValue: amountStroops.toString(),
  });

  const effectiveMaxSlippageBps =
    intent.maxSlippageBps ?? policy.maxSlippageBps;
  const intentSlippageExceeded =
    intent.maxSlippageBps !== null &&
    intent.maxSlippageBps > policy.maxSlippageBps;
  const swapPolicySlippageExceeded =
    intent.actionType === "SWAP" &&
    effectiveMaxSlippageBps > policy.maxSlippageBps;
  const quoteImpactExceeded =
    intent.actionType === "SWAP" &&
    Boolean(quote) &&
    quote!.priceImpactBps > effectiveMaxSlippageBps;
  const hardSlippageExceeded =
    intentSlippageExceeded || swapPolicySlippageExceeded || quoteImpactExceeded;

  let slippageReason = "Slippage tolerance is within policy limit.";
  if (intentSlippageExceeded || swapPolicySlippageExceeded) {
    slippageReason = `Intent maxSlippageBps (${effectiveMaxSlippageBps}) exceeds policy limit (${policy.maxSlippageBps} bps).`;
  } else if (quoteImpactExceeded && quote) {
    slippageReason = `Quoted price impact (${quote.priceImpactBps} bps) exceeds effective max slippage (${effectiveMaxSlippageBps} bps).`;
  }

  checks.push({
    ruleId: "HARD_SLIPPAGE_EXCEEDED",
    name: "Maximum Slippage Tolerance",
    passed: !hardSlippageExceeded,
    severity: "BLOCK",
    reason: slippageReason,
    actualValue:
      quoteImpactExceeded && quote
        ? String(quote.priceImpactBps)
        : intent.maxSlippageBps !== null
          ? String(intent.maxSlippageBps)
          : String(effectiveMaxSlippageBps),
    limitValue: String(
      quoteImpactExceeded ? effectiveMaxSlippageBps : policy.maxSlippageBps,
    ),
  });

  // 2. Human Approval Required rules
  const exceedsHumanThreshold = amountStroops > humanThresholdStroops;
  checks.push({
    ruleId: "EXCEEDS_HUMAN_THRESHOLD",
    name: "Human Approval Threshold",
    passed: !exceedsHumanThreshold,
    severity: "ESCALATE",
    reason: exceedsHumanThreshold
      ? `Amount (${amountStroops.toString()} stroops) exceeds human approval threshold (${humanThresholdStroops.toString()} stroops).`
      : "Amount is within autonomous approval threshold.",
    actualValue: amountStroops.toString(),
    limitValue: humanThresholdStroops.toString(),
  });

  const blockingMissingSignals = missingSignals.filter(
    (sig) =>
      sig !== "MISSING_TOML_OR_EXPERT" ||
      intent.network === "mainnet" ||
      policy.requireVerifiedTomlForUnknown,
  );
  const hasMissingSignals = blockingMissingSignals.length > 0;
  checks.push({
    ruleId: "MISSING_RISK_METADATA",
    name: "Complete Risk Metadata",
    passed: !hasMissingSignals,
    severity: "ESCALATE",
    reason: hasMissingSignals
      ? `Risk assessment has missing metadata signals: ${blockingMissingSignals.join(", ")}.`
      : "All required risk metadata signals are present.",
    actualValue: blockingMissingSignals.join(",") || "NONE",
    limitValue: "NONE",
  });

  const unverifiedReview = !verified && policy.requireVerifiedTomlForUnknown;
  checks.push({
    ruleId: "UNVERIFIED_ASSET_REVIEW",
    name: "Verified TOML / Asset Metadata",
    passed: !unverifiedReview,
    severity: "ESCALATE",
    reason: unverifiedReview
      ? "Target/asset is unverified and policy requires verified stellar.toml or directory metadata."
      : "Asset/target verification requirement satisfied.",
    actualValue: String(verified),
    limitValue: String(policy.requireVerifiedTomlForUnknown),
  });

  // 3. Determine final verdict in strict precedence order
  const failedBlock = checks.find((c) => !c.passed && c.severity === "BLOCK");
  const failedEscalate = checks.find(
    (c) => !c.passed && c.severity === "ESCALATE",
  );

  let decision: PolicyDecision;
  let reason: string;
  if (failedBlock) {
    decision = "REJECT";
    reason = `[${failedBlock.ruleId}] ${failedBlock.reason}`;
  } else if (failedEscalate) {
    decision = "REQUIRE_HUMAN_APPROVAL";
    reason = `[${failedEscalate.ruleId}] ${failedEscalate.reason}`;
  } else {
    decision = "APPROVE";
    reason = "All deterministic policy checks passed.";
  }

  const verdictIdDigest = createHash("sha256")
    .update(`${intent.id}|${risk.id}|${decision}`)
    .digest("hex")
    .slice(0, 16);

  return {
    id: `pol_${verdictIdDigest}`,
    intentId: intent.id,
    decision,
    checks,
    reason,
    policySnapshot: policy,
    createdAt: new Date().toISOString(),
  };
}
