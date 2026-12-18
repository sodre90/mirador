import type { PluginCanvasItem, TurnUsage } from "./model.ts";

/**
 * Where a plugin's item shows: among the canvas's pages, or in the tab beside the canvas that holds the agent's plan,
 * above the plan, where the newest one the user hasn't dismissed is the one shown.
 */
export type PluginItemPlacement = "page" | "tab";

export const pluginItemPlacements: PluginItemPlacement[] = ["page", "tab"];

/** Where an item that opens with room goes: the canvas pane full screen, over the chat, or beside it. */
export type ItemRoom = "fullscreen" | "beside";

export const itemRooms: ItemRoom[] = ["fullscreen", "beside"];

/** How a plugin's tool is named, which is also all Claude Code's comma- and space-separated --allowedTools may take of it. */
export const PLUGIN_TOOL_NAME = /^[a-z][a-z0-9_]*$/;

/** A kind of item a plugin's canvas view draws. */
export interface PluginItemType<Data = unknown> {
  /** A character or two, for the canvas's list of pages and its header. */
  icon: string;
  placement: PluginItemPlacement;
  /** An item in the tab: how far along it is in a few characters, e.g. "3/5", for the tab's toggle. */
  count?(data: Data): string;
  /** What came of the item in a few words, such as a review's verdict, shown beside its title in the canvas's bar and list. */
  outcome?(data: Data): string | undefined;
  /**
   * A new item takes room and shows the canvas if it was hidden: full screen, or with `setting`, where that setting of
   * the plugin's says, whose choices are the rooms, "fullscreen" and "beside" the chat.
   */
  opensWithRoom?: boolean | { setting: string };
  /**
   * The item's data as the canvas lists it, e.g. without a run of the plugin's that Mirador's restart cut short, which
   * the plugin's host code would otherwise still show as running.
   */
  listed?(item: PluginItem<Data>): Data;
}

/** An item a plugin published in a conversation's canvas, as its host code sees it. */
export interface PluginItem<Data = unknown> {
  id: string;
  type: string;
  title: string;
  data: Data;
  createdAt: number;
  /** The user took it out of the tab. */
  dismissed: boolean;
  /** When the agent last changed it in place, from a tool; null until it does. */
  agentEditedAt: number | null;
}

/** A plugin's item as its host code and its view see it, without what only Mirador keeps. */
export const pluginItemOf = (item: PluginCanvasItem): PluginItem => ({
  id: item.id,
  type: item.type,
  title: item.title,
  data: item.data,
  createdAt: item.createdAt,
  dismissed: item.dismissed ?? false,
  agentEditedAt: item.agentEditedAt ?? null,
});

/** A time read from plain words, and the words after it. */
export interface TimeInWords {
  at: Date;
  rest: string;
}

/** Times in plain words, read as Mirador's /remind reads them. Plugin API 25 brought them. */
export interface ReadsTimes {
  /**
   * The time a phrase starts with, such as "9", "tomorrow 9", "mon", "fri 14:30", "3h" or "in 30 min", and the words
   * after it; null when it names no time still ahead. The words are English only. Without a time, "morning",
   * "tomorrow", a weekday and "next week" mean the user's morning; "today" and "tonight" mean 18:00.
   */
  readTime(text: string, now?: Date): TimeInWords | null;
  /** When the user's morning starts, in minutes after midnight, as their reminders take it. */
  morningMinutes(): number;
}

/** The conversation a plugin's code runs for, and its items in the canvas there. */
export interface CanvasPluginContext<Data = unknown> extends ReadsTimes {
  conversationId: string;
  /** The workspace the conversation works in: its id, name and project folder (not a worktree's). Plugin API 14 brought it. */
  workspace: PluginWorkspace;
  /** The plugin's items in the conversation, oldest first. */
  items(): PluginItem<Data>[];
  /** Changes one of them in place. Made while a tool runs for the agent, it is the agent's change, and the tab's toggle flashes for it. */
  change(itemId: string, change: { title?: string; data?: Data }): PluginItem<Data>;
  /** What the plugin keeps across conversations and restarts, such as how its views were laid out; values are JSON. */
  storage: CanvasPluginStorage;
  /**
   * What the conversation chose for one of the plugin's profile settings in its header, else what its profile set, else
   * the default; for a setting whose choices are the profiles, that profile's name. Null for none, or for a profile since deleted.
   */
  profileSetting(id: string): string | null;
  /** Mirador's profiles, for the plugin to offer a choice of them, as a form it shows might. Plugin API 13 brought it. */
  profiles(): PluginProfile[];
  /**
   * The tokens and cost of a conversation this plugin's tool or action started from this conversation, so far. Throws
   * for a conversation this plugin didn't start from this one. Plugin API 14 brought it.
   */
  usageOf(conversationId: string): ConversationUsage;
  /** The conversation's turns, and its profile's, as Mirador recorded them. Plugin API 22 brought it. */
  usageHistory: UsageHistory;
}

export interface CanvasPluginStorage {
  get(key: string): unknown;
  /** Undefined takes the key out. */
  set(key: string, value: unknown): void;
}

