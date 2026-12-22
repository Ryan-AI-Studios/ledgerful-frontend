import type { GraphData, GraphNode } from "./types";

/** One link of a node, in words, with the node at its other end. */
export interface GraphNodeLink {
  id: string;
  text: string;
  otherId: string;
  otherLabel: string;
}

const KIND_NAMES: Record<GraphNode["type"], string> = {
  file: "File",
  symbol: "Code symbol",
  change: "Recorded change",
  ai: "AI attribution",
  other: "Other item",
};

/** `ledger_transaction` -> `ledger transaction`. */
export function wordsFromName(name: string): string {
  return name.replace(/[_-]+/g, " ").trim();
}

/** What a node is, in words. An unusual kind keeps the name the Engine gave it. */
export function graphNodeKind(node: Pick<GraphNode, "type" | "kind">): string {
  return node.kind ?? KIND_NAMES[node.type];
}

/** Links of one node in response order: outgoing first, then incoming. */
export function graphNodeLinks(data: GraphData, nodeId: string): GraphNodeLink[] {
  const labels = new Map(data.nodes.map((node) => [node.id, node.label]));
  const outgoing: GraphNodeLink[] = [];
  const incoming: GraphNodeLink[] = [];
  for (const edge of data.edges) {
    const isOutgoing = edge.source === nodeId;
    if (!isOutgoing && edge.target !== nodeId) continue;
    const otherId = isOutgoing ? edge.target : edge.source;
    const otherLabel = labels.get(otherId);
    if (otherLabel === undefined) continue;
    const relation = wordsFromName(edge.relation ?? edge.type) || "links to";
    const link = { id: edge.id, otherId, otherLabel };
    if (otherId === nodeId) outgoing.push({ ...link, text: `${relation} itself` });
    else if (isOutgoing) outgoing.push({ ...link, text: `${relation} ${otherLabel}` });
    else incoming.push({ ...link, text: `${otherLabel} ${relation} this` });
  }
  return [...outgoing, ...incoming];
}
