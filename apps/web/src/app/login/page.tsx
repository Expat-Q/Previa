"use client";

import React, { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Coins,
  Fingerprint,
  Loader2,
  PlusCircle,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Wallet,
} from "lucide-react";
import {
  ApiError,
  api,
  decimalToStroops,
  stellarTxUrl,
  truncateAddress,
  type UserSmartAccountRecord,
} from "@/lib/api";
import {
  WALLET_CHANGED_EVENT,
  connectFreighterWallet,
  disconnectFreighterWallet,
  getStoredWalletState,
  setDemoModeSession,
  setPasskeyWalletSession,
  setStoredSessionToken,
  setStoredUserSmartAccount,
  signMessageWithFreighter,
  signTxWithFreighter,
  type AuthType,
} from "@/lib/freighter";
import {
  authenticateExistingPasskey,
  createPasskeyCredential,
  signPasskeyChallenge,
} from "@/lib/passkey";

const PASSKEY_PUBKEY_STORAGE = "eb_passkey_public_key_hex";

export default function LoginPage() {
  const router = useRouter();
  const [ownerPublicKey, setOwnerPublicKey] = useState<string | null>(null);
  const [userSmartAccountId, setUserSmartAccountId] = useState<string | null>(
    null,
  );
  const [authType, setAuthType] = useState<AuthType | null>(null);
  const [freighterNetwork, setFreighterNetwork] = useState<string | null>(null);
  const [networkMismatch, setNetworkMismatch] = useState(false);

  const [personalAccount, setPersonalAccount] =
    useState<UserSmartAccountRecord | null>(null);
  const [horizonFunded, setHorizonFunded] = useState<boolean | null>(null);
  const [checkingAccount, setCheckingAccount] = useState(false);

  const [passkeyDailyLimit, setPasskeyDailyLimit] = useState("25");
  const [startingDailyLimit, setStartingDailyLimit] = useState("25");

  // Decoupled loading states so Freighter actions never disable Passkey buttons
  const [passkeyLoading, setPasskeyLoading] = useState<
    "create" | "login" | "recover" | null
  >(null);
  const [freighterLoading, setFreighterLoading] = useState<
    "connect" | "verify" | "friendbot" | "deploy" | "attach" | null
  >(null);

  // Inline Passkey recovery state (shown when lookup returns 404 / canRecover)
  const [showRecovery, setShowRecovery] = useState(false);
  const [recoveryCredentialId, setRecoveryCredentialId] = useState<string | null>(
    null,
  );
  const [recoverySmartAccountId, setRecoverySmartAccountId] = useState("");
  const [recoveryPublicKeyHex, setRecoveryPublicKeyHex] = useState("");

  const [notice, setNotice] = useState<{
    tone: "ok" | "reject";
    text: string;
    txHash?: string;
  } | null>(null);

  const syncWallet = useCallback(() => {
    const state = getStoredWalletState();
    setOwnerPublicKey(state.ownerPublicKey);
    setUserSmartAccountId(state.userSmartAccountId);
    setAuthType(state.authType);
    setFreighterNetwork(state.network);
    setNetworkMismatch(state.networkMismatch);
  }, []);

  useEffect(() => {
    syncWallet();
    window.addEventListener(WALLET_CHANGED_EVENT, syncWallet);
    window.addEventListener("storage", syncWallet);
    return () => {
      window.removeEventListener(WALLET_CHANGED_EVENT, syncWallet);
      window.removeEventListener("storage", syncWallet);
    };
  }, [syncWallet]);

  const checkFreighterAccount = useCallback(
    async (pubKey: string, mismatch: boolean) => {
      setCheckingAccount(true);
      try {
        const res = await api.getUserAccounts(pubKey);
        const match = res.accounts[0] ?? null;
        setPersonalAccount(match);
        if (match) {
          setStoredUserSmartAccount(match.smartAccountId);
        }
      } catch {
        setPersonalAccount(null);
      }

      if (!mismatch) {
        try {
          const horizonRes = await fetch(
            `https://horizon-testnet.stellar.org/accounts/${encodeURIComponent(pubKey)}`,
          );
          setHorizonFunded(horizonRes.ok);
        } catch {
          setHorizonFunded(null);
        }
      } else {
        setHorizonFunded(null);
      }
      setCheckingAccount(false);
    },
    [],
  );

  useEffect(() => {
    if (authType === "freighter" && ownerPublicKey) {
      checkFreighterAccount(ownerPublicKey, networkMismatch);
    }
  }, [authType, ownerPublicKey, networkMismatch, checkFreighterAccount]);

  async function handleCreatePasskey(e: React.FormEvent) {
    e.preventDefault();
    setPasskeyLoading("create");
    setNotice(null);
    setShowRecovery(false);
    try {
      decimalToStroops(passkeyDailyLimit);
      const { credentialIdBase64Url, publicKeyHex } =
        await createPasskeyCredential();
      try {
        window.localStorage.setItem(PASSKEY_PUBKEY_STORAGE, publicKeyHex);
      } catch {
        // ignore storage errors
      }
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
      router.push("/policy");
    } catch (err) {
      setNotice({
        tone: "reject",
        text:
          err instanceof Error
            ? err.message
            : "Failed to create Passkey Smart Account.",
      });
    } finally {
      setPasskeyLoading(null);
    }
  }

  async function handleLoginPasskey() {
    setPasskeyLoading("login");
    setNotice(null);
    try {
      const { credentialIdBase64Url } = await authenticateExistingPasskey();

      // Step 1: Check whether server has this passkey registered
      try {
        await api.lookupPasskeyAccount(credentialIdBase64Url);
      } catch (lookupErr) {
        const isRecoverable =
          (lookupErr instanceof ApiError &&
            (lookupErr.status === 404 || lookupErr.canRecover)) ||
          (lookupErr instanceof Error &&
            lookupErr.message.includes("No Passkey Smart Account found"));
        if (isRecoverable) {
          setRecoveryCredentialId(credentialIdBase64Url);
          try {
            const cachedPub = window.localStorage.getItem(PASSKEY_PUBKEY_STORAGE);
            if (cachedPub && !recoveryPublicKeyHex) {
              setRecoveryPublicKeyHex(cachedPub);
            }
          } catch {
            // ignore storage errors
          }
          setShowRecovery(true);
          setNotice({
            tone: "reject",
            text: "No Passkey Smart Account record found on this server. Paste your C… Smart Account ID below to verify on-chain and recover.",
          });
          return;
        }
        throw lookupErr;
      }

      // Step 2: Request server-issued single-use WebAuthn challenge
      const challenge = await api.requestAuthChallenge(
        "passkey",
        credentialIdBase64Url,
      );

      // Step 3: Sign server challenge with Passkey
      const assertion = await signPasskeyChallenge(
        challenge.nonce,
        credentialIdBase64Url,
      );

      // Step 4: Verify assertion on server to mint verified sessionToken
      const verified = await api.verifyPasskeyAuth({
        credentialId: assertion.credentialIdBase64Url,
        nonce: challenge.nonce,
        clientDataJSONBase64Url: assertion.clientDataJSONBase64Url,
        authenticatorDataBase64Url: assertion.authenticatorDataBase64Url,
        signatureBase64Url: assertion.signatureBase64Url,
      });

      setShowRecovery(false);
      setPasskeyWalletSession({
        smartAccountId: verified.account.smartAccountId,
        credentialId: verified.account.credentialId,
        ownerPublicKey: null,
        sessionToken: verified.sessionToken,
      });
      router.push("/gate");
    } catch (err) {
      setNotice({
        tone: "reject",
        text:
          err instanceof Error
            ? err.message
            : "Failed to sign in with Passkey.",
      });
    } finally {
      setPasskeyLoading(null);
    }
  }

  async function handleRecoverPasskey(e: React.FormEvent) {
    e.preventDefault();
    const cleanAccountId = recoverySmartAccountId.trim();
    const cleanPubKeyHex = recoveryPublicKeyHex.trim().replace(/^0x/i, "");
    if (!/^C[A-Z2-7]{55}$/.test(cleanAccountId)) {
      setNotice({
        tone: "reject",
        text: "Enter a valid Stellar Smart Account contract ID starting with C (56 characters).",
      });
      return;
    }
    if (
      !/^[0-9a-fA-F]{130}$/.test(cleanPubKeyHex) ||
      !cleanPubKeyHex.startsWith("04")
    ) {
      setNotice({
        tone: "reject",
        text: "Enter the 65-byte uncompressed secp256r1 public key hex (130 hex chars starting with 04).",
      });
      return;
    }

    setPasskeyLoading("recover");
    setNotice(null);
    try {
      const challenge = await api.requestAuthChallenge(
        "passkey_recover",
        cleanAccountId,
      );
      const assertion = await signPasskeyChallenge(
        challenge.nonce,
        recoveryCredentialId ?? undefined,
      );
      const recovered = await api.recoverPasskeyAccount({
        smartAccountId: cleanAccountId,
        credentialId: assertion.credentialIdBase64Url,
        publicKeyHex: cleanPubKeyHex,
        nonce: challenge.nonce,
        clientDataJSONBase64Url: assertion.clientDataJSONBase64Url,
        authenticatorDataBase64Url: assertion.authenticatorDataBase64Url,
        signatureBase64Url: assertion.signatureBase64Url,
      });
      setShowRecovery(false);
      setPasskeyWalletSession({
        smartAccountId: recovered.account.smartAccountId,
        credentialId: recovered.account.credentialId,
        ownerPublicKey: null,
        sessionToken: recovered.sessionToken,
      });
      router.push("/gate");
    } catch (err) {
      setNotice({
        tone: "reject",
        text:
          err instanceof Error
            ? err.message
            : "Failed to recover Passkey Smart Account.",
      });
    } finally {
      setPasskeyLoading(null);
    }
  }

  async function verifyFreighterSession(pubKey: string): Promise<boolean> {
    setFreighterLoading("verify");
    try {
      const challenge = await api.requestAuthChallenge("freighter", pubKey);
      const signatureBase64 = await signMessageWithFreighter(
        challenge.message,
        pubKey,
      );
      const verified = await api.verifyFreighterAuth({
        ownerPublicKey: pubKey,
        nonce: challenge.nonce,
        signatureBase64,
      });
      if (verified.sessionToken) {
        setStoredSessionToken(verified.sessionToken);
      }
      return Boolean(verified.verified && verified.sessionToken);
    } catch (err) {
      setNotice({
        tone: "reject",
        text:
          err instanceof Error
            ? `${err.message} Connected in read-only mode — update Freighter or retry Sign In to authorize transactions.`
            : "Could not complete Freighter message verification. Connected in read-only mode.",
      });
      return false;
    } finally {
      setFreighterLoading(null);
    }
  }

  async function handleConnectFreighter() {
    setFreighterLoading("connect");
    setNotice(null);
    try {
      const { publicKey, networkMismatch: mismatch, syncedSmartAccountId } =
        await connectFreighterWallet();
      await checkFreighterAccount(publicKey, mismatch);
      if (!mismatch && syncedSmartAccountId) {
        const res = await api.getUserAccounts(publicKey);
        if (res.accounts[0]?.ruleAttached) {
          const verified = await verifyFreighterSession(publicKey);
          if (verified) {
            router.push("/gate");
          }
          return;
        }
      }
    } catch (err) {
      setNotice({
        tone: "reject",
        text:
          err instanceof Error ? err.message : "Failed to connect Freighter.",
      });
    } finally {
      setFreighterLoading(null);
    }
  }

  async function handleFundFriendbot() {
    if (!ownerPublicKey) return;
    setFreighterLoading("friendbot");
    setNotice(null);
    try {
      const res = await fetch(
        `https://friendbot.stellar.org?addr=${encodeURIComponent(ownerPublicKey)}`,
      );
      if (!res.ok) {
        throw new Error("Friendbot funding request failed.");
      }
      setHorizonFunded(true);
      setNotice({
        tone: "ok",
        text: "Testnet XLM funded via Friendbot. You can now deploy your Smart Account.",
      });
    } catch (err) {
      setNotice({
        tone: "reject",
        text:
          err instanceof Error
            ? err.message
            : "Failed to fund account with Friendbot.",
      });
    } finally {
      setFreighterLoading(null);
    }
  }

  async function handleDeployFreighterAccount() {
    if (!ownerPublicKey || networkMismatch) return;
    setFreighterLoading("deploy");
    setNotice(null);
    try {
      const prep = await api.prepareDeploySmartAccount(ownerPublicKey);
      if (!prep.unsignedXdr) {
        if (prep.smartAccountId) {
          setStoredUserSmartAccount(prep.smartAccountId);
          await checkFreighterAccount(ownerPublicKey, false);
          return;
        }
        throw new Error("Server did not return an unsigned deployment XDR.");
      }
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
      setStoredSessionToken(submitted.sessionToken ?? null);
      await checkFreighterAccount(ownerPublicKey, false);
      setNotice({
        tone: "ok",
        text: "Smart Account deployed. Now set your starting daily spending limit.",
        txHash: submitted.transactionHash,
      });
    } catch (err) {
      setNotice({
        tone: "reject",
        text:
          err instanceof Error
            ? err.message
            : "Failed to deploy Smart Account.",
      });
    } finally {
      setFreighterLoading(null);
    }
  }

  async function handleAttachRule(e: React.FormEvent) {
    e.preventDefault();
    const targetId = personalAccount?.smartAccountId ?? userSmartAccountId;
    if (!ownerPublicKey || !targetId || networkMismatch) return;
    setFreighterLoading("attach");
    setNotice(null);
    try {
      decimalToStroops(startingDailyLimit);
      const prep = await api.prepareAttachRule({
        ownerPublicKey,
        smartAccountId: targetId,
        dailyLimitDecimal: startingDailyLimit.trim(),
      });
      if (!prep.unsignedXdr) {
        throw new Error("Server did not return an unsigned XDR.");
      }
      const signedXdr = await signTxWithFreighter(
        prep.unsignedXdr,
        ownerPublicKey,
      );
      const submittedRule = await api.submitUserAccountTx({
        signedXdr,
        ownerPublicKey,
        smartAccountId: targetId,
        ruleAttached: true,
        deployOpId: prep.deployOpId,
      });
      setStoredSessionToken(submittedRule.sessionToken ?? null);
      router.push("/gate");
    } catch (err) {
      setNotice({
        tone: "reject",
        text:
          err instanceof Error ? err.message : "Failed to enable daily limit.",
      });
    } finally {
      setFreighterLoading(null);
    }
  }

  function handleEnterDemo() {
    setDemoModeSession(true);
    router.push("/demo");
  }

  const isPasskeyActive =
    authType === "passkey" && Boolean(userSmartAccountId);
  const isFreighterReady =
    authType === "freighter" &&
    Boolean(ownerPublicKey && userSmartAccountId && personalAccount?.ruleAttached);

  return (
    <div className="mx-auto max-w-[1100px] px-4 py-10 sm:px-6 lg:px-8">
      <div className="border-b border-[var(--rule)] pb-6">
        <div className="sec-no">
          <span className="sec-no-num">00</span>
          <span>CHOOSE YOUR ACCESS MODE</span>
        </div>
        <h1 className="mt-3 text-3xl font-light tracking-[-0.03em] text-[var(--ink)] sm:text-4xl">
          Sign in or try the live demo.
        </h1>
        <p className="mt-1.5 max-w-xl text-sm text-[var(--ink-dim)]">
          Sign in with a Passkey or Freighter wallet, or open the Demo Sandbox.
        </p>
      </div>

      {notice && (
        <div
          className={`mt-6 flex flex-wrap items-center justify-between gap-2 border p-3.5 font-mono text-xs ${
            notice.tone === "ok"
              ? "border-[var(--ok)]/35 bg-[var(--ok)]/10 text-[var(--ok)]"
              : "border-[var(--reject)]/40 bg-[var(--reject)]/10 text-[var(--reject)]"
          }`}
        >
          <span>{notice.text}</span>
          {notice.txHash && (
            <a
              href={stellarTxUrl(notice.txHash)}
              target="_blank"
              rel="noreferrer"
              className="link-editorial font-semibold underline"
            >
              VIEW TX
            </a>
          )}
        </div>
      )}

      {(isPasskeyActive || isFreighterReady) && (
        <div className="mt-6 flex flex-col justify-between gap-3 border border-[var(--ok)]/40 bg-[var(--ok)]/5 p-4 sm:flex-row sm:items-center">
          <div className="flex items-center gap-2.5 font-mono text-xs text-[var(--ink)]">
            <CheckCircle2 className="h-4 w-4 shrink-0 text-[var(--ok)]" />
            <span>
              Signed in with{" "}
              <strong>{isPasskeyActive ? "Passkey" : "Freighter"}</strong> ·
              Smart Account{" "}
              <strong>{truncateAddress(userSmartAccountId, 6, 5)}</strong>
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={disconnectFreighterWallet}
              className="btn-hairline px-3 py-1.5 text-[10px]"
            >
              SIGN OUT
            </button>
            <button
              type="button"
              onClick={() => router.push("/gate")}
              className="btn-gold px-3.5 py-1.5 text-[10px]"
            >
              OPEN GATE
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* 2 Primary Account Cards */}
      <div className="mt-8 grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* Card 1: Passkey */}
        <section className="flex flex-col justify-between border border-[var(--gold)]/55 bg-[var(--memo)] p-6">
          <div>
            <div className="flex items-center justify-between gap-2">
              <div className="inline-flex items-center gap-2 font-mono text-xs font-semibold uppercase tracking-[0.1em] text-[var(--ink)]">
                <Fingerprint className="h-4 w-4 text-[var(--gold)]" />
                <span>Passkey Smart Account</span>
              </div>
              <span className="border border-[var(--ok)]/30 bg-[var(--ok)]/10 px-2 py-0.5 font-mono text-[9px] font-semibold uppercase tracking-[0.08em] text-[var(--ok)]">
                NO WALLET NEEDED
              </span>
            </div>
            <p className="mt-2 text-xs leading-relaxed text-[var(--ink-dim)]">
              Create a hardware-backed account with Face ID, Touch ID, or
              Windows Hello. Zero seed phrases.
            </p>

            <form onSubmit={handleCreatePasskey} className="mt-5 space-y-3">
              <div>
                <label
                  htmlFor="login-passkey-limit"
                  className="block font-mono text-[10px] uppercase tracking-[0.12em] text-[var(--ink-faint)]"
                >
                  Starting Daily Limit (USDC)
                </label>
                <input
                  id="login-passkey-limit"
                  type="text"
                  inputMode="decimal"
                  value={passkeyDailyLimit}
                  onChange={(e) => setPasskeyDailyLimit(e.target.value)}
                  placeholder="25"
                  className="mt-1.5 w-full border border-[var(--rule)] bg-[var(--bg)] px-3 py-2 font-mono text-sm text-[var(--ink)] tabular-nums"
                />
              </div>
              <button
                type="submit"
                disabled={passkeyLoading !== null}
                className="btn-gold w-full justify-center"
              >
                {passkeyLoading === "create" ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Fingerprint className="h-3.5 w-3.5" />
                )}
                {passkeyLoading === "create"
                  ? "CREATING PASSKEY ACCOUNT..."
                  : "CREATE WITH PASSKEY"}
              </button>
            </form>

            {showRecovery && (
              <form
                onSubmit={handleRecoverPasskey}
                className="mt-5 space-y-3 border border-[var(--gold)]/50 bg-[var(--bg)] p-4"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.1em] text-[var(--gold)]">
                    Recover Existing Passkey Smart Account
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowRecovery(false)}
                    className="font-mono text-[10px] uppercase text-[var(--ink-faint)] hover:text-[var(--ink)]"
                  >
                    Close
                  </button>
                </div>
                <p className="text-[11px] leading-relaxed text-[var(--ink-dim)]">
                  Verify your passkey on-chain against your existing Soroban
                  Smart Account to restore your session.
                </p>
                <div>
                  <label
                    htmlFor="recover-smart-account-id"
                    className="block font-mono text-[10px] uppercase tracking-[0.1em] text-[var(--ink-faint)]"
                  >
                    Smart Account ID (C…)
                  </label>
                  <input
                    id="recover-smart-account-id"
                    type="text"
                    value={recoverySmartAccountId}
                    onChange={(e) => setRecoverySmartAccountId(e.target.value)}
                    placeholder="C..."
                    className="mt-1 w-full border border-[var(--rule)] bg-[var(--memo)] px-3 py-2 font-mono text-xs text-[var(--ink)]"
                  />
                </div>
                <div>
                  <label
                    htmlFor="recover-pubkey-hex"
                    className="block font-mono text-[10px] uppercase tracking-[0.1em] text-[var(--ink-faint)]"
                  >
                    Passkey Public Key Hex (04…)
                  </label>
                  <input
                    id="recover-pubkey-hex"
                    type="text"
                    value={recoveryPublicKeyHex}
                    onChange={(e) => setRecoveryPublicKeyHex(e.target.value)}
                    placeholder="04... (65-byte uncompressed P-256 hex)"
                    className="mt-1 w-full border border-[var(--rule)] bg-[var(--memo)] px-3 py-2 font-mono text-xs text-[var(--ink)]"
                  />
                </div>
                <button
                  type="submit"
                  disabled={passkeyLoading !== null}
                  className="btn-gold w-full justify-center"
                >
                  {passkeyLoading === "recover" ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <ShieldCheck className="h-3.5 w-3.5" />
                  )}
                  {passkeyLoading === "recover"
                    ? "VERIFYING ON-CHAIN..."
                    : "VERIFY & RECOVER"}
                </button>
              </form>
            )}
          </div>

          <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--rule-soft)] pt-4">
            <span className="font-mono text-[10px] text-[var(--ink-faint)]">
              Already have a passkey?
            </span>
            <button
              type="button"
              onClick={handleLoginPasskey}
              disabled={passkeyLoading !== null}
              className="link-editorial inline-flex items-center gap-1.5 font-mono text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--gold)] disabled:opacity-50"
            >
              {passkeyLoading === "login" && (
                <Loader2 className="h-3 w-3 animate-spin" />
              )}
              Sign In with Passkey
            </button>
          </div>
        </section>

        {/* Card 2: Freighter Wallet */}
        <section className="flex flex-col justify-between border border-[var(--rule)] bg-[var(--memo)] p-6">
          <div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="inline-flex min-w-0 items-center gap-2 font-mono text-xs font-semibold uppercase tracking-[0.1em] text-[var(--ink)]">
                <Wallet className="h-4 w-4 shrink-0 text-[var(--gold)]" />
                <span>Freighter Wallet</span>
              </div>
              <span className="shrink-0 whitespace-nowrap border border-[var(--rule)] bg-[var(--surface)] px-2.5 py-0.5 font-mono text-[9px] font-semibold uppercase tracking-[0.08em] text-[var(--ink-dim)]">
                TESTNET G…
              </span>
            </div>
            <p className="mt-2 text-xs leading-relaxed text-[var(--ink-dim)]">
              Use Freighter as your Rule #0 Admin to deploy, fund USDC, and
              manage recovery guardians.
            </p>

            {!ownerPublicKey ? (
              <div className="mt-6">
                <button
                  type="button"
                  onClick={handleConnectFreighter}
                  disabled={freighterLoading !== null}
                  className="btn-hairline w-full justify-center"
                >
                  {freighterLoading === "connect" ||
                  freighterLoading === "verify" ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Wallet className="h-3.5 w-3.5 text-[var(--gold)]" />
                  )}
                  {freighterLoading === "verify"
                    ? "VERIFYING SIGNATURE..."
                    : freighterLoading === "connect"
                      ? "CONNECTING..."
                      : "CONNECT FREIGHTER"}
                </button>
              </div>
            ) : (
              <div className="mt-5 space-y-3 border-t border-[var(--rule-soft)] pt-4">
                <div className="flex items-center justify-between font-mono text-xs">
                  <span className="text-[var(--ink-dim)]">
                    Connected: <strong>{truncateAddress(ownerPublicKey, 6, 5)}</strong>
                  </span>
                  <button
                    type="button"
                    onClick={disconnectFreighterWallet}
                    className="text-[10px] uppercase text-[var(--ink-faint)] hover:text-[var(--reject)]"
                  >
                    Disconnect
                  </button>
                </div>

                {networkMismatch ? (
                  <div className="space-y-2 border border-[var(--reject)]/40 bg-[var(--reject)]/10 p-3 font-mono text-[11px] text-[var(--reject)]">
                    <div className="flex items-center gap-1.5 font-semibold">
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                      <span>
                        Freighter is on {freighterNetwork ?? "UNKNOWN"} — Switch to
                        TESTNET
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={handleConnectFreighter}
                      disabled={freighterLoading !== null}
                      className="inline-flex items-center gap-1.5 border border-[var(--reject)]/40 bg-[var(--memo)] px-2.5 py-1 text-[10px] font-semibold uppercase text-[var(--ink)]"
                    >
                      <RefreshCw className="h-3 w-3" />
                      Recheck Network
                    </button>
                  </div>
                ) : checkingAccount ? (
                  <div className="flex items-center gap-2 font-mono text-xs text-[var(--ink-dim)]">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    <span>Checking Testnet balance &amp; Smart Account…</span>
                  </div>
                ) : horizonFunded === false ? (
                  <div className="space-y-2.5 border border-[var(--gold)]/45 bg-[var(--gold)]/10 p-3">
                    <p className="text-xs text-[var(--ink)]">
                      This address is not funded on Stellar Testnet yet. Fund it
                      with free Testnet XLM first:
                    </p>
                    <button
                      type="button"
                      onClick={handleFundFriendbot}
                      disabled={freighterLoading !== null}
                      className="btn-gold w-full justify-center"
                    >
                      {freighterLoading === "friendbot" ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Coins className="h-3.5 w-3.5" />
                      )}
                      {freighterLoading === "friendbot"
                        ? "FUNDING VIA FRIENDBOT..."
                        : "FUND WITH FRIENDBOT (TESTNET XLM)"}
                    </button>
                  </div>
                ) : !userSmartAccountId ? (
                  <button
                    type="button"
                    onClick={handleDeployFreighterAccount}
                    disabled={freighterLoading !== null}
                    className="btn-gold w-full justify-center"
                  >
                    {freighterLoading === "deploy" ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <PlusCircle className="h-3.5 w-3.5" />
                    )}
                    {freighterLoading === "deploy"
                      ? "SIGNING & DEPLOYING..."
                      : "STEP 1 · DEPLOY SMART ACCOUNT"}
                  </button>
                ) : personalAccount && !personalAccount.ruleAttached ? (
                  <form onSubmit={handleAttachRule} className="space-y-3">
                    <div>
                      <label
                        htmlFor="login-freighter-limit"
                        className="block font-mono text-[10px] uppercase tracking-[0.12em] text-[var(--ink-faint)]"
                      >
                        Step 2 · Starting Daily Limit (USDC)
                      </label>
                      <input
                        id="login-freighter-limit"
                        type="text"
                        inputMode="decimal"
                        value={startingDailyLimit}
                        onChange={(e) => setStartingDailyLimit(e.target.value)}
                        className="mt-1.5 w-full border border-[var(--rule)] bg-[var(--bg)] px-3 py-2 font-mono text-sm text-[var(--ink)]"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={freighterLoading !== null}
                      className="btn-gold w-full justify-center"
                    >
                      {freighterLoading === "attach" ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <ShieldCheck className="h-3.5 w-3.5" />
                      )}
                      {freighterLoading === "attach"
                        ? "SIGNING IN FREIGHTER..."
                        : "ENABLE AGENT & CONTINUE"}
                    </button>
                  </form>
                ) : (
                  <button
                    type="button"
                    onClick={async () => {
                      const ok = await verifyFreighterSession(ownerPublicKey);
                      if (ok) router.push("/gate");
                    }}
                    disabled={freighterLoading !== null}
                    className="btn-gold w-full justify-center"
                  >
                    {freighterLoading === "verify" ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <ShieldCheck className="h-3.5 w-3.5" />
                    )}
                    {freighterLoading === "verify"
                      ? "VERIFYING SIGNATURE..."
                      : "SIGN IN & VERIFY SESSION"}
                  </button>
                )}
              </div>
            )}
          </div>

          <div className="mt-5 border-t border-[var(--rule-soft)] pt-4 font-mono text-[10px] text-[var(--ink-faint)]">
            Requires Freighter extension set to Stellar Testnet.
          </div>
        </section>
      </div>

      {/* Card 3: Demo Mode */}
      <section className="mt-6 flex flex-col justify-between gap-4 border border-[var(--rule)] bg-[var(--surface)]/60 p-5 sm:flex-row sm:items-center">
        <div>
          <div className="inline-flex items-center gap-2 font-mono text-xs font-semibold uppercase tracking-[0.1em] text-[var(--ink)]">
            <Sparkles className="h-4 w-4 text-[var(--gold)]" />
            <span>Try Demo Mode (No Account Needed)</span>
          </div>
          <p className="mt-1 text-xs text-[var(--ink-dim)]">
            Test Approve, Block, and Human Review with our pre-funded shared
            account.
          </p>
        </div>
        <button
          type="button"
          onClick={handleEnterDemo}
          className="btn-hairline shrink-0 justify-center"
        >
          ENTER DEMO MODE
          <ArrowRight className="h-3.5 w-3.5" />
        </button>
      </section>
    </div>
  );
}
