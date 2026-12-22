/**
 * Pure search helpers for the dashboard graph. Search never filters the graph:
 * it only reports matching nodes, the active match and the live-region wording.
 */

interface SearchableGraphNode {
  id: string;
  label: string;
}

export function searchGraphNodes<T extends SearchableGraphNode>(nodes: readonly T[], query: string): T[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  return nodes.filter(
    (node) => node.label.toLowerCase().includes(needle) || node.id.toLowerCase().includes(needle),
  );
}

export function searchMessage(query: string, activeIndex: number, total: number): string {
  const trimmed = query.trim();
  if (!trimmed) return "";
  if (total <= 0) return `No node matches "${trimmed}"`;
  const position = ((activeIndex % total) + total) % total;
  return `${position + 1} of ${total} matches`;
}

/** Step to the next (+1) or previous (-1) match, wrapping at both ends. */
export function stepSearchIndex(current: number, total: number, delta: number): number {
  if (total <= 0) return -1;
  return ((current + delta) % total + total) % total;
}
