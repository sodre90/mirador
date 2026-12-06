import { lookup } from "node:dns/promises";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { readdir, rm, stat } from "node:fs/promises";
import { isIP } from "node:net";
import { join } from "node:path";
import { HostProblemError } from "../shared/host-problems.ts";
import { isRoomId } from "../shared/machines.ts";
import {
  isGifContentFilter,
  isGifProvider,
  isRoomGifId,
  MAX_ROOM_GIF_TITLE,
  roomGifMimeType,
  roomGifPreviewUrl,
  type GifContentFilter,
  type GifProvider,
  type GifSearchSetting,
  type GifSearchSettingsRequest,
  type RoomGif,
  type RoomGifExtension,
  type RoomGifHit,
} from "../shared/room-gifs.ts";
import { oneLine } from "../shared/written-text.ts";

export const MAX_ROOM_GIF_BYTES = 15 * 1024 * 1024;
/** Largest raw GIF/WebP payload passed into an agent prompt (keeps base64 safely under providers' 5 MB image limit). */
export const MAX_AGENT_GIF_BYTES = 3_500_000;
const MAX_PREVIEW_BYTES = 5 * 1024 * 1024;
const MAX_HTML_BYTES = 512 * 1024;
const MAX_REDIRECTS = 3;
const FETCH_TIMEOUT_MS = 15_000;
const TOKEN_TTL_MS = 15 * 60_000;
const MAX_CACHED_TOKENS = 2_000;
const SEARCH_LIMIT = 24;

export interface DetectedRoomGif {
  extension: RoomGifExtension;
  width?: number;
  height?: number;
}

const ascii = (bytes: Uint8Array, from: number, to: number) => String.fromCharCode(...bytes.subarray(from, to));

/** Checks GIF87a/GIF89a or WebP magic bytes and extracts dimensions from the header; returns null for any other data. */
export function detectRoomGif(bytes: Uint8Array): DetectedRoomGif | null {
  if (bytes.byteLength < 12) return null;
  const header = ascii(bytes, 0, 6);
  if (header === "GIF87a" || header === "GIF89a") {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const width = view.getUint16(6, true);
    const height = view.getUint16(8, true);
    return { extension: "gif", ...(width > 0 && height > 0 && { width, height }) };
  }
  if (ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 12) === "WEBP") {
    const dimensions = webpDimensions(bytes);
    return { extension: "webp", ...dimensions };
  }
  return null;
}

function webpDimensions(bytes: Uint8Array): { width?: number; height?: number } {
  if (bytes.byteLength < 30) return {};
  const chunk = ascii(bytes, 12, 16);
  if (chunk === "VP8X") {
    const width = 1 + (bytes[24]! | (bytes[25]! << 8) | (bytes[26]! << 16));
    const height = 1 + (bytes[27]! | (bytes[28]! << 8) | (bytes[29]! << 16));
    return width > 0 && height > 0 ? { width, height } : {};
  }
  if (chunk === "VP8L" && bytes[20] === 0x2f) {
    const bits = bytes[21]! | (bytes[22]! << 8) | (bytes[23]! << 16) | (bytes[24]! << 24);
    const width = (bits & 0x3fff) + 1;
    const height = ((bits >> 14) & 0x3fff) + 1;
    return width > 0 && height > 0 ? { width, height } : {};
  }
  if (chunk === "VP8 " && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const width = view.getUint16(26, true) & 0x3fff;
    const height = view.getUint16(28, true) & 0x3fff;
    return width > 0 && height > 0 ? { width, height } : {};
  }
  return {};
}

export function cleanGifTitle(title: string): string {
  return oneLine(title).trim().slice(0, MAX_ROOM_GIF_TITLE);
}

function skipGifSubBlocks(bytes: Uint8Array, start: number): number {
  let pos = start;
  while (pos < bytes.byteLength) {
    const size = bytes[pos++]!;
    if (size === 0) return pos;
    pos += size;
    if (pos > bytes.byteLength) return -1;
  }
  return -1;
}

/**
 * Extracts a single static frame from an animated GIF87a/GIF89a, keeping its logical screen descriptor,
 * color tables, and transparency extension; returns `bytes` unchanged when the GIF already has only one frame,
 * or `null` when the stream is malformed.
 */
