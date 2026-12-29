import { describe, it, after, before } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import {
  createHash,
  createSign,
  generateKeyPairSync,
  randomUUID,
} from "node:crypto";
import {
  Account,
  Asset,
  BASE_FEE,
  Keypair,
  Operation,
  StrKey,
  TransactionBuilder,
} from "@stellar/stellar-sdk";
import {
  STELLAR_TESTNET,
  type StellarIntelSnapshot,
} from "@evidencebudget/shared";
import { EvidenceBudgetDB } from "../src/db.js";
import { createApp } from "../src/app.js";
import { computeApprovalDigest } from "../src/policy.js";
import {
  decideTransactionApproval,
  reconcileUnresolvedExecutions,
  scanAndProcessTransaction,
  type TestnetRuntimeConfig,
} from "../src/orchestrator.js";

const VALID_G_DEST_CLEAN =
  "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";

function makeContractId(seed: string): string {
  return StrKey.encodeContract(createHash("sha256").update(seed).digest());
}

const SMART_ACCOUNT_VICTIM = makeContractId("post-push-victim-sa");
const SMART_ACCOUNT_OTHER = makeContractId("post-push-other-sa");
const SMART_ACCOUNT_UNREGISTERED = makeContractId("post-push-unregistered-sa");
const SMART_ACCOUNT_SERVER_DEMO = makeContractId("post-push-server-demo-sa");

function generateP256Keypair() {
  const { publicKey, privateKey } = generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
  });
  const spkiDer = publicKey.export({ format: "der", type: "spki" });
  const rawPub = spkiDer.subarray(spkiDer.length - 65);
  assert.equal(rawPub.length, 65);
  assert.equal(rawPub[0], 0x04);
  return {
    publicKeyHex: rawPub.toString("hex"),
    privateKey,
  };
}

function buildWebAuthnAssertion(params: {
  nonce: string;
  privateKey: ReturnType<typeof generateKeyPairSync>["privateKey"];
  signCount: number;
  origin?: string;
  rpId?: string;
  flags?: number;
}) {
  const origin = params.origin ?? "https://previa.app";
  const clientDataJSON = JSON.stringify({
    type: "webauthn.get",
    challenge: params.nonce,
    origin,
    crossOrigin: false,
  });
  const clientDataBuf = Buffer.from(clientDataJSON, "utf8");

  const rpId = params.rpId ?? new URL(origin).hostname;
  const rpIdHash = createHash("sha256").update(rpId, "utf8").digest();
  const flagsBuf = Buffer.from([params.flags ?? 0x05]);
  const counterBuf = Buffer.alloc(4);
  counterBuf.writeUInt32BE(params.signCount, 0);
  const authDataBuf = Buffer.concat([rpIdHash, flagsBuf, counterBuf]);

  const clientDataHash = createHash("sha256").update(clientDataBuf).digest();
  const signedData = Buffer.concat([authDataBuf, clientDataHash]);
  const sigBuf = createSign("SHA256").update(signedData).sign(params.privateKey);

  return {
    clientDataJSONBase64Url: clientDataBuf.toString("base64url"),
    authenticatorDataBase64Url: authDataBuf.toString("base64url"),
    signatureBase64Url: sigBuf.toString("base64url"),
  };
}

function makeCleanIntel(address: string, assetCode?: string): StellarIntelSnapshot {
  return {
    address,
    addressType: "account",
    network: "testnet",
    exists: true,
    balanceXlm: "250.0000000",
    balanceUsdc: "100.0000000",
    signerCount: 1,
    subentryCount: 2,
    recentTxCount: 12,
    homeDomain: "example.com",
    tomlVerified: true,
    assetCode,
    flags: {
      authRequired: false,
      authRevocable: false,
      authClawbackEnabled: false,
      authImmutable: false,
    },
    riskFlags: [],
    summary: "Clean funded Stellar testnet account",
    fetchedAt: new Date().toISOString(),
  };
}

function makeMockTestnetConfig(smartAccountId: string): TestnetRuntimeConfig {
  const agentKp = Keypair.random();
  const facilitatorKp = Keypair.random();
  return {
    smartAccountId,
    agentSecret: agentKp.secret(),
    facilitatorSecret: facilitatorKp.secret(),
    contextRuleId: 1,
    rpcUrl: STELLAR_TESTNET.RPC_URL,
    network: "stellar:testnet",
    assetContractId: STELLAR_TESTNET.XLM_SAC_CONTRACT_ID,
    assetSymbol: "XLM",
    payeeAddress: VALID_G_DEST_CLEAN,
  };
}

