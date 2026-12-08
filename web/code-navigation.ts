import type { CodeSymbolTarget, ResolveSymbolResult } from "../shared/changes.ts";
import type { DiffRow, EditDiff } from "../shared/review.ts";
import type { CodeSpan } from "./highlight.ts";
import { t } from "./i18n/index.ts";

export type NavigateWords = typeof t.canvas.changes.navigate;

export interface HoverTipSummary {
  jumpable: boolean;
  badge: string;
  location: string;
  preview: string;
}

export interface CodeRun {
  text: string;
  type: string | null;
  /** 0-based UTF-16 offset into the line text where the navigable token begins. */
  column: number;
  navigable: boolean;
}

export interface SymbolJumpRequest {
  path: string;
  line: number;
  column: number;
  lineText: string;
  anchorRect: DOMRect;
}

export interface SymbolHoverTarget {
  element: HTMLElement;
  path: string;
  line: number;
  column: number;
  lineText: string;
}

export interface CodeNavigationHandlers {
  path: string;
  onJumpSymbol: (request: SymbolJumpRequest) => void;
  onHoverSymbol: (target: SymbolHoverTarget | null, modifierHeld: boolean) => void;
}

export interface ChangesOrigin {
  kind: "changes";
  selectedPath: string | null;
  label: string;
}

export interface CodePlace {
  kind: "code";
  path: string;
  line: number;
  endLine?: number;
  symbol?: string;
}

export type NavEntry = ChangesOrigin | CodePlace;

export interface NavHistory {
  entries: NavEntry[];
  /** Active position in `entries`, or -1 when not inside a navigation chain. */
  index: number;
}

export const EMPTY_HISTORY: NavHistory = { entries: [], index: -1 };

const MAX_HISTORY_ENTRIES = 40;

const NON_NAVIGABLE_TOKEN_TYPES = new Set([
  "comment",
  "prolog",
  "doctype",
  "cdata",
  "keyword",
  "atrule",
  "important",
  "rule",
  "number",
  "boolean",
  "punctuation",
  "operator",
  "regex",
  "url",
  "char",
]);

const SYMBOL_TOKEN_TYPES = new Set(["annotation", "decorator", "class-name", "function", "method", "constant", "property", "variable", "namespace", "generics", "builtin", "symbol"]);

const STRING_TOKEN_TYPES = new Set(["string", "attr-value", "template-string"]);

/** Only universal control-flow/declaration keywords for untyped fallback spans; Prism already tags language keywords as `keyword`. */
const UI_KEYWORDS = new Set([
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
  "throws",
  "try",
  "catch",
  "finally",
  "new",
  "void",
  "null",
  "undefined",
  "true",
  "false",
  "this",
  "super",
  "self",
  "class",
  "interface",
  "enum",
  "import",
  "export",
  "package",
  "const",
  "let",
  "var",
  "function",
  "public",
  "private",
  "protected",
  "static",
  "final",
  "abstract",
]);

const IDENTIFIER_SPLIT = /([A-Za-z_$][A-Za-z0-9_$]*)/g;

const looksLikeImportLine = (line: string) =>
  /^\s*(?:import|export)\b/.test(line) || /^\s*#\s*include\b/.test(line) || /\b(?:import|require)\s*\(/.test(line);

/** Cmd on macOS or Ctrl on Windows/Linux (never both, and without Alt or Shift). */
export const isJumpModifier = (event: { metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean }) =>
  event.metaKey !== event.ctrlKey && !event.altKey && !event.shiftKey;

/**
 * Splits a line's Prism spans into renderable runs where identifiers (and quoted import specifiers) carry their exact
 * 0-based line column and `navigable: true`, while preserving exact text concatenation.
 */
