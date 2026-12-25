import { apiGet } from "../api";
import { GraphData, GraphNode, GraphEdge, RiskLevel } from "@/lib/types";
import { wordsFromName } from "@/lib/graph-links";
import type { ExtractResponse } from "./contract-types";

/** The most nodes one graph request asks for. */
export const GRAPH_NODE_LIMIT = 200;

type GraphWire = ExtractResponse<"/api/knowledge-graph", "get">;

// The Engine sends 0 both for "no risk" and for "never rated", so 0 is not a rating.
function riskFromScore(score?: number): RiskLevel | undefined {
  if (score === undefined || !(score > 0)) return undefined;
  if (score >= 7.0) return "HIGH";
  if (score >= 4.0) return "MEDIUM";
  if (score >= 1.0) return "LOW";
  return "TRIVIAL";
}

function normalizeNodeType(category: string): GraphNode["type"] {
  switch (category) {
    case "file":
    case "symbol":
    case "change":
    case "ai":
      return category;
    case "ledger_transaction":
    case "transaction":
      return "change";
    default:
      return "other";
  }
}

function normalizeEdgeType(relation: string): GraphEdge["type"] {
  switch (relation) {
    case "ai-edited":
      return "ai-edited";
    case "affects":
    case "modified":
    case "changed":
      return "changed";
    default:
      return "depends";
  }
}

function metadataText(metadata: unknown, key: string): string | undefined {
  if (!metadata || typeof metadata !== "object") return undefined;
  const value = (metadata as Record<string, unknown>)[key];
  if (typeof value !== "string") return undefined;
  return value.replace(/\s+/g, " ").trim() || undefined;
}

function toGraphNode(node: GraphWire["nodes"][number]): GraphNode {
  const type = normalizeNodeType(node.category);
  const result: GraphNode = { id: node.id, type, label: node.label };
  const riskLevel = riskFromScore(node.risk_score);
  if (riskLevel) result.riskLevel = riskLevel;
  if (type === "change") {
    // The Engine labels a change with its ID. People know it by its summary.
    result.label = metadataText(node.metadata, "summary") ?? node.label;
    const reason = metadataText(node.metadata, "reason");
    if (reason && reason !== result.label) result.note = reason;
  } else if (type === "symbol" && node.file_path) {
    result.note = node.file_path;
  } else if (type === "other") {
    const words = wordsFromName(node.category);
    if (words) result.kind = words.charAt(0).toUpperCase() + words.slice(1);
  }
  return result;
}

export async function fetchGraph(): Promise<GraphData> {
  const data = await apiGet<GraphWire>("/knowledge-graph", { limit: String(GRAPH_NODE_LIMIT) });
  if (!data || typeof data !== "object" || !Array.isArray(data.nodes)) {
    throw new Error("Invalid graph response: expected nodes array");
  }
  if (!Array.isArray(data.edges)) {
    throw new Error("Invalid graph response: expected edges array");
  }

  const nodes: GraphNode[] = data.nodes.map(toGraphNode);

  // The daemon can repeat a provenance_id. Keep every edge and make each React
  // key unique while preserving the daemon's response order.
  const usedIds = new Set<string>();
  const received: GraphEdge[] = data.edges.map((edge, index) => {
    const baseId = edge.provenance_id || `e${index}`;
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
      relation: edge.relation,
    };
  });

  // A link to a node that was not sent can be neither drawn nor followed, so it is not counted.
  const known = new Set(nodes.map((node) => node.id));
  const edges = received.filter((edge) => known.has(edge.source) && known.has(edge.target));
  const result: GraphData = { nodes, edges };
  const dropped = edges.length < received.length;
  if (typeof data.truncated === "boolean" || dropped) result.truncated = data.truncated === true || dropped;
  const notice = metadataText(data, "notice");
  if (notice) result.notice = notice;
  return result;
}
