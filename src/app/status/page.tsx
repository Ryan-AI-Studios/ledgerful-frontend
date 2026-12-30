"use client";

import { useEffect, useMemo, useState } from "react";
import { PageLayout } from "@/components/PageLayout";
import { useProject } from "@/lib/ProjectContext";
import { useDaemonStatusDetail } from "@/lib/DaemonStatusContext";
import { StatusDot } from "@/components/StatusDot";
import { DataSourceBadge } from "@/components/DataSourceBadge";
import { fetchStatus, StatusResponse } from "@/lib/status-data";
import { mergeStatusWithDaemonEvent } from "@/lib/health-score";
import { DataSource } from "@/lib/fallback";
import { cn } from "@/lib/utils";
import {
  AlertCircle,
  RefreshCw,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  MinusCircle,
} from "lucide-react";

/** "info" is neutral: a choice such as "Off", not a failure. */
type Status = "ok" | "warning" | "error" | "info";

interface StatusCheck {
  name: string;
  status: Status;
  detail: string;
}

const statusIcon: Record<Status, typeof CheckCircle2> = {
  ok: CheckCircle2,
  warning: AlertTriangle,
  error: XCircle,
  info: MinusCircle,
};

const statusTextClass: Record<Status, string> = {
  ok: "text-[var(--color-success)]",
  warning: "text-[var(--color-warning)]",
  error: "text-[var(--color-danger)]",
  info: "text-[var(--color-text-secondary)]",
};

const statusBorderClass: Record<Exclude<Status, "info">, string> = {
  ok: "border-[var(--color-success)]",
  warning: "border-[var(--color-warning)]",
  error: "border-[var(--color-danger)]",
};

type ModelCheck = Pick<StatusCheck, "status" | "detail">;

function reachability(reachable: boolean): ModelCheck {
  return reachable
    ? { status: "ok", detail: "reachable" }
    : { status: "warning", detail: "unreachable" };
}

function embeddingCheck(data: StatusResponse): ModelCheck {
  if (data.embeddingState === "not_set") return { status: "info", detail: "Not set up" };
  return reachability(data.embeddingState ? data.embeddingState === "reachable" : data.embeddingModelReachable);
}

function completionCheck(data: StatusResponse): ModelCheck {
  const { answers } = data;
  switch (answers?.state) {
    case "off":
      return { status: "info", detail: "Off" };
    case "not_set":
      return { status: "info", detail: "Not set up" };
    case "cloud": {
      const name = answers.name ?? "Cloud service";
      return answers.keyMissing
        ? { status: "warning", detail: `${name} · API key or settings missing` }
        : { status: "info", detail: `${name} · cloud service` };
    }
    case "listed":
      return { status: "info", detail: answers.name ? `Listed services: ${answers.name}` : "Listed services" };
    case "local": {
      const check = reachability(data.completionModelReachable);
      return answers.name ? { ...check, detail: `${answers.name} · ${check.detail}` } : check;
    }
    default:
      return reachability(data.completionModelReachable);
  }
}

function buildChecks(data: StatusResponse): StatusCheck[] {
  return [
    {
      name: "Index database",
      status: data.indexReady ? "ok" : "error",
      detail: data.indexReady ? "tantivy · ready" : "tantivy · not initialized",
    },
    {
      name: "Graph database",
      status: data.graphReady ? "ok" : "error",
      detail: data.graphReady ? "cozo · ready" : "cozo · not initialized",
    },
    {
      name: "Ledger",
      status:
        data.countsKnown === false ||
        data.pendingTransactions > 0 ||
        data.unauditedDrift > 0
          ? "warning"
          : "ok",
      detail:
        data.countsKnown === false
          ? "ledger counts unavailable"
          : `${data.pendingTransactions} pending · ${data.unauditedDrift} unaudited drift`,
    },
    { name: "Embedding model", ...embeddingCheck(data) },
    { name: "Completion model", ...completionCheck(data) },
  ];
}

type StatusPageState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; data: StatusResponse; source: DataSource };

