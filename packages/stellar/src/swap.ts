import {
  Asset,
  BASE_FEE,
  Horizon,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  xdr,
} from "@stellar/stellar-sdk";
import {
  STELLAR_TESTNET,
  decimalToStroops,
  stroopsToDecimal,
} from "@evidencebudget/shared";

export type SwapNetwork = "testnet" | "mainnet";

export type SwapAssetInput =
  | string
  | {
      code: string;
      issuer?: string;
    };

export interface ResolvedSwapAsset {
  code: string;
  issuer?: string;
  isNative: boolean;
  canonical: string;
}

export interface HorizonPathAsset {
  asset_type: "native" | "credit_alphanum4" | "credit_alphanum12";
  asset_code?: string;
  asset_issuer?: string;
}

export interface HorizonStrictSendRecord {
  source_asset_type: string;
  source_asset_code?: string;
  source_asset_issuer?: string;
  source_amount: string;
  destination_asset_type: string;
  destination_asset_code?: string;
  destination_asset_issuer?: string;
  destination_amount: string;
  path: HorizonPathAsset[];
}

export interface GetSwapQuoteParams {
  sellAsset: SwapAssetInput;
  buyAsset: SwapAssetInput;
  sellAmountStroops: bigint;
  network: SwapNetwork;
  maxSlippageBps?: number;
  fetchFn?: typeof fetch;
  nowUnixSeconds?: number;
}

export interface SwapQuoteResult {
  network: SwapNetwork;
  source: "horizon_sdex" | "mainnet_reference_quote";
  horizonUrl: string;
  sellAsset: ResolvedSwapAsset;
  buyAsset: ResolvedSwapAsset;
  sellAmountStroops: bigint;
  expectedBuyStroops: bigint;
  minBuyStroops: bigint;
  maxSlippageBps: number;
  priceImpactBps: number;
  routePath: string[];
  rawPath: HorizonPathAsset[];
  expiryUnix: number;
}

export interface ExecuteSdexSwapParams {
  sourceSecret: string;
  sellAsset: SwapAssetInput;
  buyAsset: SwapAssetInput;
  sellAmountStroops: bigint;
  minBuyStroops: bigint;
  destinationAddress?: string;
  path?: SwapAssetInput[] | HorizonPathAsset[];
  rpcHorizonUrl?: string;
  networkPassphrase?: string;
}

export interface ExecuteSdexSwapResult {
  transactionHash: string;
  ledgerSequence: number;
  destAmountStroops: string;
  feeCharged: string;
  trustlineCreated: boolean;
}

export interface EnsureTrustlineResult {
  created: boolean;
  transactionHash?: string;
}

export const STELLAR_MAINNET_HORIZON_URL = "https://horizon.stellar.org";
export const STELLAR_TESTNET_HORIZON_URL = STELLAR_TESTNET.HORIZON_URL;

export const CANONICAL_ASSETS: Record<
  SwapNetwork,
  Record<string, { code: string; issuer?: string }>
> = {
  testnet: {
    XLM: { code: "XLM" },
    NATIVE: { code: "XLM" },
    USDC: {
      code: "USDC",
      issuer: STELLAR_TESTNET.USDC_ISSUER_PUBLIC_KEY,
    },
    AQUA: {
      code: "AQUA",
      issuer: "GAHPYWLK6YRN7CVYZOO4H3VDRZ7PVF5UJGLZCSPAEIKJE2XSWF5LAGER",
    },
  },
  mainnet: {
    XLM: { code: "XLM" },
    NATIVE: { code: "XLM" },
    USDC: {
      code: "USDC",
      issuer: "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN",
    },
    AQUA: {
      code: "AQUA",
      issuer: "GAHPYWLK6YRN7CVYZOO4H3VDRZ7PVF5UJGLZCSPAEIKJE2XSWF5LAGER",
    },
  },
};

export function getHorizonUrl(network: SwapNetwork): string {
  return network === "mainnet"
    ? STELLAR_MAINNET_HORIZON_URL
    : STELLAR_TESTNET_HORIZON_URL;
}

