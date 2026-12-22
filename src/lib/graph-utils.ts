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

/**
 * Shift the viewport just enough to bring `point` inside the visible area with
 * `margin` CSS pixels on every side, or `x` to the left and right, `top` above and
 * `bottom` below. An already visible point leaves the view untouched.
 */
export function revealPointInView(
  viewBox: ViewBox,
  width: number,
  height: number,
  point: GraphPoint,
  margin: number | { x: number; top: number; bottom: number } = 48,
): ViewBox {
  if (width <= 0 || height <= 0) return viewBox;
  const scale = viewBox.scale || 1;
  const room = typeof margin === "number" ? { x: margin, top: margin, bottom: margin } : margin;
  const horizontalMargin = Math.min(room.x, width / 2);
  // Each side keeps its own room while both fit; otherwise the point stays inside.
  const fits = room.top + room.bottom <= height;
  const topMargin = fits ? room.top : Math.min(room.top, height / 2);
  const bottomMargin = fits ? room.bottom : Math.min(room.bottom, height / 2);
  const screenX = (point.x - viewBox.x) * scale;
  const screenY = (point.y - viewBox.y) * scale;
  let nextX = viewBox.x;
  let nextY = viewBox.y;
  if (screenX < horizontalMargin) {
    nextX = point.x - horizontalMargin / scale;
  } else if (screenX > width - horizontalMargin) {
    nextX = point.x - (width - horizontalMargin) / scale;
  }
  if (screenY < topMargin) {
    nextY = point.y - topMargin / scale;
  } else if (screenY > height - bottomMargin) {
    nextY = point.y - (height - bottomMargin) / scale;
  }
  if (nextX === viewBox.x && nextY === viewBox.y) return viewBox;
  return { x: nextX, y: nextY, scale: viewBox.scale };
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
  margin: number = 48,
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
