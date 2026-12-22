import type { GraphData, GraphEdge, GraphNode } from "./types";

/** A node with layout coordinates always populated. */
export interface PositionedGraphNode extends GraphNode {
  x: number;
  y: number;
}

type EdgePathSegment =
  | { kind: "L"; x: number; y: number }
  | { kind: "Q"; cx: number; cy: number; x: number; y: number }
  | { kind: "C"; cx1: number; cy1: number; cx2: number; cy2: number; x: number; y: number };

/**
 * An edge resolved to its endpoints' coordinates and a drawable path.
 * `x1,y1` and `x2,y2` are always the endpoint node centres; `path` is the SVG
 * path that keeps clear of every other node's shape. Edges with missing
 * endpoints are omitted.
 */
interface PositionedGraphEdge extends GraphEdge {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  path: string;
  segments: EdgePathSegment[];
  curved: boolean;
}

/** Finite, padded view box around the laid-out nodes. */
export interface GraphLayoutBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
}

export interface GraphLayout {
  nodes: PositionedGraphNode[];
  edges: PositionedGraphEdge[];
  /** Links with no path clear of other nodes. They are never drawn, so the page must say so. */
  undrawnEdges: GraphEdge[];
  bounds: GraphLayoutBounds;
}

export interface GraphPoint {
  x: number;
  y: number;
}

interface Point {
  x: number;
  y: number;
}

interface Rect {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

const COL_GAP = 240; // horizontal room for a readable label
const ROW_GAP = 96;
const HORIZONTAL_PADDING = 180;
const VERTICAL_PADDING = 54;
/** Room for the line itself outside its centre. */
const LINK_PADDING = 12;
/** Bend points of curves between the same two nodes. The lines themselves end up half this far apart. */
const MIN_CURVE_GAP = 48;
/** Coordinates beyond this magnitude are treated as unusable so bounds stay finite and useful. */
const MAX_ABS_COORD = 1e9;

/**
 * Largest supplied layout, padding included, that still fits the smallest
 * drawing area (a phone 320 pixels wide) at the lowest zoom.
 */
const MAX_SUPPLIED_WIDTH = 2840;
const MAX_SUPPLIED_HEIGHT = 2700;

/** Node glyph size shared with the canvas and tests: circles r=12, change squares 24x24. */
export const NODE_SHAPE_HALF = 12;
/** Space kept between a drawn link and any other node's glyph. */
const LINK_CLEARANCE = 12;
const OBSTACLE_HALF = NODE_SHAPE_HALF + LINK_CLEARANCE;
const CORNER_RADIUS = 8;
const CURVE_SAMPLE_STEP = 2;
const LATTICE_MARGIN = 60;
const DRAG_AVOID_PENALTY = 10000;

/** Longest visible label in characters. At 10px monospace this stays under the 240px column gap. */
export const MAX_LABEL_CHARS = 34;
const LABEL_CHAR_WIDTH = 6;
export const LABEL_HEIGHT = 12;

const LABEL_ELLIPSIS = "…";

const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function compareNodes(a: GraphNode, b: GraphNode): number {
  return compareText(a.id, b.id) || compareText(a.label, b.label) || compareText(a.type, b.type);
}

function compareEdges(a: GraphEdge, b: GraphEdge): number {
  return (
    compareText(a.id, b.id) ||
    compareText(a.source, b.source) ||
    compareText(a.target, b.target) ||
    compareText(a.type, b.type)
  );
}

function isUsableCoord(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= MAX_ABS_COORD;
}

/**
 * Supplied coordinates are preserved only when they form a complete, non-overlapping layout.
 * Partial, malformed, extreme, duplicate or too widely spread coordinates fall back to generated positions.
 */
function suppliedPositions(nodes: GraphNode[]): Map<string, Point> | null {
  if (nodes.length === 0) return null;
  const positions = new Map<string, Point>();
  for (const node of nodes) {
    if (!isUsableCoord(node.x) || !isUsableCoord(node.y)) return null;
    if (positions.has(node.id)) return null;
    for (const point of positions.values()) {
      if (Math.abs(point.x - node.x) < 80 && Math.abs(point.y - node.y) < 48) return null;
    }
    positions.set(node.id, { x: node.x, y: node.y });
  }
  const bounds = makeBounds([...positions.values()]);
  return fitsLowestZoom(bounds) ? positions : null;
}

function fitsLowestZoom(bounds: GraphLayoutBounds): boolean {
  return bounds.width <= MAX_SUPPLIED_WIDTH && bounds.height <= MAX_SUPPLIED_HEIGHT;
}

function layoutComponent(ids: string[], edges: GraphEdge[]): Map<string, Point> {
  const out = new Map<string, Set<string>>(ids.map((id) => [id, new Set<string>()]));
  const preds = new Map<string, Set<string>>(ids.map((id) => [id, new Set<string>()]));
  const indegree = new Map<string, number>(ids.map((id) => [id, 0]));
  for (const edge of edges) {
    if (edge.source === edge.target) continue;
    const targets = out.get(edge.source)!;
    if (!targets.has(edge.target)) {
      targets.add(edge.target);
      preds.get(edge.target)!.add(edge.source);
      indegree.set(edge.target, indegree.get(edge.target)! + 1);
    }
  }

  // Longest-path layering for acyclic parts. Nodes ready together are processed by stable id.
  const layer = new Map<string, number>();
  const ready = ids.filter((id) => indegree.get(id) === 0);
  while (ready.length) {
    ready.sort(compareText);
    const id = ready.shift()!;
    const existingLayer = layer.get(id);
    const current = existingLayer === undefined ? 0 : existingLayer;
    layer.set(id, current);
    for (const next of [...out.get(id)!].sort(compareText)) {
      const nextLayer = layer.get(next);
      layer.set(next, Math.max(nextLayer === undefined ? 0 : nextLayer, current + 1));
      const remaining = indegree.get(next)! - 1;
      indegree.set(next, remaining);
      if (remaining === 0) ready.push(next);
    }
  }

  // Cyclic remainders: start each unreached group after any already-layered predecessors,
  // then walk outgoing edges deterministically. Back edges simply keep their existing layer.
  for (const start of ids) {
    if (layer.has(start)) continue;
    let base = 0;
    for (const pred of preds.get(start)!) {
      if (layer.has(pred)) base = Math.max(base, layer.get(pred)! + 1);
    }
    layer.set(start, base);
    const queue = [start];
    for (let i = 0; i < queue.length; i++) {
      const current = layer.get(queue[i])!;
      for (const next of [...out.get(queue[i])!].sort(compareText)) {
        if (!layer.has(next)) {
          layer.set(next, current + 1);
          queue.push(next);
        }
      }
    }
  }

  let maxLayer = 0;
  for (const value of layer.values()) maxLayer = Math.max(maxLayer, value);
  const columns: string[][] = Array.from({ length: maxLayer + 1 }, () => []);
  for (const id of ids) columns[layer.get(id)!].push(id); // ids are already sorted

  const positions = new Map<string, Point>();
  columns.forEach((column, x) => {
    column.forEach((id, row) => {
      positions.set(id, {
        x: x * COL_GAP,
        y: (row - (column.length - 1) / 2) * ROW_GAP,
      });
    });
  });
  return positions;
}

function autoPositions(ids: string[], edges: GraphEdge[]): Map<string, Point> {
  const neighbours = new Map<string, Set<string>>(ids.map((id) => [id, new Set<string>()]));
  for (const edge of edges) {
    if (edge.source === edge.target) continue;
    neighbours.get(edge.source)?.add(edge.target);
    neighbours.get(edge.target)?.add(edge.source);
  }

  const seen = new Set<string>();
  const components: string[][] = [];
  for (const id of ids) {
    if (seen.has(id)) continue;
    const component: string[] = [];
    const stack = [id];
    seen.add(id);
    while (stack.length) {
      const current = stack.pop()!;
      component.push(current);
      for (const next of neighbours.get(current) ?? []) {
        if (!seen.has(next)) {
          seen.add(next);
          stack.push(next);
        }
      }
    }
    component.sort(compareText);
    components.push(component);
  }

  // Keep each component together in relationship order, then snake across a
  // compact grid. Rows alternate direction so a long chain stays adjacent
  // at each wrap. Disconnected components share the same grid.
  const ordered: string[] = [];
  // Put connected groups before isolated nodes, retaining stable component order.
  components.sort((a, b) => Number(a.length === 1) - Number(b.length === 1));
  for (const component of components) {
    const members = new Set(component);
    const local = layoutComponent(
      component,
      edges.filter((edge) => members.has(edge.source) && members.has(edge.target)),
    );
    ordered.push(...component.sort((a, b) => {
      const pa = local.get(a)!;
      const pb = local.get(b)!;
      return pa.x - pb.x || pa.y - pb.y || compareText(a, b);
    }));
  }
  const cols = Math.min(ids.length, Math.max(3, Math.ceil(Math.sqrt(ids.length * 1.7 * ROW_GAP / COL_GAP))));
  const placed = new Map<string, Point>();
  ordered.forEach((id, index) => {
    const row = Math.floor(index / cols);
    const offset = index % cols;
    const col = row % 2 === 0 ? offset : cols - 1 - offset;
    placed.set(id, { x: col * COL_GAP, y: row * ROW_GAP });
  });
  return placed;
}

function makeBounds(points: Point[]): GraphLayoutBounds {
  if (!points.length) return { minX: 0, minY: 0, maxX: 0, maxY: 0, width: 0, height: 0 };
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const point of points) {
    minX = Math.min(minX, point.x);
    minY = Math.min(minY, point.y);
    maxX = Math.max(maxX, point.x);
    maxY = Math.max(maxY, point.y);
  }
  minX -= HORIZONTAL_PADDING;
  minY -= VERTICAL_PADDING;
  maxX += HORIZONTAL_PADDING;
  maxY += VERTICAL_PADDING;
  return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY };
}

