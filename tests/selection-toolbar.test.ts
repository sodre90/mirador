import { describe, expect, test } from "bun:test";
import { clippedView, placeSelectionToolbar, visibleBox, type Box } from "../web/selection-toolbar.ts";

const timeline: Box = { top: 56, bottom: 700, left: 260, right: 900 };
const nestedBox: Box = { top: 200, bottom: 420, left: 300, right: 860 };
const toolbar = { width: 280, height: 34 };
const viewport = { width: 1280, height: 800 };

describe("clippedView and visibleBox", () => {
  test("a selection inside a nested scroll box hides once scrolled above or below that box, even while still inside the timeline", () => {
    const view = clippedView(timeline, [{ box: nestedBox, clipX: true, clipY: true }]);
    expect(view).toEqual(nestedBox);
    expect(visibleBox({ top: 150, bottom: 170, left: 320, right: 440 }, view)).toBeNull();
    expect(visibleBox({ top: 180, bottom: 200, left: 320, right: 440 }, view)).toBeNull();
    expect(visibleBox({ top: 420, bottom: 440, left: 320, right: 440 }, view)).toBeNull();
    expect(visibleBox({ top: 450, bottom: 470, left: 320, right: 440 }, view)).toBeNull();
  });

  test("a selection inside a horizontally scrollable box hides once scrolled past either side, and returns only the visible slice while partially clipped", () => {
    const view = clippedView(timeline, [{ box: nestedBox, clipX: true, clipY: false }]);
    expect(view).toEqual({ top: 56, bottom: 700, left: 300, right: 860 });
    expect(visibleBox({ top: 260, bottom: 280, left: 120, right: 290 }, view)).toBeNull();
    expect(visibleBox({ top: 260, bottom: 280, left: 860, right: 960 }, view)).toBeNull();
    expect(visibleBox({ top: 260, bottom: 280, left: 240, right: 420 }, view)).toEqual({ top: 260, bottom: 280, left: 300, right: 420 });
  });

  test("a nested scroll box that is itself scrolled out of the timeline leaves nothing visible", () => {
    const scrolledAway: Box = { top: -200, bottom: 20, left: 300, right: 860 };
    const view = clippedView(timeline, [{ box: scrolledAway, clipX: true, clipY: true }]);
    expect(visibleBox({ top: -100, bottom: 400, left: 320, right: 440 }, view)).toBeNull();
  });

  test("multiple nested clipping ancestors intersect down to their shared window", () => {
    const outer: Box = { top: 120, bottom: 520, left: 280, right: 880 };
    const inner: Box = { top: 180, bottom: 600, left: 250, right: 700 };
    const view = clippedView(timeline, [
      { box: inner, clipX: true, clipY: true },
      { box: outer, clipX: false, clipY: true },
    ]);
    expect(view).toEqual({ top: 180, bottom: 520, left: 260, right: 700 });
    expect(visibleBox({ top: 160, bottom: 240, left: 300, right: 760 }, view)).toEqual({ top: 180, bottom: 240, left: 300, right: 700 });
  });

  test("a zero-sized selection box is not visible", () => {
    expect(visibleBox({ top: 0, bottom: 0, left: 0, right: 0 }, timeline)).toBeNull();
  });
});

describe("placeSelectionToolbar", () => {
  test("sits centered above the visible selection when there is room below the header", () => {
    const visible: Box = { top: 300, bottom: 320, left: 450, right: 550 };
    expect(placeSelectionToolbar(visible, timeline, toolbar, viewport)).toEqual({ top: 300 - 8 - 34, left: 500 - 140 });
  });

  test("flips below the selection when placing it above would overlap the header above the timeline", () => {
    const nearTop: Box = { top: 72, bottom: 92, left: 450, right: 550 };
    const placed = placeSelectionToolbar(nearTop, timeline, toolbar, viewport);
    expect(placed.top).toBe(92 + 8);
    expect(placed.top).toBeGreaterThanOrEqual(timeline.top);
  });

  test("stays inside the top of the timeline when a tall selection leaves no room above or below", () => {
    const fullHeight: Box = { top: 56, bottom: 700, left: 450, right: 550 };
    const placed = placeSelectionToolbar(fullHeight, timeline, toolbar, viewport);
    expect(placed.top).toBe(56 + 8);
    expect(placed.top + toolbar.height).toBeLessThanOrEqual(timeline.bottom);
  });

  test("clamps horizontally inside the timeline, and falls back to the viewport when the timeline is narrower than the toolbar", () => {
    const leftEdge: Box = { top: 300, bottom: 320, left: 268, right: 300 };
    expect(placeSelectionToolbar(leftEdge, timeline, toolbar, viewport).left).toBe(260 + 8);

    const rightEdge: Box = { top: 300, bottom: 320, left: 860, right: 892 };
    expect(placeSelectionToolbar(rightEdge, timeline, toolbar, viewport).left).toBe(900 - 280 - 8);

    const narrowTimeline: Box = { top: 56, bottom: 700, left: 10, right: 220 };
    expect(placeSelectionToolbar({ top: 300, bottom: 320, left: 20, right: 80 }, narrowTimeline, toolbar, viewport).left).toBe(8);
  });
});
