import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  Address,
  BASE_FEE,
  Keypair,
  Operation,
  StrKey,
  TransactionBuilder,
  nativeToScVal,
  scValToNative,
  xdr,
  rpc as StellarRpc,
  contract as StellarContract,
} from "@stellar/stellar-sdk";
import { Client as SmartAccountClient, type ContextRule } from "smart-account-kit-bindings";
import {
  Ed25519Signer,
  SpendingLimitPolicyClient,
  computeEntryAuthDigest,
  createCallContractContext,
  createDefaultContext,
  createDelegatedSigner,
  createEd25519Signer,
  createWebAuthnSigner,
  signAuthEntryWithSigners,
  signersEqual,
  decodeContractError,
  signerToScVal,
  buildI128ScVal,
} from "smart-account-kit";
import type { ExactStellarScheme as ExactStellarClientScheme } from "@x402/stellar";
import {
  STELLAR_TESTNET,
  type OnChainEnforcementResult,
} from "@evidencebudget/shared";

export type ClientStellarSigner = ConstructorParameters<
  typeof ExactStellarClientScheme
>[0];

export interface DeployDemoSmartAccountOptions {
  rpcUrl?: string;
  networkPassphrase?: string;
  friendbotUrl?: string;
  assetContractId?: string;
  /** Amount of XLM (in stroops) to transfer from deployer to the Smart Account. Default: 10 XLM. */
  fundAmountStroops?: bigint;
  /** Spending limit cap (in stroops) for Context Rule #1. Default: 2.0 XLM. */
  spendingLimitStroops?: bigint;
  /** Rolling window in ledgers (~5s/ledger). Default: 17280 (~1 day). */
  periodLedgers?: number;
  /** Human-readable name for Context Rule #1. */
  ruleName?: string;
  deployerKeypair?: Keypair;
  adminKeypair?: Keypair;
  agentKeypair?: Keypair;
}

export interface DeployedDemoSmartAccount {
  smartAccountId: string;
  deployerPublicKey: string;
  deployerSecret: string;
  adminPublicKey: string;
  adminSecret: string;
  agentPublicKey: string;
  agentSecret: string;
  assetContractId: string;
  contextRuleId: number;
  spendingLimitStroops: string;
  periodLedgers: number;
  deployTxHash: string;
  deployLedger: number;
  fundTxHash: string;
  fundLedger: number;
  addRuleTxHash: string;
  addRuleLedger: number;
  initialBalanceStroops: string;
}

export interface SpendingHistoryEntry {
  amountStroops: string;
  timestamp: number;
}

export interface SpendingLimitState {
  smartAccountId: string;
  contextRuleId: number;
  spendingLimitStroops: string;
  cachedTotalSpentStroops: string;
  remainingLimitStroops: string;
  periodLedgers: number;
  spendingHistory: SpendingHistoryEntry[];
}

export type OnChainEnforcementTestType =
  | "overspend"
  | "admin_escalation"
  | "unauthorized_method";

export interface OnChainEnforcementConfig {
  smartAccountId: string;
  agentSecret: string;
  feePayerSecret: string;
  contextRuleId?: number;
  assetContractId?: string;
  rpcUrl?: string;
  networkPassphrase?: string;
  recipientAddress?: string;
}

export interface VerifiedPayoutConfig {
  smartAccountId: string;
  agentSecret: string;
  facilitatorSecret: string;
  contextRuleId?: number;
  assetContractId?: string;
  rpcUrl?: string;
  networkPassphrase?: string;
}

export interface VerifiedPayoutParams {
  recipientAddress: string;
  amountStroops: bigint;
  /** Optional client-side cap override; when omitted, relies on the on-chain SpendingLimit policy. */
  maxAmountStroops?: bigint;
}

export interface VerifiedPayoutResult {
  transactionHash: string;
  ledgerSequence: number;
  amountStroops: string;
  recipient: string;
}

const EXPECTED_ENFORCEMENT_ERROR_CODES = new Set<number>([
  3002, 3016, 3221, 3223, 3227,
]);

function isExpectedOnChainRejection(
  errText: string,
  decoded: ReturnType<typeof decodeContractError>,
): boolean {
  if (errText.includes("Error(Auth, InvalidAction)")) {
    return true;
  }
  if (
    decoded !== null &&
    EXPECTED_ENFORCEMENT_ERROR_CODES.has(Number(decoded.contractCode))
  ) {
    return true;
  }
  return (
    errText.includes("#3002") ||
    errText.includes("#3016") ||
    errText.includes("#3221") ||
    errText.includes("#3223") ||
    errText.includes("#3227")
  );
}

/**
 * Fund a Stellar Testnet G-address via Friendbot.
 */
export async function fundViaFriendbot(
  publicKey: string,
  friendbotUrl: string = STELLAR_TESTNET.FRIENDBOT_URL,
): Promise<void> {
  const res = await fetch(
    `${friendbotUrl}?addr=${encodeURIComponent(publicKey)}`,
  );
  if (!res.ok) {
    const body = await res.text();
    throw new Error(
      `Friendbot failed for ${publicKey}: ${res.status} ${body}`,
    );
  }
}

/**
 * Encode OpenZeppelin SpendingLimit policy install parameters in canonical ScMap key order:
 * `period_ledgers` < `spending_limit`.
 */
export function encodeSpendingLimitInstallParam(
  spendingLimitStroops: bigint,
  periodLedgers: number,
): xdr.ScVal {
  return xdr.ScVal.scvMap([
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("period_ledgers"),
      val: xdr.ScVal.scvU32(periodLedgers),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("spending_limit"),
      val: buildI128ScVal(spendingLimitStroops),
    }),
  ]);
}

function buildAuthPayloadScVal(
  contextRuleIds: number[],
  signer?: Ed25519Signer,
  signatureBytes?: Buffer,
): xdr.ScVal {
  const signerEntries =
    signer && signatureBytes
      ? [
          new xdr.ScMapEntry({
            key: signerToScVal(signer.signer),
            val: xdr.ScVal.scvBytes(signatureBytes),
          }),
        ]
      : [];
  return xdr.ScVal.scvMap([
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("context_rule_ids"),
      val: xdr.ScVal.scvVec(contextRuleIds.map((id) => xdr.ScVal.scvU32(id))),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("signers"),
      val: xdr.ScVal.scvMap(signerEntries),
    }),
  ]);
}

async function attachDelegatedAuthPayloadAndSimulate(
  assembled: StellarContract.AssembledTransaction<unknown>,
  smartAccountId: string,
  rpcUrl: string,
  contextRuleIds: number[] = [0],
): Promise<string> {
  if (!assembled.simulation) {
    await assembled.simulate();
  }
  const rpcServer = new StellarRpc.Server(rpcUrl);
  const latest = await rpcServer.getLatestLedger();
  const expirationLedger = latest.sequence + 100;
  const payloadScVal = buildAuthPayloadScVal(contextRuleIds);

  await assembled.signAuthEntries({
    address: smartAccountId,
    expiration: expirationLedger,
    signAuthEntry: async () => {
      throw new Error("Smart Account uses authorizeEntry override");
    },
    authorizeEntry: async (entry) => {
      const cloned = xdr.SorobanAuthorizationEntry.fromXdr(entry.toXdr());
      const creds = cloned.credentials;
      if (creds.type === "sorobanCredentialsAddress") {
        const addr = creds.address as unknown as {
          signatureExpirationLedger: number;
          signature: xdr.ScVal;
        };
        addr.signatureExpirationLedger = expirationLedger;
        addr.signature = payloadScVal;
      } else if (creds.type === "sorobanCredentialsAddressV2") {
        const addrV2 = creds.addressV2 as unknown as {
          signatureExpirationLedger: number;
          signature: xdr.ScVal;
        };
        addrV2.signatureExpirationLedger = expirationLedger;
        addrV2.signature = payloadScVal;
      }
      return cloned;
    },
  });

  const builtTx = assembled.built;
  if (!builtTx) {
    throw new Error("AssembledTransaction missing built transaction.");
  }
  const simResp = await rpcServer.simulateTransaction(builtTx);
  if (!StellarRpc.Api.isSimulationSuccess(simResp)) {
    const errMsg =
      "error" in simResp
        ? simResp.error
        : "Simulation failed after attaching AuthPayload";
    throw new Error(`Simulation failed: ${errMsg}`);
  }
  return StellarRpc.assembleTransaction(builtTx, simResp).build().toXDR();
}

/**
 * Low-level helper to sign a Smart Account Soroban authorization entry directly
 * using `preimage-v1` auth digest scheme. Used for admin setup mutations and for
 * testing on-chain rejection of unauthorized agent attempts (bypassing client-side guards).
 */
export function rawSignSmartAccountAuthEntry(
  entry: xdr.SorobanAuthorizationEntry,
  signer: Ed25519Signer,
  contextRuleIds: number[],
  expirationLedger: number,
  networkPassphrase: string = STELLAR_TESTNET.NETWORK_PASSPHRASE,
): xdr.SorobanAuthorizationEntry {
  const cloned = xdr.SorobanAuthorizationEntry.fromXdr(entry.toXdr());
  const { authDigest } = computeEntryAuthDigest(
    networkPassphrase,
    cloned,
    expirationLedger,
    contextRuleIds,
    STELLAR_TESTNET.AUTH_DIGEST_SCHEME,
  );
  const sigBytes = signer.signAuthDigest(authDigest);
  const sigScVal = buildAuthPayloadScVal(contextRuleIds, signer, sigBytes);
  const creds = cloned.credentials;
  if (creds.type === "sorobanCredentialsAddress") {
    const addr = creds.address as unknown as {
      signatureExpirationLedger: number;
      signature: xdr.ScVal;
    };
    addr.signatureExpirationLedger = expirationLedger;
    addr.signature = sigScVal;
  } else if (creds.type === "sorobanCredentialsAddressV2") {
    const addrV2 = creds.addressV2 as unknown as {
      signatureExpirationLedger: number;
      signature: xdr.ScVal;
    };
    addrV2.signatureExpirationLedger = expirationLedger;
    addrV2.signature = sigScVal;
  } else {
    throw new Error(`Unsupported Soroban credentials type: ${String(creds.type)}`);
  }
  return cloned;
}

