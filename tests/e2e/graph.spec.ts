import { expect, test, type Locator, type Page, type Route } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import path from "node:path";

const AUTH_TOKEN = "synthetic-graph-browser-token";

interface WireNode {
  id: string;
  label: string;
  category: "file" | "change" | "ai" | "symbol" | "ledger_transaction" | "endpoint";
  risk_score: number;
  file_path: string;
  complexity: number;
  metadata?: Record<string, unknown>;
}

interface WireEdge {
  source: string;
  target: string;
  relation: "depends" | "changed" | "ai-edited" | "calls" | "affects";
  provenance_id?: string | null;
  confidence?: number | null;
}

interface WireGraph {
  nodes: WireNode[];
  edges: WireEdge[];
  truncated: boolean;
  notice?: string | null;
}

interface NodePosition {
  id: string;
  x: number;
  y: number;
}

interface Box {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  right: number;
  bottom: number;
}

interface ViewState {
  x: number;
  y: number;
  width: number;
  height: number;
  scale: number;
  centerX: number;
  centerY: number;
}

interface BrowserWatch {
  remote: Set<string>;
  pageErrors: string[];
  apiPaths: string[];
  graphRequests: Array<{ limit: string | null; signedIn: boolean }>;
}

let serverProcess: ChildProcess | null = null;
let serverOrigin = "";
const watchByPage = new WeakMap<Page, BrowserWatch>();

function wireNode(
  id: string,
  label: string,
  category: WireNode["category"] = "file",
  riskScore = 2,
): WireNode {
  return {
    id,
    label,
    category,
    risk_score: riskScore,
    file_path: label,
    complexity: 1,
  };
}

function wireEdge(
  source: string,
  target: string,
  relation: WireEdge["relation"],
  provenanceId: string,
): WireEdge {
  return { source, target, relation, provenance_id: provenanceId, confidence: 0.8 };
}

function sevenNodeGraph(): WireGraph {
  return {
    nodes: [
      wireNode("file:src/app.ts", "src/app.ts", "file", 2),
      wireNode("file:src/lib.ts", "src/lib.ts", "file", 8),
      wireNode("change:tx-1", "Update app", "change", 5),
      wireNode("file:README.md", "README.md", "file", 0),
      wireNode("file:package.json", "package.json", "file", 4),
      wireNode("ai:attribution-1", "AI Attribution", "ai", 1),
      wireNode("file:tsconfig.json", "tsconfig.json", "file", 2),
    ],
    edges: [
      wireEdge("change:tx-1", "file:src/app.ts", "changed", "prov-changed"),
      wireEdge("file:src/app.ts", "file:src/lib.ts", "depends", "prov-depends"),
    ],
    truncated: false,
  };
}

function longAndDuplicateGraph(): WireGraph {
  const longLabel = "src/components/features/graph/nested/GraphCanvasContainer.tsx";
  return {
    nodes: [
      wireNode(`file:${longLabel}`, longLabel),
      wireNode("file:index.ts", "index.ts"),
      wireNode("file:other/index.ts", "index.ts"),
      wireNode("file:src/packages/a/index.ts", "src/packages/a/index.ts"),
      wireNode("file:src/packages/b/index.ts", "src/packages/b/index.ts"),
    ],
    // The daemon can repeat a provenance_id; both edges must still be drawn.
    edges: [
      wireEdge(`file:${longLabel}`, "file:index.ts", "depends", "shared-provenance"),
      wireEdge("file:index.ts", "file:other/index.ts", "changed", "shared-provenance"),
    ],
    truncated: false,
  };
}

function disconnectedGraph(): WireGraph {
  return {
    nodes: [
      wireNode("a", "src/a.ts"),
      wireNode("b", "src/b.ts"),
      wireNode("c", "src/c.ts"),
      wireNode("d", "src/d.ts"),
      wireNode("e", "src/e.ts"),
    ],
    edges: [
      wireEdge("a", "b", "depends", "prov-ab"),
      wireEdge("c", "d", "changed", "prov-cd"),
    ],
    truncated: false,
  };
}

function cycleGraph(): WireGraph {
  const ids = ["a", "b", "c", "d", "e", "f"];
  const edges = ids.map((id, index) =>
    wireEdge(id, ids[(index + 1) % ids.length], "depends", `cycle-${index}`),
  );
  edges.push(wireEdge("a", "a", "ai-edited", "cycle-loop"));
  return {
    nodes: ids.map((id) => wireNode(id, `src/${id}.ts`)),
    edges,
    truncated: false,
  };
}

function emptyGraph(): WireGraph {
  return { nodes: [], edges: [], truncated: false };
}

function twoHundredGraph(): WireGraph {
  const nodes: WireNode[] = Array.from({ length: 200 }, (_, index) => {
    const label = `src/features/feature-${index}/deep/nested/File-${index}.tsx`;
    return wireNode(
      `file:n${String(index).padStart(3, "0")}`,
      label,
      index % 17 === 0 ? "ai" : index % 5 === 0 ? "change" : "file",
      index % 10,
    );
  });
  const edges: WireEdge[] = [];
  for (let index = 0; index < 199; index++) {
    edges.push(
      wireEdge(
        nodes[index].id,
        nodes[index + 1].id,
        "depends",
        `edge-${String(index).padStart(3, "0")}`,
      ),
    );
  }
  edges.push(wireEdge(nodes[199].id, nodes[0].id, "depends", "edge-199"));
  edges.push(wireEdge(nodes[100].id, nodes[50].id, "changed", "edge-200"));
  edges.push(wireEdge(nodes[150].id, nodes[20].id, "ai-edited", "edge-201"));
  return { nodes, edges, truncated: false };
}

test.beforeAll(async () => {
  const scriptPath = path.resolve(process.cwd(), "scripts", "serve-export.mjs");
  const outDir = path.resolve(process.cwd(), "out");
  serverProcess = spawn(process.execPath, [scriptPath, "--out", outDir, "--port", "0"], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  serverOrigin = await new Promise<string>((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      reject(new Error(`serve-export did not start in time: ${stderr}`));
    }, 15_000);
    serverProcess!.stdout?.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
      const match = /http:\/\/127\.0\.0\.1:\d+/.exec(stdout);
      if (match) {
        clearTimeout(timer);
        resolve(match[0]);
      }
    });
    serverProcess!.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    serverProcess!.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`serve-export exited with code ${code}: ${stderr}`));
    });
  });
});

test.afterAll(async () => {
  const proc = serverProcess;
  serverProcess = null;
  if (proc && !proc.killed) {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 1000);
      proc.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
      proc.kill();
    });
  }
});

test.afterEach(async ({ page }) => {
  const watch = watchByPage.get(page);
  if (!watch) return;
  expect(watch.pageErrors, "uncaught page errors").toEqual([]);
  expect([...watch.remote], "requests to another origin were attempted").toEqual([]);
});

async function fulfillJson(route: Route, body: unknown, status = 200) {
  await route.fulfill({
    status,
    contentType: "application/json",
    body: JSON.stringify(body),
  });
}

async function installNetworkWatch(
  page: Page,
  graph: WireGraph,
  options: {
    graphStatus?: number;
    graphReady?: Promise<void>;
    status?: Record<string, unknown>;
    changes?: unknown[];
  } = {},
): Promise<BrowserWatch> {
  const watch: BrowserWatch = {
    remote: new Set<string>(),
    pageErrors: [],
    apiPaths: [],
    graphRequests: [],
  };
  watchByPage.set(page, watch);
  page.on("pageerror", (error) => watch.pageErrors.push(error.message));
  page.on("request", (request) => {
    const url = new URL(request.url());
    if ((url.protocol === "http:" || url.protocol === "https:") && url.origin !== serverOrigin) {
      watch.remote.add(`${request.method()} ${url.href}`);
    }
  });

  await page.route(/^https?:\/\//, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== serverOrigin) {
      watch.remote.add(`${request.method()} ${url.href}`);
      await route.abort("blockedbyclient");
      return;
    }
    if (!url.pathname.startsWith("/api/")) {
      await route.continue();
      return;
    }
    watch.apiPaths.push(url.pathname);
    const signedIn = request.headers()["authorization"] === `Bearer ${AUTH_TOKEN}`;
    if (!signedIn) {
      await fulfillJson(route, { error: true, status: 401, message: "Unauthorized" }, 401);
      return;
    }
    switch (url.pathname) {
      case "/api/projects":
        await fulfillJson(route, [
          {
            id: "ledgerful",
            name: "ledgerful",
            path: "/workspace/ledgerful",
            status: "healthy",
            last_scan_at: "2026-12-21T10:00:00Z",
            health_score: 82,
            validation_warnings: [],
          },
        ]);
        return;
      case "/api/status":
        await fulfillJson(route, {
          index_ready: true,
          graph_ready: true,
          pending_transactions: 0,
          unaudited_drift: 0,
          embedding_model_reachable: true,
          completion_model_reachable: true,
          is_demo: false,
          ...options.status,
        });
        return;
      case "/api/changes":
        await fulfillJson(
          route,
          options.changes ?? { error: true, status: 404, message: "Not found" },
          options.changes ? 200 : 404,
        );
        return;
      case "/api/session":
        await fulfillJson(route, {
          id: "user-1",
          name: "Graph Tester",
          email: "graph@example.com",
          role: "admin",
        });
        return;
      case "/api/events":
        // Older daemon shape: SSE route absent, the app falls back to status polling.
        await fulfillJson(route, { error: true, status: 404, message: "Not found" }, 404);
        return;
      case "/api/knowledge-graph": {
        watch.graphRequests.push({ limit: url.searchParams.get("limit"), signedIn });
        await options.graphReady;
        if (options.graphStatus && options.graphStatus !== 200) {
          await fulfillJson(
            route,
            { error: true, status: options.graphStatus, message: "Graph unavailable" },
            options.graphStatus,
          );
          return;
        }
        await fulfillJson(route, graph);
        return;
      }
      default:
        await fulfillJson(route, { error: true, status: 404, message: "Not found" }, 404);
    }
  });
  return watch;
}

