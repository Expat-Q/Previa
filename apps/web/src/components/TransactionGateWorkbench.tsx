"use client";

import React, { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  AlertTriangle,
  ArrowDownUp,
  ArrowRight,
  CheckCircle2,
  ExternalLink,
  Fingerprint,
  Loader2,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Wallet,
} from "lucide-react";
import type { AssetRef, SessionMode, TxActionType } from "@evidencebudget/shared";
import {
  LIVE_SMART_ACCOUNT_ID,
  STELLAR_ASSETS,
  STELLAR_TESTNET,
  api,
  extractApprovalDigest,
  formatBpsPct,
  formatStroops,
  isLiveStellarTx,
  lifecycleBadgeClasses,
  lifecycleStateLabel,
  stellarTxUrl,
  truncateAddress,
  type HealthResponse,
  type PolicyResponse,
  type QuotePreviewResponse,
  type SmartAccountBalanceItem,
  type SpendingLimitStatusResponse,
  type TransactionScanResponse,
} from "@/lib/api";
import {
  WALLET_CHANGED_EVENT,
  getStoredWalletState,
  setDemoModeSession,
  type AuthType,
} from "@/lib/freighter";
import { GateStepper } from "@/components/GateStepper";

const CLAWBACK_TESTNET_ISSUER =
  "GDYD5D2GMI2JAEVIWLI3QTQ2US76QIXWYMQ5MMR3ZGLFXZO32ARULUYD";
const AQUA_ISSUER = STELLAR_ASSETS.mainnet.AQUA.issuer!;
const USDC_ISSUER = STELLAR_TESTNET.USDC_ISSUER_PUBLIC_KEY;
const CLEAN_TESTNET_PAYEE =
  "GD6LH567OORQRM4QXF74IXBZL4PC2JWEA77OYYNGW2O4PEGO7B6R7YPK";

type FromAssetCode = "USDC" | "XLM" | "CUSTOM";
type AssetCode = "USDC" | "XLM" | "AQUA" | "CUSTOM";

function parseCustomAssetInput(raw: string, network: "testnet" | "mainnet"): AssetRef | null {
  const trimmed = raw.trim();
  if (/^C[A-Z2-7]{55}$/.test(trimmed)) {
    return { code: "TOKEN", issuer: null, sacContractId: trimmed, network };
  }
  const parts = trimmed.split(":");
  if (parts.length !== 2) return null;
  const code = parts[0].trim().toUpperCase();
  const issuer = parts[1].trim();
  if (!/^[A-Z0-9]{1,12}$/.test(code) || !/^G[A-Z2-7]{55}$/.test(issuer)) {
    return null;
  }
  return { code, issuer, sacContractId: null, network };
}

function getAssetRef(code: "USDC" | "XLM" | "AQUA", network: "testnet" | "mainnet"): AssetRef {
  return STELLAR_ASSETS[network][code];
}

function formatReasonStroops(text: string, assetCode = "USDC"): string {
  return text.replace(/(\d+)\s*stroops\b/gi, (_, rawDigits: string) => {
    try {
      const val = BigInt(rawDigits);
      const whole = val / 10_000_000n;
      const frac = ((val % 10_000_000n) / 100_000n)
        .toString()
        .padStart(2, "0");
      return `${whole}.${frac} ${assetCode}`;
    } catch {
      return `${rawDigits} stroops`;
    }
  });
}

const RULE_CODE_HEADLINES: Record<string, string> = {
  CLAWBACK_ASSET_BLOCKED: "Issuer can take back funds",
  DAILY_CAP_EXCEEDED: "Over your daily spending limit",
  PER_TX_CAP_EXCEEDED: "Over your per-transaction limit",
  HARD_RISK_VIOLATION: "Flagged as unsafe",
  UNFUNDED_DESTINATION: "Account not active on Stellar",
  EXCEEDS_HUMAN_THRESHOLD: "Needs your approval (above auto-limit)",
  TOKEN_IMPERSONATION: "Fake or mismatched token issuer",
};

function friendlyRuleHeadline(code: string): string {
  return RULE_CODE_HEADLINES[code] ?? code.replace(/_/g, " ");
}

function formatRiskSummary(summary: string): string {
  let out = summary.replace(
    /MISSING_TOML_OR_EXPERT/g,
    "MISSING_TOML_OR_EXPERT (Unverified TOML / Directory)",
  );
  for (const [code, headline] of Object.entries(RULE_CODE_HEADLINES)) {
    if (out.includes(code)) {
      out = out.replaceAll(code, headline);
    }
  }
  return out;
}

function quoteSourceBadge(source: string | null): {
  label: string;
  tone: string;
} {
  if (!source) {
    return {
      label: "PREVIEW",
      tone: "border-[var(--rule)] bg-[var(--surface)] text-[var(--ink-dim)]",
    };
  }
  if (source === "horizon_sdex") {
    return {
      label: "Testnet SDEX",
      tone: "border-[var(--ok)]/30 bg-[var(--ok)]/10 text-[var(--ok)]",
    };
  }
  if (source.includes("mainnet")) {
    return {
      label: "Mainnet Reference Quote",
      tone: "border-[var(--gold)]/40 bg-[var(--gold)]/10 text-[var(--gold)]",
    };
  }
  return {
    label: "Simulated Quote",
    tone: "border-[var(--review)]/30 bg-[var(--review)]/10 text-[var(--review)]",
  };
}