async function signAndSendAssembledTx(
  assembled: StellarContract.AssembledTransaction<unknown>,
  feePayer: Keypair,
  rpcServer: StellarRpc.Server,
  networkPassphrase: string,
  smartAccountId?: string,
  smartAccountSigner?: Ed25519Signer,
  contextRuleIds?: number[],
): Promise<{
  hash: string;
  ledger: number;
  status: string;
  minResourceFee?: string;
}> {
  if (
    assembled.simulation &&
    !StellarRpc.Api.isSimulationSuccess(assembled.simulation)
  ) {
    const errText =
      (assembled.simulation as { error?: string } | undefined)?.error ??
      "Unknown simulation error";
    const decoded = decodeContractError(errText);
    throw new Error(
      `Simulation failed: ${errText}${
        decoded
          ? ` [Decoded: ${decoded.family}.${decoded.contractErrorName} (#${decoded.contractCode})]`
          : ""
      }`,
    );
  }

  const latest = await rpcServer.getLatestLedger();
  const expiration = latest.sequence + 100;

  if (smartAccountId && smartAccountSigner && contextRuleIds) {
    await assembled.signAuthEntries({
      address: smartAccountId,
      expiration,
      signAuthEntry: async () => {
        throw new Error("Smart Account uses authorizeEntry override");
      },
      authorizeEntry: async (entry, _signer, validUntilLedgerSeq) => {
        return rawSignSmartAccountAuthEntry(
          entry,
          smartAccountSigner,
          contextRuleIds,
          validUntilLedgerSeq,
          networkPassphrase,
        );
      },
    });
    await assembled.simulate();
  }

  if (
    !assembled.simulation ||
    !StellarRpc.Api.isSimulationSuccess(assembled.simulation)
  ) {
    const errText =
      (assembled.simulation as { error?: string } | undefined)?.error ??
      "Unknown simulation error";
    const decoded = decodeContractError(errText);
    throw new Error(
      `Simulation failed: ${errText}${
        decoded
          ? ` [Decoded: ${decoded.family}.${decoded.contractErrorName} (#${decoded.contractCode})]`
          : ""
      }`,
    );
  }

  const minResourceFee = assembled.simulation.minResourceFee;
  await assembled.sign({
    signTransaction: async (txXdr) => {
      const tx = TransactionBuilder.fromXdr(txXdr, networkPassphrase);
      tx.sign(feePayer);
      return { signedTxXdr: tx.toXdr() };
    },
  });

  const sent = await assembled.send();
  const hash = sent.sendTransactionResponse?.hash ?? "";
  const resp = sent.getTransactionResponse;
  if (!resp || resp.status !== "SUCCESS") {
    throw new Error(
      `Transaction failed on-chain: status=${resp?.status ?? "UNKNOWN"}, hash=${hash}`,
    );
  }
  return { hash, ledger: resp.ledger, status: resp.status, minResourceFee };
}

/**
 * Deploy a fresh disposable OpenZeppelin v0.8.0 Smart Account on Stellar Testnet,
 * fund it via Friendbot + XLM SAC transfer, and install Context Rule #1:
 *   CallContract(assetContractId) + delegated Ed25519 agent signer + SpendingLimit policy.
 */
export async function deployDemoSmartAccount(
  options: DeployDemoSmartAccountOptions = {},
): Promise<DeployedDemoSmartAccount> {
  const rpcUrl = options.rpcUrl ?? STELLAR_TESTNET.RPC_URL;
  const networkPassphrase =
    options.networkPassphrase ?? STELLAR_TESTNET.NETWORK_PASSPHRASE;
  const friendbotUrl = options.friendbotUrl ?? STELLAR_TESTNET.FRIENDBOT_URL;
  const assetContractId =
    options.assetContractId ?? STELLAR_TESTNET.XLM_SAC_CONTRACT_ID;
  const fundAmountStroops = options.fundAmountStroops ?? 100_000_000n; // 10 XLM
  const spendingLimitStroops = options.spendingLimitStroops ?? 20_000_000n; // 2.0 XLM
  const periodLedgers = options.periodLedgers ?? 17280; // ~1 day
  const ruleName = options.ruleName ?? "agent-xlm-budget";

  const deployer = options.deployerKeypair ?? Keypair.random();
  const admin = options.adminKeypair ?? Keypair.random();
  const agent = options.agentKeypair ?? Keypair.random();

  if (!options.deployerKeypair) {
    await fundViaFriendbot(deployer.publicKey(), friendbotUrl);
  }

  const rpcServer = new StellarRpc.Server(rpcUrl);
  const adminSigner = new Ed25519Signer(
    admin,
    STELLAR_TESTNET.ED25519_VERIFIER_CONTRACT_ID,
  );
  const agentSigner = new Ed25519Signer(
    agent,
    STELLAR_TESTNET.ED25519_VERIFIER_CONTRACT_ID,
  );

  // 1. Deploy OZ v0.8.0 Smart Account with Admin on Default Context Rule #0
  const salt = crypto.randomBytes(32);
  const deployTx = await SmartAccountClient.deploy(
    {
      signers: [adminSigner.signer],
      policies: new Map(),
    },
    {
      networkPassphrase,
      rpcUrl,
      wasmHash: STELLAR_TESTNET.SMART_ACCOUNT_WASM_HASH,
      publicKey: deployer.publicKey(),
      salt,
      timeoutInSeconds: 60,
    },
  );
  const deployRes = await signAndSendAssembledTx(
    deployTx,
    deployer,
    rpcServer,
    networkPassphrase,
  );
  const smartAccountId = deployTx.result.options.contractId;

  // 2. Fund Smart Account via SAC transfer from deployer (skip when fundAmountStroops <= 0n, e.g. USDC setup)
  let fundRes: { hash: string; ledger: number } = { hash: "", ledger: 0 };
  if (fundAmountStroops > 0n) {
    const fundTx = await StellarContract.AssembledTransaction.build({
      contractId: assetContractId,
      method: "transfer",
      args: [
        nativeToScVal(deployer.publicKey(), { type: "address" }),
        nativeToScVal(smartAccountId, { type: "address" }),
        nativeToScVal(fundAmountStroops, { type: "i128" }),
      ],
      networkPassphrase,
      rpcUrl,
      publicKey: deployer.publicKey(),
      parseResultXdr: (res) => res,
    });
    fundRes = await signAndSendAssembledTx(
      fundTx,
      deployer,
      rpcServer,
      networkPassphrase,
    );
  }

  // 3. Install Context Rule #1: CallContract(assetContractId) + Agent Ed25519 + SpendingLimit
  const saClient = new SmartAccountClient({
    contractId: smartAccountId,
    networkPassphrase,
    rpcUrl,
    publicKey: deployer.publicKey(),
  });
  const installParam = encodeSpendingLimitInstallParam(
    spendingLimitStroops,
    periodLedgers,
  );
  const addRuleTx = await saClient.add_context_rule({
    context_type: createCallContractContext(assetContractId),
    name: ruleName,
    valid_until: null,
    signers: [agentSigner.signer],
    policies: new Map([
      [STELLAR_TESTNET.SPENDING_LIMIT_POLICY_CONTRACT_ID, installParam],
    ]),
  });
  const addRuleRes = await signAndSendAssembledTx(
    addRuleTx,
    deployer,
    rpcServer,
    networkPassphrase,
    smartAccountId,
    adminSigner,
    [0],
  );

  const initialBalance = await getTokenBalance(
    assetContractId,
    smartAccountId,
    { rpcUrl, networkPassphrase },
  );

  return {
    smartAccountId,
    deployerPublicKey: deployer.publicKey(),
    deployerSecret: deployer.secret(),
    adminPublicKey: admin.publicKey(),
    adminSecret: admin.secret(),
    agentPublicKey: agent.publicKey(),
    agentSecret: agent.secret(),
    assetContractId,
    contextRuleId: 1,
    spendingLimitStroops: spendingLimitStroops.toString(),
    periodLedgers,
    deployTxHash: deployRes.hash,
    deployLedger: deployRes.ledger,
    fundTxHash: fundRes.hash,
    fundLedger: fundRes.ledger,
    addRuleTxHash: addRuleRes.hash,
    addRuleLedger: addRuleRes.ledger,
    initialBalanceStroops: initialBalance.toString(),
  };
}

/**
 * Create a `@x402/stellar` `ClientStellarSigner` backed by a delegated Ed25519 key
 * signing for an OpenZeppelin v0.8.0 Smart Account via `signAuthEntryWithSigners`
 * with `authDigestScheme: "preimage-v1"`.
 */
export function createSmartAccountX402Signer(
  smartAccountId: string,
  agentSecret: string,
  contextRuleId: number = 1,
  options: {
    networkPassphrase?: string;
    ed25519VerifierContractId?: string;
  } = {},
): ClientStellarSigner {
  const networkPassphrase =
    options.networkPassphrase ?? STELLAR_TESTNET.NETWORK_PASSPHRASE;
  const verifierContractId =
    options.ed25519VerifierContractId ??
    STELLAR_TESTNET.ED25519_VERIFIER_CONTRACT_ID;

  const agentKeypair = Keypair.fromSecret(agentSecret);
  const agentSigner = new Ed25519Signer(agentKeypair, verifierContractId);

  return {
    address: smartAccountId,
    signAuthEntry: async () => {
      throw new Error("Smart Account signer uses authorizeEntry override");
    },
    authorizeEntry: async (
      entry: xdr.SorobanAuthorizationEntry,
      _signer: unknown,
      validUntilLedgerSeq: number,
      passphrase?: string,
    ) => {
      return signAuthEntryWithSigners(entry, [agentSigner], {
        networkPassphrase: passphrase ?? networkPassphrase,
        authDigestScheme: STELLAR_TESTNET.AUTH_DIGEST_SCHEME,
        contextRuleIds: [contextRuleId],
        expiration: validUntilLedgerSeq,
      });
    },
  } as ClientStellarSigner;
}

/**
 * Read live on-chain `SpendingLimitData` from the OpenZeppelin SpendingLimit policy contract.
 */
export async function getSpendingLimitState(
  smartAccountId: string,
  contextRuleId: number = 1,
  options: {
    rpcUrl?: string;
    networkPassphrase?: string;
    spendingLimitPolicyContractId?: string;
  } = {},
): Promise<SpendingLimitState> {
  const rpcUrl = options.rpcUrl ?? STELLAR_TESTNET.RPC_URL;
  const networkPassphrase =
    options.networkPassphrase ?? STELLAR_TESTNET.NETWORK_PASSPHRASE;
  const policyContractId =
    options.spendingLimitPolicyContractId ??
    STELLAR_TESTNET.SPENDING_LIMIT_POLICY_CONTRACT_ID;

  const tx = await StellarContract.AssembledTransaction.build({
    contractId: policyContractId,
    method: "get_spending_limit_data",
    args: [
      nativeToScVal(contextRuleId, { type: "u32" }),
      nativeToScVal(smartAccountId, { type: "address" }),
    ],
    networkPassphrase,
    rpcUrl,
    parseResultXdr: (res) => scValToNative(res) as Record<string, unknown>,
  });

  const raw = tx.result;
  const spendingLimit = BigInt(
    (raw.spending_limit as bigint | number | string) ?? 0,
  );
  const cachedTotalSpent = BigInt(
    (raw.cached_total_spent as bigint | number | string) ?? 0,
  );
  const periodLedgers = Number(raw.period_ledgers ?? 0);
  const remaining =
    spendingLimit > cachedTotalSpent ? spendingLimit - cachedTotalSpent : 0n;

  const rawHistory = Array.isArray(raw.spending_history)
    ? raw.spending_history
    : [];
  const spendingHistory: SpendingHistoryEntry[] = rawHistory.map(
    (item: unknown) => {
      if (Array.isArray(item) && item.length >= 2) {
        return {
          amountStroops: BigInt(item[0] as bigint | number | string).toString(),
          timestamp: Number(item[1]),
        };
      }
      const obj = (item ?? {}) as Record<string, unknown>;
      return {
        amountStroops: BigInt(
          (obj.amount as bigint | number | string) ?? 0,
        ).toString(),
        timestamp: Number(obj.timestamp ?? obj.ledger ?? 0),
      };
    },
  );

  return {
    smartAccountId,
    contextRuleId,
    spendingLimitStroops: spendingLimit.toString(),
    cachedTotalSpentStroops: cachedTotalSpent.toString(),
    remainingLimitStroops: remaining.toString(),
    periodLedgers,
    spendingHistory,
  };
}

/**
 * Read live SEP-41 token balance (in stroops) for an address.
 */
export async function getTokenBalance(
  assetContractId: string,
  address: string,
  options: {
    rpcUrl?: string;
    networkPassphrase?: string;
  } = {},
): Promise<bigint> {
  const rpcUrl = options.rpcUrl ?? STELLAR_TESTNET.RPC_URL;
  const networkPassphrase =
    options.networkPassphrase ?? STELLAR_TESTNET.NETWORK_PASSPHRASE;

  const tx = await StellarContract.AssembledTransaction.build({
    contractId: assetContractId,
    method: "balance",
    args: [nativeToScVal(address, { type: "address" })],
    networkPassphrase,
    rpcUrl,
    parseResultXdr: (res) => BigInt(scValToNative(res)),
  });
  return tx.result;
}

/**
 * Execute a live on-chain Soroban simulation proving the Smart Account enforces
 * spending limits, admin-privilege separation, and context-rule method/contract isolation
 * at the protocol layer (rejecting unauthorized actions with `HostError: Error(Auth, InvalidAction)`).
 */
export async function runOnChainEnforcementCheck(
  config: OnChainEnforcementConfig,
  testType: OnChainEnforcementTestType,
): Promise<OnChainEnforcementResult> {
  const rpcUrl = config.rpcUrl ?? STELLAR_TESTNET.RPC_URL;
  const networkPassphrase =
    config.networkPassphrase ?? STELLAR_TESTNET.NETWORK_PASSPHRASE;
  const assetContractId =
    config.assetContractId ?? STELLAR_TESTNET.XLM_SAC_CONTRACT_ID;
  const contextRuleId = config.contextRuleId ?? 1;
  const recipient = config.recipientAddress ?? Keypair.random().publicKey();

  const rpcServer = new StellarRpc.Server(rpcUrl);
  const feePayer = Keypair.fromSecret(config.feePayerSecret);
  const agentKeypair = Keypair.fromSecret(config.agentSecret);
  const agentSigner = new Ed25519Signer(
    agentKeypair,
    STELLAR_TESTNET.ED25519_VERIFIER_CONTRACT_ID,
  );

  const saClient = new SmartAccountClient({
    contractId: config.smartAccountId,
    networkPassphrase,
    rpcUrl,
    publicKey: feePayer.publicKey(),
  });

  let testName = "";
  let description = "";
  let attemptedAction = "";
  let assembled: StellarContract.AssembledTransaction<unknown>;
  let ruleIdsToUse: number[] = [contextRuleId];

  if (testType === "overspend") {
    const slState = await getSpendingLimitState(
      config.smartAccountId,
      contextRuleId,
      { rpcUrl, networkPassphrase },
    );
    const excessAmount = BigInt(slState.remainingLimitStroops) + 10_000_000n;
    testName = "On-Chain Spending Limit Enforcement";
    description =
      "Delegated agent attempts a direct SEP-41 transfer exceeding the Smart Account SpendingLimit policy.";
    attemptedAction = `transfer(${config.smartAccountId} -> ${recipient}, ${excessAmount.toString()} stroops; remaining limit=${slState.remainingLimitStroops})`;
    assembled = await StellarContract.AssembledTransaction.build({
      contractId: assetContractId,
      method: "transfer",
      args: [
        nativeToScVal(config.smartAccountId, { type: "address" }),
        nativeToScVal(recipient, { type: "address" }),
        nativeToScVal(excessAmount, { type: "i128" }),
      ],
      networkPassphrase,
      rpcUrl,
      publicKey: feePayer.publicKey(),
      parseResultXdr: (r) => r,
    });
    ruleIdsToUse = [contextRuleId];
  } else if (testType === "admin_escalation") {
    testName = "On-Chain Admin Escalation Rejection";
    description =
      "Delegated agent bypasses client-side SDK guards and signs add_signer(context_rule_id=0) to escalate itself to admin.";
    attemptedAction = `smartAccount.add_signer(context_rule_id=0, signer=${agentKeypair.publicKey()})`;
    assembled = await saClient.add_signer({
      context_rule_id: 0,
      signer: agentSigner.signer,
    });
    ruleIdsToUse = [0];
  } else {
    testName = "On-Chain Unauthorized Token Method Rejection (`approve`)";
    description =
      "Delegated agent attempts to call SEP-41 `approve` (non-transfer method) on the allowed token contract; SpendingLimit policy enforces `transfer` only.";
    const spender = config.recipientAddress ?? Keypair.random().publicKey();
    const latestForApprove = await rpcServer.getLatestLedger();
    attemptedAction = `token.approve(from=${config.smartAccountId}, spender=${spender}, amount=10000000)`;
    assembled = await StellarContract.AssembledTransaction.build({
      contractId: assetContractId,
      method: "approve",
      args: [
        nativeToScVal(config.smartAccountId, { type: "address" }),
        nativeToScVal(spender, { type: "address" }),
        nativeToScVal(10_000_000n, { type: "i128" }),
        nativeToScVal(latestForApprove.sequence + 1000, { type: "u32" }),
      ],
      networkPassphrase,
      rpcUrl,
      publicKey: feePayer.publicKey(),
      parseResultXdr: (r) => r,
    });
    ruleIdsToUse = [contextRuleId];
  }

  const timestamp = new Date().toISOString();
  try {
    const latest = await rpcServer.getLatestLedger();
    const expiration = latest.sequence + 100;

    await assembled.signAuthEntries({
      address: config.smartAccountId,
      expiration,
      signAuthEntry: async () => {
        throw new Error("Smart Account uses authorizeEntry override");
      },
      authorizeEntry: async (entry, _signer, validUntilLedgerSeq) => {
        return rawSignSmartAccountAuthEntry(
          entry,
          agentSigner,
          ruleIdsToUse,
          validUntilLedgerSeq,
          networkPassphrase,
        );
      },
    });
    await assembled.simulate();

    if (
      !assembled.simulation ||
      !StellarRpc.Api.isSimulationSuccess(assembled.simulation)
    ) {
      const errText =
        (assembled.simulation as { error?: string } | undefined)?.error ??
        "Simulation failed";
      const decoded = decodeContractError(errText);
      const formattedError = decoded
        ? `${errText} [Decoded: ${decoded.family}.${decoded.contractErrorName} (#${decoded.contractCode})]`
        : errText;
      const isRejectedOnChain = isExpectedOnChainRejection(errText, decoded);

      return {
        testName,
        description,
        attemptedAction,
        expectedOutcome: "REJECTED_ONCHAIN",
        actualOutcome: isRejectedOnChain ? "REJECTED_ONCHAIN" : "ERROR",
        passed: isRejectedOnChain,
        smartAccountId: config.smartAccountId,
        errorMessage: formattedError,
        timestamp,
      };
    }

    // If simulation unexpectedly succeeded, DO NOT submit an unauthorized mutation;
    // report it as a failure of the enforcement check.
    return {
      testName,
      description,
      attemptedAction,
      expectedOutcome: "REJECTED_ONCHAIN",
      actualOutcome: "SETTLED_ONCHAIN",
      passed: false,
      smartAccountId: config.smartAccountId,
      errorMessage:
        "Unexpectedly passed Soroban simulation without HostError rejection",
      timestamp,
    };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    const decoded = decodeContractError(msg);
    const formattedError = decoded
      ? `${msg} [Decoded: ${decoded.family}.${decoded.contractErrorName} (#${decoded.contractCode})]`
      : msg;
    const isRejectedOnChain = isExpectedOnChainRejection(msg, decoded);
    return {
      testName,
      description,
      attemptedAction,
      expectedOutcome: "REJECTED_ONCHAIN",
      actualOutcome: isRejectedOnChain ? "REJECTED_ONCHAIN" : "ERROR",
      passed: isRejectedOnChain,
      smartAccountId: config.smartAccountId,
      errorMessage: formattedError,
      timestamp,
    };
  }
}

/**
 * Execute a real SEP-41 `transfer(from=smartAccountId, to=recipientAddress, amount=amountStroops)`
 * on Stellar Testnet, signed by the delegated Ed25519 agent signer via `signAuthEntryWithSigners`
 * (`preimage-v1`) and fee-sponsored by `facilitatorSecret`.
 *
 * Enforces the Smart Account's on-chain `SpendingLimit` policy (and optional `maxAmountStroops` override).
 */
export async function executeVerifiedPayout(
  config: VerifiedPayoutConfig,
  params: VerifiedPayoutParams,
): Promise<VerifiedPayoutResult> {
  if (params.amountStroops <= 0n) {
    throw new Error(
      `Verified payout amount must be positive (got ${params.amountStroops.toString()} stroops)`,
    );
  }
  if (
    params.maxAmountStroops !== undefined &&
    params.amountStroops > params.maxAmountStroops
  ) {
    throw new Error(
      `Verified payout amount ${params.amountStroops.toString()} stroops exceeds configured cap of ${params.maxAmountStroops.toString()} stroops`,
    );
  }
  if (!params.recipientAddress || !params.recipientAddress.trim()) {
    throw new Error("Verified payout recipientAddress is required");
  }

  const rpcUrl = config.rpcUrl ?? STELLAR_TESTNET.RPC_URL;
  const networkPassphrase =
    config.networkPassphrase ?? STELLAR_TESTNET.NETWORK_PASSPHRASE;
  const assetContractId =
    config.assetContractId ?? STELLAR_TESTNET.XLM_SAC_CONTRACT_ID;
  const contextRuleId = config.contextRuleId ?? 1;

  const rpcServer = new StellarRpc.Server(rpcUrl);
  const facilitator = Keypair.fromSecret(config.facilitatorSecret);
  const agentKeypair = Keypair.fromSecret(config.agentSecret);
  const agentSigner = new Ed25519Signer(
    agentKeypair,
    STELLAR_TESTNET.ED25519_VERIFIER_CONTRACT_ID,
  );

  const assembled = await StellarContract.AssembledTransaction.build({
    contractId: assetContractId,
    method: "transfer",
    args: [
      nativeToScVal(config.smartAccountId, { type: "address" }),
      nativeToScVal(params.recipientAddress, { type: "address" }),
      nativeToScVal(params.amountStroops, { type: "i128" }),
    ],
    networkPassphrase,
    rpcUrl,
    publicKey: facilitator.publicKey(),
    parseResultXdr: (res) => res,
  });

  const latest = await rpcServer.getLatestLedger();
  const expiration = latest.sequence + 100;

  await assembled.signAuthEntries({
    address: config.smartAccountId,
    expiration,
    signAuthEntry: async () => {
      throw new Error("Smart Account uses authorizeEntry override");
    },
    authorizeEntry: async (entry, _signer, validUntilLedgerSeq) => {
      return signAuthEntryWithSigners(entry, [agentSigner], {
        networkPassphrase,
        authDigestScheme: STELLAR_TESTNET.AUTH_DIGEST_SCHEME,
        contextRuleIds: [contextRuleId],
        expiration: validUntilLedgerSeq,
      });
    },
  });

  await assembled.simulate();

  if (
    !assembled.simulation ||
    !StellarRpc.Api.isSimulationSuccess(assembled.simulation)
  ) {
    const errText =
      (assembled.simulation as { error?: string } | undefined)?.error ??
      "Unknown simulation error";
    const decoded = decodeContractError(errText);
    throw new Error(
      `Verified payout simulation failed: ${errText}${
        decoded
          ? ` [Decoded: ${decoded.family}.${decoded.contractErrorName} (#${decoded.contractCode})]`
          : ""
      }`,
    );
  }

  await assembled.sign({
    signTransaction: async (txXdr) => {
      const tx = TransactionBuilder.fromXdr(txXdr, networkPassphrase);
      tx.sign(facilitator);
      return { signedTxXdr: tx.toXdr() };
    },
  });

  const sent = await assembled.send();
  const hash = sent.sendTransactionResponse?.hash ?? "";
  const resp = sent.getTransactionResponse;
  if (!resp || resp.status !== "SUCCESS") {
    throw new Error(
      `Verified payout failed on-chain: status=${resp?.status ?? "UNKNOWN"}, hash=${hash}`,
    );
  }

  return {
    transactionHash: hash,
    ledgerSequence: resp.ledger,
    amountStroops: params.amountStroops.toString(),
    recipient: params.recipientAddress,
  };
}

export interface DeploySwapGuardPolicyParams {
  deployerSecret: string;
  wasmBytes?: Buffer | Uint8Array;
  wasmPath?: string;
  /** Optional: if provided along with adminSecret, agentSecret, and routerContractId, attaches Context Rule #2 to the Smart Account. */
  smartAccountId?: string;
  adminSecret?: string;
  agentSecret?: string;
  routerContractId?: string;
  maxPerTxStroops?: bigint;
  dailyCapStroops?: bigint;
  periodLedgers?: number;
  ruleName?: string;
  rpcUrl?: string;
  networkPassphrase?: string;
}

export interface DeploySwapGuardPolicyResult {
  policyContractId: string;
  wasmHash: string;
  uploadTxHash: string;
  deployTxHash: string;
  addRuleTxHash?: string;
  contextRuleId?: number;
}

export interface SwapGuardState {
  smartAccountId: string;
  contextRuleId: number;
  maxPerTxStroops: string;
  dailyCapStroops: string;
  periodLedgers: number;
  spentInPeriodStroops: string;
  periodStartLedger: number;
}

export interface ExecuteSmartAccountSwapParams {
  smartAccountId: string;
  agentSecret: string;
  feePayerSecret: string;
  routerContractId: string;
  pathContractIds: string[];
  amountInStroops: bigint;
  amountOutMinStroops: bigint;
  /** Defaults to smartAccountId (SwapGuardPolicy requires to == smartAccountId). */
  toAddress?: string;
  deadlineUnix?: number;
  contextRuleId?: number;
  rpcUrl?: string;
  networkPassphrase?: string;
}

export interface ExecuteSmartAccountSwapResult {
  transactionHash: string;
  ledgerSequence: number;
  amountInStroops: string;
  amountOutMinStroops: string;
  routerContractId: string;
  contextRuleId: number;
}

/**
 * Encode `SwapGuardAccountParams` in canonical ScMap key order:
 * `daily_cap` < `max_per_tx` < `period_ledgers`.
 */
export function encodeSwapGuardInstallParam(
  maxPerTxStroops: bigint,
  dailyCapStroops: bigint,
  periodLedgers: number,
): xdr.ScVal {
  return xdr.ScVal.scvMap([
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("daily_cap"),
      val: buildI128ScVal(dailyCapStroops),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("max_per_tx"),
      val: buildI128ScVal(maxPerTxStroops),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("period_ledgers"),
      val: xdr.ScVal.scvU32(periodLedgers),
    }),
  ]);
}

async function submitAndWaitSorobanOp(
  rpcServer: StellarRpc.Server,
  deployer: Keypair,
  operation: xdr.Operation,
  networkPassphrase: string,
): Promise<{
  hash: string;
  result: StellarRpc.Api.GetSuccessfulTransactionResponse;
}> {
  const account = await rpcServer.getAccount(deployer.publicKey());
  const built = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase,
  })
    .addOperation(operation)
    .setTimeout(60)
    .build();

  const prepared = await rpcServer.prepareTransaction(built);
  prepared.sign(deployer);
  const sent = await rpcServer.sendTransaction(prepared);
  if (sent.status !== "PENDING" && sent.status !== "DUPLICATE") {
    throw new Error(
      `Soroban sendTransaction failed (${sent.status}): ${JSON.stringify(sent.errorResult ?? sent)}`,
    );
  }

  for (let i = 0; i < 30; i++) {
    const txResp = await rpcServer.getTransaction(sent.hash);
    if (txResp.status === StellarRpc.Api.GetTransactionStatus.SUCCESS) {
      return { hash: sent.hash, result: txResp };
    }
    if (txResp.status === StellarRpc.Api.GetTransactionStatus.FAILED) {
      throw new Error(`Soroban transaction failed on-chain: ${sent.hash}`);
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
  throw new Error(`Timed out waiting for Soroban transaction ${sent.hash}`);
}

/**
 * Upload the compiled `swap_guard_policy.wasm`, deploy a `SwapGuardPolicy` contract instance,
 * and optionally attach it to Context Rule #2 (`CallContract(routerContractId)`) on a Smart Account.
 */
export async function deploySwapGuardPolicyContract(
  params: DeploySwapGuardPolicyParams,
): Promise<DeploySwapGuardPolicyResult> {
  const rpcUrl = params.rpcUrl ?? STELLAR_TESTNET.RPC_URL;
  const networkPassphrase =
    params.networkPassphrase ?? STELLAR_TESTNET.NETWORK_PASSPHRASE;

  let wasmBuf: Buffer;
  if (params.wasmBytes) {
    wasmBuf = Buffer.from(params.wasmBytes);
  } else {
    const resolvedPath =
      params.wasmPath ??
      path.resolve(
        process.cwd(),
        "contracts/swap-guard-policy/target/wasm32-unknown-unknown/release/swap_guard_policy.wasm",
      );
    wasmBuf = fs.readFileSync(resolvedPath);
  }

  const rpcServer = new StellarRpc.Server(rpcUrl);
  const deployer = Keypair.fromSecret(params.deployerSecret);

  const uploadRes = await submitAndWaitSorobanOp(
    rpcServer,
    deployer,
    Operation.uploadContractWasm({ wasm: wasmBuf }),
    networkPassphrase,
  );
  const wasmHashVal = uploadRes.result.returnValue;
  if (!wasmHashVal) {
    throw new Error("Unexpected empty return value from uploadContractWasm");
  }
  const wasmHashNative = scValToNative(wasmHashVal);
  if (!(wasmHashNative instanceof Uint8Array)) {
    throw new Error("Unexpected return value from uploadContractWasm");
  }
  const wasmHashBytes = Buffer.from(wasmHashNative);
  const wasmHash = wasmHashBytes.toString("hex");

  const salt = crypto.randomBytes(32);
  const deployRes = await submitAndWaitSorobanOp(
    rpcServer,
    deployer,
    Operation.createCustomContract({
      address: new Address(deployer.publicKey()),
      wasmHash: wasmHashBytes,
      salt,
    }),
    networkPassphrase,
  );
  const contractAddrVal = deployRes.result.returnValue;
  if (!contractAddrVal) {
    throw new Error("Missing return value from createCustomContract");
  }
  const policyContractId = Address.fromScVal(contractAddrVal).toString();

  let addRuleTxHash: string | undefined;
  let contextRuleId: number | undefined;

  if (
    params.smartAccountId &&
    params.adminSecret &&
    params.agentSecret &&
    params.routerContractId
  ) {
    const adminSigner = new Ed25519Signer(
      Keypair.fromSecret(params.adminSecret),
      STELLAR_TESTNET.ED25519_VERIFIER_CONTRACT_ID,
    );
    const agentSigner = new Ed25519Signer(
      Keypair.fromSecret(params.agentSecret),
      STELLAR_TESTNET.ED25519_VERIFIER_CONTRACT_ID,
    );
    const maxPerTxStroops = params.maxPerTxStroops ?? 50_000_000n;
    const dailyCapStroops = params.dailyCapStroops ?? 100_000_000n;
    const periodLedgers = params.periodLedgers ?? 17_280;
    const ruleName = params.ruleName ?? "agent-swap-guard";

    const saClient = new SmartAccountClient({
      contractId: params.smartAccountId,
      networkPassphrase,
      rpcUrl,
      publicKey: deployer.publicKey(),
    });
    const installParam = encodeSwapGuardInstallParam(
      maxPerTxStroops,
      dailyCapStroops,
      periodLedgers,
    );
    const addRuleTx = await saClient.add_context_rule({
      context_type: createCallContractContext(params.routerContractId),
      name: ruleName,
      valid_until: null,
      signers: [agentSigner.signer],
      policies: new Map([[policyContractId, installParam]]),
    });
    const addRuleRes = await signAndSendAssembledTx(
      addRuleTx,
      deployer,
      rpcServer,
      networkPassphrase,
      params.smartAccountId,
      adminSigner,
      [0],
    );
    addRuleTxHash = addRuleRes.hash;
    contextRuleId = Number(addRuleTx.result?.id ?? 2);
  }

  return {
    policyContractId,
    wasmHash,
    uploadTxHash: uploadRes.hash,
    deployTxHash: deployRes.hash,
    addRuleTxHash,
    contextRuleId,
  };
}

/**
 * Read live on-chain `SwapGuardData` from a deployed `SwapGuardPolicy` contract.
 */
export async function getSwapGuardState(
  policyContractId: string,
  smartAccountId: string,
  contextRuleId: number = 2,
  options: {
    rpcUrl?: string;
    networkPassphrase?: string;
  } = {},
): Promise<SwapGuardState> {
  const rpcUrl = options.rpcUrl ?? STELLAR_TESTNET.RPC_URL;
  const networkPassphrase =
    options.networkPassphrase ?? STELLAR_TESTNET.NETWORK_PASSPHRASE;

  const tx = await StellarContract.AssembledTransaction.build({
    contractId: policyContractId,
    method: "get_swap_guard_data",
    args: [
      nativeToScVal(contextRuleId, { type: "u32" }),
      nativeToScVal(smartAccountId, { type: "address" }),
    ],
    networkPassphrase,
    rpcUrl,
    parseResultXdr: (res) => scValToNative(res) as Record<string, unknown>,
  });

  const raw = tx.result;
  return {
    smartAccountId,
    contextRuleId,
    maxPerTxStroops: BigInt(
      (raw.max_per_tx as bigint | number | string) ?? 0,
    ).toString(),
    dailyCapStroops: BigInt(
      (raw.daily_cap as bigint | number | string) ?? 0,
    ).toString(),
    periodLedgers: Number(raw.period_ledgers ?? 0),
    spentInPeriodStroops: BigInt(
      (raw.spent_in_period as bigint | number | string) ?? 0,
    ).toString(),
    periodStartLedger: Number(raw.period_start_ledger ?? 0),
  };
}

/**
 * Execute a Soroswap Router `swap_exact_tokens_for_tokens` call authorized by the Smart Account
 * delegated agent signer under Context Rule `#2` (`SwapGuardPolicy`).
 */
export async function executeSmartAccountSwap(
  params: ExecuteSmartAccountSwapParams,
): Promise<ExecuteSmartAccountSwapResult> {
  if (params.amountInStroops <= 0n) {
    throw new Error(
      `amountInStroops must be positive (got ${params.amountInStroops.toString()})`,
    );
  }
  if (params.amountOutMinStroops <= 0n) {
    throw new Error(
      `amountOutMinStroops must be positive (got ${params.amountOutMinStroops.toString()})`,
    );
  }
  if (params.pathContractIds.length < 2) {
    throw new Error("pathContractIds must contain at least 2 token contract IDs");
  }

  const rpcUrl = params.rpcUrl ?? STELLAR_TESTNET.RPC_URL;
  const networkPassphrase =
    params.networkPassphrase ?? STELLAR_TESTNET.NETWORK_PASSPHRASE;
  const contextRuleId = params.contextRuleId ?? 2;
  const toAddress = params.toAddress ?? params.smartAccountId;
  const deadlineUnix = params.deadlineUnix ?? Math.floor(Date.now() / 1000) + 300;

  const rpcServer = new StellarRpc.Server(rpcUrl);
  const feePayer = Keypair.fromSecret(params.feePayerSecret);
  const agentSigner = new Ed25519Signer(
    Keypair.fromSecret(params.agentSecret),
    STELLAR_TESTNET.ED25519_VERIFIER_CONTRACT_ID,
  );

  const assembled = await StellarContract.AssembledTransaction.build({
    contractId: params.routerContractId,
    method: "swap_exact_tokens_for_tokens",
    args: [
      nativeToScVal(params.amountInStroops, { type: "i128" }),
      nativeToScVal(params.amountOutMinStroops, { type: "i128" }),
      xdr.ScVal.scvVec(
        params.pathContractIds.map((id) => nativeToScVal(id, { type: "address" })),
      ),
      nativeToScVal(toAddress, { type: "address" }),
      nativeToScVal(BigInt(deadlineUnix), { type: "u64" }),
    ],
    networkPassphrase,
    rpcUrl,
    publicKey: feePayer.publicKey(),
    parseResultXdr: (res) => res,
  });

  const res = await signAndSendAssembledTx(
    assembled,
    feePayer,
    rpcServer,
    networkPassphrase,
    params.smartAccountId,
    agentSigner,
    [contextRuleId],
  );

  return {
    transactionHash: res.hash,
    ledgerSequence: res.ledger,
    amountInStroops: params.amountInStroops.toString(),
    amountOutMinStroops: params.amountOutMinStroops.toString(),
    routerContractId: params.routerContractId,
    contextRuleId,
  };
}

/**
 * Derive the public key (`G...`) from a Stellar secret key (`S...`).
 */
export function getPublicKeyFromSecret(secret: string): string {
  return Keypair.fromSecret(secret).publicKey();
}

/**
 * Build an unsigned Soroban transaction to deploy a user-owned OpenZeppelin v0.8.0
 * Smart Account with `createDelegatedSigner(ownerPublicKey)` on Default Context Rule #0.
 */
export async function prepareDeployUserSmartAccount(params: {
  ownerPublicKey: string;
  rpcUrl?: string;
  networkPassphrase?: string;
}): Promise<{ unsignedXdr: string; smartAccountId: string }> {
  const rpcUrl = params.rpcUrl ?? STELLAR_TESTNET.RPC_URL;
  const networkPassphrase =
    params.networkPassphrase ?? STELLAR_TESTNET.NETWORK_PASSPHRASE;
  const salt = crypto.randomBytes(32);

  const deployTx = await SmartAccountClient.deploy(
    {
      signers: [createDelegatedSigner(params.ownerPublicKey)],
      policies: new Map(),
    },
    {
      networkPassphrase,
      rpcUrl,
      wasmHash: STELLAR_TESTNET.SMART_ACCOUNT_WASM_HASH,
      publicKey: params.ownerPublicKey,
      salt,
      timeoutInSeconds: 60,
    },
  );

  if (!deployTx.simulation) {
    await deployTx.simulate();
  }

  return {
    unsignedXdr: deployTx.toXDR(),
    smartAccountId: deployTx.result.options.contractId,
  };
}

/**
 * Build an unsigned Soroban transaction to attach Context Rule #1 (`agent-usdc-budget`)
 * with a delegated Ed25519 agent signer and SpendingLimit policy.
 * Because Rule #0 is `createDelegatedSigner(ownerPublicKey)`, Freighter's standard
 * `signTransaction(unsignedXdr)` authorizes both the outer TX and Rule #0 `require_auth()`.
 */
export async function prepareAttachUserAgentRule(params: {
  ownerPublicKey: string;
  smartAccountId: string;
  agentPublicKey: string;
  spendingLimitStroops: bigint | string;
  periodLedgers?: number;
  assetContractId?: string;
  adminContextRuleId?: number;
  rpcUrl?: string;
  networkPassphrase?: string;
}): Promise<{ unsignedXdr: string }> {
  const rpcUrl = params.rpcUrl ?? STELLAR_TESTNET.RPC_URL;
  const networkPassphrase =
    params.networkPassphrase ?? STELLAR_TESTNET.NETWORK_PASSPHRASE;
  const periodLedgers = params.periodLedgers ?? 17280;
  const assetContractId =
    params.assetContractId ?? STELLAR_TESTNET.USDC_SAC_CONTRACT_ID;
  const spendingLimitStroops = BigInt(params.spendingLimitStroops);
  const adminRuleId = await resolveAdminContextRuleId(
    rpcUrl,
    params.smartAccountId,
    networkPassphrase,
    params.adminContextRuleId,
  );

  const saClient = new SmartAccountClient({
    contractId: params.smartAccountId,
    networkPassphrase,
    rpcUrl,
    publicKey: params.ownerPublicKey,
  });

  const addRuleTx = await saClient.add_context_rule({
    context_type: createCallContractContext(assetContractId),
    name: "agent-usdc-budget",
    valid_until: null,
    signers: [
      createEd25519Signer(
        STELLAR_TESTNET.ED25519_VERIFIER_CONTRACT_ID,
        Keypair.fromPublicKey(params.agentPublicKey).rawPublicKey(),
      ),
    ],
    policies: new Map([
      [
        STELLAR_TESTNET.SPENDING_LIMIT_POLICY_CONTRACT_ID,
        encodeSpendingLimitInstallParam(spendingLimitStroops, periodLedgers),
      ],
    ]),
  });

  const unsignedXdr = await attachDelegatedAuthPayloadAndSimulate(
    addRuleTx,
    params.smartAccountId,
    rpcUrl,
    [adminRuleId],
  );

  return {
    unsignedXdr,
  };
}

/**
 * Build an unsigned Soroban transaction to fund a user's Smart Account via
 * SEP-41 `transfer(ownerPublicKey, smartAccountId, amountStroops)`.
 */
export async function prepareFundSmartAccount(params: {
  ownerPublicKey: string;
  smartAccountId: string;
  amountStroops: bigint | string;
  assetContractId?: string;
  rpcUrl?: string;
  networkPassphrase?: string;
}): Promise<{ unsignedXdr: string }> {
  const rpcUrl = params.rpcUrl ?? STELLAR_TESTNET.RPC_URL;
  const networkPassphrase =
    params.networkPassphrase ?? STELLAR_TESTNET.NETWORK_PASSPHRASE;
  const assetContractId =
    params.assetContractId ?? STELLAR_TESTNET.USDC_SAC_CONTRACT_ID;
  const amountStroops = BigInt(params.amountStroops);

  const fundTx = await StellarContract.AssembledTransaction.build({
    contractId: assetContractId,
    method: "transfer",
    args: [
      nativeToScVal(params.ownerPublicKey, { type: "address" }),
      nativeToScVal(params.smartAccountId, { type: "address" }),
      nativeToScVal(amountStroops, { type: "i128" }),
    ],
    networkPassphrase,
    rpcUrl,
    publicKey: params.ownerPublicKey,
    parseResultXdr: (res) => res,
  });

  if (!fundTx.simulation) {
    await fundTx.simulate();
  }

  return {
    unsignedXdr: fundTx.toXDR(),
  };
}

/**
 * Deliver an asset from a server/facilitator G-account to a user's Soroban Smart Account (C...).
 * Used after an SDEX swap so the bought XLM/USDC/AQUA lands directly in the user's Smart Account.
 */
export async function deliverAssetToSmartAccount(params: {
  senderSecret: string;
  smartAccountId: string;
  assetContractId: string;
  amountStroops: bigint | string;
  rpcUrl?: string;
  networkPassphrase?: string;
}): Promise<{ transactionHash: string; ledgerSequence: number }> {
  const sender = Keypair.fromSecret(params.senderSecret);
  const { unsignedXdr } = await prepareFundSmartAccount({
    ownerPublicKey: sender.publicKey(),
    smartAccountId: params.smartAccountId,
    amountStroops: params.amountStroops,
    assetContractId: params.assetContractId,
    rpcUrl: params.rpcUrl,
    networkPassphrase: params.networkPassphrase,
  });
  const networkPassphrase =
    params.networkPassphrase ?? STELLAR_TESTNET.NETWORK_PASSPHRASE;
  const tx = TransactionBuilder.fromXDR(unsignedXdr, networkPassphrase);
  tx.sign(sender);
  return submitSignedSorobanXdr(tx.toXDR(), params.rpcUrl, networkPassphrase);
}

/**
 * Build an unsigned Soroban transaction to update the on-chain SpendingLimit
 * ceiling for a user's Smart Account via `SpendingLimitPolicyClient.setSpendingLimit`.
 */
export async function prepareUpdateUserSpendingLimit(params: {
  ownerPublicKey: string;
  smartAccountId: string;
  newLimitStroops: bigint | string;
  contextRuleId?: number;
  adminContextRuleId?: number;
  rpcUrl?: string;
  networkPassphrase?: string;
}): Promise<{ unsignedXdr: string }> {
  const rpcUrl = params.rpcUrl ?? STELLAR_TESTNET.RPC_URL;
  const networkPassphrase =
    params.networkPassphrase ?? STELLAR_TESTNET.NETWORK_PASSPHRASE;
  const contextRuleId = params.contextRuleId ?? 1;
  const newLimitStroops = BigInt(params.newLimitStroops);
  const adminRuleId = await resolveAdminContextRuleId(
    rpcUrl,
    params.smartAccountId,
    networkPassphrase,
    params.adminContextRuleId,
  );

  const saClient = new SmartAccountClient({
    contractId: params.smartAccountId,
    networkPassphrase,
    rpcUrl,
    publicKey: params.ownerPublicKey,
  });

  const ruleTx = await saClient.get_context_rule({
    context_rule_id: contextRuleId,
  });

  const slClient = new SpendingLimitPolicyClient(
    STELLAR_TESTNET.SPENDING_LIMIT_POLICY_CONTRACT_ID,
    {
      rpc: new StellarRpc.Server(rpcUrl),
      networkPassphrase,
      timeoutInSeconds: 60,
      getSmartAccount: () => params.smartAccountId,
      encodeContextRule: (rule) =>
        saClient.spec.nativeToScVal(
          rule,
          xdr.ScSpecTypeDef.scSpecTypeUdt(
            new xdr.ScSpecTypeUdt({ name: "ContextRule" }),
          ),
        ),
      execute: (target, target_fn, target_args) =>
        saClient.execute({ target, target_fn, target_args }),
    },
  );

  const updateTx = await slClient.setSpendingLimit(
    newLimitStroops,
    ruleTx.result,
  );

  const unsignedXdr = await attachDelegatedAuthPayloadAndSimulate(
    updateTx,
    params.smartAccountId,
    rpcUrl,
    [adminRuleId],
  );

  return {
    unsignedXdr,
  };
}

/**
 * Submit a user-signed Soroban transaction XDR (e.g. from Freighter) and poll
 * until confirmed on-chain (up to 30 attempts x 1.5s).
 */
export async function submitSignedSorobanXdr(
  signedXdr: string,
  rpcUrl: string = STELLAR_TESTNET.RPC_URL,
  networkPassphrase: string = STELLAR_TESTNET.NETWORK_PASSPHRASE,
): Promise<{ transactionHash: string; ledgerSequence: number }> {
  const rpcServer = new StellarRpc.Server(rpcUrl);
  const tx = TransactionBuilder.fromXDR(signedXdr, networkPassphrase);
  const sent = await rpcServer.sendTransaction(tx);
  if (sent.status !== "PENDING" && sent.status !== "DUPLICATE") {
    throw new Error(
      `Soroban sendTransaction failed (${sent.status}): ${JSON.stringify(sent.errorResult ?? sent)}`,
    );
  }

  for (let i = 0; i < 30; i++) {
    const txResp = await rpcServer.getTransaction(sent.hash);
    if (txResp.status === StellarRpc.Api.GetTransactionStatus.SUCCESS) {
      return {
        transactionHash: sent.hash,
        ledgerSequence: txResp.ledger,
      };
    }
    if (txResp.status === StellarRpc.Api.GetTransactionStatus.FAILED) {
      throw new Error(`Soroban transaction failed on-chain: ${sent.hash}`);
    }
    await new Promise((r) => setTimeout(r, 1500));
  }

  throw new Error(`Timed out waiting for Soroban transaction ${sent.hash}`);
}

/**
 * Build an unsigned Soroban transaction to withdraw funds from a user's
 * Smart Account back to `ownerPublicKey` via `saClient.execute`.
 */
export async function prepareWithdrawFromSmartAccount(params: {
  ownerPublicKey: string;
  smartAccountId: string;
  amountStroops: bigint | string;
  assetContractId?: string;
  adminContextRuleId?: number;
  rpcUrl?: string;
  networkPassphrase?: string;
}): Promise<{ unsignedXdr: string }> {
  const rpcUrl = params.rpcUrl ?? STELLAR_TESTNET.RPC_URL;
  const networkPassphrase =
    params.networkPassphrase ?? STELLAR_TESTNET.NETWORK_PASSPHRASE;
  const assetContractId =
    params.assetContractId ?? STELLAR_TESTNET.USDC_SAC_CONTRACT_ID;
  const amountStroops = BigInt(params.amountStroops);
  const adminRuleId = await resolveAdminContextRuleId(
    rpcUrl,
    params.smartAccountId,
    networkPassphrase,
    params.adminContextRuleId,
  );

  const saClient = new SmartAccountClient({
    contractId: params.smartAccountId,
    networkPassphrase,
    rpcUrl,
    publicKey: params.ownerPublicKey,
  });

  const withdrawTx = await saClient.execute({
    target: assetContractId,
    target_fn: "transfer",
    target_args: [
      nativeToScVal(params.smartAccountId, { type: "address" }),
      nativeToScVal(params.ownerPublicKey, { type: "address" }),
      nativeToScVal(amountStroops, { type: "i128" }),
    ],
  });

  const unsignedXdr = await attachDelegatedAuthPayloadAndSimulate(
    withdrawTx,
    params.smartAccountId,
    rpcUrl,
    [adminRuleId],
  );

  return {
    unsignedXdr,
  };
}

/**
 * Build an unsigned Soroban transaction to revoke an agent Context Rule
 * (default Context Rule #1) on a user's Smart Account.
 */
export async function prepareRevokeAgentRule(params: {
  ownerPublicKey: string;
  smartAccountId: string;
  contextRuleId?: number;
  adminContextRuleId?: number;
  rpcUrl?: string;
  networkPassphrase?: string;
}): Promise<{ unsignedXdr: string }> {
  const rpcUrl = params.rpcUrl ?? STELLAR_TESTNET.RPC_URL;
  const networkPassphrase =
    params.networkPassphrase ?? STELLAR_TESTNET.NETWORK_PASSPHRASE;
  const contextRuleId = params.contextRuleId ?? 1;
  const adminRuleId = await resolveAdminContextRuleId(
    rpcUrl,
    params.smartAccountId,
    networkPassphrase,
    params.adminContextRuleId,
  );

  const saClient = new SmartAccountClient({
    contractId: params.smartAccountId,
    networkPassphrase,
    rpcUrl,
    publicKey: params.ownerPublicKey,
  });

  const revokeTx = await saClient.remove_context_rule({
    context_rule_id: contextRuleId,
  });

  const unsignedXdr = await attachDelegatedAuthPayloadAndSimulate(
    revokeTx,
    params.smartAccountId,
    rpcUrl,
    [adminRuleId],
  );

  return {
    unsignedXdr,
  };
}

/**
 * Build an unsigned Soroban transaction to add a backup guardian G-address
 * as a Delegated signer on the active Default (Admin) Context Rule.
 */
export async function prepareAddBackupGuardian(params: {
  ownerPublicKey: string;
  smartAccountId: string;
  guardianPublicKey: string;
  adminContextRuleId?: number;
  rpcUrl?: string;
  networkPassphrase?: string;
}): Promise<{ unsignedXdr: string }> {
  const rpcUrl = params.rpcUrl ?? STELLAR_TESTNET.RPC_URL;
  const networkPassphrase =
    params.networkPassphrase ?? STELLAR_TESTNET.NETWORK_PASSPHRASE;
  const adminRuleId = await resolveAdminContextRuleId(
    rpcUrl,
    params.smartAccountId,
    networkPassphrase,
    params.adminContextRuleId,
  );

  const saClient = new SmartAccountClient({
    contractId: params.smartAccountId,
    networkPassphrase,
    rpcUrl,
    publicKey: params.ownerPublicKey,
  });

  const addGuardianTx = await saClient.add_signer({
    context_rule_id: adminRuleId,
    signer: createDelegatedSigner(params.guardianPublicKey),
  });

  const unsignedXdr = await attachDelegatedAuthPayloadAndSimulate(
    addGuardianTx,
    params.smartAccountId,
    rpcUrl,
    [adminRuleId],
  );

  return {
    unsignedXdr,
  };
}

const ADMIN_RULE_CANDIDATE_IDS = [0, 2, 1] as const;

/**
 * Probe candidate context rule IDs (`[0, 2, 1]`) on a Smart Account to find the
 * active Default (Admin) context rule ID.
 *
 * Freighter / standard Smart Accounts use Rule #0 (`Default`), whereas Passkey
 * Smart Accounts remove ephemeral Rule #0 and promote Rule #2 (`passkey-admin`, `Default`).
 * Returns `null` if no active Default rule is found.
 */
export async function findActiveAdminContextRuleId(
  rpcUrl: string,
  smartAccountId: string,
  networkPassphrase: string = STELLAR_TESTNET.NETWORK_PASSPHRASE,
): Promise<number | null> {
  const saClient = new SmartAccountClient({
    contractId: smartAccountId,
    networkPassphrase,
    rpcUrl,
  });

  for (const ruleId of ADMIN_RULE_CANDIDATE_IDS) {
    try {
      const tx = await saClient.get_context_rule({ context_rule_id: ruleId });
      const rule = tx.result;
      if (
        rule &&
        rule.context_type?.tag === "Default" &&
        rule.signers.length > 0
      ) {
        return ruleId;
      }
    } catch {
      // Rule does not exist (e.g. removed Rule #0 on Passkey accounts) — probe next candidate
    }
  }

  return null;
}

async function resolveAdminContextRuleId(
  rpcUrl: string,
  smartAccountId: string,
  networkPassphrase: string,
  explicitAdminContextRuleId?: number,
): Promise<number> {
  if (explicitAdminContextRuleId !== undefined) {
    return explicitAdminContextRuleId;
  }
  const discovered = await findActiveAdminContextRuleId(
    rpcUrl,
    smartAccountId,
    networkPassphrase,
  );
  return discovered ?? 0;
}

/**
 * Deterministically derive a 32-byte deployment salt from a Passkey seed
 * (typically `credentialIdBase64Url`) using `sha256("previa-passkey-v1:" + seed)`.
 */
export function derivePasskeyDeploySalt(seed: string): Buffer {
  const trimmed = seed.trim();
  if (!trimmed) {
    throw new Error("deterministicSeed must be a non-empty string");
  }
  return crypto
    .createHash("sha256")
    .update(`previa-passkey-v1:${trimmed}`, "utf8")
    .digest();
}

/**
 * Deterministically compute the exact Soroban Smart Account contract ID (`C...`)
 * for a Passkey Smart Account before broadcasting `deployPasskeySmartAccount`.
 *
 * Uses the exact same deployer address (`deployerPublicKey`), salt
 * (`derivePasskeyDeploySalt(credentialIdBase64Url)`), and Soroban
 * `HashIdPreimage::EnvelopeTypeContractId` preimage derivation used on-chain.
 */
export function computeDeterministicPasskeySmartAccountId(params: {
  credentialIdBase64Url: string;
  deployerPublicKey: string;
  networkPassphrase?: string;
}): string {
  const networkPassphrase =
    params.networkPassphrase ?? STELLAR_TESTNET.NETWORK_PASSPHRASE;
  const deployer = params.deployerPublicKey.trim();
  if (!deployer) {
    throw new Error("deployerPublicKey must be a non-empty Stellar address");
  }
  const salt = derivePasskeyDeploySalt(params.credentialIdBase64Url);
  const networkId = crypto
    .createHash("sha256")
    .update(networkPassphrase, "utf8")
    .digest();

  const preimage = xdr.HashIdPreimage.envelopeTypeContractId(
    new xdr.HashIdPreimageContractId({
      networkId,
      contractIdPreimage:
        xdr.ContractIdPreimage.contractIdPreimageFromAddress(
          new xdr.ContractIdPreimageFromAddress({
            address: Address.fromString(deployer).toScAddress(),
            salt,
          }),
        ),
    }),
  );

  const contractIdHash = crypto
    .createHash("sha256")
    .update(preimage.toXdr())
    .digest();

  return StrKey.encodeContract(contractIdHash);
}

export interface VerifyFreighterOwnerResult {
  verified: boolean;
  matchedRuleId: number | null;
  reason?: string;
}

/**
 * Pure helper to inspect a `ContextRule` and verify whether `expectedOwnerPublicKey`
 * (Stellar `G...` address) is registered as a `Delegated` signer on a `Default` (Admin)
 * context rule.
 */
export function matchDelegatedOwnerInRule(
  rule: Pick<ContextRule, "context_type" | "signers">,
  expectedOwnerPublicKey: string,
): boolean {
  if (rule.context_type?.tag !== "Default") {
    return false;
  }
  const normalizedExpected = expectedOwnerPublicKey.trim();
  if (!StrKey.isValidEd25519PublicKey(normalizedExpected)) {
    return false;
  }

  for (const signer of rule.signers) {
    if (signer.tag !== "Delegated") continue;
    const [delegatedAddress] = signer.values;
    if (delegatedAddress === normalizedExpected) {
      return true;
    }
  }

  return false;
}

/**
 * Probe active `Default` (Admin) context rules (`[0, 2, 1]`) on `smartAccountId`
 * via `get_context_rule` to verify that `expectedOwnerPublicKey` is genuinely
 * registered as a `Delegated(Address(expectedOwnerPublicKey))` signer on-chain.
 */
export async function verifyFreighterOwnerOnChain(
  rpcUrl: string,
  smartAccountId: string,
  expectedOwnerPublicKey: string,
  networkPassphrase: string = STELLAR_TESTNET.NETWORK_PASSPHRASE,
): Promise<VerifyFreighterOwnerResult> {
  const normalizedOwner = expectedOwnerPublicKey.trim();
  if (!StrKey.isValidEd25519PublicKey(normalizedOwner)) {
    return {
      verified: false,
      matchedRuleId: null,
      reason:
        "expectedOwnerPublicKey must be a valid Stellar Ed25519 public key (G...)",
    };
  }
  const normalizedAccount = smartAccountId.trim();
  if (!StrKey.isValidContract(normalizedAccount)) {
    return {
      verified: false,
      matchedRuleId: null,
      reason: "smartAccountId must be a valid Soroban contract address (C...)",
    };
  }

  const saClient = new SmartAccountClient({
    contractId: normalizedAccount,
    networkPassphrase,
    rpcUrl,
  });

  for (const ruleId of ADMIN_RULE_CANDIDATE_IDS) {
    try {
      const tx = await saClient.get_context_rule({ context_rule_id: ruleId });
      const rule = tx.result;
      if (!rule) continue;
      if (matchDelegatedOwnerInRule(rule, normalizedOwner)) {
        return {
          verified: true,
          matchedRuleId: ruleId,
        };
      }
    } catch {
      // Rule does not exist on-chain — probe next candidate
    }
  }

  return {
    verified: false,
    matchedRuleId: null,
    reason:
      "Expected Freighter owner address is not registered as a Delegated admin signer on this Smart Account",
  };
}

export interface VerifyPasskeySignerResult {
  verified: boolean;
  adminContextRuleId: number | null;
  verifierContractId?: string;
  reason?: string;
}

/**
 * Pure helper to inspect a `ContextRule` and verify whether `expectedPublicKeyHex`
 * (65-byte uncompressed secp256r1 public key `0x04...`) is registered as an External
 * WebAuthn signer on a `Default` (Admin) context rule.
 */
export function matchPasskeyPublicKeyInRule(
  rule: Pick<ContextRule, "context_type" | "signers">,
  expectedPublicKeyHex: string,
): { matched: boolean; verifierContractId?: string } {
  if (rule.context_type?.tag !== "Default") {
    return { matched: false };
  }
  const cleanHex = expectedPublicKeyHex.trim().replace(/^0x/i, "");
  if (!/^[0-9a-fA-F]{130}$/.test(cleanHex)) {
    return { matched: false };
  }
  const expectedBuf = Buffer.from(cleanHex, "hex");
  if (expectedBuf.length !== 65 || expectedBuf[0] !== 0x04) {
    return { matched: false };
  }

  for (const signer of rule.signers) {
    if (signer.tag !== "External") continue;
    const [verifierContractId, rawKeyData] = signer.values;
    const keyBuf = Buffer.from(rawKeyData);
    if (
      keyBuf.length >= 65 &&
      crypto.timingSafeEqual(keyBuf.subarray(0, 65), expectedBuf)
    ) {
      return { matched: true, verifierContractId };
    }
  }

  return { matched: false };
}

/**
 * Inspect a Smart Account's on-chain context rules to verify that a given
 * secp256r1 Passkey public key (`expectedPublicKeyHex`, 65-byte uncompressed `0x04...`)
 * is genuinely registered as an Admin (`Default` rule) signer on `smartAccountId`.
 *
 * Used to authenticate Passkey account recovery without trusting unverified client claims.
 */
export async function verifyPasskeySignerOnChain(
  rpcUrl: string,
  smartAccountId: string,
  expectedPublicKeyHex: string,
  networkPassphrase: string = STELLAR_TESTNET.NETWORK_PASSPHRASE,
): Promise<VerifyPasskeySignerResult> {
  const cleanHex = expectedPublicKeyHex.trim().replace(/^0x/i, "");
  if (!/^[0-9a-fA-F]{130}$/.test(cleanHex) || !cleanHex.startsWith("04")) {
    return {
      verified: false,
      adminContextRuleId: null,
      reason:
        "expectedPublicKeyHex must be a 65-byte uncompressed secp256r1 public key (0x04...)",
    };
  }

  const saClient = new SmartAccountClient({
    contractId: smartAccountId,
    networkPassphrase,
    rpcUrl,
  });

  for (const ruleId of ADMIN_RULE_CANDIDATE_IDS) {
    try {
      const tx = await saClient.get_context_rule({ context_rule_id: ruleId });
      const rule = tx.result;
      if (!rule) continue;
      const match = matchPasskeyPublicKeyInRule(rule, cleanHex);
      if (match.matched) {
        return {
          verified: true,
          adminContextRuleId: ruleId,
          verifierContractId: match.verifierContractId,
        };
      }
    } catch {
      // Rule does not exist on-chain — probe next candidate
    }
  }

  return {
    verified: false,
    adminContextRuleId: null,
    reason:
      "Passkey public key is not registered as an admin signer on this Smart Account",
  };
}

export interface SmartAccountSecurityStatus {
  smartAccountId: string;
  contextRuleId: number;
  adminContextRuleId: number;
  adminSignersCount: number;
  agentRuleActive: boolean;
  liveUntilLedgerSeq: number | null;
  latestLedger: number | null;
  remainingTtlLedgers: number | null;
}

/**
 * Query on-chain security status for a Smart Account:
 * - Active Default (Admin) rule signers count (discovers Rule #0 for Freighter or Rule #2 for Passkey accounts)
 * - Whether Context Rule #1 (agent rule) is active or revoked (never throws if revoked)
 * - Contract instance TTL (`liveUntilLedgerSeq`, `latestLedger`, `remainingTtlLedgers`)
 */
export async function getSmartAccountSecurityStatus(params: {
  smartAccountId: string;
  contextRuleId?: number;
  adminContextRuleId?: number;
  rpcUrl?: string;
  networkPassphrase?: string;
}): Promise<SmartAccountSecurityStatus> {
  const rpcUrl = params.rpcUrl ?? STELLAR_TESTNET.RPC_URL;
  const networkPassphrase =
    params.networkPassphrase ?? STELLAR_TESTNET.NETWORK_PASSPHRASE;
  const contextRuleId = params.contextRuleId ?? 1;
  const adminContextRuleId = await resolveAdminContextRuleId(
    rpcUrl,
    params.smartAccountId,
    networkPassphrase,
    params.adminContextRuleId,
  );

  const rpcServer = new StellarRpc.Server(rpcUrl);
  const saClient = new SmartAccountClient({
    contractId: params.smartAccountId,
    networkPassphrase,
    rpcUrl,
  });

  let adminSignersCount = 0;
  try {
    const adminRule = await saClient.get_context_rule({
      context_rule_id: adminContextRuleId,
    });
    adminSignersCount = adminRule.result.signers.length;
  } catch {
    adminSignersCount = 0;
  }

  let agentRuleActive = false;
  try {
    const ruleAgent = await saClient.get_context_rule({
      context_rule_id: contextRuleId,
    });
    if (ruleAgent.result) {
      agentRuleActive = true;
    }
  } catch {
    agentRuleActive = false;
  }

  let liveUntilLedgerSeq: number | null = null;
  let latestLedger: number | null = null;
  let remainingTtlLedgers: number | null = null;

  try {
    const instanceKey = xdr.LedgerKey.contractData(
      new xdr.LedgerKeyContractData({
        contract: Address.fromString(params.smartAccountId).toScAddress(),
        key: xdr.ScVal.scvLedgerKeyContractInstance(),
        durability: xdr.ContractDataDurability.persistent,
      }),
    );
    const entriesResp = await rpcServer.getLedgerEntries(instanceKey);
    latestLedger = entriesResp.latestLedger;
    const entry = entriesResp.entries?.[0];
    if (entry?.liveUntilLedgerSeq != null) {
      liveUntilLedgerSeq = entry.liveUntilLedgerSeq;
      remainingTtlLedgers = Math.max(0, liveUntilLedgerSeq - latestLedger);
    }
  } catch {
    // Keep null TTL fields if ledger entry query fails
  }

  return {
    smartAccountId: params.smartAccountId,
    contextRuleId,
    adminContextRuleId,
    adminSignersCount,
    agentRuleActive,
    liveUntilLedgerSeq,
    latestLedger,
    remainingTtlLedgers,
  };
}

export interface DeployedPasskeySmartAccount {
  smartAccountId: string;
  credentialIdBase64Url: string;
  agentPublicKey: string;
  assetContractId: string;
  contextRuleId: number;
  spendingLimitStroops: string;
  periodLedgers: number;
  deployTxHash: string;
  deployLedger: number;
  addRuleTxHash: string;
  addRuleLedger: number;
  removeTempAdminTxHash: string;
  removeTempAdminLedger: number;
}

/**
 * Deploy a Passkey-owned (WebAuthn secp256r1) OpenZeppelin v0.8.0 Smart Account
 * using a server sponsor for gas, attach Context Rule #1 (`agentSigner` + `SpendingLimit`),
 * and immediately remove the ephemeral setup signer from Rule #0 so only the user's
 * Passkey remains Admin.
 */
export async function deployPasskeySmartAccount(params: {
  publicKeyHex: string;
  credentialIdBase64Url: string;
  agentPublicKey: string;
  spendingLimitStroops: bigint | string;
  periodLedgers?: number;
  assetContractId?: string;
  sponsorSecret: string;
  /** Optional deterministic seed (e.g. `credentialIdBase64Url`) to derive `salt = sha256("previa-passkey-v1:" + seed)`. */
  deterministicSeed?: string;
  rpcUrl?: string;
  networkPassphrase?: string;
}): Promise<DeployedPasskeySmartAccount> {
  const rpcUrl = params.rpcUrl ?? STELLAR_TESTNET.RPC_URL;
  const networkPassphrase =
    params.networkPassphrase ?? STELLAR_TESTNET.NETWORK_PASSPHRASE;
  const periodLedgers = params.periodLedgers ?? 17280;
  const assetContractId =
    params.assetContractId ?? STELLAR_TESTNET.USDC_SAC_CONTRACT_ID;
  const spendingLimitStroops = BigInt(params.spendingLimitStroops);

  const cleanHex = params.publicKeyHex.trim().replace(/^0x/i, "");
  const pubKeyBuf = Buffer.from(cleanHex, "hex");
  if (pubKeyBuf.length !== 65 || pubKeyBuf[0] !== 0x04) {
    throw new Error(
      "publicKeyHex must be a 65-byte uncompressed secp256r1 public key (0x04...)",
    );
  }
  const credIdBuf = Buffer.from(params.credentialIdBase64Url.trim(), "base64url");
  if (credIdBuf.length === 0) {
    throw new Error("credentialIdBase64Url must be a non-empty base64url string");
  }

  const webauthnSigner = createWebAuthnSigner(
    STELLAR_TESTNET.WEBAUTHN_VERIFIER_CONTRACT_ID,
    pubKeyBuf,
    credIdBuf,
  );
  const sponsor = Keypair.fromSecret(params.sponsorSecret);
  const tempAdmin = Keypair.random();
  const tempAdminSigner = new Ed25519Signer(
    tempAdmin,
    STELLAR_TESTNET.ED25519_VERIFIER_CONTRACT_ID,
  );
  const agentSigner = createEd25519Signer(
    STELLAR_TESTNET.ED25519_VERIFIER_CONTRACT_ID,
    Keypair.fromPublicKey(params.agentPublicKey).rawPublicKey(),
  );

  const rpcServer = new StellarRpc.Server(rpcUrl);
  const salt =
    params.deterministicSeed !== undefined
      ? derivePasskeyDeploySalt(params.deterministicSeed)
      : crypto.randomBytes(32);

  // 1. Deploy Smart Account with ephemeral 1-of-1 setup signer on Rule #0
  const deployTx = await SmartAccountClient.deploy(
    {
      signers: [tempAdminSigner.signer],
      policies: new Map(),
    },
    {
      networkPassphrase,
      rpcUrl,
      wasmHash: STELLAR_TESTNET.SMART_ACCOUNT_WASM_HASH,
      publicKey: sponsor.publicKey(),
      salt,
      timeoutInSeconds: 60,
    },
  );
  const deployRes = await signAndSendAssembledTx(
    deployTx,
    sponsor,
    rpcServer,
    networkPassphrase,
  );
  const smartAccountId = deployTx.result.options.contractId;

  const saClient = new SmartAccountClient({
    contractId: smartAccountId,
    networkPassphrase,
    rpcUrl,
    publicKey: sponsor.publicKey(),
  });

  // 2. Attach Context Rule #1: CallContract(assetContractId) + Agent Ed25519 + SpendingLimit
  const addRuleTx = await saClient.add_context_rule({
    context_type: createCallContractContext(assetContractId),
    name: "agent-usdc-budget",
    valid_until: null,
    signers: [agentSigner],
    policies: new Map([
      [
        STELLAR_TESTNET.SPENDING_LIMIT_POLICY_CONTRACT_ID,
        encodeSpendingLimitInstallParam(spendingLimitStroops, periodLedgers),
      ],
    ]),
  });
  const addRuleRes = await signAndSendAssembledTx(
    addRuleTx,
    sponsor,
    rpcServer,
    networkPassphrase,
    smartAccountId,
    tempAdminSigner,
    [0],
  );

  // 3. Add a Default Context Rule (#2) owned exclusively by the user's WebAuthn Passkey
  const addPasskeyRuleTx = await saClient.add_context_rule({
    context_type: createDefaultContext(),
    name: "passkey-admin",
    valid_until: null,
    signers: [webauthnSigner],
    policies: new Map(),
  });
  await signAndSendAssembledTx(
    addPasskeyRuleTx,
    sponsor,
    rpcServer,
    networkPassphrase,
    smartAccountId,
    tempAdminSigner,
    [0],
  );

  // 4. Remove ephemeral setup Rule #0 so only the user's Passkey Admin (#2) & Agent (#1) remain
  const removeRule0Tx = await saClient.remove_context_rule({
    context_rule_id: 0,
  });
  const removeTempAdminRes = await signAndSendAssembledTx(
    removeRule0Tx,
    sponsor,
    rpcServer,
    networkPassphrase,
    smartAccountId,
    tempAdminSigner,
    [0],
  );

  return {
    smartAccountId,
    credentialIdBase64Url: params.credentialIdBase64Url.trim(),
    agentPublicKey: params.agentPublicKey,
    assetContractId,
    contextRuleId: 1,
    spendingLimitStroops: spendingLimitStroops.toString(),
    periodLedgers,
    deployTxHash: deployRes.hash,
    deployLedger: deployRes.ledger,
    addRuleTxHash: addRuleRes.hash,
    addRuleLedger: addRuleRes.ledger,
    removeTempAdminTxHash: removeTempAdminRes.hash,
    removeTempAdminLedger: removeTempAdminRes.ledger,
  };
}
