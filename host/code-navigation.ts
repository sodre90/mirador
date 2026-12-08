import { existsSync, realpathSync, statSync } from "node:fs";
import { open } from "node:fs/promises";
import { extname, isAbsolute, join, posix, resolve, sep } from "node:path";
import type { CodeSymbolTarget, ProjectFileContent, ResolveSymbolResult } from "../shared/changes.ts";
import { hiddenBecause, HostProblemError } from "../shared/host-problems.ts";
import { shownPath } from "./edit-diff.ts";
import { GIT_WITHOUT_REPOSITORY_PROGRAMS, gitEnvironmentFor, resolvedGit } from "./git-environment.ts";
import { isRepository, isScannedPath, projectFiles } from "./working-tree.ts";

export interface SymbolQuery {
  path: string;
  line: number;
  column: number;
  lineText?: string;
}

export type LanguageFamily = "jvm" | "js" | "python" | "go" | "rust" | "c" | "csharp" | "swift" | "ruby" | "other";

export type ExtractedSymbol =
  | { kind: "import-path"; symbol: string; specifier: string }
  | {
      kind: "identifier";
      symbol: string;
      isCall: boolean;
      isAnnotation: boolean;
      receiver: string | null;
      receiverCall: string | null;
      hasReceiver: boolean;
      operator: "." | "?." | "::" | "->" | null;
      onImportLine: boolean;
    };

export interface FileDeclaration {
  line: number;
  preview: string;
  kind: string;
  score: number;
}

interface FileIndex {
  files: string[];
  set: Set<string>;
  byBaseName: Map<string, string[]>;
  byDir: Map<string, string[]>;
}

interface WorkspaceSource {
  cacheKey: string;
  cacheTtlMs: number;
  readLines(path: string): Promise<string[] | null>;
  listFiles(): Promise<string[]>;
  grep(pattern: string, extensions: string[]): Promise<{ path: string; line: number; text: string }[]>;
}

export const MAX_PROJECT_FILE_BYTES = 2 * 1024 * 1024;
const BINARY_SNIFF_BYTES = 8192;
const MAX_RESULTS = 15;
const MAX_CACHE_ENTRIES = 16;
const INDEX_CACHE_TTL_MS = 5000;
const MAX_GREP_BYTES = 256 * 1024;
const MAX_GREP_LINES = 250;
const GREP_TIMEOUT_MS = 5000;
const MAX_DISK_GREP_FILES = 600;

const EXTENSION_TO_LANGUAGE: Record<string, LanguageFamily> = {
  ".java": "jvm",
  ".kt": "jvm",
  ".kts": "jvm",
  ".scala": "jvm",
  ".groovy": "jvm",
  ".ts": "js",
  ".tsx": "js",
  ".mts": "js",
  ".cts": "js",
  ".js": "js",
  ".jsx": "js",
  ".mjs": "js",
  ".cjs": "js",
  ".py": "python",
  ".pyi": "python",
  ".go": "go",
  ".rs": "rust",
  ".c": "c",
  ".h": "c",
  ".cc": "c",
  ".cpp": "c",
  ".cxx": "c",
  ".hpp": "c",
  ".hh": "c",
  ".hxx": "c",
  ".cs": "csharp",
  ".swift": "swift",
  ".rb": "ruby",
};

