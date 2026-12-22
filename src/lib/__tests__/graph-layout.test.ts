import { describe, expect, it } from "vitest";
import type { GraphData, GraphEdge, GraphNode } from "../types";
import {
  buildLayout,
  graphLabelRoom,
  graphLabelSize,
  layoutGraph,
  sampleEdgePath,
  graphLabelColumns,
  shortenGraphLabel,
  readingOrderNodes,
  estimateGraphLabelWidth,
  MAX_LABEL_CHARS,
  LABEL_HEIGHT,
  LABEL_HALO_WIDTH,
  NODE_SHAPE_HALF,
  type GraphLayout,
  type PositionedGraphNode,
} from "../graph-layout";

const node = (id: string, extra: Partial<GraphNode> = {}): GraphNode => ({
  id,
  type: "file",
  label: id,
  ...extra,
});

const edge = (
  id: string,
  source: string,
  target: string,
  type: GraphEdge["type"] = "depends",
): GraphEdge => ({ id, source, target, type });

const byId = (layout: GraphLayout) => new Map(layout.nodes.map((n) => [n.id, n]));

function expectFiniteBounds(layout: GraphLayout) {
  const { bounds } = layout;
  for (const value of Object.values(bounds)) expect(Number.isFinite(value)).toBe(true);
  expect(bounds.width).toBe(bounds.maxX - bounds.minX);
  expect(bounds.height).toBe(bounds.maxY - bounds.minY);
}

function expectUsableLayout(layout: GraphLayout) {
  const points = new Set<string>();
  for (const n of layout.nodes) {
    expect(Number.isFinite(n.x)).toBe(true);
    expect(Number.isFinite(n.y)).toBe(true);
    points.add(`${n.x},${n.y}`);
  }
  expect(points.size).toBe(layout.nodes.length);
  expectFiniteBounds(layout);
  for (const n of layout.nodes) {
    expect(n.x).toBeGreaterThanOrEqual(layout.bounds.minX);
    expect(n.x).toBeLessThanOrEqual(layout.bounds.maxX);
    expect(n.y).toBeGreaterThanOrEqual(layout.bounds.minY);
    expect(n.y).toBeLessThanOrEqual(layout.bounds.maxY);
  }
  const nodes = byId(layout);
  for (const e of layout.edges) {
    const source = nodes.get(e.source);
    const target = nodes.get(e.target);
    expect(source).toBeDefined();
    expect(target).toBeDefined();
    expect([e.x1, e.y1, e.x2, e.y2]).toEqual([source!.x, source!.y, target!.x, target!.y]);
    for (const point of sampleEdgePath(e, 4)) {
      expect(point.x).toBeGreaterThanOrEqual(layout.bounds.minX);
      expect(point.x).toBeLessThanOrEqual(layout.bounds.maxX);
      expect(point.y).toBeGreaterThanOrEqual(layout.bounds.minY);
      expect(point.y).toBeLessThanOrEqual(layout.bounds.maxY);
    }
  }
}

/** Representative of fetchGraph's real response: nodes and edges with no coordinates. */
function sevenNodeGraph(): GraphData {
  return {
    nodes: [
      node("file:src/app.ts", { label: "src/app.ts", riskLevel: "LOW" }),
      node("file:src/lib.ts", { label: "src/lib.ts", riskLevel: "HIGH" }),
      node("change:tx-1", { type: "change", label: "Update app", riskLevel: "MEDIUM" }),
      node("file:README.md", { label: "README.md", riskLevel: "TRIVIAL" }),
      node("file:package.json", { label: "package.json", riskLevel: "MEDIUM" }),
      node("ai:attribution-1", { type: "ai", label: "AI Attribution" }),
      node("file:tsconfig.json", { label: "tsconfig.json", riskLevel: "LOW" }),
    ],
    edges: [
      edge("e0", "change:tx-1", "file:src/app.ts", "changed"),
      edge("e1", "file:src/app.ts", "file:src/lib.ts", "depends"),
    ],
  };
}

function suppliedGraph(): GraphData {
  const base = sevenNodeGraph();
  return {
    nodes: base.nodes.map((n, i) => ({ ...n, x: 80 + i * 180, y: 60 + (i % 2) * 160 })),
    edges: base.edges,
  };
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object") {
    for (const key of Object.keys(value)) deepFreeze((value as unknown as Record<string, unknown>)[key]);
    Object.freeze(value);
  }
  return value;
}

describe("coordinate-free seven-node graph", () => {
  it("lays out all seven nodes distinctly with logical flow and grouped isolated nodes", () => {
    const layout = layoutGraph(sevenNodeGraph());
    expect(layout.nodes).toHaveLength(7);
    expect(layout.edges).toHaveLength(2);
    expectUsableLayout(layout);

    const nodes = byId(layout);
    const change = nodes.get("change:tx-1")!;
    const app = nodes.get("file:src/app.ts")!;
    const lib = nodes.get("file:src/lib.ts")!;
    expect(change.x).toBeLessThan(app.x);
    expect(app.x).toBeLessThan(lib.x);
    expect(change.y).toBe(app.y);
    expect(app.y).toBe(lib.y);

    const isolated = ["ai:attribution-1", "file:README.md", "file:package.json", "file:tsconfig.json"].map(
      (id) => nodes.get(id)!,
    );
    // Components now share wrapped rows instead of one long horizontal strip.
    expect(new Set(isolated.map((n) => `${n.x},${n.y}`)).size).toBe(4);
    expect(layout.bounds.width / layout.bounds.height).toBeLessThan(3);

    expect(layout.nodes.map((n) => n.id)).toEqual([...layout.nodes.map((n) => n.id)].sort());
  });

  it("preserves node metadata and resolves edge geometry to node positions", () => {
    const layout = layoutGraph(sevenNodeGraph());
    const nodes = byId(layout);
    expect(nodes.get("file:src/app.ts")).toMatchObject({
      type: "file",
      label: "src/app.ts",
      riskLevel: "LOW",
    });
    const e0 = layout.edges.find((e) => e.id === "e0")!;
    const e1 = layout.edges.find((e) => e.id === "e1")!;
    expect(e0).toMatchObject({
      source: "change:tx-1",
      target: "file:src/app.ts",
      type: "changed",
      x1: nodes.get("change:tx-1")!.x,
      y1: nodes.get("change:tx-1")!.y,
      x2: nodes.get("file:src/app.ts")!.x,
      y2: nodes.get("file:src/app.ts")!.y,
    });
    expect(e1).toMatchObject({
      source: "file:src/app.ts",
      target: "file:src/lib.ts",
      type: "depends",
    });
  });
});

