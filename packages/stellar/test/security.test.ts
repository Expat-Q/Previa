import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { Address, Keypair, StrKey } from "@stellar/stellar-sdk";
import { STELLAR_TESTNET } from "@evidencebudget/shared";
import {
  ALLOWED_AUTH_EVENT_TOPIC_SYMBOLS,
  CANONICAL_ASSETS,
  STELLAR_TESTNET_HORIZON_URL,
  computeDeterministicPasskeySmartAccountId,
  derivePasskeyDeploySalt,
  isAllowedAuthDiagnosticEvent,
  matchDelegatedOwnerInRule,
  matchPasskeyPublicKeyInRule,
  reconcileHorizonTransaction,
  resolveAllowedAuthContracts,
  resolveSwapAsset,
  startSmartAccountFacilitatorServer,
  verifyPasskeySignerOnChain,
  type SimulationDiagnosticEventLike,
} from "../src/index.js";

function makeContractId(seed: string): { id: string; rawBytes: Buffer } {
  const rawBytes = crypto.createHash("sha256").update(seed).digest();
  const id = StrKey.encodeContract(rawBytes);
  return { id, rawBytes };
}

function makeMockContractEvent(
  contractRawBytes: Buffer,
  topic0Symbol: string,
  extraTopicCount = 0,
): SimulationDiagnosticEventLike {
  const topics: Array<{ type?: string; sym?: { toString(): string } }> = [
    { type: "scvSymbol", sym: { toString: () => topic0Symbol } },
  ];
  for (let i = 0; i < extraTopicCount; i++) {
    topics.push({ type: "scvSymbol", sym: { toString: () => `arg${i}` } });
  }
  return {
    event: {
      type: { name: "contract" },
      contractId: contractRawBytes,
      body: { v0: { topics } },
    },
  };
}

describe("ST-01: Mainnet AQUA canonical issuer", () => {
  it("uses canonical Mainnet AQUA issuer and never Testnet issuer on mainnet", () => {
    assert.equal(
      CANONICAL_ASSETS.mainnet.AQUA.issuer,
      "GBNZILSTVQZ4R7IKQDGHYGY2QXL5QOFJYQMXPKWRRM5PAV7Y4M67AQUA",
    );
    assert.equal(
      resolveSwapAsset("AQUA", "mainnet").issuer,
      "GBNZILSTVQZ4R7IKQDGHYGY2QXL5QOFJYQMXPKWRRM5PAV7Y4M67AQUA",
    );
    assert.equal(
      resolveSwapAsset("AQUA", "testnet").issuer,
      "GAHPYWLK6YRN7CVYZOO4H3VDRZ7PVF5UJGLZCSPAEIKJE2XSWF5LAGER",
    );
  });
});

describe("ST-03: Deterministic Passkey deployment salt derivation", () => {
  it("derives sha256('previa-passkey-v1:' + seed) deterministically as 32 bytes", () => {
    const credId = "AbCdEf1234567890-_credId";
    const expected = crypto
      .createHash("sha256")
      .update(`previa-passkey-v1:${credId}`, "utf8")
      .digest();

    const salt1 = derivePasskeyDeploySalt(credId);
    const salt2 = derivePasskeyDeploySalt(`  ${credId}  `);
    const saltOther = derivePasskeyDeploySalt("different-cred-id");

    assert.equal(salt1.length, 32);
    assert.deepEqual(salt1, expected);
    assert.deepEqual(salt2, expected);
    assert.notDeepEqual(salt1, saltOther);
  });

  it("rejects empty or whitespace-only deterministicSeed", () => {
    assert.throws(() => derivePasskeyDeploySalt(""), /non-empty/);
    assert.throws(() => derivePasskeyDeploySalt("   "), /non-empty/);
  });
});

