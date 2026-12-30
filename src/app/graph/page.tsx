"use client";

import { useEffect, useState, useCallback, useMemo, useRef } from "react";
import { PageLayout } from "@/components/PageLayout";
import { GraphData, GraphNode, fetchGraph } from "@/lib/graph-data";
import { DataSource } from "@/lib/fallback";
import { GraphCanvas } from "@/components/GraphCanvas";
import { GraphDetailPanel } from "@/components/GraphDetailPanel";
import { GraphLegend } from "@/components/GraphLegend";
import { DataSourceBadge } from "@/components/DataSourceBadge";
import { GRAPH_NODE_LIMIT } from "@/lib/api/graph";
import { graphNodeLinks, partialGraphText, undrawnLinksText } from "@/lib/graph-links";
import { layoutGraph, readingOrderNodes } from "@/lib/graph-layout";
import { searchGraphNodes, searchMessage, stepSearchIndex } from "@/lib/graph-search";
import { Search, Info, AlertCircle, AlertTriangle, RefreshCw } from "lucide-react";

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
  const [revealRequest, setRevealRequest] = useState(0);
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

  const partialText = state.status === "ready"
    ? partialGraphText(state.data.nodes.length, state.data.truncated, GRAPH_NODE_LIMIT)
    : null;
  const undrawnText = undrawnLinksText(layout?.undrawnEdges.length ?? 0);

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
  // Without a graph there is nothing to search, so "no match" would be untrue.
  const searchStatus = layout ? searchMessage(searchQuery, safeMatchIndex, matches.length) : "";
  const matchIds = useMemo(() => matches.map((node) => node.id), [matches]);

  const closeDetails = useCallback(() => {
    if (selectedNode) focusGraphNode(selectedNode.id);
    setSelectedNode(null);
  }, [selectedNode]);

  const followLink = useCallback(
    (nodeId: string) => {
      const next = layout?.nodes.find((node) => node.id === nodeId);
      if (!next) return;
      setSelectedNode(next);
      focusGraphNode(nodeId);
    },
    [layout],
  );

  useEffect(() => {
    if (!selectedNode) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      // The search box marks an Escape that it used to empty itself.
      if (event.key === "Escape" && !event.defaultPrevented) {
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
    // Not every browser empties a search box on Escape, so do it here.
    if (event.key === "Escape" && event.currentTarget.value !== "") {
      event.preventDefault();
      setSearchQuery("");
      setActiveMatchIndex(0);
      return;
    }
    if (event.key === "ArrowDown" && activeMatch) {
      event.preventDefault();
      focusGraphNode(activeMatch.id);
      return;
    }
    if (event.key !== "Enter") return;
    event.preventDefault();
    if (matches.length === 0) return;
    // With one match the index stays the same, and the reader still wants to see it.
    setRevealRequest((current) => current + 1);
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
              {partialText && ` · ${partialText}`}
            </span>
            {undrawnText && <span className="text-sm text-[var(--color-text-secondary)]">{undrawnText}</span>}
          </>
        )}
      </div>

      <div className="flex flex-col gap-4">
        {state.status === "ready" && state.data.notice && (
          <p
            role="note"
            className="flex items-start gap-2 rounded-md border border-[var(--color-warning-muted)] bg-[var(--color-surface-alt)] p-3 text-sm text-[var(--color-text-primary)]"
          >
            <AlertTriangle className="w-4 h-4 mt-0.5 flex-shrink-0 text-[var(--color-warning)]" aria-hidden="true" />
            <span className="min-w-0 break-words">{state.data.notice}</span>
          </p>
        )}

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
                revealRequest={revealRequest}
              />
            ) : null}
          </div>
          {state.status === "ready" && selectedNode && (
            <GraphDetailPanel
              node={selectedNode}
              links={graphNodeLinks(state.data, selectedNode.id)}
              onFollow={followLink}
              onClose={closeDetails}
            />
          )}
        </div>

        {state.status === "ready" && <GraphLegend data={state.data} />}

        <div className="text-xs text-[var(--color-text-muted)]">
          Use the mouse wheel or + and - keys to zoom, drag to pan, or press Tab to move between nodes. Arrow keys pan when the canvas has focus. Select a node to see details. On a touch screen, zoom in first, then drag to pan. When searching, press Enter for the next match, the down arrow to go to it, and Escape to return.
        </div>
      </div>
    </PageLayout>
  );
}
