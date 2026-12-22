import { describe, expect, it } from "vitest";
import { searchGraphNodes, searchMessage, stepSearchIndex } from "../graph-search";

const nodes = [
  { id: "file:src/app.ts", label: "src/app.ts" },
  { id: "change:tx-1", label: "Update app" },
  { id: "file:src/lib.ts", label: "src/lib.ts" },
  { id: "README", label: "README.md" },
  { id: "ai:attribution-1", label: "AI Attribution" },
];

describe("graph search", () => {
  it("matches full labels or ids ignoring case and returns every node, never filtering the graph", () => {
    expect(searchGraphNodes(nodes, "APP").map((node) => node.id)).toEqual([
      "file:src/app.ts",
      "change:tx-1",
    ]);
    expect(searchGraphNodes(nodes, "README").map((node) => node.id)).toEqual(["README"]);
    expect(searchGraphNodes(nodes, "attribution-1").map((node) => node.id)).toEqual(["ai:attribution-1"]);
    expect(searchGraphNodes(nodes, "src/LIB")).toEqual([{ id: "file:src/lib.ts", label: "src/lib.ts" }]);
  });

  it("treats an empty or whitespace query as no active search", () => {
    expect(searchGraphNodes(nodes, "")).toEqual([]);
    expect(searchGraphNodes(nodes, "   ")).toEqual([]);
  });

  it("reports misses with the typed text and hits by position", () => {
    expect(searchMessage("abc", 0, 0)).toBe('No node matches "abc"');
    expect(searchMessage("app", 0, 2)).toBe("1 of 2 matches");
    expect(searchMessage("app", 1, 2)).toBe("2 of 2 matches");
    expect(searchMessage("", 0, 0)).toBe("");
  });

  it("steps forward and backward through matches with wrapping", () => {
    expect(stepSearchIndex(0, 5, 1)).toBe(1);
    expect(stepSearchIndex(4, 5, 1)).toBe(0);
    expect(stepSearchIndex(0, 5, -1)).toBe(4);
    expect(stepSearchIndex(2, 5, -1)).toBe(1);
    expect(stepSearchIndex(0, 0, 1)).toBe(-1);
  });
});
