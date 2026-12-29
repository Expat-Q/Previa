import {
  DEFAULT_POLICY_CONFIG,
  STELLAR_ASSETS,
  STELLAR_TESTNET,
  decimalToStroops,
  stroopsToDecimal,
  type ActionExecutionRecord,
  type AddressRegistryEntry,
  type ApprovalRequest,
  type AssetRef,
  type DecisionOutcome,
  type ExecutionReceipt,
  type OnChainEnforcementResult,
  type PaymentRecord,
  type PolicyConfig,
  type PolicyVerdict,
  type RiskReport,
  type SessionMode,
  type StellarIntelSnapshot,
  type StellarNetwork,
  type SwapQuote,
  type TransactionIntent,
  type TxActionType,
  type TxLifecycleState,
} from "@evidencebudget/shared";

export {
  DEFAULT_POLICY_CONFIG,
  STELLAR_ASSETS,
  STELLAR_TESTNET,
  decimalToStroops,
  stroopsToDecimal,
};

export function stellarTxUrl(
  txHash: string,
  network: StellarNetwork = "testnet",
): string {
  const base =
    network === "mainnet"
      ? "https://stellar.expert/explorer/public/tx"
      : STELLAR_TESTNET.EXPLORER_TX_BASE;
  return `${base}/${txHash}`;
}

export function stellarContractUrl(
  contractId: string,
  network: StellarNetwork = "testnet",
): string {
  const base =
    network === "mainnet"
      ? "https://stellar.expert/explorer/public/contract"
      : STELLAR_TESTNET.EXPLORER_CONTRACT_BASE;
  return `${base}/${contractId}`;
}

export const LIVE_SMART_ACCOUNT_ID =
  "CATY2JNOVHI6BTRREFWXVPXZPXA6WRB2XGMHLBX7YNCVOA2EC372QNYY";

export const API_BASE_URL =
  process.env.NEXT_PUBLIC_API_URL?.replace(/\/+$/, "") || "http://localhost:4000";

export interface HealthResponse {
  ok: boolean;
  status?: string;
  network?: StellarNetwork;
  timestamp?: string;
  mode: {
    testnetConfigured: boolean;
    smartAccountId: string | null;
    assetSymbol: string;
    assetContractId: string;
    llmConfigured: boolean;
    llmProvider: string | null;
  };
}

export interface SpendingLimitStatusResponse {
  configured: boolean;
  smartAccountId: string | null;
  assetSymbol: string;
  balanceStroops: string;
  onChainLimitStroops: string;
  activeDailyCapStroops: string;
  spentTodayStroops: string;
  remainingOnChainStroops: string;
  remainingActiveCapStroops: string;
  periodLedgers: number;
  hasAdminKeyOnServer: boolean;
  updatedAt: string;
  updated?: boolean;
}

export type EnforcementTestType =
  | "overspend"
  | "admin_escalation"
  | "unauthorized_method";

export interface QuotePreviewRequest {
  actionType?: TxActionType;
  network?: StellarNetwork;
  sourceAsset: AssetRef;
  destinationAsset?: AssetRef;
  amountDecimal?: string;
  amountStroops?: string;
  maxSlippageBps?: number;
}

export interface QuotePreviewResponse {
  actionType: TxActionType;
  network: StellarNetwork;
  sourceAsset: AssetRef;
  destinationAsset: AssetRef | null;
  amountStroops: string;
  quote: SwapQuote | null;
  quoteSource: string | null;
}

export interface TransactionScanRequest {
  actionType: TxActionType;
  network?: StellarNetwork;
  sourceAddress: string;
  destinationAddress?: string;
  sourceAsset: AssetRef;
  destinationAsset?: AssetRef;
  amountDecimal?: string;
  amountStroops?: string;
  maxSlippageBps?: number;
  memo?: string;
  idempotencyKey?: string;
  autoExecute?: boolean;
  mode?: SessionMode;
  smartAccountId?: string;
}

export interface UserSmartAccountRecord {
  smartAccountId: string;
  ownerPublicKey: string;
  ruleAttached: boolean;
  createdAt: string;
}

export interface UserAccountsResponse {
  ownerPublicKey?: string;
  accounts: UserSmartAccountRecord[];
  sessionToken?: string | null;
}

export interface PrepareDeployResponse {
  unsignedXdr: string;
  smartAccountId: string;
  deployOpId?: string;
}

export interface PrepareUnsignedXdrResponse {
  unsignedXdr: string;
  deployOpId?: string;
}

