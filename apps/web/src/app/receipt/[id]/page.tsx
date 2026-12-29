"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  ExternalLink,
  Printer,
  ShieldAlert,
} from "lucide-react";
import {
  LIVE_SMART_ACCOUNT_ID,
  api,
  formatStroops,
  isLiveStellarTx,
  lifecycleStateLabel,
  stellarContractUrl,
  stellarTxUrl,
  truncateAddress,
  type ActivityResponse,
} from "@/lib/api";

interface ReceiptView {
  id: string;
  title: string;
  subtitle: string;
  badge: string;
  tone: "ok" | "reject" | "review";
  isSample: boolean;
  amount: string;
  network: "testnet" | "mainnet";
  target: string;
  checks: Array<{ label: string; value: string; tone: "ok" | "reject" | "review" }>;
  reasons: string[];
  txHash: string | null;
  refundTxHash: string | null;
  executionStatusLabel: string;
  createdAt: string;
}

const SAMPLE_RECEIPT: ReceiptView = {
  id: "sample",
  title: "Swap 0.20 USDC → XLM",
  subtitle: "Verified pre-execution receipt (sample data)",
  badge: "Approved",
  tone: "ok",
  isSample: true,
  amount: "0.20 USDC",
  network: "testnet",
  target: "XLM (Native Lumen)",
  checks: [
    { label: "01 Intent & Balance", value: "Valid · 100.00 USDC available", tone: "ok" },
    { label: "02 SDEX Quote & Slippage", value: "1.8094 XLM · 0.00% impact", tone: "ok" },
    { label: "03 Counterparty Risk", value: "LOW · No clawback flag", tone: "ok" },
    { label: "04 Policy & Daily Cap", value: "0.20 ≤ 1.00 auto-threshold", tone: "ok" },
    { label: "05 On-Chain Guard", value: "OZ SpendingLimit (CATY2J…QNYY)", tone: "ok" },
  ],
  reasons: ["All deterministic risk and policy checks passed before signing."],
  txHash: null,
  refundTxHash: null,
  executionStatusLabel: "No on-chain TX (sample)",
  createdAt: "2026-12-26T12:00:00.000Z",
};

function resolveExecutionStatus(
  state: string,
  txHash: string | null,
  settlementStage: string | null | undefined,
): { label: string; tone: "ok" | "reject" | "review" } {
  if (settlementStage === "RECOVERY_REQUIRED") {
    return {
      label: "Recovery required (funds in transit — contact operator)",
      tone: "reject",
    };
  }
  if (settlementStage === "REFUND_CONFIRMED") {
    return { label: "Refunded to Smart Account", tone: "review" };
  }
  if (settlementStage === "SUBMITTED_UNKNOWN") {
    return {
      label: "Submitted — awaiting finality confirmation",
      tone: "review",
    };
  }
  if (state === "TX_CONFIRMED") {
    if (isLiveStellarTx(txHash)) {
      return { label: "Settled on Stellar Testnet", tone: "ok" };
    }
    return {
      label: "Simulated execution (no live funds moved)",
      tone: "ok",
    };
  }
  if (state === "TX_CANCELLED") {
    return { label: "Cancelled", tone: "reject" };
  }
  if (state === "AWAITING_HUMAN_APPROVAL") {
    return { label: "Paused for human approval", tone: "review" };
  }
  if (state === "REJECTED") {
    return { label: "Blocked before signing", tone: "reject" };
  }
  if (state === "APPROVED") {
    return { label: "Approved", tone: "ok" };
  }
  return {
    label: state.replace(/_/g, " "),
    tone: "reject",
  };
}