export function resolveSwapAsset(
  input: SwapAssetInput,
  network: SwapNetwork,
): ResolvedSwapAsset {
  if (typeof input === "string") {
    const trimmed = input.trim();
    if (!trimmed) {
      throw new Error("Swap asset cannot be empty");
    }
    if (trimmed.includes(":")) {
      const [rawCode, rawIssuer] = trimmed.split(":");
      const code = rawCode.trim().toUpperCase();
      const issuer = rawIssuer?.trim();
      if (code === "XLM" || code === "NATIVE") {
        return { code: "XLM", isNative: true, canonical: "native" };
      }
      if (!issuer) {
        throw new Error(`Missing issuer for asset "${input}"`);
      }
      return {
        code,
        issuer,
        isNative: false,
        canonical: `${code}:${issuer}`,
      };
    }

    const upper = trimmed.toUpperCase();
    const known = CANONICAL_ASSETS[network][upper];
    if (known) {
      if (!known.issuer) {
        return { code: "XLM", isNative: true, canonical: "native" };
      }
      return {
        code: known.code,
        issuer: known.issuer,
        isNative: false,
        canonical: `${known.code}:${known.issuer}`,
      };
    }
    throw new Error(
      `Unknown asset symbol "${input}" on ${network}; provide "CODE:ISSUER" or { code, issuer }`,
    );
  }

  const code = input.code.trim().toUpperCase();
  if (!code) {
    throw new Error("Swap asset code cannot be empty");
  }
  if (code === "XLM" || code === "NATIVE") {
    return { code: "XLM", isNative: true, canonical: "native" };
  }
  const issuer =
    input.issuer?.trim() ?? CANONICAL_ASSETS[network][code]?.issuer;
  if (!issuer) {
    throw new Error(`Missing issuer for asset "${code}" on ${network}`);
  }
  return {
    code,
    issuer,
    isNative: false,
    canonical: `${code}:${issuer}`,
  };
}

export function toStellarAsset(resolved: ResolvedSwapAsset): Asset {
  if (resolved.isNative) {
    return Asset.native();
  }
  if (!resolved.issuer) {
    throw new Error(`Asset ${resolved.code} is missing an issuer`);
  }
  return new Asset(resolved.code, resolved.issuer);
}

/**
 * Exact integer-stroops slippage calculation:
 * `minBuyStroops = (expectedBuyStroops * (10000n - BigInt(maxSlippageBps))) / 10000n`
 */
export function calculateMinBuyStroops(
  expectedBuyStroops: bigint,
  maxSlippageBps: number,
): bigint {
  if (expectedBuyStroops < 0n) {
    throw new Error(
      `expectedBuyStroops must be non-negative (got ${expectedBuyStroops.toString()})`,
    );
  }
  if (
    !Number.isInteger(maxSlippageBps) ||
    maxSlippageBps < 0 ||
    maxSlippageBps > 10_000
  ) {
    throw new Error(
      `maxSlippageBps must be an integer between 0 and 10000 (got ${maxSlippageBps})`,
    );
  }
  return (expectedBuyStroops * (10_000n - BigInt(maxSlippageBps))) / 10_000n;
}

function getAssetTypeString(
  asset: ResolvedSwapAsset,
): "native" | "credit_alphanum4" | "credit_alphanum12" {
  if (asset.isNative) return "native";
  return asset.code.length <= 4 ? "credit_alphanum4" : "credit_alphanum12";
}

