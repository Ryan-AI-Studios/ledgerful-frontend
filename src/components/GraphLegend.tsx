import type { GraphData, GraphEdge, GraphNode } from "@/lib/types";
import { GraphNodeShape } from "./GraphNodeShape";

const NODE_ENTRIES: Array<{ type: GraphNode["type"]; text: string }> = [
  { type: "file", text: "File: circle" },
  { type: "symbol", text: "Code symbol: hexagon" },
  { type: "change", text: "Change: rounded square" },
  { type: "ai", text: "AI attribution: diamond" },
  { type: "other", text: "Other item: triangle" },
];

const LINK_ENTRIES: Array<{ type: GraphEdge["type"]; text: string }> = [
  { type: "depends", text: "Solid line: code link, such as a call" },
  { type: "changed", text: "Dashed line: affected by a change" },
  { type: "ai-edited", text: "Colored dashed line: edited by AI" },
];

// The border colours are the ones GraphCanvas draws.
// One entry per colour. Gray covers two cases, and only those on screen are named.
const RISK_ENTRIES: Array<{ color: string; name: string; levels: Array<[GraphNode["riskLevel"], string]> }> = [
  { color: "var(--color-risk-high)", name: "Red", levels: [["HIGH", "high risk"]] },
  { color: "var(--color-risk-medium)", name: "Amber", levels: [["MEDIUM", "medium risk"]] },
  { color: "var(--color-risk-low)", name: "Green", levels: [["LOW", "low risk"]] },
  { color: "var(--color-text-muted)", name: "Gray", levels: [["TRIVIAL", "trivial"], [undefined, "not rated"]] },
];

/** Explains only what the current graph really shows. */
export function GraphLegend({ data }: { data: GraphData }) {
  const nodeTypes = new Set(data.nodes.map((node) => node.type));
  const linkTypes = new Set(data.edges.map((edge) => edge.type));
  const riskLevels = new Set(data.nodes.map((node) => node.riskLevel));
  if (nodeTypes.size === 0) return null;

  return (
    <div
      role="group"
      aria-label="Graph legend"
      className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm text-[var(--color-text-muted)]"
    >
      {NODE_ENTRIES.filter((entry) => nodeTypes.has(entry.type)).map((entry) => (
        <div key={entry.type} className="flex items-center gap-1.5">
          <svg width="16" height="16" viewBox="-16 -16 32 32" aria-hidden="true">
            <GraphNodeShape type={entry.type} stroke="var(--color-text-muted, #9ca3af)" strokeWidth={3} />
          </svg>
          <span>{entry.text}</span>
        </div>
      ))}
      {LINK_ENTRIES.filter((entry) => linkTypes.has(entry.type)).map((entry) => (
        <div key={entry.type} className="flex items-center gap-1.5">
          <svg width="28" height="10" viewBox="0 0 28 10" aria-hidden="true">
            <line
              x1="0"
              y1="5"
              x2="28"
              y2="5"
              stroke={entry.type === "ai-edited" ? "var(--color-accent)" : "var(--color-text-muted)"}
              strokeWidth="1.5"
              strokeDasharray={entry.type === "depends" ? undefined : "4 2"}
            />
          </svg>
          <span>{entry.text}</span>
        </div>
      ))}
      {RISK_ENTRIES.map((entry) => {
        const shown = entry.levels.filter(([level]) => riskLevels.has(level)).map(([, text]) => text);
        if (shown.length === 0) return null;
        return (
          <div key={entry.name} className="flex items-center gap-1.5">
            <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
              <circle cx="7" cy="7" r="5.5" fill="none" stroke={entry.color} strokeWidth="2" />
            </svg>
            <span>{`${entry.name} border: ${shown.join(" or ")}`}</span>
          </div>
        );
      })}
    </div>
  );
}
