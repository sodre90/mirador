import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { isAbsolute, sep } from "node:path";
import { MAX_IMAGE_BYTES } from "./images.ts";

const ascii = (text: string) => [...text].map((character) => character.charCodeAt(0));

const startsWith = (bytes: Uint8Array, signature: number[], offset = 0) => signature.every((byte, index) => bytes[offset + index] === byte);

const signatures: [mimeType: string, matches: (header: Uint8Array) => boolean][] = [
  ["image/png", (header) => startsWith(header, [0x89, ...ascii("PNG\r\n"), 0x1a, 0x0a])],
  ["image/jpeg", (header) => startsWith(header, [0xff, 0xd8, 0xff])],
  ["image/gif", (header) => startsWith(header, ascii("GIF87a")) || startsWith(header, ascii("GIF89a"))],
  ["image/webp", (header) => startsWith(header, ascii("RIFF")) && startsWith(header, ascii("WEBP"), 8)],
];

export const imageTypeOf = (header: Uint8Array) => signatures.find(([, matches]) => matches(header))?.[0] ?? null;

const READ_WITHOUT_FOLLOWING = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

const isWithin = (root: string, candidate: string) => candidate === root || candidate.startsWith(root.endsWith(sep) ? root : root + sep);

/**
 * A file an agent named in its reply, opened without following symlinks or blocking on FIFOs and read whole from that
 * verified descriptor so header sniffing and response bytes cannot diverge via TOCTOU swaps.
 */
export async function localImage(
  path: string,
  { allowedRoots }: { allowedRoots?: string[] } = {},
): Promise<{ bytes: Uint8Array<ArrayBuffer>; mimeType: string } | null> {
  if (!isAbsolute(path)) return null;
  const realFile = await realpath(path).catch(() => null);
  if (!realFile) return null;
  if (allowedRoots) {
    const realRoots = (await Promise.all(allowedRoots.map((root) => realpath(root).catch(() => null)))).filter((root): root is string => root !== null);
    if (!realRoots.some((root) => isWithin(root, realFile))) return null;
  }
  const before = await lstat(realFile).catch(() => null);
  if (!before?.isFile() || before.size > MAX_IMAGE_BYTES) return null;
  const handle = await open(realFile, READ_WITHOUT_FOLLOWING).catch(() => null);
  if (!handle) return null;
  try {
    const opened = await handle.stat({ bigint: true });
    const [pathNow, there] = await Promise.all([realpath(realFile).catch(() => null), lstat(realFile, { bigint: true }).catch(() => null)]);
    if (!opened.isFile() || Number(opened.size) > MAX_IMAGE_BYTES || pathNow !== realFile || there?.ino !== opened.ino || there.dev !== opened.dev) return null;
    const size = Number(opened.size);
    const bytes = new Uint8Array(new ArrayBuffer(size));
    let offset = 0;
    while (offset < size) {
      const { bytesRead } = await handle.read(bytes, offset, size - offset, offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    const content = offset === size ? bytes : bytes.slice(0, offset);
    const mimeType = imageTypeOf(content.subarray(0, 12));
    return mimeType ? { bytes: content, mimeType } : null;
  } finally {
    await handle.close();
  }
}
