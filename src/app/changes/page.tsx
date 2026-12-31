"use client";

import { useEffect, useState, useCallback, useId, useRef } from "react";
import { PageLayout } from "@/components/PageLayout";
import { DataTable, Column } from "@/components/DataTable";
import { RiskBadge } from "@/components/RiskBadge";
import { DataSourceBadge } from "@/components/DataSourceBadge";
import { ChangeEvidencePanel } from "@/components/ChangeEvidencePanel";
import { ChangeEntry, fetchChanges } from "@/lib/changes-data";
import { changeRowKey } from "@/lib/api/changes";
import { DataSource } from "@/lib/fallback";
import { matchesRiskFilter, type RiskFilter } from "@/lib/risk";
import { AlertCircle, RefreshCw, ArrowRight } from "lucide-react";

type ChangesState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; data: ChangeEntry[]; source: DataSource; days: number };

/** API only supports `days` (no offset). Load more widens the window. */
const DAY_STEPS = [7, 30, 90, 365] as const;

export default function ChangesPage() {
  const [state, setState] = useState<ChangesState>({ status: "loading" });
  const [daysIndex, setDaysIndex] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [riskFilter, setRiskFilter] = useState<RiskFilter>("all");
  const panelId = useId();
  const listControl = useRef<HTMLSelectElement>(null);
  const evidenceTriggers = useRef(new Map<string, HTMLButtonElement>());
  const days = DAY_STEPS[daysIndex] ?? DAY_STEPS[DAY_STEPS.length - 1];
  // The button stays while the last step loads: the rows shown are still those before it.
  const canLoadMore = loadingMore || daysIndex < DAY_STEPS.length - 1;
  const rows = state.status === "ready"
    ? state.data.filter((row) => matchesRiskFilter(row.risk, riskFilter))
    : [];
  const selected = rows.find((row) => changeRowKey(row) === selectedKey);

  useEffect(() => {
    if (!selectedKey || selected || state.status === "loading") return;
    const reset = setTimeout(() => {
      setSelectedKey((current) => current === selectedKey ? null : current);
      listControl.current?.focus();
    }, 0);
    return () => clearTimeout(reset);
  }, [selectedKey, selected, state.status]);

  // Runs when the reader opens a row, not when a reload remounts the open panel.
  useEffect(() => {
    if (!selectedKey) return;
    const panel = document.getElementById(panelId);
    document.getElementById(`${panelId}-title`)?.focus({ preventScroll: true });
    const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    panel?.scrollIntoView?.({ behavior: reduceMotion ? "auto" : "smooth", block: "start" });
  }, [selectedKey, panelId]);

  function changeRiskFilter(filter: RiskFilter) {
    setRiskFilter(filter);
    // Close here, so that focus stays on the filter.
    if (selected && !matchesRiskFilter(selected.risk, filter)) setSelectedKey(null);
  }

  function closeEvidence() {
    if (selectedKey) evidenceTriggers.current.get(selectedKey)?.focus();
    setSelectedKey(null);
  }

  // Only the newest request may set the rows: an older answer can come later.
  const newestLoad = useRef(0);

  const load = useCallback((daysWindow: number, mode: "replace" | "more") => {
    const request = ++newestLoad.current;
    const isNewest = () => request === newestLoad.current;
    if (mode === "replace") {
      setTimeout(() => setState({ status: "loading" }), 0);
    } else {
      setLoadingMore(true);
    }
    fetchChanges(daysWindow)
      .then((result) => {
        if (!isNewest()) return;
        setState({ status: "ready", data: result.data, source: result.source, days: daysWindow });
      })
      .catch(() => {
        if (!isNewest()) return;
        setState({
          status: "error",
          message: "Could not load changes. The Ledgerful daemon may not be running.",
        });
      })
      .finally(() => {
        if (isNewest()) setLoadingMore(false);
      });
  }, []);

  useEffect(() => {
    // Defer so the effect does not setState synchronously (lint).
    const t = setTimeout(() => load(DAY_STEPS[0], "replace"), 0);
    return () => clearTimeout(t);
  }, [load]);

  const handleLoadMore = () => {
    if (!canLoadMore || loadingMore) return;
    const next = daysIndex + 1;
    setDaysIndex(next);
    load(DAY_STEPS[next], "more");
  };

  const columns: Column<ChangeEntry>[] = [
    {
      key: "risk",
      header: "Risk",
      width: "90px",
      cell: (row) => <RiskBadge risk={row.risk} />,
    },
    {
      key: "file",
      header: "File / Summary",
      cell: (row) => (
        <div className="min-w-0">
          <div className="font-mono text-sm text-[var(--color-text-primary)] truncate">
            {row.filePath}
          </div>
          <div className="text-sm text-[var(--color-text-secondary)]">{row.summary}</div>
        </div>
      ),
    },
    {
      key: "author",
      header: "Author",
      width: "100px",
      cell: (row) => <span className="text-sm text-[var(--color-text-secondary)]">{row.author}</span>,
    },
    {
      key: "time",
      header: "When",
      width: "100px",
      cell: (row) => <span className="text-sm text-[var(--color-text-muted)]">{row.timeAgo}</span>,
    },
    {
      key: "files",
      header: "Files",
      width: "80px",
      cell: (row) => (
        <span className="text-sm text-[var(--color-text-muted)]">
          {row.filesChanged}
        </span>
      ),
    },
    {
      key: "diff",
      header: "Diff",
      width: "120px",
      cell: (row) => (
        <span className="text-sm font-mono text-[var(--color-text-muted)]">
          +
          {row.additions} -{row.deletions}
        </span>
      ),
    },
    {
      key: "evidence",
      header: "Evidence",
      width: "132px",
      cell: (row) => {
        const key = changeRowKey(row);
        const expanded = selectedKey === key;
        return (
          <button
            type="button"
            ref={(button) => {
              if (button) evidenceTriggers.current.set(key, button);
              else evidenceTriggers.current.delete(key);
            }}
            aria-expanded={expanded}
            aria-controls={panelId}
            onClick={() => setSelectedKey(expanded ? null : key)}
            className="whitespace-nowrap rounded-md border border-[var(--color-border)] px-2.5 py-1.5 text-sm font-medium text-[var(--color-text-primary)] hover:bg-[var(--color-surface-raised)] focus-visible:outline-2 focus-visible:outline-[var(--color-primary)]"
          >
            {expanded ? "Hide evidence" : "View evidence"}
          </button>
        );
      },
    },
  ];

  return (
    <PageLayout title="Changes">
      <div className="flex items-center gap-3 mb-4">
        {state.status === "ready" && <DataSourceBadge source={state.source} />}
      </div>
      <div className="bg-[var(--color-surface-alt)] border border-[var(--color-border)] rounded-lg p-6">
        <div className="flex items-center justify-between mb-4">
          <div role="status" className="text-sm text-[var(--color-text-muted)]">
            {state.status === "ready"
              // state.days is the window of the loaded rows, not the one being fetched.
              ? `Last ${state.days} days · ${riskFilter === "all" ? state.data.length : `${rows.length} of ${state.data.length}`} changes · sorted by risk then time`
              : state.status === "loading" && `Loading the last ${days} days…`}
          </div>
          <div className="flex items-center gap-2">
            <select
              className="h-8 px-2 rounded-md bg-[var(--color-surface)] border border-[var(--color-border-muted)] text-sm text-[var(--color-text-primary)]"
              aria-label="Filter by risk"
              value={riskFilter}
              onChange={(e) => changeRiskFilter(e.target.value as RiskFilter)}
            >
              <option value="all">All risks</option>
              <option value="high-medium">High and medium</option>
              <option value="low-trivial">Low and trivial</option>
            </select>
            <select
              className="h-8 px-2 rounded-md bg-[var(--color-surface)] border border-[var(--color-border-muted)] text-sm text-[var(--color-text-primary)]"
              aria-label="Time range"
              ref={listControl}
              value={String(days)}
              onChange={(e) => {
                const nextDays = Number(e.target.value);
                const idx = DAY_STEPS.indexOf(nextDays as (typeof DAY_STEPS)[number]);
                if (idx < 0) return;
                setDaysIndex(idx);
                load(nextDays, "replace");
              }}
            >
              <option value="7">Last 7 days</option>
              <option value="30">Last 30 days</option>
              <option value="90">Last 90 days</option>
              <option value="365">Last year</option>
            </select>
          </div>
        </div>

        {state.status === "loading" ? (
          <div className="space-y-3 animate-pulse">
            {[1, 2, 3, 4].map((i) => (
              <div key={i} className="h-14 rounded bg-[var(--color-surface-raised)]" />
            ))}
          </div>
        ) : state.status === "error" ? (
          <div className="bg-[var(--color-surface-alt)] border border-[var(--color-danger-muted)] rounded-lg p-6">
            <div className="flex items-start gap-3">
              <AlertCircle className="w-5 h-5 text-[var(--color-danger)] flex-shrink-0 mt-0.5" aria-hidden="true" />
              <div>
                <h2 className="text-[1rem] font-semibold text-[var(--color-danger)]">Failed to load</h2>
                <p className="mt-1 text-[var(--color-text-secondary)]">{state.message}</p>
                <button
                  onClick={() => load(days, "replace")}
                  className="mt-4 inline-flex items-center gap-2 px-3 py-2 rounded-md bg-[var(--color-surface)] border border-[var(--color-border)] text-[var(--color-text-primary)] text-sm font-medium hover:bg-[var(--color-surface-raised)] transition-colors duration-100"
                >
                  <RefreshCw className="w-4 h-4" aria-hidden="true" />
                  Retry
                </button>
              </div>
            </div>
          </div>
        ) : (
          <>
            <DataTable
              columns={columns}
              rows={rows}
              getRowKey={changeRowKey}
              emptyMessage={state.data.length > 0 ? "No changes match this risk filter." : (
                <div className="flex flex-col items-center gap-3">
                  <span>No changes in the last {state.days} days.</span>
                  {canLoadMore && (
                    <button
                      type="button"
                      onClick={() => {
                        // This button goes away when rows arrive, so hand focus to the range.
                        listControl.current?.focus();
                        handleLoadMore();
                      }}
                      disabled={loadingMore}
                      className="rounded-md border border-[var(--color-border)] px-3 py-1.5 text-sm font-medium text-[var(--color-text-primary)] hover:bg-[var(--color-surface-raised)] focus-visible:outline-2 focus-visible:outline-[var(--color-primary)] disabled:opacity-50"
                    >
                      {loadingMore ? "Loading…" : `Show last ${DAY_STEPS[daysIndex + 1]} days`}
                    </button>
                  )}
                </div>
              )}
            />
            {selected ? (
              <ChangeEvidencePanel
                key={changeRowKey(selected)}
                row={selected}
                source={state.source}
                panelId={panelId}
                onClose={closeEvidence}
              />
            ) : <div id={panelId} hidden />}
          </>
        )}

        <div className="mt-4 flex items-center gap-3">
          {canLoadMore ? (
            <button
              type="button"
              onClick={handleLoadMore}
              disabled={loadingMore || state.status !== "ready"}
              className="inline-flex items-center gap-1 text-sm font-medium text-[var(--color-primary)] hover:text-[var(--color-primary-muted)] transition-colors duration-100 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {loadingMore ? "Loading…" : `Load more (last ${DAY_STEPS[daysIndex + 1]} days)`}
              {!loadingMore && <ArrowRight className="w-4 h-4" aria-hidden="true" />}
            </button>
          ) : state.status === "ready" && (
            <span className="text-sm text-[var(--color-text-muted)]">
              Showing the widest window supported ({state.days} days).
            </span>
          )}
        </div>
      </div>
    </PageLayout>
  );
}