export interface SubmitUserAccountTxRequest {
  signedXdr: string;
  ownerPublicKey?: string;
  smartAccountId?: string;
  ruleAttached?: boolean;
  deployOpId?: string;
}

export interface SubmitUserAccountTxResponse {
  transactionHash: string;
  ledgerSequence: number;
  sessionToken?: string | null;
}

export interface SmartAccountBalanceItem {
  code: string;
  sacContractId: string;
  balanceStroops: string;
}

export interface SmartAccountBalancesResponse {
  smartAccountId: string;
  balances: SmartAccountBalanceItem[];
}

export type SettlementStage =
  | "AUTHORIZED"
  | "FUNDING_PENDING"
  | "FUNDING_CONFIRMED"
  | "SWAP_PENDING"
  | "SWAP_CONFIRMED"
  | "DELIVERY_PENDING"
  | "DELIVERY_CONFIRMED"
  | "REFUND_PENDING"
  | "REFUND_CONFIRMED"
  | "RECOVERY_REQUIRED"
  | "SUBMITTED_UNKNOWN"
  | "FAILED_BEFORE_FUNDS_MOVED";

export type ExecutionReceiptWithSaga = ExecutionReceipt & {
  fundingTxHash?: string | null;
  swapTxHash?: string | null;
  deliveryTxHash?: string | null;
  refundTxHash?: string | null;
  settlementStage?: SettlementStage | string | null;
  recoveryNotes?: string | null;
};

export interface SmartAccountSecurityResponse {
  smartAccountId: string;
  adminSignersCount: number;
  agentRuleActive: boolean;
  liveUntilLedgerSeq: number;
  latestLedger: number;
  remainingTtlLedgers: number;
}

export interface DeployPasskeySmartAccountRequest {
  publicKeyHex: string;
  credentialIdBase64Url: string;
  spendingLimitDecimal: string;
}

export interface DeployPasskeySmartAccountResponse {
  smartAccountId: string;
  credentialId: string;
  deployTxHash: string;
  addRuleTxHash: string;
  sessionToken?: string | null;
}

export interface PasskeyAccountRecord {
  smartAccountId: string;
  ownerPublicKey: string | null;
  ruleAttached: boolean;
  authType: "passkey" | "freighter";
  credentialId: string;
}

export interface PasskeyLookupResponse {
  found?: boolean;
  smartAccountId?: string;
  credentialId?: string;
  requiresWebAuthnVerify?: boolean;
  account?: PasskeyAccountRecord | null;
  sessionToken?: string | null;
  canRecover?: boolean;
}

export type AuthChallengeKind = "freighter" | "passkey" | "passkey_recover";

export interface AuthChallengeResponse {
  nonce: string;
  message: string;
  expiresAtUnix: number;
}

export interface VerifyFreighterAuthRequest {
  ownerPublicKey: string;
  nonce: string;
  signatureBase64: string;
}

export interface VerifyFreighterAuthResponse {
  verified: boolean;
  ownerPublicKey: string;
  accounts: UserSmartAccountRecord[];
  sessionToken: string | null;
}

export interface VerifyPasskeyAuthRequest {
  credentialId: string;
  nonce: string;
  clientDataJSONBase64Url: string;
  authenticatorDataBase64Url: string;
  signatureBase64Url: string;
}

export interface VerifyPasskeyAuthResponse {
  verified: boolean;
  account: PasskeyAccountRecord;
  sessionToken: string;
}

export interface RecoverPasskeyAccountRequest {
  smartAccountId: string;
  credentialId: string;
  publicKeyHex: string;
  nonce: string;
  clientDataJSONBase64Url: string;
  authenticatorDataBase64Url: string;
  signatureBase64Url: string;
}

export interface RecoverPasskeyAccountResponse {
  recovered: boolean;
  account: PasskeyAccountRecord;
  sessionToken: string;
}

export interface TransactionScanResponse {
  intent: TransactionIntent;
  quote: SwapQuote | null;
  risk: RiskReport | null;
  verdict: PolicyVerdict | null;
  approval: ApprovalRequest | null;
  receipt: ExecutionReceiptWithSaga | null;
}

export interface ApprovalBundle {
  approval: ApprovalRequest;
  intent: TransactionIntent;
  quote: SwapQuote | null;
  riskReport: RiskReport | null;
  policyVerdict: PolicyVerdict | null;
  execution: ExecutionReceiptWithSaga | null;
}