const LANGUAGE_EXTENSIONS: Record<LanguageFamily, string[]> = {
  jvm: [".java", ".kt", ".kts", ".scala", ".groovy"],
  js: [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"],
  python: [".py", ".pyi"],
  go: [".go"],
  rust: [".rs"],
  c: [".c", ".h", ".cc", ".cpp", ".cxx", ".hpp", ".hh", ".hxx"],
  csharp: [".cs"],
  swift: [".swift"],
  ruby: [".rb"],
  other: [],
};

const COMMON_KEYWORDS = new Set([
  "if",
  "else",
  "for",
  "while",
  "do",
  "switch",
  "case",
  "default",
  "break",
  "continue",
  "return",
  "throw",
  "try",
  "catch",
  "finally",
  "new",
  "void",
  "null",
  "true",
  "false",
  "this",
  "super",
  "class",
  "interface",
  "enum",
  "import",
  "package",
]);

const LANGUAGE_KEYWORDS: Partial<Record<LanguageFamily, Set<string>>> = {
  jvm: new Set([
    "throws",
    "extends",
    "implements",
    "public",
    "private",
    "protected",
    "static",
    "final",
    "abstract",
    "synchronized",
    "volatile",
    "transient",
    "native",
    "strictfp",
    "instanceof",
    "record",
    "int",
    "long",
    "short",
    "byte",
    "double",
    "float",
    "boolean",
    "char",
    "fun",
    "val",
    "var",
    "override",
    "internal",
    "sealed",
    "companion",
    "object",
    "assert",
  ]),
  js: new Set([
    "const",
    "let",
    "var",
    "function",
    "export",
    "from",
    "as",
    "in",
    "of",
    "typeof",
    "instanceof",
    "delete",
    "undefined",
    "async",
    "await",
    "yield",
    "extends",
    "implements",
    "public",
    "private",
    "protected",
    "readonly",
    "static",
    "abstract",
    "declare",
    "any",
    "unknown",
    "never",
  ]),
  python: new Set([
    "def",
    "from",
    "as",
    "in",
    "is",
    "not",
    "and",
    "or",
    "None",
    "True",
    "False",
    "self",
    "pass",
    "lambda",
    "with",
    "yield",
    "async",
    "await",
    "raise",
    "except",
    "elif",
    "global",
    "nonlocal",
    "del",
    "assert",
  ]),
  go: new Set(["func", "struct", "defer", "go", "chan", "select", "range", "fallthrough", "goto", "const", "var", "nil", "map"]),
  rust: new Set(["fn", "pub", "mut", "let", "const", "static", "struct", "trait", "impl", "use", "mod", "match", "where", "unsafe", "async", "await", "self", "Self", "in", "as", "ref", "move", "loop"]),
  c: new Set([
    "struct",
    "union",
    "typedef",
    "extern",
    "static",
    "const",
    "volatile",
    "inline",
    "sizeof",
    "goto",
    "int",
    "long",
    "short",
    "char",
    "float",
    "double",
    "unsigned",
    "signed",
    "auto",
    "register",
    "virtual",
    "override",
    "namespace",
    "using",
    "template",
    "typename",
    "constexpr",
    "public",
    "private",
    "protected",
  ]),
};

const isKeyword = (word: string, language: LanguageFamily) => COMMON_KEYWORDS.has(word) || (LANGUAGE_KEYWORDS[language]?.has(word) ?? false);

const JAVA_LANG_TYPES = new Set([
  "String",
  "Object",
  "Long",
  "Integer",
  "Short",
  "Byte",
  "Double",
  "Float",
  "Boolean",
  "Character",
  "Void",
  "Number",
  "Class",
  "Enum",
  "Record",
  "Throwable",
  "Exception",
  "RuntimeException",
  "Error",
  "IllegalArgumentException",
  "IllegalStateException",
  "NullPointerException",
  "UnsupportedOperationException",
  "IndexOutOfBoundsException",
  "Override",
  "Deprecated",
  "SuppressWarnings",
  "FunctionalInterface",
  "System",
  "Math",
  "Thread",
  "Runnable",
  "Comparable",
  "Iterable",
  "CharSequence",
  "StringBuilder",
  "StringBuffer",
  "AutoCloseable",
  "Cloneable",
]);

const JS_BUILTINS = new Set([
  "Array",
  "Object",
  "String",
  "Number",
  "Boolean",
  "Symbol",
  "BigInt",
  "Map",
  "Set",
  "WeakMap",
  "WeakSet",
  "Promise",
  "Date",
  "RegExp",
  "Error",
  "TypeError",
  "RangeError",
  "SyntaxError",
  "JSON",
  "Math",
  "console",
  "window",
  "document",
  "globalThis",
  "URL",
  "URLSearchParams",
  "Response",
  "Request",
  "Headers",
  "AbortController",
  "Uint8Array",
  "Buffer",
  "TextEncoder",
  "TextDecoder",
  "Record",
  "Partial",
  "Required",
  "Readonly",
  "Pick",
  "Omit",
  "Exclude",
  "Extract",
  "NonNullable",
  "ReturnType",
  "Parameters",
  "Awaited",
  "HTMLElement",
  "Element",
  "Event",
  "KeyboardEvent",
  "MouseEvent",
  "Range",
  "Text",
  "NodeFilter",
]);

const PYTHON_BUILTINS = new Set([
  "int",
  "str",
  "float",
  "bool",
  "list",
  "dict",
  "set",
  "tuple",
  "bytes",
  "object",
  "type",
  "len",
  "range",
  "print",
  "isinstance",
  "issubclass",
  "super",
  "enumerate",
  "zip",
  "map",
  "filter",
  "any",
  "all",
  "min",
  "max",
  "sum",
  "sorted",
  "reversed",
  "Exception",
  "ValueError",
  "TypeError",
  "KeyError",
  "RuntimeError",
  "AttributeError",
  "IndexError",
  "NotImplementedError",
]);

const indexCache = new Map<string, { builtAt: number; index: FileIndex }>();

export function clearCodeNavigationCaches() {
  indexCache.clear();
}

export function languageOf(path: string): LanguageFamily {
  const extension = extname(path).toLowerCase();
  return EXTENSION_TO_LANGUAGE[extension] ?? "other";
}

function realPathOf(path: string) {
  try {
    return realpathSync.native(path);
  } catch {
    return null;
  }
}

function withinFolder(folder: string, path: string) {
  if (!path || isAbsolute(path)) return false;
  const root = resolve(folder);
  return resolve(root, path).startsWith(root + sep);
}

function splitLines(text: string): string[] {
  if (text === "") return [];
  return text.replace(/\r?\n$/, "").split(/\r?\n/);
}

/** Reads a workspace file safely (no traversal, no escaping symlinks, binary & size guarded). */
export async function readWorkspaceFile(workspacePath: string, path: string): Promise<ProjectFileContent> {
  if (!withinFolder(workspacePath, path)) throw new HostProblemError({ code: "not-a-workspace-file", path });
  const normalized = path.replaceAll("\\", "/").replace(/^\.\//, "");
  const root = resolve(workspacePath);
  const full = join(root, path);
  const realRoot = realPathOf(root) ?? root;
  const realFile = realPathOf(full);
  if (realFile === null) throw new HostProblemError({ code: "file-does-not-exist-in", path, workspace: workspacePath });
  if (shownPath(realFile, [realRoot]) === realFile) throw new HostProblemError({ code: "file-leads-outside-workspace", path });

  let handle;
  try {
    handle = await open(realFile, "r");
  } catch {
    throw new HostProblemError({ code: "file-cannot-be-read", path });
  }
  try {
    const stats = await handle.stat();
    if (!stats.isFile()) throw new HostProblemError({ code: "not-a-regular-file", path });
    if (stats.size > MAX_PROJECT_FILE_BYTES) return { path: normalized, lines: [], ...hiddenBecause({ code: "diff-binary-or-large" }) };
    const buffer = await handle.readFile();
    const sniffEnd = Math.min(buffer.length, BINARY_SNIFF_BYTES);
    for (let index = 0; index < sniffEnd; index++) {
      if (buffer[index] === 0) return { path: normalized, lines: [], ...hiddenBecause({ code: "diff-binary-or-large" }) };
    }
    return { path: normalized, lines: splitLines(buffer.toString("utf8")), hiddenBecause: null };
  } finally {
    await handle.close();
  }
}

async function readWorkspaceLines(workspacePath: string, path: string): Promise<string[] | null> {
  try {
    const file = await readWorkspaceFile(workspacePath, path);
    return file.hiddenBecause ? null : file.lines;
  } catch {
    return null;
  }
}

const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const isPascalCase = (name: string) => /^[A-Z][A-Za-z0-9_]*$/.test(name) && !/^[A-Z0-9_]+$/.test(name);
const isIdentifierChar = (ch: string, allowDollar: boolean) => /[A-Za-z0-9_]/.test(ch) || (allowDollar && ch === "$");
const isTestPath = (path: string) =>
  /(^|\/)(test|tests|__tests__|spec|e2e)\//i.test(path) || /(Test|Tests|Spec)\.[A-Za-z]+$/.test(path) || /\.(test|spec)\.[A-Za-z]+$/.test(path);
const topModuleOf = (path: string) => {
  const slash = path.indexOf("/");
  return slash === -1 ? "" : path.slice(0, slash);
};

function buildFileIndex(files: string[]): FileIndex {
  const set = new Set<string>();
  const byBaseName = new Map<string, string[]>();
  const byDir = new Map<string, string[]>();
  for (const raw of files) {
    const file = raw.replace(/^\.\//, "");
    if (!file) continue;
    set.add(file);
    const base = posix.basename(file);
    const dir = posix.dirname(file);
    let baseList = byBaseName.get(base);
    if (!baseList) {
      baseList = [];
      byBaseName.set(base, baseList);
    }
    baseList.push(file);
    let dirList = byDir.get(dir);
    if (!dirList) {
      dirList = [];
      byDir.set(dir, dirList);
    }
    dirList.push(file);
  }
  return { files: [...set], set, byBaseName, byDir };
}

async function getFileIndex(source: WorkspaceSource): Promise<FileIndex> {
  const cached = indexCache.get(source.cacheKey);
  if (cached && (source.cacheTtlMs === 0 || Date.now() - cached.builtAt < source.cacheTtlMs)) {
    indexCache.delete(source.cacheKey);
    indexCache.set(source.cacheKey, cached);
    return cached.index;
  }
  const index = buildFileIndex(await source.listFiles());
  indexCache.set(source.cacheKey, { builtAt: Date.now(), index });
  if (indexCache.size > MAX_CACHE_ENTRIES) {
    const oldest = indexCache.keys().next().value;
    if (oldest !== undefined) indexCache.delete(oldest);
  }
  return index;
}

/** Extracts the symbol and member/import context at a 0-based column in a source line. */
export function extractSymbolAt(lineText: string, column: number, language: LanguageFamily): ExtractedSymbol | null {
  if (!lineText) return null;
  const clamped = Math.max(0, Math.min(column, lineText.length));

  if (language === "js") {
    const importString = /(?:(?:import|export)\b[^"'`]*?\bfrom\s+|(?:import|require)\s*\(\s*)(["'])([^"']+)\1/g;
    for (const match of lineText.matchAll(importString)) {
      const specifier = match[2]!;
      const quoteIndex = match.index! + match[0].lastIndexOf(specifier) - 1;
      const endQuote = quoteIndex + specifier.length + 1;
      if (clamped >= quoteIndex && clamped <= endQuote) {
        return { kind: "import-path", symbol: specifier, specifier };
      }
    }
  } else if (language === "c") {
    const includeMatch = /^\s*#\s*include\s*"([^"]+)"/.exec(lineText);
    if (includeMatch) {
      const specifier = includeMatch[1]!;
      const start = lineText.indexOf(`"${specifier}"`);
      if (clamped >= start && clamped <= start + specifier.length + 1) {
        return { kind: "import-path", symbol: specifier, specifier };
      }
    }
  }

  const allowDollar = language === "js" || language === "jvm";
  let anchor = clamped;
  if (anchor >= lineText.length || !isIdentifierChar(lineText[anchor]!, allowDollar)) {
    if (anchor > 0 && isIdentifierChar(lineText[anchor - 1]!, allowDollar)) anchor -= 1;
    else return null;
  }
  let start = anchor;
  while (start > 0 && isIdentifierChar(lineText[start - 1]!, allowDollar)) start -= 1;
  let end = anchor + 1;
  while (end < lineText.length && isIdentifierChar(lineText[end]!, allowDollar)) end += 1;

  const symbol = lineText.slice(start, end);
  if (!symbol || /^\d/.test(symbol)) return null;

  const trimmedLine = lineText.trimStart();
  const onImportLine =
    (language === "jvm" && /^import\s+/.test(trimmedLine)) ||
    (language === "js" && /^(?:import|export)\b/.test(trimmedLine)) ||
    (language === "python" && /^(?:from\s+\S+\s+import|import\s+)/.test(trimmedLine)) ||
    (language === "rust" && /^(?:pub(?:\([^)]*\))?\s+)?use\s+/.test(trimmedLine)) ||
    (language === "go" && /^import\b/.test(trimmedLine));

  const after = lineText.slice(end).trimStart();
  const isCall = after.startsWith("(") || /^<[^()=;{}>]{1,80}>\s*\(/.test(after);
  const before = lineText.slice(0, start).trimEnd();
  const isAnnotation = before.endsWith("@");

  let operator: "." | "?." | "::" | "->" | null = null;
  let beforeOp = "";
  if (before.endsWith("?.")) {
    operator = "?.";
    beforeOp = before.slice(0, -2).trimEnd();
  } else if (before.endsWith("::")) {
    operator = "::";
    beforeOp = before.slice(0, -2).trimEnd();
  } else if (before.endsWith("->")) {
    operator = "->";
    beforeOp = before.slice(0, -2).trimEnd();
  } else if (before.endsWith(".") && !before.endsWith("..")) {
    operator = ".";
    beforeOp = before.slice(0, -1).trimEnd();
  }

  // Member names after `.` / `?.` / `::` / `->` (e.g. `obj.delete()`, `map.get()`) are valid symbols even if reserved elsewhere.
  if (!operator && isKeyword(symbol, language)) return null;

  let receiver: string | null = null;
  let receiverCall: string | null = null;
  if (operator && !onImportLine) {
    const simpleReceiver = /([A-Za-z_$][A-Za-z0-9_$]*)$/.exec(beforeOp);
    if (simpleReceiver) {
      receiver = simpleReceiver[1]!;
    } else if (beforeOp.endsWith(")")) {
      receiverCall = extractCallNameBeforeParen(beforeOp);
    }
  }

  return {
    kind: "identifier",
    symbol,
    isCall,
    isAnnotation,
    receiver,
    receiverCall,
    hasReceiver: operator !== null && !onImportLine,
    operator: onImportLine ? null : operator,
    onImportLine,
  };
}

/** Walks backward from a closing `)` to find the identifier of the call that produced the receiver, e.g. `foo(a, b)` -> `foo`. */
function extractCallNameBeforeParen(text: string): string | null {
  let depth = 0;
  let index = text.length - 1;
  while (index >= 0) {
    const ch = text[index];
    if (ch === ")") depth += 1;
    else if (ch === "(") {
      depth -= 1;
      if (depth === 0) break;
    }
    index -= 1;
  }
  if (depth !== 0 || index <= 0) return null;
  const beforeParen = text.slice(0, index).trimEnd();
  const match = /([A-Za-z_$][A-Za-z0-9_$]*)$/.exec(beforeParen);
  return match ? match[1]! : null;
}

/** Masks out block comments and line comments on each line so declarations inside comments are never matched. */
function stripComments(lines: string[], language: LanguageFamily): string[] {
  const hashComments = language === "python" || language === "ruby";
  let inBlock = false;
  return lines.map((line) => {
    if (hashComments) {
      const hash = findUnquoted(line, "#");
      return hash === -1 ? line : line.slice(0, hash);
    }
    let out = "";
    let index = 0;
    let quote: string | null = null;
    while (index < line.length) {
      const ch = line[index]!;
      const next = line[index + 1];
      if (inBlock) {
        if (ch === "*" && next === "/") {
          inBlock = false;
          out += "  ";
          index += 2;
        } else {
          out += " ";
          index += 1;
        }
        continue;
      }
      if (quote) {
        out += ch;
        if (ch === "\\" && index + 1 < line.length) {
          out += line[index + 1]!;
          index += 2;
          continue;
        }
        if (ch === quote) quote = null;
        index += 1;
        continue;
      }
      if (ch === '"' || ch === "'" || (language === "js" && ch === "`")) {
        quote = ch;
        out += ch;
        index += 1;
        continue;
      }
      if (ch === "/" && next === "/") break;
      if (ch === "/" && next === "*") {
        inBlock = true;
        out += "  ";
        index += 2;
        continue;
      }
      out += ch;
      index += 1;
    }
    return out;
  });
}

function findUnquoted(line: string, target: string) {
  let quote: string | null = null;
  for (let index = 0; index < line.length; index++) {
    const ch = line[index]!;
    if (quote) {
      if (ch === "\\") {
        index += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === target) return index;
  }
  return -1;
}

const previewOf = (line: string) => line.trim().slice(0, 140);

export interface DeclarationSearchOptions {
  /** 1-based line where the cursor was when searching the same file; enables local var & param lookup. */
  originLine?: number;
  isCall?: boolean;
  preferTypes?: boolean;
}

/** Finds declaration lines for `symbol` inside `lines` for a given language family. */
export function findDeclarationsInLines(
  lines: string[],
  symbol: string,
  language: LanguageFamily,
  options: DeclarationSearchOptions = {},
): FileDeclaration[] {
  const escaped = escapeRegex(symbol);
  const clean = stripComments(lines, language);
  const found: FileDeclaration[] = [];
  const seen = new Set<number>();

  const add = (lineNumber: number, kind: string, score: number) => {
    if (seen.has(lineNumber)) return;
    seen.add(lineNumber);
    found.push({ line: lineNumber, preview: previewOf(lines[lineNumber - 1] ?? ""), kind, score });
  };

  if (language === "jvm") {
    const typeRegex = new RegExp(`\\b(class|interface|enum|record|@interface|object|trait)\\s+${escaped}\\b`);
    const kotlinFunRegex = new RegExp(`\\bfun\\s+(?:<[^>]+>\\s+)?(?:[\\w.<>?]+\\.)?${escaped}\\s*(?:<[^>]+>)?\\s*\\(`);
    const javaMethodRegex = new RegExp(
      `^\\s*(?:@[\\w.]+(?:\\([^)]*\\))?\\s+)*(?:(?:public|protected|private|static|final|synchronized|abstract|default|native|strictfp|override|suspend|inline|open|internal)\\s+)*(?:<[^>{};]+>\\s+)?([A-Za-z_$][\\w$.<>\\[\\]?,\\s]*?)\\s+${escaped}\\s*\\(`,
    );
    const constructorRegex = new RegExp(`^\\s*(?:public|protected|private|internal)\\s+${escaped}\\s*\\(`);
    const fieldRegex = new RegExp(
      `^\\s*(?:@[\\w.]+(?:\\([^)]*\\))?\\s+)*(?:(?:public|protected|private|static|final|volatile|transient|val|var|const|lateinit|override|open)\\s+)+(?:[A-Za-z_$][\\w$.<>\\[\\]?,\\s]*?\\s+)?${escaped}\\b\\s*(?:=|;|,|:)`,
    );
    const kotlinPropRegex = new RegExp(`^\\s*(?:(?:public|protected|private|internal|override|open|const|lateinit)\\s+)*(?:val|var)\\s+${escaped}\\b`);
    const enumConstRegex = new RegExp(`^\\s*${escaped}\\s*(?:\\(|,|;|$)`);
    const nonReturnLeading = new Set(["return", "throw", "new", "if", "for", "while", "switch", "catch", "else", "case", "assert", "yield", "package", "import"]);
    let insideEnum = false;
    let insideInterface = false;

    for (let index = 0; index < clean.length; index++) {
      const code = clean[index]!;
      if (/\benum\s+[A-Z]/.test(code)) insideEnum = true;
      if (/\binterface\s+[A-Z]/.test(code)) insideInterface = true;
      if (!code.includes(symbol)) continue;
      const lineNum = index + 1;
      const typeMatch = typeRegex.exec(code);
      if (typeMatch) {
        const keyword = typeMatch[1]!;
        const kind = keyword === "interface" || keyword === "@interface" ? "Interface" : keyword === "enum" ? "Enum" : keyword === "record" ? "Record" : "Class";
        add(lineNum, kind, options.preferTypes ? 110 : 100);
        continue;
      }
      if (kotlinFunRegex.test(code)) {
        add(lineNum, "Function", options.isCall ? 105 : 95);
        continue;
      }
      if (constructorRegex.test(code)) {
        add(lineNum, "Constructor", options.isCall ? 106 : 88);
        continue;
      }
      const methodMatch = javaMethodRegex.exec(code);
      if (methodMatch) {
        const beforeName = methodMatch[1]!.trim();
        const firstWord = beforeName.split(/\s+/)[0]!;
        const trimmedEnd = code.trimEnd();
        const looksLikeCall = beforeName.includes("=") || beforeName.includes("(") || nonReturnLeading.has(firstWord);
        const endsWithSemiOutsideInterface = trimmedEnd.endsWith(";") && !insideInterface && !/\babstract\b/.test(code) && !/\bnative\b/.test(code);
        if (!looksLikeCall && !endsWithSemiOutsideInterface) {
          add(lineNum, insideInterface ? "Interface method" : "Method", options.isCall ? 105 : 95);
          continue;
        }
      }
      if (!options.isCall && (fieldRegex.test(code) || kotlinPropRegex.test(code))) {
        add(lineNum, "Field", 85);
        continue;
      }
      if (!options.isCall && insideEnum && enumConstRegex.test(code)) {
        add(lineNum, "Enum constant", 82);
      }
    }

    if (options.originLine && !options.isCall && found.length === 0) {
      const localLine = findJvmLocalOrParam(clean, options.originLine, symbol);
      if (localLine) add(localLine, "Local", 78);
    }
  } else if (language === "js") {
    const fnRegex = new RegExp(`^\\s*(?:export\\s+(?:default\\s+)?)?(?:async\\s+)?function\\s*\\*?\\s*${escaped}\\b`);
    const typeRegex = new RegExp(`^\\s*(?:export\\s+(?:default\\s+)?)?(?:declare\\s+)?(?:abstract\\s+)?(class|interface|type|enum)\\s+${escaped}\\b`);
    const varRegex = new RegExp(`^\\s*(?:export\\s+)?(?:declare\\s+)?(const|let|var)\\s+${escaped}\\b`);
    const methodRegex = new RegExp(
      `^\\s*(?:(?:public|private|protected|static|async|readonly|override|abstract|get|set)\\s+)*${escaped}\\s*(?:<[^>()]+>)?\\s*\\([^)]*\\)\\s*(?::\\s*[^{;]+)?(?:\\{|=>|;)`,
    );
    const propRegex = new RegExp(`^\\s*(?:(?:public|private|protected|static|readonly)\\s+)*${escaped}\\??\\s*:\\s*`);
    const destructuredRegex = new RegExp(`^\\s*(?:export\\s+)?(?:const|let|var)\\s*[\\[{][^=\\n]*\\b${escaped}\\b`);

    for (let index = 0; index < clean.length; index++) {
      const code = clean[index]!;
      if (!code.includes(symbol)) continue;
      const lineNum = index + 1;
      const trimmed = code.trimStart();
      if (/^(?:import|return|throw|if|for|while|switch|catch|else)\b/.test(trimmed)) continue;
      const exported = trimmed.startsWith("export ") ? 5 : 0;
      if (fnRegex.test(code)) {
        add(lineNum, "Function", (options.isCall ? 105 : 98) + exported);
        continue;
      }
      const typeMatch = typeRegex.exec(code);
      if (typeMatch) {
        const kw = typeMatch[1]!;
        const kind = kw === "class" ? "Class" : kw === "interface" ? "Interface" : kw === "enum" ? "Enum" : "Type";
        add(lineNum, kind, (options.preferTypes ? 110 : 100) + exported);
        continue;
      }
      const varMatch = varRegex.exec(code);
      if (varMatch) {
        const isArrow = /=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$]\w*)\s*(?::[^=]+)?=>/.test(code);
        add(lineNum, isArrow ? "Function" : varMatch[1] === "const" ? "Constant" : "Variable", (isArrow && options.isCall ? 102 : 90) + exported);
        continue;
      }
      if (methodRegex.test(code) && !/^(?:new|await|return)\b/.test(trimmed)) {
        const isBareCall = trimmed.startsWith(`${symbol}(`) && trimmed.endsWith(";") && !code.includes(":");
        if (!isBareCall) {
          add(lineNum, "Method", options.isCall ? 96 : 86);
          continue;
        }
      }
      if (!options.isCall && propRegex.test(code) && !trimmed.startsWith("case ")) {
        add(lineNum, "Property", 82);
        continue;
      }
      if (!options.isCall && destructuredRegex.test(code)) {
        add(lineNum, "Variable", 80);
      }
    }

    if (options.originLine && found.length === 0) {
      const paramLine = findJsParamNear(clean, options.originLine, symbol);
      if (paramLine) add(paramLine, "Parameter", 76);
    }
  } else if (language === "python") {
    const classRegex = new RegExp(`^\\s*class\\s+${escaped}\\b`);
    const defRegex = new RegExp(`^\\s*(?:async\\s+)?def\\s+${escaped}\\s*\\(`);
    const assignRegex = new RegExp(`^\\s*${escaped}\\s*(?::[^=]+)?=(?!=)`);
    for (let index = 0; index < clean.length; index++) {
      const code = clean[index]!;
      if (!code.includes(symbol)) continue;
      const lineNum = index + 1;
      if (classRegex.test(code)) add(lineNum, "Class", options.preferTypes ? 110 : 100);
      else if (defRegex.test(code)) add(lineNum, code.startsWith(" ") ? "Method" : "Function", options.isCall ? 105 : 95);
      else if (!options.isCall && assignRegex.test(code)) add(lineNum, "Variable", 82);
    }
  } else if (language === "go") {
    const typeRegex = new RegExp(`^\\s*type\\s+${escaped}\\b`);
    const funcRegex = new RegExp(`^\\s*func\\s+(?:\\([^)]+\\)\\s+)?${escaped}\\s*(?:\\[[^\\]]+\\])?\\s*\\(`);
    const varRegex = new RegExp(`^\\s*(?:const|var)\\s+${escaped}\\b|\\b${escaped}\\s*:=`);
    const interfaceMethodRegex = new RegExp(`^\\s+${escaped}\\s*\\(`);
    for (let index = 0; index < clean.length; index++) {
      const code = clean[index]!;
      if (!code.includes(symbol)) continue;
      const lineNum = index + 1;
      if (typeRegex.test(code)) add(lineNum, "Type", options.preferTypes ? 110 : 100);
      else if (funcRegex.test(code)) add(lineNum, code.includes("func (") ? "Method" : "Function", options.isCall ? 105 : 95);
      else if (!options.isCall && varRegex.test(code)) add(lineNum, "Variable", 82);
      else if (options.isCall && interfaceMethodRegex.test(code) && !code.includes("=") && !code.trimEnd().endsWith("{")) add(lineNum, "Interface method", 88);
    }
  } else if (language === "rust") {
    const typeRegex = new RegExp(`^\\s*(?:pub(?:\\([^)]*\\))?\\s+)?(struct|enum|trait|type|mod)\\s+${escaped}\\b`);
    const fnRegex = new RegExp(`^\\s*(?:pub(?:\\([^)]*\\))?\\s+)?(?:async\\s+)?(?:unsafe\\s+)?(?:const\\s+)?fn\\s+${escaped}\\b`);
    const constRegex = new RegExp(`^\\s*(?:pub(?:\\([^)]*\\))?\\s+)?(?:const|static)\\s+${escaped}\\b`);
    for (let index = 0; index < clean.length; index++) {
      const code = clean[index]!;
      if (!code.includes(symbol)) continue;
      const lineNum = index + 1;
      const typeMatch = typeRegex.exec(code);
      if (typeMatch) add(lineNum, capitalize(typeMatch[1]!), options.preferTypes ? 110 : 100);
      else if (fnRegex.test(code)) add(lineNum, "Function", options.isCall ? 105 : 95);
      else if (!options.isCall && constRegex.test(code)) add(lineNum, "Constant", 88);
    }
  } else {
    const genericType = new RegExp(`^\\s*(?:export\\s+|pub\\s+|public\\s+|private\\s+|protected\\s+|internal\\s+)*(class|struct|interface|enum|protocol|module|trait|type)\\s+${escaped}\\b`);
    const genericFn = new RegExp(`^\\s*(?:export\\s+|pub\\s+|public\\s+|private\\s+|protected\\s+|static\\s+|async\\s+)*(?:def|func|fn|function|sub)\\s+${escaped}\\b`);
    const cStyleFn = new RegExp(`^\\s*(?:[\\w:*&<>]+\\s+)+${escaped}\\s*\\([^;]*$`);
    for (let index = 0; index < clean.length; index++) {
      const code = clean[index]!;
      if (!code.includes(symbol)) continue;
      const lineNum = index + 1;
      const tm = genericType.exec(code);
      if (tm) add(lineNum, capitalize(tm[1]!), 100);
      else if (genericFn.test(code)) add(lineNum, "Function", 95);
      else if (language === "c" && cStyleFn.test(code)) add(lineNum, "Function", 90);
    }
  }

  return found.sort((a, b) => b.score - a.score || a.line - b.line);
}

const capitalize = (word: string) => (word ? word[0]!.toUpperCase() + word.slice(1) : word);

/** Searches upward from `originLine` inside the enclosing method for a JVM local variable or parameter declaration. */
function findJvmLocalOrParam(cleanLines: string[], originLine: number, symbol: string): number | null {
  const escaped = escapeRegex(symbol);
  const localDecl = new RegExp(`(?:^|[(,;])\\s*(?:@[\\w.]+(?:\\([^)]*\\))?\\s+)*(?:final\\s+)?(?:var|[A-Za-z_$][\\w$.<>\\[\\]?,\\s]*?)\\s+${escaped}\\b(?=\\s*[=,:;)])`);
  const lambdaParam = new RegExp(`(?:\\(|,\\s*)${escaped}\\s*(?:,|\\)\\s*->)|\\b${escaped}\\s*->`);
  const start = Math.min(originLine - 1, cleanLines.length - 1);
  const minLine = Math.max(0, start - 120);
  for (let index = start; index >= minLine; index--) {
    const line = cleanLines[index]!;
    if (!line.includes(symbol)) continue;
    if (localDecl.test(line) && !/^\s*(?:return|throw|new)\b/.test(line)) return index + 1;
    if (lambdaParam.test(line)) return index + 1;
  }
  return null;
}

function findJsParamNear(cleanLines: string[], originLine: number, symbol: string): number | null {
  const escaped = escapeRegex(symbol);
  const paramDecl = new RegExp(`(?:function\\s*\\w*\\s*\\(|\\(|,)\\s*(?:\\.\\.\\.)?${escaped}\\s*(?:\\??:|\\s*=|,|\\))`);
  const start = Math.min(originLine - 1, cleanLines.length - 1);
  const minLine = Math.max(0, start - 80);
  for (let index = start; index >= minLine; index--) {
    const line = cleanLines[index]!;
    if (!line.includes(symbol)) continue;
    if (/(?:function\b|=>|\)\s*(?::[^{]+)?\{)/.test(line) && paramDecl.test(line)) return index + 1;
  }
  return null;
}

export interface ParsedImports {
  jvmExplicit: Map<string, string>;
  jvmStatic: Map<string, { fqn: string; member: string }>;
  jvmWildcards: string[];
  jvmPackage: string | null;
  jsNamed: Map<string, { specifier: string; exportedName: string }>;
  jsNamespace: Map<string, string>;
  pyFrom: Map<string, { module: string; name: string }>;
  pyModules: Map<string, string>;
  goPackages: Map<string, string>;
  rustUses: Map<string, string>;
}

/** Parses imports and package declarations from a source file for cross-file resolution. */
export function parseImports(lines: string[], language: LanguageFamily): ParsedImports {
  const result: ParsedImports = {
    jvmExplicit: new Map(),
    jvmStatic: new Map(),
    jvmWildcards: [],
    jvmPackage: null,
    jsNamed: new Map(),
    jsNamespace: new Map(),
    pyFrom: new Map(),
    pyModules: new Map(),
    goPackages: new Map(),
    rustUses: new Map(),
  };

  if (language === "jvm") {
    for (const raw of lines) {
      const line = raw.trim();
      const pkg = /^package\s+([A-Za-z0-9_.]+)\s*;?$/.exec(line);
      if (pkg) {
        result.jvmPackage = pkg[1]!;
        continue;
      }
      const staticImport = /^import\s+static\s+([A-Za-z0-9_.]+)\.([A-Za-z0-9_*]+)\s*;?$/.exec(line);
      if (staticImport) {
        const [, fqn, member] = staticImport;
        if (member === "*") result.jvmWildcards.push(fqn!);
        else result.jvmStatic.set(member!, { fqn: fqn!, member: member! });
        continue;
      }
      const normalImport = /^import\s+([A-Za-z0-9_.]+)(?:\.(\*|[A-Za-z0-9_]+))(?:\s+as\s+([A-Za-z0-9_]+))?\s*;?$/.exec(line);
      if (normalImport) {
        const [, prefix, name, alias] = normalImport;
        if (name === "*") result.jvmWildcards.push(prefix!);
        else result.jvmExplicit.set(alias ?? name!, `${prefix}.${name}`);
      }
    }
    return result;
  }

  if (language === "js") {
    const joined = stripComments(lines, "js").join("\n");
    const importRegex = /\bimport\s+(?:type\s+)?([\s\S]*?)\s+from\s+["']([^"']+)["']/g;
    for (const match of joined.matchAll(importRegex)) {
      const clause = match[1]!.trim();
      const specifier = match[2]!;
      const nsMatch = /^\*\s+as\s+([A-Za-z_$][\w$]*)$/.exec(clause);
      if (nsMatch) {
        result.jsNamespace.set(nsMatch[1]!, specifier);
        continue;
      }
      const braceStart = clause.indexOf("{");
      const braceEnd = clause.lastIndexOf("}");
      const beforeBrace = (braceStart === -1 ? clause : clause.slice(0, braceStart)).replace(/,\s*$/, "").trim();
      if (beforeBrace && /^[A-Za-z_$][\w$]*$/.test(beforeBrace)) {
        result.jsNamed.set(beforeBrace, { specifier, exportedName: beforeBrace });
      }
      if (braceStart !== -1 && braceEnd > braceStart) {
        const inner = clause.slice(braceStart + 1, braceEnd);
        for (const item of inner.split(",")) {
          const trimmed = item.trim().replace(/^type\s+/, "");
          if (!trimmed) continue;
          const asMatch = /^([A-Za-z_$][\w$]*)\s+as\s+([A-Za-z_$][\w$]*)$/.exec(trimmed);
          if (asMatch) result.jsNamed.set(asMatch[2]!, { specifier, exportedName: asMatch[1]! });
          else if (/^[A-Za-z_$][\w$]*$/.test(trimmed)) result.jsNamed.set(trimmed, { specifier, exportedName: trimmed });
        }
      }
    }
    const requireRegex = /\b(?:const|let|var)\s+(\{[^}]+\}|[A-Za-z_$][\w$]*)\s*=\s*require\s*\(\s*["']([^"']+)["']\s*\)/g;
    for (const match of joined.matchAll(requireRegex)) {
      const lhs = match[1]!.trim();
      const specifier = match[2]!;
      if (lhs.startsWith("{")) {
        for (const item of lhs.slice(1, -1).split(",")) {
          const trimmed = item.trim();
          const colon = /^([A-Za-z_$][\w$]*)\s*:\s*([A-Za-z_$][\w$]*)$/.exec(trimmed);
          if (colon) result.jsNamed.set(colon[2]!, { specifier, exportedName: colon[1]! });
          else if (/^[A-Za-z_$][\w$]*$/.test(trimmed)) result.jsNamed.set(trimmed, { specifier, exportedName: trimmed });
        }
      } else {
        result.jsNamespace.set(lhs, specifier);
        result.jsNamed.set(lhs, { specifier, exportedName: lhs });
      }
    }
    return result;
  }

  if (language === "python") {
    for (const raw of lines) {
      const line = raw.trim();
      const fromMatch = /^from\s+(\.+[A-Za-z0-9_.]*|[A-Za-z0-9_.]+)\s+import\s+(.+)$/.exec(line);
      if (fromMatch) {
        const mod = fromMatch[1]!;
        const names = fromMatch[2]!.replace(/[()]/g, "");
        for (const piece of names.split(",")) {
          const trimmed = piece.trim();
          const asMatch = /^([A-Za-z_]\w*)\s+as\s+([A-Za-z_]\w*)$/.exec(trimmed);
          if (asMatch) result.pyFrom.set(asMatch[2]!, { module: mod, name: asMatch[1]! });
          else if (/^[A-Za-z_]\w*$/.test(trimmed)) result.pyFrom.set(trimmed, { module: mod, name: trimmed });
        }
        continue;
      }
      const impMatch = /^import\s+([A-Za-z0-9_.]+)(?:\s+as\s+([A-Za-z_]\w*))?/.exec(line);
      if (impMatch) {
        const mod = impMatch[1]!;
        const alias = impMatch[2] ?? mod.split(".").at(-1)!;
        result.pyModules.set(alias, mod);
      }
    }
    return result;
  }

  if (language === "go") {
    let inBlock = false;
    for (const raw of lines) {
      const line = raw.trim();
      if (/^import\s*\($/.test(line)) {
        inBlock = true;
        continue;
      }
      if (inBlock && line === ")") {
        inBlock = false;
        continue;
      }
      const match = inBlock ? /^(?:([A-Za-z_]\w*)\s+)?"([^"]+)"/.exec(line) : /^import\s+(?:([A-Za-z_]\w*)\s+)?"([^"]+)"/.exec(line);
      if (match) {
        const pkgPath = match[2]!;
        const alias = match[1] ?? pkgPath.split("/").at(-1)!;
        result.goPackages.set(alias, pkgPath);
      }
    }
    return result;
  }

  if (language === "rust") {
    for (const raw of lines) {
      const line = raw.trim();
      const single = /^(?:pub(?:\([^)]*\))?\s+)?use\s+((?:crate|super|self|[a-z_]\w*)(?:::[A-Za-z0-9_]+)+)(?:\s+as\s+([A-Za-z_]\w*))?\s*;/.exec(line);
      if (single) {
        const full = single[1]!;
        const alias = single[2] ?? full.split("::").at(-1)!;
        result.rustUses.set(alias, full);
        continue;
      }
      const group = /^(?:pub(?:\([^)]*\))?\s+)?use\s+((?:crate|super|self|[a-z_]\w*)(?:::[A-Za-z0-9_]+)*)::\{([^}]+)\}\s*;/.exec(line);
      if (group) {
        const prefix = group[1]!;
        for (const item of group[2]!.split(",")) {
          const trimmed = item.trim();
          const asMatch = /^([A-Za-z_]\w*)\s+as\s+([A-Za-z_]\w*)$/.exec(trimmed);
          if (asMatch) result.rustUses.set(asMatch[2]!, `${prefix}::${asMatch[1]}`);
          else if (/^[A-Za-z_]\w*$/.test(trimmed)) result.rustUses.set(trimmed, `${prefix}::${trimmed}`);
        }
      }
    }
  }

  return result;
}

