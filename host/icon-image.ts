import { crc32, inflateSync } from "node:zlib";
import { rasterizeSvgToPng, SVG_RASTERIZE_TIMEOUT_MS } from "./svg-rasterizer.ts";

export const MAX_ICON_BYTES = 256 * 1024;
const MAX_PIXELS_ACROSS = 2048;
/** Rendered pixel size for rasterised SVG icons (crisp at 24px CSS even on 3x displays). */
export const RASTERIZED_SVG_PX = 96;

export const TOO_LARGE = "it is over 256 KB";
const TOO_WIDE = `it has no image, or one over ${MAX_PIXELS_ACROSS} pixels across`;
const BROKEN_IMAGE = "it is cut short or broken";

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const ICO_SIGNATURE = [0, 0, 1, 0];
const IHDR = 0x49484452;
const IDAT = 0x49444154;
const IEND = 0x49454e44;

const startsWith = (bytes: Uint8Array, signature: number[]) => bytes.byteLength >= signature.length && signature.every((byte, index) => bytes[index] === byte);
const isSmall = (...sizes: number[]) => sizes.every((size) => size > 0 && size <= MAX_PIXELS_ACROSS);

type RasterValidation = "ok" | "too-wide" | "broken";

/**
 * Checks that a PNG has valid chunk structure, CRCs, bounded IHDR dimensions, a readable zlib IDAT stream, and an IEND
 * terminator, so a truncated or corrupt PNG is logged on the host and gives way to the next candidate icon.
 */
function validatePng(bytes: Uint8Array): RasterValidation {
  if (!startsWith(bytes, PNG_SIGNATURE) || bytes.byteLength < 33) return "broken";
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 8;
  let width = 0;
  let height = 0;
  let sawIhdr = false;
  let sawIend = false;
  const idatChunks: Uint8Array[] = [];

  while (offset + 12 <= bytes.byteLength) {
    const length = view.getUint32(offset);
    if (length > bytes.byteLength - offset - 12) return "broken";
    const type = view.getUint32(offset + 4);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    const expectedCrc = view.getUint32(dataEnd);
    const actualCrc = crc32(bytes.subarray(offset + 4, dataEnd)) >>> 0;
    if (actualCrc !== expectedCrc) return "broken";

    if (!sawIhdr) {
      if (type !== IHDR || length !== 13) return "broken";
      width = view.getUint32(dataStart);
      height = view.getUint32(dataStart + 4);
      if (!isSmall(width, height)) return "too-wide";
      sawIhdr = true;
    } else if (type === IDAT) {
      idatChunks.push(bytes.subarray(dataStart, dataEnd));
    } else if (type === IEND) {
      if (length !== 0) return "broken";
      sawIend = true;
      break;
    }
    offset = dataEnd + 4;
  }

  if (!sawIhdr || !sawIend || idatChunks.length === 0) return "broken";
  try {
    const compressed = idatChunks.length === 1 ? idatChunks[0]! : Buffer.concat(idatChunks);
    // At most 16-bit RGBA (8 bytes/pixel) + 1 filter byte per scanline, bounded against decompression bombs.
    const maxOutputLength = Math.min(32 * 1024 * 1024, (width * 8 + 1) * height);
    inflateSync(compressed, { maxOutputLength });
  } catch {
    return "broken";
  }
  return "ok";
}

/** A bitmap in an ICO says twice its height, as its mask follows its colours. */
function validateIcoBitmap(entry: Uint8Array): RasterValidation {
  if (entry.byteLength < 40) return "broken";
  const view = new DataView(entry.buffer, entry.byteOffset, entry.byteLength);
  const headerSize = view.getUint32(0, true);
  if (headerSize < 40 || headerSize > entry.byteLength) return "broken";
  const width = view.getInt32(4, true);
  const height = Math.abs(view.getInt32(8, true)) / 2;
  return isSmall(width, height) ? "ok" : "too-wide";
}

function validateIco(bytes: Uint8Array): RasterValidation {
  if (!startsWith(bytes, ICO_SIGNATURE) || bytes.byteLength < 6) return "broken";
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = view.getUint16(4, true);
  const directoryEnd = 6 + 16 * count;
  if (count === 0 || directoryEnd > bytes.byteLength) return "broken";
  for (let index = 0; index < count; index++) {
    const entrySize = view.getUint32(6 + 16 * index + 8, true);
    const entryOffset = view.getUint32(6 + 16 * index + 12, true);
    if (entrySize === 0 || entryOffset < directoryEnd || entryOffset + entrySize > bytes.byteLength) return "broken";
    const entry = bytes.subarray(entryOffset, entryOffset + entrySize);
    const status = startsWith(entry, PNG_SIGNATURE) ? validatePng(entry) : validateIcoBitmap(entry);
    if (status !== "ok") return status;
  }
  return "ok";
}

const ROOT = /<(?:[\w-]+:)?svg(?=[\s/>])/;
const CONTROL_CHARACTERS = /[\0-\x08\x0b\x0c\x0e-\x1f]/;

/** An image as a data URL, or why it isn't shown. */
export type CheckedIcon = { dataUrl: string; refusal: null } | { dataUrl: null; refusal: string };
const shown = (mimeType: string, bytes: Uint8Array): CheckedIcon => ({ dataUrl: `data:${mimeType};base64,${bytes.toBase64()}`, refusal: null });
export const refused = (refusal: string): CheckedIcon => ({ dataUrl: null, refusal });

export interface CheckIconOptions {
  svgTimeoutMs?: number;
}

/**
 * Rasterises SVG icons on the host in a timed worker and returns a small PNG so the browser never parses or paints
 * untrusted SVG markup on its UI thread.
 */
async function checkedSvg(bytes: Uint8Array, svgTimeoutMs: number): Promise<CheckedIcon> {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return refused("it is cut short or no readable text");
  }
  if (CONTROL_CHARACTERS.test(text)) return refused("it holds control characters");
  if (!ROOT.test(text)) return refused("it is no PNG, ICO or SVG");
  const rasterized = await rasterizeSvgToPng(bytes, { size: RASTERIZED_SVG_PX, timeoutMs: svgTimeoutMs });
  return rasterized.ok ? shown("image/png", rasterized.png) : refused(rasterized.reason);
}

/**
 * The image when its own bytes, whatever its name, are a valid small PNG or ICO, or an SVG that rasterises cleanly to
 * a small PNG within the timeout.
 */
export async function checkedIcon(bytes: Uint8Array, { svgTimeoutMs = SVG_RASTERIZE_TIMEOUT_MS }: CheckIconOptions = {}): Promise<CheckedIcon> {
  if (bytes.length > MAX_ICON_BYTES) return refused(TOO_LARGE);
  if (bytes.length === 0) return refused("it is cut short or no readable text");
  if (startsWith(bytes, PNG_SIGNATURE)) {
    const status = validatePng(bytes);
    return status === "ok" ? shown("image/png", bytes) : refused(status === "too-wide" ? TOO_WIDE : BROKEN_IMAGE);
  }
  if (startsWith(bytes, ICO_SIGNATURE)) {
    const status = validateIco(bytes);
    return status === "ok" ? shown("image/x-icon", bytes) : refused(status === "too-wide" ? TOO_WIDE : BROKEN_IMAGE);
  }
  return checkedSvg(bytes, svgTimeoutMs);
}
