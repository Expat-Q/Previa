"use client";

import React, { useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  ShieldAlert,
} from "lucide-react";
import { LIVE_SMART_ACCOUNT_ID, stellarContractUrl, truncateAddress } from "@/lib/api";

type StepTone = "ok" | "reject" | "review";

interface ChecklistStep {
  num: string;
  label: string;
  detail: string;
  status: string;
  tone: StepTone;
}

interface HeroScenario {
  id: string;
  tabLabel: string;
  docNo: string;
  title: string;
  subtitle: string;
  stampText: string;
  stampClass: string;
  steps: ChecklistStep[];
  summaryLabel: string;
  summaryValue: string;
  note: string;
}

const HERO_SCENARIOS: HeroScenario[] = [
  {
    id: "approved",
    tabLabel: "01 APPROVED",
    docNo: "GATE RECEIPT · SWAP 0.20 USDC → XLM",
    title: "XLM · Horizon SDEX Swap",
    subtitle: "Clean asset + within 1.00 USDC auto-approval threshold",
    stampText: "APPROVED",
    stampClass: "stamp-ok",
    steps: [
      {
        num: "01",
        label: "Intent & Balance",
        detail: "0.20 USDC from Smart Account",
        status: "VALID",
        tone: "ok",
      },
      {
        num: "02",
        label: "SDEX Quote & Slippage",
        detail: "Horizon SDEX · 2.0183 XLM · 0.00% impact",
        status: "0 BPS",
        tone: "ok",
      },
      {
        num: "03",
        label: "Counterparty Risk",
        detail: "Native XLM asset · No clawback",
        status: "LOW RISK",
        tone: "ok",
      },
      {
        num: "04",
        label: "Policy & Daily Cap",
        detail: "0.20 ≤ 1.00 threshold · 4.80 cap left",
        status: "PASS",
        tone: "ok",
      },
      {
        num: "05",
        label: "Verdict & On-Chain Guard",
        detail: "Executed via Horizon SDEX / Smart Account",
        status: "SETTLED",
        tone: "ok",
      },
    ],
    summaryLabel: "Remaining 24h Smart Account Cap",
    summaryValue: "4.80 / 5.00 USDC",
    note: "All 5 checks passed. Verified Horizon SDEX quote (2.0183 XLM, 0.00% impact) and policy caps before settlement.",
  },
  {
    id: "blocked",
    tabLabel: "02 BLOCKED",
    docNo: "GATE RECEIPT · SEND 10.00 USDC → CLAWBACK ISSUER",
    title: "Clawback Issuer (GBHNGL…ZIW5)",
    subtitle: "CLAWBACK_ASSET_BLOCKED & DAILY_CAP_EXCEEDED",
    stampText: "BLOCKED",
    stampClass: "stamp-reject",
    steps: [
      {
        num: "01",
        label: "Intent & Balance",
        detail: "Send 10.00 USDC to Clawback Issuer",
        status: "VALID",
        tone: "ok",
      },
      {
        num: "02",
        label: "SDEX Quote & Slippage",
        detail: "Direct SEP-41 transfer (no swap)",
        status: "N/A",
        tone: "ok",
      },
      {
        num: "03",
        label: "Counterparty Risk",
        detail: "auth_clawback_enabled = true on issuer",
        status: "CRITICAL",
        tone: "reject",
      },
      {
        num: "04",
        label: "Policy & Daily Cap",
        detail: "10.00 > 2.50 per-tx & 5.00 daily cap",
        status: "VIOLATED",
        tone: "reject",
      },
      {
        num: "05",
        label: "Verdict & On-Chain Guard",
        detail: "Cancelled before signing · Target blocklisted",
        status: "0.00 MOVED",
        tone: "reject",
      },
    ],
    summaryLabel: "Funds Protected",
    summaryValue: "10.00 USDC SAVED",
    note: "Blocked by CLAWBACK_ASSET_BLOCKED and DAILY_CAP_EXCEEDED before any Soroban transaction was signed.",
  },
  {
    id: "human",
    tabLabel: "03 HUMAN GATE",
    docNo: "GATE RECEIPT · SEND 1.50 USDC → USDC ISSUER",
    title: "USDC Issuer (GBBD47…LLA5)",
    subtitle: "MEDIUM RISK · AUTH_REVOCABLE · > 1.00 USDC threshold",
    stampText: "HUMAN GATE",
    stampClass: "stamp-review",
    steps: [
      {
        num: "01",
        label: "Intent & Balance",
        detail: "Send 1.50 USDC from Smart Account",
        status: "VALID",
        tone: "ok",
      },
      {
        num: "02",
        label: "SDEX Quote & Slippage",
        detail: "Direct SEP-41 transfer (no swap)",
        status: "N/A",
        tone: "ok",
      },
      {
        num: "03",
        label: "Counterparty Risk",
        detail: "MEDIUM RISK · AUTH_REVOCABLE flag on issuer",
        status: "MEDIUM",
        tone: "review",
      },
      {
        num: "04",
        label: "Policy & Daily Cap",
        detail: "1.50 > 1.00 human-approval threshold",
        status: "ESCALATE",
        tone: "review",
      },
      {
        num: "05",
        label: "Verdict & On-Chain Guard",
        detail: "Bound SHA-256 approvalDigest · 5m expiry",
        status: "PAUSED",
        tone: "review",
      },
    ],
    summaryLabel: "Approval Digest",
    summaryValue: "SHA-256 BOUND · 5M TTL",
    note: "Execution paused. A human operator must sign off on the bound SHA-256 approvalDigest before the Smart Account releases funds.",
  },
];