/** Characters that take the room of two Latin letters: East Asian scripts, full-width forms and emoji, also a sign that U+FE0F turns into one. */
const WIDE_CHARACTER =
  /[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE10-\uFE19\uFE30-\uFE6F\uFF00-\uFF60\uFFE0-\uFFE6\u2329\u232A\uFE0F\u{16FE0}-\u{1B2FF}\u{1F000}-\u{1FAFF}\p{Emoji_Presentation}\u{20000}-\u{3FFFD}]/u;
const PLAIN_TEXT = /^[\x20-\x7E\u2026]*$/;

const graphemes =
  typeof Intl !== "undefined" && "Segmenter" in Intl ? new Intl.Segmenter("en", { granularity: "grapheme" }) : null;

/** What a reader sees as one character: a letter with its accents, or a whole emoji. Browsers without `Segmenter` get code points. */
function splitCharacters(text: string): string[] {
  if (!graphemes || PLAIN_TEXT.test(text)) return Array.from(text);
  return Array.from(graphemes.segment(text), (part) => part.segment);
}

/** Letters and vowel signs that take their own room: an Indic character can hold several, a letter with accents one. */
const LETTER_WITH_ROOM = /[\p{L}\p{Mc}]/gu;

function characterColumns(character: string): number {
  if (WIDE_CHARACTER.test(character)) return 2;
  return Math.max(1, character.match(LETTER_WITH_ROOM)?.length ?? 0);
}

