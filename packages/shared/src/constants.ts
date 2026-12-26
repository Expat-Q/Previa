import type { AssetRef, PolicyConfig, StellarNetwork } from "./types.js";

/**
 * Canonical Stellar Testnet & OpenZeppelin Smart Account v0.8.0 constants.
 * All verified live on Stellar Testnet on 2026-12-21.
 */
export const STELLAR_TESTNET = {
  NETWORK_CAIP2: "stellar:testnet",
  NETWORK_PASSPHRASE: "Test SDF Network ; September 2015",
  RPC_URL: "https://soroban-testnet.stellar.org",
  HORIZON_URL: "https://horizon-testnet.stellar.org",
  FRIENDBOT_URL: "https://friendbot.stellar.org",
  EXPLORER_TX_BASE: "https://stellar.expert/explorer/testnet/tx",
  EXPLORER_CONTRACT_BASE: "https://stellar.expert/explorer/testnet/contract",

  // Canonical OpenZeppelin stellar-accounts v0.8.0 Testnet deployments
  SMART_ACCOUNT_WASM_HASH:
    "c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1",
  AUTH_DIGEST_SCHEME: "preimage-v1" as const,
  ED25519_VERIFIER_CONTRACT_ID:
    "CAAVTMCBXEIBPR64EAASKFXERVPYFZA2JYP5A3BG6PESWEFUJX5IHKN4",
  WEBAUTHN_VERIFIER_CONTRACT_ID:
    "CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F",
  SPENDING_LIMIT_POLICY_CONTRACT_ID:
    "CC3CEYQAP6NPNFIYSWL5MVZRCPJZGWX4XO7WDEJOUVGO2FZX5OONYPA5",
  SWAP_GUARD_POLICY_CONTRACT_ID:
    "CBJZALG7S36FPI7RISUHVFUD46QYVONEJRFDTPQXBKUX5EPCAP3M7T5L",
  TESTNET_CLAWBACK_ISSUER:
    "GDYD5D2GMI2JAEVIWLI3QTQ2US76QIXWYMQ5MMR3ZGLFXZO32ARULUYD",

  // SEP-41 Token SAC contracts (7 decimals)
  XLM_SAC_CONTRACT_ID:
    "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC",
  USDC_SAC_CONTRACT_ID:
    "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA",
  USDC_ISSUER_PUBLIC_KEY:
    "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
} as const;

/** 1 token unit = 10,000,000 stroops (7 decimal places on Stellar). */
export const STROOPS_PER_UNIT = 10_000_000n;

/**
 * Parse a decimal string (e.g. "0.05", "1.25", "10") into integer stroops (bigint).
 * Avoids floating-point rounding errors entirely.
 */
export function decimalToStroops(value: string): bigint {
  const trimmed = value.trim();
  if (!/^\d+(\.\d{1,7})?$/.test(trimmed)) {
    throw new Error(`Invalid decimal token amount: "${value}"`);
  }
  const [whole, frac = ""] = trimmed.split(".");
  const paddedFrac = frac.padEnd(7, "0");
  return BigInt(whole) * STROOPS_PER_UNIT + BigInt(paddedFrac);
}

/**
 * Format integer stroops (bigint or numeric string) into a clean decimal string (e.g. "0.05").
 */
export function stroopsToDecimal(
  stroops: bigint | string,
  maxDecimals = 4,
): string {
  const val = typeof stroops === "string" ? BigInt(stroops) : stroops;
  const negative = val < 0n;
  const abs = negative ? -val : val;
  const whole = abs / STROOPS_PER_UNIT;
  const fracFull = (abs % STROOPS_PER_UNIT).toString().padStart(7, "0");
  const trimmed = fracFull.slice(0, maxDecimals).replace(/0+$/, "");
  const sign = negative ? "-" : "";
  return trimmed.length > 0 ? `${sign}${whole}.${trimmed}` : `${sign}${whole}`;
}

export function stellarTxUrl(
  txHash: string,
  network: StellarNetwork = "testnet",
): string {
  const net = network === "mainnet" ? "public" : "testnet";
  return `https://stellar.expert/explorer/${net}/tx/${txHash}`;
}

export function stellarContractUrl(
  contractId: string,
  network: StellarNetwork = "testnet",
): string {
  const net = network === "mainnet" ? "public" : "testnet";
  return `https://stellar.expert/explorer/${net}/contract/${contractId}`;
}

export const STELLAR_ASSETS: Record<
  StellarNetwork,
  Record<"XLM" | "USDC" | "AQUA", AssetRef>
> = {
  mainnet: {
    XLM: {
      code: "XLM",
      issuer: null,
      sacContractId: "CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA",
      network: "mainnet",
    },
    USDC: {
      code: "USDC",
      issuer: "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN",
      sacContractId: "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75",
      network: "mainnet",
    },
    AQUA: {
      code: "AQUA",
      issuer: "GBNZILSTVQZ4R7IKQDGHYGY2QXL5QOFJYQMXPKWRRM5PAV7Y4M67AQUA",
      sacContractId: "CAUIKL3IYGMERDRUN6YSCLWVAKIFG5Q4YJHUKM4S4NJZQIA3BAS6OJPK",
      network: "mainnet",
    },
  },
  testnet: {
    XLM: {
      code: "XLM",
      issuer: null,
      sacContractId: STELLAR_TESTNET.XLM_SAC_CONTRACT_ID,
      network: "testnet",
    },
    USDC: {
      code: "USDC",
      issuer: STELLAR_TESTNET.USDC_ISSUER_PUBLIC_KEY,
      sacContractId: STELLAR_TESTNET.USDC_SAC_CONTRACT_ID,
      network: "testnet",
    },
    AQUA: {
      code: "AQUA",
      issuer: "GAHPYWLK6YRN7CVYZOO4H3VDRZ7PVF5UJGLZCSPAEIKJE2XSWF5LAGER",
      sacContractId: "CDNVQW44C3HALYNVQ4SOBXY5EWYTGVYXX6JPESOLQDABJI5FC5LTRRUE",
      network: "testnet",
    },
  },
} as const;

export const DEFAULT_POLICY_CONFIG: Omit<PolicyConfig, "updatedAt"> = {
  id: "default",
  dailyCapStroops: "1000000000", // 100.00
  perTxCapStroops: "25000000", // 2.50
  humanApprovalThresholdStroops: "10000000", // 1.00
  maxSlippageBps: 200, // 2%
  blockClawbackAssets: true,
  requireVerifiedTomlForUnknown: false,
};
