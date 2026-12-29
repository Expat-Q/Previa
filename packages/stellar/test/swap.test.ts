import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { scValToNative } from "@stellar/stellar-sdk";
import { STELLAR_ASSETS } from "@evidencebudget/shared";
import {
  CANONICAL_ASSETS,
  calculateMinBuyStroops,
  encodeSwapGuardInstallParam,
  getSwapQuote,
  reconcileHorizonTransaction,
  resolveSwapAsset,
  STELLAR_MAINNET_HORIZON_URL,
  STELLAR_TESTNET_HORIZON_URL,
} from "../src/index.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("calculateMinBuyStroops (exact bigint slippage)", () => {
  it("computes exact integer stroops without floating-point rounding", () => {
    // 100_000_000n (10.0000000) with 100 bps (1%) slippage -> 99_000_000n
    assert.equal(calculateMinBuyStroops(100_000_000n, 100), 99_000_000n);

    // Odd stroop amount with 50 bps (0.5%) -> floor((123_456_789 * 9950) / 10000) = 122_839_505n
    assert.equal(calculateMinBuyStroops(123_456_789n, 50), 122_839_505n);

    // 0 bps -> exact expected amount
    assert.equal(calculateMinBuyStroops(987_654_321n, 0), 987_654_321n);

    // 10000 bps (100%) -> 0n
    assert.equal(calculateMinBuyStroops(987_654_321n, 10_000), 0n);

    // Large bigint exceeding Number.MAX_SAFE_INTEGER
    const large = 90_071_992_547_409_931n;
    assert.equal(
      calculateMinBuyStroops(large, 250),
      (large * 9750n) / 10_000n,
    );
  });

  it("rejects negative amounts or out-of-range slippage bps", () => {
    assert.throws(() => calculateMinBuyStroops(-1n, 100));
    assert.throws(() => calculateMinBuyStroops(100n, -1));
    assert.throws(() => calculateMinBuyStroops(100n, 10_001));
    assert.throws(() => calculateMinBuyStroops(100n, 12.5));
  });
});