/** The room a label takes, counted in Latin letters. */
export function graphLabelColumns(text: string): number {
  if (PLAIN_TEXT.test(text)) return text.length;
  return splitCharacters(text).reduce((columns, character) => columns + characterColumns(character), 0);
}

/** As many whole characters from the front as fit in `columns`. */
function takeColumns(characters: string[], columns: number): string[] {
  let used = 0;
  let count = 0;
  for (const character of characters) {
    used += graphLabelColumns(character);
    if (used > columns) break;
    count += 1;
  }
  return characters.slice(0, count);
}

/**
 * Shorten a long label in the middle so the root and file name stay readable:
 * `src/components/deep/graph-layout.ts` -> `src/…/graph-layout.ts`.
 * The full label is never changed on the node and remains the accessible name.
 */
export function shortenGraphLabel(label: string, maxChars: number = MAX_LABEL_CHARS): string {
  if (graphLabelColumns(label) <= maxChars) return label;
  if (maxChars <= 1) return LABEL_ELLIPSIS.slice(0, maxChars);

  const middleShorten = (text: string, width: number): string => {
    if (graphLabelColumns(text) <= width) return text;
    if (width <= 1) return LABEL_ELLIPSIS.slice(0, Math.max(0, width));
    const chars = width - 1;
    const start = Math.ceil(chars * 0.45);
    const end = chars - start;
    const characters = splitCharacters(text);
    const head = takeColumns(characters, start).join("").trimEnd();
    const tail = takeColumns(characters.reverse(), end).reverse().join("").trimStart();
    return `${head}${LABEL_ELLIPSIS}${tail}`;
  };

  if (label.includes("/")) {
    const parts = label.split("/").filter((part) => part.length > 0);
    const first = parts[0] ?? "";
    const last = parts[parts.length - 1] ?? "";

    // Keep the root segment and the file name: src/…/graph-layout.ts.
    const compact = `${first}/${LABEL_ELLIPSIS}/${last}`;
    if (first && last && graphLabelColumns(compact) <= maxChars) return compact;

    // If the root plus file name are too long together, shorten only the file name.
    const prefix = `${first}/${LABEL_ELLIPSIS}/`;
    if (first && last && graphLabelColumns(prefix) + 4 <= maxChars) {
      return `${prefix}${middleShorten(last, maxChars - graphLabelColumns(prefix))}`;
    }
  }

  return middleShorten(label, maxChars);
}

export function estimateGraphLabelWidth(visibleLabel: string): number {
  return graphLabelColumns(visibleLabel) * LABEL_CHAR_WIDTH;
}

const LABEL_FONT_SIZE = 10;
const MIN_LABEL_SCREEN_SIZE = 9;
const MAX_LABEL_GROWTH = 2.5;
const MIN_LABEL_CHARS = 10;
/** Nodes at least this far apart vertically cannot touch each other's largest label. */
const LABEL_ROW_REACH = 66;
/** Room below the node centre for the shape and its focus ring. */
const LABEL_TOP = 21;
/** Outline in the canvas color, so a link that passes behind a label never runs through its letters. */
export const LABEL_HALO_WIDTH = 3;

/** Horizontal room for a label: the smallest gap between two nodes close enough in height to collide. */
export function graphLabelRoom(nodes: ReadonlyArray<{ x: number; y: number }>): number {
  let room = COL_GAP;
  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      if (Math.abs(nodes[i].y - nodes[j].y) >= LABEL_ROW_REACH) continue;
      room = Math.min(room, Math.abs(nodes[i].x - nodes[j].x));
    }
  }
  return room;
}

export interface GraphLabelSize {
  fontSize: number;
  maxChars: number;
  /** Baseline below the node centre. */
  y: number;
  charWidth: number;
}

/**
 * Grows labels as the view zooms out so they stay readable on a small screen,
 * and shortens them to the room between nodes so they never collide.
 */
export function graphLabelSize(scale: number, room: number): GraphLabelSize {
  const wanted = scale > 0 ? MIN_LABEL_SCREEN_SIZE / (LABEL_FONT_SIZE * scale) : 1;
  const usable = room - 8;
  const growth = Math.max(1, Math.min(wanted, MAX_LABEL_GROWTH, usable / (MIN_LABEL_CHARS * LABEL_CHAR_WIDTH)));
  const charWidth = LABEL_CHAR_WIDTH * growth;
  return {
    fontSize: LABEL_FONT_SIZE * growth,
    maxChars: growth > 1 ? Math.min(MAX_LABEL_CHARS, Math.floor(usable / charWidth)) : MAX_LABEL_CHARS,
    y: LABEL_TOP + LABEL_FONT_SIZE * growth,
    charWidth,
  };
}

/**
 * Visual reading order for keyboard Tab: top to bottom, then left to right,
 * with stable id tie-breaks for nodes sharing a position.
 */
export function readingOrderNodes<T extends { id: string; x: number; y: number }>(nodes: readonly T[]): T[] {
  return [...nodes].sort((a, b) => a.y - b.y || a.x - b.x || compareText(a.id, b.id));
}

// ---------------------------------------------------------------------------
// Link routing: keep every drawn link clear of every other node's glyph.
// ---------------------------------------------------------------------------

function segmentIntersectsRect(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  rect: Rect,
): boolean {
  const dx = bx - ax;
  const dy = by - ay;
  let t0 = 0;
  let t1 = 1;
  // Liang-Barsky against the closed rectangle.
  const p = [-dx, dx, -dy, dy];
  const q = [ax - rect.x1, rect.x2 - ax, ay - rect.y1, rect.y2 - ay];
  for (let i = 0; i < 4; i++) {
    if (p[i] === 0) {
      if (q[i] < 0) return false;
    } else {
      const r = q[i] / p[i];
      if (p[i] < 0) {
        if (r > t1) return false;
        if (r > t0) t0 = r;
      } else {
        if (r < t0) return false;
        if (r < t1) t1 = r;
      }
    }
  }
  return t0 <= t1;
}

