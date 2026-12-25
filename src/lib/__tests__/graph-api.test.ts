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

  it("shows the Engine's real kinds in words people know", async () => {
    setAuthToken("fixture-graph-token");
    const row = { risk_score: 0, file_path: "", complexity: 0 };
    mockFetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          nodes: [
            { ...row, id: "f", label: "src/a.rs", category: "file", risk_score: 4.5, file_path: "src/a.rs" },
            { ...row, id: "s", label: "first", category: "symbol", file_path: "src/a.rs" },
            { ...row, id: "t", label: "2d3ad037", category: "ledger_transaction", metadata: { summary: "Edit a", reason: "It was\n wrong" } },
            { ...row, id: "u", label: "6c1771b2", category: "ledger_transaction", metadata: { summary: "  ", reason: 7 } },
            { ...row, id: "e", label: "GET /a", category: "api_endpoint" },
          ],
          edges: [
            { source: "t", target: "f", relation: "affects", provenance_id: "p" },
            { source: "s", target: "e", relation: "calls", provenance_id: "q" },
          ],
          truncated: false,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    const { data, source } = await fetchGraph();
    expect(source).toBe("live");
    expect(data.nodes).toEqual([
      { id: "f", type: "file", label: "src/a.rs", riskLevel: "MEDIUM" },
      { id: "s", type: "symbol", label: "first", note: "src/a.rs" },
      { id: "t", type: "change", label: "Edit a", note: "It was wrong" },
      { id: "u", type: "change", label: "6c1771b2" },
      { id: "e", type: "other", label: "GET /a", kind: "Api endpoint" },
    ]);
    expect(data.edges.map(({ type, relation }) => [type, relation])).toEqual([
      ["changed", "affects"],
      ["depends", "calls"],
    ]);
  });

  it("counts only links whose two ends were sent, and passes on that the graph was cut short", async () => {
    const whole = await load([{ source: "a", target: "b", relation: "depends", provenance_id: "p" }]);
    expect(whole.truncated).toBe(false);
    const partial = await load([
      { source: "a", target: "b", relation: "depends", provenance_id: "p" },
      { source: "a", target: "not-sent", relation: "depends", provenance_id: "q" },
    ]);
    expect(partial.edges.map((edge) => edge.id)).toEqual(["p"]);
    expect(partial.truncated).toBe(true);
    setAuthToken("fixture-graph-token");
    mockFetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ ...wireGraph([]), truncated: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    expect((await fetchGraph()).data.truncated).toBe(true);
  });

  async function loadBody(body: unknown) {
    setAuthToken("fixture-graph-token");
    mockFetch.mockResolvedValueOnce(
      new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } }),
    );
    return (await fetchGraph()).data;
  }

  it("leaves truncated unknown when the Engine did not say", async () => {
    const data = await loadBody({ nodes: [], edges: [] });
    expect(data.truncated).toBeUndefined();
  });

  it("reads the notice as text and ignores anything else", async () => {
    const notice = "Run `ledgerful index` to refresh the graph.";
    expect((await loadBody({ ...wireGraph([]), notice })).notice).toBe(notice);
    for (const bad of [null, "  ", 7, { text: notice }]) {
      expect(await loadBody({ ...wireGraph([]), notice: bad })).not.toHaveProperty("notice");
    }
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
