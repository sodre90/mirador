#!/usr/bin/env bun
/**
 * Removes from a staged Mirador's node_modules what it never loads, which is most of their size: the packages only
 * mermaid or pdf.js needs, as the canvas serves a few self-contained files of theirs; three.js's sources, as it serves the built
 * files; every package's source maps and type declarations, and the TypeScript sources it doesn't load; the folders of the
 * tools its authors work with; and the coverage reports of their tests.
 */
import { existsSync, readdirSync, readFileSync, rmdirSync, rmSync } from "node:fs";
import { join, normalize, relative, sep } from "node:path";

/** What host/canvas/assets.ts serves of mermaid, with what resolving the package and its licence need. */
export const MERMAID_FILES_KEPT = ["package.json", "LICENSE", "dist/mermaid.min.js"];
/** What host/canvas/assets.ts serves of pdf.js, with what resolving the package needs, its licence, and those of the decoders it serves. */
export const PDFJS_FILES_KEPT = [
  "package.json",
  "LICENSE",
  "legacy/build/pdf.min.mjs",
  "legacy/build/pdf.worker.min.mjs",
  "wasm/jbig2_nowasm_fallback.js",
  "wasm/openjpeg_nowasm_fallback.js",
  "wasm/LICENSE_JBIG2",
  "wasm/LICENSE_OPENJPEG",
  "wasm/LICENSE_PDFJS_JBIG2",
  "wasm/LICENSE_PDFJS_OPENJPEG",
];
/** Folders of pdf.js kept whole: Adobe CMaps and their licence, served on demand as JS modules. */
export const PDFJS_FOLDERS_KEPT = ["cmaps"];
interface KeptInPackage {
  files: string[];
  folders?: string[];
}
const FILES_KEPT: Record<string, KeptInPackage> = {
  mermaid: { files: MERMAID_FILES_KEPT },
  "pdfjs-dist": { files: PDFJS_FILES_KEPT, folders: PDFJS_FOLDERS_KEPT },
};
const SERVED_AS_FILES = Object.keys(FILES_KEPT);
const UNSERVED_FOLDERS = ["three/src"];
const NEVER_LOADED = /\.(js|mjs|cjs|css|ts|mts|cts)\.map$|\.d\.[mc]?ts$/;
/** Some packages publish their CI's, editors' and coding agents' folders, such as lib0 its Playwright MCP's console logs. */
const AUTHORS_TOOL_FOLDERS = new Set([".github", ".vscode", ".idea", ".claude", ".playwright-mcp"]);
/** A coverage folder holding one of these is a test run's report, such as the one lib0 publishes, not code of the package. */
const COVERAGE_REPORTS = ["coverage-final.json", "coverage-summary.json", "lcov.info"];
const TYPESCRIPT_FILE = /\.(ts|tsx|mts|cts)$/;
/** Export conditions only editors and build tools set, such as zod's `@zod/source`; Bun and Mirador's bundling set none of them. */
const TOOLS_ONLY_CONDITION = /(^|\/)source$|^types(@|$)|^typings$/;
const INTO_SRC = /^(\.\/)?src\//;

type Manifest = Partial<Record<"dependencies" | "optionalDependencies" | "peerDependencies", Record<string, string>>>;
type EntryPoints = Partial<Record<"main" | "module" | "browser" | "bin" | "exports" | "imports", unknown>>;

function manifestIn(folder: string): (Manifest & EntryPoints) | null {
  try {
    return JSON.parse(readFileSync(join(folder, "package.json"), "utf8"));
  } catch {
    return null;
  }
}

const dependenciesOf = (manifest: Manifest) =>
  [manifest.dependencies, manifest.optionalDependencies, manifest.peerDependencies].flatMap((each) => Object.keys(each ?? {}));

/** The installed packages `roots` need, themselves included. */
export function packagesNeededBy(modules: string, roots: string[]): Set<string> {
  const needed = new Set<string>();
  const pending = [...roots];
  while (pending.length > 0) {
    const name = pending.pop()!;
    const manifest = needed.has(name) ? null : manifestIn(join(modules, name));
    if (!manifest) continue;
    needed.add(name);
    pending.push(...dependenciesOf(manifest));
  }
  return needed;
}

