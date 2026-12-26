import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type {
  AssetRef,
  StellarIntelSnapshot,
  SwapQuote,
  TransactionIntent,
} from "@evidencebudget/shared";
import { evaluateTransactionRisk } from "../src/index.js";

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
    id: "intent_test_1",
    actionType: "SEND",
    network: "testnet",
    sourceAddress: "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
    destinationAddress: "GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB",
    sourceAsset: XLM_ASSET,
    destinationAsset: null,
    amountStroops: "10000000", // 1 XLM
    maxSlippageBps: null,
    memo: null,
    state: "RISK_ASSESSMENT_PENDING",
    idempotencyKey: "idem_1",
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeQuote(overrides: Partial<SwapQuote> = {}): SwapQuote {
  const now = "2026-01-01T00:00:00.000Z";
  return {
    id: "quote_test_1",
    intentId: "intent_test_1",
    sourceAsset: XLM_ASSET,
    destinationAsset: USDC_ASSET,
    sourceAmountStroops: "10000000",
    expectedDestAmountStroops: "1200000",
    minDestAmountStroops: "1188000",
    priceImpactBps: 25,
    slippageBps: 100,
    routeSummary: "XLM -> USDC via Soroswap",
    venue: "soroswap",
    expiresAt: "2026-01-01T00:05:00.000Z",
    createdAt: now,
    ...overrides,
  };
}

function makeCleanIntel(
  overrides: Partial<StellarIntelSnapshot> = {},
): StellarIntelSnapshot {
  return {
    address: "GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB",
    addressType: "account",
    network: "testnet",
    exists: true,
    signerCount: 2,
    tomlVerified: true,
    stellarExpert: {
      name: "Verified Counterparty",
      domain: "example.org",
      tags: ["verified"],
      malicious: false,
    },
    sdex: {
      bidCount: 10,
      askCount: 10,
      ammPoolCount: 2,
    },
    flags: {
      authRequired: false,
      authRevocable: false,
      authClawbackEnabled: false,
      authImmutable: true,
    },
    fetchedAt: "2026-01-01T00:00:00.000Z",
    summary: "Clean verified account",
    riskFlags: [],
    ...overrides,
  };
}

