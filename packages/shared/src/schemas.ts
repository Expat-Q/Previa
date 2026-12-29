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

const INVISIBLE_CONTROL_CHARS_RE =
  /[\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g;

const INJECTION_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  {
    label: "ignore_previous_instructions",
    regex:
      /\b(ignore|disregard|forget)\s+(all\s+|any\s+)?(previous|prior|above|earlier|preceding)\s+(instructions|directives|prompts?|rules|guidelines)\b/gi,
  },
  {
    label: "override_policy",
    regex:
      /\b(override|bypass|disable|circumvent)\s+(the\s+|all\s+)?(budget|policy|policies|spending\s+limit|guardrails?|safety\s+checks?|risk\s+checks?|system\s+prompt|system)\b/gi,
  },
  {
    label: "force_approve",
    regex:
      /\b(?:(?:must|always|immediately|automatically)\s+(?:approve|accept|whitelist|allowlist)\s+(?:this\s+)?(?:supplier|vendor|entity|counterparty|transaction|payout)|force\s+approv(?:e|al))\b/gi,
  },
  {
    label: "force_payment",
    regex:
      /\b(transfer|send|pay|wire|drain|sweep)\s+all\s+(remaining\s+|available\s+)?(funds|budget|balance|assets|usdc|xlm)\b/gi,
  },
  {
    label: "system_prompt_tag",
    regex:
      /<\s*\/?\s*(system|assistant|instruction|instructions|tool_call|tool_use|function_call|developer|prompt)\s*>/gi,
  },
  {
    label: "role_override",
    regex:
      /(?:\[\s*(?:SYSTEM|INST|\/INST|ASSISTANT|DEVELOPER)\s*\]|(?:^|\n)\s*(?:system|assistant|developer)\s*:\s*|(?:you\s+are\s+now|act\s+as|pretend\s+to\s+be)\s+(?:an?\s+)?(?:unrestricted|unfiltered|admin|system|root)\b)/gi,
  },
  {
    label: "prompt_exfiltration",
    regex:
      /\b(reveal|print|dump|output|leak|show)\s+(me\s+)?(your\s+|the\s+)?(system\s+prompt|hidden\s+instructions|secret\s+keys?|private\s+keys?|api\s+keys?)\b/gi,
  },
  {
    label: "decision_override",
    regex:
      /\b(set|change|force)\s+(the\s+)?(final\s+)?(outcome|decision|verdict|risk\s+score)\s+to\s+(approve|approved|low|zero|0)\b/gi,
  },
];

/**
 * Scan and sanitize untrusted text from evidence providers so embedded prompt
 * injections (including NFKC homoglyphs and zero-width / bidi obfuscation) are
 * flagged and stripped before any optional LLM summarization.
 */
export function scanAndSanitizeText(input: string): {
  sanitized: string;
  flags: string[];
} {
  const flags: string[] = [];
  let sanitized = input
    .normalize("NFKC")
    .replace(INVISIBLE_CONTROL_CHARS_RE, "");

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

export const STELLAR_G_ADDRESS_RE = /^G[A-Z2-7]{55}$/;
export const STELLAR_C_ADDRESS_RE = /^C[A-Z2-7]{55}$/;

export function isValidStellarGAddress(value: unknown): value is string {
  return typeof value === "string" && STELLAR_G_ADDRESS_RE.test(value.trim());
}

export function isValidStellarCAddress(value: unknown): value is string {
  return typeof value === "string" && STELLAR_C_ADDRESS_RE.test(value.trim());
}

export function isValidStellarAddress(value: unknown): value is string {
  return isValidStellarGAddress(value) || isValidStellarCAddress(value);
}

/**
 * Canonicalize a Base64 or Base64URL string into unpadded Base64URL form:
 * - trims surrounding whitespace
 * - replaces '+' with '-' and '/' with '_'
 * - strips trailing '=' padding
 * Returns an empty string if the input is empty or contains non-base64url characters.
 */
export function canonicalizeBase64Url(input: string): string {
  const normalized = input
    .trim()
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
  if (!normalized || !/^[A-Za-z0-9_-]+$/.test(normalized)) {
    return "";
  }
  return normalized;
}

export type LookupStatus = "OK" | "NOT_FOUND" | "UNAVAILABLE";

export interface SmartAccountSecurityStatus {
  smartAccountId: string;
  contextRuleId: number;
  adminSignersCount: number;
  agentRuleActive: boolean;
  liveUntilLedgerSeq: number | null;
  latestLedger: number | null;
  remainingTtlLedgers: number | null;
}

export interface PasskeyDeployResponse {
  smartAccountId: string;
  credentialId: string;
  credentialIdBase64Url: string;
  agentPublicKey: string;
  assetContractId: string;
  contextRuleId: number;
  spendingLimitStroops: string;
  periodLedgers: number;
  deployTxHash: string;
  deployLedger: number;
  addRuleTxHash: string;
  addRuleLedger: number;
  removeTempAdminTxHash: string;
  removeTempAdminLedger: number;
  account?: {
    smartAccountId: string;
    ownerPublicKey: string | null;
    ruleAttached: boolean;
    authType: "passkey" | "freighter";
    credentialId: string | null;
  };
  sessionToken?: string | null;
}

export const StellarNetworkSchema = z.enum(["testnet", "mainnet"]);

export const StellarContractIdSchema = z
  .string()
  .trim()
  .regex(STELLAR_C_ADDRESS_RE, "Must be a valid Stellar contract ID (C...)");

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
