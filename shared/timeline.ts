import type {
  ContentBlock,
  ImageContent,
  Notice,
  PermissionOption,
  SessionUpdate,
  PlanEntry,
  StopReason,
  ToolCallContent,
  ToolCallLocation,
  ToolCallStatus,
  ToolCallUpdate,
  ToolKind,
} from "@agentclientprotocol/sdk/unstable";
import { withoutHandoverBrief } from "./agent-moves.ts";
import { withoutRestartNote } from "./restart-note.ts";
import { hookNoticeIn } from "./hook-message.ts";
import type { HostProblem } from "./host-problems.ts";
import { wantsSandboxSignIn } from "./sandbox.ts";
import type { ConversationEvent, StoredEvent } from "./model.ts";
import { englishNoticeText, MODE_NAME_META_KEY, turnRecapOf, type NoticeAbout } from "./notices.ts";
import type { EditDiff } from "./review.ts";
import { turnTitle } from "./reverts.ts";
import { mcpToolNameOf } from "./tool-title.ts";
import { leavesFailedTurnBehind, offersTryAgain } from "./try-again.ts";
import { UserCommandLog, type UserCommand } from "./user-commands.ts";

/** The stored event a block starts with: its sequence number keys the block, and its time is the block's time. */
export interface Origin {
  key: string;
  at: number;
}

export interface ToolBlock extends Origin {
  kind: "tool";
  toolCallId: string;
  title: string;
  toolKind?: ToolKind | null;
  status?: ToolCallStatus | null;
  content: ToolCallContent[];
  locations: ToolCallLocation[];
  rawInput?: unknown;
  rawOutput?: unknown;
  /** A command's output and exit code as pi-acp sends them, in the update's `_meta` rather than its content. */
  terminalOutput?: string;
  terminalExitCode?: number;
  toolName?: string;
  endedAt?: number;
  /** The turn it belongs to ended with the call still unfinished. */
  leftUnfinished?: true;
  /** Set on the Agent (or Task) tool call that started a subagent. */
  subagent?: Subagent;
  /** Claude Code answered the call at once and left its subagent working on, as it does for subagents by default, or the call asked for that. */
  launchedInBackground?: true;
}

/** What a subagent did, kept under the tool call that started it: claude-agent-acp marks its updates with that call's id. */
export interface Subagent {
  blocks: TimelineBlock[];
  lastActivityAt: number;
  /** How the turn that started it ended, once it has. */
  turnEnded: StopReason | null;
  /** How it ended, when claude-agent-acp said: one in the background can end before the turn that started it. */
  ended?: Exclude<SubagentState, "running">;
  /** claude-agent-acp said its task runs, which holds it beyond any turn's end. */
  taskRunning?: true;
}

export type SubagentBlock = ToolBlock & { subagent: Subagent };

export type SubagentState = "running" | "done" | "failed" | "stopped";

const OPENCODE_SUBAGENT_TOOL = "subagent";
const ANTIGRAVITY_SUBAGENT_TOOL = "invoke_subagent";
const ANTIGRAVITY_MANAGE_SUBAGENTS_TOOL = "manage_subagents";
const SUBAGENT_TOOLS = new Set(["Agent", "Task", OPENCODE_SUBAGENT_TOOL, ANTIGRAVITY_SUBAGENT_TOOL]);
export const ANTIGRAVITY_SUBAGENT_META_KEY = "mirador/antigravity-subagent";

export const subagentInput = (block: ToolBlock) => {
  const input = (block.rawInput ?? {}) as {
    description?: unknown;
    prompt?: unknown;
    subagent_type?: unknown;
    agent?: unknown;
    model?: unknown;
    Role?: unknown;
    Prompt?: unknown;
    TypeName?: unknown;
    Model?: unknown;
  };
  return {
    description: input.description ?? input.Role,
    prompt: input.prompt ?? input.Prompt,
    subagent_type: input.subagent_type ?? input.agent ?? input.TypeName,
    model: input.model ?? (input.Model !== "inherit" ? input.Model : undefined),
  };
};

export const runsInBackground = (block: ToolBlock) => block.launchedInBackground === true;

/**
 * The call asked to run in the background: opencode's task tool says so as `background`, Claude Code's Agent tool as
 * `run_in_background`, which counts though Claude Code on Windows at times completes the call without the response
 * that says it launched there.
 */
const askedForBackground = (rawInput: unknown) => {
  const input = (rawInput ?? {}) as { background?: unknown; run_in_background?: unknown };
  return input.background === true || input.run_in_background === true;
};

/**
 * A subagent works until its tool call completes; one started in the background, whose call completes at once, works
 * until claude-agent-acp says it ended, or else until the turn that started it ends, since claude-agent-acp holds the
 * turn open for it. Once claude-agent-acp has said its task runs, though, it works on past the end of any turn, until the
 * task says it ended, or until the agent's process ends or starts afresh, or a restart cuts the turn short.
 */
export function subagentState(block: SubagentBlock, conversationBusy: boolean): SubagentState {
  if (block.status === "failed") return "failed";
  if (!runsInBackground(block) && block.status === "completed") return "done";
  const { ended, turnEnded, taskRunning } = block.subagent;
  if (ended) return ended;
  if (taskRunning && runsInBackground(block)) return "running";
  if (turnEnded) return turnEnded === "end_turn" ? "done" : "stopped";
  return conversationBusy ? "running" : "stopped";
}

/** When the subagent stopped working: its last activity when it ran in the background, else when its call completed. */
export const subagentEndedAt = (block: SubagentBlock) =>
  runsInBackground(block) ? block.subagent.lastActivityAt : (block.endedAt ?? block.subagent.lastActivityAt);

/** A tool the API runs within its reply, such as the advisor, rather than one Claude Code runs. */
export const isServerToolCallId = (toolCallId: string) => toolCallId.startsWith("srvtoolu_");

/**
 * The calls of a running subagent's work still at work: claude-agent-acp reports them pending until they end. The API
 * answers a server tool call, such as the advisor's, before anything else follows it, in its reply or at the start of
 * the next, so once anything follows one it has ended, even when Claude Code never said so.
 */
export function stepsAtWork(work: TimelineBlock[], waitingForPermission: ReadonlySet<string> = new Set()): Set<string> {
  const unfinished = work.flatMap((block, index) =>
    block.kind === "tool" && block.endedAt === undefined && !waitingForPermission.has(block.toolCallId) && !(isServerToolCallId(block.toolCallId) && index < work.length - 1)
      ? [block.toolCallId]
      : [],
  );
  return new Set(unfinished);
}

export const toolCallsAwaitingPermission = (timeline: TimelineBlock[]) =>
  new Set(timeline.flatMap((block) => (block.kind === "permission" && !block.resolved ? [block.toolCall.toolCallId] : [])));

export const approvalsWaiting = (timeline: TimelineBlock[]) => timeline.filter((block): block is PermissionBlock => block.kind === "permission" && !block.resolved);

/** The subagent whose tool call the approval is for; none when the agent asks for its own. */
export const subagentAsking = (timeline: TimelineBlock[], approval: PermissionBlock) =>
  subagentsIn(timeline).find((block) => block.subagent.blocks.some((child) => child.kind === "tool" && child.toolCallId === approval.toolCall.toolCallId));

