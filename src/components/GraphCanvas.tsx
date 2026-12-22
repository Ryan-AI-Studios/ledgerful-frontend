"use client";

import React, { useState, useRef, useEffect, useCallback, useMemo } from "react";
import type { GraphNode } from "@/lib/types";
import { GraphNodeShape } from "./GraphNodeShape";
import {
  type GraphLayout,
  type PositionedGraphNode,
  readingOrderNodes,
  graphLabelRoom,
  graphLabelSize,
  graphLabelColumns,
  shortenGraphLabel,
  LABEL_HALO_WIDTH,
} from "@/lib/graph-layout";
import {
  type SideRoom,
  type ViewBox,
  GRAPH_MIN_SCALE,
  GRAPH_MAX_SCALE,
  calculateZoom,
  fitViewBox,
  panByScreenDelta,
  preserveViewCentre,
  keepPointInView,
  revealPointInView,
  growRoom,
  withGap,
  revealPointReadably,
  zoomAroundCentre,
} from "@/lib/graph-utils";

interface GraphCanvasProps {
  layout: GraphLayout;
  onSelectNode: (node: GraphNode | null) => void;
  selectedNodeId?: string;
  searchActive?: boolean;
  searchMatchIds?: readonly string[];
  activeMatchId?: string | null;
  /** Changes when the reader asks for the active match again. */
  revealRequest?: number;
}

const DRAG_THRESHOLD = 4;
const KEY_PAN_STEP = 24;
const SEARCH_REVEAL_MARGIN = 64;
/** Space between the edge and a node that had to be moved into view, in CSS pixels. */
const REVEAL_GAP = 12;

const FOCUS_RING_RADIUS = 20;
const FOCUS_RING_WIDTH = 2.5;

/** The drawn size of a focused node around its centre in CSS pixels: ring and label, nothing more. */
function focusedNodeRoom(node: PositionedGraphNode, scale: number, labelRoom: number): SideRoom {
  const ring = FOCUS_RING_RADIUS + FOCUS_RING_WIDTH / 2;
  const size = graphLabelSize(scale, labelRoom);
  const labelHalfWidth = (graphLabelColumns(shortenGraphLabel(node.label, size.maxChars)) * size.charWidth) / 2;
  const side = Math.max(ring, labelHalfWidth + LABEL_HALO_WIDTH / 2) * scale;
  return {
    left: side,
    right: side,
    top: ring * scale,
    // The label's baseline, plus the part of its letters and outline below that.
    bottom: Math.max(ring, size.y + size.fontSize * 0.25 + LABEL_HALO_WIDTH / 2) * scale,
  };
}

/** Room for a search match: the drawn node, and the search margin on each side where it fits. */
function searchMatchRoom(
  node: PositionedGraphNode,
  scale: number,
  labelRoom: number,
  width: number,
  height: number,
): SideRoom {
  const room = focusedNodeRoom(node, scale, labelRoom);
  const wanted = (side: number) => Math.max(SEARCH_REVEAL_MARGIN, side + REVEAL_GAP);
  return growRoom(
    room,
    { left: wanted(room.left), right: wanted(room.right), top: wanted(room.top), bottom: wanted(room.bottom) },
    width,
    height,
  );
}

/** A finger scrolls the page while the whole graph is in view, and moves the graph once the reader has zoomed in. */
function isZoomedIn(bounds: GraphLayout["bounds"], scale: number, width: number, height: number): boolean {
  return scale > fitViewBox(bounds, width, height).scale * 1.01;
}