export default function StatusPage() {
  const { project } = useProject();
  const { latestEvent } = useDaemonStatusDetail();
  const [state, setState] = useState<StatusPageState>({ status: "loading" });

  const load = () => {
    fetchStatus()
      .then((result) =>
        setState({
          status: "ready",
          data: result.data,
          source: result.source,
        }),
      )
      .catch(() =>
        setState({
          status: "error",
          message:
            "Could not load daemon status. The Ledgerful daemon may not be running.",
        }),
      );
  };

  useEffect(() => {
    load();
  }, []);

  // Overlay SSE pending/drift/readiness; model reachability stays from REST.
  const checks = useMemo(() => {
    if (state.status !== "ready") return null;
    const merged = mergeStatusWithDaemonEvent(state.data, latestEvent);
    return buildChecks(merged);
  }, [state, latestEvent]);

  return (
    <PageLayout title="Status">
      <div className="space-y-6">
        {state.status === "ready" && (
          <div className="flex items-center gap-3">
            <DataSourceBadge source={state.source} />
          </div>
        )}

        <div className="bg-[var(--color-surface-alt)] border border-[var(--color-border)] rounded-lg p-6">
          <div className="flex items-center gap-4">
            <StatusDot status={project.status} />
            <div>
              <div className="text-[1.25rem] font-semibold text-[var(--color-text-primary)] capitalize">
                {project.status}
              </div>
              <div className="text-sm text-[var(--color-text-secondary)]">
                Project health {project.healthScore}/100 · last scan{" "}
                {project.lastScanAt}
              </div>
            </div>
          </div>
        </div>

        <div className="bg-[var(--color-surface-alt)] border border-[var(--color-border)] rounded-lg p-6">
          <h2 className="text-[1rem] font-semibold text-[var(--color-text-primary)] mb-4">
            System checks
          </h2>

          {state.status === "loading" && (
            <div className="space-y-3 animate-pulse">
              {[1, 2, 3, 4, 5].map((i) => (
                <div key={i} className="h-12 rounded bg-[var(--color-surface-raised)]" />
              ))}
            </div>
          )}

          {state.status === "error" && (
            <div className="bg-[var(--color-surface-alt)] border border-[var(--color-danger-muted)] rounded-lg p-6">
              <div className="flex items-start gap-3">
                <AlertCircle
                  className="w-5 h-5 text-[var(--color-danger)] flex-shrink-0 mt-0.5"
                  aria-hidden="true"
                />
                <div>
                  <h2 className="text-[1rem] font-semibold text-[var(--color-danger)]">
                    Failed to load
                  </h2>
                  <p className="mt-1 text-[var(--color-text-secondary)]">
                    {state.message}
                  </p>
                  <button
                    onClick={() => { setState({ status: "loading" }); load(); }}
                    className="mt-4 inline-flex items-center gap-2 px-3 py-2 rounded-md bg-[var(--color-surface)] border border-[var(--color-border)] text-[var(--color-text-primary)] text-sm font-medium hover:bg-[var(--color-surface-raised)] transition-colors duration-100"
                  >
                    <RefreshCw className="w-4 h-4" aria-hidden="true" />
                    Retry
                  </button>
                </div>
              </div>
            </div>
          )}

          {state.status === "ready" && checks && (
            <ul className="divide-y divide-[var(--color-border-muted)]" role="list">
              {checks.map((check) => {
                const Icon = statusIcon[check.status];
                return (
                  <li
                    key={check.name}
                    className="py-3 flex items-start justify-between gap-3"
                  >
                    <div className="flex items-start gap-3 min-w-0">
                      <Icon
                        className={cn(
                          "w-5 h-5 flex-shrink-0 mt-0.5",
                          statusTextClass[check.status],
                        )}
                        aria-hidden="true"
                      />
                      <div className="min-w-0">
                        <div className="text-sm font-medium text-[var(--color-text-primary)]">
                          {check.name}
                        </div>
                        <div className="text-sm text-[var(--color-text-secondary)] break-words">
                          {check.detail}
                        </div>
                      </div>
                    </div>
                    {/* A neutral row is a choice, not a state to flag: no badge. */}
                    {check.status !== "info" && (
                      <span
                        className={cn(
                          "flex-shrink-0 text-[0.6875rem] font-semibold uppercase tracking-wider px-2 py-0.5 rounded-full border",
                          statusTextClass[check.status],
                          statusBorderClass[check.status],
                        )}
                      >
                        {check.status}
                      </span>
                    )}
                  </li>
                );
              })}
            </ul>
          )}

          <div className="mt-4 flex flex-col items-start gap-1">
            <button
              type="button"
              disabled
              aria-disabled="true"
              aria-label="Run doctor (via CLI only)"
              className="inline-flex items-center gap-2 px-3 py-2 rounded-md bg-[var(--color-primary)] text-[var(--color-text-inverse)] text-sm font-semibold opacity-50 cursor-not-allowed"
            >
              <RefreshCw className="w-4 h-4" aria-hidden="true" />
              Run doctor
            </button>
            <p className="text-xs text-[var(--color-text-muted)]">
              Via CLI: <code className="font-mono">ledgerful doctor</code>
            </p>
          </div>
        </div>
      </div>
    </PageLayout>
  );
}
