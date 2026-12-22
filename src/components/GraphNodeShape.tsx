import type { GraphNode } from "@/lib/types";

interface GraphNodeShapeProps {
  type: GraphNode["type"];
  stroke: string;
  strokeWidth: number;
}

/** One shape per kind of node, centred on 0,0. The drawing and the legend share it. */
export function GraphNodeShape({ type, stroke, strokeWidth }: GraphNodeShapeProps) {
  const paint = {
    "data-node-shape": "true",
    fill: type === "ai" ? "var(--color-accent)" : "var(--color-surface-raised, #374151)",
    stroke,
    strokeWidth,
  };
  switch (type) {
    case "change":
      return <rect x="-12" y="-12" width="24" height="24" rx="4" {...paint} />;
    case "ai":
      return <polygon points="0,-14 14,0 0,14 -14,0" {...paint} />;
    case "symbol":
      return <polygon points="-12,0 -6,-10.5 6,-10.5 12,0 6,10.5 -6,10.5" {...paint} />;
    case "other":
      return <polygon points="0,-12 12,9 -12,9" {...paint} />;
    default:
      return <circle r="12" {...paint} />;
  }
}
