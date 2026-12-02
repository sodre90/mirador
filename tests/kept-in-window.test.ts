import { expect, test } from "bun:test";
import { placeBoxNearAnchor, shiftIntoWindow } from "../web/BarMenu.tsx";

test("a popover inside the window stays where it opened", () => {
  expect(shiftIntoWindow({ left: 40, right: 400 }, 1000)).toBe(0);
});

test("a popover wider than the room right of its button moves left, clear of the window's edge", () => {
  expect(shiftIntoWindow({ left: 300, right: 720 }, 600)).toBe(-128);
});

test("a popover wider than the room left of its button moves right, clear of the window's edge", () => {
  expect(shiftIntoWindow({ left: -60, right: 360 }, 600)).toBe(68);
});

test("a popover wider than the window keeps its left edge in view", () => {
  expect(shiftIntoWindow({ left: -20, right: 640 }, 600)).toBe(28);
});

test("placeBoxNearAnchor opens below and left-aligned when in the left half with space below", () => {
  expect(placeBoxNearAnchor({ top: 100, bottom: 124, left: 80, right: 104 }, { width: 352, height: 300 }, { width: 1200, height: 800 })).toEqual({
    top: 130,
    left: 80,
  });
});

test("placeBoxNearAnchor right-aligns and stays inside the window for a button in a right-hand thread column", () => {
  expect(placeBoxNearAnchor({ top: 120, bottom: 144, left: 950, right: 974 }, { width: 352, height: 300 }, { width: 1200, height: 800 })).toEqual({
    top: 150,
    left: 622,
  });
});

test("placeBoxNearAnchor flips above when near the bottom of the viewport", () => {
  expect(placeBoxNearAnchor({ top: 680, bottom: 704, left: 950, right: 974 }, { width: 352, height: 300 }, { width: 1200, height: 800 })).toEqual({
    top: 374,
    left: 622,
  });
});

test("placeBoxNearAnchor clamps within narrow and short viewports", () => {
  expect(placeBoxNearAnchor({ top: 200, bottom: 224, left: 360, right: 384 }, { width: 352, height: 410 }, { width: 400, height: 450 })).toEqual({
    top: 32,
    left: 32,
  });
});