export function GraphCanvas({
  layout,
  onSelectNode,
  selectedNodeId,
  searchActive = false,
  searchMatchIds = [],
  activeMatchId = null,
  revealRequest = 0,
}: GraphCanvasProps) {
  const labelRoom = useMemo(() => graphLabelRoom(layout.nodes), [layout.nodes]);
  const [viewBox, setViewBox] = useState<ViewBox>({ x: 0, y: 0, scale: 1 });
  const [dimensions, setDimensions] = useState({ width: 0, height: 0 });
  const [focusedNodeId, setFocusedNodeId] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const viewBoxRef = useRef(viewBox);
  const dimensionsRef = useRef(dimensions);
  const hasUserAdjustedRef = useRef(false);
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    lastX: number;
    lastY: number;
    moved: boolean;
  } | null>(null);
  const suppressClickRef = useRef(false);
  const mousePressRef = useRef(false);
  const preSearchRef = useRef<{ view: ViewBox; adjusted: boolean; width: number; height: number } | null>(null);
  const focusedNodeIdRef = useRef<string | null>(null);
  const wasSearchActiveRef = useRef(false);
  const activeMatchIdRef = useRef<string | null>(null);

  useEffect(() => {
    viewBoxRef.current = viewBox;
  }, [viewBox]);

  useEffect(() => {
    activeMatchIdRef.current = searchActive ? activeMatchId : null;
  }, [searchActive, activeMatchId]);

  const orderedNodes = useMemo(() => readingOrderNodes(layout.nodes), [layout.nodes]);
  const nodeById = useMemo(() => new Map(layout.nodes.map((node) => [node.id, node])), [layout.nodes]);
  const isEmpty = layout.nodes.length === 0;
  const matchSet = useMemo(() => new Set(searchMatchIds), [searchMatchIds]);

  // Reset to a fitted view when a different graph arrives.
  useEffect(() => {
    hasUserAdjustedRef.current = false;
    // A view saved for the previous graph means nothing for this one.
    if (preSearchRef.current) preSearchRef.current.adjusted = false;
    const current = dimensionsRef.current;
    if (current.width > 0 && current.height > 0) {
      setViewBox(fitViewBox(layout.bounds, current.width, current.height, GRAPH_MIN_SCALE, GRAPH_MAX_SCALE));
    }
  }, [layout]);

  const revealNode = useCallback((node: PositionedGraphNode) => {
    const current = dimensionsRef.current;
    if (current.width <= 0 || current.height <= 0) return;
    setViewBox((prev) => {
      const reveal = (room: SideRoom) => revealPointInView(prev, current.width, current.height, node, room);
      const room = focusedNodeRoom(node, prev.scale, labelRoom);
      // Moving a node that is already whole would push others out of a fitted graph.
      if (reveal(room) === prev) return prev;
      return reveal(withGap(room, REVEAL_GAP, current.width, current.height));
    });
  }, [labelRoom]);

  // Measure the drawing area with ResizeObserver. Before the reader pans or zooms,
  // a resize refits the graph; afterwards it keeps the same view and centre.
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const applySize = (rawWidth: number, rawHeight: number) => {
      // A hidden drawing area has no size yet, so there is nothing to fit.
      if (rawWidth <= 0 || rawHeight <= 0) return;
      const width = Math.max(1, Math.round(rawWidth));
      const height = Math.max(1, Math.round(rawHeight));
      const previous = dimensionsRef.current;
      if (previous.width === width && previous.height === height) return;
      // Opening the details panel narrows the drawing area. Keep the focused node in it,
      // or the current search match while the reader is still in the search box.
      // This move is not the reader's own, so a view that was fitted goes on being fitted.
      const inSearchBox = document.activeElement?.getAttribute("type") === "search";
      const focusedId = focusedNodeIdRef.current;
      const matchId = inSearchBox ? activeMatchIdRef.current : null;
      // A focused node that a new graph no longer holds does not stand in for the match.
      const focused = (focusedId === null ? undefined : nodeById.get(focusedId))
        ?? (matchId === null ? undefined : nodeById.get(matchId));
      const keepFocused = (before: ViewBox, after: ViewBox) =>
        focused && previous.width > 0 && previous.height > 0
          ? keepPointInView(before, previous.width, previous.height, after, width, height, focused,
              focusedNodeRoom(focused, after.scale, labelRoom))
          : after;
      dimensionsRef.current = { width, height };
      setDimensions({ width, height });
      if (!hasUserAdjustedRef.current && !wasSearchActiveRef.current) {
        const fitted = fitViewBox(layout.bounds, width, height, GRAPH_MIN_SCALE, GRAPH_MAX_SCALE);
        // When the whole graph is in view, the focused node is too.
        const showsAll =
          layout.bounds.width * fitted.scale <= width + 1 && layout.bounds.height * fitted.scale <= height + 1;
        setViewBox((prev) => (showsAll ? fitted : keepFocused(prev, fitted)));
      } else if (previous.width > 0 && previous.height > 0) {
        setViewBox((prev) =>
          keepFocused(prev, preserveViewCentre(prev, previous.width, previous.height, width, height)),
        );
      }
    };

    applySize(container.clientWidth, container.clientHeight);
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        applySize(entry.contentRect.width, entry.contentRect.height);
      }
    });
    observer.observe(container);
    return () => observer.disconnect();
  }, [layout.bounds, nodeById, labelRoom]);

  // Non-passive wheel handler so zooming the graph can stop the page scrolling.
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const handleWheel = (event: WheelEvent) => {
      event.preventDefault();
      if (event.deltaY === 0) return;
      hasUserAdjustedRef.current = true;
      const rect = container.getBoundingClientRect();
      const pointX = event.clientX - rect.left;
      const pointY = event.clientY - rect.top;
      const direction = event.deltaY > 0 ? 1 / 1.1 : 1.1;
      setViewBox((prev) =>
        calculateZoom(prev, direction, pointX, pointY, GRAPH_MIN_SCALE, GRAPH_MAX_SCALE),
      );
    };
    container.addEventListener("wheel", handleWheel, { passive: false });
    return () => container.removeEventListener("wheel", handleWheel);
    // The drawing area does not exist while the graph is empty.
  }, [isEmpty]);

  // Drag to pan. Only movement past a small threshold suppresses the follow-up click.
  useEffect(() => {
    const handlePointerMove = (event: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag || event.pointerId !== drag.pointerId) return;
      if (!drag.moved) {
        if (Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < DRAG_THRESHOLD) {
          return;
        }
        drag.moved = true;
      }
      const dx = event.clientX - drag.lastX;
      const dy = event.clientY - drag.lastY;
      drag.lastX = event.clientX;
      drag.lastY = event.clientY;
      if (dx === 0 && dy === 0) return;
      hasUserAdjustedRef.current = true;
      setViewBox((prev) => panByScreenDelta(prev, dx, dy));
    };
    const handlePointerEnd = (event: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag || event.pointerId !== drag.pointerId) return;
      dragRef.current = null;
      if (drag.moved) {
        suppressClickRef.current = true;
        window.setTimeout(() => {
          suppressClickRef.current = false;
        }, 0);
      }
    };
    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", handlePointerEnd);
    window.addEventListener("pointercancel", handlePointerEnd);
    return () => {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerEnd);
      window.removeEventListener("pointercancel", handlePointerEnd);
    };
  }, []);

  // Remember the reader's view before a search starts and restore it when the box is cleared.
  useEffect(() => {
    const wasActive = wasSearchActiveRef.current;
    if (searchActive && !wasActive) {
      preSearchRef.current = {
        view: viewBoxRef.current,
        adjusted: hasUserAdjustedRef.current,
        ...dimensionsRef.current,
      };
    }
    if (!searchActive && wasActive) {
      const saved = preSearchRef.current;
      if (saved) {
        hasUserAdjustedRef.current = saved.adjusted;
        const current = dimensionsRef.current;
        // An untouched view is always the fitted one, whatever its size was when saved.
        setViewBox(
          saved.adjusted
            ? preserveViewCentre(saved.view, saved.width, saved.height, current.width, current.height)
            : fitViewBox(layout.bounds, current.width, current.height, GRAPH_MIN_SCALE, GRAPH_MAX_SCALE),
        );
      }
      preSearchRef.current = null;
    }
    wasSearchActiveRef.current = searchActive;
  }, [searchActive, layout.bounds]);

  // Bring the active search match into view without moving keyboard focus out of the box.
  useEffect(() => {
    if (!searchActive || !activeMatchId) return;
    const node = nodeById.get(activeMatchId);
    if (!node) return;
    const current = dimensionsRef.current;
    if (current.width <= 0 || current.height <= 0) return;
    setViewBox((prev) =>
      revealPointReadably(
        prev,
        current.width,
        current.height,
        { x: node.x, y: node.y },
        searchMatchRoom(node, prev.scale, labelRoom, current.width, current.height),
      ),
    );
    // revealRequest runs this again on every Enter, also when the match is the same.
  }, [searchActive, activeMatchId, revealRequest, nodeById, labelRoom]);

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !event.isPrimary) return;
    suppressClickRef.current = false;
    const { width, height } = dimensionsRef.current;
    if (event.pointerType === "touch" && !isZoomedIn(layout.bounds, viewBox.scale, width, height)) return;
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      lastX: event.clientX,
      lastY: event.clientY,
      moved: false,
    };
  };

  const handleCanvasKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    // Pan and zoom keys belong to the canvas itself, not to a focused node or control.
    if (event.target !== event.currentTarget) return;
    const current = dimensionsRef.current;
    switch (event.key) {
      case "ArrowUp":
        event.preventDefault();
        hasUserAdjustedRef.current = true;
        setViewBox((prev) => panByScreenDelta(prev, 0, KEY_PAN_STEP));
        break;
      case "ArrowDown":
        event.preventDefault();
        hasUserAdjustedRef.current = true;
        setViewBox((prev) => panByScreenDelta(prev, 0, -KEY_PAN_STEP));
        break;
      case "ArrowLeft":
        event.preventDefault();
        hasUserAdjustedRef.current = true;
        setViewBox((prev) => panByScreenDelta(prev, KEY_PAN_STEP, 0));
        break;
      case "ArrowRight":
        event.preventDefault();
        hasUserAdjustedRef.current = true;
        setViewBox((prev) => panByScreenDelta(prev, -KEY_PAN_STEP, 0));
        break;
      case "+":
      case "=":
        event.preventDefault();
        hasUserAdjustedRef.current = true;
        setViewBox((prev) =>
          zoomAroundCentre(prev, 1.1, current.width, current.height, GRAPH_MIN_SCALE, GRAPH_MAX_SCALE),
        );
        break;
      case "-":
      case "_":
        event.preventDefault();
        hasUserAdjustedRef.current = true;
        setViewBox((prev) =>
          zoomAroundCentre(prev, 1 / 1.1, current.width, current.height, GRAPH_MIN_SCALE, GRAPH_MAX_SCALE),
        );
        break;
    }
  };

  const zoomBy = useCallback((factor: number) => {
    hasUserAdjustedRef.current = true;
    const current = dimensionsRef.current;
    setViewBox((prev) =>
      zoomAroundCentre(prev, factor, current.width, current.height, GRAPH_MIN_SCALE, GRAPH_MAX_SCALE),
    );
  }, []);

  const resetView = useCallback(() => {
    hasUserAdjustedRef.current = false;
    const current = dimensionsRef.current;
    setViewBox(fitViewBox(layout.bounds, current.width, current.height, GRAPH_MIN_SCALE, GRAPH_MAX_SCALE));
  }, [layout.bounds]);

  const handleNodeClick = (
    event: React.MouseEvent<SVGGElement>,
    node: PositionedGraphNode,
    isSelected: boolean,
  ) => {
    event.stopPropagation();
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      return;
    }
    revealNode(node);
    onSelectNode(isSelected ? null : node);
  };

  const handleNodeKeyDown = (
    event: React.KeyboardEvent<SVGGElement>,
    node: PositionedGraphNode,
    isSelected: boolean,
  ) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      event.stopPropagation();
      onSelectNode(isSelected ? null : node);
    }
  };

  const getRiskColor = (risk?: string) => {
    switch (risk) {
      case "HIGH":
        return "var(--color-risk-high, #ef4444)";
      case "MEDIUM":
        return "var(--color-risk-medium, #f59e0b)";
      case "LOW":
        return "var(--color-risk-low, #10b981)";
      default:
        return "var(--color-text-muted, #9ca3af)";
    }
  };

  if (isEmpty) {
    return (
      <div
        role="group"
        aria-label="Knowledge graph"
        className="w-full h-full min-h-[240px] flex items-center justify-center p-6 text-center text-sm text-[var(--color-text-secondary)]"
      >
        <p>No files or changes to show yet.</p>
      </div>
    );
  }

  const viewWidth = dimensions.width > 0 ? dimensions.width / viewBox.scale : 1;
  const viewHeight = dimensions.height > 0 ? dimensions.height / viewBox.scale : 1;
  const labelSize = graphLabelSize(viewBox.scale, labelRoom);
  // Until the drawing area is measured there is no scale to draw at.
  const isMeasured = dimensions.width > 0 && dimensions.height > 0;
  const canPanByTouch = isZoomedIn(layout.bounds, viewBox.scale, dimensions.width, dimensions.height);

  return (
    <div className="w-full h-full min-h-0 flex flex-col">
      <div
        ref={containerRef}
        role="group"
        aria-label="Knowledge graph"
        tabIndex={0}
        className="relative flex-1 min-h-0 w-full bg-[var(--color-surface-alt)] overflow-hidden cursor-grab active:cursor-grabbing focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--color-primary)]"
        onPointerDown={handlePointerDown}
        style={{ touchAction: canPanByTouch ? "none" : "auto" }}
        onKeyDown={handleCanvasKeyDown}
      >
        <svg
          className="absolute inset-0 w-full h-full block"
          viewBox={`${viewBox.x} ${viewBox.y} ${viewWidth} ${viewHeight}`}
          style={{ visibility: isMeasured ? "visible" : "hidden" }}
        >
          <defs>
            <marker
              id="graph-arrowhead"
              markerWidth="10"
              markerHeight="7"
              refX="20"
              refY="3.5"
              orient="auto"
            >
              <polygon points="0 0, 10 3.5, 0 7" fill="var(--color-text-muted)" />
            </marker>
          </defs>

          {/* Links from the pure layout result: straight or curved paths that avoid other nodes. */}
          {layout.edges.map((edge) => (
            <path
              key={edge.id}
              data-edge-id={edge.id}
              d={edge.path}
              fill="none"
              stroke={edge.type === "ai-edited" ? "var(--color-accent)" : "var(--color-text-muted)"}
              strokeWidth={1.5}
              strokeDasharray={edge.type === "depends" ? undefined : "4 2"}
              strokeLinejoin="round"
              markerEnd="url(#graph-arrowhead)"
              opacity={0.75}
              aria-hidden="true"
              focusable="false"
            />
          ))}

          {/* Nodes in visual reading order for Tab navigation. */}
          {orderedNodes.map((node) => {
            const isSelected = selectedNodeId === node.id;
            const isMatch = matchSet.has(node.id);
            const isActiveMatch = activeMatchId === node.id;
            const isFocused = focusedNodeId === node.id;
            const strokeColor = isSelected ? "var(--color-primary)" : getRiskColor(node.riskLevel);
            const visibleLabel = shortenGraphLabel(node.label, labelSize.maxChars);

            return (
              <g
                key={node.id}
                data-node-id={node.id}
                data-matched={isMatch ? "true" : "false"}
                data-active-match={isActiveMatch ? "true" : "false"}
                transform={`translate(${node.x}, ${node.y})`}
                className="cursor-pointer outline-none focus:outline-none"
                role="button"
                tabIndex={0}
                aria-label={node.label}
                aria-pressed={isSelected}
                aria-current={isActiveMatch ? "true" : undefined}
                onMouseDown={() => {
                  // The focus that this press causes comes before the timer.
                  mousePressRef.current = true;
                  window.setTimeout(() => {
                    mousePressRef.current = false;
                  }, 0);
                }}
                onFocus={() => {
                  focusedNodeIdRef.current = node.id;
                  setFocusedNodeId(node.id);
                  // Moving the node now would take it from under the pointer before the
                  // click; the click itself reveals it.
                  if (!mousePressRef.current) revealNode(node);
                }}
                onBlur={() => {
                  if (focusedNodeIdRef.current === node.id) focusedNodeIdRef.current = null;
                  setFocusedNodeId((current) => (current === node.id ? null : current));
                }}
                onClick={(event) => handleNodeClick(event, node, isSelected)}
                onKeyDown={(event) => handleNodeKeyDown(event, node, isSelected)}
              >
                <title>{node.label}</title>
                {isFocused && (
                  <circle
                    data-focus-ring="true"
                    r={FOCUS_RING_RADIUS}
                    fill="none"
                    stroke="var(--color-primary)"
                    strokeWidth={FOCUS_RING_WIDTH}
                    className="pointer-events-none"
                  />
                )}
                {isMatch && (
                  <circle
                    data-match-ring={isActiveMatch ? "active" : "match"}
                    r="18"
                    fill="none"
                    stroke="var(--color-warning)"
                    strokeWidth={isActiveMatch ? 3 : 1.5}
                    strokeDasharray={isActiveMatch ? undefined : "3 2"}
                    className="pointer-events-none"
                  />
                )}
                <GraphNodeShape type={node.type} stroke={strokeColor} strokeWidth={isSelected ? 3 : 2} />
                <text
                  y={labelSize.y}
                  fontSize={labelSize.fontSize}
                  textAnchor="middle"
                  data-node-label={node.id}
                  // Exact letter widths at every zoom. Rounded ones make labels wider than their room.
                  textRendering="geometricPrecision"
                  stroke="var(--color-surface-alt)"
                  strokeWidth={LABEL_HALO_WIDTH}
                  strokeLinejoin="round"
                  style={{ paintOrder: "stroke" }}
                  className="fill-gray-400 pointer-events-none select-none font-mono"
                >
                  {visibleLabel}
                </text>
              </g>
            );
          })}
        </svg>
      </div>

      <div
        data-testid="graph-controls"
        className="flex items-center justify-end gap-2 border-t border-[var(--color-border)] bg-[var(--color-surface-alt)] px-2 py-1.5"
      >
        <button
          type="button"
          onClick={() => zoomBy(1.2)}
          aria-label="Zoom in"
          className="w-9 h-9 flex items-center justify-center bg-[var(--color-surface)] border border-[var(--color-border)] rounded text-[var(--color-text-primary)] hover:bg-[var(--color-surface-raised)]"
        >
          +
        </button>
        <button
          type="button"
          onClick={() => zoomBy(1 / 1.2)}
          aria-label="Zoom out"
          className="w-9 h-9 flex items-center justify-center bg-[var(--color-surface)] border border-[var(--color-border)] rounded text-[var(--color-text-primary)] hover:bg-[var(--color-surface-raised)]"
        >
          -
        </button>
        <button
          type="button"
          onClick={resetView}
          aria-label="Reset view"
          className="px-3 h-9 flex items-center justify-center bg-[var(--color-surface)] border border-[var(--color-border)] rounded hover:bg-[var(--color-surface-raised)] text-sm text-[var(--color-text-primary)]"
        >
          Reset
        </button>
      </div>
    </div>
  );
}