export interface CanvasActionContext<Data = unknown> extends CanvasPluginContext<Data> {
  /** Sends the agent a message, as if the user wrote it; `afterTurn` keeps it queued until the agent's turn ends. */
  prompt(text: string, options?: { afterTurn?: boolean }): Promise<void>;
  /**
   * Opens a file, by its absolute path, at a line in the editor Settings name, on the host's computer. The plugin decides
   * which files its view may open. Throws, saying what would work, when the editor is not found.
   */
  openInEditor(file: string, line: number): void;
  /**
   * Stops the turn of a conversation this plugin's tool or action started from this conversation, as the user's Stop
   * would; its `replied` then hears it end as "stopped", and no job it left running wakes it any more. Resolves doing
   * nothing for one whose work already ended or that no longer exists. Throws for a conversation this plugin didn't start
   * from this one. Plugin API 10 brought it.
   */
  stopConversation(conversationId: string): Promise<void>;
  /**
   * Deletes a conversation this plugin's tool or action started from this conversation, as the user's delete does:
   * its turn stops, and its worktree goes once no other conversation works there, uncommitted work and all, with its
   * branch even when that holds commits the workspace's branch lacks; keep what you need of the work first. Resolves
   * doing nothing for one already gone. Throws for a conversation this plugin didn't start from this one. Plugin API 16
   * brought it.
   */
  deleteStarted(conversationId: string): Promise<void>;
  /**
   * As a tool's `startConversation`, for what the user does in the item's view, such as a form that starts the work. The
   * plugin's `replied` hears when that conversation ends its work. Plugin API 13 brought it.
   */
  startConversation(start: ConversationStart): Promise<StartedConversation>;
  /**
   * Sends a conversation this plugin's tool or action started from this conversation a message, shown as the plugin's:
   * it starts that conversation's next turn, or waits for the turn it is in to end. `replied` heard its work end
   * already, so the plugin hears this turn end through `activity`, as "turn-ended". Throws for a conversation this
   * plugin didn't start from this one. Plugin API 14 brought it.
   */
  promptStarted(conversationId: string, text: string): Promise<void>;
}

export interface CanvasToolContext<Data = unknown> extends CanvasPluginContext<Data> {
  /** Who called the tool: the agent, or the user from the slash menu, for a tool with a `command`. */
  caller: ToolCaller;
  /** Shows a new item, of one of the plugin's types, in the canvas. */
  publish(item: { type: string; title: string; data: Data }): PluginItem<Data>;
  /** Sends the agent a message, as if the user wrote it; `afterTurn` keeps it queued until the agent's turn ends. */
  prompt(text: string, options?: { afterTurn?: boolean }): Promise<void>;
  /**
   * Starts a conversation in this one's workspace on the profile of that name, with `prompt` as its first message, and
   * bypassing permissions if this one does; it shows above this one's composer and under it in the sidebar, and the
   * plugin's `replied` hears when it ends its work. Throws, naming the profiles there are, when none has that name, and
   * when a plugin's tool started this conversation, which keeps to one level of them.
   */
  startConversation(start: ConversationStart): Promise<StartedConversation>;
  /**
   * Stops the turn of a conversation this plugin's tool or action started from this conversation, as the user's Stop
   * would; its `replied` then hears it end as "stopped", and no job it left running wakes it any more. Resolves doing
   * nothing for one whose work already ended or that no longer exists. Throws for a conversation this plugin didn't start
   * from this one. Plugin API 10 brought it.
   */
  stopConversation(conversationId: string): Promise<void>;
  /**
   * Deletes a conversation this plugin's tool or action started from this conversation, as the user's delete does:
   * its turn stops, and its worktree goes once no other conversation works there, uncommitted work and all, with its
   * branch even when that holds commits the workspace's branch lacks; keep what you need of the work first. Resolves
   * doing nothing for one already gone. Throws for a conversation this plugin didn't start from this one. Plugin API 16
   * brought it.
   */
  deleteStarted(conversationId: string): Promise<void>;
}

/** A conversation a plugin's tool or action starts from the conversation it runs for. */
export interface ConversationStart extends ConversationChoices {
  profile: string;
  prompt: string;
  /**
   * The conversation's title, its first line cut to 60 characters, kept as one the user typed is: neither the first
   * message nor the agent renames it, while the user still can. Without one, or with a blank one, the first line of
   * `prompt` titles it, and the agent may rename it later. Plugin API 8 brought it.
   */
  title?: string;
  /**
   * "own": it works in a new git worktree of its own, on a new branch from what the workspace has checked out, rather
   * than where this conversation works; its first message waits until the worktree is made, one that can't be made
   * ends its work as failed, and one stopped meanwhile ends as stopped without starting. Throws when the workspace's
   * folder isn't in a git repository with a commit. Plugin API 12 brought it. `{ from }` works as "own", but the new
   * branch starts at that commit of the workspace's repository (a commit hash, branch or tag) rather than at what the
   * workspace has checked out. It throws, naming the commit, when the repository has no such commit. Plugin API 14
   * brought it.
   */
  worktree?: "own" | { from: string };
}

/**
 * What a plugin chooses for a conversation it starts, over its profile's choices. The model goes first, so the profile's
 * effort, and then `effort`, apply to the model chosen. Its first message waits until the agent has taken them, for up
 * to two minutes; an agent that hasn't answered by then shows the user so in that conversation. One the agent doesn't
 * offer leaves the agent's own and shows the user why there too, rather than throw: what an agent offers is known only
 * once its session has started. Plugin API 8 brought them.
 */
export interface ConversationChoices {
  /** A model, by id or name, matched to the agent's models as Mirador matches them, e.g. "opus"; skipped on an agent that offers none. */
  model?: string;
  /** An effort the conversation's model offers, e.g. "high"; skipped on a model that has no effort, such as Claude's Haiku. */
  effort?: string;
}

export interface StartedConversation {
  id: string;
  /** The profile's name as Mirador has it. */
  profile: string;
  /** The git worktree it works in, when it works in one: its folder, absolute, and its branch. Plugin API 12 brought it. */
  worktree?: { folder: string; branch: string };
}

/**
 * The model a conversation ran on, by its id and the name Mirador shows for it, and its effort as the agent has it,
 * null when the model has none.
 */
export interface RanOn {
  model: { id: string; name: string };
  effort: string | null;
}

/**
 * The agent's last message in the turn, null when it said nothing in words; `ended` says how the turn ended. `ranOn`,
 * which plugin API 8 brought, is what the conversation ran on: the model that answered last, where the agent says so, as
 * Claude Code does; otherwise the one chosen in the conversation, or the model Claude Code's default stands for. It is
 * absent when the agent named no model, and when the turn stopped or failed before the agent answered anything.
 */
