import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  BROUGHT_ASSETS_ORIGIN_TOKEN,
  broughtCanvasAskIn,
  broughtCanvasShowIn,
  MOST_BROUGHT_CANVAS_A_MINUTE,
  replaceAssetsOrigins,
  rewriteAskAssets,
  type BroughtAskAnswer,
  type BroughtCanvasAskPayload,
} from "../shared/brought-canvas.ts";
import {
  MOST_BROUGHT_PLUGIN_CALLS_A_MINUTE,
  MOST_BROUGHT_PLUGIN_CALLS_AT_ONCE,
  type BroughtPluginCallResult,
  type BroughtRoomPluginCatalog,
} from "../shared/brought-plugins.ts";
import { WORKSPACE_TASK_MS } from "../shared/room-workspace.ts";
import { isImageId, MOST_ROOM_MESSAGE_IMAGES } from "../shared/images.ts";
import { HostProblemError } from "../shared/host-problems.ts";
import { isShareRoom, type ConversationShare, type ShareBecameRoom } from "../shared/shares.ts";
import { replyOf } from "../shared/last-words.ts";
import { harnessIds, worksForARoom, type AskAnswerEntry, type AskItem, type CanvasItem, type Conversation, type HarnessId, type Launch, type Profile, type ShowItem } from "../shared/model.ts";
import type { ConversationSpend } from "../shared/canvas-plugins.ts";
import type { RoomUsage } from "../shared/room-usage.ts";
import { agentsTaggedIn, mentionsIn, type RoomMention, type TaggableAgent } from "../shared/room-mentions.ts";
import {
  ALL_OF_CLAUDE_SETUP,
  CLAUDE_SETUP_PARTS,
  claudeSetupIn,
  isVariableName,
  narrows,
  narrowsClaudeSetup,
  profileVariablesInRoom,
  type ClaudeSetup,
  type VariablesChosen,
} from "../shared/room-agent-setup.ts";
import { AGENT_GONE, nameRefused, nameTaken, OWNER_WITHOUT_A_NAME, PERSON_WITHOUT_A_NAME, personGoesBy, readsAsMiradorsWords } from "../shared/people.ts";
import { personName } from "../shared/person-names.ts";
import {
  allowedByPreset,
  asksForNothing,
  changesClaudeSetup,
  isPermissionPreset,
  reachedByTaskAllowance,
  taskAllowanceOf,
  worksOnFiles,
  type AskedPermission,
  type PermissionPreset,
  type RoomApprovalAnswer,
} from "../shared/room-permissions.ts";
import { formatRoomCanvas, type RoomCanvasQuery } from "../shared/room-canvas.ts";
import { threadContextOfTimeline } from "../shared/room-references.ts";
import {
  AGENT_TAGGED_TURNS_AFTER_A_PERSON,
  agentStandIn,
  agentTaggedTurnsAfter,
  approvesAs,
  approvesIn,
  asksAgentsAs,
  authorRoleOf,
  BROUGHT_AGENT_ROLE,
  broughtAgentName,
  canvasItemsOfAnswers,
  editableBy,
  isBroughtAnswerEnd,
  isHumanThread,
  MOST_AGENTS_BROUGHT,
  catchUpImageIds,
  MOST_ROOM_BACKGROUND_JOBS,
  catchUpPrompt,
  catchUpShown,
  isRoomRole,
  mayWriteAs,
  personIdBehind,
  personMessageBehind,
  PROFILES_MODEL,
  readByAgentsOf,
  ROOM_MESSAGE_MOST_CHARACTERS,
  roomHistory,
  roomMessageLength,
  roomMessageTextOrGif,
  roomPluginsIn,
  shownOnRoomCanvas,
  standsForNoTurn,
  taskOf,
  taskWaits,
  writtenByAgent,
  type AuthorOf,
  type BroughtAgent,
  type BroughtAnswerEnd,
  type FramedAuthor,
  type Room,
  type RoomAnswerEnd,
  type RoomAgent,
  type RoomAgentEvent,
  type RoomAgentBackground,
  type RoomApproval,
  type RoomAgentModel,
  type RoomAuthor,
  type RoomHistoryQuery,
  type RoomMessage,
  type RoomMessageSentAlong,
  type RoomRole,
  type RoomTaskApproval,
  type RoomThread,
  type RoomTimeline,
  type RoomWorkspaceDecision,
} from "../shared/rooms.ts";
import {
  keepingSetByItselfOf,
  narrowsSandbox,
  NO_SANDBOX,
  roomSandbox,
  sandboxSettingIn,
  sameSandbox,
  isHeldChangeAnswer,
  type HeldChangeAnswer,
  type SandboxBlocker,
  type SandboxCheck,
  type SandboxNetwork,
  type SetByItself,
  type SandboxSetting,
} from "../shared/sandbox.ts";
import { alsoReachesIn } from "../shared/sandbox-places.ts";
import { assertSandboxCanRun, NO_SANDBOX_CONTROL, profileSandboxBlocker, type SandboxControl } from "./sandbox/sandbox-control.ts";
import { sandboxLeft, sandboxLeftWritableFolders } from "./sandbox/hooks-off.ts";
import { roomAgentKindOf } from "./sandbox/pi-setup.ts";
import {
  isRoomWorkspaceAnswer,
  MOST_BROUGHT_ACTIVITY_UPDATES_A_MINUTE,
  MOST_BROUGHT_STEP_UPDATES_A_MINUTE,
  type BroughtAgentActivity,
  type BroughtAgentPhase,
  type BroughtStepKind,
  type BroughtStepStatus,
  type RoomBroughtStep,
  type RoomWorkspaceAnswer,
  type RoomWorkspaceApproval,
  type RoomWorkspaceCall,
} from "../shared/room-workspace.ts";
import { finishedReasonOf, roomTaskNotificationText } from "../shared/system-notifications.ts";
import { shownAsWritten } from "../shared/written-text.ts";
import { firstGraphemes } from "../shared/text-cut.ts";
import type { RoomAnswerer, RoomQuestionListener } from "./canvas/service.ts";
import type { RoomRules, TurnListener, WaitingPermission } from "./conversations.ts";
import type { Hub, SocketData } from "./hub.ts";
import { SenderLimit } from "./join-requests.ts";
import { permissionDetailText } from "./pending-requests.ts";
import { EVENTS_OF_TURNS, roomUsage, type AgentCostSource } from "./room-usage.ts";
import { RoomWorkspaceCalls, type WorkspaceCallSent, type WorkspaceCallUnderWay } from "./room-workspace/calls.ts";
import { inRoomsSandbox } from "./room-workspace/sandbox-place.ts";
import { onThisComputer, type WorkspacePlace } from "./room-workspace/workspace-place.ts";
import { isRoomGif, type RoomGif } from "../shared/room-gifs.ts";
import { cleanGifTitle, gifBytesForAgent, type RoomGifStore } from "./room-gifs.ts";
import { MAX_REACTIONS_PER_MESSAGE_EMOJIS, normalizeReactionEmoji } from "../shared/emojis.ts";
import type { ImageStore } from "./images.ts";
import type { RoomEmojiStore } from "./room-emojis.ts";
import type { RoomImageStore } from "./room-images.ts";
import type { RoomBroughtTask, Store } from "./store.ts";
import type { SystemNotifications } from "./system-notifications.ts";

/** What a room needs of the conversations its agents work in. */
export interface RoomSessions {
  startInRoom(roomId: string, workspaceId: string, launch: Launch, title: string): Conversation;
  /** `authorId` is the person who wrote the message; none when an agent's answer tagged the agent. */
  send(conversationId: string, text: string, imageIds: string[], options: { authorId?: string; afterTurn: boolean; roomMessageId: string }): Promise<void>;
  deleteWithAllItHolds(conversationId: string): void;
  waitingPermissions(conversationId: string): WaitingPermission[];
  answerPermission(conversationId: string, permissionId: string, allowed: boolean): void;
  followRoomPreset(conversationId: string): Promise<void>;
  followRoomAgentModel(conversationId: string): Promise<void>;
  /** The room's catch-ups waiting in the conversation's queue, taken out of it. */
  takeQueuedRoomPrompts(conversationId: string): QueuedRoomPrompt[];
  /** Removes queued room prompts matching `shouldDrop`, returning the removed ones in queue order. */
  dropQueuedRoomPrompts?(conversationId: string, shouldDrop: (roomMessageId: string) => boolean): QueuedRoomPrompt[];
  /** The agent takes up its changed setup on a fresh session of a fresh process, and is introduced to the room again; a change that leaves it with less stops its turn. */
  startAfreshInRoom(conversationId: string, change: { stopsTurn: boolean }): void;
  /** Clears a room agent's ACP context so its next turn starts a fresh session. */
  clearSession?(conversationId: string): void;
  /** Stops a running turn of a room agent without clearing its context. */
  cancel?(conversationId: string, options?: { force?: boolean }): Promise<void>;
  /** Stops a removed room agent's conversation and releases its session/queue while keeping its saved history. */
  retireRoomConversation?(conversationId: string): void;
}

/** A catch-up waiting in an agent's queue: the room message it asks and who asked it. */
export interface QueuedRoomPrompt {
  roomMessageId: string;
  authorId?: string;
}

const choicesStillNamed = (chosen: VariablesChosen, names: string[]) => Object.fromEntries(Object.entries(chosen).filter(([name]) => names.includes(name)));

/** What came of an agent naming agents to tag in its answer: those it will tag, and those it can't, by name. */
export interface TagsNamed {
  tagged: string[];
  itself: boolean;
  unknown: string[];
  /** The other agents of the room, by name, for an agent that named one wrong. */
  others: string[];
}

/** How many messages a person other than the owner may write in rooms a minute. */
export const MOST_ROOM_MESSAGES_A_MINUTE = 30;

/** How often a person may bring an agent into a room a minute, all rooms together. */
export const MOST_AGENTS_BROUGHT_A_MINUTE = 6;

/** How often a person's Mirador may say a minute that an agent they brought began on a task, all rooms together. */
export const MOST_BROUGHT_TASK_STARTS_A_MINUTE = 30;

/** The numbers a brought agent's name may take after it when the room already has one of that name. */
const NUMBERS_AFTER_A_TAKEN_NAME = [2, 3, 4, 5, 6, 7, 8, 9];

/** What a person's Mirador says, cut to what a room message may hold, its end marked. */
function cutToRoomMessage(text: string) {
  if (roomMessageLength(text) <= ROOM_MESSAGE_MOST_CHARACTERS) return text.trim();
  return `${firstGraphemes(text.trim().slice(0, ROOM_MESSAGE_MOST_CHARACTERS - 1), ROOM_MESSAGE_MOST_CHARACTERS).replace(/[\uD800-\uDBFF]$/, "")}…`;
}

/** Told of each message that goes up in a room: the people it tags that it didn't tag before, and its author's name. */
export type PostListener = (message: RoomMessage, newlyTagged: RoomMention[], by: string) => void;

/** A privileged host-side plugin action (such as an app task or starting a conversation) that waits for a room approver. */
export interface HostApprovalRequest {
  title: string;
  detail: string | null;
  allowanceKey: string;
  signal?: AbortSignal;
  /** When true, only asks in sandboxed rooms or ask-everything rooms (not non-sandboxed read-freely / change-freely rooms). */
  onlyInStrictRoom?: boolean;
}

export type ApproveHostAction = (conversationId: string, request: HostApprovalRequest) => Promise<boolean>;

/** Bridge supplied by the host so RoomService can proxy room-enabled canvas & app plugins to brought agents. */
export interface BroughtPluginBridge {
  catalogFor(roomPlugins: readonly string[]): BroughtRoomPluginCatalog;
  isReadOnlyTool(tool: string, args: Record<string, unknown>): boolean;
  describeCall(roomId: string, agentId: string, tool: string, args: Record<string, unknown>): { title: string; detail: string | null; allowanceKey: string };
  run(roomId: string, agentId: string, answeringMessageId: string, tool: string, args: Record<string, unknown>, signal: AbortSignal): Promise<BroughtPluginCallResult>;
  forgetAgent?(roomId: string, agentId: string): void;
}

const NO_PLUGIN_BRIDGE: BroughtPluginBridge = {
  catalogFor: () => ({ tools: [], instructions: [] }),
  isReadOnlyTool: () => false,
  describeCall: (_roomId, _agentId, tool) => ({ title: `Run plugin tool “${tool}”`, detail: null, allowanceKey: `brought:plugin:${tool}` }),
  run: async () => ({ done: false, text: "No plugins are available in this room." }),
};

interface BroughtPluginCallUnderWay {
  personId: string;
  roomId: string;
  agentId: string;
  taskId: string;
  callId: string;
  stopping: AbortController;
}

interface PendingHostApproval {
  roomId: string;
  conversationId: string;
  profileId: string;
  allowanceKey: string;
  approval: RoomApproval;
  settle: (allowed: boolean) => void;
}

export type WaitingListener = (roomId: string, approvals: RoomApproval[], tasks: RoomTaskApproval[], workspace: RoomWorkspaceApproval[]) => void;

export type TaskAnswer = "allow" | "deny";

const distinct = (ids: string[]) => [...new Set(ids)];
const hasAgent = (room: Room, profileId: string) => room.agents.some((agent) => agent.profileId === profileId);
const broughtBy = (personId: string) => (agent: RoomAgent): agent is RoomAgent & { brought: BroughtAgent } => agent.brought?.personId === personId;
const worksInWorkspace = (room: Room, agentId: string) => room.agents.some(({ profileId, brought }) => profileId === agentId && brought?.workspace === "allowed");
const sameName = (named: string, name: string) => named.trim().replace(/^@/, "").toLowerCase() === name.toLowerCase();

const leadsOut = (relativePath: string) => relativePath === ".." || relativePath.startsWith(`..${sep}`) || isAbsolute(relativePath);
const isWithin = (root: string, place: string) => !leadsOut(relative(root, place));
const overlap = (one: string, other: string) => isWithin(one, other) || isWithin(other, one);

/** The native call: on Windows, realpathSync keeps a short 8.3 name (RUNNER~1) that the agent's folder spells out in full. */
function realPathOrNull(path: string) {
  try {
    return realpathSync.native(path);
  } catch {
    return null;
  }
}

/** The home a path an agent names may start from, with ~ or ~ and the name of the user the host runs as; null for a user the host can't name. */
export interface HostsHome {
  directory: string;
  user: string | null;
}

function userRunningTheHost() {
  try {
    return userInfo().username;
  } catch {
    return null;
  }
}

