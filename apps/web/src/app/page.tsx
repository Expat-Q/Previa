"use client";

import React from "react";
import Link from "next/link";
import { motion } from "framer-motion";
import { ArrowRight, CheckCircle2, Fingerprint, ShieldAlert, ShieldCheck } from "lucide-react";
import { HeroMemoArtifact } from "@/components/HeroMemoArtifact";
import { LIVE_SMART_ACCOUNT_ID, stellarContractUrl } from "@/lib/api";

const EASE = [0.22, 1, 0.36, 1] as const;

const SCENARIOS = [
  {
    href: "/demo?scenario=A",
    label: "Clean swap",
    meta: "Auto-executes ≤ 1.00 USDC",
    dot: "bg-[var(--ok)]",
    icon: CheckCircle2,
    iconColor: "text-[var(--ok)]",
  },
  {
    href: "/demo?scenario=B",
    label: "Risky issuer",
    meta: "Blocked before signing",
    dot: "bg-[var(--reject)]",
    icon: ShieldAlert,
    iconColor: "text-[var(--reject)]",
  },
  {
    href: "/demo?scenario=C",
    label: "Human review",
    meta: "Pauses for digest sign-off",
    dot: "bg-[var(--review)]",
    icon: ShieldCheck,
    iconColor: "text-[var(--review)]",
  },
] as const;

const STEPS = [
  { num: "01", title: "Quote", desc: "Live SDEX path & slippage" },
  { num: "02", title: "Screen", desc: "Flags, TOML & StellarExpert" },
  { num: "03", title: "Check cap", desc: "Per-tx & 24h limits" },
  { num: "04", title: "Enforce", desc: "Soroban __check_auth" },
] as const;

const RAILS = [
  "OpenZeppelin Smart Accounts v0.8.0",
  "Stellar Horizon SDEX",
  "WebAuthn Passkeys",
  "SEP-1 & StellarExpert",
] as const;