export interface ConversationReply {
  text: string | null;
  ended: "finished" | "stopped" | "failed";
  ranOn?: RanOn;
}

/** The tokens a conversation's turns took, summed, and its cost where its agent reports one. */
export interface ConversationUsage {
  inputTokens: number;
  outputTokens: number;
  cachedReadTokens: number;
  cachedWriteTokens: number;
  /** What the agent last reported the whole conversation cost, such as Claude Code does; null when it reports none. */
  cost: { amount: number; currency: string } | null;
  /** The turns that reported tokens. */
  turns: number;
}

/** How a conversation was started: a normal chat, an agent in a room, a plugin-delegated chat, or a side chat. Plugin API 29 brought it. */
export type ConversationKind = "normal" | "room" | "delegated" | "side-chat";

/** One turn of a conversation, as Mirador recorded it as the turn ended. Plugin API 22 brought it. */
export interface TurnSample {
  conversationId: string;
  /** When the prompt went to the agent; null for a turn that failed before that. */
  startedAt: number | null;
  endedAt: number;
  model: string | null;
  /** The tokens of the turn's own model requests, not its subagents', as the agent reported them; null when it reported none, as for a turn the user stopped. */
  tokens: TurnUsage | null;
  /** The turn's own tool calls, not its subagents': about one model request each. */
  toolCalls: number | null;
  /** The context the agent last reported by the turn's end. */
  context: { used: number; size: number } | null;
  /** What the agent last reported the whole conversation cost by the turn's end; a turn's own cost is the change since the turn before. */
  costSoFar: { amount: number; currency: string } | null;
  /** Normal chat, room agent, delegated chat or side chat. Plugin API 29 brought it. */
  conversationKind?: ConversationKind;
  /** How the turn ended, e.g. "end_turn", "cancelled" or "error". Plugin API 29 brought it. */
  endedBy?: string;
}

/** One request the main thread of a Claude Code conversation made to its model, as Claude Code's transcript of it tells. Plugin API 26 brought it. */
export interface ModelRequestSample {
  conversationId: string;
  /** When the request went out: when the message or tool result it answers was written. */
  startedAt: number;
  model: string;
  inputTokens: number;
  cachedReadTokens: number;
  /** What the request wrote to the prompt cache, by how long it stays there. */
  cachedWriteTokens: { fiveMinutes: number; oneHour: number };
  outputTokens: number;
  /** Mirador sent it to keep the prompt cache warm while the user was away, as the profile's setting asks. */
  keptWarm: boolean;
}

/** Which plan usage window a quota sample belongs to. Plugin API 29 brought it. */
export type PlanQuotaWindowKind = "five-hour" | "seven-day";

/** One recorded observation of a profile's plan usage limit, kept for eight days. Plugin API 29 brought it. */
export interface PlanQuotaSample {
  window: PlanQuotaWindowKind;
  /** Model group name for agents with per-group quotas (such as Antigravity); omitted for single-bucket plans. */
  group?: string;
  usedPercent: number;
  resetsAt: number | null;
  at: number;
}

/** The latest known usage limits of a profile (or one model group of an Antigravity profile). Plugin API 29 brought it. */
export interface CurrentPlanLimits {
  group?: string;
  models?: string[];
  fiveHour: { usedPercent: number; resetsAt: number | null; reportedAt: number } | null;
  sevenDay: { usedPercent: number; resetsAt: number | null; reportedAt: number } | null;
}

/** Tool activity aggregated inside one turn of a conversation, for spotting what bloated its context. Plugin API 29 brought it. */
export interface ConversationToolBloat {
  tool: string;
  kind: string;
  calls: number;
  failed: number;
  outputChars: number;
  durationMs: number;
}

/** One turn in a conversation's detailed breakdown. Plugin API 29 brought it. */
export interface ConversationTurnDetail extends TurnSample {
  /** Start of the user's message that began the turn, with secrets masked; null when none was recorded. */
  promptPreview: string | null;
  /** The tools called during this turn, ranked by output size and call count. */
  topTools: ConversationToolBloat[];
}

/** What a conversation's subagents spent together, where Mirador can read them (Claude Code). Plugin API 29 brought it. */
export interface ConversationSubagentSummary {
  count: number;
  inputTokens: number;
  outputTokens: number;
  cachedReadTokens: number;
  cachedWriteTokens: number;
}

/** Detailed usage breakdown of one conversation, for per-conversation inspection. Plugin API 29 brought it. */
export interface ConversationUsageDetail {
  conversationId: string;
  title: string;
  workspaceId: string;
  workspaceName: string;
  agent: string;
  profileId: string | null;
  profileName: string | null;
  kind: ConversationKind;
  createdAt: number;
  keepCacheWarm: boolean;
  freeModel: boolean;
  canCompact: boolean;
  turns: ConversationTurnDetail[];
  subagents: ConversationSubagentSummary;
  requests: ModelRequestSample[];
  realSpend: ConversationSpend | null;
}

/** One conversation summarized in a usage overview. Plugin API 29 brought it. */
export interface UsageConversationSummary {
  id: string;
  title: string;
  workspaceId: string;
  workspaceName: string;
  profileId: string | null;
  profileName: string | null;
  agent: string;
  kind: ConversationKind;
  lastActivityAt: number;
  turns: number;
  toolCalls: number;
  context: { used: number; size: number } | null;
  tokens: TurnUsage;
  reportedCost: { amount: number; currency: string } | null;
  keepCacheWarm: boolean;
  freeModel: boolean;
}

/** One profile summarized in a usage overview, with its current limits and recorded quota samples. Plugin API 29 brought it. */
export interface UsageProfileOverview {
  id: string | null;
  name: string;
  agent: string;
  keepCacheWarm: boolean;
  freeModel: boolean;
  /** One entry for single-bucket plans (Claude Code, Codex); one per model group for Antigravity; empty when unknown. */
  currentPlanLimits: CurrentPlanLimits[];
  planLimitSamples: PlanQuotaSample[];
}