function GateWorkbenchInner({
  workbenchMode,
}: {
  workbenchMode: "demo" | "personal";
}) {
  const isDemo = workbenchMode === "demo";
  const searchParams = useSearchParams();

  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [policyData, setPolicyData] = useState<PolicyResponse | null>(null);
  const [spendingLimit, setSpendingLimit] =
    useState<SpendingLimitStatusResponse | null>(null);
  const [balances, setBalances] = useState<SmartAccountBalanceItem[]>([]);
  const [ownerPublicKey, setOwnerPublicKey] = useState<string | null>(null);
  const [userSmartAccountId, setUserSmartAccountId] = useState<string | null>(
    null,
  );
  const [authType, setAuthType] = useState<AuthType | null>(null);
  const [sessionToken, setSessionToken] = useState<string | null>(null);

  // Form state
  const [actionType, setActionType] = useState<TxActionType>("SWAP");
  const [fromAsset, setFromAsset] = useState<FromAssetCode>("USDC");
  const [customFromAssetInput, setCustomFromAssetInput] = useState("");
  const [toAsset, setToAsset] = useState<AssetCode>("XLM");
  const [customToAssetInput, setCustomToAssetInput] = useState("");
  const [slippageBps, setSlippageBps] = useState<number>(200);
  const [memo, setMemo] = useState("");
  const [amountDecimal, setAmountDecimal] = useState("0.20");
  const [recipient, setRecipient] = useState<string>(USDC_ISSUER);
  const [mode, setMode] = useState<SessionMode>("testnet");
  // Default autoExecute OFF on shared Demo Sandbox to avoid accidental state mutation; ON in personal mode
  const [autoExecute, setAutoExecute] = useState(!isDemo);
  const [activeScenario, setActiveScenario] = useState<"A" | "B" | "C" | null>(
    "A",
  );

  // Live quote preview state
  const [quotePreview, setQuotePreview] = useState<QuotePreviewResponse | null>(
    null,
  );
  const [quoteLoading, setQuoteLoading] = useState(true);
  const [quoteError, setQuoteError] = useState<string | null>(null);

  // Scan & execution state
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [scanResult, setScanResult] = useState<TransactionScanResponse | null>(
    null,
  );

  // Human approval action state
  const [deciding, setDeciding] = useState<"APPROVE" | "BLOCK" | null>(null);
  const [approvalNotes, setApprovalNotes] = useState("");
  const [approvalError, setApprovalError] = useState<string | null>(null);

  const [walletReady, setWalletReady] = useState(false);
  const contextReqIdRef = React.useRef(0);

  useEffect(() => {
    const syncWallet = () => {
      const state = getStoredWalletState();
      setOwnerPublicKey(state.ownerPublicKey);
      setUserSmartAccountId(state.userSmartAccountId);
      setAuthType(state.authType);
      setSessionToken(state.sessionToken);
      setWalletReady(true);
    };
    syncWallet();
    window.addEventListener(WALLET_CHANGED_EVENT, syncWallet);
    window.addEventListener("storage", syncWallet);
    return () => {
      window.removeEventListener(WALLET_CHANGED_EVENT, syncWallet);
      window.removeEventListener("storage", syncWallet);
    };
  }, []);

  const isPasskeySession =
    authType === "passkey" && Boolean(userSmartAccountId);
  const hasPersonalAccount =
    isPasskeySession || Boolean(ownerPublicKey && userSmartAccountId);
  const activeUserSmartAccountId = isDemo
    ? null
    : hasPersonalAccount
      ? userSmartAccountId
      : null;

  const loadContext = useCallback(async () => {
    if (!isDemo && !walletReady) return;
    const reqId = ++contextReqIdRef.current;
    try {
      const targetAccount = activeUserSmartAccountId ?? undefined;
      const [h, p, sl, bal] = await Promise.all([
        api.getHealth(),
        api.getPolicy(targetAccount),
        api.getSpendingLimit(targetAccount).catch(() => null),
        api.getBalances(targetAccount).catch(() => null),
      ]);
      if (reqId !== contextReqIdRef.current) return;
      setHealth(h);
      setPolicyData(p);
      setSpendingLimit(sl ?? p.spendingLimit);
      setBalances(bal?.balances ?? []);
      if (!h.mode.testnetConfigured) {
        setMode("simulated");
      }
    } catch {
      // Server may be starting
    }
  }, [activeUserSmartAccountId, isDemo, walletReady]);

  useEffect(() => {
    loadContext();
  }, [loadContext]);

  const applyScenario = useCallback((id: "A" | "B" | "C") => {
    setActiveScenario(id);
    setScanResult(null);
    setScanError(null);
    setApprovalError(null);
    if (id === "A") {
      setActionType("SWAP");
      setFromAsset("USDC");
      setToAsset("XLM");
      setAmountDecimal("0.20");
    } else if (id === "B") {
      setActionType("SEND");
      setFromAsset("USDC");
      setRecipient(CLAWBACK_TESTNET_ISSUER);
      setAmountDecimal("0.50");
    } else {
      setActionType("SEND");
      setFromAsset("USDC");
      setRecipient(CLEAN_TESTNET_PAYEE);
      setAmountDecimal("1.50");
    }
  }, []);

  useEffect(() => {
    setDemoModeSession(isDemo);
    const scen = searchParams.get("scenario")?.toUpperCase();
    if (isDemo && (scen === "A" || scen === "B" || scen === "C")) {
      applyScenario(scen);
    }
  }, [isDemo, searchParams, applyScenario]);

  // Live SDEX quote preview whenever SWAP params change
  useEffect(() => {
    if (actionType !== "SWAP") {
      setQuoteLoading(false);
      setQuotePreview(null);
      setQuoteError(null);
      return;
    }
    const parsedNum = Number(amountDecimal);
    if (!amountDecimal.trim() || !Number.isFinite(parsedNum) || parsedNum <= 0) {
      setQuoteLoading(false);
      setQuotePreview(null);
      return;
    }
    const srcAssetRef =
      fromAsset === "CUSTOM"
        ? parseCustomAssetInput(customFromAssetInput, "testnet")
        : getAssetRef(fromAsset, "testnet");

    if (!srcAssetRef) {
      setQuoteLoading(false);
      setQuotePreview(null);
      setQuoteError("Enter source token as C... contract or CODE:G_ISSUER.");
      return;
    }

    const destAssetRef =
      toAsset === "CUSTOM"
        ? parseCustomAssetInput(customToAssetInput, "testnet")
        : getAssetRef(toAsset, "testnet");

    if (!destAssetRef) {
      setQuoteLoading(false);
      setQuotePreview(null);
      setQuoteError("Enter custom token as C... contract or CODE:G_ISSUER.");
      return;
    }

    if (
      (srcAssetRef.sacContractId &&
        destAssetRef.sacContractId &&
        srcAssetRef.sacContractId === destAssetRef.sacContractId) ||
      (destAssetRef.code === srcAssetRef.code &&
        destAssetRef.issuer === srcAssetRef.issuer)
    ) {
      setQuoteLoading(false);
      setQuotePreview(null);
      setQuoteError("Source and destination assets must differ for a swap.");
      return;
    }

    let cancelled = false;
    setQuoteLoading(true);
    setQuoteError(null);
    const timer = setTimeout(async () => {
      try {
        const res = await api.previewQuote({
          actionType: "SWAP",
          network: "testnet",
          sourceAsset: srcAssetRef,
          destinationAsset: destAssetRef,
          amountDecimal: amountDecimal.trim(),
          maxSlippageBps: slippageBps,
        });
        if (!cancelled) {
          setQuotePreview(res);
        }
      } catch (err) {
        if (!cancelled) {
          setQuoteError(
            err instanceof Error ? err.message : "Failed to fetch SDEX quote",
          );
          setQuotePreview(null);
        }
      } finally {
        if (!cancelled) setQuoteLoading(false);
      }
    }, 300);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [actionType, fromAsset, customFromAssetInput, toAsset, customToAssetInput, amountDecimal, slippageBps]);

  const demoSmartAccountId =
    health?.mode.smartAccountId ?? LIVE_SMART_ACCOUNT_ID;
  const smartAccountId = activeUserSmartAccountId ?? demoSmartAccountId;

  async function handleScan(e: React.FormEvent) {
    e.preventDefault();
    setScanning(true);
    setScanResult(null);
    setScanError(null);
    setApprovalError(null);
    setApprovalNotes("");

    try {
      const srcAssetRef =
        fromAsset === "CUSTOM"
          ? parseCustomAssetInput(customFromAssetInput, "testnet")
          : getAssetRef(fromAsset, "testnet");
      if (!srcAssetRef) {
        throw new Error("Enter source token as C... contract or CODE:G_ISSUER.");
      }

      const destAssetRef =
        actionType === "SWAP"
          ? toAsset === "CUSTOM"
            ? parseCustomAssetInput(customToAssetInput, "testnet")
            : getAssetRef(toAsset, "testnet")
          : undefined;
      if (actionType === "SWAP" && !destAssetRef) {
        throw new Error("Enter destination token as C... contract or CODE:G_ISSUER.");
      }

      const res = await api.scanTransaction({
        actionType,
        network: "testnet",
        sourceAddress: smartAccountId,
        destinationAddress:
          actionType === "SEND" ? recipient.trim() : undefined,
        sourceAsset: srcAssetRef,
        destinationAsset: destAssetRef ?? undefined,
        amountDecimal: amountDecimal.trim(),
        maxSlippageBps: slippageBps,
        memo: actionType === "SEND" && memo.trim() ? memo.trim() : undefined,
        autoExecute,
        mode,
        smartAccountId: activeUserSmartAccountId ?? undefined,
      });
      setScanResult(res);
      await loadContext();
    } catch (err) {
      setScanError(
        err instanceof Error ? err.message : "Transaction scan failed.",
      );
    } finally {
      setScanning(false);
    }
  }

  async function handleApprovalDecision(decision: "APPROVE" | "BLOCK") {
    if (!scanResult?.approval) return;
    setDeciding(decision);
    setApprovalError(null);
    try {
      const res = await api.decideApproval(scanResult.approval.id, {
        decision,
        notes: approvalNotes.trim() || undefined,
        reviewer: "operator-web",
        mode,
      });
      if (!res.ok) {
        setApprovalError(res.error ?? "Approval resolution failed.");
      } else {
        setScanResult((prev) =>
          prev
            ? {
                ...prev,
                approval: res.approval ?? prev.approval,
                intent: res.intent ?? prev.intent,
                receipt: res.receipt ?? prev.receipt,
              }
            : prev,
        );
        await loadContext();
      }
    } catch (err) {
      setApprovalError(
        err instanceof Error ? err.message : "Failed to submit decision.",
      );
    } finally {
      setDeciding(null);
    }
  }

  // Derive 5-step verification checklist from real scanResult
  const checklist = useMemo(() => {
    const intent = scanResult?.intent;
    const quote = scanResult?.quote;
    const risk = scanResult?.risk;
    const verdict = scanResult?.verdict;
    const receipt = scanResult?.receipt;

    type StepState = "idle" | "running" | "pass" | "fail" | "hold";

    const step1State: StepState = scanning
      ? "running"
      : intent
        ? "pass"
        : "idle";

    const step2State: StepState = scanning
      ? "running"
      : !intent
        ? "idle"
        : actionType === "SEND"
          ? "pass"
          : quote
            ? verdict?.checks.some(
                (c) => c.ruleId === "MAX_SLIPPAGE" && !c.passed,
              )
              ? "fail"
              : "pass"
            : "idle";

    const step3State: StepState = scanning
      ? "running"
      : !risk
        ? "idle"
        : risk.severity === "CRITICAL" || risk.severity === "HIGH"
          ? "fail"
          : "pass";

    const step4State: StepState = scanning
      ? "running"
      : !verdict
        ? "idle"
        : verdict.decision === "REJECT"
          ? "fail"
          : verdict.decision === "REQUIRE_HUMAN_APPROVAL"
            ? "hold"
            : "pass";

    const step5State: StepState = scanning
      ? "running"
      : !intent
        ? "idle"
        : intent.state === "AWAITING_HUMAN_APPROVAL"
          ? "hold"
          : intent.state === "REJECTED" ||
              intent.state === "TX_CANCELLED" ||
              intent.state === "TX_FAILED"
            ? "fail"
            : intent.state === "TX_CONFIRMED" || intent.state === "APPROVED"
              ? "pass"
              : "idle";

    return [
      {
        num: "01",
        title: "Intent & Balance",
        detail: intent
          ? `${intent.actionType} ${formatStroops(intent.amountStroops, intent.sourceAsset.code, 2)}`
          : "Validate amount, asset SAC, and Smart Account balance",
        state: step1State,
      },
      {
        num: "02",
        title: "SDEX Quote & Slippage",
        detail:
          actionType === "SEND"
            ? "Direct SEP-41 transfer (no swap route required)"
            : quote
              ? `Expected ${formatStroops(quote.expectedDestAmountStroops, quote.destinationAsset.code, 4)} · Impact ${formatBpsPct(quote.priceImpactBps)}`
              : "Query Horizon SDEX strict-send path & price impact",
        state: step2State,
      },
      {
        num: "03",
        title: "Counterparty Risk",
        detail: risk
          ? `${risk.severity} (${risk.flags.length} flag${risk.flags.length === 1 ? "" : "s"}) — ${formatReasonStroops(formatRiskSummary(risk.summary), intent?.sourceAsset.code ?? "USDC")}`
          : "Inspect Horizon flags, SEP-1 TOML, StellarExpert & clawback",
        state: step3State,
      },
      {
        num: "04",
        title: "Policy & Daily Cap",
        detail: verdict
          ? formatReasonStroops(verdict.reason, intent?.sourceAsset.code ?? "USDC")
          : "Evaluate per-tx cap, 24h cap & human-approval threshold",
        state: step4State,
      },
      {
        num: "05",
        title: "Verdict & On-Chain Guard",
        detail: receipt
          ? receipt.transactionHash
            ? `Settled: ${truncateAddress(receipt.transactionHash, 8, 6)}`
            : formatReasonStroops(
                receipt.errorMessage ?? "Execution halted before signing",
                intent?.sourceAsset.code ?? "USDC",
              )
          : intent?.state === "AWAITING_HUMAN_APPROVAL"
            ? "Paused for cryptographically bound human sign-off"
            : "Enforce via Soroban Smart Account __check_auth",
        state: step5State,
      },
    ];
  }, [scanResult, scanning, actionType]);

  const approvalDigest = extractApprovalDigest(
    scanResult?.approval?.decisionNotes,
  );
  const failedChecks =
    scanResult?.verdict?.checks.filter((c) => !c.passed) ?? [];
  const quoteBadge = quoteSourceBadge(quotePreview?.quoteSource ?? null);

  if (!isDemo && !hasPersonalAccount) {
    return (
      <div className="mx-auto max-w-[760px] px-4 py-14 sm:px-6">
        <div className="border border-[var(--rule)] bg-[var(--memo)] p-6 sm:p-8">
          <div className="font-mono text-[10px] uppercase tracking-[0.14em] text-[var(--gold)]">
            PERSONAL TRANSACTION GATE
          </div>
          <h1 className="mt-2 text-2xl font-light tracking-[-0.02em] text-[var(--ink)] sm:text-3xl">
            Sign in to use your Smart Account.
          </h1>
          <p className="mt-2 text-sm text-[var(--ink-dim)]">
            Create a Passkey or Freighter Smart Account to evaluate and execute
            live transactions, or open the standalone Demo Sandbox.
          </p>
          <div className="mt-6 flex flex-wrap items-center gap-3">
            <Link href="/login" className="btn-gold">
              SIGN IN / CREATE ACCOUNT
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
            <Link href="/demo" className="btn-hairline">
              OPEN DEMO SANDBOX
            </Link>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-[1280px] px-4 py-8 sm:px-6 lg:px-8">
      {/* Page Header */}
      <div className="flex flex-col justify-between gap-4 border-b border-[var(--rule)] pb-6 sm:flex-row sm:items-end">
        <div>
          <div className="sec-no">
            <span className="sec-no-num">01</span>
            <span>{isDemo ? "DEMO SANDBOX" : "TRANSACTION RISK GATE"}</span>
          </div>
          <h1 className="mt-3 text-3xl font-light tracking-[-0.03em] text-[var(--ink)] sm:text-4xl">
            {isDemo ? "Try the live risk gate." : "Evaluate before signing."}
          </h1>
          <p className="mt-1.5 max-w-xl text-sm text-[var(--ink-dim)]">
            {isDemo
              ? "Pre-funded shared Testnet sandbox — test Approve, Block, and Human Review."
              : "Screen counterparty risk and enforce your Smart Account daily cap."}
          </p>
        </div>

        {/* Remaining Daily Cap Readout (Desktop) */}
        {(spendingLimit ?? policyData?.spendingLimit) && (() => {
          const sl = (spendingLimit ?? policyData?.spendingLimit)!;
          return (
            <div className="hidden shrink-0 border border-[var(--rule)] bg-[var(--memo)] px-4 py-2.5 font-mono text-xs sm:block">
              <div className="text-[10px] uppercase tracking-[0.12em] text-[var(--ink-faint)]">
                24H ACTIVE CAP REMAINING
              </div>
              <div className="mt-0.5 text-base font-semibold text-[var(--ink)] tabular-nums">
                {formatStroops(sl.remainingActiveCapStroops, sl.assetSymbol, 2)}{" "}
                <span className="text-xs font-normal text-[var(--ink-faint)]">
                  / {formatStroops(sl.activeDailyCapStroops, sl.assetSymbol, 2)}
                </span>
              </div>
            </div>
          );
        })()}
      </div>

      {/* Remaining Daily Cap Bar (Mobile — always visible above scenarios) */}
      <div className="mt-5 border border-[var(--rule)] bg-[var(--memo)] px-4 py-2.5 font-mono text-xs sm:hidden">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[10px] uppercase tracking-[0.12em] text-[var(--ink-faint)]">
            24H ACTIVE CAP REMAINING
          </span>
          {(spendingLimit ?? policyData?.spendingLimit) ? (() => {
            const sl = (spendingLimit ?? policyData?.spendingLimit)!;
            return (
              <span className="text-sm font-semibold text-[var(--ink)] tabular-nums">
                {formatStroops(sl.remainingActiveCapStroops, sl.assetSymbol, 2)}{" "}
                <span className="text-[11px] font-normal text-[var(--ink-faint)]">
                  / {formatStroops(sl.activeDailyCapStroops, sl.assetSymbol, 2)}
                </span>
              </span>
            );
          })() : (
            <span className="inline-block h-4 w-24 animate-pulse bg-[var(--surface-2)]" />
          )}
        </div>
      </div>

      {/* Standalone Mode Bar */}
      <div className="mt-5 flex flex-col justify-between gap-3 border border-[var(--rule)] bg-[var(--memo)] px-4 py-2.5 sm:flex-row sm:items-center">
        <div className="flex items-center gap-2.5 font-mono text-[11px] font-semibold uppercase tracking-[0.1em] text-[var(--ink)]">
          <span
            className={`h-2 w-2 shrink-0 rounded-full ${
              isDemo ? "bg-[var(--gold)]" : "bg-[var(--ok)]"
            }`}
          />
          {isDemo ? (
            <span>
              DEMO SANDBOX · SHARED ACCOUNT ({truncateAddress(demoSmartAccountId, 6, 4)})
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5">
              {isPasskeySession ? (
                <Fingerprint className="h-3.5 w-3.5 text-[var(--ok)]" />
              ) : (
                <Wallet className="h-3.5 w-3.5 text-[var(--ok)]" />
              )}
              <span>
                {isPasskeySession ? "PASSKEY" : "FREIGHTER"} ·{" "}
                {truncateAddress(activeUserSmartAccountId, 6, 4)}
              </span>
            </span>
          )}
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <span
            title="Outer transaction fee is sponsored by the Facilitator — Smart Account needs 0 XLM for gas"
            className="border border-[var(--ok)]/30 bg-[var(--ok)]/10 px-2 py-1 font-mono text-[10px] font-semibold uppercase tracking-[0.06em] text-[var(--ok)]"
          >
            GAS SPONSORED
          </span>
          {balances.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 border border-[var(--rule)] bg-[var(--bg)] px-2.5 py-1 font-mono text-[10px] text-[var(--ink)]">
              {balances.map((b) => (
                <span key={b.code} className="tabular-nums">
                  <span className="text-[var(--ink-faint)]">{b.code}:</span>{" "}
                  <strong>{formatStroops(b.balanceStroops, undefined, 2)}</strong>
                </span>
              ))}
            </div>
          )}
          {isDemo ? (
            <Link href="/login" className="btn-gold px-3 py-1.5 text-[10px]">
              SWITCH TO REAL SIGN UP
              <ArrowRight className="h-3 w-3" />
            </Link>
          ) : (
            <Link
              href="/policy"
              className="border border-[var(--gold)]/60 bg-[var(--gold-fill)]/15 px-3 py-1.5 font-mono text-[10px] font-semibold uppercase tracking-[0.08em] text-[var(--ink)] transition hover:border-[var(--gold)]"
            >
              MANAGE ACCOUNT &amp; LIMITS
            </Link>
          )}
        </div>
      </div>

      {/* Stale Session Warning (Personal Mode without sessionToken) */}
      {!isDemo && activeUserSmartAccountId && !sessionToken && (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border border-[var(--reject)]/40 bg-[var(--reject)]/10 px-4 py-2.5 font-mono text-xs text-[var(--reject)]">
          <span>
            Session expired or missing auth token — sign in again to authorize
            Smart Account execution.
          </span>
          <Link href="/login" className="btn-gold px-3 py-1 text-[10px]">
            REFRESH SESSION
            <ArrowRight className="h-3 w-3" />
          </Link>
        </div>
      )}

      {/* 3 One-Click Demo Scenario Chips (Demo Sandbox only) */}
      {isDemo && (
      <div className="mt-6">
        <div className="flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.14em] text-[var(--ink-faint)]">
          <Sparkles className="h-3.5 w-3.5 text-[var(--gold)]" />
          <span>ONE-CLICK DEMO SCENARIOS</span>
        </div>
        <div className="mt-2.5 grid grid-cols-1 gap-2.5 sm:grid-cols-3">
          <button
            type="button"
            onClick={() => applyScenario("A")}
            className={`border p-3 text-left transition ${
              activeScenario === "A"
                ? "border-[var(--ok)] bg-[var(--ok)]/5"
                : "border-[var(--rule)] bg-[var(--memo)] hover:border-[var(--gold)]"
            }`}
          >
            <div className="font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-[var(--ok)]">
              Scenario A · Approved Swap
            </div>
            <div className="mt-0.5 text-xs font-medium text-[var(--ink)]">
              Swap 0.20 USDC → XLM (≤ 1.00 threshold)
            </div>
          </button>

          <button
            type="button"
            onClick={() => applyScenario("B")}
            className={`border p-3 text-left transition ${
              activeScenario === "B"
                ? "border-[var(--reject)] bg-[var(--reject)]/5"
                : "border-[var(--rule)] bg-[var(--memo)] hover:border-[var(--gold)]"
            }`}
          >
            <div className="font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-[var(--reject)]">
              Scenario B · High Risk Block
            </div>
            <div className="mt-0.5 text-xs font-medium text-[var(--ink)]">
              Send 0.50 USDC → Clawback Issuer (Testnet)
            </div>
          </button>

          <button
            type="button"
            onClick={() => applyScenario("C")}
            className={`border p-3 text-left transition ${
              activeScenario === "C"
                ? "border-[var(--review)] bg-[var(--review)]/5"
                : "border-[var(--rule)] bg-[var(--memo)] hover:border-[var(--gold)]"
            }`}
          >
            <div className="font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-[var(--review)]">
              Scenario C · Human Approval
            </div>
            <div className="mt-0.5 text-xs font-medium text-[var(--ink)]">
              Send 1.50 USDC → Verified Payee (&gt; 1.00 gate)
            </div>
          </button>
        </div>
      </div>
      )}

      {/* Crisp 5-Stage Horizontal Progress Stepper */}
      <div className="mt-6">
        <GateStepper
          stages={checklist.map((step) => ({
            num: step.num,
            label:
              step.num === "01"
                ? "Intent"
                : step.num === "02"
                  ? "Quote"
                  : step.num === "03"
                    ? "Risk"
                    : step.num === "04"
                      ? "Policy"
                      : "Settle",
            state: step.state,
          }))}
        />
      </div>

      {/* Main 2-Column Workbench */}
      <div className="mt-6 grid grid-cols-1 gap-8 lg:grid-cols-[1.02fr_1fr]">
        {/* Left: Traditional Swap / Send Card */}
        <form
          onSubmit={handleScan}
          className="border border-[var(--rule)] bg-[var(--memo)] p-5 sm:p-6"
        >
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--rule-soft)] pb-4">
            {/* Segmented [ Swap | Send ] Toggle */}
            <div className="inline-flex border border-[var(--rule)] bg-[var(--bg)] p-0.5 font-mono text-xs uppercase tracking-[0.1em]">
              <button
                type="button"
                onClick={() => {
                  setActionType("SWAP");
                  setActiveScenario(null);
                }}
                className={`px-4 py-1.5 transition ${
                  actionType === "SWAP"
                    ? "bg-[var(--ink)] font-semibold text-[var(--memo)]"
                    : "text-[var(--ink-dim)] hover:text-[var(--ink)]"
                }`}
              >
                Swap
              </button>
              <button
                type="button"
                onClick={() => {
                  setActionType("SEND");
                  setActiveScenario(null);
                }}
                className={`px-4 py-1.5 transition ${
                  actionType === "SEND"
                    ? "bg-[var(--ink)] font-semibold text-[var(--memo)]"
                    : "text-[var(--ink-dim)] hover:text-[var(--ink)]"
                }`}
              >
                Send
              </button>
            </div>

            {/* Network Mode Toggle */}
            <div className="inline-flex border border-[var(--rule)] bg-[var(--bg)] p-0.5 font-mono text-[10px] uppercase tracking-[0.08em]">
              <button
                type="button"
                onClick={() => setMode("testnet")}
                disabled={health !== null && !health.mode.testnetConfigured}
                className={`px-2.5 py-1 transition ${
                  mode === "testnet"
                    ? "bg-[var(--ok)] font-semibold text-white"
                    : "text-[var(--ink-dim)] hover:text-[var(--ink)] disabled:opacity-40"
                }`}
              >
                Live Testnet
              </button>
              <button
                type="button"
                onClick={() => setMode("simulated")}
                className={`px-2.5 py-1 transition ${
                  mode === "simulated"
                    ? "bg-[var(--gold)] font-semibold text-white"
                    : "text-[var(--ink-dim)] hover:text-[var(--ink)]"
                }`}
              >
                Simulated
              </button>
            </div>
          </div>

          {/* From Asset + Amount */}
          <div className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-[140px_1fr]">
            <div>
              <label
                htmlFor="from-asset"
                className="block font-mono text-[10px] uppercase tracking-[0.12em] text-[var(--ink-faint)]"
              >
                From Asset
              </label>
              <select
                id="from-asset"
                value={fromAsset}
                onChange={(e) => {
                  const val = e.target.value as FromAssetCode;
                  setFromAsset(val);
                  if (val !== "CUSTOM" && val === toAsset) {
                    setToAsset(val === "USDC" ? "XLM" : "USDC");
                  }
                }}
                className="mt-1.5 w-full border border-[var(--rule)] bg-[var(--bg)] px-3 py-2.5 font-mono text-sm font-semibold text-[var(--ink)]"
              >
                <option value="USDC">USDC</option>
                <option value="XLM">XLM</option>
                <option value="CUSTOM">Custom Token</option>
              </select>
              {fromAsset === "CUSTOM" && (
                <input
                  type="text"
                  value={customFromAssetInput}
                  onChange={(e) => setCustomFromAssetInput(e.target.value)}
                  placeholder="C... or CODE:G_ISSUER"
                  className="mt-2 w-full border border-[var(--rule)] bg-[var(--bg)] px-2.5 py-2 font-mono text-xs text-[var(--ink)]"
                />
              )}
            </div>

            <div>
              <label
                htmlFor="tx-amount"
                className="block font-mono text-[10px] uppercase tracking-[0.12em] text-[var(--ink-faint)]"
              >
                Amount (
                {fromAsset === "CUSTOM"
                  ? (parseCustomAssetInput(customFromAssetInput, "testnet")?.code ?? "TOKEN")
                  : fromAsset}
                )
              </label>
              <input
                id="tx-amount"
                type="text"
                inputMode="decimal"
                value={amountDecimal}
                onChange={(e) => {
                  setAmountDecimal(e.target.value);
                  setActiveScenario(null);
                }}
                placeholder="0.20"
                className="mt-1.5 w-full border border-[var(--rule)] bg-[var(--bg)] px-3 py-2.5 font-mono text-sm text-[var(--ink)] tabular-nums"
              />
            </div>
          </div>

          {/* SWAP: To Asset + Live SDEX Quote Preview */}
          {actionType === "SWAP" ? (
            <div className="mt-4 space-y-4">
              <div>
                <label
                  htmlFor="to-asset"
                  className="block font-mono text-[10px] uppercase tracking-[0.12em] text-[var(--ink-faint)]"
                >
                  To Asset
                </label>
                <div className="mt-1.5 flex items-center gap-2">
                  <ArrowDownUp className="h-4 w-4 shrink-0 text-[var(--gold)]" />
                  <select
                    id="to-asset"
                    value={toAsset}
                    onChange={(e) => setToAsset(e.target.value as AssetCode)}
                    className="w-full border border-[var(--rule)] bg-[var(--bg)] px-3 py-2.5 font-mono text-sm font-semibold text-[var(--ink)]"
                  >
                    <option value="XLM">XLM (Native Lumen)</option>
                    <option value="AQUA">AQUA (Aquarius)</option>
                    <option value="USDC">USDC (Circle)</option>
                    <option value="CUSTOM">Custom Token (C… or CODE:ISSUER)</option>
                  </select>
                </div>
                {toAsset === "CUSTOM" && (
                  <input
                    type="text"
                    value={customToAssetInput}
                    onChange={(e) => setCustomToAssetInput(e.target.value)}
                    placeholder="Paste C... token address or CODE:G_ISSUER"
                    className="mt-2 w-full border border-[var(--rule)] bg-[var(--bg)] px-3 py-2 font-mono text-xs text-[var(--ink)]"
                  />
                )}
              </div>

              {/* Slippage Tolerance Selector */}
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-[var(--ink-faint)]">
                  Max Slippage
                </span>
                <div className="inline-flex border border-[var(--rule)] bg-[var(--bg)] p-0.5 font-mono text-[10px]">
                  {[50, 100, 200, 500].map((bps) => (
                    <button
                      key={bps}
                      type="button"
                      onClick={() => setSlippageBps(bps)}
                      className={`px-2 py-0.5 transition ${
                        slippageBps === bps
                          ? "bg-[var(--ink)] font-semibold text-[var(--memo)]"
                          : "text-[var(--ink-dim)] hover:text-[var(--ink)]"
                      }`}
                    >
                      {(bps / 100).toFixed(bps === 50 ? 1 : 0)}%
                    </button>
                  ))}
                </div>
              </div>

              {/* SDEX Quote Preview Box */}
              <div className="border border-[var(--rule-soft)] bg-[var(--bg)]/70 p-3.5 font-mono text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[10px] uppercase tracking-[0.12em] text-[var(--ink-faint)]">
                    LIVE SDEX QUOTE PREVIEW
                  </span>
                  <span
                    className={`border px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-[0.1em] ${quoteBadge.tone}`}
                  >
                    {quoteLoading ? "QUOTING..." : quoteBadge.label}
                  </span>
                </div>

                {quoteError ? (
                  <p className="mt-2 text-[11px] text-[var(--reject)]">
                    {quoteError}
                  </p>
                ) : quotePreview?.quote ? (
                  <div className="mt-2.5 space-y-1.5 text-[11px]">
                    <div className="flex justify-between">
                      <span className="text-[var(--ink-dim)]">Expected Output</span>
                      <span className="font-semibold text-[var(--ink)] tabular-nums">
                        {formatStroops(
                          quotePreview.quote.expectedDestAmountStroops,
                          toAsset === "CUSTOM"
                            ? (parseCustomAssetInput(customToAssetInput, "testnet")?.code ?? "TOKEN")
                            : toAsset,
                          4,
                        )}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-[var(--ink-dim)]">Route Path</span>
                      <span className="text-[var(--ink)]">
                        {quotePreview.quote.routeSummary}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-[var(--ink-dim)]">Price Impact</span>
                      <span className="text-[var(--ink)] tabular-nums">
                        {formatBpsPct(quotePreview.quote.priceImpactBps)}
                      </span>
                    </div>
                  </div>
                ) : quoteLoading ? (
                  <p className="mt-2 text-[11px] text-[var(--ink-faint)]">
                    Fetching live SDEX quote...
                  </p>
                ) : (
                  <p className="mt-2 text-[11px] text-[var(--ink-faint)]">
                    Enter a positive amount to preview SDEX routing.
                  </p>
                )}
              </div>
            </div>
          ) : (
            /* SEND: Recipient Input + Quick-Fill Chips */
            <div className="mt-4">
              <label
                htmlFor="recipient-address"
                className="block font-mono text-[10px] uppercase tracking-[0.12em] text-[var(--ink-faint)]"
              >
                Recipient Address (G… or C…)
              </label>
              <input
                id="recipient-address"
                type="text"
                value={recipient}
                onChange={(e) => {
                  setRecipient(e.target.value);
                  setActiveScenario(null);
                }}
                placeholder="G..."
                className="mt-1.5 w-full border border-[var(--rule)] bg-[var(--bg)] px-3 py-2.5 font-mono text-xs text-[var(--ink)]"
              />
              <div className="mt-2 flex flex-wrap gap-1.5 font-mono text-[10px]">
                <button
                  type="button"
                  onClick={() => setRecipient(USDC_ISSUER)}
                  className="border border-[var(--rule)] bg-[var(--bg)] px-2 py-1 text-[var(--ink-dim)] hover:border-[var(--gold)] hover:text-[var(--ink)]"
                >
                  USDC Issuer
                </button>
                <button
                  type="button"
                  onClick={() => setRecipient(AQUA_ISSUER)}
                  className="border border-[var(--rule)] bg-[var(--bg)] px-2 py-1 text-[var(--ink-dim)] hover:border-[var(--gold)] hover:text-[var(--ink)]"
                >
                  AQUA Issuer
                </button>
                <button
                  type="button"
                  onClick={() => setRecipient(CLAWBACK_TESTNET_ISSUER)}
                  className="border border-[var(--rule)] bg-[var(--bg)] px-2 py-1 text-[var(--reject)] hover:border-[var(--reject)]"
                >
                  Clawback Issuer (Testnet)
                </button>
              </div>
              <div className="mt-3">
                <label
                  htmlFor="tx-memo"
                  className="block font-mono text-[10px] uppercase tracking-[0.12em] text-[var(--ink-faint)]"
                >
                  Memo (Optional · Max 28 chars)
                </label>
                <input
                  id="tx-memo"
                  type="text"
                  maxLength={28}
                  value={memo}
                  onChange={(e) => setMemo(e.target.value)}
                  placeholder="Optional reference or exchange tag"
                  className="mt-1 w-full border border-[var(--rule)] bg-[var(--bg)] px-3 py-2 font-mono text-xs text-[var(--ink)]"
                />
              </div>
            </div>
          )}

          {/* Auto-Execute Switch */}
          <div className="mt-5 flex items-center justify-between border-t border-[var(--rule-soft)] pt-4">
            <div>
              <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] font-semibold uppercase tracking-[0.08em] text-[var(--ink)]">
                <span>Auto-Execute Approved</span>
                <span
                  className={`border px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-[0.08em] ${
                    autoExecute
                      ? "border-[var(--ok)]/40 bg-[var(--ok)]/10 text-[var(--ok)]"
                      : "border-[var(--rule)] bg-[var(--surface)] text-[var(--ink-dim)]"
                  }`}
                >
                  {autoExecute ? "ON · LIVE SETTLE" : "OFF · DRY-RUN"}
                </span>
              </div>
              <div className="mt-0.5 text-[11px] text-[var(--ink-dim)]">
                {autoExecute
                  ? "Immediately settles via Smart Account when policy returns APPROVE"
                  : isDemo
                    ? "Safe dry-run on shared sandbox — toggle ON to execute live on Testnet"
                    : "Evaluates risk & policy only without submitting an on-chain transaction"}
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={autoExecute}
              onClick={() => setAutoExecute((v) => !v)}
              className={`relative inline-flex h-6 w-11 shrink-0 items-center border transition ${
                autoExecute
                  ? "border-[var(--ok)] bg-[var(--ok)]"
                  : "border-[var(--rule)] bg-[var(--surface)]"
              }`}
            >
              <span
                className={`inline-block h-4 w-4 bg-[var(--memo)] transition-transform ${
                  autoExecute ? "translate-x-5" : "translate-x-1"
                }`}
              />
            </button>
          </div>

          {scanError && (
            <div className="mt-4 border border-[var(--reject)]/40 bg-[var(--reject)]/10 p-3 font-mono text-xs text-[var(--reject)]">
              {scanError}
            </div>
          )}

          <button
            type="submit"
            disabled={scanning}
            className="btn-gold mt-5 w-full justify-center"
          >
            {scanning ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                EVALUATING 5-STEP GATE...
              </>
            ) : (
              <>
                SCAN &amp; EVALUATE
                <ArrowRight className="h-4 w-4" />
              </>
            )}
          </button>
        </form>

        {/* Right: Live 5-Step Checklist + Signed Decision Memo */}
        <div className="space-y-6">
          {/* Live 5-Step Verification Checklist */}
          <div className="border border-[var(--rule)] bg-[var(--memo)] p-5 sm:p-6">
            <div className="flex items-center justify-between border-b border-[var(--rule-soft)] pb-3">
              <div className="font-mono text-xs font-semibold uppercase tracking-[0.12em] text-[var(--ink)]">
                5-Step Verification Checklist
              </div>
              {scanResult?.intent && (
                <span
                  className={`border px-2 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-[0.1em] ${lifecycleBadgeClasses(scanResult.intent.state)}`}
                >
                  {lifecycleStateLabel(scanResult.intent.state)}
                </span>
              )}
            </div>

            <div className="mt-4 space-y-2.5">
              {checklist.map((step) => {
                const borderClass =
                  step.state === "pass"
                    ? "border-[var(--ok)]/40 bg-[var(--ok)]/5"
                    : step.state === "fail"
                      ? "border-[var(--reject)]/40 bg-[var(--reject)]/5"
                      : step.state === "hold"
                        ? "border-[var(--review)]/40 bg-[var(--review)]/5"
                        : "border-dashed border-[var(--rule)] bg-[var(--bg)]/50";

                return (
                  <div
                    key={step.num}
                    className={`flex items-start gap-3 border p-3 transition ${borderClass}`}
                  >
                    <div className="mt-0.5 shrink-0">
                      {step.state === "running" ? (
                        <Loader2 className="h-4 w-4 animate-spin text-[var(--gold)]" />
                      ) : step.state === "pass" ? (
                        <CheckCircle2 className="h-4 w-4 text-[var(--ok)]" />
                      ) : step.state === "fail" ? (
                        <ShieldAlert className="h-4 w-4 text-[var(--reject)]" />
                      ) : step.state === "hold" ? (
                        <AlertTriangle className="h-4 w-4 text-[var(--review)]" />
                      ) : (
                        <span className="inline-block h-4 w-4 rounded-full border border-dashed border-[var(--rule)]" />
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="font-mono text-xs font-semibold text-[var(--ink)]">
                        <span className="mr-1.5 text-[var(--gold)]">
                          {step.num}
                        </span>
                        {step.title}
                      </div>
                      <div className="mt-0.5 break-words font-mono text-[11px] text-[var(--ink-dim)]">
                        {step.detail}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Signed Decision Memo / Human Approval Gate */}
          {scanResult && (
            <div className="paper-memo p-5 pt-7 sm:p-6 sm:pt-8">
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--rule)] pb-4">
                <div>
                  <div className="font-mono text-[10px] uppercase tracking-[0.14em] text-[var(--ink-faint)]">
                    INTENT {scanResult.intent.id}
                  </div>
                  <div className="mt-1 text-lg font-medium text-[var(--ink)]">
                    {scanResult.intent.actionType === "SWAP"
                      ? `Swap ${formatStroops(scanResult.intent.amountStroops, scanResult.intent.sourceAsset.code, 2)} → ${scanResult.intent.destinationAsset?.code}`
                      : `Send ${formatStroops(scanResult.intent.amountStroops, scanResult.intent.sourceAsset.code, 2)}`}
                  </div>
                </div>

                <span
                  className={`verdict-stamp ${
                    scanResult.intent.state === "TX_CONFIRMED" ||
                    scanResult.intent.state === "APPROVED"
                      ? "stamp-ok"
                      : scanResult.intent.state === "AWAITING_HUMAN_APPROVAL"
                        ? "stamp-review"
                        : "stamp-reject"
                  }`}
                >
                  {lifecycleStateLabel(scanResult.intent.state)}
                </span>
              </div>

              {/* APPROVED / TX_CONFIRMED */}
              {(scanResult.intent.state === "TX_CONFIRMED" ||
                scanResult.intent.state === "APPROVED") && (() => {
                const txHash = scanResult.receipt?.transactionHash;
                const liveTx = isLiveStellarTx(txHash);
                const isClassicSdexSwap =
                  liveTx &&
                  scanResult.intent.actionType === "SWAP" &&
                  scanResult.quote?.venue === "horizon_strict_send";
                const receiptHeadline = !liveTx
                  ? "Simulated Receipt (No on-chain funds moved)"
                  : isClassicSdexSwap
                    ? "Executed via Classic SDEX"
                    : "Executed via Soroban Smart Account";

                return (
                  <div className="mt-4 space-y-3 font-mono text-xs">
                    <div className="flex items-center gap-2 text-[var(--ok)]">
                      <ShieldCheck className="h-4 w-4 shrink-0" />
                      <span className="font-semibold">{receiptHeadline}</span>
                    </div>
                    {txHash && (
                      <div className="flex flex-wrap items-center justify-between gap-2 border border-[var(--rule-soft)] bg-[var(--memo-2)] p-3">
                        <span className="text-[var(--ink-dim)]">
                          {liveTx ? "LIVE TESTNET TX" : "SIMULATED RECEIPT"}
                        </span>
                        {liveTx ? (
                          <a
                            href={stellarTxUrl(txHash, scanResult.intent.network)}
                            target="_blank"
                            rel="noreferrer"
                            className="link-editorial inline-flex items-center gap-1 font-semibold text-[var(--gold)]"
                          >
                            {truncateAddress(txHash, 8, 6)}
                            <ExternalLink className="h-3 w-3" />
                          </a>
                        ) : (
                          <span className="break-all font-semibold text-[var(--ink)]">
                            {txHash}
                          </span>
                        )}
                      </div>
                    )}
                    {scanResult.receipt?.settlementStage && (
                      <div className="flex flex-wrap items-center justify-between gap-2 border border-[var(--rule-soft)] bg-[var(--bg)] px-3 py-2 text-[11px]">
                        <span className="text-[var(--ink-faint)]">
                          SETTLEMENT STAGE
                        </span>
                        <span className="font-semibold text-[var(--ink)]">
                          {scanResult.receipt.settlementStage}
                        </span>
                      </div>
                    )}
                  </div>
                );
              })()}

              {/* TX_FAILED / SAGA RECOVERY OR REFUND STATUS */}
              {(scanResult.intent.state === "TX_FAILED" ||
                scanResult.receipt?.settlementStage === "RECOVERY_REQUIRED" ||
                scanResult.receipt?.settlementStage === "REFUND_CONFIRMED") &&
                scanResult.receipt && (
                  <div
                    className={`mt-4 space-y-2 border p-3 font-mono text-xs ${
                      scanResult.receipt.settlementStage === "REFUND_CONFIRMED"
                        ? "border-[var(--review)]/45 bg-[var(--review)]/10 text-[var(--review)]"
                        : "border-[var(--reject)]/45 bg-[var(--reject)]/10 text-[var(--reject)]"
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 font-semibold">
                      <span>
                        {scanResult.receipt.settlementStage ===
                        "RECOVERY_REQUIRED"
                          ? "RECOVERY REQUIRED — PARTIAL SETTLEMENT"
                          : scanResult.receipt.settlementStage ===
                              "REFUND_CONFIRMED"
                            ? "SWAP FAILED — REFUND CONFIRMED"
                            : "EXECUTION FAILED"}
                      </span>
                      {scanResult.receipt.settlementStage && (
                        <span className="border border-current/35 px-1.5 py-0.5 text-[10px]">
                          {scanResult.receipt.settlementStage}
                        </span>
                      )}
                    </div>
                    {scanResult.receipt.errorMessage && (
                      <div className="break-words text-[11px] opacity-90">
                        {scanResult.receipt.errorMessage}
                      </div>
                    )}
                    {scanResult.receipt.recoveryNotes && (
                      <div className="break-words text-[11px] text-[var(--ink)]">
                        <span className="font-semibold">RECOVERY NOTES: </span>
                        {scanResult.receipt.recoveryNotes}
                      </div>
                    )}
                    {scanResult.receipt.refundTxHash && (
                      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-current/20 pt-2 text-[11px]">
                        <span>REFUND TX</span>
                        {isLiveStellarTx(scanResult.receipt.refundTxHash) ? (
                          <a
                            href={stellarTxUrl(
                              scanResult.receipt.refundTxHash,
                              scanResult.intent.network,
                            )}
                            target="_blank"
                            rel="noreferrer"
                            className="link-editorial inline-flex items-center gap-1 font-semibold underline"
                          >
                            {truncateAddress(
                              scanResult.receipt.refundTxHash,
                              8,
                              6,
                            )}
                            <ExternalLink className="h-3 w-3" />
                          </a>
                        ) : (
                          <span className="break-all">
                            {scanResult.receipt.refundTxHash}
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                )}

              {/* REJECTED / TX_CANCELLED */}
              {(scanResult.intent.state === "REJECTED" ||
                scanResult.intent.state === "TX_CANCELLED") && (
                <div className="mt-4 space-y-3">
                  <div className="font-mono text-xs font-semibold text-[var(--reject)]">
                    0.00 {scanResult.intent.sourceAsset.code} MOVED — BLOCKED
                    BEFORE SIGNING
                  </div>
                  {failedChecks.length > 0 && (
                    <div className="space-y-1.5">
                      {failedChecks.map((check) => (
                        <div
                          key={check.ruleId}
                          className="border border-[var(--reject)]/30 bg-[var(--reject)]/5 px-3 py-2 font-mono text-[11px]"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-semibold text-[var(--reject)]">
                              {friendlyRuleHeadline(check.ruleId)}
                            </span>
                            <span className="text-[9px] text-[var(--ink-faint)]">
                              {check.ruleId}
                            </span>
                          </div>
                          <div className="mt-0.5 break-words text-[var(--ink-dim)]">
                            {formatReasonStroops(
                              formatRiskSummary(check.reason),
                              scanResult.intent.sourceAsset.code,
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* AWAITING_HUMAN_APPROVAL */}
              {scanResult.intent.state === "AWAITING_HUMAN_APPROVAL" &&
                scanResult.approval && (
                  <div className="mt-4 space-y-3">
                    <div className="border border-[var(--review)]/35 bg-[var(--review)]/5 p-3 font-mono text-[11px]">
                      <div className="font-semibold text-[var(--review)]">
                        CRYPTOGRAPHICALLY BOUND APPROVAL REQUIRED
                      </div>
                      <div className="mt-1 break-words text-[var(--ink-dim)]">
                        {formatReasonStroops(
                          scanResult.approval.requestedReason,
                          scanResult.intent.sourceAsset.code,
                        )}
                      </div>
                      {approvalDigest && (
                        <div className="mt-2 truncate text-[10px] text-[var(--ink)]">
                          DIGEST: {approvalDigest}
                        </div>
                      )}
                      <div className="mt-1 text-[10px] text-[var(--ink-faint)]">
                        EXPIRES:{" "}
                        {new Date(scanResult.approval.expiresAt).toLocaleString()}
                      </div>
                    </div>

                    <input
                      type="text"
                      value={approvalNotes}
                      onChange={(e) => setApprovalNotes(e.target.value)}
                      placeholder="Optional operator note..."
                      className="w-full border border-[var(--rule)] bg-[var(--bg)] px-3 py-2 font-mono text-xs text-[var(--ink)]"
                    />

                    {approvalError && (
                      <div className="font-mono text-xs text-[var(--reject)]">
                        {approvalError}
                      </div>
                    )}

                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                      <button
                        type="button"
                        disabled={deciding !== null}
                        onClick={() => handleApprovalDecision("APPROVE")}
                        className="btn-gold justify-center"
                      >
                        {deciding === "APPROVE" ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <CheckCircle2 className="h-3.5 w-3.5" />
                        )}
                        APPROVE &amp; EXECUTE
                      </button>
                      <button
                        type="button"
                        disabled={deciding !== null}
                        onClick={() => handleApprovalDecision("BLOCK")}
                        className="btn-hairline justify-center border-[var(--reject)]/50 text-[var(--reject)] hover:bg-[var(--reject)]/10"
                      >
                        {deciding === "BLOCK" ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <ShieldAlert className="h-3.5 w-3.5" />
                        )}
                        REJECT &amp; BLOCKLIST
                      </button>
                    </div>
                  </div>
                )}

              <div className="mt-5 flex justify-end border-t border-[var(--rule-soft)] pt-3">
                <Link
                  href={`/receipt/${scanResult.intent.id}`}
                  className="link-editorial inline-flex items-center gap-1 text-xs font-medium text-[var(--ink)]"
                >
                  Open printable receipt
                  <ArrowRight className="h-3.5 w-3.5" />
                </Link>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export function TransactionGateWorkbench({
  workbenchMode,
}: {
  workbenchMode: "demo" | "personal";
}) {
  return (
    <Suspense
      fallback={
        <div className="mx-auto max-w-[1280px] px-4 py-12 font-mono text-xs text-[var(--ink-faint)]">
          <RefreshCw className="mr-2 inline h-3.5 w-3.5 animate-spin" />
          Loading...
        </div>
      }
    >
      <GateWorkbenchInner workbenchMode={workbenchMode} />
    </Suspense>
  );
}