export function extractGifFirstFrame(bytes: Uint8Array): Uint8Array | null {
  if (bytes.byteLength < 14) return null;
  const header = ascii(bytes, 0, 6);
  if (header !== "GIF87a" && header !== "GIF89a") return null;
  const packed = bytes[10]!;
  const gctSize = packed & 0x80 ? 3 * (1 << ((packed & 7) + 1)) : 0;
  const headerEnd = 13 + gctSize;
  if (headerEnd >= bytes.byteLength) return null;

  let pos = headerEnd;
  let gce: Uint8Array | null = null;
  let frameStart = -1;
  let frameEnd = -1;
  let hasSecondFrame = false;

  while (pos < bytes.byteLength) {
    const intro = bytes[pos]!;
    if (intro === 0x3b) break;
    if (intro === 0x21) {
      if (pos + 2 > bytes.byteLength) return null;
      const label = bytes[pos + 1]!;
      const next = skipGifSubBlocks(bytes, pos + 2);
      if (next < 0) return null;
      if (frameStart < 0 && label === 0xf9) {
        gce = bytes.slice(pos, next);
        if (gce.byteLength === 8) {
          gce[3] = gce[3]! & ~0x1c;
          gce[4] = 0;
          gce[5] = 0;
        }
      }
      pos = next;
      continue;
    }
    if (intro === 0x2c) {
      if (frameStart >= 0) {
        hasSecondFrame = true;
        break;
      }
      if (pos + 10 > bytes.byteLength) return null;
      const imgPacked = bytes[pos + 9]!;
      const lctSize = imgPacked & 0x80 ? 3 * (1 << ((imgPacked & 7) + 1)) : 0;
      const lzwStart = pos + 10 + lctSize;
      if (lzwStart + 1 > bytes.byteLength) return null;
      const next = skipGifSubBlocks(bytes, lzwStart + 1);
      if (next < 0) return null;
      frameStart = pos;
      frameEnd = next;
      pos = next;
      continue;
    }
    return null;
  }

  if (frameStart < 0 || frameEnd < 0) return null;
  if (!hasSecondFrame) return bytes;

  const gceLen = gce?.byteLength ?? 0;
  const frameLen = frameEnd - frameStart;
  const out = new Uint8Array(headerEnd + gceLen + frameLen + 1);
  out.set(bytes.subarray(0, headerEnd), 0);
  if (gce) out.set(gce, headerEnd);
  out.set(bytes.subarray(frameStart, frameEnd), headerEnd + gceLen);
  out[headerEnd + gceLen + frameLen] = 0x3b;
  return out;
}

const wrapRiffWebp = (payload: Uint8Array): Uint8Array => {
  const out = new Uint8Array(12 + payload.byteLength);
  out.set([0x52, 0x49, 0x46, 0x46], 0); // "RIFF"
  new DataView(out.buffer).setUint32(4, 4 + payload.byteLength, true);
  out.set([0x57, 0x45, 0x42, 0x50], 8); // "WEBP"
  out.set(payload, 12);
  return out;
};

/**
 * Extracts the first frame of an animated WebP container (`VP8X` with animation flag + `ANMF`) as a static WebP;
 * returns `bytes` unchanged when the WebP is already static, or `null` if malformed.
 */
