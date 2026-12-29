import express, { type Router } from "express";
import http from "node:http";
import { Address, xdr } from "@stellar/stellar-sdk";
import { createEd25519Signer as createX402Ed25519Signer } from "@x402/stellar";
import { ExactStellarScheme as ExactStellarFacilitatorScheme } from "@x402/stellar/exact/facilitator";
import { STELLAR_TESTNET } from "@evidencebudget/shared";

export interface SmartAccountFacilitatorOptions {
  /** Stellar secret key (S...) of the fee-sponsoring facilitator account. */
  facilitatorSecret: string;
  /** CAIP-2 network identifier. Default: "stellar:testnet". */
  network?: "stellar:testnet" | "stellar:pubnet";
  /** Soroban RPC URL. Default: STELLAR_TESTNET.RPC_URL. */
  rpcUrl?: string;
  /** Max sponsored transaction fee in stroops. Default: 10_000_000 (1.0 XLM). */
  maxTransactionFeeStroops?: number;
  /** Whether the facilitator sponsors transaction fees. Default: true. */
  areFeesSponsored?: boolean;
  /**
   * Additional contract IDs allowed to emit non-transfer auth/policy diagnostic events
   * during `__check_auth`. Defaults to OZ SpendingLimit + Ed25519 Verifier.
   */
  allowedAuthContracts?: string[];
  /** Log filtered Smart Account policy events for debugging. Default: false. */
  verbose?: boolean;
}

export interface SimulationDiagnosticEventLike {
  event?: {
    type?: { name?: string };
    contractId?: Buffer | Uint8Array;
    body?: {
      v0?: {
        topics?: Array<{
          type?: string;
          sym?: { toString(): string };
        }>;
      };
    };
  };
}

/**
 * Narrow allowlist of Soroban contract event topic[0] symbols that are permitted
 * to be filtered when emitted by `fromAddress` or a trusted auth/policy contract
 * during Smart Account `__check_auth`.
 *
 * Security invariant: unexpected admin/rule mutation events (such as
 * `signer_registered`, `context_rule_added`, `signer_added`, `policy_added`)
 * are NEVER in this set and will never be silently suppressed.
 */
export const ALLOWED_AUTH_EVENT_TOPIC_SYMBOLS: ReadonlySet<string> = new Set([
  "spending_limit",
  "spending_updated",
  "policy",
  "enforce",
  "auth",
  "verify",
]);

/**
 * Resolve the list of trusted auth/policy contract IDs for the given CAIP-2 network.
 * Testnet OZ SpendingLimit + Ed25519 Verifier contracts are ONLY injected for
 * `"stellar:testnet"` and never hardcoded for `"stellar:pubnet"`.
 */
export function resolveAllowedAuthContracts(
  network: "stellar:testnet" | "stellar:pubnet",
  additionalContracts?: string[],
): string[] {
  const networkDefaults =
    network === "stellar:testnet"
      ? [
          STELLAR_TESTNET.SPENDING_LIMIT_POLICY_CONTRACT_ID,
          STELLAR_TESTNET.ED25519_VERIFIER_CONTRACT_ID,
        ]
      : [];
  return Array.from(new Set([...networkDefaults, ...(additionalContracts ?? [])]));
}

/**
 * Determine whether a Soroban diagnostic event is an expected, allowlisted
 * Smart Account auth/policy event that may be filtered prior to strict single-transfer
 * validation in `ExactStellarFacilitatorScheme.validateSimulationEvents`.
 */
