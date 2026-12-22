import { apiGet } from "../api";
import { GraphData, GraphNode, GraphEdge, RiskLevel } from "@/lib/types";
import type { ExtractResponse } from "./contract-types";

type GraphWire = ExtractResponse<"/api/knowledge-graph", "get">;

function riskFromScore(score?: number): RiskLevel {
  if (score === undefined) return "LOW";
  if (score >= 7.0) return "HIGH";
  if (score >= 4.0) return "MEDIUM";
  if (score >= 1.0) return "LOW";
  return "TRIVIAL";
}

function normalizeNodeType(category: string): GraphNode["type"] {
  if (category === "file" || category === "change" || category === "ai") return category;
  return "file";
}

function normalizeEdgeType(relation: string): GraphEdge["type"] {
  if (relation === "depends" || relation === "changed" || relation === "ai-edited") return relation;
  return "changed";
}

export async function fetchGraph(): Promise<GraphData> {
  const data = await apiGet<GraphWire>("/knowledge-graph", { limit: "200" });
  if (!data || typeof data !== "object" || !Array.isArray(data.nodes)) {
    throw new Error("Invalid graph response: expected nodes array");
  }

  const nodes: GraphNode[] = data.nodes.map((node) => ({
    id: node.id,
    type: normalizeNodeType(node.category),
    label: node.label,
    riskLevel: riskFromScore(node.risk_score),
  }));

  // The daemon can repeat a provenance_id. Keep every edge and make each React
  // key unique while preserving the daemon's response order.
  const usedIds = new Set<string>();
  const edges: GraphEdge[] = data.edges.map((edge, index) => {
    const baseId = edge.provenance_id ?? `e${index}`;
    let id = baseId;
    let suffix = 1;
    while (usedIds.has(id)) {
      id = `${baseId}#${suffix}`;
      suffix += 1;
    }
    usedIds.add(id);
    return {
      id,
      source: edge.source,
      target: edge.target,
      type: normalizeEdgeType(edge.relation),
    };
  });

  return { nodes, edges };
}
