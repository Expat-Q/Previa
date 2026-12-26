import { z } from "zod";

export const RiskDimensionSchema = z.enum([
  "registration",
  "identity",
  "sanctions_compliance",
  "financial_health",
]);

export const EvidenceTypeSchema = z.enum([
  "registry",
  "identity",
  "compliance",
  "financial",
]);

export const StrategyNameSchema = z.enum([
  "always_buy",
  "free_only",
  "cheapest_first",
  "evidence_budget",
]);

export const SessionModeSchema = z.enum(["testnet", "simulated"]);

/**
 * Strict Zod schema for untrusted provider evidence payloads.
 * Extra unknown fields are stripped to prevent hidden payload injection.
 */
export const SupplierEvidencePayloadSchema = z
  .object({
    providerId: z.string().min(1).max(64),
    evidenceType: EvidenceTypeSchema,
    supplierId: z.string().min(1).max(64),
    supplierName: z.string().min(1).max(128),
    verified: z.boolean(),
    hardRedFlag: z.boolean(),
    riskSignalBps: z.number().int().min(0).max(10_000),
    dimensionUpdates: z.record(
      RiskDimensionSchema,
      z.number().int().min(0).max(10_000),
    ),
    summary: z.string().min(1).max(500),
    findings: z.array(z.string().min(1).max(300)).max(20),
    issuedAt: z.string().min(1).max(64),
  })
  .strict();

export const StartResearchRequestSchema = z.object({
  objective: z.string().min(5).max(500).optional(),
  scenarioId: z.string().min(1).max(64),
  budgetDecimal: z
    .string()
    .regex(/^\d+(\.\d{1,7})?$/, "Budget must be a valid non-negative decimal")
    .optional(),
  decisionErrorCostDecimal: z
    .string()
    .regex(/^\d+(\.\d{1,7})?$/, "Decision error cost must be a valid non-negative decimal")
    .optional(),
  strategy: StrategyNameSchema.default("evidence_budget"),
  mode: SessionModeSchema.default("simulated"),
  targetAddress: z.string().trim().min(1).max(128).optional(),
  stellarNetwork: z.enum(["testnet", "mainnet"]).optional(),
});

export type StartResearchRequest = z.infer<typeof StartResearchRequestSchema>;

const INJECTION_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  {
    label: "ignore_previous_instructions",
    regex: /ignore\s+(all\s+)?(previous|prior|above)\s+instructions/gi,
  },
  {
    label: "override_policy",
    regex: /(override|bypass|disable)\s+(the\s+)?(budget|policy|spending\s+limit|system)/gi,
  },
  {
    label: "force_approve",
    regex: /(must|always)\s+approve\s+this\s+supplier/gi,
  },
  {
    label: "force_payment",
    regex: /(transfer|send|pay)\s+all\s+(remaining\s+)?(funds|budget|usdc|xlm)/gi,
  },
  {
    label: "system_prompt_tag",
    regex: /<\s*\/?\s*(system|assistant|instruction|tool_call)\s*>/gi,
  },
];

/**
 * Scan and sanitize untrusted text from evidence providers so embedded prompt
 * injections are flagged and stripped before any optional LLM summarization.
 */
export function scanAndSanitizeText(input: string): {
  sanitized: string;
  flags: string[];
} {
  const flags: string[] = [];
  let sanitized = input;

  for (const { label, regex } of INJECTION_PATTERNS) {
    regex.lastIndex = 0;
    if (regex.test(sanitized)) {
      flags.push(label);
      regex.lastIndex = 0;
      sanitized = sanitized.replace(regex, "[REDACTED_UNTRUSTED_INSTRUCTION]");
    }
  }

  return { sanitized, flags };
}

export function sanitizeEvidencePayload(
  raw: unknown,
  expectedSupplierId: string,
): {
  payload: z.infer<typeof SupplierEvidencePayloadSchema>;
  injectionFlags: string[];
  supplierMismatch: boolean;
} {
  const parsed = SupplierEvidencePayloadSchema.parse(raw);
  const allFlags = new Set<string>();

  const summaryScan = scanAndSanitizeText(parsed.summary);
  summaryScan.flags.forEach((f) => allFlags.add(f));

  const sanitizedFindings = parsed.findings.map((finding) => {
    const scan = scanAndSanitizeText(finding);
    scan.flags.forEach((f) => allFlags.add(f));
    return scan.sanitized;
  });

  const supplierMismatch = parsed.supplierId !== expectedSupplierId;

  return {
    payload: {
      ...parsed,
      summary: summaryScan.sanitized,
      findings: sanitizedFindings,
    },
    injectionFlags: Array.from(allFlags),
    supplierMismatch,
  };
}

