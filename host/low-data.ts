import type { ContentBlock, SessionUpdate, ToolCallContent } from "@agentclientprotocol/sdk/unstable";
import { canvasChangedSince, eventImagePath, rawOutputOnHost, shortenedMark, type LowDataSubscription } from "../shared/low-data.ts";
import type { CanvasItem, StoredEvent } from "../shared/model.ts";
import type { ServerMessage } from "../shared/protocol.ts";
import { withChunksCoalesced } from "../shared/timeline.ts";

/** More tool output than a phone shows before its "Show more" stays on the host until asked for. */
const KEPT_LINES = 20;
const KEPT_CHARACTERS = 2_000;
/** Unchanged lines kept around a tool's edit diff on mobile, so whole files don't cross the wire for small edits. */
const DIFF_CONTEXT_LINES = 3;

type ImageBlock = Extract<ContentBlock, { type: "image" }>;
type TextBlock = Extract<ContentBlock, { type: "text" }>;
type DiffItem = Extract<ToolCallContent, { type: "diff" }>;
type ImageReplacement = (image: ImageBlock, index: number) => ContentBlock;

/** The update with each image it carries replaced, numbered in the order the image route counts them. */
function replacingImages(update: SessionUpdate, replace: ImageReplacement): SessionUpdate {
  switch (update.sessionUpdate) {
    case "user_message_chunk":
    case "agent_message_chunk":
    case "agent_thought_chunk":
      return update.content.type === "image" ? { ...update, content: replace(update.content, 0) } : update;
    case "tool_call":
    case "tool_call_update": {
      if (!update.content) return update;
      let index = 0;
      const content = update.content.map((item): ToolCallContent =>
        item.type === "content" && item.content.type === "image" ? { ...item, content: replace(item.content, index++) } : item,
      );
      return { ...update, content };
    }
    default:
      return update;
  }
}

/** The images a stored event carries, in the order their links number them. */
export function imagesOf({ event }: StoredEvent): ImageBlock[] {
  if (event.type !== "acp") return [];
  const images: ImageBlock[] = [];
  replacingImages(event.update, (image) => {
    images.push(image);
    return image;
  });
  return images;
}

function linkingImages(conversationId: string, seq: number, update: SessionUpdate) {
  return replacingImages(update, ({ mimeType }, index) => ({ type: "image", mimeType, data: "", uri: eventImagePath(conversationId, seq, index) }));
}

function shortened(text: TextBlock, seq: number): TextBlock {
  const lines = text.text.split("\n");
  if (lines.length <= KEPT_LINES && text.text.length <= KEPT_CHARACTERS) return text;
  const kept = lines.slice(0, KEPT_LINES).join("\n").slice(0, KEPT_CHARACTERS);
  const closingFence = text.text.startsWith("```") ? "\n```" : "";
  return { ...text, text: kept + closingFence, _meta: { ...text._meta, ...shortenedMark({ seq }) } };
}

function trimmedDiff(diff: DiffItem): DiffItem {
  const { oldText, newText } = diff;
  if (!oldText) return diff;
  const before = oldText.split("\n");
  const after = newText.split("\n");
  let prefix = 0;
  while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix]) prefix++;
  if (prefix === before.length && prefix === after.length) {
    if (before.length <= DIFF_CONTEXT_LINES) return diff;
    const kept = before.slice(0, DIFF_CONTEXT_LINES).join("\n");
    return { ...diff, oldText: kept, newText: kept };
  }
  let suffix = 0;
  while (suffix < before.length - prefix && suffix < after.length - prefix && before[before.length - 1 - suffix] === after[after.length - 1 - suffix]) suffix++;
  const start = Math.max(0, prefix - DIFF_CONTEXT_LINES);
  const beforeEnd = Math.min(before.length, before.length - suffix + DIFF_CONTEXT_LINES);
  const afterEnd = Math.min(after.length, after.length - suffix + DIFF_CONTEXT_LINES);
  if (start === 0 && beforeEnd === before.length && afterEnd === after.length) return diff;
  return { ...diff, oldText: before.slice(start, beforeEnd).join("\n"), newText: after.slice(start, afterEnd).join("\n") };
}