/** The packages the app only serves files of, and those only they need. */
export function packagesOnlyServedAsFiles(modules: string, appDependencies: string[]) {
  const neededByTheRest = packagesNeededBy(
    modules,
    appDependencies.filter((name) => !SERVED_AS_FILES.includes(name)),
  );
  return [...packagesNeededBy(modules, SERVED_AS_FILES)].filter((name) => !neededByTheRest.has(name));
}

const entriesUnder = (folder: string) => readdirSync(folder, { recursive: true, withFileTypes: true });
const filesUnder = (folder: string) =>
  entriesUnder(folder)
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));
const authorsToolFoldersUnder = (folder: string) =>
  entriesUnder(folder)
    .filter((entry) => entry.isDirectory() && AUTHORS_TOOL_FOLDERS.has(entry.name))
    .map((entry) => join(entry.parentPath, entry.name));
const coverageReportsUnder = (folder: string) =>
  entriesUnder(folder)
    .filter((entry) => entry.isDirectory() && entry.name === "coverage")
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((coverage) => COVERAGE_REPORTS.some((report) => existsSync(join(coverage, report))));
/** The paths a package's manifest names as what to load, leaving out what only tools load. */
function loadedPaths(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(loadedPaths);
  if (value === null || typeof value !== "object") return [];
  return Object.entries(value)
    .filter(([condition]) => !TOOLS_ONLY_CONDITION.test(condition))
    .flatMap(([, each]) => loadedPaths(each));
}

const loadsFromSrc = ({ main, module, browser, bin, exports, imports }: EntryPoints) => loadedPaths([main, module, browser, bin, exports, imports]).some((path) => INTO_SRC.test(path));

/**
 * The TypeScript sources packages publish in src/ beside their built files, for source maps and editors, which make up an
 * eighth of the app's files. Mirador 0.17.0 to 0.19.0 refuse an update whose archive lists more than 1 MiB of file names.
 */
const unloadedTypeScriptSourcesUnder = (folder: string) =>
  entriesUnder(folder)
    .filter((entry) => entry.isDirectory() && entry.name === "src")
    .filter((entry) => {
      const manifest = manifestIn(entry.parentPath);
      return manifest !== null && !loadsFromSrc(manifest);
    })
    .flatMap((entry) => filesUnder(join(entry.parentPath, entry.name)))
    .filter((file) => TYPESCRIPT_FILE.test(file));

const deadLinksUnder = (folder: string) =>
  entriesUnder(folder)
    .filter((entry) => entry.isSymbolicLink())
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((link) => !existsSync(link));

function removeEmptyFolders(folder: string) {
  entriesUnder(folder)
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(entry.parentPath, entry.name))
    .sort((one, other) => other.length - one.length)
    .forEach((each) => readdirSync(each).length === 0 && rmdirSync(each));
}

function keepOnly(folder: string, { files, folders = [] }: KeptInPackage) {
  const keptPaths = files.map(normalize);
  const keptFolders = folders.map((each) => normalize(each) + sep);
  filesUnder(folder)
    .filter((file) => {
      const path = relative(folder, file);
      return !keptPaths.includes(path) && !keptFolders.some((prefix) => path.startsWith(prefix));
    })
    .forEach((file) => rmSync(file));
}

export function pruneUnusedModules(stage: string) {
  const modules = join(stage, "node_modules");
  packagesOnlyServedAsFiles(modules, dependenciesOf(manifestIn(stage) ?? {}))
    .filter((name) => !SERVED_AS_FILES.includes(name))
    .forEach((name) => rmSync(join(modules, name), { recursive: true, force: true }));
  Object.entries(FILES_KEPT).forEach(([name, kept]) => keepOnly(join(modules, name), kept));
  UNSERVED_FOLDERS.forEach((folder) => rmSync(join(modules, folder), { recursive: true, force: true }));
  authorsToolFoldersUnder(modules).forEach((folder) => rmSync(folder, { recursive: true, force: true }));
  coverageReportsUnder(modules).forEach((folder) => rmSync(folder, { recursive: true, force: true }));
  filesUnder(modules)
    .filter((file) => NEVER_LOADED.test(file))
    .forEach((file) => rmSync(file));
  unloadedTypeScriptSourcesUnder(modules).forEach((file) => rmSync(file));
  deadLinksUnder(modules).forEach((link) => rmSync(link));
  removeEmptyFolders(modules);
}

if (import.meta.main) pruneUnusedModules(process.argv[2] ?? process.cwd());
