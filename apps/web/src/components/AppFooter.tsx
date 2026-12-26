import React from "react";
import Link from "next/link";
import {
  LIVE_SMART_ACCOUNT_ID,
  STELLAR_TESTNET,
  stellarContractUrl,
  stellarTxUrl,
} from "@/lib/api";

const VERIFIED_SETTLEMENT_TX =
  "18102f6e825f34e506fbe914b5b36ea4631c9cbd737ac0e9765c383f68b6db5f";

export function AppFooter() {
  return (
    <footer className="mt-20 border-t border-[var(--rule)] bg-[var(--bg)]">
      <div className="mx-auto max-w-[1280px] px-4 py-14 sm:px-6 lg:px-8">
        <div className="grid grid-cols-1 gap-10 sm:grid-cols-2 lg:grid-cols-[1.6fr_1fr_1fr_1fr]">
          {/* Col 1: Brand colophon */}
          <div className="max-w-sm">
            <div className="flex items-center gap-2.5">
              <img
                src="/previa-logo.jpg"
                alt="Previa"
                className="h-7 w-7 rounded-full border border-[var(--rule)] object-cover"
              />
              <span className="text-[16px] font-medium tracking-[-0.02em] text-[var(--ink)]">
                Pre
                <span className="font-serif italic text-[var(--gold)]">
                  via
                </span>
              </span>
            </div>
            <p className="mt-4 text-sm leading-relaxed text-[var(--ink-dim)]">
              Pre-execution risk gate for AI agents on Stellar. Every swap and
              transfer is screened for counterparty risk, policy caps, and
              slippage — enforced on-chain by OpenZeppelin Smart Accounts.
            </p>
            <div className="mt-5 font-mono text-[11px] uppercase tracking-[0.12em] text-[var(--ink-faint)]">
              STELLAR HACKS: FULL ORBIT · 2026
            </div>
          </div>

          {/* Col 2: WORKSPACES */}
          <div>
            <h3 className="font-mono text-[0.7rem] font-semibold uppercase tracking-[0.16em] text-[var(--gold)]">
              Workspaces
            </h3>
            <ul className="mt-4 space-y-2.5 text-sm text-[var(--ink-dim)]">
              <li>
                <Link href="/" className="link-editorial">
                  Overview
                </Link>
              </li>
              <li>
                <Link href="/gate" className="link-editorial">
                  Transaction Risk Gate
                </Link>
              </li>
              <li>
                <Link href="/policy" className="link-editorial">
                  Policy &amp; On-Chain Guard
                </Link>
              </li>
              <li>
                <Link href="/activity" className="link-editorial">
                  Activity &amp; Audit Log
                </Link>
              </li>
            </ul>
          </div>

          {/* Col 3: STELLAR & SOROBAN */}
          <div>
            <h3 className="font-mono text-[0.7rem] font-semibold uppercase tracking-[0.16em] text-[var(--gold)]">
              Stellar &amp; Soroban
            </h3>
            <ul className="mt-4 space-y-2.5 text-sm text-[var(--ink-dim)]">
              <li>
                <a
                  href={stellarContractUrl(LIVE_SMART_ACCOUNT_ID)}
                  target="_blank"
                  rel="noreferrer"
                  className="link-editorial"
                >
                  Smart Account (CATY2J…QNYY)
                </a>
              </li>
              <li>
                <a
                  href={stellarContractUrl(
                    STELLAR_TESTNET.SPENDING_LIMIT_POLICY_CONTRACT_ID,
                  )}
                  target="_blank"
                  rel="noreferrer"
                  className="link-editorial"
                >
                  OZ SpendingLimit Policy
                </a>
              </li>
              <li>
                <a
                  href={stellarContractUrl(
                    STELLAR_TESTNET.ED25519_VERIFIER_CONTRACT_ID,
                  )}
                  target="_blank"
                  rel="noreferrer"
                  className="link-editorial"
                >
                  OZ Ed25519Verifier
                </a>
              </li>
              <li>
                <a
                  href={stellarTxUrl(VERIFIED_SETTLEMENT_TX)}
                  target="_blank"
                  rel="noreferrer"
                  className="link-editorial"
                >
                  Verified Testnet TX
                </a>
              </li>
            </ul>
          </div>

          {/* Col 4: REFERENCES */}
          <div>
            <h3 className="font-mono text-[0.7rem] font-semibold uppercase tracking-[0.16em] text-[var(--gold)]">
              References
            </h3>
            <ul className="mt-4 space-y-2.5 text-sm text-[var(--ink-dim)]">
              <li>
                <Link href="/demo?scenario=A" className="link-editorial">
                  Scenario A · Clean Swap
                </Link>
              </li>
              <li>
                <Link href="/demo?scenario=B" className="link-editorial">
                  Scenario B · Clawback Block
                </Link>
              </li>
              <li>
                <Link href="/demo?scenario=C" className="link-editorial">
                  Scenario C · Human Gate
                </Link>
              </li>
              <li>
                <a
                  href="https://developers.stellar.org/docs"
                  target="_blank"
                  rel="noreferrer"
                  className="link-editorial"
                >
                  Stellar Developer Docs
                </a>
              </li>
            </ul>
          </div>
        </div>

        <div className="mt-12 flex flex-wrap items-center justify-between gap-4 border-t border-[var(--rule-soft)] pt-6 font-mono text-[11px] text-[var(--ink-faint)]">
          <span>PREVIA · RISK GATE FOR AUTONOMOUS AGENTS</span>
          <span>BONE PAPER EDITION · OPENZEPPELIN SMART ACCOUNTS V0.8.0</span>
        </div>
      </div>
    </footer>
  );
}