describe("getSwapQuote (mocked Horizon /paths/strict-send)", () => {
  it("parses multi-hop USDC -> XLM -> AQUA path and selects best destination_amount", async () => {
    const requestedUrls: string[] = [];
    const mockFetch: typeof fetch = async (input) => {
      requestedUrls.push(String(input));
      return jsonResponse({
        _embedded: {
          records: [
            {
              source_asset_type: "credit_alphanum4",
              source_asset_code: "USDC",
              source_asset_issuer:
                "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN",
              source_amount: "10.0000000",
              destination_asset_type: "credit_alphanum4",
              destination_asset_code: "AQUA",
              destination_asset_issuer:
                "GBNZILSTVQZ4R7IKQDGHYGY2QXL5QOFJYQMXPKWRRM5PAV7Y4M67AQUA",
              destination_amount: "5000.0000000",
              path: [],
            },
            {
              source_asset_type: "credit_alphanum4",
              source_asset_code: "USDC",
              source_asset_issuer:
                "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN",
              source_amount: "10.0000000",
              destination_asset_type: "credit_alphanum4",
              destination_asset_code: "AQUA",
              destination_asset_issuer:
                "GBNZILSTVQZ4R7IKQDGHYGY2QXL5QOFJYQMXPKWRRM5PAV7Y4M67AQUA",
              destination_amount: "5250.1234567",
              path: [{ asset_type: "native" }],
            },
          ],
        },
      });
    };

    const quote = await getSwapQuote({
      sellAsset: "USDC",
      buyAsset: "AQUA",
      sellAmountStroops: 100_000_000n,
      network: "mainnet",
      maxSlippageBps: 100,
      fetchFn: mockFetch,
      nowUnixSeconds: 1_700_000_000,
    });

    assert.equal(requestedUrls.length, 1);
    assert.ok(requestedUrls[0].startsWith(`${STELLAR_MAINNET_HORIZON_URL}/paths/strict-send`));
    assert.equal(quote.source, "horizon_sdex");
    assert.deepEqual(quote.routePath, ["USDC", "XLM", "AQUA"]);
    assert.equal(quote.expectedBuyStroops, 52_501_234_567n);
    assert.equal(
      quote.minBuyStroops,
      (52_501_234_567n * 9900n) / 10_000n,
    );
    assert.equal(quote.expiryUnix, 1_700_000_120);
  });

  it("returns source=horizon_sdex on Testnet and computes priceImpactBps from /order_book", async () => {
    const requestedUrls: string[] = [];
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.includes("/order_book")) {
        // Spot top bid is 4.20 XLM per 1 USDC; execution is 20 / 5 = 4.00 -> (4.2 - 4.0)/4.2 = 476 bps
        return jsonResponse({
          bids: [{ price: "4.2000000", price_r: { n: 21, d: 5 }, amount: "100.0000000" }],
          asks: [{ price: "4.2500000", price_r: { n: 17, d: 4 }, amount: "100.0000000" }],
        });
      }
      return jsonResponse({
        _embedded: {
          records: [
            {
              source_asset_type: "credit_alphanum4",
              source_asset_code: "USDC",
              source_asset_issuer:
                "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
              source_amount: "5.0000000",
              destination_asset_type: "native",
              destination_amount: "20.0000000",
              path: [],
            },
          ],
        },
      });
    };

    const quote = await getSwapQuote({
      sellAsset: "USDC",
      buyAsset: "XLM",
      sellAmountStroops: 50_000_000n,
      network: "testnet",
      maxSlippageBps: 50,
      fetchFn: mockFetch,
      nowUnixSeconds: 1_700_000_000,
    });

    assert.equal(requestedUrls.length, 2);
    assert.ok(requestedUrls[0].startsWith(`${STELLAR_TESTNET_HORIZON_URL}/paths/strict-send`));
    assert.ok(requestedUrls[1].startsWith(`${STELLAR_TESTNET_HORIZON_URL}/order_book`));
    assert.equal(quote.source, "horizon_sdex");
    assert.deepEqual(quote.routePath, ["USDC", "XLM"]);
    assert.equal(quote.expectedBuyStroops, 200_000_000n);
    assert.equal(quote.minBuyStroops, 199_000_000n);
    assert.equal(quote.priceImpactBps, 476);
  });

  it("gracefully sets priceImpactBps=0 when /order_book fails", async () => {
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("/order_book")) {
        return jsonResponse({ error: "not found" }, 404);
      }
      return jsonResponse({
        _embedded: {
          records: [
            {
              source_asset_type: "credit_alphanum4",
              source_asset_code: "USDC",
              source_asset_issuer:
                "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
              source_amount: "5.0000000",
              destination_asset_type: "native",
              destination_amount: "20.0000000",
              path: [],
            },
          ],
        },
      });
    };

    const quote = await getSwapQuote({
      sellAsset: "USDC",
      buyAsset: "XLM",
      sellAmountStroops: 50_000_000n,
      network: "testnet",
      fetchFn: mockFetch,
    });
    assert.equal(quote.priceImpactBps, 0);
  });

  it("falls back to Mainnet reference quote when Testnet USDC -> AQUA returns 0 paths", async () => {
    const requestedUrls: string[] = [];
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.startsWith(STELLAR_TESTNET_HORIZON_URL)) {
        return jsonResponse({ _embedded: { records: [] } });
      }
      return jsonResponse({
        _embedded: {
          records: [
            {
              source_asset_type: "credit_alphanum4",
              source_asset_code: "USDC",
              source_asset_issuer:
                "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN",
              source_amount: "2.0000000",
              destination_asset_type: "credit_alphanum4",
              destination_asset_code: "AQUA",
              destination_asset_issuer:
                "GBNZILSTVQZ4R7IKQDGHYGY2QXL5QOFJYQMXPKWRRM5PAV7Y4M67AQUA",
              destination_amount: "1000.0000000",
              path: [{ asset_type: "native" }],
            },
          ],
        },
      });
    };

    const quote = await getSwapQuote({
      sellAsset: "USDC",
      buyAsset: "AQUA",
      sellAmountStroops: 20_000_000n,
      network: "testnet",
      maxSlippageBps: 150,
      fetchFn: mockFetch,
    });

    assert.equal(requestedUrls.length, 2);
    assert.ok(requestedUrls[0].startsWith(STELLAR_TESTNET_HORIZON_URL));
    assert.ok(requestedUrls[1].startsWith(STELLAR_MAINNET_HORIZON_URL));
    assert.equal(quote.source, "mainnet_reference_quote");
    assert.equal(quote.horizonUrl, STELLAR_MAINNET_HORIZON_URL);
    assert.deepEqual(quote.routePath, ["USDC", "XLM", "AQUA"]);
    assert.equal(quote.expectedBuyStroops, 10_000_000_000n);
    assert.equal(quote.minBuyStroops, 9_850_000_000n);
  });

  it("throws a clear error when 0 paths exist on both Testnet and Mainnet", async () => {
    const mockFetch: typeof fetch = async () =>
      jsonResponse({ _embedded: { records: [] } });

    await assert.rejects(
      () =>
        getSwapQuote({
          sellAsset: "USDC",
          buyAsset: "AQUA",
          sellAmountStroops: 10_000_000n,
          network: "testnet",
          fetchFn: mockFetch,
        }),
      /No SDEX swap path found/,
    );
  });
});