const NAMES_A_HOME = /^~([^/\\]*)(?=$|[/\\])/;
const EXPANDS_A_VARIABLE = /\$[\w{]|%\w+%/;
const IS_A_URL = /^[a-z][a-z\d+.-]+:\/\//i;

/**
 * The absolute path a path an agent names stands for, taken from `base` unless it starts from a home: ~, or ~ and the
 * name of the user the host runs as, is that user's home. Null for a path that may stand for another place than it
 * reads as, so it counts as outside: one that starts from another user's home or in a form not known here, or one
 * holding a variable or a URL that a tool may expand.
 */
export function absolutePathNamed(path: string, base: string, home: HostsHome): string | null {
  if (EXPANDS_A_VARIABLE.test(path) || IS_A_URL.test(path)) return null;
  const fromHome = NAMES_A_HOME.exec(path);
  if (!fromHome) return resolve(base, path);
  const [startingFromHome, user] = fromHome;
  if (user !== "" && user !== home.user) return null;
  return resolve(home.directory, `.${path.slice(startingFromHome.length)}`);
}

function exists(path: string) {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * A link on the way can lead out of the workspace, so an entry's real place decides. One not made yet is judged by its
 * folder, which must exist: deeper, folders made on the way could be links leading anywhere. Null where neither can be read.
 */
function realPlaceOf(path: string): string | null {
  if (exists(path)) return realPathOrNull(path);
  const folder = dirname(path);
  const realFolder = folder !== path && exists(folder) ? realPathOrNull(folder) : null;
  return realFolder === null ? null : join(realFolder, basename(path));
}

/** What approvers are told a brought agent's calls reach, where they are done in the room's sandbox: its network, and whether its owner lists places besides. */
const sandboxReachShown = (inSandbox: boolean, { network, alsoReaches }: SandboxSetting) =>
  inSandbox ? { sandboxNetwork: network, sandboxAlsoReaches: alsoReaches.length > 0 } : { sandboxNetwork: null, sandboxAlsoReaches: false };

/**
 * The rooms of this machine: their messages go to every page that shows the room and cost no tokens, until one tags an
 * agent or follows up in its thread. Then the agent's conversation in the room is sent what it has not seen of the room,
 * and the final answer of the turn that takes is posted to the room, in the thread. An agent's answer can tag other agents
 * of the room as a person's message does, a few turns at most after a person last wrote.
 *
 * What the agents may do without asking is the room's permission preset, and never anything in Mirador's own data;
 * whatever else they ask waits for an approver, who can let the same kind of request through for the rest of the task's
 * turn. A task a person other than the owner gives the agents waits for an approver too, unless the room lets people's
 * tasks start by themselves.
 */
export class RoomService implements RoomRules, TurnListener {
  /** What an approver let through for the rest of each conversation's turn, by `taskAllowanceOf`. */
  private readonly allowedForTurn = new Map<string, Set<string>>();
  /** Privileged host-side plugin actions currently waiting for an approver in a room, by synthetic permissionId. */
  private readonly pendingHostApprovals = new Map<string, PendingHostApproval>();
  /** Host-side plugin allowance keys approved for the rest of each conversation's turn. */
  private readonly allowedHostForTurn = new Map<string, Set<string>>();
  private readonly broughtPluginLimiter = new SenderLimit(Date.now, MOST_BROUGHT_PLUGIN_CALLS_A_MINUTE);
  private readonly broughtBackgroundUpdates = new SenderLimit(Date.now, MOST_BROUGHT_BACKGROUND_UPDATES_A_MINUTE);
  /** Runtime background job/task counts per room agent, keyed by `${roomId}\n${profileId}`. */
  private readonly agentBackground = new Map<string, RoomAgentBackground>();
  /** Recent room-side brought task ids mapped to their asked room message, so resumed turns and background waits find their thread. */
  private readonly recentBroughtTasks = new Map<string, { roomId: string; agentId: string; messageId: string }>();
  /** Resumed brought-agent turns (e.g. after `when_done`) currently under way, keyed by `turnId`. */
  private readonly introducedOwnConversations = new Set<string>();
  private readonly lastAskedSeq = new Map<string, number>();
  private readonly coalescedMessages = new Map<string, Set<string>>();
  private readonly clearedBeforeSeq = new Map<string, number>();
  private readonly activeBroughtFollowups = new Map<string, { roomId: string; agentId: string; messageId: string; personId: string; sentAt: number }>();
  /** Already-posted resumed brought-agent turn ids, to keep reconnect replays idempotent. */
  private readonly answeredBroughtFollowups = new Set<string>();
  private readonly broughtPluginCalls = new Map<string, BroughtPluginCallUnderWay>();
  private pluginBridge: BroughtPluginBridge = NO_PLUGIN_BRIDGE;
  private readConversationSpend: (conversationId: string, since: number | null) => Promise<ConversationSpend | null> = async () => null;
  /** Own-agent conversations that were still answering when the previous host stopped or died. */
  private readonly orphanedAnswering: Set<string>;
  private outOfEveryRoom: (personIds: string[]) => void = () => {};
  private postListener: PostListener = () => {};
  private waitingListener: WaitingListener = () => {};
  private broughtQuestionListener: RoomQuestionListener = () => {};
  private pluginsChangedListener: (roomId: string, removedPlugins: string[]) => void = () => {};
  private roomChangedListener: (roomId: string) => void = () => {};
  private readonly pendingBroughtAskAnswers = new Map<string, { personId: string; roomId: string; agentId: string; itemId: string; answer: BroughtAskAnswer }>();
  /**
   * The task each waiting question of an agent someone brought was asked under, by the question's id: whether the room
   * let it through and when it was sent, which the task its confirmed answer opens keeps. Lost on a restart, when the
   * answer's task opens nothing in the workspace.
   */
  private readonly broughtAsksUnder = new Map<string, Pick<RoomBroughtTask, "roomId" | "agentId" | "letThrough" | "sentAt">>();
  private sandboxes = NO_SANDBOX_CONTROL;
  private withdrawQuestions: (conversationId: string) => void = () => {};
  private roomGifs: Pick<RoomGifStore, "existsSync" | "path" | "deleteRoom"> = { existsSync: () => false, path: () => null, deleteRoom: () => {} };
  private roomImages: Pick<RoomImageStore, "existsSync" | "path" | "delete" | "deleteRoom"> = { existsSync: () => false, path: () => null, delete: () => {}, deleteRoom: () => {} };
  private conversationImages: Pick<ImageStore, "copyFrom" | "writeWithId"> = {
    copyFrom: (_conversationId, imageId) => imageId,
    writeWithId: (_conversationId, imageId) => imageId,
  };
  private roomEmojis: Pick<RoomEmojiStore, "deleteRoom"> = { deleteRoom: () => {} };
  private readonly workspaceCalls: RoomWorkspaceCalls;
  /** In-memory live progress of brought agents currently working on a task, keyed by `${roomId}\n${agentId}`. */
  private readonly broughtActivities = new Map<string, BroughtAgentActivity>();

  constructor(
    private readonly store: Store,
    private readonly hub: Hub,
    private readonly sessions: RoomSessions,
    private readonly notifications: Pick<SystemNotifications, "notify" | "roomTaskHeld">,
    /** Mirador's data directory, with its tokens and database, which the agents never reach without asking. */
    private readonly dataDir: string,
    /** What commands that agents people brought run in the rooms' workspaces get of this computer's environment. */
    commandEnvironment: () => Record<string, string> = () => ({}),
    private readonly writing = new SenderLimit(Date.now, MOST_ROOM_MESSAGES_A_MINUTE),
    private readonly home: HostsHome = { directory: homedir(), user: userRunningTheHost() },
    private readonly bringing = new SenderLimit(Date.now, MOST_AGENTS_BROUGHT_A_MINUTE),
    private readonly broughtTaskStarts = new SenderLimit(Date.now, MOST_BROUGHT_TASK_STARTS_A_MINUTE),
    private readonly canvasAssetsOrigin = "",
    private readonly broughtCanvas = new SenderLimit(Date.now, MOST_BROUGHT_CANVAS_A_MINUTE),
    private readonly broughtStepUpdates = new SenderLimit(Date.now, MOST_BROUGHT_STEP_UPDATES_A_MINUTE),
    private readonly broughtActivityUpdates = new SenderLimit(Date.now, MOST_BROUGHT_ACTIVITY_UPDATES_A_MINUTE),
  ) {
    this.orphanedAnswering = new Set(
      store.listRooms().flatMap(({ agents }) => agents.flatMap(({ conversationId, answering, brought }) => (!brought && conversationId && answering ? [conversationId] : []))),
    );
    store.forgetRoomAgentsAnswering();
    this.workspaceCalls = new RoomWorkspaceCalls(store, hub, {
      threadOf: (asked, agentId) => this.threadOf(asked, agentId),
      waitingChanged: (roomId) => this.waitingChanged(roomId),
      callWaits: (room, agentId) => this.workspaceWaits(room, agentId),
      placeOf: (room, agentId) => this.workspacePlaceOf(room, agentId, commandEnvironment),
    });
  }

  /** What agents people brought have under way in the rooms' workspaces ends with the host. */
  shutdown() {
    this.workspaceCalls.shutdown();
  }

  list(): Room[] {
    return this.store.listRooms().map((room) => this.withBackground(room));
  }

  /** Re-publishes a room with its runtime background state attached. */
  publishRoom(roomId: string) {
    return this.publish(roomId);
  }

  keepsSandboxesWith(sandboxes: SandboxControl) {
    this.sandboxes = sandboxes;
  }

  withGifs(gifs: Pick<RoomGifStore, "existsSync" | "path" | "deleteRoom">) {
    this.roomGifs = gifs;
  }

  withImages(images: Pick<RoomImageStore, "existsSync" | "path" | "delete" | "deleteRoom">, conversationImages: Pick<ImageStore, "copyFrom" | "writeWithId">) {
    this.roomImages = images;
    this.conversationImages = conversationImages;
  }

  withEmojis(emojis: Pick<RoomEmojiStore, "deleteRoom">) {
    this.roomEmojis = emojis;
  }

  /** Told of the people a change took out of the last room they were in. */
  hearPeopleOutOfEveryRoomWith(listener: (personIds: string[]) => void) {
    this.outOfEveryRoom = listener;
  }

  hearPostsWith(listener: PostListener) {
    this.postListener = listener;
  }

  /** Told each time what waits in a room for its approvers changes. */
  hearWaitingWith(listener: WaitingListener) {
    this.waitingListener = listener;
  }

  /** Told each time a brought agent's question on a room's canvas opens, closes or changes. */
  hearBroughtQuestionsWith(listener: RoomQuestionListener) {
    this.broughtQuestionListener = listener;
  }

  /** Told each time a room's enabled Mirador plugins change. */
  hearPluginsChangedWith(listener: (roomId: string, removedPlugins: string[]) => void) {
    this.pluginsChangedListener = listener;
  }

  /** Told each time a room's state is published (agents added/removed, brought agents online/offline, renamed). */
  hearRoomChangedWith(listener: (roomId: string) => void) {
    this.roomChangedListener = listener;
  }

  /** Connects the room service to the host's canvas & app plugins for proxying to brought agents. */
  proxiesPluginsWith(bridge: BroughtPluginBridge) {
    this.pluginBridge = bridge;
  }

  readsConversationSpendWith(reader: (conversationId: string, since: number | null) => Promise<ConversationSpend | null>) {
    this.readConversationSpend = reader;
  }

  withdrawsQuestionsWith(withdrawQuestions: (conversationId: string) => void) {
    this.withdrawQuestions = withdrawQuestions;
  }

  /** A person an invite just let into the room: pages hear of them as of one the owner let in, cleaning up if an existing member's role was lowered. */
  personCameIn(roomId: string, personId?: string, previousRole?: RoomRole | null) {
    const room = this.store.findRoom(roomId);
    if (room && personId && previousRole) {
      const role = room.people.find((person) => person.personId === personId)?.role;
      if (role && !asksAgentsAs(role)) this.takeOutAgentsOf(roomId, personId);
      else if (role && approvesAs(previousRole) && !approvesAs(role)) this.workspaceIsAskedForAgainOf(room, personId);
      this.declineTasksNoLongerAsked(roomId);
      this.waitingChanged(roomId);
    }
    this.peopleChanged(roomId);
  }

  /** `models` holds the model and effort chosen for each agent by its profile id; an agent not in it takes its profile's. */
  create(name: string, workspaceId: string, profileIds: string[], permissions: PermissionPreset, models: Record<string, RoomAgentModel> = {}): Room {
    if (!this.store.findWorkspace(workspaceId)) throw new HostProblemError({ code: "workspace-gone" });
    const room = {
      ...this.newRoom(name, workspaceId),
      agents: this.existingProfiles(profileIds).map((profileId) => ({ profileId, conversationId: null, answering: null, ...checkedModel(models[profileId] ?? PROFILES_MODEL), variables: {}, wholeHostEnvironment: false })),
      permissions: knownPreset(permissions),
    };
    this.store.insertRoom(room);
    return this.publish(room.id);
  }

  /**
   * Shares the owner's conversation through a room made for it, with no agents, whose people only read it, under `name`;
   * sharing it again changes how much it shows and until when.
   */
  share(conversationId: string, name: string, { visibility, expiresAt }: Pick<ConversationShare, "visibility" | "expiresAt">): Room {
    const conversation = this.store.findConversation(conversationId);
    if (!conversation) throw new HostProblemError({ code: "conversation-gone" });
    if (worksForARoom(conversation)) throw new HostProblemError({ code: "room-conversation-not-shared" });
    const shared = this.store.shareOf(conversationId);
    if (shared) {
      this.store.renameRoom(shared.id, this.roomName(name));
      this.store.setShare(shared.id, { visibility, expiresAt });
      return this.publish(shared.id);
    }
    const room: Room = { ...this.newRoom(name, conversation.workspaceId), membersBringAgents: false, shares: { conversationId, visibility, expiresAt } };
    this.store.insertRoom(room);
    return this.publish(room.id);
  }

  /**
   * Shares one page the agent showed in the owner's conversation through a room made for it, with no agents, whose people
   * read that page alone, under `name`; sharing it again changes until when.
   */
  sharePage(itemId: string, name: string, expiresAt: number | null): Room {
    const item = this.store.findCanvasItem(itemId);
    const conversation = item && this.store.findConversation(item.conversationId);
    if (!conversation) throw new HostProblemError({ code: "conversation-gone" });
    if (item.kind !== "show") throw new HostProblemError({ code: "canvas-page-not-shareable" });
    if (worksForARoom(conversation)) throw new HostProblemError({ code: "room-conversation-not-shared" });
    const shared = this.store.pageShareOf(itemId);
    if (shared) {
      this.store.renameRoom(shared.id, this.roomName(name));
      this.store.setPageShareExpiry(shared.id, expiresAt);
      return this.publish(shared.id);
    }
    const room: Room = { ...this.newRoom(name, conversation.workspaceId), membersBringAgents: false, sharesPage: { conversationId: conversation.id, itemId, expiresAt } };
    this.store.insertRoom(room);
    return this.publish(room.id);
  }

  /**
   * The share becomes a room its people work in: each reader takes the role picked for them, a member where none is,
   * the agents join with no session yet on the models picked, and each of its own agents is first told of the
   * conversation as `startedFrom` has it.
   */
  convertShare(roomId: string, { profileIds, models, permissions, roles }: { profileIds: string[]; models: Record<string, RoomAgentModel>; permissions: PermissionPreset; roles: Record<string, RoomRole> }, startedFrom: ShareBecameRoom): Room {
    const room = this.existingRoom(roomId);
    if (!room.shares) throw new HostProblemError({ code: "room-not-a-share" });
    const readers = new Set(room.people.map(({ personId }) => personId));
    if (!Object.entries(roles).every(([personId, role]) => readers.has(personId) && isRoomRole(role))) throw new HostProblemError({ code: "room-person-unknown" });
    const agents = this.existingProfiles(profileIds);
    const preset = knownPreset(permissions);
    const agentModels = agents.map((profileId) => ({ profileId, model: checkedModel(models[profileId] ?? PROFILES_MODEL) }));
    this.store.convertShare(roomId, startedFrom);
    readers.forEach((personId) => this.store.setRoomPersonRole(roomId, personId, roles[personId] ?? "member"));
    this.store.setRoomPermissions(roomId, preset);
    this.store.setRoomAgents(roomId, agents);
    agentModels.forEach(({ profileId, model }) => this.store.setRoomAgentModel(roomId, profileId, model));
    this.peopleChanged(roomId);
    this.waitingChanged(roomId);
    return this.existingRoom(roomId);
  }

  private newRoom(name: string, workspaceId: string): Room {
    return {
      id: crypto.randomUUID(),
      name: this.roomName(name),
      workspaceId,
      agents: [],
      permissions: "ask-everything",
      people: [],
      peoplesTasksWait: true,
      claudeSetup: ALL_OF_CLAUDE_SETUP,
      agentsReadGuests: true,
      membersBringAgents: true,
      broughtAgentsFollowPermissions: false,
      sandbox: NO_SANDBOX,
      plugins: [],
      createdAt: Date.now(),
    };
  }

  rename(roomId: string, name: string) {
    this.existingRoom(roomId);
    this.store.renameRoom(roomId, this.roomName(name));
    this.publish(roomId);
  }

  /** An agent taken out of the room keeps its saved conversation and messages, and the room records its removal once. */
  setAgents(roomId: string, profileIds: string[]) {
    const staying = new Set(this.existingProfiles(profileIds));
    const room = this.existingRoom(roomId);
    const removed = room.agents.filter(({ profileId, brought }) => !brought && !staying.has(profileId));
    const removedInfo = removed.map(({ profileId, conversationId }) => {
      const profile = this.store.findProfile(profileId);
      return { profileId, conversationId, agentName: profile?.name ?? AGENT_GONE, harness: profile?.harness };
    });
    for (const { profileId, conversationId } of removedInfo) {
      const key = agentKey(roomId, profileId);
      this.agentBackground.delete(key);
      this.coalescedMessages.delete(key);
      this.clearedBeforeSeq.delete(key);
      this.lastAskedSeq.delete(key);
      if (conversationId !== null) {
        this.introducedOwnConversations.delete(conversationId);
        this.allowedForTurn.delete(conversationId);
        this.allowedHostForTurn.delete(conversationId);
        this.denyPendingHostApprovals((pending) => pending.conversationId === conversationId);
        this.sessions.retireRoomConversation?.(conversationId);
      }
    }
    this.store.setRoomAgents(roomId, [...staying]);
    if (removedInfo.length > 0) {
      const updated = this.existingRoom(roomId);
      const heldForRemoved = this.store
        .listRoomTasksWaiting(roomId)
        .filter((task) => this.agentsAsked(task).every((id) => !this.answers(updated, id)));
      heldForRemoved.forEach((task) => this.declineTask(updated, task));
      for (const { profileId, agentName, harness } of removedInfo) {
        this.postAgentEvent(roomId, this.store.ownerId(), {
          agentId: profileId,
          agentName,
          ...(harness && { harness }),
          event: "removed",
        });
      }
    }
    this.publish(roomId);
    this.waitingChanged(roomId);
  }

  /** From the agent's next session in the room on, and in its open one at once; an agent not in the room has none to change. */
  setAgentModel(roomId: string, profileId: string, model: RoomAgentModel) {
    const agent = this.existingRoom(roomId).agents.find((each) => each.profileId === profileId);
    if (!agent || agent.brought) return;
    this.store.setRoomAgentModel(roomId, profileId, checkedModel(model));
    this.publish(roomId);
    if (agent.conversationId) void this.sessions.followRoomAgentModel(agent.conversationId).catch(() => {});
  }

  /**
   * The room's agents work in the workspace from their next task on: each one's conversation in the room goes, so that
   * its agent starts afresh there and is introduced to the room again.
   */
  setWorkspace(roomId: string, workspaceId: string) {
    const room = this.existingRoom(roomId);
    if (!this.store.findWorkspace(workspaceId)) throw new HostProblemError({ code: "workspace-gone" });
    if (workspaceId === room.workspaceId) return;
    room.agents.forEach(({ conversationId }) => conversationId && this.sessions.deleteWithAllItHolds(conversationId));
    this.sandboxLeaves(room);
    this.workspaceIsAskedForAgain(room);
    this.store.setRoomWorkspace(roomId, workspaceId);
    this.publish(roomId);
    this.waitingChanged(roomId);
  }

  /** The rooms whose agents work in the workspace, which can't be removed while they do; a share ends with its conversation. */
  assertNoneWorkIn(workspaceId: string) {
    const working = this.list().filter((room) => room.workspaceId === workspaceId && !isShareRoom(room));
    if (working.length > 0) throw new HostProblemError({ code: "workspace-has-rooms", rooms: working.map(({ name }) => name) });
  }

  /** Holds from the agents' next requests on; an agent's open session switches to the preset's mode at once. */
  setPermissions(roomId: string, permissions: PermissionPreset) {
    const room = this.existingRoom(roomId);
    this.store.setRoomPermissions(roomId, knownPreset(permissions));
    this.publish(roomId);
    room.agents.forEach(({ conversationId }) => conversationId && void this.sessions.followRoomPreset(conversationId).catch(() => {}));
  }

  /** From the next task of a person other than the owner on; the tasks already waiting go on waiting. */
  setPeoplesTasksWait(roomId: string, wait: boolean) {
    this.existingRoom(roomId);
    this.store.setRoomPeoplesTasksWait(roomId, wait);
    this.publish(roomId);
  }

  /**
   * The room's Claude Code agents that already work there start afresh on it: at once when idle or left with less,
   * otherwise once their turn is over.
   */
  setClaudeSetup(roomId: string, setup: ClaudeSetup) {
    const room = this.existingRoom(roomId);
    const chosen = claudeSetupIn(setup);
    if (CLAUDE_SETUP_PARTS.every((part) => chosen[part] === room.claudeSetup[part])) return;
    this.store.setRoomClaudeSetup(roomId, chosen);
    this.publish(roomId);
    const stopsTurn = narrowsClaudeSetup(room.claudeSetup, chosen);
    room.agents.filter(({ profileId }) => this.store.findProfile(profileId)?.harness === "claude").forEach((agent) => this.startAfresh(agent, stopsTurn));
  }

  /**
   * The Mirador plugins enabled for the room; host agents already working there start afresh so their tools and
   * instructions follow, stopping a turn under way when a plugin is turned off.
   */
  setPlugins(roomId: string, plugins: string[]) {
    const room = this.existingRoom(roomId);
    const chosen = roomPluginsIn(plugins);
    if (chosen.length === room.plugins.length && chosen.every((name, index) => name === room.plugins[index])) return;
    const removed = room.plugins.filter((name) => !chosen.includes(name));
    const stopsTurn = removed.length > 0;
    this.store.setRoomPlugins(roomId, chosen);
    if (stopsTurn) {
      this.denyPendingHostApprovals((pending) => pending.roomId === roomId);
      this.stopBroughtPluginCalls((call) => call.roomId === roomId);
    }
    this.publish(roomId);
    this.pluginsChangedListener(roomId, removed);
    this.broadcastPluginTools(this.existingRoom(roomId));
    room.agents.filter(({ brought }) => !brought).forEach((agent) => this.startAfresh(agent, stopsTurn));
  }

  /** Posts a prompt triggered by a user's action in a room plugin view through the room timeline and its role/task rules. */
  writeFromPlugin(roomId: string, personId: string, profileId: string, answeringMessageId: string | undefined, text: string) {
    const asked = answeringMessageId ? this.store.findRoomMessage(answeringMessageId) : undefined;
    const thread = asked && asked.roomId === roomId ? this.threadOf(asked, profileId) : undefined;
    if (thread) return this.write(roomId, personId, text, thread.profileId === profileId ? [] : [profileId], thread.id);
    return this.write(roomId, personId, text, [profileId], null);
  }

  /**
   * Posts a message of an enabled plugin's own into the room (e.g. a scheduled routine), shown with the plugin's title
   * and tagging any listed room agents. Runs as pre-authorized by the room's owner.
   */
  postFromPlugin(roomId: string, pluginTitle: string, { text, tags = [] }: { text: string; tags?: string[] }): RoomMessage {
    const room = this.existingRoom(roomId);
    const trimmed = typeof text === "string" ? text.trim() : "";
    if (!trimmed) throw new HostProblemError({ code: "room-message-empty" });
    if (roomMessageLength(trimmed) > ROOM_MESSAGE_MOST_CHARACTERS) throw new HostProblemError({ code: "room-message-too-long", most: ROOM_MESSAGE_MOST_CHARACTERS });
    const tagged = distinct(tags);
    if (tagged.some((profileId) => !this.answers(room, profileId))) throw new HostProblemError({ code: "room-message-misaddressed" });
    const ownerId = this.store.ownerId();
    const message = this.store.appendRoomMessage({
      id: crypto.randomUUID(),
      roomId,
      at: Date.now(),
      author: { personId: ownerId },
      fromPlugin: pluginTitle,
      text: trimmed,
      tags: tagged,
      ...this.mentionsOf(room, trimmed, { personId: ownerId }),
      threadId: null,
    });
    this.post(message, tagged);
    tagged.forEach((profileId) => this.ask(room, profileId, message, ownerId, true));
    return message;
  }

  /**
   * Whether the agent gets its profile's value of the variable, which the profile sets and may keep from it; choices for
   * names the profile no longer sets go. One that already works in the room starts afresh, as with `setClaudeSetup`.
   */
  chooseAgentVariable(roomId: string, profileId: string, name: string, given: boolean) {
    if (!isVariableName(name) || typeof given !== "boolean") throw new Error("A variable is chosen by its name, given or not.");
    const agent = this.existingRoom(roomId).agents.find((each) => each.profileId === profileId);
    const profile = this.store.findProfile(profileId);
    if (!agent || !profile) return;
    const variables = profileVariablesInRoom(roomAgentKindOf(profile, agent.model), profile.environment, agent.variables);
    const before = variables.find((variable) => variable.name === name);
    if (!before) throw new Error("A variable is chosen among those its profile sets.");
    if (before.fixed) return;
    this.store.setRoomAgentVariables(roomId, profileId, { ...choicesStillNamed(agent.variables, variables.map((variable) => variable.name)), [name]: given });
    this.publish(roomId);
    if (given !== before.given) this.startAfresh(agent, narrows(before.given, given));
  }

  /** Whether the agent gets all of the host's environment; one that already works in the room starts afresh, as with `setClaudeSetup`. */
  setAgentWholeHostEnvironment(roomId: string, profileId: string, given: boolean) {
    if (typeof given !== "boolean") throw new Error("The host's whole environment is given or not.");
    const agent = this.existingRoom(roomId).agents.find((each) => each.profileId === profileId);
    if (!agent || agent.brought || agent.wholeHostEnvironment === given) return;
    this.store.setRoomAgentWholeHostEnvironment(roomId, profileId, given);
    this.publish(roomId);
    this.startAfresh(agent, narrows(agent.wholeHostEnvironment, given));
  }

  /** From the agents' next catch-up on, those already waiting for their turn too, and what rides along with the tasks waiting. */
  setAgentsReadGuests(roomId: string, read: boolean) {
    this.existingRoom(roomId);
    if (typeof read !== "boolean") throw new Error("Agents read guests or not.");
    this.store.setRoomAgentsReadGuests(roomId, read);
    this.publish(roomId);
    if (!read) this.existingRoom(roomId).agents.forEach((agent) => this.catchUpAgainWhatWaits(roomId, agent));
    this.tasksMayCarryOthers(roomId);
  }

  /** The agent's catch-ups waiting for its turn are taken back and made again, as the room now has them read. */
  private catchUpAgainWhatWaits(roomId: string, { profileId, conversationId }: RoomAgent) {
    const waiting = conversationId ? this.sessions.takeQueuedRoomPrompts(conversationId) : [];
    if (!conversationId || waiting.length === 0) return;
    const askedThrough = this.askedIn(conversationId, Number.MAX_SAFE_INTEGER)?.seq ?? 0;
    this.store.setRoomSeenThrough(roomId, profileId, askedThrough);
    if (askedThrough === 0) this.introducedOwnConversations.delete(conversationId);
    waiting.forEach(({ roomMessageId, authorId }) => {
      const asked = this.store.findRoomMessage(roomMessageId);
      if (asked) this.ask(this.existingRoom(roomId), profileId, asked, authorId);
    });
  }

  /**
   * The room's agents run in a sandbox of their own from their next start on, or on this computer again: each starts
   * afresh, at once where the change leaves it with less. A sandbox is turned on only where nothing stands in its way,
   * and one that shares this computer's kernel only where the owner allowed that.
   */
  async setSandbox(roomId: string, given: SandboxSetting) {
    const room = this.existingRoom(roomId);
    const sandbox = keepingSetByItselfOf(room.sandbox, sandboxSettingIn(given));
    if (sameSandbox(sandbox, room.sandbox)) return;
    if (sandbox.on && !room.sandbox.on) assertSandboxCanRun(await this.sandboxCheck(roomId), sandbox);
    const now = this.existingRoom(roomId);
    if (!sandbox.on) this.sandboxLeaves(now);
    const stopsTurn = narrowsSandbox(now.sandbox, sandbox);
    if (sandbox.on !== now.sandbox.on) this.workspaceIsAskedForAgain(now);
    else if (stopsTurn) this.allEndInWorkspace(now);
    this.store.setRoomSandbox(roomId, sandbox);
    this.sandboxes.networkChanged(roomSandbox(roomId));
    this.publish(roomId);
    this.waitingChanged(roomId);
    const ownAgents = now.agents.filter(({ brought }) => !brought);
    ownAgents.forEach((agent) => this.startAfresh(agent, stopsTurn));
    if (sandbox.on) this.sandboxes.prepare(roomSandbox(roomId), ownAgents.flatMap(({ profileId }) => this.store.findProfile(profileId) ?? []));
  }

  /** The image the room's sandbox runs on changed, where it is on: its own agents start afresh on the new one. */
  sandboxImageChanged(roomId: string) {
    const room = this.store.findRoom(roomId);
    if (!room?.sandbox.on) return;
    const ownAgents = room.agents.filter(({ brought }) => !brought);
    ownAgents.forEach((agent) => this.startAfresh(agent, false));
    this.sandboxes.prepare(roomSandbox(roomId), ownAgents.flatMap(({ profileId }) => this.store.findProfile(profileId) ?? []));
  }

  /** What the room's sandbox reaches besides the model and Mirador, while it is on: from now on, in sessions under way too. */
  setSandboxNetwork(roomId: string, network: SandboxNetwork) {
    this.changeSandboxSetByItself(roomId, { network });
  }

  /** The places the room's sandbox also reaches, while it is on: from now on, in sessions under way too. */
  setSandboxAlsoReaches(roomId: string, given: string[]) {
    this.changeSandboxSetByItself(roomId, { alsoReaches: alsoReachesIn(given) });
  }

  /** Whether what the package managers download in the room's sandbox is kept, from its VM's next start on. */
  setSandboxKeepsCaches(roomId: string, keepsCaches: boolean) {
    this.changeSandboxSetByItself(roomId, { keepsCaches });
  }

  private changeSandboxSetByItself(roomId: string, change: Partial<SetByItself>) {
    const room = this.existingRoom(roomId);
    const sandbox = { ...room.sandbox, ...change };
    if (!room.sandbox.on || sameSandbox(sandbox, room.sandbox)) return;
    this.store.setRoomSandbox(roomId, sandbox);
    this.sandboxes.networkChanged(roomSandbox(roomId));
    this.publish(roomId);
    this.waitingChanged(roomId);
  }

  /** A sandbox leaving its workspace and its folders read and write leaves the repositories' hooks off in them a while yet. */
  private sandboxLeaves(room: Room) {
    if (!room.sandbox.on) return;
    const workspace = this.store.findWorkspace(room.workspaceId);
    if (workspace) sandboxLeft(this.store, workspace.path);
    sandboxLeftWritableFolders(this.store, roomSandbox(room.id));
    void this.sandboxes.ownerLeft(roomSandbox(room.id));
  }

  async sandboxCheck(roomId: string): Promise<SandboxCheck> {
    const room = this.existingRoom(roomId);
    const workspace = this.store.findWorkspace(room.workspaceId);
    const workspaceRefused = workspace ? await this.sandboxes.workspaceRefusal(workspace.path, room.sandbox.on ? undefined : roomSandbox(roomId)) : null;
    const agentsRefused = room.agents.flatMap((agent) => this.sandboxBlockerOf(agent) ?? []);
    return { availability: await this.sandboxes.availabilityNow(), blockers: [...agentsRefused, ...(workspaceRefused ? [workspaceRefused] : [])] };
  }

  /** An agent someone brought runs on their own computer, so no sandbox here is its business; in one, no agent gets this computer's whole environment. */
  private sandboxBlockerOf({ profileId, brought, variables, model }: RoomAgent): SandboxBlocker | null {
    const profile = this.store.findProfile(profileId);
    if (brought || !profile) return null;
    return profileSandboxBlocker(profile, { variables, wholeHostEnvironment: false }, this.store.sandboxSignInOf(profile.id), model);
  }

  async answerHeldChange(roomId: string, changeId: string, answer: HeldChangeAnswer) {
    this.existingRoom(roomId);
    if (!isHeldChangeAnswer(answer)) throw new Error("A held change is allowed or discarded.");
    await this.sandboxes.answerHeldChange(roomSandbox(roomId), changeId, answer);
  }

  private startAfresh({ conversationId }: RoomAgent, stopsTurn: boolean) {
    if (conversationId) this.sessions.startAfreshInRoom(conversationId, { stopsTurn });
  }

  /** Clears an own room agent's ACP context so its next turn starts a fresh session without replaying earlier messages. */
  clearAgentSession(roomId: string, profileId: string) {
    const room = this.existingRoom(roomId);
    const agent = room.agents.find((each) => each.profileId === profileId && !each.brought);
    if (!agent || agent.conversationId === null) return;
    const through = this.store.lastRoomSeq(roomId);
    const key = agentKey(roomId, profileId);
    this.clearedBeforeSeq.set(key, through);
    this.store.markRoomSeen(roomId, profileId, through);
    this.introducedOwnConversations.delete(agent.conversationId);
    this.coalescedMessages.delete(key);
    if (this.sessions.clearSession) this.sessions.clearSession(agent.conversationId);
    else this.sessions.startAfreshInRoom(agent.conversationId, { stopsTurn: true });
  }

  /**
   * Stops a running agent turn in the room without clearing its context.
   * The room owner and approvers may stop any agent in the room; a member may stop only an agent they brought.
   * `force` kills the local agent process and is only honored for the owner stopping an own room agent.
   */
  stopAgent(roomId: string, profileId: string, personId: string, { force = false }: { force?: boolean } = {}) {
    const room = this.existingRoom(roomId);
    const isOwner = personId === this.store.ownerId();
    if (!isOwner) this.memberRole(room, personId);
    const agent = room.agents.find((each) => each.profileId === profileId);
    if (!agent) return;
    const isBringer = agent.brought !== undefined && agent.brought.personId === personId;
    if (!isBringer && !this.approversOf(room).includes(personId)) {
      throw new HostProblemError({ code: "room-approval-not-yours" });
    }
    if (agent.brought) {
      this.stopBroughtPluginCalls((call) => call.roomId === roomId && call.agentId === agent.profileId);
      this.denyPendingHostApprovals((pending) => pending.conversationId === agentStandIn(roomId, agent.profileId));
      this.workspaceCalls.endAll((sent) => sent.roomId === roomId && sent.agentId === agent.profileId);
      for (const item of this.store.listRoomBroughtCanvasItemsOfAgent(roomId, agent.profileId)) {
        if (item.kind === "ask" && item.status === "waiting") this.withdrawBroughtAsk(roomId, agent.profileId, item.id);
      }
      this.hub.sendToAgentsOf(agent.brought.personId, { type: "room.brought-stop", personId: agent.brought.personId, roomId, agentId: agent.profileId });
      return;
    }
    if (agent.conversationId === null) return;
    this.denyPendingHostApprovals((pending) => pending.conversationId === agent.conversationId);
    this.withdrawQuestions(agent.conversationId);
    void this.sessions.cancel?.(agent.conversationId, { force: isOwner && force }).catch((error: unknown) =>
      console.error(`stopping agent ${profileId} in room ${roomId} failed:`, error),
    );
  }

  /**
   * Lets the person into the room with the role, unless their name reads as one already there, or gives them that role
   * there, from their next message on; made a guest, they ask the agents nothing, so their tasks still waiting are declined.
   * Who approves follows their role, so what waits in the room is told again. One reading in a browser reads only what
   * they were let in to, as they are.
   */
  setPersonRole(roomId: string, personId: string, role: RoomRole) {
    const room = this.existingRoom(roomId);
    if (!isRoomRole(role)) throw new Error(`There is no room role "${role}".`);
    if (personId === this.store.ownerId() || !this.store.listPeople().some(({ id }) => id === personId)) throw new HostProblemError({ code: "room-person-unknown" });
    if (this.store.readsInABrowser(personId)) throw new HostProblemError({ code: "room-reader-in-browser" });
    const comingIn = !room.people.some((person) => person.personId === personId);
    if (comingIn && this.nameTakenIn(room, personId)) throw new HostProblemError({ code: "room-person-name-taken" });
    this.store.setRoomPersonRole(roomId, personId, role);
    if (!asksAgentsAs(role)) this.takeOutAgentsOf(roomId, personId);
    else if (approvesIn(room, personId) && !approvesAs(role)) this.workspaceIsAskedForAgainOf(room, personId);
    this.peopleChanged(roomId);
    this.declineTasksNoLongerAsked(roomId);
    this.waitingChanged(roomId);
  }

  /** The person's open pages lose the room at once, and their tasks still waiting are declined; out of their last room, they lose their devices here too. */
  removePerson(roomId: string, personId: string) {
    this.existingRoom(roomId);
    if (personId === this.store.ownerId()) throw new HostProblemError({ code: "room-person-unknown" });
    this.takeOutAgentsOf(roomId, personId);
    this.store.removeRoomPerson(roomId, personId);
    this.peopleChanged(roomId);
    this.declineTasksNoLongerAsked(roomId);
    this.waitingChanged(roomId);
    this.tellOfPeopleInNoRoom([personId]);
  }

  delete(roomId: string) {
    const room = this.existingRoom(roomId);
    this.denyPendingHostApprovals((pending) => pending.roomId === roomId);
    this.stopBroughtPluginCalls((call) => call.roomId === roomId);
    const conversationIds = distinct([
      ...room.agents.flatMap(({ conversationId }) => (conversationId ? [conversationId] : [])),
      ...this.store.listRoomConversations(roomId).map(({ id }) => id),
    ]);
    conversationIds.forEach((conversationId) => this.sessions.deleteWithAllItHolds(conversationId));
    this.workspaceCalls.endAll((sent) => sent.roomId === roomId);
    for (const [key, activity] of this.broughtActivities) {
      if (activity.roomId === roomId) this.broughtActivities.delete(key);
    }
    void this.sandboxes.ownerGone(roomSandbox(roomId));
    this.sandboxLeaves(room);
    this.roomGifs.deleteRoom(roomId);
    this.roomImages.deleteRoom(roomId);
    this.roomEmojis.deleteRoom(roomId);
    this.forgetRoomRuntimeState(roomId);
    this.store.deleteRoom(roomId);
    this.hub.broadcast({ type: "room.deleted", roomId });
    if (room.people.length === 0) return;
    this.peopleListed();
    this.tellOfPeopleInNoRoom(room.people.map(({ personId }) => personId));
  }

  /** Whether the room's members may bring agents of their own Miradors; turned off, the agents they brought go at once. */
  setMembersBringAgents(roomId: string, allowed: boolean) {
    if (typeof allowed !== "boolean") throw new Error("Members bring agents or not.");
    this.existingRoom(roomId);
    this.store.setRoomMembersBringAgents(roomId, allowed);
    if (!allowed) this.existingRoom(roomId).agents.filter(({ brought }) => brought).forEach((agent) => this.takeOut(this.existingRoom(roomId), agent));
    this.publish(roomId);
  }

  /** Whether agents brought into the room's workspace follow this room's permission preset instead of asking before every change and command. */
  setBroughtAgentsFollowPermissions(roomId: string, follow: boolean) {
    if (typeof follow !== "boolean") throw new Error("Brought agents follow the room's permissions or not.");
    this.existingRoom(roomId);
    this.store.setRoomBroughtAgentsFollowPermissions(roomId, follow);
    this.publish(roomId);
  }

  /**
   * An agent a member brings from their own Mirador, where it runs, under the name of its profile there, cleaned as a
   * person's is and numbered when the room already has one that reads the same; the id this machine knows it by. One
   * brought to work in the room's workspace, here, does so only once the owner or an approver lets it.
   */
  bringAgent(roomId: string, personId: string, name: string, harness: HarnessId, worksInRoom = false, sharesSteps = false): string {
    const room = this.existingRoom(roomId);
    const role = room.people.find((person) => person.personId === personId)?.role;
    if (!role && personId !== this.store.ownerId()) throw new HostProblemError({ code: "room-gone" });
    if (!role || !asksAgentsAs(role) || !room.membersBringAgents) throw new HostProblemError({ code: "room-bringing-not-yours" });
    if (typeof name !== "string" || !harnessIds.includes(harness) || typeof worksInRoom !== "boolean" || typeof sharesSteps !== "boolean") throw new Error("An agent is brought by its name and kind.");
    if (room.agents.filter(broughtBy(personId)).length >= MOST_AGENTS_BROUGHT) throw new HostProblemError({ code: "room-agents-brought-too-many" });
    if (!this.bringing.allows(personId)) throw new HostProblemError({ code: "room-bringing-too-fast" });
    const agentId = crypto.randomUUID();
    this.store.addBroughtAgent(
      roomId,
      agentId,
      { personId, name: this.freeAgentName(room, personId, name), harness, ...(worksInRoom ? { workspace: "asked" as const } : sharesSteps ? { sharesSteps: true } : {}) },
      this.hub.carriesAgentsOf(personId),
    );
    this.publish(roomId);
    this.sendPluginToolsTo(personId, this.existingRoom(roomId));
    if (worksInRoom) {
      this.waitingChanged(roomId);
      this.workspaceWaits(this.existingRoom(roomId), agentId);
    }
    return agentId;
  }

  /** Its bringer toggles whether an own-workspace brought agent shares its live steps in the room. */
  setBroughtAgentSharesSteps(personId: string, roomId: string, agentId: string, sharesSteps: boolean) {
    const room = this.existingRoom(roomId);
    const agent = this.broughtAgentOf(room, agentId, personId);
    if (agent.brought?.workspace !== undefined) return;
    if (Boolean(agent.brought?.sharesSteps) === sharesSteps) return;
    this.store.setBroughtAgentSharesSteps(roomId, agentId, sharesSteps);
    this.publish(roomId);
  }

  /** The owner or an approver lets the agent someone brought for it work in the room's workspace, or no longer, which ends what it has under way there. */
  answerWorkspace(roomId: string, agentId: string, answer: RoomWorkspaceAnswer, personId: string) {
    const room = this.existingRoom(roomId);
    this.assertMayApprove(room, personId);
    if (!isRoomWorkspaceAnswer(answer)) throw new Error("An agent is let into the workspace or not.");
    const agent = room.agents.find(({ profileId, brought }) => profileId === agentId && brought?.workspace !== undefined);
    if (!agent?.brought) throw new HostProblemError({ code: "brought-agent-gone" });
    const next = answer === "allow" ? "allowed" : "declined";
    const before = agent.brought.workspace;
    if (before === next) return;
    this.store.setBroughtAgentWorkspace(roomId, agentId, next);
    if (answer === "decline") this.endsInWorkspace(roomId, agentId);
    const decision: RoomWorkspaceDecision = answer === "allow" ? "allowed" : before === "allowed" ? "revoked" : "declined";
    const authorRole = room.people.find((person) => person.personId === personId)?.role;
    const message = this.store.appendRoomMessage({
      id: crypto.randomUUID(),
      roomId,
      at: Date.now(),
      author: { personId },
      ...(authorRole && { authorRole }),
      text: "",
      tags: [],
      threadId: null,
      workspaceEvent: { agentId, agentName: this.nameOf({ profileId: agentId }), decision },
    });
    this.hub.publishToRoom(roomId, { type: "room.message", message, threads: [] });
    this.publish(roomId);
    this.waitingChanged(roomId);
  }

  answerWorkspaceCall(roomId: string, callId: string, answer: TaskAnswer, personId: string) {
    const room = this.existingRoom(roomId);
    this.assertMayApprove(room, personId);
    if (answer !== "allow" && answer !== "deny") throw new Error(`There is no answer "${answer}" to a call.`);
    this.workspaceCalls.answer(roomId, callId, answer, personId);
  }

  workspaceCalled(sent: WorkspaceCallSent) {
    return this.workspaceCalls.called(sent);
  }

  workspaceCallStopped(stopped: Omit<WorkspaceCallSent, "taskId" | "call">) {
    this.workspaceCalls.stopped(stopped);
  }

  /** What agents people brought did in the room's workspace, and have under way there. */
  workspaceCallsIn(roomId: string): RoomWorkspaceCall[] {
    return this.store.listWorkspaceCalls(roomId);
  }

  /** Streamed thinking, text, and tool steps of brought agents sharing their steps in the room. */
  broughtStepsIn(roomId: string): RoomBroughtStep[] {
    return this.store.listBroughtSteps(roomId);
  }

  /** Privacy-safe live progress of brought agents currently working in the room. */
  broughtActivitiesIn(roomId: string): BroughtAgentActivity[] {
    return [...this.broughtActivities.values()].filter((activity) => activity.roomId === roomId);
  }

  /** Privacy-safe coarse progress of a brought agent while it works on an active task. */
  broughtActivity(personId: string, roomId: string, agentId: string, taskId: string, phase: BroughtAgentPhase, toolCalls: number) {
    const room = this.existingRoom(roomId);
    this.broughtAgentOf(room, agentId, personId);
    const task = this.store.findRoomBroughtTask(taskId);
    if (task?.roomId !== roomId || task.agentId !== agentId) return;
    const asked = this.store.findRoomMessage(task.messageId);
    const thread = asked && this.threadOf(asked, agentId);
    if (!thread || !this.broughtActivityUpdates.allows(personId)) return;
    const key = `${roomId}\n${agentId}`;
    const now = Date.now();
    const existing = this.broughtActivities.get(key);
    const activity: BroughtAgentActivity = {
      roomId,
      agentId,
      threadId: thread.id,
      phase,
      toolCalls,
      startedAt: existing?.threadId === thread.id ? existing.startedAt : now,
      updatedAt: now,
    };
    this.broughtActivities.set(key, activity);
    this.hub.publishToRoom(roomId, { type: "room.brought-activity-shown", roomId, agentId, activity });
  }

  private clearBroughtActivity(roomId: string, agentId: string) {
    if (this.broughtActivities.delete(`${roomId}\n${agentId}`)) {
      this.hub.publishToRoom(roomId, { type: "room.brought-activity-shown", roomId, agentId, activity: null });
    }
  }

  /** A streamed thinking, text, or tool step of a brought agent sharing steps in the room, shown in its thread. */
  broughtStep(personId: string, roomId: string, agentId: string, taskId: string, stepId: string, kind: BroughtStepKind, delta: string, status?: BroughtStepStatus) {
    const room = this.existingRoom(roomId);
    const agent = this.broughtAgentOf(room, agentId, personId);
    const mayStream = agent.brought?.workspace !== undefined ? agent.brought.workspace === "allowed" : agent.brought?.sharesSteps === true;
    if (!mayStream) return;
    const task = this.store.findRoomBroughtTask(taskId);
    if (task?.roomId !== roomId || task.agentId !== agentId) return;
    const asked = this.store.findRoomMessage(task.messageId);
    const thread = asked && this.threadOf(asked, agentId);
    if (!thread || !this.broughtStepUpdates.allows(personId)) return;
    const cleaned = delta ? shownAsWritten(delta) : "";
    if (!cleaned && (kind !== "tool" || status === undefined)) return;
    const step = this.store.upsertBroughtStep({
      id: stepId,
      roomId,
      agentId,
      threadId: thread.id,
      at: Date.now(),
      kind,
      delta: cleaned,
      ...(kind === "tool" && status !== undefined && { status }),
    });
    if (step) this.hub.publishToRoom(roomId, { type: "room.brought-step-shown", step });
  }

  /** What agents people brought wait on for an approver, to work in the room's workspace: those still to be let in first. */
  workspaceWaiting(roomId: string): RoomWorkspaceApproval[] {
    const room = this.store.findRoom(roomId);
    if (!room) return [];
    const approvers = this.approversOf(room);
    const asking = room.agents.filter(({ brought }) => brought?.workspace === "asked").map(({ profileId }) => ({ asks: "access" as const, roomId, agentId: profileId, at: 0, approvers, ...sandboxReachShown(room.sandbox.on, room.sandbox) }));
    return [...asking, ...this.workspaceCalls.waitingIn(roomId).map((call) => this.workspaceCallWaiting(call, room, approvers))];
  }

  allWorkspaceWaiting(): RoomWorkspaceApproval[] {
    return this.list().flatMap(({ id }) => this.workspaceWaiting(id));
  }

  private workspaceCallWaiting({ shown, whole, messageId, inSandbox }: WorkspaceCallUnderWay, { sandbox }: Room, approvers: string[]): RoomWorkspaceApproval {
    const { id, roomId, agentId, threadId, at, kind, about } = shown;
    const asked = this.store.findRoomMessage(messageId);
    const messagesById = new Map(this.store.listRoomMessages(roomId).map((message) => [message.id, message]));
    return { asks: "call", roomId, agentId, callId: id, threadId, at, kind, about, shown: whole, ...sandboxReachShown(inSandbox, sandbox), task: asked ? taskOf(asked, messagesById, this.store.ownerId()) : null, approvers };
  }

  /** Approvers hear of it as of a request. */
  private workspaceWaits(room: Room, agentId: string) {
    this.notifications.roomTaskHeld(room, { kind: "permission", ask: { kind: "workspace", agent: this.nameOf({ profileId: agentId }) } });
  }

  /** Where the agent someone brought works in the room's workspace: in the room's sandbox alone where it has one, else on this computer; null where the workspace is gone. */
  private workspacePlaceOf(room: Room, agentId: string, commandEnvironment: () => Record<string, string>): WorkspacePlace | null {
    const given = this.store.findWorkspace(room.workspaceId)?.path;
    const workspace = given === undefined ? null : realPathOrNull(given);
    if (workspace === null) return null;
    if (!room.sandbox.on) return onThisComputer(workspace, this.dataDir, commandEnvironment);
    const owner = roomSandbox(room.id);
    return inRoomsSandbox(workspace, {
      launch: (command) => this.sandboxes.launchForBrought({ owner, agentId, allowsSharedKernel: room.sandbox.allowsSharedKernel, workingDirectory: workspace, command }),
      stop: () => this.sandboxes.stopBrought(owner, agentId),
    });
  }

  /** What the agent someone brought has under way in the room's workspace ends, and all that runs of it there with its VM. */
  private endsInWorkspace(roomId: string, agentId: string) {
    this.workspaceCalls.endAll((sent) => sent.roomId === roomId && sent.agentId === agentId);
    void this.sandboxes.stopBrought(roomSandbox(roomId), agentId);
  }

  private allEndInWorkspace({ id, agents }: Room) {
    agents.filter(({ brought }) => brought?.workspace !== undefined).forEach(({ profileId }) => this.endsInWorkspace(id, profileId));
  }

  /** The agents let into the room's workspace are asked about again, as it is another folder, or no longer the same place. */
  private workspaceIsAskedForAgain(room: Room) {
    this.allEndInWorkspace(room);
    this.store.askForWorkspaceAgain(room.id);
  }

  /** Who approves no longer may have let their own agents in, and the tasks they gave them through: the agents are asked about again. */
  private workspaceIsAskedForAgainOf(room: Room, personId: string) {
    const theirs = room.agents.filter(broughtBy(personId));
    theirs.forEach(({ profileId }) => this.endsInWorkspace(room.id, profileId));
    this.store.askForWorkspaceAgainOf(room.id, personId);
    for (const asked of this.broughtAsksUnder.values()) {
      if (asked.roomId === room.id && theirs.some(({ profileId }) => profileId === asked.agentId)) asked.letThrough = false;
    }
  }

  /** Records a single system notice in the room's main timeline when an agent is removed. */
  private postAgentEvent(roomId: string, personId: string, agentEvent: RoomAgentEvent) {
    const room = this.store.findRoom(roomId);
    const authorRole = room?.people.find((person) => person.personId === personId)?.role;
    const message = this.store.appendRoomMessage({
      id: crypto.randomUUID(),
      roomId,
      at: Date.now(),
      author: { personId },
      ...(authorRole && { authorRole }),
      text: "",
      tags: [],
      threadId: null,
      agentEvent,
    });
    this.hub.publishToRoom(roomId, { type: "room.message", message, threads: [] });
  }

  /** Its bringer, or the owner, takes the agent out, recording its removal once on the main chat. */
  takeAgentOut(roomId: string, agentId: string, personId: string) {
    const room = this.existingRoom(roomId);
    const agent = room.agents.find((each) => each.profileId === agentId && each.brought);
    if (!agent?.brought) throw new HostProblemError({ code: "brought-agent-gone" });
    if (personId !== this.store.ownerId() && agent.brought.personId !== personId) throw new HostProblemError({ code: "room-agent-not-yours" });
    this.takeOut(room, agent, personId);
    this.publish(roomId);
  }

  /**
   * The person's own Mirador says it takes the tasks of the agents they brought on this socket: the first time it says
   * so there, they show as here, and are sent again what they have not answered.
   */
  broughtAgentsHere(socket: Pick<SocketData, "personId" | "isOwner" | "carriesAgents">) {
    if (socket.isOwner || socket.carriesAgents) return;
    socket.carriesAgents = true;
    this.store.setBroughtAgentsHere(socket.personId, true).forEach((roomId) => this.publish(roomId));
    this.store
      .roomBroughtTasksOf(socket.personId)
      .filter((task) => task.prompt !== "")
      .forEach((task) => this.sendBroughtTask(socket.personId, task));
    for (const [itemId, pending] of this.pendingBroughtAskAnswers) {
      if (pending.personId !== socket.personId) continue;
      if (this.hub.sendToAgentsOf(pending.personId, { type: "room.brought-ask-answered", ...pending })) {
        this.pendingBroughtAskAnswers.delete(itemId);
      }
    }
    for (const room of this.store.roomsOf(socket.personId)) {
      if (room.plugins.length > 0 || room.agents.some(broughtBy(socket.personId))) this.sendPluginToolsTo(socket.personId, room);
    }
  }

  /** The person's own Mirador went: their agents show as away, working on nothing the room sees, until it is back. */
  bringerLeft(personId: string) {
    if (this.hub.carriesAgentsOf(personId)) return;
    this.workspaceCalls.endAll((sent) => sent.personId === personId);
    for (const [turnId, active] of this.activeBroughtFollowups) {
      if (active.personId === personId) this.activeBroughtFollowups.delete(turnId);
    }
    for (const room of this.store.roomsOf(personId)) {
      for (const agent of room.agents.filter(broughtBy(personId))) {
        this.agentBackground.delete(agentKey(room.id, agent.profileId));
        this.clearBroughtActivity(room.id, agent.profileId);
        for (const step of this.store.finishBroughtToolSteps(room.id, agent.profileId, "failed")) {
          this.hub.publishToRoom(room.id, { type: "room.brought-step-shown", step });
        }
      }
    }
    this.store.setBroughtAgentsHere(personId, false).forEach((roomId) => this.publish(roomId));
  }

  /** The agent the person brought began a turn on a task this machine sent it: the room shows it answering, once, and only so often. */
  broughtTaskStarted(personId: string, roomId: string, agentId: string, taskId: string) {
    const room = this.existingRoom(roomId);
    const agent = this.broughtAgentOf(room, agentId, personId);
    const task = this.store.findRoomBroughtTask(taskId);
    if (task?.roomId !== roomId || task.agentId !== agentId) throw new HostProblemError({ code: "room-brought-task-unknown" });
    this.rememberBroughtTask(task.id, roomId, agentId, task.messageId);
    if (agent.answering === task.messageId || !this.broughtTaskStarts.allows(personId)) return;
    this.store.setRoomAgentAnsweringIn(roomId, agentId, task.messageId);
    this.publish(roomId);
    const asked = this.store.findRoomMessage(task.messageId);
    const thread = asked && this.threadOf(asked, agentId);
    if (thread) {
      const now = Date.now();
      const activity: BroughtAgentActivity = { roomId, agentId, threadId: thread.id, phase: "working", toolCalls: 0, startedAt: now, updatedAt: now };
      this.broughtActivities.set(`${roomId}\n${agentId}`, activity);
      this.hub.publishToRoom(roomId, { type: "room.brought-activity-shown", roomId, agentId, activity });
    }
  }

  /** Updates whether a brought agent has background jobs/tasks running on its bringer's Mirador. */
  broughtBackground(personId: string, roomId: string, agentId: string, count: number, since: number | null, afterTaskId?: string) {
    const room = this.existingRoom(roomId);
    this.broughtAgentOf(room, agentId, personId);
    const key = agentKey(roomId, agentId);
    if (count <= 0 || since === null) {
      if (this.agentBackground.delete(key)) this.publish(roomId);
      return;
    }
    if (!this.broughtBackgroundUpdates.allows(personId)) return;
    const next: RoomAgentBackground = {
      messageId: this.messageIdForBroughtAfter(roomId, agentId, afterTaskId),
      count: Math.min(count, MOST_ROOM_BACKGROUND_JOBS),
      since,
    };
    const previous = this.agentBackground.get(key);
    if (sameBackground(previous, next)) return;
    this.agentBackground.set(key, next);
    this.publish(roomId);
  }

  /** A brought agent resumed a turn on its own (e.g. after a `when_done` job finished). */
  broughtFollowupStarted(personId: string, roomId: string, agentId: string, afterTaskId: string, turnId: string) {
    const room = this.existingRoom(roomId);
    const agent = this.broughtAgentOf(room, agentId, personId);
    if (this.answeredBroughtFollowups.has(turnId)) return;
    const messageId = this.messageIdForBroughtAfter(roomId, agentId, afterTaskId);
    if (!messageId) return;
    this.activeBroughtFollowups.set(turnId, { roomId, agentId, messageId, personId, sentAt: Date.now() });
    if (agent.answering === messageId || !this.broughtTaskStarts.allows(personId)) return;
    this.store.setRoomAgentAnsweringIn(roomId, agentId, messageId);
    this.publish(roomId);
  }

  /** The final answer of a resumed turn of a brought agent (e.g. after `when_done`) posts to the original thread. */
  broughtFollowupAnswered(personId: string, roomId: string, agentId: string, afterTaskId: string, turnId: string, text: string, ended: BroughtAnswerEnd | null) {
    const room = this.existingRoom(roomId);
    const agent = this.broughtAgentOf(room, agentId, personId);
    if (typeof text !== "string" || !(ended === null || isBroughtAnswerEnd(ended))) throw new Error("An answer is its text, and how it ended unless it finished.");
    if (this.answeredBroughtFollowups.has(turnId)) return;
    const active = this.activeBroughtFollowups.get(turnId);
    this.activeBroughtFollowups.delete(turnId);
    const messageId = active?.roomId === roomId && active.agentId === agentId ? active.messageId : this.messageIdForBroughtAfter(roomId, agentId, afterTaskId);
    if (!messageId) return;
    if (!active && !this.broughtTaskStarts.allows(personId)) return;
    this.rememberAnsweredFollowup(turnId);
    const standIn = agentStandIn(roomId, agentId);
    this.allowedHostForTurn.delete(standIn);
    this.denyPendingHostApprovals((pending) => pending.conversationId === standIn);
    if (agent.brought?.workspace !== undefined) void this.sandboxes.turnEnded(roomSandbox(roomId)).catch((error: unknown) => console.error(`looking at the held files of the room ${roomId} failed:`, error));
    this.clearBroughtActivity(roomId, agentId);
    for (const step of this.store.finishBroughtToolSteps(roomId, agentId, ended === null ? "done" : "failed")) {
      this.hub.publishToRoom(roomId, { type: "room.brought-step-shown", step });
    }
    this.store.setRoomAgentAnsweringIn(roomId, agentId, null);
    this.publish(roomId);
    this.postBroughtAnswer(room, agentId, personId, messageId, text, ended);
  }

  /**
   * The final answer of the agent the person brought, to a task this machine sent it and that is not answered yet, goes
   * up in the task's thread as its own agents' answers do: cleaned and cut as a person's text, tagging the people and
   * agents it names after an @, a few turns at most after a person last wrote; or how it ended without one. It is its
   * bringer's word: it tags agents only as they may, and while people's tasks wait, a tag of any agent but theirs waits
   * as their task for an approver.
   */
  broughtTaskAnswered(personId: string, roomId: string, agentId: string, taskId: string, text: string, ended: BroughtAnswerEnd | null) {
    const room = this.existingRoom(roomId);
    const agent = this.broughtAgentOf(room, agentId, personId);
    if (typeof text !== "string" || !(ended === null || isBroughtAnswerEnd(ended))) throw new Error("An answer is its text, and how it ended unless it finished.");
    const task = this.store.takeRoomBroughtTask(taskId, roomId, agentId);
    if (!task) throw new HostProblemError({ code: "room-brought-task-unknown" });
    this.rememberBroughtTask(task.id, roomId, agentId, task.messageId);
    this.workspaceCalls.endAll((sent) => sent.roomId === roomId && sent.taskId === taskId);
    this.stopBroughtPluginCalls((call) => call.roomId === roomId && call.taskId === taskId);
    const standIn = agentStandIn(roomId, agentId);
    this.allowedHostForTurn.delete(standIn);
    this.denyPendingHostApprovals((pending) => pending.conversationId === standIn);
    if (agent.brought?.workspace !== undefined) void this.sandboxes.turnEnded(roomSandbox(roomId)).catch((error: unknown) => console.error(`looking at the held files of the room ${roomId} failed:`, error));
    this.clearBroughtActivity(roomId, agentId);
    for (const step of this.store.finishBroughtToolSteps(roomId, agentId, ended === null ? "done" : "failed")) {
      this.hub.publishToRoom(roomId, { type: "room.brought-step-shown", step });
    }
    this.store.setRoomAgentAnsweringIn(roomId, agentId, null);
    if (ended === null) {
      const asked = this.store.findRoomMessage(task.messageId);
      const thread = asked && this.threadOf(asked, agentId);
      if (asked && thread) {
        for (const pending of this.store.roomBroughtTasksOf(personId)) {
          if (pending.roomId !== roomId || pending.agentId !== agentId) continue;
          const pendingMessage = this.store.findRoomMessage(pending.messageId);
          if (pendingMessage && pendingMessage.threadId === thread.id && pendingMessage.seq < asked.seq) {
            this.store.takeRoomBroughtTask(pending.id, roomId, agentId);
          }
        }
      }
    }
    this.publish(roomId);
    this.postBroughtAnswer(room, agentId, personId, task.messageId, text, ended);
  }

  private postBroughtAnswer(room: Room, agentId: string, personId: string, messageId: string, text: string, ended: BroughtAnswerEnd | null) {
    const asked = this.store.findRoomMessage(messageId);
    const thread = asked && this.threadOf(asked, agentId);
    if (!asked || !thread) return;
    const written = cutToRoomMessage(shownAsWritten(text));
    const author = { profileId: agentId };
    const named = ended === null && this.mayTag(room, personId) && this.personBehindMayTag(room, asked) ? this.agentsTaggedBy(room, agentId, written) : [];
    const passedOn = this.agentsMayGoOn(room.id, asked, named.length) ? named : [];
    const waits = this.waitsAsBringersTask(room, personId, passedOn);
    const answer = this.store.appendRoomMessage({
      id: crypto.randomUUID(),
      roomId: room.id,
      at: Date.now(),
      author,
      text: written,
      tags: passedOn,
      ...this.mentionsOf(room, written, author),
      threadId: thread.id,
      answers: asked.id,
      ...(ended !== null && { ended }),
      ...(passedOn.length < named.length && { tagsDropped: named }),
      ...(waits && { taskHeld: "waiting" as const }),
      broughtBy: personId,
    });
    this.post(answer, passedOn);
    if (waits) this.holdTask(room, answer, passedOn);
    else passedOn.forEach((profileId) => this.ask(room, profileId, answer, undefined));
  }

  private findActiveBroughtTask(taskId: string, roomId: string, agentId: string): { messageId: string; letThrough: boolean; sentAt: number } | null {
    const task = this.store.findRoomBroughtTask(taskId);
    if (task && task.roomId === roomId && task.agentId === agentId) return task;
    const followup = this.activeBroughtFollowups.get(taskId);
    if (followup && followup.roomId === roomId && followup.agentId === agentId) return { messageId: followup.messageId, letThrough: false, sentAt: followup.sentAt };
    return null;
  }

  /** A page an agent someone brought drew during an active task of the room goes onto the room's shared canvas. */
  broughtCanvasShow(personId: string, roomId: string, agentId: string, taskId: string, itemId: string, title: string, html: string) {
    const room = this.existingRoom(roomId);
    this.broughtAgentOf(room, agentId, personId);
    const task = this.findActiveBroughtTask(taskId, roomId, agentId);
    if (!task) return;
    if (this.store.findRoomBroughtCanvasItem(itemId) || this.store.findCanvasItem(itemId)) return;
    const cleaned = broughtCanvasShowIn({ title, html });
    if (!cleaned || !this.broughtCanvas.allows(personId)) return;
    const now = Date.now();
    const item: ShowItem = {
      id: itemId,
      conversationId: agentStandIn(roomId, agentId),
      kind: "show",
      title: cleaned.title,
      html: replaceAssetsOrigins(cleaned.html, [BROUGHT_ASSETS_ORIGIN_TOKEN], this.canvasAssetsOrigin),
      status: "shown",
      createdAt: now,
      updatedAt: now,
      madeInRoom: { answering: task.messageId, afterSeq: this.store.lastRoomSeq(roomId) },
    };
    this.store.saveRoomBroughtCanvasItem(roomId, agentId, item);
    this.hub.publishToRoom(roomId, { type: "canvas.upserted", item });
  }

  /** A question an agent someone brought asked during an active task of the room goes onto the room's canvas for everyone to vote on. */
  broughtCanvasAsk(personId: string, roomId: string, agentId: string, taskId: string, itemId: string, ask: BroughtCanvasAskPayload) {
    const room = this.existingRoom(roomId);
    this.broughtAgentOf(room, agentId, personId);
    const task = this.findActiveBroughtTask(taskId, roomId, agentId);
    if (!task) return;
    if (this.store.findRoomBroughtCanvasItem(itemId) || this.store.findCanvasItem(itemId)) return;
    const cleaned = broughtCanvasAskIn(ask);
    if (!cleaned || !this.broughtCanvas.allows(personId)) return;
    const rewritten = rewriteAskAssets(cleaned, [BROUGHT_ASSETS_ORIGIN_TOKEN], this.canvasAssetsOrigin);
    const ownPageIds = new Set(this.store.listRoomBroughtCanvasItemsOfAgent(roomId, agentId).filter((each) => each.kind === "show").map(({ id }) => id));
    const shownBefore = rewritten.shownBefore?.filter((id) => ownPageIds.has(id));
    const now = Date.now();
    const item: AskItem = {
      id: itemId,
      conversationId: agentStandIn(roomId, agentId),
      kind: "ask",
      title: rewritten.title,
      question: rewritten.question,
      ...(rewritten.html !== undefined && { html: rewritten.html }),
      ...(rewritten.options !== undefined && { options: rewritten.options }),
      allowOther: true,
      ...(rewritten.optionWidth !== undefined && { optionWidth: rewritten.optionWidth }),
      ...(rewritten.questions !== undefined && { questions: rewritten.questions }),
      ...(shownBefore && shownBefore.length > 0 && { shownBefore }),
      status: "waiting",
      createdAt: now,
      updatedAt: now,
      madeInRoom: { answering: task.messageId, afterSeq: this.store.lastRoomSeq(roomId) },
    };
    this.store.saveRoomBroughtCanvasItem(roomId, agentId, item);
    this.broughtAsksUnder.set(itemId, { roomId, agentId, letThrough: task.letThrough, sentAt: task.sentAt });
    this.hub.publishToRoom(roomId, { type: "canvas.upserted", item });
    this.broughtQuestionListener(roomId, item, true);
  }

  /** The bringer's Mirador withdrew a waiting question of an agent they brought. */
  broughtCanvasCancel(personId: string, roomId: string, agentId: string, itemId: string) {
    const room = this.existingRoom(roomId);
    this.broughtAgentOf(room, agentId, personId);
    this.withdrawBroughtAsk(roomId, agentId, itemId);
  }

  /** Marks a brought agent's waiting question withdrawn on this room's host without messaging its agent. */
  withdrawBroughtAsk(roomId: string, agentId: string, itemId: string) {
    const found = this.store.findRoomBroughtCanvasItem(itemId);
    if (!found || found.roomId !== roomId || found.agentId !== agentId || found.item.kind !== "ask" || found.item.status !== "waiting") return;
    const cancelled: AskItem = { ...found.item, status: "cancelled", updatedAt: Date.now() };
    this.broughtAsksUnder.delete(itemId);
    this.pendingBroughtAskAnswers.delete(itemId);
    this.store.saveRoomBroughtCanvasItem(roomId, agentId, cancelled);
    this.hub.publishToRoom(roomId, { type: "canvas.upserted", item: cancelled });
    this.broughtQuestionListener(roomId, cancelled, false);
  }

  /** Delivers a confirmed room answer back to the bringer's Mirador for a question asked by a brought agent. */
  deliverBroughtAskAnswer(
    roomId: string,
    agentId: string,
    itemId: string,
    chosen: AskAnswerEntry,
    answers: AskAnswerEntry[] | undefined,
    answeredBy: string,
    answerer: RoomAnswerer | undefined,
  ) {
    const room = this.existingRoom(roomId);
    const agent = room.agents.find((each) => each.profileId === agentId && each.brought);
    const found = this.store.findRoomBroughtCanvasItem(itemId);
    if (!agent?.brought || !found || found.roomId !== roomId || found.agentId !== agentId || found.item.kind !== "ask" || found.item.status !== "waiting") return;
    const questionsList = found.item.questions;
    const namedAnswers = answers?.map((entry, index) => ({ question: questionsList?.[index]?.question ?? found.item.title, ...entry }));
    const answered: AskItem = {
      ...found.item,
      status: "answered",
      answer: { ...chosen, ...(namedAnswers && { answers: namedAnswers }), deliveredAs: "tool-result", answeredBy },
      updatedAt: Date.now(),
    };
    this.store.saveRoomBroughtCanvasItem(roomId, agentId, answered);
    const askedUnder = this.broughtAsksUnder.get(itemId);
    this.broughtAsksUnder.delete(itemId);
    this.hub.publishToRoom(roomId, { type: "canvas.upserted", item: answered });
    this.broughtQuestionListener(roomId, answered, false);

    // If the original brought task already ended (e.g. next-message askMode), open a follow-up task slot so the agent's next turn posts back to this thread.
    let followUpTaskId: string | undefined;
    const answeringMessageId = answered.madeInRoom?.answering;
    if (answeringMessageId) {
      const hasOpenTask = this.store.roomBroughtTasksOfAgent(roomId, agentId).some(({ messageId }) => messageId === answeringMessageId);
      if (!hasOpenTask) {
        const asked = this.store.findRoomMessage(answeringMessageId);
        if (asked) {
          followUpTaskId = crypto.randomUUID();
          const { name, role } = this.authorOf(asked);
          this.store.insertRoomBroughtTask({
            id: followUpTaskId,
            roomId,
            agentId,
            messageId: answeringMessageId,
            prompt: "",
            byName: name,
            byRole: role,
            fromBringer: !writtenByAgent(asked.author) && asked.author.personId === agent.brought.personId,
            letThrough: askedUnder?.letThrough ?? false,
            sentAt: askedUnder?.sentAt ?? Date.now(),
          });
        }
      }
    }

    const resolvedAnswerer: RoomAnswerer =
      answerer ?? {
        author: {
          role: answeredBy === this.store.ownerId() ? "owner" : (room.people.find((person) => person.personId === answeredBy)?.role ?? "member"),
          name: this.nameOf({ personId: answeredBy }),
        },
        ownWords: (answers ?? [chosen]).map(() => false),
      };
    const answer: BroughtAskAnswer = {
      label: chosen.label,
      ...(answers && { answers }),
      answerer: resolvedAnswerer,
      ...(followUpTaskId && { followUpTaskId }),
    };
    const payload = { personId: agent.brought.personId, roomId, agentId, itemId, answer };
    if (!this.hub.sendToAgentsOf(agent.brought.personId, { type: "room.brought-ask-answered", ...payload })) {
      this.pendingBroughtAskAnswers.set(itemId, payload);
    }
  }

  /**
   * While people's tasks wait, a brought agent's answer that tags any agent but those its bringer brought waits as their
   * task, unless its bringer approves; one that tags an agent let into the room's workspace always does.
   */
  private waitsAsBringersTask(room: Room, bringerId: string, tagged: string[]) {
    if (tagged.some((profileId) => worksInWorkspace(room, profileId))) return true;
    const theirs = new Set(room.agents.filter(broughtBy(bringerId)).map(({ profileId }) => profileId));
    return room.peoplesTasksWait && !approvesIn(room, bringerId) && tagged.some((profileId) => !theirs.has(profileId));
  }

  /**
   * Whether the room's preset, or what an approver let through for the rest of the turn, lets the request through without
   * asking; never one that may reach Mirador's own data or change Claude Code's setup, unless the room asks for nothing.
   */
  allowsByItself(conversationId: string, asked: AskedPermission): boolean {
    const room = this.roomOf(conversationId);
    if (room && asksForNothing(room.permissions)) return true;
    if (!room || this.mayReachMiradorsData(room, asked) || changesClaudeSetup(asked, (path) => this.placeInWorkspace(room, path))) return false;
    const freelyReachable = (path: string) => this.freelyReachable(room, path);
    const allowedForTheTask = this.allowedForTurn.get(conversationId)?.has(taskAllowanceOf(asked)) === true && reachedByTaskAllowance(asked, freelyReachable);
    return allowedForTheTask || allowedByPreset(room.permissions, asked, freelyReachable);
  }

  waitingChanged(roomId: string) {
    const approvals = this.approvals(roomId);
    const tasks = this.tasksWaiting(roomId);
    const workspace = this.workspaceWaiting(roomId);
    this.hub.broadcast({ type: "room.approvals", roomId, approvals, tasks, workspace });
    this.waitingListener(roomId, approvals, tasks, workspace);
  }

  /** The tasks of people other than the owner, or of the agents they brought, that wait for an approver, oldest first. */
  tasksWaiting(roomId: string): RoomTaskApproval[] {
    const room = this.store.findRoom(roomId);
    if (!room) return [];
    return this.store.listRoomTasksWaiting(roomId).map((message) => ({
      roomId,
      messageId: message.id,
      profileIds: this.agentsAsked(message),
      ...this.taskGiverOf(message),
      text: roomMessageTextOrGif(message),
      sentAlong: this.sentAlongWith(room, message),
      at: message.at,
      approvers: this.approversOf(room),
    }));
  }

  allTasksWaiting(): RoomTaskApproval[] {
    return this.list().flatMap(({ id }) => this.tasksWaiting(id));
  }

  /**
   * Allowing a waiting task sends it to the agents it asks that are still in the room, each with what it has missed of
   * the room by now, as a tag does; denying it posts a declined answer in each of their threads, and no agent hears of it.
   * A task whose writer may no longer ask it of the agents is declined, whatever the answer.
   */
  answerTask(roomId: string, messageId: string, answer: TaskAnswer, personId: string) {
    const room = this.existingRoom(roomId);
    this.assertMayApprove(room, personId);
    if (answer !== "allow" && answer !== "deny") throw new Error(`There is no answer "${answer}" to a task.`);
    const waiting = this.store.findRoomMessage(messageId);
    if (waiting?.roomId !== roomId || !taskWaits(waiting)) throw new HostProblemError({ code: "room-task-not-waiting" });
    if (answer === "allow" && this.writerMayStillAsk(room, waiting)) this.allowTask(room, waiting);
    else this.declineTask(room, waiting);
    this.waitingChanged(roomId);
  }

  /** The requests the room's agents wait on, oldest first (both ACP permissions and host-side plugin gates). */
  approvals(roomId: string): RoomApproval[] {
    const room = this.store.findRoom(roomId);
    if (!room) return [];
    const messagesById = new Map(this.store.listRoomMessages(roomId).map((message) => [message.id, message]));
    const approvers = this.approversOf(room);
    const acp = room.agents.flatMap(({ profileId, conversationId }) =>
      conversationId ? this.sessions.waitingPermissions(conversationId).map((waiting) => this.approvalOf(room, profileId, conversationId, waiting, messagesById)) : [],
    );
    const host = [...this.pendingHostApprovals.values()].filter((pending) => pending.roomId === roomId).map(({ approval }) => ({ ...approval, approvers }));
    return [...acp, ...host].toSorted((a, b) => a.at - b.at);
  }

  /** How many of the requests the room's agents wait on, and of people's tasks, wait there for an approver. */
  countWaiting(roomId: string): number {
    const room = this.store.findRoom(roomId);
    if (!room) return 0;
    const requests = room.agents.flatMap(({ conversationId }) => (conversationId ? this.sessions.waitingPermissions(conversationId) : []));
    const hostRequests = [...this.pendingHostApprovals.values()].filter((pending) => pending.roomId === roomId).length;
    return requests.length + hostRequests + this.store.listRoomTasksWaiting(roomId).length + this.workspaceWaiting(roomId).length;
  }

  allApprovals(): RoomApproval[] {
    return this.list().flatMap(({ id }) => this.approvals(id));
  }

  /**
   * Gates a privileged host-side plugin action (app_run, startConversation, stopConversation, deleteStarted) called by an
   * agent in a room behind Owner/Approver approval. Skips asking only in non-sandboxed rooms whose preset is never-asks;
   * sandboxed rooms always ask because these actions run on the host outside the sandbox.
   */
  approveHostAction(conversationId: string, request: HostApprovalRequest): Promise<boolean> {
    const conversation = this.store.findConversation(conversationId);
    const room = conversation?.roomId ? this.store.findRoom(conversation.roomId) : undefined;
    if (!conversation || !room || conversation.profileId === null) return Promise.resolve(true);
    if (request.onlyInStrictRoom) {
      if (!room.sandbox.on && room.permissions !== "ask-everything") return Promise.resolve(true);
    } else if (!room.sandbox.on && asksForNothing(room.permissions)) {
      return Promise.resolve(true);
    }
    if (this.allowedHostForTurn.get(conversationId)?.has(request.allowanceKey)) return Promise.resolve(true);
    if (request.signal?.aborted) return Promise.resolve(false);
    const profileId = conversation.profileId;
    const permissionId = `host-${crypto.randomUUID()}`;
    const messagesById = new Map(this.store.listRoomMessages(room.id).map((message) => [message.id, message]));
    const asked = this.askedIn(conversationId, Number.MAX_SAFE_INTEGER);
    const approval: RoomApproval = {
      roomId: room.id,
      conversationId,
      profileId,
      request: {
        kind: "permission",
        permissionId,
        title: request.title,
        toolKind: "other",
        command: request.detail,
        description: null,
        options: [],
      },
      file: null,
      outsideWorkspace: false,
      at: Date.now(),
      threadId: (asked && this.threadOf(asked, profileId)?.id) ?? null,
      task: asked ? taskOf(asked, messagesById, this.store.ownerId()) : null,
      approvers: this.approversOf(room),
    };
    return new Promise<boolean>((resolve) => {
      let settled = false;
      const finish = (allowed: boolean) => {
        if (settled) return;
        settled = true;
        this.pendingHostApprovals.delete(permissionId);
        request.signal?.removeEventListener("abort", onAbort);
        resolve(allowed);
      };
      const onAbort = () => {
        finish(false);
        this.waitingChanged(room.id);
      };
      this.pendingHostApprovals.set(permissionId, { roomId: room.id, conversationId, profileId, allowanceKey: request.allowanceKey, approval, settle: finish });
      request.signal?.addEventListener("abort", onAbort, { once: true });
      const detail = permissionDetailText(request.title, request.detail);
      this.notifications.notify(conversationId, { kind: "permission", tool: request.title, ...(detail && { detail }) });
      this.waitingChanged(room.id);
    });
  }

  private denyPendingHostApprovals(matches: (pending: PendingHostApproval) => boolean) {
    const affectedRooms = new Set<string>();
    for (const pending of [...this.pendingHostApprovals.values()]) {
      if (!matches(pending)) continue;
      affectedRooms.add(pending.roomId);
      pending.settle(false);
    }
    affectedRooms.forEach((roomId) => {
      if (this.store.findRoom(roomId)) this.waitingChanged(roomId);
    });
  }

  /**
   * Answers a request of the room's own agent, named by its profile, as people other than the owner never learn its
   * conversation. Allowing for the task lets the same kind of request through until the turn ends, the ones already
   * waiting in it too; one that reads or changes files outside the workspace still asks.
   */
  approve(roomId: string, profileId: string, permissionId: string, answer: RoomApprovalAnswer, personId: string) {
    const room = this.existingRoom(roomId);
    this.assertMayApprove(room, personId);
    const hostPending = this.pendingHostApprovals.get(permissionId);
    if (hostPending) {
      if (hostPending.roomId !== roomId || hostPending.profileId !== profileId) throw new HostProblemError({ code: "permission-no-longer-pending" });
      if (answer === "allow-for-task") {
        this.allowedHostForTurn.set(hostPending.conversationId, new Set([...(this.allowedHostForTurn.get(hostPending.conversationId) ?? []), hostPending.allowanceKey]));
        for (const waiting of [...this.pendingHostApprovals.values()]) {
          if (waiting.conversationId === hostPending.conversationId && waiting.allowanceKey === hostPending.allowanceKey) waiting.settle(true);
        }
      } else {
        hostPending.settle(answer === "allow");
      }
      this.waitingChanged(roomId);
      return;
    }
    const conversationId = room.agents.find((agent) => agent.profileId === profileId && !agent.brought)?.conversationId;
    if (!conversationId) throw new HostProblemError({ code: "permission-no-longer-pending" });
    const waiting = this.sessions.waitingPermissions(conversationId).find(({ request }) => request.permissionId === permissionId);
    if (!waiting) throw new HostProblemError({ code: "permission-no-longer-pending" });
    if (answer === "allow-for-task") this.allowForTurn(conversationId, waiting);
    else this.sessions.answerPermission(conversationId, permissionId, answer === "allow");
  }

  /** Who may answer a room's agents' requests, on the room's thread view as on its strip. */
  assertMayApproveIn(conversationId: string, personId: string) {
    const room = this.roomOf(conversationId);
    if (room) this.assertMayApprove(room, personId);
  }

  timeline(roomId: string): RoomTimeline {
    this.existingRoom(roomId);
    return { messages: this.store.listRoomMessages(roomId), threads: this.store.listRoomThreads(roomId) };
  }

  /**
   * What the room's agents took for their turns since then, read from their conversations in the room: an agent taken
   * out of it, or a workspace the room left, takes its conversation there with it, and what it took.
   */
  async usage(roomId: string, since: number | null): Promise<RoomUsage> {
    const ownAgents = this.existingRoom(roomId).agents.filter(({ brought }) => !brought);
    const agents = await Promise.all(
      ownAgents.map(async ({ profileId, conversationId }) => {
        const profile = this.store.findProfile(profileId);
        let costSource: AgentCostSource = { kind: "agent" };
        if (profile?.freeModel) {
          costSource = { kind: "free" };
        } else if (conversationId) {
          const spend = await this.readConversationSpend(conversationId, since);
          if (spend) costSource = { kind: "plugin", spend };
        }
        return {
          profileId,
          events: conversationId ? this.store.listEventsOfTypes(conversationId, EVENTS_OF_TURNS) : [],
          costSource,
        };
      }),
    );
    return roomUsage(roomId, since, agents, this.store.listRoomMessages(roomId));
  }

  /** An agent someone brought invokes a room-enabled canvas or app plugin tool on this machine; mutating calls wait for an approver. */
  async pluginCalled(sent: { personId: string; roomId: string; agentId: string; taskId: string; callId: string; tool: string; args: Record<string, unknown> }) {
    const { personId, roomId, agentId, taskId, callId, tool, args } = sent;
    const reply = (result: BroughtPluginCallResult) => {
      this.hub.sendToAgentsOf(personId, { type: "room.plugin-answered", personId, roomId, agentId, callId, result });
    };
    const room = this.store.findRoom(roomId);
    const agent = room?.agents.find((each) => each.profileId === agentId && each.brought?.personId === personId);
    if (!room || !agent) return reply({ done: false, text: "You are no longer in the room." });
    if (room.plugins.length === 0) return reply({ done: false, text: "No plugins are enabled in this room." });
    const task = this.store.findRoomBroughtTask(taskId);
    if (!task || task.roomId !== roomId || task.agentId !== agentId) return reply({ done: false, text: "The room knows no such task of yours, or you have answered it." });
    if (!task.letThrough) return reply({ done: false, text: "This task wasn't approved to run plugins on the room's machine." });
    if (Date.now() - task.sentAt >= WORKSPACE_TASK_MS) return reply({ done: false, text: "The time for this task in the room is over." });
    if (this.broughtPluginCalls.has(callId)) return;
    if (!this.broughtPluginLimiter.allows(personId)) return reply({ done: false, text: "Your agents make too many plugin calls; wait a minute." });
    const activeForAgent = [...this.broughtPluginCalls.values()].filter((call) => call.roomId === roomId && call.agentId === agentId).length;
    if (activeForAgent >= MOST_BROUGHT_PLUGIN_CALLS_AT_ONCE) {
      return reply({ done: false, text: `Only ${MOST_BROUGHT_PLUGIN_CALLS_AT_ONCE} plugin calls of yours wait or run at a time; let one of them end first.` });
    }
    const stopping = new AbortController();
    this.broughtPluginCalls.set(callId, { personId, roomId, agentId, taskId, callId, stopping });
    try {
      const readOnlyAllowed = this.pluginBridge.isReadOnlyTool(tool, args) && !(tool === "app_state" && room.permissions === "ask-everything");
      const allowedByRoomPreset =
        agent.brought?.workspace === "allowed" && room.broughtAgentsFollowPermissions && !room.sandbox.on && asksForNothing(room.permissions);
      if (!readOnlyAllowed && !allowedByRoomPreset) {
        const described = this.pluginBridge.describeCall(roomId, agentId, tool, args);
        const allowed = await this.approveBroughtHostAction(room, agentId, task.messageId, { ...described, signal: stopping.signal });
        if (!allowed) return reply({ done: false, text: stopping.signal.aborted ? "It was stopped." : "Whoever approves in the room said no." });
      }
      if (stopping.signal.aborted) return reply({ done: false, text: "It was stopped." });
      const result = await this.pluginBridge.run(roomId, agentId, task.messageId, tool, args, stopping.signal);
      reply(result);
    } catch (error) {
      reply({ done: false, text: error instanceof Error ? error.message : String(error) });
    } finally {
      this.broughtPluginCalls.delete(callId);
    }
  }

  /** Its bringer's Mirador no longer wants an in-flight proxied plugin call. */
  pluginCallStopped({ personId, roomId, agentId, callId }: { personId: string; roomId: string; agentId: string; callId: string }) {
    const call = this.broughtPluginCalls.get(callId);
    if (call && call.personId === personId && call.roomId === roomId && call.agentId === agentId) call.stopping.abort();
  }

  private stopBroughtPluginCalls(matches: (call: BroughtPluginCallUnderWay) => boolean) {
    for (const call of [...this.broughtPluginCalls.values()]) {
      if (matches(call)) call.stopping.abort();
    }
  }

  private sendPluginToolsTo(personId: string, room: Room) {
    const catalog = this.pluginBridge.catalogFor(room.plugins);
    this.hub.sendToAgentsOf(personId, { type: "room.plugin-tools", personId, roomId: room.id, catalog });
  }

  private broadcastPluginTools(room: Room) {
    const bringers = new Set(room.agents.flatMap(({ brought }) => (brought ? [brought.personId] : [])));
    bringers.forEach((personId) => this.sendPluginToolsTo(personId, room));
  }

  private approveBroughtHostAction(room: Room, agentId: string, answeringMessageId: string, request: HostApprovalRequest): Promise<boolean> {
    const standIn = agentStandIn(room.id, agentId);
    if (this.allowedHostForTurn.get(standIn)?.has(request.allowanceKey)) return Promise.resolve(true);
    if (request.signal?.aborted) return Promise.resolve(false);
    const permissionId = `host-${crypto.randomUUID()}`;
    const messagesById = new Map(this.store.listRoomMessages(room.id).map((message) => [message.id, message]));
    const asked = messagesById.get(answeringMessageId);
    const approval: RoomApproval = {
      roomId: room.id,
      conversationId: standIn,
      profileId: agentId,
      request: {
        kind: "permission",
        permissionId,
        title: request.title,
        toolKind: "other",
        command: request.detail,
        description: null,
        options: [],
      },
      file: null,
      outsideWorkspace: false,
      at: Date.now(),
      threadId: (asked && this.threadOf(asked, agentId)?.id) ?? null,
      task: asked ? taskOf(asked, messagesById, this.store.ownerId()) : null,
      approvers: this.approversOf(room),
    };
    return new Promise<boolean>((resolve) => {
      let settled = false;
      const finish = (allowed: boolean) => {
        if (settled) return;
        settled = true;
        this.pendingHostApprovals.delete(permissionId);
        request.signal?.removeEventListener("abort", onAbort);
        resolve(allowed);
      };
      const onAbort = () => {
        finish(false);
        this.waitingChanged(room.id);
      };
      this.pendingHostApprovals.set(permissionId, { roomId: room.id, conversationId: standIn, profileId: agentId, allowanceKey: request.allowanceKey, approval, settle: finish });
      request.signal?.addEventListener("abort", onAbort, { once: true });
      const detail = permissionDetailText(request.title, request.detail);
      this.notifications.roomTaskHeld(room, { kind: "permission", tool: request.title, ...(detail && { detail }) });
      this.waitingChanged(room.id);
    });
  }

  /** The pages and questions the room's agents (own, past, and brought) made there, oldest first. */
  canvas(roomId: string): CanvasItem[] {
    const room = this.existingRoom(roomId);
    const conversationIds = distinct([
      ...room.agents.flatMap(({ conversationId }) => (conversationId ? [conversationId] : [])),
      ...this.store.listRoomConversations(roomId).map(({ id }) => id),
    ]);
    return [
      ...conversationIds.flatMap((conversationId) => this.store.listCanvasItems(conversationId)),
      ...this.store.listRoomBroughtCanvasItems(roomId),
    ]
      .filter(shownOnRoomCanvas)
      .toSorted((a, b) => a.createdAt - b.createdAt);
  }

  /**
   * A person's message, in the room or as a follow-up in a thread. Each agent it tags gets a thread of its own for it,
   * and with the thread's agent of a follow-up, is sent what it has missed of the room; unless a person other than the
   * owner or an approver wrote it in a room whose people's tasks wait, or to an agent let into the room's workspace,
   * when it waits for an approver instead.
   */
  write(roomId: string, personId: string, text: string, tags: string[], threadId: string | null, gif?: RoomGif, replyToMessageId?: string, imageIds?: string[]): RoomMessage {
    const room = this.existingRoom(roomId);
    const role = this.memberRole(room, personId);
    if (threadId !== null && replyToMessageId !== undefined) throw new HostProblemError({ code: "room-message-misaddressed" });
    const tagged = distinct(tags);
    const existingThread = threadId === null ? null : this.followedUp(room, threadId);
    let createdHumanThread: RoomThread | null = null;
    let targetThread: RoomThread | null = existingThread;
    if (replyToMessageId !== undefined) {
      const root = this.store.findRoomMessage(replyToMessageId);
      if (!root || root.roomId !== room.id || root.threadId !== null || root.workspaceEvent !== undefined || root.agentEvent !== undefined) {
        throw new HostProblemError({ code: "room-message-misaddressed" });
      }
      const existingHuman = this.store.listRoomThreads(room.id).find((each) => each.messageId === root.id && isHumanThread(each));
      if (existingHuman) {
        targetThread = existingHuman;
      } else {
        createdHumanThread = { id: crypto.randomUUID(), roomId, messageId: root.id, profileId: null };
        targetThread = createdHumanThread;
      }
    }
    const writingInHumanThread = targetThread !== null && isHumanThread(targetThread);
    if (role !== null && !mayWriteAs(role, tagged, targetThread?.id ?? null, writingInHumanThread)) throw new HostProblemError({ code: "room-guests-only-write" });
    const written = role === null ? text : shownAsWritten(text);
    if (roomMessageLength(written) > ROOM_MESSAGE_MOST_CHARACTERS) throw new HostProblemError({ code: "room-message-too-long", most: ROOM_MESSAGE_MOST_CHARACTERS });
    let attachedGif: RoomGif | undefined;
    if (gif !== undefined) {
      if (!isRoomGif(gif) || !this.roomGifs.existsSync(roomId, gif.id)) throw new HostProblemError({ code: "room-gif-missing" });
      const title = cleanGifTitle(role === null ? gif.title : shownAsWritten(gif.title));
      attachedGif = { id: gif.id, title, ...(gif.width !== undefined && gif.height !== undefined && { width: gif.width, height: gif.height }) };
    }
    const attachedImages = imageIds ? distinct(imageIds) : [];
    if (attachedImages.length > MOST_ROOM_MESSAGE_IMAGES || attachedImages.some((id) => !isImageId(id) || !this.roomImages.existsSync(roomId, id))) {
      throw new HostProblemError({ code: "image-missing" });
    }
    if (!written.trim() && attachedGif === undefined && attachedImages.length === 0) throw new HostProblemError({ code: "room-message-empty" });
    if (tagged.some((profileId) => !this.answers(room, profileId))) throw new HostProblemError({ code: "room-message-misaddressed" });
    if (role !== null && !this.writing.allows(personId)) throw new HostProblemError({ code: "room-writing-too-fast" });
    const asked = tagged;
    const approves = role === null || approvesAs(role);
    const waits = !approves && asked.length > 0 && (room.peoplesTasksWait || asked.some((profileId) => worksInWorkspace(room, profileId)));
    const message = this.store.appendRoomMessage({
      id: crypto.randomUUID(),
      roomId,
      at: Date.now(),
      author: { personId },
      ...(role !== null && { authorRole: role }),
      text: written.trim(),
      tags: tagged,
      ...this.mentionsOf(room, written, { personId }),
      threadId: targetThread?.id ?? null,
      ...(waits && { taskHeld: "waiting" as const }),
      ...(attachedGif && { gif: attachedGif }),
      ...(attachedImages.length > 0 && { imageIds: attachedImages }),
    });
    this.post(message, tagged, [], createdHumanThread ? [createdHumanThread] : []);
    if (waits) this.holdTask(room, message, asked);
    else asked.forEach((profileId) => this.ask(room, profileId, message, personId, approves));
    return message;
  }

  /** Deletes uploaded images of a room that no room message carries, e.g. removed from the composer before sending. */
  discardImages(roomId: string, personId: string, imageIds: string[]) {
    const room = this.existingRoom(roomId);
    this.memberRole(room, personId);
    const used = this.store.usedRoomImageIds(roomId);
    for (const imageId of distinct(imageIds).slice(0, MOST_ROOM_MESSAGE_IMAGES)) {
      if (isImageId(imageId) && !used.has(imageId)) this.roomImages.delete(roomId, imageId);
    }
  }

  /**
   * An own agent whose turn was running when the previous host stopped or died, and was not resumed, posts an
   * unfinished answer in the room so it does not stay silent (or appear stuck working) forever.
   */
  settleLost(conversationId: string, cutShortByCrash: boolean) {
    const wasAnswering = this.orphanedAnswering.delete(conversationId);
    if (!wasAnswering && !cutShortByCrash) return;
    const conversation = this.store.findConversation(conversationId);
    if (!conversation?.roomId || conversation.profileId === null) return;
    const lastTurnSeq = this.store.listEventsOfTypes(conversationId, ["user-message"]).at(-1)?.seq;
    if (lastTurnSeq === undefined) return;
    const asked = this.askedIn(conversationId, lastTurnSeq);
    if (!asked) return;
    const alreadyFinished = this.store
      .listRoomMessages(conversation.roomId)
      .some(({ answers, author, ended }) => answers === asked.id && "profileId" in author && author.profileId === conversation.profileId && ended === undefined);
    if (alreadyFinished) return;
    this.turnEnded(conversationId, lastTurnSeq, { cutShortByRestart: true });
  }

  /**
   * Posts the final answer of the agent's turn to the room, in the thread of the message the turn answers. It takes the
   * place of an answer of the same agent to that message whose turn did not finish, as a turn that went on from there
   * finished it. A finished answer tags the agents the turn named, unless agents already took too many turns on each
   * other's tags since a person wrote: then it names them as dropped.
   */
  turnEnded(conversationId: string, turnSeq: number, { cutShortByRestart = false }: { cutShortByRestart?: boolean } = {}) {
    this.allowedForTurn.delete(conversationId);
    this.allowedHostForTurn.delete(conversationId);
    this.denyPendingHostApprovals((pending) => pending.conversationId === conversationId);
    const conversation = this.store.findConversation(conversationId);
    if (!conversation?.roomId || conversation.profileId === null) return;
    this.showAnswering(conversation.roomId, conversationId, null);
    const namedInTurn = this.store.takeRoomAnswerTags(conversationId);
    const room = this.store.findRoom(conversation.roomId);
    const asked = this.askedIn(conversationId, turnSeq);
    const thread = asked && this.threadOf(asked, conversation.profileId);
    if (!room || !asked || !thread) return;
    if (!room.agents.some((agent) => agent.conversationId === conversationId)) return;
    const turn = this.store.listEventsFrom(conversationId, turnSeq);
    const reply = replyOf(turn);
    const ended = cutShortByRestart && reply.ended !== "finished" ? "stopped" : reply.ended;
    const finished = ended === "finished";
    const named = finished ? this.tagsFor(namedInTurn, room, asked).filter((profileId) => this.answers(room, profileId)) : [];
    const passedOn = this.agentsMayGoOn(room.id, asked, named.length) ? named : [];
    const answer = {
      roomId: room.id,
      at: Date.now(),
      author: { profileId: conversation.profileId },
      text: reply.text ?? "",
      tags: passedOn,
      ...this.mentionsOf(room, reply.text ?? "", { profileId: conversation.profileId }),
      threadId: thread.id,
      answers: asked.id,
      ...(ended !== "finished" && { ended }),
      ...(passedOn.length < named.length && { tagsDropped: named }),
    };
    const unfinished = this.unfinishedAnswer(asked, conversation.profileId);
    const posted = unfinished ? this.store.rewriteRoomMessage({ ...answer, id: unfinished.id }) : this.store.appendRoomMessage({ ...answer, id: crypto.randomUUID() });
    this.post(posted, passedOn, unfinished?.mentions ?? []);
    passedOn.forEach((profileId) => this.ask(room, profileId, posted, undefined));
    if (finished && this.writtenByTheOwner(asked)) this.notifications.notify(conversationId, finishedReasonOf(turn));
  }

  /**
   * An agent whose new session lost all it was told in the room is introduced again, with the room's messages through the
   * one its turn answers: in place of that message's catch-up, or ahead of any other prompt, as the answer to its question.
   */
  reintroduced(conversationId: string, turnSeq: number, text: string): string {
    const conversation = this.store.findConversation(conversationId);
    const room = conversation?.roomId ? this.store.findRoom(conversation.roomId) : undefined;
    const asked = this.askedIn(conversationId, turnSeq);
    if (!room || !asked || !conversation?.profileId) return text;
    const introduction = this.catchUp(room, conversation.profileId, this.roomThrough(room, asked, conversation.profileId), asked, true);
    return this.catchUpBegan(conversationId, turnSeq, asked) ? introduction : `${introduction}\n\n${text}`;
  }

  /** The turn began with the message's catch-up: the conversation's first prompt that carried the message. */
  private catchUpBegan(conversationId: string, turnSeq: number, asked: RoomMessage) {
    return this.store.listEventsOfTypes(conversationId, ["user-message"]).find(({ event }) => event.type === "user-message" && event.roomMessageId === asked.id)?.seq === turnSeq;
  }

  /** Updates whether a room-owned agent has background jobs (`when_done`) or running Claude Code background tasks (`asyncTasks`). */
  backgroundChanged(conversationId: string, background: { count: number; since: number } | null) {
    const conversation = this.store.findConversation(conversationId);
    if (!conversation?.roomId || conversation.profileId === null) return;
    if (!this.store.findRoom(conversation.roomId)) return;
    const key = agentKey(conversation.roomId, conversation.profileId);
    if (!background || background.count <= 0) {
      if (this.agentBackground.delete(key)) this.publish(conversation.roomId);
      return;
    }
    const next: RoomAgentBackground = {
      messageId: this.askedIn(conversationId, Number.MAX_SAFE_INTEGER)?.id ?? null,
      count: Math.min(background.count, MOST_ROOM_BACKGROUND_JOBS),
      since: background.since,
    };
    const previous = this.agentBackground.get(key);
    if (sameBackground(previous, next)) return;
    this.agentBackground.set(key, next);
    this.publish(conversation.roomId);
  }

  /** The room shows the agent at work on the message its turn answers, a turn that goes on from an answer it gave too. */
  turnStarted(conversationId: string, turnSeq: number) {
    const roomId = this.store.findConversation(conversationId)?.roomId;
    const asked = roomId && this.askedIn(conversationId, turnSeq);
    if (asked) this.showAnswering(roomId, conversationId, asked.id);
  }

  private showAnswering(roomId: string, conversationId: string, answering: string | null) {
    if (!this.store.findRoom(roomId)) return;
    this.store.setRoomAgentAnswering(conversationId, answering);
    this.publish(roomId);
  }

  /**
   * The room_tag tool: the agents of the room, by name, that the caller's final answer of the turn under way tags; they
   * replace those it named before in that turn. Null for a conversation that is no agent's in a room.
   */
  nameTagsForAnswer(conversationId: string, names: string[]): TagsNamed | null {
    const conversation = this.store.findConversation(conversationId);
    const room = conversation?.roomId ? this.store.findRoom(conversation.roomId) : undefined;
    const answering = this.askedIn(conversationId, Number.MAX_SAFE_INTEGER);
    if (!conversation || !room || !answering) return null;
    const others = this.agentsNamed(room).filter(({ agentId }) => agentId !== conversation.profileId && this.answers(room, agentId));
    const ownName = conversation.profileId === null ? undefined : this.store.findProfile(conversation.profileId)?.name;
    const itself = ownName !== undefined && names.some((named) => sameName(named, ownName));
    const tagged = others.filter(({ name }) => names.some((named) => sameName(named, name)));
    const unknown = names.filter((named) => !(ownName !== undefined && sameName(named, ownName)) && !others.some(({ name }) => sameName(named, name)));
    this.store.setRoomAnswerTags(conversationId, answering.id, tagged.map(({ agentId }) => agentId));
    return { tagged: tagged.map(({ name }) => name), itself, unknown, others: others.map(({ name }) => name) };
  }

  /** Shares or unshares a thread message into the main room timeline; guests cannot change what shows in main. */
  shareMessage(roomId: string, personId: string, messageId: string, shared: boolean) {
    const room = this.existingRoom(roomId);
    const role = this.memberRole(room, personId);
    if (role !== null && !asksAgentsAs(role)) throw new HostProblemError({ code: "room-guests-only-write" });
    const message = this.store.findRoomMessage(messageId);
    if (!message || message.roomId !== roomId || message.threadId === null || standsForNoTurn(message)) return;
    if (Boolean(message.sharedInRoom) === shared) return;
    const updated = this.store.setRoomMessageShared(messageId, shared);
    if (updated) this.hub.publishToRoom(roomId, { type: "room.message", message: updated, threads: [] });
  }

  /** Edits the text of one of the caller's own room messages in place, syncing the update to everyone in the room. */
  editMessage(roomId: string, personId: string, messageId: string, text: string): RoomMessage | undefined {
    const room = this.existingRoom(roomId);
    const role = this.memberRole(room, personId);
    const message = this.store.findRoomMessage(messageId);
    if (!message || message.roomId !== roomId) return undefined;
    if (!editableBy(message, personId)) throw new HostProblemError({ code: "room-message-not-yours" });
    const written = role === null ? text : shownAsWritten(text);
    if (roomMessageLength(written) > ROOM_MESSAGE_MOST_CHARACTERS) throw new HostProblemError({ code: "room-message-too-long", most: ROOM_MESSAGE_MOST_CHARACTERS });
    const trimmed = written.trim();
    if (!trimmed && message.gif === undefined && (!message.imageIds || message.imageIds.length === 0)) throw new HostProblemError({ code: "room-message-empty" });
    if (trimmed === message.text) return message;
    if (role !== null && !this.writing.allows(personId)) throw new HostProblemError({ code: "room-writing-too-fast" });
    const { mentions } = this.mentionsOf(room, written, { personId });
    const updated = this.store.editRoomMessage(messageId, trimmed, mentions, Date.now());
    if (!updated) return undefined;
    this.hub.publishToRoom(roomId, { type: "room.message", message: updated, threads: [] });
    if (updated.taskHeld === "waiting") this.waitingChanged(roomId);
    return updated;
  }

  /** Toggles a person's emoji reaction on a message in the room. */
  react(roomId: string, personId: string, messageId: string, rawEmoji: string) {
    const room = this.existingRoom(roomId);
    this.memberRole(room, personId);
    const message = this.store.findRoomMessage(messageId);
    if (!message || message.roomId !== roomId) return;
    const customNames = new Set((room.customEmojis ?? []).map(({ name }) => name));
    const emoji = normalizeReactionEmoji(rawEmoji, customNames);
    if (!emoji) throw new HostProblemError({ code: "room-reaction-invalid" });
    const existing = message.reactions ?? [];
    const alreadyHasEmoji = existing.some((r) => r.emoji === emoji);
    if (!alreadyHasEmoji) {
      const distinctEmojis = new Set(existing.map((r) => r.emoji));
      if (distinctEmojis.size >= MAX_REACTIONS_PER_MESSAGE_EMOJIS) {
        throw new HostProblemError({ code: "room-reaction-limit" });
      }
    }
    const { reactions } = this.store.toggleRoomReaction(roomId, messageId, emoji, { personId });
    this.hub.publishToRoom(roomId, { type: "room.reaction.changed", roomId, messageId, reactions });
  }

  /** The room_react tool: lets an agent add or remove an emoji reaction on a message it was sent in the room. */
  reactAsAgent(conversationId: string, seq: number, rawEmoji: string, remove: boolean): { ok: boolean; text: string } | null {
    const conversation = this.store.findConversation(conversationId);
    const room = conversation?.roomId ? this.store.findRoom(conversation.roomId) : undefined;
    if (!conversation || !room || conversation.profileId === null) return null;
    const through = this.agentReadableThrough(room.id, conversation.profileId, conversationId);
    const message = this.store.findRoomMessageBySeq(room.id, seq);
    if (!message || message.seq > through || !readByAgentsOf(room, this.store.ownerId())(message)) {
      return { ok: false, text: `No message #${seq} you were sent exists in the room.` };
    }
    const customNames = new Set((room.customEmojis ?? []).map(({ name }) => name));
    const emoji = normalizeReactionEmoji(rawEmoji, customNames);
    if (!emoji) {
      return { ok: false, text: `"${rawEmoji}" is not a valid Unicode emoji or custom emoji of this room.` };
    }
    if (!remove) {
      const existing = message.reactions ?? [];
      if (!existing.some((r) => r.emoji === emoji)) {
        const distinctEmojis = new Set(existing.map((r) => r.emoji));
        if (distinctEmojis.size >= MAX_REACTIONS_PER_MESSAGE_EMOJIS) {
          return { ok: false, text: `Message #${seq} already has the maximum number of distinct emoji reactions.` };
        }
      }
    }
    const { changed, reactions } = this.store.setRoomReaction(room.id, message.id, emoji, { profileId: conversation.profileId }, !remove);
    if (changed) this.hub.publishToRoom(room.id, { type: "room.reaction.changed", roomId: room.id, messageId: message.id, reactions });
    if (remove) {
      return { ok: true, text: changed ? `Removed ${emoji} from #${seq}.` : `You had no ${emoji} reaction on #${seq}.` };
    }
    return { ok: true, text: changed ? `Reacted to #${seq} with ${emoji}.` : `You already reacted to #${seq} with ${emoji}.` };
  }

  /** Broadcasts the room's updated custom emojis list to everyone in the room. */
  publishCustomEmojis(roomId: string) {
    this.hub.broadcast({ type: "room.emojis.updated", roomId, customEmojis: this.store.listRoomCustomEmojis(roomId) });
  }

  /** The room_history tool: older messages of the room up through the agent's latest turn, framed as its catch-ups. Null for a conversation that is no agent's in a room. */
  readBack(conversationId: string, query: RoomHistoryQuery): string | null {
    const conversation = this.store.findConversation(conversationId);
    const room = conversation?.roomId ? this.store.findRoom(conversation.roomId) : undefined;
    if (!conversation || !room || conversation.profileId === null) return null;
    const through = this.agentReadableThrough(room.id, conversation.profileId, conversationId);
    const sent = this.store.listRoomMessagesBetween(room.id, 0, through);
    const threadContextOf = threadContextOfTimeline({ messages: sent, threads: this.store.listRoomThreads(room.id) });
    return roomHistory(sent.filter(readByAgentsOf(room, this.store.ownerId())), query, this.authorOf, (author) => this.nameOf(author), threadContextOf);
  }

  /** The room_canvas tool: lists or reads items on the room's shared canvas up through the agent's latest turn. Null for a conversation that is no agent's in a room. */
  readCanvas(conversationId: string, query: RoomCanvasQuery): { ok: boolean; text: string } | null {
    const conversation = this.store.findConversation(conversationId);
    const room = conversation?.roomId ? this.store.findRoom(conversation.roomId) : undefined;
    if (!conversation || !room || conversation.profileId === null) return null;
    const through = this.agentReadableThrough(room.id, conversation.profileId, conversationId);
    const readableMessage = readByAgentsOf(room, this.store.ownerId());
    const sent = this.store.listRoomMessagesBetween(room.id, 0, through).filter(readableMessage);
    const messagesById = new Map(sent.map((message) => [message.id, message]));
    const items = this.canvas(room.id).filter((item) => {
      if (item.conversationId === conversationId) return true;
      if (!item.madeInRoom) return true;
      if (item.madeInRoom.afterSeq > through) return false;
      const asked = this.store.findRoomMessage(item.madeInRoom.answering);
      return !asked || readableMessage(asked);
    });
    const roomConversations = this.store.listRoomConversations(room.id);
    const conversationsByProfile = new Map<string, string[]>();
    for (const each of roomConversations) {
      if (each.profileId === null) continue;
      conversationsByProfile.set(each.profileId, [...(conversationsByProfile.get(each.profileId) ?? []), each.id]);
    }
    const conversationOf = (profileId: string) => {
      const agent = room.agents.find((each) => each.profileId === profileId);
      const active = agent?.brought ? [agentStandIn(room.id, profileId)] : agent?.conversationId ? [agent.conversationId] : [];
      return distinct([...active, ...(conversationsByProfile.get(profileId) ?? [])]);
    };
    const answerSeqByItemId = new Map<string, number>();
    for (const [answerId, answerItems] of canvasItemsOfAnswers(sent, items, conversationOf)) {
      const seq = messagesById.get(answerId)?.seq;
      if (seq === undefined) continue;
      for (const item of answerItems) answerSeqByItemId.set(item.id, seq);
    }
    const entries = items.map((item) => ({
      item,
      author: this.canvasItemAuthor(room, item),
      messageSeq: answerSeqByItemId.get(item.id) ?? (item.madeInRoom ? messagesById.get(item.madeInRoom.answering)?.seq : undefined),
    }));
    return formatRoomCanvas(entries, query, (personId) => this.nameOf({ personId }));
  }

  private canvasItemAuthor(room: Room, item: CanvasItem): FramedAuthor {
    const standInPrefix = `${room.id}/`;
    if (item.conversationId.startsWith(standInPrefix)) {
      const profileId = item.conversationId.slice(standInPrefix.length);
      return { role: BROUGHT_AGENT_ROLE, name: this.nameOf({ profileId }, room.id) };
    }
    const conversation = this.store.findConversation(item.conversationId);
    if (conversation?.profileId !== null && conversation?.profileId !== undefined) {
      return { role: "agent", name: this.nameOf({ profileId: conversation.profileId }, room.id) };
    }
    return { role: "agent", name: AGENT_GONE };
  }

  private approvalOf(room: Room, profileId: string, conversationId: string, { request, asked: { toolKind, paths }, at }: WaitingPermission, messagesById: Map<string, RoomMessage>): RoomApproval {
    const asked = this.askedIn(conversationId, Number.MAX_SAFE_INTEGER);
    return {
      roomId: room.id,
      conversationId,
      profileId,
      request,
      file: toolKind === "execute" ? null : (paths[0] ?? null),
      outsideWorkspace: worksOnFiles(toolKind) && paths.some((path) => !this.freelyReachable(room, path)),
      at,
      threadId: (asked && this.threadOf(asked, profileId)?.id) ?? null,
      task: asked ? taskOf(asked, messagesById, this.store.ownerId()) : null,
      approvers: this.approversOf(room),
    };
  }

  /** The owner, and the room's approvers, answer what its agents ask. */
  private approversOf(room: Room) {
    return [this.store.ownerId(), ...room.people.filter(({ role }) => approvesAs(role)).map(({ personId }) => personId)];
  }

  private assertMayApprove(room: Room, personId: string) {
    if (!this.approversOf(room).includes(personId)) throw new HostProblemError({ code: "room-approval-not-yours" });
  }

  /** The writer's role in the room, or null for the owner; refuses anyone not in the room. */
  private memberRole(room: Room, personId: string): RoomRole | null {
    if (personId === this.store.ownerId()) return null;
    const role = room.people.find((person) => person.personId === personId)?.role;
    if (!role) throw new HostProblemError({ code: "room-gone" });
    return role;
  }

  /** The owner waits for the answer: they tagged the agent, or followed up in its thread, and this machine tells them. */
  private writtenByTheOwner(asked: RoomMessage) {
    return !writtenByAgent(asked.author) && asked.author.personId === this.store.ownerId();
  }

  private allowForTurn(conversationId: string, answered: WaitingPermission) {
    this.allowedForTurn.set(conversationId, new Set([...(this.allowedForTurn.get(conversationId) ?? []), taskAllowanceOf(answered.asked)]));
    this.sessions
      .waitingPermissions(conversationId)
      .filter((waiting) => waiting.request.permissionId === answered.request.permissionId || this.allowsByItself(conversationId, waiting.asked))
      .forEach(({ request }) => this.sessions.answerPermission(conversationId, request.permissionId, true));
  }

  private roomOf(conversationId: string) {
    const roomId = this.store.findConversation(conversationId)?.roomId;
    return roomId ? this.store.findRoom(roomId) : undefined;
  }

  /** Inside the room's workspace, once links are followed; a path that may stand for another place than it reads as is not. */
  private freelyReachable(room: Room, path: string) {
    const workspace = this.store.findWorkspace(room.workspaceId);
    const root = workspace ? realPathOrNull(workspace.path) : null;
    const place = workspace ? this.realPlaceNamed(path, workspace.path) : null;
    return root !== null && place !== null && isWithin(root, place);
  }

  private placeInWorkspace(room: Room, path: string) {
    return this.realPlaceNamed(path, this.store.findWorkspace(room.workspaceId)?.path ?? process.cwd());
  }

  private realPlaceNamed(path: string, base: string) {
    const named = absolutePathNamed(path, base, this.home);
    return named === null ? null : realPlaceOf(named);
  }

  /** A file tool that names no file may reach any; otherwise, whether a path it names leads into Mirador's data. */
  private mayReachMiradorsData(room: Room, { toolKind, paths }: AskedPermission) {
    if (paths.length === 0) return worksOnFiles(toolKind);
    return paths.some((path) => this.leadsIntoMiradorsData(room, path));
  }

  /** Whether the path, once links are followed, lies in Mirador's data directory or holds it; a path that leads nowhere readable, or may stand for another place than it reads as, might. */
  private leadsIntoMiradorsData(room: Room, path: string) {
    const workspace = this.store.findWorkspace(room.workspaceId);
    const place = this.realPlaceNamed(path, workspace?.path ?? process.cwd());
    const data
 = realPathOrNull(this.dataDir) ?? resolve(this.dataDir);
    return place === null || overlap(data, place);
  }

  /** The agents a message asks: those it explicitly tags. */
  private agentsAsked(message: RoomMessage) {
    return message.tags;
  }

  /** Whose task a waiting message is: its writer's, or, for a brought agent's answer, its bringer's, a member. */
  private taskGiverOf(task: RoomMessage): Pick<RoomTaskApproval, "personId" | "role" | "byAgent"> {
    if (writtenByAgent(task.author)) return { personId: task.broughtBy!, role: "member", byAgent: task.author.profileId };
    return { personId: task.author.personId, role: authorRoleOf(task, this.store.ownerId()) };
  }

  private allowTask(room: Room, waiting: RoomMessage) {
    const task = this.store.answerRoomTask(waiting.id, null)!;
    this.hub.publishToRoom(room.id, { type: "room.message", message: task, threads: [] });
    const writerId = writtenByAgent(task.author) ? undefined : task.author.personId;
    this.agentsAsked(task)
      .filter((profileId) => this.answers(room, profileId))
      .forEach((profileId) => this.ask(room, profileId, task, writerId, true));
  }

  private declineTask(room: Room, waiting: RoomMessage) {
    const task = this.store.answerRoomTask(waiting.id, "declined")!;
    this.hub.publishToRoom(room.id, { type: "room.message", message: task, threads: [] });
    this.agentsAsked(task)
      .filter((profileId) => this.answers(room, profileId))
      .forEach((profileId) => this.decline(task, profileId));
  }

  /**
   * Whether the person's name reads as the owner's, another person's in the room or who wrote there, or one of its
   * agents', whom the room shows and frames by name.
   */
  private nameTakenIn(room: Room, personId: string) {
    const people = this.store.listPeople();
    const others = new Set([this.store.ownerId(), ...room.people.map((person) => person.personId), ...this.store.writersIn(room.id)].filter((id) => id !== personId));
    const named = people.find(({ id }) => id === personId)?.name ?? "";
    const agents = this.agentsNamed(room).map(({ name }) => name);
    return nameTaken(named, [...people.filter(({ id }) => others.has(id)).map(({ name }) => name), ...agents]);
  }

  /** The writer, or the bringer of the agent that wrote it, is still in the room, in a role that lets them ask what the task asks. */
  private writerMayStillAsk(room: Room, task: RoomMessage) {
    if (task.broughtBy !== undefined) {
      const { author } = task;
      if (writtenByAgent(author) && room.agents.every(({ profileId }) => profileId !== author.profileId)) return false;
      return this.mayTag(room, task.broughtBy);
    }
    if (writtenByAgent(task.author)) return false;
    const { personId } = task.author;
    const role = room.people.find((person) => person.personId === personId)?.role;
    return role !== undefined && mayWriteAs(role, task.tags, task.threadId);
  }

  /** The tasks still waiting whose writers left the room, or may no longer ask them, are declined at once. */
  private declineTasksNoLongerAsked(roomId: string) {
    const room = this.existingRoom(roomId);
    const noLongerAsked = this.store.listRoomTasksWaiting(roomId).filter((task) => !this.writerMayStillAsk(room, task));
    noLongerAsked.forEach((task) => this.declineTask(room, task));
    if (noLongerAsked.length > 0) this.waitingChanged(roomId);
  }

  /** The task waits, and approvers hear of it as of a request: through the conversation of the first of the room's own agents it asks, or from the room. */
  private holdTask(room: Room, task: RoomMessage, asked: string[]) {
    const agent = room.agents.find(({ profileId, brought }) => !brought && asked.includes(profileId));
    const { role, name } = this.authorOf(task);
    const text = roomTaskNotificationText(task.text);
    const waiting = { kind: "permission" as const, ask: { kind: "task" as const, by: name, role, ...(text && { text }) } };
    if (agent) this.notifications.notify(agent.conversationId ?? this.startSession(room, agent.profileId), waiting);
    else this.notifications.roomTaskHeld(room, waiting);
    this.waitingChanged(room.id);
  }

  /** The declined task's answer, which no agent wrote: it tells the room the agent was never asked. */
  private decline(task: RoomMessage, profileId: string) {
    this.postEnding(task, profileId, "declined");
  }

  /** An answer without words, which says in the task's thread how the task ended without reaching the agent. */
  private postEnding(task: RoomMessage, profileId: string, ended: RoomAnswerEnd) {
    const thread = this.threadOf(task, profileId);
    if (!thread) return;
    const ending = this.store.appendRoomMessage({
      id: crypto.randomUUID(),
      roomId: task.roomId,
      at: Date.now(),
      author: { profileId },
      text: "",
      tags: [],
      threadId: thread.id,
      answers: task.id,
      ended,
    });
    this.post(ending, []);
  }

  /** The agent of the room the person brought; anyone else's, or one gone, is not theirs to act for. */
  private broughtAgentOf(room: Room, agentId: string, personId: string) {
    const agent = room.agents.find((each) => each.profileId === agentId && each.brought);
    if (!agent?.brought) throw new HostProblemError({ code: "brought-agent-gone" });
    if (agent.brought.personId !== personId) throw new HostProblemError({ code: "room-agent-not-yours" });
    return agent;
  }

  /** The agents the person brought into the room go, as when taken out. */
  private takeOutAgentsOf(roomId: string, personId: string) {
    const room = this.existingRoom(roomId);
    const theirs = room.agents.filter(broughtBy(personId));
    theirs.forEach((agent) => this.takeOut(this.existingRoom(roomId), agent));
    if (theirs.length > 0) this.publish(roomId);
  }

  /** The agents the person brought into any room go, as when taken out. */
  takeOutAgentsOfEverywhere(personId: string) {
    this.store.roomsOf(personId).forEach(({ id }) => this.takeOutAgentsOf(id, personId));
  }

  private takeOut(room: Room, agent: RoomAgent, actorId = this.store.ownerId()) {
    const agentName = this.nameOf({ profileId: agent.profileId });
    const harness = agent.brought?.harness;
    this.agentBackground.delete(agentKey(room.id, agent.profileId));
    for (const [turnId, active] of this.activeBroughtFollowups) {
      if (active.roomId === room.id && active.agentId === agent.profileId) this.activeBroughtFollowups.delete(turnId);
    }
    for (const [taskId, recent] of this.recentBroughtTasks) {
      if (recent.roomId === room.id && recent.agentId === agent.profileId) this.recentBroughtTasks.delete(taskId);
    }
    this.stopBroughtPluginCalls((call) => call.roomId === room.id && call.agentId === agent.profileId);
    const standIn = agentStandIn(room.id, agent.profileId);
    this.allowedHostForTurn.delete(standIn);
    this.denyPendingHostApprovals((pending) => pending.conversationId === standIn);
    this.pluginBridge.forgetAgent?.(room.id, agent.profileId);
    const heldForOrBy = this.store
      .listRoomTasksWaiting(room.id)
      .filter(
        (task) =>
          (writtenByAgent(task.author) && task.author.profileId === agent.profileId) ||
          (this.agentsAsked(task).includes(agent.profileId) && this.agentsAsked(task).every((id) => id === agent.profileId || !this.answers(room, id))),
      );
    heldForOrBy.forEach((task) => this.declineTask(room, task));
    this.endsInWorkspace(room.id, agent.profileId);
    this.clearBroughtActivity(room.id, agent.profileId);
    for (const step of this.store.finishBroughtToolSteps(room.id, agent.profileId, "failed")) {
      this.hub.publishToRoom(room.id, { type: "room.brought-step-shown", step });
    }
    for (const item of this.store.listRoomBroughtCanvasItemsOfAgent(room.id, agent.profileId)) {
      this.pendingBroughtAskAnswers.delete(item.id);
      if (item.kind === "ask" && item.status === "waiting") {
        const cancelled: AskItem = { ...item, status: "cancelled", updatedAt: Date.now() };
        this.store.saveRoomBroughtCanvasItem(room.id, agent.profileId, cancelled);
        this.hub.publishToRoom(room.id, { type: "canvas.upserted", item: cancelled });
        this.broughtQuestionListener(room.id, cancelled, false);
      }
    }
    this.store.removeBroughtAgent(room.id, agent.profileId);
    this.sandboxes.broughtAgentLeft(roomSandbox(room.id), agent.profileId);
    this.postAgentEvent(room.id, actorId, {
      agentId: agent.profileId,
      agentName,
      ...(harness && { harness }),
      event: "removed",
    });
    if (agent.brought?.workspace !== undefined || heldForOrBy.length > 0) this.waitingChanged(room.id);
  }

  /**
   * The person's name as it would be on a brought agent: their own name and the agent's, which may not be blank, has to
   * read as no name Mirador puts in an author's place and pass the rules a person's name does, and is numbered when it
   * reads as another of the room's.
   */
  private freeAgentName(room: Room, personId: string, asked: string) {
    const name = personName(shownAsWritten(asked));
    if (!name) throw new Error("An agent is brought under a name.");
    const refused = nameRefused(name);
    if (refused) throw new HostProblemError({ code: refused });
    const bringer = this.nameOf({ personId });
    const taken = this.namesIn(room);
    const free = [name, ...NUMBERS_AFTER_A_TAKEN_NAME.map((number) => `${name} ${number}`)].find((each) => !readsAsMiradorsWords(each) && !nameTaken(broughtAgentName(bringer, each), taken));
    if (free === undefined) throw new HostProblemError({ code: "room-agent-name-taken" });
    return free;
  }

  /** Whom the room shows and frames by name: its owner, its people and who wrote there, and its agents; besides a person, without them and the agents they brought. */
  private namesIn(room: Room, besides: string | null = null) {
    const people = this.store.listPeople();
    const inRoom = new Set([this.store.ownerId(), ...room.people.map(({ personId }) => personId), ...this.store.writersIn(room.id)].filter((id) => id !== besides));
    const theirAgents = new Set(besides === null ? [] : room.agents.filter(broughtBy(besides)).map(({ profileId }) => profileId));
    const agents = this.agentsNamed(room).filter(({ agentId }) => !theirAgents.has(agentId));
    return [...people.filter(({ id }) => inRoom.has(id)).map(({ name }) => name), ...agents.map(({ name }) => name)];
  }

  /** Whether the agents the person brought would read, under this new name of theirs, as no one else in their rooms. */
  broughtAgentsFreeUnder(personId: string, name: string) {
    return this.store.roomsOf(personId).every((room) => {
      const taken = this.namesIn(room, personId);
      return room.agents.filter(broughtBy(personId)).every(({ brought }) => !nameTaken(broughtAgentName(name, brought.name), taken));
    });
  }

  /** Every agent of the room by the name the room calls it: its profile's, or for one a person brought, theirs and its own. */
  private agentsNamed(room: Room): TaggableAgent[] {
    return room.agents.flatMap((agent) => {
      const name = agent.brought ? broughtAgentName(this.nameOf({ personId: agent.brought.personId }), agent.brought.name) : this.store.findProfile(agent.profileId)?.name;
      return name === undefined ? [] : [{ agentId: agent.profileId, name }];
    });
  }

  /** The other agents of the room a brought agent's answer tags by an @ and their name. */
  private agentsTaggedBy(room: Room, agentId: string, text: string) {
    return agentsTaggedIn(text, this.peopleTaggable(room, { profileId: agentId }), this.agentsNamed(room)).filter((each) => each !== agentId && this.answers(room, each));
  }

  private sendBroughtTask(personId: string, task: RoomBroughtTask) {
    this.rememberBroughtTask(task.id, task.roomId, task.agentId, task.messageId);
    this.hub.sendToAgentsOf(personId, {
      type: "room.brought-task",
      personId,
      roomId: task.roomId,
      agentId: task.agentId,
      taskId: task.id,
      text: task.prompt,
      ...(task.imageIds && task.imageIds.length > 0 && { imageIds: task.imageIds }),
      byName: task.byName,
      byRole: task.byRole,
      fromYou: task.fromBringer,
    });
  }

  /**
   * A task for an agent a person brought goes to their own Mirador as one of the room's own agents would be sent it, with
   * who wrote it in what role, once; while that Mirador is away, the task's thread says so and the agent reads it later.
   */
  private askBrought(room: Room, agent: RoomAgent, brought: BroughtAgent, message: RoomMessage, letThrough: boolean) {
    if (!this.hub.carriesAgentsOf(brought.personId)) return this.postEnding(message, agent.profileId, "away");
    const introduced = this.broughtNeedsIntroduction(room, agent.profileId, brought.personId);
    const { prompt, imageIds } = this.catchUpWithImages(room, agent.profileId, introduced ? this.roomThrough(room, message, agent.profileId) : this.unseenBy(room, agent.profileId, message), message, introduced);
    if (message.threadId === null) this.store.markRoomSeen(room.id, agent.profileId, message.seq);
    const { name, role } = this.authorOf(message);
    const task: RoomBroughtTask = {
      id: crypto.randomUUID(),
      roomId: room.id,
      agentId: agent.profileId,
      messageId: message.id,
      prompt,
      ...(imageIds.length > 0 && { imageIds }),
      byName: name,
      byRole: role,
      fromBringer: !writtenByAgent(message.author) && message.author.personId === brought.personId,
      letThrough,
      sentAt: Date.now(),
    };
    this.store.insertRoomBroughtTask(task);
    this.sendBroughtTask(brought.personId, task);
    this.tasksMayCarryOthers(room.id);
  }

  /** Whether a brought agent has never received a prompt in this room yet (neither in main chat nor in a thread). */
  private broughtNeedsIntroduction(room: Room, profileId: string, personId: string) {
    if (this.store.roomSeenThrough(room.id, profileId) > 0) return false;
    if (this.store.roomBroughtTasksOf(personId).some((task) => task.roomId === room.id && task.agentId === profileId)) return false;
    return !this.store.listRoomMessages(room.id).some((each) => writtenByAgent(each.author) && each.author.profileId === profileId && !standsForNoTurn(each));
  }

  /** Whether a room-owned agent has never received a prompt in its current conversation yet. */
  private ownNeedsIntroduction(room: Room, agent: RoomAgent) {
    if (agent.conversationId === null) return true;
    if (this.introducedOwnConversations.has(agent.conversationId) || this.store.roomSeenThrough(room.id, agent.profileId) > 0) return false;
    return this.store.listEventsOfTypes(agent.conversationId, ["user-message"]).length === 0;
  }

  /** Messages in the scope of `asked`: inside a thread, only that thread's messages (including its root); in main chat, only top-level main messages. */
  private scopedMessagesThrough(room: Room, asked: RoomMessage): RoomMessage[] {
    const readByAgents = readByAgentsOf(room, this.store.ownerId());
    const through = this.store.listRoomMessagesBetween(room.id, 0, asked.seq).filter(readByAgents);
    if (asked.threadId === null) return through.filter((each) => each.threadId === null);
    const thread = this.store.findRoomThread(asked.threadId);
    if (!thread) return [asked];
    return through.filter((each) => each.id === thread.messageId || each.threadId === thread.id);
  }

  /** The room's messages in `asked`'s scope up to and with `asked` that the agent has not seen yet; never its own. */
  private unseenBy(room: Room, profileId: string, asked: RoomMessage) {
    const scoped = this.scopedMessagesThrough(room, asked);
    if (asked.threadId === null) {
      const seenThrough = this.store.roomSeenThrough(room.id, profileId);
      return scoped.filter((each) => each.seq > seenThrough && !(writtenByAgent(each.author) && each.author.profileId === profileId));
    }
    const thread = this.store.findRoomThread(asked.threadId);
    const key = agentKey(room.id, profileId);
    const coalesced = this.coalescedMessages.get(key);
    let lastInThread = this.clearedBeforeSeq.get(key) ?? 0;
    for (const each of scoped) {
      if (each.seq >= asked.seq) break;
      if (coalesced?.has(each.id)) continue;
      const wroteIt = writtenByAgent(each.author) && each.author.profileId === profileId;
      const askedBefore = each.tags.includes(profileId) || (thread !== undefined && each.id === thread.messageId && thread.profileId === profileId);
      if (wroteIt || askedBefore) lastInThread = Math.max(lastInThread, each.seq);
    }
    return scoped.filter((each) => each.seq > lastInThread && !(writtenByAgent(each.author) && each.author.profileId === profileId));
  }

  /** What an agent introduced to the room reads of it: every message in `asked`'s scope through `asked` after any context clear, its own too. */
  private roomThrough(room: Room, asked: RoomMessage, profileId?: string) {
    const scoped = this.scopedMessagesThrough(room, asked);
    const clearedBefore = profileId === undefined ? 0 : (this.clearedBeforeSeq.get(agentKey(room.id, profileId)) ?? 0);
    if (clearedBefore === 0) return scoped;
    return scoped.filter((each) => each.seq > clearedBefore || each.id === asked.id);
  }

  private catchUp(room: Room, profileId: string, unseen: RoomMessage[], asked: RoomMessage, introduced: boolean) {
    return this.catchUpWithImages(room, profileId, unseen, asked, introduced).prompt;
  }

  private catchUpWithImages(room: Room, profileId: string, unseen: RoomMessage[], asked: RoomMessage, introduced: boolean) {
    const messages = unseen.length > 0 ? unseen : [asked];
    const reactorNameOf = (author: RoomAuthor) => this.nameOf(author);
    const threadContextOf = threadContextOfTimeline({
      messages: this.store.listRoomMessagesBetween(room.id, 0, asked.seq),
      threads: this.store.listRoomThreads(room.id),
    });
    const shown = catchUpShown(messages, this.authorOf, reactorNameOf, threadContextOf);
    const attendance = room.agents.some((agent) => agent.profileId === profileId && agent.brought) ? "brought" : "own";
    const startedFrom = introduced && attendance === "own" ? this.store.roomStartedFromText(room.id) : null;
    const prompt = catchUpPrompt({
      roomName: room.name,
      unseen: messages,
      authorOf: this.authorOf,
      reactorNameOf,
      threadContextOf,
      ...(introduced && { introducedAs: this.nameOf({ profileId }) }),
      ...(startedFrom !== null && { startedFrom }),
      otherAgents: this.otherAgentNames(room, profileId),
      attendance,
    });
    return { prompt, imageIds: catchUpImageIds(shown) };
  }

  private copyRoomImagesToConversation(roomId: string, conversationId: string, imageIds: string[]): string[] {
    const copied: string[] = [];
    for (const imageId of imageIds) {
      const sourcePath = this.roomImages.path(roomId, imageId);
      if (sourcePath) {
        try {
          copied.push(this.conversationImages.copyFrom(conversationId, imageId, sourcePath));
        } catch {
          // Leave out a missing or unreadable file rather than failing the whole prompt.
        }
        continue;
      }
      const gifPath = this.roomGifs.path(roomId, imageId);
      if (!gifPath) continue;
      try {
        const prepared = gifBytesForAgent(new Uint8Array(readFileSync(gifPath)));
        if (prepared) copied.push(this.conversationImages.writeWithId(conversationId, imageId, prepared.bytes));
      } catch {
        // Leave out an unreadable or oversized GIF rather than failing the whole prompt.
      }
    }
    return copied;
  }

  /** What the catch-ups of the agents a waiting task asks would show them besides the task, were it allowed now. */
  private sentAlongWith(room: Room, task: RoomMessage): RoomMessageSentAlong[] {
    const ownerId = this.store.ownerId();
    const riding = this.agentsAsked(task)
      .filter((profileId) => this.answers(room, profileId))
      .flatMap((profileId) => catchUpShown([...this.unseenBy(room, profileId, task), task], this.authorOf).slice(0, -1));
    return [...new Map(riding.map((message) => [message.id, message])).values()]
      .toSorted((a, b) => a.seq - b.seq)
      .map((message) => ({ messageId: message.id, author: message.author, role: authorRoleOf(message, ownerId), text: roomMessageTextOrGif(message) }));
  }

  /** What rides along with a waiting task changes as its agents read the room, and as an answer is written anew. */
  private tasksMayCarryOthers(roomId: string) {
    if (this.store.listRoomTasksWaiting(roomId).length > 0) this.waitingChanged(roomId);
  }

  /**
   * An agent new to the room, or on a new conversation there, is introduced to it with the room's messages so far.
   * `letThrough` says the owner or an approver wrote or allowed the message; no agent's tag is.
   */
  private ask(room: Room, profileId: string, message: RoomMessage, personId: string | undefined, letThrough = false) {
    const agent = room.agents.find((each) => each.profileId === profileId)!;
    if (agent.brought) return this.askBrought(room, agent, agent.brought, message, letThrough);
    const introduced = this.ownNeedsIntroduction(room, agent);
    const conversationId = agent.conversationId ?? this.startSession(room, profileId);
    this.introducedOwnConversations.add(conversationId);
    const key = agentKey(room.id, profileId);
    if (message.threadId !== null && agent.conversationId !== null && this.sessions.dropQueuedRoomPrompts) {
      const dropped = this.sessions.dropQueuedRoomPrompts(conversationId, (roomMessageId) => this.store.findRoomMessage(roomMessageId)?.threadId === message.threadId);
      if (dropped.length > 0) {
        const set = this.coalescedMessages.get(key) ?? new Set<string>();
        dropped.forEach(({ roomMessageId }) => set.add(roomMessageId));
        this.coalescedMessages.set(key, set);
      }
    }
    const { prompt, imageIds } = this.catchUpWithImages(room, profileId, introduced ? this.roomThrough(room, message, profileId) : this.unseenBy(room, profileId, message), message, introduced);
    const attached = this.copyRoomImagesToConversation(room.id, conversationId, imageIds);
    this.lastAskedSeq.set(key, Math.max(this.lastAskedSeq.get(key) ?? 0, message.seq));
    if (message.threadId === null) this.store.markRoomSeen(room.id, profileId, message.seq);
    this.sessions.send(conversationId, prompt, attached, { authorId: personId, afterTurn: true, roomMessageId: message.id }).catch(() => {});
    this.tasksMayCarryOthers(room.id);
  }

  /** The message goes to every page that shows the room, with any newly started threads; the people it tags now and didn't before are told of it. */
  private post(message: RoomMessage, tagged: string[], taggedBefore: RoomMention[] = [], startedThreads: RoomThread[] = []) {
    const agentThreads =
      message.threadId === null
        ? tagged.map((profileId) => ({ id: crypto.randomUUID(), roomId: message.roomId, messageId: message.id, profileId }))
        : [];
    const threads = [...startedThreads, ...agentThreads];
    threads.forEach((started) => this.store.insertRoomThread(started));
    this.hub.publishToRoom(message.roomId, { type: "room.message", message, threads });
    this.tasksMayCarryOthers(message.roomId);
    const newlyTagged = (message.mentions ?? []).filter(({ personId }) => !taggedBefore.some((before) => before.personId === personId));
    this.postListener(message, newlyTagged, this.nameOf(message.author));
  }

  /**
   * The people of the room the text tags by an @ and their name as they go by now, which a rename can't change later:
   * the owner and the room's people, never the writer, nor anyone without a name or whose name reads as another's here.
   */
  private mentionsOf(room: Room, text: string, author: RoomAuthor): Pick<RoomMessage, "mentions"> {
    const mentions = mentionsIn(text, this.peopleTaggable(room, author), this.agentsNamed(room));
    return mentions.length > 0 ? { mentions } : {};
  }

  /** The people of the room a message of the author can tag: the owner and the room's people, never the writer, nor anyone whose name reads as another's here. */
  private peopleTaggable(room: Room, author: RoomAuthor) {
    const people = this.store.listPeople();
    const inRoom = [{ personId: this.store.ownerId() }, ...room.people.filter(({ nameClash }) => nameClash === undefined)];
    return inRoom.flatMap(({ personId }) => {
      const name = people.find(({ id }) => id === personId)?.name ?? "";
      return writtenByAgent(author) || author.personId !== personId ? [{ personId, name }] : [];
    });
  }

  /**
   * The agents the turn named to tag, kept through a restart of the host and taken however the turn ends, so a stopped
   * turn's leave none for a later one; they tag only while the person the answer works for may tag agents themselves.
   */
  private tagsFor(named: { answering: string; profileIds: string[] } | undefined, room: Room, answering: RoomMessage) {
    return named?.answering === answering.id && this.personBehindMayTag(room, answering) ? named.profileIds : [];
  }

  /** An agent's answer works for the person whose message began its chain, stopping at a brought agent's bringer. */
  private personBehindMayTag(room: Room, answering: RoomMessage) {
    const personId = personIdBehind(answering, new Map(this.store.listRoomMessages(room.id).map((message) => [message.id, message])));
    return personId !== null && this.mayTag(room, personId);
  }

  /** The owner may tag agents in every room, and a member in theirs. */
  private mayTag(room: Room, personId: string) {
    return personId === this.store.ownerId() || room.people.some((person) => person.personId === personId && asksAgentsAs(person.role));
  }

  private agentsMayGoOn(roomId: string, asked: RoomMessage, tagging: number) {
    const timeline = this.timeline(roomId);
    const personMessage = personMessageBehind(asked, new Map(timeline.messages.map((message) => [message.id, message])));
    return agentTaggedTurnsAfter(timeline, personMessage) + tagging <= AGENT_TAGGED_TURNS_AFTER_A_PERSON;
  }

  private unfinishedAnswer(asked: RoomMessage, profileId: string) {
    const latest = this.store
      .listRoomMessages(asked.roomId)
      .findLast(({ answers, author }) => answers === asked.id && writtenByAgent(author) && author.profileId === profileId);
    return latest?.ended === undefined ? undefined : latest;
  }

  private otherAgentNames(room: Room, profileId: string) {
    return this.agentsNamed(room).flatMap(({ agentId, name }) => (agentId === profileId ? [] : [name]));
  }

  /** An agent of the room whose profile is still there to take a turn, or one a person brought, whose Mirador answers for it. */
  private answers(room: Room, profileId: string) {
    return hasAgent(room, profileId) && (room.agents.some((agent) => agent.profileId === profileId && agent.brought) || this.store.findProfile(profileId) !== undefined);
  }

  /** The thread a follow-up goes to: one of the room's. */
  private followedUp(room: Room, threadId: string) {
    const thread = this.store.findRoomThread(threadId);
    if (thread?.roomId !== room.id) throw new HostProblemError({ code: "room-message-misaddressed" });
    return thread;
  }

  private startSession(room: Room, profileId: string) {
    const profile = this.store.findProfile(profileId);
    if (!profile) throw new HostProblemError({ code: "room-message-misaddressed" });
    const { id } = this.sessions.startInRoom(room.id, room.workspaceId, { harness: profile.harness, profileId }, `${room.name}: ${profile.name}`);
    this.store.setRoomAgentConversation(room.id, profileId, id);
    this.publish(room.id);
    return id;
  }

  private agentReadableThrough(roomId: string, profileId: string, conversationId: string) {
    return Math.max(
      this.store.roomSeenThrough(roomId, profileId),
      this.askedIn(conversationId, Number.MAX_SAFE_INTEGER)?.seq ?? 0,
      this.lastAskedSeq.get(agentKey(roomId, profileId)) ?? 0,
    );
  }

  /** The room message the turn answers: the one that began it, or, for a turn that went on from one a stop or a wait cut short, the one before. */
  private askedIn(conversationId: string, turnSeq: number) {
    const roomMessageId = this.store
      .listEventsOfTypes(conversationId, ["user-message"])
      .flatMap(({ seq, event }) => (seq <= turnSeq && event.type === "user-message" && event.roomMessageId ? [event.roomMessageId] : []))
      .at(-1);
    return roomMessageId === undefined ? undefined : this.store.findRoomMessage(roomMessageId);
  }

  /** The thread the agent answers the message in: the one the message started for it, or the thread it was written in. */
  private threadOf(message: RoomMessage, profileId: string): RoomThread | undefined {
    const started = this.store.listRoomThreads(message.roomId).find((thread) => thread.messageId === message.id && thread.profileId === profileId);
    if (started) return started;
    return message.threadId !== null ? this.store.findRoomThread(message.threadId) : undefined;
  }

  /** The role the host knows a message's author by, and their name, as agents are told them. */
  private readonly authorOf: AuthorOf = (message) => ({ role: authorRoleOf(message, this.store.ownerId()), name: this.nameOf(message.author, message.roomId) });

  private nameOf(author: RoomAuthor, roomId?: string): string {
    if (writtenByAgent(author)) {
      return (
        this.store.findProfile(author.profileId)?.name ??
        this.broughtAgentNamed(author.profileId) ??
        (roomId !== undefined ? this.removedAgentNamed(roomId, author.profileId) : undefined) ??
        AGENT_GONE
      );
    }
    const person = this.store.listPeople().find(({ id }) => id === author.personId);
    return author.personId === this.store.ownerId() ? person?.name || OWNER_WITHOUT_A_NAME : personGoesBy(person, PERSON_WITHOUT_A_NAME);
  }

  private removedAgentNamed(roomId: string, agentId: string): string | undefined {
    const messages = this.store.listRoomMessages(roomId);
    for (let i = messages.length - 1; i >= 0; i--) {
      const message = messages[i]!;
      if (message.agentEvent?.agentId === agentId) return message.agentEvent.agentName;
      if (message.workspaceEvent?.agentId === agentId) return message.workspaceEvent.agentName;
    }
    return undefined;
  }

  private broughtAgentNamed(agentId: string): string | undefined {
    const brought = this.store.findBroughtAgent(agentId);
    return brought && broughtAgentName(this.nameOf({ personId: brought.personId }), brought.name);
  }

  private existingRoom(roomId: string) {
    const room = this.store.findRoom(roomId);
    if (!room) throw new HostProblemError({ code: "room-gone" });
    return room;
  }

  private existingProfiles(profileIds: string[]) {
    return distinct(profileIds).filter((profileId) => this.store.findProfile(profileId) !== undefined);
  }

  private roomName(name: string) {
    const trimmed = name.trim();
    if (!trimmed) throw new HostProblemError({ code: "room-needs-a-name" });
    return trimmed;
  }

  private peopleChanged(roomId: string) {
    this.publish(roomId);
    this.peopleListed();
  }

  private tellOfPeopleInNoRoom(personIds: string[]) {
    const inNoRoom = this.store.peopleInNoRoom(personIds);
    if (inNoRoom.length > 0) this.outOfEveryRoom(inNoRoom);
  }

  /** Who shares a room decides whom each person other than the owner sees, so their pages hear of people again. */
  private peopleListed() {
    this.hub.broadcast({ type: "people.listed", people: this.store.listPeople() });
  }

  private rememberBroughtTask(taskId: string, roomId: string, agentId: string, messageId: string) {
    this.recentBroughtTasks.delete(taskId);
    this.recentBroughtTasks.set(taskId, { roomId, agentId, messageId });
    if (this.recentBroughtTasks.size > MAX_RECENT_BROUGHT_TASKS) {
      const oldest = this.recentBroughtTasks.keys().next().value;
      if (oldest !== undefined) this.recentBroughtTasks.delete(oldest);
    }
  }

  private rememberAnsweredFollowup(turnId: string) {
    this.answeredBroughtFollowups.add(turnId);
    if (this.answeredBroughtFollowups.size > MAX_ANSWERED_BROUGHT_FOLLOWUPS) {
      const oldest = this.answeredBroughtFollowups.values().next().value;
      if (oldest !== undefined) this.answeredBroughtFollowups.delete(oldest);
    }
  }

  private messageIdForBroughtAfter(roomId: string, agentId: string, afterTaskId?: string): string | null {
    if (afterTaskId) {
      const live = this.store.findRoomBroughtTask(afterTaskId);
      if (live && live.roomId === roomId && live.agentId === agentId) return live.messageId;
      const recent = this.recentBroughtTasks.get(afterTaskId);
      if (recent && recent.roomId === roomId && recent.agentId === agentId) return recent.messageId;
    }
    const latestAnswer = this.store
      .listRoomMessages(roomId)
      .findLast((message) => message.answers !== undefined && writtenByAgent(message.author) && message.author.profileId === agentId && !standsForNoTurn(message));
    return latestAnswer?.answers ?? null;
  }

  private forgetRoomRuntimeState(roomId: string) {
    const prefix = `${roomId}\n`;
    for (const key of [...this.agentBackground.keys()]) {
      if (key.startsWith(prefix)) this.agentBackground.delete(key);
    }
    for (const key of [...this.clearedBeforeSeq.keys()]) {
      if (key.startsWith(prefix)) this.clearedBeforeSeq.delete(key);
    }
    for (const key of [...this.coalescedMessages.keys()]) {
      if (key.startsWith(prefix)) this.coalescedMessages.delete(key);
    }
    for (const key of [...this.lastAskedSeq.keys()]) {
      if (key.startsWith(prefix)) this.lastAskedSeq.delete(key);
    }
    for (const [turnId, active] of this.activeBroughtFollowups) {
      if (active.roomId === roomId) this.activeBroughtFollowups.delete(turnId);
    }
    for (const [taskId, recent] of this.recentBroughtTasks) {
      if (recent.roomId === roomId) this.recentBroughtTasks.delete(taskId);
    }
  }

  private withBackground(room: Room): Room {
    if (this.agentBackground.size === 0) return room;
    let changed = false;
    const agents = room.agents.map((agent) => {
      const background = this.agentBackground.get(agentKey(room.id, agent.profileId));
      if (!background) return agent;
      changed = true;
      return { ...agent, background };
    });
    return changed ? { ...room, agents } : room;
  }

  private publish(roomId: string) {
    const room = this.withBackground(this.existingRoom(roomId));
    this.hub.broadcast({ type: "room.upserted", room });
    this.roomChangedListener(roomId);
    return room;
  }
}

const MOST_BROUGHT_BACKGROUND_UPDATES_A_MINUTE = 60;
const MAX_RECENT_BROUGHT_TASKS = 500;
const MAX_ANSWERED_BROUGHT_FOLLOWUPS = 500;
const agentKey = (roomId: string, profileId: string) => `${roomId}\n${profileId}`;
const sameBackground = (a: RoomAgentBackground | undefined, b: RoomAgentBackground) =>
  a !== undefined && a.messageId === b.messageId && a.count === b.count && a.since === b.since;

/** Far longer than any model or effort an agent names, so that nothing longer is kept. */
const LONGEST_MODEL_CHOICE = 200;

const choiceOrNone = (value: unknown) => {
  if (value === null) return null;
  if (typeof value !== "string" || value.length > LONGEST_MODEL_CHOICE) throw new Error("A model or effort is a name, or none.");
  return value.trim() || null;
};

function checkedModel({ model, effort }: RoomAgentModel): RoomAgentModel {
  return { model: choiceOrNone(model), effort: choiceOrNone(effort) };
}

function knownPreset(permissions: PermissionPreset) {
  if (!isPermissionPreset(permissions)) throw new Error(`There is no permission preset "${permissions}".`);
  return permissions;
}