describe("supplied layouts and malformed coordinates", () => {
  it("preserves a complete usable supplied layout verbatim", () => {
    const input = suppliedGraph();
    const layout = layoutGraph(input);
    expect(layout.nodes).toHaveLength(7);
    expect(layout.edges).toHaveLength(2);
    const nodes = byId(layout);
    for (const supplied of input.nodes) {
      const placed = nodes.get(supplied.id)!;
      expect(placed.x).toBe(supplied.x);
      expect(placed.y).toBe(supplied.y);
      expect(placed.label).toBe(supplied.label);
      expect(placed.type).toBe(supplied.type);
      expect(placed.riskLevel).toBe(supplied.riskLevel);
    }
    expectUsableLayout(layout);
  });

  it("falls back to a generated layout when coordinates are partial", () => {
    const graph = sevenNodeGraph();
    graph.nodes = graph.nodes.map((n, i) =>
      i === 0 ? { ...n, x: 10, y: 20 } : i === 1 ? { ...n, x: 400 } : { ...n, y: 200 },
    );
    const layout = layoutGraph(graph);
    expectUsableLayout(layout);
    expect(layout).toEqual(layoutGraph(sevenNodeGraph()));
  });

  const malformedCoords: Array<{ name: string; x: unknown; y: unknown }> = [
    { name: "NaN x", x: Number.NaN, y: 10 },
    { name: "Infinity y", x: 10, y: Number.POSITIVE_INFINITY },
    { name: "negative infinity", x: Number.NEGATIVE_INFINITY, y: 0 },
    { name: "numeric string", x: "10", y: 20 },
    { name: "null", x: null, y: 20 },
    { name: "extreme max", x: Number.MAX_VALUE, y: 0 },
    { name: "extreme negative", x: 0, y: -1e300 },
    { name: "out-of-range coordinate", x: 1e12, y: 0 },
  ];

  it.each(malformedCoords)("recomputes a finite layout for $name coordinates", ({ x, y }) => {
    const graph = suppliedGraph();
    graph.nodes[0] = { ...graph.nodes[0], x: x as number, y: y as number };
    const layout = layoutGraph(graph);
    expectUsableLayout(layout);
    expect(layout).toEqual(layoutGraph(sevenNodeGraph()));
  });

  it("replaces overlapping supplied positions with distinct generated positions", () => {
    const graph: GraphData = {
      nodes: [node("a", { x: 50, y: 50 }), node("b", { x: 50, y: 50 }), node("c", { x: 100, y: 50 })],
      edges: [edge("e1", "a", "b")],
    };
    const layout = layoutGraph(graph);
    expectUsableLayout(layout);
    expect(layout.nodes).toHaveLength(3);
  });

  it("rejects visually indistinguishable supplied points and pads both label edges", () => {
    const layout = layoutGraph({ nodes: [node("a", { x: 10, y: 10 }), node("b", { x: 11, y: 11 })], edges: [] });
    expectUsableLayout(layout);
    expect(layout.bounds.minX).toBe(Math.min(...layout.nodes.map((n) => n.x)) - 180);
    expect(layout.bounds.maxX).toBe(Math.max(...layout.nodes.map((n) => n.x)) + 180);
  });

  it("replaces a supplied layout too wide or too tall to fit a phone at the lowest zoom", () => {
    for (const far of [{ x: 1e9, y: 0 }, { x: 0, y: 1e9 }, { x: 2700, y: 0 }, { x: 0, y: 2700 }]) {
      const layout = layoutGraph({ nodes: [node("a", { x: 0, y: 0 }), node("b", far)], edges: [edge("e", "a", "b")] });
      expectUsableLayout(layout);
      expect(layout.nodes.find((n) => n.id === "b")).not.toMatchObject(far);
      expect(layout.bounds.width * 0.1).toBeLessThanOrEqual(286);
      expect(layout.bounds.height * 0.1).toBeLessThanOrEqual(270);
    }
    const kept = { x: 2400, y: 0 };
    const layout = layoutGraph({ nodes: [node("a", { x: 0, y: 0 }), node("b", kept)], edges: [] });
    expect(layout.nodes.find((n) => n.id === "b")).toMatchObject(kept);
  });

  it("preserves the existing seven-point sample", () => {
    const coords = [[200,200], [400,300], [600,200], [400,100], [100,300], [700,300], [300,400]];
    const nodes = coords.map(([x, y], i) => node(`n${i}`, { x, y }));
    expect(layoutGraph({ nodes, edges: [] }).nodes.map(({ x, y }) => [x, y])).toEqual(coords);
  });
});

