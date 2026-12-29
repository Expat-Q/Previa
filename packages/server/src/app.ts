import {
  createHash,
  createHmac,
  createPublicKey,
  createVerify,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import { EventEmitter } from "node:events";
import express, {
  type Express,
  type NextFunction,
  type Request,
  type Response,
} from "express";
import cors from "cors";
import { Asset, Keypair, TransactionBuilder } from "@stellar/stellar-sdk";
import {
  PolicyConfigUpdateSchema,
  STELLAR_ASSETS,
  STELLAR_TESTNET,
  StartResearchRequestSchema,
  TransactionScanRequestSchema,
  canonicalizeBase64Url,
  decimalToStroops,
  type ActionExecutionRecord,
  type AddressRegistryEntry,
  type BenchmarkReport,
  type OnChainEnforcementResult,
  type SessionMode,
  type TimelineEvent,
} from "@evidencebudget/shared";
import {
  checkAmbiguousPaymentWindow,
  computeDeterministicPasskeySmartAccountId,
  createSmartAccountFacilitatorRouter,
  deployPasskeySmartAccount,
  executeVerifiedPayout,
  getPublicKeyFromSecret,
  getSmartAccountSecurityStatus,
  getSpendingLimitState,
  getTokenBalance,
  prepareAddBackupGuardian,
  prepareAttachUserAgentRule,
  prepareDeployUserSmartAccount,
  prepareFundSmartAccount,
  prepareRevokeAgentRule,
  prepareUpdateUserSpendingLimit,
  prepareWithdrawFromSmartAccount,
  runOnChainEnforcementCheck,
  submitSignedSorobanXdr,
  verifyFreighterOwnerOnChain,
  verifyPasskeySignerOnChain,
  type OnChainEnforcementTestType,
} from "@evidencebudget/stellar";
import {
  DEFAULT_BENCHMARK_PAYEE,
  SCENARIOS,
  createDefaultProviders,
  runBenchmark,
} from "@evidencebudget/benchmark";
import { resolveLlmConfig } from "@evidencebudget/engine";
import { EvidenceBudgetDB, IdempotencyConflictError } from "./db.js";
import { createProvidersRouter } from "./providersRouter.js";
import {
  compareStrategiesOnScenario,
  decideTransactionApproval,
  previewTransactionQuote,
  scanAndProcessTransaction,
  startResearchSession,
  type TestnetRuntimeConfig,
} from "./orchestrator.js";
import {
  detectStellarAddressType,
  fetchStellarIntel,
} from "./stellarIntel.js";

export interface ServerAppOptions {
  db?: EvidenceBudgetDB;
  databasePath?: string;
  port?: number;
  baseUrl?: string;
  disableTestnet?: boolean;
}

export interface ServerAppHandle {
  app: Express;
  db: EvidenceBudgetDB;
  testnetConfigured: boolean;
  testnetConfig: TestnetRuntimeConfig | null;
  setServerBaseUrl: (url: string) => void;
}

function resolveTestnetConfigFromEnv(
  disableTestnet?: boolean,
): TestnetRuntimeConfig | null {
  if (disableTestnet) return null;

  const smartAccountId = process.env.SMART_ACCOUNT_ID?.trim();
  const agentSecret = process.env.AGENT_SIGNER_SECRET?.trim();
  const facilitatorSecret = process.env.FACILITATOR_SIGNER_SECRET?.trim();

  if (!smartAccountId || !agentSecret || !facilitatorSecret) {
    return null;
  }

  const network = (process.env.STELLAR_NETWORK?.trim() ||
    STELLAR_TESTNET.NETWORK_CAIP2) as "stellar:testnet" | "stellar:pubnet";
  const rpcUrl = process.env.STELLAR_RPC_URL?.trim() || STELLAR_TESTNET.RPC_URL;
  const assetContractId =
    process.env.PAYMENT_ASSET_CONTRACT_ID?.trim() ||
    STELLAR_TESTNET.XLM_SAC_CONTRACT_ID;
  const assetSymbol = process.env.PAYMENT_ASSET_SYMBOL?.trim() || "XLM";
  const payeeAddress =
    process.env.PROVIDER_PAYEE_ADDRESS?.trim() || DEFAULT_BENCHMARK_PAYEE;
  const contextRuleId = Number(process.env.SMART_ACCOUNT_RULE_ID ?? "1") || 1;

  return {
    smartAccountId,
    agentSecret,
    facilitatorSecret,
    contextRuleId,
    rpcUrl,
    network,
    assetContractId,
    assetSymbol,
    payeeAddress,
  };
}

/**
 * Create the Express application for EvidenceBudget.
 * Supports both live runtime (`src/index.ts`) and isolated `:memory:` tests (`test/security.test.ts`).
 */
export function createApp(options: ServerAppOptions = {}): ServerAppHandle {
  const db =
    options.db ??
    new EvidenceBudgetDB(
      options.databasePath ??
        process.env.DATABASE_PATH ??
        "./data/evidencebudget.db",
    );

  const port = options.port ?? (Number(process.env.PORT ?? "4000") || 4000);
  let serverBaseUrl = (options.baseUrl ?? `http://127.0.0.1:${port}`).replace(
    /\/$/,
    "",
  );

  const testnetConfig = resolveTestnetConfigFromEnv(options.disableTestnet);
  const testnetConfigured = testnetConfig !== null;

  const assetContractId =
    testnetConfig?.assetContractId ??
    process.env.PAYMENT_ASSET_CONTRACT_ID?.trim() ??
    STELLAR_TESTNET.XLM_SAC_CONTRACT_ID;
  const assetSymbol =
    testnetConfig?.assetSymbol ??
    process.env.PAYMENT_ASSET_SYMBOL?.trim() ??
    "XLM";
  const network =
    testnetConfig?.network ??
    process.env.STELLAR_NETWORK?.trim() ??
    STELLAR_TESTNET.NETWORK_CAIP2;
  const payeeAddress =
    testnetConfig?.payeeAddress ??
    process.env.PROVIDER_PAYEE_ADDRESS?.trim() ??
    DEFAULT_BENCHMARK_PAYEE;

  const providers = createDefaultProviders({
    payeeAddress,
    assetContractId,
    network,
    baseUrl: `${serverBaseUrl}/api`,
  });

  const timelineBus = new EventEmitter();
  timelineBus.setMaxListeners(100);

  let cachedBenchmark: BenchmarkReport | null = null;

  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", 1);

  // Baseline security headers
  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "no-referrer");
    next();
  });

  // Configurable CORS: restricted in production unless explicit allowlist is provided
  const rawCorsOrigin = process.env.CORS_ORIGIN?.trim();
  const isProductionAtBoot = process.env.NODE_ENV === "production";
  const configuredCorsOrigins =
    rawCorsOrigin && rawCorsOrigin !== "*"
      ? rawCorsOrigin
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      : [];

  if (configuredCorsOrigins.length > 0) {
    app.use(
      cors({
        origin: configuredCorsOrigins,
      }),
    );
  } else if (isProductionAtBoot) {
    app.use(cors({ origin: false }));
  } else {
    app.use(cors());
  }
  app.use(express.json({ limit: "64kb" }));

  // Fail closed in production if required secrets are missing
  const configuredSessionSecret = process.env.SESSION_HMAC_SECRET?.trim();
  const configuredOperatorKeyAtBoot = process.env.OPERATOR_API_KEY?.trim();
  if (isProductionAtBoot) {
    if (!configuredSessionSecret) {
      throw new Error(
        "FATAL: SESSION_HMAC_SECRET must be set when NODE_ENV=production.",
      );
    }
    if (!configuredOperatorKeyAtBoot) {
      throw new Error(
        "FATAL: OPERATOR_API_KEY must be set when NODE_ENV=production.",
      );
    }
  }

  const hasValidOperatorKey = (req: Request): boolean => {
    const configuredKey = process.env.OPERATOR_API_KEY?.trim();
    if (!configuredKey) return false;
    const providedKey = req.header("x-operator-key")?.trim() ?? "";
    const expectedBuf = Buffer.from(configuredKey, "utf8");
    const providedBuf = Buffer.from(providedKey, "utf8");
    return (
      expectedBuf.length === providedBuf.length &&
      timingSafeEqual(expectedBuf, providedBuf)
    );
  };

  const requireOperatorAuth = (
    req: Request,
    res: Response,
    next: NextFunction,
  ) => {
    const configuredKey = process.env.OPERATOR_API_KEY?.trim();
    if (!configuredKey) {
      if (process.env.NODE_ENV === "production") {
        res.status(503).json({
          error:
            "Service Unavailable: OPERATOR_API_KEY is not configured in production.",
        });
        return;
      }
      res.setHeader(
        "X-Auth-Warning",
        "OPERATOR_API_KEY not configured; operator auth bypassed in dev mode",
      );
      next();
      return;
    }
    if (!hasValidOperatorKey(req)) {
      res.status(401).json({
        error: "Unauthorized: valid x-operator-key header required.",
      });
      return;
    }
    next();
  };

  // Lightweight in-memory per-IP rate limiter for Testnet-spending & facilitator endpoints
  // Disabled automatically in `:memory:` tests so test suites never hit 429.
  const rateLimitDisabled = db.dbPath === ":memory:";
  const rateLimitMax =
    Number(process.env.RATE_LIMIT_MAX ?? "30") > 0
      ? Number(process.env.RATE_LIMIT_MAX ?? "30")
      : 30;
  const rateLimitWindowMs = 10 * 60 * 1000; // 10 minutes
  const MAX_RATE_LIMIT_BUCKETS = 10_000;
  const sessionHmacSecret =
    configuredSessionSecret || randomBytes(32).toString("hex");

  const issueAccountSessionToken = (smartAccountId: string): string => {
    const expiresAt = Date.now() + 24 * 60 * 60 * 1000;
    const payload = `${smartAccountId}.${expiresAt}`;
    const sig = createHmac("sha256", sessionHmacSecret)
      .update(payload)
      .digest("base64url");
    return `${payload}.${sig}`;
  };

  const verifyAccountSessionToken = (
    token: string | undefined,
    expectedSmartAccountId: string,
  ): boolean => {
    if (!token) return false;
    const parts = token.trim().split(".");
    if (parts.length !== 3) return false;
    const [accountId, expStr, sig] = parts;
    if (accountId !== expectedSmartAccountId) return false;
    const exp = Number(expStr);
    if (!Number.isFinite(exp) || exp <= Date.now()) return false;
    const expectedSig = createHmac("sha256", sessionHmacSecret)
      .update(`${accountId}.${expStr}`)
      .digest("base64url");
    if (sig.length !== expectedSig.length) return false;
    return timingSafeEqual(Buffer.from(sig), Buffer.from(expectedSig));
  };

  const isValidGAddress = (val: unknown): val is string =>
    typeof val === "string" && /^G[A-Z2-7]{55}$/.test(val.trim());
  const isValidCAddress = (val: unknown): val is string =>
    typeof val === "string" && /^C[A-Z2-7]{55}$/.test(val.trim());

  const resolveCanonicalScanAccount = (
    data: { smartAccountId?: string | null; sourceAddress?: string | null },
    runtimeTestnetConfig: TestnetRuntimeConfig | null,
  ):
    | {
        ok: true;
        canonicalAccount: string | undefined;
        sourceSa: string | undefined;
      }
    | { ok: false; status: number; error: string } => {
    const explicitSa =
      typeof data.smartAccountId === "string" && data.smartAccountId.trim()
        ? data.smartAccountId.trim()
        : undefined;
    const sourceSa = isValidCAddress(data.sourceAddress)
      ? data.sourceAddress.trim()
      : undefined;

    if (explicitSa && sourceSa && explicitSa !== sourceSa) {
      return {
        ok: false,
        status: 400,
        error: "Conflicting smartAccountId and C-address sourceAddress.",
      };
    }

    const canonicalAccount =
      explicitSa ?? sourceSa ?? runtimeTestnetConfig?.smartAccountId;

    return { ok: true, canonicalAccount, sourceSa };
  };

  const isPersonalSmartAccount = (
    smartAccountId?: string | null,
  ): boolean => {
    const clean = smartAccountId?.trim();
    if (!clean) return false;
    if (testnetConfig?.smartAccountId && clean === testnetConfig.smartAccountId) {
      return false;
    }
    return db.getUserSmartAccount(clean) !== null;
  };

  const requireAccountOrOperatorAuth = (
    req: Request,
    res: Response,
    targetSmartAccountId?: string | null,
  ): { ok: true; identity: string } | { ok: false } => {
    if (hasValidOperatorKey(req)) {
      return { ok: true, identity: "operator" };
    }
    const cleanTarget = targetSmartAccountId?.trim();
    if (cleanTarget && isPersonalSmartAccount(cleanTarget)) {
      const sessionToken = req.header("x-account-session");
      if (verifyAccountSessionToken(sessionToken, cleanTarget)) {
        return { ok: true, identity: `account:${cleanTarget}` };
      }
      res.status(401).json({
        error:
          "Valid x-account-session token or operator key required for personal Smart Account.",
      });
      return { ok: false };
    }
    return { ok: true, identity: "demo-sandbox" };
  };

  // Strict SSRF allowlist for Soroban RPC URLs
  const ALLOWED_RPC_ORIGINS = new Set<string>([
    "https://soroban-testnet.stellar.org",
    "https://mainnet.sorobanrpc.com",
  ]);
  for (const configuredRpc of [
    testnetConfig?.rpcUrl,
    process.env.STELLAR_RPC_URL?.trim(),
  ]) {
    if (!configuredRpc) continue;
    try {
      const parsed = new URL(configuredRpc);
      ALLOWED_RPC_ORIGINS.add(parsed.origin);
    } catch {
      // ignore malformed env URL
    }
  }

  class RpcUrlNotAllowedError extends Error {
    constructor(message: string) {
      super(message);
      this.name = "RpcUrlNotAllowedError";
    }
  }

  const assertAllowedRpcUrl = (rpcUrl?: string): string => {
    const defaultRpc =
      testnetConfig?.rpcUrl ??
      process.env.STELLAR_RPC_URL?.trim() ??
      STELLAR_TESTNET.RPC_URL;
    const candidate = rpcUrl?.trim();
    if (!candidate) return defaultRpc;

    let parsed: URL;
    try {
      parsed = new URL(candidate);
    } catch {
      throw new RpcUrlNotAllowedError("Invalid rpcUrl format.");
    }
    if (parsed.username || parsed.password) {
      throw new RpcUrlNotAllowedError("rpcUrl must not contain credentials.");
    }
    if (!ALLOWED_RPC_ORIGINS.has(parsed.origin)) {
      throw new RpcUrlNotAllowedError(
        `Disallowed rpcUrl origin "${parsed.origin}". Only official Stellar Soroban RPC endpoints are permitted.`,
      );
    }
    return parsed.toString().replace(/\/$/, "");
  };

  const P256_SPKI_PREFIX = Buffer.from(
    "3059301306072a8648ce3d020106082a8648ce3d030107034200",
    "hex",
  );

  const verifyWebAuthnP256Assertion = (params: {
    publicKeyHex: string;
    expectedNonce: string;
    clientDataJSONBase64Url: string;
    authenticatorDataBase64Url: string;
    signatureBase64Url: string;
  }): { ok: true; signCount: number } | { ok: false; error: string } => {
    const cleanHex = params.publicKeyHex.trim().replace(/^0x/i, "");
    if (!/^[0-9a-fA-F]{130}$/.test(cleanHex) || !cleanHex.startsWith("04")) {
      return {
        ok: false,
        error: "Invalid secp256r1 uncompressed public key.",
      };
    }

    let clientDataBuf: Buffer;
    let clientData: { type?: string; challenge?: string; origin?: string };
    try {
      clientDataBuf = Buffer.from(
        params.clientDataJSONBase64Url.trim(),
        "base64url",
      );
      clientData = JSON.parse(clientDataBuf.toString("utf8")) as {
        type?: string;
        challenge?: string;
        origin?: string;
      };
    } catch {
      return { ok: false, error: "Invalid clientDataJSON encoding or JSON." };
    }

    if (clientData.type !== "webauthn.get") {
      return {
        ok: false,
        error: `Unexpected WebAuthn clientData.type: "${String(clientData.type)}".`,
      };
    }

    const expectedCanon = canonicalizeBase64Url(params.expectedNonce);
    const actualCanon =
      typeof clientData.challenge === "string"
        ? canonicalizeBase64Url(clientData.challenge)
        : null;
    if (!expectedCanon || !actualCanon || actualCanon !== expectedCanon) {
      return { ok: false, error: "WebAuthn challenge mismatch." };
    }

    const origin = typeof clientData.origin === "string" ? clientData.origin.trim() : "";
    if (!origin || (!origin.startsWith("https://") && !origin.startsWith("http://"))) {
      return { ok: false, error: "Invalid WebAuthn origin." };
    }
    let parsedOriginUrl: URL;
    try {
      parsedOriginUrl = new URL(origin);
    } catch {
      return { ok: false, error: "Invalid WebAuthn origin URL." };
    }
    const envAllowedOrigins = process.env.WEBAUTHN_ALLOWED_ORIGINS?.trim()
      ? process.env.WEBAUTHN_ALLOWED_ORIGINS.split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      : configuredCorsOrigins;
    if (envAllowedOrigins.length > 0 && !envAllowedOrigins.includes(origin)) {
      return {
        ok: false,
        error: `WebAuthn origin "${origin}" is not in the allowed origins list.`,
      };
    }

    let authDataBuf: Buffer;
    try {
      authDataBuf = Buffer.from(
        params.authenticatorDataBase64Url.trim(),
        "base64url",
      );
    } catch {
      return { ok: false, error: "Invalid authenticatorData encoding." };
    }
    if (authDataBuf.length < 37) {
      return { ok: false, error: "authenticatorData is too short." };
    }
    const expectedRpId =
      process.env.WEBAUTHN_RP_ID?.trim() || parsedOriginUrl.hostname;
    const expectedRpIdHash = createHash("sha256")
      .update(expectedRpId, "utf8")
      .digest();
    if (!timingSafeEqual(authDataBuf.subarray(0, 32), expectedRpIdHash)) {
      return {
        ok: false,
        error: `WebAuthn rpIdHash mismatch for RP ID "${expectedRpId}".`,
      };
    }
    const flags = authDataBuf[32];
    if ((flags & 0x01) === 0) {
      return {
        ok: false,
        error: "WebAuthn User Present (UP) flag is not set.",
      };
    }
    if ((flags & 0x04) === 0) {
      return {
        ok: false,
        error: "WebAuthn User Verified (UV) flag is not set.",
      };
    }
    const signCount = authDataBuf.readUInt32BE(33);

    let sigBuf: Buffer;
    try {
      sigBuf = Buffer.from(params.signatureBase64Url.trim(), "base64url");
    } catch {
      return { ok: false, error: "Invalid WebAuthn signature encoding." };
    }
    if (sigBuf.length === 0) {
      return { ok: false, error: "Empty WebAuthn signature." };
    }

    try {
      const pubKeyBuf = Buffer.from(cleanHex, "hex");
      const spkiDer = Buffer.concat([P256_SPKI_PREFIX, pubKeyBuf]);
      const publicKey = createPublicKey({
        key: spkiDer,
        format: "der",
        type: "spki",
      });
      const clientDataHash = createHash("sha256").update(clientDataBuf).digest();
      const signedData = Buffer.concat([authDataBuf, clientDataHash]);

      const verifiedDer = createVerify("SHA256")
        .update(signedData)
        .verify(publicKey, sigBuf);
      if (verifiedDer) {
        return { ok: true, signCount };
      }

      if (sigBuf.length === 64) {
        const verifiedRaw = createVerify("SHA256")
          .update(signedData)
          .verify({ key: publicKey, dsaEncoding: "ieee-p1363" }, sigBuf);
        if (verifiedRaw) {
          return { ok: true, signCount };
        }
      }
      return { ok: false, error: "WebAuthn P-256 signature verification failed." };
    } catch (err) {
      return {
        ok: false,
        error: `WebAuthn signature verification error: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  };

  const verifyFreighterEd25519Signature = (
    ownerPublicKey: string,
    message: string,
    signatureBase64: string,
  ): boolean => {
    try {
      const cleanSig = signatureBase64.trim();
      const sigBuf = cleanSig.includes("-") || cleanSig.includes("_")
        ? Buffer.from(cleanSig, "base64url")
        : Buffer.from(cleanSig, "base64");
      if (sigBuf.length !== 64) return false;

      const kp = Keypair.fromPublicKey(ownerPublicKey);
      const rawMsg = Buffer.from(message, "utf8");
      if (kp.verify(rawMsg, sigBuf)) return true;

      const prefixed = Buffer.concat([
        Buffer.from("Stellar Signed Message:\n", "utf8"),
        rawMsg,
      ]);
      const sep53Digest = createHash("sha256").update(prefixed).digest();
      if (kp.verify(sep53Digest, sigBuf)) return true;
      if (kp.verify(prefixed, sigBuf)) return true;
      return false;
    } catch {
      return false;
    }
  };

  const rateLimitBuckets = new Map<string, { count: number; resetAt: number }>();

  const pruneRateLimitBuckets = (now = Date.now()) => {
    for (const [key, bucket] of rateLimitBuckets.entries()) {
      if (now >= bucket.resetAt) {
        rateLimitBuckets.delete(key);
      }
    }
  };

  if (!rateLimitDisabled) {
    const rateLimitSweep = setInterval(() => {
      pruneRateLimitBuckets();
    }, 5 * 60 * 1000);
    rateLimitSweep.unref();
  }

  const checkRateLimit = (req: Request, res: Response, next: NextFunction) => {
    if (rateLimitDisabled) {
      next();
      return;
    }
    const ip = req.ip || req.socket.remoteAddress || "unknown";
    const now = Date.now();
    const existing = rateLimitBuckets.get(ip);
    if (!existing || now >= existing.resetAt) {
      if (rateLimitBuckets.size >= MAX_RATE_LIMIT_BUCKETS) {
        pruneRateLimitBuckets(now);
        if (rateLimitBuckets.size >= MAX_RATE_LIMIT_BUCKETS) {
          const oldestKey = rateLimitBuckets.keys().next().value;
          if (oldestKey !== undefined) {
            rateLimitBuckets.delete(oldestKey);
          }
        }
      }
      rateLimitBuckets.set(ip, { count: 1, resetAt: now + rateLimitWindowMs });
      next();
      return;
    }
    if (existing.count >= rateLimitMax) {
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((existing.resetAt - now) / 1000),
      );
      res.setHeader("Retry-After", String(retryAfterSeconds));
      res.status(429).json({
        error: `Rate limit exceeded (${rateLimitMax} requests per 10 minutes).`,
        retryAfterSeconds,
      });
      return;
    }
    existing.count += 1;
    next();
  };

  // 1. Mount built-in Smart-Account-Aware x402 Facilitator when FACILITATOR_SIGNER_SECRET is set
  const facilitatorSecret = options.disableTestnet
    ? undefined
    : process.env.FACILITATOR_SIGNER_SECRET?.trim();
  if (facilitatorSecret) {
    const maxFee =
      Number(process.env.FACILITATOR_MAX_FEE_STROOPS ?? "10000000") ||
      10_000_000;
    app.post("/api/facilitator/settle", checkRateLimit);
    app.use(
      "/api/facilitator",
      createSmartAccountFacilitatorRouter({
        facilitatorSecret,
        network: network as "stellar:testnet" | "stellar:pubnet",
        rpcUrl:
          testnetConfig?.rpcUrl ??
          process.env.STELLAR_RPC_URL?.trim() ??
          STELLAR_TESTNET.RPC_URL,
        maxTransactionFeeStroops: maxFee,
      }),
    );
  }

  // 2. Mount Controlled Evidence Providers (/api/providers/*)
  app.use(
    "/api/providers",
    createProvidersRouter({
      providers,
      testnetConfigured,
      facilitatorUrl: testnetConfigured
        ? `${serverBaseUrl}/api/facilitator`
        : undefined,
      payeeAddress,
      assetContractId,
      network,
    }),
  );

  // 3. GET /api/health
  const agentPublicKey = testnetConfig?.agentSecret
    ? getPublicKeyFromSecret(testnetConfig.agentSecret)
    : null;

  app.get("/api/health", (_req: Request, res: Response) => {
    const llm = resolveLlmConfig();
    const readiness = db.checkReadiness();
    res.json({
      status: readiness.ok ? "ok" : "degraded",
      mode: testnetConfigured ? "testnet" : "simulated",
      testnetConfigured,
      smartAccountId: testnetConfig?.smartAccountId ?? null,
      agentPublicKey,
      assetContractId,
      assetSymbol,
      network,
      llmConfigured: llm.provider !== "none" && Boolean(llm.apiKey),
      llmProvider: llm.provider !== "none" && Boolean(llm.apiKey) ? llm.provider : null,
      db: {
        ok: readiness.ok,
        writable: readiness.writable,
        schemaVersion: readiness.schemaVersion,
      },
      timestamp: new Date().toISOString(),
    });
  });

  // 4. GET /api/scenarios — STRICTLY STRIPS groundTruthOutcome & groundTruthRationale!
  app.get("/api/scenarios", (_req: Request, res: Response) => {
    const publicScenarios = SCENARIOS.map(
      ({
        groundTruthOutcome: _gtOutcome,
        groundTruthRationale: _gtRationale,
        fixtures: _fixtures,
        ...publicFields
      }) => publicFields,
    );
    res.json({
      scenarios: publicScenarios,
      count: publicScenarios.length,
    });
  });

  // 5. GET /api/providers
  app.get("/api/providers", (_req: Request, res: Response) => {
    res.json({
      providers,
      assetContractId,
      assetSymbol,
      network,
    });
  });

  // 5b. GET /api/providers/stats (Merchant / Provider insights from persisted sessions)
  app.get("/api/providers/stats", (_req: Request, res: Response) => {
    const recentSessions = db.listSessions(100);
    const statsMap = new Map<
      string,
      {
        providerId: string;
        name: string;
        evidenceType: string;
        listedPriceStroops: string;
        isFree: boolean;
        reliabilityBps: number;
        purchasesWon: number;
        skipsNegativeNvoi: number;
        skipsResolved: number;
        skipsBudget: number;
        trapsRejected: number;
        revenueStroops: bigint;
      }
    >();

    for (const p of providers) {
      statsMap.set(p.id, {
        providerId: p.id,
        name: p.name,
        evidenceType: p.evidenceType,
        listedPriceStroops: p.listedPriceStroops,
        isFree: p.isFree,
        reliabilityBps: p.reliabilityBps,
        purchasesWon: 0,
        skipsNegativeNvoi: 0,
        skipsResolved: 0,
        skipsBudget: 0,
        trapsRejected: 0,
        revenueStroops: 0n,
      });
    }

    for (const s of recentSessions) {
      const detail = db.getFullSessionDetail(s.id);
      if (!detail) continue;
      const paidInSession = new Set<string>();
      for (const pay of detail.payments) {
        if (pay.status === "SETTLED") {
          paidInSession.add(pay.providerId);
          const row = statsMap.get(pay.providerId);
          if (row) {
            row.purchasesWon += 1;
            row.revenueStroops += BigInt(pay.amountStroops);
          }
        }
      }
      const seenSkipped = new Set<string>();
      for (const q of detail.quotes) {
        if (paidInSession.has(q.providerId) || seenSkipped.has(q.providerId)) continue;
        const row = statsMap.get(q.providerId);
        if (!row) continue;
        if (q.decision === "SKIP_NEGATIVE_NVOI" || q.decision === "SKIP_REDUNDANT") {
          row.skipsNegativeNvoi += 1;
          seenSkipped.add(q.providerId);
        } else if (q.decision === "SKIP_RESOLVED") {
          row.skipsResolved += 1;
          seenSkipped.add(q.providerId);
        } else if (q.decision === "SKIP_INSUFFICIENT_BUDGET") {
          row.skipsBudget += 1;
          seenSkipped.add(q.providerId);
        } else if (q.decision === "REJECT_ADVERSARIAL") {
          row.trapsRejected += 1;
          seenSkipped.add(q.providerId);
        }
      }
    }

    res.json({
      assetSymbol,
      sessionsAnalyzed: recentSessions.length,
      providers: Array.from(statsMap.values()).map((r) => ({
        ...r,
        revenueStroops: r.revenueStroops.toString(),
      })),
    });
  });

  // 6. POST /api/research/start (rate-limited only when mode === "testnet")
  app.post(
    "/api/research/start",
    (req: Request, res: Response, next: NextFunction) => {
      if ((req.body as { mode?: string } | undefined)?.mode === "testnet") {
        checkRateLimit(req, res, next);
        return;
      }
      next();
    },
    async (req: Request, res: Response) => {
    const parsed = StartResearchRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: "Invalid research start request",
        details: parsed.error.flatten(),
      });
      return;
    }

    try {
      const output = await startResearchSession(parsed.data, {
        db,
        providers,
        assetContractId,
        assetSymbol,
        network,
        testnetConfig,
        getServerBaseUrl: () => serverBaseUrl,
        onTimelineEvent: (event) => {
          timelineBus.emit(`session:${event.sessionId}`, event);
        },
      });
      res.status(201).json(output);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const status = message.includes("Invalid Stellar address")
        ? 400
        : message.includes("Unknown scenarioId")
          ? 404
          : message.includes("not configured")
            ? 503
            : 500;
      res.status(status).json({ error: message });
    }
  });

  // 7. GET /api/research/sessions
  app.get("/api/research/sessions", (req: Request, res: Response) => {
    const limitParam = Number(req.query.limit ?? "50");
    const limit =
      Number.isFinite(limitParam) && limitParam > 0
        ? Math.min(limitParam, 200)
        : 50;
    const sessions = db.listSessions(limit);
    res.json({ sessions, count: sessions.length });
  });

  // 8. GET /api/research/sessions/:id
  app.get("/api/research/sessions/:id", (req: Request, res: Response) => {
    const sessionId = String(req.params.id ?? "");
    const detail = db.getFullSessionDetail(sessionId);
    if (!detail) {
      res.status(404).json({ error: `Session "${sessionId}" not found` });
      return;
    }
    res.json(detail);
  });

  // 9. GET /api/research/sessions/:id/stream (SSE stream of persisted + live timeline events)
  app.get(
    "/api/research/sessions/:id/stream",
    (req: Request, res: Response) => {
      const sessionId = String(req.params.id ?? "");
      const session = db.getSession(sessionId);
      if (!session) {
        res.status(404).json({ error: `Session "${sessionId}" not found` });
        return;
      }

      res.setHeader("Content-Type", "text/event-stream");
      res.setHeader("Cache-Control", "no-cache, no-transform");
      res.setHeader("Connection", "keep-alive");
      res.flushHeaders?.();

      const sentIds = new Set<string>();
      const writeEvent = (event: TimelineEvent) => {
        if (sentIds.has(event.id)) return;
        sentIds.add(event.id);
        res.write(`id: ${event.id}\n`);
        res.write(`event: timeline\n`);
        res.write(`data: ${JSON.stringify(event)}\n\n`);
      };

      const persisted = db.getTimelineBySession(sessionId);
      for (const evt of persisted) {
        writeEvent(evt);
      }

      if (
        session.status === "COMPLETED" ||
        session.status === "ABSTAINED" ||
        session.status === "FAILED"
      ) {
        res.write(`event: done\ndata: ${JSON.stringify({ sessionId, status: session.status })}\n\n`);
        res.end();
        return;
      }

      const listener = (event: TimelineEvent) => {
        writeEvent(event);
        if (event.type === "DECISION_FINALIZED") {
          res.write(`event: done\ndata: ${JSON.stringify({ sessionId })}\n\n`);
          cleanup();
          res.end();
        }
      };

      const channel = `session:${sessionId}`;
      timelineBus.on(channel, listener);

      const cleanup = () => {
        timelineBus.off(channel, listener);
      };

      req.on("close", cleanup);
    },
  );

  // 10. POST /api/research/compare (rate-limited when mode === "testnet")
  app.post(
    "/api/research/compare",
    (req: Request, res: Response, next: NextFunction) => {
      if ((req.body as { mode?: string } | undefined)?.mode === "testnet") {
        checkRateLimit(req, res, next);
        return;
      }
      next();
    },
    async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as {
      scenarioId?: string;
      budgetDecimal?: string;
      decisionErrorCostDecimal?: string;
      mode?: "simulated" | "testnet";
      targetAddress?: string;
      stellarNetwork?: "testnet" | "mainnet";
    };

    const trimmedTarget =
      typeof body.targetAddress === "string" ? body.targetAddress.trim() : "";
    const hasValidTarget = Boolean(
      trimmedTarget && detectStellarAddressType(trimmedTarget),
    );

    if ((!body.scenarioId || typeof body.scenarioId !== "string") && !hasValidTarget) {
      res.status(400).json({ error: "scenarioId is required" });
      return;
    }

    const stellarNetwork: "testnet" | "mainnet" | undefined =
      body.stellarNetwork === "mainnet"
        ? "mainnet"
        : body.stellarNetwork === "testnet"
          ? "testnet"
          : undefined;

    try {
      const comparison = await compareStrategiesOnScenario(
        {
          scenarioId:
            typeof body.scenarioId === "string" && body.scenarioId.trim()
              ? body.scenarioId
              : "live-stellar",
          budgetDecimal: body.budgetDecimal,
          decisionErrorCostDecimal: body.decisionErrorCostDecimal,
          mode: body.mode ?? "simulated",
          targetAddress: trimmedTarget || undefined,
          stellarNetwork,
        },
        {
          db,
          providers,
          assetContractId,
          assetSymbol,
          network,
          testnetConfig,
          getServerBaseUrl: () => serverBaseUrl,
        },
      );
      res.json(comparison);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const status = message.includes("Invalid Stellar address")
        ? 400
        : message.includes("Unknown scenarioId")
          ? 404
          : 500;
      res.status(status).json({ error: message });
    }
  });

  // 11. GET /api/benchmark (cached 28-scenario benchmark report; rate-limit ?refresh=true)
  app.get(
    "/api/benchmark",
    (req: Request, res: Response, next: NextFunction) => {
      if (req.query.refresh === "true") {
        checkRateLimit(req, res, next);
        return;
      }
      next();
    },
    async (req: Request, res: Response) => {
    try {
      const forceRefresh = req.query.refresh === "true";
      if (!cachedBenchmark || forceRefresh) {
        cachedBenchmark = await runBenchmark({
          assetSymbol,
        });
      }
      res.json(cachedBenchmark);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      res.status(500).json({ error: message });
    }
  });

  // 12. POST /api/stellar/enforce-demo (live on-chain Smart Account enforcement proofs)
  app.post(
    "/api/stellar/enforce-demo",
    checkRateLimit,
    async (req: Request, res: Response) => {
      if (!testnetConfig) {
        res.status(503).json({
          configured: false,
          error:
            "Stellar Testnet Smart Account is not configured on this server.",
          instructions:
            "Run `npm run setup:testnet` to deploy a disposable OpenZeppelin v0.8.0 Smart Account on Stellar Testnet and populate SMART_ACCOUNT_ID, AGENT_SIGNER_SECRET, and FACILITATOR_SIGNER_SECRET in .env.",
        });
        return;
      }

      const requestedType = (req.body as { testType?: string } | undefined)
        ?.testType;
      const validTypes: OnChainEnforcementTestType[] = [
        "overspend",
        "admin_escalation",
        "unauthorized_method",
      ];

      const typesToRun: OnChainEnforcementTestType[] =
        requestedType &&
        validTypes.includes(requestedType as OnChainEnforcementTestType)
          ? [requestedType as OnChainEnforcementTestType]
          : validTypes;

      try {
        const results: OnChainEnforcementResult[] = [];
        for (const testType of typesToRun) {
          const checkRes = await runOnChainEnforcementCheck(
            {
              smartAccountId: testnetConfig.smartAccountId,
              agentSecret: testnetConfig.agentSecret,
              feePayerSecret: testnetConfig.facilitatorSecret,
              contextRuleId: testnetConfig.contextRuleId,
              assetContractId: testnetConfig.assetContractId,
              rpcUrl: testnetConfig.rpcUrl,
              recipientAddress: testnetConfig.payeeAddress,
            },
            testType,
          );
          results.push(checkRes);
        }

        res.json({
          configured: true,
          smartAccountId: testnetConfig.smartAccountId,
          network: testnetConfig.network,
          results,
          allPassed: results.every((r) => r.passed),
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        res.status(500).json({
          configured: true,
          error: `On-chain enforcement check failed: ${message}`,
        });
      }
    },
  );

  // 13. GET /api/stellar/intel?address=...&network=testnet|mainnet
  app.get("/api/stellar/intel", async (req: Request, res: Response) => {
    const address =
      typeof req.query.address === "string" ? req.query.address.trim() : "";
    if (!address) {
      res.status(400).json({ error: "Query parameter 'address' is required" });
      return;
    }
    const netParam =
      typeof req.query.network === "string" ? req.query.network.trim() : "";
    const stellarNetwork: "testnet" | "mainnet" =
      netParam === "mainnet" ? "mainnet" : "testnet";

    const intel = await fetchStellarIntel(address, stellarNetwork);
    res.json({ intel });
  });

  // 14. POST /api/payments/:id/reconcile — reconcile AMBIGUOUS payment via Soroban RPC expiry window
  app.post(
    "/api/payments/:id/reconcile",
    requireOperatorAuth,
    async (req: Request, res: Response) => {
      const paymentId = String(req.params.id ?? "");
      const payment = db.getPaymentById(paymentId);
      if (!payment) {
        res.status(404).json({ error: `Payment "${paymentId}" not found` });
        return;
      }

      if (payment.status !== "AMBIGUOUS") {
        res.json({
          reconciled: false,
          released: false,
          payment,
          reason: `Payment is not AMBIGUOUS (current status=${payment.status}).`,
        });
        return;
      }

      const body = (req.body ?? {}) as {
        expirationLedger?: number;
        verifiedExpired?: boolean;
      };

      if (testnetConfig) {
        const expirationLedger =
          typeof body.expirationLedger === "number" &&
          Number.isFinite(body.expirationLedger) &&
          body.expirationLedger > 0
            ? Math.floor(body.expirationLedger)
            : payment.ledgerSequence !== null
              ? payment.ledgerSequence + 100
              : null;

        if (expirationLedger === null) {
          res.status(400).json({
            error:
              "expirationLedger is required to verify ambiguous payment expiry on Soroban RPC.",
          });
          return;
        }

        try {
          const window = await checkAmbiguousPaymentWindow(
            payment.payer,
            payment.recipient,
            payment.amountStroops,
            expirationLedger,
            { rpcUrl: testnetConfig.rpcUrl },
          );

          if (window.canReleaseReservedBudget) {
            const releaseRes = db.releaseFailedReservation(
              payment.id,
              window.reason,
              { verifiedExpiredOrFailed: true },
            );
            res.json({
              reconciled: true,
              released: releaseRes.released,
              window,
              payment: releaseRes.payment,
            });
            return;
          }

          res.json({
            reconciled: true,
            released: false,
            window,
            payment,
            reason: window.reason,
          });
          return;
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          res.status(502).json({
            error: `Soroban RPC reconciliation failed: ${message}`,
          });
          return;
        }
      }

      // Simulated / unconfigured Testnet path: never release without explicit verifiedExpired
      if (body.verifiedExpired === true) {
        const releaseRes = db.releaseFailedReservation(
          payment.id,
          "Reconciled as verified expired authorization window.",
          { verifiedExpiredOrFailed: true },
        );
        res.json({
          reconciled: true,
          released: releaseRes.released,
          payment: releaseRes.payment,
        });
        return;
      }

      res.json({
        reconciled: false,
        released: false,
        payment,
        reason:
          "Stellar Testnet RPC is not configured and verifiedExpired was not confirmed; keeping reserved budget locked.",
      });
    },
  );

  // 15. POST /api/actions/execute — verdict-gated payout execution
  const DEFAULT_PAYOUT_STROOPS = 1_000_000n; // 0.10
  const MAX_PAYOUT_STROOPS = 5_000_000n; // 0.50 hard cap

  app.post(
    "/api/actions/execute",
    checkRateLimit,
    async (req: Request, res: Response) => {
      const body = (req.body ?? {}) as {
        sessionId?: string;
        targetAddress?: string;
        amountDecimal?: string;
      };

      if (!body.sessionId || typeof body.sessionId !== "string") {
        res.status(400).json({ error: "sessionId is required" });
        return;
      }

      const session = db.getSession(body.sessionId);
      if (!session) {
        res
          .status(404)
          .json({ error: `Session "${body.sessionId}" not found` });
        return;
      }

      const requiresActionAuth =
        session.mode === "testnet" ||
        Boolean(process.env.OPERATOR_API_KEY?.trim()) ||
        process.env.NODE_ENV === "production";
      if (requiresActionAuth && !hasValidOperatorKey(req)) {
        const sessionToken = req.header("x-account-session");
        const candidateAccounts = [
          session.targetAddress?.trim(),
          testnetConfig?.smartAccountId,
        ].filter((v): v is string => Boolean(v));
        const hasValidSession = candidateAccounts.some((acc) =>
          verifyAccountSessionToken(sessionToken, acc),
        );
        if (!hasValidSession) {
          if (
            process.env.NODE_ENV === "production" &&
            !process.env.OPERATOR_API_KEY?.trim()
          ) {
            res.status(503).json({
              error:
                "Service Unavailable: OPERATOR_API_KEY is not configured in production.",
            });
            return;
          }
          res.status(401).json({
            error:
              "Unauthorized: valid x-operator-key or x-account-session header required to execute payout.",
          });
          return;
        }
      }

      const decision = db.getDecisionBySession(session.id);
      if (!decision) {
        res.status(400).json({
          error: `Session "${session.id}" does not have a finalized decision yet`,
        });
        return;
      }

      // Idempotency guard: if a payout has already executed for this session, return it immediately
      const existingPayout = db.getExecutedPayoutBySession(session.id);
      if (existingPayout) {
        const registryEntry = db.getAddressRegistryEntry(
          existingPayout.targetAddress,
        );
        res.json({
          action: existingPayout,
          registryEntry,
          blocked: false,
          requiresReview: false,
          alreadyExecuted: true,
        });
        return;
      }

      let amountStroops = DEFAULT_PAYOUT_STROOPS;
      if (body.amountDecimal !== undefined) {
        try {
          amountStroops = decimalToStroops(String(body.amountDecimal));
        } catch {
          res
            .status(400)
            .json({ error: `Invalid amountDecimal: "${body.amountDecimal}"` });
          return;
        }
      }

      if (amountStroops <= 0n || amountStroops > MAX_PAYOUT_STROOPS) {
        res.status(400).json({
          error: `Payout amount must be between 0.0000001 and 0.50 ${assetSymbol} (max ${MAX_PAYOUT_STROOPS.toString()} stroops).`,
        });
        return;
      }

      const targetAddress =
        body.targetAddress?.trim() ||
        session.targetAddress?.trim() ||
        payeeAddress;
      const existingRegistry = db.getAddressRegistryEntry(targetAddress);
      const nowIso = new Date().toISOString();

      // Case 1: REJECT verdict OR address is BLOCKLISTED -> block payout
      if (
        decision.outcome === "REJECT" ||
        existingRegistry?.status === "BLOCKLIST"
      ) {
        const reason =
          existingRegistry?.status === "BLOCKLIST" &&
          decision.outcome !== "REJECT"
            ? `Payout blocked: destination ${targetAddress} is on the BLOCKLIST.`
            : `Payout blocked: EvidenceBudget verdict is REJECT (risk=${(decision.riskScoreBps / 100).toFixed(1)}%).`;

        const registryEntry: AddressRegistryEntry = db.upsertAddressRegistry({
          address: targetAddress,
          label: existingRegistry?.label || session.supplierName,
          status: "BLOCKLIST",
          lastSessionId: session.id,
          lastOutcome: decision.outcome,
          notes: reason,
          updatedAt: nowIso,
        });

        const action: ActionExecutionRecord = db.insertActionExecution({
          id: `act_${randomUUID().slice(0, 12)}`,
          sessionId: session.id,
          targetAddress,
          actionType: "PAYOUT_BLOCKED",
          amountStroops: amountStroops.toString(),
          assetSymbol: session.assetSymbol,
          transactionHash: null,
          ledgerSequence: null,
          status: "BLOCKED",
          reason,
          createdAt: nowIso,
        });

        res.json({
          action,
          registryEntry,
          blocked: true,
          requiresReview: false,
        });
        return;
      }

      const hasSessionHumanOverride =
        existingRegistry?.status === "ALLOWLIST" &&
        existingRegistry.lastSessionId === session.id;

      // Case 2: ABSTAIN verdict without an explicit human override for THIS session -> pause into human review queue
      if (decision.outcome === "ABSTAIN" && !hasSessionHumanOverride) {
        const reason = `Auto-payout paused for human review: EvidenceBudget verdict is ABSTAIN (ambiguity=${(decision.ambiguityBps / 100).toFixed(1)}%).`;

        const registryEntry: AddressRegistryEntry = db.upsertAddressRegistry({
          address: targetAddress,
          label: existingRegistry?.label || session.supplierName,
          status: "PENDING_REVIEW",
          lastSessionId: session.id,
          lastOutcome: "ABSTAIN",
          notes: reason,
          updatedAt: nowIso,
        });

        const action: ActionExecutionRecord = db.insertActionExecution({
          id: `act_${randomUUID().slice(0, 12)}`,
          sessionId: session.id,
          targetAddress,
          actionType: "PAYOUT_BLOCKED",
          amountStroops: amountStroops.toString(),
          assetSymbol: session.assetSymbol,
          transactionHash: null,
          ledgerSequence: null,
          status: "PENDING_REVIEW",
          reason,
          createdAt: nowIso,
        });

        res.json({
          action,
          registryEntry,
          blocked: false,
          requiresReview: true,
        });
        return;
      }

      // Case 3: APPROVE verdict OR ALLOWLIST override -> execute payout
      let txHash: string;
      let ledgerSequence: number | null = null;
      let modeNote: string;

      if (testnetConfig && session.mode === "testnet") {
        // Enforce active daily cap (operator-tightened cap <= on-chain Soroban SpendingLimit)
        try {
          const slPayload = await buildSpendingLimitPayload();
          const spentToday = BigInt(slPayload.spentTodayStroops);
          const activeDailyCap = BigInt(slPayload.activeDailyCapStroops);
          if (spentToday + amountStroops > activeDailyCap) {
            const reason = `Payout blocked by daily spend guard: ${formatStroopsFixed2(spentToday)} / ${formatStroopsFixed2(activeDailyCap)} ${session.assetSymbol} already spent today (requested ${formatStroopsFixed2(amountStroops)} ${session.assetSymbol}).`;
            const registryEntry: AddressRegistryEntry = db.upsertAddressRegistry({
              address: targetAddress,
              label: existingRegistry?.label || session.supplierName,
              status: existingRegistry?.status ?? "PENDING_REVIEW",
              lastSessionId: session.id,
              lastOutcome: decision.outcome,
              notes: reason,
              updatedAt: nowIso,
            });
            const action: ActionExecutionRecord = db.insertActionExecution({
              id: `act_${randomUUID().slice(0, 12)}`,
              sessionId: session.id,
              targetAddress,
              actionType: "PAYOUT_BLOCKED",
              amountStroops: amountStroops.toString(),
              assetSymbol: session.assetSymbol,
              transactionHash: null,
              ledgerSequence: null,
              status: "BLOCKED",
              reason,
              createdAt: nowIso,
            });
            res.status(403).json({
              error: reason,
              action,
              registryEntry,
              blocked: true,
              requiresReview: false,
            });
            return;
          }
        } catch {
          // If Soroban RPC read fails transiently, fall through to on-chain __check_auth enforcement
        }

        // Send directly to targetAddress when it's a valid Testnet Stellar address;
        // for Mainnet-only targets (e.g. AQUA mainnet issuer) or scenario IDs, settle to the verified Testnet escrow payee.
        const isDirectTestnetRecipient =
          detectStellarAddressType(targetAddress) !== null &&
          session.stellarIntel?.network !== "mainnet";
        const recipientAddress = isDirectTestnetRecipient
          ? targetAddress
          : testnetConfig.payeeAddress;

        try {
          const payoutRes = await executeVerifiedPayout(
            {
              smartAccountId: testnetConfig.smartAccountId,
              agentSecret: testnetConfig.agentSecret,
              facilitatorSecret: testnetConfig.facilitatorSecret,
              contextRuleId: testnetConfig.contextRuleId,
              assetContractId: testnetConfig.assetContractId,
              rpcUrl: testnetConfig.rpcUrl,
            },
            {
              recipientAddress,
              amountStroops,
            },
          );
          txHash = payoutRes.transactionHash;
          ledgerSequence = payoutRes.ledgerSequence;
          modeNote = isDirectTestnetRecipient
            ? `Settled on-chain via Stellar Testnet Smart Account (ledger ${ledgerSequence}).`
            : `Settled on-chain via Stellar Testnet Smart Account to verified Testnet escrow (ledger ${ledgerSequence}).`;
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          res.status(502).json({
            error: `On-chain verified payout failed: ${message}`,
          });
          return;
        }
      } else {
        txHash = `sim_payout_${randomUUID().replace(/-/g, "").slice(0, 20)}`;
        ledgerSequence = null;
        modeNote = `Simulated payout recorded (${session.mode} mode).`;
      }

      const reason =
        decision.outcome === "APPROVE"
          ? `Payout executed after APPROVE verdict. ${modeNote}`
          : `Payout executed via human ALLOWLIST override. ${modeNote}`;

      const registryEntry: AddressRegistryEntry = db.upsertAddressRegistry({
        address: targetAddress,
        label: existingRegistry?.label || session.supplierName,
        status: "ALLOWLIST",
        lastSessionId: session.id,
        lastOutcome: decision.outcome,
        notes: reason,
        updatedAt: nowIso,
      });

      const action: ActionExecutionRecord = db.insertActionExecution({
        id: `act_${randomUUID().slice(0, 12)}`,
        sessionId: session.id,
        targetAddress,
        actionType: "PAYOUT_EXECUTED",
        amountStroops: amountStroops.toString(),
        assetSymbol: session.assetSymbol,
        transactionHash: txHash,
        ledgerSequence,
        status: "EXECUTED",
        reason,
        createdAt: nowIso,
      });

      res.json({
        action,
        registryEntry,
        blocked: false,
        requiresReview: false,
      });
    },
  );

  // 16. POST /api/actions/review — human review override for PENDING_REVIEW / registry entries
  app.post(
    "/api/actions/review",
    requireOperatorAuth,
    (req: Request, res: Response) => {
    const body = (req.body ?? {}) as {
      sessionId?: string;
      address?: string;
      decision?: "APPROVE_OVERRIDE" | "BLOCK" | "BLOCK_ADDRESS";
      notes?: string;
    };

    if (!body.sessionId || typeof body.sessionId !== "string") {
      res.status(400).json({ error: "sessionId is required" });
      return;
    }
    if (!body.address || typeof body.address !== "string" || !body.address.trim()) {
      res.status(400).json({ error: "address is required" });
      return;
    }
    if (
      body.decision !== "APPROVE_OVERRIDE" &&
      body.decision !== "BLOCK" &&
      body.decision !== "BLOCK_ADDRESS"
    ) {
      res
        .status(400)
        .json({
          error:
            "decision must be 'APPROVE_OVERRIDE', 'BLOCK', or 'BLOCK_ADDRESS'",
        });
      return;
    }

    const session = db.getSession(body.sessionId);
    if (!session) {
      res.status(404).json({ error: `Session "${body.sessionId}" not found` });
      return;
    }

    const address = body.address.trim();
    const existing = db.getAddressRegistryEntry(address);
    const sessionDecision = db.getDecisionBySession(session.id);
    const nowIso = new Date().toISOString();

    const isApprove = body.decision === "APPROVE_OVERRIDE";
    const nextStatus = isApprove ? "ALLOWLIST" : "BLOCKLIST";
    const notes =
      body.notes?.trim() ||
      (isApprove
        ? "Human reviewer approved override and added address to ALLOWLIST."
        : "Human reviewer denied request and added address to BLOCKLIST.");

    const registryEntry: AddressRegistryEntry = db.upsertAddressRegistry({
      address,
      label: existing?.label || session.supplierName,
      status: nextStatus,
      lastSessionId: session.id,
      lastOutcome: sessionDecision?.outcome ?? existing?.lastOutcome ?? null,
      notes,
      updatedAt: nowIso,
    });

    const action: ActionExecutionRecord = db.insertActionExecution({
      id: `act_${randomUUID().slice(0, 12)}`,
      sessionId: session.id,
      targetAddress: address,
      actionType: isApprove ? "REVIEW_APPROVED" : "REVIEW_DENIED",
      amountStroops: null,
      assetSymbol: session.assetSymbol,
      transactionHash: null,
      ledgerSequence: null,
      status: "RESOLVED",
      reason: notes,
      createdAt: nowIso,
    });

    res.json({ action, registryEntry });
  });

  // 17. GET /api/ledger — unified payments, actions, and address registry ledger
  app.get("/api/ledger", (req: Request, res: Response) => {
    const limitParam = Number(req.query.limit ?? "50");
    const limit =
      Number.isFinite(limitParam) && limitParam > 0
        ? Math.min(limitParam, 200)
        : 50;

    const summary = db.getLedgerSummaryStats();
    const payments = db.listRecentPayments(limit);
    const actions = db.listActionExecutions(limit);
    const registry = db.listAddressRegistry();

    res.json({
      assetSymbol,
      summary,
      payments,
      actions,
      registry,
    });
  });

  // 18. GET & POST /api/stellar/spending-limit — live on-chain daily spend meter & operator cap tightening
  const DEFAULT_SIMULATED_ONCHAIN_LIMIT_STROOPS = 50_000_000n; // 5.00 USDC/XLM
  const DEFAULT_PERIOD_LEDGERS = 17280; // ~24h at 5s/ledger

  const formatStroopsFixed2 = (stroops: bigint): string => {
    const whole = stroops / 10_000_000n;
    const frac2 = ((stroops % 10_000_000n) / 100_000n)
      .toString()
      .padStart(2, "0");
    return `${whole}.${frac2}`;
  };

  const resolveActiveDailyCap = (
    onChainLimit: bigint,
    smartAccountId?: string,
  ): bigint => {
    if (!smartAccountId) {
      const savedRaw = db.getSetting("daily_cap_stroops");
      if (savedRaw) {
        try {
          const saved = BigInt(savedRaw);
          if (saved > 0n && saved <= onChainLimit) {
            return saved;
          }
        } catch {
          // ignore malformed setting
        }
      }
    }
    const scopedPolicy = db.getPolicyConfig(smartAccountId);
    const candidate = BigInt(scopedPolicy.dailyCapStroops);
    if (candidate > 0n && candidate <= onChainLimit) {
      return candidate;
    }
    return onChainLimit;
  };

  const buildSpendingLimitPayload = async (
    overrideSmartAccountId?: string,
  ) => {
    const nowIso = new Date().toISOString();
    const targetSmartAccountId =
      overrideSmartAccountId?.trim() || testnetConfig?.smartAccountId || null;
    const rpcUrl =
      testnetConfig?.rpcUrl ??
      process.env.STELLAR_RPC_URL?.trim() ??
      STELLAR_TESTNET.RPC_URL;
    const contextRuleId = testnetConfig?.contextRuleId ?? 1;
    const targetAssetContractId =
      testnetConfig?.assetContractId ?? assetContractId;
    const hasAdminKeyOnServer = Boolean(
      !overrideSmartAccountId &&
        testnetConfig &&
        process.env.ADMIN_SIGNER_SECRET?.trim(),
    );

    if (!targetSmartAccountId) {
      const onChainLimit = DEFAULT_SIMULATED_ONCHAIN_LIMIT_STROOPS;
      const spentToday = 0n;
      const activeDailyCap = resolveActiveDailyCap(onChainLimit);
      const remainingActiveCap =
        activeDailyCap > spentToday ? activeDailyCap - spentToday : 0n;
      return {
        configured: false,
        smartAccountId: null as string | null,
        assetSymbol,
        balanceStroops: "0",
        onChainLimitStroops: onChainLimit.toString(),
        activeDailyCapStroops: activeDailyCap.toString(),
        spentTodayStroops: spentToday.toString(),
        remainingOnChainStroops: onChainLimit.toString(),
        remainingActiveCapStroops: remainingActiveCap.toString(),
        periodLedgers: DEFAULT_PERIOD_LEDGERS,
        hasAdminKeyOnServer: false,
        updatedAt: nowIso,
      };
    }

    const [slState, balance] = await Promise.all([
      getSpendingLimitState(targetSmartAccountId, contextRuleId, { rpcUrl }),
      getTokenBalance(targetAssetContractId, targetSmartAccountId, { rpcUrl }),
    ]);

    const onChainLimit = BigInt(slState.spendingLimitStroops);
    const dbSpent = BigInt(
      db.getDailyExecutedStroops(
        new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString(),
        targetSmartAccountId,
      ),
    );
    const onChainSpent = BigInt(slState.cachedTotalSpentStroops);
    const spentToday = onChainSpent > dbSpent ? onChainSpent : dbSpent;
    const remainingOnChain = BigInt(slState.remainingLimitStroops);
    const activeDailyCap = resolveActiveDailyCap(
      onChainLimit,
      overrideSmartAccountId,
    );
    const remainingActiveCap =
      activeDailyCap > spentToday ? activeDailyCap - spentToday : 0n;

    return {
      configured: true,
      smartAccountId: targetSmartAccountId,
      assetSymbol,
      balanceStroops: balance.toString(),
      onChainLimitStroops: onChainLimit.toString(),
      activeDailyCapStroops: activeDailyCap.toString(),
      spentTodayStroops: spentToday.toString(),
      remainingOnChainStroops: remainingOnChain.toString(),
      remainingActiveCapStroops: remainingActiveCap.toString(),
      periodLedgers: slState.periodLedgers,
      hasAdminKeyOnServer,
      updatedAt: nowIso,
    };
  };

  app.get("/api/stellar/balances", async (req: Request, res: Response) => {
    const rawSmartAccountId =
      typeof req.query.smartAccountId === "string"
        ? req.query.smartAccountId.trim()
        : "";
    const targetSmartAccountId =
      rawSmartAccountId || testnetConfig?.smartAccountId || "";
    if (!targetSmartAccountId || !/^C[A-Z2-7]{55}$/.test(targetSmartAccountId)) {
      res.status(400).json({
        error: "smartAccountId must be a valid C... contract ID.",
      });
      return;
    }

    const rpcUrl =
      testnetConfig?.rpcUrl ??
      process.env.STELLAR_RPC_URL?.trim() ??
      STELLAR_TESTNET.RPC_URL;

    const aquaSacContractId = STELLAR_ASSETS.testnet.AQUA.sacContractId;

    try {
      const [usdcResult, xlmResult, aquaResult, expertRes] = await Promise.all([
        getTokenBalance(
          STELLAR_TESTNET.USDC_SAC_CONTRACT_ID,
          targetSmartAccountId,
          { rpcUrl },
        )
          .then((value) => ({ ok: true as const, value }))
          .catch(() => ({ ok: false as const, value: 0n })),
        getTokenBalance(
          STELLAR_TESTNET.XLM_SAC_CONTRACT_ID,
          targetSmartAccountId,
          { rpcUrl },
        )
          .then((value) => ({ ok: true as const, value }))
          .catch(() => ({ ok: false as const, value: 0n })),
        aquaSacContractId
          ? getTokenBalance(aquaSacContractId, targetSmartAccountId, {
              rpcUrl,
            })
              .then((value) => ({ ok: true as const, value }))
              .catch(() => ({ ok: false as const, value: 0n }))
          : Promise.resolve({ ok: false as const, value: 0n }),
        fetch(
          `https://api.stellar.expert/explorer/testnet/contract/${targetSmartAccountId}/value`,
          { signal: AbortSignal.timeout(4000) },
        )
          .then((r) => (r.ok ? r.json() : null))
          .catch(() => null),
      ]);

      const rpcFailures = [usdcResult, xlmResult, aquaResult].filter(
        (r) => !r.ok,
      ).length;
      const rpcStatus =
        rpcFailures === 0
          ? "OK"
          : rpcFailures === 3
            ? "UNAVAILABLE"
            : "DEGRADED";

      const balances: Array<{
        code: string;
        sacContractId: string;
        balanceStroops: string;
        verified?: boolean;
      }> = [
        {
          code: "USDC",
          sacContractId: STELLAR_TESTNET.USDC_SAC_CONTRACT_ID,
          balanceStroops: usdcResult.value.toString(),
          verified: usdcResult.ok,
        },
        {
          code: "XLM",
          sacContractId: STELLAR_TESTNET.XLM_SAC_CONTRACT_ID,
          balanceStroops: xlmResult.value.toString(),
          verified: xlmResult.ok,
        },
        ...(aquaSacContractId
          ? [
              {
                code: "AQUA",
                sacContractId: aquaSacContractId,
                balanceStroops: aquaResult.value.toString(),
                verified: aquaResult.ok,
              },
            ]
          : []),
      ];

      const seenContracts = new Set(balances.map((b) => b.sacContractId));
      const expertBalances = (
        expertRes as {
          balances?: Array<{ asset?: string; balance?: string | number }>;
        } | null
      )?.balances;

      if (Array.isArray(expertBalances)) {
        for (const item of expertBalances) {
          const rawAsset = typeof item.asset === "string" ? item.asset : "";
          const rawBal = item.balance != null ? String(item.balance) : "0";
          if (!rawAsset || rawAsset === "XLM" || rawBal === "0") continue;

          const parts = rawAsset.split("-");
          if (parts.length >= 2) {
            const code = parts[0];
            const issuer = parts[1];
            if (/^G[A-Z2-7]{55}$/.test(issuer)) {
              try {
                const sacContractId = new Asset(code, issuer).contractId(
                  STELLAR_TESTNET.NETWORK_PASSPHRASE,
                );
                if (!seenContracts.has(sacContractId)) {
                  seenContracts.add(sacContractId);
                  balances.push({
                    code,
                    sacContractId,
                    balanceStroops: rawBal,
                  });
                }
              } catch {
                // ignore malformed asset code/issuer
              }
            }
          } else if (
            /^C[A-Z2-7]{55}$/.test(rawAsset) &&
            !seenContracts.has(rawAsset)
          ) {
            seenContracts.add(rawAsset);
            balances.push({
              code: rawAsset.slice(0, 6),
              sacContractId: rawAsset,
              balanceStroops: rawBal,
            });
          }
        }
      }

      res.json({
        smartAccountId: targetSmartAccountId,
        rpcStatus,
        balances,
      });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : "Failed to fetch balances.",
      });
    }
  });

  app.get("/api/stellar/spending-limit", async (req: Request, res: Response) => {
    const rawSmartAccountId =
      typeof req.query.smartAccountId === "string"
        ? req.query.smartAccountId.trim()
        : "";
    if (rawSmartAccountId && !/^C[A-Z2-7]{55}$/.test(rawSmartAccountId)) {
      res.status(400).json({
        error: "Invalid smartAccountId: must be a valid C... contract ID.",
      });
      return;
    }

    try {
      const payload = await buildSpendingLimitPayload(
        rawSmartAccountId || undefined,
      );
      res.json(payload);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      res.status(502).json({
        error: `Failed to read on-chain spending limit state: ${message}`,
      });
    }
  });

  app.post(
    "/api/stellar/spending-limit",
    requireOperatorAuth,
    async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as { dailyCapDecimal?: string };
    if (
      typeof body.dailyCapDecimal !== "string" ||
      !body.dailyCapDecimal.trim()
    ) {
      res.status(400).json({ error: "dailyCapDecimal is required" });
      return;
    }

    let newCap: bigint;
    try {
      newCap = decimalToStroops(body.dailyCapDecimal);
    } catch {
      res.status(400).json({
        error: `Invalid dailyCapDecimal: "${body.dailyCapDecimal}"`,
      });
      return;
    }

    if (newCap <= 0n) {
      res.status(400).json({
        error: "dailyCapDecimal must be greater than 0.",
      });
      return;
    }

    try {
      const current = await buildSpendingLimitPayload();
      const onChainLimit = BigInt(current.onChainLimitStroops);

      if (newCap > onChainLimit) {
        const ceilingFormatted = formatStroopsFixed2(onChainLimit);
        res.status(400).json({
          error: `Cannot exceed the on-chain Soroban Smart Account daily ceiling (${ceilingFormatted} ${assetSymbol}) without the offline Owner key.`,
          onChainLimitStroops: onChainLimit.toString(),
        });
        return;
      }

      const nowIso = new Date().toISOString();
      db.setSetting("daily_cap_stroops", newCap.toString(), nowIso);

      const spentToday = BigInt(current.spentTodayStroops);
      const remainingActiveCap =
        newCap > spentToday ? newCap - spentToday : 0n;

      res.json({
        ...current,
        activeDailyCapStroops: newCap.toString(),
        remainingActiveCapStroops: remainingActiveCap.toString(),
        updatedAt: nowIso,
        updated: true,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      res.status(502).json({
        error: `Failed to update daily spending cap: ${message}`,
      });
    }
  });

  // 19. POST /api/transactions/quote — preview SDEX swap quote or canonicalize SEND asset
  app.post("/api/transactions/quote", async (req: Request, res: Response) => {
    try {
      const body = (req.body ?? {}) as {
        actionType?: "SEND" | "SWAP";
        network?: "testnet" | "mainnet";
        sourceAsset?: unknown;
        destinationAsset?: unknown;
        amountDecimal?: string;
        amountStroops?: string;
        maxSlippageBps?: number;
      };
      if (!body.sourceAsset) {
        res.status(400).json({ error: "sourceAsset is required" });
        return;
      }
      const preview = await previewTransactionQuote({
        actionType: body.actionType,
        network: body.network,
        sourceAsset: body.sourceAsset as Parameters<
          typeof previewTransactionQuote
        >[0]["sourceAsset"],
        destinationAsset: body.destinationAsset as Parameters<
          typeof previewTransactionQuote
        >[0]["destinationAsset"],
        amountDecimal: body.amountDecimal,
        amountStroops: body.amountStroops,
        maxSlippageBps: body.maxSlippageBps,
      });
      res.json(preview);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      res.status(400).json({ error: message });
    }
  });

  // 20. POST /api/transactions/scan — unified SEND/SWAP intent risk + policy + execution pipeline
  app.post(
    "/api/transactions/scan",
    checkRateLimit,
    async (req: Request, res: Response) => {
      const rawBody = (req.body ?? {}) as Record<string, unknown>;
      const { autoExecute, mode, ...scanPayload } = rawBody;
      const parsed = TransactionScanRequestSchema.safeParse(scanPayload);
      if (!parsed.success) {
        res.status(400).json({
          error: "Invalid transaction scan request",
          details: parsed.error.flatten(),
        });
        return;
      }

      const resolvedMode: SessionMode | undefined =
        mode === "testnet" || mode === "simulated" ? mode : undefined;

      const resolvedAccount = resolveCanonicalScanAccount(
        parsed.data,
        testnetConfig,
      );
      if (!resolvedAccount.ok) {
        res
          .status(resolvedAccount.status)
          .json({ error: resolvedAccount.error });
        return;
      }
      const { canonicalAccount, sourceSa } = resolvedAccount;

      if (canonicalAccount && isValidCAddress(canonicalAccount)) {
        if (isPersonalSmartAccount(canonicalAccount)) {
          const auth = requireAccountOrOperatorAuth(req, res, canonicalAccount);
          if (!auth.ok) return;
        } else if (
          canonicalAccount !== testnetConfig?.smartAccountId &&
          (Boolean(testnetConfig?.smartAccountId) || resolvedMode === "testnet")
        ) {
          if (!hasValidOperatorKey(req)) {
            res.status(403).json({
              error:
                "Unregistered Smart Account cannot be executed anonymously.",
            });
            return;
          }
        }
      }

      try {
        const result = await scanAndProcessTransaction(
          {
            ...parsed.data,
            smartAccountId: canonicalAccount,
            sourceAddress: sourceSa
              ? canonicalAccount!
              : parsed.data.sourceAddress,
            autoExecute:
              typeof autoExecute === "boolean" ? autoExecute : true,
            mode: resolvedMode,
          },
          {
            db,
            testnetConfig,
            mode: resolvedMode,
          },
        );
        res.status(201).json(result);
      } catch (err) {
        if (err instanceof IdempotencyConflictError) {
          res.status(409).json({
            error: err.message,
            reasonCode: "IDEMPOTENCY_CONFLICT",
          });
          return;
        }
        const message = err instanceof Error ? err.message : String(err);
        res.status(400).json({ error: message });
      }
    },
  );

  // 21. GET /api/approvals — list recent/pending human approvals (isolated per personal account)
  app.get("/api/approvals", (req: Request, res: Response) => {
    const limitParam = Number(req.query.limit ?? "50");
    const limit =
      Number.isFinite(limitParam) && limitParam > 0
        ? Math.min(limitParam, 200)
        : 50;
    const statusFilter =
      typeof req.query.status === "string"
        ? req.query.status.trim().toUpperCase()
        : "";
    const rawSmartAccountId =
      typeof req.query.smartAccountId === "string"
        ? req.query.smartAccountId.trim()
        : "";
    if (rawSmartAccountId && !/^C[A-Z2-7]{55}$/.test(rawSmartAccountId)) {
      res.status(400).json({
        error: "Invalid smartAccountId: must be a valid C... contract ID.",
      });
      return;
    }

    const isOperator = hasValidOperatorKey(req);
    if (rawSmartAccountId && isPersonalSmartAccount(rawSmartAccountId)) {
      const auth = requireAccountOrOperatorAuth(req, res, rawSmartAccountId);
      if (!auth.ok) return;
    }

    const bundles = db.listActivityIntents(
      limit,
      rawSmartAccountId || undefined,
    );
    const approvals = bundles
      .filter((b) => b.approval !== null)
      .filter((b) =>
        rawSmartAccountId || isOperator
          ? true
          : !isPersonalSmartAccount(b.intent.sourceAddress),
      )
      .filter((b) => !statusFilter || b.approval!.status === statusFilter)
      .map((b) => ({
        approval: b.approval!,
        intent: b.intent,
        quote: b.quote,
        riskReport: b.riskReport,
        policyVerdict: b.policyVerdict,
        execution: b.execution,
      }));

    res.json({
      approvals,
      count: approvals.length,
    });
  });

  // 22. POST /api/approvals/:id/decide — atomically approve/block a pending human approval
  app.post(
    "/api/approvals/:id/decide",
    checkRateLimit,
    async (req: Request, res: Response) => {
      const approvalId = String(req.params.id ?? "").trim();
      const body = (req.body ?? {}) as {
        decision?: string;
        notes?: string;
        reviewer?: string;
        mode?: SessionMode;
      };

      if (body.decision !== "APPROVE" && body.decision !== "BLOCK") {
        res.status(400).json({
          error: "decision must be 'APPROVE' or 'BLOCK'",
        });
        return;
      }

      // Direct PK lookup of approval + intent to enforce personal account isolation
      const existingRecord = db.getApprovalWithIntentById(approvalId);

      let resolvedReviewer = "demo-sandbox";
      if (existingRecord) {
        const targetAccount = isValidCAddress(
          existingRecord.intent.sourceAddress,
        )
          ? existingRecord.intent.sourceAddress.trim()
          : undefined;
        if (
          targetAccount &&
          !isPersonalSmartAccount(targetAccount) &&
          Boolean(testnetConfig?.smartAccountId) &&
          targetAccount !== testnetConfig?.smartAccountId &&
          !hasValidOperatorKey(req)
        ) {
          res.status(403).json({
            error: "Unregistered Smart Account cannot be executed anonymously.",
          });
          return;
        }
        const auth = requireAccountOrOperatorAuth(
          req,
          res,
          existingRecord.intent.sourceAddress,
        );
        if (!auth.ok) return;
        resolvedReviewer =
          auth.identity === "operator"
            ? body.reviewer?.trim() || "operator"
            : auth.identity;
      }

      try {
        const result = await decideTransactionApproval(
          approvalId,
          {
            decision: body.decision,
            notes: body.notes,
            reviewer: resolvedReviewer,
          },
          {
            db,
            testnetConfig,
            mode: body.mode,
          },
        );

        if (!result.ok) {
          const status =
            result.reasonCode === "NOT_FOUND"
              ? 404
              : result.reasonCode === "APPROVAL_EXPIRED"
                ? 410
                : result.reasonCode === "ALREADY_RESOLVED" ||
                    result.reasonCode === "DIGEST_MISMATCH"
                  ? 409
                  : result.reasonCode === "EXECUTION_FAILED"
                    ? 502
                    : 400;
          res.status(status).json({
            error: result.reason,
            reasonCode: result.reasonCode,
            approval: result.approval ?? null,
            intent: result.intent ?? null,
            receipt: result.receipt ?? null,
          });
          return;
        }

        res.json({
          ok: true,
          idempotent: result.idempotent,
          approval: result.approval,
          intent: result.intent,
          receipt: result.receipt,
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        res.status(500).json({ error: message });
      }
    },
  );

  // 23. GET & POST /api/policy — read/update guard PolicyConfig synced with on-chain cap
  app.get("/api/policy", async (req: Request, res: Response) => {
    const rawSmartAccountId =
      typeof req.query.smartAccountId === "string"
        ? req.query.smartAccountId.trim()
        : "";
    if (rawSmartAccountId && !/^C[A-Z2-7]{55}$/.test(rawSmartAccountId)) {
      res.status(400).json({
        error: "Invalid smartAccountId: must be a valid C... contract ID.",
      });
      return;
    }
    if (rawSmartAccountId && isPersonalSmartAccount(rawSmartAccountId)) {
      const auth = requireAccountOrOperatorAuth(req, res, rawSmartAccountId);
      if (!auth.ok) return;
    }
    const scopedId = rawSmartAccountId || undefined;
    const policy = db.getPolicyConfig(scopedId);
    let spendingLimit = null;
    try {
      spendingLimit = await buildSpendingLimitPayload(scopedId);
    } catch {
      spendingLimit = null;
    }
    res.json({ policy, spendingLimit });
  });

  app.post(
    "/api/policy",
    async (req: Request, res: Response) => {
    const rawBody = (req.body ?? {}) as Record<string, unknown>;
    const rawSmartAccountId =
      typeof rawBody.smartAccountId === "string"
        ? rawBody.smartAccountId.trim()
        : "";
    if (rawSmartAccountId && !/^C[A-Z2-7]{55}$/.test(rawSmartAccountId)) {
      res.status(400).json({
        error: "Invalid smartAccountId: must be a valid C... contract ID.",
      });
      return;
    }
    const scopedId = rawSmartAccountId || undefined;

    if (scopedId && isPersonalSmartAccount(scopedId)) {
      const auth = requireAccountOrOperatorAuth(req, res, scopedId);
      if (!auth.ok) return;
    } else {
      let authorized = false;
      requireOperatorAuth(req, res, () => {
        authorized = true;
      });
      if (!authorized) return;
    }

    const { smartAccountId: _ignoredSmartAccountId, ...policyBody } = rawBody;
    const parsed = PolicyConfigUpdateSchema.safeParse(policyBody);
    if (!parsed.success) {
      res.status(400).json({
        error: "Invalid policy configuration update",
        details: parsed.error.flatten(),
      });
      return;
    }

    try {
      let spendingLimit = null;
      try {
        spendingLimit = await buildSpendingLimitPayload(scopedId);
      } catch (rpcErr) {
        if (testnetConfig) {
          const message =
            rpcErr instanceof Error ? rpcErr.message : String(rpcErr);
          res.status(502).json({
            error: `Failed to verify on-chain Soroban Smart Account spending limit ceiling: ${message}`,
          });
          return;
        }
        spendingLimit = null;
      }

      if (parsed.data.dailyCapStroops !== undefined && spendingLimit) {
        const requestedDaily = BigInt(parsed.data.dailyCapStroops);
        const onChainLimit = BigInt(spendingLimit.onChainLimitStroops);
        if (requestedDaily <= 0n) {
          res.status(400).json({
            error: "dailyCapStroops must be strictly positive.",
          });
          return;
        }
        if (requestedDaily > onChainLimit) {
          const ceilingFormatted = formatStroopsFixed2(onChainLimit);
          res.status(400).json({
            error: `dailyCapStroops cannot exceed on-chain Smart Account limit (${ceilingFormatted} ${assetSymbol}).`,
            onChainLimitStroops: onChainLimit.toString(),
          });
          return;
        }
        if (!scopedId) {
          db.setSetting("daily_cap_stroops", requestedDaily.toString());
        }
      }

      const policy = db.upsertPolicyConfig(parsed.data, undefined, scopedId);
      res.json({
        policy,
        spendingLimit: await buildSpendingLimitPayload(scopedId).catch(
          () => spendingLimit,
        ),
        updated: true,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      res.status(500).json({ error: message });
    }
  });

  // 24. GET /api/activity — unified transaction intents, policy, spending limit & address registry (isolated per personal account)
  app.get("/api/activity", async (req: Request, res: Response) => {
    const limitParam = Number(req.query.limit ?? "50");
    const limit =
      Number.isFinite(limitParam) && limitParam > 0
        ? Math.min(limitParam, 200)
        : 50;
    const rawSmartAccountId =
      typeof req.query.smartAccountId === "string"
        ? req.query.smartAccountId.trim()
        : "";
    if (rawSmartAccountId && !/^C[A-Z2-7]{55}$/.test(rawSmartAccountId)) {
      res.status(400).json({
        error: "Invalid smartAccountId: must be a valid C... contract ID.",
      });
      return;
    }

    const isOperator = hasValidOperatorKey(req);
    if (rawSmartAccountId && isPersonalSmartAccount(rawSmartAccountId)) {
      const auth = requireAccountOrOperatorAuth(req, res, rawSmartAccountId);
      if (!auth.ok) return;
    }

    const scopedId = rawSmartAccountId || undefined;
    const rawIntents = db.listActivityIntents(limit, scopedId);
    const intents =
      scopedId || isOperator
        ? rawIntents
        : rawIntents.filter(
            (b) => !isPersonalSmartAccount(b.intent.sourceAddress),
          );
    const policyConfig = db.getPolicyConfig(scopedId);
    const addressRegistry = db.listAddressRegistry(scopedId);
    let spendingLimit = null;
    try {
      spendingLimit = await buildSpendingLimitPayload(scopedId);
    } catch {
      spendingLimit = null;
    }

    res.json({
      assetSymbol,
      intents,
      policyConfig,
      spendingLimit,
      addressRegistry,
    });
  });

  // 25. User Smart Account endpoints (Freighter non-custodial deploy / rule / fund / limit / submit)
  const parseStroopsParam = (
    stroopsRaw: unknown,
    decimalRaw: unknown,
    fieldName: string,
  ): bigint => {
    if (typeof stroopsRaw === "string" && /^\d+$/.test(stroopsRaw.trim())) {
      const parsed = BigInt(stroopsRaw.trim());
      if (parsed <= 0n) throw new Error(`${fieldName} must be positive`);
      return parsed;
    }
    if (typeof decimalRaw === "string" && decimalRaw.trim()) {
      const parsed = decimalToStroops(decimalRaw.trim());
      if (parsed <= 0n) throw new Error(`${fieldName} must be positive`);
      return parsed;
    }
    throw new Error(`${fieldName} (decimal or stroops) is required`);
  };

  // 24b. Challenge-Response Authentication Endpoints (Freighter Ed25519 + Passkey WebAuthn P-256)
  app.post(
    "/api/auth/challenge",
    checkRateLimit,
    (req: Request, res: Response) => {
      const body = (req.body ?? {}) as {
        kind?: string;
        subject?: string;
      };

      const kind = body.kind;
      if (
        kind !== "freighter" &&
        kind !== "passkey" &&
        kind !== "passkey_recover"
      ) {
        res.status(400).json({
          error:
            "kind must be one of 'freighter', 'passkey', or 'passkey_recover'.",
        });
        return;
      }

      const rawSubject =
        typeof body.subject === "string" ? body.subject.trim() : "";
      let normalizedSubject = "";

      if (kind === "freighter") {
        if (!isValidGAddress(rawSubject)) {
          res.status(400).json({
            error:
              "For kind='freighter', subject must be a valid Stellar G-address.",
          });
          return;
        }
        normalizedSubject = rawSubject;
      } else if (kind === "passkey") {
        const canon = canonicalizeBase64Url(rawSubject);
        if (!canon) {
          res.status(400).json({
            error:
              "For kind='passkey', subject must be a valid base64url credentialId.",
          });
          return;
        }
        normalizedSubject = canon;
      } else {
        if (!isValidCAddress(rawSubject)) {
          res.status(400).json({
            error:
              "For kind='passkey_recover', subject must be a valid Stellar C-address.",
          });
          return;
        }
        normalizedSubject = rawSubject;
      }

      const nowUnix = Math.floor(Date.now() / 1000);
      const expiresAtUnix = nowUnix + 300; // 5-minute TTL
      const nonce = randomBytes(32).toString("base64url");
      const message = `Previa Auth Challenge\nkind:${kind}\nsubject:${normalizedSubject}\nnonce:${nonce}\nexpires:${expiresAtUnix}`;

      db.pruneExpiredAuthChallenges(nowUnix);
      db.createAuthChallenge({
        nonce,
        kind,
        subject: normalizedSubject,
        payload: { message },
        expiresAtUnix,
      });

      res.json({
        nonce,
        message,
        expiresAtUnix,
      });
    },
  );

  app.post(
    "/api/auth/freighter/verify",
    checkRateLimit,
    (req: Request, res: Response) => {
      const body = (req.body ?? {}) as {
        ownerPublicKey?: string;
        nonce?: string;
        signatureBase64?: string;
      };

      if (!isValidGAddress(body.ownerPublicKey)) {
        res.status(400).json({
          error: "ownerPublicKey must be a valid Stellar G-address.",
        });
        return;
      }
      if (typeof body.nonce !== "string" || !body.nonce.trim()) {
        res.status(400).json({ error: "nonce is required." });
        return;
      }
      if (
        typeof body.signatureBase64 !== "string" ||
        !body.signatureBase64.trim()
      ) {
        res.status(400).json({ error: "signatureBase64 is required." });
        return;
      }

      const ownerPublicKey = body.ownerPublicKey.trim();
      const consumed = db.consumeAuthChallenge(body.nonce.trim(), "freighter");
      if (!consumed.ok) {
        res.status(401).json({
          error: consumed.reason,
          reasonCode: consumed.reasonCode,
        });
        return;
      }

      if (consumed.challenge.subject !== ownerPublicKey) {
        res.status(401).json({
          error: "Challenge subject does not match ownerPublicKey.",
        });
        return;
      }

      const message =
        typeof consumed.challenge.payload.message === "string"
          ? consumed.challenge.payload.message
          : `Previa Auth Challenge\nkind:freighter\nsubject:${ownerPublicKey}\nnonce:${consumed.challenge.nonce}\nexpires:${consumed.challenge.expiresAtUnix}`;

      if (
        !verifyFreighterEd25519Signature(
          ownerPublicKey,
          message,
          body.signatureBase64,
        )
      ) {
        res.status(401).json({
          error: "Invalid Freighter Ed25519 signature.",
        });
        return;
      }

      const accounts = db.listUserSmartAccountsByOwner(ownerPublicKey);
      const sessionToken =
        accounts.length > 0
          ? issueAccountSessionToken(accounts[0].smartAccountId)
          : null;

      res.json({
        verified: true,
        ownerPublicKey,
        accounts,
        sessionToken,
      });
    },
  );

  app.post(
    "/api/auth/passkey/verify",
    checkRateLimit,
    (req: Request, res: Response) => {
      const body = (req.body ?? {}) as {
        credentialId?: string;
        nonce?: string;
        clientDataJSONBase64Url?: string;
        authenticatorDataBase64Url?: string;
        signatureBase64Url?: string;
      };

      const canonicalCredId =
        typeof body.credentialId === "string"
          ? canonicalizeBase64Url(body.credentialId)
          : null;
      if (!canonicalCredId) {
        res.status(400).json({
          error: "credentialId must be a valid base64url string.",
        });
        return;
      }
      if (typeof body.nonce !== "string" || !body.nonce.trim()) {
        res.status(400).json({ error: "nonce is required." });
        return;
      }
      if (
        typeof body.clientDataJSONBase64Url !== "string" ||
        typeof body.authenticatorDataBase64Url !== "string" ||
        typeof body.signatureBase64Url !== "string"
      ) {
        res.status(400).json({
          error:
            "clientDataJSONBase64Url, authenticatorDataBase64Url, and signatureBase64Url are required.",
        });
        return;
      }

      const consumed = db.consumeAuthChallenge(body.nonce.trim(), "passkey");
      if (!consumed.ok) {
        res.status(401).json({
          error: consumed.reason,
          reasonCode: consumed.reasonCode,
        });
        return;
      }

      if (consumed.challenge.subject !== canonicalCredId) {
        res.status(401).json({
          error: "Challenge subject does not match credentialId.",
        });
        return;
      }

      const account = db.getUserSmartAccountByCredentialId(canonicalCredId);
      if (!account || account.authType !== "passkey") {
        res.status(404).json({
          error: "No Passkey Smart Account found for this credentialId.",
          canRecover: true,
        });
        return;
      }
      if (!account.passkeyPublicKeyHex) {
        res.status(401).json({
          error:
            "Passkey public key is not stored for this account; please use /api/stellar/passkey/recover.",
          canRecover: true,
        });
        return;
      }

      const verification = verifyWebAuthnP256Assertion({
        publicKeyHex: account.passkeyPublicKeyHex,
        expectedNonce: consumed.challenge.nonce,
        clientDataJSONBase64Url: body.clientDataJSONBase64Url,
        authenticatorDataBase64Url: body.authenticatorDataBase64Url,
        signatureBase64Url: body.signatureBase64Url,
      });
      if (!verification.ok) {
        res.status(401).json({ error: verification.error });
        return;
      }

      let updatedAccount = account;
      try {
        const next = db.updatePasskeyCounter(
          account.smartAccountId,
          verification.signCount,
        );
        if (next) updatedAccount = next;
      } catch (err) {
        res.status(401).json({
          error: err instanceof Error ? err.message : "Passkey counter check failed.",
        });
        return;
      }

      res.json({
        verified: true,
        account: updatedAccount,
        sessionToken: issueAccountSessionToken(updatedAccount.smartAccountId),
      });
    },
  );

  app.get("/api/stellar/user-accounts", (req: Request, res: Response) => {
    const owner =
      typeof req.query.owner === "string" ? req.query.owner.trim() : "";
    if (!isValidGAddress(owner)) {
      res.status(400).json({
        error: "Query parameter 'owner' must be a valid Stellar G-address.",
      });
      return;
    }
    const accounts = db
      .listUserSmartAccountsByOwner(owner)
      .filter((a) => a.authType === "freighter")
      .map((a) => ({
        smartAccountId: a.smartAccountId,
        ownerPublicKey: a.ownerPublicKey,
        ruleAttached: a.ruleAttached,
        authType: a.authType,
        deployStatus: a.deployStatus,
        createdAt: a.createdAt,
      }));
    res.json({ ownerPublicKey: owner, accounts });
  });

  app.post(
    "/api/stellar/user-account/prepare-deploy",
    async (req: Request, res: Response) => {
      const body = (req.body ?? {}) as {
        ownerPublicKey?: string;
        rpcUrl?: string;
      };
      if (!isValidGAddress(body.ownerPublicKey)) {
        res.status(400).json({
          error: "ownerPublicKey must be a valid Stellar G-address.",
        });
        return;
      }
      let resolvedRpcUrl: string;
      try {
        resolvedRpcUrl = assertAllowedRpcUrl(body.rpcUrl);
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : "Disallowed rpcUrl.",
        });
        return;
      }
      try {
        const result = await prepareDeployUserSmartAccount({
          ownerPublicKey: body.ownerPublicKey.trim(),
          rpcUrl: resolvedRpcUrl,
        });
        const opId = `dop_${randomUUID().slice(0, 12)}`;
        const expectedXdrHash = createHash("sha256")
          .update(result.unsignedXdr, "utf8")
          .digest("hex");
        const nowUnix = Math.floor(Date.now() / 1000);
        db.createDeployOperation({
          opId,
          ownerPublicKey: body.ownerPublicKey.trim(),
          smartAccountId: result.smartAccountId,
          kind: "deploy",
          expectedXdrHash,
          expiresAtUnix: nowUnix + 600,
        });
        res.json({
          ...result,
          deployOpId: opId,
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        res.status(502).json({
          error: `Failed to prepare Smart Account deployment: ${message}`,
        });
      }
    },
  );

  app.post(
    "/api/stellar/user-account/prepare-attach-rule",
    async (req: Request, res: Response) => {
      const body = (req.body ?? {}) as {
        ownerPublicKey?: string;
        smartAccountId?: string;
        agentPublicKey?: string;
        spendingLimitStroops?: string;
        spendingLimitDecimal?: string;
        dailyLimitDecimal?: string;
        periodLedgers?: number;
        assetContractId?: string;
        rpcUrl?: string;
      };

      if (!isValidGAddress(body.ownerPublicKey)) {
        res.status(400).json({
          error: "ownerPublicKey must be a valid Stellar G-address.",
        });
        return;
      }
      if (!isValidCAddress(body.smartAccountId)) {
        res.status(400).json({
          error: "smartAccountId must be a valid Stellar C-address.",
        });
        return;
      }

      const resolvedAgentPub = body.agentPublicKey?.trim() || agentPublicKey;
      if (!isValidGAddress(resolvedAgentPub)) {
        res.status(400).json({
          error:
            "agentPublicKey must be a valid Stellar G-address (or configured on server).",
        });
        return;
      }

      let spendingLimitStroops: bigint;
      try {
        spendingLimitStroops = parseStroopsParam(
          body.spendingLimitStroops,
          body.spendingLimitDecimal ?? body.dailyLimitDecimal,
          "spendingLimit",
        );
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : String(err),
        });
        return;
      }

      let resolvedRpcUrl: string;
      try {
        resolvedRpcUrl = assertAllowedRpcUrl(body.rpcUrl);
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : "Disallowed rpcUrl.",
        });
        return;
      }

      try {
        const result = await prepareAttachUserAgentRule({
          ownerPublicKey: body.ownerPublicKey.trim(),
          smartAccountId: body.smartAccountId.trim(),
          agentPublicKey: resolvedAgentPub,
          spendingLimitStroops,
          periodLedgers:
            typeof body.periodLedgers === "number" && body.periodLedgers > 0
              ? Math.floor(body.periodLedgers)
              : undefined,
          assetContractId:
            body.assetContractId?.trim() ||
            testnetConfig?.assetContractId ||
            STELLAR_TESTNET.USDC_SAC_CONTRACT_ID,
          rpcUrl: resolvedRpcUrl,
        });
        const opId = `dop_${randomUUID().slice(0, 12)}`;
        const expectedXdrHash = createHash("sha256")
          .update(result.unsignedXdr, "utf8")
          .digest("hex");
        const nowUnix = Math.floor(Date.now() / 1000);
        db.createDeployOperation({
          opId,
          ownerPublicKey: body.ownerPublicKey.trim(),
          smartAccountId: body.smartAccountId.trim(),
          kind: "attach_rule",
          expectedXdrHash,
          expiresAtUnix: nowUnix + 600,
        });
        res.json({
          ...result,
          agentPublicKey: resolvedAgentPub,
          deployOpId: opId,
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        res.status(502).json({
          error: `Failed to prepare attach-rule transaction: ${message}`,
        });
      }
    },
  );

  app.post(
    "/api/stellar/user-account/prepare-fund",
    async (req: Request, res: Response) => {
      const body = (req.body ?? {}) as {
        ownerPublicKey?: string;
        smartAccountId?: string;
        amountStroops?: string;
        amountDecimal?: string;
        assetContractId?: string;
        rpcUrl?: string;
      };

      if (!isValidGAddress(body.ownerPublicKey)) {
        res.status(400).json({
          error: "ownerPublicKey must be a valid Stellar G-address.",
        });
        return;
      }
      if (!isValidCAddress(body.smartAccountId)) {
        res.status(400).json({
          error: "smartAccountId must be a valid Stellar C-address.",
        });
        return;
      }

      let amountStroops: bigint;
      try {
        amountStroops = parseStroopsParam(
          body.amountStroops,
          body.amountDecimal,
          "amount",
        );
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : String(err),
        });
        return;
      }

      let resolvedRpcUrl: string;
      try {
        resolvedRpcUrl = assertAllowedRpcUrl(body.rpcUrl);
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : "Disallowed rpcUrl.",
        });
        return;
      }

      try {
        const result = await prepareFundSmartAccount({
          ownerPublicKey: body.ownerPublicKey.trim(),
          smartAccountId: body.smartAccountId.trim(),
          amountStroops,
          assetContractId:
            body.assetContractId?.trim() ||
            testnetConfig?.assetContractId ||
            STELLAR_TESTNET.USDC_SAC_CONTRACT_ID,
          rpcUrl: resolvedRpcUrl,
        });
        res.json(result);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        res.status(502).json({
          error: `Failed to prepare fund transaction: ${message}`,
        });
      }
    },
  );

  app.post(
    "/api/stellar/user-account/prepare-update-limit",
    async (req: Request, res: Response) => {
      const body = (req.body ?? {}) as {
        ownerPublicKey?: string;
        smartAccountId?: string;
        newLimitStroops?: string;
        newLimitDecimal?: string;
        contextRuleId?: number;
        rpcUrl?: string;
      };

      if (!isValidGAddress(body.ownerPublicKey)) {
        res.status(400).json({
          error: "ownerPublicKey must be a valid Stellar G-address.",
        });
        return;
      }
      if (!isValidCAddress(body.smartAccountId)) {
        res.status(400).json({
          error: "smartAccountId must be a valid Stellar C-address.",
        });
        return;
      }

      let newLimitStroops: bigint;
      try {
        const rawBody = body as Record<string, unknown>;
        newLimitStroops = parseStroopsParam(
          body.newLimitStroops,
          body.newLimitDecimal ?? rawBody.newDailyLimitDecimal,
          "newLimit",
        );
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : String(err),
        });
        return;
      }

      let resolvedRpcUrl: string;
      try {
        resolvedRpcUrl = assertAllowedRpcUrl(body.rpcUrl);
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : "Disallowed rpcUrl.",
        });
        return;
      }

      try {
        const result = await prepareUpdateUserSpendingLimit({
          ownerPublicKey: body.ownerPublicKey.trim(),
          smartAccountId: body.smartAccountId.trim(),
          newLimitStroops,
          contextRuleId:
            typeof body.contextRuleId === "number" && body.contextRuleId >= 0
              ? Math.floor(body.contextRuleId)
              : undefined,
          rpcUrl: resolvedRpcUrl,
        });
        res.json(result);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        res.status(502).json({
          error: `Failed to prepare update-limit transaction: ${message}`,
        });
      }
    },
  );

  app.post(
    "/api/stellar/user-account/submit",
    checkRateLimit,
    async (req: Request, res: Response) => {
      const body = (req.body ?? {}) as {
        signedXdr?: string;
        smartAccountId?: string;
        ownerPublicKey?: string;
        ruleAttached?: boolean;
        rpcUrl?: string;
        deployOpId?: string;
      };

      if (typeof body.signedXdr !== "string" || !body.signedXdr.trim()) {
        res.status(400).json({ error: "signedXdr is required." });
        return;
      }

      let resolvedRpcUrl: string;
      try {
        resolvedRpcUrl = assertAllowedRpcUrl(body.rpcUrl);
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : "Disallowed rpcUrl.",
        });
        return;
      }

      let txSource = "";
      try {
        const parsedTx = TransactionBuilder.fromXDR(
          body.signedXdr.trim(),
          STELLAR_TESTNET.NETWORK_PASSPHRASE,
        );
        txSource =
          "feeSource" in parsedTx
            ? String(
                (parsedTx as { innerTransaction?: { source?: string } })
                  .innerTransaction?.source ?? parsedTx.feeSource,
              )
            : String(parsedTx.source);
      } catch {
        res.status(400).json({
          error:
            "Invalid signedXdr: must be a valid Stellar transaction envelope XDR.",
        });
        return;
      }

      const hasAccountIds =
        isValidCAddress(body.smartAccountId) &&
        isValidGAddress(body.ownerPublicKey);
      const cleanSmartAccountId = hasAccountIds
        ? body.smartAccountId!.trim()
        : null;
      const cleanOwnerPublicKey = hasAccountIds
        ? body.ownerPublicKey!.trim()
        : null;

      let hasExistingSession = false;
      let ownershipVerified = false;

      if (cleanSmartAccountId && cleanOwnerPublicKey) {
        const existingAccount = db.getUserSmartAccount(cleanSmartAccountId);
        if (
          existingAccount &&
          (existingAccount.authType !== "freighter" ||
            (existingAccount.ownerPublicKey &&
              existingAccount.ownerPublicKey !== cleanOwnerPublicKey))
        ) {
          res.status(403).json({
            error:
              "Cannot overwrite ownerPublicKey for an existing Smart Account.",
          });
          return;
        }

        hasExistingSession = verifyAccountSessionToken(
          req.header("x-account-session"),
          cleanSmartAccountId,
        );

        if (!hasExistingSession) {
          const txMatchesOwner = txSource === cleanOwnerPublicKey;
          const consumedOp = txMatchesOwner
            ? db.consumeDeployOperation({
                opId:
                  typeof body.deployOpId === "string"
                    ? body.deployOpId
                    : undefined,
                smartAccountId: cleanSmartAccountId,
                ownerPublicKey: cleanOwnerPublicKey,
              })
            : ({ ok: false } as const);

          ownershipVerified = consumedOp.ok;
          if (!ownershipVerified && txMatchesOwner) {
            try {
              const onChainOwner = await verifyFreighterOwnerOnChain(
                resolvedRpcUrl,
                cleanSmartAccountId,
                cleanOwnerPublicKey,
              );
              ownershipVerified = onChainOwner.verified;
            } catch {
              ownershipVerified = false;
            }
          }

          if (!ownershipVerified) {
            res.status(403).json({
              error:
                "Signed transaction does not prove ownership of the claimed Smart Account.",
            });
            return;
          }
        }

        if (!existingAccount) {
          db.registerPendingUserSmartAccount({
            smartAccountId: cleanSmartAccountId,
            authType: "freighter",
            ownerPublicKey: cleanOwnerPublicKey,
          });
        }
      }

      try {
        const submitted = await submitSignedSorobanXdr(
          body.signedXdr.trim(),
          resolvedRpcUrl,
        );

        let account = null;
        if (cleanSmartAccountId && cleanOwnerPublicKey) {
          account =
            db.finalizeUserSmartAccount({
              smartAccountId: cleanSmartAccountId,
              deployStatus: "CONFIRMED",
              ruleAttached: Boolean(body.ruleAttached),
            }) ??
            db.upsertUserSmartAccount({
              smartAccountId: cleanSmartAccountId,
              ownerPublicKey: cleanOwnerPublicKey,
              ruleAttached: Boolean(body.ruleAttached),
              deployStatus: "CONFIRMED",
            });
        }

        const sessionToken =
          account && (hasExistingSession || ownershipVerified)
            ? issueAccountSessionToken(account.smartAccountId)
            : null;

        res.json({
          ...submitted,
          account,
          sessionToken,
        });
      } catch (err) {
        if (cleanSmartAccountId) {
          const existing = db.getUserSmartAccount(cleanSmartAccountId);
          if (existing?.deployStatus === "PENDING") {
            db.finalizeUserSmartAccount({
              smartAccountId: cleanSmartAccountId,
              deployStatus: "FAILED",
            });
          }
        }
        const message = err instanceof Error ? err.message : String(err);
        res.status(502).json({
          error: `Failed to submit signed Soroban transaction: ${message}`,
        });
      }
    },
  );

  app.post(
    "/api/stellar/user-account/prepare-withdraw",
    async (req: Request, res: Response) => {
      const body = (req.body ?? {}) as {
        ownerPublicKey?: string;
        smartAccountId?: string;
        amountStroops?: string;
        amountDecimal?: string;
        assetContractId?: string;
        rpcUrl?: string;
      };

      if (!isValidGAddress(body.ownerPublicKey)) {
        res.status(400).json({
          error: "ownerPublicKey must be a valid Stellar G-address.",
        });
        return;
      }
      if (!isValidCAddress(body.smartAccountId)) {
        res.status(400).json({
          error: "smartAccountId must be a valid Stellar C-address.",
        });
        return;
      }

      let amountStroops: bigint;
      try {
        amountStroops = parseStroopsParam(
          body.amountStroops,
          body.amountDecimal,
          "amount",
        );
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : String(err),
        });
        return;
      }

      let resolvedRpcUrl: string;
      try {
        resolvedRpcUrl = assertAllowedRpcUrl(body.rpcUrl);
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : "Disallowed rpcUrl.",
        });
        return;
      }

      try {
        const result = await prepareWithdrawFromSmartAccount({
          ownerPublicKey: body.ownerPublicKey.trim(),
          smartAccountId: body.smartAccountId.trim(),
          amountStroops,
          assetContractId:
            body.assetContractId?.trim() ||
            testnetConfig?.assetContractId ||
            STELLAR_TESTNET.USDC_SAC_CONTRACT_ID,
          rpcUrl: resolvedRpcUrl,
        });
        res.json(result);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        res.status(502).json({
          error: `Failed to prepare withdraw transaction: ${message}`,
        });
      }
    },
  );

  app.post(
    "/api/stellar/user-account/prepare-revoke",
    async (req: Request, res: Response) => {
      const body = (req.body ?? {}) as {
        ownerPublicKey?: string;
        smartAccountId?: string;
        contextRuleId?: number;
        rpcUrl?: string;
      };

      if (!isValidGAddress(body.ownerPublicKey)) {
        res.status(400).json({
          error: "ownerPublicKey must be a valid Stellar G-address.",
        });
        return;
      }
      if (!isValidCAddress(body.smartAccountId)) {
        res.status(400).json({
          error: "smartAccountId must be a valid Stellar C-address.",
        });
        return;
      }

      let resolvedRpcUrl: string;
      try {
        resolvedRpcUrl = assertAllowedRpcUrl(body.rpcUrl);
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : "Disallowed rpcUrl.",
        });
        return;
      }

      try {
        const result = await prepareRevokeAgentRule({
          ownerPublicKey: body.ownerPublicKey.trim(),
          smartAccountId: body.smartAccountId.trim(),
          contextRuleId:
            typeof body.contextRuleId === "number" && body.contextRuleId >= 0
              ? Math.floor(body.contextRuleId)
              : undefined,
          rpcUrl: resolvedRpcUrl,
        });
        res.json(result);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        res.status(502).json({
          error: `Failed to prepare revoke-rule transaction: ${message}`,
        });
      }
    },
  );

  app.post(
    "/api/stellar/user-account/prepare-add-guardian",
    async (req: Request, res: Response) => {
      const body = (req.body ?? {}) as {
        ownerPublicKey?: string;
        smartAccountId?: string;
        guardianPublicKey?: string;
        rpcUrl?: string;
      };

      if (!isValidGAddress(body.ownerPublicKey)) {
        res.status(400).json({
          error: "ownerPublicKey must be a valid Stellar G-address.",
        });
        return;
      }
      if (!isValidCAddress(body.smartAccountId)) {
        res.status(400).json({
          error: "smartAccountId must be a valid Stellar C-address.",
        });
        return;
      }
      if (!isValidGAddress(body.guardianPublicKey)) {
        res.status(400).json({
          error: "guardianPublicKey must be a valid Stellar G-address.",
        });
        return;
      }

      let resolvedRpcUrl: string;
      try {
        resolvedRpcUrl = assertAllowedRpcUrl(body.rpcUrl);
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : "Disallowed rpcUrl.",
        });
        return;
      }

      try {
        const result = await prepareAddBackupGuardian({
          ownerPublicKey: body.ownerPublicKey.trim(),
          smartAccountId: body.smartAccountId.trim(),
          guardianPublicKey: body.guardianPublicKey.trim(),
          rpcUrl: resolvedRpcUrl,
        });
        res.json(result);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        res.status(502).json({
          error: `Failed to prepare add-guardian transaction: ${message}`,
        });
      }
    },
  );

  app.get(
    "/api/stellar/user-account/security",
    async (req: Request, res: Response) => {
      const smartAccountId =
        typeof req.query.smartAccountId === "string"
          ? req.query.smartAccountId.trim()
          : "";
      if (!isValidCAddress(smartAccountId)) {
        res.status(400).json({
          error:
            "Query parameter 'smartAccountId' must be a valid Stellar C-address.",
        });
        return;
      }
      const rawRuleId = req.query.contextRuleId;
      const parsedRuleId =
        typeof rawRuleId === "string" && /^\d+$/.test(rawRuleId.trim())
          ? Number.parseInt(rawRuleId.trim(), 10)
          : undefined;

      let resolvedRpcUrl: string;
      try {
        resolvedRpcUrl = assertAllowedRpcUrl(
          typeof req.query.rpcUrl === "string" ? req.query.rpcUrl : undefined,
        );
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : "Disallowed rpcUrl.",
        });
        return;
      }

      try {
        const status = await getSmartAccountSecurityStatus({
          smartAccountId,
          contextRuleId: parsedRuleId,
          rpcUrl: resolvedRpcUrl,
        });
        res.json(status);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        res.status(502).json({
          error: `Failed to fetch Smart Account security status: ${message}`,
        });
      }
    },
  );

  app.post(
    "/api/stellar/passkey/deploy",
    checkRateLimit,
    async (req: Request, res: Response) => {
      if (!testnetConfig?.facilitatorSecret) {
        res.status(503).json({
          error:
            "Server testnet sponsor (facilitatorSecret) is not configured.",
        });
        return;
      }

      const body = (req.body ?? {}) as {
        publicKeyHex?: string;
        credentialIdBase64Url?: string;
        agentPublicKey?: string;
        spendingLimitStroops?: string;
        spendingLimitDecimal?: string;
        dailyLimitDecimal?: string;
        periodLedgers?: number;
        assetContractId?: string;
        rpcUrl?: string;
      };

      const cleanPubKeyHex =
        typeof body.publicKeyHex === "string"
          ? body.publicKeyHex.trim().replace(/^0x/i, "")
          : "";
      if (
        !/^[0-9a-fA-F]{130}$/.test(cleanPubKeyHex) ||
        !cleanPubKeyHex.startsWith("04")
      ) {
        res.status(400).json({
          error:
            "publicKeyHex must be a 65-byte uncompressed secp256r1 public key (0x04...).",
        });
        return;
      }
      const canonicalCredId =
        typeof body.credentialIdBase64Url === "string"
          ? canonicalizeBase64Url(body.credentialIdBase64Url)
          : null;
      if (!canonicalCredId) {
        res.status(400).json({
          error: "credentialIdBase64Url must be a valid base64url string.",
        });
        return;
      }

      const resolvedAgentPub = body.agentPublicKey?.trim() || agentPublicKey;
      if (!isValidGAddress(resolvedAgentPub)) {
        res.status(400).json({
          error:
            "agentPublicKey must be a valid Stellar G-address (or configured on server).",
        });
        return;
      }

      let spendingLimitStroops: bigint;
      try {
        spendingLimitStroops = parseStroopsParam(
          body.spendingLimitStroops,
          body.spendingLimitDecimal ?? body.dailyLimitDecimal,
          "spendingLimit",
        );
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : String(err),
        });
        return;
      }

      let resolvedRpcUrl: string;
      try {
        resolvedRpcUrl = assertAllowedRpcUrl(body.rpcUrl);
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : "Disallowed rpcUrl.",
        });
        return;
      }

      const expectedSmartAccountId = computeDeterministicPasskeySmartAccountId({
        credentialIdBase64Url: canonicalCredId,
        deployerPublicKey: Keypair.fromSecret(
          testnetConfig.facilitatorSecret,
        ).publicKey(),
      });

      db.registerPendingUserSmartAccount({
        smartAccountId: expectedSmartAccountId,
        authType: "passkey",
        credentialId: canonicalCredId,
        passkeyPublicKeyHex: cleanPubKeyHex,
        agentPublicKey: resolvedAgentPub,
      });

      let deployedSmartAccountId: string | null = null;
      try {
        const deployed = await deployPasskeySmartAccount({
          publicKeyHex: cleanPubKeyHex,
          credentialIdBase64Url: canonicalCredId,
          agentPublicKey: resolvedAgentPub,
          spendingLimitStroops,
          periodLedgers:
            typeof body.periodLedgers === "number" && body.periodLedgers > 0
              ? Math.floor(body.periodLedgers)
              : undefined,
          assetContractId:
            body.assetContractId?.trim() ||
            testnetConfig.assetContractId ||
            STELLAR_TESTNET.USDC_SAC_CONTRACT_ID,
          sponsorSecret: testnetConfig.facilitatorSecret,
          deterministicSeed: canonicalCredId,
          rpcUrl: resolvedRpcUrl,
        });
        deployedSmartAccountId = deployed.smartAccountId;

        if (deployed.smartAccountId !== expectedSmartAccountId) {
          db.registerPendingUserSmartAccount({
            smartAccountId: deployed.smartAccountId,
            authType: "passkey",
            credentialId: canonicalCredId,
            passkeyPublicKeyHex: cleanPubKeyHex,
            agentPublicKey: resolvedAgentPub,
          });
        }

        const account =
          db.finalizeUserSmartAccount({
            smartAccountId: deployed.smartAccountId,
            deployStatus: "CONFIRMED",
            ruleAttached: true,
            agentPublicKey: resolvedAgentPub,
            passkeyPublicKeyHex: cleanPubKeyHex,
          }) ??
          db.upsertUserSmartAccount({
            smartAccountId: deployed.smartAccountId,
            ruleAttached: true,
            authType: "passkey",
            credentialId: canonicalCredId,
            passkeyPublicKeyHex: cleanPubKeyHex,
            agentPublicKey: resolvedAgentPub,
            deployStatus: "CONFIRMED",
          });

        res.json({
          ...deployed,
          credentialId: canonicalCredId,
          account,
          sessionToken: issueAccountSessionToken(account.smartAccountId),
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (!deployedSmartAccountId) {
          try {
            db.finalizeUserSmartAccount({
              smartAccountId: expectedSmartAccountId,
              deployStatus: "FAILED",
            });
          } catch {
            // Preserve original deploy error
          }
        } else {
          console.error(
            `[EvidenceBudget Server] Passkey Smart Account ${deployedSmartAccountId} deployed on-chain but persistence failed: ${message}`,
          );
        }
        res.status(502).json({
          error: `Failed to deploy Passkey Smart Account: ${message}`,
          smartAccountId: deployedSmartAccountId ?? expectedSmartAccountId,
          canRecover: true,
        });
      }
    },
  );

  app.post(
    "/api/stellar/passkey/recover",
    checkRateLimit,
    async (req: Request, res: Response) => {
      const body = (req.body ?? {}) as {
        smartAccountId?: string;
        credentialId?: string;
        publicKeyHex?: string;
        nonce?: string;
        clientDataJSONBase64Url?: string;
        authenticatorDataBase64Url?: string;
        signatureBase64Url?: string;
        rpcUrl?: string;
      };

      if (!isValidCAddress(body.smartAccountId)) {
        res.status(400).json({
          error: "smartAccountId must be a valid Stellar C-address.",
        });
        return;
      }
      const canonicalCredId =
        typeof body.credentialId === "string"
          ? canonicalizeBase64Url(body.credentialId)
          : null;
      if (!canonicalCredId) {
        res.status(400).json({
          error: "credentialId must be a valid base64url string.",
        });
        return;
      }
      const cleanPubKeyHex =
        typeof body.publicKeyHex === "string"
          ? body.publicKeyHex.trim().replace(/^0x/i, "")
          : "";
      if (
        !/^[0-9a-fA-F]{130}$/.test(cleanPubKeyHex) ||
        !cleanPubKeyHex.startsWith("04")
      ) {
        res.status(400).json({
          error:
            "publicKeyHex must be a 65-byte uncompressed secp256r1 public key (0x04...).",
        });
        return;
      }
      if (
        typeof body.nonce !== "string" ||
        !body.nonce.trim() ||
        typeof body.clientDataJSONBase64Url !== "string" ||
        typeof body.authenticatorDataBase64Url !== "string" ||
        typeof body.signatureBase64Url !== "string"
      ) {
        res.status(400).json({
          error:
            "nonce, clientDataJSONBase64Url, authenticatorDataBase64Url, and signatureBase64Url are required.",
        });
        return;
      }

      let resolvedRpcUrl: string;
      try {
        resolvedRpcUrl = assertAllowedRpcUrl(body.rpcUrl);
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : "Disallowed rpcUrl.",
        });
        return;
      }

      const smartAccountId = body.smartAccountId.trim();

      // 1. Consume single-use challenge
      const consumed = db.consumeAuthChallenge(
        body.nonce.trim(),
        "passkey_recover",
      );
      if (!consumed.ok) {
        res.status(401).json({
          error: consumed.reason,
          reasonCode: consumed.reasonCode,
        });
        return;
      }
      if (consumed.challenge.subject !== smartAccountId) {
        res.status(401).json({
          error: "Challenge subject does not match smartAccountId.",
        });
        return;
      }

      // 2. Verify WebAuthn P-256 assertion signature
      const verification = verifyWebAuthnP256Assertion({
        publicKeyHex: cleanPubKeyHex,
        expectedNonce: consumed.challenge.nonce,
        clientDataJSONBase64Url: body.clientDataJSONBase64Url,
        authenticatorDataBase64Url: body.authenticatorDataBase64Url,
        signatureBase64Url: body.signatureBase64Url,
      });
      if (!verification.ok) {
        res.status(401).json({ error: verification.error });
        return;
      }

      // 3. Verify on-chain that publicKeyHex is registered as an Admin (Default) signer on smartAccountId
      try {
        const onChainCheck = await verifyPasskeySignerOnChain(
          resolvedRpcUrl,
          smartAccountId,
          cleanPubKeyHex,
        );
        if (!onChainCheck.verified) {
          res.status(403).json({
            error:
              onChainCheck.reason ||
              "Passkey public key is not registered as an admin signer on this Smart Account.",
          });
          return;
        }
      } catch (err) {
        res.status(502).json({
          error: `On-chain passkey signer verification failed: ${err instanceof Error ? err.message : String(err)}`,
        });
        return;
      }

      // 4. Recover account record and mint session token
      try {
        let account = db.recoverPasskeySmartAccount({
          smartAccountId,
          credentialId: canonicalCredId,
          passkeyPublicKeyHex: cleanPubKeyHex,
          agentPublicKey: agentPublicKey ?? null,
          ruleAttached: true,
          deployStatus: "CONFIRMED",
        });

        if (verification.signCount > 0) {
          const updated = db.updatePasskeyCounter(
            account.smartAccountId,
            verification.signCount,
          );
          if (updated) account = updated;
        }

        res.json({
          recovered: true,
          account,
          sessionToken: issueAccountSessionToken(account.smartAccountId),
        });
      } catch (err) {
        res.status(409).json({
          error:
            err instanceof Error
              ? err.message
              : "Failed to recover Passkey Smart Account.",
        });
      }
    },
  );

  app.get("/api/stellar/passkey/lookup", (req: Request, res: Response) => {
    const credentialId =
      typeof req.query.credentialId === "string"
        ? req.query.credentialId.trim()
        : "";
    if (!credentialId) {
      res.status(400).json({
        error: "Query parameter 'credentialId' is required.",
      });
      return;
    }

    const account = db.getUserSmartAccountByCredentialId(credentialId);
    if (!account) {
      res.status(404).json({
        error: "No Passkey Smart Account found for this credentialId.",
        canRecover: true,
      });
      return;
    }

    res.json({
      found: true,
      smartAccountId: account.smartAccountId,
      credentialId: account.credentialId,
      requiresWebAuthnVerify: true,
    });
  });

  // Global 4-arg JSON error handler (never leak stack traces in production)
  app.use(
    (err: unknown, _req: Request, res: Response, _next: NextFunction) => {
      if (res.headersSent) return;
      if (err instanceof RpcUrlNotAllowedError) {
        res.status(400).json({ error: err.message });
        return;
      }
      const status =
        typeof (err as { status?: unknown })?.status === "number"
          ? (err as { status: number }).status
          : typeof (err as { statusCode?: unknown })?.statusCode === "number"
            ? (err as { statusCode: number }).statusCode
            : 500;
      const message =
        status >= 500 && process.env.NODE_ENV === "production"
          ? "Internal server error"
          : err instanceof Error
            ? err.message
            : "Request failed";
      res.status(status).json({ error: message });
    },
  );

  return {
    app,
    db,
    testnetConfigured,
    testnetConfig,
    setServerBaseUrl: (url: string) => {
      serverBaseUrl = url.replace(/\/$/, "");
    },
  };
}
