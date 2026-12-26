import {
  Address,
  scValToNative,
  xdr,
  rpc as StellarRpc,
} from "@stellar/stellar-sdk";
import { STELLAR_TESTNET, decimalToStroops } from "@evidencebudget/shared";

export interface ExpectedTransfer {
  from: string;
  to: string;
  amountStroops: bigint | string;
  asset: string;
}

export interface ObservedTransfer {
  asset: string;
  from: string;
  to: string;
  amountStroops: string;
}

export interface ReconciliationResult {
  txHash: string;
  status: "SUCCESS" | "FAILED" | "NOT_FOUND";
  confirmed: boolean;
  matchesExpected: boolean;
  ledgerSequence: number | null;
  transferVerified: boolean;
  observedTransfers: ObservedTransfer[];
  mismatchReason?: string;
}

export interface AmbiguousPaymentWindowResult {
  currentLedger: number;
  expirationLedger: number;
  expired: boolean;
  canReleaseReservedBudget: boolean;
  ledgersRemaining: number;
  smartAccountId: string;
  recipient: string;
  amountStroops: string;
  reason: string;
}

function parseContractEventTransfer(
  ev: xdr.ContractEvent,
): ObservedTransfer | null {
  try {
    if (ev.type.name !== "contract") return null;
    const contractId = ev.contractId;
    if (!contractId) return null;

    const body = ev.body as unknown as {
      v0?: { topics: xdr.ScVal[]; data: xdr.ScVal };
    };
    const v0 = body?.v0;
    if (!v0) return null;
    const topics = v0.topics;
    if (topics.length < 3) return null;

    const eventName = scValToNative(topics[0]);
    if (eventName !== "transfer") return null;

    const asset = Address.fromScAddress(
      xdr.ScAddress.scAddressTypeContract(contractId),
    ).toString();
    const from = String(scValToNative(topics[1]));
    const to = String(scValToNative(topics[2]));

    const rawData = scValToNative(v0.data) as unknown;
    let amountBigInt: bigint | null = null;
    if (
      typeof rawData === "bigint" ||
      typeof rawData === "number" ||
      typeof rawData === "string"
    ) {
      amountBigInt = BigInt(rawData);
    } else if (
      rawData &&
      typeof rawData === "object" &&
      "amount" in rawData &&
      (rawData as { amount?: unknown }).amount !== undefined
    ) {
      amountBigInt = BigInt(
        (rawData as { amount: bigint | number | string }).amount,
      );
    }

    if (amountBigInt === null) return null;

    return {
      asset,
      from,
      to,
      amountStroops: amountBigInt.toString(),
    };
  } catch {
    return null;
  }
}

function extractContractEventsFromTx(
  txResp: StellarRpc.Api.GetSuccessfulTransactionResponse,
): xdr.ContractEvent[] {
  const events: xdr.ContractEvent[] = [];

  // 1. Check structured RPC `events` field if present (Protocol 23+ RPC)
  const rpcEvents = (
    txResp as unknown as {
      events?: { contractEventsXdr?: Array<xdr.ContractEvent[] | string[]> };
    }
  ).events;
  if (rpcEvents?.contractEventsXdr) {
    for (const opEvents of rpcEvents.contractEventsXdr) {
      if (!Array.isArray(opEvents)) continue;
      for (const item of opEvents) {
        try {
          const ev =
            typeof item === "string"
              ? xdr.ContractEvent.fromXDR(item, "base64")
              : item;
          events.push(ev);
        } catch {
          // ignore unparseable event
        }
      }
    }
  }

  if (events.length > 0) {
    return events;
  }

  // 2. Fallback to `resultMetaXdr` (supports TransactionMeta v3 and v4)
  const rawMeta = txResp.resultMetaXdr as unknown;
  if (!rawMeta) return events;

  try {
    const meta = (
      typeof rawMeta === "string"
        ? xdr.TransactionMeta.fromXdr(rawMeta, "base64")
        : rawMeta
    ) as unknown as {
      v?: number;
      v3?: { sorobanMeta?: { events?: xdr.ContractEvent[] } };
      v4?: {
        sorobanMeta?: { events?: xdr.ContractEvent[] };
        operations?: Array<{ events?: xdr.ContractEvent[] }>;
      };
    };

    if (meta.v === 3 && meta.v3?.sorobanMeta?.events) {
      events.push(...meta.v3.sorobanMeta.events);
    } else if (meta.v === 4 && meta.v4) {
      if (meta.v4.sorobanMeta?.events) {
        events.push(...meta.v4.sorobanMeta.events);
      }
      if (meta.v4.operations) {
        for (const op of meta.v4.operations) {
          if (op.events) events.push(...op.events);
        }
      }
    }
  } catch {
    // ignore meta parse failure
  }

  return events;
}

/**
 * Independently query Soroban RPC (`getTransaction`) to verify that a settled
 * transaction succeeded on-chain, capture its ledger sequence, and confirm that
 * the emitted SEP-41 `transfer` event matches the expected payer, payee, asset,
 * and amount.
 */