export function extractWebpFirstFrame(bytes: Uint8Array): Uint8Array | null {
  if (bytes.byteLength < 16 || ascii(bytes, 0, 4) !== "RIFF" || ascii(bytes, 8, 12) !== "WEBP") return null;
  if (ascii(bytes, 12, 16) !== "VP8X") return bytes;
  if (bytes.byteLength < 30) return null;
  const flags = bytes[20]!;
  if ((flags & 0x02) === 0) return bytes;

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 12;
  while (pos + 8 <= bytes.byteLength) {
    const fourcc = ascii(bytes, pos, pos + 4);
    const size = view.getUint32(pos + 4, true);
    const dataStart = pos + 8;
    const paddedEnd = dataStart + size + (size & 1);
    if (paddedEnd > bytes.byteLength) return null;
    if (fourcc === "ANMF") {
      if (size <= 16) return null;
      const frameWMinus1 = bytes[dataStart + 6]! | (bytes[dataStart + 7]! << 8) | (bytes[dataStart + 8]! << 16);
      const frameHMinus1 = bytes[dataStart + 9]! | (bytes[dataStart + 10]! << 8) | (bytes[dataStart + 11]! << 16);
      let sub = dataStart + 16;
      const frameLimit = dataStart + size;
      let alphChunk: Uint8Array | null = null;
      let imageChunk: Uint8Array | null = null;
      while (sub + 8 <= frameLimit) {
        const subCc = ascii(bytes, sub, sub + 4);
        const subSize = view.getUint32(sub + 4, true);
        const subEnd = sub + 8 + subSize + (subSize & 1);
        if (subEnd > frameLimit) return null;
        if (subCc === "ALPH") alphChunk = bytes.subarray(sub, subEnd);
        else if (subCc === "VP8 " || subCc === "VP8L") {
          imageChunk = bytes.subarray(sub, subEnd);
          break;
        }
        sub = subEnd;
      }
      if (!imageChunk) return null;
      if (!alphChunk) return wrapRiffWebp(imageChunk);
      const vp8x = new Uint8Array(18);
      vp8x.set([0x56, 0x50, 0x38, 0x58], 0); // "VP8X"
      new DataView(vp8x.buffer).setUint32(4, 10, true);
      vp8x[8] = 0x10; // alpha flag only (no animation)
      vp8x[12] = frameWMinus1 & 0xff;
      vp8x[13] = (frameWMinus1 >> 8) & 0xff;
      vp8x[14] = (frameWMinus1 >> 16) & 0xff;
      vp8x[15] = frameHMinus1 & 0xff;
      vp8x[16] = (frameHMinus1 >> 8) & 0xff;
      vp8x[17] = (frameHMinus1 >> 16) & 0xff;
      const payload = new Uint8Array(vp8x.byteLength + alphChunk.byteLength + imageChunk.byteLength);
      payload.set(vp8x, 0);
      payload.set(alphChunk, vp8x.byteLength);
      payload.set(imageChunk, vp8x.byteLength + alphChunk.byteLength);
      return wrapRiffWebp(payload);
    }
    pos = paddedEnd;
  }
  return null;
}

/**
 * Prepares a room GIF or WebP for a multimodal agent prompt: extracts the first frame from animated files so
 * providers receive a compact static image, and drops payloads that still exceed `maxBytes` rather than failing the turn.
 */
export function gifBytesForAgent(
  bytes: Uint8Array,
  maxBytes = MAX_AGENT_GIF_BYTES,
): { bytes: Uint8Array; extension: RoomGifExtension } | null {
  const detected = detectRoomGif(bytes);
  if (!detected) return null;
  const prepared =
    detected.extension === "gif"
      ? (extractGifFirstFrame(bytes) ?? bytes)
      : (extractWebpFirstFrame(bytes) ?? bytes);
  if (prepared.byteLength > maxBytes) return null;
  return { bytes: prepared, extension: detected.extension };
}

/** GIFs sent in rooms, stored on the room host under `<dataDir>/room-gifs/<roomId>/` so every viewer loads them from `'self'`. */
export class RoomGifStore {
  constructor(private readonly directory: string) {}

  async save(roomId: string, bytes: Uint8Array, title = ""): Promise<RoomGif> {
    if (bytes.byteLength > MAX_ROOM_GIF_BYTES) {
      throw new HostProblemError({ code: "room-gif-at-most", megabytes: MAX_ROOM_GIF_BYTES / 1024 / 1024 });
    }
    const detected = detectRoomGif(bytes);
    if (!detected) throw new HostProblemError({ code: "room-gif-unsupported" });
    const id = `${crypto.randomUUID()}.${detected.extension}`;
    const dir = this.folder(roomId);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    await Bun.write(join(dir, id), bytes);
    return {
      id,
      title: cleanGifTitle(title),
      ...(detected.width !== undefined && detected.height !== undefined && { width: detected.width, height: detected.height }),
    };
  }

  existsSync(roomId: string, gifId: string): boolean {
    if (!isRoomId(roomId) || !isRoomGifId(gifId)) return false;
    return existsSync(join(this.directory, roomId, gifId));
  }

  path(roomId: string, gifId: string): string | null {
    if (!this.existsSync(roomId, gifId)) return null;
    return join(this.directory, roomId, gifId);
  }

  file(roomId: string, gifId: string) {
    if (!isRoomId(roomId) || !isRoomGifId(gifId)) throw new HostProblemError({ code: "room-gif-missing" });
    return Bun.file(join(this.directory, roomId, gifId), { type: roomGifMimeType(gifId) });
  }

  /** Copies a GIF into another room so deleting the source room never breaks messages in the destination room. */
  async copy(fromRoomId: string, gifId: string, toRoomId: string, title: string, width?: number, height?: number): Promise<RoomGif> {
    if (!this.existsSync(fromRoomId, gifId)) throw new HostProblemError({ code: "room-gif-missing" });
    if (fromRoomId === toRoomId) {
      return { id: gifId, title: cleanGifTitle(title), ...(width !== undefined && height !== undefined && { width, height }) };
    }
    const bytes = new Uint8Array(await this.file(fromRoomId, gifId).arrayBuffer());
    return this.save(toRoomId, bytes, title);
  }