async function fetchStrictSendPaths(
  horizonUrl: string,
  sellAsset: ResolvedSwapAsset,
  buyAsset: ResolvedSwapAsset,
  sellAmountStroops: bigint,
  fetchFn: typeof fetch,
): Promise<HorizonStrictSendRecord[]> {
  const params = new URLSearchParams({
    source_asset_type: getAssetTypeString(sellAsset),
    source_amount: stroopsToDecimal(sellAmountStroops, 7),
    destination_assets: buyAsset.canonical,
  });
  if (!sellAsset.isNative && sellAsset.issuer) {
    params.set("source_asset_code", sellAsset.code);
    params.set("source_asset_issuer", sellAsset.issuer);
  }

  const base = horizonUrl.replace(/\/+$/, "");
  const url = `${base}/paths/strict-send?${params.toString()}`;
  const res = await fetchFn(url, {
    headers: { Accept: "application/json" },
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(
      `Horizon /paths/strict-send failed (${res.status}): ${body}`,
    );
  }
  const data = (await res.json()) as {
    _embedded?: { records?: HorizonStrictSendRecord[] };
  };
  return Array.isArray(data._embedded?.records) ? data._embedded.records : [];
}

function selectBestStrictSendRecord(
  records: HorizonStrictSendRecord[],
): HorizonStrictSendRecord | null {
  let best: HorizonStrictSendRecord | null = null;
  let bestAmount = -1n;

  for (const record of records) {
    if (!record.destination_amount) continue;
    let amt: bigint;
    try {
      amt = decimalToStroops(record.destination_amount);
    } catch {
      continue;
    }
    if (amt > bestAmount) {
      bestAmount = amt;
      best = record;
    }
  }
  return best;
}

function buildRoutePath(
  sellCode: string,
  buyCode: string,
  path: HorizonPathAsset[],
): string[] {
  const hops = path.map((hop) =>
    hop.asset_type === "native" ? "XLM" : (hop.asset_code ?? "UNKNOWN"),
  );
  return [sellCode, ...hops, buyCode];
}

function appendOrderBookAssetParams(
  params: URLSearchParams,
  prefix: "selling" | "buying",
  asset: ResolvedSwapAsset,
): void {
  params.set(`${prefix}_asset_type`, getAssetTypeString(asset));
  if (!asset.isNative && asset.issuer) {
    params.set(`${prefix}_asset_code`, asset.code);
    params.set(`${prefix}_asset_issuer`, asset.issuer);
  }
}

async function fetchSingleHopPriceImpactBps(
  horizonUrl: string,
  sellAsset: ResolvedSwapAsset,
  buyAsset: ResolvedSwapAsset,
  sellAmountStroops: bigint,
  expectedBuyStroops: bigint,
  fetchFn: typeof fetch,
): Promise<number> {
  if (sellAmountStroops <= 0n || expectedBuyStroops <= 0n) {
    return 0;
  }
  try {
    const params = new URLSearchParams({ limit: "1" });
    appendOrderBookAssetParams(params, "selling", sellAsset);
    appendOrderBookAssetParams(params, "buying", buyAsset);

    const base = horizonUrl.replace(/\/+$/, "");
    const url = `${base}/order_book?${params.toString()}`;
    const res = await fetchFn(url, {
      headers: { Accept: "application/json" },
    });
    if (!res.ok) return 0;

    const data = (await res.json()) as {
      bids?: Array<{ price?: string; price_r?: { n: number; d: number } }>;
    };
    const topBid = data.bids?.[0];
    if (!topBid) return 0;

    const spotPrice =
      topBid.price_r && topBid.price_r.d > 0
        ? topBid.price_r.n / topBid.price_r.d
        : Number(topBid.price);
    if (!Number.isFinite(spotPrice) || spotPrice <= 0) return 0;

    const execPrice = Number(expectedBuyStroops) / Number(sellAmountStroops);
    if (!Number.isFinite(execPrice) || execPrice <= 0) return 0;

    const impactBps = Math.round(((spotPrice - execPrice) / spotPrice) * 10_000);
    return impactBps > 0 ? impactBps : 0;
  } catch {
    return 0;
  }
}

/**
 * Query Stellar Horizon `/paths/strict-send` for an SDEX swap quote.
 *
 * On Testnet, if 0 paths are returned (for example `USDC -> AQUA` where Testnet
 * lacks a canonical pool), gracefully checks Mainnet Horizon `/paths/strict-send`
 * and returns a quote explicitly labeled `source: "mainnet_reference_quote"`.
 */
export async function getSwapQuote(
  params: GetSwapQuoteParams,
): Promise<SwapQuoteResult> {
  if (params.sellAmountStroops <= 0n) {
    throw new Error(
      `sellAmountStroops must be positive (got ${params.sellAmountStroops.toString()})`,
    );
  }

  const maxSlippageBps = params.maxSlippageBps ?? 100;
  const fetchFn = params.fetchFn ?? globalThis.fetch;
  const nowUnix = params.nowUnixSeconds ?? Math.floor(Date.now() / 1000);

  const sellAsset = resolveSwapAsset(params.sellAsset, params.network);
  const buyAsset = resolveSwapAsset(params.buyAsset, params.network);
  const primaryHorizonUrl = getHorizonUrl(params.network);

  let records = await fetchStrictSendPaths(
    primaryHorizonUrl,
    sellAsset,
    buyAsset,
    params.sellAmountStroops,
    fetchFn,
  );
  let best = selectBestStrictSendRecord(records);
  let source: SwapQuoteResult["source"] = "horizon_sdex";
  let usedHorizonUrl = primaryHorizonUrl;
  let quotedSellAsset = sellAsset;
  let quotedBuyAsset = buyAsset;

  if (!best && params.network === "testnet") {
    const mainnetSell = resolveSwapAsset(
      typeof params.sellAsset === "string" && !params.sellAsset.includes(":")
        ? params.sellAsset
        : sellAsset.code,
      "mainnet",
    );
    const mainnetBuy = resolveSwapAsset(
      typeof params.buyAsset === "string" && !params.buyAsset.includes(":")
        ? params.buyAsset
        : buyAsset.code,
      "mainnet",
    );
    records = await fetchStrictSendPaths(
      STELLAR_MAINNET_HORIZON_URL,
      mainnetSell,
      mainnetBuy,
      params.sellAmountStroops,
      fetchFn,
    );
    best = selectBestStrictSendRecord(records);
    if (best) {
      source = "mainnet_reference_quote";
      usedHorizonUrl = STELLAR_MAINNET_HORIZON_URL;
      quotedSellAsset = mainnetSell;
      quotedBuyAsset = mainnetBuy;
    }
  }

  if (!best) {
    throw new Error(
      `No SDEX swap path found for ${sellAsset.code} -> ${buyAsset.code} on ${params.network}`,
    );
  }

  const expectedBuyStroops = decimalToStroops(best.destination_amount);
  const minBuyStroops = calculateMinBuyStroops(
    expectedBuyStroops,
    maxSlippageBps,
  );
  const rawPath = Array.isArray(best.path) ? best.path : [];
  const routePath = buildRoutePath(
    quotedSellAsset.code,
    quotedBuyAsset.code,
    rawPath,
  );
  const priceImpactBps =
    rawPath.length === 0
      ? await fetchSingleHopPriceImpactBps(
          usedHorizonUrl,
          quotedSellAsset,
          quotedBuyAsset,
          params.sellAmountStroops,
          expectedBuyStroops,
          fetchFn,
        )
      : 0;

  return {
    network: params.network,
    source,
    horizonUrl: usedHorizonUrl,
    sellAsset: quotedSellAsset,
    buyAsset: quotedBuyAsset,
    sellAmountStroops: params.sellAmountStroops,
    expectedBuyStroops,
    minBuyStroops,
    maxSlippageBps,
    priceImpactBps,
    routePath,
    rawPath,
    expiryUnix: nowUnix + 120,
  };
}

/**
 * Ensure an account has a Horizon trustline for `asset` before receiving it.
 * If the asset is native XLM or the trustline already exists, this is a no-op.
 */
export async function ensureTrustlineIfNeeded(
  accountSecret: string,
  asset: Asset,
  horizonUrl: string = STELLAR_TESTNET_HORIZON_URL,
  networkPassphrase: string = Networks.TESTNET,
): Promise<EnsureTrustlineResult> {
  if (asset.isNative()) {
    return { created: false };
  }

  const keypair = Keypair.fromSecret(accountSecret);
  const server = new Horizon.Server(horizonUrl);
  const account = await server.loadAccount(keypair.publicKey());

  const hasTrustline = account.balances.some((b) => {
    const bal = b as {
      asset_type?: string;
      asset_code?: string;
      asset_issuer?: string;
    };
    return (
      bal.asset_type !== "native" &&
      bal.asset_code === asset.getCode() &&
      bal.asset_issuer === asset.getIssuer()
    );
  });

  if (hasTrustline) {
    return { created: false };
  }

  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase,
  })
    .addOperation(Operation.changeTrust({ asset }))
    .setTimeout(60)
    .build();

  tx.sign(keypair);
  const resp = await server.submitTransaction(tx);
  return { created: true, transactionHash: resp.hash };
}