async function openGraph(
  page: Page,
  graph: WireGraph,
  options: { graphStatus?: number; expectedSource?: "live" | "mock" } = {},
): Promise<BrowserWatch> {
  const watch = await installNetworkWatch(page, graph, options);
  await page.goto(`${serverOrigin}/graph`);
  await expect(page.getByRole("heading", { name: "Sign in", exact: true })).toBeVisible();
  const tokenInput = page.getByPlaceholder("Auth token");
  await tokenInput.fill(AUTH_TOKEN);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByLabel(`Data source: ${options.expectedSource ?? "live"}`)).toBeVisible();
  return watch;
}

async function readNodePositions(page: Page): Promise<NodePosition[]> {
  return page.locator("[data-node-id]").evaluateAll((elements) =>
    elements.map((element) => {
      const transform = element.getAttribute("transform") ?? "";
      const match = /translate\(([^,]+),\s*([^)]+)\)/.exec(transform);
      return {
        id: element.getAttribute("data-node-id") ?? "",
        x: match ? Number(match[1]) : Number.NaN,
        y: match ? Number(match[2]) : Number.NaN,
      };
    }),
  );
}

async function readNodeBoxes(page: Page): Promise<Box[]> {
  return page.locator("[data-node-id]").evaluateAll((elements) =>
    elements.map((element) => {
      const rect = element.getBoundingClientRect();
      return {
        id: element.getAttribute("data-node-id") ?? "",
        x: rect.x,
        y: rect.y,
        width: rect.width,
        height: rect.height,
        right: rect.right,
        bottom: rect.bottom,
      };
    }),
  );
}

async function readLabelBoxes(page: Page): Promise<Box[]> {
  return page.locator("[data-node-label]").evaluateAll((elements) =>
    elements.map((element) => {
      const rect = element.getBoundingClientRect();
      return {
        id: element.getAttribute("data-node-label") ?? "",
        x: rect.x,
        y: rect.y,
        width: rect.width,
        height: rect.height,
        right: rect.right,
        bottom: rect.bottom,
      };
    }),
  );
}

async function readPathGeometry(page: Page) {
  return page.locator("path[data-edge-id]").evaluateAll((elements) =>
    elements.map((element) => {
      const pathElement = element as SVGPathElement;
      const length = pathElement.getTotalLength();
      const start = pathElement.getPointAtLength(0);
      const end = pathElement.getPointAtLength(length);
      return {
        id: pathElement.getAttribute("data-edge-id") ?? "",
        d: pathElement.getAttribute("d") ?? "",
        length,
        start: { x: start.x, y: start.y },
        end: { x: end.x, y: end.y },
      };
    }),
  );
}

/** Sign in on a page other than the graph, with a mocked API. */
async function openPage(
  page: Page,
  route: "/changes" | "/status",
  options: { status?: Record<string, unknown>; changes?: unknown[] },
) {
  await installNetworkWatch(page, emptyGraph(), options);
  await page.addInitScript(() => window.localStorage.setItem("ledgerful:onboarding-completed", "true"));
  await page.goto(`${serverOrigin}${route}`);
  await expect(page.getByRole("heading", { name: "Sign in", exact: true })).toBeVisible();
  await page.getByPlaceholder("Auth token").fill(AUTH_TOKEN);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByLabel("Data source: live")).toBeVisible();
}

/** Fifteen rows, so that the evidence panel opens below the window. */
function fifteenChanges() {
  const risks = ["HIGH", "MEDIUM", "LOW", "TRIVIAL", "UNKNOWN"];
  return Array.from({ length: 15 }, (_, index) => ({
    id: `change-${index}`,
    path: `src/file-${index}.ts`,
    summary: `Edit number ${index}.`,
    author: "Fixtures",
    timeAgo: "now",
    status: "Modified",
    risk: risks[index % risks.length],
    fileCount: 1,
    additions: 1,
    deletions: 0,
  }));
}

/** Contrast between a drawn border and the drawing area behind it. */
async function strokeContrast(shape: Locator): Promise<number> {
  return shape.evaluate((element) => {
    const luminance = (color: string) => {
      const context = document.createElement("canvas").getContext("2d")!;
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      const [r, g, b] = Array.from(context.getImageData(0, 0, 1, 1).data)
        .slice(0, 3)
        .map((value) => value / 255)
        .map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const area = element.closest('[role="group"]')!;
    const border = luminance(getComputedStyle(element).stroke);
    const behind = luminance(getComputedStyle(area).backgroundColor);
    return (Math.max(border, behind) + 0.05) / (Math.min(border, behind) + 0.05);
  });
}

async function readViewState(page: Page): Promise<ViewState> {
  const svg = page.locator('[role="group"][aria-label="Knowledge graph"] svg');
  // The drawing stays hidden until its area has been measured.
  await expect(svg).toBeVisible();
  const viewBox = await svg.getAttribute("viewBox");
  const box = await svg.boundingBox();
  if (!viewBox || !box || box.width <= 0 || box.height <= 0) {
    throw new Error("Graph viewBox is not available");
  }
  const parts = viewBox.trim().split(/\s+/).map(Number);
  return {
    x: parts[0],
    y: parts[1],
    width: parts[2],
    height: parts[3],
    scale: box.width / parts[2],
    centerX: parts[0] + parts[2] / 2,
    centerY: parts[1] + parts[3] / 2,
  };
}

function expectNoOverlap(a: Box, b: Box, label: string) {
  const overlapX = Math.min(a.right, b.right) - Math.max(a.x, b.x);
  const overlapY = Math.min(a.bottom, b.bottom) - Math.max(a.y, b.y);
  expect(
    overlapX > 0.5 && overlapY > 0.5,
    `${label}: ${a.id} (${a.x},${a.y},${a.width}x${a.height}) overlaps ${b.id} (${b.x},${b.y},${b.width}x${b.height})`,
  ).toBe(false);
}

async function expectLabelsDoNotOverlap(page: Page) {
  const labels = await readLabelBoxes(page);
  let overlap: string | null = null;
  for (let i = 0; i < labels.length && !overlap; i++) {
    for (let j = i + 1; j < labels.length; j++) {
      const a = labels[i];
      const b = labels[j];
      const overlapX = Math.min(a.right, b.right) - Math.max(a.x, b.x);
      const overlapY = Math.min(a.bottom, b.bottom) - Math.max(a.y, b.y);
      if (overlapX > 0.5 && overlapY > 0.5) {
        overlap = `${a.id} overlaps ${b.id}`;
        break;
      }
    }
  }
  expect(overlap, overlap ?? "").toBeNull();
}

async function expectGraphInsideCanvas(page: Page) {
  const canvas = await page.getByRole("group", { name: "Knowledge graph" }).boundingBox();
  expect(canvas).not.toBeNull();
  const links = await page.locator("path[data-edge-id]").evaluateAll((elements) =>
    elements.map((element) => {
      const { x, y, right, bottom } = element.getBoundingClientRect();
      return { id: `link ${element.getAttribute("data-edge-id")}`, x, y, right, bottom };
    }),
  );
  const boxes = [...(await readNodeBoxes(page)), ...(await readLabelBoxes(page)), ...links];
  for (const box of boxes) {
    expect(box.x, `${box.id} left of canvas`).toBeGreaterThanOrEqual(canvas!.x - 1);
    expect(box.y, `${box.id} above canvas`).toBeGreaterThanOrEqual(canvas!.y - 1);
    expect(box.right, `${box.id} right of canvas`).toBeLessThanOrEqual(canvas!.x + canvas!.width + 1);
    expect(box.bottom, `${box.id} below canvas`).toBeLessThanOrEqual(canvas!.y + canvas!.height + 1);
  }
}

async function expectControlsDoNotOverlap(page: Page, includeDetailPanel: boolean) {
  const viewport = page.viewportSize();
  expect(viewport).not.toBeNull();
  const controls = [
    { id: "search", locator: page.getByRole("searchbox", { name: "Search files and changes" }) },
    { id: "canvas-controls", locator: page.getByTestId("graph-controls") },
    { id: "legend", locator: page.getByRole("group", { name: "Graph legend" }) },
  ];
  if (includeDetailPanel) {
    controls.push({
      id: "detail-panel",
      locator: page.getByRole("complementary", { name: "Node Details" }),
    });
  }
  const boxes: Box[] = [];
  for (const item of controls) {
    await expect(item.locator).toBeVisible();
    const box = await item.locator.boundingBox();
    expect(box, `${item.id} must have a box`).not.toBeNull();
    expect(box!.x, `${item.id} left edge`).toBeGreaterThanOrEqual(-0.5);
    expect(box!.x + box!.width, `${item.id} right edge`).toBeLessThanOrEqual(viewport!.width + 0.5);
    boxes.push({ id: item.id, x: box!.x, y: box!.y, width: box!.width, height: box!.height, right: box!.x + box!.width, bottom: box!.y + box!.height });
  }
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      expectNoOverlap(boxes[i], boxes[j], "controls overlap");
    }
  }
}

function nodeShapeLocator(page: Page, nodeId: string) {
  return page.locator(`[data-node-id="${nodeId}"] [data-node-shape="true"]`);
}