function mapActivityToReceipt(
  id: string,
  activity: ActivityResponse,
): ReceiptView | null {
  const bundle = activity.intents.find((b) => b.intent.id === id);
  if (!bundle) return null;
  const { intent, quote, riskReport, policyVerdict, execution } = bundle;

  const settlementStage = execution?.settlementStage ?? null;
  const txHash = execution?.transactionHash ?? null;
  const refundTxHash = execution?.refundTxHash ?? null;
  const executionStatus = resolveExecutionStatus(
    intent.state,
    txHash,
    settlementStage,
  );

  const isApprove =
    (intent.state === "TX_CONFIRMED" || intent.state === "APPROVED") &&
    settlementStage !== "RECOVERY_REQUIRED" &&
    settlementStage !== "SUBMITTED_UNKNOWN" &&
    settlementStage !== "REFUND_CONFIRMED";
  const isHold =
    intent.state === "AWAITING_HUMAN_APPROVAL" ||
    settlementStage === "SUBMITTED_UNKNOWN" ||
    settlementStage === "REFUND_CONFIRMED";
  const tone: "ok" | "reject" | "review" = isApprove
    ? "ok"
    : isHold
      ? "review"
      : "reject";

  const riskFlags = riskReport?.flags ?? [];
  const verdictReasons = (policyVerdict?.checks ?? [])
    .filter((c) => !c.passed)
    .map((c) => `[${c.ruleId}] ${c.reason}`);

  return {
    id: intent.id,
    title:
      intent.actionType === "SWAP"
        ? `Swap ${formatStroops(intent.amountStroops, intent.sourceAsset.code, 2)} → ${intent.destinationAsset?.code ?? "ASSET"}`
        : `Send ${formatStroops(intent.amountStroops, intent.sourceAsset.code, 2)}`,
    subtitle: `Previa pre-execution verdict · ${intent.network.toUpperCase()}`,
    badge: lifecycleStateLabel(intent.state),
    tone,
    isSample: false,
    amount: formatStroops(intent.amountStroops, intent.sourceAsset.code, 2),
    network: intent.network,
    target:
      intent.destinationAddress ??
      intent.destinationAsset?.code ??
      "Smart Account",
    checks: [
      {
        label: "01 Intent & Balance",
        value: `${formatStroops(intent.amountStroops, intent.sourceAsset.code, 2)} (${intent.actionType})`,
        tone: "ok",
      },
      {
        label: "02 SDEX Quote & Slippage",
        value: quote
          ? `${quote.venue} · ${quote.priceImpactBps ?? 0} bps impact`
          : "Direct transfer (no swap route)",
        tone: "ok",
      },
      {
        label: "03 Counterparty Risk",
        value: riskReport
          ? `${riskReport.severity} (${riskFlags.length} flags)`
          : "Evaluated",
        tone:
          riskReport?.severity === "CRITICAL" ||
          riskReport?.severity === "HIGH"
            ? "reject"
            : riskReport?.severity === "MEDIUM"
              ? "review"
              : "ok",
      },
      {
        label: "04 Policy & Daily Cap",
        value: policyVerdict?.decision ?? intent.state,
        tone,
      },
      {
        label: "05 On-Chain Guard",
        value: executionStatus.label,
        tone: executionStatus.tone,
      },
    ],
    reasons:
      verdictReasons.length > 0
        ? verdictReasons
        : [policyVerdict?.reason ?? "Recorded deterministically by Previa."],
    txHash,
    refundTxHash,
    executionStatusLabel: executionStatus.label,
    createdAt: intent.createdAt,
  };
}