describe("Post-Push P0 & P1 Security Regression Suite", () => {
  const dbsToClose: EvidenceBudgetDB[] = [];
  const serversToClose: Array<() => Promise<void>> = [];
  let origFetch: typeof globalThis.fetch;

  before(() => {
    origFetch = globalThis.fetch;
    globalThis.fetch = (async (
      input: string | URL | Request,
      init?: RequestInit,
    ): Promise<Response> => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;

      if (
        url.startsWith("http://127.0.0.1:") ||
        url.startsWith("http://localhost:")
      ) {
        return origFetch(input, init);
      }

      if (url.includes("/paths/strict-send")) {
        return new Response(
          JSON.stringify({
            _embedded: {
              records: [
                {
                  source_asset_type: "native",
                  source_amount: "1.0000000",
                  destination_asset_type: "credit_alphanum4",
                  destination_asset_code: "USDC",
                  destination_asset_issuer:
                    STELLAR_TESTNET.USDC_ISSUER_PUBLIC_KEY,
                  destination_amount: "0.3000000",
                  path: [],
                },
              ],
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      if (
        url.includes("/accounts/") &&
        !url.includes("/transactions") &&
        !url.includes("/payments")
      ) {
        return new Response(
          JSON.stringify({
            id: VALID_G_DEST_CLEAN,
            sequence: "123456",
            subentry_count: 2,
            signers: [{ key: VALID_G_DEST_CLEAN, weight: 1 }],
            home_domain: "example.com",
            flags: {
              auth_required: false,
              auth_revocable: false,
              auth_clawback_enabled: false,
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

      if (
        url.includes("/transactions") ||
        url.includes("/payments") ||
        url.includes("/assets")
      ) {
        return new Response(JSON.stringify({ _embedded: { records: [] } }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }

      // Soroban RPC mock: fail cleanly (no on-chain rules found)
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          error: { code: -32000, message: "mocked RPC unavailable" },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof globalThis.fetch;
  });

  after(async () => {
    globalThis.fetch = origFetch;
    for (const close of serversToClose) {
      await close();
    }
    for (const db of dbsToClose) {
      try {
        db.close();
      } catch {
        // already closed
      }
    }
  });

  async function startTestServer(opts: { disableTestnet?: boolean } = {}) {
    const db = new EvidenceBudgetDB(":memory:");
    dbsToClose.push(db);
    const { app, setServerBaseUrl } = createApp({
      db,
      disableTestnet: opts.disableTestnet ?? true,
    });
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    if (!addr || typeof addr === "string") {
      throw new Error("Failed to bind ephemeral port");
    }
    const baseUrl = `http://127.0.0.1:${addr.port}`;
    setServerBaseUrl(baseUrl);
    serversToClose.push(
      () => new Promise<void>((resolve) => server.close(() => resolve())),
    );
    return { db, baseUrl };
  }

  async function authenticateFreighter(
    baseUrl: string,
    ownerKp: Keypair,
  ): Promise<string> {
    const ownerPub = ownerKp.publicKey();
    const chRes = await fetch(`${baseUrl}/api/auth/challenge`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "freighter", subject: ownerPub }),
    });
    assert.equal(chRes.status, 200);
    const ch = (await chRes.json()) as { nonce: string; message: string };
    const sigBase64 = Buffer.from(
      ownerKp.sign(Buffer.from(ch.message, "utf8")),
    ).toString("base64");
    const vRes = await fetch(`${baseUrl}/api/auth/freighter/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ownerPublicKey: ownerPub,
        nonce: ch.nonce,
        signatureBase64: sigBase64,
      }),
    });
    assert.equal(vRes.status, 200);
    const body = (await vRes.json()) as {
      verified: boolean;
      sessionToken: string | null;
    };
    assert.equal(body.verified, true);
    assert.ok(body.sessionToken);
    return body.sessionToken;
  }

  it("T01 (P0-01): Omitting smartAccountId with Victim C-address returns 401; conflicting smartAccountId returns 400; unregistered C-address returns 403 when testnet is configured", async () => {
    const prevSa = process.env.SMART_ACCOUNT_ID;
    const prevAgent = process.env.AGENT_SIGNER_SECRET;
    const prevFac = process.env.FACILITATOR_SIGNER_SECRET;

    try {
      process.env.SMART_ACCOUNT_ID = SMART_ACCOUNT_SERVER_DEMO;
      process.env.AGENT_SIGNER_SECRET = Keypair.random().secret();
      process.env.FACILITATOR_SIGNER_SECRET = Keypair.random().secret();

      const { db, baseUrl } = await startTestServer({ disableTestnet: false });
      const victimOwnerKp = Keypair.random();

      db.upsertUserSmartAccount({
        smartAccountId: SMART_ACCOUNT_VICTIM,
        ownerPublicKey: victimOwnerKp.publicKey(),
        ruleAttached: true,
        authType: "freighter",
      });

      const baseSendPayload = {
        actionType: "SEND",
        network: "testnet",
        destinationAddress: VALID_G_DEST_CLEAN,
        sourceAsset: {
          code: "XLM",
          issuer: null,
          sacContractId: STELLAR_TESTNET.XLM_SAC_CONTRACT_ID,
          network: "testnet",
        },
        amountDecimal: "1.0",
        mode: "simulated",
      };

      // 1. Omitting smartAccountId while passing Victim's C... in sourceAddress -> 401
      const bypassRes = await fetch(`${baseUrl}/api/transactions/scan`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...baseSendPayload,
          sourceAddress: SMART_ACCOUNT_VICTIM,
        }),
      });
      assert.equal(bypassRes.status, 401);

      // 2. Conflicting smartAccountId !== sourceAddress (both C...) -> 400
      const conflictRes = await fetch(`${baseUrl}/api/transactions/scan`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...baseSendPayload,
          sourceAddress: SMART_ACCOUNT_VICTIM,
          smartAccountId: SMART_ACCOUNT_OTHER,
        }),
      });
      assert.equal(conflictRes.status, 400);
      const conflictBody = (await conflictRes.json()) as { error: string };
      assert.match(conflictBody.error, /Conflicting smartAccountId/i);

      // 3. Unregistered C... account rejected (403) when testnet is configured
      const unregRes = await fetch(`${baseUrl}/api/transactions/scan`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...baseSendPayload,
          sourceAddress: SMART_ACCOUNT_UNREGISTERED,
          smartAccountId: SMART_ACCOUNT_UNREGISTERED,
        }),
      });
      assert.equal(unregRes.status, 403);
      const unregBody = (await unregRes.json()) as { error: string };
      assert.match(unregBody.error, /Unregistered Smart Account/i);
    } finally {
      if (prevSa === undefined) delete process.env.SMART_ACCOUNT_ID;
      else process.env.SMART_ACCOUNT_ID = prevSa;
      if (prevAgent === undefined) delete process.env.AGENT_SIGNER_SECRET;
      else process.env.AGENT_SIGNER_SECRET = prevAgent;
      if (prevFac === undefined) delete process.env.FACILITATOR_SIGNER_SECRET;
      else process.env.FACILITATOR_SIGNER_SECRET = prevFac;
    }
  });

  it("T02 (P0-02): Known ticker USDC with fake issuer and sacContractId=null derives fake issuer SAC (NEVER Circle canonical SAC); mismatched (code, issuer, sacContractId) rejected", async () => {
    const { baseUrl } = await startTestServer();
    const fakeIssuer = Keypair.random().publicKey();
    const expectedFakeSac = new Asset("USDC", fakeIssuer).contractId(
      STELLAR_TESTNET.NETWORK_PASSPHRASE,
    );
    assert.notEqual(expectedFakeSac, STELLAR_TESTNET.USDC_SAC_CONTRACT_ID);

    // 1. Known ticker USDC + fake issuer + sacContractId: null -> derives fake issuer's SAC
    const quoteRes = await fetch(`${baseUrl}/api/transactions/quote`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        actionType: "SEND",
        network: "testnet",
        sourceAsset: {
          code: "USDC",
          issuer: fakeIssuer,
          sacContractId: null,
          network: "testnet",
        },
        amountDecimal: "1.0",
      }),
    });
    assert.equal(quoteRes.status, 200);
    const quoteBody = (await quoteRes.json()) as {
      sourceAsset: { code: string; issuer: string; sacContractId: string };
    };
    assert.equal(quoteBody.sourceAsset.code, "USDC");
    assert.equal(quoteBody.sourceAsset.issuer, fakeIssuer);
    assert.equal(quoteBody.sourceAsset.sacContractId, expectedFakeSac);
    assert.notEqual(
      quoteBody.sourceAsset.sacContractId,
      STELLAR_TESTNET.USDC_SAC_CONTRACT_ID,
    );

    // 2. Mismatched (code: USDC, issuer: fakeIssuer, sacContractId: Circle canonical SAC) -> rejected 400
    const mismatchRes = await fetch(`${baseUrl}/api/transactions/quote`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        actionType: "SEND",
        network: "testnet",
        sourceAsset: {
          code: "USDC",
          issuer: fakeIssuer,
          sacContractId: STELLAR_TESTNET.USDC_SAC_CONTRACT_ID,
          network: "testnet",
        },
        amountDecimal: "1.0",
      }),
    });
    assert.equal(mismatchRes.status, 400);
    const mismatchBody = (await mismatchRes.json()) as { error: string };
    assert.match(mismatchBody.error, /SAC contract ID does not match/i);
  });

  it("T03 (P0-03): Unrelated signed Freighter TX submitted without valid deployOpId (and failing on-chain owner check) rejected with 403, zero registration, zero sessionToken", async () => {
    const { db, baseUrl } = await startTestServer();
    const attackerKp = Keypair.random();
    const targetSmartAccountId = makeContractId("victim-unregistered-sa-t03");

    // Build an unrelated valid signed Stellar transaction from attackerKp
    const sourceAccount = new Account(attackerKp.publicKey(), "100");
    const unrelatedTx = new TransactionBuilder(sourceAccount, {
      fee: BASE_FEE,
      networkPassphrase: STELLAR_TESTNET.NETWORK_PASSPHRASE,
    })
      .addOperation(Operation.manageData({ name: "unrelated", value: "noop" }))
      .setTimeout(60)
      .build();
    unrelatedTx.sign(attackerKp);

    const submitRes = await fetch(
      `${baseUrl}/api/stellar/user-account/submit`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          signedXdr: unrelatedTx.toXDR(),
          smartAccountId: targetSmartAccountId,
          ownerPublicKey: attackerKp.publicKey(),
          ruleAttached: true,
        }),
      },
    );

    assert.equal(submitRes.status, 403);
    const body = (await submitRes.json()) as Record<string, unknown>;
    assert.equal("sessionToken" in body, false);
    assert.equal(db.getUserSmartAccount(targetSmartAccountId), null);
  });

  it("T04 (P0-04): SEND payoutFn timeout preserves SUBMITTED_UNKNOWN and daily spend; SWAP Leg 2 Horizon UNAVAILABLE/NOT_FOUND never triggers automated refund", async () => {
    // Part A: SEND payoutFn timeout
    const dbSend = new EvidenceBudgetDB(":memory:");
    dbsToClose.push(dbSend);
    const saSend = makeContractId("t04-send-sa");
    const testnetConfigSend = makeMockTestnetConfig(saSend);

    dbSend.upsertPolicyConfig(
      {
        dailyCapStroops: "100000000", // 10 XLM
        perTxCapStroops: "50000000",
        humanApprovalThresholdStroops: "50000000",
      },
      undefined,
      saSend,
    );

    const sendRes = await scanAndProcessTransaction(
      {
        actionType: "SEND",
        network: "testnet",
        sourceAddress: saSend,
        destinationAddress: VALID_G_DEST_CLEAN,
        sourceAsset: {
          code: "XLM",
          issuer: null,
          sacContractId: STELLAR_TESTNET.XLM_SAC_CONTRACT_ID,
          network: "testnet",
        },
        amountDecimal: "3.0",
        smartAccountId: saSend,
        mode: "testnet",
      },
      {
        db: dbSend,
        testnetConfig: testnetConfigSend,
        mode: "testnet",
        fetchIntelFn: async (addr) => makeCleanIntel(addr),
        getSpendingLimitStateFn: async () => ({
          smartAccountId: saSend,
          contextRuleId: 1,
          spendingLimitStroops: "100000000",
          cachedTotalSpentStroops: "0",
          remainingLimitStroops: "100000000",
          periodLedgers: 17280,
          spendingHistory: [],
        }),
        getTokenBalanceFn: async () => 500_000_000n,
        executeVerifiedPayoutFn: async () => {
          throw new Error("Soroban RPC request timed out after 30000ms");
        },
      },
    );

    assert.equal(sendRes.intent.state, "TX_SUBMITTED");
    assert.ok(sendRes.receipt);
    assert.equal(sendRes.receipt.status, "SUBMITTED");
    assert.equal(sendRes.receipt.settlementStage, "SUBMITTED_UNKNOWN");
    assert.notEqual(
      sendRes.receipt.settlementStage,
      "FAILED_BEFORE_FUNDS_MOVED",
    );

    const sinceIso = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const reservedDaily = dbSend.getDailyExecutedStroops(sinceIso, saSend, {
      mode: "testnet",
      assetSacContractId: STELLAR_TESTNET.XLM_SAC_CONTRACT_ID,
      assetCode: "XLM",
    });
    assert.equal(reservedDaily, "30000000");

    // Part B: SWAP Leg 2 Horizon UNAVAILABLE and NOT_FOUND -> NEVER auto-refund
    for (const reconStatus of ["UNAVAILABLE", "NOT_FOUND"] as const) {
      const dbSwap = new EvidenceBudgetDB(":memory:");
      dbsToClose.push(dbSwap);
      const saSwap = makeContractId(`t04-swap-${reconStatus}`);
      const testnetConfigSwap = makeMockTestnetConfig(saSwap);

      dbSwap.upsertPolicyConfig(
        {
          dailyCapStroops: "100000000",
          perTxCapStroops: "50000000",
          humanApprovalThresholdStroops: "50000000",
        },
        undefined,
        saSwap,
      );

      let refundOrDeliverCalls = 0;
      const swapRes = await scanAndProcessTransaction(
        {
          actionType: "SWAP",
          network: "testnet",
          sourceAddress: saSwap,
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
          amountDecimal: "2.0",
          smartAccountId: saSwap,
          mode: "testnet",
        },
        {
          db: dbSwap,
          testnetConfig: testnetConfigSwap,
          mode: "testnet",
          fetchIntelFn: async (addr, _net, code) => makeCleanIntel(addr, code),
          getSpendingLimitStateFn: async () => ({
            smartAccountId: saSwap,
            contextRuleId: 1,
            spendingLimitStroops: "100000000",
            cachedTotalSpentStroops: "0",
            remainingLimitStroops: "100000000",
            periodLedgers: 17280,
            spendingHistory: [],
          }),
          getTokenBalanceFn: async () => 500_000_000n,
          getSwapQuoteFn: async () => ({
            network: "testnet",
            source: "horizon_sdex",
            horizonUrl: STELLAR_TESTNET.HORIZON_URL,
            sellAsset: { code: "XLM", canonical: "XLM", assetType: "native" },
            buyAsset: {
              code: "USDC",
              issuer: STELLAR_TESTNET.USDC_ISSUER_PUBLIC_KEY,
              canonical: `USDC:${STELLAR_TESTNET.USDC_ISSUER_PUBLIC_KEY}`,
              assetType: "credit_alphanum4",
            },
            sellAmountStroops: 20_000_000n,
            expectedBuyStroops: 6_000_000n,
            minBuyStroops: 5_940_000n,
            maxSlippageBps: 100,
            priceImpactBps: 10,
            routePath: ["XLM", "USDC"],
            rawPath: [],
            expiryUnix: Math.floor(Date.now() / 1000) + 120,
          }),
          executeVerifiedPayoutFn: async () => ({
            transactionHash: `leg1_fund_${reconStatus}`,
            ledgerSequence: 500100,
            amountStroops: "20000000",
            recipient: Keypair.fromSecret(
              testnetConfigSwap.facilitatorSecret,
            ).publicKey(),
          }),
          executeSdexSwapFn: async () => ({
            transactionHash: `leg2_swap_${reconStatus}`,
            ledgerSequence: 500101,
            destAmountStroops: "6000000",
            feeCharged: "100",
            trustlineCreated: false,
          }),
          reconcileHorizonTxFn: async (txHash) => ({
            txHash,
            status: reconStatus,
            confirmed: false,
            successful: false,
            ledgerSequence: null,
            feeCharged: null,
            sourceAccount: null,
            operationCount: 0,
            pathPayments: [],
            mismatchReason: `Simulated Horizon ${reconStatus}`,
          }),
          deliverAssetToSmartAccountFn: async () => {
            refundOrDeliverCalls++;
            return { transactionHash: "unexpected_refund", ledgerSequence: 500102 };
          },
        },
      );

      assert.equal(
        refundOrDeliverCalls,
        0,
        `Automated refund must NEVER run on Horizon ${reconStatus}`,
      );
      assert.equal(swapRes.intent.state, "TX_SUBMITTED");
      assert.ok(swapRes.receipt);
      assert.equal(swapRes.receipt.settlementStage, "SUBMITTED_UNKNOWN");
      assert.equal(swapRes.receipt.refundTxHash, null);
      assert.equal(swapRes.receipt.fundingTxHash, `leg1_fund_${reconStatus}`);
      assert.equal(swapRes.receipt.swapTxHash, `leg2_swap_${reconStatus}`);
    }
  });

  it("T05 (P0-05): SWAP with missing destination SAC marks RECOVERY_REQUIRED (never DELIVERY_CONFIRMED); valid 3-leg SWAP captures all 3 hashes; reconcileUnresolvedExecutions is idempotent", async () => {
    const db = new EvidenceBudgetDB(":memory:");
    dbsToClose.push(db);
    const sa = makeContractId("t05-swap-sa");
    const testnetConfig = makeMockTestnetConfig(sa);

    db.upsertPolicyConfig(
      {
        dailyCapStroops: "200000000",
        perTxCapStroops: "100000000",
        humanApprovalThresholdStroops: "100000000",
      },
      undefined,
      sa,
    );

    const mockQuote = {
      network: "testnet" as const,
      source: "horizon_sdex" as const,
      horizonUrl: STELLAR_TESTNET.HORIZON_URL,
      sellAsset: {
        code: "XLM",
        canonical: "XLM",
        assetType: "native" as const,
      },
      buyAsset: {
        code: "USDC",
        issuer: STELLAR_TESTNET.USDC_ISSUER_PUBLIC_KEY,
        canonical: `USDC:${STELLAR_TESTNET.USDC_ISSUER_PUBLIC_KEY}`,
        assetType: "credit_alphanum4" as const,
      },
      sellAmountStroops: 10_000_000n,
      expectedBuyStroops: 3_000_000n,
      minBuyStroops: 2_970_000n,
      maxSlippageBps: 100,
      priceImpactBps: 10,
      routePath: ["XLM", "USDC"],
      rawPath: [],
      expiryUnix: Math.floor(Date.now() / 1000) + 120,
    };

    // 1. Valid 3-leg SWAP captures fundingTxHash, swapTxHash, and deliveryTxHash
    const validSwapRes = await scanAndProcessTransaction(
      {
        actionType: "SWAP",
        network: "testnet",
        sourceAddress: sa,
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
        amountDecimal: "1.0",
        smartAccountId: sa,
        mode: "testnet",
      },
      {
        db,
        testnetConfig,
        mode: "testnet",
        fetchIntelFn: async (addr, _net, code) => makeCleanIntel(addr, code),
        getSpendingLimitStateFn: async () => ({
          smartAccountId: sa,
          contextRuleId: 1,
          spendingLimitStroops: "200000000",
          cachedTotalSpentStroops: "0",
          remainingLimitStroops: "200000000",
          periodLedgers: 17280,
          spendingHistory: [],
        }),
        getTokenBalanceFn: async () => 500_000_000n,
        getSwapQuoteFn: async () => mockQuote,
        executeVerifiedPayoutFn: async () => ({
          transactionHash: "hash_leg1_funding",
          ledgerSequence: 600001,
          amountStroops: "10000000",
          recipient: Keypair.fromSecret(
            testnetConfig.facilitatorSecret,
          ).publicKey(),
        }),
        executeSdexSwapFn: async () => ({
          transactionHash: "hash_leg2_swap",
          ledgerSequence: 600002,
          destAmountStroops: "3000000",
          feeCharged: "100",
          trustlineCreated: false,
        }),
        reconcileHorizonTxFn: async (txHash) => ({
          txHash,
          status: "CONFIRMED",
          confirmed: true,
          successful: true,
          ledgerSequence: 600002,
          feeCharged: "100",
          sourceAccount: Keypair.fromSecret(
            testnetConfig.facilitatorSecret,
          ).publicKey(),
          operationCount: 1,
          pathPayments: [],
        }),
        deliverAssetToSmartAccountFn: async () => ({
          transactionHash: "hash_leg3_delivery",
          ledgerSequence: 600003,
        }),
      },
    );

    assert.equal(validSwapRes.intent.state, "TX_CONFIRMED");
    assert.ok(validSwapRes.receipt);
    assert.equal(validSwapRes.receipt.status, "CONFIRMED");
    assert.equal(validSwapRes.receipt.settlementStage, "DELIVERY_CONFIRMED");
    assert.equal(validSwapRes.receipt.fundingTxHash, "hash_leg1_funding");
    assert.equal(validSwapRes.receipt.swapTxHash, "hash_leg2_swap");
    assert.equal(validSwapRes.receipt.deliveryTxHash, "hash_leg3_delivery");

    // 2. SWAP with missing destination SAC -> marks RECOVERY_REQUIRED (never DELIVERY_CONFIRMED)
    const dbMissingSac = new EvidenceBudgetDB(":memory:");
    dbsToClose.push(dbMissingSac);
    const saMissing = makeContractId("t05-missing-sac-sa");
    const testnetConfigMissing = makeMockTestnetConfig(saMissing);
    const policy = dbMissingSac.upsertPolicyConfig(
      {
        dailyCapStroops: "200000000",
        perTxCapStroops: "100000000",
        humanApprovalThresholdStroops: "5000000", // 0.5 XLM
      },
      undefined,
      saMissing,
    );

    // Persist a SWAP intent with destinationAsset.sacContractId = null and a matching PENDING approval
    const nowIso = new Date().toISOString();
    const expiryUnix = Math.floor(Date.now() / 1000) + 300;
    const expiresAt = new Date(expiryUnix * 1000).toISOString();
    const intentId = `intent_missing_sac_${randomUUID().slice(0, 6)}`;
    const quoteId = `qt_missing_sac_${randomUUID().slice(0, 6)}`;
    const idemKey = `idem_missing_sac_${randomUUID().slice(0, 6)}`;

    const missingSacIntent = dbMissingSac.createTxIntent({
      id: intentId,
      actionType: "SWAP",
      network: "testnet",
      sourceAddress: saMissing,
      destinationAddress: null,
      sourceAsset: {
        code: "XLM",
        issuer: null,
        sacContractId: STELLAR_TESTNET.XLM_SAC_CONTRACT_ID,
        network: "testnet",
      },
      destinationAsset: {
        code: "NO_SAC_TOK",
        issuer: null,
        sacContractId: null,
        network: "testnet",
      },
      amountStroops: "10000000",
      maxSlippageBps: 100,
      memo: null,
      state: "AWAITING_HUMAN_APPROVAL",
      mode: "testnet",
      idempotencyKey: idemKey,
      createdAt: nowIso,
      updatedAt: nowIso,
    });

    dbMissingSac.saveSwapQuote({
      id: quoteId,
      intentId: missingSacIntent.id,
      sourceAsset: missingSacIntent.sourceAsset,
      destinationAsset: missingSacIntent.destinationAsset!,
      sourceAmountStroops: "10000000",
      expectedDestAmountStroops: "3000000",
      minDestAmountStroops: "2970000",
      priceImpactBps: 10,
      slippageBps: 100,
      routeSummary: "XLM -> NO_SAC_TOK",
      venue: "horizon_strict_send",
      expiresAt,
      rawQuoteJson: { source: "horizon_sdex", rawPath: [] },
      createdAt: nowIso,
    });

    const policyHash = createHash("sha256")
      .update(
        JSON.stringify({
          blockClawbackAssets: policy.blockClawbackAssets,
          dailyCapStroops: policy.dailyCapStroops,
          humanApprovalThresholdStroops: policy.humanApprovalThresholdStroops,
          maxSlippageBps: policy.maxSlippageBps,
          perTxCapStroops: policy.perTxCapStroops,
          requireVerifiedTomlForUnknown: policy.requireVerifiedTomlForUnknown,
        }),
      )
      .digest("hex")
      .slice(0, 16);

    const digest = computeApprovalDigest({
      chainId: "stellar:testnet",
      smartAccountId: saMissing,
      intentId: missingSacIntent.id,
      quoteId,
      action: "SWAP",
      sellAssetCode: "XLM",
      buyAssetCode: "NO_SAC_TOK",
      amountStroops: "10000000",
      minBuyStroops: "2970000",
      approvalExpiryUnix: expiryUnix,
      sourceAssetIssuer: null,
      sourceAssetSacContractId: STELLAR_TESTNET.XLM_SAC_CONTRACT_ID,
      destinationAssetIssuer: null,
      destinationAssetSacContractId: null,
      maxSlippageBps: 100,
      memo: null,
      policyVersion: policyHash,
      nonce: idemKey,
    });

    const approval = dbMissingSac.createApprovalRequest({
      id: `apr_missing_sac_${randomUUID().slice(0, 6)}`,
      intentId: missingSacIntent.id,
      status: "PENDING",
      requestedReason: "Test missing destination SAC",
      reviewer: null,
      decisionNotes: null,
      approvalDigest: digest,
      expiresAt,
      resolvedAt: null,
      createdAt: nowIso,
    });

    const missingSacDecision = await decideTransactionApproval(
      approval.id,
      { decision: "APPROVE" },
      {
        db: dbMissingSac,
        testnetConfig: testnetConfigMissing,
        mode: "testnet",
        fetchIntelFn: async (addr, _net, code) => makeCleanIntel(addr, code),
        getSpendingLimitStateFn: async () => ({
          smartAccountId: saMissing,
          contextRuleId: 1,
          spendingLimitStroops: "200000000",
          cachedTotalSpentStroops: "0",
          remainingLimitStroops: "200000000",
          periodLedgers: 17280,
          spendingHistory: [],
        }),
        getTokenBalanceFn: async () => 500_000_000n,
        getSwapQuoteFn: async () => ({
          ...mockQuote,
          buyAsset: {
            code: "NO_SAC_TOK",
            canonical: "NO_SAC_TOK",
            assetType: "credit_alphanum12",
          },
        }),
        executeVerifiedPayoutFn: async () => ({
          transactionHash: "leg1_missing_sac",
          ledgerSequence: 600010,
          amountStroops: "10000000",
          recipient: Keypair.fromSecret(
            testnetConfigMissing.facilitatorSecret,
          ).publicKey(),
        }),
        executeSdexSwapFn: async () => ({
          transactionHash: "leg2_missing_sac",
          ledgerSequence: 600011,
          destAmountStroops: "3000000",
          feeCharged: "100",
          trustlineCreated: false,
        }),
        reconcileHorizonTxFn: async (txHash) => ({
          txHash,
          status: "CONFIRMED",
          confirmed: true,
          successful: true,
          ledgerSequence: 600011,
          feeCharged: "100",
          sourceAccount: Keypair.fromSecret(
            testnetConfigMissing.facilitatorSecret,
          ).publicKey(),
          operationCount: 1,
          pathPayments: [],
        }),
      },
    );

    assert.equal(missingSacDecision.ok, false);
    assert.ok(missingSacDecision.receipt);
    assert.equal(
      missingSacDecision.receipt.settlementStage,
      "RECOVERY_REQUIRED",
    );
    assert.notEqual(
      missingSacDecision.receipt.settlementStage,
      "DELIVERY_CONFIRMED",
    );
    assert.equal(missingSacDecision.receipt.fundingTxHash, "leg1_missing_sac");
    assert.equal(missingSacDecision.receipt.swapTxHash, "leg2_missing_sac");
    assert.equal(missingSacDecision.receipt.deliveryTxHash, null);

    // 3. reconcileUnresolvedExecutions runs idempotently
    const dbRecon = new EvidenceBudgetDB(":memory:");
    dbsToClose.push(dbRecon);
    const saRecon = makeContractId("t05-recon-sa");
    const testnetConfigRecon = makeMockTestnetConfig(saRecon);
    const reconIntent = dbRecon.createTxIntent({
      id: "intent_recon_01",
      actionType: "SEND",
      network: "testnet",
      sourceAddress: saRecon,
      destinationAddress: VALID_G_DEST_CLEAN,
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
      state: "TX_SUBMITTED",
      mode: "testnet",
      idempotencyKey: "idem_recon_01",
      createdAt: nowIso,
      updatedAt: nowIso,
    });
    dbRecon.saveExecutionReceipt({
      id: "exec_recon_01",
      intentId: reconIntent.id,
      status: "SUBMITTED",
      transactionHash: "hash_send_unknown",
      ledgerSequence: null,
      feeChargedStroops: null,
      executedAmountStroops: "15000000",
      errorMessage: "timed out",
      settlementStage: "SUBMITTED_UNKNOWN",
      fundingTxHash: "hash_send_unknown",
      createdAt: nowIso,
    });

    const firstPass = await reconcileUnresolvedExecutions({
      db: dbRecon,
      testnetConfig: testnetConfigRecon,
      reconcileTxFn: async (txHash) => ({
        txHash,
        status: "SUCCESS",
        confirmed: true,
        matchesExpected: true,
        ledgerSequence: 700001,
        transferVerified: true,
        observedTransfers: [],
      }),
    });
    assert.deepEqual(firstPass, {
      checked: 1,
      confirmed: 1,
      failed: 0,
      unresolved: 0,
    });
    assert.equal(dbRecon.getTxIntent(reconIntent.id)?.state, "TX_CONFIRMED");
    assert.equal(
      dbRecon.getExecutionReceiptByIntent(reconIntent.id)?.settlementStage,
      "DELIVERY_CONFIRMED",
    );

    // Second pass is a no-op (idempotent)
    const secondPass = await reconcileUnresolvedExecutions({
      db: dbRecon,
      testnetConfig: testnetConfigRecon,
      reconcileTxFn: async () => {
        throw new Error("Should not be called on already-confirmed receipt");
      },
    });
    assert.deepEqual(secondPass, {
      checked: 0,
      confirmed: 0,
      failed: 0,
      unresolved: 0,
    });
  });

  it("T06 (P1-01): Cross-account idempotencyKey reuse returns 409 IDEMPOTENCY_CONFLICT without leaking Victim bundle; same-account conflicting payload returns 409", async () => {
    const { db, baseUrl } = await startTestServer();
    const ownerAKp = Keypair.random();
    const ownerBKp = Keypair.random();

    db.upsertUserSmartAccount({
      smartAccountId: SMART_ACCOUNT_VICTIM,
      ownerPublicKey: ownerAKp.publicKey(),
      ruleAttached: true,
      authType: "freighter",
    });
    db.upsertUserSmartAccount({
      smartAccountId: SMART_ACCOUNT_OTHER,
      ownerPublicKey: ownerBKp.publicKey(),
      ruleAttached: true,
      authType: "freighter",
    });

    const tokenA = await authenticateFreighter(baseUrl, ownerAKp);
    const tokenB = await authenticateFreighter(baseUrl, ownerBKp);

    const sharedKey = `idem_shared_${randomUUID().slice(0, 8)}`;

    // 1. Victim (Account A) creates a transaction with sharedKey
    const firstRes = await fetch(`${baseUrl}/api/transactions/scan`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-account-session": tokenA,
      },
      body: JSON.stringify({
        actionType: "SEND",
        network: "testnet",
        sourceAddress: SMART_ACCOUNT_VICTIM,
        destinationAddress: VALID_G_DEST_CLEAN,
        sourceAsset: {
          code: "XLM",
          issuer: null,
          sacContractId: STELLAR_TESTNET.XLM_SAC_CONTRACT_ID,
          network: "testnet",
        },
        amountDecimal: "1.0",
        smartAccountId: SMART_ACCOUNT_VICTIM,
        idempotencyKey: sharedKey,
        mode: "simulated",
      }),
    });
    assert.equal(firstRes.status, 201);
    const firstBody = (await firstRes.json()) as { intent: { id: string } };
    assert.ok(firstBody.intent.id);

    // 2. Account B reuses the same idempotencyKey -> 409 IDEMPOTENCY_CONFLICT, never leaks Victim's bundle
    const crossRes = await fetch(`${baseUrl}/api/transactions/scan`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-account-session": tokenB,
      },
      body: JSON.stringify({
        actionType: "SEND",
        network: "testnet",
        sourceAddress: SMART_ACCOUNT_OTHER,
        destinationAddress: VALID_G_DEST_CLEAN,
        sourceAsset: {
          code: "XLM",
          issuer: null,
          sacContractId: STELLAR_TESTNET.XLM_SAC_CONTRACT_ID,
          network: "testnet",
        },
        amountDecimal: "1.0",
        smartAccountId: SMART_ACCOUNT_OTHER,
        idempotencyKey: sharedKey,
        mode: "simulated",
      }),
    });
    assert.equal(crossRes.status, 409);
    const crossText = await crossRes.text();
    const crossBody = JSON.parse(crossText) as { reasonCode: string };
    assert.equal(crossBody.reasonCode, "IDEMPOTENCY_CONFLICT");
    assert.equal(crossText.includes(firstBody.intent.id), false);
    assert.equal(crossText.includes(SMART_ACCOUNT_VICTIM), false);

    // 3. Account A reuses the same idempotencyKey with a conflicting payload (amountDecimal: "2.0") -> 409
    const sameConflictRes = await fetch(`${baseUrl}/api/transactions/scan`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-account-session": tokenA,
      },
      body: JSON.stringify({
        actionType: "SEND",
        network: "testnet",
        sourceAddress: SMART_ACCOUNT_VICTIM,
        destinationAddress: VALID_G_DEST_CLEAN,
        sourceAsset: {
          code: "XLM",
          issuer: null,
          sacContractId: STELLAR_TESTNET.XLM_SAC_CONTRACT_ID,
          network: "testnet",
        },
        amountDecimal: "2.0",
        smartAccountId: SMART_ACCOUNT_VICTIM,
        idempotencyKey: sharedKey,
        mode: "simulated",
      }),
    });
    assert.equal(sameConflictRes.status, 409);
    const sameConflictBody = (await sameConflictRes.json()) as {
      reasonCode: string;
    };
    assert.equal(sameConflictBody.reasonCode, "IDEMPOTENCY_CONFLICT");
  });

  it("T07 (P1-02): Interrupted human approval (APPROVED in DB with no tx_executions row) resumes cleanly on retry and produces a confirmed receipt", async () => {
    const db = new EvidenceBudgetDB(":memory:");
    dbsToClose.push(db);
    const sa = makeContractId("t07-resume-sa");

    db.upsertPolicyConfig(
      {
        dailyCapStroops: "500000000",
        perTxCapStroops: "200000000",
        humanApprovalThresholdStroops: "5000000", // 0.5 XLM
      },
      undefined,
      sa,
    );

    const scanRes = await scanAndProcessTransaction(
      {
        actionType: "SEND",
        network: "testnet",
        sourceAddress: sa,
        destinationAddress: VALID_G_DEST_CLEAN,
        sourceAsset: {
          code: "XLM",
          issuer: null,
          sacContractId: STELLAR_TESTNET.XLM_SAC_CONTRACT_ID,
          network: "testnet",
        },
        amountDecimal: "1.0",
        smartAccountId: sa,
        mode: "simulated",
      },
      {
        db,
        testnetConfig: null,
        mode: "simulated",
        fetchIntelFn: async (addr) => makeCleanIntel(addr),
      },
    );

    assert.equal(scanRes.intent.state, "AWAITING_HUMAN_APPROVAL");
    assert.ok(scanRes.approval?.id);

    // Simulate crash right after atomic DB approval transition (no tx_executions row created yet)
    const preResolved = db.resolveApprovalAtomic({
      approvalId: scanRes.approval.id,
      decision: "APPROVED",
      reviewer: "human-operator",
      decisionNotes: "Approved before simulated crash",
    });
    assert.equal(preResolved.ok, true);
    assert.equal(db.getExecutionReceiptByIntent(scanRes.intent.id), null);

    // Retry decideTransactionApproval -> resumes cleanly and executes to TX_CONFIRMED
    const resumed = await decideTransactionApproval(
      scanRes.approval.id,
      { decision: "APPROVE" },
      {
        db,
        testnetConfig: null,
        mode: "simulated",
        fetchIntelFn: async (addr) => makeCleanIntel(addr),
      },
    );

    assert.equal(resumed.ok, true);
    if (resumed.ok) {
      assert.equal(resumed.idempotent, false);
      assert.equal(resumed.intent.state, "TX_CONFIRMED");
      assert.ok(resumed.receipt);
      assert.equal(resumed.receipt.status, "CONFIRMED");
    }

    // Subsequent retry is idempotent and returns the same confirmed receipt
    const retryAfterConfirm = await decideTransactionApproval(
      scanRes.approval.id,
      { decision: "APPROVE" },
      {
        db,
        testnetConfig: null,
        mode: "simulated",
        fetchIntelFn: async (addr) => makeCleanIntel(addr),
      },
    );
    assert.equal(retryAfterConfirm.ok, true);
    if (retryAfterConfirm.ok) {
      assert.equal(retryAfterConfirm.idempotent, true);
      assert.equal(retryAfterConfirm.receipt?.status, "CONFIRMED");
    }
  });

  it("T08 (P1-03): Tightening policy (perTxCapStroops) after approval creation blocks execution during fresh pre-sign verification", async () => {
    const db = new EvidenceBudgetDB(":memory:");
    dbsToClose.push(db);
    const sa = makeContractId("t08-policy-tighten-sa");

    db.upsertPolicyConfig(
      {
        dailyCapStroops: "500000000",
        perTxCapStroops: "200000000", // 20 XLM
        humanApprovalThresholdStroops: "5000000", // 0.5 XLM
      },
      undefined,
      sa,
    );

    const scanRes = await scanAndProcessTransaction(
      {
        actionType: "SEND",
        network: "testnet",
        sourceAddress: sa,
        destinationAddress: VALID_G_DEST_CLEAN,
        sourceAsset: {
          code: "XLM",
          issuer: null,
          sacContractId: STELLAR_TESTNET.XLM_SAC_CONTRACT_ID,
          network: "testnet",
        },
        amountDecimal: "1.0", // 10_000_000 stroops
        smartAccountId: sa,
        mode: "simulated",
      },
      {
        db,
        testnetConfig: null,
        mode: "simulated",
        fetchIntelFn: async (addr) => makeCleanIntel(addr),
      },
    );

    assert.equal(scanRes.intent.state, "AWAITING_HUMAN_APPROVAL");
    assert.ok(scanRes.approval?.id);

    // Operator tightens perTxCapStroops below the pending intent amount (changes policyVersion config hash)
    db.upsertPolicyConfig(
      {
        perTxCapStroops: "5000000", // 0.5 XLM
      },
      undefined,
      sa,
    );

    const decideRes = await decideTransactionApproval(
      scanRes.approval.id,
      { decision: "APPROVE" },
      {
        db,
        testnetConfig: null,
        mode: "simulated",
        fetchIntelFn: async (addr) => makeCleanIntel(addr),
      },
    );

    assert.equal(decideRes.ok, false);
    if (!decideRes.ok) {
      assert.equal(decideRes.reasonCode, "DIGEST_MISMATCH");
      assert.equal(decideRes.intent?.state, "TX_FAILED");
      assert.equal(decideRes.receipt?.status, "FAILED");
    }
  });

  it("T09 (P1-05): WebAuthn assertion with wrong rpIdHash OR missing UV flag (0x01) rejected with 401 on POST /api/auth/passkey/verify", async () => {
    const { db, baseUrl } = await startTestServer();
    const passkey = generateP256Keypair();
    const credentialId = Buffer.from("passkey-cred-t09").toString("base64url");

    db.upsertUserSmartAccount({
      smartAccountId: SMART_ACCOUNT_VICTIM,
      authType: "passkey",
      credentialId,
      passkeyPublicKeyHex: passkey.publicKeyHex,
      ruleAttached: true,
    });

    // Case 1: Wrong rpIdHash (signed for evil.example while origin is https://previa.app)
    const ch1Res = await fetch(`${baseUrl}/api/auth/challenge`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "passkey", subject: credentialId }),
    });
    assert.equal(ch1Res.status, 200);
    const ch1 = (await ch1Res.json()) as { nonce: string };

    const wrongRpAssertion = buildWebAuthnAssertion({
      nonce: ch1.nonce,
      privateKey: passkey.privateKey,
      signCount: 1,
      origin: "https://previa.app",
      rpId: "evil.example.com",
      flags: 0x05,
    });

    const verifyWrongRp = await fetch(`${baseUrl}/api/auth/passkey/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        credentialId,
        nonce: ch1.nonce,
        ...wrongRpAssertion,
      }),
    });
    assert.equal(verifyWrongRp.status, 401);
    const wrongRpBody = (await verifyWrongRp.json()) as { error: string };
    assert.match(wrongRpBody.error, /rpIdHash/i);

    // Case 2: Missing UV flag (flags = 0x01, UP only without UV 0x04)
    const ch2Res = await fetch(`${baseUrl}/api/auth/challenge`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "passkey", subject: credentialId }),
    });
    assert.equal(ch2Res.status, 200);
    const ch2 = (await ch2Res.json()) as { nonce: string };

    const missingUvAssertion = buildWebAuthnAssertion({
      nonce: ch2.nonce,
      privateKey: passkey.privateKey,
      signCount: 2,
      origin: "https://previa.app",
      flags: 0x01,
    });

    const verifyMissingUv = await fetch(`${baseUrl}/api/auth/passkey/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        credentialId,
        nonce: ch2.nonce,
        ...missingUvAssertion,
      }),
    });
    assert.equal(verifyMissingUv.status, 401);
    const missingUvBody = (await verifyMissingUv.json()) as { error: string };
    assert.match(missingUvBody.error, /UV/i);
  });

  it("T10 (P1-07 & P1-12): Simulated CONFIRMED spend does NOT count toward testnet cap; XLM spend does NOT count toward USDC cap; dry-run autoExecute=false does NOT persist PENDING approval", async () => {
    const db = new EvidenceBudgetDB(":memory:");
    dbsToClose.push(db);
    const sa = makeContractId("t10-isolation-sa");
    const testnetConfig = makeMockTestnetConfig(sa);

    db.upsertPolicyConfig(
      {
        dailyCapStroops: "1000000000", // 100 units
        perTxCapStroops: "950000000",
        humanApprovalThresholdStroops: "950000000",
      },
      undefined,
      sa,
    );

    // 1. Execute a simulated 90 XLM SEND
    const simXlm = await scanAndProcessTransaction(
      {
        actionType: "SEND",
        network: "testnet",
        sourceAddress: sa,
        destinationAddress: VALID_G_DEST_CLEAN,
        sourceAsset: {
          code: "XLM",
          issuer: null,
          sacContractId: STELLAR_TESTNET.XLM_SAC_CONTRACT_ID,
          network: "testnet",
        },
        amountDecimal: "90.0",
        smartAccountId: sa,
        mode: "simulated",
      },
      {
        db,
        testnetConfig: null,
        mode: "simulated",
        fetchIntelFn: async (addr) => makeCleanIntel(addr),
      },
    );
    assert.equal(simXlm.intent.state, "TX_CONFIRMED");

    const sinceIso = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    assert.equal(
      db.getDailyExecutedStroops(sinceIso, sa, {
        mode: "simulated",
        assetSacContractId: STELLAR_TESTNET.XLM_SAC_CONTRACT_ID,
        assetCode: "XLM",
      }),
      "900000000",
    );
    // Testnet cap must NOT include simulated spend
    assert.equal(
      db.getDailyExecutedStroops(sinceIso, sa, {
        mode: "testnet",
        assetSacContractId: STELLAR_TESTNET.XLM_SAC_CONTRACT_ID,
        assetCode: "XLM",
      }),
      "0",
    );
    // USDC cap must NOT include XLM spend
    assert.equal(
      db.getDailyExecutedStroops(sinceIso, sa, {
        mode: "simulated",
        assetSacContractId: STELLAR_TESTNET.USDC_SAC_CONTRACT_ID,
        assetCode: "USDC",
      }),
      "0",
    );

    // 2. Testnet 20 XLM SEND succeeds (not blocked by 90 XLM simulated spend)
    const testnetXlm = await scanAndProcessTransaction(
      {
        actionType: "SEND",
        network: "testnet",
        sourceAddress: sa,
        destinationAddress: VALID_G_DEST_CLEAN,
        sourceAsset: {
          code: "XLM",
          issuer: null,
          sacContractId: STELLAR_TESTNET.XLM_SAC_CONTRACT_ID,
          network: "testnet",
        },
        amountDecimal: "20.0",
        smartAccountId: sa,
        mode: "testnet",
      },
      {
        db,
        testnetConfig,
        mode: "testnet",
        fetchIntelFn: async (addr) => makeCleanIntel(addr),
        getSpendingLimitStateFn: async () => ({
          smartAccountId: sa,
          contextRuleId: 1,
          spendingLimitStroops: "1000000000",
          cachedTotalSpentStroops: "0",
          remainingLimitStroops: "1000000000",
          periodLedgers: 17280,
          spendingHistory: [],
        }),
        getTokenBalanceFn: async () => 500_000_000n,
        executeVerifiedPayoutFn: async () => ({
          transactionHash: "hash_t10_testnet_xlm",
          ledgerSequence: 710001,
          amountStroops: "200000000",
          recipient: VALID_G_DEST_CLEAN,
        }),
        reconcileTxFn: async (txHash) => ({
          txHash,
          status: "SUCCESS",
          confirmed: true,
          matchesExpected: true,
          ledgerSequence: 710001,
          transferVerified: true,
          observedTransfers: [],
        }),
      },
    );
    assert.equal(testnetXlm.intent.state, "TX_CONFIRMED");

    // 3. Simulated 20 USDC SEND succeeds (not blocked by 90 XLM simulated spend)
    const simUsdc = await scanAndProcessTransaction(
      {
        actionType: "SEND",
        network: "testnet",
        sourceAddress: sa,
        destinationAddress: VALID_G_DEST_CLEAN,
        sourceAsset: {
          code: "USDC",
          issuer: STELLAR_TESTNET.USDC_ISSUER_PUBLIC_KEY,
          sacContractId: STELLAR_TESTNET.USDC_SAC_CONTRACT_ID,
          network: "testnet",
        },
        amountDecimal: "20.0",
        smartAccountId: sa,
        mode: "simulated",
      },
      {
        db,
        testnetConfig: null,
        mode: "simulated",
        fetchIntelFn: async (addr, _net, code) => makeCleanIntel(addr, code),
      },
    );
    assert.equal(simUsdc.intent.state, "TX_CONFIRMED");

    // 4. Dry-run autoExecute=false escalation does NOT persist an executable PENDING row in tx_approvals
    db.upsertPolicyConfig(
      { humanApprovalThresholdStroops: "5000000" }, // 0.5 XLM
      undefined,
      sa,
    );
    const dryRunRes = await scanAndProcessTransaction(
      {
        actionType: "SEND",
        network: "testnet",
        sourceAddress: sa,
        destinationAddress: VALID_G_DEST_CLEAN,
        sourceAsset: {
          code: "XLM",
          issuer: null,
          sacContractId: STELLAR_TESTNET.XLM_SAC_CONTRACT_ID,
          network: "testnet",
        },
        amountDecimal: "1.0",
        smartAccountId: sa,
        autoExecute: false,
        mode: "simulated",
      },
      {
        db,
        testnetConfig: null,
        mode: "simulated",
        fetchIntelFn: async (addr) => makeCleanIntel(addr),
      },
    );
    assert.equal(dryRunRes.intent.state, "AWAITING_HUMAN_APPROVAL");
    assert.ok(dryRunRes.approval?.id.startsWith("dryrun_"));
    assert.equal(db.getApprovalByIntent(dryRunRes.intent.id), null);
  });

  it("T11 (P1-09): Unauthenticated GET /api/policy?smartAccountId=<personal> returns 401; authorized session returns 200", async () => {
    const { db, baseUrl } = await startTestServer();
    const ownerKp = Keypair.random();

    db.upsertUserSmartAccount({
      smartAccountId: SMART_ACCOUNT_VICTIM,
      ownerPublicKey: ownerKp.publicKey(),
      ruleAttached: true,
      authType: "freighter",
    });

    const unauthRes = await fetch(
      `${baseUrl}/api/policy?smartAccountId=${encodeURIComponent(SMART_ACCOUNT_VICTIM)}`,
    );
    assert.equal(unauthRes.status, 401);

    const token = await authenticateFreighter(baseUrl, ownerKp);
    const authRes = await fetch(
      `${baseUrl}/api/policy?smartAccountId=${encodeURIComponent(SMART_ACCOUNT_VICTIM)}`,
      {
        headers: { "x-account-session": token },
      },
    );
    assert.equal(authRes.status, 200);
    const body = (await authRes.json()) as {
      policy: { dailyCapStroops: string };
    };
    assert.ok(body.policy?.dailyCapStroops);
  });

  it("T12 (P1-10 & P1-11): Multi-target screening catches clawback/blocklisted sourceAsset.issuer on SEND; network=mainnet with mode=testnet rejected cleanly", async () => {
    const db = new EvidenceBudgetDB(":memory:");
    dbsToClose.push(db);
    const sa = makeContractId("t12-screening-sa");

    const clawbackIssuer = Keypair.random().publicKey();
    const clawbackSac = new Asset("CLAW", clawbackIssuer).contractId(
      STELLAR_TESTNET.NETWORK_PASSPHRASE,
    );

    // 1a. Multi-target screening catches clawback-enabled sourceAsset.issuer on SEND
    const clawbackRes = await scanAndProcessTransaction(
      {
        actionType: "SEND",
        network: "testnet",
        sourceAddress: sa,
        destinationAddress: VALID_G_DEST_CLEAN,
        sourceAsset: {
          code: "CLAW",
          issuer: clawbackIssuer,
          sacContractId: clawbackSac,
          network: "testnet",
        },
        amountDecimal: "1.0",
        smartAccountId: sa,
        mode: "simulated",
      },
      {
        db,
        testnetConfig: null,
        mode: "simulated",
        fetchIntelFn: async (addr, _net, code) => {
          if (addr === clawbackIssuer) {
            return {
              ...makeCleanIntel(addr, code),
              flags: {
                authRequired: false,
                authRevocable: false,
                authClawbackEnabled: true,
                authImmutable: false,
              },
              riskFlags: ["AUTH_CLAWBACK_ENABLED"],
            };
          }
          return makeCleanIntel(addr, code);
        },
      },
    );
    assert.equal(clawbackRes.verdict?.decision, "REJECT");
    assert.equal(clawbackRes.intent.state, "REJECTED");
    assert.ok(
      clawbackRes.risk?.flags.some((f) => /CLAWBACK/i.test(f.code)),
      "Expected clawback flag propagated from sourceAsset.issuer",
    );

    // 1b. Multi-target screening catches blocklisted sourceAsset.issuer on SEND
    const blocklistedIssuer = Keypair.random().publicKey();
    const blocklistedSac = new Asset("BADT", blocklistedIssuer).contractId(
      STELLAR_TESTNET.NETWORK_PASSPHRASE,
    );
    db.upsertAddressRegistryEntry(
      {
        address: blocklistedIssuer,
        label: "Malicious Issuer",
        status: "BLOCKLIST",
        lastSessionId: null,
        lastOutcome: "REJECT",
        notes: "Known scam issuer",
        updatedAt: new Date().toISOString(),
      },
      sa,
    );

    const blocklistedRes = await scanAndProcessTransaction(
      {
        actionType: "SEND",
        network: "testnet",
        sourceAddress: sa,
        destinationAddress: VALID_G_DEST_CLEAN,
        sourceAsset: {
          code: "BADT",
          issuer: blocklistedIssuer,
          sacContractId: blocklistedSac,
          network: "testnet",
        },
        amountDecimal: "1.0",
        smartAccountId: sa,
        mode: "simulated",
      },
      {
        db,
        testnetConfig: null,
        mode: "simulated",
        fetchIntelFn: async (addr, _net, code) => makeCleanIntel(addr, code),
      },
    );
    assert.equal(blocklistedRes.verdict?.decision, "REJECT");
    assert.equal(blocklistedRes.intent.state, "REJECTED");

    // 2. network: "mainnet" with mode: "testnet" is rejected cleanly
    await assert.rejects(
      () =>
        scanAndProcessTransaction(
          {
            actionType: "SEND",
            network: "mainnet",
            sourceAddress: sa,
            destinationAddress: VALID_G_DEST_CLEAN,
            sourceAsset: {
              code: "XLM",
              issuer: null,
              sacContractId: null,
              network: "mainnet",
            },
            amountDecimal: "1.0",
            smartAccountId: sa,
            mode: "testnet",
          },
          {
            db,
            testnetConfig: makeMockTestnetConfig(sa),
            mode: "testnet",
            fetchIntelFn: async (addr) => makeCleanIntel(addr),
          },
        ),
      /Mainnet financial execution is disabled/i,
    );
  });
});
