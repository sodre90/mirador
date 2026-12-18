import { dirname, isAbsolute } from "node:path";
import { launchEditor } from "../editor.ts";
import type { PluginWorkspaceExporter } from "../settings-file/export-settings.ts";
import type { PluginWorkspaceTransferHost } from "../settings-file/import-plugin-data.ts";
import { fromJsonSchema, type McpServer, type ServerContext, type ToolAnnotations } from "@modelcontextprotocol/server";
import type { BroughtPluginCallResult, BroughtPluginTool, BroughtRoomPluginCatalog } from "../../shared/brought-plugins.ts";
import { agentStandIn, broughtAgentName } from "../../shared/rooms.ts";
import { PERSON_WITHOUT_A_NAME, personGoesBy } from "../../shared/people.ts";
import type { ApproveHostAction } from "../rooms.ts";
import { withProgressHeartbeat } from "./progress-heartbeat.ts";
import {
  pluginItemOf,
  type CanvasActionContext,
  type CanvasPluginContext,
  type CanvasPluginStorage,
  type CanvasTool,
  type CanvasToolContext,
  type PluginActivity,
  type PluginActivityEvent,
  type PluginBackgroundContext,
  type PluginProfile,
  type PluginWindowContext,
  type ProfileChoices,
  type ProfilesSettings,
  type StatuslineChip,
  type StatuslineContext,
  type ConversationChoices,
  type ConversationSpend,
  type ConversationStart,
  type ConversationUsage,
  type CurrentPlanLimits,
  type PluginUsageAccess,
  type WorkspaceTabContext,
  type ConversationReply,
  type PluginItemType,
  type PluginNotificationText,
  type PluginRoom,
  type PluginRoomAgent,
  type PluginRoomAnswerEvent,
  type PostedRoomMessage,
  type ProfileGuidance,
  type ReadsTimes,
  type RoomPluginPost,
  type RoomTabContext,
  type StartedConversation,
  type ToolCaller,
  type WorkspaceConversationStart,
} from "../../shared/canvas-plugins.ts";
import { parseReminderTime } from "../../shared/reminders.ts";
import { COMPACT_COMMAND, type PluginCommand } from "../../shared/slash-commands.ts";
import { argumentsHint, commandInput } from "../../shared/command-arguments.ts";
import { worksForARoom, type Conversation, type MadeInRoom, type PluginCanvasItem, type PluginContextHint, type PluginFold, type PluginStatuslineChips, type Profile, type StartedBy } from "../../shared/model.ts";
import { roomMessageAnswered } from "../../shared/rooms.ts";
import type { ProfileDraft, ServerMessage, SettingsDescribed } from "../../shared/protocol.ts";
import { conversationSettingValue, type ConversationPlugin, dependentSettingsOf, effectivePluginsChosenOnly, isProfileSetting, isTextSetting, pluginEnabledInWorkspace, type PluginScope, pluginsOffFor, PLUGIN_FOLD_API, PROFILE_ID_PLUGIN_API, profileSettingValue, readTextSetting, resolvedPluginScope, ROOM_TAB_API, settingLabelWithGroup, storedSettingValue, type PluginProfileSetting, type WorkspacePluginDefault } from "../../shared/apps.ts";
import { profileEnvironment } from "../acp/harnesses.ts";
import { validContextHint, validConversationSpend, validStatuslineChips } from "./statusline-chips.ts";
import { conversationUsageDetailOf, profileRequestsOf, usageHistoryOf, usageOverviewOf, type ModelRequestsOf, type UsageHistoryExtras } from "../turn-samples.ts";
import type { SubagentUsage } from "../../shared/subagent-usage.ts";
import { toolReportApart, usageReportApart } from "../usage-reports.ts";
import { categoryChoices } from "../../shared/config-options.ts";
import { canvasViewPath, guideOf, messageOf, type CanvasPlugin, type PluginGuide } from "../apps/plugins.ts";
import type { Hub } from "../hub.ts";
import { profileNamed } from "../profiles.ts";
import type { Store } from "../store.ts";
import type { PluginCatalog } from "../plugin-catalog.ts";
import { enableablePluginsGuidance, NO_CANVAS_PLUGINS, offeredPluginsGuidance, PLUGIN_ENABLE_TOOL, PLUGIN_INSTALL_TOOL, type CanvasPluginGuidance, type EnableablePlugin } from "./guidance.ts";
import { BUILT_IN_CANVAS_TOOLS, PLUGIN_GUIDE_TOOL, PLUGIN_LOAD_TOOL, USE_TOOL_TOOL } from "./tool-names.ts";
import type { CanvasNote } from "./notes.ts";
import { HostProblemError } from "../../shared/host-problems.ts";
import { sandboxOfConversation } from "../sandbox/sandboxes.ts";

const commandName = (plugin: CanvasPlugin, tool: string) => `${plugin.manifest.name}:${tool}`;

const actsOnConversations = ({ tools, guidance, guidanceFor, note, statusline, contextHint, conversationSpend, activity }: CanvasPlugin["host"]) =>
  Object.keys(tools).length > 0 || [guidance, guidanceFor, note, statusline, contextHint, conversationSpend, activity].some((part) => part !== undefined);

/** A plugin with no agent-facing tools, items, guidance or notes — only host-side observers like spend or statusline chips. */
const isHostObserverOnly = ({ tools, items, guidance, guidanceFor, note }: CanvasPlugin["host"]) =>
  Object.keys(tools).length === 0 && Object.keys(items).length === 0 && guidance === undefined && guidanceFor === undefined && note === undefined;

/** With tool search on, Claude Code hides MCP tools until the agent searches for them; a plugin's tools are offered as the canvas's own are. */
const loadedUpFront = { "anthropic/alwaysLoad": true };

const summaryOf = ({ host }: CanvasPlugin) => host.guidance?.summary?.trim() ?? "";

/** A plugin that gives a line of summary: conversations are told that line, and get its instructions when the agent asks. */
const loadsOnRequest = (plugin: CanvasPlugin) => summaryOf(plugin) !== "";

/** A plugin tool in the agent's tool list on its own; the rest are reached through use_tool, on every agent. */
const runsNatively = (plugin: CanvasPlugin, tool: CanvasTool) => !tool.onDemand && !loadsOnRequest(plugin);

/** The plugin's own tools that its guidance for a profile puts in the tool list, which would otherwise run through use_tool. */
const directToolsOf = (plugin: CanvasPlugin, added: ProfileGuidance | undefined) =>
  (added?.directTools ?? []).filter((name) => {
    const tool = Object.hasOwn(plugin.host.tools, name) ? plugin.host.tools[name] : undefined;
    return tool !== undefined && !runsNatively(plugin, tool);
  });

/** A conversation that gets what plugins add for its profile: neither a room's, nor one a plugin's tool started, nor a side chat, none of which may start conversations. */
const getsProfileGuidance = (conversation: Conversation | undefined): conversation is Conversation =>
  conversation !== undefined && !worksForARoom(conversation) && !conversation.startedBy && !conversation.sideChatOf;

const toolText = (parts: string[]) => ({ content: [{ type: "text" as const, text: parts.filter(Boolean).join("\n\n") }] });

const toolError = (text: string) => ({ isError: true, content: [{ type: "text" as const, text }] });

function notRunThroughUseTool(name: string, available: { name: string }[]) {
  const theOnesThatRun = available.map((each) => each.name).join(", ") || "none";
  return BUILT_IN_CANVAS_TOOLS.includes(name)
    ? `${name} is one of the canvas's own tools, so it doesn't run through ${USE_TOOL_TOOL}: call it directly if your tool list has it. The ones that run through ${USE_TOOL_TOOL} here are ${theOnesThatRun}.`
    : `No canvas tool named ${name} runs through ${USE_TOOL_TOOL} here; the ones that do are ${theOnesThatRun}.`;
}

const countOf = (type: PluginItemType | undefined, data: unknown) => (type?.count ? { count: type.count(data) } : {});

const outcomeOf = (type: PluginItemType | undefined, data: unknown) => {
  const outcome = type?.outcome?.(data);
  return outcome ? { outcome } : {};
};

const roomOf = (type: PluginItemType | undefined) => {
  if (!type?.opensWithRoom) return {};
  return typeof type.opensWithRoom === "object" ? { opensWithRoom: true, roomSetting: type.opensWithRoom.setting } : { opensWithRoom: true };
};

/** What the type says of the item, kept with it for the page and the phone, which have no host code. */
const shownOf = (type: PluginItemType | undefined, data: unknown) => ({ ...countOf(type, data), ...outcomeOf(type, data), ...roomOf(type) });

/** A plugin may change its window's state on every tool call; its windows get the state as it settles. */
const WINDOW_STATE_SETTLES_MS = 100;

/** `fromPlugin`: the title of the plugin that sends it on its own, rather than for the user from its view. */
export type SendPrompt = (conversationId: string, text: string, options: { afterTurn: boolean; fromPlugin?: string }) => Promise<void>;

/** Routes a prompt triggered by a user's action in a room plugin view through the room timeline and its role/task rules. */
export type SendRoomPrompt = (roomId: string, personId: string, profileId: string, answeringMessageId: string | undefined, text: string) => void | Promise<void>;

/** Who triggered an action in a plugin item's view, so room-scoped rules (editor, approvals, room prompts) hold. */
export interface PluginActionActor {
  personId: string;
  isOwner: boolean;
  mayApprove: boolean;
  /** When the page sits on another computer than this host, sends the target back to that page instead of spawning locally. */
  openInEditor?: (target: { conversationId: string; project: string; file: string; line: number }) => void;
}

/** `worktree`: "own" starts it in a git worktree of its own, rather than where the caller works; `{ from }` starts its branch at the commit it names. */
export type StartBeside = (callerId: string, plugin: string, profileName: string, prompt: string, title?: string, choices?: ConversationChoices, worktree?: ConversationStart["worktree"]) => StartedConversation | Promise<StartedConversation>;

export type StopStarted = (callerId: string, plugin: string, conversationId: string) => Promise<void>;

export type DeleteStarted = (callerId: string, plugin: string, conversationId: string) => Promise<void>;

/** `pluginTitle` names whose the message shows as. */
export type PromptStarted = (callerId: string, plugin: string, pluginTitle: string, conversationId: string, text: string) => Promise<void>;

export type ReadUsage = (callerId: string, plugin: string, conversationId: string) => ConversationUsage;

/** `pluginTitle` names whose its first message shows as; `ownedBy` names the plugin, and the sidebar fold it keeps the conversation in, if any. */
export type StartInWorkspace = (workspaceId: string, pluginTitle: string, start: Omit<WorkspaceConversationStart, "fold">, ownedBy: { plugin: string; fold?: PluginFold }) => Promise<StartedConversation>;

/** Moves a conversation the plugin named keeps in a sidebar fold of the workspace into the list. */
export type BringUp = (workspaceId: string, plugin: string, conversationId: string) => void;

/** `pluginTitle` names whose the posted room message shows as. */
export type PostInRoom = (roomId: string, pluginTitle: string, post: RoomPluginPost) => PostedRoomMessage;

/** What the agent of the profile with that id offers, null when it didn't answer; rejects when no profile has the id. */
export type AskProfileChoices = (profileId: string) => Promise<Conversation["configOptions"] | null>;

/** What a plugin tells the user of its own, as a system notification about one of the workspaces. */
export type TellUser = (workspace: string, said: PluginNotificationText) => void;

/** The title and body of a plugin's notification, checked; throws, saying what works, for anything else. */
function pluginNotificationText(said: unknown): PluginNotificationText {
  const { title, body } = (typeof said === "object" && said !== null ? said : {}) as Partial<Record<keyof PluginNotificationText, unknown>>;
  if (typeof title !== "string" || title.trim() === "" || typeof body !== "string") {
    throw new Error("notify takes { title, body }: a title that isn't empty, and a body, both text.");
  }
  return { title, body };
}

const FOLD_NAME_LENGTH = 60;

/** The fold a plugin asked to keep its conversation in, checked; throws, saying what works, for anything else. */
function pluginFoldOf(fold: unknown): PluginFold {
  const { key, name } = (typeof fold === "object" && fold !== null ? fold : {}) as Partial<Record<"key" | "name", unknown>>;
  if (typeof key !== "string" || key.trim() === "" || typeof name !== "string" || name.trim() === "") {
    throw new Error("fold takes { key, name }: a key and a name that aren't empty, both text.");
  }
  return { key, name: name.trim().slice(0, FOLD_NAME_LENGTH) };
}

/** What a plugin for an API before profile ids gives to start a conversation. */
type StartOnNamedProfile = Omit<WorkspaceConversationStart, "profileId"> & { profile: string };

const namesProfiles = ({ manifest }: CanvasPlugin) => manifest.api < PROFILE_ID_PLUGIN_API;

const namedChoices = (options: Conversation["configOptions"], category: "model" | "thought_level") =>
  categoryChoices(options, category).map(({ value, name }) => ({ id: value, name }));

/** The statusline waits no longer for a plugin's advice on the context: it shows the rest in the meantime. */
const CONTEXT_HINT_WAIT_MS = 1_000;
/** The What happens box waits no longer for a plugin to describe its settings: it shows nothing new meanwhile. */
const DESCRIBE_SETTINGS_WAIT_MS = 1_000;
/** Usage queries wait no longer for a plugin's spend lookup, falling back to what the agent reported. */
const CONVERSATION_SPEND_WAIT_MS = 10_000;
const TIMED_OUT = Symbol("timed out");