export function symbolRuns(text: string, spans: CodeSpan[] | undefined): CodeRun[] {
  const source: CodeSpan[] = spans ?? [{ text, type: null }];
  const onImportLine = looksLikeImportLine(text);
  const runs: CodeRun[] = [];
  let column = 0;

  for (const { text: piece, type } of source) {
    if (!piece) continue;
    const classes = type ? type.split(" ") : [];
    const carriesSymbol = classes.some((name) => SYMBOL_TOKEN_TYPES.has(name));
    if (!carriesSymbol && classes.some((name) => NON_NAVIGABLE_TOKEN_TYPES.has(name))) {
      runs.push({ text: piece, type, column, navigable: false });
      column += piece.length;
      continue;
    }
    if (classes.some((name) => STRING_TOKEN_TYPES.has(name))) {
      const navigableImport = onImportLine && piece.length >= 3 && ((piece.startsWith('"') && piece.endsWith('"')) || (piece.startsWith("'") && piece.endsWith("'")));
      runs.push({ text: piece, type, column: navigableImport ? column + 1 : column, navigable: navigableImport });
      column += piece.length;
      continue;
    }
    let lastIndex = 0;
    IDENTIFIER_SPLIT.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = IDENTIFIER_SPLIT.exec(piece)) !== null) {
      if (match.index > lastIndex) {
        const prefix = piece.slice(lastIndex, match.index);
        runs.push({ text: prefix, type, column: column + lastIndex, navigable: false });
      }
      const word = match[0];
      runs.push({ text: word, type, column: column + match.index, navigable: !UI_KEYWORDS.has(word) });
      lastIndex = match.index + word.length;
    }
    if (lastIndex < piece.length) {
      runs.push({ text: piece.slice(lastIndex), type, column: column + lastIndex, navigable: false });
    }
    column += piece.length;
  }

  return runs;
}

export const activeCodeOf = (history: NavHistory): CodePlace | null => {
  const current = history.index >= 0 ? history.entries[history.index] : undefined;
  return current?.kind === "code" ? current : null;
};

export const originOf = (history: NavHistory): ChangesOrigin | null => {
  const first = history.entries[0];
  return first?.kind === "changes" ? first : null;
};

export const canGoBack = (history: NavHistory) => history.index > 0;

export const canGoForward = (history: NavHistory) => history.index >= 0 && history.index < history.entries.length - 1;

export function pushCodeJump(history: NavHistory, origin: ChangesOrigin, target: CodePlace): NavHistory {
  const current = activeCodeOf(history);
  if (!current) {
    return { entries: [origin, target], index: 1 };
  }
  if (current.path === target.path && current.line === target.line && current.endLine === target.endLine) {
    return history;
  }
  let next = [...history.entries.slice(0, history.index + 1), target];
  if (next.length > MAX_HISTORY_ENTRIES) {
    next = [next[0]!, ...next.slice(-(MAX_HISTORY_ENTRIES - 1))];
  }
  return { entries: next, index: next.length - 1 };
}

export function stepHistory(history: NavHistory, delta: -1 | 1): NavHistory {
  const nextIndex = history.index + delta;
  if (nextIndex < 0 || nextIndex >= history.entries.length) return history;
  return { ...history, index: nextIndex };
}

export function jumpHistoryTo(history: NavHistory, targetIndex: number): NavHistory {
  if (targetIndex < 0 || targetIndex >= history.entries.length) return history;
  return { ...history, index: targetIndex };
}

export function shortCodeLabel(place: Pick<CodePlace, "path" | "line" | "endLine">) {
  const base = place.path.split("/").at(-1) ?? place.path;
  return place.endLine && place.endLine > place.line ? `${base}:${place.line}-${place.endLine}` : `${base}:${place.line}`;
}

export function localizeSymbolKind(kind: string, words: NavigateWords = t.canvas.changes.navigate): string {
  const labels: Record<string, string> = words.kinds;
  return kind
    .split(" · ")
    .map((part) => labels[part] ?? part)
    .join(" · ");
}