describe("SC-05: Passkey admin signer verification helpers", () => {
  const pubKeyBytes = Buffer.concat([
    Buffer.from([0x04]),
    crypto.randomBytes(64),
  ]);
  const pubKeyHex = pubKeyBytes.toString("hex");
  const credIdBytes = Buffer.from("passkey-cred-id-123", "utf8");
  const keyDataWithCredId = Buffer.concat([pubKeyBytes, credIdBytes]);
  const verifierId = STELLAR_TESTNET.WEBAUTHN_VERIFIER_CONTRACT_ID;

  it("matches an uncompressed secp256r1 key registered on a Default (Admin) rule", () => {
    const res = matchPasskeyPublicKeyInRule(
      {
        context_type: { tag: "Default", values: undefined },
        signers: [{ tag: "External", values: [verifierId, keyDataWithCredId] }],
      },
      `0x${pubKeyHex}`,
    );
    assert.equal(res.matched, true);
    assert.equal(res.verifierContractId, verifierId);
  });

  it("rejects a matching key if the rule is not a Default (Admin) context rule", () => {
    const res = matchPasskeyPublicKeyInRule(
      {
        context_type: {
          tag: "CallContract",
          values: [STELLAR_TESTNET.USDC_SAC_CONTRACT_ID],
        },
        signers: [{ tag: "External", values: [verifierId, keyDataWithCredId] }],
      },
      pubKeyHex,
    );
    assert.equal(res.matched, false);
  });

  it("rejects a mismatched key or non-secp256r1 hex without hitting RPC", async () => {
    const wrongPubKey = Buffer.from(pubKeyBytes);
    wrongPubKey[64] ^= 0xff;
    const mismatch = matchPasskeyPublicKeyInRule(
      {
        context_type: { tag: "Default", values: undefined },
        signers: [{ tag: "External", values: [verifierId, keyDataWithCredId] }],
      },
      wrongPubKey.toString("hex"),
    );
    assert.equal(mismatch.matched, false);

    const invalidResult = await verifyPasskeySignerOnChain(
      "http://127.0.0.1:1",
      makeContractId("sa-invalid-key-test").id,
      "not-a-valid-key",
    );
    assert.equal(invalidResult.verified, false);
    assert.equal(invalidResult.adminContextRuleId, null);
    assert.match(invalidResult.reason ?? "", /65-byte uncompressed secp256r1/);
  });
});

describe("ST-07: Network-scoped facilitator auth contract allowlist", () => {
  it("injects Testnet OZ policy/verifier contracts ONLY for stellar:testnet", () => {
    const testnetAllowed = resolveAllowedAuthContracts("stellar:testnet");
    assert.ok(
      testnetAllowed.includes(STELLAR_TESTNET.SPENDING_LIMIT_POLICY_CONTRACT_ID),
    );
    assert.ok(
      testnetAllowed.includes(STELLAR_TESTNET.ED25519_VERIFIER_CONTRACT_ID),
    );

    const pubnetAllowedDefault = resolveAllowedAuthContracts("stellar:pubnet");
    assert.deepEqual(pubnetAllowedDefault, []);
    assert.ok(
      !pubnetAllowedDefault.includes(
        STELLAR_TESTNET.SPENDING_LIMIT_POLICY_CONTRACT_ID,
      ),
    );
    assert.ok(
      !pubnetAllowedDefault.includes(
        STELLAR_TESTNET.ED25519_VERIFIER_CONTRACT_ID,
      ),
    );

    const customMainnetPolicy = makeContractId("mainnet-policy").id;
    const pubnetWithCustom = resolveAllowedAuthContracts("stellar:pubnet", [
      customMainnetPolicy,
    ]);
    assert.deepEqual(pubnetWithCustom, [customMainnetPolicy]);
  });
});