/** A turn sample tagged with its profile and workspace for cross-profile overviews. Plugin API 29 brought it. */
export interface OverviewTurnSample extends TurnSample {
  profileId: string | null;
  workspaceId: string;
  /** This turn's own reported cost delta, exact across window boundaries and null when prior unpriced turns make the first cumulative reading unreliable. */
  costDelta?: { amount: number; currency: string } | null;
}

/** Cross-profile usage snapshot for a plugin's own window, covering only profiles where the plugin is enabled. Plugin API 29 brought it. */
export interface UsageOverview {
  since: number;
  profiles: UsageProfileOverview[];
  workspaces: { id: string; name: string }[];
  conversations: UsageConversationSummary[];
  turns: OverviewTurnSample[];
}

/** Filters for Mirador's built-in usage_stats report when read by a plugin window. Plugin API 29 brought it. */
export interface UsageStatsQuery {
  since?: string;
  until?: string;
  workspace?: string;
  profile?: string;
  tool?: string;
  compare?: boolean;
}

/** Usage data a plugin's own window can read across enabled profiles. Plugin API 29 brought it. */
export interface PluginUsageAccess {
  overview(since: number): UsageOverview;
  profileRequests(profileId: string | null, since: number): Promise<ModelRequestSample[]>;
  conversationDetail(conversationId: string): Promise<ConversationUsageDetail | null>;
  stats(query?: UsageStatsQuery): Promise<unknown>;
}

/** A conversation's turns as Mirador recorded them, oldest first, for what a plugin tells of how they spend tokens. Plugin API 22 brought it. */
export interface UsageHistory {
  /** The conversation's turns that ended at or after `since`, in epoch milliseconds; all of them without it. */
  turns(since?: number): TurnSample[];
  /** The turns that ended at or after `since` in every conversation on the conversation's profile: what its plan's usage limits count. */
  profileTurns(since: number): TurnSample[];
  /**
   * The model requests of the conversation's main thread that started at or after `since`, oldest first, as far back as
   * eight days; none for an agent other than Claude Code. Plugin API 26 brought it.
   */
  requests(since?: number): Promise<ModelRequestSample[]>;
  /** The same for every conversation on the conversation's profile with a turn that ended at or after `since`. Plugin API 26 brought it. */
  profileRequests(since: number): Promise<ModelRequestSample[]>;
  /** Recorded plan usage-limit samples for this conversation's profile since `since`, oldest first. Plugin API 29 brought it. */
  planLimits(since: number): PlanQuotaSample[];
  /** Detailed turn, tool-bloat, subagent and spend breakdown of this conversation. Plugin API 29 brought it. */
  conversationDetail(): Promise<ConversationUsageDetail | null>;
  /** Profile-level hints about this conversation's profile (`keepCacheWarm`, `freeModel`). Plugin API 29 brought it. */
  profileInfo(): { id: string | null; name: string | null; agent: string; keepCacheWarm: boolean; freeModel: boolean } | null;
}

/**
 * Something that happened in a conversation, for a plugin's `activity`: the user sent a message, the agent's turn began
 * or ended, or one of its tool calls began or ended. It carries no message text and no tool arguments.
 */
export type PluginActivity =
  | { kind: "user-message" }
  | { kind: "turn-started" }
  | { kind: "turn-ended"; ended: ConversationReply["ended"] }
  | { kind: "tool-started"; toolCallId: string; toolKind: string | null }
  | { kind: "tool-ended"; toolCallId: string; failed: boolean };

export type PluginActivityKind = PluginActivity["kind"];

export type PluginActivityEvent = PluginActivity & {
  conversationId: string;
  conversationTitle: string;
  /**
   * The agent's id of the conversation's session as the event happened, as `StatuslineContext.sessionId` has it, so a
   * plugin can keep each session a conversation had; null before its first session started. Plugin API 14 brought it.
   */
  sessionId: string | null;
  at: number;
};

/** What a plugin's own window and its activity hook reach: its storage, its window's state, and the profiles' settings. */
export interface PluginWindowContext extends ProfilesSettings {
  /** What the plugin keeps across conversations and restarts; values are JSON. */
  storage: CanvasPluginStorage;
  /** Mirador asks `window.state` again soon after, and hands what it returns to the plugin's open windows. */
  windowChanged(): void;
  /** Usage overviews, conversation details and stats across profiles where this plugin is enabled. Plugin API 29 brought it. */
  usage: PluginUsageAccess;
}

/** The profiles, and what each set for the plugin, for work that belongs to no conversation. Plugin API 14 brought them. */
export interface ProfilesSettings {
  /** Mirador's profiles, by name. */
  profiles(): PluginProfile[];
  /** One of the plugin's profile settings as the profile of that name has it, read as `profileSetting` reads it; throws for a profile that isn't there. */
  settingOfProfile(profile: string, id: string): string | null;
}

export interface PluginActivityContext extends PluginWindowContext {
  /** One of the plugin's profile settings as the event's conversation has it, as `profileSetting` reads it in a tool. */
  profileSetting(id: string): string | null;
}

/**
 * A window of the plugin's own, belonging to no conversation, which its canvas view draws with `mirador.place` set to
 * "window": the view gets `state` through `mirador.onState`, and `mirador.send` reaches `action`.
 */
export interface PluginWindow<State = unknown> {
  state(context: PluginWindowContext): State;
  action?(action: unknown, context: PluginWindowContext): unknown;
}

/** The workspace a plugin's workspace tab is open in. */
export interface PluginWorkspace {
  id: string;
  name: string;
  /** The workspace's folder, absolute, on the computer Mirador runs on. */
  folder: string;
}