describe("empty, single and order independence", () => {
  it("returns a safe empty result", () => {
    const expected = {
      nodes: [],
      edges: [],
      undrawnEdges: [],
      bounds: { minX: 0, minY: 0, maxX: 0, maxY: 0, width: 0, height: 0 },
    };
    expect(layoutGraph({ nodes: [], edges: [] })).toEqual(expected);
    expect(layoutGraph({ nodes: [], edges: [edge("e", "x", "y")] })).toEqual(expected);
  });

  it("places a single node within finite padded bounds", () => {
    const layout = layoutGraph({ nodes: [node("only")], edges: [] });
    expect(layout.nodes).toHaveLength(1);
    expect(layout.nodes[0]).toMatchObject({ id: "only", x: 0, y: 0 });
    expectUsableLayout(layout);
    expect(layout.bounds.width).toBeGreaterThan(0);
    expect(layout.bounds.height).toBeGreaterThan(0);
  });

  it("is identical when incoming node and edge order differs", () => {
    const base = sevenNodeGraph();
    const expected = layoutGraph(base);
    const variants: GraphData[] = [
      { nodes: [...base.nodes].reverse(), edges: [...base.edges].reverse() },
      { nodes: [...base.nodes.slice(3), ...base.nodes.slice(0, 3)], edges: [...base.edges].reverse() },
      { nodes: [...base.nodes.slice(1), base.nodes[0]], edges: base.edges },
    ];
    for (const variant of variants) expect(layoutGraph(variant)).toEqual(expected);

    const supplied = suppliedGraph();
    const suppliedExpected = layoutGraph(supplied);
    expect(
      layoutGraph({
        nodes: [...supplied.nodes].reverse(),
        edges: [...supplied.edges].reverse(),
      }),
    ).toEqual(suppliedExpected);
  });

  it("never mutates input data or shares output references with it", () => {
    const cases: GraphData[] = [
      sevenNodeGraph(),
      suppliedGraph(),
      {
        nodes: [node("a"), node("b"), node("c")],
        edges: [edge("e1", "a", "b"), edge("e2", "b", "c"), edge("e3", "c", "a")],
      },
    ];
    for (const input of cases) {
      const snapshot = JSON.parse(JSON.stringify(input));
      deepFreeze(input);
      const layout = layoutGraph(input);
      expect(JSON.parse(JSON.stringify(input))).toEqual(snapshot);
      for (const placed of layout.nodes) {
        expect(placed).not.toBe(input.nodes.find((n) => n.id === placed.id));
      }
      for (const placed of layout.edges) {
        expect(placed).not.toBe(input.edges.find((e) => e.id === placed.id));
      }
    }

    const input = sevenNodeGraph();
    const layout = layoutGraph(input);
    layout.nodes[0].x = 99999;
    expect(input.nodes.find((n) => n.id === layout.nodes[0].id)?.x).toBeUndefined();
  });
});

describe("missing endpoints, disconnected nodes and duplicate labels", () => {
  it("omits edges with missing endpoints and ignores them when laying out", () => {
    const base = sevenNodeGraph();
    const graph: GraphData = {
      nodes: base.nodes,
      edges: [
        ...base.edges,
        edge("z-missing-target", "file:src/app.ts", "file:missing.ts", "depends"),
        edge("z-missing-source", "ghost", "file:src/app.ts", "changed"),
        edge("z-missing-both", "ghost-a", "ghost-b", "ai-edited"),
      ],
    };
    const layout = layoutGraph(graph);
    expect(layout.edges.map((e) => e.id)).toEqual(["e0", "e1"]);
    expect(layout).toEqual(layoutGraph(base));
    expectUsableLayout(layout);
  });

  it("packs separate connected components and groups isolated nodes in a grid", () => {
    const graph: GraphData = {
      nodes: ["a", "b", "c", "d", "e", "i1", "i2", "i3", "i4", "i5"].map((id) => node(id)),
      edges: [
        edge("e1", "a", "b"),
        edge("e2", "b", "c"),
        edge("e3", "d", "e"),
        edge("e4", "e", "d"),
      ],
    };
    const layout = layoutGraph(graph);
    expectUsableLayout(layout);
    const nodes = byId(layout);
    expect(nodes.get("a")!.x).toBeLessThan(nodes.get("b")!.x);
    expect(nodes.get("b")!.x).toBeLessThan(nodes.get("c")!.x);
    // The second component and isolated nodes can wrap below the first.
    expect(Math.abs(nodes.get("d")!.x - nodes.get("e")!.x) +
      Math.abs(nodes.get("d")!.y - nodes.get("e")!.y)).toBeLessThanOrEqual(240);
  });

  it("forms a compact square-ish grid when every node is disconnected", () => {
    const nodes = Array.from({ length: 10 }, (_, i) => node(`n${i}`));
    const layout = layoutGraph({ nodes, edges: [] });
    expectUsableLayout(layout);
    expect(new Set(layout.nodes.map((n) => n.x)).size).toBe(3);
    expect(new Set(layout.nodes.map((n) => n.y)).size).toBe(4);
  });

  it("keeps duplicate labels at distinct positions stable by id", () => {
    const graph: GraphData = {
      nodes: [
        node("z", { label: "index.ts" }),
        node("a", { label: "index.ts" }),
        node("m", { label: "index.ts", type: "change" }),
      ],
      edges: [edge("e1", "a", "z"), edge("e2", "z", "a")],
    };
    const layout = layoutGraph(graph);
    expectUsableLayout(layout);
    expect(layout.nodes.map((n) => n.id)).toEqual(["a", "m", "z"]);
    expect(layout.nodes.every((n) => n.label === "index.ts")).toBe(true);
    expect(
      layoutGraph({ nodes: [...graph.nodes].reverse(), edges: [...graph.edges].reverse() }),
    ).toEqual(layout);
  });
});