function settledWithin<T>(promise: Promise<T>, waitMs: number): Promise<T | typeof TIMED_OUT> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<typeof TIMED_OUT>((resolve) => {
    timer = setTimeout(() => resolve(TIMED_OUT), waitMs);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

const offeredChoices = (options: Conversation["configOptions"]): ProfileChoices => ({ models: namedChoices(options, "model"), efforts: namedChoices(options, "thought_level") });

/**
 * The canvas plugins Mirador loaded when it started: their tools on every conversation's canvas server, the items those
 * tools publish, the user's actions in the items' views, and what the agent hears of with the user's next message.
 */
export class CanvasPlugins {
  private sendPrompt: SendPrompt = async () => {
    throw new Error("Mirador can't send messages yet.");
  };

  private sendRoomPrompt: SendRoomPrompt = async () => {
    throw new Error("Mirador can't send room messages yet.");
  };

  private startBeside: StartBeside = () => {
    throw new Error("Mirador can't start conversations yet.");
  };

  private stopStarted: StopStarted = async () => {
    throw new Error("Mirador can't stop conversations yet.");
  };

  private deleteStarted: DeleteStarted = async () => {
    throw new Error("Mirador can't delete conversations yet.");
  };

  private promptStarted: PromptStarted = async () => {
    throw new Error("Mirador can't send messages yet.");
  };

  private readUsage: ReadUsage = () => {
    throw new Error("Mirador can't read usage yet.");
  };

  private readModelRequests: ModelRequestsOf = async () => {
    throw new Error("Mirador can't read model requests yet.");
  };

  private readCurrentPlanLimits: (profileId: string | null, now: number) => CurrentPlanLimits[] = () => [];

  private readSubagentUsage: (conversationId: string, toolCallIds: string[]) => Promise<Record<string, SubagentUsage>> = async () => ({});

  private checkAgentHasCommand: (conversationId: string, command: string) => boolean = () => false;

  private startInWorkspace: StartInWorkspace = async () => {
    throw new Error("Mirador can't start conversations yet.");
  };

  private bringUp: BringUp = () => {
    throw new Error("Mirador can't bring conversations up yet.");
  };

  private postInRoom: PostInRoom = () => {
    throw new Error("Mirador can't post in rooms yet.");
  };

  private askProfileChoices: AskProfileChoices = async () => {
    throw new Error("Mirador can't ask agents what they offer yet.");
  };

  private lastKnownProfileChoices: (profileId: string) => Conversation["configOptions"] = (profileId) => this.store.latestConfigOptionsOf(profileId);

  private tellUser: TellUser = () => {
    throw new Error("Mirador can't notify yet.");
  };

  private approveHostAction: ApproveHostAction = async () => true;

  constructor(
    private readonly store: Store,
    private readonly hub: Hub,
    private readonly plugins: CanvasPlugin[],
  ) {}

  /** Conversations come after the plugins, whose guidance they take. */
  sendsPromptsWith(send: SendPrompt) {
    this.sendPrompt = send;
  }

  sendsRoomPromptsWith(send: SendRoomPrompt) {
    this.sendRoomPrompt = send;
  }

  approvesHostActionsWith(approve: ApproveHostAction) {
    this.approveHostAction = approve;
  }

  startsConversationsWith(start: StartBeside) {
    this.startBeside = start;
  }

  stopsConversationsWith(stop: StopStarted) {
    this.stopStarted = stop;
  }

  deletesConversationsWith(deleteStarted: DeleteStarted) {
    this.deleteStarted = deleteStarted;
  }

  promptsStartedWith(prompt: PromptStarted) {
    this.promptStarted = prompt;
  }

  notifiesWith(tell: TellUser) {
    this.tellUser = tell;
  }

  readsUsageWith(read: ReadUsage) {
    this.readUsage = read;
  }

  readsModelRequestsWith(read: ModelRequestsOf) {
    this.readModelRequests = read;
  }

  readsPlanQuotasWith(read: (profileId: string | null, now: number) => CurrentPlanLimits[]) {
    this.readCurrentPlanLimits = read;
  }

  readsSubagentUsageWith(read: (conversationId: string, toolCallIds: string[]) => Promise<Record<string, SubagentUsage>>) {
    this.readSubagentUsage = read;
  }

  checksAgentCommandWith(check: (conversationId: string, command: string) => boolean) {
    this.checkAgentHasCommand = check;
  }

  startsWorkspaceConversationsWith(start: StartInWorkspace) {
    this.startInWorkspace = start;
  }

  bringsUpConversationsWith(bringUp: BringUp) {
    this.bringUp = bringUp;
  }

  postsInRoomsWith(post: PostInRoom) {
    this.postInRoom = post;
  }

  asksProfileChoicesWith(ask: AskProfileChoices) {
    this.askProfileChoices = ask;
  }

  knowsProfileChoicesWith(lastKnown: (profileId: string) => Conversation["configOptions"]) {
    this.lastKnownProfileChoices = lastKnown;
  }

  /** Once, as Mirador starts: each plugin's background work, whose failure is the plugin's alone. */
  startBackgroundWork() {
    for (const plugin of this.plugins.filter(({ host }) => host.background)) {
      const failed = (error: unknown) => console.error(`the background work of the ${plugin.manifest.name} plugin failed:`, error);
      try {
        Promise.resolve(plugin.host.background!(this.backgroundContext(plugin))).catch(failed);
      } catch (error) {
        failed(error);
      }
    }
  }

  private backgroundContext(plugin: CanvasPlugin): PluginBackgroundContext {
    return {
      workspaces: () => this.store.listWorkspaces().filter(({ forBroughtAgents }) => !forBroughtAgents).map(({ id, name, path }) => ({ id, name, folder: path })),
      inWorkspace: (workspaceId) => this.workspaceTabContext(plugin, workspaceId),
      rooms: () => this.roomsWithPlugin(plugin),
      inRoom: (roomId) => this.roomTabContext(plugin, roomId),
      storage: this.storageOf(plugin),
      ...this.profilesSettings(plugin),
    };
  }

  private roomsWithPlugin(plugin: CanvasPlugin): PluginRoom[] {
    if (plugin.manifest.api < ROOM_TAB_API) return [];
    return this.store.listRooms().flatMap((room) => {
      if (!room.plugins.includes(plugin.manifest.name)) return [];
      const workspace = this.store.findWorkspace(room.workspaceId);
      if (!workspace) return [];
      return [{ id: room.id, name: room.name, workspace: { id: workspace.id, name: workspace.name, folder: workspace.path } }];
    });
  }

  private catalog: PluginCatalog | null = null;

  /** Official plugins not installed yet join the guidance, for the agent to recommend. */
  offersFrom(catalog: PluginCatalog) {
    this.catalog = catalog;
  }

  private readEnableableApps: (conversationId: string) => EnableablePlugin[] = () => [];
  private readEnableableAppsByDefault: () => EnableablePlugin[] = () => [];

  /** Lets installed app plugins that are off by default join `enableableFor` and `plugin_enable` guidance. */
  enableableAppsFrom(reader: (conversationId: string) => EnableablePlugin[], byDefault: () => EnableablePlugin[] = () => []) {
    this.readEnableableApps = reader;
    this.readEnableableAppsByDefault = byDefault;
  }

  /**
   * Installed workspace-scoped plugins (canvas and app) that are off in this conversation's workspace solely because
   * their global default is "chosen workspaces only" — respecting explicit workspace offs, profile offs, and rooms/sandboxes.
   */
  enableableFor(conversationId: string): EnableablePlugin[] {
    const conversation = this.store.findConversation(conversationId);
    if (!conversation || worksForARoom(conversation) || this.workspaceSandboxPluginsOf(conversation) !== null) return [];
    const workspace = this.store.findWorkspace(conversation.workspaceId);
    if (!workspace || workspace.forBroughtAgents) return [];
    const profileOff = this.pluginsOffFor(conversation.profileId ? this.store.findProfile(conversation.profileId) : undefined);
    const chosenOnly = effectivePluginsChosenOnly(this.store.pluginWorkspaceDefaults(), this.manifestWorkspaceDefaults());
    const byName = new Map<string, EnableablePlugin>();
    const catalogOf = (name: string) => this.catalog?.all.find((each) => each.name === name);
    for (const plugin of this.plugins) {
      const { name, title, tagline, description } = plugin.manifest;
      if (!this.isWorkspaceScoped(plugin)) continue;
      if (profileOff.includes(name)) continue;
      if (!chosenOnly.includes(name) || workspace.plugins?.[name] !== undefined) continue;
      const catalogEntry = catalogOf(name);
      const shownTagline = tagline ?? (summaryOf(plugin) || null) ?? catalogEntry?.tagline ?? null;
      const shownDescription = description ?? catalogEntry?.description ?? shownTagline;
      byName.set(name, { name, title, tagline: shownTagline, description: shownDescription, kind: "canvas" });
    }
    for (const app of this.readEnableableApps(conversationId)) {
      if (profileOff.includes(app.name)) continue;
      const catalogEntry = catalogOf(app.name);
      const existing = byName.get(app.name);
      if (existing) {
        byName.set(app.name, {
          ...existing,
          tagline: existing.tagline ?? app.tagline ?? catalogEntry?.tagline ?? null,
          description: existing.description ?? app.description ?? catalogEntry?.description ?? null,
          kind: "both",
        });
      } else {
        byName.set(app.name, {
          ...app,
          tagline: app.tagline ?? catalogEntry?.tagline ?? null,
          description: app.description ?? catalogEntry?.description ?? app.tagline ?? null,
        });
      }
    }
    return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Instructions and tool names handed to the agent right after a canvas plugin is enabled live in a workspace. */
  enabledHandoffText(pluginName: string, conversationId: string): string | null {
    const plugin = this.plugins.find(({ manifest }) => manifest.name === pluginName);
    if (!plugin) return null;
    this.recordLoaded(plugin, conversationId);
    const direct = directToolsOf(plugin, this.addedGuidanceOf(plugin, conversationId));
    const inToolList = ([name, tool]: [string, CanvasTool]) => runsNatively(plugin, tool) || direct.includes(name);
    const nativeTools = Object.entries(plugin.host.tools)
      .filter(inToolList)
      .map(([name]) => name);
    const useTools = Object.entries(plugin.host.tools)
      .filter((entry) => !inToolList(entry))
      .map(([name]) => name);
    const toolLines: string[] = [];
    if (nativeTools.length > 0) toolLines.push(`Direct tools now available: ${nativeTools.join(", ")}.`);
    if (useTools.length > 0) toolLines.push(`Tools available through ${USE_TOOL_TOOL}: ${useTools.join(", ")}.`);
    if (plugin.manifest.guide !== undefined) toolLines.push(`Read its guide with ${PLUGIN_GUIDE_TOOL}({ plugin: "${plugin.manifest.name}" }).`);
    return [...(plugin.host.guidance?.instructions ?? []), ...toolLines].filter(Boolean).join("\n\n") || null;
  }

  /** As it is when asked: a conversation started after the catalog came, or after an install, hears of it so. */
  get guidance(): CanvasPluginGuidance {
    return this.withOfferedPlugins(this.guidanceOf(this.plugins, loadsOnRequest));
  }

  /** Each plugin waiting to be loaded is told by its summary, and its use-often line says to load it first; the others by their instructions. */
  private guidanceOf(
    plugins: CanvasPlugin[],
    waitsToBeLoaded: (plugin: CanvasPlugin) => boolean,
    { offerInstall = true, direct = [] as string[] } = {},
  ): CanvasPluginGuidance {
    const offered = offerInstall ? (this.catalog?.notInstalled() ?? []) : [];
    const loaded = plugins.filter((plugin) => !waitsToBeLoaded(plugin));
    const waiting = plugins.filter(waitsToBeLoaded);
    const runThroughUseTool = this.useToolToolsOf(plugins).map(({ name }) => name);
    return {
      toolNames: [
        ...plugins.flatMap(({ host }) => Object.keys(host.tools)),
        ...(runThroughUseTool.length > 0 ? [USE_TOOL_TOOL] : []),
        ...(plugins.some(loadsOnRequest) ? [PLUGIN_LOAD_TOOL] : []),
        ...(plugins.flatMap(guideOf).length > 0 ? [PLUGIN_GUIDE_TOOL] : []),
        ...(offered.length > 0 ? [PLUGIN_INSTALL_TOOL] : []),
      ],
      useToolNames: runThroughUseTool.filter((name) => !direct.includes(name)),
      instructions: loaded.flatMap(({ host }) => host.guidance?.instructions ?? []),
      often: [
        ...loaded.flatMap(({ host }) => host.guidance?.often ?? []),
        ...waiting.flatMap(({ manifest, host }) => (host.guidance?.often ? [`${host.guidance.often} Load the ${manifest.name} plugin with ${PLUGIN_LOAD_TOOL} first.`] : [])),
      ],
      onRequest: waiting.map((plugin) => `- ${plugin.manifest.name}: ${summaryOf(plugin)}`),
    };
  }

  /** The guides of every installed canvas plugin. */
  guides(): PluginGuide[] {
    return this.plugins.flatMap(guideOf);
  }

  /** The guides of the plugins the conversation gets. */
  guidesFor(conversationId: string): PluginGuide[] {
    return this.pluginsOf(conversationId).flatMap(guideOf);
  }

  /** The plugins' tools that are not in the agent's tool list, each with its plugin, in the order the plugins name them. */
  private useToolToolsOf(plugins: CanvasPlugin[]): { plugin: CanvasPlugin; name: string; tool: CanvasTool }[] {
    return plugins.flatMap((plugin) =>
      Object.entries(plugin.host.tools)
        .filter(([, tool]) => !runsNatively(plugin, tool))
        .map(([name, tool]) => ({ plugin, name, tool })),
    );
  }

  /** The official plugins not installed come last: they are the lines to lose where an agent cuts the instructions short. */
  private withOfferedPlugins(guidance: CanvasPluginGuidance): CanvasPluginGuidance {
    return { ...guidance, instructions: [...guidance.instructions, ...offeredPluginsGuidance(this.catalog?.notInstalled() ?? [])] };
  }

  /** Effective scope of a loaded canvas plugin: explicit `manifest.scope` or inferred from its capabilities. */
  scopeOf(plugin: CanvasPlugin): PluginScope {
    return resolvedPluginScope(plugin.manifest, { hasWorkspaceTab: plugin.host.workspaceTab !== undefined, hostObserverOnly: isHostObserverOnly(plugin.host) });
  }

  private isProfileScoped = (plugin: CanvasPlugin) => this.scopeOf(plugin) !== "workspace";

  private isWorkspaceScoped = (plugin: CanvasPlugin) => this.scopeOf(plugin) !== "profile";

  /** Manifest-declared `defaultWorkspaces` values across loaded canvas plugins. */
  manifestWorkspaceDefaults(): Record<string, WorkspacePluginDefault> {
    const defaults: Record<string, WorkspacePluginDefault> = {};
    for (const { manifest } of this.plugins) {
      if (manifest.defaultWorkspaces !== undefined) defaults[manifest.name] = manifest.defaultWorkspaces;
    }
    return defaults;
  }

  /** Whether a loaded canvas plugin (if any) can be turned on/off per workspace. */
  isWorkspaceScopedName(pluginName: string): boolean {
    const plugin = this.plugins.find(({ manifest }) => manifest.name === pluginName);
    return plugin === undefined || this.isWorkspaceScoped(plugin);
  }

  /** The plugins the profile's conversations go without: those it turned off, and those whose switch reads off for it (ignoring workspace-only plugins). */
  pluginsOffFor(profile: Profile | undefined): string[] {
    const workspaceOnly = new Set(this.plugins.filter((plugin) => !this.isProfileScoped(plugin)).map(({ manifest }) => manifest.name));
    return pluginsOffFor(
      profile,
      this.plugins.map(({ manifest }) => ({ plugin: manifest.name, profileSettings: manifest.profileSettings })),
    ).filter((name) => !workspaceOnly.has(name));
  }

  /** Opted-in plugins for a conversation running in its workspace's sandbox; null when it runs on this computer or in a room. */
  private workspaceSandboxPluginsOf(conversation: Conversation | undefined): string[] | null {
    if (!conversation || worksForARoom(conversation)) return null;
    if (sandboxOfConversation(this.store, conversation) === null) return null;
    return this.store.findWorkspace(conversation.workspaceId)?.sandboxPlugins ?? [];
  }

  /** Whether `pluginName` is enabled in `workspaceId`, combining the workspace's overrides with the plugin's effective global default. */
  isEnabledInWorkspace(pluginName: string, workspaceId: string): boolean {
    const plugin = this.plugins.find(({ manifest }) => manifest.name === pluginName);
    if (plugin && !this.isWorkspaceScoped(plugin)) return true;
    const workspace = this.store.findWorkspace(workspaceId);
    if (!workspace) return true;
    const chosenOnly = effectivePluginsChosenOnly(this.store.pluginWorkspaceDefaults(), this.manifestWorkspaceDefaults());
    return pluginEnabledInWorkspace(pluginName, workspace, chosenOnly);
  }

  /** The plugins a conversation gets: all but those its profile or workspace goes without; in a room or workspace sandbox, only those opted in to it (and not turned off on the profile). */
  private pluginsOf(conversationId: string): CanvasPlugin[] {
    const conversation = this.store.findConversation(conversationId);
    const turnedOff = this.pluginsOffFor(conversation?.profileId ? this.store.findProfile(conversation.profileId) : undefined);
    if (conversation && worksForARoom(conversation)) {
      if (!conversation.roomId) return [];
      const room = this.store.findRoom(conversation.roomId);
      if (!room || room.plugins.length === 0) return [];
      return this.plugins.filter(({ manifest }) => room.plugins.includes(manifest.name) && !turnedOff.includes(manifest.name));
    }
    const sandboxPlugins = this.workspaceSandboxPluginsOf(conversation);
    if (sandboxPlugins !== null) {
      if (sandboxPlugins.length === 0) return [];
      return this.plugins.filter(({ manifest }) => sandboxPlugins.includes(manifest.name) && !turnedOff.includes(manifest.name));
    }
    return this.plugins.filter(
      ({ manifest }) =>
        !turnedOff.includes(manifest.name) &&
        (conversation === undefined || this.isEnabledInWorkspace(manifest.name, conversation.workspaceId)),
    );
  }

  /** Plugins enabled on the conversation's profile, ignoring room/sandbox tool opt-in. */
  private profilePluginsOf(conversationId: string): CanvasPlugin[] {
    const conversation = this.store.findConversation(conversationId);
    const turnedOff = this.pluginsOffFor(conversation?.profileId ? this.store.findProfile(conversation.profileId) : undefined);
    return this.plugins.filter(({ manifest }) => !turnedOff.includes(manifest.name));
  }

  /**
   * Plugins whose host-side observers (statusline, activity, context hints) hear the conversation: those active for the
   * conversation plus any profile-enabled plugin with no agent-facing surface (e.g. a gateway spend tracker in a room).
   */
  private observerPluginsOf(conversationId: string): CanvasPlugin[] {
    const active = new Set(this.pluginsOf(conversationId));
    return this.profilePluginsOf(conversationId).filter((plugin) => active.has(plugin) || isHostObserverOnly(plugin.host));
  }

  /** The observers, and the plugin that started the conversation of its own, whatever its profile or sandbox lets in. */
  private activityListenersOf(conversationId: string): CanvasPlugin[] {
    const observers = this.observerPluginsOf(conversationId);
    const owner = this.store.findConversation(conversationId)?.ownedByPlugin;
    return this.plugins.filter((plugin) => (plugin.manifest.name === owner || observers.includes(plugin)) && plugin.host.activity);
  }

  /** The plugins that give a conversation something of their own, by name, with their titles, tools and effective scope. */
  conversationPlugins(): ConversationPlugin[] {
    return this.plugins
      .filter(({ host }) => actsOnConversations(host))
      .map((plugin) => ({
        plugin: plugin.manifest.name,
        title: plugin.manifest.title,
        tools: Object.keys(plugin.host.tools),
        scope: this.scopeOf(plugin),
      }));
  }

  /** The guidance of the plugins the conversation's profile has on, with what each adds for that profile, which a conversation a plugin's tool started and a side chat don't get. Rooms and workspace sandboxes never offer plugin_install or plugin_enable. */
  guidanceFor(conversationId: string): CanvasPluginGuidance {
    const conversation = this.store.findConversation(conversationId);
    if (conversation && worksForARoom(conversation)) {
      if (!conversation.roomId) return NO_CANVAS_PLUGINS;
      const plugins = this.pluginsOf(conversationId);
      if (plugins.length === 0) return NO_CANVAS_PLUGINS;
      return this.guidanceOf(plugins, (plugin) => this.waitsToBeLoaded(plugin, conversation), { offerInstall: false });
    }
    const inWorkspaceSandbox = this.workspaceSandboxPluginsOf(conversation) !== null;
    const plugins = this.pluginsOf(conversationId);
    if (inWorkspaceSandbox && plugins.length === 0) return NO_CANVAS_PLUGINS;
    const enableable = inWorkspaceSandbox ? [] : this.enableableFor(conversationId);
    const addedByPlugin = plugins.map((plugin) => ({ plugin, added: this.addedGuidanceOf(plugin, conversationId) }));
    const direct = addedByPlugin.flatMap(({ plugin, added }) => directToolsOf(plugin, added));
    const guidance = this.guidanceOf(plugins, (plugin) => this.waitsToBeLoaded(plugin, conversation), { offerInstall: !inWorkspaceSandbox, direct });
    const withEnableable = (combined: CanvasPluginGuidance): CanvasPluginGuidance =>
      enableable.length === 0
        ? combined
        : {
            ...combined,
            toolNames: [...new Set([...combined.toolNames, PLUGIN_ENABLE_TOOL])],
            instructions: [...combined.instructions, ...enableablePluginsGuidance(enableable)],
          };
    const finalize = (combined: CanvasPluginGuidance) => (inWorkspaceSandbox ? combined : this.withOfferedPlugins(withEnableable(combined)));
    const added = addedByPlugin.flatMap(({ added }) => added ?? []);
    return finalize({
      ...guidance,
      instructions: [...added.flatMap(({ instructions }) => instructions ?? []), ...guidance.instructions],
      often: [...guidance.often, ...added.flatMap(({ often }) => often ?? [])],
    });
  }

  /** Plugins enabled for owner conversations on a profile (outside rooms and sandboxes). */
  private pluginsForProfile(profileId: string): CanvasPlugin[] {
    const turnedOff = this.pluginsOffFor(this.store.findProfile(profileId));
    return this.plugins.filter(({ manifest }) => !turnedOff.includes(manifest.name));
  }

  /** Workspace-scoped plugins that default to chosen-workspaces-only and are enabled on `profileId` (for opencode's shared profile server). */
  enableableForProfile(profileId: string): EnableablePlugin[] {
    const profileOff = this.pluginsOffFor(this.store.findProfile(profileId));
    const chosenOnly = effectivePluginsChosenOnly(this.store.pluginWorkspaceDefaults(), this.manifestWorkspaceDefaults());
    const catalogOf = (name: string) => this.catalog?.all.find((each) => each.name === name);
    const byName = new Map<string, EnableablePlugin>();
    for (const plugin of this.plugins) {
      const { name, title, tagline, description } = plugin.manifest;
      if (!this.isWorkspaceScoped(plugin) || profileOff.includes(name) || !chosenOnly.includes(name)) continue;
      const catalogEntry = catalogOf(name);
      const shownTagline = tagline ?? (summaryOf(plugin) || null) ?? catalogEntry?.tagline ?? null;
      byName.set(name, { name, title, tagline: shownTagline, description: description ?? catalogEntry?.description ?? shownTagline, kind: "canvas" });
    }
    for (const app of this.readEnableableAppsByDefault()) {
      if (profileOff.includes(app.name)) continue;
      const catalogEntry = catalogOf(app.name);
      const existing = byName.get(app.name);
      if (existing) byName.set(app.name, { ...existing, kind: "both" });
      else byName.set(app.name, { ...app, tagline: app.tagline ?? catalogEntry?.tagline ?? null, description: app.description ?? catalogEntry?.description ?? app.tagline ?? null });
    }
    return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Guidance for a shared opencode profile canvas server: every plugin enabled on that profile, with profile-level guidance. */
  guidanceForProfile(profileId: string): CanvasPluginGuidance {
    const profile = this.store.findProfile(profileId);
    const plugins = this.pluginsForProfile(profileId);
    const addedByPlugin = new Map(plugins.map((plugin) => [plugin.manifest.name, this.addedGuidanceOfProfile(plugin, profile)]));
    const direct = plugins.flatMap((plugin) => directToolsOf(plugin, addedByPlugin.get(plugin.manifest.name)));
    const guidance = this.guidanceOf(plugins, (plugin) => loadsOnRequest(plugin) && addedByPlugin.get(plugin.manifest.name) === undefined, { offerInstall: true, direct });
    const added = [...addedByPlugin.values()].filter((each): each is NonNullable<typeof each> => each !== undefined);
    const enableable = this.enableableForProfile(profileId);
    const withEnableable: CanvasPluginGuidance = {
      ...guidance,
      toolNames: [...new Set([...guidance.toolNames, ...(enableable.length > 0 ? [PLUGIN_ENABLE_TOOL] : [])])],
      instructions: [...added.flatMap(({ instructions }) => instructions ?? []), ...guidance.instructions, ...enableablePluginsGuidance(enableable)],
      often: [...guidance.often, ...added.flatMap(({ often }) => often ?? [])],
    };
    return this.withOfferedPlugins(withEnableable);
  }

  /** The plugins that load on request and the conversation hasn't asked for already: the same for its whole session, as plugin_load is loaded up front. */
  private waitingPlugins(conversationId: string): CanvasPlugin[] {
    const conversation = this.store.findConversation(conversationId);
    return this.pluginsOf(conversationId).filter((plugin) => this.waitsToBeLoaded(plugin, conversation));
  }

  /** The plugin tools that the conversation's profile guidance puts straight in its tool list. */
  directToolsFor(conversationId: string): string[] {
    return this.pluginsOf(conversationId).flatMap((plugin) => directToolsOf(plugin, this.addedGuidanceOf(plugin, conversationId)));
  }

  /** The plugin tools that a profile's guidance puts straight in the tool list of its conversations, as the profile stands. */
  directToolsForProfile(profile: Profile | undefined): string[] {
    if (!profile) return [];
    const turnedOff = this.pluginsOffFor(profile);
    return this.plugins
      .filter(({ manifest }) => !turnedOff.includes(manifest.name))
      .flatMap((plugin) => directToolsOf(plugin, this.addedGuidanceOfProfile(plugin, profile)));
  }

  /** The reminders the plugins give for the conversation's profile, which the agent hears with each message the user sends. */
  private remindersFor(conversationId: string): CanvasNote[] {
    return this.pluginsOf(conversationId).flatMap((plugin) => {
      const reminder = this.addedGuidanceOf(plugin, conversationId)?.reminder?.trim();
      return reminder ? [{ text: reminder, heard: () => {} }] : [];
    });
  }

  /** What the plugin adds for the conversation's profile, as its guidanceFor says; nothing for a conversation that gets no profile guidance. */
  private addedGuidanceOf(plugin: CanvasPlugin, conversationId: string): ProfileGuidance | undefined {
    if (!getsProfileGuidance(this.store.findConversation(conversationId))) return undefined;
    try {
      return plugin.host.guidanceFor?.((id) => this.settingFor(plugin, conversationId, id)) ?? undefined;
    } catch (error) {
      console.error(`the ${plugin.manifest.name} plugin failed to give guidance for conversation ${conversationId}:`, error);
      return undefined;
    }
  }

  private addedGuidanceOfProfile(plugin: CanvasPlugin, profile: Profile | undefined) {
    try {
      return (
        plugin.host.guidanceFor?.((id) => {
          const setting = this.profileSettingNamed(plugin, id);
          return this.readSetting(setting, profileSettingValue(profile?.pluginSettings, plugin.manifest.name, setting), profile ?? null);
        }) ?? undefined
      );
    } catch (error) {
      console.error(`the ${plugin.manifest.name} plugin failed to give guidance for profile ${profile?.id ?? "none"}:`, error);
      return undefined;
    }
  }

  private profileSettingNamed(plugin: CanvasPlugin, id: string) {
    const setting = plugin.manifest.profileSettings?.find((each) => each.id === id);
    if (!setting) throw new Error(`${plugin.manifest.name} has no profile setting ${id}; its plugin.json names ${plugin.manifest.profileSettings?.map((each) => each.id).join(", ") || "none"}.`);
    return setting;
  }

  /** What the conversation chose in its top bar, else what its profile set, else the default, as the plugin reads it. */
  private settingFor(plugin: CanvasPlugin, conversationId: string, id: string): string | null {
    const setting = this.profileSettingNamed(plugin, id);
    const conversation = this.store.findConversation(conversationId);
    const profile = conversation?.profileId ? this.store.findProfile(conversation.profileId) : undefined;
    return this.readSetting(setting, conversationSettingValue(conversation, profile, plugin.manifest.name, setting, plugin.manifest.profileSettings), profile ?? null);
  }

  /** A profile by its name as it is now, and typed text with the variables of the profile's environment it names read. */
  private readSetting(setting: PluginProfileSetting, value: string, profile: Profile | null): string | null {
    if (isTextSetting(setting)) return readTextSetting(setting, value, environmentOf(profile)) || null;
    if (isProfileSetting(setting)) return (value && this.store.findProfile(value)?.name) || null;
    return value || null;
  }

  private profilesSettings(plugin: CanvasPlugin): ProfilesSettings {
    return {
      profiles: () => this.pluginProfiles(),
      settingOfProfile: (profileName, id) => {
        const setting = this.profileSettingNamed(plugin, id);
        const profile = this.store.listProfiles().find(({ name }) => name === profileName);
        if (!profile) throw new Error(`No profile is named ${profileName}; there are ${this.pluginProfiles().map(({ name }) => name).join(", ")}.`);
        return this.readSetting(setting, profileSettingValue(profile.pluginSettings, plugin.manifest.name, setting), profile);
      },
    };
  }

  /** The plugin's check of what the Profiles dialog holds for it, saved or not; resolves to its answer, and throws its problem. */
  async checkProfile(name: string, draft: ProfileDraft): Promise<string> {
    const plugin = this.plugins.find(({ manifest }) => manifest.name === name);
    if (!plugin?.host.checkProfile) throw new Error(plugin ? `${plugin.manifest.title} checks no profile settings.` : `No plugin named ${name} is installed.`);
    return String(await plugin.host.checkProfile(this.draftSettingReader(plugin, draft)));
  }

  /** A profile the Profiles dialog holds, saved or not, read as `profileSetting` reads a saved one. */
  private draftSettingReader(plugin: CanvasPlugin, draft: ProfileDraft) {
    const profile: Profile = { ...draft, id: draft.id ?? "", createdAt: 0 };
    return (id: string) => {
      const declared = this.profileSettingNamed(plugin, id);
      return this.readSetting(declared, profileSettingValue(draft.pluginSettings, plugin.manifest.name, declared), profile);
    };
  }

  /** The plugins that check a profile's settings, by name. */
  checkingProfiles(): Set<string> {
    return new Set(this.plugins.filter(({ host }) => host.checkProfile).map(({ manifest }) => manifest.name));
  }

  /** What the plugin says the settings will do, as markdown; null when it says nothing, fails or takes over a second. */
  async describeSettings(name: string, of: SettingsDescribed, waitMs = DESCRIBE_SETTINGS_WAIT_MS): Promise<string | null> {
    const plugin = this.plugins.find(({ manifest }) => manifest.name === name);
    if (!plugin?.host.describeSettings || typeof of !== "object" || of === null) return null;
    try {
      if (!("profile" in of) && !this.store.findConversation(of.conversationId)) return null;
      const setting = "profile" in of ? this.draftSettingReader(plugin, of.profile) : (id: string) => this.settingFor(plugin, of.conversationId, id);
      const given = await settledWithin(Promise.resolve(plugin.host.describeSettings(setting)), waitMs);
      return typeof given === "string" && given.trim() !== "" ? given.trim() : null;
    } catch (error) {
      console.error(`the ${name} plugin failed to describe its settings:`, error);
      return null;
    }
  }

  /** The plugins that say what their settings will do, by name. */
  describingSettings(): Set<string> {
    return new Set(this.plugins.filter(({ host }) => host.describeSettings).map(({ manifest }) => manifest.name));
  }

  /** What each plugin shows in the conversation's statusline; a plugin whose hook fails or shows nothing is left out. */
  statuslineChips(conversationId: string): PluginStatuslineChips[] {
    const conversation = this.store.findConversation(conversationId);
    if (!conversation) return [];
    return this.observerPluginsOf(conversationId).flatMap((plugin) => {
      if (!plugin.host.statusline) return [];
      try {
        const chips: StatuslineChip[] = validStatuslineChips(plugin.host.statusline(this.statuslineContext(plugin, conversation)));
        return chips.length > 0 ? [{ plugin: plugin.manifest.name, title: plugin.manifest.title, chips, hasWindow: plugin.host.window !== undefined }] : [];
      } catch (error) {
        console.error(`the statusline of the ${plugin.manifest.name} plugin failed for conversation ${conversationId}:`, error);
        return [];
      }
    });
  }

  /** What a profile-enabled plugin knows the conversation actually cost, in place of its agent's estimate; null if none reports one or it times out. */
  async conversationSpend(conversationId: string, since: number | null, waitMs = CONVERSATION_SPEND_WAIT_MS): Promise<ConversationSpend | null> {
    const conversation = this.store.findConversation(conversationId);
    if (!conversation) return null;
    for (const plugin of this.profilePluginsOf(conversationId)) {
      if (!plugin.host.conversationSpend) continue;
      try {
        const given = await settledWithin(Promise.resolve(plugin.host.conversationSpend(this.statuslineContext(plugin, conversation), since)), waitMs);
        if (given === TIMED_OUT) continue;
        const spend = validConversationSpend(given);
        if (spend) return spend;
      } catch (error) {
        console.error(`the conversationSpend hook of the ${plugin.manifest.name} plugin failed for conversation ${conversationId}:`, error);
      }
    }
    return null;
  }

  /** Each plugin's advice on the conversation's context, as it gave it; a plugin whose hook fails, gives none or doesn't answer in time is left out. */
  async contextHints(conversationId: string, waitMs = CONTEXT_HINT_WAIT_MS): Promise<PluginContextHint[]> {
    const conversation = this.store.findConversation(conversationId);
    if (!conversation) return [];
    const hints = await Promise.all(this.observerPluginsOf(conversationId).map((plugin) => this.contextHintOf(plugin, conversation, waitMs)));
    return hints.flatMap((hint) => hint ?? []);
  }

  private async contextHintOf(plugin: CanvasPlugin, conversation: Conversation, waitMs: number): Promise<PluginContextHint | null> {
    if (!plugin.host.contextHint) return null;
    try {
      const given = await settledWithin(Promise.resolve(plugin.host.contextHint(this.statuslineContext(plugin, conversation))), waitMs);
      const hint = given === TIMED_OUT ? null : validContextHint(given);
      return hint ? { plugin: plugin.manifest.name, title: plugin.manifest.title, ...hint } : null;
    } catch (error) {
      console.error(`the context hint of the ${plugin.manifest.name} plugin failed for conversation ${conversation.id}:`, error);
      return null;
    }
  }

  private usageHistoryExtras(): UsageHistoryExtras {
    return {
      currentPlanLimitsOf: (profileId, now) => this.readCurrentPlanLimits(profileId, now),
      subagentUsageOf: (conversationId, toolCallIds) => this.readSubagentUsage(conversationId, toolCallIds),
      conversationSpendOf: (conversationId) => this.conversationSpend(conversationId, null),
      canCompactOf: (conversationId) => this.checkAgentHasCommand(conversationId, COMPACT_COMMAND),
    };
  }

  private usageHistoryOf(conversationId: string) {
    return usageHistoryOf(this.store, conversationId, (id, since) => this.readModelRequests(id, since), this.usageHistoryExtras());
  }

  private pluginUsageAccess(plugin: CanvasPlugin): PluginUsageAccess {
    const pluginName = plugin.manifest.name;
    const isProfileAllowed = (profileId: string | null) => {
      if (profileId === null) return true;
      const profile = this.store.findProfile(profileId);
      return profile ? !this.pluginsOffFor(profile).includes(pluginName) : false;
    };
    return {
      overview: (since) =>
        usageOverviewOf(
          this.store,
          since,
          (profile) => !this.pluginsOffFor(profile).includes(pluginName),
          (profileId, now) => this.readCurrentPlanLimits(profileId, now),
        ),
      profileRequests: async (profileId, since) => {
        if (!isProfileAllowed(profileId)) return [];
        return profileRequestsOf(this.store, profileId, since, (id, s) => this.readModelRequests(id, s));
      },
      conversationDetail: async (conversationId) => {
        const conversation = this.store.findConversation(conversationId);
        if (!conversation || !isProfileAllowed(conversation.profileId)) return null;
        return conversationUsageDetailOf(this.store, conversationId, (id, s) => this.readModelRequests(id, s), this.usageHistoryExtras());
      },
      stats: async (query = {}) => {
        if (this.store.path === ":memory:") throw new Error("Usage stats require a file-backed Mirador database.");
        const options = { pluginTools: this.toolTitles(), excerpts: true };
        return query.tool
          ? toolReportApart(this.store.path, { ...query, tool: query.tool }, options)
          : usageReportApart(this.store.path, query, options);
      },
    };
  }

  private statuslineContext(plugin: CanvasPlugin, conversation: Conversation): StatuslineContext {
    const profile = conversation.profileId ? (this.store.findProfile(conversation.profileId) ?? null) : null;
    return {
      conversationId: conversation.id,
      conversationTitle: conversation.title,
      sessionId: conversation.acpSessionId,
      agent: conversation.harness,
      profile: profile?.name ?? null,
      createdAt: conversation.createdAt,
      profileSetting: (id) => this.settingFor(plugin, conversation.id, id),
      storage: this.storageOf(plugin),
      usageHistory: this.usageHistoryOf(conversation.id),
    };
  }

  /** By conversation, the plugins' settings the user changed in its top bar since the agent last heard, worded when it hears. */
  private readonly changedSettings = new Map<string, Map<string, { plugin: CanvasPlugin; id: string }>>();

  /**
   * The user changed one of a plugin's profile settings in a conversation's top bar. Its session read its guidance when it
   * began, so the agent hears of the change with the next message; a conversation without a session yet will read it then.
   */
  settingChanged(conversationId: string, pluginName: string, id: string) {
    const plugin = this.pluginsOf(conversationId).find(({ manifest }) => manifest.name === pluginName);
    if (!this.store.findConversation(conversationId)?.acpSessionId || !plugin) return;
    this.profileSettingNamed(plugin, id);
    const changed = this.changedSettings.get(conversationId) ?? new Map<string, { plugin: CanvasPlugin; id: string }>();
    this.changedSettings.set(conversationId, changed.set(`${pluginName}/${id}`, { plugin, id }));
  }

  /** The plugin's settings whose choice of a model or effort no longer holds once the conversation chooses another profile in this one. */
  dependentSettingsOf(pluginName: string, profileSettingId: string): string[] {
    const settings = this.plugins.find(({ manifest }) => manifest.name === pluginName)?.manifest.profileSettings ?? [];
    return dependentSettingsOf(settings, profileSettingId).map(({ id }) => id);
  }

  /** Legacy key a profile setting replaced, if any, so clearing or writing the setting removes stale legacy overrides too. */
  legacyIdOf(pluginName: string, settingId: string): string | undefined {
    return this.plugins.find(({ manifest }) => manifest.name === pluginName)?.manifest.profileSettings?.find(({ id }) => id === settingId)?.legacyId;
  }

  /** As the setting is now, so a profile switch since the change, which clears the conversation's choice, is told right. */
  private settingNoteText(plugin: CanvasPlugin, conversationId: string, id: string) {
    const setting = this.profileSettingNamed(plugin, id);
    const label = settingLabelWithGroup(setting, plugin.manifest.profileSettingGroups);
    const value = this.settingFor(plugin, conversationId, id) ?? "none";
    const chosen = storedSettingValue(this.store.findConversation(conversationId)?.pluginSettings?.[plugin.manifest.name], setting) !== undefined;
    return chosen
      ? `${label} for this conversation is now ${value}: the user chose it, in place of what your instructions say of it.`
      : `${label} for this conversation is back to its profile's: ${value}.`;
  }

  private settingNotesFor(conversationId: string): CanvasNote[] {
    const changed = this.changedSettings.get(conversationId);
    return [...(changed ?? [])].map(([key, { plugin, id }]) => {
      const text = this.settingNoteText(plugin, conversationId, id);
      return { text, heard: () => void (this.settingNoteText(plugin, conversationId, id) === text && changed?.delete(key)) };
    });
  }

  /** Hands every plugin that hears activity what happened in a conversation, once the event is done with, so no plugin holds up the agent. */
  activity(conversationId: string, activity: PluginActivity) {
    const listening = this.activityListenersOf(conversationId);
    const conversation = listening.length > 0 ? this.store.findConversation(conversationId) : undefined;
    if (!conversation) return;
    const event: PluginActivityEvent = { ...activity, conversationId, conversationTitle: conversation.title, sessionId: conversation.acpSessionId, at: Date.now() };
    queueMicrotask(() => listening.forEach((plugin) => this.tellActivity(plugin, event)));
  }

  private tellActivity(plugin: CanvasPlugin, event: PluginActivityEvent) {
    const failed = (error: unknown) => console.error(`the activity hook of the ${plugin.manifest.name} plugin failed:`, error);
    try {
      const context = { ...this.windowContext(plugin), profileSetting: (id: string) => this.settingFor(plugin, event.conversationId, id) };
      Promise.resolve(plugin.host.activity?.(event, context)).catch(failed);
    } catch (error) {
      failed(error);
    }
  }

  /** The plugins that have a window of their own, their titles by name. */
  windowTitles(): Record<string, string> {
    return Object.fromEntries(this.plugins.filter(({ host }) => host.window).map(({ manifest }) => [manifest.name, manifest.title]));
  }

  windowStateMessage(name: string): ServerMessage {
    try {
      const plugin = this.withWindow(name);
      return { type: "plugin-window.state", plugin: name, state: plugin.host.window!.state(this.windowContext(plugin)) ?? null, problem: null };
    } catch (error) {
      return { type: "plugin-window.state", plugin: name, state: null, problem: messageOf(error) };
    }
  }

  /** The user's action in a plugin's own window, for its host code; resolves to its reply. */
  async actInWindow(name: string, action: unknown): Promise<unknown> {
    const plugin = this.withWindow(name);
    if (!plugin.host.window!.action) throw new Error(`${plugin.manifest.title} takes no actions from its window.`);
    return (await plugin.host.window!.action(action, this.windowContext(plugin))) ?? null;
  }

  private withWindow(name: string) {
    const plugin = this.plugins.find(({ manifest }) => manifest.name === name);
    if (!plugin?.host.window) throw new Error(plugin ? `${plugin.manifest.title} has no window of its own.` : `No plugin named ${name} is installed.`);
    return plugin;
  }

  private readonly windowsSettling = new Set<string>();

  private windowContext(plugin: CanvasPlugin): PluginWindowContext {
    return {
      storage: this.storageOf(plugin),
      windowChanged: () => this.windowChanged(plugin.manifest.name),
      usage: this.pluginUsageAccess(plugin),
      ...this.profilesSettings(plugin),
    };
  }

  private windowChanged(name: string) {
    if (this.windowsSettling.has(name)) return;
    this.windowsSettling.add(name);
    setTimeout(() => {
      this.windowsSettling.delete(name);
      this.hub.publishToPluginWindows(name, this.windowStateMessage(name));
    }, WINDOW_STATE_SETTLES_MS);
  }

  /** The plugins that have a workspace tab, their titles by name. */
  workspaceTabTitles(): Record<string, string> {
    return Object.fromEntries(this.plugins.filter(({ host }) => host.workspaceTab).map(({ manifest }) => [manifest.name, manifest.title]));
  }

  /** Every workspace tab's state in the workspace, one message each, as each settles. */
  workspaceTabStateMessages(workspaceId: string): Promise<ServerMessage>[] {
    return this.plugins.filter(({ host }) => host.workspaceTab).map((plugin) => this.workspaceTabStateMessage(plugin, workspaceId));
  }

  /** Starts at the clock, so states asked for after a restart still come after those asked for before it. */
  private tabStatesAsked = Date.now();

  private async workspaceTabStateMessage(plugin: CanvasPlugin, workspaceId: string): Promise<ServerMessage> {
    const about = { type: "plugin-tab.state" as const, plugin: plugin.manifest.name, workspaceId, seq: ++this.tabStatesAsked };
    if (!this.isEnabledInWorkspace(plugin.manifest.name, workspaceId)) {
      return { ...about, shown: false, state: null, problem: null };
    }
    try {
      const tab = plugin.host.workspaceTab!;
      const context = this.workspaceTabContext(plugin, workspaceId);
      const shown = tab.shows ? await tab.shows(context) : true;
      return { ...about, shown, state: shown ? ((await tab.state(context)) ?? null) : null, problem: null };
    } catch (error) {
      return { ...about, shown: true, state: null, problem: messageOf(error) };
    }
  }

  /** The loaded canvas plugins whose host implements Plugin API 39 `workspaceTransfer`, for settings export. */
  workspaceExporters(): PluginWorkspaceExporter[] {
    return this.plugins.flatMap((plugin) =>
      plugin.host.workspaceTransfer
        ? [
            {
              name: plugin.manifest.name,
              exportWorkspace: (context, options) => plugin.host.workspaceTransfer!.exportWorkspace(context, options),
            },
          ]
        : [],
    );
  }

  /** The loaded canvas plugins whose host implements Plugin API 39 `workspaceTransfer`, for settings import. */
  workspaceTransferHosts(): PluginWorkspaceTransferHost[] {
    return this.plugins.flatMap((plugin) =>
      plugin.host.workspaceTransfer
        ? [
            {
              name: plugin.manifest.name,
              title: plugin.manifest.title,
              planImportWorkspace: (data, context) => plugin.host.workspaceTransfer!.planImportWorkspace(data, context),
              importWorkspace: (data, context) => plugin.host.workspaceTransfer!.importWorkspace(data, context),
              notifyWorkspaceChanged: (workspaceId) => {
                if (plugin.host.workspaceTab) this.workspaceTabChanged(plugin, workspaceId);
              },
            },
          ]
        : [],
    );
  }

  /** The user's action in a plugin's workspace tab, for its host code; resolves to its reply. */
  async actInWorkspaceTab(name: string, workspaceId: string, action: unknown): Promise<unknown> {
    const plugin = this.plugins.find(({ manifest }) => manifest.name === name);
    const tab = plugin?.host.workspaceTab;
    if (!plugin || !tab) throw new Error(plugin ? `${plugin.manifest.title} has no workspace tab.` : `No plugin named ${name} is installed.`);
    if (!this.isEnabledInWorkspace(name, workspaceId)) throw new Error(`${plugin.manifest.title} isn't enabled in this workspace.`);
    if (!tab.action) throw new Error(`${plugin.manifest.title} takes no actions from its tab.`);
    return (await tab.action(action, this.workspaceTabContext(plugin, workspaceId))) ?? null;
  }

  private workspaceTabContext(plugin: CanvasPlugin, workspaceId: string): WorkspaceTabContext {
    const workspace = this.store.findWorkspace(workspaceId);
    if (!workspace) throw new Error(`No workspace ${workspaceId} is open in Mirador.`);
    const shared = this.storageOf(plugin);
    const keyed = (key: string) => `workspace:${workspaceId}:${key}`;
    return {
      ...this.readsTimes(),
      workspace: { id: workspace.id, name: workspace.name, folder: workspace.path },
      storage: { get: (key) => shared.get(keyed(key)), set: (key, value) => shared.set(keyed(key), value) },
      sharedStorage: shared,
      changed: () => this.workspaceTabChanged(plugin, workspaceId),
      profiles: () => {
        if (plugin.host.workspaceTab) this.tabsListingProfiles.add(plugin);
        return this.pluginProfiles();
      },
      startConversation: async (start) => {
        if (plugin.manifest.startsConversations !== true) {
          throw new Error(`${plugin.manifest.title} can't start conversations of its own: its plugin.json doesn't set startsConversations.`);
        }
        const { fold, ...rest } = namesProfiles(plugin) ? this.onProfileNamed(start) : start;
        const keptInFold = plugin.manifest.api >= PLUGIN_FOLD_API && fold !== undefined;
        return this.startInWorkspace(workspaceId, plugin.manifest.title, rest, { plugin: plugin.manifest.name, ...(keptInFold && { fold: pluginFoldOf(fold) }) });
      },
      profileChoices: async (profile) => {
        const options = await this.askProfileChoices(namesProfiles(plugin) ? profileNamed(this.store, profile).id : profile);
        return options && offeredChoices(options);
      },
      notify: (said) => this.tellUser(workspace.name, pluginNotificationText(said)),
      bringUp: (conversationId) => this.bringUp(workspaceId, plugin.manifest.name, conversationId),
    };
  }

  private onProfileNamed(start: unknown): WorkspaceConversationStart {
    const { profile, ...rest } = start as StartOnNamedProfile;
    return { ...rest, profileId: profileNamed(this.store, profile).id };
  }

  private readonly tabsSettling = new Set<string>();

  /** The plugins with a workspace tab that read the profiles, whose tabs' state may list them. */
  private readonly tabsListingProfiles = new Set<CanvasPlugin>();

  /** A profile was saved or deleted, or its agent named its models anew: the tabs that read the profiles are asked for their state again, in every workspace, and room tabs that read agents too. */
  profilesChanged() {
    for (const plugin of this.tabsListingProfiles) this.store.listWorkspaces().forEach(({ id }) => this.workspaceTabChanged(plugin, id));
    for (const room of this.store.listRooms()) this.roomChanged(room.id);
  }

  /** A workspace's enabled plugins changed: push fresh workspace-tab state immediately to open subscribers. */
  workspacePluginsChanged(workspaceId: string, pluginNames?: readonly string[]) {
    for (const plugin of this.plugins) {
      if (!plugin.host.workspaceTab) continue;
      if (pluginNames && !pluginNames.includes(plugin.manifest.name)) continue;
      void this.workspaceTabStateMessage(plugin, workspaceId).then((message) => this.hub.publishToPluginTabs(workspaceId, message));
    }
  }

  /** A plugin's global workspace default changed: push fresh workspace-tab state across every open workspace. */
  allWorkspacePluginsChanged(pluginNames?: readonly string[]) {
    for (const workspace of this.store.listWorkspaces()) {
      if (workspace.forBroughtAgents) continue;
      this.workspacePluginsChanged(workspace.id, pluginNames);
    }
  }

  private workspaceTabChanged(plugin: CanvasPlugin, workspaceId: string) {
    const key = `${plugin.manifest.name}\n${workspaceId}`;
    if (this.tabsSettling.has(key)) return;
    this.tabsSettling.add(key);
    setTimeout(() => {
      this.tabsSettling.delete(key);
      void this.workspaceTabStateMessage(plugin, workspaceId).then((message) => this.hub.publishToPluginTabs(workspaceId, message));
    }, WINDOW_STATE_SETTLES_MS);
  }

  /** The plugins that have a room tab, their titles by name. */
  roomTabTitles(): Record<string, string> {
    return Object.fromEntries(this.plugins.filter(({ host }) => host.roomTab).map(({ manifest }) => [manifest.name, manifest.title]));
  }

  /** Every enabled room tab's state in the room, one message each, as each settles. */
  roomTabStateMessages(roomId: string): Promise<ServerMessage>[] {
    const room = this.store.findRoom(roomId);
    if (!room) return [];
    return this.plugins
      .filter(({ manifest, host }) => host.roomTab && room.plugins.includes(manifest.name))
      .map((plugin) => this.roomTabStateMessage(plugin, roomId));
  }

  private async roomTabStateMessage(plugin: CanvasPlugin, roomId: string): Promise<ServerMessage> {
    const about = { type: "room-tab.state" as const, plugin: plugin.manifest.name, roomId, seq: ++this.tabStatesAsked };
    try {
      const tab = plugin.host.roomTab!;
      const context = this.roomTabContext(plugin, roomId);
      const shown = tab.shows ? await tab.shows(context) : true;
      return { ...about, shown, state: shown ? ((await tab.state(context)) ?? null) : null, problem: null };
    } catch (error) {
      return { ...about, shown: true, state: null, problem: messageOf(error) };
    }
  }

  /** The owner's or an approver's action in a plugin's room tab, for its host code; resolves to its reply. */
  async actInRoomTab(name: string, roomId: string, action: unknown): Promise<unknown> {
    const plugin = this.plugins.find(({ manifest }) => manifest.name === name);
    const tab = plugin?.host.roomTab;
    if (!plugin || !tab) throw new Error(plugin ? `${plugin.manifest.title} has no room tab.` : `No plugin named ${name} is installed.`);
    if (!tab.action) throw new Error(`${plugin.manifest.title} takes no actions from its room tab.`);
    return (await tab.action(action, this.roomTabContext(plugin, roomId))) ?? null;
  }

  private roomTabContext(plugin: CanvasPlugin, roomId: string): RoomTabContext {
    const room = this.store.findRoom(roomId);
    if (!room) throw new Error(`No room ${roomId} exists in Mirador.`);
    if (!room.plugins.includes(plugin.manifest.name)) throw new Error(`${plugin.manifest.title} is not enabled in this room.`);
    const workspace = this.store.findWorkspace(room.workspaceId);
    if (!workspace) throw new Error(`The workspace of room ${room.name} is gone.`);
    const shared = this.storageOf(plugin);
    const keyed = (key: string) => `room:${roomId}:${key}`;
    return {
      ...this.readsTimes(),
      room: { id: room.id, name: room.name, workspace: { id: workspace.id, name: workspace.name, folder: workspace.path } },
      storage: { get: (key) => shared.get(keyed(key)), set: (key, value) => shared.set(keyed(key), value) },
      sharedStorage: shared,
      changed: () => this.roomTabChanged(plugin, roomId),
      agents: () => {
        if (plugin.host.roomTab) this.roomTabsListingAgents.add(plugin);
        return this.roomAgentsOf(roomId);
      },
      postMessage: (post) => {
        if (plugin.manifest.postsInRooms !== true) {
          throw new Error(`${plugin.manifest.title} can't post in rooms of its own: its plugin.json doesn't set postsInRooms.`);
        }
        const live = this.store.findRoom(roomId);
        if (!live || !live.plugins.includes(plugin.manifest.name)) {
          throw new Error(`${plugin.manifest.title} is not enabled in this room.`);
        }
        return this.postInRoom(roomId, plugin.manifest.title, post);
      },
    };
  }

  private roomAgentsOf(roomId: string): PluginRoomAgent[] {
    const room = this.store.findRoom(roomId);
    if (!room) return [];
    const people = this.store.listPeople();
    const profiles = this.store.listProfiles();
    return room.agents.flatMap(({ profileId, brought }): PluginRoomAgent[] => {
      if (brought) {
        const bringer = personGoesBy(people.find(({ id }) => id === brought.personId), PERSON_WITHOUT_A_NAME);
        return [{ id: profileId, name: broughtAgentName(bringer, brought.name), agent: brought.harness, brought: true, here: brought.here }];
      }
      const profile = profiles.find(({ id }) => id === profileId);
      if (!profile) return [];
      return [{ id: profile.id, name: profile.name, agent: profile.harness, brought: false, here: true }];
    });
  }

  private readonly roomTabsSettling = new Set<string>();
  private readonly roomTabsListingAgents = new Set<CanvasPlugin>();

  /** A room's agents or name changed: enabled room tabs that listed its agents refresh. */
  roomChanged(roomId: string) {
    const room = this.store.findRoom(roomId);
    if (!room) return;
    for (const plugin of this.roomTabsListingAgents) {
      if (room.plugins.includes(plugin.manifest.name)) this.roomTabChanged(plugin, roomId);
    }
  }

  /** A room's enabled plugins changed: push state for every enabled room-tab plugin to subscribers of that room. */
  roomPluginsChanged(roomId: string) {
    const room = this.store.findRoom(roomId);
    if (!room) return;
    for (const plugin of this.plugins) {
      if (plugin.host.roomTab && room.plugins.includes(plugin.manifest.name)) this.roomTabChanged(plugin, roomId);
    }
  }

  private roomTabChanged(plugin: CanvasPlugin, roomId: string) {
    const key = `${plugin.manifest.name}\n${roomId}`;
    if (this.roomTabsSettling.has(key)) return;
    this.roomTabsSettling.add(key);
    setTimeout(() => {
      this.roomTabsSettling.delete(key);
      const room = this.store.findRoom(roomId);
      if (!room || !room.plugins.includes(plugin.manifest.name)) return;
      void this.roomTabStateMessage(plugin, roomId).then((message) => this.hub.publishToRoomTabs(roomId, message));
    }, WINDOW_STATE_SETTLES_MS);
  }

  /** Tells plugins enabled in `roomId` that hook `roomAnswer` about a posted agent answer, never holding up the room. */
  roomAnswered(roomId: string, event: PluginRoomAnswerEvent) {
    const room = this.store.findRoom(roomId);
    if (!room) return;
    for (const plugin of this.plugins) {
      if (!plugin.host.roomAnswer || plugin.manifest.api < ROOM_TAB_API || !room.plugins.includes(plugin.manifest.name)) continue;
      const failed = (error: unknown) => console.error(`roomAnswer of the ${plugin.manifest.name} plugin failed:`, error);
      try {
        Promise.resolve(plugin.host.roomAnswer(event, this.roomTabContext(plugin, roomId))).catch(failed);
      } catch (error) {
        failed(error);
      }
    }
  }

  /** Each plugin's tools, by name, with the plugin's title, for the timeline to name the plugin a tool call is from. */
  toolTitles(): Record<string, string> {
    return Object.fromEntries(this.plugins.flatMap(({ manifest, host }) => Object.keys(host.tools).map((tool) => [tool, manifest.title])));
  }

  /** Each loaded plugin's title by its name in plugin.json. */
  pluginTitles(): Record<string, string> {
    return Object.fromEntries(this.plugins.map(({ manifest }) => [manifest.name, manifest.title]));
  }

  /** The tools the user may run from the slash menu, as /<plugin>:<tool>. */
  commands(): PluginCommand[] {
    return this.plugins.flatMap((plugin) =>
      Object.entries(plugin.host.tools).flatMap(([tool, { command, input }]) =>
        command ? [{ name: commandName(plugin, tool), description: command.description, hint: argumentsHint(input), plugin: plugin.manifest.name }] : [],
      ),
    );
  }

  /**
   * Runs a command's tool for the user in the conversation, with the `key=value` arguments written after its name, checked
   * as an agent's call is; resolves to what the tool says, and throws what went wrong.
   */
  async runCommand(conversationId: string, name: string, writtenArguments = ""): Promise<string> {
    const conversation = this.store.findConversation(conversationId);
    if (!conversation) throw new HostProblemError({ code: "no-such-conversation", id: conversationId });
    const { plugin, tool } = this.commandTool(name);
    if (!this.pluginsOf(conversationId).includes(plugin)) {
      const sandboxPlugins = this.workspaceSandboxPluginsOf(conversation);
      if (sandboxPlugins !== null && !sandboxPlugins.includes(plugin.manifest.name)) {
        throw new HostProblemError({ code: "plugin-off-for-sandbox", plugin: plugin.manifest.title });
      }
      if (sandboxPlugins === null && !worksForARoom(conversation) && !this.isEnabledInWorkspace(plugin.manifest.name, conversation.workspaceId)) {
        const workspace = this.store.findWorkspace(conversation.workspaceId);
        throw new HostProblemError({ code: "plugin-off-for-workspace", plugin: plugin.manifest.title, workspace: workspace?.name ?? "" });
      }
      const profile = conversation.profileId ? this.store.findProfile(conversation.profileId) : undefined;
      throw new HostProblemError({ code: "plugin-off-for-profile", plugin: plugin.manifest.title, profile: profile?.name ?? "" });
    }
    const parsed = await fromJsonSchema(tool.input)["~standard"].validate(commandInput(writtenArguments, tool.input));
    if (parsed.issues) throw new Error(parsed.issues.map(({ message }) => message).join("; "));
    const said = String(await tool.run(parsed.value, this.toolContext(plugin, conversationId, "user")));
    this.recordLoaded(plugin, conversationId);
    return said;
  }

  private commandTool(name: string) {
    for (const plugin of this.plugins) {
      const tool = Object.entries(plugin.host.tools).find(([toolName, { command }]) => command && commandName(plugin, toolName) === name)?.[1];
      if (tool) return { plugin, tool };
    }
    throw new HostProblemError({ code: "plugin-command-unknown", command: name });
  }

  /** Where the canvas assets serve each plugin's canvas view, by plugin name. */
  viewPaths(): Record<string, string> {
    return Object.fromEntries(this.plugins.map((plugin) => [plugin.manifest.name, canvasViewPath(plugin)]));
  }

  viewCode(pathname: string): Uint8Array<ArrayBuffer> | null {
    return this.plugins.find((plugin) => canvasViewPath(plugin) === pathname)?.view.code ?? null;
  }

  /** Runs a plugin tool call from the history of a session Mirador continues again, if its tool is rebuilt from its input, so its items come back. */
  async replay(conversationId: string, toolName: string, input: Record<string, unknown>) {
    const plugin = this.plugins.find(({ host }) => host.tools[toolName]?.rebuiltFromInput);
    if (!plugin) return;
    const context: CanvasToolContext = {
      ...this.toolContext(plugin, conversationId, "agent"),
      prompt: async () => {},
      startConversation: async () => {
        throw new Error("Mirador doesn't start conversations while it rebuilds a canvas.");
      },
      stopConversation: async () => {
        throw new Error("Mirador doesn't stop conversations while it rebuilds a canvas.");
      },
      deleteStarted: async () => {
        throw new Error("Mirador doesn't delete conversations while it rebuilds a canvas.");
      },
    };
    const tool = plugin.host.tools[toolName]!;
    try {
      const parsed = await fromJsonSchema(tool.input)["~standard"].validate(input);
      if (parsed.issues) throw new Error(parsed.issues.map(({ message }) => message).join("; "));
      await tool.run(parsed.value, context);
    } catch (error) {
      console.error(`the ${plugin.manifest.name} plugin failed to rebuild its ${toolName} call in conversation ${conversationId}:`, error);
    }
  }

  /**
   * Puts on the conversation's canvas server the plugin tools its agent calls on their own, use_tool for the rest, and
   * plugin_load for the plugins waiting to be loaded; what a tool throws reaches the agent as a tool error.
   */
  registerTools(server: McpServer, conversationId: string, callingConversation: (ctx: ServerContext) => Promise<string>, reviewFree: { annotations?: ToolAnnotations } = {}) {
    this.registerPluginTools(server, this.pluginsOf(conversationId), this.waitingPlugins(conversationId), callingConversation, reviewFree, this.directToolsFor(conversationId));
  }

  /** Puts a profile's canvas plugin tools on a shared opencode profile canvas server so siblings cannot overwrite one another's tool list. */
  registerToolsForProfile(server: McpServer, profileId: string, callingConversation: (ctx: ServerContext) => Promise<string>, reviewFree: { annotations?: ToolAnnotations } = {}) {
    const profile = this.store.findProfile(profileId);
    const plugins = this.pluginsForProfile(profileId);
    const waiting = plugins.filter((plugin) => loadsOnRequest(plugin) && this.addedGuidanceOfProfile(plugin, profile) === undefined);
    this.registerPluginTools(server, plugins, waiting, callingConversation, reviewFree, this.directToolsForProfile(profile));
  }

  private registerPluginTools(
    server: McpServer,
    plugins: CanvasPlugin[],
    waiting: CanvasPlugin[],
    callingConversation: (ctx: ServerContext) => Promise<string>,
    reviewFree: { annotations?: ToolAnnotations },
    direct: string[],
  ) {
    this.registerLoadTool(server, waiting, callingConversation, reviewFree);
    for (const plugin of plugins) {
      for (const [name, tool] of Object.entries(plugin.host.tools)) {
        if (!runsNatively(plugin, tool) && !direct.includes(name)) continue;
        server.registerTool(name, { description: tool.description, inputSchema: fromJsonSchema(tool.input), _meta: loadedUpFront, ...reviewFree }, async (input, ctx) => {
          try {
            const caller = await callingConversation(ctx);
            if (!this.pluginsOf(caller).includes(plugin)) {
              throw new Error(`${plugin.manifest.title} isn't enabled here.`);
            }
            const text = await withProgressHeartbeat(ctx, "Running canvas plugin tool", () =>
              Promise.resolve(tool.run(input, this.toolContext(plugin, caller, "agent", ctx.mcpReq.signal))),
            );
            return { content: [{ type: "text" as const, text: String(text) }] };
          } catch (error) {
            return { isError: true, content: [{ type: "text" as const, text: messageOf(error) }] };
          }
        });
      }
    }
    if (this.useToolToolsOf(plugins).length > 0) this.registerUseTool(server, callingConversation, reviewFree);
  }

  /** use_tool's definition is the same in every session, so the prompt cache holds: the tool it names is a plain string, not an enum. */
  private registerUseTool(server: McpServer, callingConversation: (ctx: ServerContext) => Promise<string>, reviewFree: { annotations?: ToolAnnotations }) {
    const input = {
      type: "object",
      properties: {
        tool: { type: "string", description: "The tool's name, as the canvas instructions list it." },
        input: { type: "object", description: "The tool's arguments, as its input schema says; leave it out to read that schema first." },
      },
      required: ["tool"],
    };
    server.registerTool(
      USE_TOOL_TOOL,
      {
        description:
          "Run a canvas tool that is not in your tool list; the canvas instructions name them. Call it with just `tool` to read that tool's description and input schema, then again with `tool` and `input` to run it.",
        inputSchema: fromJsonSchema(input),
        _meta: loadedUpFront,
        ...reviewFree,
      },
      async (args, ctx) => {
        const { tool: name, input } = args as { tool: string; input?: Record<string, unknown> };
        const caller = await callingConversation(ctx);
        const available = this.useToolToolsOf(this.pluginsOf(caller));
        const found = available.find((each) => each.name === name);
        if (!found) return toolError(notRunThroughUseTool(name, available));
        const { plugin, tool } = found;
        const loadText = this.loadForUseTool(plugin, caller);
        const schema = `Input schema:\n${JSON.stringify(tool.input, null, 2)}`;
        if (input === undefined)
          return toolText([loadText, `${plugin.manifest.title} · ${name}`, tool.description, schema, `Call ${USE_TOOL_TOOL} again with tool: "${name}" and input to run it.`]);
        const parsed = await fromJsonSchema(tool.input)["~standard"].validate(input);
        if (parsed.issues)
          return toolError([loadText, `The input doesn't fit ${name}'s schema:`, ...parsed.issues.map(({ path, message }) => `- ${path?.length ? `${path.map((segment) => (typeof segment === "object" ? segment.key : segment)).join(".")}: ` : ""}${message}`), schema].filter(Boolean).join("\n"));
        try {
          const text = await withProgressHeartbeat(ctx, "Running canvas plugin tool", () =>
            Promise.resolve(tool.run(parsed.value, this.toolContext(plugin, caller, "agent", ctx.mcpReq.signal))),
          );
          return toolText([loadText, String(text)]);
        } catch (error) {
          return toolError([loadText, messageOf(error)].filter(Boolean).join("\n"));
        }
      },
    );
  }

  private registerLoadTool(server: McpServer, waiting: CanvasPlugin[], callingConversation: (ctx: ServerContext) => Promise<string>, reviewFree: { annotations?: ToolAnnotations }) {
    if (waiting.length === 0) return;
    const input = {
      type: "object",
      properties: { plugin: { type: "string", enum: waiting.map(({ manifest }) => manifest.name), description: "The plugin's name, as the canvas instructions list it." } },
      required: ["plugin"],
    };
    server.registerTool(
      PLUGIN_LOAD_TOOL,
      {
        description:
          "Load a plugin that loads on request, before you first use it: answers with the plugin's instructions and the names of its tools, which run through use_tool. The canvas instructions list those plugins, with what each is for.",
        inputSchema: fromJsonSchema(input),
        _meta: loadedUpFront,
        ...reviewFree,
      },
      async (input, ctx) => {
        try {
          const { plugin } = input as { plugin: string };
          return { content: [{ type: "text" as const, text: this.load(await callingConversation(ctx), plugin) }] };
        } catch (error) {
          return { isError: true, content: [{ type: "text" as const, text: messageOf(error) }] };
        }
      },
    );
  }

  /** The user's action in an item's view, for the item's plugin to handle; resolves to the plugin's reply. */
  async act(itemId: string, action: unknown, actor: PluginActionActor = { personId: this.store.ownerId(), isOwner: true, mayApprove: true }): Promise<unknown> {
    const item = this.pluginItem(itemId);
    const plugin = this.plugins.find(({ manifest }) => manifest.name === item.plugin);
    if (!plugin) throw new HostProblemError({ code: "item-plugin-not-installed", plugin: item.plugin });
    if (!plugin.host.action) throw new HostProblemError({ code: "plugin-takes-no-actions", plugin: plugin.manifest.title });
    return (await plugin.host.action(pluginItemOf(item), action, this.actionContext(plugin, item.conversationId, actor, item))) ?? null;
  }

  /** The user takes an item out of the tab; only a new item brings one back. */
  dismiss(itemId: string) {
    const item = this.pluginItem(itemId);
    if (item.placement !== "tab") throw new HostProblemError({ code: "only-tab-items-dismissed" });
    this.save({ ...item, dismissed: true });
  }

  /**
   * Whether a plugin tells the caller how the conversations its tools started ended: it is installed, with a `replied`
   * of its own and `tellsCaller` in its plugin.json.
   */
  tellsItsCaller(name: string) {
    return this.plugins.some(({ manifest, host }) => manifest.name === name && manifest.tellsCaller === true && host.replied !== undefined);
  }

  /** The plugin whose tool started a conversation hears how its work ended; one no longer installed hears nothing. */
  async replied(started: StartedConversation, { conversationId, plugin: name }: StartedBy, reply: ConversationReply) {
    const plugin = this.plugins.find(({ manifest }) => manifest.name === name);
    if (!plugin) return;
    await plugin.host.replied?.(started, reply, { ...this.actionContext(plugin, conversationId), prompt: this.promptOfItsOwn(plugin, conversationId) });
  }

  /**
   * What the plugins, and the user's changes to their settings, have for the agent to hear of with the next message; a
   * plugin whose note fails is left out. A message the user sends takes the plugins' reminders too, last.
   */
  notesForAgent(conversationId: string, { fromUser = false } = {}): CanvasNote[] {
    const fromPlugins = this.pluginsOf(conversationId).flatMap((plugin) => {
      try {
        const note = plugin.host.note?.(this.context(plugin, conversationId, { byAgent: false }));
        return note ? [note] : [];
      } catch (error) {
        console.error(`the note of the ${plugin.manifest.name} plugin failed:`, error);
        return [];
      }
    });
    return [...this.settingNotesFor(conversationId), ...fromPlugins, ...(fromUser ? this.remindersFor(conversationId) : [])];
  }

  /** Tool descriptors and instructions for room-enabled canvas plugins, to proxy to brought agents. */
  broughtCatalogFor(roomPlugins: readonly string[]): BroughtRoomPluginCatalog {
    const allowed = new Set(roomPlugins);
    const enabled = this.plugins.filter(({ manifest }) => allowed.has(manifest.name));
    if (enabled.length === 0) return { tools: [], instructions: [] };
    const tools: BroughtPluginTool[] = [];
    for (const plugin of enabled) {
      for (const [name, tool] of Object.entries(plugin.host.tools)) {
        if (!runsNatively(plugin, tool)) continue;
        tools.push({ name, description: tool.description, inputSchema: tool.input });
      }
    }
    const useTools = this.useToolToolsOf(enabled);
    if (useTools.length > 0) {
      tools.push({
        name: USE_TOOL_TOOL,
        description:
          "Run a canvas tool that is not in your tool list; the canvas instructions name them. Call it with just `tool` to read that tool's description and input schema, then again with `tool` and `input` to run it.",
        inputSchema: {
          type: "object",
          properties: {
            tool: { type: "string", description: "The tool's name, as the canvas instructions list it." },
            input: { type: "object", description: "The tool's arguments, as its input schema says; leave it out to read that schema first." },
          },
          required: ["tool"],
        },
      });
    }
    const waiting = enabled.filter(loadsOnRequest);
    if (waiting.length > 0) {
      tools.push({
        name: PLUGIN_LOAD_TOOL,
        description:
          "Load a plugin that loads on request, before you first use it: answers with the plugin's instructions and the names of its tools, which run through use_tool. The canvas instructions list those plugins, with what each is for.",
        inputSchema: {
          type: "object",
          properties: { plugin: { type: "string", enum: waiting.map(({ manifest }) => manifest.name), description: "The plugin's name, as the canvas instructions list it." } },
          required: ["plugin"],
        },
      });
    }
    const guidance = this.guidanceOf(enabled, loadsOnRequest, { offerInstall: false });
    const onRequest = guidance.onRequest ?? [];
    const instructions = [
      ...guidance.instructions,
      ...(onRequest.length > 0 ? [`Plugins that load on request (call ${PLUGIN_LOAD_TOOL} with the plugin's name first):\n${onRequest.join("\n")}`] : []),
    ];
    return { tools, instructions };
  }

  /** Whether `toolName` is a canvas plugin tool enabled in `roomPlugins`. */
  hasBroughtTool(roomPlugins: readonly string[], toolName: string): boolean {
    const allowed = new Set(roomPlugins);
    const enabled = this.plugins.filter(({ manifest }) => allowed.has(manifest.name));
    if (toolName === PLUGIN_LOAD_TOOL) return enabled.some(loadsOnRequest);
    if (toolName === USE_TOOL_TOOL) return this.useToolToolsOf(enabled).length > 0;
    return enabled.some((plugin) => Object.entries(plugin.host.tools).some(([name, tool]) => name === toolName && runsNatively(plugin, tool)));
  }

  /** Executes a room-enabled canvas plugin tool on behalf of a brought agent, attributing items to `agentStandIn(roomId, agentId)`. */
  async runBroughtTool(
    roomId: string,
    agentId: string,
    answeringMessageId: string,
    toolName: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<BroughtPluginCallResult> {
    const room = this.store.findRoom(roomId);
    if (!room) return { done: false, text: "That room no longer exists." };
    const allowed = new Set(room.plugins);
    const enabled = this.plugins.filter(({ manifest }) => allowed.has(manifest.name));
    const standIn = agentStandIn(roomId, agentId);
    if (toolName === PLUGIN_LOAD_TOOL) {
      const name = typeof args.plugin === "string" ? args.plugin : "";
      const waiting = enabled.filter(loadsOnRequest);
      const plugin = waiting.find(({ manifest }) => manifest.name === name);
      if (!plugin) return { done: false, text: `No plugin named ${name} loads on request here; the ones that do are ${waiting.map(({ manifest }) => manifest.name).join(", ") || "none"}.` };
      const tools = Object.keys(plugin.host.tools);
      const text = [
        `${plugin.manifest.title} is loaded.`,
        ...[plugin.host.guidance?.instructions ?? []].flat(),
        tools.length > 0 ? `Its tools run through ${USE_TOOL_TOOL}: ${tools.join(", ")}.` : "It brings no tools.",
      ].join("\n\n");
      return { done: true, text };
    }
    if (toolName === USE_TOOL_TOOL) {
      const targetName = typeof args.tool === "string" ? args.tool : "";
      const available = this.useToolToolsOf(enabled);
      const found = available.find((each) => each.name === targetName);
      if (!found) {
        return { done: false, text: `No canvas tool named ${targetName} runs through ${USE_TOOL_TOOL} here; the ones that do are ${available.map(({ name }) => name).join(", ") || "none"}.` };
      }
      const { plugin, tool } = found;
      const schema = `Input schema:\n${JSON.stringify(tool.input, null, 2)}`;
      if (args.input === undefined) {
        return { done: true, text: [`${plugin.manifest.title} · ${targetName}`, tool.description, schema, `Call ${USE_TOOL_TOOL} again with tool: "${targetName}" and input to run it.`].join("\n\n") };
      }
      const parsed = await fromJsonSchema(tool.input)["~standard"].validate(args.input);
      if (parsed.issues) {
        return { done: false, text: [`The input doesn't fit ${targetName}'s schema:`, ...parsed.issues.map(({ message }) => `- ${message}`), schema].join("\n") };
      }
      try {
        const text = await tool.run(parsed.value, this.toolContext(plugin, standIn, "agent", signal, answeringMessageId));
        return { done: true, text: String(text) };
      } catch (error) {
        return { done: false, text: messageOf(error) };
      }
    }
    for (const plugin of enabled) {
      const tool = plugin.host.tools[toolName];
      if (!tool || !runsNatively(plugin, tool)) continue;
      const parsed = await fromJsonSchema(tool.input)["~standard"].validate(args);
      if (parsed.issues) {
        return { done: false, text: `The input doesn't fit ${toolName}'s schema: ${parsed.issues.map(({ message }) => message).join("; ")}` };
      }
      try {
        const text = await tool.run(parsed.value, this.toolContext(plugin, standIn, "agent", signal, answeringMessageId));
        return { done: true, text: String(text) };
      } catch (error) {
        return { done: false, text: messageOf(error) };
      }
    }
    return { done: false, text: `No canvas plugin tool named ${toolName} is enabled in this room.` };
  }

  private broughtTarget(conversationId: string): { roomId: string; agentId: string } | null {
    const slash = conversationId.indexOf("/");
    if (slash <= 0 || slash !== conversationId.lastIndexOf("/")) return null;
    const roomId = conversationId.slice(0, slash);
    const agentId = conversationId.slice(slash + 1);
    const hasAgent = this.store.findRoom(roomId)?.agents.some((agent) => agent.profileId === agentId && agent.brought !== undefined) === true;
    return hasAgent ? { roomId, agentId } : null;
  }

  private toolContext(plugin: CanvasPlugin, conversationId: string, caller: ToolCaller, signal?: AbortSignal, answeringMessageId?: string): CanvasToolContext {
    const brought = this.broughtTarget(conversationId);
    const inRoomAsAgent = caller === "agent" && (brought !== null || this.store.findConversation(conversationId)?.roomId !== undefined);
    const requireRoomApproval = async (title: string, detail: string | null, allowanceKey: string) => {
      if (!inRoomAsAgent) return;
      const allowed = await this.approveHostAction(conversationId, { title, detail, allowanceKey, signal });
      if (!allowed) throw new Error("Whoever approves in the room said no.");
    };
    return {
      ...this.context(plugin, conversationId, { byAgent: caller === "agent" }),
      caller,
      publish: ({ type, title, data }) => pluginItemOf(this.publish(plugin, conversationId, type, title, data, answeringMessageId)),
      prompt: brought
        ? async () => {
            throw new Error("Brought agents cannot send direct prompts from plugin tools.");
          }
        : this.promptOfItsOwn(plugin, conversationId),
      startConversation: async (start) => {
        if (brought) throw new Error("Brought agents cannot start conversations on the room's machine.");
        await requireRoomApproval(
          `${plugin.manifest.title}: start a conversation on ${start.profile}`,
          start.title ? `${start.title} — ${start.prompt.slice(0, 120)}` : start.prompt.slice(0, 120),
          `plugin:start:${plugin.manifest.name}:${start.profile}`,
        );
        return this.startsConversationsFrom(plugin, conversationId)(start);
      },
      stopConversation: async (startedConversationId) => {
        if (brought) throw new Error("Brought agents cannot manage conversations on the room's machine.");
        await requireRoomApproval(`${plugin.manifest.title}: stop a conversation`, startedConversationId, `plugin:stop:${plugin.manifest.name}`);
        return this.stopStarted(conversationId, plugin.manifest.name, startedConversationId);
      },
      deleteStarted: async (startedConversationId) => {
        if (brought) throw new Error("Brought agents cannot manage conversations on the room's machine.");
        await requireRoomApproval(`${plugin.manifest.title}: delete a conversation`, startedConversationId, `plugin:delete:${plugin.manifest.name}`);
        return this.deleteStarted(conversationId, plugin.manifest.name, startedConversationId);
      },
    };
  }

  private startsConversationsFrom(plugin: CanvasPlugin, conversationId: string): CanvasActionContext["startConversation"] {
    return async ({ profile, prompt, title, model, effort, worktree }) => this.startBeside(conversationId, plugin.manifest.name, profile, prompt, title, { model, effort }, worktree);
  }

  /** A message the plugin sends on its own, which the conversation shows as the plugin's; one from its view, for the user, stays the user's. */
  private promptOfItsOwn(plugin: CanvasPlugin, conversationId: string) {
    return async (text: string, { afterTurn = false } = {}) => {
      this.recordLoaded(plugin, conversationId);
      return this.sendPrompt(conversationId, text, { afterTurn, fromPlugin: plugin.manifest.title });
    };
  }

  /**
   * Whether the plugin loads on request and the conversation is told its summary alone until it asks for it: a
   * conversation the plugin started has asked already, and one whose profile the plugin gives guidance of its own is
   * told to use it. What the agent is told depends on this alone, so it reads the same after a restart of Mirador and
   * keeps the prompt cache.
   */
  private waitsToBeLoaded(plugin: CanvasPlugin, conversation: Conversation | undefined): boolean {
    if (!conversation || !loadsOnRequest(plugin)) return false;
    return conversation.startedBy?.plugin !== plugin.manifest.name && this.addedGuidanceOf(plugin, conversation.id) === undefined;
  }

  /**
   * Records a plugin that loads on request as loaded, when the conversation was told its summary alone. What the plugin
   * asks of the agent, and what the user does with it, loads it as the agent's own plugin_load does; its tools run
   * through use_tool either way.
   */
  private recordLoaded(plugin: CanvasPlugin, conversationId: string) {
    const conversation = this.store.findConversation(conversationId);
    if (!conversation || !this.waitsToBeLoaded(plugin, conversation)) return;
    this.store.savePluginLoaded(conversationId, plugin.manifest.name);
  }

  /** use_tool loads a plugin that loads on request the first time it reaches one of its tools, as plugin_load does. */
  private loadForUseTool(plugin: CanvasPlugin, conversationId: string): string {
    if (!this.waitingPlugins(conversationId).includes(plugin) || this.store.loadedPlugins(conversationId).includes(plugin.manifest.name)) return "";
    return this.load(conversationId, plugin.manifest.name);
  }

  /** The agent's plugin_load: the plugin's instructions and the names of its tools, which run through use_tool. */
  private load(conversationId: string, name: string): string {
    const waiting = this.waitingPlugins(conversationId);
    const plugin = waiting.find(({ manifest }) => manifest.name === name);
    if (!plugin) throw new Error(`No plugin named ${name} loads on request here; the ones that do are ${waiting.map(({ manifest }) => manifest.name).join(", ") || "none"}.`);
    this.recordLoaded(plugin, conversationId);
    const tools = Object.keys(plugin.host.tools);
    return [
      `${plugin.manifest.title} is loaded.`,
      ...[plugin.host.guidance?.instructions ?? []].flat(),
      tools.length > 0 ? `Its tools run through ${USE_TOOL_TOOL}: ${tools.join(", ")}.` : "It brings no tools.",
    ].join("\n\n");
  }

  private actionContext(
    plugin: CanvasPlugin,
    conversationId: string,
    actor: PluginActionActor = { personId: this.store.ownerId(), isOwner: true, mayApprove: true },
    item?: PluginCanvasItem,
  ): CanvasActionContext {
    const brought = this.broughtTarget(conversationId);
    const conversation = brought ? undefined : this.store.findConversation(conversationId);
    const assertApproverInRoom = () => {
      if (!actor.isOwner && !actor.mayApprove) {
        throw new Error("Only the room's owner or an approver can manage conversations started by a plugin.");
      }
    };
    return {
      ...this.context(plugin, conversationId, { byAgent: false }),
      prompt: async (text, { afterTurn = false } = {}) => {
        this.recordLoaded(plugin, conversationId);
        if (brought) {
          await this.sendRoomPrompt(brought.roomId, actor.personId, brought.agentId, item?.madeInRoom?.answering, text);
          return;
        }
        if (conversation?.roomId && conversation.profileId) {
          await this.sendRoomPrompt(conversation.roomId, actor.personId, conversation.profileId, item?.madeInRoom?.answering, text);
          return;
        }
        if (!actor.isOwner) throw new Error("This agent is no longer in the room.");
        return this.sendPrompt(conversationId, text, { afterTurn });
      },
      openInEditor: (file, line) => {
        if (!actor.isOwner) throw new Error("Only the room's owner can open files in their editor.");
        if (!isAbsolute(file) || !Number.isInteger(line) || line < 1) throw new Error(`${file}:${line} is not an absolute path and a line in it.`);
        if (actor.openInEditor) {
          const workspaceId = brought ? this.store.findRoom(brought.roomId)?.workspaceId : conversation?.workspaceId;
          const workspace = workspaceId ? this.store.findWorkspace(workspaceId) : undefined;
          const project = conversation?.worktree?.folder ?? workspace?.path ?? dirname(file);
          actor.openInEditor({ conversationId, project, file, line });
          return;
        }
        launchEditor(this.store.editorSetting(), file, line);
      },
      stopConversation: (startedConversationId) => {
        assertApproverInRoom();
        return this.stopStarted(conversationId, plugin.manifest.name, startedConversationId);
      },
      deleteStarted: (startedConversationId) => {
        assertApproverInRoom();
        return this.deleteStarted(conversationId, plugin.manifest.name, startedConversationId);
      },
      startConversation: (start) => {
        assertApproverInRoom();
        return this.startsConversationsFrom(plugin, conversationId)(start);
      },
      promptStarted: (startedId, text) => {
        assertApproverInRoom();
        return this.promptStarted(conversationId, plugin.manifest.name, plugin.manifest.title, startedId, text);
      },
    };
  }

  private context(plugin: CanvasPlugin, conversationId: string, { byAgent }: { byAgent: boolean }): CanvasPluginContext {
    const workspaceOf = () => {
      const brought = this.broughtTarget(conversationId);
      const workspaceId = brought ? this.store.findRoom(brought.roomId)?.workspaceId : this.store.findConversation(conversationId)?.workspaceId;
      const workspace = workspaceId ? this.store.findWorkspace(workspaceId) : undefined;
      if (!workspace) throw new Error(`Conversation ${conversationId} has no workspace any more.`);
      return { id: workspace.id, name: workspace.name, folder: workspace.path };
    };
    return {
      ...this.readsTimes(),
      conversationId,
      get workspace() {
        return workspaceOf();
      },
      items: () => this.itemsOf(plugin, conversationId).map(pluginItemOf),
      change: (itemId, change) => pluginItemOf(this.change(plugin, conversationId, itemId, change, byAgent)),
      storage: this.storageOf(plugin),
      profileSetting: (id) => this.settingFor(plugin, conversationId, id),
      profiles: () => this.pluginProfiles(),
      usageOf: (startedId) => this.readUsage(conversationId, plugin.manifest.name, startedId),
      usageHistory: this.usageHistoryOf(conversationId),
    };
  }

  private readsTimes(): ReadsTimes {
    return {
      readTime: (text, now = new Date()) => {
        if (typeof text !== "string" || !(now instanceof Date)) throw new Error("readTime takes the words as text, and now as a Date if given.");
        return parseReminderTime(text, now, this.store.reminderMorning());
      },
      morningMinutes: () => this.store.reminderMorning(),
    };
  }

  private pluginProfiles(): PluginProfile[] {
    return this.store.listProfiles().map(({ id, name, harness, model, effort, keepCacheWarm, freeModel }) => ({
      id,
      name,
      agent: harness,
      model: model ? this.namedModel(id, model) : null,
      effort,
      ...(keepCacheWarm && { keepCacheWarm: true }),
      ...(freeModel && { freeModel: true }),
    }));
  }

  private namedModel(profileId: string, model: string): { id: string; name: string } {
    const offered = categoryChoices(this.lastKnownProfileChoices(profileId), "model").find(({ value }) => value === model);
    return { id: model, name: offered?.name ?? model };
  }

  private storageOf(plugin: CanvasPlugin): CanvasPluginStorage {
    const name = plugin.manifest.name;
    return {
      get: (key) => this.store.canvasPluginStorageItem(name, key),
      set: (key, value) => this.store.saveCanvasPluginStorageItem(name, key, value),
    };
  }

  /** An item as the canvas lists it: what its plugin makes of it, e.g. without a run Mirador's restart cut short. */
  listed(item: PluginCanvasItem): PluginCanvasItem {
    const type = this.plugins.find(({ manifest }) => manifest.name === item.plugin)?.host.items[item.type];
    if (!type) return item;
    try {
      const data = type.listed ? type.listed(pluginItemOf(item)) : item.data;
      const { outcome: _, ...withoutOutcome } = item;
      const shown = { ...withoutOutcome, data, ...shownOf(type, data) };
      if (data !== item.data) return { ...shown, updatedAt: Date.now() };
      return shown.outcome === item.outcome && shown.count === item.count && shown.roomSetting === item.roomSetting ? item : shown;
    } catch (error) {
      console.error(`the ${item.plugin} plugin failed to list ${item.id}:`, error);
      return item;
    }
  }

  private madeInRoom(conversationId: string, answeringMessageId?: string): { madeInRoom?: MadeInRoom } {
    const brought = this.broughtTarget(conversationId);
    if (brought) {
      return answeringMessageId ? { madeInRoom: { answering: answeringMessageId, afterSeq: this.store.lastRoomSeq(brought.roomId) } } : {};
    }
    const roomId = this.store.findConversation(conversationId)?.roomId;
    const turn = roomId ? roomMessageAnswered(this.store.listEventsOfTypes(conversationId, ["user-message"])) : undefined;
    if (!roomId || !turn) return {};
    return { madeInRoom: { answering: turn.answering, afterSeq: this.store.lastRoomSeq(roomId) } };
  }

  private publish(plugin: CanvasPlugin, conversationId: string, type: string, title: string, data: unknown, answeringMessageId?: string) {
    const itemType = plugin.host.items[type];
    if (!itemType) throw new Error(`${plugin.manifest.name} has no kind of item named ${type}; it has ${Object.keys(plugin.host.items).join(", ")}.`);
    if (typeof title !== "string" || !title.trim()) throw new Error("An item needs a title.");
    return this.save({
      id: crypto.randomUUID(),
      conversationId,
      kind: "plugin",
      plugin: plugin.manifest.name,
      type,
      icon: itemType.icon,
      placement: itemType.placement,
      title,
      data,
      ...shownOf(itemType, data),
      status: "shown",
      createdAt: Date.now(),
      ...this.madeInRoom(conversationId, answeringMessageId),
    });
  }

  private change(plugin: CanvasPlugin, conversationId: string, itemId: string, { title, data }: { title?: string; data?: unknown }, byAgent: boolean) {
    const item = this.itemsOf(plugin, conversationId).find(({ id }) => id === itemId);
    if (!item) throw new Error(`${itemId} is not an item of ${plugin.manifest.name} in this conversation.`);
    const changedData = data === undefined ? item.data : data;
    const { outcome: _, ...withoutOutcome } = item;
    return this.save({
      ...withoutOutcome,
      ...(title !== undefined && { title }),
      data: changedData,
      ...shownOf(plugin.host.items[item.type], changedData),
      ...(byAgent && { agentEditedAt: Date.now() }),
    });
  }

  private itemsOf(plugin: CanvasPlugin, conversationId: string) {
    const brought = this.broughtTarget(conversationId);
    const items = brought ? this.store.listRoomBroughtCanvasItemsOfAgent(brought.roomId, brought.agentId) : this.store.listCanvasItems(conversationId);
    return items.filter((item): item is PluginCanvasItem => item.kind === "plugin" && item.plugin === plugin.manifest.name);
  }

  private pluginItem(itemId: string) {
    const item = this.store.findCanvasItem(itemId) ?? this.store.findRoomBroughtCanvasItem(itemId)?.item;
    if (item?.kind !== "plugin") throw new HostProblemError({ code: "unknown-item" });
    return item;
  }

  private save(change: PluginCanvasItem) {
    const item = { ...change, updatedAt: Date.now() };
    const brought = this.broughtTarget(item.conversationId);
    if (brought) {
      this.store.saveRoomBroughtCanvasItem(brought.roomId, brought.agentId, item);
      this.hub.publishToRoom(brought.roomId, { type: "canvas.upserted", item });
      return item;
    }
    this.store.saveCanvasItem(item);
    this.hub.publishToConversation(item.conversationId, { type: "canvas.upserted", item });
    const roomId = this.store.findConversation(item.conversationId)?.roomId;
    if (roomId) this.hub.publishToRoom(roomId, { type: "canvas.upserted", item });
    return item;
  }
}

/** A profile whose environment does not parse reads no variables; its conversations say why elsewhere. */
function environmentOf(profile: Profile | null): Record<string, string> {
  try {
    return profileEnvironment(profile);
  } catch {
    return {};
  }
}