/** One of Mirador's profiles, for a plugin to offer the user a choice of them. Plugin API 11 brought it. */
export interface PluginProfile {
  /** Stays the same when the profile is renamed, so a plugin that keeps a profile for later keeps this. Plugin API 23 brought it. */
  id: string;
  name: string;
  /** The agent it runs, as Mirador names it, e.g. "claude" or "codex". */
  agent: string;
  /**
   * The model its conversations start on, as the profile sets it: the id Mirador passes to its agent, e.g. "opus", and
   * the name the agent gave it when last asked since the profile's launch changed, else in the profile's latest
   * conversation, e.g. "Opus 5.5", else the id. Null when the profile leaves the model to its agent. Plugin API 15
   * brought it.
   */
  model: { id: string; name: string } | null;
  /** The effort its conversations start on, as the profile sets it, e.g. "high"; null when it leaves it to its agent. Plugin API 15 brought it. */
  effort: string | null;
  /** Whether the profile asks Mirador to keep its five-minute prompt cache warm while the user is away. Plugin API 29 brought it. */
  keepCacheWarm?: boolean;
  /** Whether the profile is marked as a free/local model whose tokens cost $0. Plugin API 29 brought it. */
  freeModel?: boolean;
}

/** A conversation a plugin starts of its own in a workspace: on the profile with that id, working on `prompt` at once. */
export interface WorkspaceConversationStart extends ConversationChoices {
  /** The profile's `id`, which a rename doesn't change. */
  profileId: string;
  prompt: string;
  /** Its title, kept as one the user typed is, as `title` is for a conversation a tool starts. */
  title?: string;
  /**
   * Keeps it in a fold of the workspace's sidebar instead of the list, one fold per `key`, headed by `name` (cut to 60
   * characters), such as a routine's runs. Its turn ends neither notify the user nor mark it done; a permission request
   * or question still shows it in the list while it waits. `bringUp` moves it into the list. Plugin API 35 brought it.
   */
  fold?: { key: string; name: string };
}

/** What a plugin's workspace tab reaches: its workspace, what it keeps for that workspace, and a way to say its state changed. */
export interface WorkspaceTabContext extends ReadsTimes {
  workspace: PluginWorkspace;
  /** What the plugin keeps for this workspace alone, across restarts; values are JSON. */
  storage: CanvasPluginStorage;
  /** What the plugin keeps across workspaces, as a window's storage. */
  sharedStorage: CanvasPluginStorage;
  /** Mirador asks `state` again soon after, and hands it to the tab wherever the workspace is open. */
  changed(): void;
  /** Mirador's profiles, by name. Plugin API 11 brought it. */
  profiles(): PluginProfile[];
  /**
   * Starts a conversation of the plugin's own in the workspace, where the workspace starts its conversations, its first
   * message shown as the plugin's. Unlike one a tool starts, it works for nobody: it stands in the sidebar as any other,
   * takes its profile's defaults, YOLO included, and tells the user when its turns end; the plugin hears of them through
   * `activity`. Throws unless the plugin's plugin.json sets `startsConversations`, and when no profile has that id.
   * Plugin API 11 brought it; API 23 made it take the profile's id, where a plugin for an older API gives its name as
   * `profile`.
   */
  startConversation(start: WorkspaceConversationStart): Promise<StartedConversation>;
  /**
   * What a conversation that starts on the profile with that id can choose, as its agent says, for `startConversation`'s
   * `model` and `effort`. Mirador asks the agent as the Profiles dialog does, starting it for a few seconds unless it
   * answered in the last 15 minutes. Resolves to null when the agent couldn't start, didn't answer within 30 seconds, or
   * answered without listing any choices, and rejects when no profile has that id. Plugin API 18 brought it; API 23 made
   * it take the profile's id, where a plugin for an older API gives its name.
   */
  profileChoices(profileId: string): Promise<ProfileChoices | null>;
  /**
   * Tells the user something of the plugin's own about the workspace, such as a to-do coming due, as a system
   * notification: on this computer whatever its pages show, and on the phones that let plugins' notifications through.
   * It reads `title`, then the workspace's name and `body`, in the plugin's own words, which Mirador doesn't translate.
   * A long title or body is cut. Throws for a title that's empty. Plugin API 24 brought it.
   */
  notify(said: PluginNotificationText): void;
  /**
   * Moves a conversation the plugin keeps in a sidebar fold of this workspace into the list, as one that waits for the
   * user, and tells the user its turn ended as any conversation's turn end does, once it has; one still at work tells
   * the user when it ends. Does nothing for one already in the list, and throws for one that isn't this workspace's or
   * that this plugin didn't start. Plugin API 35 brought it.
   */
  bringUp(conversationId: string): void;
}

/** What a plugin's notification says: a line for its title, and a sentence or two under it. */
export interface PluginNotificationText {
  title: string;
  body: string;
}

/** What a profile's agent offers a conversation, each by the id `startConversation` takes and the name the agent gives it. */
export interface ProfileChoices {
  /** None from an agent that offers no choice of model. */
  models: { id: string; name: string }[];
  /** The efforts of the model the agent starts on, which isn't always the profile's; none for a model that has no effort. */
  efforts: { id: string; name: string }[];
}

/** What a plugin's background work reaches: the workspaces and the rooms where it is enabled, each as its tab would. Plugin API 11 brought it; API 28 added rooms. */
export interface PluginBackgroundContext extends ProfilesSettings {
  /** The workspaces open in Mirador now. */
  workspaces(): PluginWorkspace[];
  /** A workspace's context, as its tab gets it; throws for one that isn't open. */
  inWorkspace(workspaceId: string): WorkspaceTabContext;
  /** The rooms where this plugin is enabled now. Plugin API 28 brought it. */
  rooms(): PluginRoom[];
  /** A room's context, as its tab gets it; throws when the room isn't there or doesn't have this plugin enabled. Plugin API 28 brought it. */
  inRoom(roomId: string): RoomTabContext;
  /** What the plugin keeps across workspaces and rooms, as a window's storage. */
  storage: CanvasPluginStorage;
}

/** A room where a plugin is enabled, for its room tab and background work. Plugin API 28 brought it. */
export interface PluginRoom {
  id: string;
  name: string;
  /** The workspace the room's agents work in. */
  workspace: PluginWorkspace;
}