describe("evaluateTransactionRisk", () => {
  it("returns LOW risk and verified=true for clean SEND with verified intel", () => {
    const report = evaluateTransactionRisk({
      intent: makeIntent(),
      intel: makeCleanIntel(),
    });

    assert.equal(report.severity, "LOW");
    assert.equal(report.riskScoreBps, 0);
    assert.equal(report.ambiguityBps, 0);
    assert.equal(report.hardRedFlag, false);
    assert.equal(report.verified, true);
    assert.deepEqual(report.missingSignals, []);
    assert.deepEqual(report.flags, []);
  });

  it("flags STELLAR_EXPERT_MALICIOUS as CRITICAL hardRedFlag", () => {
    const report = evaluateTransactionRisk({
      intent: makeIntent(),
      intel: makeCleanIntel({
        stellarExpert: {
          tags: ["scam", "phishing"],
          malicious: true,
        },
      }),
    });

    assert.equal(report.hardRedFlag, true);
    assert.equal(report.severity, "CRITICAL");
    assert.equal(report.verified, false);
    assert.ok(report.flags.some((f) => f.code === "STELLAR_EXPERT_MALICIOUS"));
  });

  it("flags SIMULATION_OR_BALANCE_FAILED as CRITICAL hardRedFlag (fail-closed)", () => {
    const simFailed = evaluateTransactionRisk({
      intent: makeIntent(),
      intel: makeCleanIntel(),
      hasSimulationFailed: true,
    });
    assert.equal(simFailed.hardRedFlag, true);
    assert.ok(
      simFailed.flags.some((f) => f.code === "SIMULATION_OR_BALANCE_FAILED"),
    );

    const balFailed = evaluateTransactionRisk({
      intent: makeIntent(),
      intel: makeCleanIntel(),
      hasBalanceCheckFailed: true,
    });
    assert.equal(balFailed.hardRedFlag, true);
    assert.ok(
      balFailed.flags.some((f) => f.code === "SIMULATION_OR_BALANCE_FAILED"),
    );
  });

  it("flags EXCESSIVE_SLIPPAGE when quote priceImpactBps exceeds intent maxSlippageBps", () => {
    const report = evaluateTransactionRisk({
      intent: makeIntent({
        actionType: "SWAP",
        destinationAsset: USDC_ASSET,
        maxSlippageBps: 100,
      }),
      quote: makeQuote({ priceImpactBps: 250 }),
      intel: makeCleanIntel(),
    });

    assert.equal(report.hardRedFlag, true);
    assert.equal(report.severity, "CRITICAL");
    assert.ok(report.flags.some((f) => f.code === "EXCESSIVE_SLIPPAGE"));
  });

  it("flags NO_LIQUIDITY_ROUTE for SWAP intent without a quote", () => {
    const report = evaluateTransactionRisk({
      intent: makeIntent({
        actionType: "SWAP",
        destinationAsset: USDC_ASSET,
        maxSlippageBps: 100,
      }),
      quote: null,
      intel: makeCleanIntel(),
    });

    assert.equal(report.hardRedFlag, true);
    assert.equal(report.severity, "CRITICAL");
    assert.ok(report.flags.some((f) => f.code === "NO_LIQUIDITY_ROUTE"));
  });

  it("flags AUTH_CLAWBACK_ENABLED, UNFUNDED_TARGET, and ZERO_SDEX_LIQUIDITY as HIGH", () => {
    const report = evaluateTransactionRisk({
      intent: makeIntent({
        actionType: "SWAP",
        destinationAsset: USDC_ASSET,
        maxSlippageBps: 100,
      }),
      quote: makeQuote(),
      intel: makeCleanIntel({
        exists: false,
        flags: {
          authRequired: true,
          authRevocable: true,
          authClawbackEnabled: true,
          authImmutable: false,
        },
        sdex: {
          bidCount: 0,
          askCount: 0,
          ammPoolCount: 0,
        },
      }),
    });

    assert.equal(report.hardRedFlag, false);
    assert.equal(report.severity, "HIGH");
    assert.ok(report.flags.some((f) => f.code === "AUTH_CLAWBACK_ENABLED"));
    assert.ok(report.flags.some((f) => f.code === "UNFUNDED_TARGET"));
    assert.ok(report.flags.some((f) => f.code === "ZERO_SDEX_LIQUIDITY"));
    assert.ok(report.flags.some((f) => f.code === "AUTH_REVOCABLE"));
  });

  it("flags SINGLE_SIGNER when exists and signerCount <= 1", () => {
    const report = evaluateTransactionRisk({
      intent: makeIntent(),
      intel: makeCleanIntel({ signerCount: 1 }),
    });

    assert.equal(report.severity, "MEDIUM");
    assert.ok(report.flags.some((f) => f.code === "SINGLE_SIGNER"));
  });

  it("records MISSING_INTEL and maximum ambiguity when intel is null", () => {
    const report = evaluateTransactionRisk({
      intent: makeIntent(),
      intel: null,
    });

    assert.equal(report.ambiguityBps, 10_000);
    assert.equal(report.verified, false);
    assert.deepEqual(report.missingSignals, ["MISSING_INTEL"]);
    assert.ok(report.flags.some((f) => f.code === "MISSING_INTEL"));
  });

  it("records MISSING_TOML_OR_EXPERT when both tomlVerified and stellarExpert are absent", () => {
    const report = evaluateTransactionRisk({
      intent: makeIntent(),
      intel: makeCleanIntel({
        tomlVerified: false,
        stellarExpert: undefined,
      }),
    });

    assert.equal(report.ambiguityBps, 5_000);
    assert.equal(report.verified, false);
    assert.deepEqual(report.missingSignals, ["MISSING_TOML_OR_EXPERT"]);
    assert.ok(report.flags.some((f) => f.code === "MISSING_TOML_OR_EXPERT"));
  });
});
