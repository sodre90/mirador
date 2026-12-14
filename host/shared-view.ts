import type { SessionUpdate } from "@agentclientprotocol/sdk/unstable";
import type { AskItem, CanvasItem, ConversationEvent, ShowItem, StoredEvent } from "../shared/model.ts";
import { replaceAssetsOrigins } from "../shared/brought-canvas.ts";
import { isRawOutputOnHost } from "../shared/low-data.ts";
import { MODE_NAME_META_KEY } from "../shared/notices.ts";
import { nameSaysSomething, type ShareVisibility } from "../shared/shares.ts";
import { conversationAsText } from "../shared/side-chats.ts";
import { ANTIGRAVITY_SUBAGENT_META_KEY, COALESCED_KEY, ofOneMessage, withChunksCoalesced } from "../shared/timeline.ts";
import { allowedEvent } from "./person-view.ts";
import { masked, maskedInCode } from "./secret-masking.ts";

/** What a shared conversation is cleaned of before it leaves this computer. */
export interface Scrubbing {
  /** Values that never leave this computer, as the profiles' environment values: each is masked wherever it shows. */
  secrets: string[];
  /** Folders of this computer and what readers see in their place: "" for the workspace, whose files then read relative to it, and ~ for the home folder. */
  places: { path: string; shownAs: string }[];
}

const MASK = "•••";

/** Shorter values are the words and numbers any text holds, as true or a port. */
const SHORTEST_SECRET = 8;

/** An image or font a page or reply carries in itself, which masking would break as one long random string; any other kind of data is text, which may be a file's. */
const CARRIED_IMAGE_OR_FONT = /(data:(?:image\/(?:png|jpe?g|gif|webp|avif|bmp)|font\/[\w.+-]+|application\/font-woff2?);base64,[A-Za-z0-9+/=]+)/;

/** Keys whose strings name or classify rather than say anything, which masking would break as random strings; not inside a tool's arguments, which are whatever the agent wrote. */
const KEPT_AS_THEY_ARE = /^(?:id|type|kind|status|code|stopReason|sessionUpdate|mimeType|priority|shownBefore|.*Ids?)$/;

/** What a tool was given, where every string is whatever the agent wrote. */
const TOOL_ARGUMENTS = "rawInput";

/** What readers never get: the agent's own notes on an update, which pick what lays it out instead, a resource's raw bytes, and a tool's raw output, which stays on the host. */
const LEFT_OUT = new Set(["_meta", "blob", "rawOutput"]);

const escapedForPattern = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function pathVariants({ path, shownAs }: Scrubbing["places"][number]): Scrubbing["places"] {
  if (!path) return [];
  const forward = path.includes("\\") ? path.replaceAll("\\", "/") : null;
  const encoded = encodeURI(forward ?? path);
  const forms = new Set([path, ...(forward ? [forward] : []), ...(encoded !== path && encoded !== forward ? [encoded] : [])]);
  return [...forms].map((variant) => ({ path: variant, shownAs }));
}

function withPlacesShortened(text: string, places: Scrubbing["places"]) {
  return places
    .flatMap(pathVariants)
    .sort((one, other) => other.path.length - one.path.length)
    .reduce((shortened, { path, shownAs }) => {
      const escaped = escapedForPattern(path);
      const inside = new RegExp(`${escaped}[/\\\\]`, "g");
      const itself = new RegExp(`${escaped}(?![\\w.-])`, "g");
      return shortened.replace(inside, shownAs === "" ? "" : `${shownAs}/`).replace(itself, shownAs === "" ? "." : shownAs);
    }, text);
}

const outsideCarriedImages = (text: string, change: (part: string) => string) =>
  text
    .split(CARRIED_IMAGE_OR_FONT)
    .map((part, index) => (index % 2 === 1 ? part : change(part)))
    .join("");

/** The text as readers see it: the known secrets masked, this computer's folders shortened, and whatever looks like a secret masked. */
export function scrubbed(text: string, { secrets, places }: Scrubbing, masking: (text: string) => string = masked): string {
  const withoutKnownSecrets = secrets
    .filter((secret) => secret.length >= SHORTEST_SECRET)
    .sort((one, other) => other.length - one.length)
    .reduce((cleaned, secret) => cleaned.replaceAll(secret, MASK), text);
  return outsideCarriedImages(withPlacesShortened(withoutKnownSecrets, places), masking);
}