/** An agent currently in a room (either one of this machine's profiles, or one a member brought). Plugin API 28 brought it. */
export interface PluginRoomAgent {
  /** Its id in the room: the profile's id for a host agent, or the brought agent's id. */
  id: string;
  /** How the room calls it: the profile's name, or "Name (Bringer)" for a brought agent. */
  name: string;
  /** The agent it runs, as Mirador names it, e.g. "claude" or "codex". */
  agent: string;
  /** Whether a person brought it from their own Mirador rather than running on the host. */
  brought: boolean;
  /** Whether it can take tasks right now (always true for host agents; whether its bringer is connected for brought agents). */
  here: boolean;
}

/** A message a plugin posts of its own into a room, optionally tagging one or more of the room's agents. Plugin API 28 brought it. */
export interface RoomPluginPost {
  text: string;
  /** Ids of room agents to tag (from `agents()`). Empty or omitted posts a message to the room without tagging an agent. */
  tags?: string[];
}

/** The message a plugin posted into a room. Plugin API 28 brought it. */
export interface PostedRoomMessage {
  id: string;
  roomId: string;
  at: number;
}

/** How a room agent's answer to a message ended: finished, or why it did not. Plugin API 28 brought it. */
export type PluginRoomAnswerEnd = "finished" | "stopped" | "failed" | "declined" | "away" | "refused" | "taken-out";

/** An agent's answer in a room where this plugin is enabled, as it posts. Plugin API 28 brought it. */
export interface PluginRoomAnswerEvent {
  roomId: string;
  /** The room message this answer responds to, e.g. one `postMessage` returned. */
  messageId: string;
  /** The posted answer message's id in the room. */
  answerId: string;
  /** The agent that answered, by its id in the room. */
  agentId: string;
  ended: PluginRoomAnswerEnd;
  at: number;
}

/** What a plugin's room tab and room background work reach: its room, what it keeps for that room, its agents, and posting to the room. Plugin API 28 brought it. */
export interface RoomTabContext extends ReadsTimes {
  room: PluginRoom;
  /** What the plugin keeps for this room alone, across restarts; values are JSON. */
  storage: CanvasPluginStorage;
  /** What the plugin keeps across workspaces and rooms, as a window's storage. */
  sharedStorage: CanvasPluginStorage;
  /** Mirador asks `state` again soon after, and hands it to the tab wherever the room is open. */
  changed(): void;
  /** The agents currently in this room (host agents and brought agents). */
  agents(): PluginRoomAgent[];
  /**
   * Posts a message of the plugin's own into the room, shown with the plugin's title, tagging any listed room agents.
   * Throws unless plugin.json sets `postsInRooms`, the plugin is enabled in this room, and every tagged agent is in the room.
   */
  postMessage(post: RoomPluginPost): PostedRoomMessage;
}

/**
 * A tab of the plugin's in the canvas pane of each room where the plugin is enabled, which its canvas view draws with
 * `mirador.place` set to "room-tab": the view gets `state` through `mirador.onState`, `mirador.readOnly` says whether
 * the viewer may act (true for members and collaborators, false for the owner and approvers), and `mirador.send`
 * reaches `action` (gated to the owner and approvers by Mirador). Plugin API 28 brought it.
 */
export interface RoomTab<State = unknown> {
  /** Whether the room gets the tab; every room with the plugin enabled does without it. */
  shows?(context: RoomTabContext): boolean | Promise<boolean>;
  state(context: RoomTabContext): State | Promise<State>;
  action?(action: unknown, context: RoomTabContext): unknown;
}

/**
 * A tab of the plugin's in the canvas pane of each workspace it shows in, next to the apps, which its canvas view draws
 * with `mirador.place` set to "tab": the view gets `state` through `mirador.onState`, and `mirador.send` reaches `action`.
 * Plugin API 7 brought it.
 */
export interface WorkspaceTab<State = unknown> {
  /** Whether the workspace gets the tab, e.g. only one with a git repo; every workspace does without it. */
  shows?(context: WorkspaceTabContext): boolean | Promise<boolean>;
  state(context: WorkspaceTabContext): State | Promise<State>;
  action?(action: unknown, context: WorkspaceTabContext): unknown;
}

/** The conversation whose statusline a plugin's chips are for. Plugin API 14 brought it. */
export interface StatuslineContext {
  conversationId: string;
  conversationTitle: string;
  /**
   * The agent's own id of the conversation's session, such as Claude Code's session_id, which it also sends its model
   * provider; null until a session started. Going back to an earlier message, clearing the context or moving to another
   * profile gives the conversation a new one.
   */
  sessionId: string | null;
  /** The agent it runs, as Mirador names it, e.g. "claude" or "pi". */
  agent: string;
  /** Its profile's name; null for none. */
  profile: string | null;
  /** When the conversation began, in epoch milliseconds. */
  createdAt: number;
  /** What the conversation has for one of the plugin's profile settings, as a tool's `profileSetting` reads it. */
  profileSetting(id: string): string | null;
  storage: CanvasPluginStorage;
  /** The conversation's turns, and its profile's, as Mirador recorded them. Plugin API 22 brought it. */
  usageHistory: UsageHistory;
}

/** Advice on a conversation's context, shown with its context meter. Plugin API 22 brought it. */
export interface ContextHint {
  /** A line or two the meter's tooltip and popover show, e.g. what the next message will re-read. */
  text: string;
  /** "compact": the meter's popover offers Compact now, which sends the agent's /compact once its turn ends; offered only where the agent has /compact. */
  action?: "compact";
}

/** One billed request a plugin knows of for a conversation: when it ran (epoch ms) and what it cost. Plugin API 28 brought it. */
export interface SpendEntry {
  at: number;
  amount: number;
  currency: string;
}

/**
 * What a plugin knows a conversation actually cost, in place of its agent's estimate: timestamped entries (for period
 * filtering and per-turn attribution) or a total when only the whole conversation's spend is known. Plugin API 28 brought it.
 */