  deleteRoom(roomId: string) {
    if (isRoomId(roomId)) rmSync(join(this.directory, roomId), { recursive: true, force: true });
  }

  /** Deletes uploaded GIFs no room message uses that are older than `changedBefore`. */
  async deleteUnused(usedIn: (roomId: string) => Set<string>, changedBefore: number) {
    const folders = await readdir(this.directory, { withFileTypes: true }).catch(() => []);
    for (const { name: roomId } of folders.filter((entry) => entry.isDirectory() && isRoomId(entry.name))) {
      const used = usedIn(roomId);
      const stored = await readdir(join(this.directory, roomId)).catch(() => []);
      for (const gifId of stored.filter((id) => isRoomGifId(id) && !used.has(id))) {
        const path = join(this.directory, roomId, gifId);
        const info = await stat(path).catch(() => null);
        if (info && info.mtimeMs < changedBefore) await rm(path, { force: true });
      }
    }
  }

  private folder(roomId: string) {
    if (!isRoomId(roomId)) throw new HostProblemError({ code: "room-gone" });
    return join(this.directory, roomId);
  }
}

/** Whether an IPv4 or IPv6 literal is loopback, private, link-local, CGNAT, multicast or unspecified. */
export function isPrivateOrReservedIp(ip: string): boolean {
  const normalized = ip.toLowerCase().replace(/^\[|\]$/g, "");
  if (normalized.startsWith("::ffff:")) {
    const mapped = normalized.slice(7);
    if (mapped.includes(".")) return isPrivateOrReservedIp(mapped);
    const parts = mapped.split(":");
    if (parts.length === 2) {
      const hi = parseInt(parts[0]!, 16);
      const lo = parseInt(parts[1]!, 16);
      if (!Number.isNaN(hi) && !Number.isNaN(lo)) {
        return isPrivateOrReservedIp(`${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`);
      }
    }
  }
  const version = isIP(normalized);
  if (version === 4) {
    const [a, b] = normalized.split(".").map(Number) as [number, number, number, number];
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 198 && (b === 18 || b === 19)) ||
      a >= 224
    );
  }
  if (version === 6) {
    if (normalized === "::" || normalized === "::1") return true;
    const firstGroup = parseInt(normalized.split(":")[0] || "0", 16);
    if (Number.isNaN(firstGroup)) return true;
    // fc00::/7 (ULA), fe80::/10 (link-local), ff00::/8 (multicast)
    return (firstGroup & 0xfe00) === 0xfc00 || (firstGroup & 0xffc0) === 0xfe80 || (firstGroup & 0xff00) === 0xff00;
  }
  return true;
}

async function assertSafeUrl(raw: string, allowLoopback: boolean): Promise<URL> {
  const url = URL.parse(raw);
  if (!url) throw new HostProblemError({ code: "room-gif-url-invalid" });
  const allowedProtocol = url.protocol === "https:" || (allowLoopback && url.protocol === "http:");
  if (!allowedProtocol || url.username || url.password || !url.hostname) {
    throw new HostProblemError({ code: "room-gif-url-invalid" });
  }
  if (allowLoopback) return url;
  const host = url.hostname.toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) {
    throw new HostProblemError({ code: "room-gif-url-invalid" });
  }
  if (isIP(host)) {
    if (isPrivateOrReservedIp(host)) throw new HostProblemError({ code: "room-gif-url-invalid" });
    return url;
  }
  let addresses: { address: string }[];
  try {
    addresses = await lookup(host, { all: true });
  } catch {
    throw new HostProblemError({ code: "room-gif-url-invalid" });
  }
  if (addresses.length === 0 || addresses.some(({ address }) => isPrivateOrReservedIp(address))) {
    throw new HostProblemError({ code: "room-gif-url-invalid" });
  }
  return url;
}