/** Summarizes a symbol resolution result for the Cmd/Ctrl-hover tooltip, or returns null when nothing useful can be shown. */
export function summarizeHoverResult(result: ResolveSymbolResult, words: NavigateWords = t.canvas.changes.navigate): HoverTipSummary | null {
  if (result.targets.length === 1) {
    const only = result.targets[0]!;
    return {
      jumpable: true,
      badge: localizeSymbolKind(only.kind, words),
      location: shortCodeLabel(only),
      preview: only.preview,
    };
  }
  if (result.targets.length > 1) {
    const first = result.targets[0]!;
    const implCount = result.targets.filter((target) => target.kind === "Implementation").length;
    let badge: string;
    if (implCount > 0 && /interface|abstract/i.test(first.kind)) {
      badge = /method/i.test(first.kind) ? words.interfaceMethodWithImpls(implCount) : words.interfaceWithImpls(implCount);
    } else if (implCount === result.targets.length) {
      badge = words.implementationsCount(implCount);
    } else {
      badge = words.definitionsCount(result.targets.length);
    }
    return {
      jumpable: true,
      badge,
      location: shortCodeLabel(first),
      preview: first.preview,
    };
  }
  if (result.external) {
    return {
      jumpable: false,
      badge: words.externalBadge,
      location: result.external,
      preview: words.notInWorkspace,
    };
  }
  if (result.alreadyAtDeclaration) {
    return {
      jumpable: false,
      badge: words.declarationBadge,
      location: result.symbol,
      preview: "",
    };
  }
  return null;
}

/** Overlays a file's located diff hunks onto its full disk lines so added and removed lines stay visible inside the full-file viewer. */
export function fileRowsWithDiff(lines: string[], diff: EditDiff | undefined): DiffRow[] {
  if (!diff || !diff.located || diff.hunks.length === 0) {
    return lines.map((text, index) => ({ kind: "context", oldLine: index + 1, newLine: index + 1, text }));
  }
  const addedLines = new Set<number>();
  const removedBefore = new Map<number, DiffRow[]>();
  const removedAfter = new Map<number, DiffRow[]>();
  const oldLineForNew = new Map<number, number | null>();

  for (const hunk of diff.hunks) {
    let pendingRemoved: DiffRow[] = [];
    let lastNewLine: number | null = null;
    for (const row of hunk.rows) {
      if (row.kind === "removed") {
        pendingRemoved.push(row);
        continue;
      }
      if (row.newLine !== null) {
        if (pendingRemoved.length > 0) {
          const list = removedBefore.get(row.newLine) ?? [];
          list.push(...pendingRemoved);
          removedBefore.set(row.newLine, list);
          pendingRemoved = [];
        }
        if (row.kind === "added") addedLines.add(row.newLine);
        oldLineForNew.set(row.newLine, row.oldLine);
        lastNewLine = row.newLine;
      }
    }
    if (pendingRemoved.length > 0) {
      const anchor = lastNewLine ?? Math.max(0, hunk.newStart - 1);
      const list = removedAfter.get(anchor) ?? [];
      list.push(...pendingRemoved);
      removedAfter.set(anchor, list);
    }
  }

  const rows: DiffRow[] = [];
  const leadingRemoved = removedAfter.get(0);
  if (leadingRemoved) rows.push(...leadingRemoved);

  for (let index = 0; index < lines.length; index++) {
    const lineNum = index + 1;
    const before = removedBefore.get(lineNum);
    if (before) rows.push(...before);
    const added = addedLines.has(lineNum);
    rows.push({
      kind: added ? "added" : "context",
      oldLine: added ? null : (oldLineForNew.get(lineNum) ?? lineNum),
      newLine: lineNum,
      text: lines[index]!,
    });
    const after = removedAfter.get(lineNum);
    if (after) rows.push(...after);
  }
  return rows;
}

export type JumpPopoverState =
  | { kind: "choices"; symbol: string; targets: CodeSymbolTarget[]; sourcePath: string; sourceLine: number; x: number; y: number }
  | { kind: "empty"; symbol: string; external?: string; alreadyAtDeclaration?: boolean; sourcePath: string; sourceLine: number; x: number; y: number };
