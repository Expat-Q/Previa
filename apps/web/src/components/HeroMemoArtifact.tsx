"use client";

import React, { useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  ShieldAlert,
} from "lucide-react";
import { LIVE_SMART_ACCOUNT_ID, stellarContractUrl } from "@/lib/api";

type StepTone = "ok" | "reject" | "review";

interface HeroScenario {
  id: string;
  tabLabel: string;
  eyebrow: string;
  amount: string;
  target: string;
  badgeText: string;
  badgeClass: string;
  rowA: { label: string; value: string; tone: StepTone };
  rowB: { label: string; value: string; tone: StepTone };
  rowC: { label: string; value: string; tone: StepTone };
  floatingTitle: string;
  floatingSubtitle: string;
  floatingCode: string;
  tone: StepTone;
}

const HERO_SCENARIOS: HeroScenario[] = [
  {
    id: "approved",
    tabLabel: "Approve",
    eyebrow: "SDEX Swap · Clean",
    amount: "0.20 USDC",
    target: "→ XLM (Native Lumen)",
    badgeText: "Approved",
    badgeClass: "stamp-ok",
    rowA: { label: "Counterparty risk", value: "Low · No clawback", tone: "ok" },
    rowB: { label: "Slippage & quote", value: "0.00% impact", tone: "ok" },
    rowC: { label: "24h limit left", value: "99.80 / 100 USDC", tone: "ok" },
    floatingTitle: "Settled automatically",
    floatingSubtitle: "Inside 1.00 USDC auto-threshold",
    floatingCode: "check_auth(PASS)",
    tone: "ok",
  },
  {
    id: "blocked",
    tabLabel: "Block",
    eyebrow: "Transfer · High Risk",
    amount: "10.00 USDC",
    target: "→ Clawback Issuer (GDYD5D…)",
    badgeText: "Blocked",
    badgeClass: "stamp-reject",
    rowA: {
      label: "Issuer flag",
      value: "AUTH_CLAWBACK_ENABLED",
      tone: "reject",
    },
    rowB: { label: "Per-tx cap", value: "10.00 > 2.50 max", tone: "reject" },
    rowC: { label: "Override allowed", value: "Never", tone: "reject" },
    floatingTitle: "Stopped before signing",
    floatingSubtitle: "0.00 USDC moved from Smart Account",
    floatingCode: "verdict(REJECTED)",
    tone: "reject",
  },
  {
    id: "human",
    tabLabel: "Human Gate",
    eyebrow: "Transfer · Review",
    amount: "1.50 USDC",
    target: "→ USDC Issuer (GBBD47…)",
    badgeText: "Paused",
    badgeClass: "stamp-review",
    rowA: { label: "Auto-limit", value: "1.50 > 1.00 USDC", tone: "review" },
    rowB: { label: "Issuer flag", value: "AUTH_REVOCABLE", tone: "review" },
    rowC: { label: "Approval TTL", value: "300s SHA-256", tone: "review" },
    floatingTitle: "Waiting for you",
    floatingSubtitle: "Bound to exact transaction digest",
    floatingCode: "approvalDigest(SHA-256)",
    tone: "review",
  },
];

function StatusIcon({ tone }: { tone: StepTone }) {
  if (tone === "ok") {
    return <CheckCircle2 className="h-4 w-4 shrink-0 text-[var(--ok)]" />;
  }
  if (tone === "reject") {
    return <ShieldAlert className="h-4 w-4 shrink-0 text-[var(--reject)]" />;
  }
  return <AlertTriangle className="h-4 w-4 shrink-0 text-[var(--review)]" />;
}

function toneText(tone: StepTone): string {
  if (tone === "ok") return "text-[var(--ok)]";
  if (tone === "reject") return "text-[var(--reject)]";
  return "text-[var(--review)]";
}

function toneDot(tone: StepTone): string {
  if (tone === "ok") return "bg-[var(--ok)]";
  if (tone === "reject") return "bg-[var(--reject)]";
  return "bg-[var(--review)]";
}