async function readWithin(response: Response, maxBytes: number): Promise<Uint8Array> {
  const announced = Number(response.headers.get("content-length") ?? 0);
  if (announced > maxBytes) {
    throw new HostProblemError({ code: "room-gif-at-most", megabytes: Math.round(maxBytes / 1024 / 1024) });
  }
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new HostProblemError({ code: "room-gif-at-most", megabytes: Math.round(maxBytes / 1024 / 1024) });
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

async function safeFetch(rawUrl: string, { maxBytes, allowLoopback, accept }: { maxBytes: number; allowLoopback: boolean; accept?: string }): Promise<{ url: string; contentType: string; bytes: Uint8Array }> {
  let current = rawUrl;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const parsed = await assertSafeUrl(current, allowLoopback);
    let response: Response;
    try {
      response = await fetch(parsed.toString(), {
        redirect: "manual",
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        headers: { ...(accept && { Accept: accept }), "User-Agent": "Mirador" },
      });
    } catch (error) {
      throw new HostProblemError({ code: "room-gif-fetch-failed", detail: error instanceof Error ? error.message : String(error) });
    }
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location || hop === MAX_REDIRECTS) throw new HostProblemError({ code: "room-gif-fetch-failed", detail: `HTTP ${response.status}` });
      current = new URL(location, parsed).toString();
      continue;
    }
    if (!response.ok) {
      throw new HostProblemError({ code: "room-gif-fetch-failed", detail: `HTTP ${response.status}` });
    }
    const bytes = await readWithin(response, maxBytes);
    return { url: parsed.toString(), contentType: (response.headers.get("content-type") ?? "").toLowerCase(), bytes };
  }
  throw new HostProblemError({ code: "room-gif-fetch-failed", detail: "too many redirects" });
}

const decodeHtmlEntities = (value: string) =>
  value.replaceAll("&amp;", "&").replaceAll("&quot;", '"').replaceAll("&#39;", "'").replaceAll("&lt;", "<").replaceAll("&gt;", ">");

/** Extracts the image URL and optional title from an HTML share page (e.g., GIPHY, Tenor or KLIPY link). */
export function extractGifFromHtml(html: string, baseUrl: string): { imageUrl: string; title: string } | null {
  const metas = [...html.matchAll(/<meta\b[^>]*>/gi)].map((match) => match[0]);
  const attrOf = (tag: string, name: string) => {
    const match = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i").exec(tag);
    return match ? decodeHtmlEntities(match[1] ?? match[2] ?? "") : null;
  };
  const metaContent = (keys: string[]) => {
    for (const tag of metas) {
      const key = (attrOf(tag, "property") ?? attrOf(tag, "name") ?? "").toLowerCase();
      if (keys.includes(key)) {
        const content = attrOf(tag, "content")?.trim();
        if (content) return content;
      }
    }
    return null;
  };
  const rawImage = metaContent(["og:image:secure_url", "og:image", "twitter:image", "twitter:image:src"]);
  if (!rawImage) return null;
  const resolved = URL.parse(rawImage, baseUrl)?.toString();
  if (!resolved) return null;
  const rawTitle = metaContent(["og:title", "twitter:title"]) ?? (/<title[^>]*>([^<]+)<\/title>/i.exec(html)?.[1] ? decodeHtmlEntities(/<title[^>]*>([^<]+)<\/title>/i.exec(html)![1]!) : "");
  return { imageUrl: resolved, title: cleanGifTitle(rawTitle) };
}

const KLIPY_FILTER: Record<GifContentFilter, string> = {
  unfiltered: "off",
  "pg-13": "low",
  pg: "medium",
  g: "high",
};

const GIPHY_RATING: Record<GifContentFilter, string> = {
  unfiltered: "r",
  "pg-13": "pg-13",
  pg: "pg",
  g: "g",
};

interface RawGifResult {
  title: string;
  previewUrl: string;
  fullUrl: string;
  width: number;
  height: number;
}

const positiveInt = (value: unknown, fallback: number) => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : fallback;
};

const firstNonEmpty = (...values: unknown[]) => values.find((value): value is string => typeof value === "string" && value.trim().length > 0) ?? "";