export default function LandingPage() {
  return (
    <div className="hero-ambient bg-[var(--bg)] text-[var(--ink)]">
      {/* ── HERO ────────────────────────────────────────────────────────────── */}
      <section className="mx-auto max-w-[1200px] px-4 pb-16 pt-10 sm:px-6 sm:pb-24 sm:pt-16 lg:px-8">
        <div className="grid grid-cols-1 items-center gap-12 lg:grid-cols-[1.06fr_1fr] lg:gap-16">
          <motion.div
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.5, ease: EASE }}
            className="min-w-0"
          >
            <span className="sec-no">
              <span className="animate-soft-pulse h-1.5 w-1.5 rounded-full bg-[var(--accent-gold)]" />
              Risk gate for AI agents on Stellar
            </span>

            <h1 className="mt-6 text-[clamp(2.6rem,5.4vw,4.35rem)] font-semibold leading-[1.03] tracking-[-0.04em] text-[var(--ink)]">
              Decide before automation{" "}
              <span className="text-[var(--accent-gold)]">moves money.</span>
            </h1>

            <p className="mt-5 max-w-[30rem] text-[1.06rem] leading-[1.6] text-[var(--ink-dim)]">
              Clean executes. Risky blocks. Uncertain asks you.
            </p>

            <div className="mt-8 flex flex-wrap items-center gap-3">
              <Link href="/demo" className="btn-gold">
                Try live demo
                <ArrowRight className="h-4 w-4" />
              </Link>
              <Link href="/login" className="btn-hairline">
                Create Smart Account
              </Link>
            </div>

            <p className="mt-4 text-xs text-[var(--ink-faint)]">
              No wallet or faucet needed. Sandbox holds{" "}
              <span className="tabular-nums font-medium text-[var(--ink-dim)]">
                100.00 USDC
              </span>{" "}
              on Stellar Testnet.
            </p>

            {/* 3 Clean Interactive Scenario Pills */}
            <div className="mt-9 grid grid-cols-1 gap-2.5 sm:grid-cols-3">
              {SCENARIOS.map((s, idx) => {
                const Icon = s.icon;
                return (
                  <motion.div
                    key={s.href}
                    initial={{ opacity: 0, y: 12 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{
                      duration: 0.25,
                      delay: 0.04 + idx * 0.04,
                      ease: EASE,
                    }}
                  >
                    <Link
                      href={s.href}
                      className="group flex flex-col rounded-2xl border border-[var(--rule)] bg-white p-4 shadow-[0_1px_2px_rgba(20,20,18,0.03)] transition-all duration-200 hover:-translate-y-0.5 hover:border-black/20 hover:shadow-[0_14px_28px_-14px_rgba(20,20,18,0.14)]"
                    >
                      <div className="flex items-center justify-between">
                        <Icon className={`h-4 w-4 ${s.iconColor}`} />
                        <ArrowRight className="h-3.5 w-3.5 text-[var(--ink-faint)] transition-transform duration-200 group-hover:translate-x-0.5 group-hover:text-[var(--ink)]" />
                      </div>
                      <div className="mt-3 text-sm font-semibold tracking-[-0.01em] text-[var(--ink)]">
                        {s.label}
                      </div>
                      <div className="mt-0.5 text-xs text-[var(--ink-dim)]">
                        {s.meta}
                      </div>
                    </Link>
                  </motion.div>
                );
              })}
            </div>
          </motion.div>

          <motion.div
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.58, delay: 0.08, ease: EASE }}
          >
            <HeroMemoArtifact />
          </motion.div>
        </div>
      </section>

      {/* ── RAILS STRIP ─────────────────────────────────────────────────────── */}
      <section className="border-y border-[var(--rule-soft)] bg-white/70">
        <div className="mx-auto flex max-w-[1200px] flex-wrap items-center justify-between gap-4 px-4 py-5 text-xs font-medium text-[var(--ink-faint)] sm:px-6 lg:px-8">
          {RAILS.map((rail) => (
            <span key={rail} className="tracking-[-0.01em]">
              {rail}
            </span>
          ))}
        </div>
      </section>

      {/* ── VISUAL SHOWCASE 1: ON-CHAIN GUARD ───────────────────────────────── */}
      <section className="mx-auto max-w-[1200px] px-4 py-20 sm:px-6 lg:px-8">
        <motion.div
          initial={{ opacity: 0, y: 18 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true, amount: 0.25 }}
          transition={{ duration: 0.5, ease: EASE }}
          className="grid grid-cols-1 items-center gap-10 lg:grid-cols-2 lg:gap-16"
        >
          <div className="relative overflow-hidden rounded-[28px] border border-[var(--rule)] bg-[#EFECE5] shadow-[var(--shadow-card)]">
            <img
              src="/images/shield-prism.jpg"
              alt="Frosted glass shield prism symbolizing Previa pre-execution guard"
              className="aspect-[3/2] w-full object-cover transition-transform duration-700 hover:scale-[1.03]"
            />
            <div className="absolute bottom-4 left-4 flex items-center gap-2.5 rounded-full border border-white/60 bg-white/88 px-3.5 py-2 text-xs font-medium text-[#141412] shadow-lg backdrop-blur-md">
              <span className="h-2 w-2 rounded-full bg-[var(--reject)]" />
              0.00 USDC moved · Blocked pre-sign
            </div>
          </div>

          <div>
            <span className="sec-no">
              <span className="sec-no-num">01</span>
              Hard rules in code
            </span>
            <h2 className="mt-4 text-3xl font-semibold leading-[1.1] tracking-[-0.03em] text-[var(--ink)] sm:text-4xl">
              Prompts can be fooled. Soroban cannot.
            </h2>
            <p className="mt-4 max-w-md text-[0.98rem] leading-[1.6] text-[var(--ink-dim)]">
              Every transaction is checked against live Stellar flags, SDEX
              slippage, and your on-chain spending cap before a signature exists.
            </p>
            <div className="mt-7 grid grid-cols-2 gap-3">
              {STEPS.map((st) => (
                <div
                  key={st.num}
                  className="rounded-2xl border border-[var(--rule)] bg-white p-4 shadow-[0_1px_2px_rgba(20,20,18,0.03)]"
                >
                  <div className="font-mono text-[11px] font-semibold text-[var(--accent-gold)]">
                    {st.num}
                  </div>
                  <div className="mt-1.5 text-sm font-semibold text-[var(--ink)]">
                    {st.title}
                  </div>
                  <div className="mt-0.5 text-xs text-[var(--ink-dim)]">
                    {st.desc}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </motion.div>
      </section>

      {/* ── VISUAL SHOWCASE 2: PASSKEY CUSTODY ──────────────────────────────── */}
      <section className="mx-auto max-w-[1200px] px-4 pb-20 sm:px-6 lg:px-8">
        <motion.div
          initial={{ opacity: 0, y: 18 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true, amount: 0.25 }}
          transition={{ duration: 0.5, ease: EASE }}
          className="grid grid-cols-1 items-center gap-10 lg:grid-cols-2 lg:gap-16"
        >
          <div className="order-2 lg:order-1">
            <span className="sec-no">
              <span className="sec-no-num">02</span>
              Seedless custody
            </span>
            <h2 className="mt-4 text-3xl font-semibold leading-[1.1] tracking-[-0.03em] text-[var(--ink)] sm:text-4xl">
              Your Face ID owns the vault. Your agent gets a cap.
            </h2>
            <p className="mt-4 max-w-md text-[0.98rem] leading-[1.6] text-[var(--ink-dim)]">
              Create a personal Smart Account with a Passkey or Freighter. Raise
              ceilings or revoke your agent in one tap.
            </p>
            <div className="mt-7 flex flex-wrap items-center gap-3">
              <Link href="/login" className="btn-gold">
                <Fingerprint className="h-4 w-4" />
                Create with Passkey
              </Link>
              <Link href="/policy" className="btn-hairline">
                Inspect guard
              </Link>
            </div>
          </div>

          <div className="relative order-1 overflow-hidden rounded-[28px] border border-[var(--rule)] bg-[#EFECE5] shadow-[var(--shadow-card)] lg:order-2">
            <img
              src="/images/passkey-desk.jpg"
              alt="Minimal matte black hardware passkey disk and frosted token"
              className="aspect-[16/10] w-full object-cover transition-transform duration-700 hover:scale-[1.03]"
            />
            <div className="absolute bottom-4 right-4 flex items-center gap-2.5 rounded-full border border-white/60 bg-white/88 px-3.5 py-2 text-xs font-medium text-[#141412] shadow-lg backdrop-blur-md">
              <span className="h-2 w-2 rounded-full bg-[var(--ok)]" />
              Rule #0 Owner · Zero seed phrases
            </div>
          </div>
        </motion.div>
      </section>

      {/* ── DARK CLOSING CTA BANNER ─────────────────────────────────────────── */}
      <section className="mx-auto max-w-[1200px] px-4 pb-6 sm:px-6 lg:px-8">
        <motion.div
          initial={{ opacity: 0, y: 16 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true, amount: 0.3 }}
          transition={{ duration: 0.45, ease: EASE }}
          className="relative overflow-hidden rounded-[28px] bg-[#141412] px-7 py-14 text-center shadow-[0_24px_60px_-24px_rgba(20,20,18,0.45)] sm:px-12"
        >
          <div
            aria-hidden="true"
            className="pointer-events-none absolute left-1/2 top-0 h-56 w-[420px] -translate-x-1/2 rounded-full opacity-25 blur-3xl"
            style={{
              background:
                "radial-gradient(circle, #B68D40 0%, transparent 70%)",
            }}
          />
          <div className="relative z-10 mx-auto max-w-xl">
            <h2 className="text-3xl font-semibold tracking-[-0.03em] text-white sm:text-4xl">
              Try the gate in 60 seconds.
            </h2>
            <p className="mt-3 text-sm text-white/65 sm:text-base">
              Test Approve, Block, and Human Review live on Stellar Testnet.
            </p>
            <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
              <Link
                href="/demo"
                className="inline-flex items-center gap-2 rounded-full bg-white px-6 py-3 text-sm font-semibold text-[#141412] transition hover:-translate-y-0.5 hover:bg-[#F7F5F0]"
              >
                Open demo sandbox
                <ArrowRight className="h-4 w-4" />
              </Link>
              <a
                href={stellarContractUrl(LIVE_SMART_ACCOUNT_ID)}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-2 rounded-full border border-white/20 px-6 py-3 text-sm font-medium text-white/85 transition hover:border-white/40 hover:bg-white/10"
              >
                Inspect Smart Account
              </a>
            </div>
          </div>
        </motion.div>
      </section>
    </div>
  );
}