export async function reconcileTransaction(
  txHash: string,
  expected: ExpectedTransfer,
  options: { rpcUrl?: string } = {},
): Promise<ReconciliationResult> {
  const rpcUrl = options.rpcUrl ?? STELLAR_TESTNET.RPC_URL;
  const rpcServer = new StellarRpc.Server(rpcUrl);

  const resp = await rpcServer.getTransaction(txHash);

  if (resp.status === StellarRpc.Api.GetTransactionStatus.NOT_FOUND) {
    return {
      txHash,
      status: "NOT_FOUND",
      confirmed: false,
      matchesExpected: false,
      ledgerSequence: null,
      transferVerified: false,
      observedTransfers: [],
      mismatchReason: "Transaction not found on Soroban RPC",
    };
  }

  if (resp.status === StellarRpc.Api.GetTransactionStatus.FAILED) {
    return {
      txHash,
      status: "FAILED",
      confirmed: false,
      matchesExpected: false,
      ledgerSequence: resp.ledger ?? null,
      transferVerified: false,
      observedTransfers: [],
      mismatchReason: "Transaction failed on-chain",
    };
  }

  const expectedAmount = BigInt(expected.amountStroops).toString();
  const contractEvents = extractContractEventsFromTx(resp);
  const observedTransfers: ObservedTransfer[] = [];
  for (const ev of contractEvents) {
    const parsed = parseContractEventTransfer(ev);
    if (parsed) {
      observedTransfers.push(parsed);
    }
  }

  const matchingTransfer = observedTransfers.find(
    (t) =>
      t.asset === expected.asset &&
      t.from === expected.from &&
      t.to === expected.to &&
      t.amountStroops === expectedAmount,
  );

  const transferVerified = Boolean(matchingTransfer);
  let mismatchReason: string | undefined;
  if (!transferVerified) {
    if (observedTransfers.length === 0) {
      mismatchReason =
        "Transaction succeeded on-chain but no SEP-41 transfer events were decoded from result metadata";
    } else {
      mismatchReason = `No transfer event matched expected (${expected.from} -> ${expected.to}, ${expectedAmount} on ${expected.asset}); observed ${observedTransfers.length} transfer(s)`;
    }
  }

  return {
    txHash,
    status: "SUCCESS",
    confirmed: true,
    matchesExpected: transferVerified,
    ledgerSequence: resp.ledger,
    transferVerified,
    observedTransfers,
    mismatchReason,
  };
}

/**
 * Check whether the Stellar network's current ledger sequence has strictly passed
 * an ambiguous in-flight authorization's `expirationLedger`.
 *
 * Reserved budget MUST NOT be released while `currentLedger <= expirationLedger`,
 * because the signed Soroban authorization could still land on-chain before expiry.
 */
export async function checkAmbiguousPaymentWindow(
  smartAccountId: string,
  recipient: string,
  amountStroops: bigint | string,
  expirationLedger: number,
  options: { rpcUrl?: string } = {},
): Promise<AmbiguousPaymentWindowResult> {
  const rpcUrl = options.rpcUrl ?? STELLAR_TESTNET.RPC_URL;
  const rpcServer = new StellarRpc.Server(rpcUrl);

  const latest = await rpcServer.getLatestLedger();
  const currentLedger = latest.sequence;
  const expired = currentLedger > expirationLedger;
  const ledgersRemaining = expired ? 0 : expirationLedger - currentLedger;
  const amountStr = BigInt(amountStroops).toString();

  return {
    currentLedger,
    expirationLedger,
    expired,
    canReleaseReservedBudget: expired,
    ledgersRemaining,
    smartAccountId,
    recipient,
    amountStroops: amountStr,
    reason: expired
      ? `Ledger ${currentLedger} has passed expirationLedger ${expirationLedger}; safe to release reserved budget (${amountStr} stroops).`
      : `Ledger ${currentLedger} has not yet passed expirationLedger ${expirationLedger} (${ledgersRemaining} ledgers remaining); keep budget reserved to prevent double-spend.`,
  };
}

export interface HorizonPathPaymentObservation {
  from: string;
  to: string;
  sourceAsset: string;
  sourceAmountStroops: string;
  destAsset: string;
  destAmountStroops: string;
  destMinStroops?: string;
  path: Array<{ code: string; issuer?: string }>;
}

export interface HorizonReconciliationResult {
  txHash: string;
  status: "SUCCESS" | "FAILED" | "NOT_FOUND";
  confirmed: boolean;
  successful: boolean;
  ledgerSequence: number | null;
  feeCharged: string | null;
  sourceAccount: string | null;
  operationCount: number;
  pathPayments: HorizonPathPaymentObservation[];
  mismatchReason?: string;
}