async function nodeCentre(page: Page, nodeId: string) {
  const box = (await nodeShapeLocator(page, nodeId).boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** Drag the graph by its background until the centre of a node is at `target`. */
async function dragNodeTo(page: Page, nodeId: string, target: { x: number; y: number }) {
  const area = (await page.getByRole("group", { name: "Knowledge graph" }).boundingBox())!;
  const middle = { x: area.x + area.width / 2, y: area.y + area.height / 2 };
  for (let drag = 0; drag < 20; drag++) {
    const now = await nodeCentre(page, nodeId);
    const dx = Math.max(-200, Math.min(200, target.x - now.x));
    const dy = Math.max(-100, Math.min(100, target.y - now.y));
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1) break;
    await page.mouse.move(middle.x, middle.y);
    await page.mouse.down();
    // Pass the drag threshold first, also for a short last step.
    await page.mouse.move(middle.x + 20, middle.y + 20);
    await page.mouse.move(middle.x + dx, middle.y + dy);
    await page.mouse.up();
  }
  const end = await nodeCentre(page, nodeId);
  expect(Math.abs(end.x - target.x)).toBeLessThan(2);
  expect(Math.abs(end.y - target.y)).toBeLessThan(2);
}

test.describe("graph layout and controls", () => {
  test("draws a coordinate-free seven-node graph with distinct positions, live badge and two nonzero links at 1440px", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const graph = sevenNodeGraph();
    expect(JSON.stringify(graph)).not.toMatch(/"x"\s*:|"y"\s*:/);
    const watch = await openGraph(page, graph);
    expect(watch.graphRequests.length).toBeGreaterThan(0);
    for (const request of watch.graphRequests) {
      expect(request).toEqual({ limit: "200", signedIn: true });
    }
    expect(watch.apiPaths).toContain("/api/knowledge-graph");

    const badge = page.getByLabel("Data source: live");
    await expect(badge).toBeVisible();
    await expect(badge).toContainText("Live");
    await expect(page.getByRole("button", { name: "Sign in", exact: true })).toHaveCount(0);

    const positions = await readNodePositions(page);
    expect(positions).toHaveLength(7);
    for (const position of positions) {
      expect(Number.isFinite(position.x)).toBe(true);
      expect(Number.isFinite(position.y)).toBe(true);
    }
    expect(new Set(positions.map((position) => `${position.x},${position.y}`)).size).toBe(7);

    const paths = await readPathGeometry(page);
    expect(paths.map((path) => path.id).sort()).toEqual(["prov-changed", "prov-depends"]);
    const byId = new Map(positions.map((position) => [position.id, position]));
    const edgeLookup = new Map(graph.edges.map((edge) => [edge.provenance_id!, edge]));
    for (const link of paths) {
      expect(link.length).toBeGreaterThan(0);
      const wire = edgeLookup.get(link.id)!;
      const source = byId.get(wire.source)!;
      const target = byId.get(wire.target)!;
      expect(link.start.x).toBeCloseTo(source.x, 1);
      expect(link.start.y).toBeCloseTo(source.y, 1);
      expect(link.end.x).toBeCloseTo(target.x, 1);
      expect(link.end.y).toBeCloseTo(target.y, 1);
    }

    await expectGraphInsideCanvas(page);
    await expectLabelsDoNotOverlap(page);
    await expectControlsDoNotOverlap(page, false);
    await page.screenshot({ path: test.info().outputPath("seven-node-1440.png"), fullPage: true });

    await nodeShapeLocator(page, "change:tx-1").click();
    await expect(page.getByRole("complementary", { name: "Node Details" })).toBeVisible();
    await expectControlsDoNotOverlap(page, true);
  });

  test("fits the seven-node graph at 375px, keeps controls separate and saves the narrow screenshot", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await openGraph(page, sevenNodeGraph());
    await expect(page.getByLabel("Data source: live")).toBeVisible();
    const positions = await readNodePositions(page);
    expect(new Set(positions.map((position) => `${position.x},${position.y}`)).size).toBe(7);
    await expectGraphInsideCanvas(page);
    await expectLabelsDoNotOverlap(page);
    await expectControlsDoNotOverlap(page, false);
    const fontSizes = await page.locator("[data-node-label]").evaluateAll((elements) =>
      elements.map((element) => parseFloat(getComputedStyle(element).fontSize) * (element as SVGTextElement).getScreenCTM()!.a),
    );
    expect(fontSizes).toHaveLength(7);
    expect(Math.min(...fontSizes)).toBeGreaterThanOrEqual(8.9);
    await page.screenshot({ path: test.info().outputPath("seven-node-375.png"), fullPage: true });

    await nodeShapeLocator(page, "file:src/lib.ts").click();
    const panel = page.getByRole("complementary", { name: "Node Details" });
    await expect(panel).toBeVisible();
    await expect(panel.getByRole("heading", { name: "src/lib.ts", exact: true })).toBeVisible();
    await expectControlsDoNotOverlap(page, true);
    await expectLabelsDoNotOverlap(page);
  });

  test("shortens long labels in the middle while keeping full names accessible, and keeps duplicate names separate", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const graph = longAndDuplicateGraph();
    const watch = await openGraph(page, graph);
    const longLabel = graph.nodes[0].label;
    const longNodeButton = page.getByRole("button", { name: longLabel, exact: true });
    await expect(longNodeButton).toBeVisible();
    const visibleText = await page.locator(`[data-node-label="${graph.nodes[0].id}"]`).textContent();
    expect(visibleText).toContain("…");
    expect(visibleText!.length).toBeLessThanOrEqual(34);
    expect(visibleText!.startsWith("src/")).toBe(true);
    expect(visibleText!.endsWith("GraphCanvasContainer.tsx")).toBe(true);
    expect(visibleText).not.toBe(longLabel);

    await longNodeButton.locator('[data-node-shape="true"]').click();
    const panel = page.getByRole("complementary", { name: "Node Details" });
    await expect(panel.getByRole("heading", { name: longLabel, exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);

    const duplicateButtons = page.getByRole("button", { name: "index.ts", exact: true });
    await expect(duplicateButtons).toHaveCount(2);
    const positions = await readNodePositions(page);
    const duplicatePositions = positions.filter((position) => position.id === "file:index.ts" || position.id === "file:other/index.ts");
    expect(duplicatePositions).toHaveLength(2);
    expect(duplicatePositions[0].x !== duplicatePositions[1].x || duplicatePositions[0].y !== duplicatePositions[1].y).toBe(true);
    await page.locator('[data-node-id="file:other/index.ts"] [data-node-shape="true"]').click();
    await expect(panel.getByText("file:other/index.ts", { exact: true })).toBeVisible();

    const paths = await readPathGeometry(page);
    expect(paths.map((path) => path.id).sort()).toEqual(["shared-provenance", "shared-provenance#1"]);
    expect(paths.every((path) => path.length > 0)).toBe(true);
    expect(watch.remote.size).toBe(0);
  });

  test("lays out disconnected components and an isolated node without overlap", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openGraph(page, disconnectedGraph());
    const positions = await readNodePositions(page);
    expect(positions).toHaveLength(5);
    expect(new Set(positions.map((position) => `${position.x},${position.y}`)).size).toBe(5);
    const paths = await readPathGeometry(page);
    expect(paths.map((path) => path.id).sort()).toEqual(["prov-ab", "prov-cd"]);
    expect(paths.every((path) => path.length > 0)).toBe(true);
    await expectGraphInsideCanvas(page);
    await expectLabelsDoNotOverlap(page);
  });

  test("draws a cycle and a visible self link", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openGraph(page, cycleGraph());
    const positions = await readNodePositions(page);
    expect(positions).toHaveLength(6);
    expect(new Set(positions.map((position) => `${position.x},${position.y}`)).size).toBe(6);
    const paths = await readPathGeometry(page);
    expect(paths).toHaveLength(7);
    expect(paths.every((path) => path.length > 0)).toBe(true);
    const loop = paths.find((path) => path.id === "cycle-loop")!;
    expect(loop.d).toContain("C");
    const loopBox = await page.locator('[data-edge-id="cycle-loop"]').boundingBox();
    expect(loopBox).not.toBeNull();
    expect(loopBox!.width).toBeGreaterThan(10);
    expect(loopBox!.height).toBeGreaterThan(10);
    const nodeA = positions.find((position) => position.id === "a")!;
    expect(loop.start.x).toBeCloseTo(nodeA.x, 1);
    expect(loop.start.y).toBeCloseTo(nodeA.y, 1);
    expect(loop.end.x).toBeCloseTo(nodeA.x, 1);
    expect(loop.end.y).toBeCloseTo(nodeA.y, 1);
    await expectGraphInsideCanvas(page);
    await expectLabelsDoNotOverlap(page);
  });

  test("shows the live badge and a plain message for an empty graph", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openGraph(page, emptyGraph());
    await expect(page.getByLabel("Data source: live")).toBeVisible();
    await expect(page.locator("[data-node-id]")).toHaveCount(0);
    await expect(page.locator("path[data-edge-id]")).toHaveCount(0);
    await expect(page.getByText("No files or changes to show yet.", { exact: true })).toBeVisible();
    await expect(page.getByText("0 nodes · 0 edges", { exact: true })).toBeVisible();
    await expect(page.getByRole("searchbox", { name: "Search files and changes" })).toBeVisible();
  });

  test("labels sample fallback data as mock and never presents it as live", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openGraph(page, sevenNodeGraph(), { graphStatus: 500, expectedSource: "mock" });
    const badge = page.getByLabel("Data source: mock");
    await expect(badge).toBeVisible();
    await expect(badge).toContainText("Mock data");
    await expect(page.getByLabel("Data source: live")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "src/lib/auth.ts", exact: true })).toBeVisible();
  });

  for (const viewport of [
    { name: "1440", width: 1440, height: 900 },
    { name: "375", width: 375, height: 812 },
  ]) {
    test(`draws 200 nodes and 202 links fitted without overlap at ${viewport.name}px`, async ({ page }) => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await openGraph(page, twoHundredGraph());
      await expect(page.locator("[data-node-id]")).toHaveCount(200);
      const positions = await readNodePositions(page);
      expect(positions).toHaveLength(200);
      expect(new Set(positions.map((position) => `${position.x},${position.y}`)).size).toBe(200);
      const paths = await readPathGeometry(page);
      expect(paths).toHaveLength(202);
      expect(paths.every((path) => path.length > 0)).toBe(true);
      await expectGraphInsideCanvas(page);
      await expectLabelsDoNotOverlap(page);
      await expectControlsDoNotOverlap(page, false);
      await page.screenshot({
        path: test.info().outputPath(`graph-200-${viewport.name}.png`),
        fullPage: true,
      });
    });
  }

  test("a link that passes behind a grown label never runs through its letters", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    // The third and fourth node share a column, so their link leaves through the third node's label.
    const ids = ["a", "b", "c", "d"];
    await openGraph(page, {
      nodes: ids.map((id) => wireNode(id, `src/${id}/component.ts`)),
      edges: [
        wireEdge("a", "b", "depends", "first"),
        wireEdge("b", "c", "depends", "second"),
        wireEdge("c", "d", "depends", "across"),
      ],
      truncated: false,
    });
    await expect(page.locator('path[data-edge-id="across"]')).toHaveCount(1);
    const result = await page.locator('[data-node-label="c"]').evaluate((element) => {
      const label = element as SVGTextElement;
      const link = document.querySelector<SVGPathElement>('path[data-edge-id="across"]')!;
      const box = label.getBoundingClientRect();
      const matrix = link.getScreenCTM()!;
      const length = link.getTotalLength();
      const crosses = Array.from({ length: 200 }, (_, i) => link.getPointAtLength((length * i) / 199).matrixTransform(matrix))
        .some((point) => point.x > box.left && point.x < box.right && point.y > box.top && point.y < box.bottom);
      const style = getComputedStyle(label);
      return {
        crosses,
        labelDrawnAfterLink: Boolean(link.compareDocumentPosition(label) & Node.DOCUMENT_POSITION_FOLLOWING),
        outlineFirst: style.paintOrder.startsWith("stroke"),
        outlineWidth: parseFloat(style.strokeWidth),
        outline: style.stroke,
        canvas: getComputedStyle(label.ownerSVGElement!.parentElement!).backgroundColor,
      };
    });
    // The link must really pass behind this label, or the test proves nothing.
    expect(result.crosses).toBe(true);
    expect(result.labelDrawnAfterLink).toBe(true);
    expect(result.outlineFirst).toBe(true);
    expect(result.outlineWidth).toBeGreaterThanOrEqual(3);
    expect(result.outline).toBe(result.canvas);
    await page.screenshot({ path: test.info().outputPath("graph-link-behind-label.png"), fullPage: true });
  });

  test("refits on resize before interaction and keeps the reader's view after zoom", async ({ page }) => {
    await page.setViewportSize({ width: 1200, height: 800 });
    await openGraph(page, sevenNodeGraph());
    await expectGraphInsideCanvas(page);
    const initial = await readViewState(page);

    await page.setViewportSize({ width: 800, height: 650 });
    await expect.poll(async () => (await readViewState(page)).scale).not.toBeCloseTo(initial.scale, 4);
    await expectGraphInsideCanvas(page);
    const refitted = await readViewState(page);
    expect(refitted.scale).toBeLessThan(initial.scale);

    await page.getByRole("button", { name: "Zoom in" }).click();
    await page.getByRole("button", { name: "Zoom in" }).click();
    const moved = await readViewState(page);
    expect(moved.scale).toBeGreaterThan(refitted.scale);

    await page.setViewportSize({ width: 1000, height: 700 });
    await expect.poll(async () => {
      const current = await readViewState(page);
      return (
        Math.abs(current.scale - moved.scale) +
        Math.abs(current.centerX - moved.centerX) +
        Math.abs(current.centerY - moved.centerY)
      );
    }).toBeLessThan(0.05);
  });

  test("Reset fits the whole graph again at the current viewport", async ({ page }) => {
    await page.setViewportSize({ width: 1200, height: 800 });
    await openGraph(page, sevenNodeGraph());
    const initial = await readViewState(page);
    await page.getByRole("button", { name: "Zoom in" }).click();
    await page.getByRole("button", { name: "Zoom in" }).click();
    const zoomed = await readViewState(page);
    expect(zoomed.scale).toBeGreaterThan(initial.scale);

    await page.getByRole("button", { name: "Reset view" }).click();
    await expect.poll(async () => {
      const current = await readViewState(page);
      return (
        Math.abs(current.x - initial.x) +
        Math.abs(current.y - initial.y) +
        Math.abs(current.width - initial.width) +
        Math.abs(current.height - initial.height)
      );
    }).toBeLessThan(0.05);
    await expectGraphInsideCanvas(page);

    await page.setViewportSize({ width: 800, height: 650 });
    await expect.poll(async () => (await readViewState(page)).scale).toBeLessThan(initial.scale);
    await expectGraphInsideCanvas(page);
  });

  test("keeps the drawing area at its own height at every width", async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 600 });
    await openGraph(page, sevenNodeGraph());
    const canvas = page.getByRole("group", { name: "Knowledge graph" });
    for (const [width, tallest] of [[375, 320], [640, 420], [900, 420], [1023, 420]]) {
      await page.setViewportSize({ width, height: 600 });
      await expect.poll(async () => (await canvas.boundingBox())!.height).toBeLessThanOrEqual(tallest);
      expect((await canvas.boundingBox())!.height).toBeGreaterThan(200);
      await expectGraphInsideCanvas(page);
    }
  });

  test("draws a node without a risk level with a visible border", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openGraph(page, sevenNodeGraph());
    const ratio = await strokeContrast(nodeShapeLocator(page, "file:README.md"));
    expect(ratio).toBeGreaterThanOrEqual(3);
  });

  test("a search typed while the graph loads still clears back to the whole graph", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    let release = () => {};
    const graphReady = new Promise<void>((resolve) => {
      release = resolve;
    });
    await installNetworkWatch(page, twoHundredGraph(), { graphReady });
    await page.goto(`${serverOrigin}/graph`);
    await page.getByPlaceholder("Auth token").fill(AUTH_TOKEN);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page.getByText("Data source: loading", { exact: true })).toBeVisible();
    const search = page.getByRole("searchbox", { name: "Search files and changes" });
    await search.fill(twoHundredGraph().nodes[150].id);
    release();
    await expect.poll(async () => (await readViewState(page)).scale).toBeCloseTo(0.9, 2);
    await page.setViewportSize({ width: 1200, height: 800 });
    await expect(page.locator('[data-active-match="true"] [data-node-shape="true"]')).toBeInViewport();
    expect((await readViewState(page)).scale).toBeCloseTo(0.9, 2);
    await search.fill("");
    await expect.poll(async () => (await readViewState(page)).scale).toBeLessThan(0.5);
    await expectGraphInsideCanvas(page);
  });

  test("shows the kinds and links a real Engine answer holds and follows a link", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const change = wireNode("urn:tx:1", "2d3ad037-3754-4570-ad91-f2b2c42253c2", "ledger_transaction", 0);
    change.metadata = { summary: "Edit src/target.rs", reason: "The old answer was wrong" };
    await openGraph(page, {
      nodes: [
        wireNode("urn:file:target", "src/target.rs", "file", 0),
        wireNode("urn:symbol:first", "first", "symbol", 0),
        wireNode("urn:symbol:target", "target", "symbol", 0),
        wireNode("urn:endpoint:a", "GET /a", "endpoint", 0),
        change,
      ],
      edges: [
        wireEdge("urn:tx:1", "urn:file:target", "affects", "p1"),
        wireEdge("urn:symbol:first", "urn:symbol:target", "calls", "p2"),
      ],
      truncated: false,
    });
    const legend = page.getByRole("group", { name: "Graph legend" });
    await expect(legend).toContainText("Code symbol: hexagon");
    await expect(legend).toContainText("Other item: triangle");
    await expect(legend).not.toContainText("diamond");
    await page.getByRole("button", { name: "Edit src/target.rs", exact: true }).click();
    const panel = page.getByRole("complementary", { name: "Node Details" });
    await expect(panel).toContainText("Recorded change");
    await expect(panel).toContainText("The old answer was wrong");
    await expect(panel).toContainText("Not rated");
    await panel.getByRole("button", { name: "affects src/target.rs", exact: true }).click();
    await expect(page.locator('[data-node-id="urn:file:target"]')).toBeFocused();
    await expect(panel.getByRole("heading", { name: "src/target.rs" })).toBeVisible();
    await expect(panel.getByRole("button", { name: "Edit src/target.rs affects this", exact: true })).toBeVisible();
  });

  test("every link of a busy node can be listed and followed by keyboard", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const leaves = Array.from({ length: 45 }, (_, i) => `src/leaf-${String(i).padStart(2, "0")}.ts`);
    await openGraph(page, {
      nodes: [wireNode("hub", "src/hub.ts"), ...leaves.map((label) => wireNode(label, label))],
      edges: leaves.map((label) => wireEdge("hub", label, "depends", `to-${label}`)),
      truncated: false,
    });
    await page.locator('[data-node-id="hub"]').focus();
    await page.keyboard.press("Enter");
    const panel = page.getByRole("complementary", { name: "Node Details" });
    const links = panel.locator("#graph-node-links button");
    await expect(links).toHaveCount(20);
    const toggle = panel.getByRole("button", { name: "Show all 45 links" });
    await toggle.focus();
    await page.keyboard.press("Enter");
    await expect(links).toHaveCount(45);
    const fewer = panel.getByRole("button", { name: "Show fewer links" });
    await expect(fewer).toBeFocused();
    await expect(fewer).toHaveAttribute("aria-expanded", "true");
    for (const label of leaves) await expect(panel).toContainText(label);
    await links.last().focus();
    await page.keyboard.press("Enter");
    const followed = await page.evaluate(() => document.activeElement?.getAttribute("data-node-id"));
    expect(leaves).toContain(followed);
    await expect(panel.getByRole("heading", { name: followed!, exact: true })).toBeVisible();
    await expect(links).toHaveCount(1);
  });

  test("the down arrow moves from the search box to the match and Escape returns", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openGraph(page, sevenNodeGraph());
    const search = page.getByRole("searchbox", { name: "Search files and changes" });
    await search.fill("app");
    await search.press("Enter");
    const match = page.locator('[data-node-id="file:src/app.ts"]');
    await expect(match).toHaveAttribute("data-active-match", "true");
    await search.press("ArrowDown");
    await expect(match).toBeFocused();
    await page.keyboard.press("Enter");
    const panel = page.getByRole("complementary", { name: "Node Details" });
    await expect(panel).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
    await expect(match).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(search).toBeFocused();
    await expect(search).toHaveValue("app");
  });

  test("a search match in a large graph is shown at a readable size", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    const graph = twoHundredGraph();
    await openGraph(page, graph);
    const before = await readViewState(page);
    expect(before.scale).toBeLessThan(0.5);
    const target = graph.nodes[150];
    const search = page.getByRole("searchbox", { name: "Search files and changes" });
    await search.fill(target.id);
    await expect.poll(async () => (await readViewState(page)).scale).toBeCloseTo(0.9, 2);
    const area = (await page.getByRole("group", { name: "Knowledge graph" }).boundingBox())!;
    const shape = (await nodeShapeLocator(page, target.id).boundingBox())!;
    expect(shape.x).toBeGreaterThan(area.x);
    expect(shape.x + shape.width).toBeLessThan(area.x + area.width);
    expect(shape.y).toBeGreaterThan(area.y);
    expect(shape.y + shape.height).toBeLessThan(area.y + area.height);
    await search.fill("");
    await expect.poll(async () => (await readViewState(page)).scale).toBeCloseTo(before.scale, 5);
  });

  test("a finger scrolls the page until the reader zooms in, then moves the graph", async ({ browser }) => {
    const context = await browser.newContext({
      hasTouch: true,
      isMobile: true,
      viewport: { width: 375, height: 600 },
    });
    try {
      const page = await context.newPage();
      await openGraph(page, sevenNodeGraph());
      const area = page.getByRole("group", { name: "Knowledge graph" });
      await expect(area).toHaveCSS("touch-action", "auto");
      const session = await context.newCDPSession(page);
      const drag = async (dx: number, dy: number) => {
        const box = (await area.boundingBox())!;
        const x = box.x + box.width / 2;
        const y = box.y + box.height / 2;
        await session.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
        for (let step = 1; step <= 6; step++) {
          await session.send("Input.dispatchTouchEvent", {
            type: "touchMove",
            touchPoints: [{ x: x + step * dx, y: y + step * dy }],
          });
        }
        await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      };
      const areaTop = async () => (await area.boundingBox())!.y;
      const fitted = await readViewState(page);
      const topBefore = await areaTop();
      await drag(0, -15);
      await expect.poll(areaTop).toBeLessThan(topBefore - 20);
      await drag(10, 0);
      // The browser may take a finger drag over at any moment, so the page must refuse it by itself.
      await area.evaluate((element) => {
        const send = (target: EventTarget, type: string, clientX: number) =>
          target.dispatchEvent(
            new PointerEvent(type, { bubbles: true, pointerId: 77, pointerType: "touch", isPrimary: true, clientX, clientY: 300 }),
          );
        send(element, "pointerdown", 150);
        send(window, "pointermove", 190);
        send(window, "pointermove", 230);
        send(window, "pointerup", 230);
      });
      await page.waitForTimeout(100);
      expect(await readViewState(page)).toEqual(fitted);
      await page.getByRole("button", { name: "Zoom in" }).tap();
      await page.getByRole("button", { name: "Zoom in" }).tap();
      await expect(area).toHaveCSS("touch-action", "none");
      await area.scrollIntoViewIfNeeded();
      const before = await readViewState(page);
      await drag(10, 5);
      await expect.poll(async () => (await readViewState(page)).centerX).toBeLessThan(before.centerX - 10);
      await expect(page.locator('[data-node-id][aria-pressed="true"]')).toHaveCount(0);
      const watch = watchByPage.get(page)!;
      expect(watch.pageErrors, "uncaught page errors").toEqual([]);
      expect([...watch.remote], "requests to another origin were attempted").toEqual([]);
    } finally {
      await context.close();
    }
  });

  test("wheel zoom stops page scrolling and changes scale both ways", async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 600 });
    await openGraph(page, sevenNodeGraph());
    const canvas = page.getByRole("group", { name: "Knowledge graph" });
    const box = await canvas.boundingBox();
    expect(box).not.toBeNull();
    expect(await page.evaluate(() => document.documentElement.scrollHeight > window.innerHeight)).toBe(true);
    await page.evaluate(() => window.scrollTo(0, 0));
    const before = await readViewState(page);
    await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
    await page.mouse.wheel(0, -240);
    await expect.poll(async () => (await readViewState(page)).scale).toBeGreaterThan(before.scale);
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
    const zoomedIn = await readViewState(page);
    await page.mouse.wheel(0, 480);
    await expect.poll(async () => (await readViewState(page)).scale).toBeLessThan(zoomedIn.scale);
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
  });

  test("click selects without movement while drag pans and does not select", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openGraph(page, sevenNodeGraph());
    const shape = nodeShapeLocator(page, "file:src/app.ts");
    const node = page.locator('[data-node-id="file:src/app.ts"]');
    await shape.click();
    await expect(node).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("complementary", { name: "Node Details" })).toBeVisible();
    await shape.click();
    await expect(node).toHaveAttribute("aria-pressed", "false");
    await expect(page.getByRole("complementary", { name: "Node Details" })).toHaveCount(0);

    const before = await readViewState(page);
    const targetBox = await nodeShapeLocator(page, "file:src/lib.ts").boundingBox();
    expect(targetBox).not.toBeNull();
    const startX = targetBox!.x + targetBox!.width / 2;
    const startY = targetBox!.y + targetBox!.height / 2;
    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await page.mouse.move(startX + 90, startY + 30, { steps: 6 });
    await page.mouse.up();
    await expect(page.locator('[data-node-id="file:src/lib.ts"]')).toHaveAttribute("aria-pressed", "false");
    await expect(page.getByRole("complementary", { name: "Node Details" })).toHaveCount(0);
    await expect.poll(async () => (await readViewState(page)).x).not.toBeCloseTo(before.x, 3);
  });

  test("search highlights without filtering, steps with Enter and Shift+Enter, reports misses and restores the view on clear", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openGraph(page, sevenNodeGraph());
    const search = page.getByRole("searchbox", { name: "Search files and changes" });
    await expect(search).toBeVisible();
    const status = page.getByTestId("graph-search-status");

    for (let i = 0; i < 5; i++) {
      await page.getByRole("button", { name: "Zoom in" }).click();
    }
    const preSearchView = await readViewState(page);
    const changeNode = page.locator('[data-node-id="change:tx-1"]');
    const changeBoxBefore = await changeNode.boundingBox();
    const canvasBox = await page.getByRole("group", { name: "Knowledge graph" }).boundingBox();
    expect(changeBoxBefore).not.toBeNull();
    expect(canvasBox).not.toBeNull();
    expect(
      changeBoxBefore!.x + changeBoxBefore!.width < canvasBox!.x ||
        changeBoxBefore!.x > canvasBox!.x + canvasBox!.width,
      "first match should start outside the zoomed view",
    ).toBe(true);

    await search.fill("app");
    await expect(search).toBeFocused();
    await expect(page.locator("[data-node-id]")).toHaveCount(7);
    await expect(status).toHaveText("1 of 2 matches");
    await expect(page.locator('[data-node-id="change:tx-1"]')).toHaveAttribute("data-active-match", "true");
    await expect(page.locator('[data-node-id="file:src/app.ts"]')).toHaveAttribute("data-matched", "true");
    await expect(page.locator('[data-matched="true"]')).toHaveCount(2);

    await expect.poll(async () => {
      const box = await changeNode.boundingBox();
      const canvas = await page.getByRole("group", { name: "Knowledge graph" }).boundingBox();
      if (!box || !canvas) return false;
      return (
        box.x >= canvas.x - 1 &&
        box.y >= canvas.y - 1 &&
        box.x + box.width <= canvas.x + canvas.width + 1 &&
        box.y + box.height <= canvas.y + canvas.height + 1
      );
    }).toBe(true);
    const duringSearchView = await readViewState(page);
    expect(Math.abs(duringSearchView.x - preSearchView.x) + Math.abs(duringSearchView.y - preSearchView.y)).toBeGreaterThan(0.1);
    await expect(search).toBeFocused();

    await search.press("Enter");
    await expect(status).toHaveText("2 of 2 matches");
    await expect(page.locator('[data-node-id="file:src/app.ts"]')).toHaveAttribute("data-active-match", "true");
    await expect(search).toBeFocused();
    await search.press("Enter");
    await expect(status).toHaveText("1 of 2 matches");
    await search.press("Shift+Enter");
    await expect(status).toHaveText("2 of 2 matches");
    await expect(search).toBeFocused();

    await search.fill("APP");
    await expect(status).toHaveText("1 of 2 matches");
    await search.fill("tx-1");
    await expect(status).toHaveText("1 of 1 matches");
    await expect(page.locator('[data-node-id="change:tx-1"]')).toHaveAttribute("data-active-match", "true");

    await search.fill("abc");
    await expect(status).toHaveText('No node matches "abc"');
    await expect(page.locator("[data-node-id]")).toHaveCount(7);
    await expect(page.locator('[data-matched="true"]')).toHaveCount(0);
    await expect(search).toBeFocused();

    await search.fill("");
    await expect(status).toHaveText("");
    await expect(page.locator('[data-matched="true"]')).toHaveCount(0);
    await expect(search).toBeFocused();
    await expect.poll(async () => {
      const restored = await readViewState(page);
      return (
        Math.abs(restored.x - preSearchView.x) +
        Math.abs(restored.y - preSearchView.y) +
        Math.abs(restored.scale - preSearchView.scale)
      );
    }).toBeLessThan(0.05);
  });

  test("Tab follows reading order, Enter and Space select, focus is visible, and Escape closes details back to the node", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openGraph(page, sevenNodeGraph());
    const canvas = page.getByRole("group", { name: "Knowledge graph" });
    await canvas.focus();
    const positions = await readNodePositions(page);
    const readingOrder = [...positions]
      .sort((a, b) => a.y - b.y || a.x - b.x || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      .map((position) => position.id);
    expect(readingOrder).toHaveLength(7);

    for (const id of readingOrder) {
      await page.keyboard.press("Tab");
      const node = page.locator(`[data-node-id="${id}"]`);
      await expect(node).toBeFocused();
      const ring = node.locator('[data-focus-ring="true"]');
      await expect(ring).toHaveCount(1);
      expect(await strokeContrast(ring)).toBeGreaterThanOrEqual(3);
    }

    const first = page.locator(`[data-node-id="${readingOrder[0]}"]`);
    await first.focus();
    await page.keyboard.press("Enter");
    await expect(first).toHaveAttribute("aria-pressed", "true");
    const panel = page.getByRole("complementary", { name: "Node Details" });
    await expect(panel).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
    await expect(first).toBeFocused();
    await expect(first).toHaveAttribute("aria-pressed", "false");

    await page.keyboard.press("Space");
    await expect(first).toHaveAttribute("aria-pressed", "true");
    await expect(panel).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
    await expect(first).toBeFocused();
  });

  test("pan keys act only when the canvas has focus and a focused node outside the view is brought into view", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openGraph(page, sevenNodeGraph());
    const canvas = page.getByRole("group", { name: "Knowledge graph" });
    await canvas.focus();
    const beforePan = await readViewState(page);
    await page.keyboard.press("ArrowRight");
    await expect.poll(async () => (await readViewState(page)).x).toBeGreaterThan(beforePan.x + 1);
    expect((await readViewState(page)).scale).toBeCloseTo(beforePan.scale, 6);

    const node = page.locator('[data-node-id="file:src/app.ts"]');
    await node.focus();
    const beforeNodeKey = await readViewState(page);
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("+");
    await page.waitForTimeout(100);
    const afterNodeKey = await readViewState(page);
    expect(Math.abs(afterNodeKey.x - beforeNodeKey.x)).toBeLessThan(0.01);
    expect(Math.abs(afterNodeKey.scale - beforeNodeKey.scale)).toBeLessThan(0.001);

    await canvas.focus();
    const beforeZoomKey = await readViewState(page);
    await page.keyboard.press("+");
    await expect.poll(async () => (await readViewState(page)).scale).toBeGreaterThan(beforeZoomKey.scale);
    const afterZoomKey = await readViewState(page);
    expect(afterZoomKey.centerX).toBeCloseTo(beforeZoomKey.centerX, 4);
    expect(afterZoomKey.centerY).toBeCloseTo(beforeZoomKey.centerY, 4);

    for (let i = 0; i < 8; i++) {
      await page.getByRole("button", { name: "Zoom in" }).click();
    }
    const offscreen = page.locator('[data-node-id="change:tx-1"]');
    const offscreenBox = await offscreen.boundingBox();
    const canvasBox = await canvas.boundingBox();
    expect(offscreenBox).not.toBeNull();
    expect(canvasBox).not.toBeNull();
    const startsInside =
      offscreenBox!.x >= canvasBox!.x &&
      offscreenBox!.y >= canvasBox!.y &&
      offscreenBox!.x + offscreenBox!.width <= canvasBox!.x + canvasBox!.width &&
      offscreenBox!.y + offscreenBox!.height <= canvasBox!.y + canvasBox!.height;
    expect(startsInside).toBe(false);
    await offscreen.focus();
    await expect.poll(async () => {
      const box = await offscreen.boundingBox();
      const boxCanvas = await canvas.boundingBox();
      if (!box || !boxCanvas) return false;
      return (
        box.x >= boxCanvas.x - 1 &&
        box.y >= boxCanvas.y - 1 &&
        box.x + box.width <= boxCanvas.x + boxCanvas.width + 1 &&
        box.y + box.height <= boxCanvas.y + boxCanvas.height + 1
      );
    }).toBe(true);
    await expect(offscreen).toBeFocused();
  });

  test("a focused node at the edge stays in view when its details open", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openGraph(page, sevenNodeGraph());
    const canvas = page.getByRole("group", { name: "Knowledge graph" });
    const positions = await readNodePositions(page);
    const leftmost = [...positions].sort((a, b) => a.x - b.x || a.y - b.y)[0];
    const node = page.locator(`[data-node-id="${leftmost.id}"]`);
    const leftGap = async (locator: Locator) =>
      (await locator.boundingBox())!.x - (await canvas.boundingBox())!.x;
    // Pan until the node is close to the left edge, still inside it.
    await canvas.focus();
    for (let step = 0; step < 60 && (await leftGap(node)) > 80; step++) {
      const before = (await readViewState(page)).x;
      await page.keyboard.press("ArrowRight");
      await expect.poll(async () => (await readViewState(page)).x).toBeGreaterThan(before);
    }
    await node.focus();
    const before = await readViewState(page);
    const widthBefore = (await canvas.boundingBox())!.width;
    await page.keyboard.press("Enter");
    await expect(page.getByRole("complementary", { name: "Node Details" })).toBeVisible();
    await expect.poll(async () => (await canvas.boundingBox())!.width).toBeLessThan(widthBefore - 100);
    // The drawing has taken the new width at the reader's own zoom, so this is not the old view squeezed.
    await expect
      .poll(async () => {
        const width = (await canvas.boundingBox())!.width;
        return Math.abs((await readViewState(page)).width - width / before.scale);
      })
      .toBeLessThan(3 / before.scale);
    await expect(node).toBeFocused();
    const ring = node.locator('[data-focus-ring="true"]');
    await expect.poll(async () => leftGap(ring)).toBeGreaterThanOrEqual(-1);
    const box = (await ring.boundingBox())!;
    const area = (await canvas.boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(area.x + area.width + 1);
    expect(box.y).toBeGreaterThanOrEqual(area.y - 1);
    expect(box.y + box.height).toBeLessThanOrEqual(area.y + area.height + 1);
  });

  test("selecting a node with the keyboard does not stop the graph from fitting later sizes", async ({ page }) => {
    // Short names and a tall window: focus alone does not move the view, and the
    // width limits the fit, so opening the details changes it.
    await page.setViewportSize({ width: 1300, height: 1200 });
    const nodes = Array.from({ length: 120 }, (_, index) =>
      wireNode(`file:n${String(index).padStart(3, "0")}`, `n${index}`, "file", 1),
    );
    await openGraph(page, { nodes, edges: [], truncated: false });
    const canvas = page.getByRole("group", { name: "Knowledge graph" });
    const fitted = await readViewState(page);
    const positions = await readNodePositions(page);
    const leftmost = [...positions].sort((a, b) => a.x - b.x || a.y - b.y)[0];
    await page.locator(`[data-node-id="${leftmost.id}"]`).focus();
    expect(await readViewState(page)).toEqual(fitted);
    await page.keyboard.press("Enter");
    await expect(page.getByRole("complementary", { name: "Node Details" })).toBeVisible();
    await expect.poll(async () => (await readViewState(page)).scale).toBeLessThan(fitted.scale * 0.95);
    const withDetails = await readViewState(page);
    await canvas.focus();
    await page.setViewportSize({ width: 1100, height: 1200 });
    await expect.poll(async () => (await readViewState(page)).scale).toBeLessThan(withDetails.scale * 0.95);
    // The drawing has taken the new size; the old one squeezed would have a lower height.
    const drawn = (await canvas.locator("svg").first().boundingBox())!;
    await expect
      .poll(async () => {
        const view = await readViewState(page);
        return Math.abs(view.height * view.scale - drawn.height);
      })
      .toBeLessThan(3);
    await expect
      .poll(async () => {
        const view = await readViewState(page);
        return Math.abs(view.centerX - fitted.centerX) + Math.abs(view.centerY - fitted.centerY);
      })
      .toBeLessThan(1);
  });

  test("tabbing through a graph that fits by its height leaves every node in view", async ({ page }) => {
    await page.setViewportSize({ width: 1300, height: 800 });
    const nodes = Array.from({ length: 200 }, (_, index) =>
      wireNode(`file:n${String(index).padStart(3, "0")}`, `n${index}`, "file", 1),
    );
    await openGraph(page, { nodes, edges: [], truncated: true });
    const status = page.getByText("only part of the graph is shown, at most 200 nodes");
    await expect(status).toBeVisible();
    const fitted = await readViewState(page);
    const positions = await readNodePositions(page);
    const top = Math.min(...positions.map((node) => node.y));
    // The top row is closer to the edge than the room a hidden node gets.
    expect((top - fitted.y) * fitted.scale).toBeLessThan(64);
    const inOrder = [...positions].sort((a, b) => a.y - b.y || a.x - b.x);
    for (const node of [inOrder[0], inOrder[inOrder.length - 1]]) {
      const target = page.locator(`[data-node-id="${node.id}"]`);
      await target.focus();
      await expect(target.locator('[data-focus-ring="true"]')).toBeVisible();
      expect(await readViewState(page)).toEqual(fitted);
    }
    await expectGraphInsideCanvas(page);
  });

  test("narrowing the window keeps the match in view while the reader is in the search box", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openGraph(page, sevenNodeGraph());
    const search = page.getByRole("searchbox", { name: "Search files and changes" });
    await search.fill("tx-1");
    await expect(page.getByTestId("graph-search-status")).toHaveText("1 of 1 matches");
    const wide = await readViewState(page);
    const match = (await readNodePositions(page)).find((node) => node.id === "change:tx-1")!;
    // Off centre, so keeping only the centre would lose it.
    expect(Math.abs(match.x - wide.centerX)).toBeGreaterThan(200);
    await page.setViewportSize({ width: 375, height: 812 });
    await expect.poll(async () => (await readViewState(page)).width).toBeLessThan(wide.width * 0.7);
    await expect(search).toBeFocused();
    await expect
      .poll(async () => {
        const area = (await page.getByRole("group", { name: "Knowledge graph" }).boundingBox())!;
        const shape = (await nodeShapeLocator(page, "change:tx-1").boundingBox())!;
        return shape.x >= area.x && shape.x + shape.width <= area.x + area.width;
      })
      .toBe(true);
  });

  test("narrowing the window keeps the reader's own view after leaving the search box", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openGraph(page, sevenNodeGraph());
    await page.getByRole("searchbox", { name: "Search files and changes" }).fill("tx-1");
    await expect(page.getByTestId("graph-search-status")).toHaveText("1 of 1 matches");
    await page.getByRole("group", { name: "Knowledge graph" }).focus();
    for (let press = 0; press < 5; press++) await page.keyboard.press("ArrowRight");
    const wide = await readViewState(page);
    await page.setViewportSize({ width: 375, height: 812 });
    await expect.poll(async () => (await readViewState(page)).width).toBeLessThan(wide.width * 0.7);
    expect((await readViewState(page)).centerX).toBeCloseTo(wide.centerX, 0);
  });

  test("a mouse press does not move a node away before the click", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const graph = sevenNodeGraph();
    await openGraph(page, graph);
    const area = (await page.getByRole("group", { name: "Knowledge graph" }).boundingBox())!;
    const id = (await readNodePositions(page)).sort((a, b) => a.x - b.x || a.y - b.y)[0].id;
    const node = page.locator(`[data-node-id="${id}"]`);
    const centre = async () => {
      const box = (await nodeShapeLocator(page, id).boundingBox())!;
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    };
    // Drag the graph until this node is 15 px from the left edge, so that it is not whole.
    const start = await centre();
    const empty = { x: area.x + area.width - 12, y: area.y + 12 };
    await page.mouse.move(empty.x, empty.y);
    await page.mouse.down();
    await page.mouse.move(empty.x - (start.x - area.x - 15), empty.y, { steps: 4 });
    await page.mouse.up();
    const before = await centre();
    expect(Math.abs(before.x - area.x - 15)).toBeLessThan(2);

    await page.mouse.move(before.x, before.y);
    await page.mouse.down();
    await expect(node).toBeFocused();
    await expect(node.locator('[data-focus-ring="true"]')).toBeVisible();
    expect(await centre()).toEqual(before);
    await page.mouse.up();
    await expect(node).toHaveAttribute("aria-pressed", "true");
    // The click then brings the whole node into view.
    await expect
      .poll(async () => {
        const label = (await readLabelBoxes(page)).find((box) => box.id === id)!;
        const ring = (await node.locator('[data-focus-ring="true"]').boundingBox())!;
        return Math.min(label.x, ring.x) - area.x;
      })
      .toBeGreaterThanOrEqual(-1);
  });

  test("clicking a clipped node when zoomed in keeps the rest of it in view", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openGraph(page, sevenNodeGraph());
    const canvas = page.getByRole("group", { name: "Knowledge graph" });
    const id = "file:src/app.ts";
    const node = page.locator(`[data-node-id="${id}"]`);
    for (let press = 0; press < 9; press++) await page.getByRole("button", { name: "Zoom in" }).click();
    await node.focus();
    const area = (await canvas.boundingBox())!;
    const centre = () => nodeCentre(page, id);
    // The ring is cut at the left; the label fits above the bottom edge.
    await dragNodeTo(page, id, { x: area.x + 50, y: area.y + area.height - 200 });
    const before = await centre();

    await page.mouse.click(before.x, before.y);
    await expect(node).toHaveAttribute("aria-pressed", "true");
    const gaps = async () => {
      const box = (await canvas.boundingBox())!;
      const label = (await readLabelBoxes(page)).find((candidate) => candidate.id === id)!;
      const ring = (await node.locator('[data-focus-ring="true"]').boundingBox())!;
      return Math.min(
        Math.min(label.x, ring.x) - box.x,
        ring.y - box.y,
        box.x + box.width - Math.max(label.right, ring.x + ring.width),
        box.y + box.height - Math.max(label.bottom, ring.y + ring.height),
      );
    };
    // A node that had to move does not end up right at the edge.
    await expect.poll(gaps).toBeGreaterThanOrEqual(4);
    expect(Math.abs((await centre()).y - before.y)).toBeLessThan(1);
  });

  test("clicking a node in a low drawing area at full zoom keeps its whole ring in view", async ({ page }) => {
    // The ring is 425 px high at full zoom and the drawing area 428 px.
    await page.setViewportSize({ width: 1440, height: 839 });
    await openGraph(page, sevenNodeGraph());
    const canvas = page.getByRole("group", { name: "Knowledge graph" });
    const id = "file:src/app.ts";
    const node = page.locator(`[data-node-id="${id}"]`);
    await canvas.focus();
    for (let press = 0; press < 30 && (await readViewState(page)).scale < 9.99; press++) await page.keyboard.press("+");
    const scale = (await readViewState(page)).scale;
    expect(scale).toBeCloseTo(10, 1);
    await node.focus();
    const area = (await canvas.boundingBox())!;
    const ring = 21.25 * scale;
    expect(area.height).toBeGreaterThan(2 * ring);
    expect(area.height).toBeLessThan(2 * ring + 6);
    // The label is cut at the left, so the click has to move the node.
    await dragNodeTo(page, id, { x: area.x + 250, y: area.y + 220 });
    const before = await nodeCentre(page, id);
    await page.mouse.click(before.x, before.y);
    await expect(node).toHaveAttribute("aria-pressed", "true");
    await expect.poll(async () => (await nodeCentre(page, id)).x - before.x).toBeGreaterThan(10);
    const after = await nodeCentre(page, id);
    const now = (await canvas.boundingBox())!;
    expect(after.y - ring - now.y).toBeGreaterThanOrEqual(-1);
    expect(now.y + now.height - (after.y + ring)).toBeGreaterThanOrEqual(-1);
  });

  test("Enter brings the only match back after the reader moved the graph", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openGraph(page, sevenNodeGraph());
    const search = page.getByRole("searchbox", { name: "Search files and changes" });
    await search.fill("tx-1");
    await expect(page.getByTestId("graph-search-status")).toHaveText("1 of 1 matches");
    const canvas = page.getByRole("group", { name: "Knowledge graph" });
    const inView = async () => {
      const area = (await canvas.boundingBox())!;
      const at = await nodeCentre(page, "change:tx-1");
      return at.x > area.x && at.x < area.x + area.width;
    };
    await canvas.focus();
    for (let press = 0; press < 80 && (await inView()); press++) await page.keyboard.press("ArrowRight");
    expect(await inView()).toBe(false);
    await search.focus();
    expect(await inView()).toBe(false);
    await search.press("Enter");
    await expect.poll(inView).toBe(true);
    await expect(page.getByTestId("graph-search-status")).toHaveText("1 of 1 matches");
  });

  test("a resize leaves the fitted graph alone when a node with a long name has focus", async ({ page }) => {
    // The height limits the fit, so moving the first row in would push the last row out.
    await page.setViewportSize({ width: 1500, height: 1200 });
    const nodes = Array.from({ length: 23 }, (_, index) =>
      wireNode(
        `file:n${String(index).padStart(3, "0")}`,
        index === 0 ? "customerAccountReconciliationService.ts" : `n${index}`,
        "file",
        1,
      ),
    );
    await openGraph(page, { nodes, edges: [], truncated: false });
    const fitted = await readViewState(page);
    const first = page.locator('[data-node-id="file:n000"]');
    await first.focus();
    expect(await readViewState(page)).toEqual(fitted);
    await page.setViewportSize({ width: 1500, height: 850 });
    await expect.poll(async () => (await readViewState(page)).scale).toBeLessThan(fitted.scale * 0.95);
    await expect(first).toBeFocused();
    await expectGraphInsideCanvas(page);
    const resized = await readViewState(page);
    expect(Math.abs(resized.centerX - fitted.centerX) + Math.abs(resized.centerY - fitted.centerY)).toBeLessThan(1);
  });

  test("a resize keeps every node in view when the reader zoomed out and a node has focus", async ({ page }) => {
    await page.setViewportSize({ width: 1500, height: 1200 });
    const nodes = Array.from({ length: 23 }, (_, index) =>
      wireNode(
        `file:n${String(index).padStart(3, "0")}`,
        index === 0 ? "customerAccountReconciliationService.ts" : `n${index}`,
        "file",
        1,
      ),
    );
    await openGraph(page, { nodes, edges: [], truncated: false });
    const fitted = await readViewState(page);
    await page.getByRole("group", { name: "Knowledge graph" }).focus();
    for (let step = 0; step < 3; step++) await page.keyboard.press("-");
    await expect.poll(async () => (await readViewState(page)).scale).toBeLessThan(fitted.scale * 0.8);
    const first = page.locator('[data-node-id="file:n000"]');
    await first.focus();
    const zoomed = await readViewState(page);
    // The padded graph is 588 units high; leave just enough room for it at this zoom.
    const drawn = zoomed.height * zoomed.scale;
    await page.setViewportSize({ width: 1500, height: Math.round(1200 - (drawn - 588 * zoomed.scale)) });
    await expect.poll(async () => (await readViewState(page)).height).toBeLessThan(zoomed.height * 0.9);
    await expect(first).toBeFocused();
    expect((await readViewState(page)).scale).toBeCloseTo(zoomed.scale, 2);
    await expectGraphInsideCanvas(page);
  });

  test("a resize does not bring back a focused node the reader zoomed away from", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openGraph(page, {
      nodes: ["a.ts", "b.ts", "c.ts"].map((name) => wireNode(`file:${name}`, name, "file", 1)),
      edges: [],
      truncated: false,
    });
    const canvas = page.getByRole("group", { name: "Knowledge graph" });
    const target = nodeShapeLocator(page, "file:c.ts");
    await page.locator('[data-node-id="file:a.ts"]').focus();
    const box = (await target.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    const area = (await canvas.boundingBox())!;
    const focusedShape = nodeShapeLocator(page, "file:a.ts");
    for (let step = 0; step < 30 && (await focusedShape.boundingBox())!.x > area.x - 100; step++) {
      const before = (await readViewState(page)).scale;
      await page.mouse.wheel(0, -120);
      await expect.poll(async () => (await readViewState(page)).scale).toBeGreaterThan(before);
    }
    expect((await focusedShape.boundingBox())!.x).toBeLessThan(area.x - 90);
    await expect(page.locator('[data-node-id="file:a.ts"]')).toBeFocused();
    const zoomed = await readViewState(page);
    await page.setViewportSize({ width: 1200, height: 900 });
    await expect.poll(async () => (await readViewState(page)).width).toBeLessThan(zoomed.width - 5);
    expect(Math.abs((await readViewState(page)).centerX - zoomed.centerX)).toBeLessThan(1);
  });

  test("widening the window step by step does not pull the view to a focused node", async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 900 });
    await openGraph(page, {
      nodes: ["a.ts", "b.ts", "c.ts"].map((name) => wireNode(`file:${name}`, name, "file", 1)),
      edges: [],
      truncated: false,
    });
    const canvas = page.getByRole("group", { name: "Knowledge graph" });
    const focusedShape = nodeShapeLocator(page, "file:a.ts");
    // How far the centre of the focused node is inside the left edge.
    const inside = async () => {
      const shape = (await focusedShape.boundingBox())!;
      return shape.x + shape.width / 2 - (await canvas.boundingBox())!.x;
    };
    await page.locator('[data-node-id="file:a.ts"]').focus();
    const target = (await nodeShapeLocator(page, "file:c.ts").boundingBox())!;
    await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2);
    for (let step = 0; step < 30 && (await inside()) > 0; step++) {
      const before = (await readViewState(page)).scale;
      await page.mouse.wheel(0, -120);
      await expect.poll(async () => (await readViewState(page)).scale).toBeGreaterThan(before);
    }
    expect(await inside()).toBeLessThan(0);
    const zoomed = await readViewState(page);
    // Dragging the window wider brings the centre of the node just back into the area.
    for (let width = 920; width <= 1200 && (await inside()) < 15; width += 20) {
      const before = (await canvas.boundingBox())!.width;
      await page.setViewportSize({ width, height: 900 });
      await expect.poll(async () => (await canvas.boundingBox())!.width).toBeGreaterThan(before + 1);
      await expect
        .poll(async () => {
          const view = await readViewState(page);
          return Math.abs(view.width * zoomed.scale - (await canvas.boundingBox())!.width);
        })
        .toBeLessThan(3);
    }
    expect(await inside()).toBeGreaterThan(0);
    expect(Math.abs((await readViewState(page)).centerX - zoomed.centerX)).toBeLessThan(1);
  });

  test("clearing a search after a resize restores the reader's view around the same centre", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openGraph(page, sevenNodeGraph());
    const start = await readViewState(page);
    await page.getByRole("button", { name: "Zoom in" }).click();
    // Away from the middle of the graph, so a view around that middle is not the saved one.
    await page.getByRole("group", { name: "Knowledge graph" }).focus();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowDown");
    await expect.poll(async () => Math.abs((await readViewState(page)).centerX - start.centerX)).toBeGreaterThan(10);
    await expect.poll(async () => Math.abs((await readViewState(page)).centerY - start.centerY)).toBeGreaterThan(10);
    const saved = await readViewState(page);
    const search = page.getByRole("searchbox", { name: "Search files and changes" });
    await search.fill("tx-1");
    await expect(page.getByTestId("graph-search-status")).toHaveText("1 of 1 matches");
    await page.setViewportSize({ width: 375, height: 812 });
    await expect.poll(async () => (await readViewState(page)).width).toBeLessThan(saved.width * 0.7);
    // Look elsewhere during the search, so an untouched view is not the saved one.
    await page.getByRole("group", { name: "Knowledge graph" }).focus();
    const searched = await readViewState(page);
    for (let step = 0; step < 4; step++) await page.keyboard.press("ArrowLeft");
    await expect.poll(async () => Math.abs((await readViewState(page)).centerX - searched.centerX)).toBeGreaterThan(40);
    await expect.poll(async () => Math.abs((await readViewState(page)).centerX - saved.centerX)).toBeGreaterThan(20);
    for (let step = 0; step < 2; step++) await page.keyboard.press("+");
    await expect.poll(async () => (await readViewState(page)).scale).toBeGreaterThan(saved.scale * 1.1);
    await search.fill("");
    await expect.poll(async () => {
      const restored = await readViewState(page);
      return (
        Math.abs(restored.centerX - saved.centerX) +
        Math.abs(restored.centerY - saved.centerY) +
        Math.abs(restored.scale - saved.scale)
      );
    }).toBeLessThan(0.1);
  });

  test("Escape empties the search box first and only then closes the details", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openGraph(page, sevenNodeGraph());
    const node = page.locator('[data-node-id="file:src/app.ts"]');
    await node.focus();
    await page.keyboard.press("Enter");
    const panel = page.getByRole("complementary", { name: "Node Details" });
    await expect(panel).toBeVisible();

    const search = page.getByRole("searchbox", { name: "Search files and changes" });
    await search.fill("lib");
    await search.press("Escape");
    await expect(search).toHaveValue("");
    await expect(search).toBeFocused();
    await expect(panel).toBeVisible();

    await search.press("Escape");
    await expect(panel).toHaveCount(0);
    await expect(node).toBeFocused();
  });

  test("exposes accessible names, a labelled group instead of role application, and a legend that matches the drawing", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const graph = sevenNodeGraph();
    await openGraph(page, graph);
    await expect(page.getByRole("application")).toHaveCount(0);
    await expect(page.getByRole("group", { name: "Knowledge graph" })).toBeVisible();
    await expect(page.getByRole("searchbox", { name: "Search files and changes" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Zoom in", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Zoom out", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Reset view", exact: true })).toBeVisible();
    for (const node of graph.nodes) {
      const button = page.getByRole("button", { name: node.label, exact: true });
      await expect(button).toBeVisible();
      await expect(button).toHaveAttribute("aria-pressed", "false");
    }
    const panel = page.getByRole("complementary", { name: "Node Details" });
    await expect(panel).toHaveCount(0);
    const legend = page.getByRole("group", { name: "Graph legend" });
    await expect(legend).toBeVisible();
    await expect(legend).toContainText("File: circle");
    await expect(legend).toContainText("Change: rounded square");
    await expect(legend).toContainText("AI attribution: diamond");
    await expect(legend).toContainText("Solid line: code link, such as a call");
    await expect(legend).toContainText("Dashed line: affected by a change");
    await expect(legend).not.toContainText("hexagon");
    await expect(legend).not.toContainText("triangle");
    await nodeShapeLocator(page, "ai:attribution-1").click();
    await expect(panel.getByRole("button", { name: "Close details", exact: true })).toBeVisible();
    await panel.getByRole("button", { name: "Close details", exact: true }).click();
    await expect(panel).toHaveCount(0);
    await expect(page.locator('[data-node-id="ai:attribution-1"]')).toBeFocused();
  });
});