/** Infers the static type name of a receiver identifier (e.g. `loadBalancerCommonService` -> `LoadBalancerCommonService`) in the current file. */
export function inferReceiverType(lines: string[], originLine: number, receiver: string, language: LanguageFamily): string | null {
  if (isPascalCase(receiver)) return receiver;
  const escaped = escapeRegex(receiver);
  const clean = stripComments(lines, language);
  const start = Math.min(originLine - 1, clean.length - 1);

  if (language === "jvm") {
    const typedDecl = new RegExp(`(?:^|[(,;\\s])(?:@[\\w.]+(?:\\([^)]*\\))?\\s+)*(?:final\\s+)?([A-Z][A-Za-z0-9_]*)(?:<[^>;={}]*>)?(?:\\[\\])?\\s+${escaped}\\b(?=\\s*[=,;):])`);
    const newAssign = new RegExp(`\\b${escaped}\\s*=\\s*new\\s+([A-Z][A-Za-z0-9_]*)`);
    const kotlinTyped = new RegExp(`\\b${escaped}\\s*:\\s*([A-Z][A-Za-z0-9_]*)`);
    for (const index of buildNearestFirstOrder(start, clean.length)) {
      const line = clean[index]!;
      if (!line.includes(receiver)) continue;
      const tm = typedDecl.exec(line);
      if (tm) return tm[1]!;
      const nm = newAssign.exec(line);
      if (nm) return nm[1]!;
      const km = kotlinTyped.exec(line);
      if (km) return km[1]!;
    }
    const lambdaSource = inferJvmLambdaElementType(clean, start, receiver);
    if (lambdaSource) return lambdaSource;
    return null;
  }

  if (language === "js") {
    const typedDecl = new RegExp(`\\b${escaped}\\??\\s*:\\s*(?:readonly\\s+)?([A-Z][A-Za-z0-9_]*)`);
    const newAssign = new RegExp(`\\b${escaped}\\s*=\\s*new\\s+([A-Z][A-Za-z0-9_]*)`);
    const callAssign = new RegExp(`\\b(?:const|let|var)\\s+${escaped}\\s*=\\s*(?:await\\s+)?([A-Za-z_$][A-Za-z0-9_$]*)\\s*\\(`);
    for (const index of buildNearestFirstOrder(start, clean.length)) {
      const line = clean[index]!;
      if (!line.includes(receiver)) continue;
      const tm = typedDecl.exec(line);
      if (tm) return tm[1]!;
      const nm = newAssign.exec(line);
      if (nm) return nm[1]!;
      const cm = callAssign.exec(line);
      if (cm) {
        const ret = findJsFunctionReturnType(clean, cm[1]!);
        if (ret) return ret;
      }
    }
    return null;
  }

  if (language === "python") {
    const typedDecl = new RegExp(`\\b${escaped}\\s*:\\s*(?:Optional\\[)?([A-Z][A-Za-z0-9_]*)`);
    const ctorAssign = new RegExp(`\\b${escaped}\\s*=\\s*([A-Z][A-Za-z0-9_]*)\\s*\\(`);
    for (const index of buildNearestFirstOrder(start, clean.length)) {
      const line = clean[index]!;
      if (!line.includes(receiver)) continue;
      const tm = typedDecl.exec(line);
      if (tm) return tm[1]!;
      const cm = ctorAssign.exec(line);
      if (cm) return cm[1]!;
    }
    return null;
  }

  if (language === "go") {
    const typedDecl = new RegExp(`\\b${escaped}\\s+\\*?([A-Z][A-Za-z0-9_]*)`);
    const structLit = new RegExp(`\\b${escaped}\\s*:=\\s*&?([A-Z][A-Za-z0-9_]*)\\s*\\{`);
    for (const index of buildNearestFirstOrder(start, clean.length)) {
      const line = clean[index]!;
      if (!line.includes(receiver)) continue;
      const tm = typedDecl.exec(line);
      if (tm) return tm[1]!;
      const sm = structLit.exec(line);
      if (sm) return sm[1]!;
    }
    return null;
  }

  if (language === "rust") {
    const typedDecl = new RegExp(`\\b${escaped}\\s*:\\s*(?:&(?:mut\\s+)?)?([A-Z][A-Za-z0-9_]*)`);
    const ctorAssign = new RegExp(`\\b${escaped}\\s*=\\s*([A-Z][A-Za-z0-9_]*)::(?:new|default|from)\\b`);
    for (const index of buildNearestFirstOrder(start, clean.length)) {
      const line = clean[index]!;
      if (!line.includes(receiver)) continue;
      const tm = typedDecl.exec(line);
      if (tm) return tm[1]!;
      const cm = ctorAssign.exec(line);
      if (cm) return cm[1]!;
    }
  }

  return null;
}

