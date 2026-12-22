"use client";

import { useEffect, useState, useCallback, useMemo, useRef } from "react";
import { PageLayout } from "@/components/PageLayout";
import { GraphData, GraphNode, fetchGraph } from "@/lib/graph-data";
import { DataSource } from "@/lib/fallback";
import { GraphCanvas } from "@/components/GraphCanvas";
import { GraphDetailPanel } from "@/components/GraphDetailPanel";
import { DataSourceBadge } from "@/components/DataSourceBadge";
import { layoutGraph, readingOrderNodes } from "@/lib/graph-layout";
import { searchGraphNodes, searchMessage, stepSearchIndex } from "@/lib/graph-search";
import { Search, Info, AlertCircle, RefreshCw } from "lucide-react";

type GraphState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; data: GraphData; source: DataSource };

function focusGraphNode(nodeId: string) {
  const nodes = Array.from(document.querySelectorAll<SVGGElement>("[data-node-id]"));
  const target = nodes.find((element) => element.getAttribute("data-node-id") === nodeId);
  target?.focus();
}

export default function GraphPage() {
  const [state, setState] = useState<GraphState>({ status: "loading" });
  const [selectedNode, setSelectedNode] = useState<GraphNode | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [activeMatchIndex, setActiveMatchIndex] = useState(0);
  const searchRef = useRef<HTMLInputElement>(null);

  const load = useCallback(() => {
    setTimeout(() => setState({ status: "loading" }), 0);
    fetchGraph()
      .then((result) => {
        setState({ status: "ready", data: result.data, source: result.source });
      })
      .catch(() => {
        setState({
          status: "error",
          message: "Could not load knowledge graph. The Ledgerful daemon may not be running.",
        });
      });
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const layout = useMemo(
    () => (state.status === "ready" ? layoutGraph(state.data) : null),
    [state],
  );

  const orderedNodes = useMemo(
    () => (layout ? readingOrderNodes(layout.nodes) : []),
    [layout],
  );

  const matches = useMemo(
    () => searchGraphNodes(orderedNodes, searchQuery),
    [orderedNodes, searchQuery],
  );

  const safeMatchIndex = matches.length > 0 ? ((activeMatchIndex % matches.length) + matches.length) % matches.length : 0;
  const activeMatch = matches.length > 0 ? matches[safeMatchIndex] : null;
  const searchActive = searchQuery.trim().length > 0;
  const searchStatus = searchMessage(searchQuery, safeMatchIndex, matches.length);
  const matchIds = useMemo(() => matches.map((node) => node.id), [matches]);

  const closeDetails = useCallback(() => {
    if (selectedNode) focusGraphNode(selectedNode.id);
    setSelectedNode(null);
  }, [selectedNode]);

  useEffect(() => {
    if (!selectedNode) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        closeDetails();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [selectedNode, closeDetails]);

  // Escape on a node returns to the search box while a search is open.
  useEffect(() => {
    if (!searchActive || selectedNode) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (!document.activeElement?.closest("[data-node-id]")) return;
      event.preventDefault();
      searchRef.current?.focus();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [searchActive, selectedNode]);

  const handleSearchChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    setSearchQuery(event.target.value);
    setActiveMatchIndex(0);
  };

  const handleSearchKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown" && activeMatch) {
      event.preventDefault();
      focusGraphNode(activeMatch.id);
      return;
    }
    if (event.key !== "Enter") return;
    event.preventDefault();
    if (matches.length === 0) return;
    setActiveMatchIndex((current) => stepSearchIndex(current % matches.length, matches.length, event.shiftKey ? -1 : 1));
  };

  return (
    <PageLayout title="Knowledge Graph">
      <div className="flex flex-wrap items-center gap-3 mb-4">
        {state.status !== "ready" && (
          <span className="text-sm text-[var(--color-text-muted)]">
            {state.status === "loading" ? "Data source: loading" : "Data source: not available"}
          </span>
        )}
        {state.status === "ready" && (
          <>
            <DataSourceBadge source={state.source} />
            <span className="text-sm text-[var(--color-text-muted)]">
              {state.data.nodes.length} nodes · {state.data.edges.length} edges
            </span>
          </>
        )}
      </div>

      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative w-full sm:w-64">
            <Search
              className="absolute left-2 top-1/2 -translate-y-1/2 w-4 h-4 text-[var(--color-text-muted)]"
              aria-hidden="true"
            />
            <input
              ref={searchRef}
              type="search"
              value={searchQuery}
              onChange={handleSearchChange}
              onKeyDown={handleSearchKeyDown}
              aria-label="Search files and changes"
              aria-describedby="graph-search-status"
              placeholder="Search files and changes..."
              className="w-full h-9 pl-8 pr-3 rounded-md bg-[var(--color-surface)] border border-[var(--color-border-muted)] text-sm text-[var(--color-text-primary)] placeholder:text-[var(--color-text-muted)] focus:border-[var(--color-primary)] focus:outline-none"
            />
          </div>
          <div className="flex items-center gap-1 px-2 py-1 rounded bg-[var(--color-surface-alt)] border border-[var(--color-border)] text-[var(--color-text-secondary)] text-xs">
            <Info size={14} aria-hidden="true" />
            <span>Interactive View Beta</span>
          </div>
          <div
            id="graph-search-status"
            role="status"
            aria-live="polite"
            aria-atomic="true"
            data-testid="graph-search-status"
            className="text-xs text-[var(--color-text-secondary)] min-h-[1.25rem] break-words"
          >
            {searchStatus}
          </div>
        </div>

        <div className="flex flex-col lg:flex-row lg:items-start gap-4">
          <div className="relative w-full shrink-0 lg:w-auto lg:min-w-0 lg:flex-1 h-[320px] sm:h-[420px] lg:h-[calc(100vh-360px)] lg:min-h-[360px] bg-[var(--color-surface-alt)] border border-[var(--color-border)] rounded-lg overflow-hidden">
            {state.status === "loading" ? (
              <div className="w-full h-full flex items-center justify-center bg-black/20 animate-pulse motion-reduce:animate-none">
                <div className="text-gray-500">Loading knowledge graph...</div>
              </div>
            ) : state.status === "error" ? (
              <div className="w-full h-full flex items-center justify-center p-4">
                <div className="bg-[var(--color-surface-alt)] border border-[var(--color-danger-muted)] rounded-lg p-6 max-w-md">
                  <div className="flex items-start gap-3">
                    <AlertCircle className="w-5 h-5 text-[var(--color-danger)] flex-shrink-0 mt-0.5" aria-hidden="true" />
                    <div>
                      <h2 className="text-[1rem] font-semibold text-[var(--color-danger)]">Failed to load</h2>
                      <p className="mt-1 text-[var(--color-text-secondary)]">{state.message}</p>
                      <button
                        type="button"
                        onClick={() => {
                          setState({ status: "loading" });
                          load();
                        }}
                        className="mt-4 inline-flex items-center gap-2 px-3 py-2 rounded-md bg-[var(--color-surface)] border border-[var(--color-border)] text-[var(--color-text-primary)] text-sm font-medium hover:bg-[var(--color-surface-raised)] transition-colors duration-100 motion-reduce:transition-none"
                      >
                        <RefreshCw className="w-4 h-4" aria-hidden="true" />
                        Retry
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            ) : layout ? (
              <GraphCanvas
                layout={layout}
                onSelectNode={setSelectedNode}
                selectedNodeId={selectedNode?.id}
                searchActive={searchActive}
                searchMatchIds={matchIds}
                activeMatchId={activeMatch?.id ?? null}
              />
            ) : null}
          </div>
          {state.status === "ready" && selectedNode && (
            <GraphDetailPanel node={selectedNode} onClose={closeDetails} />
          )}
        </div>

        <div
          role="group"
          aria-label="Graph legend"
          className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm text-[var(--color-text-muted)]"
        >
          <div className="flex items-center gap-1.5">
            <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
              <circle
                cx="8"
                cy="8"
                r="5"
                fill="var(--color-surface-raised, #374151)"
                stroke="var(--color-text-muted, #9ca3af)"
                strokeWidth="1.5"
              />
            </svg>
            <span>File: circle</span>
          </div>
          <div className="flex items-center gap-1.5">
            <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
              <rect
                x="2.5"
                y="2.5"
                width="11"
                height="11"
                rx="2"
                fill="var(--color-surface-raised, #374151)"
                stroke="var(--color-text-muted, #9ca3af)"
                strokeWidth="1.5"
              />
            </svg>
            <span>Change: rounded square</span>
          </div>
          <div className="flex items-center gap-1.5">
            <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
              <polygon
                points="8,1 15,8 8,15 1,8"
                fill="var(--color-accent)"
                stroke="var(--color-text-muted, #9ca3af)"
                strokeWidth="1.5"
              />
            </svg>
            <span>AI attribution: diamond</span>
          </div>
          <div className="flex items-center gap-1.5">
            <svg width="28" height="10" viewBox="0 0 28 10" aria-hidden="true">
              <line x1="0" y1="5" x2="28" y2="5" stroke="var(--color-text-muted)" strokeWidth="1.5" />
            </svg>
            <span>Solid line: depends on</span>
          </div>
          <div className="flex items-center gap-1.5">
            <svg width="28" height="10" viewBox="0 0 28 10" aria-hidden="true">
              <line
                x1="0"
                y1="5"
                x2="28"
                y2="5"
                stroke="var(--color-text-muted)"
                strokeWidth="1.5"
                strokeDasharray="4 2"
              />
            </svg>
            <span>Dashed line: changed or AI edited</span>
          </div>
          <span>Border color: risk level, named in the node details</span>
        </div>

        <div className="text-xs text-[var(--color-text-muted)]">
          Use the mouse wheel or + and - keys to zoom, drag to pan, or press Tab to move between nodes. Arrow keys pan when the canvas has focus. Select a node to see details. On a touch screen, zoom in first, then drag to pan. When searching, press Enter for the next match, the down arrow to go to it, and Escape to return.
        </div>
      </div>
    </PageLayout>
  );
}