/** What a share is named for its readers: its title scrubbed, or, where that says nothing, the name the owner gave for then, scrubbed too. */
export function shareName(title: string, untitled: string, scrubbing: Scrubbing) {
  const named = scrubbed(title, scrubbing).trim();
  return nameSaysSomething(named) ? named : scrubbed(untitled, scrubbing).trim();
}

/** A page's HTML as readers see it: scrubbed as text is, but for values named like secrets, which in its code are as often properties its script needs. */
const pageScrubbed = (html: string, scrubbing: Scrubbing) => scrubbed(html, scrubbing, maskedInCode);

const isMedia = (value: object) => "type" in value && (value.type === "image" || value.type === "audio");

function scrubbedDeep(value: unknown, scrubbing: Scrubbing, key = "", inToolArguments = false): unknown {
  if (typeof value === "string") {
    if (inToolArguments) return scrubbed(value, scrubbing);
    if (KEPT_AS_THEY_ARE.test(key)) return value;
    return key === "html" ? pageScrubbed(value, scrubbing) : scrubbed(value, scrubbing);
  }
  if (Array.isArray(value)) return value.map((each) => scrubbedDeep(each, scrubbing, key, inToolArguments));
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).flatMap(([name, inner]) => {
      if (LEFT_OUT.has(name)) return [];
      if (isMedia(value) && name === "data" && !inToolArguments) return [[name, inner]];
      return [[name, scrubbedDeep(inner, scrubbing, name, inToolArguments || name === TOOL_ARGUMENTS)]];
    }),
  );
}

/** A tool's raw output as a person other than the owner may read it: every string scrubbed, with raw blobs and agent notes left out. */
export const scrubbedRawOutput = (rawOutput: unknown, scrubbing: Scrubbing): unknown => scrubbedDeep(rawOutput, scrubbing, "", true);

type Meta = { [key: string]: unknown };

const objectAt = (meta: Meta | null | undefined, key: string) => {
  const inner = meta?.[key];
  return typeof inner === "object" && inner !== null ? (inner as Meta) : undefined;
};

const stringsOf = (from: Meta | undefined, keys: string[]) => Object.fromEntries(keys.flatMap((key) => (typeof from?.[key] === "string" ? [[key, from[key]]] : [])));

const unlessEmpty = (meta: Meta) => (Object.keys(meta).length > 0 ? meta : undefined);

/**
 * What of the agent's notes on an update the timeline lays it out by: which tool, whose subagent it is and how that
 * ended, whether it went to the background, which mode, whether it only informs, which streamed chunks it joins, and
 * (where step output is shown) a command's scrubbed terminal output and exit code; nothing else a tool gave back.
 */
function layoutMeta(meta: Meta | null | undefined, scrubbing: Scrubbing, keepTerminalOutput = false): { _meta?: Meta } {
  const claudeCode = objectAt(meta, "claudeCode");
  const coalesced = objectAt(meta, COALESCED_KEY);
  const antigravity = objectAt(meta, ANTIGRAVITY_SUBAGENT_META_KEY);
  const opencode = objectAt(meta, "opencode/child-session");
  const terminalOutput = keepTerminalOutput ? objectAt(meta, "terminal_output") : undefined;
  const terminalExit = keepTerminalOutput ? objectAt(meta, "terminal_exit") : undefined;
  const picked = {
    ...(claudeCode && {
      claudeCode: unlessEmpty({
        ...stringsOf(claudeCode, ["toolName", "parentToolUseId", "subagentTaskStatus"]),
        ...(claudeCode.kind === "informational" && { kind: "informational" }),
        ...(objectAt(claudeCode, "toolResponse")?.isAsync === true && { toolResponse: { isAsync: true } }),
      }),
    }),
    ...(meta?.is_mcp_tool_call === true && { is_mcp_tool_call: true }),
    ...(coalesced && { [COALESCED_KEY]: { chunks: coalesced.chunks, firstSeq: coalesced.firstSeq, firstAt: coalesced.firstAt } }),
    ...(antigravity && { [ANTIGRAVITY_SUBAGENT_META_KEY]: stringsOf(antigravity, ["id", "parentToolCallId"]) }),
    ...(opencode && {
      "opencode/child-session": {
        ...stringsOf(opencode, ["id", "parentID"]),
        ...(typeof opencode.depth === "number" && { depth: opencode.depth }),
        ...(typeof opencode.title === "string" && { title: scrubbed(opencode.title, scrubbing) }),
      },
    }),
    ...(terminalOutput && typeof terminalOutput.data === "string" && { terminal_output: { data: scrubbed(terminalOutput.data, scrubbing) } }),
    ...(terminalExit && typeof terminalExit.exit_code === "number" && { terminal_exit: { exit_code: terminalExit.exit_code } }),
    ...(typeof meta?.[MODE_NAME_META_KEY] === "string" && { [MODE_NAME_META_KEY]: meta[MODE_NAME_META_KEY] }),
  };
  const kept = Object.fromEntries(Object.entries(picked).filter(([, inner]) => inner !== undefined));
  return Object.keys(kept).length > 0 ? { _meta: kept } : {};
}