function obstaclesFor(nodes: PositionedGraphNode[], sourceId: string, targetId: string): Rect[] {
  const rects: Rect[] = [];
  for (const node of nodes) {
    if (node.id === sourceId || node.id === targetId) continue;
    rects.push({
      x1: node.x - OBSTACLE_HALF,
      y1: node.y - OBSTACLE_HALF,
      x2: node.x + OBSTACLE_HALF,
      y2: node.y + OBSTACLE_HALF,
    });
  }
  return rects;
}

function segmentClearsRect(ax: number, ay: number, bx: number, by: number, rect: Rect): boolean {
  const minX = Math.min(ax, bx);
  const maxX = Math.max(ax, bx);
  const minY = Math.min(ay, by);
  const maxY = Math.max(ay, by);
  if (maxX < rect.x1 || minX > rect.x2 || maxY < rect.y1 || minY > rect.y2) return true;
  return !segmentIntersectsRect(ax, ay, bx, by, rect);
}

function segmentClearsObstacles(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  obstacles: Rect[],
): boolean {
  for (const rect of obstacles) {
    if (!segmentClearsRect(ax, ay, bx, by, rect)) return false;
  }
  return true;
}

function pointClearsObstacles(x: number, y: number, obstacles: Rect[]): boolean {
  for (const rect of obstacles) {
    if (x >= rect.x1 && x <= rect.x2 && y >= rect.y1 && y <= rect.y2) return false;
  }
  return true;
}

function quadraticPoint(p0: Point, control: Point, p2: Point, t: number): Point {
  const mt = 1 - t;
  return {
    x: mt * mt * p0.x + 2 * mt * t * control.x + t * t * p2.x,
    y: mt * mt * p0.y + 2 * mt * t * control.y + t * t * p2.y,
  };
}

function cubicPoint(p0: Point, c1: Point, c2: Point, p3: Point, t: number): Point {
  const mt = 1 - t;
  const a = mt * mt * mt;
  const b = 3 * mt * mt * t;
  const c = 3 * mt * t * t;
  const d = t * t * t;
  return {
    x: a * p0.x + b * c1.x + c * c2.x + d * p3.x,
    y: a * p0.y + b * c1.y + c * c2.y + d * p3.y,
  };
}

function quadraticClears(
  x1: number,
  y1: number,
  cx: number,
  cy: number,
  x2: number,
  y2: number,
  obstacles: Rect[],
): boolean {
  const approxLength =
    Math.hypot(cx - x1, cy - y1) + Math.hypot(x2 - cx, y2 - cy);
  const samples = Math.max(16, Math.ceil(approxLength / CURVE_SAMPLE_STEP));
  const p0 = { x: x1, y: y1 };
  const control = { x: cx, y: cy };
  const p2 = { x: x2, y: y2 };
  for (let i = 0; i <= samples; i++) {
    const point = quadraticPoint(p0, control, p2, i / samples);
    if (!pointClearsObstacles(point.x, point.y, obstacles)) return false;
  }
  return true;
}

function tryQuadraticRoute(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  obstacles: Rect[],
  preferredSigns: readonly number[] = [1, -1],
  minOffset = 36,
  usedControls: Point[] = [],
): EdgePathSegment[] | null {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const length = Math.hypot(dx, dy);
  if (length === 0) return null;
  const nx = -dy / length;
  const ny = dx / length;
  const midX = (x1 + x2) / 2;
  const midY = (y1 + y2) / 2;
  const offsets = [minOffset, 64, 100, 152, 224, 320, 460, 640];
  for (const magnitude of offsets) {
    for (const sign of preferredSigns) {
      const cx = midX + nx * magnitude * sign;
      const cy = midY + ny * magnitude * sign;
      if (usedControls.some((used) => Math.hypot(used.x - cx, used.y - cy) < MIN_CURVE_GAP)) continue;
      if (!quadraticClears(x1, y1, cx, cy, x2, y2, obstacles)) continue;
      usedControls.push({ x: cx, y: cy });
      return [{ kind: "Q", cx, cy, x: x2, y: y2 }];
    }
  }
  return null;
}

interface Lattice {
  xs: number[];
  ys: number[];
  nx: number;
  ny: number;
  xIndex: Map<number, number>;
  yIndex: Map<number, number>;
  /**
   * Precomputed node ids that each elementary lattice segment passes through
   * (expanded by the link clearance).
   */
  segmentHits: Map<string, string[]>;
}

/** Which nodes each stretch of the grid touches. Looks only at the stretches near each node. */
function buildSegmentHits(lattice: Lattice, nodes: PositionedGraphNode[]): Map<string, string[]> {
  const hits = new Map<string, string[]>();
  const { xs, ys } = lattice;
  const add = (key: string, id: string) => {
    const ids = hits.get(key);
    if (ids) ids.push(id);
    else hits.set(key, [id]);
  };
  const linesWithin = (lines: number[], centre: number) =>
    lines.flatMap((line, index) => (Math.abs(line - centre) <= OBSTACLE_HALF ? [index] : []));
  const gapsTouching = (lines: number[], centre: number) =>
    lines.flatMap((line, index) =>
      index + 1 < lines.length && line <= centre + OBSTACLE_HALF && lines[index + 1] >= centre - OBSTACLE_HALF
        ? [index]
        : [],
    );
  for (const node of nodes) {
    const rows = linesWithin(ys, node.y);
    const columns = linesWithin(xs, node.x);
    for (const ix of gapsTouching(xs, node.x)) for (const iy of rows) add(horizontalKey(iy, ix), node.id);
    for (const iy of gapsTouching(ys, node.y)) for (const ix of columns) add(verticalKey(iy, ix), node.id);
  }
  return hits;
}