/** Searches upward from `start` first (nearest enclosing scope / method params), then from top of file down (class fields), then below. */
function buildNearestFirstOrder(start: number, length: number): number[] {
  const order: number[] = [];
  const lookbackStart = Math.max(0, start - 60);
  for (let i = start; i >= lookbackStart; i--) order.push(i);
  for (let i = 0; i < lookbackStart; i++) order.push(i);
  for (let i = start + 1; i < length; i++) order.push(i);
  return order;
}

function inferJvmLambdaElementType(cleanLines: string[], startIndex: number, receiver: string): string | null {
  const lambdaRegex = new RegExp(`(?:\\(|,\\s*|\\b)${escapeRegex(receiver)}\\s*\\)?\\s*->`);
  let lambdaLine = -1;
  for (let index = startIndex; index >= Math.max(0, startIndex - 6); index--) {
    if (lambdaRegex.test(cleanLines[index]!)) {
      lambdaLine = index;
      break;
    }
  }
  if (lambdaLine === -1) return null;
  for (let index = lambdaLine; index >= Math.max(0, lambdaLine - 8); index--) {
    const line = cleanLines[index]!;
    const callMatch = /\b([a-z][A-Za-z0-9_]*)\s*\([^)]*\)\s*(?:\.\s*stream\s*\(\s*\))?/.exec(line);
    if (!callMatch) continue;
    const methodName = callMatch[1]!;
    if (["filter", "map", "flatMap", "stream", "collect", "orElse", "isEmpty", "isPresent"].includes(methodName)) continue;
    const returnType = findJvmMethodReturnGeneric(cleanLines, methodName);
    if (returnType) return returnType;
  }
  return null;
}