type Update = SessionUpdate["sessionUpdate"];

/** What a stream shows a non-owner: a share's visibility level, or a room collaborator/approver's full scrubbed view of a room agent's work. */
export type StreamView = ShareVisibility | "room";

const REPLIES: Update[] = ["user_message_chunk", "agent_message_chunk", "notice"];
const STEPS: Update[] = [...REPLIES, "tool_call", "tool_call_update", "plan", "current_mode_update"];
const EVERYTHING: Update[] = [...STEPS, "agent_thought_chunk"];

const UPDATES_SEEN: Record<StreamView, Set<Update>> = {
  replies: new Set(REPLIES),
  steps: new Set(STEPS),
  everything: new Set(EVERYTHING),
  room: new Set(EVERYTHING),
};

type ToolUpdate = Extract<SessionUpdate, { sessionUpdate: "tool_call" | "tool_call_update" }>;

const isToolUpdate = (update: SessionUpdate): update is ToolUpdate => update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update";

/** A whole file the agent or a prompt embedded in a message, which only readers who see everything get. */
const embedsAFile = (update: SessionUpdate) => "content" in update && typeof update.content === "object" && update.content !== null && "type" in update.content && update.content.type === "resource";

/** A step as its title alone: which tool, how far along, and nothing of what it was given or gave back. */
function stepTitleOnly(update: ToolUpdate, scrubbing: Scrubbing): ToolUpdate {
  const { sessionUpdate, toolCallId, title, kind, status } = update;
  const { name } = update as { name?: unknown };
  return {
    sessionUpdate,
    toolCallId,
    ...(typeof title === "string" && { title: scrubbed(title, scrubbing) }),
    ...(kind && { kind }),
    ...(status && { status }),
    ...(typeof name === "string" && { name }),
    ...layoutMeta(update._meta, scrubbing),
  } as ToolUpdate;
}

function updateShared(update: SessionUpdate, visibility: ShareVisibility, scrubbing: Scrubbing): SessionUpdate {
  if (isToolUpdate(update) && visibility === "steps") return stepTitleOnly(update, scrubbing);
  const meta = "_meta" in update ? update._meta : undefined;
  return { ...(scrubbedDeep(update, scrubbing) as SessionUpdate), ...layoutMeta(meta, scrubbing, isToolUpdate(update)) } as SessionUpdate;
}

function scrubbedToolUpdate(update: ToolUpdate, scrubbing: Scrubbing): ToolUpdate {
  const rawOutput =
    update.rawOutput === undefined
      ? undefined
      : update.rawOutput === null || isRawOutputOnHost(update.rawOutput)
        ? update.rawOutput
        : scrubbedRawOutput(update.rawOutput, scrubbing);
  return {
    ...(scrubbedDeep(update, scrubbing) as ToolUpdate),
    ...(rawOutput !== undefined && { rawOutput }),
    ...layoutMeta(update._meta, scrubbing, true),
  };
}