function toneBadgeClass(tone: StepTone): string {
  switch (tone) {
    case "ok":
      return "border-[var(--ok)]/30 bg-[var(--ok)]/10 text-[var(--ok)]";
    case "reject":
      return "border-[var(--reject)]/30 bg-[var(--reject)]/10 text-[var(--reject)]";
    case "review":
      return "border-[var(--review)]/30 bg-[var(--review)]/10 text-[var(--review)]";
  }
}

function StepIcon({ tone }: { tone: StepTone }) {
  if (tone === "ok") {
    return <CheckCircle2 className="h-4 w-4 shrink-0 text-[var(--ok)]" />;
  }
  if (tone === "reject") {
    return <ShieldAlert className="h-4 w-4 shrink-0 text-[var(--reject)]" />;
  }
  return <AlertTriangle className="h-4 w-4 shrink-0 text-[var(--review)]" />;
}

export function HeroMemoArtifact() {
  const [activeIdx, setActiveIdx] = useState(0);
  const current = HERO_SCENARIOS[activeIdx];

  return (
    <div className="min-w-0">
      {/* 3-Tab Switcher */}
      <div
        role="tablist"
        aria-label="Inspect 5-step risk gate verdicts"
        className="mb-3 grid grid-cols-3 gap-2"
      >
        {HERO_SCENARIOS.map((scen, idx) => {
          const active = idx === activeIdx;
          return (
            <button
              key={scen.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setActiveIdx(idx)}
              className="group text-left"
            >
              <div
                className={`h-[3px] w-full transition-colors ${
                  active
                    ? "bg-[var(--gold)]"
                    : "bg-[var(--rule)] group-hover:bg-[var(--ink-faint)]"
                }`}
              />
              <div
                className={`mt-1.5 font-mono text-[10px] tracking-[0.12em] transition-colors ${
                  active
                    ? "font-semibold text-[var(--ink)]"
                    : "text-[var(--ink-faint)] group-hover:text-[var(--ink)]"
                }`}
              >
                {scen.tabLabel}
              </div>
            </button>
          );
        })}
      </div>

      {/* Tactile 5-Step Verification Checklist Card */}
      <div className="paper-memo p-5 pt-8 sm:p-6 sm:pt-9">
        <div className="flex flex-col gap-3 border-b border-[var(--rule)] pb-4 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0">
            <div className="font-mono text-[10px] uppercase tracking-[0.14em] text-[var(--ink-faint)]">
              {current.docNo}
            </div>
            <div className="mt-1 text-lg font-medium tracking-[-0.02em] text-[var(--ink)]">
              {current.title}
            </div>
            <div className="mt-0.5 font-mono text-[11px] text-[var(--ink-dim)]">
              {current.subtitle}
            </div>
          </div>

          <div className="shrink-0 pt-1">
            <span className={`verdict-stamp ${current.stampClass}`}>
              {current.stampText}
            </span>
          </div>
        </div>

        {/* 5-Step Verification Checklist */}
        <div className="mt-4 space-y-2">
          {current.steps.map((step) => (
            <div
              key={step.num}
              className="flex items-center justify-between gap-3 border border-[var(--rule-soft)] bg-[var(--memo)]/90 px-3 py-2"
            >
              <div className="flex min-w-0 items-center gap-2.5">
                <StepIcon tone={step.tone} />
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 font-mono text-[11px] font-semibold text-[var(--ink)]">
                    <span className="text-[var(--gold)]">{step.num}</span>
                    <span>{step.label}</span>
                  </div>
                  <div className="truncate font-mono text-[10px] text-[var(--ink-dim)]">
                    {step.detail}
                  </div>
                </div>
              </div>
              <span
                className={`shrink-0 border px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase tracking-[0.1em] ${toneBadgeClass(step.tone)}`}
              >
                {step.status}
              </span>
            </div>
          ))}
        </div>

        {/* Summary Strip */}
        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-y border-[var(--rule)] bg-[var(--memo-2)]/85 px-3 py-2 font-mono text-[11px]">
          <span className="uppercase tracking-[0.08em] text-[var(--ink-faint)]">
            {current.summaryLabel}
          </span>
          <span className="font-semibold text-[var(--gold)] tabular-nums">
            {current.summaryValue}
          </span>
        </div>

        <p className="mt-3 text-xs leading-relaxed text-[var(--ink-dim)]">
          {current.note}
        </p>

        {/* Smart Account Footer */}
        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--rule-soft)] pt-3 font-mono text-[10px] uppercase tracking-[0.1em]">
          <span className="inline-flex items-center gap-1.5 text-[var(--ink-faint)]">
            <span className="h-1.5 w-1.5 rounded-full bg-[var(--ok)]" />
            OZ SMART ACCOUNT · {truncateAddress(LIVE_SMART_ACCOUNT_ID, 6, 4)}
          </span>
          <a
            href={stellarContractUrl(LIVE_SMART_ACCOUNT_ID)}
            target="_blank"
            rel="noreferrer"
            className="link-editorial inline-flex items-center gap-1 font-semibold text-[var(--gold)]"
          >
            STELLAR EXPERT
            <ExternalLink className="h-3 w-3" />
          </a>
        </div>
      </div>
    </div>
  );
}