/** Parses KLIPY's Tenor-v2 response (`results[].media_formats`) and falls back to KLIPY v1 (`data.data[].files`). */
export function parseKlipyResults(payload: unknown): { items: RawGifResult[]; nextCursor: string | null } {
  if (typeof payload !== "object" || payload === null) return { items: [], nextCursor: null };
  const record = payload as Record<string, unknown>;
  const v2Results = Array.isArray(record.results) ? record.results : null;
  if (v2Results) {
    const items: RawGifResult[] = [];
    for (const entry of v2Results) {
      if (typeof entry !== "object" || entry === null) continue;
      const item = entry as Record<string, unknown>;
      const formats = (typeof item.media_formats === "object" && item.media_formats !== null ? item.media_formats : {}) as Record<string, { url?: string; dims?: number[]; size?: number }>;
      const preview = formats.tinygif ?? formats.nanogif ?? formats.mediumgif ?? formats.gif;
      const full = formats.mediumgif && (formats.gif?.size ?? 0) > 6 * 1024 * 1024 ? formats.mediumgif : (formats.gif ?? formats.mediumgif ?? preview);
      if (!preview?.url || !full?.url) continue;
      const dims = Array.isArray(preview.dims) ? preview.dims : Array.isArray(full.dims) ? full.dims : [];
      items.push({
        title: cleanGifTitle(firstNonEmpty(item.content_description, item.title, item.h1_title)),
        previewUrl: preview.url,
        fullUrl: full.url,
        width: positiveInt(dims[0], 200),
        height: positiveInt(dims[1], 150),
      });
    }
    const next = typeof record.next === "string" && record.next ? record.next : null;
    return { items, nextCursor: next };
  }

  const data = typeof record.data === "object" && record.data !== null ? (record.data as Record<string, unknown>) : null;
  const v1List = Array.isArray(data?.data) ? data.data : Array.isArray(data?.items) ? data.items : [];
  const items: RawGifResult[] = [];
  for (const entry of v1List) {
    if (typeof entry !== "object" || entry === null) continue;
    const item = entry as Record<string, unknown>;
    const files = (item.file ?? item.files ?? {}) as Record<string, Record<string, { url?: string; width?: number; height?: number }>>;
    const preview = files.sm?.gif ?? files.xs?.gif ?? files.md?.gif ?? files.hd?.gif;
    const full = files.md?.gif ?? files.hd?.gif ?? preview;
    if (!preview?.url || !full?.url) continue;
    items.push({
      title: cleanGifTitle(firstNonEmpty(item.title)),
      previewUrl: preview.url,
      fullUrl: full.url,
      width: positiveInt(preview.width ?? full.width, 200),
      height: positiveInt(preview.height ?? full.height, 150),
    });
  }
  const hasNext = data?.has_next === true && typeof data.current_page === "number";
  return { items, nextCursor: hasNext ? String((data.current_page as number) + 1) : null };
}

/** Parses GIPHY's search/trending response (`data[].images`). */
export function parseGiphyResults(payload: unknown): { items: RawGifResult[]; nextCursor: string | null } {
  if (typeof payload !== "object" || payload === null) return { items: [], nextCursor: null };
  const record = payload as Record<string, unknown>;
  const list = Array.isArray(record.data) ? record.data : [];
  const items: RawGifResult[] = [];
  for (const entry of list) {
    if (typeof entry !== "object" || entry === null) continue;
    const item = entry as Record<string, unknown>;
    const images = (typeof item.images === "object" && item.images !== null ? item.images : {}) as Record<string, { url?: string; width?: string | number; height?: string | number; size?: string | number }>;
    const preview = images.fixed_width ?? images.fixed_width_small ?? images.downsized ?? images.original;
    const originalSize = Number(images.original?.size ?? 0);
    const full =
      images.downsized?.url && originalSize > 6 * 1024 * 1024
        ? images.downsized
        : (images.original?.url ? images.original : (images.downsized ?? preview));
    if (!preview?.url || !full?.url) continue;
    items.push({
      title: cleanGifTitle(firstNonEmpty(item.title, item.alt_text)),
      previewUrl: preview.url,
      fullUrl: full.url,
      width: positiveInt(preview.width, 200),
      height: positiveInt(preview.height, 150),
    });
  }
  const pagination = (typeof record.pagination === "object" && record.pagination !== null ? record.pagination : null) as { count?: number; offset?: number; total_count?: number } | null;
  const nextOffset = pagination ? (pagination.offset ?? 0) + (pagination.count ?? items.length) : 0;
  const nextCursor = pagination && nextOffset < (pagination.total_count ?? 0) && items.length > 0 ? String(nextOffset) : null;
  return { items, nextCursor };
}

export interface GifSettingsStore {
  gifSearchSettings(): { provider: GifProvider; filter: GifContentFilter; klipyKey: string | null; giphyKey: string | null };
  setGifSearchSettings(settings: GifSearchSettingsRequest): void;
}

export interface RoomGifServiceConfig {
  klipyApiUrl: string;
  giphyApiUrl: string;
  klipyApiKey: string | null;
  giphyApiKey: string | null;
  allowLoopbackGifUrls: boolean;
}

