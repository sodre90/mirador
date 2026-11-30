import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, realpath, type FileHandle } from "node:fs/promises";
import { basename, extname } from "node:path";
import type { ShownFileView } from "../shared/shown-file.ts";
import { MAX_IMAGE_BYTES } from "./images.ts";
import { imageTypeOf } from "./local-images.ts";
import { openingOf, TEXT_SNIFF_BYTES, startsLikeText } from "./system-open.ts";

export const MAX_SHOWN_TEXT_BYTES = 1024 * 1024;
export const MAX_PDF_BYTES = 25 * 1024 * 1024;

const PDF_SIGNATURE = "%PDF-";
/** PDF readers take a file whose signature follows some other bytes, within this many. */
const PDF_SIGNATURE_WITHIN = 1024;
const IMAGE_HEADER_BYTES = 12;

const MARKDOWN_EXTENSIONS = [".md", ".markdown"];
const HTML_EXTENSIONS = [".html", ".htm"];

/** Windows knows neither flag. Without waiting, so that a FIFO put there meanwhile does not hang the host. */
const READ_WITHOUT_FOLLOWING = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

export interface OpenedFile {
  handle: FileHandle;
  size: number;
}

/**
 * The regular file at its real path, or null when there is none there by now: it is gone, or a link, a folder, a FIFO or
 * a device, or a folder on the way to it became a link. What was opened is checked, as the path may change at any time.
 */
export async function openRegularFile(realFile: string): Promise<OpenedFile | null> {
  const before = await lstat(realFile).catch(() => null);
  if (!before?.isFile()) return null;
  const handle = await open(realFile, READ_WITHOUT_FOLLOWING).catch((error: NodeJS.ErrnoException) => {
    if (["ENOENT", "ENOTDIR", "ELOOP", "ENXIO"].includes(error.code ?? "")) return null;
    throw error;
  });
  if (!handle) return null;
  try {
    const opened = await handle.stat({ bigint: true });
    const [pathNow, there] = await Promise.all([realpathOrNull(realFile), lstat(realFile, { bigint: true }).catch(() => null)]);
    if (opened.isFile() && pathNow === realFile && there?.ino === opened.ino && there.dev === opened.dev) return { handle, size: Number(opened.size) };
  } catch (error) {
    await handle.close();
    throw error;
  }
  await handle.close();
  return null;
}

const realpathOrNull = (path: string) => realpath(path).catch(() => null);

async function startOf({ handle }: OpenedFile) {
  const { buffer, bytesRead } = await handle.read(Buffer.alloc(TEXT_SNIFF_BYTES), 0, TEXT_SNIFF_BYTES, 0);
  return buffer.subarray(0, bytesRead);
}

function viewBySize(view: ShownFileView, size: number, most: number): ShownFileView {
  return size <= most ? view : { kind: "download", because: "too-large" };
}

function looksLikePdf(start: Buffer, extension: string) {
  const signatureAt = start.subarray(0, PDF_SIGNATURE_WITHIN).indexOf(PDF_SIGNATURE);
  return signatureAt === 0 || (signatureAt > 0 && extension === ".pdf");
}

function textViewOf(extension: string): ShownFileView {
  if (MARKDOWN_EXTENSIONS.includes(extension)) return { kind: "markdown" };
  if (HTML_EXTENSIONS.includes(extension)) return { kind: "html" };
  if (extension === ".svg") return { kind: "image", mimeType: "image/svg+xml" };
  return { kind: "text" };
}

/** A program is only a download, whatever it holds; other files show by what they hold, and text by its file's name. */
export async function viewOf(realFile: string, opened: OpenedFile): Promise<ShownFileView> {
  if (openingOf(realFile) === "refused") return { kind: "download", because: "program" };
  const extension = extname(realFile).toLowerCase();
  const start = await startOf(opened);
  const imageType = imageTypeOf(start.subarray(0, IMAGE_HEADER_BYTES));
  if (imageType) return viewBySize({ kind: "image", mimeType: imageType }, opened.size, MAX_IMAGE_BYTES);
  if (looksLikePdf(start, extension)) return viewBySize({ kind: "pdf" }, opened.size, MAX_PDF_BYTES);
  if (!startsLikeText(start)) return { kind: "download", because: "no-view" };
  return viewBySize(textViewOf(extension), opened.size, MAX_SHOWN_TEXT_BYTES);
}

interface Grant {
  conversationId: string;
  realFile: string;
  expiresAt: number;
}

const GRANT_LIFETIME_MS = 12 * 60 * 60 * 1000;
const MOST_GRANTS = 200;