function parsePathPaymentResult(resultXdr?: string): {
  destAmountStroops: string | null;
  feeCharged: string | null;
} {
  if (!resultXdr) return { destAmountStroops: null, feeCharged: null };
  try {
    const txRes = xdr.TransactionResult.fromXDR(resultXdr, "base64") as unknown as {
      feeCharged?: { toString(): string };
      result?: {
        results?: () => Array<{
          tr?: () => {
            pathPaymentStrictSendResult?: () => {
              success?: () => { last?: () => { amount?: () => { toString(): string } } };
            };
          };
        }>;
      };
    };
    const feeCharged = txRes.feeCharged ? txRes.feeCharged.toString() : null;
    const opResults = txRes.result?.results?.();
    if (!opResults || opResults.length === 0) {
      return { destAmountStroops: null, feeCharged };
    }
    const last = opResults[0]
      ?.tr?.()
      ?.pathPaymentStrictSendResult?.()
      ?.success?.()
      ?.last?.();
    const destAmountStroops = last?.amount ? BigInt(last.amount().toString()).toString() : null;
    return { destAmountStroops, feeCharged };
  } catch {
    return { destAmountStroops: null, feeCharged: null };
  }
}

function convertPathToAssets(
  path: SwapAssetInput[] | HorizonPathAsset[] | undefined,
  network: SwapNetwork,
): Asset[] {
  if (!path || path.length === 0) return [];
  return path.map((item) => {
    if (typeof item === "object" && "asset_type" in item) {
      if (item.asset_type === "native") {
        return Asset.native();
      }
      if (!item.asset_code || !item.asset_issuer) {
        throw new Error("Invalid HorizonPathAsset in path");
      }
      return new Asset(item.asset_code, item.asset_issuer);
    }
    return toStellarAsset(resolveSwapAsset(item, network));
  });
}

