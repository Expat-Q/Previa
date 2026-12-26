import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import http from "node:http";
import { Keypair } from "@stellar/stellar-sdk";
import { x402Client } from "@x402/core/client";
import { HTTPFacilitatorClient, x402ResourceServer } from "@x402/core/server";
import { paymentMiddleware } from "@x402/express";
import {
  wrapFetchWithPayment,
  decodePaymentResponseHeader,
} from "@x402/fetch";
import { ExactStellarScheme as ExactStellarClientScheme } from "@x402/stellar";
import { ExactStellarScheme as ExactStellarServerScheme } from "@x402/stellar/exact/server";
import { STELLAR_TESTNET } from "@evidencebudget/shared";
import {
  deployDemoSmartAccount,
  createSmartAccountX402Signer,
  encodeSpendingLimitInstallParam,
  fundViaFriendbot,
  getSpendingLimitState,
  getTokenBalance,
  runOnChainEnforcementCheck,
  type DeployedDemoSmartAccount,
} from "../src/smartAccount.js";
import { startSmartAccountFacilitatorServer } from "../src/facilitator.js";
import {
  reconcileTransaction,
  checkAmbiguousPaymentWindow,
} from "../src/reconciler.js";

describe("packages/stellar offline invariants", () => {
  it("encodes SpendingLimit install parameters in canonical ScMap key order", () => {
    const scVal = encodeSpendingLimitInstallParam(20_000_000n, 17280);
    const entries = (scVal as unknown as { map: Array<{ key: { sym: Uint8Array | string }; val: { u32: number } }> }).map;
    assert.ok(entries && entries.length === 2);
    assert.equal(entries[0].key.sym.toString(), "period_ledgers");
    assert.equal(entries[0].val.u32, 17280);
    assert.equal(entries[1].key.sym.toString(), "spending_limit");
  });
});

const runLive = process.env.RUN_LIVE_STELLAR_TESTS === "1";