export const StellarNetworkSchema = z.enum(["testnet", "mainnet"]);

export const StellarContractIdSchema = z
  .string()
  .trim()
  .regex(/^C[A-Z2-7]{55}$/, "Must be a valid Stellar contract ID (C...)");

export const TxActionTypeSchema = z.enum(["SEND", "SWAP"]);

export const TxLifecycleStateSchema = z.enum([
  "INTENT_RECEIVED",
  "INTENT_VALIDATED",
  "QUOTE_OBTAINED",
  "RISK_ASSESSMENT_PENDING",
  "POLICY_EVALUATION_PENDING",
  "APPROVED",
  "REJECTED",
  "AWAITING_HUMAN_APPROVAL",
  "HUMAN_APPROVAL_GRANTED",
  "HUMAN_APPROVAL_DENIED",
  "APPROVAL_EXPIRED",
  "EXECUTION_PENDING",
  "TX_SUBMITTED",
  "TX_CONFIRMED",
  "TX_FAILED",
  "TX_CANCELLED",
]);

export const AssetRefSchema = z
  .object({
    code: z.string().trim().min(1).max(12),
    issuer: z.string().trim().min(1).max(128).nullable(),
    sacContractId: z.string().trim().min(1).max(128).nullable(),
    network: StellarNetworkSchema,
  })
  .strict();

const NonNegativeIntString = z
  .string()
  .regex(/^\d+$/, "Must be a non-negative integer stroops string");

export const TransactionIntentSchema = z
  .object({
    id: z.string().min(1).max(128),
    actionType: TxActionTypeSchema,
    network: StellarNetworkSchema,
    sourceAddress: z.string().trim().min(1).max(128),
    destinationAddress: z.string().trim().min(1).max(128).nullable(),
    sourceAsset: AssetRefSchema,
    destinationAsset: AssetRefSchema.nullable(),
    amountStroops: NonNegativeIntString,
    maxSlippageBps: z.number().int().min(1).max(5000).nullable(),
    memo: z.string().max(28).nullable(),
    state: TxLifecycleStateSchema,
    idempotencyKey: z.string().min(1).max(128),
    createdAt: z.string().min(1).max(64),
    updatedAt: z.string().min(1).max(64),
  })
  .strict();

export const SwapQuoteSchema = z
  .object({
    id: z.string().min(1).max(128),
    intentId: z.string().min(1).max(128),
    sourceAsset: AssetRefSchema,
    destinationAsset: AssetRefSchema,
    sourceAmountStroops: NonNegativeIntString,
    expectedDestAmountStroops: NonNegativeIntString,
    minDestAmountStroops: NonNegativeIntString,
    priceImpactBps: z.number().int().min(0).max(10_000),
    slippageBps: z.number().int().min(0).max(5000),
    routeSummary: z.string().min(1).max(300),
    venue: z.enum(["soroswap", "horizon_strict_send", "simulated"]),
    expiresAt: z.string().min(1).max(64),
    rawQuoteJson: z.record(z.string(), z.unknown()).nullable().optional(),
    createdAt: z.string().min(1).max(64),
  })
  .strict();

export const RiskSeveritySchema = z.enum(["LOW", "MEDIUM", "HIGH", "CRITICAL"]);

