"use client";

import { FlaskConical } from "lucide-react";
import { useDaemonStatusDetail } from "@/lib/DaemonStatusContext";

/**
 * Marks a repository created by `ledgerful demo` as synthetic.
 *
 * The engine's `GET /api/status` contract carries `is_demo` for exactly this
 * (a `.ledgerful/DEMO_MARKER` is present), and says the dashboard renders a
 * DEMO banner so synthetic repositories self-identify. The SSE status event
 * omits the constant, so `DaemonStatusContext` reads it once from the REST
 * status call.
 *
 * `role="note"` rather than a live region: the disclosure is static for the
 * session and must stay visible if the daemon goes offline, without competing
 * with the offline banner's polite status announcement.
 */
export function DemoBanner() {
  const { isDemo } = useDaemonStatusDetail();

  if (!isDemo) return null;

  return (
    <div
      role="note"
      className="bg-[var(--color-warning-muted)]/10 border-y border-[var(--color-warning-muted)] px-4 py-2"
    >
      <div className="max-w-5xl mx-auto flex items-center gap-2 text-sm">
        <FlaskConical
          className="w-4 h-4 text-[var(--color-warning)] flex-shrink-0"
          aria-hidden="true"
        />
        <span className="text-[var(--color-text-primary)]">
          Demo repository.
        </span>
        <span className="text-[var(--color-text-secondary)]">
          This repository was initialized with synthetic data by{" "}
          <code className="font-mono">ledgerful demo</code>.
        </span>
      </div>
    </div>
  );
}