export interface ConversationSpend {
  entries?: SpendEntry[];
  total?: { amount: number; currency: string };
}

/** One figure a plugin shows in a conversation's statusline. Plugin API 14 brought it. */
export interface StatuslineChip {
  text: string;
  /** Its tooltip: what it counts, and as of when. */
  hint?: string;
  /** Close to a limit: drawn in the statusline's colour for a warning, or for danger. */
  level?: StatuslineChipLevel;
  /** An old figure, e.g. while its source can't be reached: drawn faded. */
  stale?: boolean;
  /**
   * The conversation's cost, which this chip shows: the statusline then leaves out the cost the agent reported, and the
   * user's statusline command gets this one, in US dollars, as `cost.total_cost_usd`.
   */
  cost?: { amount: number; currency: string };
  /** A click opens the plugin's window, first handing its window's `action` the `action` given, e.g. to show what the chip counts. */
  opensWindow?: true | { action: unknown };
}

export type StatuslineChipLevel = "warn" | "danger";

export const statuslineChipLevels: StatuslineChipLevel[] = ["warn", "danger"];

/** A tool the agent calls on the canvas server, next to show, ask and the rest, or the user runs from the slash menu. */
export interface CanvasTool<Data = unknown> {
  description: string;
  /** JSON Schema of an object: the tool's arguments, which Mirador checks before calling run. */
  input: Record<string, unknown>;
  /** Resolves to the text its caller gets. What it throws reaches the caller as an error, so its message should say what would work. */
  run(input: unknown, context: CanvasToolContext<Data>): string | Promise<string>;
  /** Not in the agent's tool list, for a tool rarely called: the agent reads its description and input schema through use_tool, and runs it the same way, on every agent. */
  onDemand?: boolean;
  /**
   * Lists the tool in the slash menu as /<plugin>:<tool>, with this description, for the user to run without the agent,
   * its arguments written as key=value after the name. What run resolves to shows above the composer, and the agent hears nothing of it.
   */
  command?: { description: string };
  /**
   * Run again with the same input, it makes the same items: it reads nothing that changes, such as files, and its
   * prompts and conversations aren't needed. Mirador then runs a continued session's calls of it again, so their items
   * come back; with prompt doing nothing and startConversation throwing.
   */
  rebuiltFromInput?: boolean;
}

export type ToolCaller = "agent" | "user";

/** What a plugin adds for one conversation from what its profile set, as `guidanceFor` answers. */
export interface ProfileGuidance {
  instructions?: string;
  often?: string;
  /**
   * Tools of the plugin's own, by name, that go straight into this conversation's tool list, with their descriptions,
   * rather than through use_tool, which still runs them. Plugin API 37 brought it.
   */
  directTools?: string[];
  /**
   * A short line the agent hears with each message the user sends, before it: what the agent should keep in mind turn
   * after turn, which instructions alone lose over a long conversation. Messages from plugins, jobs and Mirador itself go
   * without it. Plugin API 37 brought it.
   */
  reminder?: string;
}

/** What a plugin's workspace transfer hooks see for one workspace. */
export interface PluginWorkspaceTransferContext {
  workspace: PluginWorkspace;
  /** Workspace-scoped plugin storage (`workspace:<id>:<key>`). Read-only during export and planImportWorkspace. */
  storage: CanvasPluginStorage;
  /** Shared plugin storage (not scoped to one workspace). Read-only during export and planImportWorkspace. */
  sharedStorage: CanvasPluginStorage;
  /**
   * The profiles configured in this Mirador. During `planImportWorkspace`, profiles included in the same settings file
   * are also listed (with `id: ""` when not created yet) so plugins can tell whether a referenced profile will be present.
   */
  profiles(): PluginProfile[];
  /** Refreshes open workspace tabs for this plugin after importWorkspace updates storage. */
  changed(): void;
}

/** How imported plugin data compares with what the workspace already holds. */
export interface PluginWorkspaceTransferPlan {
  /** "new" adds without overwriting anything here; "different" would overwrite existing entries; "same" matches already. */
  state: "new" | "same" | "different";
  /** Short names of what differs when state is "different" (e.g. "connections", "saved queries"). */
  differs?: string[];
  /** Secrets left out of the file that aren't already stored here (e.g. "Prod PG (password)"). */
  needs?: string[];
  /** Safety warnings (e.g. turning off read-only or relaxing TLS); non-empty cautions require explicit user opt-in. */
  cautions?: string[];
}

/**
 * Per-workspace export and import hooks for Mirador's Settings › Export and import and `mirador export-settings` /
 * `import-settings`. Plugin API 39 brought it.
 */
export interface PluginWorkspaceTransfer {
  /**
   * Returns portable JSON data for this workspace, or null/undefined when there is nothing to export.
   * When `includeSecrets` is false, omit passwords and tokens (leave markers so `planImportWorkspace` can list them in `needs`).
   */
  exportWorkspace(
    context: Pick<PluginWorkspaceTransferContext, "workspace" | "storage" | "sharedStorage" | "profiles">,
    options: { includeSecrets: boolean },
  ): Record<string, unknown> | null | undefined | Promise<Record<string, unknown> | null | undefined>;
  /**
   * Compares `data` from a settings file with what this workspace currently holds, without mutating storage.
   * When planning a brand-new workspace not yet in Mirador, `context.workspace.id` is `""` and `context.storage` is empty.
   */
  planImportWorkspace(
    data: Record<string, unknown>,
    context: Pick<PluginWorkspaceTransferContext, "workspace" | "storage" | "sharedStorage" | "profiles">,
  ): PluginWorkspaceTransferPlan | Promise<PluginWorkspaceTransferPlan>;
  /** Brings `data` into this workspace's storage, preserving existing local secrets when the file left them out. */
  importWorkspace(data: Record<string, unknown>, context: PluginWorkspaceTransferContext): void | Promise<void>;
}

