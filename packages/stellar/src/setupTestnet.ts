import "dotenv/config";
import { Keypair } from "@stellar/stellar-sdk";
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

async function main(): Promise<void> {
  const spendingLimitStroops = BigInt(
    process.env.SETUP_SPENDING_LIMIT_STROOPS ?? "20000000", // 2.0 XLM
  );
  const fundAmountStroops = BigInt(
    process.env.SETUP_FUND_AMOUNT_STROOPS ?? "100000000", // 10.0 XLM
  );
  const periodLedgers = Number(
    process.env.SETUP_PERIOD_LEDGERS ?? "17280", // ~1 day
  );

  console.log("=== EvidenceBudget Stellar Testnet Bootstrap ===");
  console.log(
    `Deploying disposable OZ v0.8.0 Smart Account (fund=${stroopsToDecimal(fundAmountStroops)} XLM, limit=${stroopsToDecimal(spendingLimitStroops)} XLM / ${periodLedgers} ledgers)...`,
  );

  const deployed = await deployDemoSmartAccount({
    fundAmountStroops,
    spendingLimitStroops,
    periodLedgers,
  });

  console.log("Creating and funding disposable Facilitator & Provider Payee accounts via Friendbot...");
  const facilitator = Keypair.random();
  const providerPayee = Keypair.random();
  await Promise.all([
    fundViaFriendbot(facilitator.publicKey()),
    fundViaFriendbot(providerPayee.publicKey()),
  ]);

  console.log("\n=== Deployment Verified on Stellar Testnet ===");
  console.log(`Smart Account:  ${deployed.smartAccountId}`);
  console.log(`  Explorer:     ${stellarContractUrl(deployed.smartAccountId)}`);
  console.log(`Deploy TX:      ${stellarTxUrl(deployed.deployTxHash)} (ledger ${deployed.deployLedger})`);
  console.log(`Fund TX:        ${stellarTxUrl(deployed.fundTxHash)} (ledger ${deployed.fundLedger})`);
  console.log(`Add Rule #1 TX: ${stellarTxUrl(deployed.addRuleTxHash)} (ledger ${deployed.addRuleLedger})`);
  console.log(`Initial Balance: ${stroopsToDecimal(deployed.initialBalanceStroops)} XLM (${deployed.initialBalanceStroops} stroops)`);

  console.log("\n# Copy the lines below into your local .env file (NEVER commit .env!):");
  console.log("----------------------------------------------------------------------");
  console.log(`STELLAR_NETWORK=${STELLAR_TESTNET.NETWORK_CAIP2}`);
  console.log(`STELLAR_RPC_URL=${STELLAR_TESTNET.RPC_URL}`);
  console.log(`STELLAR_HORIZON_URL=${STELLAR_TESTNET.HORIZON_URL}`);
  console.log(`PAYMENT_ASSET_CONTRACT_ID=${deployed.assetContractId}`);
  console.log(`PAYMENT_ASSET_SYMBOL=XLM`);
  console.log(`SMART_ACCOUNT_ID=${deployed.smartAccountId}`);
  console.log(`SMART_ACCOUNT_RULE_ID=${deployed.contextRuleId}`);
  console.log(`AGENT_SIGNER_SECRET=${deployed.agentSecret}`);
  console.log(`FACILITATOR_SIGNER_SECRET=${facilitator.secret()}`);
  console.log(`PROVIDER_PAYEE_ADDRESS=${providerPayee.publicKey()}`);
  console.log(`FACILITATOR_MAX_FEE_STROOPS=10000000`);
  console.log(`# Public reference (non-secret):`);
  console.log(`# SMART_ACCOUNT_ADMIN_PUBLIC_KEY=${deployed.adminPublicKey}`);
  console.log(`# SMART_ACCOUNT_AGENT_PUBLIC_KEY=${deployed.agentPublicKey}`);
  console.log(`# FACILITATOR_PUBLIC_KEY=${facilitator.publicKey()}`);
  console.log(`# SPENDING_LIMIT_STROOPS=${deployed.spendingLimitStroops}`);
  console.log(`# SPENDING_LIMIT_PERIOD_LEDGERS=${deployed.periodLedgers}`);
  console.log("----------------------------------------------------------------------");
}

main().catch((err) => {
  console.error("Testnet bootstrap failed:", err);
  process.exit(1);
});
