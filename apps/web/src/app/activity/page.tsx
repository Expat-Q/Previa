"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  ArrowRight,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
import {
  WALLET_CHANGED_EVENT,
  getStoredWalletState,
} from "@/lib/freighter";
import {
  api,
  formatStroops,
  isLiveStellarTx,
  lifecycleBadgeClasses,
  lifecycleStateLabel,
  stellarTxUrl,
  truncateAddress,
  type ActivityResponse,
} from "@/lib/api";

type NetworkFilter = "all" | "live" | "simulated";
type ActiveTab = "intents" | "registry";

export default function ActivityPage() {
  const [data, setData] = useState<ActivityResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<NetworkFilter>("all");
  const [tab, setTab] = useState<ActiveTab>("intents");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [activeAccountLabel, setActiveAccountLabel] = useState<string>("DEMO MODE");
  const [hasPersonal, setHasPersonal] = useState(false);
  const [activeUserSmartAccountId, setActiveUserSmartAccountId] = useState<
    string | null
  >(null);
  const [walletReady, setWalletReady] = useState(false);

  useEffect(() => {
    const sync = () => {
      const s = getStoredWalletState();
      const personal =
        (s.authType === "passkey" && Boolean(s.userSmartAccountId)) ||
        Boolean(s.ownerPublicKey && s.userSmartAccountId);
      setHasPersonal(personal);
      setActiveUserSmartAccountId(
        personal && !s.demoMode ? s.userSmartAccountId : null,
      );
      if (s.authType === "passkey" && s.userSmartAccountId && !s.demoMode) {
        setActiveAccountLabel(`PASSKEY · ${truncateAddress(s.userSmartAccountId, 5, 4)}`);
      } else if (s.ownerPublicKey && s.userSmartAccountId && !s.demoMode) {
        setActiveAccountLabel(`PERSONAL · ${truncateAddress(s.userSmartAccountId, 5, 4)}`);
      } else {
        setActiveAccountLabel("DEMO MODE · SHARED ACCOUNT");
      }
      setWalletReady(true);
    };
    sync();
    window.addEventListener(WALLET_CHANGED_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(WALLET_CHANGED_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);

  const loadActivity = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.getActivity(
        100,
        activeUserSmartAccountId ?? undefined,
      );
      setData(res);
    } catch (err) {
      setData(null);
      setError(
        err instanceof Error ? err.message : "Failed to load activity log.",
      );
    } finally {
      setLoading(false);
    }
  }, [activeUserSmartAccountId]);

  useEffect(() => {
    if (!walletReady) return;
    loadActivity();
  }, [loadActivity, walletReady]);

  const filteredIntents = useMemo(() => {
    if (!data) return [];
    return data.intents.filter((bundle) => {
      if (filter === "all") return true;
      const hash = bundle.execution?.transactionHash;
      const isLive = isLiveStellarTx(hash);
      return filter === "live" ? isLive : !isLive;
    });
  }, [data, filter]);

  const registry = data?.addressRegistry ?? [];

  return (
    <div className="mx-auto max-w-[1280px] px-4 py-8 sm:px-6 lg:px-8">
      {/* Header */}
      <div className="flex flex-col justify-between gap-4 border-b border-[var(--rule)] pb-6 sm:flex-row sm:items-end">
        <div>
          <div className="sec-no">
            <span className="sec-no-num">03</span>
            <span>ACTIVITY &amp; EVIDENCE AUDIT · {activeAccountLabel}</span>
          </div>
          <h1 className="mt-3 text-3xl font-light tracking-[-0.03em] text-[var(--ink)] sm:text-4xl">
            Transaction History &amp; Registry
          </h1>
          <p className="mt-1.5 max-w-xl text-sm text-[var(--ink-dim)]">
            Evaluated intents, verdicts, Stellar receipts, and address status.
          </p>
        </div>

        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={loadActivity}
            disabled={loading}
            className="btn-hairline"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`}
            />
            REFRESH
          </button>
          <Link href={hasPersonal ? "/gate" : "/demo"} className="btn-gold">
            NEW SCAN
            <ArrowRight className="h-3.5 w-3.5" />
          </Link>
        </div>
      </div>

      {/* Tabs + Filter Row */}
      <div className="mt-6 flex flex-wrap items-center justify-between gap-4">
        <div className="inline-flex border border-[var(--rule)] bg-[var(--memo)] p-0.5 font-mono text-xs uppercase tracking-[0.1em]">
          <button
            type="button"
            onClick={() => setTab("intents")}
            className={`px-4 py-1.5 transition ${
              tab === "intents"
                ? "bg-[var(--ink)] font-semibold text-[var(--memo)]"
                : "text-[var(--ink-dim)] hover:text-[var(--ink)]"
            }`}
          >
            Transactions ({data?.intents.length ?? 0})
          </button>
          <button
            type="button"
            onClick={() => setTab("registry")}
            className={`px-4 py-1.5 transition ${
              tab === "registry"
                ? "bg-[var(--ink)] font-semibold text-[var(--memo)]"
                : "text-[var(--ink-dim)] hover:text-[var(--ink)]"
            }`}
          >
            Allowlist / Blocklist ({registry.length})
          </button>
        </div>

        {tab === "intents" && (
          <div className="inline-flex border border-[var(--rule)] bg-[var(--memo)] p-0.5 font-mono text-[10px] uppercase tracking-[0.1em]">
            {(
              [
                { id: "all", label: "All" },
                { id: "live", label: "Live Testnet" },
                { id: "simulated", label: "Simulated" },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setFilter(opt.id)}
                className={`px-3 py-1.5 transition ${
                  filter === opt.id
                    ? "bg-[var(--gold)] font-semibold text-white"
                    : "text-[var(--ink-dim)] hover:text-[var(--ink)]"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        )}
      </div>

      {error && (
        <div className="mt-6 flex flex-col items-start justify-between gap-3 border border-[var(--reject)]/40 bg-[var(--reject)]/10 p-4 font-mono text-xs text-[var(--reject)] sm:flex-row sm:items-center">
          <div>
            <div className="font-semibold uppercase tracking-[0.08em]">
              API Unavailable
            </div>
            <div className="mt-1 opacity-90">{error}</div>
          </div>
          <button
            type="button"
            onClick={loadActivity}
            disabled={loading}
            className="btn-hairline shrink-0 border-[var(--reject)]/45 bg-[var(--memo)] px-3 py-1.5 text-[10px] text-[var(--ink)]"
          >
            <RefreshCw
              className={`h-3 w-3 ${loading ? "animate-spin" : ""}`}
            />
            RETRY
          </button>
        </div>
      )}

      {/* Transactions Table (Desktop) & Stacked Cards (Mobile) */}
      {!error && tab === "intents" && (
        <>
          {/* Mobile Stacked Cards */}
          <div className="mt-6 space-y-3 md:hidden">
            {loading ? (
              <div className="border border-[var(--rule)] bg-[var(--memo)] px-4 py-8 text-center font-mono text-xs text-[var(--ink-faint)]">
                Loading activity...
              </div>
            ) : filteredIntents.length === 0 ? (
              <div className="border border-[var(--rule)] bg-[var(--memo)] px-4 py-8 text-center font-mono text-xs text-[var(--ink-faint)]">
                No transactions recorded yet. Run a scan in{" "}
                <Link href="/gate" className="text-[var(--gold)] underline">
                  Transaction Gate
                </Link>
                .
              </div>
            ) : (
              filteredIntents.map((bundle) => {
                const { intent, execution, policyVerdict, riskReport } = bundle;
                const txHash = execution?.transactionHash;
                const live = isLiveStellarTx(txHash);
                const isExpanded = expandedId === intent.id;
                const target =
                  intent.actionType === "SWAP"
                    ? `→ ${intent.destinationAsset?.code ?? "ASSET"}`
                    : truncateAddress(intent.destinationAddress, 6, 4);

                return (
                  <div
                    key={intent.id}
                    onClick={() =>
                      setExpandedId(isExpanded ? null : intent.id)
                    }
                    className="cursor-pointer border border-[var(--rule)] bg-[var(--memo)] p-4 transition hover:border-[var(--gold)]"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="font-mono text-[10px] text-[var(--ink-faint)]">
                          {truncateAddress(intent.id, 10, 4)} ·{" "}
                          {new Date(intent.createdAt).toLocaleTimeString()}
                        </div>
                        <div className="mt-1 font-mono text-sm">
                          <span className="font-semibold text-[var(--ink)]">
                            {intent.actionType}
                          </span>{" "}
                          <span className="text-[var(--ink-dim)] tabular-nums">
                            {formatStroops(
                              intent.amountStroops,
                              intent.sourceAsset.code,
                              2,
                            )}
                          </span>{" "}
                          <span className="text-xs text-[var(--ink-faint)]">
                            {target}
                          </span>
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <span
                          className={`inline-block border px-2 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-[0.08em] ${lifecycleBadgeClasses(intent.state)}`}
                        >
                          {lifecycleStateLabel(intent.state)}
                        </span>
                        {isExpanded ? (
                          <ChevronUp className="h-3.5 w-3.5 text-[var(--ink-faint)]" />
                        ) : (
                          <ChevronDown className="h-3.5 w-3.5 text-[var(--ink-faint)]" />
                        )}
                      </div>
                    </div>

                    <div className="mt-3 flex items-center justify-between gap-2 border-t border-[var(--rule-soft)] pt-2.5 font-mono text-[11px]">
                      <span className="text-[var(--ink-faint)]">RECEIPT</span>
                      {txHash ? (
                        live ? (
                          <a
                            href={stellarTxUrl(txHash, intent.network)}
                            target="_blank"
                            rel="noreferrer"
                            onClick={(e) => e.stopPropagation()}
                            className="link-editorial inline-flex items-center gap-1 font-semibold text-[var(--gold)]"
                          >
                            {truncateAddress(txHash, 6, 4)}
                            <ExternalLink className="h-3 w-3" />
                          </a>
                        ) : (
                          <span className="border border-[var(--rule)] bg-[var(--surface)] px-1.5 py-0.5 text-[10px] text-[var(--ink-dim)]">
                            SIMULATED
                          </span>
                        )
                      ) : (
                        <span className="text-[var(--ink-faint)]">—</span>
                      )}
                    </div>

                    {isExpanded && (
                      <div className="mt-3 space-y-2 border-t border-[var(--rule-soft)] bg-[var(--bg)] p-3 font-mono text-[11px]">
                        <div className="break-all text-[10px] text-[var(--ink-faint)]">
                          INTENT ID: {intent.id}
                        </div>
                        {policyVerdict?.reason && (
                          <div className="break-words text-[var(--ink-dim)]">
                            <span className="font-semibold text-[var(--ink)]">
                              VERDICT:{" "}
                            </span>
                            {policyVerdict.reason}
                          </div>
                        )}
                        {execution?.errorMessage && (
                          <div className="break-words text-[var(--reject)]">
                            <span className="font-semibold">ERROR: </span>
                            {execution.errorMessage}
                          </div>
                        )}
                        {riskReport?.summary && (
                          <div className="break-words text-[var(--ink-dim)]">
                            <span className="font-semibold text-[var(--ink)]">
                              RISK:{" "}
                            </span>
                            {riskReport.summary}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>

          {/* Desktop Table */}
          <div className="mt-6 hidden overflow-x-auto border border-[var(--rule)] bg-[var(--memo)] md:block">
            <table className="w-full min-w-[760px] border-collapse text-left">
              <thead>
                <tr className="border-b border-[var(--rule)] bg-[var(--surface)]/60 font-mono text-[10px] uppercase tracking-[0.12em] text-[var(--ink-faint)]">
                  <th className="px-4 py-3">Intent</th>
                  <th className="px-4 py-3">Action &amp; Amount</th>
                  <th className="px-4 py-3">Counterparty / Asset</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3">Receipt / Proof</th>
                  <th className="px-4 py-3 text-right">Time</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--rule-soft)] text-xs">
                {loading ? (
                  <tr>
                    <td
                      colSpan={6}
                      className="px-4 py-10 text-center font-mono text-[var(--ink-faint)]"
                    >
                      Loading activity...
                    </td>
                  </tr>
                ) : filteredIntents.length === 0 ? (
                  <tr>
                    <td
                      colSpan={6}
                      className="px-4 py-10 text-center font-mono text-[var(--ink-faint)]"
                    >
                      No transactions recorded yet. Run a scan in{" "}
                      <Link href="/gate" className="text-[var(--gold)] underline">
                        Transaction Gate
                      </Link>
                      .
                    </td>
                  </tr>
                ) : (
                  filteredIntents.map((bundle) => {
                    const { intent, execution, policyVerdict, riskReport } = bundle;
                    const txHash = execution?.transactionHash;
                    const live = isLiveStellarTx(txHash);
                    const isExpanded = expandedId === intent.id;
                    const target =
                      intent.actionType === "SWAP"
                        ? `→ ${intent.destinationAsset?.code ?? "ASSET"}`
                        : truncateAddress(intent.destinationAddress, 6, 4);

                    return (
                      <React.Fragment key={intent.id}>
                        <tr
                          onClick={() =>
                            setExpandedId(isExpanded ? null : intent.id)
                          }
                          className="cursor-pointer transition hover:bg-[var(--bg)]/60"
                        >
                          <td className="px-4 py-3 font-mono text-[11px] text-[var(--ink-dim)]">
                            <span className="inline-flex items-center gap-1.5">
                              {isExpanded ? (
                                <ChevronUp className="h-3 w-3 text-[var(--gold)]" />
                              ) : (
                                <ChevronDown className="h-3 w-3 text-[var(--ink-faint)]" />
                              )}
                              {truncateAddress(intent.id, 10, 4)}
                            </span>
                          </td>
                          <td className="px-4 py-3 font-mono">
                            <span className="font-semibold text-[var(--ink)]">
                              {intent.actionType}
                            </span>{" "}
                            <span className="text-[var(--ink-dim)] tabular-nums">
                              {formatStroops(
                                intent.amountStroops,
                                intent.sourceAsset.code,
                                2,
                              )}
                            </span>
                          </td>
                          <td className="px-4 py-3 font-mono text-[11px] text-[var(--ink-dim)]">
                            {target}
                          </td>
                          <td className="px-4 py-3">
                            <span
                              className={`inline-block border px-2 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-[0.08em] ${lifecycleBadgeClasses(intent.state)}`}
                            >
                              {lifecycleStateLabel(intent.state)}
                            </span>
                            {policyVerdict && intent.state === "REJECTED" && (
                              <div className="mt-1 max-w-[220px] truncate font-mono text-[10px] text-[var(--reject)]">
                                {policyVerdict.reason}
                              </div>
                            )}
                            {execution?.errorMessage &&
                              intent.state === "TX_FAILED" && (
                                <div className="mt-1 max-w-[220px] truncate font-mono text-[10px] text-[var(--reject)]">
                                  {execution.errorMessage}
                                </div>
                              )}
                          </td>
                          <td className="px-4 py-3 font-mono text-[11px]">
                            {txHash ? (
                              live ? (
                                <a
                                  href={stellarTxUrl(txHash, intent.network)}
                                  target="_blank"
                                  rel="noreferrer"
                                  onClick={(e) => e.stopPropagation()}
                                  className="link-editorial inline-flex items-center gap-1 font-semibold text-[var(--gold)]"
                                >
                                  {truncateAddress(txHash, 6, 4)}
                                  <ExternalLink className="h-3 w-3" />
                                </a>
                              ) : (
                                <span className="border border-[var(--rule)] bg-[var(--surface)] px-1.5 py-0.5 text-[10px] text-[var(--ink-dim)]">
                                  SIMULATED
                                </span>
                              )
                            ) : (
                              <span className="text-[var(--ink-faint)]">—</span>
                            )}
                          </td>
                          <td className="px-4 py-3 text-right font-mono text-[11px] text-[var(--ink-faint)]">
                            {new Date(intent.createdAt).toLocaleTimeString()}
                          </td>
                        </tr>

                        {isExpanded && (
                          <tr className="bg-[var(--bg)]/80">
                            <td colSpan={6} className="px-6 py-4 font-mono text-[11px]">
                              <div className="space-y-1.5">
                                <div className="break-all text-[10px] text-[var(--ink-faint)]">
                                  INTENT ID: {intent.id}
                                  {intent.destinationAddress
                                    ? ` · DESTINATION: ${intent.destinationAddress}`
                                    : ""}
                                </div>
                                {policyVerdict?.reason && (
                                  <div className="break-words text-[var(--ink-dim)]">
                                    <span className="font-semibold text-[var(--ink)]">
                                      VERDICT:{" "}
                                    </span>
                                    {policyVerdict.reason}
                                  </div>
                                )}
                                {execution?.errorMessage && (
                                  <div className="break-words text-[var(--reject)]">
                                    <span className="font-semibold">ERROR: </span>
                                    {execution.errorMessage}
                                  </div>
                                )}
                                {riskReport?.summary && (
                                  <div className="break-words text-[var(--ink-dim)]">
                                    <span className="font-semibold text-[var(--ink)]">
                                      RISK:{" "}
                                    </span>
                                    {riskReport.summary}
                                  </div>
                                )}
                              </div>
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </>
      )}

      {/* Allowlist / Blocklist Registry */}
      {!error && tab === "registry" && (
        <div className="mt-6 grid grid-cols-1 gap-4 md:grid-cols-2">
          {registry.length === 0 ? (
            <div className="col-span-full border border-[var(--rule)] bg-[var(--memo)] p-8 text-center font-mono text-xs text-[var(--ink-faint)]">
              No addresses in allowlist or blocklist yet.
            </div>
          ) : (
            registry.map((entry) => {
              const isAllow = entry.status === "ALLOWLIST";
              const isBlock = entry.status === "BLOCKLIST";
              return (
                <div
                  key={entry.address}
                  className="border border-[var(--rule)] bg-[var(--memo)] p-4"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-sm font-medium text-[var(--ink)]">
                        {entry.label}
                      </div>
                      <div className="mt-0.5 truncate font-mono text-[11px] text-[var(--ink-dim)]">
                        {entry.address}
                      </div>
                    </div>
                    <span
                      className={`inline-flex shrink-0 items-center gap-1 border px-2 py-0.5 font-mono text-[10px] font-semibold uppercase ${
                        isAllow
                          ? "border-[var(--ok)]/30 bg-[var(--ok)]/10 text-[var(--ok)]"
                          : isBlock
                            ? "border-[var(--reject)]/30 bg-[var(--reject)]/10 text-[var(--reject)]"
                            : "border-[var(--review)]/30 bg-[var(--review)]/10 text-[var(--review)]"
                      }`}
                    >
                      {isAllow ? (
                        <ShieldCheck className="h-3 w-3" />
                      ) : (
                        <ShieldAlert className="h-3 w-3" />
                      )}
                      {entry.status}
                    </span>
                  </div>
                  <p className="mt-2.5 text-xs text-[var(--ink-dim)]">
                    {entry.notes}
                  </p>
                </div>
              );
            })
          )}
        </div>
      )}
    </div>
  );
}
