"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  ArrowDownToLine,
  ArrowRight,
  Ban,
  Check,
  CheckCircle2,
  Coins,
  Copy,
  ExternalLink,
  Fingerprint,
  HeartPulse,
  KeyRound,
  Loader2,
  PlusCircle,
  Save,
  ShieldAlert,
  ShieldCheck,
  ShieldOff,
  SlidersHorizontal,
  Terminal,
  UserPlus,
  Wallet,
} from "lucide-react";
import type { OnChainEnforcementResult } from "@evidencebudget/shared";
import {
  LIVE_SMART_ACCOUNT_ID,
  STELLAR_TESTNET,
  api,
  decimalToStroops,
  formatStroops,
  stellarContractUrl,
  stellarTxUrl,
  stroopsToDecimal,
  stroopsToNumber,
  truncateAddress,
  type EnforcementTestType,
  type HealthResponse,
  type PolicyResponse,
  type SmartAccountBalanceItem,
  type SmartAccountSecurityResponse,
  type SpendingLimitStatusResponse,
  type UserSmartAccountRecord,
} from "@/lib/api";
import {
  WALLET_CHANGED_EVENT,
  connectFreighterWallet,
  disconnectFreighterWallet,
  getStoredWalletState,
  setPasskeyWalletSession,
  setStoredSessionToken,
  setStoredUserSmartAccount,
  signTxWithFreighter,
  type AuthType,
} from "@/lib/freighter";
import {
  authenticateExistingPasskey,
  createPasskeyCredential,
  signPasskeyChallenge,
} from "@/lib/passkey";

const OPERATOR_KEY_STORAGE = "evidencebudget_operator_key";

const RECORDED_REJECTIONS: Record<EnforcementTestType, OnChainEnforcementResult> =
  {
    overspend: {
      testName: "Over-Budget Transfer",
      description: "Delegated key exceeded on-chain SpendingLimit policy.",
      attemptedAction: "transfer(smartAccount -> payee, 6.00 > 5.00 limit)",
      expectedOutcome: "REJECTED_ONCHAIN",
      actualOutcome: "REJECTED_ONCHAIN",
      passed: true,
      smartAccountId: LIVE_SMART_ACCOUNT_ID,
      errorMessage:
        "HostError: Error(Auth, InvalidAction) — SpendingLimit policy rejected transfer exceeding 24h cap.",
      timestamp: "2026-12-21T16:14:02.000Z",
    },
    admin_escalation: {
      testName: "Admin Takeover (add_signer)",
      description: "Delegated key tried to add a signer to the Smart Account.",
      attemptedAction: "add_signer(contextRuleId: 1, attackerKey)",
      expectedOutcome: "REJECTED_ONCHAIN",
      actualOutcome: "REJECTED_ONCHAIN",
      passed: true,
      smartAccountId: LIVE_SMART_ACCOUNT_ID,
      errorMessage:
        "HostError: Error(Auth, InvalidAction) — Key is scoped to CallContract(TOKEN_SAC) only.",
      timestamp: "2026-12-21T16:14:09.000Z",
    },
    unauthorized_method: {
      testName: "Unauthorized Token approve()",
      description: "Delegated key attempted unlimited allowance via approve().",
      attemptedAction: "approve(smartAccount, attacker, 1000000000)",
      expectedOutcome: "REJECTED_ONCHAIN",
      actualOutcome: "REJECTED_ONCHAIN",
      passed: true,
      smartAccountId: LIVE_SMART_ACCOUNT_ID,
      errorMessage:
        "HostError: Error(Auth, InvalidAction) — SpendingLimit strictly restricts delegated signers to transfer().",
      timestamp: "2026-12-21T16:14:15.000Z",
    },
  };

const ATTACK_TESTS: Array<{
  type: EnforcementTestType;
  code: string;
  title: string;
  subtitle: string;
  icon: React.ReactNode;
}> = [
  {
    type: "overspend",
    code: "01",
    title: "Over-Budget Transfer",
    subtitle: "Delegated agent key attempts transfer exceeding SpendingLimit.",
    icon: <Ban className="h-4 w-4 text-[var(--reject)]" />,
  },
  {
    type: "admin_escalation",
    code: "02",
    title: "Admin Takeover",
    subtitle: "Compromised key calls add_signer() to hijack the wallet.",
    icon: <KeyRound className="h-4 w-4 text-[var(--reject)]" />,
  },
  {
    type: "unauthorized_method",
    code: "03",
    title: "Unauthorized approve()",
    subtitle: "Agent requests unlimited allowance outside transfer()-only rule.",
    icon: <ShieldAlert className="h-4 w-4 text-[var(--reject)]" />,
  },
];

