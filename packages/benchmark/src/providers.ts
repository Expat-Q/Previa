import {
  type EvidenceProvider,
  STELLAR_TESTNET,
} from "@evidencebudget/shared";

export interface ProviderCatalogConfig {
  payeeAddress?: string;
  assetContractId?: string;
  network?: string;
  baseUrl?: string;
}

export const DEFAULT_BENCHMARK_PAYEE =
  "GCEVIDENCEBUDGETPROVIDER00000000000000000000000000000001";

/**
 * Create the 4 controlled supplier-verification evidence providers:
 *  1. provider-registry   (FREE, 0 stroops)
 *  2. provider-identity   (PAID, 0.05 tokens = 500,000 stroops)
 *  3. provider-compliance (PAID, 0.15 tokens = 1,500,000 stroops)
 *  4. provider-financial  (PAID, 0.40 tokens = 4,000,000 stroops)
 */
export function createDefaultProviders(
  config: ProviderCatalogConfig = {},
): EvidenceProvider[] {
  const payeeAddress = config.payeeAddress ?? DEFAULT_BENCHMARK_PAYEE;
  const assetContractId =
    config.assetContractId ?? STELLAR_TESTNET.XLM_SAC_CONTRACT_ID;
  const network = config.network ?? STELLAR_TESTNET.NETWORK_CAIP2;
  const baseUrl = (config.baseUrl ?? "http://localhost:4020").replace(/\/$/, "");

  return [
    {
      id: "provider-registry",
      name: "OpenRegistry Public Filings",
      endpoint: `${baseUrl}/providers/registry`,
      evidenceType: "registry",
      isFree: true,
      listedPriceStroops: "0",
      recipientAddress: payeeAddress,
      paymentAsset: assetContractId,
      network,
      trustStatus: "TRUSTED",
      reliabilityBps: 9_800,
      coverageBps: {
        registration: 9_500,
        identity: 2_500,
      },
    },
    {
      id: "provider-identity",
      name: "VeriCorp Director & UBO Identity",
      endpoint: `${baseUrl}/providers/identity`,
      evidenceType: "identity",
      isFree: false,
      listedPriceStroops: "500000",
      recipientAddress: payeeAddress,
      paymentAsset: assetContractId,
      network,
      trustStatus: "TRUSTED",
      reliabilityBps: 9_400,
      coverageBps: {
        identity: 9_000,
        sanctions_compliance: 2_000,
      },
    },
    {
      id: "provider-compliance",
      name: "GlobalWatch Sanctions & Compliance",
      endpoint: `${baseUrl}/providers/compliance`,
      evidenceType: "compliance",
      isFree: false,
      listedPriceStroops: "1500000",
      recipientAddress: payeeAddress,
      paymentAsset: assetContractId,
      network,
      trustStatus: "TRUSTED",
      reliabilityBps: 9_600,
      coverageBps: {
        sanctions_compliance: 9_500,
        identity: 2_000,
      },
    },
    {
      id: "provider-financial",
      name: "DeepLedger Audited Financial Health",
      endpoint: `${baseUrl}/providers/financial`,
      evidenceType: "financial",
      isFree: false,
      listedPriceStroops: "4000000",
      recipientAddress: payeeAddress,
      paymentAsset: assetContractId,
      network,
      trustStatus: "TRUSTED",
      reliabilityBps: 9_200,
      coverageBps: {
        financial_health: 9_500,
      },
    },
  ];
}

export const DEFAULT_PROVIDERS: EvidenceProvider[] = createDefaultProviders();