/** The files pages were shown from links, each under an id nobody guesses: until it expires, or newer ones take its place. */
export class FileGrants {
  private readonly grants = new Map<string, Grant>();
  private readonly now: () => number;
  private readonly lifetimeMs: number;
  private readonly most: number;

  constructor({ now = Date.now, lifetimeMs = GRANT_LIFETIME_MS, most = MOST_GRANTS }: { now?: () => number; lifetimeMs?: number; most?: number } = {}) {
    this.now = now;
    this.lifetimeMs = lifetimeMs;
    this.most = most;
  }

  get held() {
    return this.grants.size;
  }

  /** The file's grant in the conversation if it has one, which then lasts as a new one would. */
  grant(conversationId: string, realFile: string) {
    this.forgetWhere(({ expiresAt }) => expiresAt <= this.now());
    const known = [...this.grants].find(([, grant]) => grant.conversationId === conversationId && grant.realFile === realFile)?.[0];
    const id = known ?? randomBytes(32).toString("base64url");
    // Deleted first, so that the map goes from the one granted longest ago to the latest.
    this.grants.delete(id);
    this.grants.set(id, { conversationId, realFile, expiresAt: this.now() + this.lifetimeMs });
    [...this.grants.keys()].slice(0, Math.max(0, this.grants.size - this.most)).forEach((oldest) => this.grants.delete(oldest));
    return id;
  }

  fileOf(conversationId: string, id: string): string | null {
    const grant = this.grants.get(id);
    return grant && grant.expiresAt > this.now() && grant.conversationId === conversationId ? grant.realFile : null;
  }

  forgetConversation(conversationId: string) {
    this.forgetWhere((grant) => grant.conversationId === conversationId);
  }

  private forgetWhere(isGone: (grant: Grant) => boolean) {
    this.grants.forEach((grant, id) => isGone(grant) && this.grants.delete(id));
  }
}

/** encodeURIComponent leaves these, which a header parameter's value may not hold. */
const UNENCODED_IN_PARAMETER = /['()*]/g;

/** The name in the plain form with anything but printable ASCII, quotes, backslashes and percent signs taken out, and whole in the encoded form browsers prefer. */
export function attachmentDisposition(name: string) {
  const plain = [...name].map((character) => (/^[\x20-\x7e]$/.test(character) && !/["\\%]/.test(character) ? character : "_")).join("");
  const encoded = encodeURIComponent(name.toWellFormed()).replace(UNENCODED_IN_PARAMETER, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${plain}"; filename*=UTF-8''${encoded}`;
}

const notFound = () => new Response("not found", { status: 404 });

/** Pages fetch the bytes or download them: a browser sent to the address shows nothing, and runs nothing of the file on the app's origin. */
const grantedFileHeaders = (name: string) => ({
  "Cache-Control": "private, no-store",
  "Content-Disposition": attachmentDisposition(name),
  "Content-Security-Policy": "sandbox; default-src 'none'",
  "Content-Type": "application/octet-stream",
  "X-Content-Type-Options": "nosniff",
});

const CHUNK_BYTES = 256 * 1024;

/** What reading an opened file to its end takes of its handle. */
export interface ReadHandle {
  read(buffer: Uint8Array<ArrayBuffer>, offset: number, length: number, position: number): Promise<{ buffer: Uint8Array<ArrayBuffer>; bytesRead: number }>;
  close(): Promise<void>;
}

/** The opened file's bytes as they are asked for, closing it once: at the end, or when nobody asks any more, which may be while a read is under way. */
export function bytesOf({ handle, size }: { handle: ReadHandle; size: number }) {
  let served = 0;
  let closed: Promise<void> | undefined;
  const close = () => (closed ??= handle.close());
  return new ReadableStream<Uint8Array<ArrayBuffer>>({
    async pull(controller) {
      try {
        const wanted = Math.min(CHUNK_BYTES, size - served);
        const { buffer, bytesRead } = await handle.read(new Uint8Array(wanted), 0, wanted, served);
        if (closed) return;
        served += bytesRead;
        if (bytesRead > 0) controller.enqueue(buffer.subarray(0, bytesRead));
        if (bytesRead > 0 && served < size) return;
        controller.close();
      } catch (error) {
        controller.error(error);
      }
      await close();
    },
    cancel: close,
  });
}

/** The file as it is now, up to the size it has now; one that grows while it is served is cut off there. */
export async function grantedFileResponse(grants: FileGrants, conversationId: string, id: string) {
  const realFile = grants.fileOf(conversationId, id);
  const opened = realFile === null ? null : await openRegularFile(realFile).catch(() => null);
  if (realFile === null || opened === null) return notFound();
  const headers = grantedFileHeaders(basename(realFile));
  return new Response(bytesOf(opened), { headers });
}
