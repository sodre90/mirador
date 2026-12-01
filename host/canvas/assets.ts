import { readFileSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { HERE_PATH } from "../addresses.ts";
import { APP_MEDIA_PATH } from "../../shared/apps.ts";
import { canvasAssetsOriginOnLoopback } from "../../shared/protocol.ts";
import { PDFJS_CMAP_MODULE_SUFFIX, PDFJS_CMAPS_PATH, PDFJS_PATHS, PDFJS_ROOT } from "../../shared/pdf-page.ts";
import { CANVAS_SHELL_PAGE, CANVAS_SHELL_PATH, canvasShellPolicy, CAPTURE_LIBRARY_PATH, shellPolicyAskedFor } from "../../shared/canvas-document.ts";

const packageDir = (name: string) => dirname(Bun.resolveSync(`${name}/package.json`, import.meta.dir));

export function assetPackageVersion(name: "d3" | "mermaid" | "three"): string {
  return JSON.parse(readFileSync(join(packageDir(name), "package.json"), "utf8")).version;
}

const mounts: Record<string, string> = {
  "/three/build/": join(packageDir("three"), "build"),
  "/three/addons/": join(packageDir("three"), "examples", "jsm"),
};

const singleFiles: Record<string, string> = {
  "/d3.min.js": join(packageDir("d3"), "dist", "d3.min.js"),
  "/mermaid.min.js": join(packageDir("mermaid"), "dist", "mermaid.min.js"),
  ...Object.fromEntries(PDFJS_PATHS.map((path) => [path, join(packageDir("pdfjs-dist"), path.slice(PDFJS_ROOT.length))])),
  [CAPTURE_LIBRARY_PATH]: join(packageDir("modern-screenshot"), "dist", "index.mjs"),
};

/** Canvas pages run in opaque-origin iframes, so module imports from here need CORS. */
const corsHeaders = { "Access-Control-Allow-Origin": "*", "Cache-Control": "public, max-age=3600" };

/** Not cached: after an update, the panel and the shell it writes into must speak the same version. The policy names the address each request came in on, so it is per request. */
const shellHeaders = { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache" };

const pdfjsCmapsDir = join(packageDir("pdfjs-dist"), "cmaps");
const PDFJS_CMAP_NAME = /^[A-Za-z0-9_-]+\.bcmap$/;

/** A pdf.js Adobe CMap requested as a JS module (`/pdfjs/cmaps/<name>.bcmap.mjs`), resolved to its `.bcmap` file on disk. */
export function resolvePdfCmap(pathname: string): string | null {
  if (!pathname.startsWith(PDFJS_CMAPS_PATH) || !pathname.endsWith(PDFJS_CMAP_MODULE_SUFFIX)) return null;
  const name = pathname.slice(PDFJS_CMAPS_PATH.length, -PDFJS_CMAP_MODULE_SUFFIX.length);
  return PDFJS_CMAP_NAME.test(name) ? join(pdfjsCmapsDir, name) : null;
}

export function resolveAsset(pathname: string): string | null {
  if (singleFiles[pathname]) return singleFiles[pathname];
  const mount = Object.keys(mounts).find((prefix) => pathname.startsWith(prefix));
  if (!mount) return null;
  const root = mounts[mount]!;
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname.slice(mount.length));
  } catch {
    return null;
  }
  const file = resolve(root, decoded);
  return file.startsWith(root + sep) ? file : null;
}

const isLoopbackOrigin = (origin: string) => {
  try {
    const { hostname } = new URL(origin);
    return hostname === "127.0.0.1" || hostname === "localhost" || hostname === "[::1]";
  } catch {
    return false;
  }
};

interface AssetsServing {
  certificate?: { chain: string; key: string } | null;
  /** The addresses pages are given for these assets. A proxy in front may hand the request a Host other than its own address. */
  knownOrigins?: string[];
  /** The code of an installed app's view, by the path it is served at; that path carries a hash of the code, so it never goes stale. */
  appViewCode?: (pathname: string) => Uint8Array<ArrayBuffer> | null;
  /** The file an open app's view was granted to stream at this path, if any. */
  appMediaFile?: (pathname: string) => string | null;
}

const appViewHeaders = { ...corsHeaders, "Content-Type": "text/javascript; charset=utf-8", "Cache-Control": "public, max-age=31536000, immutable" };

/** Bun answers a Range request for a file with just those bytes, so a video plays and seeks without loading all of it. Not cached: a render writes the same file again. */
const appMediaHeaders = { "Access-Control-Allow-Origin": "*", "Accept-Ranges": "bytes", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };

/** On 127.0.0.1 for this machine's pages; with a certificate, on every network for other devices' pages. */
export function serveCanvasAssets(port: number, { certificate = null, knownOrigins = [], appViewCode = () => null, appMediaFile = () => null }: AssetsServing = {}) {
  return Bun.serve({
    hostname: certificate ? "0.0.0.0" : "127.0.0.1",
    port,
    ...(certificate && { tls: { cert: certificate.chain, key: certificate.key } }),
    async fetch(request) {
      if (request.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
      const url = new URL(request.url);
      const { pathname } = url;
      if (pathname === HERE_PATH) return Response.json({ mirador: true }, { headers: corsHeaders });
      if (pathname === CANVAS_SHELL_PATH) {
        const viewingComputersRelay = canvasAssetsOriginOnLoopback(request.headers);
        const trustedRequestOrigin = knownOrigins.length === 0 || knownOrigins.includes(url.origin) || isLoopbackOrigin(url.origin) ? [url.origin] : [];
        const policy = canvasShellPolicy([...new Set([...trustedRequestOrigin, ...knownOrigins, ...(viewingComputersRelay ? [viewingComputersRelay] : [])])], shellPolicyAskedFor(url));
        return new Response(CANVAS_SHELL_PAGE, { headers: { ...shellHeaders, "Content-Security-Policy": policy } });
      }
      const viewCode = pathname.startsWith("/apps/") ? appViewCode(pathname) : null;
      if (viewCode) return new Response(viewCode, { headers: appViewHeaders });
      if (pathname.startsWith(APP_MEDIA_PATH)) {
        const media = appMediaFile(pathname);
        if (!media || !(await Bun.file(media).exists())) return new Response("not found", { status: 404, headers: corsHeaders });
        return new Response(Bun.file(media), { headers: appMediaHeaders });
      }
      const cmap = resolvePdfCmap(pathname);
      if (cmap) {
        const file = Bun.file(cmap);
        if (!(await file.exists())) return new Response("not found", { status: 404, headers: corsHeaders });
        const encoded = Buffer.from(await file.arrayBuffer()).toString("base64");
        return new Response(`export default ${JSON.stringify(encoded)};\n`, {
          headers: { ...corsHeaders, "Content-Type": "text/javascript; charset=utf-8" },
        });
      }
      const file = resolveAsset(pathname);
      if (!file || !(await Bun.file(file).exists())) return new Response("not found", { status: 404, headers: corsHeaders });
      return new Response(Bun.file(file), { headers: corsHeaders });
    },
  });
}
