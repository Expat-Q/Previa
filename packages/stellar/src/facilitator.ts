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

interface SimulationDiagnosticEventLike {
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
 * Create an Express Router implementing the x402 v2 Facilitator HTTP API
 * (`/supported`, `/verify`, `/settle`) using `@x402/stellar`'s
 * `ExactStellarFacilitatorScheme`, patched to safely support OpenZeppelin
 * Soroban Smart Account `__check_auth` policy/verifier events.
 *
 * Security invariant:
 * Non-`transfer` contract events are ignored ONLY when emitted by:
 *   1. `fromAddress` (the Smart Account itself)
 *   2. `SPENDING_LIMIT_POLICY_CONTRACT_ID`
 *   3. `ED25519_VERIFIER_CONTRACT_ID` (plus any explicitly configured `allowedAuthContracts`)
 * All `transfer` events and all events from any other contract remain intact and are
 * strictly verified by `ExactStellarFacilitatorScheme.validateSimulationEvents`, which
 * requires exactly one matching `transfer` event on `expectedAsset`.
 */
export function createSmartAccountFacilitatorRouter(
  options: SmartAccountFacilitatorOptions,
): Router {
  const network = options.network ?? STELLAR_TESTNET.NETWORK_CAIP2;
  const rpcUrl = options.rpcUrl ?? STELLAR_TESTNET.RPC_URL;
  const maxTransactionFeeStroops =
    options.maxTransactionFeeStroops ?? 10_000_000;
  const areFeesSponsored = options.areFeesSponsored ?? true;
  const extraAllowed = options.allowedAuthContracts ?? [
    STELLAR_TESTNET.SPENDING_LIMIT_POLICY_CONTRACT_ID,
    STELLAR_TESTNET.ED25519_VERIFIER_CONTRACT_ID,
  ];

  const x402Signer = createX402Ed25519Signer(
    options.facilitatorSecret,
    network,
  );
  const scheme = new ExactStellarFacilitatorScheme([x402Signer], {
    rpcConfig: { url: rpcUrl },
    areFeesSponsored,
    maxTransactionFeeStroops,
  });

  // Patch validateSimulationEvents to allow Smart Account / SpendingLimit / Verifier
  // non-transfer contract events emitted during __check_auth while preserving strict
  // single-transfer validation on expectedAsset.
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
      STELLAR_TESTNET.SPENDING_LIMIT_POLICY_CONTRACT_ID,
      STELLAR_TESTNET.ED25519_VERIFIER_CONTRACT_ID,
      ...extraAllowed,
    ]);

    const filtered = events.filter((diag) => {
      try {
        const ev = diag?.event;
        if (ev?.type?.name !== "contract") return true;
        const topics = ev?.body?.v0?.topics ?? [];
        const topic0 = topics[0];
        const isTransfer =
          topics.length >= 3 &&
          topic0?.type === "scvSymbol" &&
          topic0?.sym?.toString() === "transfer";
        if (isTransfer) return true;

        const cidHash = ev?.contractId;
        if (!cidHash) return true;
        const cid = Address.fromScAddress(
          xdr.ScAddress.scAddressTypeContract(cidHash as unknown as xdr.ContractId),
        ).toString();

        if (allowedAuthContracts.has(cid)) {
          if (options.verbose) {
            console.log(
              "[Facilitator] Allowing Smart Account auth/policy event:",
              cid,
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
    try {
      const { paymentPayload, paymentRequirements } = req.body ?? {};
      const result = await scheme.verify(paymentPayload, paymentRequirements);
      res.json(result);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      res.status(500).json({ isValid: false, invalidReason: message });
    }
  });

  router.post("/settle", async (req, res) => {
    try {
      const { paymentPayload, paymentRequirements } = req.body ?? {};
      const result = await scheme.settle(paymentPayload, paymentRequirements);
      res.json(result);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      res.status(500).json({ success: false, errorReason: message });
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