/**
 * The calls at work in the conversation's own timeline: those of the turn still open, not waiting for the user's
 * permission. A background subagent works on after its turn ends, so its card keeps to stepsAtWork.
 */
export function stepsRunning(timeline: TimelineBlock[]): Set<string> {
  const leftUnfinished = new Set(timeline.flatMap((block) => (block.kind === "tool" && block.leftUnfinished ? [block.toolCallId] : [])));
  return new Set([...stepsAtWork(timeline, toolCallsAwaitingPermission(timeline))].filter((toolCallId) => !leftUnfinished.has(toolCallId)));
}

/** Every subagent in the timeline in the order they started, each followed by the ones it started. */
export function subagentsIn(blocks: TimelineBlock[]): SubagentBlock[] {
  return blocks.flatMap((block) => (block.kind === "tool" && block.subagent ? [block as SubagentBlock, ...subagentsIn(block.subagent.blocks)] : []));
}

/** The subagents whose work the subagent is part of, outermost first. */
export const subagentsAround = (timeline: TimelineBlock[], subagent: SubagentBlock) =>
  subagentsIn(timeline).filter((block) => subagentsIn(block.subagent.blocks).includes(subagent));

export interface PermissionBlock extends Origin {
  kind: "permission";
  permissionId: string;
  toolCall: ToolCallUpdate;
  options: PermissionOption[];
  edits?: EditDiff[];
  resolved: boolean;
  chosenOptionId: string | null;
}

type PlanBlock = Origin & { kind: "plan"; entries: PlanEntry[] };

/** Images a message carried in the agent's own updates: ones the agent sent, or those of a session's replayed history. */
type CarriedImages = { images?: ImageContent[] };

/**
 * What an agent's `notice` update said, shown as a line of its own rather than as the agent's reply: a title that
 * stands alone, optional detail whose line breaks are its own, and how loudly to say it.
 */
export interface AgentNoticeBlock extends Origin {
  kind: "agent-notice";
  severity: string;
  title: string;
  description?: string;
}

/** The word a screen reader says before a notice that stands out, which the page shows by its colour alone. */
export const spokenSeverity = ({ severity }: Pick<AgentNoticeBlock, "severity">) => (severity === "error" ? "Error" : severity === "warning" ? "Warning" : null);

export type NoticeBlock = Origin & { kind: "notice"; text: string; about: NoticeAbout };

const modeNameIn = (meta: { [key: string]: unknown } | null | undefined) => {
  const modeName = meta?.[MODE_NAME_META_KEY];
  return typeof modeName === "string" ? { modeName } : {};
};

const noticeBlock = (origin: Origin, about: NoticeAbout): NoticeBlock => ({ kind: "notice", ...origin, text: englishNoticeText(about), about });

export type TimelineBlock =
  | (Origin & { kind: "agent" | "thought" | "info"; text: string; startsTurn?: true } & CarriedImages)
  | NoticeBlock
  | (Origin & {
      kind: "user";
      text: string;
      imageIds?: string[];
      authorId?: string;
      fromScript?: true;
      fromMirador?: true;
      fromPlugin?: string;
      /** Only on a task a room of another machine sent an agent you brought there. */
      broughtTaskId?: string;
      turnSeq?: number;
      filesKept?: true;
    } & CarriedImages)
  | AgentNoticeBlock
  | ToolBlock
  | PlanBlock
  | PermissionBlock
  | (Origin & { kind: "command"; command: UserCommand; authorId?: string })
  | ErrorBlock;

/**
 * `authRequired` until a sign-in started from the conversation succeeds, then `signedInSince`; `wantsSandboxSignIn`
 * likewise until a sandbox sign-in succeeds, then `sandboxSignedInSince`.
 * `tryAgainSeq`: the error ended the latest turn, which the user can try again by naming this error.
 */
type ErrorBlock = Origin & {
  kind: "error";
  message: string;
  problem?: HostProblem;
  usageLimit?: true;
  authRequired?: true;
  signedInSince?: true;
  wantsSandboxSignIn?: true;
  sandboxSignedInSince?: true;
  tryAgainSeq?: number;
};

/** A person's message or command names them by their id, unless it names nobody, as a message replayed from an agent's session does. */
export type PersonAuthor = { personId: string | null };

/** A plugin is named by its title. */
export type Author = PersonAuthor | "script" | "mirador" | "agent" | { plugin: string };

export const writtenByAPerson = (author: Author | null): author is PersonAuthor => typeof author === "object" && author !== null && "personId" in author;

export function authorOf(block: TimelineBlock | undefined): Author | null {
  if (!block || block.kind === "notice" || block.kind === "agent-notice") return null;
  if (block.kind === "user" && block.fromPlugin) return { plugin: block.fromPlugin };
  if (block.kind === "user" && block.fromMirador) return "mirador";
  if (block.kind === "user" && block.fromScript) return "script";
  return block.kind === "user" || block.kind === "command" ? { personId: block.authorId ?? null } : "agent";
}

function sameAuthor(one: Author | null, other: Author | null) {
  if (writtenByAPerson(one) || writtenByAPerson(other)) return writtenByAPerson(one) && writtenByAPerson(other) && one.personId === other.personId;
  if (typeof one === "object" && one !== null && typeof other === "object" && other !== null) return one.plugin === other.plugin;
  return one === other;
}

export function startsAuthorGroup(timeline: TimelineBlock[], index: number) {
  const author = authorOf(timeline[index]);
  return author !== null && !sameAuthor(author, authorOf(timeline[index - 1]));
}

type TextBlockKind = "user" | "agent" | "thought";

export function contentText(content: ContentBlock): string {
  switch (content.type) {
    case "text":
      return content.text;
    case "resource_link":
      return `[${content.name}](${content.uri})`;
    case "resource":
      return "text" in content.resource ? content.resource.text : `(binary resource ${content.resource.uri})`;
    default:
      return `(${content.type} content)`;
  }
}

/** claude-agent-acp tags hook output and similar notices this way; they are not part of the reply. */
export function isInformational(meta: { [key: string]: unknown } | null | undefined) {
  const claudeCode = meta?.claudeCode as { kind?: unknown } | undefined;
  return claudeCode?.kind === "informational";
}

export const COALESCED_KEY = "mirador/coalesced";

/** Streamed chunks the host sends as one chunk: how many, and where and when the first one came. */
interface Coalesced {
  chunks: number;
  firstSeq: number;
  firstAt: number;
}

const coalescedIn = (update: { _meta?: { [key: string]: unknown } | null }) => (update._meta?.[COALESCED_KEY] as Coalesced | undefined) ?? null;

type Streamed = { text: string; chunks: number };

/** Some gateways follow a streamed message with one chunk that holds all of it again, under the message's id. */
const repeatsWhole = (streamed: Streamed, text: string) => streamed.chunks >= 2 && text.trim() !== "" && text === streamed.text;

class StreamedMessages {
  private readonly messages = new Map<string, Streamed>();

