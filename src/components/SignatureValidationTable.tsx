"use client";

import { SignatureEntry } from "@/lib/types";
import { DataTable, Column } from "./DataTable";
import { CheckCircle2, XCircle, Slash, Search } from "lucide-react";
import { useState } from "react";

interface SignatureValidationTableProps {
  entries: SignatureEntry[];
}

function SignerKey({ entry }: { entry: SignatureEntry }) {
  const muted = "text-xs text-[var(--color-text-muted)]";
  // An older server does not send the field.
  if (entry.signerFingerprint === undefined) return <span className={muted}>Not reported</span>;
  if (entry.signerFingerprint === null) {
    return <span className={muted}>{entry.signerKnown == null ? "No key" : "Not a readable key"}</span>;
  }
  const trust = entry.signerKnown == null
    ? "Trust not reported"
    : entry.signerKnown ? "In your trusted keys" : "Not in your trusted keys";
  return (
    <div className="flex flex-col gap-0.5">
      <code className="text-xs font-mono text-[var(--color-text-primary)]">{entry.signerFingerprint}</code>
      <span className={muted}>{trust}</span>
    </div>
  );
}

export function SignatureValidationTable({ entries }: SignatureValidationTableProps) {
  const [filter, setFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>("ALL");
  const [entityFilter, setEntityFilter] = useState<string>("ALL");

  const filteredEntries = entries.filter(entry => {
    const q = filter.toLowerCase();
    const matchesSearch = entry.txId.toLowerCase().includes(q) ||
                          entry.entity.toLowerCase().includes(q) ||
                          entry.summary.toLowerCase().includes(q) ||
                          entry.category.toLowerCase().includes(q);
    const matchesStatus = statusFilter === "ALL" || entry.status === statusFilter;
    const matchesEntity = entityFilter === "ALL" || entry.entity === entityFilter;
    return matchesSearch && matchesStatus && matchesEntity;
  });

  const uniqueEntities = Array.from(new Set(entries.map(e => e.entity)));

  const columns: Column<SignatureEntry>[] = [
    {
      key: "txId",
      header: "Transaction ID",
      cell: (row) => (
        <code className="text-xs font-mono bg-[var(--color-surface-raised)] px-1.5 py-0.5 rounded border border-[var(--color-border)] select-all">
          {row.txId}
        </code>
      ),
    },
    {
      key: "category",
      header: "Category",
      cell: (row) => (
        <span className="text-[0.6875rem] font-semibold uppercase tracking-wider text-[var(--color-text-secondary)]">
          {row.category}
        </span>
      ),
    },
    {
      key: "summary",
      header: "Summary",
      cell: (row) => (
        <span className="text-sm text-[var(--color-text-primary)]" title={row.summary}>
          {row.summary}
        </span>
      ),
    },
    {
      key: "entity",
      header: "Entity",
      cell: (row) => <span className="text-sm font-mono">{row.entity}</span>,
    },
    {
      key: "committedAt",
      header: "Committed",
      cell: (row) => (
        <span className="text-sm text-[var(--color-text-secondary)]">
          {new Date(row.committedAt).toLocaleString()}
        </span>
      ),
    },
    {
      key: "status",
      header: "Status",
      cell: (row) => {
        const config = {
          VALID: { icon: CheckCircle2, text: "Valid", class: "text-[var(--color-success)] bg-[var(--color-success-muted)]" },
          INVALID: { icon: XCircle, text: "Invalid", class: "text-[var(--color-danger)] bg-[var(--color-danger-muted)]" },
          SKIPPED: { icon: Slash, text: "Skipped", class: "text-[var(--color-text-muted)] bg-[var(--color-surface-raised)]" },
        };
        const { icon: Icon, text, class: className } = config[row.status];
        return (
          <div className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[0.6875rem] font-bold uppercase tracking-wider ${className}`}>
            <Icon className="w-3 h-3" />
            {text}
          </div>
        );
      },
    },
    {
      key: "signerKey",
      header: "Signer key",
      cell: (row) => <SignerKey entry={row} />,
    },
  ];

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h2 className="text-lg font-semibold">Signature Validation</h2>
        <div className="flex items-center gap-2">
          <div className="relative">
            <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-4 h-4 text-[var(--color-text-muted)]" />
            <input
              type="text"
              aria-label="Search transactions, entities, summaries, or categories"
              placeholder="Search TX, Entity, Summary..."
              className="pl-9 pr-3 py-1.5 text-sm bg-[var(--color-surface)] border border-[var(--color-border)] rounded-md focus:outline-none focus:ring-1 focus:ring-[var(--color-primary)] w-full sm:w-64"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            />
          </div>
          <select
            aria-label="Filter by status"
            className="px-3 py-1.5 text-sm bg-[var(--color-surface)] border border-[var(--color-border)] rounded-md focus:outline-none focus:ring-1 focus:ring-[var(--color-primary)]"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
          >
            <option value="ALL">All Statuses</option>
            <option value="VALID">Valid</option>
            <option value="INVALID">Invalid</option>
            <option value="SKIPPED">Skipped</option>
          </select>
          <select
            aria-label="Filter by entity"
            className="px-3 py-1.5 text-sm bg-[var(--color-surface)] border border-[var(--color-border)] rounded-md focus:outline-none focus:ring-1 focus:ring-[var(--color-primary)]"
            value={entityFilter}
            onChange={(e) => setEntityFilter(e.target.value)}
          >
            <option value="ALL">All Entities</option>
            {uniqueEntities.map(entity => (
              <option key={entity} value={entity}>{entity}</option>
            ))}
          </select>
        </div>
      </div>
      
      <DataTable
        columns={columns}
        rows={filteredEntries}
        getRowKey={(row) => row.txId}
        emptyMessage={entries.length === 0 ? "No signature records." : "No signature records found matching your filters."}
      />
    </div>
  );
}
