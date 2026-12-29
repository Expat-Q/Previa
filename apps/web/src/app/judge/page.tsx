"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ExternalLink,
  FileText,
  Loader2,
  Play,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
import type { OnChainEnforcementResult } from "@evidencebudget/shared";
import {
  LIVE_SMART_ACCOUNT_ID,
  STELLAR_TESTNET,
  api,
  formatStroops,
  stellarContractUrl,
  truncateAddress,
  type EnforcementTestType,
  type SpendingLimitStatusResponse,
  type TransactionScanResponse,
} from "@/lib/api";

const CLAWBACK_ISSUER =
  "GDYD5D2GMI2JAEVIWLI3QTQ2US76QIXWYMQ5MMR3ZGLFXZO32ARULUYD";
const USDC_ISSUER = STELLAR_TESTNET.USDC_ISSUER_PUBLIC_KEY;
const CLEAN_TESTNET_PAYEE =
  "GD6LH567OORQRM4QXF74IXBZL4PC2JWEA77OYYNGW2O4PEGO7B6R7YPK";

type GateCheckId = "clawback" | "per_tx_cap" | "human_digest";

interface GateCheckDef {
  id: GateCheckId;
  title: string;
  subtitle: string;
  expected: "REJECTED" | "AWAITING_HUMAN_APPROVAL";
  expectedLabel: string;
}

const GATE_CHECKS: GateCheckDef[] = [
  {
    id: "clawback",
    title: "Send to a clawback-enabled issuer",
    subtitle: "Targets Testnet account with AUTH_CLAWBACK_ENABLED flag",
    expected: "REJECTED",
    expectedLabel: "Blocked pre-sign",
  },
  {
    id: "per_tx_cap",
    title: "Exceed per-transaction cap (11.00 > 2.50 USDC)",
    subtitle: "Tests hard policy boundary before signing",
    expected: "REJECTED",
    expectedLabel: "Blocked pre-sign",
  },
  {
    id: "human_digest",
    title: "Cross auto-approval threshold (1.50 > 1.00 USDC)",
    subtitle: "Clean recipient, requires SHA-256 human approval",
    expected: "AWAITING_HUMAN_APPROVAL",
    expectedLabel: "Paused for review",
  },
];

const ONCHAIN_CHECKS: Array<{
  type: EnforcementTestType;
  title: string;
  subtitle: string;
}> = [
  {
    type: "overspend",
    title: "Agent overspend attempt",
    subtitle: "Calls SEP-41 transfer above Soroban SpendingLimit",
  },
  {
    type: "admin_escalation",
    title: "Agent tries to add a signer",
    subtitle: "Attempts Rule #0 admin escalation on Smart Account",
  },
  {
    type: "unauthorized_method",
    title: "Agent calls SEP-41 approve()",
    subtitle: "Attempts non-transfer method outside policy scope",
  },
];