interface CachedHit {
  roomId: string;
  previewUrl: string;
  fullUrl: string;
  title: string;
  expiresAt: number;
}

/** Searches KLIPY/GIPHY (unfiltered by default), proxies previews from `'self'`, and downloads chosen or linked GIFs into `RoomGifStore`. */
export class RoomGifService {
  private readonly tokens = new Map<string, CachedHit>();

  constructor(
    readonly gifs: RoomGifStore,
    private readonly store: GifSettingsStore,
    private readonly config: RoomGifServiceConfig,
  ) {}

  setting(): GifSearchSetting {
    const saved = this.store.gifSearchSettings();
    const klipyKey = saved.klipyKey ?? this.config.klipyApiKey;
    const giphyKey = saved.giphyKey ?? this.config.giphyApiKey;
    // If the user configured only one provider's key via env var and hasn't saved a preference, prefer the ready one.
    const activeProvider =
      saved.provider === "klipy" && !klipyKey && giphyKey ? "giphy" : saved.provider === "giphy" && !giphyKey && klipyKey ? "klipy" : saved.provider;
    return {
      provider: activeProvider,
      filter: saved.filter,
      klipyKeySet: Boolean(klipyKey),
      giphyKeySet: Boolean(giphyKey),
      klipyKeyFromEnv: !saved.klipyKey && Boolean(this.config.klipyApiKey),
      giphyKeyFromEnv: !saved.giphyKey && Boolean(this.config.giphyApiKey),
      ready: activeProvider === "klipy" ? Boolean(klipyKey) : Boolean(giphyKey),
    };
  }

  saveSetting(request: GifSearchSettingsRequest): GifSearchSetting {
    if (!isGifProvider(request.provider) || !isGifContentFilter(request.filter)) {
      throw new HostProblemError({ code: "room-gif-settings-invalid" });
    }
    this.store.setGifSearchSettings({
      provider: request.provider,
      filter: request.filter,
      ...(request.klipyKey !== undefined && { klipyKey: request.klipyKey.trim() }),
      ...(request.giphyKey !== undefined && { giphyKey: request.giphyKey.trim() }),
    });
    return this.setting();
  }

