import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { Address, Keypair, StrKey } from "@stellar/stellar-sdk";
import { STELLAR_TESTNET } from "@evidencebudget/shared";
import {
  ALLOWED_AUTH_EVENT_TOPIC_SYMBOLS,
  CANONICAL_ASSETS,
  derivePasskeyDeploySalt,
  isAllowedAuthDiagnosticEvent,
  matchPasskeyPublicKeyInRule,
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
