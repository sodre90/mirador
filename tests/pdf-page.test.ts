import { expect, test } from "bun:test";
import { resolveAsset, serveCanvasAssets } from "../host/canvas/assets.ts";
import { canvasContentSecurityPolicy } from "../shared/canvas-document.ts";
import { PDFJS_PATHS, PDFJS_ROOT, pdfPage, type PdfPageWords } from "../shared/pdf-page.ts";

const words: PdfPageWords = { loading: "Loading", needsPassword: "Password", cannotShow: "No", pageCannotShow: "No page", pageOf: "Page {page} of {pages}", zoomIn: "In", zoomOut: "Out", fitWidth: "Fit" };

test("the canvas assets serve the files of pdf.js the page loads, as modules a page of another origin may import, and no others of it", async () => {
  const server = serveCanvasAssets(0);
  try {
    expect(PDFJS_PATHS.length).toBe(4);
    for (const path of PDFJS_PATHS) {
      const response = await fetch(`http://127.0.0.1:${server.port}${path}`);
      expect({ path, status: response.status, cors: response.headers.get("access-control-allow-origin"), type: response.headers.get("content-type")?.split(";")[0] }).toEqual({ path, status: 200, cors: "*", type: "text/javascript" });
    }
    for (const path of ["package.json", "build/pdf.min.mjs", "legacy/build/pdf.sandbox.min.mjs", "legacy/../package.json", "wasm/openjpeg.wasm", ""]) expect(resolveAsset(`${PDFJS_ROOT}${path}`)).toBeNull();
  } finally {
    server.stop(true);
  }
});

test("the page loads only what the canvas assets serve, and the canvas's policy stays as it is", () => {
  const page = pdfPage("https://assets.example", "file", words);
  expect([...page.matchAll(/https:\/\/[^"]+/g)].map(([address]) => address)).toEqual([PDFJS_PATHS[0], PDFJS_PATHS[1], `${PDFJS_ROOT}wasm/`].map((path) => `https://assets.example${path}`));
  const policy = canvasContentSecurityPolicy(["https://assets.example"]);
  expect(policy).toContain("connect-src 'none'");
  expect(policy).toContain("worker-src blob:");
});

test("what the page says cannot end its script or its tags", () => {
  const hostile = "</script><img src=x onerror=alert(1)>\"";
  const page = pdfPage("https://assets.example", hostile, { ...words, loading: hostile, zoomIn: hostile });
  expect(page).not.toContain("<img");
  expect(page.match(/<\/script>/g)).toHaveLength(1);
});