export interface ApprovalsListResponse {
  approvals: ApprovalBundle[];
  count: number;
}

export interface DecideApprovalRequest {
  decision: "APPROVE" | "BLOCK";
  notes?: string;
  reviewer?: string;
  mode?: SessionMode;
}

export interface DecideApprovalResponse {
  ok: boolean;
  idempotent?: boolean;
  approval: ApprovalRequest | null;
  intent: TransactionIntent | null;
  receipt: ExecutionReceiptWithSaga | null;
  reasonCode?: string;
  error?: string;
}

export interface PolicyResponse {
  policy: PolicyConfig;
  spendingLimit: SpendingLimitStatusResponse | null;
  updated?: boolean;
}

export interface PolicyUpdateRequest {
  dailyCapStroops?: string;
  perTxCapStroops?: string;
  humanApprovalThresholdStroops?: string;
  maxSlippageBps?: number;
  blockClawbackAssets?: boolean;
  requireVerifiedTomlForUnknown?: boolean;
}

export interface ActivityIntentBundle {
  intent: TransactionIntent;
  quote: SwapQuote | null;
  riskReport: RiskReport | null;
  policyVerdict: PolicyVerdict | null;
  approval: ApprovalRequest | null;
  execution: ExecutionReceiptWithSaga | null;
}

export interface ActivityResponse {
  assetSymbol: string;
  intents: ActivityIntentBundle[];
  policyConfig: PolicyConfig;
  spendingLimit: SpendingLimitStatusResponse | null;
  addressRegistry: AddressRegistryEntry[];
}

export interface LedgerSummary {
  totalSettledStroops: string;
  totalSavedStroops: string;
  trapsBlockedCount: number;
  executedActionsCount: number;
  pendingReviewsCount: number;
  allowlistedCount: number;
  blocklistedCount: number;
  sessionsCount: number;
}

export interface LedgerResponse {
  assetSymbol: string;
  summary: LedgerSummary;
  payments: PaymentRecord[];
  actions: ActionExecutionRecord[];
  registry: AddressRegistryEntry[];
}

export class ApiError extends Error {
  status: number;
  canRecover?: boolean;
  reasonCode?: string;
  constructor(
    message: string,
    status: number,
    meta?: { canRecover?: boolean; reasonCode?: string },
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.canRecover = meta?.canRecover;
    this.reasonCode = meta?.reasonCode;
  }
}

function getSessionAuthHeaders(): Record<string, string> {
  if (typeof window === "undefined") return {};
  try {
    const token = window.localStorage.getItem("eb_account_session_token");
    return token ? { "x-account-session": token } : {};
  } catch {
    return {};
  }
}

async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const url = `${API_BASE_URL}${path}`;
  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      headers: {
        "Content-Type": "application/json",
        ...(init?.headers ?? {}),
      },
      cache: "no-store",
    });
  } catch {
    throw new ApiError(
      `Cannot reach Previa API at ${API_BASE_URL}. Ensure the server is running.`,
      0,
    );
  }

  if (!response.ok) {
    let message = `Request failed (${response.status})`;
    let canRecover: boolean | undefined;
    let reasonCode: string | undefined;
    try {
      const data = (await response.json()) as {
        error?: string;
        message?: string;
        reason?: string;
        canRecover?: boolean;
        reasonCode?: string;
      };
      if (data.error) message = data.error;
      else if (data.reason) message = data.reason;
      else if (data.message) message = data.message;
      if (typeof data.canRecover === "boolean") canRecover = data.canRecover;
      if (typeof data.reasonCode === "string") reasonCode = data.reasonCode;
    } catch {
      // ignore non-JSON body
    }
    throw new ApiError(message, response.status, { canRecover, reasonCode });
  }

  return (await response.json()) as T;
}

