import { describe, it, after, before } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  createHash,
  createSign,
  generateKeyPairSync,
  randomUUID,
} from "node:crypto";
import { Keypair } from "@stellar/stellar-sdk";
import { STELLAR_TESTNET } from "@evidencebudget/shared";
import { EvidenceBudgetDB } from "../src/db.js";
import { createApp } from "../src/app.js";
import { computeApprovalDigest } from "../src/policy.js";
import {
  decideTransactionApproval,
  scanAndProcessTransaction,
  type TestnetRuntimeConfig,
} from "../src/orchestrator.js";
import {
  isPrivateOrReservedIp,
  parseSep1Toml,
} from "../src/stellarIntel.js";

const VALID_G_DEST_CLEAN =
  "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const SMART_ACCOUNT_A = STELLAR_TESTNET.USDC_SAC_CONTRACT_ID;
const SMART_ACCOUNT_B = STELLAR_TESTNET.XLM_SAC_CONTRACT_ID;

function generateP256Keypair() {
  const { publicKey, privateKey } = generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
  });
  const spkiDer = publicKey.export({ format: "der", type: "spki" });
  // Uncompressed secp256r1 point is the last 65 bytes of SPKI DER (starts with 0x04)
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
}) {
  const clientDataJSON = JSON.stringify({
    type: "webauthn.get",
    challenge: params.nonce,
    origin: params.origin ?? "https://previa.app",
    crossOrigin: false,
  });
  const clientDataBuf = Buffer.from(clientDataJSON, "utf8");

  // 32-byte rpIdHash + 1-byte flags (0x05 = UP | UV) + 4-byte BE signCount
  const rpIdHash = createHash("sha256").update("previa.app").digest();
  const flagsBuf = Buffer.from([0x05]);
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

describe("Audit Remediation Comprehensive Regression Suite", () => {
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
                  source_amount: "0.5000000",
                  destination_asset_type: "credit_alphanum4",
                  destination_asset_code: "USDC",
                  destination_asset_issuer:
                    STELLAR_TESTNET.USDC_ISSUER_PUBLIC_KEY,
                  destination_amount: "0.1500000",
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

      return new Response("", { status: 404 });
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

  async function startTestServer() {
    const db = new EvidenceBudgetDB(":memory:");
    dbsToClose.push(db);
    const { app, setServerBaseUrl } = createApp({ db, disableTestnet: true });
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

  it("R01. Public address impersonation rejected: user-accounts returns no sessionToken and wrong Ed25519 signature is rejected", async () => {
    const { db, baseUrl } = await startTestServer();
    const ownerKp = Keypair.random();
    const attackerKp = Keypair.random();

    db.upsertUserSmartAccount({
      smartAccountId: SMART_ACCOUNT_A,
      ownerPublicKey: ownerKp.publicKey(),
      ruleAttached: true,
      authType: "freighter",
    });

    const listRes = await fetch(
      `${baseUrl}/api/stellar/user-accounts?owner=${encodeURIComponent(ownerKp.publicKey())}`,
    );
    assert.equal(listRes.status, 200);
    const listBody = (await listRes.json()) as Record<string, unknown>;
    assert.equal("sessionToken" in listBody, false);

    // Attacker requests a challenge for victim's public key and signs with attacker's key
    const chRes = await fetch(`${baseUrl}/api/auth/challenge`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        kind: "freighter",
        subject: ownerKp.publicKey(),
      }),
    });
    assert.equal(chRes.status, 200);
    const ch = (await chRes.json()) as { nonce: string; message: string };

    const forgedSig = attackerKp
      .sign(Buffer.from(ch.message, "utf8"))
      .toString("base64");
    const verifyRes = await fetch(`${baseUrl}/api/auth/freighter/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ownerPublicKey: ownerKp.publicKey(),
        nonce: ch.nonce,
        signatureBase64: forgedSig,
      }),
    });
    assert.equal(verifyRes.status, 401);
    const verifyBody = (await verifyRes.json()) as { error: string };
    assert.match(verifyBody.error, /Invalid Freighter Ed25519 signature/i);
  });

  it("R02. Bare credentialId auth rejected: passkey lookup returns no sessionToken and forged P-256 signature is rejected", async () => {
    const { db, baseUrl } = await startTestServer();
    const realPasskey = generateP256Keypair();
    const attackerPasskey = generateP256Keypair();
    const credentialId = Buffer.from("passkey-cred-r02").toString("base64url");

    db.upsertUserSmartAccount({
      smartAccountId: SMART_ACCOUNT_A,
      authType: "passkey",
      credentialId,
      passkeyPublicKeyHex: realPasskey.publicKeyHex,
      ruleAttached: true,
    });

    const lookupRes = await fetch(
      `${baseUrl}/api/stellar/passkey/lookup?credentialId=${encodeURIComponent(credentialId)}`,
    );
    assert.equal(lookupRes.status, 200);
    const lookupBody = (await lookupRes.json()) as Record<string, unknown>;
    assert.equal("sessionToken" in lookupBody, false);
    assert.equal(lookupBody.found, true);
    assert.equal(lookupBody.requiresWebAuthnVerify, true);

    // Request challenge and submit forged P-256 signature
    const chRes = await fetch(`${baseUrl}/api/auth/challenge`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "passkey", subject: credentialId }),
    });
    assert.equal(chRes.status, 200);
    const ch = (await chRes.json()) as { nonce: string };

    const forgedAssertion = buildWebAuthnAssertion({
      nonce: ch.nonce,
      privateKey: attackerPasskey.privateKey,
      signCount: 1,
    });

    const verifyRes = await fetch(`${baseUrl}/api/auth/passkey/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        credentialId,
        nonce: ch.nonce,
        ...forgedAssertion,
      }),
    });
    assert.equal(verifyRes.status, 401);
  });

  it("R03. Valid WebAuthn P-256 challenge-response succeeds, updates authenticatorCounter, and rejects replayed and expired challenges", async () => {
    const { db, baseUrl } = await startTestServer();
    const passkey = generateP256Keypair();
    const credentialId = Buffer.from("passkey-cred-r03").toString("base64url");

    db.upsertUserSmartAccount({
      smartAccountId: SMART_ACCOUNT_A,
      authType: "passkey",
      credentialId,
      passkeyPublicKeyHex: passkey.publicKeyHex,
      ruleAttached: true,
    });

    // 1. Valid WebAuthn challenge-response
    const chRes = await fetch(`${baseUrl}/api/auth/challenge`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "passkey", subject: credentialId }),
    });
    assert.equal(chRes.status, 200);
    const ch = (await chRes.json()) as { nonce: string };

    const assertion = buildWebAuthnAssertion({
      nonce: ch.nonce,
      privateKey: passkey.privateKey,
      signCount: 5,
    });

    const verifyRes = await fetch(`${baseUrl}/api/auth/passkey/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        credentialId,
        nonce: ch.nonce,
        ...assertion,
      }),
    });
    assert.equal(verifyRes.status, 200);
    const verifyBody = (await verifyRes.json()) as {
      verified: boolean;
      sessionToken: string;
      account: { authenticatorCounter: number; smartAccountId: string };
    };
    assert.equal(verifyBody.verified, true);
    assert.ok(verifyBody.sessionToken);
    assert.equal(verifyBody.account.authenticatorCounter, 5);
    assert.equal(
      db.getUserSmartAccount(SMART_ACCOUNT_A)?.authenticatorCounter,
      5,
    );

    // 2. Replayed challenge must be rejected (consumeAuthChallenge single-use)
    const replayRes = await fetch(`${baseUrl}/api/auth/passkey/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        credentialId,
        nonce: ch.nonce,
        ...assertion,
      }),
    });
    assert.equal(replayRes.status, 401);
    const replayBody = (await replayRes.json()) as { reasonCode: string };
    assert.equal(replayBody.reasonCode, "ALREADY_USED");

    // 3. Expired challenge must be rejected
    const expiredNonce = Buffer.from("expired-nonce-r03").toString("base64url");
    db.createAuthChallenge({
      nonce: expiredNonce,
      kind: "passkey",
      subject: credentialId,
      payload: {},
      expiresAtUnix: Math.floor(Date.now() / 1000) - 60,
    });
    const expiredAssertion = buildWebAuthnAssertion({
      nonce: expiredNonce,
      privateKey: passkey.privateKey,
      signCount: 6,
    });
    const expiredRes = await fetch(`${baseUrl}/api/auth/passkey/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        credentialId,
        nonce: expiredNonce,
        ...expiredAssertion,
      }),
    });
    assert.equal(expiredRes.status, 401);
    const expiredBody = (await expiredRes.json()) as { reasonCode: string };
    assert.equal(expiredBody.reasonCode, "EXPIRED");
  });

  it("R04. Forged or tampered x-account-session token rejected with 401", async () => {
    const { db, baseUrl } = await startTestServer();
    const ownerKp = Keypair.random();
    db.upsertUserSmartAccount({
      smartAccountId: SMART_ACCOUNT_A,
      ownerPublicKey: ownerKp.publicKey(),
      ruleAttached: true,
      authType: "freighter",
    });

    const validToken = await authenticateFreighter(baseUrl, ownerKp);
    const parts = validToken.split(".");
    assert.equal(parts.length, 3);

    const tamperedSig = `${parts[0]}.${parts[1]}.${parts[2].slice(0, -4)}AAAA`;
    const tamperedAccount = `${SMART_ACCOUNT_B}.${parts[1]}.${parts[2]}`;
    const forgedToken = `${SMART_ACCOUNT_A}.${Date.now() + 60_000}.fakesig`;

    for (const badToken of [tamperedSig, tamperedAccount, forgedToken, "junk"]) {
      const res = await fetch(
        `${baseUrl}/api/activity?smartAccountId=${encodeURIComponent(SMART_ACCOUNT_A)}`,
        {
          headers: { "x-account-session": badToken },
        },
      );
      assert.equal(res.status, 401);
    }
  });

  it("R05. Missing SESSION_HMAC_SECRET or OPERATOR_API_KEY in NODE_ENV=production fails closed at createApp boot", () => {
    const prevNodeEnv = process.env.NODE_ENV;
    const prevSessionSecret = process.env.SESSION_HMAC_SECRET;
    const prevOperatorKey = process.env.OPERATOR_API_KEY;

    const db = new EvidenceBudgetDB(":memory:");
    dbsToClose.push(db);

    try {
      process.env.NODE_ENV = "production";
      delete process.env.SESSION_HMAC_SECRET;
      delete process.env.OPERATOR_API_KEY;

      assert.throws(
        () => createApp({ db, disableTestnet: true }),
        /SESSION_HMAC_SECRET/,
      );

      process.env.SESSION_HMAC_SECRET = "test-prod-hmac-secret-32-chars-min";
      delete process.env.OPERATOR_API_KEY;

      assert.throws(
        () => createApp({ db, disableTestnet: true }),
        /OPERATOR_API_KEY/,
      );

      process.env.OPERATOR_API_KEY = "test-prod-operator-key";
      const handle = createApp({ db, disableTestnet: true });
      assert.ok(handle.app);
    } finally {
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv;
      if (prevSessionSecret === undefined)
        delete process.env.SESSION_HMAC_SECRET;
      else process.env.SESSION_HMAC_SECRET = prevSessionSecret;
      if (prevOperatorKey === undefined) delete process.env.OPERATOR_API_KEY;
      else process.env.OPERATOR_API_KEY = prevOperatorKey;
    }
  });

  it("R06. Unauthorized POST /api/approvals/:id/decide for personal Smart Account rejected (401), authorized session succeeds", async () => {
    const { db, baseUrl } = await startTestServer();
    const ownerAKp = Keypair.random();
    const ownerBKp = Keypair.random();

    db.upsertUserSmartAccount({
      smartAccountId: SMART_ACCOUNT_A,
      ownerPublicKey: ownerAKp.publicKey(),
      ruleAttached: true,
      authType: "freighter",
    });
    db.upsertUserSmartAccount({
      smartAccountId: SMART_ACCOUNT_B,
      ownerPublicKey: ownerBKp.publicKey(),
      ruleAttached: true,
      authType: "freighter",
    });

    const tokenA = await authenticateFreighter(baseUrl, ownerAKp);
    const tokenB = await authenticateFreighter(baseUrl, ownerBKp);

    // Lower human approval threshold so a 1 XLM transfer requires human approval
    db.upsertPolicyConfig(
      {
        dailyCapStroops: "500000000",
        perTxCapStroops: "200000000",
        humanApprovalThresholdStroops: "5000000", // 0.5 XLM
      },
      undefined,
      SMART_ACCOUNT_A,
    );

    const scanRes = await fetch(`${baseUrl}/api/transactions/scan`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-account-session": tokenA,
      },
      body: JSON.stringify({
        actionType: "SEND",
        network: "testnet",
        sourceAddress: SMART_ACCOUNT_A,
        destinationAddress: VALID_G_DEST_CLEAN,
        sourceAsset: {
          code: "XLM",
          issuer: null,
          sacContractId: STELLAR_TESTNET.XLM_SAC_CONTRACT_ID,
          network: "testnet",
        },
        amountDecimal: "1.0",
        smartAccountId: SMART_ACCOUNT_A,
        mode: "simulated",
      }),
    });
    assert.equal(scanRes.status, 201);
    const scanBody = (await scanRes.json()) as {
      approval: { id: string } | null;
      intent: { state: string };
    };
    assert.equal(scanBody.intent.state, "AWAITING_HUMAN_APPROVAL");
    assert.ok(scanBody.approval?.id);

    // Unauthenticated decide -> 401
    const unauthRes = await fetch(
      `${baseUrl}/api/approvals/${scanBody.approval.id}/decide`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ decision: "APPROVE" }),
      },
    );
    assert.equal(unauthRes.status, 401);

    // Cross-account session decide -> 401
    const crossRes = await fetch(
      `${baseUrl}/api/approvals/${scanBody.approval.id}/decide`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-account-session": tokenB,
        },
        body: JSON.stringify({ decision: "APPROVE" }),
      },
    );
    assert.equal(crossRes.status, 401);

    // Authorized owner session decide -> 200
    const okRes = await fetch(
      `${baseUrl}/api/approvals/${scanBody.approval.id}/decide`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-account-session": tokenA,
        },
        body: JSON.stringify({ decision: "APPROVE", notes: "Owner approved" }),
      },
    );
    assert.equal(okRes.status, 200);
    const okBody = (await okRes.json()) as {
      ok: boolean;
      approval: { status: string };
      intent: { state: string };
    };
    assert.equal(okBody.ok, true);
    assert.equal(okBody.approval.status, "APPROVED");
    assert.equal(okBody.intent.state, "TX_CONFIRMED");
  });

  it("R07. Unauthorized POST /api/policy rejected (401) and cross-account GET /api/activity & /api/approvals never leak personal records", async () => {
    const { db, baseUrl } = await startTestServer();
    const ownerKp = Keypair.random();

    db.upsertUserSmartAccount({
      smartAccountId: SMART_ACCOUNT_A,
      ownerPublicKey: ownerKp.publicKey(),
      ruleAttached: true,
      authType: "freighter",
    });

    const tokenA = await authenticateFreighter(baseUrl, ownerKp);

    // Unauthorized POST /api/policy for personal Smart Account -> 401
    const unauthPolicyRes = await fetch(`${baseUrl}/api/policy`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        smartAccountId: SMART_ACCOUNT_A,
        perTxCapStroops: "50000000",
      }),
    });
    assert.equal(unauthPolicyRes.status, 401);

    // Authorized POST /api/policy succeeds
    const authPolicyRes = await fetch(`${baseUrl}/api/policy`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-account-session": tokenA,
      },
      body: JSON.stringify({
        smartAccountId: SMART_ACCOUNT_A,
        humanApprovalThresholdStroops: "1000000", // 0.1 XLM
      }),
    });
    assert.equal(authPolicyRes.status, 200);

    // Create a personal intent + approval
    const scanRes = await fetch(`${baseUrl}/api/transactions/scan`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-account-session": tokenA,
      },
      body: JSON.stringify({
        actionType: "SEND",
        network: "testnet",
        sourceAddress: SMART_ACCOUNT_A,
        destinationAddress: VALID_G_DEST_CLEAN,
        sourceAsset: {
          code: "XLM",
          issuer: null,
          sacContractId: STELLAR_TESTNET.XLM_SAC_CONTRACT_ID,
          network: "testnet",
        },
        amountDecimal: "0.5",
        smartAccountId: SMART_ACCOUNT_A,
        mode: "simulated",
      }),
    });
    assert.equal(scanRes.status, 201);
    const scanBody = (await scanRes.json()) as {
      intent: { id: string };
      approval: { id: string } | null;
    };
    assert.ok(scanBody.approval?.id);

    // Unauthenticated / Demo GET /api/activity must NOT leak personal Smart Account intents
    const demoActivityRes = await fetch(`${baseUrl}/api/activity`);
    assert.equal(demoActivityRes.status, 200);
    const demoActivity = (await demoActivityRes.json()) as {
      intents: Array<{ intent: { id: string; sourceAddress: string } }>;
    };
    assert.equal(
      demoActivity.intents.some(
        (b) => b.intent.sourceAddress === SMART_ACCOUNT_A,
      ),
      false,
    );

    // Unauthenticated / Demo GET /api/approvals must NOT leak personal Smart Account approvals
    const demoApprovalsRes = await fetch(`${baseUrl}/api/approvals`);
    assert.equal(demoApprovalsRes.status, 200);
    const demoApprovals = (await demoApprovalsRes.json()) as {
      approvals: Array<{ approval: { id: string } }>;
    };
    assert.equal(
      demoApprovals.approvals.some(
        (a) => a.approval.id === scanBody.approval!.id,
      ),
      false,
    );

    // Direct query for personal Smart Account without session -> 401
    const directUnauthActivity = await fetch(
      `${baseUrl}/api/activity?smartAccountId=${encodeURIComponent(SMART_ACCOUNT_A)}`,
    );
    assert.equal(directUnauthActivity.status, 401);

    const directUnauthApprovals = await fetch(
      `${baseUrl}/api/approvals?smartAccountId=${encodeURIComponent(SMART_ACCOUNT_A)}`,
    );
    assert.equal(directUnauthApprovals.status, 401);

    // Direct query WITH valid session -> 200 and includes the personal record
    const directAuthActivity = await fetch(
      `${baseUrl}/api/activity?smartAccountId=${encodeURIComponent(SMART_ACCOUNT_A)}`,
      { headers: { "x-account-session": tokenA } },
    );
    assert.equal(directAuthActivity.status, 200);
    const authActivityBody = (await directAuthActivity.json()) as {
      intents: Array<{ intent: { id: string } }>;
    };
    assert.equal(
      authActivityBody.intents.some((b) => b.intent.id === scanBody.intent.id),
      true,
    );
  });

  it("R08. Canonical computeApprovalDigest v2 invalidates approval if asset issuer, SAC ID, maxSlippageBps, or memo changes (SEC-08)", () => {
    const base = {
      chainId: "stellar:testnet",
      smartAccountId: SMART_ACCOUNT_A,
      intentId: "tx_test_digest",
      quoteId: "qt_test_digest",
      action: "SWAP" as const,
      sellAssetCode: "XLM",
      buyAssetCode: "USDC",
      recipientAddress: VALID_G_DEST_CLEAN,
      amountStroops: "10000000",
      minBuyStroops: "2900000",
      approvalExpiryUnix: 1800000000,
      sourceAssetIssuer: null,
      sourceAssetSacContractId: STELLAR_TESTNET.XLM_SAC_CONTRACT_ID,
      destinationAssetIssuer: STELLAR_TESTNET.USDC_ISSUER_PUBLIC_KEY,
      destinationAssetSacContractId: STELLAR_TESTNET.USDC_SAC_CONTRACT_ID,
      maxSlippageBps: 100,
      memo: "invoice-42",
      policyVersion: "v2",
      nonce: "idem_abc",
    };

    const baseline = computeApprovalDigest(base);
    assert.equal(baseline.length, 64);

    assert.notEqual(
      computeApprovalDigest({
        ...base,
        sourceAssetIssuer: Keypair.random().publicKey(),
      }),
      baseline,
    );
    assert.notEqual(
      computeApprovalDigest({
        ...base,
        sourceAssetSacContractId: SMART_ACCOUNT_A,
      }),
      baseline,
    );
    assert.notEqual(
      computeApprovalDigest({
        ...base,
        destinationAssetIssuer: Keypair.random().publicKey(),
      }),
      baseline,
    );
    assert.notEqual(
      computeApprovalDigest({
        ...base,
        destinationAssetSacContractId: SMART_ACCOUNT_B,
      }),
      baseline,
    );
    assert.notEqual(
      computeApprovalDigest({ ...base, maxSlippageBps: 250 }),
      baseline,
    );
    assert.notEqual(
      computeApprovalDigest({ ...base, memo: "invoice-99" }),
      baseline,
    );

    // Canonical JSON prevents delimiter-collision attacks
    const d1 = computeApprovalDigest({ ...base, memo: "a|b", nonce: "c" });
    const d2 = computeApprovalDigest({ ...base, memo: "a", nonce: "b|c" });
    assert.notEqual(d1, d2);
  });

  it("R09. Pre-execution blocklist re-check blocks an already-created approval if recipient is later blocklisted (SEC-08)", async () => {
    const db = new EvidenceBudgetDB(":memory:");
    dbsToClose.push(db);

    db.upsertPolicyConfig(
      {
        dailyCapStroops: "500000000",
        perTxCapStroops: "200000000",
        humanApprovalThresholdStroops: "1000000", // 0.1 XLM
      },
      undefined,
      SMART_ACCOUNT_A,
    );

    const scanRes = await scanAndProcessTransaction(
      {
        actionType: "SEND",
        network: "testnet",
        sourceAddress: SMART_ACCOUNT_A,
        destinationAddress: VALID_G_DEST_CLEAN,
        sourceAsset: {
          code: "XLM",
          issuer: null,
          sacContractId: STELLAR_TESTNET.XLM_SAC_CONTRACT_ID,
          network: "testnet",
        },
        amountDecimal: "0.5",
        smartAccountId: SMART_ACCOUNT_A,
        mode: "simulated",
      },
      { db, testnetConfig: null },
    );
    assert.equal(scanRes.intent.state, "AWAITING_HUMAN_APPROVAL");
    assert.ok(scanRes.approval?.id);

    // Recipient is blocklisted AFTER the approval was created
    db.upsertAddressRegistryEntry(
      {
        address: VALID_G_DEST_CLEAN,
        label: "flagged-recipient",
        status: "BLOCKLIST",
        lastSessionId: null,
        lastOutcome: "REJECT",
        notes: "Blocklisted before execution",
        updatedAt: new Date().toISOString(),
      },
      SMART_ACCOUNT_A,
    );

    const decideRes = await decideTransactionApproval(
      scanRes.approval.id,
      { decision: "APPROVE", reviewer: "human-reviewer" },
      { db, testnetConfig: null },
    );

    assert.equal(decideRes.ok, false);
    if (!decideRes.ok) {
      assert.equal(decideRes.reasonCode, "BLOCKLISTED_TARGET");
      assert.equal(decideRes.intent?.state, "TX_CANCELLED");
      assert.equal(decideRes.receipt?.status, "CANCELLED");
    }
  });

  it("R10. Hard-blocked REJECT verdict cannot be overridden via decideTransactionApproval", async () => {
    const db = new EvidenceBudgetDB(":memory:");
    dbsToClose.push(db);
    const nowIso = new Date().toISOString();
    const intentId = `tx_reject_${randomUUID().slice(0, 8)}`;

    db.createTxIntent({
      id: intentId,
      actionType: "SEND",
      network: "testnet",
      sourceAddress: SMART_ACCOUNT_A,
      destinationAddress: VALID_G_DEST_CLEAN,
      sourceAsset: {
        code: "XLM",
        issuer: null,
        sacContractId: STELLAR_TESTNET.XLM_SAC_CONTRACT_ID,
        network: "testnet",
      },
      destinationAsset: null,
      amountStroops: "10000000",
      maxSlippageBps: null,
      memo: null,
      state: "AWAITING_HUMAN_APPROVAL",
      mode: "simulated",
      idempotencyKey: `idem_${intentId}`,
      createdAt: nowIso,
      updatedAt: nowIso,
    });

    db.savePolicyVerdict({
      id: `pol_${randomUUID().slice(0, 8)}`,
      intentId,
      decision: "REJECT",
      checks: [],
      reason: "[EXCEEDS_PER_TX_CAP] Hard rejected by policy.",
      policySnapshot: db.getPolicyConfig(SMART_ACCOUNT_A),
      createdAt: nowIso,
    });

    const approvalId = `appr_${randomUUID().slice(0, 8)}`;
    db.createApprovalRequest({
      id: approvalId,
      intentId,
      status: "PENDING",
      requestedReason: "Injected override attempt",
      reviewer: null,
      decisionNotes: null,
      approvalDigest: "dummy",
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      resolvedAt: null,
      createdAt: nowIso,
    });

    const res = await decideTransactionApproval(
      approvalId,
      { decision: "APPROVE", reviewer: "attacker" },
      { db, testnetConfig: null },
    );

    assert.equal(res.ok, false);
    if (!res.ok) {
      assert.equal(res.reasonCode, "HARD_REJECT_VERDICT");
      assert.equal(res.intent?.state, "TX_CANCELLED");
      assert.equal(res.receipt?.status, "CANCELLED");
    }
  });

  it("R11. Account-scoped address_registry prevents User A's blocklist from poisoning Demo or User B (DB-08)", () => {
    const db = new EvidenceBudgetDB(":memory:");
    dbsToClose.push(db);
    const nowIso = new Date().toISOString();

    db.upsertAddressRegistryEntry(
      {
        address: VALID_G_DEST_CLEAN,
        label: "user-a-blocked",
        status: "BLOCKLIST",
        lastSessionId: null,
        lastOutcome: "REJECT",
        notes: "Blocked only by User A",
        updatedAt: nowIso,
      },
      SMART_ACCOUNT_A,
    );

    const entryA = db.getAddressRegistryEntry(
      VALID_G_DEST_CLEAN,
      SMART_ACCOUNT_A,
    );
    assert.ok(entryA);
    assert.equal(entryA.status, "BLOCKLIST");

    const entryB = db.getAddressRegistryEntry(
      VALID_G_DEST_CLEAN,
      SMART_ACCOUNT_B,
    );
    assert.equal(entryB, null);

    const entryDemo = db.getAddressRegistryEntry(VALID_G_DEST_CLEAN);
    assert.equal(entryDemo, null);
  });

  it("R12. updateTxIntentState rejects illegal state regressions (TX_CONFIRMED -> APPROVED, REJECTED -> EXECUTION_PENDING) (SEC-15)", () => {
    const db = new EvidenceBudgetDB(":memory:");
    dbsToClose.push(db);
    const nowIso = new Date().toISOString();

    const makeIntent = (id: string, state: "TX_CONFIRMED" | "REJECTED") =>
      db.createTxIntent({
        id,
        actionType: "SEND",
        network: "testnet",
        sourceAddress: SMART_ACCOUNT_A,
        destinationAddress: VALID_G_DEST_CLEAN,
        sourceAsset: {
          code: "XLM",
          issuer: null,
          sacContractId: STELLAR_TESTNET.XLM_SAC_CONTRACT_ID,
          network: "testnet",
        },
        destinationAsset: null,
        amountStroops: "1000000",
        maxSlippageBps: null,
        memo: null,
        state,
        mode: "simulated",
        idempotencyKey: `idem_${id}`,
        createdAt: nowIso,
        updatedAt: nowIso,
      });

    makeIntent("tx_confirmed_1", "TX_CONFIRMED");
    assert.throws(
      () => db.updateTxIntentState("tx_confirmed_1", "APPROVED"),
      /Illegal TransactionIntent state transition/,
    );

    makeIntent("tx_rejected_1", "REJECTED");
    assert.throws(
      () => db.updateTxIntentState("tx_rejected_1", "EXECUTION_PENDING"),
      /Illegal TransactionIntent state transition/,
    );
  });

  it("R13. releaseFailedExecution refuses to release daily spend once settlementStage is FUNDING_CONFIRMED or RECOVERY_REQUIRED (DB-10 / SEC-04)", () => {
    const db = new EvidenceBudgetDB(":memory:");
    dbsToClose.push(db);
    const nowIso = new Date().toISOString();
    const sinceIso = new Date(Date.now() - 86_400_000).toISOString();

    const seedIntent = (id: string) =>
      db.createTxIntent({
        id,
        actionType: "SWAP",
        network: "testnet",
        sourceAddress: SMART_ACCOUNT_A,
        destinationAddress: null,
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
        amountStroops: "10000000",
        maxSlippageBps: 100,
        memo: null,
        state: "EXECUTION_PENDING",
        mode: "testnet",
        idempotencyKey: `idem_${id}`,
        createdAt: nowIso,
        updatedAt: nowIso,
      });

    // Case 1: FUNDING_CONFIRMED -> must NOT release
    seedIntent("tx_fund_confirmed");
    const r1 = db.reserveDailySpendAtomic({
      intentId: "tx_fund_confirmed",
      amountStroops: "10000000",
      dailyCapStroops: "100000000",
      sinceIso,
      smartAccountId: SMART_ACCOUNT_A,
    });
    assert.equal(r1.ok, true);
    if (!r1.ok) throw new Error("unreachable");
    db.updateExecutionSettlementStage(r1.executionId, "FUNDING_CONFIRMED");
    assert.equal(db.releaseFailedExecution(r1.executionId, "later fail"), false);
    assert.equal(
      db.getDailyExecutedStroops(sinceIso, SMART_ACCOUNT_A),
      "10000000",
    );

    // Case 2: RECOVERY_REQUIRED -> must NOT release
    seedIntent("tx_recovery_req");
    const r2 = db.reserveDailySpendAtomic({
      intentId: "tx_recovery_req",
      amountStroops: "20000000",
      dailyCapStroops: "100000000",
      sinceIso,
      smartAccountId: SMART_ACCOUNT_A,
    });
    assert.equal(r2.ok, true);
    if (!r2.ok) throw new Error("unreachable");
    db.updateExecutionSettlementStage(r2.executionId, "RECOVERY_REQUIRED");
    assert.equal(
      db.releaseFailedExecution(r2.executionId, "refund failed"),
      false,
    );
    assert.equal(
      db.getDailyExecutedStroops(sinceIso, SMART_ACCOUNT_A),
      "30000000",
    );

    // Case 3: FAILED_BEFORE_FUNDS_MOVED -> safe to release
    seedIntent("tx_pre_fund_fail");
    const r3 = db.reserveDailySpendAtomic({
      intentId: "tx_pre_fund_fail",
      amountStroops: "5000000",
      dailyCapStroops: "100000000",
      sinceIso,
      smartAccountId: SMART_ACCOUNT_A,
    });
    assert.equal(r3.ok, true);
    if (!r3.ok) throw new Error("unreachable");
    db.updateExecutionSettlementStage(
      r3.executionId,
      "FAILED_BEFORE_FUNDS_MOVED",
    );
    assert.equal(db.releaseFailedExecution(r3.executionId, "rpc err"), true);
    assert.equal(
      db.getDailyExecutedStroops(sinceIso, SMART_ACCOUNT_A),
      "30000000",
    );
  });

  it("R14. Durable 3-leg swap saga: Leg 1 ok + Leg 2 fail + refund ok -> REFUND_CONFIRMED; refund fail -> RECOVERY_REQUIRED preserving daily spend", async () => {
    const agentKp = Keypair.random();
    const facilitatorKp = Keypair.random();
    const testnetConfig: TestnetRuntimeConfig = {
      smartAccountId: SMART_ACCOUNT_A,
      agentSecret: agentKp.secret(),
      facilitatorSecret: facilitatorKp.secret(),
      contextRuleId: 1,
      rpcUrl: STELLAR_TESTNET.RPC_URL,
      network: "stellar:testnet",
      assetContractId: STELLAR_TESTNET.XLM_SAC_CONTRACT_ID,
      assetSymbol: "XLM",
      payeeAddress: VALID_G_DEST_CLEAN,
    };

    const mockSpendingLimit = async () => ({
      smartAccountId: SMART_ACCOUNT_A,
      policyAddress: SMART_ACCOUNT_B,
      contextRuleId: 1,
      spendingLimitStroops: "500000000",
      periodLedgers: 17280,
      cachedTotalSpentStroops: "0",
      spentInCurrentPeriodStroops: "0",
      remainingStroops: "500000000",
      currentLedger: 500000,
    });

    const mockBalance = async () => ({
      assetContractId: STELLAR_TESTNET.XLM_SAC_CONTRACT_ID,
      holderAddress: SMART_ACCOUNT_A,
      balanceStroops: "1000000000",
      balanceDecimal: "100.0000000",
    });

    // Subcase 14a: Leg 1 succeeds, Leg 2 fails, automated refund succeeds -> REFUND_CONFIRMED
    const dbA = new EvidenceBudgetDB(":memory:");
    dbsToClose.push(dbA);
    dbA.upsertPolicyConfig(
      {
        dailyCapStroops: "500000000",
        perTxCapStroops: "200000000",
        humanApprovalThresholdStroops: "200000000",
        requireVerifiedTomlForUnknown: false,
      },
      undefined,
      SMART_ACCOUNT_A,
    );

    const resRefundOk = await scanAndProcessTransaction(
      {
        actionType: "SWAP",
        network: "testnet",
        sourceAddress: SMART_ACCOUNT_A,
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
        maxSlippageBps: 200,
        smartAccountId: SMART_ACCOUNT_A,
        autoExecute: true,
        mode: "testnet",
      },
      {
        db: dbA,
        testnetConfig,
        mode: "testnet",
        getSpendingLimitStateFn: mockSpendingLimit,
        getTokenBalanceFn: mockBalance,
        executeVerifiedPayoutFn: async () => ({
          transactionHash: "leg1_funding_hash_ok",
          ledgerSequence: 500100,
          status: "SUCCESS",
        }),
        executeSdexSwapFn: async () => {
          throw new Error("SDEX path payment slippage exceeded");
        },
        deliverAssetToSmartAccountFn: async () => ({
          transactionHash: "refund_hash_confirmed_1",
          ledgerSequence: 500101,
        }),
      },
    );

    assert.equal(resRefundOk.intent.state, "TX_FAILED");
    assert.ok(resRefundOk.receipt);
    assert.equal(resRefundOk.receipt.settlementStage, "REFUND_CONFIRMED");
    assert.equal(resRefundOk.receipt.refundTxHash, "refund_hash_confirmed_1");

    // Subcase 14b: Leg 1 succeeds, Leg 2 fails, automated refund fails -> RECOVERY_REQUIRED + daily spend preserved
    const dbB = new EvidenceBudgetDB(":memory:");
    dbsToClose.push(dbB);
    dbB.upsertPolicyConfig(
      {
        dailyCapStroops: "500000000",
        perTxCapStroops: "200000000",
        humanApprovalThresholdStroops: "200000000",
        requireVerifiedTomlForUnknown: false,
      },
      undefined,
      SMART_ACCOUNT_A,
    );

    const sinceIso = new Date(Date.now() - 86_400_000).toISOString();
    const resRefundFail = await scanAndProcessTransaction(
      {
        actionType: "SWAP",
        network: "testnet",
        sourceAddress: SMART_ACCOUNT_A,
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
        maxSlippageBps: 200,
        smartAccountId: SMART_ACCOUNT_A,
        autoExecute: true,
        mode: "testnet",
      },
      {
        db: dbB,
        testnetConfig,
        mode: "testnet",
        getSpendingLimitStateFn: mockSpendingLimit,
        getTokenBalanceFn: mockBalance,
        executeVerifiedPayoutFn: async () => ({
          transactionHash: "leg1_funding_hash_stuck",
          ledgerSequence: 500200,
          status: "SUCCESS",
        }),
        executeSdexSwapFn: async () => {
          throw new Error("SDEX liquidity exhausted");
        },
        deliverAssetToSmartAccountFn: async () => {
          throw new Error("Soroban RPC timeout during refund");
        },
      },
    );

    assert.equal(resRefundFail.intent.state, "TX_FAILED");
    assert.ok(resRefundFail.receipt);
    assert.equal(resRefundFail.receipt.settlementStage, "RECOVERY_REQUIRED");
    assert.equal(resRefundFail.receipt.status, "SUBMITTED");
    assert.equal(
      dbB.getDailyExecutedStroops(sinceIso, SMART_ACCOUNT_A),
      "5000000",
    );
  });

  it("R15. assertAllowedRpcUrl rejects SSRF rpcUrl (metadata & localhost) with HTTP 400 (SEC-07)", async () => {
    const { baseUrl } = await startTestServer();
    const ownerPub = Keypair.random().publicKey();

    for (const ssrfUrl of [
      "http://169.254.169.254/latest/meta-data/",
      "http://127.0.0.1:8080",
    ]) {
      const res = await fetch(
        `${baseUrl}/api/stellar/user-account/prepare-deploy`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ownerPublicKey: ownerPub,
            rpcUrl: ssrfUrl,
          }),
        },
      );
      assert.equal(res.status, 400);
      const body = (await res.json()) as { error: string };
      assert.match(body.error, /Disallowed rpcUrl origin/i);
    }
  });

  it("R16. parseSep1Toml rejects address in # comment and verifies exact ACCOUNTS / [[CURRENCIES]] issuer (ST-10)", () => {
    const targetAddr = Keypair.random().publicKey();

    const commentOnlyToml = `
      [DOCUMENTATION]
      ORG_NAME = "Fake Org"
      # ACCOUNTS = ["${targetAddr}"]
      # issuer = "${targetAddr}"
    `;
    assert.equal(parseSep1Toml(commentOnlyToml, targetAddr).verified, false);

    const accountsToml = `
      ACCOUNTS = [
        "${targetAddr}"
      ]

      [DOCUMENTATION]
      ORG_NAME = "Verified Accounts Org"
    `;
    const accRes = parseSep1Toml(accountsToml, targetAddr);
    assert.equal(accRes.verified, true);
    assert.equal(accRes.orgName, "Verified Accounts Org");

    const currenciesToml = `
      [DOCUMENTATION]
      ORG_NAME = "Verified Currency Issuer"

      [[CURRENCIES]]
      code = "USDC"
      issuer = "${targetAddr}"
    `;
    const curRes = parseSep1Toml(currenciesToml, targetAddr);
    assert.equal(curRes.verified, true);
    assert.equal(curRes.orgName, "Verified Currency Issuer");
  });

  it("R17. isPrivateOrReservedIp rejects loopback, link-local, RFC1918, and IPv6-mapped private IPs (SEC-07)", () => {
    for (const ip of [
      "127.0.0.1",
      "169.254.169.254",
      "10.0.0.1",
      "::1",
      "::ffff:127.0.0.1",
    ]) {
      assert.equal(
        isPrivateOrReservedIp(ip),
        true,
        `Expected ${ip} to be classified as private/reserved`,
      );
    }

    assert.equal(isPrivateOrReservedIp("8.8.8.8"), false);
    assert.equal(isPrivateOrReservedIp("1.1.1.1"), false);
  });

  it("R18. Non-destructive v1->v2 SQLite migration preserves existing user_smart_accounts and tx_intents rows (DB-12)", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "evb-mig-"));
    const dbFile = path.join(tmpDir, "legacy-v1.db");
    const ownerPub = Keypair.random().publicKey();
    const createdAt = "2026-01-01T00:00:00.000Z";

    try {
      // Seed a legacy v1 SQLite database manually
      const rawDb = new DatabaseSync(dbFile);
      rawDb.exec(`
        CREATE TABLE user_smart_accounts (
          smart_account_id TEXT PRIMARY KEY,
          owner_public_key TEXT NOT NULL,
          rule_attached INTEGER NOT NULL DEFAULT 0,
          auth_type TEXT NOT NULL DEFAULT 'freighter',
          credential_id TEXT,
          created_at TEXT NOT NULL
        );
        CREATE TABLE tx_intents (
          id TEXT PRIMARY KEY,
          action_type TEXT NOT NULL,
          network TEXT NOT NULL,
          source_address TEXT NOT NULL,
          destination_address TEXT,
          source_asset_json TEXT NOT NULL,
          destination_asset_json TEXT,
          amount_stroops TEXT NOT NULL,
          max_slippage_bps INTEGER,
          memo TEXT,
          state TEXT NOT NULL,
          mode TEXT NOT NULL DEFAULT 'simulated',
          idempotency_key TEXT NOT NULL UNIQUE,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE TABLE tx_executions (
          id TEXT PRIMARY KEY,
          intent_id TEXT NOT NULL,
          status TEXT NOT NULL,
          transaction_hash TEXT,
          ledger_sequence INTEGER,
          fee_charged_stroops TEXT,
          executed_amount_stroops TEXT NOT NULL,
          error_message TEXT,
          created_at TEXT NOT NULL
        );
        CREATE TABLE address_registry (
          address TEXT PRIMARY KEY,
          label TEXT NOT NULL,
          status TEXT NOT NULL,
          last_session_id TEXT,
          last_outcome TEXT,
          notes TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE TABLE app_settings (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE TABLE policy_config (
          id TEXT PRIMARY KEY,
          daily_cap_stroops TEXT NOT NULL,
          per_tx_cap_stroops TEXT NOT NULL,
          human_approval_threshold_stroops TEXT NOT NULL,
          max_slippage_bps INTEGER NOT NULL,
          block_clawback_assets INTEGER NOT NULL,
          require_verified_toml_for_unknown INTEGER NOT NULL,
          updated_at TEXT NOT NULL
        );
        PRAGMA user_version = 1;
      `);

      rawDb
        .prepare(
          `INSERT INTO user_smart_accounts (smart_account_id, owner_public_key, rule_attached, auth_type, credential_id, created_at)
           VALUES (?, ?, 1, 'freighter', NULL, ?)`,
        )
        .run(SMART_ACCOUNT_A, ownerPub, createdAt);

      rawDb
        .prepare(
          `INSERT INTO tx_intents (
             id, action_type, network, source_address, destination_address,
             source_asset_json, destination_asset_json, amount_stroops,
             max_slippage_bps, memo, state, mode, idempotency_key, created_at, updated_at
           ) VALUES (?, 'SEND', 'testnet', ?, ?, ?, NULL, '10000000', NULL, 'legacy-row', 'TX_CONFIRMED', 'simulated', 'idem_legacy_1', ?, ?)`,
        )
        .run(
          "tx_legacy_v1",
          SMART_ACCOUNT_A,
          VALID_G_DEST_CLEAN,
          JSON.stringify({
            code: "XLM",
            issuer: null,
            sacContractId: STELLAR_TESTNET.XLM_SAC_CONTRACT_ID,
            network: "testnet",
          }),
          createdAt,
          createdAt,
        );
      rawDb.close();

      // Open with EvidenceBudgetDB -> runs v1->v2 migration non-destructively
      const migratedDb = new EvidenceBudgetDB(dbFile);
      try {
        const readiness = migratedDb.checkReadiness();
        assert.equal(readiness.ok, true);
        assert.equal(readiness.schemaVersion, 2);

        const acct = migratedDb.getUserSmartAccount(SMART_ACCOUNT_A);
        assert.ok(acct);
        assert.equal(acct.ownerPublicKey, ownerPub);
        assert.equal(acct.ruleAttached, true);
        assert.equal(acct.deployStatus, "CONFIRMED");
        assert.equal(acct.authenticatorCounter, 0);

        const intent = migratedDb.getTxIntent("tx_legacy_v1");
        assert.ok(intent);
        assert.equal(intent.memo, "legacy-row");
        assert.equal(intent.state, "TX_CONFIRMED");
      } finally {
        migratedDb.close();
      }
    } finally {
      try {
        fs.rmSync(tmpDir, {
          recursive: true,
          force: true,
          maxRetries: 5,
          retryDelay: 50,
        });
      } catch {
        // Ignore transient Windows SQLite WAL handle lock on temp dir cleanup
      }
    }
  });

  it("R19. upsertUserSmartAccount conflict NEVER overwrites existing owner_public_key (SEC-01)", () => {
    const db = new EvidenceBudgetDB(":memory:");
    dbsToClose.push(db);
    const originalOwner = Keypair.random().publicKey();
    const attackerOwner = Keypair.random().publicKey();

    const first = db.upsertUserSmartAccount({
      smartAccountId: SMART_ACCOUNT_A,
      ownerPublicKey: originalOwner,
      ruleAttached: false,
      authType: "freighter",
    });
    assert.equal(first.ownerPublicKey, originalOwner);

    const afterConflict = db.upsertUserSmartAccount({
      smartAccountId: SMART_ACCOUNT_A,
      ownerPublicKey: attackerOwner,
      ruleAttached: true,
      authType: "freighter",
    });
    assert.equal(afterConflict.ownerPublicKey, originalOwner);
    assert.equal(afterConflict.ruleAttached, true);
  });

  it("R20. x-powered-by header absent and malformed JSON returns JSON 400 (OPS-01, OPS-04)", async () => {
    const { baseUrl } = await startTestServer();

    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    assert.equal(healthRes.headers.get("x-powered-by"), null);
    assert.equal(healthRes.headers.get("x-content-type-options"), "nosniff");
    assert.equal(healthRes.headers.get("x-frame-options"), "DENY");
    assert.equal(healthRes.headers.get("referrer-policy"), "no-referrer");

    const badJsonRes = await fetch(`${baseUrl}/api/transactions/scan`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: '{"actionType": "SEND", malformed',
    });
    assert.equal(badJsonRes.status, 400);
    const contentType = badJsonRes.headers.get("content-type") ?? "";
    assert.match(contentType, /application\/json/i);
    const body = (await badJsonRes.json()) as { error: string };
    assert.equal(typeof body.error, "string");
    assert.ok(body.error.length > 0);
  });
});
