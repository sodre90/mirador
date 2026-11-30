import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { matchesIfNoneMatch, negotiateEncoding, WebBundle } from "../host/web-bundle.ts";

const tempDirs: string[] = [];

function makeTempEntry(): { dir: string; htmlPath: string; jsPath: string } {
  const dir = mkdtempSync(join(tmpdir(), "mirador-web-bundle-"));
  tempDirs.push(dir);
  const jsPath = join(dir, "app.ts");
  const cssPath = join(dir, "app.css");
  const htmlPath = join(dir, "index.html");
  writeFileSync(jsPath, `export const message = ${JSON.stringify("hello mirador ".repeat(200))};\nconsole.log(message);\n`);
  writeFileSync(cssPath, `body { color: #111; }\n${Array.from({ length: 120 }, (_, i) => `.rule-${i} { padding: ${i}px; }`).join("\n")}`);
  writeFileSync(htmlPath, `<!doctype html><html><head><link rel="stylesheet" href="./app.css" /></head><body><script type="module" src="./app.ts"></script></body></html>`);
  return { dir, htmlPath, jsPath };
}

afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

describe("negotiateEncoding", () => {
  test("prefers brotli over gzip on equal weight", () => {
    expect(negotiateEncoding("gzip, deflate, br")).toBe("br");
    expect(negotiateEncoding("br, gzip")).toBe("br");
  });

  test("respects quality weights and q=0 exclusions", () => {
    expect(negotiateEncoding("br;q=0.5, gzip;q=0.9")).toBe("gzip");
    expect(negotiateEncoding("br;q=0, gzip")).toBe("gzip");
    expect(negotiateEncoding("br;q=0, gzip;q=0")).toBeNull();
    expect(negotiateEncoding("deflate, identity")).toBeNull();
    expect(negotiateEncoding(null)).toBeNull();
  });
});

describe("matchesIfNoneMatch", () => {
  test("matches strong, weak, comma-separated and wildcard headers", () => {
    expect(matchesIfNoneMatch('"abc"', '"abc"')).toBe(true);
    expect(matchesIfNoneMatch('W/"abc"', '"abc"')).toBe(true);
    expect(matchesIfNoneMatch('"other", "abc"', '"abc"')).toBe(true);
    expect(matchesIfNoneMatch("*", '"abc"')).toBe(true);
    expect(matchesIfNoneMatch('"other"', '"abc"')).toBe(false);
    expect(matchesIfNoneMatch(null, '"abc"')).toBe(false);
  });
});

describe("WebBundle", () => {
  test("serves HTML and compressed immutable chunks with ETag and 304 support", async () => {
    const { htmlPath } = makeTempEntry();
    const bundle = new WebBundle(htmlPath);

    const pageRes = await bundle.servePage(new Request("http://127.0.0.1/"));
    expect(pageRes.status).toBe(200);
    expect(pageRes.headers.get("cache-control")).toBe("no-cache");
    expect(pageRes.headers.get("etag")).toBeTruthy();
    const html = await pageRes.text();
    const jsPath = html.match(/src="(\/[^"]+\.js)"/)?.[1];
    const cssPath = html.match(/href="(\/[^"]+\.css)"/)?.[1];
    expect(jsPath).toBeTruthy();
    expect(cssPath).toBeTruthy();

    const rawRes = (await bundle.serveAsset(new Request(`http://127.0.0.1${jsPath}`)))!;
    expect(rawRes.status).toBe(200);
    expect(rawRes.headers.get("content-encoding")).toBeNull();
    expect(rawRes.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(rawRes.headers.get("vary")).toBe("accept-encoding");
    const rawBytes = new Uint8Array(await rawRes.arrayBuffer());

    const brRes = (await bundle.serveAsset(new Request(`http://127.0.0.1${jsPath}`, { headers: { "accept-encoding": "gzip, deflate, br" } })))!;
    expect(brRes.headers.get("content-encoding")).toBe("br");
    const brBytes = new Uint8Array(await brRes.arrayBuffer());
    expect(brBytes.byteLength).toBeLessThan(rawBytes.byteLength);
    expect(new Uint8Array(brotliDecompressSync(brBytes))).toEqual(rawBytes);

    const gzRes = (await bundle.serveAsset(new Request(`http://127.0.0.1${jsPath}`, { headers: { "accept-encoding": "gzip" } })))!;
    expect(gzRes.headers.get("content-encoding")).toBe("gzip");
    const gzBytes = new Uint8Array(await gzRes.arrayBuffer());
    expect(gzBytes.byteLength).toBeLessThan(rawBytes.byteLength);
    expect(new Uint8Array(gunzipSync(gzBytes))).toEqual(rawBytes);

    const etag = rawRes.headers.get("etag")!;
    const notModified = (await bundle.serveAsset(new Request(`http://127.0.0.1${jsPath}`, { headers: { "if-none-match": etag } })))!;
    expect(notModified.status).toBe(304);
    expect(await notModified.text()).toBe("");

    const headRes = (await bundle.serveAsset(new Request(`http://127.0.0.1${cssPath}`, { method: "HEAD", headers: { "accept-encoding": "br" } })))!;
    expect(headRes.status).toBe(200);
    expect(headRes.headers.get("content-encoding")).toBe("br");
    expect(await headRes.text()).toBe("");

    expect(await bundle.serveAsset(new Request("http://127.0.0.1/does-not-exist.js"))).toBeNull();
    expect(await bundle.serveAsset(new Request("http://127.0.0.1/"))).toBeNull();
  });

  test("rebuilds on source changes and keeps last good build on syntax error", async () => {
    const { htmlPath, jsPath } = makeTempEntry();
    const bundle = new WebBundle(htmlPath);
    const firstHtml = await (await bundle.servePage(new Request("http://127.0.0.1/"))).text();
    const firstJs = firstHtml.match(/src="(\/[^"]+\.js)"/)?.[1]!;

    writeFileSync(jsPath, `export const message = ${JSON.stringify("updated mirador ".repeat(200))};\nconsole.log(message);\n`);
    bundle.rebuild();
    const secondHtml = await (await bundle.servePage(new Request("http://127.0.0.1/"))).text();
    const secondJs = secondHtml.match(/src="(\/[^"]+\.js)"/)?.[1]!;
    expect(secondJs).not.toBe(firstJs);

    writeFileSync(jsPath, "this is not valid {{{ typescript");
    bundle.rebuild();
    const afterFailureHtml = await (await bundle.servePage(new Request("http://127.0.0.1/"))).text();
    expect(afterFailureHtml).toBe(secondHtml);
  });
});