const shorteningContent = (content: ToolCallContent[], seq: number) =>
  content.map((item): ToolCallContent => {
    if (item.type === "content" && item.content.type === "text") return { ...item, content: shortened(item.content, seq) };
    if (item.type === "diff") return trimmedDiff(item);
    return item;
  });

/** Claude Code's own record of the tool's response repeats its whole output; the timeline reads only whether it went to the background. */
function withoutToolResponse(meta: { [key: string]: unknown } | null | undefined) {
  const claudeCode = meta?.claudeCode as { toolResponse?: { isAsync?: unknown } | null } | undefined;
  if (!claudeCode?.toolResponse) return meta;
  const { toolResponse, ...rest } = claudeCode;
  return { ...meta, claudeCode: { ...rest, ...(toolResponse.isAsync === true && { toolResponse: { isAsync: true } }) } };
}

const exitCodeIn = (rawOutput: unknown) => (rawOutput as { metadata?: { exit?: unknown } } | null | undefined)?.metadata?.exit;

/** The raw output repeats the content; a phone reads only the exit code opencode puts there. */
function exitCodeOnly(rawOutput: unknown) {
  const exit = exitCodeIn(rawOutput);
  return exit === undefined ? {} : { rawOutput: { metadata: { exit } } };
}

function lowDataUpdate(conversationId: string, seq: number, update: SessionUpdate): SessionUpdate {
  const linked = linkingImages(conversationId, seq, update);
  if (linked.sessionUpdate !== "tool_call" && linked.sessionUpdate !== "tool_call_update") return linked;
  const { rawOutput, _meta, content, ...rest } = linked;
  return {
    ...rest,
    ...(content && { content: shorteningContent(content, seq) }),
    ...exitCodeOnly(rawOutput),
    ...(_meta !== undefined && { _meta: withoutToolResponse(_meta) }),
  };
}

/**
 * A stored event as a phone on mobile data gets it: images as links to the host, long tool output shortened, edit
 * diffs trimmed to their changed lines with context, and copies of the output that only the browser's raw view shows left out.
 */
export function lowDataEvent(conversationId: string, stored: StoredEvent): StoredEvent {
  if (stored.event.type !== "acp") return stored;
  return { ...stored, event: { ...stored.event, update: lowDataUpdate(conversationId, stored.seq, stored.event.update) } };
}

/**
 * A batch of stored events in their low-data form, omitting identical `rawInput` repeated across status updates of the
 * same tool call within the batch (which `buildTimeline` keeps from the earlier update).
 */
export function lowDataEvents(conversationId: string, events: StoredEvent[]): StoredEvent[] {
  const seenInput = new Map<string, string>();
  return events.map((stored) => {
    const low = lowDataEvent(conversationId, stored);
    if (low.event.type !== "acp") return low;
    const { update } = low.event;
    if ((update.sessionUpdate !== "tool_call" && update.sessionUpdate !== "tool_call_update") || update.rawInput === undefined) return low;
    const serialized = JSON.stringify(update.rawInput);
    if (seenInput.get(update.toolCallId) === serialized) {
      const { rawInput: _, ...rest } = update;
      return { ...low, event: { ...low.event, update: rest } };
    }
    seenInput.set(update.toolCallId, serialized);
    return low;
  });
}

function pageUpdate(update: SessionUpdate): SessionUpdate {
  if (update.sessionUpdate !== "tool_call" && update.sessionUpdate !== "tool_call_update") return update;
  const { rawOutput, _meta, ...rest } = update;
  return {
    ...rest,
    ...(rawOutput !== undefined && { rawOutput: rawOutput === null ? null : rawOutputOnHost(exitCodeIn(rawOutput)) }),
    ...(_meta !== undefined && { _meta: withoutToolResponse(_meta) }),
  };
}

/**
 * A stored event as a page gets it: Claude Code repeats each tool's output in its raw output and in its own record of
 * the response, so those are left out, the raw output sent when the page shows it.
 */
export function pageEvent(stored: StoredEvent): StoredEvent {
  if (stored.event.type !== "acp") return stored;
  return { ...stored, event: { ...stored.event, update: pageUpdate(stored.event.update) } };
}

/**
 * How much of a conversation's history, as stored, a page gets at a time: the page shows at most a few hundred entries,
 * and a long conversation holds hundreds of megabytes.
 */
