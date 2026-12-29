import { describe, it, after, before } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { randomUUID } from "node:crypto";
import { Keypair } from "@stellar/stellar-sdk";
import { STELLAR_TESTNET } from "@evidencebudget/shared";
import { EvidenceBudgetDB } from "../src/db.js";
import { createApp } from "../src/app.js";
import { decideTransactionApproval } from "../src/orchestrator.js";
import { fetchStellarIntel } from "../src/stellarIntel.js";

const VALID_G_SOURCE = "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7";
const VALID_G_DEST_CLEAN = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const VALID_G_DEST_CLAWBACK = "GCZST3XVCDTUJ76ZAV2HA72KYQM4Y55P4Y55P4Y55P4Y55P4Y55P4Y55";
// 56-char valid G-address for clawback test
const CLAWBACK_ADDR = "GD5DJQDDBKGAYNEAXU562HYGOOSYAEOO6AS53PZXBOZGCP5M2OPGMZV3";

describe("EvidenceBudget Server — Transaction Guard, Approvals, Policy & Activity", () => {
  const dbsToClose: EvidenceBudgetDB[] = [];
  const serversToClose: Array<() => Promise<void>> = [];
  let origFetch: typeof globalThis.fetch;
  let clawbackMode = false;

  before(() => {
    origFetch = globalThis.fetch;
    globalThis.fetch = (async (
      input: string | URL | Request,
      init?: RequestInit,
    ): Promise<Response> => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;

      // Pass through local test server requests
      if (url.startsWith("http://127.0.0.1:") || url.startsWith("http://localhost:")) {
        return origFetch(input, init);
      }

      // Mock Horizon /paths/strict-send
      if (url.includes("/paths/strict-send")) {
        return new Response(
          JSON.stringify({
            _embedded: {
              records: [
                {
                  source_asset_type: "native",
                  source_amount: "0.5000000",
                  destination_asset_type: "credit_alphanum4",
                  destination_asset_code: "USDC",
                  destination_asset_issuer: STELLAR_TESTNET.USDC_ISSUER_PUBLIC_KEY,
                  destination_amount: "0.1500000",
                  path: [],
                },
              ],
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      // Mock Horizon /accounts/:id
      if (url.includes("/accounts/") && !url.includes("/transactions") && !url.includes("/payments")) {
        const isClawback = clawbackMode || url.includes(CLAWBACK_ADDR);
        return new Response(
          JSON.stringify({
            id: isClawback ? CLAWBACK_ADDR : VALID_G_DEST_CLEAN,
            sequence: "123456",
            subentry_count: 2,
            signers: [{ key: VALID_G_DEST_CLEAN, weight: 1 }],
            home_domain: "example.com",
            flags: {
              auth_required: false,
              auth_revocable: isClawback,
              auth_clawback_enabled: isClawback,
              auth_immutable: false,
            },
            balances: [
              { asset_type: "native", balance: "100.0000000" },
              {
                asset_type: "credit_alphanum4",
                asset_code: "USDC",
                asset_issuer: STELLAR_TESTNET.USDC_ISSUER_PUBLIC_KEY,
                balance: "50.0000000",
              },
            ],
            last_modified_ledger: 500000,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      if (url.includes("/transactions") || url.includes("/payments") || url.includes("/assets")) {
        return new Response(
          JSON.stringify({ _embedded: { records: [] } }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      if (url.includes("stellar.toml")) {
        return new Response("", { status: 404 });
      }

      if (url.includes("stellar.expert")) {
        return new Response(
          JSON.stringify({ tags: [] }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      return new Response(JSON.stringify({}), { status: 200 });
    }) as typeof globalThis.fetch;
  });

  after(async () => {
    globalThis.fetch = origFetch;
    for (const close of serversToClose) {
      await close();
    }
    for (const db of dbsToClose) {
      db.close();
    }
  });

  async function startTestServer() {
    const db = new EvidenceBudgetDB(":memory:");
    dbsToClose.push(db);
    const handle = createApp({ db, disableTestnet: true });
    const server = http.createServer(handle.app);
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = server.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;
    const baseUrl = `http://127.0.0.1:${port}`;
    handle.setServerBaseUrl(baseUrl);

    serversToClose.push(
      () =>
        new Promise<void>((resolve) => {
          server.close(() => resolve());
        }),
    );

    return { db, baseUrl };
  }

  it("1. POST /api/transactions/scan approves & executes SEND within threshold", async () => {
    clawbackMode = false;
    const { baseUrl } = await startTestServer();

    const res = await fetch(`${baseUrl}/api/transactions/scan`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        actionType: "SEND",
        network: "testnet",
        sourceAddress: VALID_G_SOURCE,
        destinationAddress: VALID_G_DEST_CLEAN,
        sourceAsset: {
          code: "XLM",
          issuer: null,
          sacContractId: STELLAR_TESTNET.XLM_SAC_CONTRACT_ID,
          network: "testnet",
        },
        amountDecimal: "0.5",
        mode: "simulated",
      }),
    });

    assert.equal(res.status, 201);
    const body = (await res.json()) as {
      intent: { state: string; actionType: string };
      verdict: { decision: string };
      approval: unknown;
      receipt: { status: string; transactionHash: string | null } | null;
    };

    assert.equal(body.intent.actionType, "SEND");
    assert.equal(body.verdict.decision, "APPROVE");
    assert.equal(body.intent.state, "TX_CONFIRMED");
    assert.equal(body.approval, null);
    assert.ok(body.receipt);
    assert.equal(body.receipt.status, "CONFIRMED");
    assert.ok(body.receipt.transactionHash?.startsWith("sim_tx_"));
  });

  it("2. POST /api/transactions/scan approves & executes SWAP within threshold", async () => {
    clawbackMode = false;
    const { baseUrl } = await startTestServer();

    const res = await fetch(`${baseUrl}/api/transactions/scan`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        actionType: "SWAP",
        network: "testnet",
        sourceAddress: VALID_G_SOURCE,
        sourceAsset: {
          code: "XLM",
          issuer: null,
          sacContractId: STELLAR_TESTNET.XLM_SAC_CONTRACT_ID,
          network: "testnet",
        },
        destinationAsset: {
          code: "USDC",
          issuer: STELLAR_TESTNET.USDC_ISSUER_PUBLIC_KEY,
          sacContractId: STELLAR_TESTNET.USDC_SAC_CONTRACT_ID,
          network: "testnet",
        },
        amountDecimal: "0.5",
        maxSlippageBps: 100,
        mode: "simulated",
      }),
    });

    assert.equal(res.status, 201);
    const body = (await res.json()) as {
      intent: { state: string; actionType: string };
      quote: { id: string; venue: string } | null;
      verdict: { decision: string };
      receipt: { status: string; transactionHash: string | null } | null;
    };

    assert.equal(body.intent.actionType, "SWAP");
    assert.ok(body.quote);
    assert.equal(body.verdict.decision, "APPROVE");
    assert.equal(body.intent.state, "TX_CONFIRMED");
    assert.ok(body.receipt);
    assert.equal(body.receipt.status, "CONFIRMED");
    assert.ok(body.receipt.transactionHash?.startsWith("sim_swap_"));
  });

  it("3. POST /api/transactions/scan REJECTS clawback-enabled target, over-per-tx-cap, and over-daily-cap", async () => {
    const { baseUrl } = await startTestServer();

    // 3a. Clawback-enabled target
    clawbackMode = true;
    const clawRes = await fetch(`${baseUrl}/api/transactions/scan`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        actionType: "SEND",
        network: "testnet",
        sourceAddress: VALID_G_SOURCE,
        destinationAddress: CLAWBACK_ADDR,
        sourceAsset: {
          code: "XLM",
          issuer: null,
          sacContractId: STELLAR_TESTNET.XLM_SAC_CONTRACT_ID,
          network: "testnet",
        },
        amountDecimal: "0.2",
        mode: "simulated",
      }),
    });
    assert.equal(clawRes.status, 201);
    const clawBody = (await clawRes.json()) as {
      intent: { state: string };
      verdict: { decision: string };
      receipt: { status: string } | null;
    };
    assert.equal(clawBody.verdict.decision, "REJECT");
    assert.equal(clawBody.intent.state, "REJECTED");
    assert.equal(clawBody.receipt?.status, "CANCELLED");

    clawbackMode = false;

    // 3b. Over per-tx cap (default perTxCapStroops is 25,000,000 = 2.5 XLM)
    const overTxRes = await fetch(`${baseUrl}/api/transactions/scan`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        actionType: "SEND",
        network: "testnet",
        sourceAddress: VALID_G_SOURCE,
        destinationAddress: VALID_G_DEST_CLEAN,
        sourceAsset: {
          code: "XLM",
          issuer: null,
          sacContractId: STELLAR_TESTNET.XLM_SAC_CONTRACT_ID,
          network: "testnet",
        },
        amountDecimal: "3.0",
        mode: "simulated",
      }),
    });
    assert.equal(overTxRes.status, 201);
    const overTxBody = (await overTxRes.json()) as {
      intent: { state: string };
      verdict: { decision: string };
      receipt: { status: string } | null;
    };
    assert.equal(overTxBody.verdict.decision, "REJECT");
    assert.equal(overTxBody.intent.state, "REJECTED");
    assert.equal(overTxBody.receipt?.status, "CANCELLED");

    // 3c. Tighten daily cap to 0.50 XLM (5,000,000 stroops) and exceed it
    const policyRes = await fetch(`${baseUrl}/api/policy`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ dailyCapStroops: "5000000" }),
    });
    assert.equal(policyRes.status, 200);

    const overDailyRes = await fetch(`${baseUrl}/api/transactions/scan`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        actionType: "SEND",
        network: "testnet",
        sourceAddress: VALID_G_SOURCE,
        destinationAddress: VALID_G_DEST_CLEAN,
        sourceAsset: {
          code: "XLM",
          issuer: null,
          sacContractId: STELLAR_TESTNET.XLM_SAC_CONTRACT_ID,
          network: "testnet",
        },
        amountDecimal: "0.6",
        mode: "simulated",
      }),
    });
    assert.equal(overDailyRes.status, 201);
    const overDailyBody = (await overDailyRes.json()) as {
      intent: { state: string };
      verdict: { decision: string };
    };
    assert.equal(overDailyBody.verdict.decision, "REJECT");
    assert.equal(overDailyBody.intent.state, "REJECTED");
  });

  it("4. POST /api/transactions/scan pauses for AWAITING_HUMAN_APPROVAL and /api/approvals/:id/decide APPROVE executes once idempotently", async () => {
    clawbackMode = false;
    const { baseUrl } = await startTestServer();

    // Default humanApprovalThresholdStroops = 10,000,000 (1.0 XLM); perTxCapStroops = 25,000,000 (2.5 XLM)
    const scanRes = await fetch(`${baseUrl}/api/transactions/scan`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        actionType: "SEND",
        network: "testnet",
        sourceAddress: VALID_G_SOURCE,
        destinationAddress: VALID_G_DEST_CLEAN,
        sourceAsset: {
          code: "XLM",
          issuer: null,
          sacContractId: STELLAR_TESTNET.XLM_SAC_CONTRACT_ID,
          network: "testnet",
        },
        amountDecimal: "1.5",
        mode: "simulated",
      }),
    });

    assert.equal(scanRes.status, 201);
    const scanBody = (await scanRes.json()) as {
      intent: { id: string; state: string };
      verdict: { decision: string };
      approval: { id: string; status: string } | null;
      receipt: unknown;
    };
    assert.equal(scanBody.verdict.decision, "REQUIRE_HUMAN_APPROVAL");
    assert.equal(scanBody.intent.state, "AWAITING_HUMAN_APPROVAL");
    assert.ok(scanBody.approval);
    assert.equal(scanBody.approval.status, "PENDING");
    assert.equal(scanBody.receipt, null);

    const approvalId = scanBody.approval.id;

    // First APPROVE -> executes
    const decide1 = await fetch(`${baseUrl}/api/approvals/${approvalId}/decide`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ decision: "APPROVE", notes: "Verified supplier" }),
    });
    assert.equal(decide1.status, 200);
    const d1Body = (await decide1.json()) as {
      ok: boolean;
      idempotent: boolean;
      intent: { state: string };
      receipt: { id: string; status: string } | null;
    };
    assert.equal(d1Body.ok, true);
    assert.equal(d1Body.idempotent, false);
    assert.equal(d1Body.intent.state, "TX_CONFIRMED");
    assert.equal(d1Body.receipt?.status, "CONFIRMED");

    // Second APPROVE -> idempotent, does NOT re-execute
    const decide2 = await fetch(`${baseUrl}/api/approvals/${approvalId}/decide`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ decision: "APPROVE" }),
    });
    assert.equal(decide2.status, 200);
    const d2Body = (await decide2.json()) as {
      ok: boolean;
      idempotent: boolean;
      receipt: { id: string } | null;
    };
    assert.equal(d2Body.ok, true);
    assert.equal(d2Body.idempotent, true);
    assert.equal(d2Body.receipt?.id, d1Body.receipt?.id);
  });

  it("5. POST /api/approvals/:id/decide BLOCK cancels & blocklists, and expired approval returns APPROVAL_EXPIRED", async () => {
    clawbackMode = false;
    const { db, baseUrl } = await startTestServer();

    // 5a. BLOCK flow
    const scan1 = await fetch(`${baseUrl}/api/transactions/scan`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        actionType: "SEND",
        network: "testnet",
        sourceAddress: VALID_G_SOURCE,
        destinationAddress: VALID_G_DEST_CLEAN,
        sourceAsset: {
          code: "XLM",
          issuer: null,
          sacContractId: STELLAR_TESTNET.XLM_SAC_CONTRACT_ID,
          network: "testnet",
        },
        amountDecimal: "1.5",
        mode: "simulated",
      }),
    });
    const b1 = (await scan1.json()) as {
      approval: { id: string };
    };

    const blockRes = await fetch(`${baseUrl}/api/approvals/${b1.approval.id}/decide`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ decision: "BLOCK", notes: "Suspicious recipient" }),
    });
    assert.equal(blockRes.status, 200);
    const blockBody = (await blockRes.json()) as {
      intent: { state: string };
      receipt: { status: string };
    };
    assert.equal(blockBody.intent.state, "TX_CANCELLED");
    assert.equal(blockBody.receipt.status, "CANCELLED");

    const regEntry = db.getAddressRegistryEntry(VALID_G_DEST_CLEAN);
    assert.equal(regEntry?.status, "BLOCKLIST");

    // 5b. Expired approval flow
    const nowIso = new Date().toISOString();
    const expiredIntentId = `intent_exp_${randomUUID().slice(0, 8)}`;
    db.createTxIntent({
      id: expiredIntentId,
      actionType: "SEND",
      network: "testnet",
      sourceAddress: VALID_G_SOURCE,
      destinationAddress: VALID_G_SOURCE,
      sourceAsset: {
        code: "XLM",
        issuer: null,
        sacContractId: STELLAR_TESTNET.XLM_SAC_CONTRACT_ID,
        network: "testnet",
      },
      destinationAsset: null,
      amountStroops: "15000000",
      maxSlippageBps: null,
      memo: null,
      state: "AWAITING_HUMAN_APPROVAL",
      idempotencyKey: `idem_exp_${randomUUID().slice(0, 8)}`,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
    const expiredApprovalId = `apr_exp_${randomUUID().slice(0, 8)}`;
    db.createApprovalRequest({
      id: expiredApprovalId,
      intentId: expiredIntentId,
      status: "PENDING",
      requestedReason: "Exceeds human threshold",
      reviewer: null,
      decisionNotes: null,
      expiresAt: new Date(Date.now() - 60_000).toISOString(),
      resolvedAt: null,
      createdAt: nowIso,
    });

    const expRes = await fetch(`${baseUrl}/api/approvals/${expiredApprovalId}/decide`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ decision: "APPROVE" }),
    });
    assert.equal(expRes.status, 410);
    const expBody = (await expRes.json()) as { reasonCode: string };
    assert.equal(expBody.reasonCode, "APPROVAL_EXPIRED");
  });

  it("6. GET/POST /api/policy, GET /api/approvals, and GET /api/activity work end-to-end", async () => {
    clawbackMode = false;
    const { baseUrl } = await startTestServer();

    const getPol = await fetch(`${baseUrl}/api/policy`);
    assert.equal(getPol.status, 200);
    const polBody = (await getPol.json()) as {
      policy: { dailyCapStroops: string; perTxCapStroops: string };
      spendingLimit: { onChainLimitStroops: string } | null;
    };
    assert.equal(polBody.policy.dailyCapStroops, "1000000000");

    // Reject exceeding on-chain limit (50,000,000)
    const badPol = await fetch(`${baseUrl}/api/policy`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ dailyCapStroops: "999999999" }),
    });
    assert.equal(badPol.status, 400);

    // Valid update
    const updPol = await fetch(`${baseUrl}/api/policy`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        dailyCapStroops: "40000000",
        humanApprovalThresholdStroops: "5000000",
      }),
    });
    assert.equal(updPol.status, 200);
    const updBody = (await updPol.json()) as {
      policy: { dailyCapStroops: string; humanApprovalThresholdStroops: string };
    };
    assert.equal(updBody.policy.dailyCapStroops, "40000000");
    assert.equal(updBody.policy.humanApprovalThresholdStroops, "5000000");

    const actRes = await fetch(`${baseUrl}/api/activity`);
    assert.equal(actRes.status, 200);
    const actBody = (await actRes.json()) as {
      intents: unknown[];
      policyConfig: { dailyCapStroops: string };
      addressRegistry: unknown[];
    };
    assert.ok(Array.isArray(actBody.intents));
    assert.equal(actBody.policyConfig.dailyCapStroops, "40000000");
    assert.ok(Array.isArray(actBody.addressRegistry));

    const aprRes = await fetch(`${baseUrl}/api/approvals`);
    assert.equal(aprRes.status, 200);
    const aprBody = (await aprRes.json()) as { approvals: unknown[]; count: number };
    assert.ok(Array.isArray(aprBody.approvals));
  });

  it("7. Rejects tampered approvalDigest with 409 DIGEST_MISMATCH", async () => {
    clawbackMode = false;
    const { db, baseUrl } = await startTestServer();

    const scanRes = await fetch(`${baseUrl}/api/transactions/scan`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        actionType: "SEND",
        network: "testnet",
        sourceAddress: VALID_G_SOURCE,
        destinationAddress: VALID_G_DEST_CLEAN,
        sourceAsset: {
          code: "XLM",
          issuer: null,
          sacContractId: STELLAR_TESTNET.XLM_SAC_CONTRACT_ID,
          network: "testnet",
        },
        amountDecimal: "1.5",
        mode: "simulated",
      }),
    });
    assert.equal(scanRes.status, 201);
    const scanBody = (await scanRes.json()) as {
      intent: { id: string };
      approval: { id: string; approvalDigest: string | null };
    };
    assert.ok(scanBody.approval.approvalDigest);

    // Tamper with approval_digest in SQLite
    (db as unknown as { db: { prepare: (s: string) => { run: (...a: unknown[]) => void } } }).db
      .prepare(`UPDATE tx_approvals SET approval_digest = ? WHERE id = ?`)
      .run("tampered_digest_0000", scanBody.approval.id);

    const decideRes = await fetch(
      `${baseUrl}/api/approvals/${scanBody.approval.id}/decide`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ decision: "APPROVE" }),
      },
    );
    assert.equal(decideRes.status, 409);
    const decideBody = (await decideRes.json()) as { reasonCode: string };
    assert.equal(decideBody.reasonCode, "DIGEST_MISMATCH");
  });

  it("8. Rejects SWAP human approval with APPROVAL_EXPIRED when live quote drifts below minDestAmountStroops", async () => {
    clawbackMode = false;
    const { db, baseUrl } = await startTestServer();

    // Pause a SWAP for human approval (1.5 XLM > 1.0 XLM threshold)
    const scanRes = await fetch(`${baseUrl}/api/transactions/scan`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        actionType: "SWAP",
        network: "testnet",
        sourceAddress: VALID_G_SOURCE,
        sourceAsset: {
          code: "XLM",
          issuer: null,
          sacContractId: STELLAR_TESTNET.XLM_SAC_CONTRACT_ID,
          network: "testnet",
        },
        destinationAsset: {
          code: "USDC",
          issuer: STELLAR_TESTNET.USDC_ISSUER_PUBLIC_KEY,
          sacContractId: STELLAR_TESTNET.USDC_SAC_CONTRACT_ID,
          network: "testnet",
        },
        amountDecimal: "1.5",
        maxSlippageBps: 100,
        mode: "simulated",
      }),
    });
    assert.equal(scanRes.status, 201);
    const scanBody = (await scanRes.json()) as {
      intent: { state: string };
      approval: { id: string } | null;
    };
    assert.equal(scanBody.intent.state, "AWAITING_HUMAN_APPROVAL");
    assert.ok(scanBody.approval);

    const driftRes = await decideTransactionApproval(
      scanBody.approval.id,
      { decision: "APPROVE" },
      {
        db,
        testnetConfig: null,
        getSwapQuoteFn: async () => ({
          source: "horizon_sdex",
          horizonUrl: "https://horizon-testnet.stellar.org",
          sellAsset: { code: "XLM" },
          buyAsset: {
            code: "USDC",
            issuer: STELLAR_TESTNET.USDC_ISSUER_PUBLIC_KEY,
          },
          sellAmountStroops: 15_000_000n,
          expectedBuyStroops: 100_000n, // Drifted way below 0.15 USDC (1,500,000)
          minBuyStroops: 99_000n,
          maxSlippageBps: 100,
          priceImpactBps: 50,
          routePath: ["XLM", "USDC"],
          rawPath: [],
          expiryUnix: Math.floor(Date.now() / 1000) + 60,
        }),
      },
    );

    assert.equal(driftRes.ok, false);
    if (!driftRes.ok) {
      assert.equal(driftRes.reasonCode, "APPROVAL_EXPIRED");
    }
  });

  it("9. Enforces OPERATOR_API_KEY on operator endpoints when configured", async () => {
    const { baseUrl } = await startTestServer();
    const prevKey = process.env.OPERATOR_API_KEY;
    process.env.OPERATOR_API_KEY = "test-operator-secret-123";
    try {
      const unauthPol = await fetch(`${baseUrl}/api/policy`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ maxSlippageBps: 150 }),
      });
      assert.equal(unauthPol.status, 401);

      const unauthLimit = await fetch(`${baseUrl}/api/stellar/spending-limit`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dailyCapDecimal: "2.0" }),
      });
      assert.equal(unauthLimit.status, 401);

      const authPol = await fetch(`${baseUrl}/api/policy`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-operator-key": "test-operator-secret-123",
        },
        body: JSON.stringify({ maxSlippageBps: 150 }),
      });
      assert.equal(authPol.status, 200);
    } finally {
      if (prevKey === undefined) {
        delete process.env.OPERATOR_API_KEY;
      } else {
        process.env.OPERATOR_API_KEY = prevKey;
      }
    }
  });

  it("10. reserveDailySpendAtomic & releaseFailedExecution prevent concurrent daily overspend", () => {
    const db = new EvidenceBudgetDB(":memory:");
    dbsToClose.push(db);
    const nowIso = new Date().toISOString();
    const sinceIso = new Date(Date.now() - 86_400_000).toISOString();

    for (const id of ["intent_r1", "intent_r2", "intent_r3"]) {
      db.createTxIntent({
        id,
        actionType: "SEND",
        network: "testnet",
        sourceAddress: VALID_G_SOURCE,
        destinationAddress: VALID_G_DEST_CLEAN,
        sourceAsset: {
          code: "XLM",
          issuer: null,
          sacContractId: STELLAR_TESTNET.XLM_SAC_CONTRACT_ID,
          network: "testnet",
        },
        destinationAsset: null,
        amountStroops: "25000000",
        maxSlippageBps: null,
        memo: null,
        state: "APPROVED",
        idempotencyKey: `idem_${id}`,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
    }

    const r1 = db.reserveDailySpendAtomic({
      intentId: "intent_r1",
      amountStroops: "30000000",
      dailyCapStroops: "50000000",
      sinceIso,
      nowIso,
    });
    assert.equal(r1.ok, true);

    const r2 = db.reserveDailySpendAtomic({
      intentId: "intent_r2",
      amountStroops: "25000000",
      dailyCapStroops: "50000000",
      sinceIso,
      nowIso,
    });
    assert.equal(r2.ok, false);

    if (r1.ok) {
      db.releaseFailedExecution(r1.executionId, "Simulated failure");
      const r3 = db.reserveDailySpendAtomic({
        intentId: "intent_r3",
        amountStroops: "25000000",
        dailyCapStroops: "50000000",
        sinceIso,
        nowIso,
      });
      assert.equal(r3.ok, true);
    }
  });

  it("11. fetchStellarIntel blocks SSRF home_domain and requires issuer in stellar.toml", async () => {
    const savedFetch = globalThis.fetch;
    let tomlFetched = false;
    globalThis.fetch = (async (input: string | URL | Request): Promise<Response> => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("stellar.toml")) {
        tomlFetched = true;
        return new Response('ORG_NAME = "Fake Org"\n', { status: 200 });
      }
      if (url.includes("/accounts/")) {
        const isSsrf = url.includes(VALID_G_SOURCE);
        return new Response(
          JSON.stringify({
            id: isSsrf ? VALID_G_SOURCE : VALID_G_DEST_CLEAN,
            home_domain: isSsrf ? "127.0.0.1:8080" : "example.com",
            signers: [{ key: VALID_G_DEST_CLEAN, weight: 1 }],
            balances: [{ asset_type: "native", balance: "10.0000000" }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return savedFetch(input);
    }) as typeof globalThis.fetch;

    try {
      const ssrfIntel = await fetchStellarIntel(VALID_G_SOURCE, "testnet");
      assert.equal(tomlFetched, false);
      assert.equal(ssrfIntel.tomlVerified, false);

      const noIssuerIntel = await fetchStellarIntel(VALID_G_DEST_CLEAN, "testnet");
      assert.equal(tomlFetched, true);
      assert.equal(noIssuerIntel.tomlVerified, false);
    } finally {
      globalThis.fetch = savedFetch;
    }
  });

  it("12. user_smart_accounts DB persistence, GET /api/stellar/user-accounts (no sessionToken), Freighter challenge-response auth & scan smartAccountId", async () => {
    clawbackMode = false;
    const { db, baseUrl } = await startTestServer();
    const validContractId = STELLAR_TESTNET.USDC_SAC_CONTRACT_ID;
    const ownerKp = Keypair.random();
    const ownerPub = ownerKp.publicKey();

    // 12a. DB upsert & list by owner
    const deployed = db.upsertUserSmartAccount({
      smartAccountId: validContractId,
      ownerPublicKey: ownerPub,
      ruleAttached: false,
    });
    assert.equal(deployed.smartAccountId, validContractId);
    assert.equal(deployed.ownerPublicKey, ownerPub);
    assert.equal(deployed.ruleAttached, false);

    // Upgrade ruleAttached to true
    const attached = db.upsertUserSmartAccount({
      smartAccountId: validContractId,
      ownerPublicKey: ownerPub,
      ruleAttached: true,
    });
    assert.equal(attached.ruleAttached, true);

    // Subsequent upsert without ruleAttached=true preserves ruleAttached=true
    const preserved = db.upsertUserSmartAccount({
      smartAccountId: validContractId,
      ownerPublicKey: ownerPub,
    });
    assert.equal(preserved.ruleAttached, true);

    // GET /api/stellar/user-accounts MUST NOT return a sessionToken
    const listRes = await fetch(
      `${baseUrl}/api/stellar/user-accounts?owner=${encodeURIComponent(ownerPub)}`,
    );
    assert.equal(listRes.status, 200);
    const listBody = (await listRes.json()) as {
      ownerPublicKey: string;
      accounts: Array<{ smartAccountId: string; ruleAttached: boolean }>;
      sessionToken?: string | null;
    };
    assert.equal(listBody.ownerPublicKey, ownerPub);
    assert.equal(listBody.accounts.length, 1);
    assert.equal(listBody.accounts[0]?.smartAccountId, validContractId);
    assert.equal(listBody.accounts[0]?.ruleAttached, true);
    assert.equal("sessionToken" in listBody, false);
    assert.equal(listBody.sessionToken, undefined);

    // Obtain a real sessionToken via POST /api/auth/challenge + Freighter Ed25519 signature
    const challengeRes = await fetch(`${baseUrl}/api/auth/challenge`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "freighter", subject: ownerPub }),
    });
    assert.equal(challengeRes.status, 200);
    const challengeBody = (await challengeRes.json()) as {
      nonce: string;
      message: string;
      expiresAtUnix: number;
    };
    assert.ok(challengeBody.nonce);
    assert.ok(challengeBody.message.includes(challengeBody.nonce));

    const sigBase64 = Buffer.from(
      ownerKp.sign(Buffer.from(challengeBody.message, "utf8")),
    ).toString("base64");
    const verifyRes = await fetch(`${baseUrl}/api/auth/freighter/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ownerPublicKey: ownerPub,
        nonce: challengeBody.nonce,
        signatureBase64: sigBase64,
      }),
    });
    assert.equal(verifyRes.status, 200);
    const verifyBody = (await verifyRes.json()) as {
      verified: boolean;
      sessionToken: string | null;
      accounts: Array<{ smartAccountId: string }>;
    };
    assert.equal(verifyBody.verified, true);
    assert.ok(verifyBody.sessionToken);
    assert.equal(verifyBody.accounts.length, 1);

    // 12b. GET /api/health includes agentPublicKey (null when disableTestnet=true)
    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    const healthBody = (await healthRes.json()) as { agentPublicKey: string | null };
    assert.equal(healthBody.agentPublicKey, null);

    // 12c. POST /api/transactions/scan accepts valid smartAccountId and rejects invalid one
    const badScanRes = await fetch(`${baseUrl}/api/transactions/scan`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        actionType: "SEND",
        network: "testnet",
        sourceAddress: ownerPub,
        destinationAddress: VALID_G_DEST_CLEAN,
        sourceAsset: {
          code: "XLM",
          issuer: null,
          sacContractId: STELLAR_TESTNET.XLM_SAC_CONTRACT_ID,
          network: "testnet",
        },
        amountDecimal: "0.2",
        smartAccountId: "NOT_A_CONTRACT_ID",
        mode: "simulated",
      }),
    });
    assert.equal(badScanRes.status, 400);

    const unauthScanRes = await fetch(`${baseUrl}/api/transactions/scan`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        actionType: "SEND",
        network: "testnet",
        sourceAddress: ownerPub,
        destinationAddress: VALID_G_DEST_CLEAN,
        sourceAsset: {
          code: "XLM",
          issuer: null,
          sacContractId: STELLAR_TESTNET.XLM_SAC_CONTRACT_ID,
          network: "testnet",
        },
        amountDecimal: "0.2",
        smartAccountId: validContractId,
        mode: "simulated",
      }),
    });
    assert.equal(unauthScanRes.status, 401);

    const goodScanRes = await fetch(`${baseUrl}/api/transactions/scan`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-account-session": verifyBody.sessionToken!,
      },
      body: JSON.stringify({
        actionType: "SEND",
        network: "testnet",
        sourceAddress: ownerPub,
        destinationAddress: VALID_G_DEST_CLEAN,
        sourceAsset: {
          code: "XLM",
          issuer: null,
          sacContractId: STELLAR_TESTNET.XLM_SAC_CONTRACT_ID,
          network: "testnet",
        },
        amountDecimal: "0.2",
        smartAccountId: validContractId,
        mode: "simulated",
      }),
    });
    assert.equal(goodScanRes.status, 201);
  });

  it("13. user_smart_accounts passkey lookup (no sessionToken, requiresWebAuthnVerify) & DB-01 isolation from user-accounts", async () => {
    clawbackMode = false;
    const { db, baseUrl } = await startTestServer();
    const passkeyContractId = STELLAR_TESTNET.XLM_SAC_CONTRACT_ID;
    const credentialId = "dGVzdC1wYXNza2V5LWNyZWRlbnRpYWwtaWQtMTIz";
    const agentPub = Keypair.random().publicKey();

    // Persist a passkey-backed Smart Account (DB-01: owner_public_key is never set to agentPub)
    const saved = db.upsertUserSmartAccount({
      smartAccountId: passkeyContractId,
      ownerPublicKey: agentPub,
      agentPublicKey: agentPub,
      ruleAttached: true,
      authType: "passkey",
      credentialId,
    });
    assert.equal(saved.smartAccountId, passkeyContractId);
    assert.equal(saved.authType, "passkey");
    assert.equal(saved.ownerPublicKey, "");
    assert.equal(saved.agentPublicKey, agentPub);
    assert.equal(saved.credentialId, credentialId);
    assert.equal(saved.ruleAttached, true);

    const byCred = db.getUserSmartAccountByCredentialId(credentialId);
    assert.ok(byCred);
    assert.equal(byCred.smartAccountId, passkeyContractId);
    assert.equal(byCred.authType, "passkey");
    assert.equal(byCred.credentialId, credentialId);

    // DB-01: Passkey accounts must NEVER be returned by GET /api/stellar/user-accounts?owner=<agentPub>
    const userAccountsRes = await fetch(
      `${baseUrl}/api/stellar/user-accounts?owner=${encodeURIComponent(agentPub)}`,
    );
    assert.equal(userAccountsRes.status, 200);
    const userAccountsBody = (await userAccountsRes.json()) as {
      ownerPublicKey: string;
      accounts: Array<{ smartAccountId: string }>;
      sessionToken?: string;
    };
    assert.equal(userAccountsBody.accounts.length, 0);
    assert.equal("sessionToken" in userAccountsBody, false);

    // 400 when credentialId query param is missing
    const missingRes = await fetch(`${baseUrl}/api/stellar/passkey/lookup`);
    assert.equal(missingRes.status, 400);

    // 404 when credentialId is unknown
    const notFoundRes = await fetch(
      `${baseUrl}/api/stellar/passkey/lookup?credentialId=unknown-cred-id`,
    );
    assert.equal(notFoundRes.status, 404);

    // 200 when credentialId matches — MUST NOT return sessionToken
    const lookupRes = await fetch(
      `${baseUrl}/api/stellar/passkey/lookup?credentialId=${encodeURIComponent(credentialId)}`,
    );
    assert.equal(lookupRes.status, 200);
    const lookupBody = (await lookupRes.json()) as {
      found: boolean;
      smartAccountId: string;
      credentialId: string | null;
      requiresWebAuthnVerify: boolean;
      sessionToken?: string;
    };
    assert.equal("sessionToken" in lookupBody, false);
    assert.deepEqual(lookupBody, {
      found: true,
      smartAccountId: passkeyContractId,
      credentialId,
      requiresWebAuthnVerify: true,
    });
  });
});
