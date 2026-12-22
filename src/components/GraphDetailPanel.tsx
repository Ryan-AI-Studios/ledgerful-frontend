"use client";

import React from "react";
import { GraphNode } from "@/lib/types";
import { RiskBadge } from "./RiskBadge";
import { X } from "lucide-react";

interface GraphDetailPanelProps {
  node: GraphNode | null;
  onClose: () => void;
}

export function GraphDetailPanel({ node, onClose }: GraphDetailPanelProps) {
  if (!node) return null;

  return (
    <div
      role="complementary"
      aria-label="Node Details"
      className="w-full lg:w-80 shrink-0 bg-[var(--color-surface-raised)] border border-[var(--color-border)] rounded-lg shadow-2xl p-4 motion-safe:animate-in motion-safe:slide-in-from-right motion-safe:duration-200 motion-reduce:animate-none"
    >
      <div className="flex items-start justify-between gap-3 mb-4">
        <div className="min-w-0">
          <h3 className="text-sm font-medium text-[var(--color-text-muted)] uppercase tracking-wider mb-1">
            {node.type}
          </h3>
          <h2 className="text-lg font-bold text-[var(--color-text-primary)] break-all">
            {node.label}
          </h2>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close details"
          className="p-1 hover:bg-[var(--color-surface-alt)] rounded-md transition-colors motion-reduce:transition-none text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)]"
        >
          <X size={18} aria-hidden="true" />
        </button>
      </div>

      <div className="space-y-4">
        <div className="flex items-center justify-between py-2 border-b border-[var(--color-border-muted)]">
          <span className="text-sm text-[var(--color-text-muted)]">Risk Level</span>
          {node.riskLevel ? (
            <RiskBadge risk={node.riskLevel} />
          ) : (
            <span className="text-sm text-[var(--color-text-secondary)]">Not rated</span>
          )}
        </div>

        <div>
          <h4 className="text-xs font-semibold text-[var(--color-text-muted)] uppercase mb-2">Metadata</h4>
          <div className="grid grid-cols-2 gap-2 text-sm">
            <div className="bg-[var(--color-surface-alt)] p-2 rounded min-w-0">
              <div className="text-[var(--color-text-muted)] text-[10px] uppercase">ID</div>
              <div className="text-[var(--color-text-secondary)] font-mono break-all">{node.id}</div>
            </div>
            <div className="bg-[var(--color-surface-alt)] p-2 rounded min-w-0">
              <div className="text-[var(--color-text-muted)] text-[10px] uppercase">Type</div>
              <div className="text-[var(--color-text-secondary)] capitalize">{node.type}</div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
