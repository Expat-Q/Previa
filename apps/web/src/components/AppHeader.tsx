"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { AlertTriangle, ExternalLink, KeyRound, Menu, X } from "lucide-react";
import {
  LIVE_SMART_ACCOUNT_ID,
  api,
  stellarContractUrl,
  stroopsToNumber,
  truncateAddress,
  type HealthResponse,
} from "@/lib/api";
import {
  WALLET_CHANGED_EVENT,
  disconnectFreighterWallet,
  getStoredWalletState,
  setDemoModeSession,
  setStoredSessionToken,
  setStoredUserSmartAccount,
  type AuthType,
} from "@/lib/freighter";

const PERSONAL_NAV_ITEMS = [
  { href: "/gate", label: "Gate" },
  { href: "/policy", label: "Policy & Guard" },
  { href: "/activity", label: "Activity" },
  { href: "/judge", label: "Judges" },
] as const;

const DEMO_NAV_ITEMS = [
  { href: "/demo", label: "Demo" },
  { href: "/policy", label: "Policy & Guard" },
  { href: "/activity", label: "Activity" },
  { href: "/judge", label: "Judges" },
] as const;

export function AppHeader() {
  const pathname = usePathname();
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [ownerPublicKey, setOwnerPublicKey] = useState<string | null>(null);
  const [userSmartAccountId, setUserSmartAccountId] = useState<string | null>(
    null,
  );
  const [authType, setAuthType] = useState<AuthType | null>(null);
  const [networkMismatch, setNetworkMismatch] = useState(false);
  const [demoMode, setDemoMode] = useState(false);
  const [assetBalanceDisplay, setAssetBalanceDisplay] = useState<string | null>(
    null,
  );

  useEffect(() => {
    let active = true;
    api
      .getHealth()
      .then((res) => {
        if (active) setHealth(res);
      })
      .catch(() => {
        // Offline / server starting; keep consistent Smart Account fallback
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const syncWallet = () => {
      const state = getStoredWalletState();
      setOwnerPublicKey(state.ownerPublicKey);
      setUserSmartAccountId(state.userSmartAccountId);
      setAuthType(state.authType);
      setNetworkMismatch(state.networkMismatch);
      setDemoMode(state.demoMode);
    };
    syncWallet();
    window.addEventListener(WALLET_CHANGED_EVENT, syncWallet);
    window.addEventListener("storage", syncWallet);
    return () => {
      window.removeEventListener(WALLET_CHANGED_EVENT, syncWallet);
      window.removeEventListener("storage", syncWallet);
    };
  }, []);

  useEffect(() => {
    if (!ownerPublicKey || userSmartAccountId) return;
    let active = true;
    api
      .getUserAccounts(ownerPublicKey)
      .then((res) => {
        if (active && res.accounts.length > 0) {
          setStoredUserSmartAccount(res.accounts[0].smartAccountId);
          if (res.sessionToken) {
            setStoredSessionToken(res.sessionToken);
          }
        }
      })
      .catch(() => {
        // ignore if server is offline
      });
    return () => {
      active = false;
    };
  }, [ownerPublicKey, userSmartAccountId]);

  useEffect(() => {
    setMobileOpen(false);
  }, [pathname]);

  const testnetLive = health?.mode.testnetConfigured ?? false;
  const demoSmartAccountId =
    health?.mode.smartAccountId ?? LIVE_SMART_ACCOUNT_ID;
  const isPasskeySession =
    authType === "passkey" && Boolean(userSmartAccountId);
  const hasPersonalAccount =
    isPasskeySession || Boolean(ownerPublicKey && userSmartAccountId);
  const isDemoRoute = pathname.startsWith("/demo");
  const isDemoView = isDemoRoute || !hasPersonalAccount || demoMode;
  const isMinimalHeader =
    !hasPersonalAccount &&
    !isDemoRoute &&
    (pathname === "/" || pathname.startsWith("/login"));
  const navItems = isDemoView ? DEMO_NAV_ITEMS : PERSONAL_NAV_ITEMS;
  const smartAccountId = isDemoView
    ? demoSmartAccountId
    : userSmartAccountId!;
  const assetSymbol = health?.mode.assetSymbol ?? "USDC";

  useEffect(() => {
    setAssetBalanceDisplay(null);
    if (isMinimalHeader) return;
    let cancelled = false;
    api
      .getBalances(smartAccountId)
      .then((res) => {
        if (cancelled) return;
        const match = res.balances.find((b) => b.code === assetSymbol);
        if (match) {
          const num = stroopsToNumber(match.balanceStroops);
          const formatted = Number.isInteger(num)
            ? String(num)
            : num.toFixed(num >= 10 ? 0 : 2);
          setAssetBalanceDisplay(formatted);
        } else {
          setAssetBalanceDisplay(null);
        }
      })
      .catch(() => {
        if (!cancelled) setAssetBalanceDisplay(null);
      });
    return () => {
      cancelled = true;
    };
  }, [smartAccountId, assetSymbol, isMinimalHeader]);

  return (
    <header className="sticky top-0 z-40 px-2.5 pt-3 sm:px-6 lg:px-8">
      <div className="mx-auto max-w-[1280px]">
        <div
          className="flex h-[58px] max-w-full items-center justify-between gap-1.5 overflow-hidden rounded-full border border-[var(--rule)] px-3 shadow-[0_2px_8px_rgba(20,20,18,0.03),0_12px_32px_-16px_rgba(20,20,18,0.12)] backdrop-blur-xl sm:gap-2 sm:px-5"
          style={{ backgroundColor: "rgba(255, 255, 255, 0.86)" }}
        >
          {/* Wordmark */}
          <Link
            href="/"
            className="group flex shrink-0 items-center gap-2.5 text-[var(--ink)]"
          >
            <img
              src="/previa-logo.jpg"
              alt="Previa"
              className="h-7 w-7 rounded-full border border-[var(--rule)] object-cover transition group-hover:border-[var(--gold)]"
            />
            <span className="text-[16px] font-semibold tracking-[-0.03em] text-[var(--ink)]">
              Previa
            </span>
          </Link>

          {/* Desktop 3-Workspace Nav (hidden on minimal landing/login header) */}
          {!isMinimalHeader && (
            <nav
              aria-label="Primary navigation"
              className="hidden items-center gap-1 md:flex"
            >
              {navItems.map((item) => {
                const isActive = pathname.startsWith(item.href);
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    className={`whitespace-nowrap rounded-full px-3.5 py-1.5 text-[13px] font-medium tracking-[-0.01em] transition-all duration-200 ${
                      isActive
                        ? "bg-[var(--ink)] text-white shadow-sm"
                        : "text-[var(--ink-dim)] hover:bg-[var(--surface)] hover:text-[var(--ink)]"
                    }`}
                  >
                    {item.label}
                  </Link>
                );
              })}
            </nav>
          )}

          {/* Right Status Pill + Auth Controls + Mobile Drawer Button */}
          <div className="flex min-w-0 shrink items-center gap-1.5 sm:shrink-0 sm:gap-2">
            {!isMinimalHeader && (
              <div className="flex max-w-full min-w-0 items-center overflow-hidden rounded-full border border-[var(--rule)] bg-[var(--bg)]/85 font-mono text-[10px] uppercase tracking-[0.06em] text-[var(--ink-dim)] sm:tracking-[0.08em]">
                <span className="inline-flex shrink-0 items-center gap-1.5 px-2 py-1 sm:px-2.5">
                  <span
                    className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                      isDemoView
                        ? "bg-[var(--gold)]"
                        : testnetLive
                          ? "bg-[var(--ok)]"
                          : "bg-[var(--gold)]"
                    }`}
                  />
                  <span className="hidden xl:inline">
                    {isDemoView
                      ? "DEMO MODE"
                      : testnetLive
                        ? "TESTNET LIVE"
                        : "SIMULATED"}
                  </span>
                  <span className="xl:hidden">
                    {isDemoView ? "DEMO" : testnetLive ? "LIVE" : "SIM"}
                  </span>
                </span>

                <a
                  href={stellarContractUrl(smartAccountId)}
                  target="_blank"
                  rel="noreferrer"
                  title={
                    isDemoView
                      ? `Demo Smart Account: ${smartAccountId}`
                      : `Your Smart Account: ${smartAccountId}`
                  }
                  className="hidden items-center gap-1 border-l border-[var(--rule)] px-2.5 py-1 text-[var(--ink)] transition hover:text-[var(--gold)] sm:inline-flex"
                >
                  <span>{truncateAddress(smartAccountId, 5, 4)}</span>
                  <ExternalLink className="h-2.5 w-2.5 text-[var(--ink-faint)]" />
                </a>

                <span className="shrink-0 whitespace-nowrap rounded-r-full border-l border-[var(--rule)] bg-[var(--surface)] px-2 py-1 font-semibold tabular-nums text-[var(--gold)] sm:px-2.5">
                  {assetBalanceDisplay !== null
                    ? `${assetSymbol} ${assetBalanceDisplay}`
                    : assetSymbol}
                </span>
              </div>
            )}

            {!isDemoView && networkMismatch && (
              <span
                title="Freighter is not on Stellar Testnet. Please switch Freighter to TESTNET."
                className="hidden items-center gap-1 rounded-full border border-[var(--reject)]/45 bg-[var(--reject)]/10 px-2.5 py-1 font-mono text-[10px] font-semibold uppercase tracking-[0.06em] text-[var(--reject)] lg:inline-flex"
              >
                <AlertTriangle className="h-3 w-3 shrink-0" />
                <span>WRONG NETWORK · SWITCH TO TESTNET</span>
              </span>
            )}

            {/* Active Auth Pill (Personal Mode only) / Demo & Sign-In Actions */}
            {!isDemoView && isPasskeySession ? (
              <div
                title={`Connected via Passkey: ${userSmartAccountId}`}
                className="hidden items-center rounded-full border border-[var(--ok)]/40 bg-[var(--ok)]/10 font-mono text-[10px] font-semibold uppercase tracking-[0.08em] text-[var(--ink)] sm:inline-flex"
              >
                <span className="inline-flex items-center gap-1.5 py-1 pl-2.5 pr-1.5">
                  <KeyRound className="h-3 w-3 text-[var(--ok)]" />
                  <span>
                    PASSKEY · {truncateAddress(userSmartAccountId, 4, 4)}
                  </span>
                </span>
                <button
                  type="button"
                  onClick={disconnectFreighterWallet}
                  aria-label="Disconnect Passkey session"
                  title="Sign Out"
                  className="rounded-r-full border-l border-[var(--ok)]/25 px-2 py-1 text-[var(--ink-dim)] transition hover:bg-[var(--reject)]/10 hover:text-[var(--reject)]"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            ) : !isDemoView && ownerPublicKey ? (
              <div
                title={`Connected Freighter: ${ownerPublicKey}`}
                className={`hidden items-center rounded-full border font-mono text-[10px] font-semibold uppercase tracking-[0.08em] text-[var(--ink)] sm:inline-flex ${
                  networkMismatch
                    ? "border-[var(--reject)]/45 bg-[var(--reject)]/10"
                    : "border-[var(--ok)]/40 bg-[var(--ok)]/10"
                }`}
              >
                <span className="inline-flex items-center gap-1.5 py-1 pl-2.5 pr-1.5">
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      networkMismatch ? "bg-[var(--reject)]" : "bg-[var(--ok)]"
                    }`}
                  />
                  <span>{truncateAddress(ownerPublicKey, 4, 4)}</span>
                </span>
                <button
                  type="button"
                  onClick={disconnectFreighterWallet}
                  aria-label="Disconnect Freighter wallet"
                  title="Sign Out"
                  className="rounded-r-full border-l border-[var(--ok)]/25 px-2 py-1 text-[var(--ink-dim)] transition hover:bg-[var(--reject)]/10 hover:text-[var(--reject)]"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            ) : (
              <div className="hidden items-center gap-1.5 sm:inline-flex">
                {isMinimalHeader && (
                  <Link
                    href="/demo"
                    onClick={() => setDemoModeSession(true)}
                    className="rounded-full border border-[var(--rule)] bg-[var(--bg)] px-3 py-1 font-mono text-[10px] font-semibold uppercase tracking-[0.08em] text-[var(--ink-dim)] transition hover:border-[var(--gold)] hover:text-[var(--ink)]"
                  >
                    Try Demo
                  </Link>
                )}
                <Link
                  href="/login"
                  title="Sign in with Passkey or Freighter"
                  className="inline-flex items-center gap-1.5 rounded-full border border-[var(--gold)]/60 bg-[var(--gold-fill)]/15 px-3 py-1 font-mono text-[10px] font-semibold uppercase tracking-[0.08em] text-[var(--ink)] transition hover:border-[var(--gold)] hover:bg-[var(--gold-fill)]/25"
                >
                  <KeyRound className="h-3 w-3 text-[var(--gold)]" />
                  <span>Sign In</span>
                </Link>
              </div>
            )}

            <button
              type="button"
              aria-label={mobileOpen ? "Close navigation menu" : "Open navigation menu"}
              aria-expanded={mobileOpen}
              onClick={() => setMobileOpen((prev) => !prev)}
              className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-[var(--rule)] bg-[var(--bg)] text-[var(--ink)] transition hover:border-[var(--gold)] md:hidden"
            >
              {mobileOpen ? (
                <X className="h-4 w-4" />
              ) : (
                <Menu className="h-4 w-4" />
              )}
            </button>
          </div>
        </div>

        {/* Mobile Drawer */}
        {mobileOpen && (
          <nav
            aria-label="Mobile navigation"
            className="mt-2 overflow-hidden rounded-2xl border border-[var(--rule)] bg-[var(--memo)] p-2 shadow-[0_14px_30px_-16px_rgba(28,26,22,0.28)] md:hidden"
          >
            <div className="flex flex-col gap-1">
              {navItems.map((item) => {
                const isActive = pathname.startsWith(item.href);
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    className={`flex items-center justify-between rounded-xl px-3.5 py-2.5 font-mono text-xs uppercase tracking-[0.1em] transition ${
                      isActive
                        ? "bg-[var(--ink)] font-semibold text-[var(--memo)]"
                        : "text-[var(--ink-dim)] hover:bg-[var(--surface)] hover:text-[var(--ink)]"
                    }`}
                  >
                    <span>{item.label}</span>
                    {isActive && (
                      <span className="text-[10px] text-[var(--gold-fill)]">
                        ACTIVE
                      </span>
                    )}
                  </Link>
                );
              })}
            </div>
            <div className="mt-2 space-y-2 border-t border-[var(--rule-soft)] px-3.5 pt-2.5 pb-1 font-mono text-[10px] text-[var(--ink-faint)]">
              <div className="flex items-center justify-between">
                <span>
                  {isDemoView ? "DEMO ACCOUNT" : "YOUR ACCOUNT"}
                </span>
                <a
                  href={stellarContractUrl(smartAccountId)}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-[var(--ink)] hover:text-[var(--gold)]"
                >
                  {truncateAddress(smartAccountId, 5, 4)}
                  <ExternalLink className="h-2.5 w-2.5" />
                </a>
              </div>

              {!isDemoView && networkMismatch && (
                <div className="flex items-center gap-1.5 rounded-lg border border-[var(--reject)]/40 bg-[var(--reject)]/10 px-2.5 py-1.5 text-[10px] font-semibold text-[var(--reject)]">
                  <AlertTriangle className="h-3 w-3 shrink-0" />
                  <span>WRONG NETWORK · SWITCH TO TESTNET</span>
                </div>
              )}

              <div className="flex items-center justify-between pt-1">
                <span>
                  {isDemoView
                    ? "MODE"
                    : isPasskeySession
                      ? "PASSKEY SESSION"
                      : "FREIGHTER WALLET"}
                </span>
                {!isDemoView && isPasskeySession ? (
                  <div className="inline-flex items-center gap-1.5 rounded-full border border-[var(--ok)]/40 bg-[var(--ok)]/10 px-2.5 py-0.5 text-[var(--ink)]">
                    <KeyRound className="h-3 w-3 text-[var(--ok)]" />
                    <span>
                      PASSKEY · {truncateAddress(userSmartAccountId, 4, 4)}
                    </span>
                    <button
                      type="button"
                      onClick={disconnectFreighterWallet}
                      aria-label="Disconnect Passkey session"
                      className="ml-0.5 text-[var(--ink-dim)] hover:text-[var(--reject)]"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                ) : !isDemoView && ownerPublicKey ? (
                  <div className="inline-flex items-center gap-1.5 rounded-full border border-[var(--ok)]/40 bg-[var(--ok)]/10 px-2.5 py-0.5 text-[var(--ink)]">
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${
                        networkMismatch ? "bg-[var(--reject)]" : "bg-[var(--ok)]"
                      }`}
                    />
                    <span>{truncateAddress(ownerPublicKey, 4, 4)}</span>
                    <button
                      type="button"
                      onClick={disconnectFreighterWallet}
                      aria-label="Disconnect Freighter wallet"
                      className="ml-0.5 text-[var(--ink-dim)] hover:text-[var(--reject)]"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                ) : (
                  <Link
                    href="/login"
                    className="inline-flex items-center gap-1.5 rounded-full border border-[var(--gold)]/60 bg-[var(--gold-fill)]/15 px-3 py-1 font-semibold uppercase text-[var(--ink)] hover:bg-[var(--gold-fill)]/25"
                  >
                    <KeyRound className="h-3 w-3 text-[var(--gold)]" />
                    <span>Sign In</span>
                  </Link>
                )}
              </div>
            </div>
          </nav>
        )}
      </div>
    </header>
  );
}