describe("cycles", () => {
  it("lays out a pure directed cycle in a clear order without overlap", () => {
    const graph: GraphData = {
      nodes: [node("c"), node("a"), node("b")],
      edges: [edge("e1", "a", "b"), edge("e2", "b", "c"), edge("e3", "c", "a")],
    };
    const layout = layoutGraph(graph);
    expectUsableLayout(layout);
    const nodes = byId(layout);
    expect(nodes.get("a")!.x).toBeLessThan(nodes.get("b")!.x);
    expect(nodes.get("b")!.x).toBeLessThan(nodes.get("c")!.x);
    expect(
      layoutGraph({ nodes: [...graph.nodes].reverse(), edges: [...graph.edges].reverse() }),
    ).toEqual(layout);
  });

  it("handles cycles with entries, exits and a self-loop", () => {
    const graph: GraphData = {
      nodes: ["s", "a", "b", "c", "d", "e"].map((id) => node(id)),
      edges: [
        edge("e0", "s", "a"),
        edge("e1", "a", "b"),
        edge("e2", "b", "c"),
        edge("e3", "c", "a"),
        edge("e4", "c", "d"),
        edge("e5", "d", "e"),
        edge("e6", "e", "e"),
      ],
    };
    const layout = layoutGraph(graph);
    expectUsableLayout(layout);
    const nodes = byId(layout);
    for (const [from, to] of [["s", "a"], ["a", "b"], ["b", "c"], ["c", "d"], ["d", "e"]]) {
      const first = nodes.get(from)!;
      const second = nodes.get(to)!;
      expect(Math.abs(first.x - second.x) + Math.abs(first.y - second.y)).toBeLessThanOrEqual(240);
    }
    const loop = layout.edges.find((e) => e.id === "e6")!;
    expect([loop.x1, loop.y1, loop.x2, loop.y2]).toEqual([
      nodes.get("e")!.x,
      nodes.get("e")!.y,
      nodes.get("e")!.x,
      nodes.get("e")!.y,
    ]);
  });
});

describe("200-node graphs", () => {
  const makeNodes = () =>
    Array.from({ length: 200 }, (_, i) =>
      node(`n${String(i).padStart(3, "0")}`, { label: `src/feature-${i}.ts` }),
    );

  it("keeps stable ids, finite bounds and distinct positions for a large cyclic graph", () => {
    const nodes = makeNodes();
    const edges: GraphEdge[] = [];
    for (let i = 0; i < 199; i++) edges.push(edge(`e${String(i).padStart(3, "0")}`, nodes[i].id, nodes[i + 1].id));
    edges.push(edge("e199", nodes[199].id, nodes[0].id));
    edges.push(edge("e200", nodes[100].id, nodes[50].id, "changed"));
    edges.push(edge("e201", nodes[150].id, nodes[20].id, "ai-edited"));

    const layout = layoutGraph({ nodes: [...nodes].reverse(), edges: [...edges].reverse() });
    expect(layout.nodes).toHaveLength(200);
    expect(layout.edges).toHaveLength(202);
    expectUsableLayout(layout);
    expect(layout.nodes.map((n) => n.id)).toEqual(nodes.map((n) => n.id));
    const nodesById = byId(layout);
    expect(nodesById.size).toBe(200);
    expect(layout.bounds.width).toBeLessThan(4000);
    expect(layout.bounds.height).toBeLessThan(2000);
    expect(layout.bounds.width).toBeLessThan(Number.MAX_SAFE_INTEGER);
    expect(layoutGraph({ nodes, edges })).toEqual(layout);
  });

  it("lays out 200 isolated nodes as a square-ish grid", () => {
    const layout = layoutGraph({ nodes: makeNodes(), edges: [] });
    expect(layout.nodes).toHaveLength(200);
    expectUsableLayout(layout);
    expect(new Set(layout.nodes.map((n) => n.x)).size).toBe(12);
    expect(new Set(layout.nodes.map((n) => n.y)).size).toBe(17);
  });

  it.each(["pairs", "chain", "star", "cycle"]) ("packs 200-node %s shapes within readable bounds", (shape) => {
    const nodes = makeNodes();
    const edges: GraphEdge[] = [];
    for (let i = 1; i < nodes.length; i++) {
      if (shape === "pairs" && i % 2 === 0) continue;
      edges.push(edge(`e${i}`, nodes[shape === "star" ? 0 : i - 1].id, nodes[i].id));
    }
    if (shape === "cycle") edges.push(edge("last", nodes[199].id, nodes[0].id));
    const layout = layoutGraph({ nodes, edges });
    expectUsableLayout(layout);
    expect(layout.bounds.width).toBeLessThan(4000);
    expect(layout.bounds.height).toBeLessThan(2000);
    expect(layout.bounds.width / layout.bounds.height).toBeGreaterThan(1);
    expect(layout.bounds.width / layout.bounds.height).toBeLessThan(2.5);
    if (shape === "pairs" || shape === "chain") {
      for (const e of layout.edges) {
        expect(Math.abs(e.x1 - e.x2) + Math.abs(e.y1 - e.y2)).toBeLessThanOrEqual(240);
      }
    }
  });
});

function distanceToNodeShape(point: { x: number; y: number }, node: PositionedGraphNode): number {
  const dx = Math.abs(point.x - node.x);
  const dy = Math.abs(point.y - node.y);
  if (node.type === "change") {
    const outsideX = Math.max(dx - NODE_SHAPE_HALF, 0);
    const outsideY = Math.max(dy - NODE_SHAPE_HALF, 0);
    return Math.hypot(outsideX, outsideY);
  }
  return Math.max(0, Math.hypot(dx, dy) - NODE_SHAPE_HALF);
}

