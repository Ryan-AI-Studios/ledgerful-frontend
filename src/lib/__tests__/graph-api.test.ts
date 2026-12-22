import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchGraph } from "../graph-data";
import { resetInMemoryToken, setAuthToken } from "../utils";

const mockFetch = vi.fn();

function wireGraph(edges: Array<Record<string, unknown>>) {
  return {
    nodes: [
      { id: "a", label: "a.ts", category: "file", risk_score: 2, file_path: "src/a.ts", complexity: 1 },
      { id: "b", label: "b.ts", category: "file", risk_score: 2, file_path: "src/b.ts", complexity: 1 },
    ],
    edges,
    truncated: false,
  };
}

describe("fetchGraph edge identity", () => {
  beforeEach(() => {
    resetInMemoryToken();
    mockFetch.mockReset();
    vi.stubGlobal("window", {
      location: { origin: "http://127.0.0.1:52001", search: "", pathname: "/", hash: "" },
      history: { replaceState: vi.fn() },
      dispatchEvent: vi.fn(),
    });
    vi.stubGlobal("fetch", mockFetch);
    delete process.env.NEXT_PUBLIC_LEDGERFUL_USE_MOCK;
  });

  afterEach(() => {
    resetInMemoryToken();
    vi.unstubAllGlobals();
    delete process.env.NEXT_PUBLIC_LEDGERFUL_USE_MOCK;
  });

  async function load(edges: Array<Record<string, unknown>>) {
    setAuthToken("fixture-graph-token");
    mockFetch.mockResolvedValueOnce(
      new Response(JSON.stringify(wireGraph(edges)), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    const result = await fetchGraph();
    expect(result.source).toBe("live");
    return result.data;
  }

  it("keeps every edge when the daemon repeats a provenance_id and assigns unique ids in response order", async () => {
    const data = await load([
      { source: "a", target: "b", relation: "depends", provenance_id: "same", confidence: 0.9 },
      { source: "b", target: "a", relation: "changed", provenance_id: "same", confidence: 0.5 },
      { source: "a", target: "a", relation: "ai-edited", provenance_id: "same", confidence: null },
    ]);
    expect(data.edges).toHaveLength(3);
    expect(data.edges.map((edge) => edge.id)).toEqual(["same", "same#1", "same#2"]);
    expect(new Set(data.edges.map((edge) => edge.id)).size).toBe(3);
    expect(data.edges.map(({ source, target, type }) => ({ source, target, type }))).toEqual([
      { source: "a", target: "b", type: "depends" },
      { source: "b", target: "a", type: "changed" },
      { source: "a", target: "a", type: "ai-edited" },
    ]);
  });

  it("avoids collisions between generated ids and real provenance ids", async () => {
    const data = await load([
      { source: "a", target: "b", relation: "depends", provenance_id: "e1" },
      { source: "b", target: "a", relation: "depends", provenance_id: null },
      { source: "a", target: "a", relation: "depends" },
    ]);
    expect(data.edges.map((edge) => edge.id)).toEqual(["e1", "e1#1", "e2"]);
  });
});
