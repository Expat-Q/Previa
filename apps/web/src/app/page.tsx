import React from "react";
import Link from "next/link";
import {
  ArrowRight,
  ExternalLink,
  Fingerprint,
  Lock,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
import { HeroMemoArtifact } from "@/components/HeroMemoArtifact";
import {
  LIVE_SMART_ACCOUNT_ID,
  STELLAR_TESTNET,
  stellarContractUrl,
} from "@/lib/api";

const QUICK_SCENARIOS = [
  {
    href: "/demo?scenario=A",
    code: "SCENARIO A",
    title: "Clean Swap",
    subtitle: "Passes checks → auto-executes",
    tone: "text-[var(--ok)]",
  },
  {
    href: "/demo?scenario=B",
    code: "SCENARIO B",
    title: "Policy Block",
    subtitle: "Clawback flag → blocked pre-sign",
    tone: "text-[var(--reject)]",
  },
  {
    href: "/demo?scenario=C",
    code: "SCENARIO C",
    title: "Human Gate",
    subtitle: "Over 1.00 USDC → digest approval",
    tone: "text-[var(--review)]",
  },
] as const;

const PIPELINE_STEPS = [
  {
    num: "01",
    title: "QUOTE & BALANCE",
    body: "Verify asset SAC, Smart Account balance, and live SDEX slippage.",
  },
  {
    num: "02",
    title: "RISK SCREENING",
    body: "Inspect Horizon flags, SEP-1 stellar.toml, and StellarExpert tags.",
  },
  {
    num: "03",
    title: "POLICY ENGINE",
    body: "Check per-tx cap, 24h rolling limit, and human-review threshold.",
  },
  {
    num: "04",
    title: "SOROBAN GUARD",
    body: "Enforce limits on-chain inside OpenZeppelin __check_auth.",
  },
] as const;

const CAPABILITIES = [
  {
    icon: ShieldAlert,
    title: "Pre-Sign Risk Screening",
    body: "Detects clawback-enabled issuers, unverified domains, and abnormal slippage before a transaction is ever signed.",
  },
  {
    icon: Lock,
    title: "Hardware-Enforced Daily Caps",
    body: "Delegated agent keys are restricted to bounded USDC transfers on Soroban—impossible to bypass off-chain.",
  },
  {
    icon: ShieldCheck,
    title: "Cryptographic Human Approval",
    body: "High-value or ambiguous actions pause for operator sign-off bound to the exact transaction digest.",
  },
  {
    icon: Fingerprint,
    title: "1-Click Passkey or Wallet",
    body: "Deploy a personal Smart Account with Face ID / Touch ID (no seed phrase) or connect Freighter as Rule #0 Admin.",
  },
] as const;

export default function LandingPage() {
  return (
    <div className="bg-[var(--bg)] text-[var(--ink)]">
      {/* ── HERO ────────────────────────────────────────────────────────────── */}
      <section className="mx-auto max-w-[1280px] px-4 pb-16 pt-10 sm:px-6 sm:pb-20 sm:pt-14 lg:px-8">
        <div className="grid grid-cols-1 items-center gap-12 lg:grid-cols-[1.12fr_1fr] lg:gap-14">
          <div className="min-w-0">
            <div className="font-mono text-[0.72rem] uppercase tracking-[0.16em] text-[var(--gold)]">
              POLICY-CONTROLLED TRANSACTION GATE ON STELLAR
            </div>

            <h1 className="mt-4 text-[clamp(2.5rem,5.4vw,4.5rem)] font-light leading-[0.96] tracking-[-0.04em] text-[var(--ink)]">
              Decide before automation{" "}
              <span className="font-serif italic text-[var(--gold)]">
                moves money.
              </span>
            </h1>

            <p className="mt-5 max-w-[34rem] text-[1rem] leading-[1.6] text-[var(--ink-dim)]">
              Screen every swap or transfer before signing.{" "}
              <strong className="font-medium text-[var(--ink)]">
                Clean executes. Risky blocks. Uncertain asks a human.
              </strong>
            </p>

            {/* Primary CTA Row */}
            <div className="mt-7 flex flex-wrap items-center gap-3">
              <Link href="/demo" className="btn-gold">
                TRY DEMO
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>
              <Link href="/login" className="btn-hairline">
                GET STARTED
              </Link>
            </div>

            {/* 3 Quick-Launch Demo Scenarios */}
            <div className="mt-8">
              <div className="font-mono text-[10px] uppercase tracking-[0.16em] text-[var(--ink-faint)]">
                INSTANT SANDBOX SCENARIOS
              </div>
              <div className="mt-2.5 grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                {QUICK_SCENARIOS.map((scen) => (
                  <Link
                    key={scen.href}
                    href={scen.href}
                    className="group border border-[var(--rule)] bg-[var(--memo)]/75 p-3 transition hover:border-[var(--gold)] hover:bg-[var(--memo)]"
                  >
                    <div
                      className={`font-mono text-[10px] font-semibold uppercase tracking-[0.12em] ${scen.tone}`}
                    >
                      {scen.code}
                    </div>
                    <div className="mt-1 text-sm font-medium text-[var(--ink)] group-hover:text-[var(--gold)]">
                      {scen.title}
                    </div>
                    <div className="mt-0.5 text-[11px] leading-snug text-[var(--ink-dim)]">
                      {scen.subtitle}
                    </div>
                  </Link>
                ))}
              </div>
            </div>
          </div>

          <HeroMemoArtifact />
        </div>
      </section>

      {/* ── INFRASTRUCTURE STRIP ────────────────────────────────────────────── */}
      <section className="border-y border-[var(--rule)] bg-[var(--memo)]/60">
        <div className="mx-auto flex max-w-[1280px] flex-wrap items-center justify-between gap-4 px-4 py-4 font-mono text-[11px] uppercase tracking-[0.12em] text-[var(--ink-dim)] sm:px-6 lg:px-8">
          <span>OPENZEPPELIN SMART ACCOUNT V0.8.0</span>
          <span>STELLAR HORIZON &amp; SDEX</span>
          <span>WEBAUTHN PASSKEYS (SECP256R1)</span>
          <span>SEP-1 &amp; STELLAREXPERT INTEL</span>
        </div>
      </section>

      {/* ── 4-STEP PIPELINE ─────────────────────────────────────────────────── */}
      <section className="mx-auto max-w-[1280px] px-4 py-14 sm:px-6 lg:px-8">
        <div className="sec-no">
          <span className="sec-no-num">01</span>
          <span>HOW IT WORKS</span>
        </div>
        <h2 className="mt-3 max-w-xl text-2xl font-light tracking-[-0.02em] text-[var(--ink)] sm:text-3xl">
          Four deterministic checks before any signature.
        </h2>

        <div className="mt-7 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {PIPELINE_STEPS.map((step) => (
            <div
              key={step.num}
              className="border border-[var(--rule)] bg-[var(--memo)] p-5"
            >
              <div className="font-mono text-xs font-semibold tracking-[0.14em] text-[var(--gold)]">
                {step.num} · {step.title}
              </div>
              <p className="mt-2 text-sm leading-relaxed text-[var(--ink-dim)]">
                {step.body}
              </p>
            </div>
          ))}
        </div>
      </section>

      {/* ── PRODUCT CAPABILITIES ────────────────────────────────────────────── */}
      <section className="border-y border-[var(--rule)] bg-[var(--surface)]/45">
        <div className="mx-auto max-w-[1280px] px-4 py-14 sm:px-6 lg:px-8">
          <div className="sec-no">
            <span className="sec-no-num">02</span>
            <span>BUILT FOR PRODUCTION AGENTS</span>
          </div>
          <h2 className="mt-3 max-w-xl text-2xl font-light tracking-[-0.02em] text-[var(--ink)] sm:text-3xl">
            Guardrails that hold even if the agent is compromised.
          </h2>

          <div className="mt-7 grid grid-cols-1 gap-4 sm:grid-cols-2">
            {CAPABILITIES.map((cap) => {
              const Icon = cap.icon;
              return (
                <div
                  key={cap.title}
                  className="border border-[var(--rule)] bg-[var(--memo)] p-5 sm:p-6"
                >
                  <div className="inline-flex items-center gap-2 font-mono text-xs font-semibold uppercase tracking-[0.1em] text-[var(--ink)]">
                    <Icon className="h-4 w-4 text-[var(--gold)]" />
                    <span>{cap.title}</span>
                  </div>
                  <p className="mt-2 text-sm leading-relaxed text-[var(--ink-dim)]">
                    {cap.body}
                  </p>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* ── ON-CHAIN ENFORCEMENT BANNER ─────────────────────────────────────── */}
      <section className="mx-auto max-w-[1280px] px-4 py-14 sm:px-6 lg:px-8">
        <div className="fig-frame p-6 sm:p-8">
          <div className="flex flex-col justify-between gap-6 lg:flex-row lg:items-center">
            <div className="max-w-xl">
              <div className="inline-flex items-center gap-2 font-mono text-[11px] uppercase tracking-[0.14em] text-[var(--ok)]">
                <ShieldCheck className="h-4 w-4" />
                ON-CHAIN SOROBAN ENFORCEMENT
              </div>
              <h3 className="mt-2 text-xl font-medium tracking-[-0.02em] text-[var(--ink)] sm:text-2xl">
                Every daily limit is enforced inside{" "}
                <code className="code-token">__check_auth</code>.
              </h3>
              <p className="mt-2 text-sm leading-relaxed text-[var(--ink-dim)]">
                Delegated keys are scoped to bounded{" "}
                <code className="code-token">transfer()</code> calls on the USDC
                SAC—admin actions and over-cap spends revert on-chain.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <Link href="/login" className="btn-gold">
                CREATE SMART ACCOUNT
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>
              <a
                href={stellarContractUrl(LIVE_SMART_ACCOUNT_ID)}
                target="_blank"
                rel="noreferrer"
                className="btn-hairline"
              >
                VIEW CONTRACT
                <ExternalLink className="h-3.5 w-3.5" />
              </a>
            </div>
          </div>

          <div className="mt-6 flex flex-wrap items-center gap-x-6 gap-y-2 border-t border-[var(--rule-soft)] pt-4 font-mono text-[11px] text-[var(--ink-faint)]">
            <span>SMART ACCOUNT: {LIVE_SMART_ACCOUNT_ID}</span>
            <span>
              SPENDING LIMIT:{" "}
              {STELLAR_TESTNET.SPENDING_LIMIT_POLICY_CONTRACT_ID.slice(0, 10)}…
            </span>
          </div>
        </div>
      </section>
    </div>
  );
}
