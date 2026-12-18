import { storedChoice } from "./stored-choice.ts";

/** Five sizes on a ×1.4 ladder from 50% to 200%, keyed by their label's percent. */
export const FONT_SCALES = { "50": 0.5, "70": 0.7, "100": 1, "140": 1.4, "200": 2 } as const;

/** Chat text's base size; the preview shows each step at its true height. */
export const BASE_TEXT_PX = 13.5;

export const fontScaleLabels = { "50": "50%", "70": "70%", "100": "100%", "140": "140%", "200": "200%" } as const;

export type FontScale = keyof typeof FONT_SCALES;

export const fontScales = Object.keys(FONT_SCALES) as FontScale[];

const fontScaleChoice = storedChoice<FontScale>("mirador-font-scale", fontScales, "100", { followOtherWindows: true });

/** One step up or down the ladder; the ends stay put. */
export function stepFontScale(direction: 1 | -1): FontScale {
  return steppedFontScale(fontScaleChoice.get(), direction);
}

export function steppedFontScale(current: FontScale, direction: 1 | -1): FontScale {
  const index = fontScales.indexOf(current);
  if (index === -1) return "100";
  return fontScales[Math.min(fontScales.length - 1, Math.max(0, index + direction))] ?? "100";
}

/** The stylesheet scales every font-size by this variable. */
export function applyFontScale(scale: FontScale) {
  document.documentElement.style.setProperty("--font-scale", String(FONT_SCALES[scale]));
}

if (typeof document !== "undefined") {
  fontScaleChoice.subscribe(() => applyFontScale(fontScaleChoice.get()));
}

export const setFontScale = (scale: FontScale) => fontScaleChoice.set(scale);

export const currentFontScale = () => fontScaleChoice.get();

export function useFontScale() {
  const scale = fontScaleChoice.use();
  return [scale, setFontScale] as const;
}

/** The canvas's own text size: the app's, until the user sets the canvas apart from it. */
export type CanvasScale = "app" | FontScale;

export const canvasScales: CanvasScale[] = ["app", ...fontScales];

const canvasScaleChoice = storedChoice<CanvasScale>("mirador-canvas-scale", canvasScales, "app", { followOtherWindows: true });

export const effectiveCanvasScale = (canvas: CanvasScale, app: FontScale): FontScale => (canvas === "app" ? app : canvas);

/** One step from the size the canvas shows now; a step that lands on the app's size follows the app's again. */
export function stepCanvasScale(direction: 1 | -1): CanvasScale {
  return steppedCanvasScale(canvasScaleChoice.get(), fontScaleChoice.get(), direction);
}

export function steppedCanvasScale(canvas: CanvasScale, app: FontScale, direction: 1 | -1): CanvasScale {
  const stepped = steppedFontScale(effectiveCanvasScale(canvas, app), direction);
  return stepped === app ? "app" : stepped;
}

export const setCanvasScale = (scale: CanvasScale) => canvasScaleChoice.set(scale);

export const currentCanvasScale = () => canvasScaleChoice.get();

export function useCanvasScale() {
  const scale = canvasScaleChoice.use();
  return [scale, setCanvasScale] as const;
}

/** The size canvas pages show at, following both choices. */
export function useEffectiveCanvasScale(): FontScale {
  return effectiveCanvasScale(canvasScaleChoice.use(), fontScaleChoice.use());
}