export default function ReceiptPage() {
  const params = useParams<{ id: string }>();
  const id = String(params?.id ?? "sample");
  const [receipt, setReceipt] = useState<ReceiptView | null>(
    id === "sample" ? SAMPLE_RECEIPT : null,
  );
  const [loading, setLoading] = useState(id !== "sample");
  const [notFound, setNotFound] = useState(false);

  useEffect(() => {
    if (id === "sample") {
      setReceipt(SAMPLE_RECEIPT);
      setLoading(false);
      return;
    }
    let active = true;
    api
      .getActivity(100)
      .then((res) => {
        if (!active) return;
        const found = mapActivityToReceipt(id, res);
        if (found) {
          setReceipt(found);
        } else {
          setNotFound(true);
        }
      })
      .catch(() => {
        if (active) setNotFound(true);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [id]);

  if (loading) {
    return (
      <div className="mx-auto max-w-[720px] px-4 py-16 text-center text-sm text-[var(--ink-dim)]">
        Loading receipt…
      </div>
    );
  }

  if (notFound || !receipt) {
    return (
      <div className="mx-auto max-w-[680px] px-4 py-16 text-center">
        <h1 className="text-2xl font-semibold text-[var(--ink)]">
          Receipt not found
        </h1>
        <p className="mt-2 text-sm text-[var(--ink-dim)]">
          No recorded verdict matched <code className="code-token">{id}</code>.
        </p>
        <div className="mt-6 flex justify-center gap-3">
          <Link href="/activity" className="btn-hairline">
            View activity
          </Link>
          <Link href="/receipt/sample" className="btn-gold">
            View sample receipt
          </Link>
        </div>
      </div>
    );
  }

  const stampClass =
    receipt.tone === "ok"
      ? "stamp-ok"
      : receipt.tone === "review"
        ? "stamp-review"
        : "stamp-reject";

  return (
    <div className="mx-auto max-w-[720px] px-4 py-10 sm:px-6">
      {/* Top Action Bar (hidden when printing) */}
      <div className="mb-6 flex items-center justify-between print:hidden">
        <Link
          href="/activity"
          className="inline-flex items-center gap-1.5 text-sm text-[var(--ink-dim)] transition hover:text-[var(--ink)]"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to activity
        </Link>

        <button
          type="button"
          onClick={() => window.print()}
          className="btn-hairline py-2 text-xs"
        >
          <Printer className="h-3.5 w-3.5" />
          Print receipt
        </button>
      </div>

      {/* Standalone Printable Receipt Card */}
      <div className="overflow-hidden rounded-[28px] border border-[var(--rule)] bg-white shadow-[0_24px_60px_-24px_rgba(20,20,18,0.18)]">
        {/* Obsidian Header */}
        <div className="bg-[#141412] p-6 text-white sm:p-8">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <div className="flex items-center gap-2 text-xs text-white/60">
                <span>Previa Receipt</span>
                {receipt.isSample && (
                  <span className="rounded-full bg-[#B68D40]/25 px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-[#E3C46F]">
                    Sample data
                  </span>
                )}
              </div>
              <h1 className="mt-2 text-2xl font-semibold tracking-[-0.03em] sm:text-3xl">
                {receipt.title}
              </h1>
              <p className="mt-1 text-xs text-white/60">{receipt.subtitle}</p>
            </div>
            <span className={`verdict-stamp ${stampClass}`}>{receipt.badge}</span>
          </div>

          <div className="mt-6 flex flex-wrap items-center justify-between gap-2 border-t border-white/10 pt-4 font-mono text-xs text-white/70">
            <span>ID: {receipt.id}</span>
            <span suppressHydrationWarning>
              {new Date(receipt.createdAt).toISOString().replace("T", " ").slice(0, 19)} UTC
            </span>
          </div>
        </div>

        {/* Itemized White Body */}
        <div className="p-6 sm:p-8">
          <div className="space-y-3 text-sm">
            {receipt.checks.map((row) => (
              <div
                key={row.label}
                className="flex flex-wrap items-center justify-between gap-2 border-b border-black/[0.06] pb-3 last:border-b-0 last:pb-0"
              >
                <span className="flex items-center gap-2 font-medium text-[var(--ink)]">
                  {row.tone === "ok" ? (
                    <CheckCircle2 className="h-4 w-4 text-[var(--ok)]" />
                  ) : row.tone === "review" ? (
                    <AlertTriangle className="h-4 w-4 text-[var(--review)]" />
                  ) : (
                    <ShieldAlert className="h-4 w-4 text-[var(--reject)]" />
                  )}
                  {row.label}
                </span>
                <span className="font-mono text-xs text-[var(--ink-dim)]">
                  {row.value}
                </span>
              </div>
            ))}
          </div>

          <div className="mt-6 rounded-2xl bg-[#F7F5F0] p-4">
            <div className="text-xs font-semibold text-[var(--ink)]">
              Decision notes
            </div>
            <ul className="mt-2 space-y-1 text-xs text-[var(--ink-dim)]">
              {receipt.reasons.map((reason, i) => (
                <li key={i}>{reason}</li>
              ))}
            </ul>
          </div>

          <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-black/[0.06] pt-4 text-xs text-[var(--ink-dim)]">
            <a
              href={stellarContractUrl(LIVE_SMART_ACCOUNT_ID, receipt.network)}
              target="_blank"
              rel="noreferrer"
              className="link-editorial inline-flex items-center gap-1 font-mono"
            >
              Smart Account {truncateAddress(LIVE_SMART_ACCOUNT_ID, 6, 4)}
              <ExternalLink className="h-3 w-3" />
            </a>

            {receipt.txHash && isLiveStellarTx(receipt.txHash) ? (
              <div className="flex flex-wrap items-center gap-3">
                <a
                  href={stellarTxUrl(receipt.txHash, receipt.network)}
                  target="_blank"
                  rel="noreferrer"
                  className="link-editorial inline-flex items-center gap-1 font-mono font-semibold text-[var(--ink)]"
                >
                  TX {truncateAddress(receipt.txHash, 8, 6)}
                  <ExternalLink className="h-3 w-3" />
                </a>
                {receipt.refundTxHash &&
                  isLiveStellarTx(receipt.refundTxHash) &&
                  receipt.refundTxHash !== receipt.txHash && (
                    <a
                      href={stellarTxUrl(receipt.refundTxHash, receipt.network)}
                      target="_blank"
                      rel="noreferrer"
                      className="link-editorial inline-flex items-center gap-1 font-mono font-semibold text-[var(--ink)]"
                    >
                      Refund TX {truncateAddress(receipt.refundTxHash, 8, 6)}
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  )}
              </div>
            ) : (
              <span className="font-mono text-[var(--ink-faint)]">
                {receipt.executionStatusLabel}
              </span>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
