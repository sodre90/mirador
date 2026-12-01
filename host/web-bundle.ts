import { createHash } from "node:crypto";
import { brotliCompressSync, constants } from "node:zlib";
import { CANVAS_ASSETS_ORIGIN_HEADER } from "../shared/protocol.ts";

const MIN_COMPRESS_BYTES = 1024;
const BROTLI_QUALITY = 6;
const COMPRESSIBLE_TYPE = /^(text\/|application\/javascript|application\/json|image\/svg\+xml)/i;

interface BundledAsset {
  bytes: Uint8Array<ArrayBuffer>;
  contentType: string;
  etag: string;
  immutable: boolean;
  compressible: boolean;
  br?: Uint8Array<ArrayBuffer>;
  gzip?: Uint8Array<ArrayBuffer>;
}

/** Parses `Accept-Encoding` and chooses `br` over `gzip` on equal quality, ignoring encodings weighted `q=0`. */
export function negotiateEncoding(acceptEncoding: string | null): "br" | "gzip" | null {
  if (!acceptEncoding) return null;
  let br = 0;
  let gzip = 0;
  for (const part of acceptEncoding.split(",")) {
    const [rawName, ...params] = part.trim().split(";");
    const name = rawName?.trim().toLowerCase();
    if (name !== "br" && name !== "gzip") continue;
    let q = 1;
    for (const param of params) {
      const [key, value] = param.trim().split("=");
      if (key?.trim().toLowerCase() === "q") {
        const parsed = Number(value?.trim());
        q = Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
      }
    }
    if (name === "br") br = Math.max(br, q);
    else gzip = Math.max(gzip, q);
  }
  if (br === 0 && gzip === 0) return null;
  return br >= gzip ? "br" : "gzip";
}

/** Matches an `If-None-Match` header against a strong ETag, accepting weak tags and comma-separated lists. */
export function matchesIfNoneMatch(header: string | null, etag: string): boolean {
  if (!header) return false;
  const trimmed = header.trim();
  if (trimmed === "*") return true;
  return trimmed.split(",").some((candidate) => candidate.trim().replace(/^W\//, "") === etag);
}

function compressedVariant(asset: BundledAsset, encoding: "br" | "gzip"): Uint8Array<ArrayBuffer> | null {
  if (!asset.compressible) return null;
  let compressed = asset[encoding];
  if (!compressed) {
    const encoded =
      encoding === "br"
        ? brotliCompressSync(asset.bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: BROTLI_QUALITY } })
        : Bun.gzipSync(asset.bytes);
    compressed = new Uint8Array(encoded.buffer.slice(encoded.byteOffset, encoded.byteOffset + encoded.byteLength));
    asset[encoding] = compressed;
  }
  return compressed.byteLength < asset.bytes.byteLength ? compressed : null;
}

function assetPathname(outputPath: string): string {
  const normalized = outputPath.replace(/^\.?\//, "");
  return normalized === "index.html" ? "/" : `/${normalized}`;
}

async function buildAssets(entrypoint: string): Promise<Map<string, BundledAsset>> {
  const built = await Bun.build({
    entrypoints: [entrypoint],
    minify: true,
    publicPath: "/",
    define: { "process.env.NODE_ENV": '"production"' },
    naming: {
      chunk: "[name]-[hash].[ext]",
      asset: "[name]-[hash].[ext]",
    },
  });
  if (!built.success) {
    const details = built.logs.map((entry) => entry.message).join("\n");
    throw new Error(`building ${entrypoint} failed:\n${details}`);
  }
  const assets = new Map<string, BundledAsset>();
  for (const output of built.outputs) {
    const bytes = new Uint8Array(await output.arrayBuffer());
    const pathname = assetPathname(output.path);
    const contentType = output.type || "application/octet-stream";
    const etag = `"${createHash("sha256").update(bytes).digest("hex").slice(0, 16)}"`;
    assets.set(pathname, {
      bytes,
      contentType,
      etag,
      immutable: pathname !== "/",
      compressible: bytes.byteLength >= MIN_COMPRESS_BYTES && COMPRESSIBLE_TYPE.test(contentType),
    });
  }
  return assets;
}

/**
 * Production web UI bundle built once in memory and served with brotli/gzip compression, ETags and immutable caching
 * for hashed chunks, instead of Bun's uncompressed HTML route.
 */
export class WebBundle {
  private assets: Promise<Map<string, BundledAsset>>;
  private lastGood: Map<string, BundledAsset> | null = null;

  constructor(private readonly entrypoint: string) {
    this.assets = this.startBuild();
  }

  private startBuild(): Promise<Map<string, BundledAsset>> {
    return buildAssets(this.entrypoint)
      .then((built) => {
        this.lastGood = built;
        return built;
      })
      .catch((error) => {
        if (this.lastGood) {
          console.error("rebuilding web bundle failed; keeping previous build:", error);
          return this.lastGood;
        }
        throw error;
      });
  }

  /** Rebuilds from the current source files, keeping the previous build if compilation fails mid-edit. */
  rebuild() {
    this.assets = this.startBuild();
  }

  /** Serves `/` (HTML entry page) for GET/HEAD. */
  async servePage(request: Request): Promise<Response> {
    if (request.method !== "GET" && request.method !== "HEAD") return new Response("method not allowed", { status: 405 });
    return (await this.serve(request, "/")) ?? new Response("not found", { status: 404 });
  }

  /** Serves a hashed chunk or static asset from the bundle for GET/HEAD, or null when the path is not part of the bundle. */
  async serveAsset(request: Request): Promise<Response | null> {
    if (request.method !== "GET" && request.method !== "HEAD") return null;
    const { pathname } = new URL(request.url);
    if (pathname === "/") return null;
    return this.serve(request, pathname);
  }

  private async serve(request: Request, pathname: string): Promise<Response | null> {
    const asset = (await this.assets).get(pathname);
    if (!asset) return null;
    const cacheControl = asset.immutable ? "public, max-age=31536000, immutable" : "no-cache";
    const headers = new Headers({
      "content-type": asset.contentType,
      "cache-control": cacheControl,
      etag: asset.etag,
    });
    // Relayed requests from Mirador (including 0.16.x, which forwards upstream CSP without stripping frame-ancestors) carry CANVAS_ASSETS_ORIGIN_HEADER and attach their own framedOnlyBy policy.
    if (pathname === "/" && !request.headers.has(CANVAS_ASSETS_ORIGIN_HEADER)) {
      headers.set("content-security-policy", "frame-ancestors 'none'");
    }
    if (asset.compressible) headers.set("vary", "accept-encoding");
    if (matchesIfNoneMatch(request.headers.get("if-none-match"), asset.etag)) {
      return new Response(null, { status: 304, headers });
    }
    const encoding = asset.compressible ? negotiateEncoding(request.headers.get("accept-encoding")) : null;
    const compressed = encoding ? compressedVariant(asset, encoding) : null;
    const body = compressed ?? asset.bytes;
    if (compressed && encoding) headers.set("content-encoding", encoding);
    headers.set("content-length", String(body.byteLength));
    return new Response(request.method === "HEAD" ? null : body, { status: 200, headers });
  }
}