function findJvmMethodReturnGeneric(cleanLines: string[], methodName: string): string | null {
  const escaped = escapeRegex(methodName);
  const regex = new RegExp(`(?:List|Set|Collection|Stream|Optional|Iterable)<([A-Z][A-Za-z0-9_]*)>\\s+${escaped}\\s*\\(`);
  const directRegex = new RegExp(`(?:public|protected|private|static|final)\\s+(?:[\\w]+\\s+)*([A-Z][A-Za-z0-9_]*)\\s+${escaped}\\s*\\(`);
  for (const line of cleanLines) {
    if (!line.includes(methodName)) continue;
    const gm = regex.exec(line);
    if (gm) return gm[1]!;
    const dm = directRegex.exec(line);
    if (dm) return dm[1]!;
  }
  return null;
}

function findJsFunctionReturnType(cleanLines: string[], fnName: string): string | null {
  const escaped = escapeRegex(fnName);
  const regex = new RegExp(`function\\s+${escaped}\\s*(?:<[^>]+>)?\\s*\\([^)]*\\)\\s*:\\s*([A-Z][A-Za-z0-9_]*)`);
  for (const line of cleanLines) {
    if (!line.includes(fnName)) continue;
    const match = regex.exec(line);
    if (match) return match[1]!;
  }
  return null;
}

function findSuperclassName(lines: string[], language: LanguageFamily): string | null {
  const clean = stripComments(lines, language);
  if (language === "jvm" || language === "js") {
    for (const line of clean) {
      const match = /\b(?:class|interface)\s+[A-Za-z_$]\w*(?:<[^>]+>)?\s+extends\s+([A-Z][A-Za-z0-9_]*)/.exec(line);
      if (match) return match[1]!;
    }
  } else if (language === "python") {
    for (const line of clean) {
      const match = /^\s*class\s+[A-Za-z_]\w*\s*\(\s*([A-Z][A-Za-z0-9_]*)/.exec(line);
      if (match) return match[1]!;
    }
  }
  return null;
}

function isJvmInterfaceOrAbstract(lines: string[], typeName: string): boolean {
  const escaped = escapeRegex(typeName);
  const regex = new RegExp(`\\b(?:interface|abstract\\s+class)\\s+${escaped}\\b`);
  return stripComments(lines, "jvm").some((line) => regex.test(line));
}

function resolveJvmFqn(index: FileIndex, fqn: string): string | null {
  const relSlash = fqn.replaceAll(".", "/");
  const simpleName = fqn.split(".").at(-1)!;
  for (const ext of [".java", ".kt", ".scala", ".groovy"]) {
    const candidates = index.byBaseName.get(`${simpleName}${ext}`) ?? [];
    const exactSuffix = `/${relSlash}${ext}`;
    const matched = candidates.find((file) => file === `${relSlash}${ext}` || file.endsWith(exactSuffix));
    if (matched) return matched;
  }
  return null;
}

function resolveJsSpecifier(index: FileIndex, fromPath: string, specifier: string): string | null {
  const tryBases: string[] = [];
  if (specifier.startsWith(".") || specifier.startsWith("/")) {
    const dir = posix.dirname(fromPath);
    const joined = specifier.startsWith("/") ? specifier.slice(1) : posix.normalize(posix.join(dir === "." ? "" : dir, specifier));
    if (!joined.startsWith("..")) tryBases.push(joined);
  } else if (specifier.startsWith("@/") || specifier.startsWith("~/")) {
    const stripped = specifier.slice(2);
    tryBases.push(stripped, `src/${stripped}`);
  } else {
    return null;
  }

  const exts = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", ".d.ts"];
  for (const base of tryBases) {
    if (index.set.has(base)) return base;
    const remapped = base.replace(/\.(m|c)?jsx?$/, (_, prefix = "") => `.${prefix}ts`);
    if (remapped !== base) {
      if (index.set.has(remapped)) return remapped;
      const remappedX = `${remapped}x`;
      if (index.set.has(remappedX)) return remappedX;
    }
    for (const ext of exts) {
      if (index.set.has(`${base}${ext}`)) return `${base}${ext}`;
    }
    for (const ext of [".ts", ".tsx", ".js", ".jsx"]) {
      if (index.set.has(`${base}/index${ext}`)) return `${base}/index${ext}`;
    }
  }
  return null;
}

function resolvePythonModule(index: FileIndex, fromPath: string, moduleName: string): string | null {
  const dotMatch = /^(\.+)(.*)$/.exec(moduleName);
  if (dotMatch) {
    const dots = dotMatch[1]!.length;
    const rest = dotMatch[2]!.replaceAll(".", "/");
    let dir = posix.dirname(fromPath);
    for (let step = 1; step < dots; step++) dir = posix.dirname(dir);
    const base = dir === "." ? rest : rest ? posix.join(dir, rest) : dir;
    for (const candidate of [`${base}.py`, `${base}/__init__.py`]) {
      if (index.set.has(candidate)) return candidate;
    }
    return null;
  }
  const rel = moduleName.replaceAll(".", "/");
  for (const candidate of [`${rel}.py`, `${rel}/__init__.py`]) {
    if (index.set.has(candidate)) return candidate;
    const baseName = posix.basename(candidate);
    const match = (index.byBaseName.get(baseName) ?? []).find((file) => file.endsWith(`/${candidate}`));
    if (match) return match;
  }
  return null;
}

function resolveRustPath(index: FileIndex, fromPath: string, rustPath: string): { file: string; symbol: string } | null {
  const parts = rustPath.split("::");
  if (parts.length < 2) return null;
  const symbol = parts.at(-1)!;
  const moduleParts = parts.slice(0, -1);
  let baseDir = "";
  let rest = moduleParts;
  if (moduleParts[0] === "crate") {
    baseDir = "src";
    rest = moduleParts.slice(1);
  } else if (moduleParts[0] === "self") {
    baseDir = posix.dirname(fromPath);
    rest = moduleParts.slice(1);
  } else if (moduleParts[0] === "super") {
    baseDir = posix.dirname(posix.dirname(fromPath));
    rest = moduleParts.slice(1);
  } else {
    return null;
  }
  const rel = rest.length > 0 ? posix.join(baseDir, ...rest) : baseDir;
  for (const candidate of [`${rel}.rs`, `${rel}/mod.rs`, `${rel}/lib.rs`]) {
    if (index.set.has(candidate)) return { file: candidate, symbol };
  }
  return null;
}

/** Follows JS/TS `export { foo } from "./bar"` and `export * from "./bar"` barrel re-exports up to 2 hops. */
async function findJsSymbolFollowingReExports(
  readCached: (path: string) => Promise<string[] | null>,
  index: FileIndex,
  filePath: string,
  symbol: string,
  options: DeclarationSearchOptions,
  depth = 0,
): Promise<{ path: string; decl: FileDeclaration } | null> {
  const lines = await readCached(filePath);
  if (!lines) return null;
  const decls = findDeclarationsInLines(lines, symbol, "js", options);
  if (decls.length > 0) return { path: filePath, decl: decls[0]! };
  if (depth >= 2) return null;

  const joined = stripComments(lines, "js").join("\n");
  const namedReExport = /\bexport\s+(?:type\s+)?\{([^}]+)\}\s+from\s+["']([^"']+)["']/g;
  for (const match of joined.matchAll(namedReExport)) {
    const inner = match[1]!;
    const specifier = match[2]!;
    for (const item of inner.split(",")) {
      const trimmed = item.trim().replace(/^type\s+/, "");
      const asMatch = /^([A-Za-z_$][\w$]*)\s+as\s+([A-Za-z_$][\w$]*)$/.exec(trimmed);
      const exported = asMatch ? asMatch[2]! : trimmed;
      const original = asMatch ? asMatch[1]! : trimmed;
      if (exported === symbol) {
        const nextFile = resolveJsSpecifier(index, filePath, specifier);
        if (nextFile) {
          const hit = await findJsSymbolFollowingReExports(readCached, index, nextFile, original, options, depth + 1);
          if (hit) return hit;
        }
      }
    }
  }
  const starReExport = /\bexport\s+\*\s+from\s+["']([^"']+)["']/g;
  for (const match of joined.matchAll(starReExport)) {
    const nextFile = resolveJsSpecifier(index, filePath, match[1]!);
    if (!nextFile) continue;
    const hit = await findJsSymbolFollowingReExports(readCached, index, nextFile, symbol, options, depth + 1);
    if (hit) return hit;
  }
  return null;
}