export default function PolicyPage() {
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [policyData, setPolicyData] = useState<PolicyResponse | null>(null);
  const [spendingLimit, setSpendingLimit] =
    useState<SpendingLimitStatusResponse | null>(null);
  const [balances, setBalances] = useState<SmartAccountBalanceItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Editable policy fields
  const [dailyCap, setDailyCap] = useState("5.00");
  const [perTxCap, setPerTxCap] = useState("2.50");
  const [humanThreshold, setHumanThreshold] = useState("1.00");
  const [maxSlippagePct, setMaxSlippagePct] = useState("2");
  const [blockClawback, setBlockClawback] = useState(true);
  const [requireToml, setRequireToml] = useState(false);
  const [operatorKey, setOperatorKey] = useState("");

  // Personal Freighter + Passkey Smart Account onboarding state
  const [ownerPublicKey, setOwnerPublicKey] = useState<string | null>(null);
  const [userSmartAccountId, setUserSmartAccountId] = useState<string | null>(
    null,
  );
  const [authType, setAuthType] = useState<AuthType | null>(null);
  const [freighterNetwork, setFreighterNetwork] = useState<string | null>(null);
  const [networkMismatch, setNetworkMismatch] = useState(false);
  const [personalAccount, setPersonalAccount] =
    useState<UserSmartAccountRecord | null>(null);
  const [personalLoading, setPersonalLoading] = useState(false);
  const [connectingWallet, setConnectingWallet] = useState(false);
  const [startingDailyLimit, setStartingDailyLimit] = useState("25");
  const [passkeyDailyLimit, setPasskeyDailyLimit] = useState("25");
  const [fundAmount, setFundAmount] = useState("10");
  const [newCeiling, setNewCeiling] = useState("50");
  const [withdrawAmount, setWithdrawAmount] = useState("5");
  const [guardianAddress, setGuardianAddress] = useState("");
  const [confirmRevoke, setConfirmRevoke] = useState(false);
  const [securityInfo, setSecurityInfo] =
    useState<SmartAccountSecurityResponse | null>(null);
  const [securityLoading, setSecurityLoading] = useState(false);
  const [copiedAccount, setCopiedAccount] = useState(false);
  const [policyTab, setPolicyTab] = useState<"account" | "rules">("account");
  const [personalBusy, setPersonalBusy] = useState<
    | "deploy"
    | "attach"
    | "fund"
    | "limit"
    | "passkey_create"
    | "passkey_reconnect"
    | "withdraw"
    | "revoke"
    | "guardian"
    | null
  >(null);
  const [personalNotice, setPersonalNotice] = useState<{
    tone: "ok" | "reject";
    text: string;
    txHash?: string;
  } | null>(null);

  const [saving, setSaving] = useState(false);
  const [updatingCap, setUpdatingCap] = useState(false);
  const [saveNotice, setSaveNotice] = useState<{
    tone: "ok" | "reject";
    text: string;
  } | null>(null);

  // Red-team __check_auth test state (per-test busy map for concurrent runs)
  const [busyMap, setBusyMap] = useState<
    Partial<Record<EnforcementTestType, boolean>>
  >({});
  const [testResults, setTestResults] = useState<
    Partial<Record<EnforcementTestType, { result: OnChainEnforcementResult; live: boolean }>>
  >({});

  useEffect(() => {
    try {
      const saved = sessionStorage.getItem(OPERATOR_KEY_STORAGE);
      if (saved) setOperatorKey(saved);
    } catch {
      // ignore sessionStorage errors
    }
  }, []);

  const handleOperatorKeyChange = (val: string) => {
    setOperatorKey(val);
    try {
      if (val) {
        sessionStorage.setItem(OPERATOR_KEY_STORAGE, val);
      } else {
        sessionStorage.removeItem(OPERATOR_KEY_STORAGE);
      }
    } catch {
      // ignore sessionStorage errors
    }
  };

  useEffect(() => {
    const syncWallet = () => {
      const state = getStoredWalletState();
      setOwnerPublicKey(state.ownerPublicKey);
      setUserSmartAccountId(state.userSmartAccountId);
      setAuthType(state.authType);
      setFreighterNetwork(state.network);
      setNetworkMismatch(state.networkMismatch);
    };
    syncWallet();
    window.addEventListener(WALLET_CHANGED_EVENT, syncWallet);
    window.addEventListener("storage", syncWallet);
    return () => {
      window.removeEventListener(WALLET_CHANGED_EVENT, syncWallet);
      window.removeEventListener("storage", syncWallet);
    };
  }, []);

  const loadPersonalAccount = useCallback(async (owner: string | null) => {
    if (!owner) {
      setPersonalAccount(null);
      return;
    }
    setPersonalLoading(true);
    try {
      const res = await api.getUserAccounts(owner);
      if (res.accounts.length > 0) {
        const acct = res.accounts[0];
        setPersonalAccount(acct);
        const current = getStoredWalletState().userSmartAccountId;
        if (current !== acct.smartAccountId) {
          setStoredUserSmartAccount(acct.smartAccountId);
        }
      } else {
        setPersonalAccount(null);
        if (getStoredWalletState().userSmartAccountId) {
          setStoredUserSmartAccount(null);
        }
      }
    } catch {
      // ignore lookup error if server offline
    } finally {
      setPersonalLoading(false);
    }
  }, []);

  const loadSecurity = useCallback(async (smartAccountIdToCheck: string | null) => {
    if (!smartAccountIdToCheck) {
      setSecurityInfo(null);
      return;
    }
    setSecurityLoading(true);
    try {
      const res = await api.getSmartAccountSecurity(smartAccountIdToCheck);
      setSecurityInfo(res);
    } catch {
      // ignore if backend offline or unsupported
    } finally {
      setSecurityLoading(false);
    }
  }, []);

  useEffect(() => {
    loadPersonalAccount(ownerPublicKey);
  }, [ownerPublicKey, loadPersonalAccount]);

  const activeUserSmartAccountId =
    personalAccount?.smartAccountId ??
    (authType === "passkey" ? userSmartAccountId : null);

  useEffect(() => {
    loadSecurity(activeUserSmartAccountId);
  }, [activeUserSmartAccountId, loadSecurity]);

  const dataReqIdRef = React.useRef(0);

  const loadData = useCallback(async () => {
    const reqId = ++dataReqIdRef.current;
    setLoading(true);
    setLoadError(null);
    try {
      const targetAccount = activeUserSmartAccountId ?? userSmartAccountId ?? undefined;
      const [h, p, slRes, balRes] = await Promise.all([
        api.getHealth(),
        api.getPolicy(targetAccount),
        api.getSpendingLimit(targetAccount).catch(() => null),
        api.getBalances(targetAccount).catch(() => null),
      ]);
      if (reqId !== dataReqIdRef.current) return;
      setHealth(h);
      setPolicyData(p);
      setSpendingLimit(slRes ?? p.spendingLimit);
      setBalances(balRes?.balances ?? []);
      setDailyCap(stroopsToDecimal(p.policy.dailyCapStroops, 2));
      setPerTxCap(stroopsToDecimal(p.policy.perTxCapStroops, 2));
      setHumanThreshold(
        stroopsToDecimal(p.policy.humanApprovalThresholdStroops, 2),
      );
      setMaxSlippagePct(
        String(Number((p.policy.maxSlippageBps / 100).toFixed(2))),
      );
      setBlockClawback(p.policy.blockClawbackAssets);
      setRequireToml(p.policy.requireVerifiedTomlForUnknown);
    } catch (err) {
      if (reqId !== dataReqIdRef.current) return;
      setLoadError(
        err instanceof Error
          ? err.message
          : "API Unavailable — unable to load live Smart Account & policy state.",
      );
    } finally {
      if (reqId === dataReqIdRef.current) {
        setLoading(false);
      }
    }
  }, [activeUserSmartAccountId, userSmartAccountId]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  async function handleConnectWallet() {
    setConnectingWallet(true);
    setPersonalNotice(null);
    try {
      const { publicKey } = await connectFreighterWallet();
      await loadPersonalAccount(publicKey);
    } catch (err) {
      setPersonalNotice({
        tone: "reject",
        text:
          err instanceof Error ? err.message : "Failed to connect Freighter.",
      });
    } finally {
      setConnectingWallet(false);
    }
  }

  async function handleCreateWithPasskey(e: React.FormEvent) {
    e.preventDefault();
    setPersonalBusy("passkey_create");
    setPersonalNotice(null);
    try {
      decimalToStroops(passkeyDailyLimit);
      const { credentialIdBase64Url, publicKeyHex } =
        await createPasskeyCredential();
      const deployed = await api.deployPasskeySmartAccount({
        publicKeyHex,
        credentialIdBase64Url,
        spendingLimitDecimal: passkeyDailyLimit.trim(),
      });
      setPasskeyWalletSession({
        smartAccountId: deployed.smartAccountId,
        credentialId: deployed.credentialId,
        sessionToken: deployed.sessionToken,
      });
      await loadData();
      await loadSecurity(deployed.smartAccountId);
      setPersonalNotice({
        tone: "ok",
        text: `Passkey Smart Account deployed (${truncateAddress(deployed.smartAccountId, 6, 5)}) with a ${passkeyDailyLimit.trim()} USDC daily limit.`,
        txHash: deployed.addRuleTxHash || deployed.deployTxHash,
      });
    } catch (err) {
      setPersonalNotice({
        tone: "reject",
        text:
          err instanceof Error
            ? err.message
            : "Failed to create Passkey Smart Account.",
      });
    } finally {
      setPersonalBusy(null);
    }
  }

  async function handleReconnectPasskey() {
    setPersonalBusy("passkey_reconnect");
    setPersonalNotice(null);
    try {
      const { credentialIdBase64Url } = await authenticateExistingPasskey();
      const lookup = await api.lookupPasskeyAccount(credentialIdBase64Url);
      if (!lookup.found || !lookup.smartAccountId) {
        throw new Error(
          "No Smart Account found on the server for that passkey. Use /login to recover an existing Passkey Smart Account.",
        );
      }
      const challenge = await api.requestAuthChallenge(
        "passkey",
        lookup.credentialId || credentialIdBase64Url,
      );
      const assertion = await signPasskeyChallenge(
        challenge.nonce,
        lookup.credentialId || credentialIdBase64Url,
      );
      const verified = await api.verifyPasskeyAuth({
        credentialId: assertion.credentialIdBase64Url,
        nonce: challenge.nonce,
        clientDataJSONBase64Url: assertion.clientDataJSONBase64Url,
        authenticatorDataBase64Url: assertion.authenticatorDataBase64Url,
        signatureBase64Url: assertion.signatureBase64Url,
      });
      setPasskeyWalletSession({
        smartAccountId: verified.account.smartAccountId,
        credentialId: verified.account.credentialId,
        ownerPublicKey: null,
        sessionToken: verified.sessionToken,
      });
      await loadData();
      await loadSecurity(verified.account.smartAccountId);
      setPersonalNotice({
        tone: "ok",
        text: `Reconnected Passkey Smart Account: ${truncateAddress(verified.account.smartAccountId, 6, 5)}.`,
      });
    } catch (err) {
      setPersonalNotice({
        tone: "reject",
        text:
          err instanceof Error
            ? err.message
            : "Failed to reconnect with Passkey.",
      });
    } finally {
      setPersonalBusy(null);
    }
  }

  async function handleWithdrawToWallet(e: React.FormEvent) {
    e.preventDefault();
    if (!ownerPublicKey || !activeUserSmartAccountId) return;
    setPersonalBusy("withdraw");
    setPersonalNotice(null);
    try {
      decimalToStroops(withdrawAmount);
      const prep = await api.prepareWithdrawSmartAccount({
        ownerPublicKey,
        smartAccountId: activeUserSmartAccountId,
        amountDecimal: withdrawAmount.trim(),
      });
      const signedXdr = await signTxWithFreighter(
        prep.unsignedXdr,
        ownerPublicKey,
      );
      const submitted = await api.submitUserAccountTx({
        signedXdr,
        ownerPublicKey,
        smartAccountId: activeUserSmartAccountId,
      });
      await loadData();
      await loadSecurity(activeUserSmartAccountId);
      setPersonalNotice({
        tone: "ok",
        text: `Withdrew ${withdrawAmount.trim()} USDC from Smart Account to ${truncateAddress(ownerPublicKey, 5, 4)}.`,
        txHash: submitted.transactionHash,
      });
    } catch (err) {
      setPersonalNotice({
        tone: "reject",
        text: err instanceof Error ? err.message : "Withdrawal failed.",
      });
    } finally {
      setPersonalBusy(null);
    }
  }

  async function handleRevokeAgentAccess() {
    if (!ownerPublicKey || !activeUserSmartAccountId) return;
    setPersonalBusy("revoke");
    setPersonalNotice(null);
    try {
      const prep = await api.prepareRevokeAgentRule({
        ownerPublicKey,
        smartAccountId: activeUserSmartAccountId,
      });
      const signedXdr = await signTxWithFreighter(
        prep.unsignedXdr,
        ownerPublicKey,
      );
      const submitted = await api.submitUserAccountTx({
        signedXdr,
        ownerPublicKey,
        smartAccountId: activeUserSmartAccountId,
        ruleAttached: false,
      });
      setConfirmRevoke(false);
      await loadPersonalAccount(ownerPublicKey);
      await loadSecurity(activeUserSmartAccountId);
      await loadData();
      setPersonalNotice({
        tone: "ok",
        text: "Emergency Kill Switch executed: AI agent access has been revoked on-chain.",
        txHash: submitted.transactionHash,
      });
    } catch (err) {
      setPersonalNotice({
        tone: "reject",
        text:
          err instanceof Error
            ? err.message
            : "Failed to revoke agent access.",
      });
    } finally {
      setPersonalBusy(null);
    }
  }

  async function handleAddBackupGuardian(e: React.FormEvent) {
    e.preventDefault();
    if (!ownerPublicKey || !activeUserSmartAccountId) return;
    const trimmed = guardianAddress.trim();
    if (!/^G[A-Z2-7]{55}$/.test(trimmed)) {
      setPersonalNotice({
        tone: "reject",
        text: "Enter a valid Stellar public key starting with G (56 characters).",
      });
      return;
    }
    setPersonalBusy("guardian");
    setPersonalNotice(null);
    try {
      const prep = await api.prepareAddBackupGuardian({
        ownerPublicKey,
        smartAccountId: activeUserSmartAccountId,
        guardianPublicKey: trimmed,
      });
      const signedXdr = await signTxWithFreighter(
        prep.unsignedXdr,
        ownerPublicKey,
      );
      const submitted = await api.submitUserAccountTx({
        signedXdr,
        ownerPublicKey,
        smartAccountId: activeUserSmartAccountId,
      });
      setGuardianAddress("");
      await loadSecurity(activeUserSmartAccountId);
      setPersonalNotice({
        tone: "ok",
        text: `Backup Guardian ${truncateAddress(trimmed, 6, 5)} added to Smart Account.`,
        txHash: submitted.transactionHash,
      });
    } catch (err) {
      setPersonalNotice({
        tone: "reject",
        text:
          err instanceof Error
            ? err.message
            : "Failed to add backup guardian.",
      });
    } finally {
      setPersonalBusy(null);
    }
  }

  async function handleDeploySmartAccount() {
    if (!ownerPublicKey) return;
    setPersonalBusy("deploy");
    setPersonalNotice(null);
    try {
      const prep = await api.prepareDeploySmartAccount(ownerPublicKey);
      const signedXdr = await signTxWithFreighter(
        prep.unsignedXdr,
        ownerPublicKey,
      );
      const submitted = await api.submitUserAccountTx({
        signedXdr,
        ownerPublicKey,
        smartAccountId: prep.smartAccountId,
        ruleAttached: false,
        deployOpId: prep.deployOpId,
      });
      setStoredUserSmartAccount(prep.smartAccountId);
      if (submitted.sessionToken) {
        setStoredSessionToken(submitted.sessionToken);
      }
      await loadPersonalAccount(ownerPublicKey);
      await loadData();
      setPersonalNotice({
        tone: "ok",
        text: `Personal Smart Account deployed: ${truncateAddress(prep.smartAccountId, 6, 5)}. Next, enable the agent spending rule.`,
        txHash: submitted.transactionHash,
      });
    } catch (err) {
      setPersonalNotice({
        tone: "reject",
        text:
          err instanceof Error
            ? err.message
            : "Failed to deploy Smart Account.",
      });
    } finally {
      setPersonalBusy(null);
    }
  }

  async function handleAttachRule(e: React.FormEvent) {
    e.preventDefault();
    if (!ownerPublicKey || !personalAccount) return;
    setPersonalBusy("attach");
    setPersonalNotice(null);
    try {
      decimalToStroops(startingDailyLimit);
      const prep = await api.prepareAttachRule({
        ownerPublicKey,
        smartAccountId: personalAccount.smartAccountId,
        dailyLimitDecimal: startingDailyLimit.trim(),
      });
      const signedXdr = await signTxWithFreighter(
        prep.unsignedXdr,
        ownerPublicKey,
      );
      const submitted = await api.submitUserAccountTx({
        signedXdr,
        ownerPublicKey,
        smartAccountId: personalAccount.smartAccountId,
        ruleAttached: true,
        deployOpId: prep.deployOpId,
      });
      await loadPersonalAccount(ownerPublicKey);
      await loadData();
      setPersonalNotice({
        tone: "ok",
        text: `Agent rule enabled with a ${startingDailyLimit.trim()} USDC daily ceiling.`,
        txHash: submitted.transactionHash,
      });
    } catch (err) {
      setPersonalNotice({
        tone: "reject",
        text:
          err instanceof Error
            ? err.message
            : "Failed to enable agent rule.",
      });
    } finally {
      setPersonalBusy(null);
    }
  }

  async function handleFundAccount(e: React.FormEvent) {
    e.preventDefault();
    if (!ownerPublicKey || !personalAccount) return;
    setPersonalBusy("fund");
    setPersonalNotice(null);
    try {
      decimalToStroops(fundAmount);
      const prep = await api.prepareFundSmartAccount({
        ownerPublicKey,
        smartAccountId: personalAccount.smartAccountId,
        amountDecimal: fundAmount.trim(),
      });
      const signedXdr = await signTxWithFreighter(
        prep.unsignedXdr,
        ownerPublicKey,
      );
      const submitted = await api.submitUserAccountTx({
        signedXdr,
        ownerPublicKey,
        smartAccountId: personalAccount.smartAccountId,
      });
      await loadData();
      setPersonalNotice({
        tone: "ok",
        text: `Deposited ${fundAmount.trim()} USDC into your Smart Account.`,
        txHash: submitted.transactionHash,
      });
    } catch (err) {
      setPersonalNotice({
        tone: "reject",
        text: err instanceof Error ? err.message : "Deposit failed.",
      });
    } finally {
      setPersonalBusy(null);
    }
  }

  async function handleUpdateOnChainCeiling(e: React.FormEvent) {
    e.preventDefault();
    if (!ownerPublicKey || !personalAccount) return;
    setPersonalBusy("limit");
    setPersonalNotice(null);
    try {
      decimalToStroops(newCeiling);
      const prep = await api.prepareUpdateLimit({
        ownerPublicKey,
        smartAccountId: personalAccount.smartAccountId,
        newDailyLimitDecimal: newCeiling.trim(),
      });
      const signedXdr = await signTxWithFreighter(
        prep.unsignedXdr,
        ownerPublicKey,
      );
      const submitted = await api.submitUserAccountTx({
        signedXdr,
        ownerPublicKey,
        smartAccountId: personalAccount.smartAccountId,
      });
      await loadData();
      setPersonalNotice({
        tone: "ok",
        text: `On-chain daily ceiling updated to ${newCeiling.trim()} USDC.`,
        txHash: submitted.transactionHash,
      });
    } catch (err) {
      setPersonalNotice({
        tone: "reject",
        text:
          err instanceof Error
            ? err.message
            : "Failed to update on-chain ceiling.",
      });
    } finally {
      setPersonalBusy(null);
    }
  }

  async function handleSavePolicy(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setSaveNotice(null);

    try {
      const dailyCapStroops = decimalToStroops(dailyCap).toString();
      const perTxCapStroops = decimalToStroops(perTxCap).toString();
      const humanApprovalThresholdStroops =
        decimalToStroops(humanThreshold).toString();
      const slippagePct = Number(maxSlippagePct);
      const slippage = Math.round(slippagePct * 100);

      if (
        !Number.isFinite(slippagePct) ||
        slippage < 1 ||
        slippage > 5000
      ) {
        throw new Error(
          "Max price slippage must be between 0.01% and 50%.",
        );
      }

      const updated = await api.updatePolicy(
        {
          dailyCapStroops,
          perTxCapStroops,
          humanApprovalThresholdStroops,
          maxSlippageBps: slippage,
          blockClawbackAssets: blockClawback,
          requireVerifiedTomlForUnknown: requireToml,
        },
        operatorKey,
        activeUserSmartAccountId ?? undefined,
      );
      setPolicyData(updated);
      if (updated.spendingLimit) {
        setSpendingLimit(updated.spendingLimit);
      }
      setSaveNotice({
        tone: "ok",
        text: "Policy configuration saved and synced with Smart Account cap.",
      });
    } catch (err) {
      setSaveNotice({
        tone: "reject",
        text: err instanceof Error ? err.message : "Failed to save policy.",
      });
    } finally {
      setSaving(false);
    }
  }

  async function handleUpdateDailyCap() {
    setUpdatingCap(true);
    setSaveNotice(null);
    try {
      decimalToStroops(dailyCap);
      const updated = await api.updateSpendingLimit(
        dailyCap.trim(),
        operatorKey,
      );
      setSpendingLimit(updated);
      setSaveNotice({
        tone: "ok",
        text: `Active daily cap updated to ${stroopsToDecimal(updated.activeDailyCapStroops, 2)} ${updated.assetSymbol}.`,
      });
    } catch (err) {
      setSaveNotice({
        tone: "reject",
        text:
          err instanceof Error ? err.message : "Failed to update daily cap.",
      });
    } finally {
      setUpdatingCap(false);
    }
  }

  async function handleRunAttackTest(type: EnforcementTestType) {
    setBusyMap((prev) => ({ ...prev, [type]: true }));
    const isLive = health?.mode.testnetConfigured ?? false;
    if (!isLive) {
      setTestResults((prev) => ({
        ...prev,
        [type]: { result: RECORDED_REJECTIONS[type], live: false },
      }));
      setBusyMap((prev) => ({ ...prev, [type]: false }));
      return;
    }

    try {
      const res = await api.runEnforcementDemo(type);
      setTestResults((prev) => ({
        ...prev,
        [type]: { result: res, live: true },
      }));
    } catch {
      setTestResults((prev) => ({
        ...prev,
        [type]: { result: RECORDED_REJECTIONS[type], live: false },
      }));
    } finally {
      setBusyMap((prev) => ({ ...prev, [type]: false }));
    }
  }

  const sl = spendingLimit ?? policyData?.spendingLimit;
  const smartAccountId =
    sl?.smartAccountId ?? health?.mode.smartAccountId ?? LIVE_SMART_ACCOUNT_ID;
  const assetSymbol = sl?.assetSymbol ?? health?.mode.assetSymbol ?? "USDC";
  const testnetLive = health?.mode.testnetConfigured ?? false;

  const capNum = sl ? stroopsToNumber(sl.activeDailyCapStroops) : 5;
  const spentNum = sl ? stroopsToNumber(sl.spentTodayStroops) : 0;
  const spendPct = capNum > 0 ? Math.min(100, (spentNum / capNum) * 100) : 0;

  const isPasskeySession =
    authType === "passkey" && Boolean(activeUserSmartAccountId);
  const isConnectedAccount = Boolean(ownerPublicKey || isPasskeySession);
  const agentRuleActive =
    securityInfo?.agentRuleActive ??
    (isPasskeySession ? true : Boolean(personalAccount?.ruleAttached));
  const ttlDays =
    securityInfo && securityInfo.remainingTtlLedgers > 0
      ? Math.max(
          1,
          Math.round((securityInfo.remainingTtlLedgers * 5) / 86400),
        )
      : 0;

  return (
    <div className="mx-auto max-w-[1280px] px-4 py-8 sm:px-6 lg:px-8">
      {/* Header */}
      <div className="border-b border-[var(--rule)] pb-6">
        <div className="sec-no">
          <span className="sec-no-num">02</span>
          <span>POLICY &amp; ON-CHAIN GUARD</span>
        </div>
        <h1 className="mt-3 text-3xl font-light tracking-[-0.03em] text-[var(--ink)] sm:text-4xl">
          Wallet, Policy &amp; Soroban Guard
        </h1>
        <p className="mt-1.5 max-w-xl text-sm text-[var(--ink-dim)]">
          Manage spending caps, account safety, and risk rules.
        </p>
      </div>

      {/* Mode Banner or 2-Tab Navigation */}
      {!isConnectedAccount ? (
        <section className="mt-6 flex flex-col justify-between gap-4 border border-[var(--rule)] bg-[var(--memo)] p-5 sm:flex-row sm:items-center">
          <div>
            <div className="inline-flex items-center gap-2 font-mono text-xs font-semibold uppercase tracking-[0.12em] text-[var(--ink)]">
              <ShieldCheck className="h-4 w-4 text-[var(--gold)]" />
              <span>Demo Mode · Inspecting Shared Smart Account &amp; Policy</span>
            </div>
            <p className="mt-1 text-xs text-[var(--ink-dim)]">
              Sign in to deploy and manage your own Smart Account, limits, and
              recovery guardians.
            </p>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <Link href="/demo" className="btn-hairline px-3.5 py-2 text-[10px]">
              OPEN DEMO SANDBOX
            </Link>
            <Link href="/login" className="btn-gold px-3.5 py-2 text-[10px]">
              SIGN IN / CREATE ACCOUNT
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </div>
        </section>
      ) : (
        <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-b border-[var(--rule)] pb-4">
          <div className="inline-flex border border-[var(--rule)] bg-[var(--memo)] p-0.5 font-mono text-xs uppercase tracking-[0.1em]">
            <button
              type="button"
              onClick={() => setPolicyTab("account")}
              className={`px-4 py-1.5 transition ${
                policyTab === "account"
                  ? "bg-[var(--ink)] font-semibold text-[var(--memo)]"
                  : "text-[var(--ink-dim)] hover:text-[var(--ink)]"
              }`}
            >
              My Smart Account &amp; Safety
            </button>
            <button
              type="button"
              onClick={() => setPolicyTab("rules")}
              className={`px-4 py-1.5 transition ${
                policyTab === "rules"
                  ? "bg-[var(--ink)] font-semibold text-[var(--memo)]"
                  : "text-[var(--ink-dim)] hover:text-[var(--ink)]"
              }`}
            >
              Risk Rules &amp; Guard Proof
            </button>
          </div>

          <Link href="/gate" className="btn-gold px-3.5 py-1.5 text-[10px]">
            OPEN GATE
            <ArrowRight className="h-3.5 w-3.5" />
          </Link>
        </div>
      )}

      {/* Personal Smart Account Management (Tab 1 when signed in) */}
      {isConnectedAccount && policyTab === "account" && (
      <section className="mt-6 border border-[var(--rule)] bg-[var(--memo)] p-5 sm:p-6">
        {false ? (
          <div>
            <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--rule-soft)] pb-4">
              <div>
                <div className="inline-flex items-center gap-2 font-mono text-xs font-semibold uppercase tracking-[0.12em] text-[var(--ink)]">
                  <ShieldCheck className="h-4 w-4 text-[var(--gold)]" />
                  <span>Create or Connect Your Personal Smart Account</span>
                </div>
                <p className="mt-1 text-xs leading-relaxed text-[var(--ink-dim)]">
                  Deploy your own OpenZeppelin Soroban Smart Account on Stellar
                  Testnet with a hardware-enforced daily spending ceiling.
                </p>
              </div>
              <Link
                href="/gate"
                className="inline-flex shrink-0 items-center gap-1.5 border border-[var(--rule)] bg-[var(--bg)] px-3 py-1.5 font-mono text-[10px] font-semibold uppercase tracking-[0.08em] text-[var(--ink-dim)] transition hover:border-[var(--gold)] hover:text-[var(--ink)]"
              >
                <span>Just browsing? Try Demo Mode</span>
                <ArrowRight className="h-3 w-3" />
              </Link>
            </div>

            <div className="mt-5 grid grid-cols-1 gap-5 lg:grid-cols-2">
              {/* Option 1: Create with Passkey (No Wallet Needed) */}
              <div className="flex flex-col justify-between border border-[var(--gold)]/45 bg-[var(--bg)] p-4 sm:p-5">
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-2 font-mono text-xs font-semibold uppercase tracking-[0.1em] text-[var(--ink)]">
                      <Fingerprint className="h-4 w-4 text-[var(--gold)]" />
                      <span>Option 1 · Create with Passkey</span>
                    </span>
                    <span className="border border-[var(--ok)]/30 bg-[var(--ok)]/10 px-2 py-0.5 font-mono text-[9px] font-semibold uppercase tracking-[0.08em] text-[var(--ok)]">
                      NO WALLET NEEDED
                    </span>
                  </div>
                  <p className="mt-1.5 text-xs leading-relaxed text-[var(--ink-dim)]">
                    Use Face ID, Touch ID, or Windows Hello. Zero forms, zero
                    seed phrases, and gas-sponsored deployment on Testnet.
                  </p>
                </div>

                <form
                  onSubmit={handleCreateWithPasskey}
                  className="mt-4 space-y-3"
                >
                  <div>
                    <label
                      htmlFor="passkey-daily-limit"
                      className="block font-mono text-[10px] uppercase tracking-[0.12em] text-[var(--ink-faint)]"
                    >
                      Starting Daily Limit (USDC)
                    </label>
                    <input
                      id="passkey-daily-limit"
                      type="text"
                      inputMode="decimal"
                      value={passkeyDailyLimit}
                      onChange={(e) => setPasskeyDailyLimit(e.target.value)}
                      placeholder="25"
                      className="mt-1.5 w-full border border-[var(--rule)] bg-[var(--memo)] px-3 py-2 font-mono text-sm text-[var(--ink)] tabular-nums"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={personalBusy !== null}
                    className="btn-gold w-full justify-center"
                  >
                    {personalBusy === "passkey_create" ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Fingerprint className="h-3.5 w-3.5" />
                    )}
                    {personalBusy === "passkey_create"
                      ? "CREATING PASSKEY ACCOUNT..."
                      : "CREATE WITH PASSKEY (1 CLICK)"}
                  </button>
                </form>

                <div className="mt-3 flex items-center justify-between border-t border-[var(--rule-soft)] pt-3">
                  <span className="font-mono text-[10px] text-[var(--ink-faint)]">
                    Already created one?
                  </span>
                  <button
                    type="button"
                    onClick={handleReconnectPasskey}
                    disabled={personalBusy !== null}
                    className="link-editorial inline-flex items-center gap-1.5 font-mono text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--gold)] disabled:opacity-50"
                  >
                    {personalBusy === "passkey_reconnect" && (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    )}
                    Reconnect Existing Passkey
                  </button>
                </div>
              </div>

              {/* Option 2: Connect Freighter Wallet */}
              <div className="flex flex-col justify-between border border-[var(--rule-soft)] bg-[var(--bg)] p-4 sm:p-5">
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-2 font-mono text-xs font-semibold uppercase tracking-[0.1em] text-[var(--ink)]">
                      <Wallet className="h-4 w-4 text-[var(--gold)]" />
                      <span>Option 2 · Connect Freighter Wallet</span>
                    </span>
                    <span className="border border-[var(--rule)] bg-[var(--surface)] px-2 py-0.5 font-mono text-[9px] font-semibold uppercase tracking-[0.08em] text-[var(--ink-dim)]">
                      TESTNET G…
                    </span>
                  </div>
                  <p className="mt-1.5 text-xs leading-relaxed text-[var(--ink-dim)]">
                    Use your Freighter browser extension as the Rule #0 Admin
                    signer to deploy, fund with Testnet USDC, and manage
                    recovery guardians.
                  </p>
                </div>

                <div className="mt-4 space-y-3">
                  <button
                    type="button"
                    onClick={handleConnectWallet}
                    disabled={connectingWallet || personalBusy !== null}
                    className="btn-hairline w-full justify-center"
                  >
                    {connectingWallet ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Wallet className="h-3.5 w-3.5 text-[var(--gold)]" />
                    )}
                    {connectingWallet ? "CONNECTING..." : "CONNECT FREIGHTER"}
                  </button>
                </div>
              </div>
            </div>
          </div>
        ) : (
          <div>
            {networkMismatch && (
              <div className="mb-4 flex flex-wrap items-center justify-between gap-2 border border-[var(--reject)]/45 bg-[var(--reject)]/10 p-3 font-mono text-xs text-[var(--reject)]">
                <span className="inline-flex items-center gap-2 font-semibold">
                  <AlertTriangle className="h-4 w-4 shrink-0" />
                  WRONG NETWORK · SWITCH TO TESTNET
                </span>
                <span className="text-[11px]">
                  Freighter is connected to{" "}
                  <strong>{freighterNetwork ?? "UNKNOWN"}</strong>. Switch
                  Freighter to <strong>TESTNET</strong> to sign transactions.
                </span>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--rule-soft)] pb-4">
              <div>
                <div className="inline-flex items-center gap-2 font-mono text-xs font-semibold uppercase tracking-[0.12em] text-[var(--ink)]">
                  {isPasskeySession ? (
                    <Fingerprint className="h-4 w-4 text-[var(--gold)]" />
                  ) : (
                    <ShieldCheck className="h-4 w-4 text-[var(--gold)]" />
                  )}
                  <span>
                    {isPasskeySession
                      ? "Your Passkey Smart Account"
                      : "Your Personal Smart Account"}
                  </span>
                </div>
                <div className="mt-1 font-mono text-[11px] text-[var(--ink-dim)]">
                  {isPasskeySession ? (
                    <>
                      Auth:{" "}
                      <span className="font-semibold text-[var(--ink)]">
                        PASSKEY (secp256r1)
                      </span>
                    </>
                  ) : (
                    <>
                      Admin Wallet (Rule #0):{" "}
                      <span className="font-semibold text-[var(--ink)]">
                        {truncateAddress(ownerPublicKey, 6, 5)}
                      </span>
                    </>
                  )}
                  {activeUserSmartAccountId && (
                    <>
                      {" · "}Contract:{" "}
                      <a
                        href={stellarContractUrl(activeUserSmartAccountId)}
                        target="_blank"
                        rel="noreferrer"
                        className="link-editorial inline-flex items-center gap-1 font-semibold text-[var(--gold)]"
                      >
                        {truncateAddress(activeUserSmartAccountId, 6, 5)}
                        <ExternalLink className="h-2.5 w-2.5" />
                      </a>
                    </>
                  )}
                </div>
              </div>

              <div className="flex items-center gap-2">
                <span
                  className={`border px-2 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-[0.1em] ${
                    activeUserSmartAccountId && !agentRuleActive
                      ? "border-[var(--reject)]/35 bg-[var(--reject)]/10 text-[var(--reject)]"
                      : isPasskeySession || personalAccount?.ruleAttached
                        ? "border-[var(--ok)]/30 bg-[var(--ok)]/10 text-[var(--ok)]"
                        : "border-[var(--gold)]/35 bg-[var(--gold)]/10 text-[var(--gold)]"
                  }`}
                >
                  {personalLoading
                    ? "CHECKING..."
                    : !activeUserSmartAccountId
                      ? "STEP 1 · DEPLOY"
                      : !agentRuleActive && !isPasskeySession && !personalAccount?.ruleAttached
                        ? "STEP 2 · ENABLE RULE"
                        : agentRuleActive
                          ? "ACTIVE"
                          : "REVOKED"}
                </span>
                <button
                  type="button"
                  onClick={disconnectFreighterWallet}
                  className="border border-[var(--rule)] bg-[var(--bg)] px-2.5 py-0.5 font-mono text-[10px] uppercase tracking-[0.08em] text-[var(--ink-dim)] transition hover:border-[var(--reject)]/50 hover:text-[var(--reject)]"
                >
                  DISCONNECT
                </button>
              </div>
            </div>

            {!activeUserSmartAccountId ? (
              <div className="mt-4 flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
                <p className="max-w-xl text-xs leading-relaxed text-[var(--ink-dim)]">
                  You don&apos;t have a personal Smart Account yet. Deploy an
                  OpenZeppelin Soroban Smart Account controlled by your
                  Freighter wallet.
                </p>
                <button
                  type="button"
                  onClick={handleDeploySmartAccount}
                  disabled={personalBusy !== null || personalLoading}
                  className="btn-gold shrink-0 justify-center"
                >
                  {personalBusy === "deploy" ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <PlusCircle className="h-3.5 w-3.5" />
                  )}
                  {personalBusy === "deploy"
                    ? "SIGNING & DEPLOYING..."
                    : "CREATE MY SMART ACCOUNT"}
                </button>
              </div>
            ) : !isPasskeySession &&
              personalAccount &&
              !personalAccount.ruleAttached ? (
              <form
                onSubmit={handleAttachRule}
                className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end"
              >
                <div className="flex-1">
                  <label
                    htmlFor="starting-daily-limit"
                    className="block font-mono text-[10px] uppercase tracking-[0.12em] text-[var(--ink-faint)]"
                  >
                    Starting Daily Limit (USDC)
                  </label>
                  <input
                    id="starting-daily-limit"
                    type="text"
                    inputMode="decimal"
                    value={startingDailyLimit}
                    onChange={(e) => setStartingDailyLimit(e.target.value)}
                    placeholder="25"
                    className="mt-1.5 w-full border border-[var(--rule)] bg-[var(--bg)] px-3 py-2 font-mono text-sm text-[var(--ink)] tabular-nums"
                  />
                </div>
                <button
                  type="submit"
                  disabled={personalBusy !== null}
                  className="btn-gold shrink-0 justify-center"
                >
                  {personalBusy === "attach" ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <ShieldCheck className="h-3.5 w-3.5" />
                  )}
                  {personalBusy === "attach"
                    ? "SIGNING IN FREIGHTER..."
                    : "ENABLE AGENT & DAILY LIMIT"}
                </button>
              </form>
            ) : (
              <div className="mt-4 space-y-5">
                {activeUserSmartAccountId && (
                  <div className="flex flex-col justify-between gap-3 border border-[var(--ok)]/30 bg-[var(--ok)]/5 p-3.5 sm:flex-row sm:items-center">
                    <div className="min-w-0">
                      <div className="font-mono text-[10px] font-semibold uppercase tracking-[0.1em] text-[var(--ok)]">
                        {isPasskeySession
                          ? "Step 2 · Fund Your Passkey Smart Account (Testnet USDC)"
                          : "Ready · Personal Smart Account Active"}
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-2 font-mono text-xs text-[var(--ink)]">
                        <span className="truncate">{activeUserSmartAccountId}</span>
                        <button
                          type="button"
                          onClick={() => {
                            if (typeof navigator !== "undefined" && navigator.clipboard) {
                              navigator.clipboard.writeText(activeUserSmartAccountId);
                              setCopiedAccount(true);
                              setTimeout(() => setCopiedAccount(false), 1800);
                            }
                          }}
                          className="inline-flex items-center gap-1 border border-[var(--rule)] bg-[var(--memo)] px-2 py-0.5 text-[10px] font-semibold uppercase text-[var(--ink)] transition hover:border-[var(--gold)]"
                        >
                          {copiedAccount ? (
                            <Check className="h-3 w-3 text-[var(--ok)]" />
                          ) : (
                            <Copy className="h-3 w-3 text-[var(--gold)]" />
                          )}
                          <span>{copiedAccount ? "COPIED" : "COPY ADDRESS"}</span>
                        </button>
                      </div>
                    </div>
                    <Link
                      href="/gate"
                      className="btn-gold shrink-0 justify-center px-3.5 py-2 text-[11px]"
                    >
                      USE THIS ACCOUNT ON GATE
                      <ArrowRight className="h-3.5 w-3.5" />
                    </Link>
                  </div>
                )}

                {balances.length > 0 && (
                  <div className="flex flex-wrap items-center gap-3 border border-[var(--rule-soft)] bg-[var(--bg)] px-4 py-2.5 font-mono text-xs">
                    <span className="text-[10px] uppercase tracking-[0.12em] text-[var(--ink-faint)]">
                      WALLET BALANCES
                    </span>
                    {balances.map((b) => (
                      <span key={b.code} className="tabular-nums text-[var(--ink)]">
                        <span className="text-[var(--ink-dim)]">{b.code}:</span>{" "}
                        <strong>{formatStroops(b.balanceStroops, undefined, 2)}</strong>
                      </span>
                    ))}
                  </div>
                )}

                {ownerPublicKey && (
                  <>
                    <p className="text-xs text-[var(--ink-dim)]">
                      Your connected Freighter wallet is the Admin (Rule #0), so
                      only you can raise this on-chain ceiling or withdraw
                      funds.
                    </p>
                    <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                      {/* Deposit USDC */}
                      <form
                        onSubmit={handleFundAccount}
                        className="flex flex-col gap-2.5 border border-[var(--rule-soft)] bg-[var(--bg)] p-4 sm:flex-row sm:items-end"
                      >
                        <div className="flex-1">
                          <label
                            htmlFor="deposit-usdc-amount"
                            className="block font-mono text-[10px] uppercase tracking-[0.12em] text-[var(--ink-faint)]"
                          >
                            Deposit USDC Amount
                          </label>
                          <input
                            id="deposit-usdc-amount"
                            type="text"
                            inputMode="decimal"
                            value={fundAmount}
                            onChange={(e) => setFundAmount(e.target.value)}
                            placeholder="10"
                            className="mt-1.5 w-full border border-[var(--rule)] bg-[var(--memo)] px-3 py-2 font-mono text-sm text-[var(--ink)] tabular-nums"
                          />
                        </div>
                        <button
                          type="submit"
                          disabled={personalBusy !== null}
                          className="btn-gold shrink-0 justify-center"
                        >
                          {personalBusy === "fund" ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Coins className="h-3.5 w-3.5" />
                          )}
                          {personalBusy === "fund" ? "SIGNING..." : "DEPOSIT USDC"}
                        </button>
                      </form>

                      {/* Raise / Update On-Chain Ceiling */}
                      <form
                        onSubmit={handleUpdateOnChainCeiling}
                        className="flex flex-col gap-2.5 border border-[var(--rule-soft)] bg-[var(--bg)] p-4 sm:flex-row sm:items-end"
                      >
                        <div className="flex-1">
                          <label
                            htmlFor="new-onchain-ceiling"
                            className="block font-mono text-[10px] uppercase tracking-[0.12em] text-[var(--ink-faint)]"
                          >
                            Raise / Update On-Chain Ceiling (USDC)
                          </label>
                          <input
                            id="new-onchain-ceiling"
                            type="text"
                            inputMode="decimal"
                            value={newCeiling}
                            onChange={(e) => setNewCeiling(e.target.value)}
                            placeholder="50"
                            className="mt-1.5 w-full border border-[var(--rule)] bg-[var(--memo)] px-3 py-2 font-mono text-sm text-[var(--ink)] tabular-nums"
                          />
                        </div>
                        <button
                          type="submit"
                          disabled={personalBusy !== null}
                          className="btn-hairline shrink-0 justify-center"
                        >
                          {personalBusy === "limit" ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <SlidersHorizontal className="h-3.5 w-3.5" />
                          )}
                          {personalBusy === "limit"
                            ? "SIGNING..."
                            : "UPDATE CEILING"}
                        </button>
                      </form>
                    </div>
                  </>
                )}

                {/* Account Safety & Recovery Panel */}
                <div className="border border-[var(--rule)] bg-[var(--bg)] p-4 sm:p-5">
                  <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--rule-soft)] pb-3">
                    <div className="inline-flex items-center gap-2 font-mono text-xs font-semibold uppercase tracking-[0.12em] text-[var(--ink)]">
                      <ShieldAlert className="h-4 w-4 text-[var(--gold)]" />
                      <span>Account Safety &amp; Recovery</span>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 font-mono text-[10px]">
                      {/* Agent Access Status */}
                      <span
                        className={`border px-2 py-0.5 font-semibold uppercase tracking-[0.08em] ${
                          agentRuleActive
                            ? "border-[var(--ok)]/30 bg-[var(--ok)]/10 text-[var(--ok)]"
                            : "border-[var(--reject)]/35 bg-[var(--reject)]/10 text-[var(--reject)]"
                        }`}
                      >
                        AGENT: {agentRuleActive ? "ACTIVE" : "REVOKED"}
                      </span>

                      {/* On-Chain Storage Health (TTL) Badge */}
                      <span
                        title={
                          securityInfo
                            ? `Live until ledger ${securityInfo.liveUntilLedgerSeq} (latest ${securityInfo.latestLedger})`
                            : "On-chain Soroban contract storage TTL"
                        }
                        className="inline-flex items-center gap-1 border border-[var(--rule)] bg-[var(--memo)] px-2 py-0.5 font-semibold uppercase tracking-[0.08em] text-[var(--ink)]"
                      >
                        <HeartPulse className="h-3 w-3 text-[var(--ok)]" />
                        {securityLoading ? (
                          <span>TTL: CHECKING...</span>
                        ) : securityInfo ? (
                          <span>
                            TTL: ~{ttlDays}D (
                            {securityInfo.remainingTtlLedgers.toLocaleString()}{" "}
                            LEDGERS) · {securityInfo.adminSignersCount} ADMIN
                          </span>
                        ) : (
                          <span>TTL: HEALTHY</span>
                        )}
                      </span>
                    </div>
                  </div>

                  {!ownerPublicKey && (
                    <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border border-[var(--gold)]/35 bg-[var(--gold)]/10 p-2.5 font-mono text-[11px] text-[var(--ink-dim)]">
                      <span>
                        Passkey session active. Connect a Freighter Admin or
                        Backup Guardian wallet to sign withdrawals, revocations,
                        or guardian updates.
                      </span>
                      <button
                        type="button"
                        onClick={handleConnectWallet}
                        disabled={connectingWallet}
                        className="link-editorial font-semibold uppercase text-[var(--gold)]"
                      >
                        {connectingWallet
                          ? "CONNECTING..."
                          : "CONNECT FREIGHTER"}
                      </button>
                    </div>
                  )}

                  <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-3">
                    {/* Withdraw USDC to Wallet */}
                    <form
                      onSubmit={handleWithdrawToWallet}
                      className="flex flex-col justify-between gap-3 border border-[var(--rule-soft)] bg-[var(--memo)] p-3.5"
                    >
                      <div>
                        <label
                          htmlFor="withdraw-usdc-amount"
                          className="block font-mono text-[10px] font-semibold uppercase tracking-[0.1em] text-[var(--ink-dim)]"
                        >
                          Withdraw USDC to Wallet
                        </label>
                        <input
                          id="withdraw-usdc-amount"
                          type="text"
                          inputMode="decimal"
                          value={withdrawAmount}
                          onChange={(e) => setWithdrawAmount(e.target.value)}
                          placeholder="5"
                          className="mt-2 w-full border border-[var(--rule)] bg-[var(--bg)] px-3 py-1.5 font-mono text-sm text-[var(--ink)] tabular-nums"
                        />
                      </div>
                      <button
                        type="submit"
                        disabled={!ownerPublicKey || personalBusy !== null}
                        className="btn-hairline w-full justify-center disabled:opacity-50"
                      >
                        {personalBusy === "withdraw" ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <ArrowDownToLine className="h-3.5 w-3.5" />
                        )}
                        {personalBusy === "withdraw"
                          ? "SIGNING..."
                          : "WITHDRAW USDC"}
                      </button>
                    </form>

                    {/* Add Backup Guardian (G…) */}
                    <form
                      onSubmit={handleAddBackupGuardian}
                      className="flex flex-col justify-between gap-3 border border-[var(--rule-soft)] bg-[var(--memo)] p-3.5"
                    >
                      <div>
                        <label
                          htmlFor="backup-guardian-key"
                          className="block font-mono text-[10px] font-semibold uppercase tracking-[0.1em] text-[var(--ink-dim)]"
                        >
                          Add Backup Guardian (G…)
                        </label>
                        <input
                          id="backup-guardian-key"
                          type="text"
                          value={guardianAddress}
                          onChange={(e) => setGuardianAddress(e.target.value)}
                          placeholder="G..."
                          className="mt-2 w-full border border-[var(--rule)] bg-[var(--bg)] px-3 py-1.5 font-mono text-xs text-[var(--ink)]"
                        />
                      </div>
                      <button
                        type="submit"
                        disabled={!ownerPublicKey || personalBusy !== null}
                        className="btn-hairline w-full justify-center disabled:opacity-50"
                      >
                        {personalBusy === "guardian" ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <UserPlus className="h-3.5 w-3.5" />
                        )}
                        {personalBusy === "guardian"
                          ? "SIGNING..."
                          : "ADD GUARDIAN"}
                      </button>
                    </form>

                    {/* Emergency Kill Switch: Revoke Agent Access */}
                    <div className="flex flex-col justify-between gap-3 border border-[var(--reject)]/35 bg-[var(--reject)]/5 p-3.5">
                      <div>
                        <div className="font-mono text-[10px] font-semibold uppercase tracking-[0.1em] text-[var(--reject)]">
                          Emergency Kill Switch
                        </div>
                        <p className="mt-1 text-[11px] leading-relaxed text-[var(--ink-dim)]">
                          Immediately revoke the AI agent&apos;s on-chain
                          signing permission.
                        </p>
                      </div>

                      {!confirmRevoke ? (
                        <button
                          type="button"
                          disabled={
                            !ownerPublicKey ||
                            !agentRuleActive ||
                            personalBusy !== null
                          }
                          onClick={() => setConfirmRevoke(true)}
                          className="inline-flex w-full items-center justify-center gap-1.5 border border-[var(--reject)] bg-[var(--reject)] px-3 py-2 font-mono text-[11px] font-semibold uppercase tracking-[0.08em] text-white transition hover:opacity-90 disabled:opacity-45"
                        >
                          <ShieldOff className="h-3.5 w-3.5" />
                          {agentRuleActive
                            ? "REVOKE AGENT ACCESS"
                            : "AGENT ACCESS REVOKED"}
                        </button>
                      ) : (
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={personalBusy !== null}
                            onClick={handleRevokeAgentAccess}
                            className="inline-flex flex-1 items-center justify-center gap-1 border border-[var(--reject)] bg-[var(--reject)] px-2.5 py-2 font-mono text-[10px] font-semibold uppercase text-white transition hover:opacity-90 disabled:opacity-50"
                          >
                            {personalBusy === "revoke" && (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            )}
                            CONFIRM REVOKE
                          </button>
                          <button
                            type="button"
                            disabled={personalBusy !== null}
                            onClick={() => setConfirmRevoke(false)}
                            className="border border-[var(--rule)] bg-[var(--bg)] px-2.5 py-2 font-mono text-[10px] font-semibold uppercase text-[var(--ink-dim)]"
                          >
                            CANCEL
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {personalNotice && (
          <div
            className={`mt-4 flex flex-wrap items-center justify-between gap-2 border p-2.5 font-mono text-xs ${
              personalNotice.tone === "ok"
                ? "border-[var(--ok)]/40 bg-[var(--ok)]/10 text-[var(--ok)]"
                : "border-[var(--reject)]/40 bg-[var(--reject)]/10 text-[var(--reject)]"
            }`}
          >
            <span>{personalNotice.text}</span>
            {personalNotice.txHash && (
              <a
                href={stellarTxUrl(personalNotice.txHash)}
                target="_blank"
                rel="noreferrer"
                className="link-editorial inline-flex items-center gap-1 font-semibold underline"
              >
                VIEW TX
                <ExternalLink className="h-3 w-3" />
              </a>
            )}
          </div>
        )}
      </section>
      )}

      {/* Top Grid: Smart Account Card + Editable Policy Form (shown in Demo Mode or Tab 2) */}
      {(!isConnectedAccount || policyTab === "rules") && (
      <>
      <div className="mt-8">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="font-mono text-[10px] uppercase tracking-[0.14em] text-[var(--ink-faint)]">
              {activeUserSmartAccountId
                ? "INSPECTING YOUR PERSONAL SMART ACCOUNT & POLICY"
                : "INSPECTING SHARED DEMO SMART ACCOUNT & POLICY"}
            </div>
          </div>
        </div>
      </div>
      <div className="mt-4 grid grid-cols-1 gap-8 lg:grid-cols-[1fr_1.1fr]">
        {/* Smart Account Status Card */}
        <div className="border border-[var(--rule)] bg-[var(--memo)] p-5 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--rule-soft)] pb-4">
            <div className="inline-flex items-center gap-2 font-mono text-xs font-semibold uppercase tracking-[0.12em] text-[var(--ink)]">
              <ShieldCheck className="h-4 w-4 text-[var(--ok)]" />
              <span>OpenZeppelin Smart Account</span>
            </div>
            {loading ? (
              <span className="inline-block h-5 w-24 animate-pulse border border-[var(--rule)] bg-[var(--surface-2)]" />
            ) : (
              <span
                className={`border px-2 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-[0.1em] ${
                  testnetLive
                    ? "border-[var(--ok)]/30 bg-[var(--ok)]/10 text-[var(--ok)]"
                    : "border-[var(--gold)]/35 bg-[var(--gold)]/10 text-[var(--gold)]"
                }`}
              >
                {testnetLive ? "LIVE TESTNET" : "SIMULATED"}
              </span>
            )}
          </div>

          <div className="mt-4 space-y-3 font-mono text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[var(--ink-faint)]">CONTRACT ID</span>
              <a
                href={stellarContractUrl(smartAccountId)}
                target="_blank"
                rel="noreferrer"
                className="link-editorial inline-flex items-center gap-1 font-semibold text-[var(--ink)]"
              >
                {truncateAddress(smartAccountId, 7, 6)}
                <ExternalLink className="h-3 w-3 text-[var(--gold)]" />
              </a>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-[var(--ink-faint)]">SPENDING LIMIT</span>
              <a
                href={stellarContractUrl(
                  STELLAR_TESTNET.SPENDING_LIMIT_POLICY_CONTRACT_ID,
                )}
                target="_blank"
                rel="noreferrer"
                className="link-editorial inline-flex items-center gap-1 text-[var(--ink-dim)]"
              >
                {truncateAddress(
                  STELLAR_TESTNET.SPENDING_LIMIT_POLICY_CONTRACT_ID,
                  7,
                  5,
                )}
                <ExternalLink className="h-3 w-3" />
              </a>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-[var(--ink-faint)]">SWAP GUARD POLICY</span>
              <a
                href={stellarContractUrl(
                  STELLAR_TESTNET.SWAP_GUARD_POLICY_CONTRACT_ID,
                )}
                target="_blank"
                rel="noreferrer"
                className="link-editorial inline-flex items-center gap-1 text-[var(--ink-dim)]"
              >
                {truncateAddress(
                  STELLAR_TESTNET.SWAP_GUARD_POLICY_CONTRACT_ID,
                  7,
                  5,
                )}
                <ExternalLink className="h-3 w-3" />
              </a>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-[var(--ink-faint)]">ED25519 VERIFIER</span>
              <a
                href={stellarContractUrl(
                  STELLAR_TESTNET.ED25519_VERIFIER_CONTRACT_ID,
                )}
                target="_blank"
                rel="noreferrer"
                className="link-editorial inline-flex items-center gap-1 text-[var(--ink-dim)]"
              >
                {truncateAddress(
                  STELLAR_TESTNET.ED25519_VERIFIER_CONTRACT_ID,
                  7,
                  5,
                )}
                <ExternalLink className="h-3 w-3" />
              </a>
            </div>
          </div>

          {/* Live Balance & 24h Spend Meter */}
          <div className="mt-6 border border-[var(--rule-soft)] bg-[var(--bg)] p-4">
            {!loading && (loadError || !sl) ? (
              <div className="flex flex-col items-start justify-between gap-3 border border-[var(--reject)]/40 bg-[var(--reject)]/10 p-3.5 font-mono text-xs text-[var(--reject)] sm:flex-row sm:items-center">
                <div>
                  <div className="font-semibold uppercase tracking-[0.08em]">
                    API Unavailable — Retry
                  </div>
                  <div className="mt-1 text-[11px] opacity-90">
                    {loadError ??
                      "Could not read live on-chain balance and 24h spending ceiling from Previa API."}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={loadData}
                  className="btn-hairline shrink-0 border-[var(--reject)]/45 bg-[var(--memo)] px-3 py-1.5 text-[10px] text-[var(--ink)]"
                >
                  RETRY
                </button>
              </div>
            ) : (
              <>
                <div className="grid grid-cols-2 gap-4 font-mono">
                  <div>
                    <div className="text-[10px] uppercase tracking-[0.12em] text-[var(--ink-faint)]">
                      SOROBAN BALANCE
                    </div>
                    <div className="mt-1 text-lg font-semibold text-[var(--ink)] tabular-nums">
                      {loading ? (
                        <span className="inline-block h-6 w-24 animate-pulse bg-[var(--surface-2)]" />
                      ) : (
                        formatStroops(sl!.balanceStroops, assetSymbol, 2)
                      )}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] uppercase tracking-[0.12em] text-[var(--ink-faint)]">
                      ON-CHAIN CEILING
                    </div>
                    <div className="mt-1 text-lg font-semibold text-[var(--gold)] tabular-nums">
                      {loading ? (
                        <span className="inline-block h-6 w-24 animate-pulse bg-[var(--surface-2)]" />
                      ) : (
                        formatStroops(sl!.onChainLimitStroops, assetSymbol, 2)
                      )}
                    </div>
                  </div>
                </div>

                <div className="mt-4">
                  <div className="flex justify-between font-mono text-[10px] uppercase tracking-[0.1em] text-[var(--ink-dim)]">
                    <span>24H SPEND METER</span>
                    <span className="tabular-nums">
                      {loading ? (
                        <span className="inline-block h-3.5 w-28 animate-pulse bg-[var(--surface-2)]" />
                      ) : (
                        <>
                          {formatStroops(sl!.spentTodayStroops, assetSymbol, 2)}{" "}
                          /{" "}
                          {formatStroops(
                            sl!.activeDailyCapStroops,
                            assetSymbol,
                            2,
                          )}
                        </>
                      )}
                    </span>
                  </div>
                  <div className="mt-1.5 h-2 w-full rounded-full bg-[var(--surface-2)]">
                    <div
                      className="h-full rounded-full bg-[var(--gold-fill)] transition-all duration-300"
                      style={{ width: loading ? "0%" : `${spendPct}%` }}
                    />
                  </div>
                </div>
              </>
            )}

            <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--rule-soft)] pt-3">
              <button
                type="button"
                onClick={() => handleRunAttackTest("overspend")}
                disabled={Boolean(busyMap.overspend)}
                className="btn-hairline py-1.5 px-3 text-xs"
              >
                {busyMap.overspend ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <ShieldAlert className="h-3.5 w-3.5 text-[var(--reject)]" />
                )}
                Try to bypass this
              </button>
              <Link
                href="/judge"
                className="link-editorial text-xs font-medium text-[var(--ink-dim)] hover:text-[var(--ink)]"
              >
                Open all 6 judge checks →
              </Link>
            </div>
          </div>
        </div>

        {/* Editable Policy Form */}
        <form
          onSubmit={handleSavePolicy}
          className="border border-[var(--rule)] bg-[var(--memo)] p-5 sm:p-6"
        >
          <div className="border-b border-[var(--rule-soft)] pb-4">
            <div className="font-mono text-xs font-semibold uppercase tracking-[0.12em] text-[var(--ink)]">
              Risk &amp; Spending Policy Rules
            </div>
            <p className="mt-1 text-xs text-[var(--ink-dim)]">
              Enforced deterministically on every transaction evaluated by the gate.
            </p>
          </div>

          <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label
                htmlFor="policy-daily-cap"
                className="block font-mono text-[10px] uppercase tracking-[0.12em] text-[var(--ink-faint)]"
              >
                Active Daily Cap ({assetSymbol})
              </label>
              <input
                id="policy-daily-cap"
                type="text"
                value={dailyCap}
                onChange={(e) => setDailyCap(e.target.value)}
                className="mt-1.5 w-full border border-[var(--rule)] bg-[var(--bg)] px-3 py-2 font-mono text-sm text-[var(--ink)] tabular-nums"
              />
            </div>

            <div>
              <label
                htmlFor="policy-pertx-cap"
                className="block font-mono text-[10px] uppercase tracking-[0.12em] text-[var(--ink-faint)]"
              >
                Per-Transaction Max ({assetSymbol})
              </label>
              <input
                id="policy-pertx-cap"
                type="text"
                value={perTxCap}
                onChange={(e) => setPerTxCap(e.target.value)}
                className="mt-1.5 w-full border border-[var(--rule)] bg-[var(--bg)] px-3 py-2 font-mono text-sm text-[var(--ink)] tabular-nums"
              />
            </div>

            <div>
              <label
                htmlFor="policy-human-threshold"
                className="block font-mono text-[10px] uppercase tracking-[0.12em] text-[var(--ink-faint)]"
              >
                Human-Approval Threshold ({assetSymbol})
              </label>
              <input
                id="policy-human-threshold"
                type="text"
                value={humanThreshold}
                onChange={(e) => setHumanThreshold(e.target.value)}
                className="mt-1.5 w-full border border-[var(--rule)] bg-[var(--bg)] px-3 py-2 font-mono text-sm text-[var(--ink)] tabular-nums"
              />
            </div>

            <div>
              <label
                htmlFor="policy-slippage"
                className="block font-mono text-[10px] uppercase tracking-[0.12em] text-[var(--ink-faint)]"
              >
                Max Price Slippage (%)
              </label>
              <input
                id="policy-slippage"
                type="number"
                step="0.01"
                min={0.01}
                max={50}
                value={maxSlippagePct}
                onChange={(e) => setMaxSlippagePct(e.target.value)}
                className="mt-1.5 w-full border border-[var(--rule)] bg-[var(--bg)] px-3 py-2 font-mono text-sm text-[var(--ink)] tabular-nums"
              />
            </div>
          </div>

          {Number.isFinite(Number(humanThreshold)) &&
            Number.isFinite(Number(perTxCap)) &&
            Number(humanThreshold) >= Number(perTxCap) && (
              <div className="mt-3 flex items-start gap-2 border border-[var(--review)]/45 bg-[var(--review)]/10 p-2.5 font-mono text-[11px] text-[var(--review)]">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>
                  Human-Approval Threshold ({humanThreshold} {assetSymbol}) is{" "}
                  &ge; Per-Transaction Max ({perTxCap} {assetSymbol}). Set
                  Human-Approval Threshold lower than Per-Transaction Max so
                  transactions can pause for human review instead of being
                  auto-rejected.
                </span>
              </div>
            )}

          <div className="mt-4 space-y-2.5 border-t border-[var(--rule-soft)] pt-4">
            <label className="flex cursor-pointer items-center justify-between gap-3">
              <span className="text-xs text-[var(--ink)]">
                Block tokens an issuer can freeze or take back
              </span>
              <input
                type="checkbox"
                checked={blockClawback}
                onChange={(e) => setBlockClawback(e.target.checked)}
                className="h-4 w-4 accent-[var(--gold)]"
              />
            </label>

            <label className="flex cursor-pointer items-center justify-between gap-3">
              <span className="text-xs text-[var(--ink)]">
                Require verified domain proof for unknown tokens
              </span>
              <input
                type="checkbox"
                checked={requireToml}
                onChange={(e) => setRequireToml(e.target.checked)}
                className="h-4 w-4 accent-[var(--gold)]"
              />
            </label>
          </div>

          <div className="mt-4 border-t border-[var(--rule-soft)] pt-4">
            <label
              htmlFor="operator-key-input"
              className="block font-mono text-[10px] uppercase tracking-[0.12em] text-[var(--ink-faint)]"
            >
              Admin Passcode (Optional)
            </label>
            <input
              id="operator-key-input"
              type="password"
              autoComplete="off"
              value={operatorKey}
              onChange={(e) => handleOperatorKeyChange(e.target.value)}
              placeholder="Enter passcode if required by server"
              className="mt-1.5 w-full border border-[var(--rule)] bg-[var(--bg)] px-3 py-2 font-mono text-xs text-[var(--ink)]"
            />
          </div>

          {saveNotice && (
            <div
              className={`mt-4 border p-2.5 font-mono text-xs ${
                saveNotice.tone === "ok"
                  ? "border-[var(--ok)]/40 bg-[var(--ok)]/10 text-[var(--ok)]"
                  : "border-[var(--reject)]/40 bg-[var(--reject)]/10 text-[var(--reject)]"
              }`}
            >
              {saveNotice.text}
            </div>
          )}

          <div className="mt-5 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <div className="flex flex-col">
              <button
                type="submit"
                disabled={saving || updatingCap}
                className="btn-gold w-full justify-center"
              >
                {saving ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Save className="h-3.5 w-3.5" />
                )}
                SAVE POLICY CONFIGURATION
              </button>
              <span className="mt-1.5 text-center font-mono text-[10px] text-[var(--ink-faint)]">
                Saves all off-chain risk rules &amp; thresholds
              </span>
            </div>
            <div className="flex flex-col">
              <button
                type="button"
                disabled={saving || updatingCap}
                onClick={handleUpdateDailyCap}
                className="btn-hairline w-full justify-center"
              >
                {updatingCap ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <ShieldCheck className="h-3.5 w-3.5" />
                )}
                UPDATE DAILY CAP
              </button>
              <span className="mt-1.5 text-center font-mono text-[10px] text-[var(--ink-faint)]">
                Tightens active 24h cap (≤ on-chain ceiling)
              </span>
            </div>
          </div>
        </form>
      </div>

      {/* Red-Team __check_auth Attack Tests */}
      <section className="mt-12">
        <div className="sec-no">
          <span className="sec-no-num">03</span>
          <span>SOROBAN __CHECK_AUTH RED-TEAM TESTS</span>
        </div>
        <h2 className="mt-3 text-2xl font-light tracking-[-0.02em] text-[var(--ink)]">
          Verify On-Chain Smart Account Enforcement
        </h2>
        <p className="mt-1 text-sm text-[var(--ink-dim)]">
          Simulate three adversarial agent key attacks against the OpenZeppelin
          Smart Account <code className="code-token">__check_auth</code>{" "}
          validator.
        </p>

        <div className="mt-6 grid grid-cols-1 gap-5 md:grid-cols-3">
          {ATTACK_TESTS.map((test) => {
            const entry = testResults[test.type];
            const isRunning = Boolean(busyMap[test.type]);

            return (
              <div
                key={test.type}
                className="flex flex-col justify-between border border-[var(--rule)] bg-[var(--memo)] p-5"
              >
                <div>
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-[11px] font-semibold text-[var(--gold)]">
                      TEST {test.code}
                    </span>
                    {test.icon}
                  </div>
                  <h3 className="mt-2 text-base font-medium text-[var(--ink)]">
                    {test.title}
                  </h3>
                  <p className="mt-1 text-xs leading-relaxed text-[var(--ink-dim)]">
                    {test.subtitle}
                  </p>
                </div>

                <div className="mt-5">
                  <button
                    type="button"
                    disabled={isRunning || loading}
                    onClick={() => handleRunAttackTest(test.type)}
                    className="btn-hairline w-full justify-center"
                  >
                    {loading ? (
                      <>
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        CHECKING NETWORK...
                      </>
                    ) : isRunning ? (
                      <>
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        TESTING...
                      </>
                    ) : (
                      <>
                        <Terminal className="h-3.5 w-3.5" />
                        {testnetLive ? "RUN LIVE TESTNET" : "INSPECT RECORDED"}
                      </>
                    )}
                  </button>

                  {entry && (
                    <div className="mt-3 border border-[var(--rule-soft)] bg-[var(--bg)] p-3 font-mono text-[11px]">
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1 font-semibold text-[var(--ok)]">
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          {entry.result.actualOutcome}
                        </span>
                        <span
                          className={`border px-1.5 py-0.5 text-[9px] font-semibold uppercase ${
                            entry.live
                              ? "border-[var(--ok)]/30 bg-[var(--ok)]/10 text-[var(--ok)]"
                              : "border-[var(--gold)]/35 bg-[var(--gold)]/10 text-[var(--gold)]"
                          }`}
                        >
                          {entry.live ? "LIVE TESTNET" : "RECORDED REFERENCE"}
                        </span>
                      </div>
                      <div className="mt-2 text-[10px] text-[var(--ink-dim)]">
                        {entry.result.errorMessage ?? entry.result.attemptedAction}
                      </div>
                      {entry.result.transactionHash && (
                        <a
                          href={stellarTxUrl(entry.result.transactionHash)}
                          target="_blank"
                          rel="noreferrer"
                          className="link-editorial mt-2 inline-flex items-center gap-1 text-[10px] text-[var(--gold)]"
                        >
                          VIEW TX
                          <ExternalLink className="h-2.5 w-2.5" />
                        </a>
                      )}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </section>
      </>
      )}
    </div>
  );
}
