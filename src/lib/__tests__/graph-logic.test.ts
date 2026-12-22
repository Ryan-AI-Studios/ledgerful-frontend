import { describe, it, expect } from "vitest";
import {
  calculateZoom,
  clamp,
  fitViewBox,
  panByScreenDelta,
  zoomAroundCentre,
  keepPointInView,
  revealPointInView,
  withGap,
  growRoom,
  revealPointReadably,
  GRAPH_READABLE_SCALE,
  preserveViewCentre,
  GRAPH_MIN_SCALE,
  GRAPH_MAX_SCALE,
} from "../graph-utils";

describe("Graph Utils", () => {
  describe("calculateZoom", () => {
    const initialViewBox = { x: 0, y: 0, scale: 1 };

    it("zooms in correctly", () => {
      const zoomed = calculateZoom(initialViewBox, 2, 100, 100);
      expect(zoomed.scale).toBe(2);
      expect(zoomed.x).toBe(50);
      expect(zoomed.y).toBe(50);
    });

    it("respects maxScale", () => {
      const zoomed = calculateZoom(initialViewBox, 20, 100, 100, 0.1, 10);
      expect(zoomed.scale).toBe(10);
    });

    it("respects minScale", () => {
      const zoomed = calculateZoom(initialViewBox, 0.01, 100, 100, 0.5, 10);
      expect(zoomed.scale).toBe(0.5);
    });

    it("handles zero scale gracefully", () => {
      const zoomed = calculateZoom({ x: 0, y: 0, scale: 0 }, 1.1, 100, 100);
      expect(zoomed.scale).toBeGreaterThan(0);
      expect(isFinite(zoomed.x)).toBe(true);
      expect(isFinite(zoomed.y)).toBe(true);
    });
  });

  describe("clamp", () => {
    it("clamps values within range", () => {
      expect(clamp(5, 0, 10)).toBe(5);
      expect(clamp(-5, 0, 10)).toBe(0);
      expect(clamp(15, 0, 10)).toBe(10);
    });
  });

  describe("fitViewBox", () => {
    const bounds = { minX: -180, minY: -48, maxX: 660, maxY: 240, width: 840, height: 288 };

    it("fits and centres the whole padded graph in the viewport", () => {
      const view = fitViewBox(bounds, 400, 300);
      expect(view.scale).toBeCloseTo(400 / 840, 6);
      expect(view.scale).toBeGreaterThanOrEqual(GRAPH_MIN_SCALE);
      expect(view.x + 400 / (2 * view.scale)).toBeCloseTo((bounds.minX + bounds.maxX) / 2, 6);
      expect(view.y + 300 / (2 * view.scale)).toBeCloseTo((bounds.minY + bounds.maxY) / 2, 6);
      // All four padded corners land inside the viewport.
      expect((bounds.minX - view.x) * view.scale).toBeGreaterThanOrEqual(-1e-6);
      expect((bounds.maxX - view.x) * view.scale).toBeLessThanOrEqual(400 + 1e-6);
      expect((bounds.minY - view.y) * view.scale).toBeGreaterThanOrEqual(-1e-6);
      expect((bounds.maxY - view.y) * view.scale).toBeLessThanOrEqual(300 + 1e-6);
    });

    it("never zooms a small graph past natural scale and clamps at the graph zoom floor", () => {
      const single = { minX: -180, minY: -48, maxX: 180, maxY: 48, width: 360, height: 96 };
      expect(fitViewBox(single, 2000, 1200).scale).toBe(1);
      const huge = { minX: 0, minY: 0, maxX: 1e6, maxY: 1e6, width: 1e6, height: 1e6 };
      expect(fitViewBox(huge, 300, 300).scale).toBe(GRAPH_MIN_SCALE);
    });

    it("returns a safe view for empty bounds or zero viewport", () => {
      const empty = { minX: 0, minY: 0, maxX: 0, maxY: 0, width: 0, height: 0 };
      expect(fitViewBox(empty, 500, 400)).toEqual({ x: 0, y: 0, scale: 1 });
      expect(fitViewBox(bounds, 0, 400)).toEqual({ x: 0, y: 0, scale: 1 });
    });
  });

  describe("view navigation helpers", () => {
    const view = { x: 10, y: 20, scale: 2 };

    it("pans by screen pixels in world units", () => {
      expect(panByScreenDelta(view, 100, -40)).toEqual({ x: -40, y: 40, scale: 2 });
    });

    it("zooms around the viewport centre and clamps at both limits", () => {
      const zoomed = zoomAroundCentre(view, 2, 400, 300);
      expect(zoomed.scale).toBe(4);
      // World point at the centre stays fixed.
      expect(zoomed.x + 400 / (2 * zoomed.scale)).toBeCloseTo(view.x + 400 / (2 * view.scale), 9);
      expect(zoomed.y + 300 / (2 * zoomed.scale)).toBeCloseTo(view.y + 300 / (2 * view.scale), 9);
      expect(zoomAroundCentre(view, 1000, 400, 300).scale).toBe(GRAPH_MAX_SCALE);
      expect(zoomAroundCentre(view, 0.0001, 400, 300).scale).toBe(GRAPH_MIN_SCALE);
    });

    it("reveals an off-screen point with a margin while leaving a visible point alone", () => {
      const visiblePoint = { x: 110, y: 95 }; // centre of the 400x300 view at scale 2
      expect(revealPointInView(view, 400, 300, visiblePoint, 40)).toBe(view);

      const farRight = { x: 1000, y: 20 };
      const revealed = revealPointInView(view, 400, 300, farRight, 40);
      const screenX = (farRight.x - revealed.x) * revealed.scale;
      expect(screenX).toBeCloseTo(400 - 40, 9);
      expect(revealed.scale).toBe(view.scale);

      const farAbove = { x: 110, y: -500 };
      const revealedTop = revealPointInView(view, 400, 300, farAbove, 40);
      expect((farAbove.y - revealedTop.y) * revealedTop.scale).toBeCloseTo(40, 9);
    });

    it("uses more than half of a low area on one side when both sides still fit", () => {
      const centred = { x: 110, y: 95 }; // 150 of 300 pixels down
      const revealed = revealPointInView(view, 400, 300, centred, { left: 20, right: 20, top: 114, bottom: 170 });
      expect((centred.y - revealed.y) * revealed.scale).toBeCloseTo(130, 9);
      // Too tall for the area: the point itself stays inside.
      const tall = revealPointInView(view, 400, 300, centred, { left: 20, right: 20, top: 200, bottom: 200 });
      expect((centred.y - tall.y) * tall.scale).toBeCloseTo(150, 9);
      // Too tall for both: the smaller side is whole, the other gets what is left.
      const uneven = revealPointInView(view, 400, 300, centred, { left: 20, right: 20, top: 100, bottom: 260 });
      expect((centred.y - uneven.y) * uneven.scale).toBeCloseTo(100, 9);
      // Also when the smaller side needs more than half.
      const large = revealPointInView(view, 400, 300, centred, { left: 20, right: 20, top: 180, bottom: 260 });
      expect((centred.y - large.y) * large.scale).toBeCloseTo(180, 9);
      const largeBelow = revealPointInView(view, 400, 300, centred, { left: 20, right: 20, top: 260, bottom: 180 });
      expect((centred.y - largeBelow.y) * largeBelow.scale).toBeCloseTo(120, 9);
    });

    it("adds the gap only on an axis that has room for it", () => {
      const room = { left: 20, right: 20, top: 160, bottom: 260 };
      expect(withGap(room, 12, 400, 300)).toEqual({ left: 32, right: 32, top: 160, bottom: 260 });
      expect(withGap({ ...room, bottom: 130 }, 12, 400, 300)).toEqual({ left: 32, right: 32, top: 165, bottom: 135 });
    });

    it("grows a room only from space that is left over", () => {
      const room = { left: 50, right: 50, top: 100, bottom: 160 };
      const wanted = { left: 64, right: 64, top: 112, bottom: 172 };
      expect(growRoom(room, wanted, 400, 300)).toEqual(wanted);
      // 6 px are left of the 24 that the two sides want.
      expect(growRoom(room, wanted, 400, 266)).toEqual({ left: 64, right: 64, top: 103, bottom: 163 });
      expect(growRoom(room, wanted, 400, 200)).toEqual({ left: 64, right: 64, top: 100, bottom: 160 });
    });

    it("gives a point back only what a resize took from it", () => {
      const room = { left: 60, right: 60, top: 20, bottom: 40 };
      const at = (x: number) => ({ x: view.x + x / view.scale, y: view.y + 150 / view.scale });
      const centred = (width: number) => preserveViewCentre(view, 400, 300, width, 300);
      const resize = (x: number, width: number) =>
        keepPointInView(view, 400, 300, centred(width), width, 300, at(x), room);
      const screenX = (x: number, width: number) => (at(x).x - resize(x, width).x) * view.scale;
      // Narrowing by 200 takes 100 on each side.
      expect(screenX(100, 200)).toBeCloseTo(60, 9);
      expect(screenX(5, 200)).toBeCloseTo(5, 9);
      // Widening takes nothing, so the reader's centre stays.
      expect(resize(5, 402)).toEqual(centred(402));
      // Outside before, outside after.
      expect(resize(-5, 200)).toEqual(centred(200));
    });

    it("zooms to a readable scale around the point only when labels are too small", () => {
      const point = { x: 1000, y: 20 };
      const small = { x: 0, y: 0, scale: 0.3 };
      const readable = revealPointReadably(small, 400, 300, point, 40);
      expect(readable.scale).toBe(GRAPH_READABLE_SCALE);
      expect((point.x - readable.x) * readable.scale).toBeCloseTo(200, 9);
      expect((point.y - readable.y) * readable.scale).toBeCloseTo(150, 9);
      expect(revealPointReadably(view, 400, 300, point, 40)).toEqual(
        revealPointInView(view, 400, 300, point, 40),
      );
      expect(revealPointReadably(small, 0, 0, point, 40)).toBe(small);
    });

    it("keeps the same world centre when a resized viewport was already moved by the reader", () => {
      const resized = preserveViewCentre(view, 400, 300, 800, 200);
      expect(resized.scale).toBe(view.scale);
      expect(resized.x + 800 / (2 * resized.scale)).toBeCloseTo(view.x + 400 / (2 * view.scale), 9);
      expect(resized.y + 200 / (2 * resized.scale)).toBeCloseTo(view.y + 300 / (2 * view.scale), 9);
    });
  });
});