/** Resolves a type name (e.g. `CloudStack`, `Changes`) to a workspace file or marks it external. */
async function resolveTypeToFile(
  typeName: string,
  originPath: string,
  language: LanguageFamily,
  imports: ParsedImports,
  index: FileIndex,
): Promise<{ path: string; exportedName?: string } | { external: string } | null> {
  if (language === "jvm") {
    const explicitFqn = imports.jvmExplicit.get(typeName);
    if (explicitFqn) {
      const found = resolveJvmFqn(index, explicitFqn);
      return found ? { path: found } : { external: explicitFqn };
    }
    for (const pkg of imports.jvmWildcards) {
      const found = resolveJvmFqn(index, `${pkg}.${typeName}`);
      if (found) return { path: found };
    }
    const dir = posix.dirname(originPath);
    for (const ext of [".java", ".kt", ".scala", ".groovy"]) {
      const sibling = dir === "." ? `${typeName}${ext}` : `${dir}/${typeName}${ext}`;
      if (index.set.has(sibling)) return { path: sibling };
    }
    if (JAVA_LANG_TYPES.has(typeName)) return { external: `java.lang.${typeName}` };
    for (const ext of [".java", ".kt"]) {
      const matches = index.byBaseName.get(`${typeName}${ext}`);
      if (matches && matches.length === 1) return { path: matches[0]! };
    }
    return null;
  }

  if (language === "js") {
    const imported = imports.jsNamed.get(typeName);
    if (imported) {
      const file = resolveJsSpecifier(index, originPath, imported.specifier);
      return file ? { path: file, exportedName: imported.exportedName } : { external: imported.specifier };
    }
    if (JS_BUILTINS.has(typeName)) return { external: typeName };
    return null;
  }

  if (language === "python") {
    const imported = imports.pyFrom.get(typeName);
    if (imported) {
      const file = resolvePythonModule(index, originPath, imported.module);
      return file ? { path: file, exportedName: imported.name } : { external: `${imported.module}.${imported.name}` };
    }
    if (PYTHON_BUILTINS.has(typeName)) return { external: typeName };
    return null;
  }

  if (language === "rust") {
    const rustImport = imports.rustUses.get(typeName);
    if (rustImport) {
      const resolved = resolveRustPath(index, originPath, rustImport);
      return resolved ? { path: resolved.file, exportedName: resolved.symbol } : { external: rustImport };
    }
    return null;
  }

  return null;
}

function buildDeclarationGrepPattern(symbol: string, language: LanguageFamily, isCall: boolean): string {
  const escaped = escapeRegex(symbol);
  const wordEnd = "([^A-Za-z0-9_]|$)";
  switch (language) {
    case "jvm":
      return isCall
        ? `(class|interface|enum|record|fun|void|[A-Za-z0-9_>]|\\])[[:space:]]+${escaped}[[:space:]]*\\(`
        : `(class|interface|enum|record|@interface|object|trait|fun|val|var|const|void|[A-Za-z0-9_>]|\\])[[:space:]]+${escaped}${wordEnd}`;
    case "js":
      return `(function|class|interface|type|enum|const|let|var|get|set|async|public|private|protected|readonly|static)[[:space:]]+${escaped}${wordEnd}|^[[:space:]]*${escaped}[[:space:]]*(<[^>]+>)?[[:space:]]*\\(`;
    case "python":
      return `^[[:space:]]*(async[[:space:]]+)?(def|class)[[:space:]]+${escaped}${wordEnd}|^[[:space:]]*${escaped}[[:space:]]*(:[^=]+)?=`;
    case "go":
      return `^[[:space:]]*(type|const|var)[[:space:]]+${escaped}${wordEnd}|^[[:space:]]*func[[:space:]]+(\\([^)]+\\)[[:space:]]+)?${escaped}${wordEnd}`;
    case "rust":
      return `(fn|struct|enum|trait|type|mod|const|static)[[:space:]]+${escaped}${wordEnd}`;
    default:
      return `(class|struct|interface|enum|def|func|fn|function|type|const|let|var)[[:space:]]+${escaped}${wordEnd}`;
  }
}

async function resolveWithSource(source: WorkspaceSource, query: SymbolQuery): Promise<ResolveSymbolResult> {
  const originPath = query.path.replaceAll("\\", "/").replace(/^\.\//, "");
  const language = languageOf(originPath);
  const fileCache = new Map<string, string[] | null>();
  const readCached = async (path: string) => {
    const cleanPath = path.replaceAll("\\", "/").replace(/^\.\//, "");
    if (!fileCache.has(cleanPath)) fileCache.set(cleanPath, await source.readLines(cleanPath).catch(() => null));
    return fileCache.get(cleanPath)!;
  };

  const originLines = await readCached(originPath);
  const lineText = query.lineText ?? originLines?.[query.line - 1] ?? "";
  const extracted = extractSymbolAt(lineText, query.column, language);
  if (!extracted) return { symbol: "", targets: [] };

  const index = await getFileIndex(source);
  const scored: (CodeSymbolTarget & { score: number })[] = [];
  const seen = new Set<string>();
  let sawSelfOnly = false;

  const addTarget = (path: string, line: number, preview: string, kind: string, score: number) => {
    if (path === originPath && line === query.line) {
      sawSelfOnly = true;
      return;
    }
    const key = `${path}:${line}`;
    if (seen.has(key)) return;
    seen.add(key);
    scored.push({ path, line, preview, kind, score });
  };

  const finish = (external?: string): ResolveSymbolResult => {
    scored.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path) || a.line - b.line);
    const targets = scored.slice(0, MAX_RESULTS).map(({ score: _, ...target }) => target);
    if (targets.length === 0 && external) return { symbol: extracted.symbol, targets: [], external };
    if (targets.length === 0 && sawSelfOnly) return { symbol: extracted.symbol, targets: [], alreadyAtDeclaration: true };
    return { symbol: extracted.symbol, targets };
  };

  // Layer 1a: Clicked directly on a quoted import path string ("./foo.ts" or #include "foo.h").
  if (extracted.kind === "import-path") {
    const resolved = language === "js" ? resolveJsSpecifier(index, originPath, extracted.specifier) : resolveRelativePath(index, originPath, extracted.specifier);
    if (!resolved) return { symbol: extracted.symbol, targets: [], external: extracted.specifier };
    const lines = await readCached(resolved);
    addTarget(resolved, 1, previewOf(lines?.[0] ?? resolved), "Imported file", 200);
    return finish();
  }

  const { symbol, isCall, hasReceiver, receiver, receiverCall, onImportLine } = extracted;
  const imports = originLines ? parseImports(originLines, language) : parseImports([], language);
  const preferTypes = isPascalCase(symbol) && !isCall;

  // Layer 1b: Clicked on an identifier inside an import statement.
  if (onImportLine) {
    const importResult = await resolveImportLineClick(language, originPath, lineText, symbol, imports, index, readCached);
    if (importResult) {
      if ("external" in importResult) return finish(importResult.external);
      addTarget(importResult.path, importResult.line, importResult.preview, importResult.kind, 200);
      return finish();
    }
  }

  // Layer 2: Same-file declarations (when there is no external receiver, or receiver is `this`/`self`).
  const isSelfReceiver = !hasReceiver || receiver === "this" || receiver === "self";
  if (originLines && isSelfReceiver) {
    const sameFileDecls = findDeclarationsInLines(originLines, symbol, language, { originLine: query.line, isCall, preferTypes });
    for (const decl of sameFileDecls) {
      addTarget(originPath, decl.line, decl.preview, `Same file · ${decl.kind}`, 160 + decl.score);
    }
    if (scored.length === 0 && sawSelfOnly && language === "jvm") {
      const ownerType = findEnclosingJvmType(originLines, query.line);
      if (ownerType && isJvmInterfaceOrAbstract(originLines, ownerType)) {
        if (symbol === ownerType) {
          await addJvmTypeImplementations(source, readCached, ownerType, addTarget, 150);
        } else {
          await addJvmImplementations(source, readCached, ownerType, symbol, addTarget, 150);
        }
        if (scored.length > 0) return finish();
      }
    }
    if (scored.length > 0) return finish();
  }

  // Layer 2b: `super.method()` resolves in the superclass.
  if (originLines && receiver === "super") {
    const superName = findSuperclassName(originLines, language);
    if (superName) {
      const superResolved = await resolveTypeToFile(superName, originPath, language, imports, index);
      if (superResolved && "path" in superResolved) {
        const superLines = await readCached(superResolved.path);
        if (superLines) {
          for (const decl of findDeclarationsInLines(superLines, symbol, language, { isCall })) {
            addTarget(superResolved.path, decl.line, decl.preview, `Superclass · ${decl.kind}`, 180 + decl.score);
          }
          if (scored.length > 0) return finish();
        }
      } else if (superResolved && "external" in superResolved) {
        return finish(`${superResolved.external}.${symbol}`);
      }
    }
  }

  // Layer 3: Receiver-guided member resolution (`receiver.member`, `Receiver::member`, `getFoo().member`).
  if (hasReceiver && originLines) {
    const receiverResult = await resolveWithReceiver({
      receiver,
      receiverCall,
      symbol,
      isCall,
      originPath,
      originLine: query.line,
      originLines,
      language,
      imports,
      index,
      source,
      readCached,
      addTarget,
    });
    if (receiverResult?.external && scored.length === 0) return finish(receiverResult.external);
    if (scored.length > 0) return finish();
  }

  // Layer 4: Explicit imports & same-package files.
  if (!hasReceiver) {
    const importedResult = await resolveImportedSymbol({
      symbol,
      isCall,
      preferTypes,
      originPath,
      language,
      imports,
      index,
      source,
      readCached,
      addTarget,
    });
    if (importedResult?.external && scored.length === 0) return finish(importedResult.external);
    if (scored.length > 0) return finish();
  }

  // Layer 5a: Fast filename lookup for PascalCase types across the cached file list.
  if (isPascalCase(symbol) && !hasReceiver) {
    const langExts = LANGUAGE_EXTENSIONS[language];
    const candidateFiles: string[] = [];
    for (const ext of langExts) {
      for (const file of index.byBaseName.get(`${symbol}${ext}`) ?? []) candidateFiles.push(file);
    }
    for (const file of candidateFiles.slice(0, 10)) {
      const lines = await readCached(file);
      if (!lines) continue;
      const decls = findDeclarationsInLines(lines, symbol, language, { preferTypes: true });
      const proximity = proximityScore(originPath, file);
      if (decls.length > 0) {
        addTarget(file, decls[0]!.line, decls[0]!.preview, decls[0]!.kind, 130 + decls[0]!.score + proximity);
      } else {
        addTarget(file, 1, previewOf(lines[0] ?? file), "File", 110 + proximity);
      }
    }
    if (scored.length > 0) return finish();
  }

  // Layer 5b: Bounded workspace-wide declaration search via git grep (or disk scan outside git).
  const grepExts = LANGUAGE_EXTENSIONS[language];
  const pattern = buildDeclarationGrepPattern(symbol, language, isCall);
  const grepHits = await source.grep(pattern, grepExts);
  const hitsByFile = new Map<string, { line: number; text: string }[]>();
  for (const hit of grepHits) {
    let list = hitsByFile.get(hit.path);
    if (!list) {
      list = [];
      hitsByFile.set(hit.path, list);
    }
    list.push({ line: hit.line, text: hit.text });
  }

  const originIsTest = isTestPath(originPath);
  const rankedFiles = [...hitsByFile.keys()]
    .sort((a, b) => proximityScore(originPath, b, originIsTest) - proximityScore(originPath, a, originIsTest))
    .slice(0, 25);

  for (const file of rankedFiles) {
    const fileLang = languageOf(file);
    const lines = await readCached(file);
    if (!lines) continue;
    const decls = findDeclarationsInLines(lines, symbol, fileLang, { isCall, preferTypes });
    const proximity = proximityScore(originPath, file, originIsTest);
    for (const decl of decls) {
      addTarget(file, decl.line, decl.preview, decl.kind, decl.score + proximity);
    }
  }

  return finish();
}

