import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  STELLAR_ASSETS,
  stellarContractUrl,
  stellarTxUrl,
  type AssetRef,
  type PolicyConfig,
  type SwapQuote,
  type TransactionIntent,
} from "@evidencebudget/shared";
import {
  evaluateTransactionRisk,
  type TransactionRiskReport,
} from "@evidencebudget/engine";
import {
  computeApprovalDigest,
  evaluateTransactionPolicy,
} from "../src/policy.js";

const XLM_ASSET: AssetRef = {
  code: "XLM",
  issuer: null,
  sacContractId: "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC",
  network: "testnet",
};

const USDC_ASSET: AssetRef = {
  code: "USDC",
  issuer: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
  sacContractId: "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA",
  network: "testnet",
};

function makeIntent(
  overrides: Partial<TransactionIntent> = {},
): TransactionIntent {
  const now = "2026-01-01T00:00:00.000Z";
  return {
    id: "intent_policy_1",
    actionType: "SEND",
    network: "testnet",
    sourceAddress: "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
    destinationAddress: "GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB",
    sourceAsset: XLM_ASSET,
    destinationAsset: null,
    amountStroops: "10000000", // 1 XLM
    maxSlippageBps: 100,
    memo: null,
    state: "POLICY_EVALUATION_PENDING",
    idempotencyKey: "idem_policy_1",
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makePolicy(overrides: Partial<PolicyConfig> = {}): PolicyConfig {
  return {
    id: "pol_default",
    dailyCapStroops: "500000000", // 50 XLM
    perTxCapStroops: "100000000", // 10 XLM
    humanApprovalThresholdStroops: "25000000", // 2.5 XLM
    maxSlippageBps: 200,
    blockClawbackAssets: true,
    requireVerifiedTomlForUnknown: true,
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeCleanRisk(
  overrides: Partial<TransactionRiskReport> = {},
): TransactionRiskReport {
  return {
    id: "risk_clean_1",
    intentId: "intent_policy_1",
    riskScoreBps: 0,
    ambiguityBps: 0,
    severity: "LOW",
    hardRedFlag: false,
    verified: true,
    missingSignals: [],
    flags: [],
    intelSnapshot: null,
    summary: "Clean",
    createdAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("evaluateTransactionPolicy (v2 decision matrix)", () => {
  it("1. APPROVES when all checks pass within autonomous bounds", () => {
    const verdict = evaluateTransactionPolicy({
      intent: makeIntent({ amountStroops: "10000000" }), // 1 XLM
      risk: makeCleanRisk(),
      policy: makePolicy(),
      dailySpentStroops: 0n,
      activeDailyCapStroops: 500_000_000n,
      availableBalanceStroops: 200_000_000n,
      targetRegistryStatus: "ALLOWLIST",
    });

    assert.equal(verdict.decision, "APPROVE");
    assert.ok(verdict.checks.every((c) => c.passed));
  });

  it("2. Hard reject beats human approval threshold (precedence)", () => {
    // Amount exceeds human threshold (2.5 XLM) AND exceeds per-tx cap (10 XLM) AND has hardRedFlag
    const verdict = evaluateTransactionPolicy({
      intent: makeIntent({ amountStroops: "150000000" }), // 15 XLM
      risk: makeCleanRisk({ hardRedFlag: true }),
      policy: makePolicy(),
      dailySpentStroops: 0n,
      activeDailyCapStroops: 500_000_000n,
      targetRegistryStatus: "BLOCKLIST",
      agentPermissionExpired: true,
    });

    assert.equal(verdict.decision, "REJECT");
    assert.match(verdict.reason, /AGENT_PERMISSION_EXPIRED/);
  });

  it("3. Rejects BLOCKLISTED_TARGET", () => {
    const verdict = evaluateTransactionPolicy({
      intent: makeIntent(),
      risk: makeCleanRisk(),
      policy: makePolicy(),
      dailySpentStroops: 0n,
      activeDailyCapStroops: 500_000_000n,
      targetRegistryStatus: "BLOCKLIST",
    });

    assert.equal(verdict.decision, "REJECT");
    assert.match(verdict.reason, /BLOCKLISTED_TARGET/);
  });

  it("4. Rejects CLAWBACK_ASSET_BLOCKED when policy.blockClawbackAssets is true, allows when false", () => {
    const riskWithClawback = makeCleanRisk({
      severity: "HIGH",
      flags: [
        {
          code: "AUTH_CLAWBACK_ENABLED",
          severity: "HIGH",
          category: "asset",
          message: "Clawback enabled",
        },
      ],
    });

    const blocked = evaluateTransactionPolicy({
      intent: makeIntent(),
      risk: riskWithClawback,
      policy: makePolicy({ blockClawbackAssets: true }),
      dailySpentStroops: 0n,
      activeDailyCapStroops: 500_000_000n,
    });
    assert.equal(blocked.decision, "REJECT");
    assert.match(blocked.reason, /CLAWBACK_ASSET_BLOCKED/);

    const allowed = evaluateTransactionPolicy({
      intent: makeIntent(),
      risk: riskWithClawback,
      policy: makePolicy({ blockClawbackAssets: false }),
      dailySpentStroops: 0n,
      activeDailyCapStroops: 500_000_000n,
    });
    assert.equal(allowed.decision, "APPROVE");
  });

  it("5. Rejects UNFUNDED_DESTINATION", () => {
    const verdict = evaluateTransactionPolicy({
      intent: makeIntent(),
      risk: makeCleanRisk({
        severity: "HIGH",
        flags: [
          {
            code: "UNFUNDED_TARGET",
            severity: "HIGH",
            category: "account",
            message: "Unfunded account",
          },
        ],
      }),
      policy: makePolicy(),
      dailySpentStroops: 0n,
      activeDailyCapStroops: 500_000_000n,
    });

    assert.equal(verdict.decision, "REJECT");
    assert.match(verdict.reason, /UNFUNDED_DESTINATION/);
  });

  it("6. Rejects DAILY_CAP_EXCEEDED and PER_TX_CAP_EXCEEDED", () => {
    const perTx = evaluateTransactionPolicy({
      intent: makeIntent({ amountStroops: "100000001" }),
      risk: makeCleanRisk(),
      policy: makePolicy({ perTxCapStroops: "100000000" }),
      dailySpentStroops: 0n,
      activeDailyCapStroops: 500_000_000n,
    });
    assert.equal(perTx.decision, "REJECT");
    assert.match(perTx.reason, /PER_TX_CAP_EXCEEDED/);

    const daily = evaluateTransactionPolicy({
      intent: makeIntent({ amountStroops: "50000000" }),
      risk: makeCleanRisk(),
      policy: makePolicy(),
      dailySpentStroops: 460_000_000n,
      activeDailyCapStroops: 500_000_000n,
    });
    assert.equal(daily.decision, "REJECT");
    assert.match(daily.reason, /DAILY_CAP_EXCEEDED/);
  });

  it("7. Rejects INSUFFICIENT_BALANCE and simulation/balance failure (fail-closed)", () => {
    const lowBalance = evaluateTransactionPolicy({
      intent: makeIntent({ amountStroops: "10000000" }),
      risk: makeCleanRisk(),
      policy: makePolicy(),
      dailySpentStroops: 0n,
      activeDailyCapStroops: 500_000_000n,
      availableBalanceStroops: 5_000_000n,
    });
    assert.equal(lowBalance.decision, "REJECT");
    assert.match(lowBalance.reason, /INSUFFICIENT_BALANCE/);

    const simFailRisk = evaluateTransactionRisk({
      intent: makeIntent(),
      intel: null,
      hasSimulationFailed: true,
    });
    const simFailVerdict = evaluateTransactionPolicy({
      intent: makeIntent(),
      risk: simFailRisk,
      policy: makePolicy(),
      dailySpentStroops: 0n,
      activeDailyCapStroops: 500_000_000n,
    });
    assert.equal(simFailVerdict.decision, "REJECT");
    assert.match(simFailVerdict.reason, /HARD_RISK_VIOLATION/);
  });

  it("8. Rejects slippage violations (both quote priceImpact and policy maxSlippageBps)", () => {
    const quote: SwapQuote = {
      id: "q_slip",
      intentId: "intent_policy_1",
      sourceAsset: XLM_ASSET,
      destinationAsset: USDC_ASSET,
      sourceAmountStroops: "10000000",
      expectedDestAmountStroops: "1000000",
      minDestAmountStroops: "990000",
      priceImpactBps: 150,
      slippageBps: 100,
      routeSummary: "XLM -> USDC",
      venue: "soroswap",
      expiresAt: "2026-01-01T00:05:00.000Z",
      createdAt: "2026-01-01T00:00:00.000Z",
    };

    const intent = makeIntent({
      actionType: "SWAP",
      destinationAsset: USDC_ASSET,
      maxSlippageBps: 100,
    });

    const risk = evaluateTransactionRisk({
      intent,
      quote,
      intel: {
        address: "GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB",
        addressType: "account",
        network: "testnet",
        exists: true,
        signerCount: 2,
        tomlVerified: true,
        fetchedAt: "2026-01-01T00:00:00.000Z",
        summary: "Clean",
        riskFlags: [],
      },
    });

    const quoteSlipVerdict = evaluateTransactionPolicy({
      intent,
      quote,
      risk,
      policy: makePolicy({ maxSlippageBps: 200 }),
      dailySpentStroops: 0n,
      activeDailyCapStroops: 500_000_000n,
    });
    assert.equal(quoteSlipVerdict.decision, "REJECT");
    assert.match(quoteSlipVerdict.reason, /HARD_RISK_VIOLATION/);

    const policySlipVerdict = evaluateTransactionPolicy({
      intent: makeIntent({ maxSlippageBps: 300 }),
      risk: makeCleanRisk(),
      policy: makePolicy({ maxSlippageBps: 200 }),
      dailySpentStroops: 0n,
      activeDailyCapStroops: 500_000_000n,
    });
    assert.equal(policySlipVerdict.decision, "REJECT");
    assert.match(policySlipVerdict.reason, /HARD_SLIPPAGE_EXCEEDED/);
  });

  it("9. Escalates to REQUIRE_HUMAN_APPROVAL when amount > humanApprovalThresholdStroops", () => {
    const verdict = evaluateTransactionPolicy({
      intent: makeIntent({ amountStroops: "30000000" }), // 3 XLM > 2.5 XLM threshold
      risk: makeCleanRisk(),
      policy: makePolicy(),
      dailySpentStroops: 0n,
      activeDailyCapStroops: 500_000_000n,
    });

    assert.equal(verdict.decision, "REQUIRE_HUMAN_APPROVAL");
    assert.match(verdict.reason, /EXCEEDS_HUMAN_THRESHOLD/);
  });

  it("10. Escalates to REQUIRE_HUMAN_APPROVAL for missing metadata or unverified asset", () => {
    const missingMeta = evaluateTransactionPolicy({
      intent: makeIntent(),
      risk: makeCleanRisk({
        missingSignals: ["MISSING_TOML_OR_EXPERT"],
        verified: false,
      }),
      policy: makePolicy(),
      dailySpentStroops: 0n,
      activeDailyCapStroops: 500_000_000n,
    });
    assert.equal(missingMeta.decision, "REQUIRE_HUMAN_APPROVAL");
    assert.match(missingMeta.reason, /MISSING_RISK_METADATA/);

    const unverifiedOnly = evaluateTransactionPolicy({
      intent: makeIntent(),
      risk: makeCleanRisk({
        missingSignals: [],
        verified: false,
      }),
      policy: makePolicy({ requireVerifiedTomlForUnknown: true }),
      dailySpentStroops: 0n,
      activeDailyCapStroops: 500_000_000n,
    });
    assert.equal(unverifiedOnly.decision, "REQUIRE_HUMAN_APPROVAL");
    assert.match(unverifiedOnly.reason, /UNVERIFIED_ASSET_REVIEW/);
  });

  it("11. computeApprovalDigest is deterministic and sensitive to all bound fields", () => {
    const base = {
      chainId: "stellar:testnet",
      smartAccountId: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM",
      intentId: "intent_1",
      quoteId: "quote_1",
      action: "SWAP" as const,
      sellAssetCode: "XLM",
      buyAssetCode: "USDC",
      recipientAddress: "GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB",
      amountStroops: "10000000",
      minBuyStroops: "1188000",
      approvalExpiryUnix: 1_800_000_000,
    };

    const d1 = computeApprovalDigest(base);
    const d2 = computeApprovalDigest({ ...base });
    const d3 = computeApprovalDigest({ ...base, amountStroops: "10000001" });
    const d4 = computeApprovalDigest({ ...base, quoteId: null });

    assert.equal(d1.length, 64);
    assert.equal(d1, d2);
    assert.notEqual(d1, d3);
    assert.notEqual(d1, d4);
  });

  it("12. Flags TOKEN_IMPERSONATION as CRITICAL when USDC/AQUA uses non-canonical issuer", () => {
    const fakeUsdc: AssetRef = {
      code: "USDC",
      issuer: "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
      sacContractId: null,
      network: "testnet",
    };
    const intent = makeIntent({
      actionType: "SWAP",
      destinationAsset: fakeUsdc,
    });
    const risk = evaluateTransactionRisk({
      intent,
      quote: {
        id: "q_imp",
        intentId: intent.id,
        sourceAsset: XLM_ASSET,
        destinationAsset: fakeUsdc,
        sourceAmountStroops: "10000000",
        expectedDestAmountStroops: "1000000",
        minDestAmountStroops: "990000",
        priceImpactBps: 10,
        slippageBps: 100,
        routeSummary: "XLM -> USDC",
        venue: "soroswap",
        expiresAt: "2026-01-01T00:05:00.000Z",
        createdAt: "2026-01-01T00:00:00.000Z",
      },
      intel: {
        address: fakeUsdc.issuer!,
        addressType: "account",
        network: "testnet",
        exists: true,
        signerCount: 2,
        tomlVerified: true,
        fetchedAt: "2026-01-01T00:00:00.000Z",
        summary: "Clean",
        riskFlags: [],
      },
    });

    assert.equal(risk.hardRedFlag, true);
    assert.equal(risk.severity, "CRITICAL");
    assert.ok(risk.flags.some((f) => f.code === "TOKEN_IMPERSONATION"));

    const verdict = evaluateTransactionPolicy({
      intent,
      risk,
      policy: makePolicy(),
      dailySpentStroops: 0n,
      activeDailyCapStroops: 500_000_000n,
    });
    assert.equal(verdict.decision, "REJECT");
    assert.match(verdict.reason, /HARD_RISK_VIOLATION/);
  });

  it("13. Prevents maxSlippageBps === null bypass on SWAP quotes", () => {
    const quote: SwapQuote = {
      id: "q_null_slip",
      intentId: "intent_policy_1",
      sourceAsset: XLM_ASSET,
      destinationAsset: USDC_ASSET,
      sourceAmountStroops: "10000000",
      expectedDestAmountStroops: "1000000",
      minDestAmountStroops: "990000",
      priceImpactBps: 350,
      slippageBps: 100,
      routeSummary: "XLM -> USDC",
      venue: "soroswap",
      expiresAt: "2026-01-01T00:05:00.000Z",
      createdAt: "2026-01-01T00:00:00.000Z",
    };

    const intent = makeIntent({
      actionType: "SWAP",
      destinationAsset: USDC_ASSET,
      maxSlippageBps: null,
    });

    const verdict = evaluateTransactionPolicy({
      intent,
      quote,
      risk: makeCleanRisk(),
      policy: makePolicy({ maxSlippageBps: 200 }),
      dailySpentStroops: 0n,
      activeDailyCapStroops: 500_000_000n,
    });
    assert.equal(verdict.decision, "REJECT");
    assert.match(verdict.reason, /HARD_SLIPPAGE_EXCEEDED/);
  });

  it("14. stellarTxUrl and stellarContractUrl support testnet and mainnet", () => {
    assert.equal(
      stellarTxUrl("abc123", "testnet"),
      "https://stellar.expert/explorer/testnet/tx/abc123",
    );
    assert.equal(
      stellarTxUrl("abc123", "mainnet"),
      "https://stellar.expert/explorer/public/tx/abc123",
    );
    assert.equal(
      stellarContractUrl(STELLAR_ASSETS.mainnet.USDC.sacContractId!, "mainnet"),
      `https://stellar.expert/explorer/public/contract/${STELLAR_ASSETS.mainnet.USDC.sacContractId}`,
    );
  });
});
