import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  Asset,
  BASE_FEE,
  Horizon,
  Keypair,
  Operation,
  TransactionBuilder,
} from "@stellar/stellar-sdk";
import {
  STELLAR_TESTNET,
  stellarContractUrl,
  stellarTxUrl,
  stroopsToDecimal,
} from "@evidencebudget/shared";
import {
  deployDemoSmartAccount,
  fundViaFriendbot,
} from "./smartAccount.js";

export interface UsdcSetupState {
  smartAccountId: string;
  fundingPublicKey: string;
  fundingSecret: string;
  adminPublicKey: string;
  agentPublicKey: string;
  agentSecret: string;
  facilitatorPublicKey: string;
  facilitatorSecret: string;
  providerPayeePublicKey: string;
  assetContractId: string;
  contextRuleId: number;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../..");
const SETUP_STATE_PATH = path.join(REPO_ROOT, ".usdc-setup.json");

async function addUsdcTrustline(
  horizon: Horizon.Server,
  accountKeypair: Keypair,
  usdcAsset: Asset,
  networkPassphrase: string,
): Promise<string> {
  const account = await horizon.loadAccount(accountKeypair.publicKey());
  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase,
  })
    .addOperation(Operation.changeTrust({ asset: usdcAsset }))
    .setTimeout(60)
    .build();
  tx.sign(accountKeypair);
  const res = await horizon.submitTransaction(tx);
  return res.hash;
}

async function main(): Promise<void> {
  const rpcUrl = process.env.STELLAR_RPC_URL ?? STELLAR_TESTNET.RPC_URL;
  const horizonUrl =
    process.env.STELLAR_HORIZON_URL ?? STELLAR_TESTNET.HORIZON_URL;
  const networkPassphrase = STELLAR_TESTNET.NETWORK_PASSPHRASE;
  const spendingLimitStroops = 50_000_000n; // 5.0 USDC
  const periodLedgers = 17280; // ~1 day

  console.log("=== EvidenceBudget Stellar Testnet USDC Setup ===");
  console.log(
    "1. Generating 3 disposable Testnet keypairs (fundingAccount, facilitator, providerPayee)...",
  );

  const fundingAccount = Keypair.random();
  const facilitator = Keypair.random();
  const providerPayee = Keypair.random();

  console.log("2. Funding all 3 accounts with XLM via Friendbot...");
  await Promise.all([
    fundViaFriendbot(fundingAccount.publicKey()),
    fundViaFriendbot(facilitator.publicKey()),
    fundViaFriendbot(providerPayee.publicKey()),
  ]);

  console.log(
    "3. Submitting USDC trustline (changeTrust) on fundingAccount & providerPayee via Horizon Testnet...",
  );
  const horizon = new Horizon.Server(horizonUrl);
  const usdcAsset = new Asset("USDC", STELLAR_TESTNET.USDC_ISSUER_PUBLIC_KEY);
  const [fundingTrustTx, payeeTrustTx] = await Promise.all([
    addUsdcTrustline(horizon, fundingAccount, usdcAsset, networkPassphrase),
    addUsdcTrustline(horizon, providerPayee, usdcAsset, networkPassphrase),
  ]);
  console.log(`   Funding trustline TX: ${stellarTxUrl(fundingTrustTx)}`);
  console.log(`   Payee trustline TX:   ${stellarTxUrl(payeeTrustTx)}`);

  console.log(
    `4. Deploying OZ v0.8.0 Smart Account scoped to Testnet USDC SAC (SpendingLimit=${stroopsToDecimal(spendingLimitStroops)} USDC / ${periodLedgers} ledgers)...`,
  );
  const deployed = await deployDemoSmartAccount({
    rpcUrl,
    networkPassphrase,
    assetContractId: STELLAR_TESTNET.USDC_SAC_CONTRACT_ID,
    fundAmountStroops: 0n,
    spendingLimitStroops,
    periodLedgers,
    ruleName: "agent-usdc-budget",
    deployerKeypair: facilitator,
  });

  const setupState: UsdcSetupState = {
    smartAccountId: deployed.smartAccountId,
    fundingPublicKey: fundingAccount.publicKey(),
    fundingSecret: fundingAccount.secret(),
    adminPublicKey: deployed.adminPublicKey,
    agentPublicKey: deployed.agentPublicKey,
    agentSecret: deployed.agentSecret,
    facilitatorPublicKey: facilitator.publicKey(),
    facilitatorSecret: facilitator.secret(),
    providerPayeePublicKey: providerPayee.publicKey(),
    assetContractId: STELLAR_TESTNET.USDC_SAC_CONTRACT_ID,
    contextRuleId: deployed.contextRuleId,
  };

  fs.writeFileSync(
    SETUP_STATE_PATH,
    `${JSON.stringify(setupState, null, 2)}\n`,
    "utf8",
  );

  console.log("\n=== Stellar Testnet USDC Setup Ready ===");
  console.log(`Saved setup state to: ${SETUP_STATE_PATH} (gitignored)`);
  console.log(`Deploy TX:      ${stellarTxUrl(deployed.deployTxHash)} (ledger ${deployed.deployLedger})`);
  console.log(`Add Rule #1 TX: ${stellarTxUrl(deployed.addRuleTxHash)} (ledger ${deployed.addRuleLedger})`);
  console.log(`Smart Account Explorer: ${stellarContractUrl(deployed.smartAccountId)}`);
  console.log("");
  console.log("======================================================================");
  console.log(`CIRCLE FAUCET DEPOSIT ADDRESS (G...): ${setupState.fundingPublicKey}`);
  console.log(
    `Smart Account (C..., USDC SpendingLimit 5.0 USDC): ${setupState.smartAccountId}`,
  );
  console.log(
    `Provider Payee (G..., USDC trustline ready): ${setupState.providerPayeePublicKey}`,
  );
  console.log(`Facilitator (G..., XLM gas sponsor): ${setupState.facilitatorPublicKey}`);
  console.log(`Agent Signer (G..., delegated Ed25519): ${setupState.agentPublicKey}`);
  console.log("======================================================================");
  console.log("\nNext steps:");
  console.log("  1. Go to https://faucet.circle.com/");
  console.log("  2. Choose Stellar Testnet and paste:");
  console.log(`     ${setupState.fundingPublicKey}`);
  console.log("  3. After Circle sends Testnet USDC, run:");
  console.log("     npm run sweep:usdc");
}

main().catch((err) => {
  console.error("Testnet USDC setup failed:", err);
  process.exit(1);
});
