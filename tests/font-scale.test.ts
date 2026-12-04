import { describe, expect, test } from "bun:test";
import {
  canvasScales,
  effectiveCanvasScale,
  fontScales,
  FONT_SCALES,
  setCanvasScale,
  stepCanvasScale,
  steppedCanvasScale,
  steppedFontScale,
  type FontScale,
} from "../web/font-scale.ts";

describe("steppedFontScale", () => {
  test("steps up the 50% to 200% ladder", () => {
    expect(steppedFontScale("50", 1)).toBe("70");
    expect(steppedFontScale("70", 1)).toBe("100");
    expect(steppedFontScale("100", 1)).toBe("140");
    expect(steppedFontScale("140", 1)).toBe("200");
  });

  test("steps down the ladder", () => {
    expect(steppedFontScale("200", -1)).toBe("140");
    expect(steppedFontScale("140", -1)).toBe("100");
    expect(steppedFontScale("100", -1)).toBe("70");
    expect(steppedFontScale("70", -1)).toBe("50");
  });

  test("clamps at the ends so it cannot step beyond 50% or 200%", () => {
    expect(steppedFontScale("50", -1)).toBe("50");
    expect(steppedFontScale("200", 1)).toBe("200");
  });

  test("falls back to 100% when given an unknown scale", () => {
    expect(steppedFontScale("unknown" as FontScale, 1)).toBe("100");
  });

  test("defines five ladder steps with their scale factors", () => {
    expect(fontScales).toEqual(["50", "70", "100", "140", "200"]);
    expect(FONT_SCALES).toEqual({ "50": 0.5, "70": 0.7, "100": 1, "140": 1.4, "200": 2 });
  });
});

describe("canvas text size", () => {
  test("offers following the app's size, then the same five steps", () => {
    expect(canvasScales).toEqual(["app", "50", "70", "100", "140", "200"]);
  });

  test("follows the app's size until a size of its own is chosen", () => {
    for (const app of fontScales) expect(effectiveCanvasScale("app", app)).toBe(app);
    expect(effectiveCanvasScale("140", "50")).toBe("140");
    expect(effectiveCanvasScale("50", "200")).toBe("50");
  });

  test("the first step off the app's size starts from the size the canvas shows", () => {
    expect(steppedFontScale(effectiveCanvasScale("app", "140"), 1)).toBe("200");
    expect(steppedFontScale(effectiveCanvasScale("app", "70"), -1)).toBe("50");
  });

  test("steppedCanvasScale steps from the size shown, and a step onto the app's size links the canvas to it again", () => {
    expect(steppedCanvasScale("app", "100", 1)).toBe("140");
    expect(steppedCanvasScale("140", "100", -1)).toBe("app");
    expect(steppedCanvasScale("200", "200", 1)).toBe("app");
    expect(steppedCanvasScale("50", "100", -1)).toBe("50");
    expect(steppedCanvasScale("app", "140", 1)).toBe("200");
  });

  test("stepCanvasScale steps from the stored choice, or from the app's size (100% here) while it follows it", () => {
    setCanvasScale("app");
    expect(stepCanvasScale(1)).toBe("140");
    expect(stepCanvasScale(-1)).toBe("70");
    setCanvasScale("200");
    expect(stepCanvasScale(1)).toBe("200");
    expect(stepCanvasScale(-1)).toBe("140");
    setCanvasScale("140");
    expect(stepCanvasScale(-1)).toBe("app");
    setCanvasScale("app");
  });
});