function uniqueSorted(values: number[]): number[] {
  return [...new Set(values)].sort((a, b) => a - b);
}

function buildLattice(nodes: PositionedGraphNode[]): Lattice {
  const xsRaw = uniqueSorted(nodes.map((node) => node.x));
  const ysRaw = uniqueSorted(nodes.map((node) => node.y));
  const xs: number[] = [];
  const ys: number[] = [];
  if (xsRaw.length > 0) {
    xs.push(xsRaw[0] - LATTICE_MARGIN);
    for (let i = 0; i < xsRaw.length; i++) {
      xs.push(xsRaw[i]);
      if (i + 1 < xsRaw.length) xs.push((xsRaw[i] + xsRaw[i + 1]) / 2);
    }
    xs.push(xsRaw[xsRaw.length - 1] + LATTICE_MARGIN);
    ys.push(ysRaw[0] - LATTICE_MARGIN);
    for (let i = 0; i < ysRaw.length; i++) {
      ys.push(ysRaw[i]);
      if (i + 1 < ysRaw.length) ys.push((ysRaw[i] + ysRaw[i + 1]) / 2);
    }
    ys.push(ysRaw[ysRaw.length - 1] + LATTICE_MARGIN);
  }
  const cleanXs = uniqueSorted(xs);
  const cleanYs = uniqueSorted(ys);
  const xIndex = new Map<number, number>();
  cleanXs.forEach((value, index) => xIndex.set(value, index));
  const yIndex = new Map<number, number>();
  cleanYs.forEach((value, index) => yIndex.set(value, index));
  const lattice = { xs: cleanXs, ys: cleanYs, nx: cleanXs.length, ny: cleanYs.length, xIndex, yIndex, segmentHits: new Map() };
  return { ...lattice, segmentHits: buildSegmentHits(lattice, nodes) };
}

interface HeapEntry {
  index: number;
  priority: number;
}

class MinHeap {
  private entries: HeapEntry[] = [];

  get size(): number {
    return this.entries.length;
  }

  push(entry: HeapEntry): void {
    const entries = this.entries;
    entries.push(entry);
    let index = entries.length - 1;
    while (index > 0) {
      const parent = (index - 1) >> 1;
      if (entries[parent].priority <= entries[index].priority) break;
      [entries[parent], entries[index]] = [entries[index], entries[parent]];
      index = parent;
    }
  }

  pop(): HeapEntry | undefined {
    const entries = this.entries;
    if (entries.length === 0) return undefined;
    const top = entries[0];
    const last = entries.pop()!;
    if (entries.length > 0) {
      entries[0] = last;
      let index = 0;
      for (;;) {
        const left = index * 2 + 1;
        const right = left + 1;
        let smallest = index;
        if (left < entries.length && entries[left].priority < entries[smallest].priority) smallest = left;
        if (right < entries.length && entries[right].priority < entries[smallest].priority) smallest = right;
        if (smallest === index) break;
        [entries[smallest], entries[index]] = [entries[index], entries[smallest]];
        index = smallest;
      }
    }
    return top;
  }
}

interface LatticeRoute {
  points: Point[];
  keys: Set<string>;
}

function horizontalKey(iy: number, ix: number): string {
  return `h:${iy}:${ix}`;
}

function verticalKey(iy: number, ix: number): string {
  return `v:${iy}:${ix}`;
}