const PAGE_HISTORY_SIZE = 4_000_000;

/** What `pageHistoryBefore` reads from the store. */
export interface HistoryPages {
  newestTurnsWithin(conversationId: string, beforeSeq: number, size: number): number;
  turnStartOf(conversationId: string, seq: number): number;
  listEventsBetween(conversationId: string, fromSeq: number, beforeSeq: number): StoredEvent[];
  hasEventsBefore(conversationId: string, seq: number): boolean;
}

/** The turns before `beforeSeq` that make up the next part of a page's history, or more to reach back to an event the page wants. */
export function pageHistoryBefore(source: HistoryPages, conversationId: string, beforeSeq: number, reaching?: number) {
  const newest = source.newestTurnsWithin(conversationId, beforeSeq, PAGE_HISTORY_SIZE);
  const fromSeq = reaching === undefined ? newest : Math.min(newest, source.turnStartOf(conversationId, reaching));
  const events = withChunksCoalesced(source.listEventsBetween(conversationId, fromSeq, beforeSeq)).map(pageEvent);
  return { conversationId, events, hasEarlier: source.hasEventsBefore(conversationId, fromSeq) };
}

/**
 * The part before `beforeSeq` for a person other than the owner, who may ask before any event: it ends where the turn
 * that holds that event starts, so no message is split between parts and a secret written across its chunks is masked
 * whole. Every part the host gives starts where a turn does, so paging back leaves nothing out.
 */
export const readersPageBefore = (source: HistoryPages, conversationId: string, beforeSeq: number) =>
  pageHistoryBefore(source, conversationId, source.turnStartOf(conversationId, beforeSeq));

/** What `lowDataHistoryMessage` reads from the store, kept narrow so unit tests can pass a real store cleanly. */
export interface LowDataEventSource {
  latestTurns(conversationId: string, turns: number): { fromSeq: number; hasEarlier: boolean };
  eventsMissedAfter(conversationId: string, seq: number): StoredEvent[] | null;
  turnStartOf(conversationId: string, seq: number): number;
  listEventsFrom(conversationId: string, fromSeq: number): StoredEvent[];
  listEventsBetween(conversationId: string, fromSeq: number, beforeSeq: number): StoredEvent[];
}

/**
 * A phone that held events within the latest turns gets only what came after them (coalesced with the rest of its
 * current turn as context), unless a rewind took the last held event away or more than `latestTurns` full turns passed
 * since; otherwise it gets the latest turns afresh, and asks for earlier ones as needed.
 */
export function lowDataHistoryMessage(
  source: LowDataEventSource,
  conversationId: string,
  canvas: CanvasItem[],
  { latestTurns, afterSeq, canvasChangedAfter }: LowDataSubscription,
): Extract<ServerMessage, { type: "conversation.history" }> {
  const { fromSeq, hasEarlier } = source.latestTurns(conversationId, latestTurns);
  const missed = afterSeq !== undefined && afterSeq + 1 >= fromSeq ? source.eventsMissedAfter(conversationId, afterSeq) : null;
  if (missed) {
    const changedCanvas = canvasChangedAfter === undefined ? canvas : canvasChangedSince(canvas, canvasChangedAfter);
    const prior = missed.length === 0 ? [] : source.listEventsBetween(conversationId, source.turnStartOf(conversationId, afterSeq!), afterSeq! + 1);
    return {
      type: "conversation.history",
      conversationId,
      canvas: changedCanvas,
      events: lowDataEvents(conversationId, withChunksCoalesced(missed, prior)),
      continuesAfter: afterSeq,
    };
  }
  return {
    type: "conversation.history",
    conversationId,
    canvas,
    events: lowDataEvents(conversationId, withChunksCoalesced(source.listEventsFrom(conversationId, fromSeq))),
    hasEarlier,
  };
}

/** A tool call's whole output from one stored event, its images still links. */
export function wholeToolOutput(conversationId: string, stored: StoredEvent): ToolCallContent[] {
  if (stored.event.type !== "acp") return [];
  const update = linkingImages(conversationId, stored.seq, stored.event.update);
  return update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update" ? (update.content ?? []) : [];
}