function expectLinksClearOfOtherNodes(layout: GraphLayout) {
  for (const link of layout.edges) {
    const samples = sampleEdgePath(link, 2);
    expect(samples.length).toBeGreaterThan(1);
    let closest = Infinity;
    let offender: PositionedGraphNode | null = null;
    let offenderPoint: { x: number; y: number } | null = null;
    for (const point of samples) {
      for (const other of layout.nodes) {
        if (other.id === link.source || other.id === link.target) continue;
        const distance = distanceToNodeShape(point, other);
        if (distance < closest) {
          closest = distance;
          offender = other;
          offenderPoint = point;
        }
      }
    }
    expect(
      closest,
      `link ${link.source}->${link.target} touched node ${offender?.id} at ${offenderPoint?.x},${offenderPoint?.y}`,
    ).toBeGreaterThan(0.5);
  }
}

function expectEdgeEndpointsMatchNodes(layout: GraphLayout) {
  const nodes = byId(layout);
  for (const link of layout.edges) {
    const source = nodes.get(link.source)!;
    const target = nodes.get(link.target)!;
    expect([link.x1, link.y1, link.x2, link.y2]).toEqual([source.x, source.y, target.x, target.y]);
    expect(Number.isFinite(Math.hypot(link.x2 - link.x1, link.y2 - link.y1))).toBe(true);
    // The first and last sampled path points are the endpoint node centres.
    const samples = sampleEdgePath(link, 2);
    expect(samples[0].x).toBeCloseTo(source.x, 6);
    expect(samples[0].y).toBeCloseTo(source.y, 6);
    expect(samples[samples.length - 1].x).toBeCloseTo(target.x, 6);
    expect(samples[samples.length - 1].y).toBeCloseTo(target.y, 6);
  }
}