async function startTestResourceServer(
  facilitatorUrl: string,
  merchantAddress: string,
): Promise<{ url: string; close: () => Promise<void> }> {
  const app = express();
  app.use(express.json());

  const facilitatorClient = new HTTPFacilitatorClient({ url: facilitatorUrl });
  const resourceServer = new x402ResourceServer(facilitatorClient).register(
    STELLAR_TESTNET.NETWORK_CAIP2,
    new ExactStellarServerScheme(),
  );

  const routes = {
    "GET /paid/small": {
      accepts: [
        {
          scheme: "exact",
          price: {
            amount: "12000000", // 1.2 XLM (within 2.0 XLM limit)
            asset: STELLAR_TESTNET.XLM_SAC_CONTRACT_ID,
          },
          network: STELLAR_TESTNET.NETWORK_CAIP2,
          payTo: merchantAddress,
          maxTimeoutSeconds: 60,
        },
      ],
      description: "EvidenceBudget small paid API call (1.2 XLM)",
    },
    "GET /paid/over-budget": {
      accepts: [
        {
          scheme: "exact",
          price: {
            amount: "10000000", // 1.0 XLM (1.2 + 1.0 = 2.2 > 2.0 XLM limit)
            asset: STELLAR_TESTNET.XLM_SAC_CONTRACT_ID,
          },
          network: STELLAR_TESTNET.NETWORK_CAIP2,
          payTo: merchantAddress,
          maxTimeoutSeconds: 60,
        },
      ],
      description: "EvidenceBudget over-budget paid API call (1.0 XLM)",
    },
  };

  app.use(
    paymentMiddleware(
      routes as Parameters<typeof paymentMiddleware>[0],
      resourceServer,
    ),
  );

  app.get("/paid/small", (_req, res) => {
    res.json({ ok: true, data: "premium-evidence-small", costStroops: "12000000" });
  });

  app.get("/paid/over-budget", (_req, res) => {
    res.json({
      ok: true,
      data: "premium-evidence-over-budget",
      costStroops: "10000000",
    });
  });

  return new Promise((resolve, reject) => {
    const server = http.createServer(app);
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        reject(new Error("Failed to bind test resource server"));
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

describe("Stellar Testnet Smart Account + x402 integration (live)", { skip: !runLive }, () => {
  let deployed: DeployedDemoSmartAccount;
  let merchant: Keypair;
  let facilitatorServer: { url: string; close: () => Promise<void> } | null =
    null;
  let resourceServer: { url: string; close: () => Promise<void> } | null = null;
  let fetchWithPay: typeof fetch;
  let capturedPaymentSignatureHeader: string | null = null;

  after(async () => {
    if (resourceServer) await resourceServer.close();
    if (facilitatorServer) await facilitatorServer.close();
  });

  it("Test 1: Authorized x402 payment settles on Stellar Testnet and updates SpendingLimit on-chain", async () => {
    deployed = await deployDemoSmartAccount({
      fundAmountStroops: 100_000_000n, // 10.0 XLM
      spendingLimitStroops: 20_000_000n, // 2.0 XLM
      periodLedgers: 17280,
    });

    merchant = Keypair.random();
    await fundViaFriendbot(merchant.publicKey());

    facilitatorServer = await startSmartAccountFacilitatorServer({
      facilitatorSecret: deployed.deployerSecret,
      maxTransactionFeeStroops: 10_000_000,
    });
    resourceServer = await startTestResourceServer(
      facilitatorServer.url,
      merchant.publicKey(),
    );

    // Unpaid request must return HTTP 402
    const unpaidRes = await fetch(`${resourceServer.url}/paid/small`);
    assert.equal(unpaidRes.status, 402);

    // Capture PAYMENT-SIGNATURE header from Request.headers or init.headers for Test 6 (Replay)
    const capturingFetch: typeof fetch = async (input, init) => {
      const reqHeaders =
        input instanceof Request ? input.headers : undefined;
      const initHeaders = init?.headers ? new Headers(init.headers) : undefined;
      const sig =
        reqHeaders?.get("PAYMENT-SIGNATURE") ??
        reqHeaders?.get("X-PAYMENT") ??
        initHeaders?.get("PAYMENT-SIGNATURE") ??
        initHeaders?.get("X-PAYMENT");
      if (sig) {
        capturedPaymentSignatureHeader = sig;
      }
      return fetch(input, init);
    };

    const saSigner = createSmartAccountX402Signer(
      deployed.smartAccountId,
      deployed.agentSecret,
      deployed.contextRuleId,
    );
    const client = new x402Client()
      .setSpendControls({ allowedAssets: true })
      .register(
        STELLAR_TESTNET.NETWORK_CAIP2,
        new ExactStellarClientScheme(saSigner, {
          url: STELLAR_TESTNET.RPC_URL,
        }),
      );
    fetchWithPay = wrapFetchWithPayment(capturingFetch, client);

    const paidRes = await fetchWithPay(`${resourceServer.url}/paid/small`);
    assert.equal(paidRes.status, 200);
    const body = (await paidRes.json()) as { ok: boolean; costStroops: string };
    assert.equal(body.ok, true);
    assert.equal(body.costStroops, "12000000");
    assert.ok(
      capturedPaymentSignatureHeader,
      "Expected PAYMENT-SIGNATURE header to be captured from Request.headers for Test 6",
    );

    const paymentRespHeader =
      paidRes.headers.get("PAYMENT-RESPONSE") ??
      paidRes.headers.get("X-PAYMENT-RESPONSE");
    assert.ok(paymentRespHeader, "Expected PAYMENT-RESPONSE header");
    const decodedResp = decodePaymentResponseHeader(paymentRespHeader) as {
      transaction?: string;
    };
    assert.ok(decodedResp.transaction, "Expected transaction hash in PAYMENT-RESPONSE");

    // Reconcile independently via Soroban RPC
    const recon = await reconcileTransaction(decodedResp.transaction, {
      from: deployed.smartAccountId,
      to: merchant.publicKey(),
      amountStroops: "12000000",
      asset: STELLAR_TESTNET.XLM_SAC_CONTRACT_ID,
    });
    assert.equal(recon.status, "SUCCESS");
    assert.equal(recon.confirmed, true);
    assert.equal(recon.matchesExpected, true);
    assert.ok(recon.ledgerSequence && recon.ledgerSequence > 0);

    // Verify Smart Account balance and SpendingLimit on-chain state
    const balAfter = await getTokenBalance(
      STELLAR_TESTNET.XLM_SAC_CONTRACT_ID,
      deployed.smartAccountId,
    );
    assert.equal(balAfter, 88_000_000n); // 10.0 - 1.2 = 8.8 XLM

    const slState = await getSpendingLimitState(
      deployed.smartAccountId,
      deployed.contextRuleId,
    );
    assert.equal(slState.spendingLimitStroops, "20000000");
    assert.equal(slState.cachedTotalSpentStroops, "12000000");
    assert.equal(slState.remainingLimitStroops, "8000000");

    // Verify ambiguous payment window check works against live ledger
    const futureWindow = await checkAmbiguousPaymentWindow(
      deployed.smartAccountId,
      merchant.publicKey(),
      "12000000",
      recon.ledgerSequence + 1000,
    );
    assert.equal(futureWindow.canReleaseReservedBudget, false);
    assert.equal(futureWindow.expired, false);
  });

  it("Test 2: x402 payment exceeding remaining SpendingLimit (1.0 XLM > 0.8 XLM) is rejected", async () => {
    assert.ok(resourceServer, "Test 1 must run first");
    let rejected = false;
    try {
      const res = await fetchWithPay(`${resourceServer.url}/paid/over-budget`);
      rejected = res.status !== 200;
    } catch {
      rejected = true;
    }
    assert.equal(rejected, true, "Over-budget x402 payment must not return HTTP 200");

    const bal = await getTokenBalance(
      STELLAR_TESTNET.XLM_SAC_CONTRACT_ID,
      deployed.smartAccountId,
    );
    assert.equal(bal, 88_000_000n, "Smart Account balance must remain unchanged");
  });

  it("Test 3: Direct overspend bypassing x402 is rejected on-chain by SpendingLimit policy", async () => {
    const res = await runOnChainEnforcementCheck(
      {
        smartAccountId: deployed.smartAccountId,
        agentSecret: deployed.agentSecret,
        feePayerSecret: deployed.deployerSecret,
        contextRuleId: deployed.contextRuleId,
        assetContractId: deployed.assetContractId,
      },
      "overspend",
    );
    assert.equal(res.actualOutcome, "REJECTED_ONCHAIN");
    assert.equal(res.passed, true);
  });

  it("Test 4: Unauthorized contract / method call is rejected on-chain by context rules", async () => {
    const res = await runOnChainEnforcementCheck(
      {
        smartAccountId: deployed.smartAccountId,
        agentSecret: deployed.agentSecret,
        feePayerSecret: deployed.deployerSecret,
        contextRuleId: deployed.contextRuleId,
        assetContractId: deployed.assetContractId,
      },
      "unauthorized_method",
    );
    assert.equal(res.actualOutcome, "REJECTED_ONCHAIN");
    assert.equal(res.passed, true);
  });

  it("Test 5: Delegated agent admin escalation (add_signer on rule 0) is rejected on-chain", async () => {
    const res = await runOnChainEnforcementCheck(
      {
        smartAccountId: deployed.smartAccountId,
        agentSecret: deployed.agentSecret,
        feePayerSecret: deployed.deployerSecret,
        contextRuleId: deployed.contextRuleId,
        assetContractId: deployed.assetContractId,
      },
      "admin_escalation",
    );
    assert.equal(res.actualOutcome, "REJECTED_ONCHAIN");
    assert.equal(res.passed, true);
  });

  it("Test 6: Replay of captured PAYMENT-SIGNATURE header from Test 1 is rejected", async () => {
    assert.ok(resourceServer, "Test 1 must run first");
    assert.ok(
      capturedPaymentSignatureHeader,
      "PAYMENT-SIGNATURE header must have been captured in Test 1",
    );

    const balBefore = await getTokenBalance(
      STELLAR_TESTNET.XLM_SAC_CONTRACT_ID,
      deployed.smartAccountId,
    );

    const replayRes = await fetch(`${resourceServer.url}/paid/small`, {
      headers: {
        "PAYMENT-SIGNATURE": capturedPaymentSignatureHeader,
      },
    });
    assert.notEqual(
      replayRes.status,
      200,
      "Replayed PAYMENT-SIGNATURE must be rejected and never return HTTP 200",
    );
    assert.equal(replayRes.status, 402);

    const balAfter = await getTokenBalance(
      STELLAR_TESTNET.XLM_SAC_CONTRACT_ID,
      deployed.smartAccountId,
    );
    assert.equal(
      balAfter,
      balBefore,
      "Smart Account balance must not change on replayed authorization",
    );
  });
});