  async search(roomId: string, query: string, cursor?: string): Promise<{ hits: RoomGifHit[]; nextCursor: string | null; provider: GifProvider; filter: GifContentFilter }> {
    const saved = this.store.gifSearchSettings();
    const state = this.setting();
    const key = state.provider === "klipy" ? (saved.klipyKey ?? this.config.klipyApiKey) : (saved.giphyKey ?? this.config.giphyApiKey);
    if (!key) throw new HostProblemError({ code: "room-gif-search-unconfigured" });
    const trimmed = query.trim();
    const url =
      state.provider === "klipy"
        ? this.klipyUrl(key, trimmed, state.filter, cursor)
        : this.giphyUrl(key, trimmed, state.filter, cursor);
    let response: Response;
    try {
      response = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), headers: { Accept: "application/json", "User-Agent": "Mirador" } });
    } catch (error) {
      throw new HostProblemError({ code: "room-gif-search-failed", detail: error instanceof Error ? error.message : String(error) });
    }
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      const detail = response.status === 401 || response.status === 403 ? `HTTP ${response.status} (check API key)` : `HTTP ${response.status}${text ? `: ${text.slice(0, 120)}` : ""}`;
      throw new HostProblemError({ code: "room-gif-search-failed", detail });
    }
    const payload = await response.json().catch(() => null);
    const parsed = state.provider === "klipy" ? parseKlipyResults(payload) : parseGiphyResults(payload);
    this.pruneTokens();
    const hits = parsed.items.map((item): RoomGifHit => {
      const token = crypto.randomUUID().replaceAll("-", "");
      this.tokens.set(this.tokenKey(roomId, token), {
        roomId,
        previewUrl: item.previewUrl,
        fullUrl: item.fullUrl,
        title: item.title,
        expiresAt: Date.now() + TOKEN_TTL_MS,
      });
      return {
        token,
        title: item.title,
        width: item.width,
        height: item.height,
        previewUrl: roomGifPreviewUrl(roomId, token),
      };
    });
    return { hits, nextCursor: parsed.nextCursor, provider: state.provider, filter: state.filter };
  }

  async preview(roomId: string, token: string): Promise<{ bytes: Uint8Array; mimeType: string } | null> {
    const entry = this.lookupToken(roomId, token);
    if (!entry) return null;
    const { bytes } = await safeFetch(entry.previewUrl, {
      maxBytes: MAX_PREVIEW_BYTES,
      allowLoopback: this.config.allowLoopbackGifUrls,
      accept: "image/gif,image/webp,*/*;q=0.5",
    });
    const detected = detectRoomGif(bytes);
    if (!detected) return null;
    return { bytes, mimeType: detected.extension === "gif" ? "image/gif" : "image/webp" };
  }

  async saveFromSearch(roomId: string, token: string): Promise<RoomGif> {
    const entry = this.lookupToken(roomId, token);
    if (!entry) throw new HostProblemError({ code: "room-gif-token-expired" });
    const { bytes } = await safeFetch(entry.fullUrl, {
      maxBytes: MAX_ROOM_GIF_BYTES,
      allowLoopback: this.config.allowLoopbackGifUrls,
      accept: "image/gif,image/webp,*/*;q=0.5",
    });
    return this.gifs.save(roomId, bytes, entry.title);
  }

  async saveFromUrl(roomId: string, rawUrl: string): Promise<RoomGif> {
    const first = await safeFetch(rawUrl.trim(), {
      maxBytes: MAX_ROOM_GIF_BYTES,
      allowLoopback: this.config.allowLoopbackGifUrls,
      accept: "image/gif,image/webp,text/html;q=0.8,*/*;q=0.5",
    });
    if (detectRoomGif(first.bytes)) {
      const guessedTitle = titleFromUrl(first.url);
      return this.gifs.save(roomId, first.bytes, guessedTitle);
    }
    if (first.contentType.includes("text/html") && first.bytes.byteLength <= MAX_HTML_BYTES) {
      const html = new TextDecoder().decode(first.bytes);
      const extracted = extractGifFromHtml(html, first.url);
      if (extracted) {
        const second = await safeFetch(extracted.imageUrl, {
          maxBytes: MAX_ROOM_GIF_BYTES,
          allowLoopback: this.config.allowLoopbackGifUrls,
          accept: "image/gif,image/webp,*/*;q=0.5",
        });
        return this.gifs.save(roomId, second.bytes, extracted.title || titleFromUrl(extracted.imageUrl));
      }
    }
    throw new HostProblemError({ code: "room-gif-unsupported" });
  }

  private klipyUrl(key: string, query: string, filter: GifContentFilter, cursor?: string) {
    const endpoint = query ? "/v2/search" : "/v2/featured";
    const params = new URLSearchParams({
      key,
      limit: String(SEARCH_LIMIT),
      contentfilter: KLIPY_FILTER[filter],
      media_filter: "gif,mediumgif,tinygif,nanogif",
    });
    if (query) params.set("q", query);
    if (cursor) params.set("pos", cursor);
    return `${this.config.klipyApiUrl}${endpoint}?${params}`;
  }

  private giphyUrl(key: string, query: string, filter: GifContentFilter, cursor?: string) {
    const endpoint = query ? "/v1/gifs/search" : "/v1/gifs/trending";
    const params = new URLSearchParams({
      api_key: key,
      limit: String(SEARCH_LIMIT),
      rating: GIPHY_RATING[filter],
    });
    if (query) params.set("q", query);
    if (cursor && /^\d+$/.test(cursor)) params.set("offset", cursor);
    return `${this.config.giphyApiUrl}${endpoint}?${params}`;
  }

  private tokenKey(roomId: string, token: string) {
    return `${roomId}:${token}`;
  }

  private lookupToken(roomId: string, token: string): CachedHit | null {
    const key = this.tokenKey(roomId, token);
    const entry = this.tokens.get(key);
    if (!entry) return null;
    if (entry.expiresAt < Date.now()) {
      this.tokens.delete(key);
      return null;
    }
    return entry;
  }

  private pruneTokens() {
    const now = Date.now();
    for (const [key, entry] of this.tokens) {
      if (entry.expiresAt < now || this.tokens.size > MAX_CACHED_TOKENS) this.tokens.delete(key);
      else break;
    }
  }
}

function titleFromUrl(rawUrl: string): string {
  const path = URL.parse(rawUrl)?.pathname ?? "";
  const segment = path.split("/").filter(Boolean).at(-1) ?? "";
  const withoutExt = segment.replace(/\.(gif|webp)$/i, "");
  let decoded = withoutExt;
  try {
    decoded = decodeURIComponent(withoutExt);
  } catch {
    decoded = withoutExt;
  }
  return cleanGifTitle(decoded.replace(/[-_]+/g, " "));
}