function routeOnLattice(
  source: PositionedGraphNode,
  target: PositionedGraphNode,
  lattice: Lattice,
  avoid: Set<string>,
): LatticeRoute | null {
  const startIx = lattice.xIndex.get(source.x);
  const startIy = lattice.yIndex.get(source.y);
  const goalIx = lattice.xIndex.get(target.x);
  const goalIy = lattice.yIndex.get(target.y);
  if (startIx === undefined || startIy === undefined || goalIx === undefined || goalIy === undefined) {
    return null;
  }
  const { xs, ys, nx, ny } = lattice;
  const total = nx * ny;
  const start = startIy * nx + startIx;
  const goal = goalIy * nx + goalIx;
  if (start === goal) return null;

  const gScore = new Float64Array(total).fill(Infinity);
  const cameFrom = new Int32Array(total).fill(-1);
  const closed = new Uint8Array(total);
  const heap = new MinHeap();
  gScore[start] = 0;
  heap.push({ index: start, priority: 0 });

  const heuristic = (index: number): number => {
    const ix = index % nx;
    const iy = (index - ix) / nx;
    return Math.abs(xs[ix] - xs[goalIx]) + Math.abs(ys[iy] - ys[goalIy]);
  };

  while (heap.size > 0) {
    const current = heap.pop()!;
    if (closed[current.index]) continue;
    closed[current.index] = 1;
    if (current.index === goal) break;

    const ix = current.index % nx;
    const iy = (current.index - ix) / nx;
    const cx = xs[ix];
    const cy = ys[iy];

    const neighbours: Array<[number, number, number, string]> = [];
    if (ix > 0) neighbours.push([ix - 1, iy, cx - xs[ix - 1], horizontalKey(iy, ix - 1)]);
    if (ix + 1 < nx) neighbours.push([ix + 1, iy, xs[ix + 1] - cx, horizontalKey(iy, ix)]);
    if (iy > 0) neighbours.push([ix, iy - 1, cy - ys[iy - 1], verticalKey(iy - 1, ix)]);
    if (iy + 1 < ny) neighbours.push([ix, iy + 1, ys[iy + 1] - cy, verticalKey(iy, ix)]);

    for (const [nix, niy, stepLength, key] of neighbours) {
      const neighbour = niy * nx + nix;
      if (closed[neighbour]) continue;
      const hitIds = lattice.segmentHits.get(key);
      if (hitIds && hitIds.some((id) => id !== source.id && id !== target.id)) continue;
      const stepCost = stepLength + (avoid.has(key) ? DRAG_AVOID_PENALTY : 0);
      const tentative = gScore[current.index] + stepCost;
      if (tentative >= gScore[neighbour]) continue;
      gScore[neighbour] = tentative;
      cameFrom[neighbour] = current.index;
      heap.push({ index: neighbour, priority: tentative + heuristic(neighbour) });
    }
  }

  if (cameFrom[goal] === -1 && goal !== start) return null;

  const pathIndices: number[] = [];
  for (let index = goal; index !== -1; index = cameFrom[index]) {
    pathIndices.push(index);
    if (index === start) break;
  }
  if (pathIndices[pathIndices.length - 1] !== start) return null;
  pathIndices.reverse();

  const keys = new Set<string>();
  const fullPoints: Point[] = [];
  for (let i = 0; i < pathIndices.length; i++) {
    const index = pathIndices[i];
    const ix = index % nx;
    const iy = (index - ix) / nx;
    fullPoints.push({ x: xs[ix], y: ys[iy] });
    if (i > 0) {
      const prev = pathIndices[i - 1];
      const pix = prev % nx;
      const piy = (prev - pix) / nx;
      if (piy === iy) keys.add(horizontalKey(iy, Math.min(pix, ix)));
      else keys.add(verticalKey(Math.min(piy, iy), ix));
    }
  }

  // Drop collinear intermediate points so corners are the only bends.
  const simplified: Point[] = [fullPoints[0]];
  for (let i = 1; i < fullPoints.length - 1; i++) {
    const a = simplified[simplified.length - 1];
    const b = fullPoints[i];
    const c = fullPoints[i + 1];
    const sameX = Math.abs(a.x - b.x) < 1e-9 && Math.abs(b.x - c.x) < 1e-9;
    const sameY = Math.abs(a.y - b.y) < 1e-9 && Math.abs(b.y - c.y) < 1e-9;
    if (!sameX && !sameY) simplified.push(b);
  }
  if (fullPoints.length > 1) simplified.push(fullPoints[fullPoints.length - 1]);
  return { points: simplified, keys };
}

function roundedPolylineSegments(points: Point[]): EdgePathSegment[] {
  if (points.length <= 1) {
    const point = points[0] ?? { x: 0, y: 0 };
    return [{ kind: "L", x: point.x, y: point.y }];
  }
  if (points.length === 2) {
    return [{ kind: "L", x: points[1].x, y: points[1].y }];
  }
  const segments: EdgePathSegment[] = [];
  for (let i = 1; i < points.length - 1; i++) {
    const previous = points[i - 1];
    const corner = points[i];
    const next = points[i + 1];
    const d1 = Math.hypot(corner.x - previous.x, corner.y - previous.y);
    const d2 = Math.hypot(next.x - corner.x, next.y - corner.y);
    const radius = Math.min(CORNER_RADIUS, d1 / 2, d2 / 2);
    if (radius <= 0.01) {
      segments.push({ kind: "L", x: corner.x, y: corner.y });
      continue;
    }
    const entry = {
      x: corner.x + ((previous.x - corner.x) / d1) * radius,
      y: corner.y + ((previous.y - corner.y) / d1) * radius,
    };
    const exit = {
      x: corner.x + ((next.x - corner.x) / d2) * radius,
      y: corner.y + ((next.y - corner.y) / d2) * radius,
    };
    segments.push({ kind: "L", x: entry.x, y: entry.y });
    segments.push({ kind: "Q", cx: corner.x, cy: corner.y, x: exit.x, y: exit.y });
  }
  const last = points[points.length - 1];
  segments.push({ kind: "L", x: last.x, y: last.y });
  return segments;
}

function pathFromSegments(x1: number, y1: number, segments: EdgePathSegment[]): string {
  const format = (value: number) => {
    const rounded = Math.round(value * 1000) / 1000;
    return Object.is(rounded, -0) ? "0" : String(rounded);
  };
  let path = `M ${format(x1)} ${format(y1)}`;
  for (const segment of segments) {
    if (segment.kind === "L") {
      path += ` L ${format(segment.x)} ${format(segment.y)}`;
    } else if (segment.kind === "Q") {
      path += ` Q ${format(segment.cx)} ${format(segment.cy)} ${format(segment.x)} ${format(segment.y)}`;
    } else {
      path += ` C ${format(segment.cx1)} ${format(segment.cy1)} ${format(segment.cx2)} ${format(segment.cy2)} ${format(segment.x)} ${format(segment.y)}`;
    }
  }
  return path;
}

function segmentKeyAlongStraight(edge: { x1: number; y1: number; x2: number; y2: number }, lattice: Lattice): Set<string> {
  const keys = new Set<string>();
  if (Math.abs(edge.y1 - edge.y2) < 1e-9) {
    const iy = lattice.yIndex.get(edge.y1);
    if (iy === undefined) return keys;
    const from = lattice.xIndex.get(Math.min(edge.x1, edge.x2));
    const to = lattice.xIndex.get(Math.max(edge.x1, edge.x2));
    if (from === undefined || to === undefined) return keys;
    for (let ix = from; ix < to; ix++) keys.add(horizontalKey(iy, ix));
    return keys;
  }
  if (Math.abs(edge.x1 - edge.x2) < 1e-9) {
    const ix = lattice.xIndex.get(edge.x1);
    if (ix === undefined) return keys;
    const from = lattice.yIndex.get(Math.min(edge.y1, edge.y2));
    const to = lattice.yIndex.get(Math.max(edge.y1, edge.y2));
    if (from === undefined || to === undefined) return keys;
    for (let iy = from; iy < to; iy++) keys.add(verticalKey(iy, ix));
  }
  return keys;
}