/**
 * One allowed event of a room agent's conversation as a collaborator or approver sees it: secrets masked, this
 * computer's folders shortened, raw blobs and non-layout agent notes left out, while keeping permission requests and
 * the marker that a tool's raw output can be fetched on demand.
 */
export function scrubbedRoomEvent(event: ConversationEvent, scrubbing: Scrubbing): ConversationEvent {
  if (event.type === "acp") {
    const { update } = event;
    if (isToolUpdate(update)) return { type: "acp", update: scrubbedToolUpdate(update, scrubbing) };
    const meta = "_meta" in update ? update._meta : undefined;
    return { type: "acp", update: { ...(scrubbedDeep(update, scrubbing) as SessionUpdate), ...layoutMeta(meta, scrubbing) } as SessionUpdate };
  }
  if (event.type === "permission") {
    const { toolCall, ...rest } = event;
    return {
      ...(scrubbedDeep(rest, scrubbing) as Omit<Extract<ConversationEvent, { type: "permission" }>, "toolCall">),
      toolCall: { ...(scrubbedDeep(toolCall, scrubbing) as typeof toolCall), ...layoutMeta(toolCall._meta, scrubbing) },
    };
  }
  return scrubbedDeep(event, scrubbing) as ConversationEvent;
}

function shownAt(event: ConversationEvent, visibility: ShareVisibility) {
  if (event.type === "permission" || event.type === "permission-resolved") return false;
  if (event.type !== "acp") return true;
  return UPDATES_SEEN[visibility].has(event.update.sessionUpdate) && (visibility === "everything" || !embedsAFile(event.update));
}

function eventShared(event: ConversationEvent, visibility: ShareVisibility, scrubbing: Scrubbing): ConversationEvent | null {
  if (!shownAt(event, visibility)) return null;
  if (event.type !== "acp") return scrubbedDeep(event, scrubbing) as ConversationEvent;
  return { type: "acp", update: updateShared(event.update, visibility, scrubbing) };
}

/**
 * An event of a shared conversation as its readers see it: what a person reading a room agent's work sees of it, narrowed
 * to the share's visibility, with no requests for permission, which readers can't answer, and scrubbed of secrets and of
 * this computer's folders. Whole as a message must be for a secret in it to be masked: a page's history, whose chunks
 * the host joins, or one of the events a SharedStream lets out.
 */
export function sharedEventSeen(stored: StoredEvent, visibility: ShareVisibility, scrubbing: Scrubbing): StoredEvent | null {
  const seen = allowedEvent(stored);
  const event = seen && eventShared(seen.event, visibility, scrubbing);
  return seen && event ? { ...seen, event } : null;
}

/**
 * What readers see of a part of the conversation, each message's chunks joined across the steps between them they don't
 * see, as their live view joins them, so a secret split around one is masked whole; not yet scrubbed.
 */
const seenWhole = (events: StoredEvent[], view: StreamView) =>
  withChunksCoalesced(
    events.filter((stored) => {
      const seen = allowedEvent(stored);
      return seen !== null && (view === "room" || shownAt(seen.event, view));
    }),
  );

/** A part of a shared conversation as its readers see it: its messages whole, at the share's visibility, scrubbed. */
export const sharedEventsSeen = (events: StoredEvent[], visibility: ShareVisibility, scrubbing: Scrubbing) =>
  seenWhole(events, visibility).flatMap((stored) => sharedEventSeen(stored, visibility, scrubbing) ?? []);

/** A part of a room agent's conversation as a collaborator or approver sees it: its messages whole, scrubbed. */
export const roomEventsSeen = (events: StoredEvent[], scrubbing: Scrubbing) =>
  seenWhole(events, "room").flatMap((stored) => {
    const seen = allowedEvent(stored);
    return seen ? [{ ...seen, event: scrubbedRoomEvent(seen.event, scrubbing) }] : [];
  });

/** The conversation as text, as its readers read it: its messages whole, at the share's visibility, scrubbed. */
export const sharedConversationText = (events: StoredEvent[], visibility: ShareVisibility, scrubbing: Scrubbing) => conversationAsText(sharedEventsSeen(events, visibility, scrubbing));