function proximityScore(originPath: string, candidatePath: string, originIsTest = isTestPath(originPath)): number {
  let score = 0;
  if (posix.dirname(originPath) === posix.dirname(candidatePath)) score += 30;
  else if (topModuleOf(originPath) && topModuleOf(originPath) === topModuleOf(candidatePath)) score += 15;
  if (!originIsTest && isTestPath(candidatePath)) score -= 25;
  return score;
}

function resolveRelativePath(index: FileIndex, fromPath: string, specifier: string): string | null {
  const dir = posix.dirname(fromPath);
  const joined = posix.normalize(posix.join(dir === "." ? "" : dir, specifier));
  if (index.set.has(joined)) return joined;
  if (index.set.has(specifier)) return specifier;
  const byName = index.byBaseName.get(posix.basename(specifier)) ?? [];
  return byName.find((file) => file.endsWith(`/${specifier}`)) ?? null;
}

function findEnclosingJvmType(lines: string[], originLine: number): string | null {
  const clean = stripComments(lines, "jvm");
  for (let index = Math.min(originLine - 1, clean.length - 1); index >= 0; index--) {
    const match = /\b(?:class|interface|enum|record)\s+([A-Z][A-Za-z0-9_]*)/.exec(clean[index]!);
    if (match) return match[1]!;
  }
  return null;
}

async function addJvmTypeImplementations(
  source: WorkspaceSource,
  readCached: (path: string) => Promise<string[] | null>,
  typeName: string,
  addTarget: (path: string, line: number, preview: string, kind: string, score: number) => void,
  baseScore: number,
) {
  const escaped = escapeRegex(typeName);
  const hits = await source.grep(`(implements|extends)[^{;]*[^A-Za-z0-9_]${escaped}([^A-Za-z0-9_]|$)`, [".java", ".kt"]);
  const seenFiles = new Set<string>();
  for (const hit of hits) {
    if (seenFiles.has(hit.path) || seenFiles.size >= 12) continue;
    const lines = await readCached(hit.path);
    if (!lines) continue;
    const lineText = stripComments(lines, "jvm")[hit.line - 1] ?? "";
    if (!/\b(?:class|enum|record|object)\s+[A-Z]/.test(lineText)) continue;
    seenFiles.add(hit.path);
    const penalty = isTestPath(hit.path) ? -20 : 0;
    addTarget(hit.path, hit.line, previewOf(lines[hit.line - 1] ?? hit.text), "Implementation", baseScore + penalty);
  }
}

async function addJvmImplementations(
  source: WorkspaceSource,
  readCached: (path: string) => Promise<string[] | null>,
  typeName: string,
  memberName: string,
  addTarget: (path: string, line: number, preview: string, kind: string, score: number) => void,
  baseScore: number,
) {
  const escaped = escapeRegex(typeName);
  const hits = await source.grep(`(implements|extends)[^{;]*[^A-Za-z0-9_]${escaped}([^A-Za-z0-9_]|$)`, [".java", ".kt"]);
  const implFiles = [...new Set(hits.map((hit) => hit.path))].slice(0, 12);
  for (const implFile of implFiles) {
    const lines = await readCached(implFile);
    if (!lines) continue;
    const decls = findDeclarationsInLines(lines, memberName, "jvm", { isCall: true });
    const penalty = isTestPath(implFile) ? -20 : 0;
    for (const decl of decls) {
      addTarget(implFile, decl.line, decl.preview, "Implementation", baseScore + penalty);
    }
  }
}

async function resolveImportLineClick(
  language: LanguageFamily,
  originPath: string,
  lineText: string,
  symbol: string,
  imports: ParsedImports,
  index: FileIndex,
  readCached: (path: string) => Promise<string[] | null>,
): Promise<{ path: string; line: number; preview: string; kind: string } | { external: string } | null> {
  if (language === "jvm") {
    const staticMatch = /^\s*import\s+static\s+([A-Za-z0-9_.]+)\.([A-Za-z0-9_*]+)\s*;?/.exec(lineText);
    if (staticMatch) {
      const [, classFqn, member] = staticMatch;
      const file = resolveJvmFqn(index, classFqn!);
      if (!file) return { external: `${classFqn}.${member}` };
      const lines = await readCached(file);
      const targetName = symbol === member && member !== "*" ? member : classFqn!.split(".").at(-1)!;
      const decls = lines ? findDeclarationsInLines(lines, targetName, "jvm") : [];
      return { path: file, line: decls[0]?.line ?? 1, preview: decls[0]?.preview ?? previewOf(lines?.[0] ?? file), kind: "Imported" };
    }
    const normalMatch = /^\s*import\s+([A-Za-z0-9_.]+)\s*;?/.exec(lineText);
    if (normalMatch) {
      const fqn = normalMatch[1]!;
      const file = resolveJvmFqn(index, fqn);
      if (!file) return { external: fqn };
      const lines = await readCached(file);
      const decls = lines ? findDeclarationsInLines(lines, fqn.split(".").at(-1)!, "jvm", { preferTypes: true }) : [];
      return { path: file, line: decls[0]?.line ?? 1, preview: decls[0]?.preview ?? previewOf(lines?.[0] ?? file), kind: "Imported" };
    }
    return null;
  }

  if (language === "js") {
    const imported = imports.jsNamed.get(symbol);
    const ns = imports.jsNamespace.get(symbol);
    const specifier = imported?.specifier ?? ns;
    if (!specifier) return null;
    const file = resolveJsSpecifier(index, originPath, specifier);
    if (!file) return { external: specifier };
    if (imported) {
      const hit = await findJsSymbolFollowingReExports(readCached, index, file, imported.exportedName, {});
      if (hit) return { path: hit.path, line: hit.decl.line, preview: hit.decl.preview, kind: `Imported · ${hit.decl.kind}` };
    }
    const lines = await readCached(file);
    return { path: file, line: 1, preview: previewOf(lines?.[0] ?? file), kind: "Imported file" };
  }

  if (language === "python") {
    const imported = imports.pyFrom.get(symbol);
    if (imported) {
      const file = resolvePythonModule(index, originPath, imported.module);
      if (!file) return { external: `${imported.module}.${imported.name}` };
      const lines = await readCached(file);
      const decls = lines ? findDeclarationsInLines(lines, imported.name, "python") : [];
      return { path: file, line: decls[0]?.line ?? 1, preview: decls[0]?.preview ?? previewOf(lines?.[0] ?? file), kind: "Imported" };
    }
    const mod = imports.pyModules.get(symbol);
    if (mod) {
      const file = resolvePythonModule(index, originPath, mod);
      if (!file) return { external: mod };
      const lines = await readCached(file);
      return { path: file, line: 1, preview: previewOf(lines?.[0] ?? file), kind: "Imported module" };
    }
  }

  if (language === "rust") {
    const rustImport = imports.rustUses.get(symbol);
    if (rustImport) {
      const resolved = resolveRustPath(index, originPath, rustImport);
      if (!resolved) return { external: rustImport };
      const lines = await readCached(resolved.file);
      const decls = lines ? findDeclarationsInLines(lines, resolved.symbol, "rust") : [];
      return { path: resolved.file, line: decls[0]?.line ?? 1, preview: decls[0]?.preview ?? previewOf(lines?.[0] ?? resolved.file), kind: "Imported" };
    }
  }

  return null;
}