test.describe("true states and working controls", () => {
  test("the risk filter works by name, counts, and closes a filtered-away panel", async ({ page }) => {
    await openPage(page, "/changes", { changes: fifteenChanges() });
    const filter = page.getByRole("combobox", { name: "Filter by risk", exact: true });
    await expect(filter).toBeEnabled();
    await expect(filter.getByRole("option")).toHaveText(["All risks", "High and medium", "Low and trivial"]);
    const evidence = page.getByRole("button", { name: /^(View|Hide) evidence$/ });
    await expect(evidence).toHaveCount(15);
    await evidence.first().click();
    const panel = page.getByRole("region", { name: "Change evidence" });
    await expect(panel).toBeVisible();

    await filter.focus();
    await filter.selectOption({ label: "Low and trivial" });
    await expect(evidence).toHaveCount(6);
    await expect(page.getByRole("status").filter({ hasText: "6 of 15 changes" })).toBeVisible();
    await expect(panel).toHaveCount(0);
    await expect(filter).toBeFocused();

    await filter.selectOption({ label: "High and medium" });
    await expect(evidence).toHaveCount(6);
    await filter.selectOption({ label: "All risks" });
    await expect(evidence).toHaveCount(15);
  });

  test("an empty filter result says so", async ({ page }) => {
    await openPage(page, "/changes", { changes: fifteenChanges().slice(0, 1) });
    await page.getByRole("combobox", { name: "Filter by risk", exact: true }).selectOption({ label: "Low and trivial" });
    await expect(page.getByRole("cell", { name: "No changes match this risk filter.", exact: true })).toBeVisible();
    await expect(page.getByRole("status").filter({ hasText: "0 of 1 changes" })).toBeVisible();
  });

  for (const { motion, behavior } of [
    { motion: "no-preference", behavior: "smooth" },
    { motion: "reduce", behavior: "auto" },
  ] as const) {
    test(`opening evidence shows and focuses its heading (${motion} motion)`, async ({ page }) => {
      await page.emulateMedia({ reducedMotion: motion });
      await page.addInitScript(() => {
        const original = Element.prototype.scrollIntoView;
        Element.prototype.scrollIntoView = function (options) {
          if (typeof options === "object") document.body.dataset.scrollBehavior = options.behavior;
          original.call(this, options);
        };
      });
      await openPage(page, "/changes", { changes: fifteenChanges() });
      const trigger = page.getByRole("button", { name: /^(View|Hide) evidence$/ }).first();
      await trigger.focus();
      await trigger.press("Enter");
      const heading = page.getByRole("heading", { name: "Change evidence", exact: true });
      await expect(heading).toBeFocused();
      await expect(heading).toBeInViewport({ ratio: 1 });
      await expect(heading).toHaveCSS("outline-style", "solid");
      await expect(page.locator("body")).toHaveAttribute("data-scroll-behavior", behavior);
      await page.getByRole("button", { name: "Close evidence", exact: true }).click();
      await expect(trigger).toBeFocused();
      await expect(trigger).toBeInViewport();
    });
  }

  test("the status page names the service and shows choices as neutral", async ({ page }) => {
    await openPage(page, "/status", {
      status: {
        embedding_model_reachable: false,
        completion_model_reachable: false,
        embedding_state: "not_set",
        answers: { state: "cloud", name: "OpenRouter", key_missing: true },
      },
    });
    const embedding = page.getByRole("listitem").filter({ hasText: "Embedding model" });
    await expect(embedding.getByText("Not set up", { exact: true })).toBeVisible();
    await expect(embedding.getByText("info", { exact: true })).toHaveCount(0);
    const completion = page.getByRole("listitem").filter({ hasText: "Completion model" });
    await expect(completion.getByText("OpenRouter · API key or settings missing", { exact: true })).toBeVisible();
    await expect(completion.getByText("warning", { exact: true })).toBeVisible();
    await expect(page.getByText("unreachable", { exact: true })).toHaveCount(0);
  });

  test("the status page says Off", async ({ page }) => {
    await openPage(page, "/status", {
      status: { completion_model_reachable: false, answers: { state: "off", name: "", key_missing: false } },
    });
    const completion = page.getByRole("listitem").filter({ hasText: "Completion model" });
    await expect(completion.getByText("Off", { exact: true })).toBeVisible();
    await expect(completion.getByText("info", { exact: true })).toHaveCount(0);
  });

  test("the graph page shows the notice and a key for the border colours", async ({ page }) => {
    const notice = "The stored graph is out of date. Run ledgerful index to refresh it.";
    await openGraph(page, { ...sevenNodeGraph(), notice });
    await expect(page.getByRole("note")).toHaveText(notice);
    const legend = page.getByRole("group", { name: "Graph legend" });
    for (const text of [
      "Red border: high risk",
      "Amber border: medium risk",
      "Green border: low risk",
      "Gray border: not rated",
    ]) {
      await expect(legend.getByText(text, { exact: true })).toBeVisible();
    }
  });

  test("a complete graph of exactly 200 nodes is not called partial", async ({ page }) => {
    await openGraph(page, twoHundredGraph());
    await expect(page.getByText(/200 nodes · 202 edges/)).toBeVisible();
    await expect(page.getByText(/at most 200 nodes/)).toHaveCount(0);
  });
});