type ChunkUpdate = Extract<SessionUpdate, { sessionUpdate: "user_message_chunk" | "agent_message_chunk" | "agent_thought_chunk" }>;

/** Text a message streams, a few words at a time. */
function streamedText({ event }: StoredEvent): { update: ChunkUpdate; text: string } | null {
  if (event.type !== "acp") return null;
  const { update } = event;
  if (update.sessionUpdate !== "user_message_chunk" && update.sessionUpdate !== "agent_message_chunk" && update.sessionUpdate !== "agent_thought_chunk") return null;
  return update.content.type === "text" ? { update, text: update.content.text } : null;
}

function streamedTextSeen(stored: StoredEvent, view: StreamView) {
  const streamed = streamedText(stored);
  return streamed && UPDATES_SEEN[view].has(streamed.update.sessionUpdate) ? streamed : null;
}

/**
 * A part of a shared conversation nothing streams after, as the room it became keeps it: whole, as no next words come
 * for its messages to wait for, but for a message still being written at its very end, which its readers had not read
 * whole yet.
 */
export function frozenEventsSeen(events: StoredEvent[], visibility: ShareVisibility, scrubbing: Scrubbing): StoredEvent[] {
  const seen = sharedEventsSeen(events, visibility, scrubbing);
  const last = events.at(-1);
  return last && streamedTextSeen(last, visibility) ? seen.slice(0, -1) : seen;
}

/** Past this much text without a line break, what is held is let out up to its last space, as a secret holds none. */
const MOST_HELD = 2_000;

/** Where what is held is let out to: after its last line break, or once it is long, its last space; 0 to hold it all. */
function letOutTo(text: string) {
  const lineEnd = text.lastIndexOf("\n") + 1;
  if (lineEnd > 0 || text.length <= MOST_HELD) return lineEnd;
  return text.lastIndexOf(" ") + 1;
}

interface Held {
  update: ChunkUpdate;
  text: string;
  /** Of a chunk in it whose number no event let out has taken, so what is held goes out later in order. */
  seq: number;
  at: number;
}

/**
 * One non-owner's live view of a conversation (shared or a room agent's). Messages stream a few words per chunk, so a
 * secret or its name can be split between chunks, each too short to look like one: a message's text is held back to its
 * latest whole line and masked whole, and let out under the number of a chunk it holds, so the numbers the reader gets
 * still rise.
 */
export class SharedStream {
  constructor(
    readonly visibility: StreamView,
    private readonly scrubbing: () => Scrubbing,
    private held: Held | null = null,
  ) {}

  /** The same view at another visibility, which still holds the words of the message being written, if it shows that message too. */
  seenAt(visibility: StreamView): SharedStream {
    const held = this.held && UPDATES_SEEN[visibility].has(this.held.update.sessionUpdate) ? this.held : null;
    return new SharedStream(visibility, this.scrubbing, held);
  }

  /**
   * The history the reader starts from, its chunks joined into whole messages; the message still being written at its
   * end waits for its next words, and goes out with them.
   */
  history(events: StoredEvent[]): StoredEvent[] {
    this.held = null;
    const whole = seenWhole(events, this.visibility);
    const last = whole.at(-1);
    const writing = last && this.streamedSeen(last);
    if (writing) this.held = { update: writing.update, text: writing.text, seq: last.seq, at: last.at };
    return (writing ? whole.slice(0, -1) : whole).flatMap((stored) => this.seen(stored) ?? []);
  }

  /**
   * What the reader gets of an event as it comes: none, or what it lets out of a message, and the event after it. An
   * event the reader doesn't see leaves the message being written held, as their page reads on in it.
   */
  next(stored: StoredEvent): StoredEvent[] {
    const streamed = this.streamedSeen(stored);
    if (!streamed) {
      const seen = this.seen(stored);
      return seen ? [...this.letOutAll(), seen] : [];
    }
    const before = this.held && ofOneMessage(this.held.update, streamed.update) ? this.held : null;
    const leftBehind = before ? [] : this.letOutAll();
    const text = (before?.text ?? "") + streamed.text;
    const cut = letOutTo(text);
    const now = { update: streamed.update, seq: stored.seq, at: stored.at };
    if (!before) {
      const whole = cut === text.length;
      this.held = whole ? null : { ...now, text };
      return [...leftBehind, ...(whole ? this.letOut({ ...now, text }) : [])];
    }
    this.held = cut === text.length ? null : { ...now, text: text.slice(cut) };
    return cut === 0 ? [] : this.letOut({ ...before, text: text.slice(0, cut) });
  }

