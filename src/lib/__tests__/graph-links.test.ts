import { describe, expect, it } from "vitest";
import type { GraphData } from "../types";
import { graphNodeKind, graphNodeLinks, undrawnLinksText } from "../graph-links";

const data: GraphData = {
  nodes: [
    { id: "a", type: "symbol", label: "first" },
    { id: "b", type: "symbol", label: "target" },
    { id: "c", type: "change", label: "Edit target" },
  ],
  edges: [
    { id: "1", source: "c", target: "b", type: "changed", relation: "affects" },
    { id: "2", source: "a", target: "b", type: "depends", relation: "test_call" },
    { id: "3", source: "b", target: "b", type: "depends", relation: "calls" },
    { id: "4", source: "b", target: "gone", type: "depends", relation: "calls" },
  ],
};

describe("graph node links in words", () => {
  it("says how many links the picture leaves out, and nothing when it leaves out none", () => {
    expect(undrawnLinksText(0)).toBeNull();
    expect(undrawnLinksText(1)).toContain("1 link is not drawn");
    expect(undrawnLinksText(3)).toContain("3 links are not drawn");
  });

  it("names each link from the point of view of the node and skips missing ends", () => {
    expect(graphNodeLinks(data, "b").map(({ text, otherId }) => [text, otherId])).toEqual([
      ["calls itself", "b"],
      ["Edit target affects this", "c"],
      ["first test call this", "a"],
    ]);
    expect(graphNodeLinks(data, "c").map(({ text }) => text)).toEqual(["affects target"]);
    expect(graphNodeLinks(data, "unknown")).toEqual([]);
  });

  it("names the kind and keeps an unusual one", () => {
    expect(graphNodeKind({ type: "change" })).toBe("Recorded change");
    expect(graphNodeKind({ type: "other", kind: "Endpoint" })).toBe("Endpoint");
  });
});