function selfLoopSegments(
  node: PositionedGraphNode,
  lane: number,
  obstacles: Rect[],
): EdgePathSegment[] | null {
  // A teardrop cubic loop leaning up and to the right. Each extra loop on the
  // same node is larger and rotated so every self link stays visible.
  const baseAngles = [-Math.PI / 4, -Math.PI / 2, Math.PI / 4, Math.PI / 3, -Math.PI / 6];
  const baseRadius = 30 + lane * 14;
  for (let attempt = 0; attempt < 12; attempt++) {
    const angle = baseAngles[(lane + attempt) % baseAngles.length] + (attempt >= baseAngles.length ? Math.PI / 6 : 0);
    const radius = baseRadius + Math.floor(attempt / baseAngles.length) * 10;
    const d = { x: Math.cos(angle), y: Math.sin(angle) };
    const p = { x: -d.y, y: d.x };
    const c1 = {
      x: node.x + baseRadius * 1.2 * d.x + radius * 0.55 * p.x,
      y: node.y + baseRadius * 1.2 * d.y + radius * 0.55 * p.y,
    };
    const c2 = {
      x: node.x + baseRadius * 2.0 * d.x - radius * 0.2 * p.x,
      y: node.y + baseRadius * 2.0 * d.y - radius * 0.2 * p.y,
    };
    const p0 = { x: node.x, y: node.y };
    const p3 = { x: node.x, y: node.y };
    const samples = 64;
    let clear = true;
    for (let i = 0; i <= samples; i++) {
      const point = cubicPoint(p0, c1, c2, p3, i / samples);
      if (!pointClearsObstacles(point.x, point.y, obstacles)) {
        clear = false;
        break;
      }
    }
    if (clear) {
      return [{ kind: "C", cx1: c1.x, cy1: c1.y, cx2: c2.x, cy2: c2.y, x: node.x, y: node.y }];
    }
  }
  // Many loops on one node: the larger ones would reach a neighbour, so reuse the first size.
  return lane > 0 ? selfLoopSegments(node, 0, obstacles) : null;
}

interface RoutedEdge {
  edge: GraphEdge;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  segments: EdgePathSegment[];
}

function routeEdges(
  nodes: PositionedGraphNode[],
  edges: GraphEdge[],
): Pick<GraphLayout, "edges" | "undrawnEdges"> {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const lattice = buildLattice(nodes);

  const pairKey = (edge: GraphEdge) =>
    edge.source === edge.target
      ? `self:${edge.source}`
      : `pair:${[edge.source, edge.target].sort(compareText).join("\u0000")}`;

  const groupSizes = new Map<string, number>();
  for (const edge of edges) {
    const key = pairKey(edge);
    const existingSize = groupSizes.get(key);
    groupSizes.set(key, (existingSize === undefined ? 0 : existingSize) + 1);
  }
  const groupLanes = new Map<string, number>();
  const groupAvoid = new Map<string, Set<string>>();
  const groupCurveControls = new Map<string, Point[]>();

  const routed: RoutedEdge[] = [];
  const undrawnEdges: GraphEdge[] = [];
  for (const edge of edges) {
    const source = byId.get(edge.source)!;
    const target = byId.get(edge.target)!;
    const obstacles = obstaclesFor(nodes, edge.source, edge.target);
    const groupKey = pairKey(edge);
    const recordedSize = groupSizes.get(groupKey);
    const groupSize = recordedSize === undefined ? 1 : recordedSize;
    const recordedLane = groupLanes.get(groupKey);
    const lane = recordedLane === undefined ? 0 : recordedLane;
    groupLanes.set(groupKey, lane + 1);
    const recordedAvoid = groupAvoid.get(groupKey);
    const avoid = recordedAvoid === undefined ? new Set<string>() : recordedAvoid;
    groupAvoid.set(groupKey, avoid);
    const recordedControls = groupCurveControls.get(groupKey);
    const usedControls = recordedControls === undefined ? [] : recordedControls;
    groupCurveControls.set(groupKey, usedControls);

    let segments: EdgePathSegment[] | null = null;

    if (edge.source === edge.target) {
      segments = selfLoopSegments(source, lane, obstacles);
      if (!segments) {
        // The routes below join two places. For a loop they would give a line of no length.
        undrawnEdges.push(edge);
        continue;
      }
    } else if (groupSize === 1 || lane === 0) {
      const direct = segmentClearsObstacles(source.x, source.y, target.x, target.y, obstacles);
      if (direct) {
        segments = [{ kind: "L", x: target.x, y: target.y }];
        if (groupSize > 1) {
          for (const key of segmentKeyAlongStraight(
            { x1: source.x, y1: source.y, x2: target.x, y2: target.y },
            lattice,
          )) {
            avoid.add(key);
          }
        }
      }
    }

    if (!segments && groupSize > 1 && lane > 0) {
      // Duplicate pair: bow each extra link to its own side so both stay visible.
      // A link drawn the other way round has its sides swapped, so turn it back first.
      const facing = compareText(edge.source, edge.target) > 0 ? -1 : 1;
      const sign = (lane % 2 === 1 ? 1 : -1) * facing;
      const preferred = [sign, -sign];
      const minOffset = 36 + Math.floor((lane - 1) / 2) * 24;
      segments = tryQuadraticRoute(
        source.x,
        source.y,
        target.x,
        target.y,
        obstacles,
        preferred,
        minOffset,
        usedControls,
      );
    }

    if (!segments) {
      const direct = segmentClearsObstacles(source.x, source.y, target.x, target.y, obstacles);
      const isDuplicateExtra = groupSize > 1 && lane > 0;
      if (direct && !isDuplicateExtra) {
        segments = [{ kind: "L", x: target.x, y: target.y }];
      } else if (!isDuplicateExtra && nodes.length <= 40) {
        segments = tryQuadraticRoute(
          source.x,
          source.y,
          target.x,
          target.y,
          obstacles,
          [1, -1],
          36,
          usedControls,
        );
      }
    }

    if (!segments) {
      const latticeRoute = routeOnLattice(source, target, lattice, avoid);
      if (latticeRoute) {
        segments = roundedPolylineSegments(latticeRoute.points);
        for (const key of latticeRoute.keys) avoid.add(key);
      }
    }

    if (!segments) {
      // A line through another node would show a link that does not exist.
      undrawnEdges.push(edge);
      continue;
    }

    routed.push({
      edge,
      x1: source.x,
      y1: source.y,
      x2: target.x,
      y2: target.y,
      segments,
    });
  }

  const drawn = routed.map(({ edge, x1, y1, x2, y2, segments }) => ({
    ...edge,
    x1,
    y1,
    x2,
    y2,
    path: pathFromSegments(x1, y1, segments),
    segments,
    curved: segments.length > 1 || segments.some((segment) => segment.kind !== "L"),
  }));
  return { edges: drawn, undrawnEdges };
}