  soFar(messageId: string): Streamed {
    return this.messages.get(messageId) ?? { text: "", chunks: 0 };
  }

  /** Whether the text only repeats the message streamed so far; if not, it adds to the message. */
  repeats(messageId: string | null | undefined, text: string, chunks: number) {
    if (!messageId) return false;
    const streamed = this.soFar(messageId);
    const repeats = repeatsWhole(streamed, text);
    if (!repeats) this.messages.set(messageId, { text: streamed.text + text, chunks: streamed.chunks + chunks });
    return repeats;
  }
}

function claudeCodeMeta(update: { _meta?: { [key: string]: unknown } | null }) {
  const claudeCode = (update._meta?.claudeCode ?? {}) as { toolName?: unknown; parentToolUseId?: unknown; toolResponse?: { isAsync?: unknown } | null; subagentTaskStatus?: unknown };
  return {
    toolName: typeof claudeCode.toolName === "string" ? claudeCode.toolName : undefined,
    parentToolUseId: typeof claudeCode.parentToolUseId === "string" ? claudeCode.parentToolUseId : undefined,
    launchedInBackground: claudeCode.toolResponse?.isAsync === true,
    subagentTaskStatus: typeof claudeCode.subagentTaskStatus === "string" ? claudeCode.subagentTaskStatus : undefined,
  };
}

/** How a subagent ended, by the status claude-agent-acp's patch gives its task; none for one still at work, or resumed. */
const subagentEnds = new Map<string, Exclude<SubagentState, "running">>([
  ["completed", "done"],
  ["failed", "failed"],
  ["stopped", "stopped"],
  ["killed", "stopped"],
]);

export const isSubagentTaskEnd = (status: string) => subagentEnds.has(status);

function followSubagentTask(subagent: Subagent, status: string) {
  if (status === "running") {
    subagent.taskRunning = true;
    delete subagent.ended;
    return;
  }
  const ended = subagentEnds.get(status);
  if (ended) {
    subagent.ended = ended;
    delete subagent.taskRunning;
  } else delete subagent.ended;
}

/** A restart of the agent, or one that cut a turn short, ends the tasks of its subagents with it. */
function stopSubagentTask(subagent: Subagent) {
  if (!subagent.taskRunning) return;
  delete subagent.taskRunning;
  subagent.ended = "stopped";
}

interface OpencodeChild {
  id: string;
  parentID?: string;
  depth?: number;
  title?: string;
}

type ToolUpdate = ToolCallUpdate & { title?: string | null; name?: string | null };

/** Zed's convention for a command's output, which pi-acp follows: each update carries the output added since the last. */
function terminalMeta(update: ToolUpdate) {
  const meta = update._meta as { terminal_output?: { data?: unknown } | null; terminal_exit?: { exit_code?: unknown } | null } | null | undefined;
  const output = meta?.terminal_output?.data;
  const exitCode = meta?.terminal_exit?.exit_code;
  return { output: typeof output === "string" ? output : "", exitCode: typeof exitCode === "number" ? exitCode : undefined };
}

/** opencode puts the id of the child session that made a call before the call's id; the conversation's own calls have none. */
const opencodeSessionOfCall = (toolCallId: string) => /^(ses_[^:]+):/.exec(toolCallId)?.[1] ?? null;

const ANTIGRAVITY_SUBAGENT_CALL = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):/i;

/** Antigravity puts the child conversation's UUID before a subagent tool call's own id; the main conversation's calls have none. */
export const antigravitySessionOfCall = (toolCallId: string) => ANTIGRAVITY_SUBAGENT_CALL.exec(toolCallId)?.[1] ?? null;

interface AntigravityChild {
  id: string;
  parentToolCallId?: string;
}

function antigravityChildMeta(update: { _meta?: { [key: string]: unknown } | null } | SessionUpdate): AntigravityChild | null {
  const meta = "_meta" in update ? update._meta : undefined;
  const annotated = meta?.[ANTIGRAVITY_SUBAGENT_META_KEY] as { id?: unknown; parentToolCallId?: unknown } | undefined;
  const session = "toolCallId" in update && typeof update.toolCallId === "string" ? antigravitySessionOfCall(update.toolCallId) : null;
  const parentToolCallId = typeof annotated?.parentToolCallId === "string" ? annotated.parentToolCallId : undefined;
  const id = session ?? (typeof annotated?.id === "string" ? annotated.id : parentToolCallId);
  return id ? { id, ...(parentToolCallId && { parentToolCallId }) } : null;
}

function opencodeChildMeta(update: { _meta?: { [key: string]: unknown } | null } | SessionUpdate): OpencodeChild | null {
  const meta = "_meta" in update ? update._meta : undefined;
  const child = meta?.["opencode/child-session"] as { id?: unknown; parentID?: unknown; depth?: unknown; title?: unknown } | undefined;
  if (child && typeof child.id === "string") {
    return {
      id: child.id,
      ...(typeof child.parentID === "string" && { parentID: child.parentID }),
      ...(typeof child.depth === "number" && { depth: child.depth }),
      ...(typeof child.title === "string" && { title: child.title }),
    };
  }
  const session = "toolCallId" in update && typeof update.toolCallId === "string" ? opencodeSessionOfCall(update.toolCallId) : null;
  return session ? { id: session } : null;
}

/** opencode puts the title of the child session that made a call before the call's own title. */
/** codex-acp calls an MCP tool's call a command; it shows as the MCP call it is, titled as Claude Code's are. */
const kindOf = (update: ToolUpdate) => (mcpToolNameOf(update) ? "other" : update.kind);

function ownTitle(update: ToolUpdate) {
  const mcpTool = mcpToolNameOf(update);
  if (mcpTool) return mcpTool;
  const childTitle = opencodeChildMeta(update)?.title;
  return childTitle && update.title?.startsWith(`${childTitle}: `) ? update.title.slice(childTitle.length + 2) : update.title;
}

const toolNameIn = (update: ToolUpdate, title = ownTitle(update)) =>
  typeof update.name === "string" ? update.name : title && SUBAGENT_TOOLS.has(title) ? title : undefined;