export function HeroMemoArtifact() {
  const [activeIdx, setActiveIdx] = useState(0);
  const current = HERO_SCENARIOS[activeIdx];

  return (
    <div className="min-w-0">
      {/* Sleek Obsidian Frame */}
      <div className="relative overflow-hidden rounded-[28px] bg-[#141412] p-5 shadow-[0_28px_70px_-24px_rgba(20,20,18,0.42)] sm:p-7">
        {/* Subtle champagne ambient light inside dark card */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -right-20 -top-20 h-60 w-60 rounded-full opacity-25 blur-3xl"
          style={{
            background:
              "radial-gradient(circle, #B68D40 0%, transparent 70%)",
          }}
        />

        {/* Top Bar: Status + Sliding Tab Switcher */}
        <div className="relative z-10 flex flex-wrap items-center justify-between gap-3">
          <div className="inline-flex flex-wrap items-center gap-2 text-xs text-white/70">
            <span
              className={`animate-soft-pulse h-2 w-2 rounded-full ${toneDot(current.tone)}`}
            />
            <span>Stellar Testnet</span>
            <span className="rounded-full border border-white/15 bg-white/10 px-2 py-0.5 font-mono text-[9px] font-semibold uppercase tracking-[0.1em] text-white/75">
              ILLUSTRATIVE PREVIEW
            </span>
          </div>

          <div
            role="tablist"
            aria-label="Preview gate outcomes"
            className="inline-flex items-center gap-1 rounded-full bg-white/10 p-1 backdrop-blur"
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
                  className={`relative rounded-full px-3 py-1 text-[11px] font-medium transition-colors ${
                    active ? "text-[#141412]" : "text-white/70 hover:text-white"
                  }`}
                >
                  {active && (
                    <motion.span
                      layoutId="hero-verdict-pill"
                      transition={{
                        type: "spring",
                        stiffness: 420,
                        damping: 32,
                      }}
                      className="absolute inset-0 rounded-full bg-white shadow-sm"
                    />
                  )}
                  <span className="relative z-10">{scen.tabLabel}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Crisp Floating White Verdict Card */}
        <div className="relative z-10 mt-6">
          <AnimatePresence mode="wait">
            <motion.div
              key={current.id}
              initial={{ opacity: 0, y: 10, scale: 0.99 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -8, scale: 0.99 }}
              transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
              className="rounded-2xl bg-white p-5 shadow-[0_12px_36px_-12px_rgba(0,0,0,0.28)] sm:p-6"
            >
              <div className="flex items-start justify-between gap-3">
                <div>
                  <div className="text-xs font-medium text-[var(--ink-faint)]">
                    {current.eyebrow}
                  </div>
                  <div className="tabular-nums mt-1 text-3xl font-semibold tracking-[-0.03em] text-[#141412]">
                    {current.amount}
                  </div>
                </div>
                <span className={`verdict-stamp ${current.badgeClass}`}>
                  {current.badgeText}
                </span>
              </div>

              <div className="mt-4 flex items-center justify-between gap-2 rounded-xl bg-[#F7F5F0] px-3.5 py-2.5 text-sm">
                <span className="truncate font-medium text-[#141412]">
                  {current.target}
                </span>
                <StatusIcon tone={current.tone} />
              </div>

              <div className="mt-5 space-y-3 text-sm">
                {[current.rowA, current.rowB, current.rowC].map((row) => (
                  <div
                    key={row.label}
                    className="flex items-center justify-between gap-3 border-b border-black/[0.05] pb-2.5 last:border-b-0 last:pb-0"
                  >
                    <span className="text-[var(--ink-dim)]">{row.label}</span>
                    <span
                      className={`tabular-nums text-right font-mono text-xs font-medium ${toneText(row.tone)}`}
                    >
                      {row.value}
                    </span>
                  </div>
                ))}
              </div>
            </motion.div>
          </AnimatePresence>

          {/* Bottom Floating Receipt Pill */}
          <AnimatePresence mode="wait">
            <motion.div
              key={`${current.id}-badge`}
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -6 }}
              transition={{ duration: 0.22, delay: 0.04 }}
              className="mt-3.5 ml-auto flex max-w-[320px] flex-col rounded-2xl bg-white p-4 shadow-[0_12px_32px_-12px_rgba(0,0,0,0.35)]"
            >
              <div className="flex items-center gap-2 text-xs font-semibold text-[#141412]">
                <span className={`h-2 w-2 rounded-full ${toneDot(current.tone)}`} />
                {current.floatingTitle}
              </div>
              <div className="mt-0.5 text-[12px] text-[var(--ink-dim)]">
                {current.floatingSubtitle}
              </div>
              <div className="mt-2.5 flex items-center justify-between rounded-lg bg-[#F7F5F0] px-2.5 py-1.5 font-mono text-[11px] text-[#141412]">
                <span>{current.floatingCode}</span>
                <a
                  href={stellarContractUrl(LIVE_SMART_ACCOUNT_ID)}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center text-[var(--ink-dim)] transition hover:text-[#141412]"
                  title="Inspect Smart Account on Stellar Expert"
                >
                  <ArrowUpRight className="h-3.5 w-3.5" />
                </a>
              </div>
            </motion.div>
          </AnimatePresence>
        </div>
      </div>
    </div>
  );
}
