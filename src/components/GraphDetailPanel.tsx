"use client";

import React, { useState } from "react";
import { GraphNode } from "@/lib/types";
import { type GraphNodeLink, graphNodeKind } from "@/lib/graph-links";
import { RiskBadge } from "./RiskBadge";
import { X } from "lucide-react";

interface GraphDetailPanelProps {
  node: GraphNode | null;
  links: GraphNodeLink[];
  onFollow: (nodeId: string) => void;
  onClose: () => void;
}

const FIRST_LISTED_LINKS = 20;

export function GraphDetailPanel({ node, links, onFollow, onClose }: GraphDetailPanelProps) {
  const [expandedNodeId, setExpandedNodeId] = useState<string | null>(null);
  if (!node) return null;
  const showAll = expandedNodeId === node.id;
  const listed = showAll ? links : links.slice(0, FIRST_LISTED_LINKS);

  return (
    <div
      role="complementary"
      aria-label="Node Details"
      className="w-full lg:w-80 shrink-0 bg-[var(--color-surface-raised)] border border-[var(--color-border)] rounded-lg shadow-2xl p-4 motion-safe:animate-in motion-safe:slide-in-from-right motion-safe:duration-200 motion-reduce:animate-none"
    >
      <div className="flex items-start justify-between gap-3 mb-4">
        <div className="min-w-0">
          <h3 className="text-sm font-medium text-[var(--color-text-muted)] uppercase tracking-wider mb-1">
            {graphNodeKind(node)}
          </h3>
          <h2 className="text-lg font-bold text-[var(--color-text-primary)] break-all">
            {node.label}
          </h2>
          {node.note && (
            <p className="mt-1 text-sm text-[var(--color-text-secondary)] break-words">{node.note}</p>
          )}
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
          <h4 className="text-xs font-semibold text-[var(--color-text-muted)] uppercase mb-2">Links</h4>
          {links.length === 0 ? (
            <p className="text-sm text-[var(--color-text-secondary)]">No links in this view</p>
          ) : (
            <ul id="graph-node-links" className="space-y-1 text-sm">
              {listed.map((link) => (
                <li key={link.id}>
                  <button
                    type="button"
                    onClick={() => onFollow(link.otherId)}
                    className="min-h-6 text-left break-all text-[var(--color-text-primary)] underline underline-offset-2 hover:text-[var(--color-primary)]"
                  >
                    {link.text}
                  </button>
                </li>
              ))}
            </ul>
          )}
          {links.length > FIRST_LISTED_LINKS && (
            <button
              type="button"
              aria-expanded={showAll}
              aria-controls="graph-node-links"
              onClick={() => setExpandedNodeId(showAll ? null : node.id)}
              className="mt-2 min-h-6 text-sm font-medium text-[var(--color-text-primary)] underline underline-offset-2 hover:text-[var(--color-primary)]"
            >
              {showAll ? "Show fewer links" : `Show all ${links.length} links`}
            </button>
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
              <div className="text-[var(--color-text-secondary)]">{graphNodeKind(node)}</div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