/** As a subagent's call ends, its result names the session: `<subagent sessionID="…">`, or `(sessionID: …)` when it failed, was cancelled or went on in the background. */
const OPENCODE_SESSION_NAMED = /sessionID(?:="|: )(ses_[\w-]+)/;

const opencodeSessionNamedIn = (content: ToolCallContent[]) =>
  content.map((item) => (item.type === "content" && item.content.type === "text" ? OPENCODE_SESSION_NAMED.exec(item.content.text)?.[1] : undefined)).find(Boolean);

const ANTIGRAVITY_CONVERSATION_NAMED = /"conversationId"\s*:\s*"([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})"/i;

function antigravitySessionNamedIn(update: ToolUpdate): string | undefined {
  const raw = update.rawOutput;
  if (typeof raw === "object" && raw !== null && typeof (raw as { conversationId?: unknown }).conversationId === "string") {
    return (raw as { conversationId: string }).conversationId;
  }
  if (typeof raw === "string") {
    const matched = ANTIGRAVITY_CONVERSATION_NAMED.exec(raw)?.[1];
    if (matched) return matched;
  }
  return (update.content ?? [])
    .map((item) => (item.type === "content" && item.content.type === "text" ? ANTIGRAVITY_CONVERSATION_NAMED.exec(item.content.text)?.[1] : undefined))
    .find(Boolean);
}

/** The subagent call each opencode child session is the work of, for the sessions whose calls' results name them. */
function opencodeCallBySession(events: StoredEvent[]) {
  const toolUpdates = events.flatMap(({ event }) =>
    event.type === "acp" && (event.update.sessionUpdate === "tool_call" || event.update.sessionUpdate === "tool_call_update") ? [event.update] : [],
  );
  const subagentCalls = new Set(toolUpdates.filter((update) => toolNameIn(update) === OPENCODE_SUBAGENT_TOOL).map((update) => update.toolCallId));
  const callBySession = new Map<string, string>();
  for (const update of toolUpdates) {
    const session = update.content && subagentCalls.has(update.toolCallId) ? opencodeSessionNamedIn(update.content) : undefined;
    if (session && !callBySession.has(session)) callBySession.set(session, update.toolCallId);
  }
  return callBySession;
}

/** The invoke_subagent call each Antigravity child conversation is the work of, when the call's output names it. */
function antigravityCallBySession(events: StoredEvent[]) {
  const toolUpdates = events.flatMap(({ event }) =>
    event.type === "acp" && (event.update.sessionUpdate === "tool_call" || event.update.sessionUpdate === "tool_call_update") ? [event.update] : [],
  );
  const subagentCalls = new Set(toolUpdates.filter((update) => toolNameIn(update) === ANTIGRAVITY_SUBAGENT_TOOL).map((update) => update.toolCallId));
  const callBySession = new Map<string, string>();
  for (const update of toolUpdates) {
    const session = subagentCalls.has(update.toolCallId) ? antigravitySessionNamedIn(update) : undefined;
    if (session && !callBySession.has(session)) callBySession.set(session, update.toolCallId);
  }
  return callBySession;
}

/** A child of depth 1 is started by one of the conversation's own calls, a deeper one by a call of its parent session. */
function madeByParentOf(block: ToolBlock, child: OpencodeChild) {
  if (child.depth === undefined) return true;
  return opencodeSessionOfCall(block.toolCallId) === (child.depth > 1 ? child.parentID : null);
}

/** A reply as short as "Done." can turn up inside an unrelated error message by chance. */
const SHORTEST_ERROR_ECHO = 16;

class TimelineBuilder {
  readonly blocks: TimelineBlock[] = [];
  private readonly toolBlocks = new Map<string, ToolBlock>();
  private readonly permissionBlocks = new Map<string, PermissionBlock>();
  private currentPlan: PlanBlock | null = null;
  private readonly subagentsOfThisTurn: Subagent[] = [];
  private readonly subagents: Subagent[] = [];
  private readonly toolsOfThisTurn: ToolBlock[] = [];
  private readonly subagentByOpencodeSession = new Map<string, Subagent>();
  private readonly subagentByAntigravitySession = new Map<string, Subagent>();
  private readonly takenSubagents = new Set<Subagent>();
  private readonly callsNamingASession: Set<string>;
  private readonly antigravityCallsNamingASession: Set<string>;
  private readonly commands = new UserCommandLog();
  private readonly errorsAwaitingSignIn: ErrorBlock[] = [];
  private readonly errorsAwaitingSandboxSignIn: ErrorBlock[] = [];
  private failedTurn: ErrorBlock | null = null;
  /** Text after it belongs to a later turn, so it doesn't join it. */
  private lastBlockOfEndedTurn: TimelineBlock | undefined;
  /** A turn ended and no message has begun the next, so the agent's next message begins one by itself. */
  private turnStartAwaited = false;
  private readonly streamedMessages = new StreamedMessages();
  /** What each turn began with, for the note a revert leaves. */
  private readonly messageTexts = new Map<number, string>();

  constructor(
    private readonly opencodeCallBySession: Map<string, string>,
    private readonly antigravitySessionToCall: Map<string, string>,
  ) {
    this.callsNamingASession = new Set(opencodeCallBySession.values());
    this.antigravityCallsNamingASession = new Set(antigravitySessionToCall.values());
  }

  add({ seq, at, event }: StoredEvent) {
    const origin = { key: String(seq), at };
    this.commands.apply(event);
    if (leavesFailedTurnBehind(event)) this.leaveFailedTurnBehind();
    if (startsAgentAfresh(event)) this.stopSubagentTasks();
    switch (event.type) {
      case "user-command":
        return this.push({ kind: "command", ...origin, command: this.commands.get(event.commandId)!, ...(event.authorId && { authorId: event.authorId }) });
      case "user-command-output":
      case "user-command-ended":
      case "user-command-dropped":
        return;
      case "steered-messages-returned":
        return this.dropUserBlocks(event.seqs);
      case "user-message":
        this.currentPlan = null;
        this.turnStartAwaited = false;
        this.messageTexts.set(seq, event.text);
        return this.push({
          kind: "user",
          ...origin,
          text: event.text,
          ...(event.imageIds && { imageIds: event.imageIds }),
          ...(event.authorId && { authorId: event.authorId }),
          ...(event.fromScript && { fromScript: event.fromScript }),
          ...(event.fromMirador && { fromMirador: event.fromMirador }),
          ...(event.fromPlugin && { fromPlugin: event.fromPlugin }),
          ...(event.broughtTaskId && { broughtTaskId: event.broughtTaskId }),
          ...(seq > 0 && { turnSeq: seq }),
          ...(event.checkpoint && { filesKept: true as const }),
        });
      case "files-kept": {
        const message = this.blocks.findLast((block) => block.kind === "user" && block.key === String(event.turnSeq));
        if (message?.kind === "user") message.filesKept = true;
        return;
      }
      case "revert":
        return this.push(
          noticeBlock(origin, {
            kind: "files-put-back",
            message: this.messageAt(event.toSeq),
            revert: { submodulesLeft: event.submodulesLeft, committed: event.committed },
          }),
        );
      case "turn-end":
        this.endTurn(event.stopReason);
        if (event.stopReason === "end_turn") {
          const recap = turnRecapOf(at, event);
          return recap ? this.push(noticeBlock(origin, recap)) : undefined;
        }
        return this.push(noticeBlock(origin, { kind: "turn-ended", stopReason: event.stopReason }));
      case "error": {
        this.endTurn("cancelled");
        this.dropAgentEchoOf(event);
        const block: ErrorBlock = {
          kind: "error",
          ...origin,
          message: event.message,
          ...(event.problem && { problem: event.problem }),
          ...(event.usageLimit && { usageLimit: true as const }),
          ...(event.authRequired && { authRequired: true as const }),
          ...(wantsSandboxSignIn(event.problem) && { wantsSandboxSignIn: true as const }),
        };
        if (block.authRequired) this.errorsAwaitingSignIn.push(block);
        if (block.wantsSandboxSignIn || block.authRequired) this.errorsAwaitingSandboxSignIn.push(block);
        if (offersTryAgain(event)) {
          this.leaveFailedTurnBehind();
          block.tryAgainSeq = seq;
          this.failedTurn = block;
        }
        return this.push(block);
      }
      case "login-ended":
        if (event.signedIn) this.errorsAwaitingSignIn.splice(0).forEach((block) => (block.signedInSince = true));
        return this.push(noticeBlock(origin, { kind: event.signedIn ? "signed-in" : "sign-in-unfinished" }));
      case "sandbox-sign-in-ended":
        if (event.signedIn) this.errorsAwaitingSandboxSignIn.splice(0).forEach((block) => (block.sandboxSignedInSince = true));
        return this.push(noticeBlock(origin, { kind: event.signedIn ? "sandbox-signed-in" : "sandbox-sign-in-unfinished" }));
      case "usage-limit-wait-stopped":
        return this.push(noticeBlock(origin, { kind: "usage-limit-wait-stopped" }));
      case "plan-usage-alert":
        return this.push(noticeBlock(origin, { kind: "plan-usage-alert", alert: event.alert, outcome: event.outcome, usedPercent: event.usedPercent }));
      case "job-wait-ended":
        return this.push(noticeBlock(origin, { kind: "job-wait-ended", wait: event.wait, end: event.end }));
      case "context-cleared":
        return this.push(noticeBlock(origin, { kind: "context-cleared" }));
      case "agent-reloaded":
        return this.push(noticeBlock(origin, { kind: "agent-reloaded" }));
      case "agent-process-ended":
        return;
      case "update-available": {
        const { harness, installed, latest, command } = event;
        return this.push(noticeBlock(origin, { kind: "update-available", harness, installed, latest, command }));
      }
      case "profile-changed":
        return this.push(noticeBlock(origin, { kind: "profile-changed", profileName: event.profileName, agent: event.agent, ...(event.handsOver && { handsOver: true }) }));
      case "permission": {
        const block: PermissionBlock = {
          kind: "permission",
          ...origin,
          permissionId: event.permissionId,
          toolCall: event.toolCall,
          options: event.options,
          ...(event.edits && { edits: event.edits }),
          resolved: false,
          chosenOptionId: null,
        };
        this.permissionBlocks.set(event.permissionId, block);
        return this.push(block);
      }
      case "permission-resolved": {
        const block = this.permissionBlocks.get(event.permissionId);
        if (block) Object.assign(block, { resolved: true, chosenOptionId: event.optionId });
        return;
      }
      case "acp":
        return this.addUpdate(coalescedOrigin(event.update) ?? origin, event.update, at);
    }
  }

  /** The start of the message a turn began with, which a revert's note names; a turn not loaded yet has none. */
  private messageAt(seq: number) {
    return turnTitle(this.messageTexts.get(seq) ?? "");
  }

  private addUpdate(origin: Origin, update: SessionUpdate, at: number) {
    const subagent = this.subagentOf(update, at);
    if (subagent) subagent.lastActivityAt = at;
    const into = subagent?.blocks ?? this.blocks;
    switch (update.sessionUpdate) {
      case "user_message_chunk":
        if (update.content.type === "image") return this.appendImage("user", origin, update.content, into);
        const ownWords = withoutRestartNote(withoutHandoverBrief(contentText(update.content)));
        if (!ownWords) return;
        return this.appendText("user", origin, ownWords, into);
      case "agent_message_chunk":
        if (update.content.type === "image") return this.appendImage("agent", origin, update.content, into);
        if (isInformational(update._meta)) return this.push({ kind: "info", ...origin, text: contentText(update.content) }, into);
        if (this.streamedMessages.repeats(update.messageId, contentText(update.content), coalescedIn(update)?.chunks ?? 1)) return;
        return this.appendText("agent", origin, contentText(update.content), into);
      case "agent_thought_chunk":
        return this.appendText("thought", origin, contentText(update.content), into);
      case "tool_call":
      case "tool_call_update":
        return this.upsertTool(origin, update, into);
      case "plan":
        if (subagent) return;
        if (this.currentPlan) {
          this.currentPlan.entries = update.entries;
          return;
        }
        this.currentPlan = { kind: "plan", ...origin, entries: update.entries };
        return this.push(this.currentPlan);
      case "current_mode_update":
        return this.push(noticeBlock(origin, { kind: "mode", modeId: update.currentModeId, ...modeNameIn(update._meta) }));
      case "notice":
        return this.push(agentNoticeBlock(origin, update), into);
      default:
        return;
    }
  }

  /** The subagent that made the update, when its tool call is known. */
  private subagentOf(update: SessionUpdate, at: number) {
    const { parentToolUseId } = claudeCodeMeta(update);
    if (parentToolUseId) return this.toolBlocks.get(parentToolUseId)?.subagent;
    const child = opencodeChildMeta(update);
    if (child) return this.opencodeSubagent(child, at);
    const antigravityChild = antigravityChildMeta(update);
    return antigravityChild ? this.antigravitySubagent(antigravityChild, at) : undefined;
  }

  /**
   * An Antigravity subagent's tool calls carry its conversation UUID ahead of the call's own id. The host annotates
   * them with the invoke_subagent call that started it when the transcript names it; without that, each new UUID pairs
   * with the next untaken invoke_subagent call rather than spilling into the main timeline.
   */
  private antigravitySubagent(child: AntigravityChild, at: number) {
    if (child.parentToolCallId) {
      const explicit = this.toolBlocks.get(child.parentToolCallId)?.subagent;
      if (explicit) {
        this.subagentByAntigravitySession.set(child.id, explicit);
        this.takenSubagents.add(explicit);
        return explicit;
      }
    }
    const known = this.subagentByAntigravitySession.get(child.id);
    if (known) return known;
    const subagent =
      this.antigravityCallNaming(child.id)?.subagent ?? this.likelyAntigravityCall()?.subagent ?? { blocks: [], lastActivityAt: at, turnEnded: null };
    this.subagentByAntigravitySession.set(child.id, subagent);
    this.takenSubagents.add(subagent);
    return subagent;
  }

  private antigravityCallNaming(sessionId: string) {
    const toolCallId = this.antigravitySessionToCall.get(sessionId);
    return toolCallId === undefined ? undefined : this.toolBlocks.get(toolCallId);
  }

  private likelyAntigravityCall() {
    const candidates = [...this.toolBlocks.values()].filter(
      (block) =>
        block.toolName === ANTIGRAVITY_SUBAGENT_TOOL &&
        block.subagent !== undefined &&
        !this.takenSubagents.has(block.subagent) &&
        !this.antigravityCallsNamingASession.has(block.toolCallId),
    );
    return candidates.find((block) => block.subagent!.turnEnded === null) ?? candidates[0];
  }

  private followAntigravityManageSubagents(rawInput: unknown) {
    const { Action, ConversationIds } = (rawInput ?? {}) as { Action?: unknown; ConversationIds?: unknown };
    if (Action === "kill" && Array.isArray(ConversationIds)) {
      for (const id of ConversationIds) {
        if (typeof id !== "string") continue;
        const subagent = this.subagentByAntigravitySession.get(id) ?? this.antigravityCallNaming(id)?.subagent;
        if (subagent && !subagent.ended) subagent.ended = "stopped";
      }
      return;
    }
    if (Action === "kill_all") {
      for (const block of this.toolBlocks.values()) {
        if (block.toolName === ANTIGRAVITY_SUBAGENT_TOOL && block.subagent && block.subagent.turnEnded === null && !block.subagent.ended) {
          block.subagent.ended = "stopped";
        }
      }
    }
  }

  /**
   * A child session's work goes under the call that started it. Until a call can be taken to be that one, the work is
   * held aside, where nothing shows it, rather than shown as the conversation's own.
   */
  private opencodeSubagent(child: OpencodeChild, at: number) {
    const known = this.subagentByOpencodeSession.get(child.id);
    if (known) return known;
    const subagent = this.callNaming(child.id)?.subagent ?? this.likelyCallOf(child)?.subagent ?? { blocks: [], lastActivityAt: at, turnEnded: null };
    this.subagentByOpencodeSession.set(child.id, subagent);
    this.takenSubagents.add(subagent);
    return subagent;
  }

  private callNaming(sessionId: string) {
    const toolCallId = this.opencodeCallBySession.get(sessionId);
    return toolCallId === undefined ? undefined : this.toolBlocks.get(toolCallId);
  }

  /** A call whose result names no session yet: one of the parent's that still runs and no session took, best one about the child's title. */
  private likelyCallOf(child: OpencodeChild) {
    const candidates = [...this.toolBlocks.values()].filter((block) => this.mayHaveStarted(block, child));
    return candidates.find((block) => child.title !== undefined && subagentInput(block).description === child.title) ?? candidates[0];
  }

  private mayHaveStarted(block: ToolBlock, child: OpencodeChild) {
    return (
      block.toolName === OPENCODE_SUBAGENT_TOOL &&
      block.subagent !== undefined &&
      block.endedAt === undefined &&
      !this.takenSubagents.has(block.subagent) &&
      !this.callsNamingASession.has(block.toolCallId) &&
      madeByParentOf(block, child)
    );
  }

  /** Whether the turn ended of its own accord, was stopped, or was cut short by an error: its subagents end with it. */
  private endTurn(stopReason: StopReason) {
    this.currentPlan = null;
    this.lastBlockOfEndedTurn = this.blocks.at(-1);
    this.turnStartAwaited = true;
    this.subagentsOfThisTurn.splice(0).forEach((subagent) => (subagent.turnEnded = stopReason));
    this.toolsOfThisTurn.splice(0).filter((block) => block.endedAt === undefined).forEach((block) => (block.leftUnfinished = true));
  }

  private stopSubagentTasks() {
    this.subagents.forEach(stopSubagentTask);
  }

  private dropUserBlocks(seqs: number[]) {
    const keys = new Set(seqs.map(String));
    const kept = this.blocks.filter((block) => block.kind !== "user" || !keys.has(block.key));
    this.blocks.splice(0, this.blocks.length, ...kept);
  }

  private leaveFailedTurnBehind() {
    delete this.failedTurn?.tryAgainSeq;
    this.failedTurn = null;
  }

  /**
   * Claude Code says an API error as the agent's message, and the failed prompt reports it again as an error. Its words
   * for a usage limit can also join the agent's own last words in one block, as when a background subagent's end met
   * the limit.
   */
  private dropAgentEchoOf({ message, usageLimit }: { message: string; usageLimit?: object }) {
    const last = this.blocks.at(-1);
    if (last?.kind !== "agent") return;
    const echo = last.text.trim();
    if ((echo.length >= SHORTEST_ERROR_ECHO || echo.startsWith("⚠ ")) && message.includes(echo)) {
      this.blocks.pop();
      return;
    }
    const banner = message.trim();
    const text = last.text.trimEnd();
    const stripsSuffix = (usageLimit && banner.length >= SHORTEST_ERROR_ECHO) || (banner.startsWith("⚠ ") && (text === banner || text.endsWith(`\n${banner}`)));
    if (stripsSuffix && text.endsWith(banner)) last.text = text.slice(0, -banner.length);
  }

  private appendText(kind: TextBlockKind, origin: Origin, text: string, into: TimelineBlock[]) {
    const last = into.at(-1);
    if (last && last.kind === kind && last !== this.lastBlockOfEndedTurn) {
      last.text += text;
      return;
    }
    this.push({ kind, ...origin, text, ...this.turnStartIfAwaited(kind, into) }, into);
  }

  private appendImage(kind: "user" | "agent", origin: Origin, image: ImageContent, into: TimelineBlock[]) {
    const last = into.at(-1);
    if (last && last.kind === kind && last !== this.lastBlockOfEndedTurn) {
      last.images = [...(last.images ?? []), image];
      return;
    }
    this.push({ kind, ...origin, text: "", images: [image], ...this.turnStartIfAwaited(kind, into) }, into);
  }

  private turnStartIfAwaited(kind: TextBlockKind, into: TimelineBlock[]): { startsTurn?: true } {
    if (kind !== "agent" || into !== this.blocks || !this.turnStartAwaited) return {};
    this.turnStartAwaited = false;
    return { startsTurn: true };
  }

  private upsertTool(origin: Origin, update: ToolUpdate, into: TimelineBlock[]) {
    const existing = this.toolBlocks.get(update.toolCallId);
    const ends = update.status === "completed" || update.status === "failed";
    const { toolName, launchedInBackground, subagentTaskStatus } = claudeCodeMeta(update);
    const title = ownTitle(update);
    const name = toolName ?? toolNameIn(update, title);
    const background = launchedInBackground || askedForBackground(update.rawInput) || name === ANTIGRAVITY_SUBAGENT_TOOL;
    const terminal = terminalMeta(update);
    if (existing) {
      if (name) this.name(existing, name, origin.at);
      if (background) existing.launchedInBackground = true;
      if (title) existing.title = title;
      if (update.kind) existing.toolKind = kindOf(update);
      if (update.status) existing.status = update.status;
      if (ends) existing.endedAt = origin.at;
      if (update.content) existing.content = update.content;
      if (update.locations) existing.locations = update.locations;
      if (update.rawInput !== undefined) existing.rawInput = update.rawInput;
      if (update.rawOutput !== undefined) existing.rawOutput = update.rawOutput;
      if (terminal.output) existing.terminalOutput = (existing.terminalOutput ?? "") + terminal.output;
      if (terminal.exitCode !== undefined) existing.terminalExitCode = terminal.exitCode;
      if (existing.subagent && subagentTaskStatus) followSubagentTask(existing.subagent, subagentTaskStatus);
      if (existing.toolName === ANTIGRAVITY_MANAGE_SUBAGENTS_TOOL && update.status === "completed") this.followAntigravityManageSubagents(existing.rawInput);
      return;
    }
    // A subagent's task can be reported where its tool call isn't in the log, hidden with a keep-alive, or isn't loaded.
    if (subagentTaskStatus) return;
    const block: ToolBlock = {
      kind: "tool",
      ...origin,
      toolCallId: update.toolCallId,
      title: title ?? "Tool call",
      toolKind: kindOf(update),
      status: update.status,
      content: update.content ?? [],
      locations: update.locations ?? [],
      rawInput: update.rawInput,
      rawOutput: update.rawOutput,
      ...(terminal.output && { terminalOutput: terminal.output }),
      ...(terminal.exitCode !== undefined && { terminalExitCode: terminal.exitCode }),
      ...(ends && { endedAt: origin.at }),
      ...(background && { launchedInBackground: true }),
    };
    if (name) this.name(block, name, origin.at);
    if (block.toolName === ANTIGRAVITY_MANAGE_SUBAGENTS_TOOL && update.status === "completed") this.followAntigravityManageSubagents(block.rawInput);
    this.toolBlocks.set(update.toolCallId, block);
    this.toolsOfThisTurn.push(block);
    this.push(block, into);
  }

  /** The name may come with a later update of the call; a subagent's work gathers under its call from then on. */
  private name(block: ToolBlock, toolName: string, at: number) {
    block.toolName = toolName;
    if (!SUBAGENT_TOOLS.has(toolName) || block.subagent) return;
    block.subagent = { blocks: [], lastActivityAt: at, turnEnded: null };
    this.subagentsOfThisTurn.push(block.subagent);
    this.subagents.push(block.subagent);
  }

  private push(block: TimelineBlock, into = this.blocks) {
    into.push(block);
  }
}

/**
 * A notice as a block of its own. Hook output arrives with its "<Hook> says:" prefix on every line, which the block
 * says once, in its title, so the lines themselves read as the hook said them.
 */
function agentNoticeBlock(origin: Origin, update: Notice): AgentNoticeBlock {
  const hook = hookNoticeIn(update.title, update.description);
  const description = hook ? hook.lines.join("\n") : update.description;
  return {
    kind: "agent-notice",
    ...origin,
    severity: update.severity,
    title: hook ? `${hook.hook} hook` : update.title,
    ...(description ? { description } : {}),
  };
}

const coalescedOrigin = (update: SessionUpdate): Origin | null => {
  const coalesced = "_meta" in update ? coalescedIn(update) : null;
  return coalesced && { key: String(coalesced.firstSeq), at: coalesced.firstAt };
};

/** The newest plan the agent itself made, not one of its subagents'; a plan it emptied leaves the one before it standing. */
export function latestPlan(events: StoredEvent[]): PlanEntry[] | null {
  const update = events.findLast(({ event }) => {
    if (event.type !== "acp" || event.update.sessionUpdate !== "plan") return false;
    return (
      event.update.entries.length > 0 &&
      !claudeCodeMeta(event.update).parentToolUseId &&
      !opencodeChildMeta(event.update) &&
      !antigravityChildMeta(event.update)
    );
  });
  return update?.event.type === "acp" && update.event.update.sessionUpdate === "plan" ? update.event.update.entries : null;
}

export function buildTimeline(events: StoredEvent[]): TimelineBlock[] {
  const builder = new TimelineBuilder(opencodeCallBySession(events), antigravityCallBySession(events));
  events.forEach((event) => builder.add(event));
  return builder.blocks;
}

const startsAgentAfresh = (event: ConversationEvent) =>
  event.type === "agent-process-ended" ||
  event.type === "context-cleared" ||
  event.type === "agent-reloaded" ||
  event.type === "profile-changed" ||
  (event.type === "turn-end" && event.cutShortByRestart === true);

/**
 * Whether the log shows a subagent's task left running: its last reported status is "running", and no restart of the
 * agent, nor a turn a restart cut short, has ended it since. One pass over the events, cheaper than buildTimeline.
 */
export function subagentTaskLeftRunning(events: StoredEvent[]): boolean {
  const statusOf = new Map<string, string>();
  for (const { event } of events) {
    if (startsAgentAfresh(event)) statusOf.clear();
    else if (event.type === "acp" && event.update.sessionUpdate === "tool_call_update") {
      const { subagentTaskStatus } = claudeCodeMeta(event.update);
      if (subagentTaskStatus === "running" || (subagentTaskStatus && isSubagentTaskEnd(subagentTaskStatus))) statusOf.set(event.update.toolCallId, subagentTaskStatus);
    }
  }
  return [...statusOf.values()].includes("running");
}

/**
 * The timeline of events that differ from the previous ones only by more text streamed into the last event, as
 * withStreamedEvent joins a chunk to the reply or thinking before it: the previous timeline with its last block
 * carrying the added text, every other block the very same, so their rendered entries are kept. Null for any other
 * change, which needs buildTimeline.
 */
export function timelineWithStreamedText(previous: { events: StoredEvent[]; timeline: TimelineBlock[] }, events: StoredEvent[]): TimelineBlock[] | null {
  const added = textAddedToLastEvent(previous.events, events);
  const last = previous.timeline.at(-1);
  if (added === null || !last || last.kind !== added.kind || !last.text.endsWith(added.before)) return null;
  return [...previous.timeline.slice(0, -1), { ...last, text: last.text + added.text }];
}

function textAddedToLastEvent(before: StoredEvent[], after: StoredEvent[]): { kind: "agent" | "thought"; before: string; text: string } | null {
  const [lastBefore, lastAfter] = [before.at(-1), after.at(-1)];
  if (!lastBefore || !lastAfter || before.length !== after.length || !before.every((stored, index) => index === before.length - 1 || stored === after[index])) return null;
  const [chunkBefore, chunkAfter] = [coalescibleChunk(lastBefore), coalescibleChunk(lastAfter)];
  if (!chunkBefore || !chunkAfter || chunkAfter.update.sessionUpdate === "user_message_chunk" || !sameMessage(asFirstChunk(chunkBefore.update), asFirstChunk(chunkAfter.update))) return null;
  if (
    claudeCodeMeta(chunkAfter.update).parentToolUseId ||
    opencodeChildMeta(chunkAfter.update) ||
    antigravityChildMeta(chunkAfter.update) ||
    !chunkAfter.text.startsWith(chunkBefore.text)
  )
    return null;
  const kind = chunkAfter.update.sessionUpdate === "agent_message_chunk" ? "agent" : "thought";
  return { kind, before: chunkBefore.text, text: chunkAfter.text.slice(chunkBefore.text.length) };
}

type MessageChunk = Extract<SessionUpdate, { sessionUpdate: "user_message_chunk" | "agent_message_chunk" | "agent_thought_chunk" }>;

/** Streamed text of a user message, reply or thinking, which may go out together with the chunks before it. */
function coalescibleChunk({ event }: StoredEvent): { update: MessageChunk; text: string } | null {
  if (event.type !== "acp") return null;
  const { update } = event;
  if (update.sessionUpdate !== "user_message_chunk" && update.sessionUpdate !== "agent_message_chunk" && update.sessionUpdate !== "agent_thought_chunk") return null;
  return update.content.type === "text" && !isInformational(update._meta) ? { update, text: update.content.text } : null;
}

/** A chunk of the reply that the timeline checks for a repeat of the whole message. */
function countedChunk({ event }: StoredEvent): { messageId: string; text: string } | null {
  if (event.type !== "acp" || event.update.sessionUpdate !== "agent_message_chunk") return null;
  const { messageId, content, _meta } = event.update;
  return messageId && content.type !== "image" && !isInformational(_meta) ? { messageId, text: contentText(content) } : null;
}

const sameMessage = (update: MessageChunk, other: MessageChunk) =>
  update.sessionUpdate === other.sessionUpdate &&
  update.messageId === other.messageId &&
  (update._meta === other._meta || JSON.stringify(update._meta ?? null) === JSON.stringify(other._meta ?? null));

/** Whether two chunks are of one message, however many chunks either already joins. */
export const ofOneMessage = (update: MessageChunk, other: MessageChunk) => sameMessage(asFirstChunk(update), asFirstChunk(other));

/** Consecutive chunks of one message, with nothing between them, that go out as one. */
class ChunkRun {
  private readonly texts: string[];
  private length: number;
  private chunks: number;
  private last: StoredEvent;

  constructor(
    private readonly first: StoredEvent,
    private readonly update: MessageChunk,
    text: string,
    private readonly streamedBefore: Streamed | null,
  ) {
    this.texts = [text];
    this.length = text.length;
    this.chunks = chunksIn(first);
    this.last = first;
  }

  /** The timeline would read the run as a repeat of the whole message if it came to hold just that. */
  takes(update: MessageChunk, text: string) {
    return ofOneMessage(update, this.update) && !this.wouldRepeatWhole(text);
  }

  private wouldRepeatWhole(text: string) {
    if (!this.streamedBefore || this.length + text.length !== this.streamedBefore.text.length) return false;
    return repeatsWhole(this.streamedBefore, this.texts.join("") + text);
  }

  add(stored: StoredEvent, text: string) {
    this.texts.push(text);
    this.length += text.length;
    this.chunks += chunksIn(stored);
    this.last = stored;
  }

  /** Under the last chunk's number, so a phone that asks for what came after it gets none of them again. */
  asEvent(): StoredEvent {
    if (this.texts.length === 1) return this.first;
    const joinedBefore = coalescedIn(this.update);
    const coalesced: Coalesced = { chunks: this.chunks, firstSeq: joinedBefore?.firstSeq ?? this.first.seq, firstAt: joinedBefore?.firstAt ?? this.first.at };
    const content = { ...(this.update.content as Extract<ContentBlock, { type: "text" }>), text: this.texts.join("") };
    return { seq: this.last.seq, at: this.last.at, event: { type: "acp", update: { ...this.update, content, _meta: { ...this.update._meta, [COALESCED_KEY]: coalesced } } } };
  }
}

/**
 * Agents stream their replies and thinking a few words per chunk, each stored as an event of its own; a long
 * conversation holds hundreds of thousands. Sent as one chunk per message, its history is a fraction of the size, and
 * its timeline the same. When `events` begin mid-turn, pass the turn's earlier events as `prior` so repeat detection
 * matches what a reader holding those earlier events will see. Chunks already joined join on as the chunks they hold.
 */
export function withChunksCoalesced(events: StoredEvent[], prior: StoredEvent[] = []): StoredEvent[] {
  const coalesced: StoredEvent[] = [];
  const streamed = new StreamedMessages();
  for (const stored of prior) {
    const counted = countedChunk(stored);
    if (counted) streamed.repeats(counted.messageId, counted.text, chunksIn(stored));
  }
  let run: ChunkRun | null = null;
  const endRun = () => {
    if (run) coalesced.push(run.asEvent());
    run = null;
  };
  for (const stored of events) {
    const counted = countedChunk(stored);
    const streamedBefore = counted && streamed.soFar(counted.messageId);
    const chunk = coalescibleChunk(stored);
    const repeat = counted !== null && streamed.repeats(counted.messageId, counted.text, chunksIn(stored));
    if (!chunk || repeat) {
      endRun();
      coalesced.push(stored);
    } else if (run?.takes(chunk.update, chunk.text)) {
      run.add(stored, chunk.text);
    } else {
      endRun();
      run = new ChunkRun(stored, chunk.update, chunk.text, streamedBefore);
    }
  }
  endRun();
  return coalesced;
}

/**
 * The events with one more that streamed in, its chunk joined to the chunks before it as withChunksCoalesced joins
 * them, so a conversation followed for hours holds one event per message rather than one per chunk.
 */
export function withStreamedEvent(events: StoredEvent[], stored: StoredEvent): StoredEvent[] {
  const joined = joinedToLastRun(events, stored);
  return joined ? [...events.slice(0, -1), joined] : [...events, stored];
}

function joinedToLastRun(events: StoredEvent[], stored: StoredEvent): StoredEvent | null {
  const last = events.at(-1);
  const chunk = coalescibleChunk(stored);
  const run = last && coalescibleChunk(last);
  if (!last || !chunk || !run || !ofOneMessage(chunk.update, run.update)) return null;
  const counted = countedChunk(stored);
  if (counted && !joinsWithoutRepeating(events, counted.messageId, run.text + chunk.text, counted.text)) return null;
  const coalesced = coalescedIn(run.update);
  const joinedRun: Coalesced = { chunks: (coalesced?.chunks ?? 1) + chunksIn(stored), firstSeq: coalesced?.firstSeq ?? last.seq, firstAt: coalesced?.firstAt ?? last.at };
  const content = { ...(run.update.content as Extract<ContentBlock, { type: "text" }>), text: run.text + chunk.text };
  return { seq: stored.seq, at: stored.at, event: { type: "acp", update: { ...run.update, content, _meta: { ...run.update._meta, [COALESCED_KEY]: joinedRun } } } };
}

/** A joined run's update as its first chunk had it, which the chunks after it are compared with. */
function asFirstChunk(update: MessageChunk): MessageChunk {
  if (!coalescedIn(update)) return update;
  const { [COALESCED_KEY]: _, ...meta } = update._meta!;
  return { ...update, _meta: Object.keys(meta).length > 0 ? meta : undefined };
}

/**
 * Whether withChunksCoalesced would have kept the last event's run going with this chunk: the run is not a lone repeat
 * of the message, the chunk doesn't repeat all of it, and the run would not come to hold just what streamed before it.
 */
function joinsWithoutRepeating(events: StoredEvent[], messageId: string, joinedText: string, text: string) {
  const streamed = new StreamedMessages();
  const replay = (stored: StoredEvent) => {
    const counted = countedChunk(stored);
    return counted?.messageId === messageId && streamed.repeats(messageId, counted.text, chunksIn(stored));
  };
  for (let index = 0; index < events.length - 1; index++) replay(events[index]!);
  const beforeRun = streamed.soFar(messageId);
  if (replay(events.at(-1)!)) return false;
  const runWouldRepeatWhole = joinedText.length === beforeRun.text.length && repeatsWhole(beforeRun, joinedText);
  return !repeatsWhole(streamed.soFar(messageId), text) && !runWouldRepeatWhole;
}

const chunksIn = ({ event }: StoredEvent) => (event.type === "acp" ? (coalescedIn(event.update)?.chunks ?? 1) : 1);