describe("link routing stays clear of other nodes", () => {
  it("curves a star's links so none runs through an unrelated node", () => {
    const ids = ["hub", "a", "b", "c", "d", "e", "f", "g", "h"];
    const graph: GraphData = {
      nodes: ids.map((id) => node(id)),
      edges: ids.slice(1).map((id, index) => edge(`e${index}`, "hub", id)),
    };
    const layout = layoutGraph(graph);
    expect(layout.edges).toHaveLength(8);
    expectEdgeEndpointsMatchNodes(layout);
    expectLinksClearOfOtherNodes(layout);
    expect(layout.edges.some((link) => link.curved && link.path.includes("Q"))).toBe(true);
    for (const link of layout.edges) {
      expect(Math.hypot(link.x2 - link.x1, link.y2 - link.y1)).toBeGreaterThan(0);
    }
  });

  it("keeps every link of a chain longer than one row clear of other nodes", () => {
    const nodes = Array.from({ length: 20 }, (_, index) => node(`n${String(index).padStart(2, "0")}`));
    const edges = nodes.slice(1).map((target, index) => edge(`e${index}`, nodes[index].id, target.id));
    const layout = layoutGraph({ nodes, edges });
    expect(layout.edges).toHaveLength(19);
    expect(new Set(layout.nodes.map((n) => n.y)).size).toBeGreaterThan(1);
    expectEdgeEndpointsMatchNodes(layout);
    expectLinksClearOfOtherNodes(layout);
  });

  it("keeps every link of a directed cycle clear, including a visible self loop", () => {
    const ids = ["a", "b", "c", "d", "e", "f", "g", "h", "i"];
    const nodes = ids.map((id) => node(id));
    const edges = ids.map((id, index) => edge(`e${index}`, id, ids[(index + 1) % ids.length]));
    edges.push(edge("loop", "a", "a"));
    const layout = layoutGraph({ nodes, edges });
    expect(layout.edges).toHaveLength(10);
    expectEdgeEndpointsMatchNodes(layout);
    expectLinksClearOfOtherNodes(layout);
    expect(layout.edges.some((link) => link.curved)).toBe(true);
    const loop = layout.edges.find((link) => link.id === "loop")!;
    expect(loop.curved).toBe(true);
    expect(loop.segments.some((segment) => segment.kind === "C")).toBe(true);
    const samples = sampleEdgePath(loop, 2);
    const source = byId(layout).get("a")!;
    const reach = Math.max(...samples.map((point) => Math.hypot(point.x - source.x, point.y - source.y)));
    expect(reach).toBeGreaterThan(NODE_SHAPE_HALF + 10);
  });

  it("keeps all 202 links of a 200-node cyclic graph clear of other nodes", () => {
    const nodes = Array.from({ length: 200 }, (_, i) =>
      node(`n${String(i).padStart(3, "0")}`, { label: `src/feature-${i}.ts` }),
    );
    const edges: GraphEdge[] = [];
    for (let i = 0; i < 199; i++) edges.push(edge(`e${String(i).padStart(3, "0")}`, nodes[i].id, nodes[i + 1].id));
    edges.push(edge("e199", nodes[199].id, nodes[0].id));
    edges.push(edge("e200", nodes[100].id, nodes[50].id, "changed"));
    edges.push(edge("e201", nodes[150].id, nodes[20].id, "ai-edited"));
    const layout = layoutGraph({ nodes, edges });
    expect(layout.nodes).toHaveLength(200);
    expect(layout.edges).toHaveLength(202);
    expectEdgeEndpointsMatchNodes(layout);
    expectLinksClearOfOtherNodes(layout);
    expect(layout.edges.some((link) => link.curved)).toBe(true);
  });

  it("also routes long links around nodes in a 200-node star", () => {
    const nodes = Array.from({ length: 200 }, (_, i) => node(`n${String(i).padStart(3, "0")}`));
    const edges = nodes.slice(1).map((target, index) => edge(`e${index}`, "n000", target.id, "depends"));
    const layout = layoutGraph({ nodes, edges });
    expect(layout.edges).toHaveLength(199);
    expect(layout.undrawnEdges).toEqual([]);
    expectLinksClearOfOtherNodes(layout);
  });

  it("keeps 200 supplied positions with no shared row or column and routes their links quickly", () => {
    const nodes = Array.from({ length: 200 }, (_, index) => {
      const cluster = Math.floor(index / 50);
      const step = index % 50;
      return node(`n${String(index).padStart(3, "0")}`, { x: cluster * 129 + step, y: 48 * step + 12 * cluster });
    });
    const edges = nodes.map((from, index) => edge(`e${index}`, from.id, nodes[(index + 49) % 200].id));
    const started = performance.now();
    const layout = layoutGraph({ nodes, edges });
    expect(performance.now() - started).toBeLessThan(5000);
    expect(layout.nodes.map(({ id, x, y }) => ({ id, x, y }))).toEqual(nodes.map(({ id, x, y }) => ({ id, x, y })));
    expectUsableLayout(layout);
  });

  it("keeps links between the same nodes apart when another node blocks the straight line", () => {
    const nodes = [node("a", { x: 0, y: 0 }), node("b", { x: 240, y: 0 }), node("c", { x: 480, y: 0 })];
    for (const directions of [["ac", "ac"], ["ac", "ca"], ["ac", "ca", "ac", "ca"], ["ca", "ac", "ac"]]) {
      const edges = directions.map((way, index) => edge(`e${index}`, way[0], way[1]));
      const layout = layoutGraph({ nodes, edges });
      expect(layout.undrawnEdges).toEqual([]);
      expectLinksClearOfOtherNodes(layout);
      expectUsableLayout(layout);
      // The middle of each line shows which way round b it goes, whichever end it starts from.
      const middles = layout.edges.map((link) => {
        const points = sampleEdgePath(link, 2);
        return points[Math.floor(points.length / 2)];
      });
      middles.forEach((middle, index) => {
        for (const other of middles.slice(index + 1)) {
          const gap = Math.hypot(middle.x - other.x, middle.y - other.y);
          expect(gap, directions.join(" ")).toBeGreaterThanOrEqual(20);
        }
      });
    }
  });

  it.each([12, 40, 60, 200])("keeps every link of a %i-node star inside the drawing area", (count) => {
    const nodes = Array.from({ length: count }, (_, i) => node(`n${String(i).padStart(3, "0")}`));
    const edges = nodes.slice(1).map((target, index) => edge(`e${index}`, "n000", target.id, "depends"));
    expectUsableLayout(layoutGraph({ nodes, edges }));
  });

  it("keeps two edges between the same nodes and a self link, each visible and clear", () => {
    const graph: GraphData = {
      nodes: [node("a"), node("b"), node("c")],
      edges: [
        edge("e1", "a", "b", "depends"),
        edge("e2", "a", "b", "changed"),
        edge("e3", "b", "a", "ai-edited"),
        edge("e4", "a", "a", "depends"),
      ],
    };
    const layout = layoutGraph(graph);
    expect(layout.edges.map((link) => link.id)).toEqual(["e1", "e2", "e3", "e4"]);
    expectLinksClearOfOtherNodes(layout);
    expectEdgeEndpointsMatchNodes(layout);
    const between = layout.edges.filter((link) => link.id !== "e4");
    expect(new Set(between.map((link) => link.path)).size).toBe(3);
    for (const link of between) {
      expect(Math.hypot(link.x2 - link.x1, link.y2 - link.y1)).toBeGreaterThan(0);
    }
    const loop = layout.edges.find((link) => link.id === "e4")!;
    expect(loop.x1).toBe(loop.x2);
    expect(loop.y1).toBe(loop.y2);
    expect(loop.curved).toBe(true);
    expect(sampleEdgePath(loop).length).toBeGreaterThan(10);
  });

  it("replaces a supplied layout that leaves no clear route for a link", () => {
    // Staggered rows this close leave no lane between the nodes.
    const nodes: GraphNode[] = [];
    for (let row = 0; row < 7; row++) {
      for (let col = 0; col < 7; col++) {
        nodes.push(node(`n${row}${col}`, { x: col * 80 + (row % 2) * 40, y: row * 48 }));
      }
    }
    const unlinked = layoutGraph({ nodes, edges: [] });
    expect(unlinked.nodes.find((n) => n.id === "n33")).toMatchObject({ x: 280, y: 144 });
    const layout = layoutGraph({ nodes, edges: [edge("far", "n33", "n00"), edge("self", "n33", "n33")] });
    expect(layout.nodes.find((n) => n.id === "n33")).not.toMatchObject({ x: 280, y: 144 });
    expect(layout.edges).toHaveLength(2);
    expectLinksClearOfOtherNodes(layout);
  });

  it("reports a link with no clear route instead of drawing it through a node", () => {
    const nodes: GraphNode[] = [];
    const positions = new Map<string, { x: number; y: number }>();
    for (let row = 0; row < 7; row++) {
      for (let col = 0; col < 7; col++) {
        nodes.push(node(`n${row}${col}`));
        positions.set(`n${row}${col}`, { x: col * 80 + (row % 2) * 40, y: row * 48 });
      }
    }
    const links = [edge("far", "n33", "n00"), edge("near", "n33", "n34")];
    const layout = buildLayout(nodes, links, positions);
    expect(layout.undrawnEdges).toEqual([links[0]]);
    expect(layout.edges.map((link) => link.id)).toEqual(["near"]);
    expectLinksClearOfOtherNodes(layout);
  });

  it("reports a self link with no room for a loop instead of drawing a line of no length", () => {
    const nodes: GraphNode[] = [];
    const positions = new Map<string, { x: number; y: number }>();
    for (let row = 0; row < 5; row++) {
      for (let col = 0; col < 5; col++) {
        nodes.push(node(`n${row}${col}`));
        positions.set(`n${row}${col}`, { x: col * 40, y: row * 40 });
      }
    }
    const loops = [edge("loop-a", "n22", "n22"), edge("loop-b", "n22", "n22")];
    const layout = buildLayout(nodes, loops, positions);
    expect(layout.edges).toEqual([]);
    expect(layout.undrawnEdges).toEqual(loops);
  });

  it("keeps many loops and repeated links on one node clear of its neighbours", () => {
    const nodes = Array.from({ length: 9 }, (_, i) => node(`n${i}`));
    const edges = Array.from({ length: 12 }, (_, i) => edge(`loop${String(i).padStart(2, "0")}`, "n4", "n4"));
    for (let i = 0; i < 12; i++) edges.push(edge(`pair${String(i).padStart(2, "0")}`, "n4", "n8"));
    const layout = layoutGraph({ nodes, edges });
    expect(layout.edges).toHaveLength(24);
    expectLinksClearOfOtherNodes(layout);
  });

  it("keeps every link clear for many different supplied and generated layouts", () => {
    let seed = 710;
    const next = (limit: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return Math.floor((seed / 2147483648) * limit);
    };
    let supplied = 0;
    for (let round = 0; round < 120; round++) {
      const count = 2 + next(24);
      const placed = round % 2 === 0;
      const nodes = Array.from({ length: count }, (_, i) =>
        node(`n${i}`, placed ? { x: (i % 5) * 95 + next(15), y: Math.floor(i / 5) * 64 + next(15) } : {}),
      );
      const edges = Array.from({ length: count * 2 }, (_, i) => edge(`e${i}`, `n${next(count)}`, `n${next(count)}`));
      const layout = layoutGraph({ nodes, edges });
      if (placed && layout.nodes[0].x === nodes.find((n) => n.id === layout.nodes[0].id)!.x) supplied++;
      expect(layout.edges).toHaveLength(edges.length);
      expectLinksClearOfOtherNodes(layout);
    }
    expect(supplied).toBeGreaterThan(10);
  });

  it("keeps duplicate edge ids in deterministic sorted order without dropping either edge", () => {
    const graph: GraphData = {
      nodes: [node("a"), node("b")],
      edges: [edge("same", "a", "b", "changed"), edge("same", "a", "b", "depends")],
    };
    const layout = layoutGraph(graph);
    expect(layout.edges).toHaveLength(2);
    expect(layout.edges.map((link) => link.type)).toEqual(["changed", "depends"]);
    expect(new Set(layout.edges.map((link) => link.path)).size).toBe(2);
    expect(
      layoutGraph({ nodes: [...graph.nodes].reverse(), edges: [...graph.edges].reverse() }),
    ).toEqual(layout);
  });
});