export function isAllowedAuthDiagnosticEvent(
  diag: SimulationDiagnosticEventLike,
  allowedAuthContracts: ReadonlySet<string>,
): boolean {
  const ev = diag?.event;
  if (ev?.type?.name !== "contract") return false;

  const topics = ev?.body?.v0?.topics ?? [];
  const topic0 = topics[0];
  if (topic0?.type !== "scvSymbol") return false;

  const topicSymbol = topic0.sym?.toString() ?? "";
  if (topicSymbol === "transfer") return false;
  if (!ALLOWED_AUTH_EVENT_TOPIC_SYMBOLS.has(topicSymbol)) return false;

  const cidHash = ev?.contractId;
  if (!cidHash) return false;

  const cidBytes = Buffer.isBuffer(cidHash)
    ? cidHash
    : cidHash instanceof Uint8Array
      ? Buffer.from(cidHash)
      : null;
  if (!cidBytes || cidBytes.length !== 32) return false;

  const cid = Address.contract(cidBytes).toString();

  return allowedAuthContracts.has(cid);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validateFacilitatorRequestBody(
  body: unknown,
):
  | {
      valid: true;
      paymentPayload: Record<string, unknown>;
      paymentRequirements: Record<string, unknown>;
    }
  | { valid: false; reason: string } {
  if (!isPlainObject(body)) {
    return { valid: false, reason: "Request body must be a JSON object" };
  }
  const { paymentPayload, paymentRequirements } = body;
  if (
    !isPlainObject(paymentPayload) ||
    Object.keys(paymentPayload).length === 0
  ) {
    return { valid: false, reason: "Missing or malformed paymentPayload" };
  }
  if (
    !isPlainObject(paymentRequirements) ||
    Object.keys(paymentRequirements).length === 0
  ) {
    return {
      valid: false,
      reason: "Missing or malformed paymentRequirements",
    };
  }
  return { valid: true, paymentPayload, paymentRequirements };
}

/**
 * Create an Express Router implementing the x402 v2 Facilitator HTTP API
 * (`/supported`, `/verify`, `/settle`) using `@x402/stellar`'s
 * `ExactStellarFacilitatorScheme`, patched to safely support OpenZeppelin
 * Soroban Smart Account `__check_auth` policy/verifier events.
 *
 * Security invariants:
 * - Non-`transfer` contract events are ignored ONLY when BOTH:
 *   1. Emitted by `fromAddress` or a network-scoped allowed auth/policy contract
 *      (Testnet defaults are only injected when `network === "stellar:testnet"`).
 *   2. `topic[0]` is a symbol in `ALLOWED_AUTH_EVENT_TOPIC_SYMBOLS`
 *      (`spending_limit`, `spending_updated`, `policy`, `enforce`, `auth`, `verify`).
 * - All `transfer` events, unexpected signer/rule mutation events (e.g.
 *   `signer_registered`, `context_rule_added`), and events from any other contract
 *   remain intact and are strictly verified by `ExactStellarFacilitatorScheme`.
 */
export function createSmartAccountFacilitatorRouter(
  options: SmartAccountFacilitatorOptions,
): Router {
  const network = options.network ?? STELLAR_TESTNET.NETWORK_CAIP2;
  const rpcUrl = options.rpcUrl ?? STELLAR_TESTNET.RPC_URL;
  const maxTransactionFeeStroops =
    options.maxTransactionFeeStroops ?? 10_000_000;
  const areFeesSponsored = options.areFeesSponsored ?? true;
  const configuredAuthContracts = resolveAllowedAuthContracts(
    network,
    options.allowedAuthContracts,
  );

  const x402Signer = createX402Ed25519Signer(
    options.facilitatorSecret,
    network,
  );
  const scheme = new ExactStellarFacilitatorScheme([x402Signer], {
    rpcConfig: { url: rpcUrl },
    areFeesSponsored,
    maxTransactionFeeStroops,
  });

  // Patch validateSimulationEvents to allow narrow Smart Account / SpendingLimit / Verifier
  // auth/policy events emitted during __check_auth while preserving strict single-transfer
  // validation on expectedAsset and never suppressing unexpected signer/rule mutations.
  const schemeAny = scheme as unknown as {
    validateSimulationEvents: (
      events: SimulationDiagnosticEventLike[],
      fromAddress: string,
      toAddress: string,
      expectedAmount: bigint,
      expectedAsset: string,
    ) => unknown;
  };
  const origValidateEvents = schemeAny.validateSimulationEvents.bind(scheme);
  schemeAny.validateSimulationEvents = (
    events: SimulationDiagnosticEventLike[],
    fromAddress: string,
    toAddress: string,
    expectedAmount: bigint,
    expectedAsset: string,
  ) => {
    const allowedAuthContracts = new Set<string>([
      fromAddress,
      ...configuredAuthContracts,
    ]);

    const filtered = events.filter((diag) => {
      try {
        if (isAllowedAuthDiagnosticEvent(diag, allowedAuthContracts)) {
          if (options.verbose) {
            const topic0 = diag?.event?.body?.v0?.topics?.[0];
            console.log(
              "[Facilitator] Allowing Smart Account auth/policy event:",
              topic0?.sym?.toString?.() ?? topic0?.type,
            );
          }
          return false;
        }
        return true;
      } catch {
        return true;
      }
    });

    return origValidateEvents(
      filtered,
      fromAddress,
      toAddress,
      expectedAmount,
      expectedAsset,
    );
  };

  const router = express.Router();
  router.use(express.json());
  router.use(
    (
      err: unknown,
      _req: express.Request,
      res: express.Response,
      next: express.NextFunction,
    ) => {
      if (err instanceof SyntaxError && "body" in err) {
        res.status(400).json({ error: "Malformed JSON request body" });
        return;
      }
      next(err);
    },
  );

  router.get("/supported", (_req, res) => {
    res.json({
      kinds: [
        {
          x402Version: 2,
          scheme: "exact",
          network,
          extra: scheme.getExtra(network),
        },
      ],
      extensions: [],
      signers: {
        "stellar:*": scheme.getSigners(network),
      },
    });
  });

  router.post("/verify", async (req, res) => {
    const validation = validateFacilitatorRequestBody(req.body);
    if (!validation.valid) {
      res.status(400).json({ isValid: false, invalidReason: validation.reason });
      return;
    }
    try {
      const result = await scheme.verify(
        validation.paymentPayload as Parameters<typeof scheme.verify>[0],
        validation.paymentRequirements as Parameters<typeof scheme.verify>[1],
      );
      res.json(result);
    } catch (err: unknown) {
      if (options.verbose) {
        console.error("[Facilitator] /verify error:", err);
      }
      res
        .status(500)
        .json({ isValid: false, invalidReason: "Internal verification error" });
    }
  });

  router.post("/settle", async (req, res) => {
    const validation = validateFacilitatorRequestBody(req.body);
    if (!validation.valid) {
      res.status(400).json({ success: false, errorReason: validation.reason });
      return;
    }
    try {
      const result = await scheme.settle(
        validation.paymentPayload as Parameters<typeof scheme.settle>[0],
        validation.paymentRequirements as Parameters<typeof scheme.settle>[1],
      );
      res.json(result);
    } catch (err: unknown) {
      if (options.verbose) {
        console.error("[Facilitator] /settle error:", err);
      }
      res
        .status(500)
        .json({ success: false, errorReason: "Internal settlement error" });
    }
  });

  return router;
}

/**
 * Convenience helper to start a standalone local HTTP server hosting the
 * Smart Account x402 facilitator router (used in integration tests and local demos).
 */
export async function startSmartAccountFacilitatorServer(
  options: SmartAccountFacilitatorOptions,
  port: number = 0,
): Promise<{ url: string; close: () => Promise<void> }> {
  const app = express();
  app.use("/", createSmartAccountFacilitatorRouter(options));

  return new Promise((resolve, reject) => {
    const server = http.createServer(app);
    server.on("error", reject);
    server.listen(port, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        reject(new Error("Failed to bind local facilitator server"));
        return;
      }
      resolve({
        url: `http://127.0.0.1:${addr.port}`,
        close: () =>
          new Promise<void>((r) => {
            server.close(() => r());
          }),
      });
    });
  });
}
