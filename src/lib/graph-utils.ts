import type { GraphLayoutBounds, GraphPoint } from "./graph-layout";

export interface ViewBox {
  x: number;
  y: number;
  scale: number;
}

/** Zoom limits for the graph canvas, shared by fit, wheel, buttons and keys. */
export const GRAPH_MIN_SCALE = 0.1;
export const GRAPH_MAX_SCALE = 10;

/**
 * Calculates the new viewBox when zooming relative to a point (e.g., mouse cursor).
 */
export function calculateZoom(
  prevViewBox: ViewBox,
  zoomDirection: number, // > 1 for zoom in, < 1 for zoom out
  pointX: number, // Point x in container coordinates
  pointY: number, // Point y in container coordinates
  minScale: number = 0.1,
  maxScale: number = 10
): ViewBox {
  // Prevent division by zero if scale is somehow 0
  const safePrevScale = prevViewBox.scale || 0.1;

  const newScale = Math.max(minScale, Math.min(safePrevScale * zoomDirection, maxScale));
  const actualDirection = newScale / safePrevScale;

  // Adjust x,y to zoom relative to the point
  const dx = (pointX / safePrevScale) * (1 - 1 / actualDirection);
  const dy = (pointY / safePrevScale) * (1 - 1 / actualDirection);

  return {
    x: prevViewBox.x + dx,
    y: prevViewBox.y + dy,
    scale: newScale,
  };
}

/**
 * Clamps a value between min and max.
 */
export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(value, max));
}

/**
 * Fit the whole padded graph bounds inside a viewport of `width` x `height` CSS pixels.
 * Small graphs stay at natural or reduced scale (never zoomed in past 1); large graphs
 * are scaled down within the graph zoom limits.
 */
export function fitViewBox(
  bounds: GraphLayoutBounds,
  width: number,
  height: number,
  minScale: number = GRAPH_MIN_SCALE,
  maxScale: number = GRAPH_MAX_SCALE,
): ViewBox {
  if (width <= 0 || height <= 0 || bounds.width <= 0 || bounds.height <= 0) {
    return { x: 0, y: 0, scale: 1 };
  }
  const fitScale = Math.min(width / bounds.width, height / bounds.height, 1);
  const scale = clamp(fitScale, minScale, maxScale);
  const centerX = (bounds.minX + bounds.maxX) / 2;
  const centerY = (bounds.minY + bounds.maxY) / 2;
  return {
    x: centerX - width / (2 * scale),
    y: centerY - height / (2 * scale),
    scale,
  };
}

/** Pan by a mouse delta in CSS pixels (drag right moves the graph right). */
export function panByScreenDelta(viewBox: ViewBox, dxScreen: number, dyScreen: number): ViewBox {
  const scale = viewBox.scale || 1;
  return {
    x: viewBox.x - dxScreen / scale,
    y: viewBox.y - dyScreen / scale,
    scale: viewBox.scale,
  };
}

/** Zoom around the viewport centre, clamped to the graph limits. */
export function zoomAroundCentre(
  viewBox: ViewBox,
  direction: number,
  width: number,
  height: number,
  minScale: number = GRAPH_MIN_SCALE,
  maxScale: number = GRAPH_MAX_SCALE,
): ViewBox {
  return calculateZoom(viewBox, direction, width / 2, height / 2, minScale, maxScale);
}