describe("reconcileHorizonTransaction (mocked Horizon)", () => {
  it("extracts path_payment_strict_send operation details from Horizon", async () => {
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith("/operations?limit=100")) {
        return jsonResponse({
          _embedded: {
            records: [
              {
                type: "path_payment_strict_send",
                from: "GSRC",
                to: "GDST",
                source_asset_type: "credit_alphanum4",
                source_asset_code: "USDC",
                source_asset_issuer: "GISSUER",
                source_amount: "5.0000000",
                asset_type: "native",
                amount: "20.1234567",
                destination_min: "19.5000000",
                path: [],
              },
            ],
          },
        });
      }
      return jsonResponse({
        successful: true,
        ledger: 123456,
        fee_charged: "100",
        source_account: "GSRC",
        operation_count: 1,
      });
    };

    const res = await reconcileHorizonTransaction(
      "abc123",
      STELLAR_TESTNET_HORIZON_URL,
      { fetchFn: mockFetch },
    );

    assert.equal(res.status, "CONFIRMED");
    assert.equal(res.confirmed, true);
    assert.equal(res.ledgerSequence, 123456);
    assert.equal(res.feeCharged, "100");
    assert.equal(res.pathPayments.length, 1);
    assert.equal(res.pathPayments[0].sourceAsset, "USDC:GISSUER");
    assert.equal(res.pathPayments[0].sourceAmountStroops, "50000000");
    assert.equal(res.pathPayments[0].destAsset, "XLM");
    assert.equal(res.pathPayments[0].destAmountStroops, "201234567");
    assert.equal(res.pathPayments[0].destMinStroops, "195000000");
  });

  it("returns NOT_FOUND when Horizon returns 404", async () => {
    const mockFetch: typeof fetch = async () =>
      jsonResponse({ status: 404 }, 404);

    const res = await reconcileHorizonTransaction(
      "missing_tx",
      STELLAR_TESTNET_HORIZON_URL,
      { fetchFn: mockFetch },
    );

    assert.equal(res.status, "NOT_FOUND");
    assert.equal(res.confirmed, false);
    assert.equal(res.pathPayments.length, 0);
  });
});

describe("CANONICAL_ASSETS & SwapGuardPolicy encoding", () => {
  it("matches STELLAR_ASSETS.testnet.AQUA.issuer and uses canonical Mainnet AQUA issuer", () => {
    assert.equal(
      CANONICAL_ASSETS.testnet.AQUA.issuer,
      STELLAR_ASSETS.testnet.AQUA.issuer,
    );
    assert.equal(
      CANONICAL_ASSETS.testnet.AQUA.issuer,
      "GAHPYWLK6YRN7CVYZOO4H3VDRZ7PVF5UJGLZCSPAEIKJE2XSWF5LAGER",
    );
    assert.equal(
      CANONICAL_ASSETS.mainnet.AQUA.issuer,
      "GBNZILSTVQZ4R7IKQDGHYGY2QXL5QOFJYQMXPKWRRM5PAV7Y4M67AQUA",
    );
    assert.notEqual(
      CANONICAL_ASSETS.mainnet.AQUA.issuer,
      CANONICAL_ASSETS.testnet.AQUA.issuer,
    );

    const resolvedMainnetAqua = resolveSwapAsset("AQUA", "mainnet");
    assert.equal(
      resolvedMainnetAqua.canonical,
      "AQUA:GBNZILSTVQZ4R7IKQDGHYGY2QXL5QOFJYQMXPKWRRM5PAV7Y4M67AQUA",
    );
  });

  it("encodes SwapGuardAccountParams in canonical alphabetical ScMap key order", () => {
    const scVal = encodeSwapGuardInstallParam(50_000_000n, 100_000_000n, 17_280);
    assert.equal(scVal.type, "scvMap");
    const native = scValToNative(scVal) as Record<string, unknown>;
    assert.deepEqual(Object.keys(native), ["daily_cap", "max_per_tx", "period_ledgers"]);
    assert.equal(native.daily_cap, 100_000_000n);
    assert.equal(native.max_per_tx, 50_000_000n);
    assert.equal(native.period_ledgers, 17_280);
  });
});
