import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { initWasm, Resvg, type ResvgRenderOptions } from "@resvg/resvg-wasm";

const wasmPath = fileURLToPath(import.meta.resolve("@resvg/resvg-wasm/index_bg.wasm"));
const ready = initWasm(readFileSync(wasmPath));

const FALLBACK_FONT_PATHS = [
  "/System/Library/Fonts/Supplemental/Arial.ttf",
  "/System/Library/Fonts/Helvetica.ttc",
  "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
  "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
  "/usr/share/fonts/TTF/DejaVuSans.ttf",
  "C:\\Windows\\Fonts\\arial.ttf",
];

let fallbackFontBuffers: Uint8Array[] | undefined;

/** Loaded once lazily only when an SVG actually uses `<text>`, avoiding filesystem lookups for plain vector icons. */
function fontBuffersForText(): Uint8Array[] {
  if (fallbackFontBuffers !== undefined) return fallbackFontBuffers;
  for (const path of FALLBACK_FONT_PATHS) {
    if (!existsSync(path)) continue;
    try {
      fallbackFontBuffers = [new Uint8Array(readFileSync(path))];
      return fallbackFontBuffers;
    } catch {
      // Try next candidate font.
    }
  }
  fallbackFontBuffers = [];
  return fallbackFontBuffers;
}

const HAS_TEXT_ELEMENT = /<(?:[\w-]+:)?text(?=[\s/>])/i;

function fontOptionsFor(bytes: Uint8Array): ResvgRenderOptions["font"] {
  const text = new TextDecoder("utf-8").decode(bytes);
  if (HAS_TEXT_ELEMENT.test(text)) {
    const fontBuffers = fontBuffersForText();
    if (fontBuffers.length > 0) return { fontBuffers, defaultFontFamily: "sans-serif" };
  }
  return { loadSystemFonts: false };
}

export interface RasterizeRequest {
  id: number;
  bytes: Uint8Array;
  size: number;
}

export type RasterizeReply = { id: number; ok: true; png: Uint8Array } | { id: number; ok: false; error: string };

declare const self: Worker;

self.onmessage = async (event: MessageEvent<RasterizeRequest>) => {
  const { id, bytes, size } = event.data;
  try {
    await ready;
    const font = fontOptionsFor(bytes);
    const probe = new Resvg(bytes, { fitTo: { mode: "width", value: 1 }, font });
    const width = probe.width;
    const height = probe.height;
    probe.free();
    if (!(width > 0 && height > 0)) {
      self.postMessage({ id, ok: false, error: "zero-sized" } satisfies RasterizeReply);
      return;
    }
    const fitTo = width >= height ? { mode: "width" as const, value: size } : { mode: "height" as const, value: size };
    const resvg = new Resvg(bytes, { fitTo, font });
    try {
      const rendered = resvg.render();
      try {
        const png = rendered.asPng();
        self.postMessage({ id, ok: true, png } satisfies RasterizeReply);
      } finally {
        rendered.free();
      }
    } finally {
      resvg.free();
    }
  } catch (error) {
    self.postMessage({ id, ok: false, error: error instanceof Error ? error.message : String(error) } satisfies RasterizeReply);
  }
};
