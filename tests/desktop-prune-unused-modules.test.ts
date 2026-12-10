import { afterAll, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { MERMAID_FILES_KEPT, packagesOnlyServedAsFiles, PDFJS_FILES_KEPT, PDFJS_FOLDERS_KEPT, pruneUnusedModules } from "../desktop/scripts/prune-unused-modules.ts";
import { resolveAsset, resolvePdfCmap } from "../host/canvas/assets.ts";
import { PDFJS_CMAPS_PATH, PDFJS_CMAP_MODULE_SUFFIX, PDFJS_PATHS } from "../shared/pdf-page.ts";

const stage = mkdtempSync(join(tmpdir(), "mirador-prune-"));
const modules = join(stage, "node_modules");
afterAll(() => rmSync(stage, { recursive: true, force: true }));

const write = (path: string, content = "") => {
  mkdirSync(dirname(join(stage, path)), { recursive: true });
  writeFileSync(join(stage, path), content);
};
const installed = (name: string, dependencies: Record<string, string> = {}, peerDependencies: Record<string, string> = {}) =>
  write(`node_modules/${name}/package.json`, JSON.stringify({ name, dependencies, peerDependencies }));
const present = (path: string) => existsSync(join(modules, path));

beforeEach(() => {
  rmSync(stage, { recursive: true, force: true });
  write("package.json", JSON.stringify({ dependencies: { mermaid: "12", "pdfjs-dist": "6", react: "19", three: "0.186.1" } }));
  installed("mermaid", { "@mermaid-js/parser": "1", khroma: "2", "shared-helper": "1" });
  ["LICENSE", "README.md", "dist/mermaid.min.js", "dist/mermaid.js", "dist/mermaid.min.js.map", "dist/chunks/flowchart.mjs"].forEach((file) => write(`node_modules/mermaid/${file}`));
  write("node_modules/pdfjs-dist/package.json", JSON.stringify({ name: "pdfjs-dist", optionalDependencies: { "@napi-rs/canvas": "1" } }));
  [...PDFJS_FILES_KEPT.filter((file) => file !== "package.json"), "README.md", "build/pdf.mjs", "legacy/build/pdf.mjs", "legacy/build/pdf.worker.min.mjs.map", "wasm/openjpeg.wasm", "cmaps/78-H.bcmap", "cmaps/LICENSE", "standard_fonts/FoxitFixed.pfb"].forEach((file) =>
    write(`node_modules/pdfjs-dist/${file}`),
  );
  write("node_modules/@napi-rs/canvas/package.json", JSON.stringify({ name: "@napi-rs/canvas", optionalDependencies: { "@napi-rs/canvas-linux-x64-gnu": "1" } }));
  installed("@napi-rs/canvas-linux-x64-gnu");
  installed("@mermaid-js/parser", { langium: "3" });
  installed("langium");
  installed("khroma");
  installed("shared-helper");
  installed("react", { "shared-helper": "1" }, { "peer-of-react": "1" });
  installed("peer-of-react");
  ["index.js", "index.js.map", "index.d.ts", "types/client.d.mts", "colors.map.json"].forEach((file) => write(`node_modules/react/${file}`));
  installed("three");
  ["build/three.module.js", "examples/jsm/controls/OrbitControls.js", "src/core/Object3D.js"].forEach((file) => write(`node_modules/three/${file}`));
  [".playwright-mcp/console-2026-07-11.log", ".claude/settings.local.json", ".github/workflows/ci.yml", ".vscode/settings.json", ".idea/modules.xml", "github/index.js"].forEach((file) =>
    write(`node_modules/shared-helper/${file}`),
  );
  ["coverage/coverage-final.json", "coverage/tmp/coverage-1.json"].forEach((file) => write(`node_modules/shared-helper/${file}`));
  write("node_modules/react/lib/coverage/index.js");
  mkdirSync(join(modules, ".bin"), { recursive: true });
  symlinkSync("../mermaid/dist/mermaid.js", join(modules, ".bin", "mermaid"));
  symlinkSync("../react/index.js", join(modules, ".bin", "react"));
});

test("the packages only mermaid and pdf.js need are their own dependencies that nothing else of the app needs, peers and optional ones included", () => {
  expect(packagesOnlyServedAsFiles(modules, ["mermaid", "pdfjs-dist", "react", "three"]).sort()).toEqual([
    "@mermaid-js/parser",
    "@napi-rs/canvas",
    "@napi-rs/canvas-linux-x64-gnu",
    "khroma",
    "langium",
    "mermaid",
    "pdfjs-dist",
  ]);
});

test("pruning keeps of pdf.js only its served files, its Adobe CMaps and the licences that go with them", () => {
  pruneUnusedModules(stage);

  PDFJS_FILES_KEPT.forEach((kept) => expect(present(`pdfjs-dist/${kept}`)).toBe(true));
  expect(PDFJS_FILES_KEPT).toContain("LICENSE");
  ["pdfjs-dist/cmaps/78-H.bcmap", "pdfjs-dist/cmaps/LICENSE"].forEach((kept) => expect(present(kept)).toBe(true));
  ["pdfjs-dist/README.md", "pdfjs-dist/build", "pdfjs-dist/legacy/build/pdf.mjs", "pdfjs-dist/wasm/openjpeg.wasm", "pdfjs-dist/standard_fonts", "@napi-rs"].forEach((gone) => expect(present(gone)).toBe(false));
});

test("pruning keeps mermaid's served file and what the rest of the app needs, and drops sources, maps, types and the links left dead", () => {
  pruneUnusedModules(stage);

  ["@mermaid-js", "khroma", "langium", "three/src"].forEach((gone) => expect(present(gone)).toBe(false));
  expect(readdirSync(join(modules, ".bin"))).toEqual(["react"]);
  ["mermaid/dist/mermaid.js", "mermaid/dist/chunks", "mermaid/README.md", "react/index.js.map", "react/index.d.ts", "react/types"].forEach((gone) =>
    expect(present(gone)).toBe(false),
  );
  MERMAID_FILES_KEPT.forEach((kept) => expect(present(`mermaid/${kept}`)).toBe(true));
  ["shared-helper/package.json", "peer-of-react/package.json", "react/index.js", "react/colors.map.json", "three/build/three.module.js", "three/examples/jsm/controls/OrbitControls.js"].forEach(
    (kept) => expect(present(kept)).toBe(true),
  );
});

test("pruning drops the folders of the tools a package's authors work with, and keeps a folder of its own named alike", () => {
  pruneUnusedModules(stage);

  [".playwright-mcp", ".claude", ".github", ".vscode", ".idea"].forEach((gone) => expect(present(`shared-helper/${gone}`)).toBe(false));
  expect(present("shared-helper/github/index.js")).toBe(true);
});

test("pruning drops a package's coverage report, and keeps a folder of its code named coverage", () => {
  pruneUnusedModules(stage);

  expect(present("shared-helper/coverage")).toBe(false);
  expect(present("react/lib/coverage/index.js")).toBe(true);
});

test("pruning drops the TypeScript sources a package publishes beside its built files, and keeps those a package loads", () => {
  const manifest = (name: string, entryPoints: object) => write(`node_modules/${name}/package.json`, JSON.stringify({ name, ...entryPoints }));
  manifest("built-with-sources", { main: "./index.cjs", exports: { ".": { "@built/source": "./src/index.ts", types: "./index.d.cts", import: "./index.js" } } });
  ["index.js", "index.cjs", "src/index.ts", "src/v4/core.mts", "src/view.tsx", "src/locales.json"].forEach((file) => write(`node_modules/built-with-sources/${file}`));
  manifest("runs-its-sources", { exports: { ".": { bun: "./src/index.ts", default: "./dist/index.js" } } });
  ["src/index.ts", "dist/index.js"].forEach((file) => write(`node_modules/runs-its-sources/${file}`));
  manifest("imports-its-sources", { main: "./index.js", imports: { "#internal": "./src/internal.ts" } });
  ["index.js", "src/internal.ts"].forEach((file) => write(`node_modules/imports-its-sources/${file}`));

  pruneUnusedModules(stage);

  ["built-with-sources/src/index.ts", "built-with-sources/src/v4", "built-with-sources/src/view.tsx"].forEach((gone) => expect(present(gone)).toBe(false));
  ["built-with-sources/index.js", "built-with-sources/src/locales.json", "runs-its-sources/src/index.ts", "imports-its-sources/src/internal.ts"].forEach((kept) =>
    expect(present(kept)).toBe(true),
  );
});

test("every file the canvas serves from a pruned package survives pruning", () => {
  // Packages resolve to their real path, and a worktree's node_modules can be a link to the checkout's.
  const appModules = realpathSync(join(import.meta.dir, "..", "node_modules"));
  const servedFromModules = (pathname: string) => relative(appModules, resolveAsset(pathname)!);

  expect(MERMAID_FILES_KEPT.map((file) => join("mermaid", file))).toContain(servedFromModules("/mermaid.min.js"));
  PDFJS_PATHS.forEach((pathname) => expect(PDFJS_FILES_KEPT.map((file) => join("pdfjs-dist", file))).toContain(servedFromModules(pathname)));
  const cmapFile = relative(appModules, resolvePdfCmap(`${PDFJS_CMAPS_PATH}UniGB-UTF16-H.bcmap${PDFJS_CMAP_MODULE_SUFFIX}`)!);
  expect(PDFJS_FOLDERS_KEPT.some((folder) => cmapFile.startsWith(join("pdfjs-dist", folder) + sep))).toBe(true);
  ["/three/build/three.module.js", "/three/addons/controls/OrbitControls.js"].forEach((pathname) => expect(servedFromModules(pathname)).not.toStartWith("three/src/"));
});
