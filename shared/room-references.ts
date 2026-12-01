import { isRoomSystemEvent, type RoomMessage, type RoomMessageThreadContext, type RoomThread, type RoomTimeline, type ThreadContextOf } from "./rooms.ts";

export type RoomReferenceKind = "message" | "thread";

/** A clickable reference to a room message (`#118`) or thread (`thread #118`) found in message text. */
export interface RoomReference {
  kind: RoomReferenceKind;
  seq: number;
  /** The exact token written in the message, such as "#118" or "thread #118". */
  text: string;
}

export interface TextAroundReferences {
  text: string;
  reference?: RoomReference;
}

export interface ResolvedRoomReference {
  kind: RoomReferenceKind;
  seq: number;
  message: RoomMessage;
  /** The thread to open when linking a thread directly or jumping to a follow-up hidden from the main room. */
  thread?: RoomThread;
}

const isWordChar = (character: string | undefined) => character !== undefined && /[\p{L}\p{N}\p{M}_]/u.test(character);

const isBlockedBefore = (character: string | undefined) => character !== undefined && (isWordChar(character) || character === "#" || character === "/");

const REF_PATTERN = /(thread[ \t]?#([1-9]\d*))|(#([1-9]\d*))/giu;

/**
 * Splits `text` into plain stretches and validated room references (`#118`, `thread #118`).
 * Leaves unknown numbers as plain text, and falls back from `thread #118` to `#118` when `#118` exists without a thread.
 */
export function textAroundReferences(
  text: string,
  hasMessage: (seq: number) => boolean,
  hasThread: (seq: number) => boolean = hasMessage,
): TextAroundReferences[] {
  const pieces: TextAroundReferences[] = [];
  let cutAt = 0;

  const pushPlain = (plain: string) => {
    if (!plain) return;
    const last = pieces.at(-1);
    if (last && !last.reference) last.text += plain;
    else pieces.push({ text: plain });
  };

  for (const match of text.matchAll(REF_PATTERN)) {
    const start = match.index;
    const full = match[0];
    const end = start + full.length;
    if (isBlockedBefore(text[start - 1]) || isWordChar(text[end])) continue;

    if (match[1] !== undefined && match[2] !== undefined) {
      const seq = Number(match[2]);
      if (!Number.isSafeInteger(seq)) continue;
      if (hasThread(seq)) {
        pushPlain(text.slice(cutAt, start));
        pieces.push({ text: full, reference: { kind: "thread", seq, text: full } });
        cutAt = end;
      } else if (hasMessage(seq)) {
        const hashOffset = full.indexOf("#");
        const hashToken = full.slice(hashOffset);
        pushPlain(text.slice(cutAt, start + hashOffset));
        pieces.push({ text: hashToken, reference: { kind: "message", seq, text: hashToken } });
        cutAt = end;
      }
      continue;
    }

    if (match[3] !== undefined && match[4] !== undefined) {
      const seq = Number(match[4]);
      if (!Number.isSafeInteger(seq) || !hasMessage(seq)) continue;
      pushPlain(text.slice(cutAt, start));
      pieces.push({ text: full, reference: { kind: "message", seq, text: full } });
      cutAt = end;
    }
  }

  pushPlain(text.slice(cutAt));
  return pieces.length > 0 ? pieces : [{ text }];
}

/**
 * The canonical message number for linking `thread`: its root message's number when it is the first (or only) thread on
 * that message, or its own first message's number when multiple threads share the same root message.
 */
export function canonicalThreadSeq(thread: RoomThread, messages: readonly RoomMessage[], threads: readonly RoomThread[]): number | null {
  const root = messages.find(({ id }) => id === thread.messageId);
  if (!root) return null;
  const siblings = threads.filter(({ messageId }) => messageId === thread.messageId);
  if (siblings.length <= 1 || siblings[0]?.id === thread.id) return root.seq;
  const firstInThread = messages.find(({ threadId }) => threadId === thread.id);
  return firstInThread?.seq ?? root.seq;
}

/** Fast lookup index for resolving room references and computing thread framing context. */
export interface RoomReferenceIndex {
  messagesById: Map<string, RoomMessage>;
  messagesBySeq: Map<number, RoomMessage>;
  threadsById: Map<string, RoomThread>;
  threadsByRoot: Map<string, RoomThread[]>;
  canonicalSeqByThreadId: Map<string, number>;
}

export function buildRoomReferenceIndex({ messages, threads }: RoomTimeline): RoomReferenceIndex {
  const messagesById = new Map<string, RoomMessage>();
  const messagesBySeq = new Map<number, RoomMessage>();
  const firstMessageByThread = new Map<string, RoomMessage>();
  for (const message of messages) {
    messagesById.set(message.id, message);
    if (!isRoomSystemEvent(message)) messagesBySeq.set(message.seq, message);
    if (message.threadId !== null && !firstMessageByThread.has(message.threadId)) {
      firstMessageByThread.set(message.threadId, message);
    }
  }
  const threadsById = new Map<string, RoomThread>();
  const threadsByRoot = new Map<string, RoomThread[]>();
  for (const thread of threads) {
    threadsById.set(thread.id, thread);
    const list = threadsByRoot.get(thread.messageId) ?? [];
    list.push(thread);
    threadsByRoot.set(thread.messageId, list);
  }
  const canonicalSeqByThreadId = new Map<string, number>();
  for (const thread of threads) {
    const root = messagesById.get(thread.messageId);
    if (!root) continue;
    const siblings = threadsByRoot.get(thread.messageId) ?? [];
    const seq = siblings.length <= 1 || siblings[0]?.id === thread.id ? root.seq : (firstMessageByThread.get(thread.id)?.seq ?? root.seq);
    canonicalSeqByThreadId.set(thread.id, seq);
  }
  return { messagesById, messagesBySeq, threadsById, threadsByRoot, canonicalSeqByThreadId };
}

/** The thread that `thread #seq` opens, if any: the message's own thread, or the first thread rooted on it. */
export function threadForSeq(seq: number, index: RoomReferenceIndex): RoomThread | undefined {
  const message = index.messagesBySeq.get(seq);
  if (!message) return undefined;
  if (message.threadId !== null) return index.threadsById.get(message.threadId);
  return index.threadsByRoot.get(message.id)?.[0];
}

/** Resolves a parsed reference against the room's indexed messages and threads. */
export function resolveRoomReference(ref: Pick<RoomReference, "kind" | "seq">, index: RoomReferenceIndex): ResolvedRoomReference | null {
  const message = index.messagesBySeq.get(ref.seq);
  if (!message) return null;
  if (ref.kind === "thread") {
    const thread = threadForSeq(ref.seq, index);
    if (thread) return { kind: "thread", seq: ref.seq, message, thread };
    return { kind: "message", seq: ref.seq, message };
  }
  const thread = message.threadId !== null ? index.threadsById.get(message.threadId) : undefined;
  return { kind: "message", seq: ref.seq, message, ...(thread && { thread }) };
}

/** Thread context for framing messages sent to agents in catch-ups and `room_history`. */
export function threadContextOfTimeline(timeline: RoomTimeline): ThreadContextOf {
  const index = buildRoomReferenceIndex(timeline);
  return (message: RoomMessage): RoomMessageThreadContext | null => {
    if (message.threadId === null) return null;
    const thread = index.threadsById.get(message.threadId);
    if (!thread) return null;
    const root = index.messagesById.get(thread.messageId);
    if (!root) return null;
    const threadSeq = index.canonicalSeqByThreadId.get(thread.id) ?? root.seq;
    const answeringSeq = message.answers !== undefined ? index.messagesById.get(message.answers)?.seq : undefined;
    return { threadSeq, rootSeq: root.seq, ...(answeringSeq !== undefined && { answeringSeq }) };
  };
}

/** A `#query` reference being typed at the caret: where the `#` starts and the query after it. */
export function roomReferenceAt(text: string, caret: number): { start: number; query: string } | null {
  const before = text.slice(0, caret);
  const match = /(?:^|[\s([{"'„])#([^\s#]*)$/.exec(before);
  if (!match) return null;
  const query = match[1]!;
  return { start: before.length - query.length - 1, query };
}

/** Replaces the `#query` at the caret with `token` (e.g. `#118` or `thread #118`) and puts the caret after it. */
export function withRoomReference(text: string, caret: number, token: string): { text: string; caret: number } {
  const found = roomReferenceAt(text, caret);
  if (!found) return { text, caret };
  let start = found.start;
  // Avoid duplicating "thread thread #118" when the user already typed "thread #11" before picking "thread #118".
  if (/^thread\s+#/i.test(token)) {
    const prefix = text.slice(0, start);
    const trailingThread = /(?:^|[\s([{"'„])(thread[ \t]+)$/i.exec(prefix);
    if (trailingThread) start -= trailingThread[1]!.length;
  }
  const before = text.slice(0, start);
  const after = text.slice(caret);
  const needsSpace = after === "" || !/^[\s.,!?;:)\]}]/.test(after);
  const inserted = needsSpace ? `${token} ` : token;
  return { text: before + inserted + after, caret: before.length + inserted.length };
}

/** Inserts `token` (such as `#118` or `thread #118`) at the caret with clean surrounding space. */
export function withReferenceAtCaret(text: string, caret: number, token: string): { text: string; caret: number } {
  const before = text.slice(0, caret);
  const after = text.slice(caret);
  const leadingSpace = before === "" || /[\s([{"'„]$/.test(before) ? "" : " ";
  const trailingSpace = after === "" || !/^[\s.,!?;:)\]}]/.test(after) ? " " : "";
  const inserted = `${leadingSpace}${token}${trailingSpace}`;
  return { text: before + inserted + after, caret: before.length + inserted.length };
}

export interface RoomReferenceSuggestion {
  kind: RoomReferenceKind;
  seq: number;
  /** The text inserted into the composer, e.g. "#118" or "thread #118". */
  token: string;
  /** Primary label (author name for messages, thread name for threads). */
  label: string;
  /** One-line snippet of the referenced message or thread root. */
  snippet: string;
  threadId?: string;
  messageCount?: number;
  inThreadSeq?: number;
}

const DEFAULT_SUGGESTION_LIMIT = 8;

/**
 * Filters and ranks message and thread reference candidates for the `#` composer picker.
 * Candidates should arrive newest-first so ties preserve recency.
 */
export function searchRoomReferences(
  rawQuery: string,
  candidates: readonly RoomReferenceSuggestion[],
  limit = DEFAULT_SUGGESTION_LIMIT,
): RoomReferenceSuggestion[] {
  const query = rawQuery.trim().toLowerCase();
  if (!query) {
    const threads = candidates.filter((each) => each.kind === "thread").slice(0, 3);
    const messages = candidates.filter((each) => each.kind === "message").slice(0, Math.max(0, limit - threads.length));
    return [...threads, ...messages].slice(0, limit);
  }

  const threadOnly = query === "thread" || query === "t" || query.startsWith("thread");
  const digits = query.replace(/^thread\s*#?/, "");
  const isDigits = /^\d+$/.test(digits);

  const scored: { item: RoomReferenceSuggestion; score: number; index: number }[] = [];
  for (let index = 0; index < candidates.length; index++) {
    const item = candidates[index]!;
    const seqText = String(item.seq);
    const tokenLower = item.token.toLowerCase();
    const labelLower = item.label.toLowerCase();
    const snippetLower = item.snippet.toLowerCase();

    let score = 0;
    if (isDigits) {
      if (seqText === digits) score = 100;
      else if (seqText.startsWith(digits)) score = 70;
      else if (seqText.includes(digits)) score = 40;
      if (score > 0 && threadOnly && item.kind === "thread") score += 20;
      if (score > 0 && !threadOnly && item.kind === "message") score += 5;
    } else if (threadOnly && query === "thread") {
      score = item.kind === "thread" ? 80 : snippetLower.includes("thread") ? 20 : 0;
    } else {
      if (tokenLower.includes(query)) score = Math.max(score, 85);
      if (labelLower.startsWith(query)) score = Math.max(score, 75);
      else if (labelLower.includes(query)) score = Math.max(score, 55);
      if (snippetLower.includes(query)) score = Math.max(score, 45);
      if (item.kind === "thread" && "thread".startsWith(query)) score = Math.max(score, 65);
    }

    if (score > 0) scored.push({ item, score, index });
  }

  scored.sort((a, b) => b.score - a.score || a.index - b.index);
  return scored.slice(0, limit).map(({ item }) => item);
}