/** Room to keep around a point, in CSS pixels. */
export interface SideRoom {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** Each side keeps its own room while both fit. Otherwise the smaller side is served first and the other gets the rest. */
function fitRoom(first: number, second: number, length: number): [number, number] {
  if (first + second <= length) return [first, second];
  if (first < second && first <= length) return [first, length - first];
  if (second < first && second <= length) return [length - second, second];
  return [length / 2, length / 2];
}

/** The part of the extra room on an axis that is left over once `first` and `second` have theirs. */
function spareShare(first: number, second: number, extra: number, length: number): number {
  return extra > 0 ? Math.min(1, Math.max(0, length - first - second) / extra) : 0;
}

/** `room` enlarged towards `wanted`, as far as both sides of an axis still fit. */
export function growRoom(room: SideRoom, wanted: SideRoom, width: number, height: number): SideRoom {
  const more = {
    left: wanted.left - room.left,
    right: wanted.right - room.right,
    top: wanted.top - room.top,
    bottom: wanted.bottom - room.bottom,
  };
  const across = spareShare(room.left, room.right, more.left + more.right, width);
  const down = spareShare(room.top, room.bottom, more.top + more.bottom, height);
  return {
    left: room.left + more.left * across,
    right: room.right + more.right * across,
    top: room.top + more.top * down,
    bottom: room.bottom + more.bottom * down,
  };
}

/** `room` with up to `gap` more on each side, as far as both sides of an axis still fit. */
export function withGap(room: SideRoom, gap: number, width: number, height: number): SideRoom {
  const wanted = { left: room.left + gap, right: room.right + gap, top: room.top + gap, bottom: room.bottom + gap };
  return growRoom(room, wanted, width, height);
}

/**
 * Shift the viewport just enough to bring `point` inside the visible area with
 * `margin` CSS pixels on every side, or its own room on each side. An already
 * visible point leaves the view untouched.
 */
export function revealPointInView(
  viewBox: ViewBox,
  width: number,
  height: number,
  point: GraphPoint,
  margin: number | SideRoom = 48,
): ViewBox {
  if (width <= 0 || height <= 0) return viewBox;
  const scale = viewBox.scale || 1;
  const room =
    typeof margin === "number" ? { left: margin, right: margin, top: margin, bottom: margin } : margin;
  const [leftMargin, rightMargin] = fitRoom(room.left, room.right, width);
  const [topMargin, bottomMargin] = fitRoom(room.top, room.bottom, height);
  const screenX = (point.x - viewBox.x) * scale;
  const screenY = (point.y - viewBox.y) * scale;
  let nextX = viewBox.x;
  let nextY = viewBox.y;
  if (screenX < leftMargin) {
    nextX = point.x - leftMargin / scale;
  } else if (screenX > width - rightMargin) {
    nextX = point.x - (width - rightMargin) / scale;
  }
  if (screenY < topMargin) {
    nextY = point.y - topMargin / scale;
  } else if (screenY > height - bottomMargin) {
    nextY = point.y - (height - bottomMargin) / scale;
  }
  if (nextX === viewBox.x && nextY === viewBox.y) return viewBox;
  return { x: nextX, y: nextY, scale: viewBox.scale };
}

/**
 * After a resize, undo only what the resize took from a point that was in view:
 * it gets back at most `room`, and never more than it had before. A point that
 * the reader had moved out of view stays where they left it.
 */
export function keepPointInView(
  before: ViewBox,
  beforeWidth: number,
  beforeHeight: number,
  after: ViewBox,
  width: number,
  height: number,
  point: GraphPoint,
  room: SideRoom,
): ViewBox {
  const left = (point.x - before.x) * before.scale;
  const top = (point.y - before.y) * before.scale;
  const right = beforeWidth - left;
  const bottom = beforeHeight - top;
  if (left < 0 || right < 0 || top < 0 || bottom < 0) return after;
  return revealPointInView(after, width, height, point, {
    left: Math.min(room.left, left),
    right: Math.min(room.right, right),
    top: Math.min(room.top, top),
    bottom: Math.min(room.bottom, bottom),
  });
}

/** Below this scale the 10px node labels are too small to read. */
export const GRAPH_READABLE_SCALE = 0.9;

/**
 * Bring `point` into view at a scale where its label can be read. A view that is
 * already readable moves only as far as `revealPointInView` needs.
 */
export function revealPointReadably(
  viewBox: ViewBox,
  width: number,
  height: number,
  point: GraphPoint,
  margin: number | SideRoom = 48,
): ViewBox {
  if (width <= 0 || height <= 0) return viewBox;
  if (viewBox.scale >= GRAPH_READABLE_SCALE) {
    return revealPointInView(viewBox, width, height, point, margin);
  }
  return {
    x: point.x - width / (2 * GRAPH_READABLE_SCALE),
    y: point.y - height / (2 * GRAPH_READABLE_SCALE),
    scale: GRAPH_READABLE_SCALE,
  };
}

/** Keep the same world point at the centre of the viewport when its size changes. */
export function preserveViewCentre(
  viewBox: ViewBox,
  oldWidth: number,
  oldHeight: number,
  newWidth: number,
  newHeight: number,
): ViewBox {
  if (oldWidth <= 0 || oldHeight <= 0 || newWidth <= 0 || newHeight <= 0) return viewBox;
  const scale = viewBox.scale || 1;
  const centerX = viewBox.x + oldWidth / (2 * scale);
  const centerY = viewBox.y + oldHeight / (2 * scale);
  return {
    x: centerX - newWidth / (2 * scale),
    y: centerY - newHeight / (2 * scale),
    scale: viewBox.scale,
  };
}