describe("visible labels and reading order", () => {
  it("keeps labels readable when zoomed out and inside the room between nodes", () => {
    expect(graphLabelSize(1, 240)).toEqual({ fontSize: 10, maxChars: 34, y: 31, charWidth: 6 });
    for (const scale of [0.9, 0.6, 0.41, 0.36]) {
      const size = graphLabelSize(scale, 240);
      expect(size.fontSize * scale).toBeGreaterThanOrEqual(8.99);
      expect(size.maxChars).toBeGreaterThanOrEqual(10);
      expect(size.maxChars * size.charWidth).toBeLessThan(240);
    }
    expect(graphLabelSize(0.1, 240).fontSize).toBe(25);
    expect(graphLabelSize(0.1, 40)).toEqual(graphLabelSize(1, 240));
    expect(graphLabelRoom(layoutGraph({ nodes: [node("a"), node("b"), node("c")], edges: [] }).nodes)).toBe(240);
    expect(graphLabelRoom([{ x: 0, y: 0 }, { x: 90, y: 50 }, { x: 10, y: 100 }])).toBe(80);
  });

  it("keeps labels below the focus ring and above the next row at every size", () => {
    const ringBottom = 20 + 2.5 / 2;
    for (const scale of [1, 0.6, 0.36, 0.1]) {
      const { y, fontSize } = graphLabelSize(scale, 240);
      expect(y - fontSize * 0.73 - LABEL_HALO_WIDTH / 2).toBeGreaterThan(ringBottom);
      expect(y + fontSize * 0.25 + LABEL_HALO_WIDTH / 2).toBeLessThan(96 - 20);
    }
  });

  it("shortens long paths in the middle while keeping the root and file name", () => {
    expect(shortenGraphLabel("src/app.ts")).toBe("src/app.ts");
    expect(shortenGraphLabel("src/components/graph-layout.ts", 24)).toBe("src/…/graph-layout.ts");
    const longPath = "src/components/features/very/deep/nested/path/graph-layout.ts";
    const shortened = shortenGraphLabel(longPath);
    expect(shortened.length).toBeLessThanOrEqual(MAX_LABEL_CHARS);
    expect(shortened).toContain("/…/");
    expect(shortened.startsWith("src/")).toBe(true);
    expect(shortened.endsWith("graph-layout.ts")).toBe(true);
    expect(shortened).not.toBe(longPath);
  });

  it("handles very long bare file names and tiny budgets without exceeding the limit", () => {
    const bare = shortenGraphLabel("AnExtremelyLongFileNameThatCannotFitOnOneRowAtAll.tsx");
    expect(bare.length).toBeLessThanOrEqual(MAX_LABEL_CHARS);
    expect(bare).toContain("…");
    expect(bare.endsWith(".tsx")).toBe(true);
    expect(shortenGraphLabel("a-very-long-file-name.ts", 12).length).toBeLessThanOrEqual(12);
    expect(shortenGraphLabel("abcdef", 1)).toBe("…");
    expect(shortenGraphLabel("short", 0)).toBe("");
  });

  it("never cuts a character in half and counts wide ones double", () => {
    const rocket = shortenGraphLabel("abcdefghijklmn🚀-customer-account-service.ts");
    expect(rocket.isWellFormed()).toBe(true);
    expect(graphLabelColumns(rocket)).toBeLessThanOrEqual(MAX_LABEL_CHARS);
    const tail = shortenGraphLabel("customer-account-service-file-🚀abcdefghijklmn.ts");
    expect(tail.isWellFormed()).toBe(true);

    expect(graphLabelColumns("漢字.ts")).toBe(7);
    const wide = shortenGraphLabel("顧客口座照合サービスの設定ファイルです.ts");
    expect(wide).toContain("…");
    expect(wide.endsWith(".ts")).toBe(true);
    expect(graphLabelColumns(wide)).toBeLessThanOrEqual(MAX_LABEL_CHARS);
    expect(graphLabelColumns(wide)).toBeGreaterThan(MAX_LABEL_CHARS - 4);
    expect(estimateGraphLabelWidth("漢字")).toBe(24);
    expect(graphLabelColumns("価格︐設定.ts")).toBe(13);
    expect(graphLabelColumns("価格\u2329設定.ts")).toBe(13);
    expect(graphLabelColumns("⌚⭐")).toBe(4);
    // A plain sign or digit that U+FE0F turns into an emoji.
    expect(graphLabelColumns("\u2764\uFE0F1\uFE0F\u20E3")).toBe(4);

    // An accent stays with its letter, and a joined emoji is one character.
    expect(shortenGraphLabel("漢abcdefghijkle\u0301-customer-account-service.ts")).not.toMatch(/e…/);
    expect(graphLabelColumns("e\u0301")).toBe(1);
    expect(graphLabelColumns("👩\u200d💻")).toBe(2);
    // A Tamil letter with a sign above, one with its own vowel sign, and a joined Devanagari pair.
    expect(graphLabelColumns("\u0BA8\u0BCD")).toBe(1);
    expect(graphLabelColumns("\u0BA8\u0BBF")).toBe(2);
    expect(graphLabelColumns("\u0915\u094D\u0937\u093F")).toBe(3);
  });

  it("leaves the full label untouched on the node for the accessible name and detail panel", () => {
    const full = "src/components/features/very/deep/nested/path/graph-layout.ts";
    const layout = layoutGraph({ nodes: [node("file:1", { label: full })], edges: [] });
    expect(layout.nodes[0].label).toBe(full);
    expect(shortenGraphLabel(layout.nodes[0].label)).not.toBe(full);
  });

  it("keeps shortened labels from overlapping neighbours at the layout's own spacing", () => {
    const nodes = Array.from({ length: 60 }, (_, i) =>
      node(`n${String(i).padStart(2, "0")}`, {
        label: `src/components/feature-${i}/nested/very-long-${i}-graph-layout.ts`,
      }),
    );
    const layout = layoutGraph({ nodes, edges: [] });
    const boxes = layout.nodes.map((placed) => {
      const visible = shortenGraphLabel(placed.label);
      const width = estimateGraphLabelWidth(visible);
      return {
        id: placed.id,
        x: placed.x,
        y: placed.y,
        left: placed.x - width / 2,
        right: placed.x + width / 2,
        top: placed.y + NODE_SHAPE_HALF + 2,
        bottom: placed.y + NODE_SHAPE_HALF + 2 + LABEL_HEIGHT,
      };
    });
    expect(Math.max(...boxes.map((box) => box.right - box.left))).toBeLessThan(240);
    for (const box of boxes) {
      for (const other of layout.nodes) {
        if (other.id === box.id) continue;
        const nodeLeft = other.x - NODE_SHAPE_HALF;
        const nodeRight = other.x + NODE_SHAPE_HALF;
        const nodeTop = other.y - NODE_SHAPE_HALF;
        const nodeBottom = other.y + NODE_SHAPE_HALF;
        const overlaps =
          box.left < nodeRight && box.right > nodeLeft && box.top < nodeBottom && box.bottom > nodeTop;
        expect(overlaps, `label ${box.id} overlapped node ${other.id}`).toBe(false);
      }
      for (const other of boxes) {
        if (other.id === box.id) continue;
        const overlaps =
          box.left < other.right && box.right > other.left && box.top < other.bottom && box.bottom > other.top;
        expect(overlaps, `label ${box.id} overlapped label ${other.id}`).toBe(false);
      }
    }
  });

  it("orders nodes top-to-bottom then left-to-right for Tab navigation", () => {
    const ordered = readingOrderNodes(layoutGraph(sevenNodeGraph()).nodes);
    const expected = [...ordered].sort((a, b) => a.y - b.y || a.x - b.x || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    expect(ordered).toEqual(expected);
    for (let index = 1; index < ordered.length; index++) {
      const previous = ordered[index - 1];
      const current = ordered[index];
      expect(previous.y < current.y || (previous.y === current.y && previous.x <= current.x)).toBe(true);
    }
  });
});