/** What the agent hears with the user's next message; heard() runs once that message went. */
export interface CanvasPluginNote {
  text: string;
  heard(): void;
}

/**
 * What a plugin's canvas host module exports. Mirador calls it in its own process; every call is guarded, and what a
 * call throws goes to whoever caused it, the agent or the view, as its message.
 */
export interface CanvasHost<Data = unknown> {
  /** The kinds of item the plugin's tools publish, by name. */
  items: Record<string, PluginItemType<Data>>;
  /** By name, which is the tool's name on the canvas server: lower case, digits and underscores. */
  tools: Record<string, CanvasTool<Data>>;
  /**
   * A line each, e.g. "- checklist: …", for the canvas server's instructions and for what Claude Code and pi are told
   * when Settings ask for the canvas often.
   */
  guidance?: {
    instructions?: string;
    often?: string;
    /**
     * What the plugin does and when to reach for it, in one short line without the plugin's name, e.g. "edit videos and
     * images on a timeline; when the user wants a clip cut, joined or captioned." A plugin that gives it loads on request,
     * on every agent: a conversation is told that line alone, and `often` with a note to load it first, and gets
     * `instructions` once its agent calls plugin_load with the plugin's name, or use_tool reaches one of its tools, or
     * once the plugin starts a conversation or gives guidanceFor its profile. Its tools run through use_tool either way.
     */
    summary?: string;
  };
  /** The user's action in an item's view, sent with `mirador.send`; resolves to what send resolves to in the view. */
  action?(item: PluginItem<Data>, action: unknown, context: CanvasActionContext<Data>): unknown;
  /** What the agent should hear of with the user's next message, such as what the user did in an item. */
  note?(context: CanvasPluginContext<Data>): CanvasPluginNote | null;
  /**
   * Once, when a conversation the plugin's tool or action started ends its work: the turn its first message began ends,
   * or, when that turn left a job running that will wake its agent, the turn the wake-up began; or the turn a restart of
   * Mirador resumed it in. The context is the conversation that started it. A turn cut short by a crash reports as failed
   * at the next start, and one stopped while it waits for its job as stopped. With this hook and `tellsCaller` in plugin.json, Mirador doesn't notify the user
   * that turn ended: the plugin tells the conversation that started it (with `prompt`), whose own turn end does. Later
   * turns notify as usual.
   */
  replied?(started: StartedConversation, reply: ConversationReply, context: CanvasActionContext<Data>): void | Promise<void>;
  /**
   * More lines of guidance for one conversation, from what its profile set, as `profileSetting` reads it; a conversation
   * a plugin's tool started gets none, and nor does a side chat or a room's.
   */
  guidanceFor?(profileSetting: (id: string) => string | null): ProfileGuidance | null;
  /**
   * The plugin's figures for a conversation's statusline, drawn together in the order given; none for an empty list.
   * Mirador asks whenever a page shows the statusline: on every change to the conversation, and every 30 seconds. So it
   * answers at once from what the plugin already knows, and fetches on timers of its own. Plugin API 14 brought it.
   */
  statusline?(context: StatuslineContext): StatuslineChip[];
  /**
   * Advice on the conversation's context for its context meter, or null for none. Mirador asks when it asks for the
   * statusline, and waits a second at most for an answer it gets as a promise (plugin API 26 on), so a plugin answers at
   * once from what it already knows, or reads a little first. Advice never speaks up by itself: the user finds it on the
   * meter. Plugin API 22 brought it.
   */
  contextHint?(context: StatuslineContext): ContextHint | null | Promise<ContextHint | null>;
  /**
   * What the conversation actually cost (since `since`, or all of it when null), e.g. from a gateway's logs, in place of
   * the agent's own estimate. Return null when the plugin does not track this conversation's profile or has no figure yet.
   * Plugin API 28 brought it.
   */
  conversationSpend?(context: StatuslineContext, since: number | null): ConversationSpend | null | Promise<ConversationSpend | null>;
  /**
   * Checks what a profile set for the plugin, e.g. that a server answers at the URL and with the key given: the Profiles
   * dialog's Test connection button, before the profile is saved. `setting` reads the settings as `profileSetting` does.
   * Resolves to a line on what it found; what it throws shows as the problem. Plugin API 14 brought it.
   */
  checkProfile?(setting: (id: string) => string | null): string | Promise<string>;
  /**
   * What the plugin will do with these settings, in a few lines of markdown, as `setting` reads them: the What happens
   * box above the settings in Profiles, for the settings the dialog holds, saved or not, and in a conversation's
   * settings, for its own. Null for none. Mirador asks again whenever the settings change, and waits a second at most
   * for an answer it gets as a promise, so a plugin answers from the settings alone. The box shows on screen: say
   * whether a secret is set, never its value. Plugin API 38 brought it.
   */
  describeSettings?(setting: (id: string) => string | null): string | null | Promise<string | null>;
  /** Every conversation's activity, as it happens. It runs after the event, never holding up the agent. */
  activity?(event: PluginActivityEvent, context: PluginActivityContext): void | Promise<void>;
  /** An agent's answer in a room where this plugin is enabled, as it posts. Never holds up the room. Plugin API 28 brought it. */
  roomAnswer?(event: PluginRoomAnswerEvent, context: RoomTabContext): void | Promise<void>;
  /** A window of the plugin's own, which the user opens from the palette. */
  window?: PluginWindow;
  workspaceTab?: WorkspaceTab;
  /** Per-workspace data included in Mirador's settings export and import. Plugin API 39 brought it. */
  workspaceTransfer?: PluginWorkspaceTransfer;
  /** A tab of the plugin's in each room where it is enabled. Plugin API 28 brought it. */
  roomTab?: RoomTab;
  /**
   * Once, as Mirador starts, after it has picked up the conversations it was running: work the plugin does on its own,
   * such as starting a routine's conversation when it is due, with timers of its own. What it throws is logged. Plugin API
   * 11 brought it.
   */
  background?(context: PluginBackgroundContext): void | Promise<void>;
}