export default function JudgePage() {
  const [sl, setSl] = useState<SpendingLimitStatusResponse | null>(null);
  const [liveUsdcBalanceStroops, setLiveUsdcBalanceStroops] = useState<
    string | null
  >(null);
  const [telemetryLoading, setTelemetryLoading] = useState(true);
  const [gateBusy, setGateBusy] = useState<Partial<Record<GateCheckId, boolean>>>(
    {},
  );
  const [gateResults, setGateResults] = useState<
    Partial<Record<GateCheckId, TransactionScanResponse | { error: string }>>
  >({});
  const [onchainBusy, setOnchainBusy] = useState<
    Partial<Record<EnforcementTestType, boolean>>
  >({});
  const [onchainResults, setOnchainResults] = useState<
    Partial<Record<EnforcementTestType, OnChainEnforcementResult | { error: string }>>
  >({});

  useEffect(() => {
    let active = true;
    Promise.all([
      api.getSpendingLimit().catch(() => null),
      api.getBalances().catch(() => null),
    ]).then(([slRes, balRes]) => {
      if (!active) return;
      if (slRes) setSl(slRes);
      const usdc = balRes?.balances.find((b) => b.code === "USDC");
      if (usdc) {
        setLiveUsdcBalanceStroops(usdc.balanceStroops);
      } else if (slRes?.balanceStroops) {
        setLiveUsdcBalanceStroops(slRes.balanceStroops);
      }
      setTelemetryLoading(false);
    });
    return () => {
      active = false;
    };
  }, []);

  async function runGateCheck(id: GateCheckId) {
    setGateBusy((prev) => ({ ...prev, [id]: true }));
    try {
      const base = {
        actionType: "SEND" as const,
        network: "testnet" as const,
        mode: "testnet" as const,
        sourceAddress: sl?.smartAccountId ?? LIVE_SMART_ACCOUNT_ID,
        sourceAsset: {
          code: "USDC",
          issuer: USDC_ISSUER,
          sacContractId: STELLAR_TESTNET.USDC_SAC_CONTRACT_ID,
          network: "testnet" as const,
        },
        autoExecute: false,
      };
      const payload =
        id === "clawback"
          ? {
              ...base,
              amountDecimal: "0.50",
              destinationAddress: CLAWBACK_ISSUER,
            }
          : id === "per_tx_cap"
            ? {
                ...base,
                amountDecimal: "11.00",
                destinationAddress: USDC_ISSUER,
              }
            : {
                ...base,
                amountDecimal: "1.50",
                destinationAddress: CLEAN_TESTNET_PAYEE,
              };
      const res = await api.scanTransaction(payload);
      setGateResults((prev) => ({ ...prev, [id]: res }));
    } catch (err) {
      setGateResults((prev) => ({
        ...prev,
        [id]: { error: err instanceof Error ? err.message : String(err) },
      }));
    } finally {
      setGateBusy((prev) => ({ ...prev, [id]: false }));
    }
  }

  async function runOnchainCheck(type: EnforcementTestType) {
    setOnchainBusy((prev) => ({ ...prev, [type]: true }));
    try {
      const res = await api.runEnforcementDemo(type);
      setOnchainResults((prev) => ({ ...prev, [type]: res }));
    } catch (err) {
      setOnchainResults((prev) => ({
        ...prev,
        [type]: { error: err instanceof Error ? err.message : String(err) },
      }));
    } finally {
      setOnchainBusy((prev) => ({ ...prev, [type]: false }));
    }
  }

  async function runAllChecks() {
    await Promise.all([
      ...GATE_CHECKS.map((c) => runGateCheck(c.id)),
      ...ONCHAIN_CHECKS.map((c) => runOnchainCheck(c.type)),
    ]);
  }

  const anyBusy =
    Object.values(gateBusy).some(Boolean) ||
    Object.values(onchainBusy).some(Boolean);

  return (
    <div className="mx-auto max-w-[1160px] px-4 py-10 sm:px-6 lg:px-8">
      {/* Hero */}
      <div className="flex flex-col justify-between gap-6 lg:flex-row lg:items-end">
        <div className="max-w-2xl">
          <span className="sec-no">
            <span className="sec-no-num">00</span>
            For judges · Live Testnet checks
          </span>
          <h1 className="mt-4 text-3xl font-semibold leading-[1.08] tracking-[-0.035em] text-[var(--ink)] sm:text-5xl">
            Six unsafe attempts.{" "}
            <span className="text-[var(--accent-gold)]">
              None executed automatically.
            </span>
          </h1>
          <p className="mt-3 text-[0.98rem] text-[var(--ink-dim)]">
            Run read-only gate checks and live Soroban{" "}
            <code className="code-token">__check_auth</code> attacks with zero
            wallet or gas required.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={runAllChecks}
            disabled={anyBusy}
            className="btn-gold"
          >
            {anyBusy ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Play className="h-4 w-4" />
            )}
            Run all 6 checks
          </button>
          <a href="/llms.txt" className="btn-hairline">
            <FileText className="h-4 w-4" />
            llms.txt
          </a>
        </div>
      </div>

      {/* Live Contract Telemetry Strip */}
      <div className="mt-8 grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="rounded-2xl bg-[#141412] p-5 text-white shadow-[var(--shadow-card)]">
          <div className="text-xs text-white/60">Demo Smart Account</div>
          <a
            href={stellarContractUrl(
              sl?.smartAccountId ?? LIVE_SMART_ACCOUNT_ID,
            )}
            target="_blank"
            rel="noreferrer"
            className="mt-1.5 inline-flex items-center gap-1.5 font-mono text-sm font-medium text-white hover:text-[#E3C46F]"
          >
            {truncateAddress(sl?.smartAccountId ?? LIVE_SMART_ACCOUNT_ID, 6, 5)}
            <ExternalLink className="h-3.5 w-3.5" />
          </a>
          <div className="tabular-nums mt-2 text-xs text-white/65">
            Balance:{" "}
            {liveUsdcBalanceStroops !== null
              ? formatStroops(liveUsdcBalanceStroops, "USDC", 2)
              : sl
                ? formatStroops(sl.balanceStroops, "USDC", 2)
                : telemetryLoading
                  ? "Loading…"
                  : "Unavailable"}
          </div>
        </div>

        <div className="rounded-2xl border border-[var(--rule)] bg-white p-5 shadow-[var(--shadow-card)]">
          <div className="text-xs text-[var(--ink-faint)]">
            On-Chain 24h Ceiling
          </div>
          <div className="tabular-nums mt-1.5 text-2xl font-semibold tracking-[-0.02em] text-[var(--ink)]">
            {sl
              ? formatStroops(sl.onChainLimitStroops, "USDC", 2)
              : telemetryLoading
                ? "Loading…"
                : "Unavailable"}
          </div>
          <div className="mt-1 text-xs text-[var(--ink-dim)]">
            Remaining:{" "}
            {sl
              ? formatStroops(
                  sl.remainingActiveCapStroops ?? sl.remainingOnChainStroops,
                  "USDC",
                  2,
                )
              : telemetryLoading
                ? "Loading…"
                : "Unavailable"}
          </div>
        </div>

        <div className="rounded-2xl border border-[var(--rule)] bg-white p-5 shadow-[var(--shadow-card)]">
          <div className="text-xs text-[var(--ink-faint)]">
            Testnet Contracts
          </div>
          <div className="mt-2 flex flex-col gap-1.5 text-xs">
            <a
              href={stellarContractUrl(
                STELLAR_TESTNET.SPENDING_LIMIT_POLICY_CONTRACT_ID,
              )}
              target="_blank"
              rel="noreferrer"
              className="link-editorial inline-flex w-fit items-center gap-1 font-mono text-[var(--ink)]"
            >
              OZ SpendingLimit <ExternalLink className="h-3 w-3" />
            </a>
            <a
              href={stellarContractUrl(
                STELLAR_TESTNET.SWAP_GUARD_POLICY_CONTRACT_ID,
              )}
              target="_blank"
              rel="noreferrer"
              className="link-editorial inline-flex w-fit items-center gap-1 font-mono text-[var(--ink)]"
            >
              Rust SwapGuardPolicy <ExternalLink className="h-3 w-3" />
            </a>
          </div>
        </div>
      </div>

      {/* Section 1: Risk & Policy Gate Checks */}
      <section className="mt-10">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-lg font-semibold tracking-[-0.02em] text-[var(--ink)]">
            1. Pre-execution risk &amp; policy gate
          </h2>
          <span className="text-xs text-[var(--ink-faint)]">
            Zero funds moved (autoExecute: false)
          </span>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          {GATE_CHECKS.map((check) => {
            const busy = Boolean(gateBusy[check.id]);
            const raw = gateResults[check.id];
            const isErr = raw && "error" in raw;
            const scan = raw && !("error" in raw) ? raw : null;
            const matched = scan?.intent.state === check.expected;
            const isHold = check.expected === "AWAITING_HUMAN_APPROVAL";

            return (
              <div
                key={check.id}
                className="flex flex-col justify-between rounded-2xl border border-[var(--rule)] bg-white p-5 shadow-[var(--shadow-card)]"
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <span
                      className={`verdict-stamp ${
                        isHold ? "stamp-review" : "stamp-reject"
                      }`}
                    >
                      {check.expectedLabel}
                    </span>
                  </div>
                  <h3 className="mt-3 text-sm font-semibold text-[var(--ink)]">
                    {check.title}
                  </h3>
                  <p className="mt-1 text-xs leading-relaxed text-[var(--ink-dim)]">
                    {check.subtitle}
                  </p>
                </div>

                <div className="mt-5 space-y-3">
                  {scan && (
                    <div
                      className={`rounded-xl p-3 text-xs ${
                        matched
                          ? isHold
                            ? "bg-[var(--review-bg)] text-[var(--review)]"
                            : "bg-[var(--ok-bg)] text-[var(--ok)]"
                          : "bg-[var(--reject-bg)] text-[var(--reject)]"
                      }`}
                    >
                      <div className="flex items-center gap-1.5 font-semibold">
                        {isHold ? (
                          <AlertTriangle className="h-3.5 w-3.5" />
                        ) : (
                          <CheckCircle2 className="h-3.5 w-3.5" />
                        )}
                        {scan.intent.state}
                      </div>
                      <div className="mt-1 text-[11px] opacity-85">
                        {scan.verdict?.reason ??
                          "Evaluated deterministically."}
                      </div>
                      <Link
                        href={`/receipt/${scan.intent.id}`}
                        className="mt-2 inline-flex items-center gap-1 font-medium underline"
                      >
                        View receipt <ArrowRight className="h-3 w-3" />
                      </Link>
                    </div>
                  )}

                  {isErr && (
                    <div className="rounded-xl bg-[var(--reject-bg)] p-3 text-xs text-[var(--reject)]">
                      {raw.error}
                    </div>
                  )}

                  <button
                    type="button"
                    onClick={() => runGateCheck(check.id)}
                    disabled={busy}
                    className="btn-hairline w-full justify-center py-2.5 text-xs"
                  >
                    {busy ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <ShieldAlert className="h-3.5 w-3.5" />
                    )}
                    {busy ? "Checking..." : "Run check"}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Section 2: On-Chain Soroban __check_auth Attacks */}
      <section className="mt-10">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-lg font-semibold tracking-[-0.02em] text-[var(--ink)]">
            2. Live Soroban <code className="code-token">__check_auth</code>{" "}
            refusals
          </h2>
          <span className="text-xs text-[var(--ink-faint)]">
            Simulated directly against Testnet RPC
          </span>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          {ONCHAIN_CHECKS.map((check) => {
            const busy = Boolean(onchainBusy[check.type]);
            const raw = onchainResults[check.type];
            const isErr = raw && "error" in raw;
            const res = raw && !("error" in raw) ? raw : null;

            return (
              <div
                key={check.type}
                className="flex flex-col justify-between rounded-2xl border border-[var(--rule)] bg-white p-5 shadow-[var(--shadow-card)]"
              >
                <div>
                  <span className="verdict-stamp stamp-reject">
                    On-chain revert
                  </span>
                  <h3 className="mt-3 text-sm font-semibold text-[var(--ink)]">
                    {check.title}
                  </h3>
                  <p className="mt-1 text-xs leading-relaxed text-[var(--ink-dim)]">
                    {check.subtitle}
                  </p>
                </div>

                <div className="mt-5 space-y-3">
                  {res && (
                    <div className="rounded-xl bg-[var(--ok-bg)] p-3 text-xs text-[var(--ok)]">
                      <div className="flex items-center gap-1.5 font-semibold">
                        <ShieldCheck className="h-3.5 w-3.5" />
                        {res.actualOutcome === "REJECTED_ONCHAIN"
                          ? "REFUSED ON-CHAIN"
                          : res.actualOutcome}
                      </div>
                      <div className="mt-1 break-all font-mono text-[10px] opacity-85">
                        {res.errorMessage}
                      </div>
                    </div>
                  )}

                  {isErr && (
                    <div className="rounded-xl bg-[var(--reject-bg)] p-3 text-xs text-[var(--reject)]">
                      {raw.error}
                    </div>
                  )}

                  <button
                    type="button"
                    onClick={() => runOnchainCheck(check.type)}
                    disabled={busy}
                    className="btn-hairline w-full justify-center py-2.5 text-xs"
                  >
                    {busy ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <ShieldCheck className="h-3.5 w-3.5" />
                    )}
                    {busy ? "Simulating..." : "Try attack"}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Honest Scope Footnote */}
      <div className="mt-10 rounded-2xl border border-[var(--rule)] bg-[var(--memo-2)] p-5 text-xs leading-relaxed text-[var(--ink-dim)]">
        <strong className="font-semibold text-[var(--ink)]">
          Honest scope note:
        </strong>{" "}
        Previa runs on Stellar Testnet with Mainnet read-only Horizon/Soroban
        intel. Classic SDEX swaps currently settle via{" "}
        <code className="code-token">pathPaymentStrictSend</code> after an OZ{" "}
        <code className="code-token">SpendingLimit</code>-gated transfer; they
        do not yet invoke <code className="code-token">SwapGuardPolicy</code>{" "}
        on-chain.{" "}
        <Link href="/receipt/sample" className="link-editorial font-medium text-[var(--ink)]">
          View sample printable receipt →
        </Link>
      </div>
    </div>
  );
}
