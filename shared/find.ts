import { isRawOutputOnHost } from "./low-data.ts";
import { contentText, type TimelineBlock, type ToolBlock } from "./timeline.ts";

export const MIN_SEARCH_LENGTH = 2;

const escapedForRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Finding ignores case unless the find bar's Match case is on; a review's find bar can also match whole words or a regular expression,
 * and the chat's find bar also finds the query as a tool card's raw input shows it, written as JSON.
 */
export interface MatchOptions {
  caseSensitive: boolean;
  wholeWord?: boolean;
  regex?: boolean;
  alsoAsInJson?: boolean;
}

export const ignoringCase: MatchOptions = { caseSensitive: false };

/** A word is made of letters, digits and _, as in code. */
const asWholeWord = (source: string) => `(?<!\\w)(?:${source})(?!\\w)`;

/** As JSON.stringify writes the query within a string: `"` as `\"`, `\` as `\\`, a line break as `\n`. */
const asInJson = (query: string) => JSON.stringify(query).slice(1, -1);

/** The written-as-JSON form comes first, so that a match starting at its backslash takes in the whole of it. */
function literalSource(query: string, alsoAsInJson: boolean) {
  const inJson = asInJson(query);
  return alsoAsInJson && inJson !== query ? `${escapedForRegExp(inJson)}|${escapedForRegExp(query)}` : escapedForRegExp(query);
}

/** Null for a regular expression that does not compile, which finds nothing. */
function patternFor(query: string, { caseSensitive, wholeWord = false, regex = false, alsoAsInJson = false }: MatchOptions) {
  const source = regex ? query : literalSource(query, alsoAsInJson);
  try {
    return new RegExp(wholeWord ? asWholeWord(source) : source, caseSensitive ? "g" : "gi");
  } catch {
    return null;
  }
}

export const isValidQuery = (query: string, options: MatchOptions) => patternFor(query, options) !== null;

/** Where the query occurs in the text: [start, end) offsets of each occurrence, in order. An empty match, as of ^, is none. */
export function matchOffsets(text: string, query: string, options = ignoringCase): [number, number][] {
  const pattern = query === "" ? null : patternFor(query, options);
  if (!pattern) return [];
  return [...text.matchAll(pattern)].filter((match) => match[0] !== "").map((match) => [match.index, match.index + match[0].length]);
}

/** How often the query occurs in the text; a one-letter query can occur millions of times, so none is kept. */
export function matchCount(text: string, query: string, options = ignoringCase) {
  const pattern = query === "" ? null : patternFor(query, options);
  if (!pattern) return 0;
  let count = 0;
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    if (match[0] === "") pattern.lastIndex++;
    else count++;
  }
  return count;
}

/** The keys and values in a tool call's input or output, without the JSON punctuation around them. */
function wordsIn(raw: unknown): string[] {
  if (typeof raw === "string") return [raw];
  if (typeof raw === "number" || typeof raw === "boolean") return [String(raw)];
  if (Array.isArray(raw)) return raw.flatMap(wordsIn);
  return typeof raw === "object" && raw !== null ? Object.entries(raw).flatMap(([key, value]) => [key, ...wordsIn(value)]) : [];
}

function toolTexts(block: ToolBlock): string[] {
  return [
    block.title,
    ...block.locations.map(({ path }) => path),
    ...block.content.flatMap((content) => {
      if (content.type === "content") return [contentText(content.content)];
      if (content.type === "diff") return [content.path, content.oldText ?? "", content.newText];
      return [];
    }),
    ...wordsIn(block.rawInput),
    ...(isRawOutputOnHost(block.rawOutput) ? [] : wordsIn(block.rawOutput)),
    ...(block.terminalOutput ? [block.terminalOutput] : []),
    ...(block.subagent?.blocks.flatMap(textsOf) ?? []),
  ];
}

/** The text an entry shows, also what it shows only once unfolded, as stored rather than as rendered. */
export function textsOf(block: TimelineBlock): string[] {
  switch (block.kind) {
    case "user":
    case "agent":
    case "thought":
    case "notice":
    case "info":
      return [block.text];
    case "agent-notice":
      return [block.title, ...(block.description ? [block.description] : [])];
    case "error":
      return [block.message];
    case "plan":
      return block.entries.map(({ content }) => content);
    case "command":
      return [block.command.command, ...block.command.chunks.map(({ text }) => text)];
    case "permission":
      return [block.toolCall.title ?? "", ...block.options.map(({ name }) => name)];
    case "tool":
      return toolTexts(block);
  }
}

/** How often an entry not in the page holds the query; once in the page, its rendered text counts instead. */
export const occurrencesIn = (block: TimelineBlock, query: string, options = ignoringCase) => matchCount(textsOf(block).join("\n"), query, options);