  private streamedSeen(stored: StoredEvent) {
    return streamedTextSeen(stored, this.visibility);
  }

  private seen(stored: StoredEvent) {
    if (this.visibility === "room") {
      const seen = allowedEvent(stored);
      return seen ? { ...seen, event: scrubbedRoomEvent(seen.event, this.scrubbing()) } : null;
    }
    return sharedEventSeen(stored, this.visibility, this.scrubbing());
  }

  private letOutAll(): StoredEvent[] {
    const held = this.held;
    this.held = null;
    return held ? this.letOut(held) : [];
  }

  private letOut({ update, text, seq, at }: Held): StoredEvent[] {
    const seen = this.seen({ seq, at, event: { type: "acp", update: { ...update, content: { ...update.content, type: "text", text } } } });
    return seen ? [seen] : [];
  }
}

type FieldChoice = "shown" | "left-out";

const BASE_FIELDS = {
  id: "shown",
  conversationId: "shown",
  kind: "shown",
  title: "shown",
  status: "shown",
  createdAt: "shown",
  updatedAt: "shown",
  madeInRoom: "left-out",
} as const;

/** Every field of a page, shown to readers or not; a field added to pages does not compile until it is one or the other. */
const SHOW_FIELDS: { [K in keyof Required<ShowItem>]: FieldChoice } = {
  ...BASE_FIELDS,
  html: "shown",
  unverified: "left-out",
  errorsForAgent: "left-out",
};

/** Every field of a question, shown to readers or not; a field added to questions does not compile until it is one or the other. */
const ASK_FIELDS: { [K in keyof Required<AskItem>]: FieldChoice } = {
  ...BASE_FIELDS,
  question: "shown",
  html: "shown",
  options: "shown",
  allowOther: "shown",
  multiple: "shown",
  optionWidth: "shown",
  secret: "shown",
  questions: "shown",
  answer: "shown",
  shownBefore: "shown",
  errorsForAgent: "left-out",
  errorsHeard: "left-out",
  installsPluginOffer: "left-out",
  enablesWorkspacePlugin: "left-out",
  awaitsToolResult: "left-out",
};

const htmlRewritten = (value: unknown, rewrite: (html: string) => string, key = ""): unknown => {
  if (typeof value === "string") return key === "html" ? rewrite(value) : value;
  if (Array.isArray(value)) return value.map((each) => htmlRewritten(each, rewrite, key));
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([name, inner]) => [name, htmlRewritten(inner, rewrite, name)]));
};

/** Where the owner's pages load canvas libraries from, and where the reader's page loads them from in their place. */
export interface CanvasAssetsMoved {
  owners: readonly string[];
  readers: string;
}

/** A shared page names the canvas libraries at the owner's origins; each reader's frames load them from the origin they use. */
export const canvasItemWithAssetsAt = (item: CanvasItem, ownersOrigins: readonly string[], readersOrigin: string) =>
  item.kind === "plugin" ? item : (htmlRewritten(item, (html) => replaceAssetsOrigins(html, ownersOrigins, readersOrigin)) as CanvasItem);

/**
 * A page or question of a shared conversation as its readers see it, scrubbed as its events are; none of a plugin's
 * items, as a review's diff, which its plugin draws from what only this computer holds.
 */
export function sharedCanvasItemSeen(item: CanvasItem, scrubbing: Scrubbing): CanvasItem | null {
  if (item.kind === "plugin") return null;
  const fields: Record<string, FieldChoice> = item.kind === "show" ? SHOW_FIELDS : ASK_FIELDS;
  const shown = Object.fromEntries(Object.entries(item).filter(([name]) => fields[name] === "shown"));
  return scrubbedDeep(shown, scrubbing) as CanvasItem;
}
