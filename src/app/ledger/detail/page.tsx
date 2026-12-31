"use client";

import { useEffect, useState, Suspense, useCallback } from "react";
import { useSearchParams } from "next/navigation";
import { PageLayout } from "@/components/PageLayout";
import { RiskBadge } from "@/components/RiskBadge";
import { authorLabel } from "@/lib/utils";
import { LedgerStatusBadge } from "@/components/LedgerStatusBadge";
import { LedgerEntry, fetchLedgerEntry } from "@/lib/ledger-data";
import { DataSource } from "@/lib/fallback";
import { DataSourceBadge } from "@/components/DataSourceBadge";
import { Copy, FileJson, ArrowLeft, AlertCircle, RefreshCw } from "lucide-react";
import Link from "next/link";

type LedgerDetailState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; entry: LedgerEntry; source: DataSource };

export default function LedgerDetailPage() {
  return (
    <Suspense fallback={<DetailSkeleton />}>
      <LedgerDetail />
    </Suspense>
  );
}

function LedgerDetail() {
  const searchParams = useSearchParams();
  const txId = searchParams?.get("txId") ?? "";
  return <LedgerDetailContent key={txId} txId={txId} />;
}

function LedgerDetailContent({ txId }: { txId: string }) {
  const [state, setState] = useState<LedgerDetailState>({ status: "loading" });

  const load = useCallback(() => {
    if (!txId) {
      const timer = setTimeout(
        () => setState({ status: "error", message: "No transaction ID provided." }),
        0,
      );
      return () => clearTimeout(timer);
    }
    const timer = setTimeout(() => setState({ status: "loading" }), 0);
    let active = true;
    fetchLedgerEntry(txId)
      .then((result) => {
        clearTimeout(timer);
        if (!active) return;
        if (!result.data) {
          setState({ status: "error", message: "Transaction not found." });
          return;
        }
        setState({ status: "ready", entry: result.data, source: result.source });
      })
      .catch(() => {
        clearTimeout(timer);
        if (!active) return;
        setState({
          status: "error",
          message: "Could not load transaction. The Ledgerful daemon may not be running.",
        });
      });
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [txId]);

  useEffect(() => {
    return load();
  }, [load]);

  if (state.status === "loading") {
    return <DetailSkeleton />;
  }

  if (state.status === "error") {
    return (
      <PageLayout title="Transaction not found">
        <div className="bg-[var(--color-surface-alt)] border border-[var(--color-danger-muted)] rounded-lg p-6">
          <div className="flex items-start gap-3">
            <AlertCircle className="w-5 h-5 text-[var(--color-danger)] flex-shrink-0 mt-0.5" aria-hidden="true" />
            <div>
              <h2 className="text-[1rem] font-semibold text-[var(--color-danger)]">Failed to load</h2>
              <p className="mt-1 text-[var(--color-text-secondary)]">{state.message}</p>
              {txId && (
                <p className="mt-1 text-[var(--color-text-secondary)]">
                  No transaction found for tx ID{" "}
                  <span className="font-mono text-[var(--color-text-primary)]">{txId}</span>.
                </p>
              )}
              <button
                onClick={load}
                className="mt-4 inline-flex items-center gap-2 px-3 py-2 rounded-md bg-[var(--color-surface)] border border-[var(--color-border)] text-[var(--color-text-primary)] text-sm font-medium hover:bg-[var(--color-surface-raised)] transition-colors duration-100"
              >
                <RefreshCw className="w-4 h-4" aria-hidden="true" />
                Retry
              </button>
              <Link
                href="/ledger"
                className="mt-4 ml-3 inline-flex items-center gap-2 text-sm font-medium text-[var(--color-primary)] hover:text-[var(--color-primary-muted)]"
              >
                <ArrowLeft className="w-4 h-4" aria-hidden="true" />
                Back to ledger
              </Link>
            </div>
          </div>
        </div>
      </PageLayout>
    );
  }

  const entry = state.entry;

  return (
    <PageLayout title={`Transaction ${entry.txId}`}>
      <div className="flex items-center gap-3 mb-4">
        {<DataSourceBadge source={state.source} />}
      </div>
      <div className="bg-[var(--color-surface-alt)] border border-[var(--color-border)] rounded-lg p-6">
        <div className="flex items-start justify-between gap-4 mb-6">
          <div>
            <div className="flex items-center gap-3 mb-2">
              <LedgerStatusBadge status={entry.status} entryTypeRaw={entry.entryTypeRaw} />
              {entry.risk === "UNKNOWN"
                ? <span className="text-xs text-[var(--color-text-muted)]">Risk not recorded</span>
                : <RiskBadge risk={entry.risk} />}
              <span className="text-[0.6875rem] font-semibold uppercase tracking-wider text-[var(--color-text-muted)]">
                {entry.category}
              </span>
            </div>
            <h2 className="text-[1.25rem] font-semibold text-[var(--color-text-primary)]">
              {entry.summary}
            </h2>
            <p className="mt-1 text-sm text-[var(--color-text-secondary)]">{entry.reason}</p>
          </div>
          <Link
            href="/ledger"
            className="inline-flex items-center gap-2 text-sm font-medium text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] transition-colors duration-100"
          >
            <ArrowLeft className="w-4 h-4" aria-hidden="true" />
            Back
          </Link>
        </div>

        <div className="grid grid-cols-3 gap-4 mb-6">
          <Metric label="Author" value={authorLabel(entry.author)} />
          <Metric label="When" value={entry.timeAgo} />
          <Metric
            label="Hotspots crossed"
            value={entry.hotspotsCrossed == null ? "—" : entry.hotspotsCrossed.toString()}
          />
          <Metric label="Commands" value={commandResultsValue(entry.testsRun, entry.flakes)} />
          <Metric label="Files changed" value={entry.files.length.toString()} />
          <Metric
            label="Verification"
            value={entry.verificationStatus?.trim() ? entry.verificationStatus : "—"}
          />
        </div>

        <BoundCommands entry={entry} />

        <div className="border-t border-[var(--color-border-muted)] pt-6">
          <h3 className="text-[0.6875rem] font-semibold uppercase tracking-wider text-[var(--color-text-muted)] mb-3">
            Evidence — files changed
          </h3>
          <ul className="divide-y divide-[var(--color-border-muted)] border border-[var(--color-border-muted)] rounded-md overflow-hidden">
            {entry.files.map((file) => (
              <li
                key={file.path}
                className="flex items-center justify-between px-4 py-2 bg-[var(--color-surface)]"
              >
                <span className="font-mono text-sm text-[var(--color-text-primary)]">
                  {file.path}
                </span>
                <span className="font-mono text-sm text-[var(--color-text-muted)]">
                  {file.isBinary ? "binary" : file.additions == null && file.deletions == null ? "—" : `${file.additions == null ? "—" : `+${file.additions}`} ${file.deletions == null ? "—" : `-${file.deletions}`}`}
                </span>
              </li>
            ))}
          </ul>
        </div>

        <div className="border-t border-[var(--color-border-muted)] pt-6 mt-6">
          <h3 className="text-[0.6875rem] font-semibold uppercase tracking-wider text-[var(--color-text-muted)] mb-3">
            Signature
          </h3>
          <div className="bg-[var(--color-surface)] border border-[var(--color-border-muted)] rounded-md p-4 font-mono text-sm">
            <div className="grid grid-cols-[80px_1fr] gap-y-1">
              <span className="text-[var(--color-text-muted)]">algo:</span>
              <span className="text-[var(--color-text-primary)]">Ed25519</span>
              <span className="text-[var(--color-text-muted)]">sig:</span>
              <span className="text-[var(--color-text-primary)]">{entry.signature ?? "—"}</span>
              <span className="text-[var(--color-text-muted)]">key:</span>
              <span className="text-[var(--color-text-primary)]">{entry.publicKey ?? "—"}</span>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-3 mt-6">
          <button
            onClick={() => navigator.clipboard.writeText(JSON.stringify(entry, null, 2))}
            className="inline-flex items-center gap-2 px-3 py-2 rounded-md bg-[var(--color-surface)] border border-[var(--color-border)] text-[var(--color-text-primary)] text-sm font-medium hover:bg-[var(--color-surface-raised)] transition-colors duration-100"
          >
            <Copy className="w-4 h-4" aria-hidden="true" />
            Copy full record
          </button>
          <button className="inline-flex items-center gap-2 px-3 py-2 rounded-md bg-[var(--color-surface)] border border-[var(--color-border)] text-[var(--color-text-primary)] text-sm font-medium hover:bg-[var(--color-surface-raised)] transition-colors duration-100">
            <FileJson className="w-4 h-4" aria-hidden="true" />
            View raw JSON
          </button>
        </div>
      </div>
    </PageLayout>
  );
}

function commandResultsValue(testsRun: number | null, flakes: number | null): string {
  if (testsRun == null && flakes == null) return "—";
  const results = testsRun == null ? "—" : String(testsRun);
  const failed = flakes == null ? "—" : String(flakes);
  return `${results} command results · ${failed} failed runs`;
}

function BoundCommands({ entry }: { entry: LedgerEntry }) {
  const runs = entry.boundRuns ?? [];
  return (
    <div className="border-t border-[var(--color-border-muted)] pt-6 mb-6">
      <h3 className="text-[0.6875rem] font-semibold uppercase tracking-wider text-[var(--color-text-muted)] mb-3">
        Bound verification commands
      </h3>
      {runs.length === 0 ? (
        <p className="text-sm text-[var(--color-text-secondary)]">
          No bound verification commands for this transaction.
        </p>
      ) : (
        <ul className="divide-y divide-[var(--color-border-muted)] border border-[var(--color-border-muted)] rounded-md overflow-hidden">
          {runs.flatMap((run) => {
            const facts = () => (
              <>
                <span className="text-[var(--color-text-muted)]"> · {run.runTimestamp}</span>
                <span> · {run.overallPass ? "pass" : "fail"}</span>
                <span> · {run.stale ? "stale" : "not stale"}</span>
                {run.partial === null ? <span> · partial unknown</span> : null}
                {run.partial === true ? <span> · partial</span> : null}
              </>
            );
            if (run.commands.length === 0) {
              return [
                <li
                  key={`${run.runId}-empty`}
                  className="px-4 py-2 bg-[var(--color-surface)] text-sm text-[var(--color-text-primary)]"
                >
                  <span className="font-mono">—</span>
                  {facts()}
                </li>,
              ];
            }
            return run.commands.map((command, index) => (
              <li
                key={`${run.runId}-${index}`}
                className="px-4 py-2 bg-[var(--color-surface)] text-sm text-[var(--color-text-primary)]"
              >
                <span className="font-mono">{command.command}</span>
                <span className="text-[var(--color-text-muted)]"> · exit {command.exitCode}</span>
                {facts()}
              </li>
            ));
          })}
        </ul>
      )}
      {entry.boundSnapshot ? (
        <p className="mt-3 text-sm text-[var(--color-text-secondary)]">
          {entry.boundSnapshot.headStatus === "recorded" && entry.boundSnapshot.head
            ? entry.boundSnapshot.head
            : "snapshot unknown"}
        </p>
      ) : null}
    </div>
  );
}

function DetailSkeleton() {
  return (
    <PageLayout title="Transaction">
      <div className="animate-pulse space-y-4">
        <div className="h-8 w-48 rounded bg-[var(--color-surface-raised)]" />
        <div className="h-32 rounded bg-[var(--color-surface-raised)]" />
      </div>
    </PageLayout>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="bg-[var(--color-surface)] border border-[var(--color-border-muted)] rounded-md p-3">
      <div className="text-[0.6875rem] font-semibold uppercase tracking-wider text-[var(--color-text-muted)] mb-1">
        {label}
      </div>
      <div className="text-sm text-[var(--color-text-primary)]">{value}</div>
    </div>
  );
}
