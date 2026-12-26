import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  Keypair,
  TransactionBuilder,
  nativeToScVal,
  rpc as StellarRpc,
  contract as StellarContract,
} from "@stellar/stellar-sdk";
import { decodeContractError } from "smart-account-kit";
import {
  STELLAR_TESTNET,
  stellarContractUrl,
  stellarTxUrl,
  stroopsToDecimal,
} from "@evidencebudget/shared";
import { getTokenBalance } from "./smartAccount.js";
import type { UsdcSetupState } from "./setupTestnetUsdc.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../..");
const SETUP_STATE_PATH = path.join(REPO_ROOT, ".usdc-setup.json");
const ENV_PATH = path.join(REPO_ROOT, ".env");

const MAX_SWEEP_STROOPS = 200_000_000n; // 20.0 USDC max sweep

function upsertEnvFile(
  envPath: string,
  updates: Record<string, string>,
): void {
  const existing = fs.existsSync(envPath)
    ? fs.readFileSync(envPath, "utf8")
    : "";
  const lines = existing.length > 0 ? existing.split(/\r?\n/) : [];
  // Remove trailing empty line caused by final newline so we don't accumulate blanks
  if (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }

  const remainingKeys = new Set(Object.keys(updates));
  const updatedLines = lines.map((line) => {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=/);
    if (match) {
      const key = match[1];
      if (Object.prototype.hasOwnProperty.call(updates, key)) {
        remainingKeys.delete(key);
        return `${key}=${updates[key]}`;
      }
    }
    return line;
  });

  for (const key of remainingKeys) {
    updatedLines.push(`${key}=${updates[key]}`);
  }

  fs.writeFileSync(envPath, `${updatedLines.join("\n")}\n`, "utf8");
}

async function main(): Promise<void> {
  if (!fs.existsSync(SETUP_STATE_PATH)) {
    throw new Error(
      `Missing ${SETUP_STATE_PATH}. Run "npm run setup:testnet:usdc" first.`,
    );
  }

  const setup = JSON.parse(
    fs.readFileSync(SETUP_STATE_PATH, "utf8"),
  ) as UsdcSetupState;

  const rpcUrl = process.env.STELLAR_RPC_URL ?? STELLAR_TESTNET.RPC_URL;
  const networkPassphrase = STELLAR_TESTNET.NETWORK_PASSPHRASE;
  const assetContractId =
    setup.assetContractId || STELLAR_TESTNET.USDC_SAC_CONTRACT_ID;
  const contextRuleId = setup.contextRuleId ?? 1;

  console.log("=== EvidenceBudget Testnet USDC Sweep ===");
  console.log(`Funding Account: ${setup.fundingPublicKey}`);
  console.log(`Smart Account:   ${setup.smartAccountId}`);
  console.log(`USDC SAC:        ${assetContractId}`);

  const fundingBalance = await getTokenBalance(
    assetContractId,
    setup.fundingPublicKey,
    { rpcUrl, networkPassphrase },
  );

  console.log(
    `Funding Account USDC balance: ${stroopsToDecimal(fundingBalance)} USDC (${fundingBalance.toString()} stroops)`,
  );

  if (fundingBalance <= 0n) {
    console.error("\nNo Testnet USDC found on the funding account yet.");
    console.error("1. Visit https://faucet.circle.com/ (choose Stellar Testnet)");
    console.error(`2. Send Testnet USDC to: ${setup.fundingPublicKey}`);
    console.error("3. Re-run: npm run sweep:usdc");
    process.exit(1);
  }

  const sweepAmount =
    fundingBalance > MAX_SWEEP_STROOPS ? MAX_SWEEP_STROOPS : fundingBalance;

  console.log(
    `Sweeping ${stroopsToDecimal(sweepAmount)} USDC (${sweepAmount.toString()} stroops) -> Smart Account ${setup.smartAccountId}...`,
  );

  const fundingKeypair = Keypair.fromSecret(setup.fundingSecret);
  const assembled = await StellarContract.AssembledTransaction.build({
    contractId: assetContractId,
    method: "transfer",
    args: [
      nativeToScVal(setup.fundingPublicKey, { type: "address" }),
      nativeToScVal(setup.smartAccountId, { type: "address" }),
      nativeToScVal(sweepAmount, { type: "i128" }),
    ],
    networkPassphrase,
    rpcUrl,
    publicKey: fundingKeypair.publicKey(),
    parseResultXdr: (res) => res,
  });

  if (
    !assembled.simulation ||
    !StellarRpc.Api.isSimulationSuccess(assembled.simulation)
  ) {
    const errText =
      (assembled.simulation as { error?: string } | undefined)?.error ??
      "Unknown simulation error";
    const decoded = decodeContractError(errText);
    throw new Error(
      `USDC sweep simulation failed: ${errText}${
        decoded
          ? ` [Decoded: ${decoded.family}.${decoded.contractErrorName} (#${decoded.contractCode})]`
          : ""
      }`,
    );
  }

  await assembled.sign({
    signTransaction: async (txXdr) => {
      const tx = TransactionBuilder.fromXdr(txXdr, networkPassphrase);
      tx.sign(fundingKeypair);
      return { signedTxXdr: tx.toXdr() };
    },
  });

  const sent = await assembled.send();
  const hash = sent.sendTransactionResponse?.hash ?? "";
  const resp = sent.getTransactionResponse;
  if (!resp || resp.status !== "SUCCESS") {
    throw new Error(
      `USDC sweep failed on-chain: status=${resp?.status ?? "UNKNOWN"}, hash=${hash}`,
    );
  }

  const newSmartAccountBalance = await getTokenBalance(
    assetContractId,
    setup.smartAccountId,
    { rpcUrl, networkPassphrase },
  );

  upsertEnvFile(ENV_PATH, {
    PAYMENT_ASSET_CONTRACT_ID: assetContractId,
    PAYMENT_ASSET_SYMBOL: "USDC",
    SMART_ACCOUNT_ID: setup.smartAccountId,
    SMART_ACCOUNT_RULE_ID: String(contextRuleId),
    AGENT_SIGNER_SECRET: setup.agentSecret,
    FACILITATOR_SIGNER_SECRET: setup.facilitatorSecret,
    PROVIDER_PAYEE_ADDRESS: setup.providerPayeePublicKey,
  });

  console.log("\n=== USDC Sweep Complete & .env Updated ===");
  console.log(`Sweep TX:               ${stellarTxUrl(hash)} (ledger ${resp.ledger})`);
  console.log(`Smart Account Explorer: ${stellarContractUrl(setup.smartAccountId)}`);
  console.log(
    `Smart Account Balance:  ${stroopsToDecimal(newSmartAccountBalance)} USDC (${newSmartAccountBalance.toString()} stroops)`,
  );
  console.log(`Provider Payee (G...):  ${setup.providerPayeePublicKey}`);
  console.log(`Facilitator (G...):     ${setup.facilitatorPublicKey}`);
  console.log(`Agent Signer (G...):    ${setup.agentPublicKey}`);
  console.log(`Updated .env at:        ${ENV_PATH} (existing LLM_*/PORT/DATABASE_PATH preserved)`);
}

main().catch((err) => {
  console.error("USDC sweep failed:", err);
  process.exit(1);
});