/**
 * Execute a Classic Stellar SDEX swap via `Operation.pathPaymentStrictSend`
 * and submit to Horizon. Automatically creates a trustline for `buyAsset`
 * when `destinationAddress` is the source account and lacks one.
 */
export async function executeSdexSwap(
  params: ExecuteSdexSwapParams,
): Promise<ExecuteSdexSwapResult> {
  if (params.sellAmountStroops <= 0n) {
    throw new Error(
      `sellAmountStroops must be positive (got ${params.sellAmountStroops.toString()})`,
    );
  }
  if (params.minBuyStroops <= 0n) {
    throw new Error(
      `minBuyStroops must be positive (got ${params.minBuyStroops.toString()})`,
    );
  }

  const horizonUrl = params.rpcHorizonUrl ?? STELLAR_TESTNET_HORIZON_URL;
  const networkPassphrase = params.networkPassphrase ?? Networks.TESTNET;
  const network: SwapNetwork =
    networkPassphrase === Networks.PUBLIC ? "mainnet" : "testnet";

  const sourceKeypair = Keypair.fromSecret(params.sourceSecret);
  const destination = params.destinationAddress ?? sourceKeypair.publicKey();

  const sellResolved = resolveSwapAsset(params.sellAsset, network);
  const buyResolved = resolveSwapAsset(params.buyAsset, network);
  const sendAsset = toStellarAsset(sellResolved);
  const destAsset = toStellarAsset(buyResolved);

  let trustlineCreated = false;
  if (!destAsset.isNative() && destination === sourceKeypair.publicKey()) {
    const tl = await ensureTrustlineIfNeeded(
      params.sourceSecret,
      destAsset,
      horizonUrl,
      networkPassphrase,
    );
    trustlineCreated = tl.created;
  }

  const pathAssets = convertPathToAssets(params.path, network);

  const server = new Horizon.Server(horizonUrl);
  const account = await server.loadAccount(sourceKeypair.publicKey());

  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase,
  })
    .addOperation(
      Operation.pathPaymentStrictSend({
        sendAsset,
        sendAmount: stroopsToDecimal(params.sellAmountStroops, 7),
        destination,
        destAsset,
        destMin: stroopsToDecimal(params.minBuyStroops, 7),
        path: pathAssets,
      }),
    )
    .setTimeout(60)
    .build();

  tx.sign(sourceKeypair);
  let resp: Horizon.HorizonApi.SubmitTransactionResponse;
  try {
    resp = await server.submitTransaction(tx);
  } catch (err: unknown) {
    const resCodes = (
      err as {
        response?: {
          data?: {
            extras?: {
              result_codes?: { transaction?: string; operations?: string[] };
            };
          };
        };
      }
    )?.response?.data?.extras?.result_codes;
    if (resCodes) {
      const ops = resCodes.operations?.join(", ") || "";
      throw new Error(
        `Horizon SDEX swap failed (${resCodes.transaction ?? "tx_failed"}${ops ? `: ${ops}` : ""})`,
      );
    }
    throw err;
  }

  const parsed = parsePathPaymentResult(resp.result_xdr);
  const destAmountStroops =
    parsed.destAmountStroops ?? params.minBuyStroops.toString();
  const rawFeeCharged = (resp as unknown as { fee_charged?: string | number })
    .fee_charged;
  const feeCharged =
    rawFeeCharged !== undefined
      ? String(rawFeeCharged)
      : (parsed.feeCharged ?? BASE_FEE);

  return {
    transactionHash: resp.hash,
    ledgerSequence: resp.ledger,
    destAmountStroops,
    feeCharged,
    trustlineCreated,
  };
}