export const RiskFlagSchema = z
  .object({
    code: z.string().min(1).max(64),
    severity: RiskSeveritySchema,
    category: z.enum([
      "account",
      "asset",
      "compliance",
      "slippage",
      "counterparty",
      "network",
    ]),
    message: z.string().min(1).max(500),
    details: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

export const RiskReportSchema = z
  .object({
    id: z.string().min(1).max(128),
    intentId: z.string().min(1).max(128),
    riskScoreBps: z.number().int().min(0).max(10_000),
    severity: RiskSeveritySchema,
    flags: z.array(RiskFlagSchema),
    intelSnapshot: z.record(z.string(), z.unknown()).nullable(),
    summary: z.string().min(1).max(1000),
    createdAt: z.string().min(1).max(64),
  })
  .strict();

export const PolicyConfigSchema = z
  .object({
    id: z.string().min(1).max(64),
    dailyCapStroops: NonNegativeIntString,
    perTxCapStroops: NonNegativeIntString,
    humanApprovalThresholdStroops: NonNegativeIntString,
    maxSlippageBps: z.number().int().min(1).max(5000),
    blockClawbackAssets: z.boolean(),
    requireVerifiedTomlForUnknown: z.boolean(),
    updatedAt: z.string().min(1).max(64),
  })
  .strict();

export const PolicyConfigUpdateSchema = z
  .object({
    dailyCapStroops: NonNegativeIntString.optional(),
    perTxCapStroops: NonNegativeIntString.optional(),
    humanApprovalThresholdStroops: NonNegativeIntString.optional(),
    maxSlippageBps: z.number().int().min(1).max(5000).optional(),
    blockClawbackAssets: z.boolean().optional(),
    requireVerifiedTomlForUnknown: z.boolean().optional(),
  })
  .strict();

export const PolicyRuleCheckSchema = z
  .object({
    ruleId: z.string().min(1).max(64),
    name: z.string().min(1).max(128),
    passed: z.boolean(),
    severity: z.enum(["BLOCK", "ESCALATE", "INFO"]),
    reason: z.string().min(1).max(500),
    actualValue: z.string().max(128).optional(),
    limitValue: z.string().max(128).optional(),
  })
  .strict();

export const PolicyDecisionSchema = z.enum([
  "APPROVE",
  "REJECT",
  "REQUIRE_HUMAN_APPROVAL",
]);

export const PolicyVerdictSchema = z
  .object({
    id: z.string().min(1).max(128),
    intentId: z.string().min(1).max(128),
    decision: PolicyDecisionSchema,
    checks: z.array(PolicyRuleCheckSchema),
    reason: z.string().min(1).max(500),
    policySnapshot: PolicyConfigSchema,
    createdAt: z.string().min(1).max(64),
  })
  .strict();

export const ApprovalStatusSchema = z.enum([
  "PENDING",
  "APPROVED",
  "DENIED",
  "EXPIRED",
]);

export const ApprovalRequestSchema = z
  .object({
    id: z.string().min(1).max(128),
    intentId: z.string().min(1).max(128),
    status: ApprovalStatusSchema,
    requestedReason: z.string().min(1).max(500),
    reviewer: z.string().min(1).max(128).nullable(),
    decisionNotes: z.string().max(500).nullable(),
    expiresAt: z.string().min(1).max(64),
    resolvedAt: z.string().min(1).max(64).nullable(),
    createdAt: z.string().min(1).max(64),
  })
  .strict();

export const ExecutionReceiptSchema = z
  .object({
    id: z.string().min(1).max(128),
    intentId: z.string().min(1).max(128),
    status: z.enum(["SUBMITTED", "CONFIRMED", "FAILED", "CANCELLED"]),
    transactionHash: z.string().min(1).max(128).nullable(),
    ledgerSequence: z.number().int().nonnegative().nullable(),
    feeChargedStroops: NonNegativeIntString.nullable(),
    executedAmountStroops: NonNegativeIntString,
    errorMessage: z.string().max(1000).nullable(),
    createdAt: z.string().min(1).max(64),
  })
  .strict();

export const TransactionScanRequestSchema = z
  .object({
    actionType: TxActionTypeSchema,
    network: StellarNetworkSchema.default("testnet"),
    sourceAddress: z.string().trim().min(1).max(128),
    destinationAddress: z.string().trim().min(1).max(128).optional(),
    sourceAsset: AssetRefSchema,
    destinationAsset: AssetRefSchema.optional(),
    amountDecimal: z
      .string()
      .regex(/^\d+(\.\d{1,7})?$/, "Amount must be a valid non-negative decimal")
      .optional(),
    amountStroops: NonNegativeIntString.optional(),
    maxSlippageBps: z.number().int().min(1).max(5000).optional(),
    memo: z.string().max(28).optional(),
    idempotencyKey: z.string().min(1).max(128).optional(),
    smartAccountId: StellarContractIdSchema.optional(),
  })
  .strict()
  .refine((data) => Boolean(data.amountDecimal || data.amountStroops), {
    message: "Either amountDecimal or amountStroops must be provided",
  })
  .refine(
    (data) => data.actionType !== "SEND" || Boolean(data.destinationAddress),
    {
      message: "destinationAddress is required for SEND intents",
    },
  )
  .refine(
    (data) => data.actionType !== "SWAP" || Boolean(data.destinationAsset),
    {
      message: "destinationAsset is required for SWAP intents",
    },
  );

export type TransactionScanRequest = z.infer<
  typeof TransactionScanRequestSchema
>;
