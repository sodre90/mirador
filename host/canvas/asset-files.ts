import { dirname, join } from "node:path";
import { CAPTURE_LIBRARY_PATH } from "../../shared/canvas-document.ts";
import { PDFJS_PATHS, PDFJS_ROOT } from "../../shared/pdf-page.ts";

export const packageDir = (name: string) => dirname(Bun.resolveSync(`${name}/package.json`, import.meta.dir));

/** The canvas libraries by the path pages load them at: the host's canvas server serves them, and the website copies them for peer-to-peer readers. */
export const CANVAS_ASSET_FOLDERS: Record<string, string> = {
  "/three/build/": join(packageDir("three"), "build"),
  "/three/addons/": join(packageDir("three"), "examples", "jsm"),
};

export const CANVAS_ASSET_FILES: Record<string, string> = {
  "/d3.min.js": join(packageDir("d3"), "dist", "d3.min.js"),
  "/mermaid.min.js": join(packageDir("mermaid"), "dist", "mermaid.min.js"),
  ...Object.fromEntries(PDFJS_PATHS.map((path) => [path, join(packageDir("pdfjs-dist"), path.slice(PDFJS_ROOT.length))])),
  [CAPTURE_LIBRARY_PATH]: join(packageDir("modern-screenshot"), "dist", "index.mjs"),
};