interface HorizonOperationRecord {
  type?: string;
  from?: string;
  to?: string;
  source_asset_type?: string;
  source_asset_code?: string;
  source_asset_issuer?: string;
  source_amount?: string;
  asset_type?: string;
  asset_code?: string;
  asset_issuer?: string;
  amount?: string;
  destination_min?: string;
  path?: Array<{
    asset_type?: string;
    asset_code?: string;
    asset_issuer?: string;
  }>;
}

function formatHorizonAsset(
  assetType?: string,
  assetCode?: string,
  assetIssuer?: string,
): string {
  if (assetType === "native" || !assetCode) {
    return "XLM";
  }
  return assetIssuer ? `${assetCode}:${assetIssuer}` : assetCode;
}

/**
 * Reconcile a Classic Stellar transaction (e.g. `pathPaymentStrictSend` SDEX swap)
 * against Horizon `/transactions/{txHash}` and `/transactions/{txHash}/operations`.
 */
export async function reconcileHorizonTransaction(
  txHash: string,
  horizonUrl: string = STELLAR_TESTNET.HORIZON_URL,
  options: { fetchFn?: typeof fetch } = {},
): Promise<HorizonReconciliationResult> {
  const fetchFn = options.fetchFn ?? globalThis.fetch;
  const base = horizonUrl.replace(/\/+$/, "");
  const txRes = await fetchFn(
    `${base}/transactions/${encodeURIComponent(txHash)}`,
    { headers: { Accept: "application/json" } },
  );

  if (txRes.status === 404) {
    return {
      txHash,
      status: "NOT_FOUND",
      confirmed: false,
      successful: false,
      ledgerSequence: null,
      feeCharged: null,
      sourceAccount: null,
      operationCount: 0,
      pathPayments: [],
      mismatchReason: "Transaction not found on Horizon",
    };
  }

  if (!txRes.ok) {
    const body = await txRes.text().catch(() => "");
    throw new Error(
      `Horizon /transactions/${txHash} failed (${txRes.status}): ${body}`,
    );
  }

  const txJson = (await txRes.json()) as {
    successful?: boolean;
    ledger?: number;
    fee_charged?: string;
    source_account?: string;
    operation_count?: number;
  };

  const successful = Boolean(txJson.successful);
  const ledgerSequence =
    typeof txJson.ledger === "number" ? txJson.ledger : null;
  const feeCharged =
    txJson.fee_charged !== undefined ? String(txJson.fee_charged) : null;
  const sourceAccount =
    txJson.source_account !== undefined ? String(txJson.source_account) : null;
  const operationCount =
    typeof txJson.operation_count === "number" ? txJson.operation_count : 0;

  if (!successful) {
    return {
      txHash,
      status: "FAILED",
      confirmed: false,
      successful: false,
      ledgerSequence,
      feeCharged,
      sourceAccount,
      operationCount,
      pathPayments: [],
      mismatchReason: "Transaction failed on Horizon",
    };
  }

  const opsRes = await fetchFn(
    `${base}/transactions/${encodeURIComponent(txHash)}/operations?limit=100`,
    { headers: { Accept: "application/json" } },
  );

  if (!opsRes.ok) {
    const body = await opsRes.text().catch(() => "");
    throw new Error(
      `Horizon /transactions/${txHash}/operations failed (${opsRes.status}): ${body}`,
    );
  }

  const opsJson = (await opsRes.json()) as {
    _embedded?: { records?: HorizonOperationRecord[] };
  };
  const records = Array.isArray(opsJson._embedded?.records)
    ? opsJson._embedded.records
    : [];

  const pathPayments: HorizonPathPaymentObservation[] = [];
  for (const op of records) {
    if (op.type !== "path_payment_strict_send") continue;
    pathPayments.push({
      from: String(op.from ?? ""),
      to: String(op.to ?? ""),
      sourceAsset: formatHorizonAsset(
        op.source_asset_type,
        op.source_asset_code,
        op.source_asset_issuer,
      ),
      sourceAmountStroops: op.source_amount
        ? decimalToStroops(op.source_amount).toString()
        : "0",
      destAsset: formatHorizonAsset(
        op.asset_type,
        op.asset_code,
        op.asset_issuer,
      ),
      destAmountStroops: op.amount
        ? decimalToStroops(op.amount).toString()
        : "0",
      destMinStroops: op.destination_min
        ? decimalToStroops(op.destination_min).toString()
        : undefined,
      path: Array.isArray(op.path)
        ? op.path.map((hop) =>
            hop.asset_type === "native" || !hop.asset_code
              ? { code: "XLM" }
              : { code: hop.asset_code, issuer: hop.asset_issuer },
          )
        : [],
    });
  }

  return {
    txHash,
    status: "SUCCESS",
    confirmed: true,
    successful: true,
    ledgerSequence,
    feeCharged,
    sourceAccount,
    operationCount: operationCount || records.length,
    pathPayments,
    mismatchReason:
      pathPayments.length === 0
        ? "Transaction succeeded on Horizon but contained no path_payment_strict_send operations"
        : undefined,
  };
}