export const api = {
  getHealth: async (): Promise<HealthResponse> => {
    const raw = await apiFetch<Record<string, unknown>>("/api/health");
    if (raw.mode && typeof raw.mode === "object") {
      return raw as unknown as HealthResponse;
    }
    return {
      ok: raw.status === "ok" || raw.ok === true,
      status: (raw.status as string) ?? "ok",
      network: (raw.network as StellarNetwork) ?? "testnet",
      timestamp: raw.timestamp as string | undefined,
      mode: {
        testnetConfigured: Boolean(raw.testnetConfigured),
        smartAccountId: (raw.smartAccountId as string | null) ?? null,
        assetSymbol: (raw.assetSymbol as string) ?? "USDC",
        assetContractId:
          (raw.assetContractId as string) ?? STELLAR_TESTNET.USDC_SAC_CONTRACT_ID,
        llmConfigured: Boolean(raw.llmConfigured),
        llmProvider: (raw.llmProvider as string | null) ?? null,
      },
    };
  },

  getStellarIntel: async (
    address: string,
    network: StellarNetwork = "testnet",
  ): Promise<StellarIntelSnapshot> => {
    const raw = await apiFetch<{ intel?: StellarIntelSnapshot } | StellarIntelSnapshot>(
      `/api/stellar/intel?address=${encodeURIComponent(address.trim())}&network=${encodeURIComponent(network)}`,
    );
    if ("intel" in raw && raw.intel) {
      return raw.intel;
    }
    return raw as StellarIntelSnapshot;
  },

  previewQuote: (payload: QuotePreviewRequest): Promise<QuotePreviewResponse> =>
    apiFetch<QuotePreviewResponse>("/api/transactions/quote", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  scanTransaction: (
    payload: TransactionScanRequest,
  ): Promise<TransactionScanResponse> => {
    return apiFetch<TransactionScanResponse>("/api/transactions/scan", {
      method: "POST",
      headers: getSessionAuthHeaders(),
      body: JSON.stringify(payload),
    });
  },

  getApprovals: (
    status?: string,
    limit = 50,
    smartAccountId?: string,
  ): Promise<ApprovalsListResponse> => {
    const qs = new URLSearchParams({ limit: String(limit) });
    if (status) qs.set("status", status);
    if (smartAccountId) qs.set("smartAccountId", smartAccountId);
    return apiFetch<ApprovalsListResponse>(`/api/approvals?${qs.toString()}`, {
      headers: smartAccountId ? getSessionAuthHeaders() : undefined,
    });
  },

  decideApproval: (
    approvalId: string,
    payload: DecideApprovalRequest,
  ): Promise<DecideApprovalResponse> =>
    apiFetch<DecideApprovalResponse>(
      `/api/approvals/${encodeURIComponent(approvalId)}/decide`,
      {
        method: "POST",
        headers: getSessionAuthHeaders(),
        body: JSON.stringify(payload),
      },
    ),

  getPolicy: (smartAccountId?: string): Promise<PolicyResponse> => {
    const qs = smartAccountId
      ? `?smartAccountId=${encodeURIComponent(smartAccountId)}`
      : "";
    return apiFetch<PolicyResponse>(`/api/policy${qs}`);
  },

  updatePolicy: (
    payload: PolicyUpdateRequest,
    operatorKey?: string,
    smartAccountId?: string,
  ): Promise<PolicyResponse> =>
    apiFetch<PolicyResponse>("/api/policy", {
      method: "POST",
      headers: {
        ...getSessionAuthHeaders(),
        ...(operatorKey?.trim() ? { "x-operator-key": operatorKey.trim() } : {}),
      },
      body: JSON.stringify(
        smartAccountId ? { ...payload, smartAccountId } : payload,
      ),
    }),

  getBalances: (smartAccountId?: string): Promise<SmartAccountBalancesResponse> => {
    const qs = smartAccountId
      ? `?smartAccountId=${encodeURIComponent(smartAccountId)}`
      : "";
    return apiFetch<SmartAccountBalancesResponse>(`/api/stellar/balances${qs}`);
  },

  getActivity: (
    limit = 50,
    smartAccountId?: string,
  ): Promise<ActivityResponse> => {
    const qs = new URLSearchParams({ limit: String(limit) });
    if (smartAccountId) qs.set("smartAccountId", smartAccountId);
    return apiFetch<ActivityResponse>(`/api/activity?${qs.toString()}`, {
      headers: smartAccountId ? getSessionAuthHeaders() : undefined,
    });
  },

  getSpendingLimit: (smartAccountId?: string) => {
    const qs = smartAccountId
      ? `?smartAccountId=${encodeURIComponent(smartAccountId)}`
      : "";
    return apiFetch<SpendingLimitStatusResponse>(
      `/api/stellar/spending-limit${qs}`,
    );
  },

  getUserAccounts: (owner: string): Promise<UserAccountsResponse> =>
    apiFetch<UserAccountsResponse>(
      `/api/stellar/user-accounts?owner=${encodeURIComponent(owner)}`,
    ),

  prepareDeploySmartAccount: (
    ownerPublicKey: string,
  ): Promise<PrepareDeployResponse> =>
    apiFetch<PrepareDeployResponse>("/api/stellar/user-account/prepare-deploy", {
      method: "POST",
      body: JSON.stringify({ ownerPublicKey }),
    }),

  prepareAttachRule: (payload: {
    ownerPublicKey: string;
    smartAccountId: string;
    dailyLimitDecimal: string;
  }): Promise<PrepareUnsignedXdrResponse> =>
    apiFetch<PrepareUnsignedXdrResponse>(
      "/api/stellar/user-account/prepare-attach-rule",
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
    ),

  prepareFundSmartAccount: (payload: {
    ownerPublicKey: string;
    smartAccountId: string;
    amountDecimal: string;
  }): Promise<PrepareUnsignedXdrResponse> =>
    apiFetch<PrepareUnsignedXdrResponse>(
      "/api/stellar/user-account/prepare-fund",
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
    ),

  prepareUpdateLimit: (payload: {
    ownerPublicKey: string;
    smartAccountId: string;
    newDailyLimitDecimal: string;
  }): Promise<PrepareUnsignedXdrResponse> =>
    apiFetch<PrepareUnsignedXdrResponse>(
      "/api/stellar/user-account/prepare-update-limit",
      {
        method: "POST",
        body: JSON.stringify({
          ownerPublicKey: payload.ownerPublicKey,
          smartAccountId: payload.smartAccountId,
          newLimitDecimal: payload.newDailyLimitDecimal,
        }),
      },
    ),

  submitUserAccountTx: (
    payload: SubmitUserAccountTxRequest,
  ): Promise<SubmitUserAccountTxResponse> =>
    apiFetch<SubmitUserAccountTxResponse>("/api/stellar/user-account/submit", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  prepareWithdrawSmartAccount: (payload: {
    ownerPublicKey: string;
    smartAccountId: string;
    amountDecimal: string;
  }): Promise<PrepareUnsignedXdrResponse> =>
    apiFetch<PrepareUnsignedXdrResponse>(
      "/api/stellar/user-account/prepare-withdraw",
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
    ),

  prepareRevokeAgentRule: (payload: {
    ownerPublicKey: string;
    smartAccountId: string;
  }): Promise<PrepareUnsignedXdrResponse> =>
    apiFetch<PrepareUnsignedXdrResponse>(
      "/api/stellar/user-account/prepare-revoke",
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
    ),

  prepareAddBackupGuardian: (payload: {
    ownerPublicKey: string;
    smartAccountId: string;
    guardianPublicKey: string;
  }): Promise<PrepareUnsignedXdrResponse> =>
    apiFetch<PrepareUnsignedXdrResponse>(
      "/api/stellar/user-account/prepare-add-guardian",
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
    ),

  getSmartAccountSecurity: (
    smartAccountId: string,
  ): Promise<SmartAccountSecurityResponse> =>
    apiFetch<SmartAccountSecurityResponse>(
      `/api/stellar/user-account/security?smartAccountId=${encodeURIComponent(smartAccountId)}`,
    ),

  deployPasskeySmartAccount: (
    payload: DeployPasskeySmartAccountRequest,
  ): Promise<DeployPasskeySmartAccountResponse> =>
    apiFetch<DeployPasskeySmartAccountResponse>("/api/stellar/passkey/deploy", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  lookupPasskeyAccount: (
    credentialId: string,
  ): Promise<PasskeyLookupResponse> =>
    apiFetch<PasskeyLookupResponse>(
      `/api/stellar/passkey/lookup?credentialId=${encodeURIComponent(credentialId)}`,
    ),

  requestAuthChallenge: (
    kind: AuthChallengeKind,
    subject: string,
  ): Promise<AuthChallengeResponse> =>
    apiFetch<AuthChallengeResponse>("/api/auth/challenge", {
      method: "POST",
      body: JSON.stringify({ kind, subject }),
    }),

  verifyFreighterAuth: (
    payload: VerifyFreighterAuthRequest,
  ): Promise<VerifyFreighterAuthResponse> =>
    apiFetch<VerifyFreighterAuthResponse>("/api/auth/freighter/verify", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  verifyPasskeyAuth: (
    payload: VerifyPasskeyAuthRequest,
  ): Promise<VerifyPasskeyAuthResponse> =>
    apiFetch<VerifyPasskeyAuthResponse>("/api/auth/passkey/verify", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  recoverPasskeyAccount: (
    payload: RecoverPasskeyAccountRequest,
  ): Promise<RecoverPasskeyAccountResponse> =>
    apiFetch<RecoverPasskeyAccountResponse>("/api/stellar/passkey/recover", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  updateSpendingLimit: (dailyCapDecimal: string, operatorKey?: string) =>
    apiFetch<SpendingLimitStatusResponse>("/api/stellar/spending-limit", {
      method: "POST",
      headers: operatorKey?.trim()
        ? { "x-operator-key": operatorKey.trim() }
        : undefined,
      body: JSON.stringify({ dailyCapDecimal }),
    }),

  runEnforcementDemo: async (
    testType: EnforcementTestType,
  ): Promise<OnChainEnforcementResult> => {
    const raw = await apiFetch<
      OnChainEnforcementResult | { results?: OnChainEnforcementResult[] }
    >("/api/stellar/enforce-demo", {
      method: "POST",
      body: JSON.stringify({ testType }),
    });
    if ("results" in raw && Array.isArray(raw.results) && raw.results.length > 0) {
      return raw.results[0];
    }
    return raw as OnChainEnforcementResult;
  },
};

// ── Formatting & Display Helpers ─────────────────────────────────────────────

export function formatStroops(
  stroops: string | bigint | null | undefined,
  symbol?: string,
  maxDecimals = 2,
): string {
  if (stroops === null || stroops === undefined) return "—";
  try {
    const formatted = stroopsToDecimal(stroops, maxDecimals);
    return symbol ? `${formatted} ${symbol}` : formatted;
  } catch {
    return symbol ? `${String(stroops)} ${symbol}` : String(stroops);
  }
}

export function formatBpsPct(bps: number, decimals = 2): string {
  return `${(bps / 100).toFixed(decimals)}%`;
}

export function truncateAddress(
  value: string | null | undefined,
  head = 6,
  tail = 4,
): string {
  if (!value) return "—";
  if (value.length <= head + tail + 3) return value;
  return `${value.slice(0, head)}…${value.slice(-tail)}`;
}

export function isLiveStellarTx(hash: string | null | undefined): hash is string {
  return Boolean(
    hash && !hash.startsWith("sim_") && !hash.startsWith("SIM_"),
  );
}

export function stroopsToNumber(stroops: string | bigint): number {
  try {
    const val = typeof stroops === "string" ? BigInt(stroops) : stroops;
    return Number(val) / 10_000_000;
  } catch {
    return 0;
  }
}

export function extractApprovalDigest(
  decisionNotes: string | null | undefined,
): string | null {
  if (!decisionNotes) return null;
  const match = decisionNotes.match(/digest:([a-fA-F0-9x]+)/);
  return match ? match[1] : null;
}

export function lifecycleStateLabel(state: TxLifecycleState): string {
  switch (state) {
    case "TX_CONFIRMED":
      return "TX CONFIRMED";
    case "APPROVED":
      return "APPROVED";
    case "REJECTED":
      return "REJECTED";
    case "AWAITING_HUMAN_APPROVAL":
      return "HUMAN GATE";
    case "TX_CANCELLED":
      return "CANCELLED";
    case "TX_FAILED":
      return "TX FAILED";
    case "EXECUTION_PENDING":
    case "TX_SUBMITTED":
      return "EXECUTING";
    default:
      return state.replace(/_/g, " ");
  }
}

export function lifecycleBadgeClasses(state: TxLifecycleState): string {
  switch (state) {
    case "TX_CONFIRMED":
    case "APPROVED":
    case "HUMAN_APPROVAL_GRANTED":
      return "border-[var(--ok)]/35 bg-[var(--ok)]/10 text-[var(--ok)]";
    case "REJECTED":
    case "HUMAN_APPROVAL_DENIED":
    case "TX_FAILED":
    case "TX_CANCELLED":
      return "border-[var(--reject)]/35 bg-[var(--reject)]/10 text-[var(--reject)]";
    case "AWAITING_HUMAN_APPROVAL":
    case "APPROVAL_EXPIRED":
      return "border-[var(--review)]/35 bg-[var(--review)]/10 text-[var(--review)]";
    default:
      return "border-[var(--rule)] bg-[var(--surface)] text-[var(--ink-dim)]";
  }
}

export function outcomeLabel(outcome: DecisionOutcome): string {
  switch (outcome) {
    case "APPROVE":
      return "APPROVE";
    case "REJECT":
      return "BLOCK";
    case "ABSTAIN":
      return "HUMAN GATE";
  }
}