/** Sample points along the actual drawn link path, every `step` world units. */
export function sampleEdgePath(edge: PositionedGraphEdge, step: number = CURVE_SAMPLE_STEP): GraphPoint[] {
  const points: GraphPoint[] = [];
  let current: Point = { x: edge.x1, y: edge.y1 };
  points.push({ ...current });
  for (const segment of edge.segments) {
    if (segment.kind === "L") {
      const next = { x: segment.x, y: segment.y };
      const length = Math.hypot(next.x - current.x, next.y - current.y);
      const count = Math.max(1, Math.ceil(length / step));
      for (let i = 1; i <= count; i++) {
        const t = i / count;
        points.push({ x: current.x + (next.x - current.x) * t, y: current.y + (next.y - current.y) * t });
      }
      current = next;
    } else if (segment.kind === "Q") {
      const next = { x: segment.x, y: segment.y };
      const control = { x: segment.cx, y: segment.cy };
      const approx =
        Math.hypot(control.x - current.x, control.y - current.y) +
        Math.hypot(next.x - control.x, next.y - control.y);
      const count = Math.max(8, Math.ceil(approx / step));
      for (let i = 1; i <= count; i++) {
        points.push(quadraticPoint(current, control, next, i / count));
      }
      current = next;
    } else {
      const next = { x: segment.x, y: segment.y };
      const c1 = { x: segment.cx1, y: segment.cy1 };
      const c2 = { x: segment.cx2, y: segment.cy2 };
      const approx =
        Math.hypot(c1.x - current.x, c1.y - current.y) +
        Math.hypot(c2.x - c1.x, c2.y - c1.y) +
        Math.hypot(next.x - c2.x, next.y - c2.y);
      const count = Math.max(16, Math.ceil(approx / step));
      for (let i = 1; i <= count; i++) {
        points.push(cubicPoint(current, c1, c2, next, i / count));
      }
      current = next;
    }
  }
  return points;
}

/** Grows the drawing area so a link that runs around the outside is not cut off. */
function includeLinks(bounds: GraphLayoutBounds, edges: PositionedGraphEdge[]): GraphLayoutBounds {
  let { minX, minY, maxX, maxY } = bounds;
  for (const edge of edges) {
    if (!edge.curved) continue;
    for (const point of sampleEdgePath(edge, 8)) {
      minX = Math.min(minX, point.x - LINK_PADDING);
      minY = Math.min(minY, point.y - LINK_PADDING);
      maxX = Math.max(maxX, point.x + LINK_PADDING);
      maxY = Math.max(maxY, point.y + LINK_PADDING);
    }
  }
  return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY };
}

/** Places the nodes exactly as given and draws every link that has a clear route. */
export function buildLayout(
  nodes: GraphNode[],
  edges: GraphEdge[],
  positions: Map<string, Point>,
): GraphLayout {
  const positioned: PositionedGraphNode[] = nodes.map((node) => {
    const point = positions.get(node.id)!;
    return { ...node, x: point.x, y: point.y };
  });
  const routed = routeEdges(positioned, edges);
  return {
    nodes: positioned,
    ...routed,
    bounds: includeLinks(makeBounds(positioned), routed.edges),
  };
}

/**
 * Pure, deterministic graph layout.
 * A complete usable supplied layout (finite, in-range, visually separated, with a clear route for every link)
 * is kept verbatim.
 * Otherwise nodes are sorted by id: connected components follow relationship layers and share a compact snake grid.
 * Edges are routed from the pure result so no link crosses another node's shape (one without a clear route is
 * reported in `undrawnEdges` instead of drawn); duplicate pairs and self links
 * stay separate and visible. Input objects are never mutated and the result does not depend on input order.
 */
export function layoutGraph(data: GraphData): GraphLayout {
  const nodes = [...data.nodes].sort(compareNodes);
  const ids = nodes.map((node) => node.id);
  const known = new Set(ids);
  const edges = data.edges
    .filter((edge) => known.has(edge.source) && known.has(edge.target))
    .sort(compareEdges);
  const supplied = suppliedPositions(nodes);
  const kept = supplied && buildLayout(nodes, edges, supplied);
  if (kept && kept.undrawnEdges.length === 0 && fitsLowestZoom(kept.bounds)) return kept;
  return buildLayout(nodes, edges, autoPositions(ids, edges));
}