describe("SC-08: Narrow facilitator simulation event topic allowlist", () => {
  const smartAccount = makeContractId("smart-account-from");
  const policyContract = makeContractId("spending-limit-policy");
  const untrustedContract = makeContractId("untrusted-attacker");

  const allowedSet = new Set<string>([smartAccount.id, policyContract.id]);

  it("permits only expected auth/policy symbols from allowed contracts", () => {
    for (const sym of ALLOWED_AUTH_EVENT_TOPIC_SYMBOLS) {
      const ev = makeMockContractEvent(policyContract.rawBytes, sym);
      assert.equal(
        isAllowedAuthDiagnosticEvent(ev, allowedSet),
        true,
        `Expected topic symbol "${sym}" from policyContract to be allowed`,
      );
    }
  });

  it("NEVER suppresses signer or context rule mutation events even from fromAddress", () => {
    const dangerousSymbols = [
      "signer_registered",
      "context_rule_added",
      "signer_added",
      "policy_added",
      "context_rule_removed",
      "approve",
    ];
    for (const sym of dangerousSymbols) {
      const ev = makeMockContractEvent(smartAccount.rawBytes, sym);
      assert.equal(
        isAllowedAuthDiagnosticEvent(ev, allowedSet),
        false,
        `Dangerous event "${sym}" from fromAddress must NEVER be filtered out`,
      );
    }
  });

  it("NEVER suppresses transfer events or events from untrusted contracts", () => {
    const transferFromSA = makeMockContractEvent(
      smartAccount.rawBytes,
      "transfer",
      2,
    );
    assert.equal(isAllowedAuthDiagnosticEvent(transferFromSA, allowedSet), false);

    const spoofedPolicyEvent = makeMockContractEvent(
      untrustedContract.rawBytes,
      "spending_limit",
    );
    assert.equal(
      isAllowedAuthDiagnosticEvent(spoofedPolicyEvent, allowedSet),
      false,
    );

    // Verify Address conversion consistency
    assert.equal(
      Address.fromString(smartAccount.id).toString(),
      smartAccount.id,
    );
  });
});