async function resolveWithReceiver({
  receiver,
  receiverCall,
  symbol,
  isCall,
  originPath,
  originLine,
  originLines,
  language,
  imports,
  index,
  source,
  readCached,
  addTarget,
}: {
  receiver: string | null;
  receiverCall: string | null;
  symbol: string;
  isCall: boolean;
  originPath: string;
  originLine: number;
  originLines: string[];
  language: LanguageFamily;
  imports: ParsedImports;
  index: FileIndex;
  source: WorkspaceSource;
  readCached: (path: string) => Promise<string[] | null>;
  addTarget: (path: string, line: number, preview: string, kind: string, score: number) => void;
}): Promise<{ external?: string } | null> {
  if (language === "js" && receiver && imports.jsNamespace.has(receiver)) {
    const specifier = imports.jsNamespace.get(receiver)!;
    const file = resolveJsSpecifier(index, originPath, specifier);
    if (!file) return { external: `${specifier}.${symbol}` };
    const hit = await findJsSymbolFollowingReExports(readCached, index, file, symbol, { isCall });
    if (hit) addTarget(hit.path, hit.decl.line, hit.decl.preview, `Imported · ${hit.decl.kind}`, 185 + hit.decl.score);
    return null;
  }

  if (language === "python" && receiver && imports.pyModules.has(receiver)) {
    const mod = imports.pyModules.get(receiver)!;
    const file = resolvePythonModule(index, originPath, mod);
    if (!file) return { external: `${mod}.${symbol}` };
    const lines = await readCached(file);
    if (lines) {
      for (const decl of findDeclarationsInLines(lines, symbol, "python", { isCall })) {
        addTarget(file, decl.line, decl.preview, `Imported · ${decl.kind}`, 185 + decl.score);
      }
    }
    return null;
  }

  if (language === "go" && receiver && imports.goPackages.has(receiver)) {
    const pkgPath = imports.goPackages.get(receiver)!;
    const suffix = `/${pkgPath.split("/").slice(-2).join("/")}`;
    const tail = `/${pkgPath.split("/").at(-1)!}`;
    const pkgFiles = index.files.filter(
      (file) => file.endsWith(".go") && !file.endsWith("_test.go") && (posix.dirname(file).endsWith(suffix) || posix.dirname(file) === pkgPath || posix.dirname(file).endsWith(tail)),
    );
    if (pkgFiles.length === 0) return { external: `${pkgPath}.${symbol}` };
    for (const file of pkgFiles.slice(0, 20)) {
      const lines = await readCached(file);
      if (!lines) continue;
      for (const decl of findDeclarationsInLines(lines, symbol, "go", { isCall })) {
        addTarget(file, decl.line, decl.preview, `Package · ${decl.kind}`, 180 + decl.score);
      }
    }
    return null;
  }

  let receiverType = receiver ? inferReceiverType(originLines, originLine, receiver, language) : null;
  if (!receiverType && receiverCall && language === "jvm") {
    receiverType = findJvmMethodReturnGeneric(stripComments(originLines, "jvm"), receiverCall);
  }
  if (!receiverType && receiverCall && language === "js") {
    receiverType = findJsFunctionReturnType(stripComments(originLines, "js"), receiverCall);
  }

  if (receiverType) {
    const localTypeDecls = findDeclarationsInLines(originLines, receiverType, language, { preferTypes: true });
    if (localTypeDecls.length > 0) {
      const memberDecls = findDeclarationsInLines(originLines, symbol, language, { isCall });
      for (const decl of memberDecls) {
        addTarget(originPath, decl.line, decl.preview, `Same file · ${decl.kind}`, 175 + decl.score);
      }
      if (memberDecls.length > 0) return null;
    }

    const resolvedType = await resolveTypeToFile(receiverType, originPath, language, imports, index);
    if (resolvedType && "external" in resolvedType) {
      return { external: `${resolvedType.external}.${symbol}` };
    }
    if (resolvedType && "path" in resolvedType) {
      const foundInHierarchy = await searchTypeAndParents(resolvedType.path, receiverType, symbol, isCall, language, index, source, readCached, addTarget, 0);
      if (foundInHierarchy) return null;
    }
  }

  if (language === "jvm" && receiver && !receiverType) {
    const suffix = capitalize(receiver);
    const matchingImports = [...imports.jvmExplicit.entries()].filter(([name]) => name === suffix || name.endsWith(suffix));
    for (const [typeName, fqn] of matchingImports) {
      const file = resolveJvmFqn(index, fqn);
      if (!file) continue;
      const lines = await readCached(file);
      if (!lines) continue;
      const decls = findDeclarationsInLines(lines, symbol, "jvm", { isCall });
      for (const decl of decls) {
        addTarget(file, decl.line, decl.preview, `${typeName} · ${decl.kind}`, 165 + decl.score);
      }
    }
  }

  return null;
}

async function searchTypeAndParents(
  typeFile: string,
  typeName: string,
  member: string,
  isCall: boolean,
  language: LanguageFamily,
  index: FileIndex,
  source: WorkspaceSource,
  readCached: (path: string) => Promise<string[] | null>,
  addTarget: (path: string, line: number, preview: string, kind: string, score: number) => void,
  depth: number,
): Promise<boolean> {
  const lines = await readCached(typeFile);
  if (!lines) return false;
  const decls = findDeclarationsInLines(lines, member, language, { isCall });
  let foundAny = false;
  for (const decl of decls) {
    addTarget(typeFile, decl.line, decl.preview, `${typeName} · ${decl.kind}`, 185 - depth * 10 + decl.score);
    foundAny = true;
  }

  if (language === "jvm" && foundAny && isJvmInterfaceOrAbstract(lines, typeName)) {
    await addJvmImplementations(source, readCached, typeName, member, addTarget, 170);
  }

  if (!foundAny && depth < 2) {
    const superName = findSuperclassName(lines, language);
    if (superName) {
      const parentImports = parseImports(lines, language);
      const superResolved = await resolveTypeToFile(superName, typeFile, language, parentImports, index);
      if (superResolved && "path" in superResolved) {
        foundAny = await searchTypeAndParents(superResolved.path, superName, member, isCall, language, index, source, readCached, addTarget, depth + 1);
      }
    }
  }
  return foundAny;
}

async function resolveImportedSymbol({
  symbol,
  isCall,
  preferTypes,
  originPath,
  language,
  imports,
  index,
  source,
  readCached,
  addTarget,
}: {
  symbol: string;
  isCall: boolean;
  preferTypes: boolean;
  originPath: string;
  language: LanguageFamily;
  imports: ParsedImports;
  index: FileIndex;
  source: WorkspaceSource;
  readCached: (path: string) => Promise<string[] | null>;
  addTarget: (path: string, line: number, preview: string, kind: string, score: number) => void;
}): Promise<{ external?: string } | null> {
  if (language === "jvm" && imports.jvmStatic.has(symbol)) {
    const { fqn, member } = imports.jvmStatic.get(symbol)!;
    const file = resolveJvmFqn(index, fqn);
    if (!file) return { external: `${fqn}.${member}` };
    const lines = await readCached(file);
    if (lines) {
      const decls = findDeclarationsInLines(lines, member, "jvm", { isCall });
      if (decls.length > 0) {
        addTarget(file, decls[0]!.line, decls[0]!.preview, `Static import · ${decls[0]!.kind}`, 190 + decls[0]!.score);
        return null;
      }
    }
  }

  const direct = await resolveTypeToFile(symbol, originPath, language, imports, index);
  if (direct && "external" in direct) return { external: direct.external };
  if (direct && "path" in direct) {
    const targetName = direct.exportedName ?? symbol;
    if (language === "js") {
      const hit = await findJsSymbolFollowingReExports(readCached, index, direct.path, targetName, { isCall, preferTypes });
      if (hit) {
        addTarget(hit.path, hit.decl.line, hit.decl.preview, `Imported · ${hit.decl.kind}`, 190 + hit.decl.score);
        return null;
      }
    }
    const lines = await readCached(direct.path);
    if (lines) {
      const decls = findDeclarationsInLines(lines, targetName, language, { isCall, preferTypes });
      if (decls.length > 0) {
        const best = decls[0]!;
        addTarget(direct.path, best.line, best.preview, `Imported · ${best.kind}`, 190 + best.score);
        if (language === "jvm" && isJvmInterfaceOrAbstract(lines, targetName)) {
          await addJvmTypeImplementations(source, readCached, targetName, addTarget, 170);
        }
        return null;
      }
      addTarget(direct.path, 1, previewOf(lines[0] ?? direct.path), "Imported file", 160);
      return null;
    }
  }

  if (language === "go") {
    const dir = posix.dirname(originPath);
    const siblings = (index.byDir.get(dir) ?? []).filter((file) => file !== originPath && file.endsWith(".go") && !file.endsWith("_test.go"));
    for (const sibling of siblings.slice(0, 25)) {
      const lines = await readCached(sibling);
      if (!lines) continue;
      for (const decl of findDeclarationsInLines(lines, symbol, "go", { isCall, preferTypes })) {
        addTarget(sibling, decl.line, decl.preview, `Same package · ${decl.kind}`, 175 + decl.score);
      }
    }
  }

  return null;
}

async function gitGrepWorkingTree(root: string, pattern: string, extensions: string[]): Promise<{ path: string; line: number; text: string }[]> {
  const pathspecs = extensions.length > 0 ? ["--", ...extensions.map((ext) => `*${ext}`)] : [];
  const child = Bun.spawn(
    [
      resolvedGit(),
      ...GIT_WITHOUT_REPOSITORY_PROGRAMS,
      "--no-optional-locks",
      "-C",
      root,
      "-c",
      "core.quotepath=false",
      "grep",
      "-n",
      "-I",
      "-E",
      "--untracked",
      "--exclude-standard",
      "-e",
      pattern,
      ...pathspecs,
    ],
    {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      env: gitEnvironmentFor(root),
    },
  );
  const timeout = setTimeout(() => child.kill(), GREP_TIMEOUT_MS);
  let output = "";
  try {
    const reader = child.stdout.getReader();
    const decoder = new TextDecoder();
    let total = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      output += decoder.decode(value, { stream: true });
      if (total >= MAX_GREP_BYTES) {
        await reader.cancel();
        child.kill();
        break;
      }
    }
    output += decoder.decode();
    reader.releaseLock();
  } finally {
    clearTimeout(timeout);
  }
  const exitCode = await child.exited;
  if (exitCode !== 0 && exitCode !== 1 && output.length === 0) return [];
  const results: { path: string; line: number; text: string }[] = [];
  for (const rawLine of output.split(/\r?\n/)) {
    if (!rawLine) continue;
    const match = /^([^:]+):(\d+):(.*)$/.exec(rawLine);
    if (!match) continue;
    const path = match[1]!.replace(/^\.\//, "");
    if (!isScannedPath(path)) continue;
    results.push({ path, line: Number(match[2]), text: match[3]! });
    if (results.length >= MAX_GREP_LINES) break;
  }
  return results;
}

async function diskGrep(folder: string, files: string[], pattern: string, extensions: string[]): Promise<{ path: string; line: number; text: string }[]> {
  let regex: RegExp;
  try {
    regex = new RegExp(pattern.replaceAll("[[:space:]]", "\\s"));
  } catch {
    return [];
  }
  const filtered = extensions.length > 0 ? files.filter((file) => extensions.includes(extname(file).toLowerCase())) : files;
  const results: { path: string; line: number; text: string }[] = [];
  for (const file of filtered.slice(0, MAX_DISK_GREP_FILES)) {
    const full = join(folder, file);
    if (!existsSync(full)) continue;
    try {
      if (statSync(full).size > 512 * 1024) continue;
    } catch {
      continue;
    }
    const lines = await readWorkspaceLines(folder, file);
    if (!lines) continue;
    for (let index = 0; index < lines.length; index++) {
      if (regex.test(lines[index]!)) {
        results.push({ path: file, line: index + 1, text: lines[index]! });
        if (results.length >= MAX_GREP_LINES) return results;
      }
    }
  }
  return results;
}

/** Resolves a symbol clicked or hovered in a workspace file to definitions or implementations across the workspace. */
export async function resolveWorkspaceSymbol(workspacePath: string, query: SymbolQuery): Promise<ResolveSymbolResult> {
  if (!withinFolder(workspacePath, query.path)) throw new HostProblemError({ code: "not-a-workspace-file", path: query.path });
  const inRepo = await isRepository(workspacePath);
  let cachedList: string[] | null = null;
  const listFiles = async () => (cachedList ??= (await projectFiles(workspacePath)).files);
  const source: WorkspaceSource = {
    cacheKey: `workspace:${resolve(workspacePath)}`,
    cacheTtlMs: INDEX_CACHE_TTL_MS,
    readLines: (path) => readWorkspaceLines(workspacePath, path),
    listFiles,
    grep: async (pattern, extensions) => (inRepo ? gitGrepWorkingTree(workspacePath, pattern, extensions) : diskGrep(workspacePath, await listFiles(), pattern, extensions)),
  };
  return resolveWithSource(source, query);
}