describe("SEC-12: Facilitator HTTP /verify & /settle input validation and error sanitization", () => {
  let server: { url: string; close: () => Promise<void> } | null = null;

  after(async () => {
    if (server) {
      await server.close();
      server = null;
    }
  });

  it("rejects missing/malformed bodies with HTTP 400 and never leaks raw 500 errors", async () => {
    const dummyFacilitator = Keypair.random();
    server = await startSmartAccountFacilitatorServer({
      facilitatorSecret: dummyFacilitator.secret(),
      network: "stellar:pubnet",
      rpcUrl: "http://127.0.0.1:1",
    });

    // /supported works and reports stellar:pubnet
    const supRes = await fetch(`${server.url}/supported`);
    assert.equal(supRes.status, 200);
    const supBody = (await supRes.json()) as {
      kinds: Array<{ network: string }>;
    };
    assert.equal(supBody.kinds[0]?.network, "stellar:pubnet");

    // Empty object on /verify -> 400
    const verifyEmpty = await fetch(`${server.url}/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(verifyEmpty.status, 400);
    const verifyEmptyBody = (await verifyEmpty.json()) as {
      isValid: boolean;
      invalidReason: string;
    };
    assert.equal(verifyEmptyBody.isValid, false);
    assert.match(verifyEmptyBody.invalidReason, /paymentPayload/);

    // Missing paymentRequirements on /settle -> 400
    const settleMissingReq = await fetch(`${server.url}/settle`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ paymentPayload: { x402Version: 2 } }),
    });
    assert.equal(settleMissingReq.status, 400);
    const settleMissingReqBody = (await settleMissingReq.json()) as {
      success: boolean;
      errorReason: string;
    };
    assert.equal(settleMissingReqBody.success, false);
    assert.match(settleMissingReqBody.errorReason, /paymentRequirements/);

    // Non-object (array) paymentPayload on /verify -> 400
    const verifyArray = await fetch(`${server.url}/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        paymentPayload: ["bad"],
        paymentRequirements: { scheme: "exact" },
      }),
    });
    assert.equal(verifyArray.status, 400);

    // Malformed JSON -> 400
    const malformedJson = await fetch(`${server.url}/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{not-valid-json",
    });
    assert.equal(malformedJson.status, 400);

    // Valid JSON shapes that trigger internal scheme failure must not leak raw stack/internal errors on 500
    const settleErrRes = await fetch(`${server.url}/settle`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        paymentPayload: { x402Version: 2, payload: {} },
        paymentRequirements: { scheme: "exact", network: "stellar:pubnet" },
      }),
    });
    if (settleErrRes.status === 500) {
      const errBody = (await settleErrRes.json()) as {
        success: boolean;
        errorReason: string;
      };
      assert.equal(errBody.success, false);
      assert.equal(errBody.errorReason, "Internal settlement error");
    } else {
      assert.equal(settleErrRes.status, 200);
    }
  });
});

describe("P0-04: reconcileHorizonTransaction explicit status distinction", () => {
  const jsonResponse = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    });

  it("returns CONFIRMED for HTTP 200 with successful=true", async () => {
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/operations")) {
        return jsonResponse({ _embedded: { records: [] } });
      }
      return jsonResponse({
        successful: true,
        ledger: 420001,
        fee_charged: "100",
        source_account: Keypair.random().publicKey(),
        operation_count: 1,
      });
    };

    const res = await reconcileHorizonTransaction(
      "tx_confirmed_01",
      STELLAR_TESTNET_HORIZON_URL,
      { fetchFn: mockFetch, maxAttempts: 2, retryDelayMs: 5 },
    );

    assert.equal(res.status, "CONFIRMED");
    assert.equal(res.confirmed, true);
    assert.equal(res.successful, true);
    assert.equal(res.ledgerSequence, 420001);
  });

  it("returns FAILED for HTTP 200 with successful=false without retrying", async () => {
    let calls = 0;
    const mockFetch: typeof fetch = async () => {
      calls++;
      return jsonResponse({
        successful: false,
        ledger: 420002,
        fee_charged: "100",
        source_account: Keypair.random().publicKey(),
        operation_count: 1,
      });
    };

    const res = await reconcileHorizonTransaction(
      "tx_failed_02",
      STELLAR_TESTNET_HORIZON_URL,
      { fetchFn: mockFetch, maxAttempts: 2, retryDelayMs: 5 },
    );

    assert.equal(calls, 1);
    assert.equal(res.status, "FAILED");
    assert.equal(res.confirmed, false);
    assert.equal(res.successful, false);
    assert.equal(res.ledgerSequence, 420002);
  });

  it("returns NOT_FOUND after retries on persistent HTTP 404", async () => {
    let calls = 0;
    const mockFetch: typeof fetch = async () => {
      calls++;
      return jsonResponse({ status: 404, title: "Resource Missing" }, 404);
    };

    const res = await reconcileHorizonTransaction(
      "tx_missing_03",
      STELLAR_TESTNET_HORIZON_URL,
      { fetchFn: mockFetch, maxAttempts: 2, retryDelayMs: 5 },
    );

    assert.equal(calls, 2);
    assert.equal(res.status, "NOT_FOUND");
    assert.equal(res.confirmed, false);
    assert.equal(res.successful, false);
  });

  it("returns UNAVAILABLE after retries on HTTP 5xx or network error", async () => {
    let calls5xx = 0;
    const mock5xxFetch: typeof fetch = async () => {
      calls5xx++;
      return jsonResponse({ status: 503, title: "Service Unavailable" }, 503);
    };

    const res5xx = await reconcileHorizonTransaction(
      "tx_5xx_04",
      STELLAR_TESTNET_HORIZON_URL,
      { fetchFn: mock5xxFetch, maxAttempts: 2, retryDelayMs: 5 },
    );

    assert.equal(calls5xx, 2);
    assert.equal(res5xx.status, "UNAVAILABLE");
    assert.equal(res5xx.confirmed, false);

    let callsNet = 0;
    const mockNetErrFetch: typeof fetch = async () => {
      callsNet++;
      throw new Error("ECONNRESET");
    };

    const resNet = await reconcileHorizonTransaction(
      "tx_neterr_05",
      STELLAR_TESTNET_HORIZON_URL,
      { fetchFn: mockNetErrFetch, maxAttempts: 2, retryDelayMs: 5 },
    );

    assert.equal(callsNet, 2);
    assert.equal(resNet.status, "UNAVAILABLE");
    assert.equal(resNet.confirmed, false);
  });
});

describe("P0-03: matchDelegatedOwnerInRule", () => {
  const ownerPub = Keypair.random().publicKey();
  const otherPub = Keypair.random().publicKey();

  it("matches a Delegated signer on a Default (Admin) rule", () => {
    const matched = matchDelegatedOwnerInRule(
      {
        context_type: { tag: "Default", values: undefined },
        signers: [{ tag: "Delegated", values: [ownerPub] }],
      },
      `  ${ownerPub}  `,
    );
    assert.equal(matched, true);
  });

  it("rejects non-Default rules, wrong keys, or External signers", () => {
    const nonDefault = matchDelegatedOwnerInRule(
      {
        context_type: {
          tag: "CallContract",
          values: [STELLAR_TESTNET.USDC_SAC_CONTRACT_ID],
        },
        signers: [{ tag: "Delegated", values: [ownerPub] }],
      },
      ownerPub,
    );
    assert.equal(nonDefault, false);

    const wrongKey = matchDelegatedOwnerInRule(
      {
        context_type: { tag: "Default", values: undefined },
        signers: [{ tag: "Delegated", values: [otherPub] }],
      },
      ownerPub,
    );
    assert.equal(wrongKey, false);

    const externalSigner = matchDelegatedOwnerInRule(
      {
        context_type: { tag: "Default", values: undefined },
        signers: [
          {
            tag: "External",
            values: [
              STELLAR_TESTNET.ED25519_VERIFIER_CONTRACT_ID,
              Buffer.from(Keypair.fromPublicKey(ownerPub).rawPublicKey()),
            ],
          },
        ],
      },
      ownerPub,
    );
    assert.equal(externalSigner, false);

    const invalidKey = matchDelegatedOwnerInRule(
      {
        context_type: { tag: "Default", values: undefined },
        signers: [{ tag: "Delegated", values: [ownerPub] }],
      },
      "NOT_A_G_KEY",
    );
    assert.equal(invalidKey, false);
  });
});

describe("P1-04: computeDeterministicPasskeySmartAccountId", () => {
  const deployerA = Keypair.random().publicKey();
  const deployerB = Keypair.random().publicKey();

  it("produces deterministic valid C... contract IDs for the same (credentialId, deployer)", () => {
    const id1 = computeDeterministicPasskeySmartAccountId({
      credentialIdBase64Url: "cred-deterministic-001",
      deployerPublicKey: deployerA,
    });
    const id2 = computeDeterministicPasskeySmartAccountId({
      credentialIdBase64Url: "cred-deterministic-001",
      deployerPublicKey: deployerA,
    });

    assert.equal(id1, id2);
    assert.equal(id1.startsWith("C"), true);
    assert.equal(StrKey.isValidContract(id1), true);

    const differentCred = computeDeterministicPasskeySmartAccountId({
      credentialIdBase64Url: "cred-deterministic-002",
      deployerPublicKey: deployerA,
    });
    const differentDeployer = computeDeterministicPasskeySmartAccountId({
      credentialIdBase64Url: "cred-deterministic-001",
      deployerPublicKey: deployerB,
    });

    assert.notEqual(id1, differentCred);
    assert.notEqual(id1, differentDeployer);
    assert.equal(StrKey.isValidContract(differentCred), true);
    assert.equal(StrKey.isValidContract(differentDeployer), true);
  });

  it("rejects empty credentialId or deployerPublicKey", () => {
    assert.throws(
      () =>
        computeDeterministicPasskeySmartAccountId({
          credentialIdBase64Url: "   ",
          deployerPublicKey: deployerA,
        }),
      /non-empty/,
    );
    assert.throws(
      () =>
        computeDeterministicPasskeySmartAccountId({
          credentialIdBase64Url: "cred-ok",
          deployerPublicKey: "   ",
        }),
      /non-empty/,
    );
  });
});
