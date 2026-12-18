import type {
  PermissionOption,
  SessionConfigOption,
  SessionUpdate,
  StopReason,
  ToolCallUpdate,
  ToolKind,
} from "@agentclientprotocol/sdk/unstable";
import type { ConversationReply, PluginItemPlacement, StatuslineChip } from "./canvas-plugins.ts";
import type { MachineEditorSetting } from "./editors.ts";
import type { HostProblem } from "./host-problems.ts";
import type { Reminder } from "./reminders.ts";
import type { EditDiff } from "./review.ts";
import type { SandboxSetting } from "./sandbox.ts";
import type { TerminalLayout } from "./terminal-layout.ts";

export type HarnessId = "claude" | "opencode" | "pi" | "codex" | "copilot" | "antigravity" | "vibe" | "deepseek";

export const harnessLabels: Record<HarnessId, string> = {
  claude: "Claude Code",
  opencode: "opencode",
  pi: "pi",
  codex: "Codex",
  copilot: "Copilot",
  antigravity: "Antigravity",
  vibe: "Mistral Vibe",
  deepseek: "DeepSeek Harness",
};

export const harnessIds = Object.keys(harnessLabels) as HarnessId[];

/**
 * Whether the agent can be sent back to a point in its own session, which is what takes a conversation back to an
 * earlier turn. Claude Code, pi and Codex answer the fork point Mirador names; opencode takes `session/fork` but ignores
 * the point, so it would copy the whole session rather than leave anything behind.
 */
export const harnessRewinds: Record<HarnessId, boolean> = { claude: true, opencode: false, pi: true, codex: true, copilot: false, antigravity: false, vibe: false, deepseek: false };

/** Whether the agent advertises ACP `session/fork`; agents without it neither offer Fork nor leave a broken fork behind. */
export const harnessForks: Record<HarnessId, boolean> = { claude: true, opencode: true, pi: true, codex: true, copilot: false, antigravity: false, vibe: true, deepseek: false };

export type AskMode = "wait" | "next-message";

export const askModeLabels: Record<AskMode, string> = {
  wait: "Agent waits for my answer",
  "next-message": "My answer is sent as the next message",
};

/** Another machine's Mirador opened from this one, e.g. a server the agents keep working on while this computer sleeps. */
export interface Machine {
  id: string;
  name: string;
  origin: string;
  createdAt: number;
  /** Where this host shows the machine on this computer; null until it first does. */
  relayPort: number | null;
  /** This host has joined the machine and signs in there as one of its devices. */
  joined: boolean;
  /** To tell the machine apart. */
  color: Pastel | null;
  /** The id the machine's own Mirador goes by, once this host has reached it. */
  hostId: string | null;
  /** Its owner took this computer's person out of the last room they were in there, which ended this computer's sign-in. */
  outOfRooms: boolean;
  /**
   * This computer's owner is a person in the machine's rooms, not its owner: this host joined it with a room invite, or
   * was given a room invite's link for it. Decided here when joining, never by what the machine says, as it is someone
   * else's: it is shown with no trust.
   */
  asPerson: boolean;
  /** For a machine joined as a person, the unguessable start of the path its relay shows it at: only what asks there gets this host's sign-in. */
  relayKey: string | null;
  /**
   * This host reaches the machine through the machine's peer-to-peer tunnel, not at an address: its origin then names
   * the machine's address inside the tunnel, which says nothing to a person.
   */
  peerToPeer: boolean;
  /** Of a machine joined as a person: the rooms there this computer's owner waits to be let into, or was turned away from. */
  knocks: RoomKnock[];
  /** Of a machine joined as a person: what its owner goes by, as the machine last said it, cleaned; null while it said none. */
  ownerName: string | null;
  /** How this computer opens files of this machine in an editor here (over SSH or a custom command); unset opens them on the canvas. */
  editor?: MachineEditorSetting | null;
}

/**
 * What this host last heard from a joined machine: whether it answers, what each conversation waiting for you there
 * waits for, the machines it has joined in turn, which this computer can join too, and the rooms you are in there.
 */
export interface MachineStatus {
  machineId: string;
  reachable: boolean;
  waiting: WaitingFor[];
  joinedThere: MachineSeen[];
  /** Of a machine joined as a person: the rooms this computer's owner is in there, as it lists them, kept from when it last answered. */
  rooms: JoinedRoom[];
  /** The ids of those rooms this computer keeps quiet itself, whatever the machine says of them. */
  mutedHere: string[];
}

/** A room of someone else's machine this computer's owner joined with an invite that waits for the owner's OK: by its id alone, as nothing more of it is theirs yet. */
export interface RoomKnock {
  roomId: string;
  /** Its owner turned them away, or never let them in before ending this computer's sign-in there. */
  turnedAway: boolean;
}

/** What a room of someone else's machine shares, when it is a read-only share rather than a room people write in. */
export type JoinedRoomShare = "conversation" | "page";

/** A room this computer's owner is in on someone else's machine, as that machine lists it: shown with the machine, trusted for nothing. */
export interface JoinedRoom {
  id: string;
  name: string;
  /** Set when this entry shares a conversation or a canvas page read only rather than being a room. */
  shared?: JoinedRoomShare;
  /** What you have not read there and what waits for you there, as the machine counts them, each made a count of `countFrom`'s. */
  unread: number;
  mentions: number;
  toConfirm: number;
  toApprove: number;
  muted: boolean;
}

/** A machine another machine has joined, known here by the name, address and id it has there. */
export interface MachineSeen {
  name: string;
  origin: string;
  hostId: string | null;
}

/** A device that asked to join this machine, waiting for someone to approve it by typing the number it shows. */
export interface JoinRequest {
  id: string;
  name: string;
  /** The network address it asked from. */
  fromAddress: string;
  /** Who it is signed in to Tailscale as, when it asked through tailscale serve. */
  tailscaleUser: string | null;
  expiresAt: number;
}

/** A browser that asks to read a share, waiting for the owner to type the number it shows. */
export interface BrowserReaderWaiting {
  id: string;
  /** The share's room. */
  roomId: string;
  /** What its reader calls themselves. */
  name: string;
  fromAddress: string;
  expiresAt: number;
}

/** Someone who writes in conversations. The owner of the machine is the first; their name is empty until they give one. */
export interface Person {
  id: string;
  name: string;
  color: Pastel | null;
  /** Their profile picture as a PNG data URL, when they set one. */
  avatar?: string;
  /** Tells a person without a name from others without one; random, so it says nothing of how many people the machine has. */
  number: number;
}

/** Another browser or app that joined this machine with an invite; it signs in with a token of its own, which revoking it ends. */
export interface Device {
  id: string;
  name: string;
  /** Whose device it is. */
  personId: string;
  joinedAt: number;
  /** When it last connected or left. */
  lastSeenAt: number;
}

/** Where a device reaches the host from: its address, and its Tailscale login when it comes through `tailscale serve`. */
export interface ClientAddress {
  fromAddress: string;
  tailscaleUser: string | null;
}

/** A joined device's connections to the host right now, and where the latest one comes from. */
export interface DeviceConnection extends ClientAddress {
  /** Pages of the app open on it; none while only the desktop or phone app listens in the background. */
  pages: number;
}

export interface ListedDevice extends Device {
  connection: DeviceConnection | null;
}

/** Where other devices reach a host, and where its canvas pages load their libraries from. */
export interface PublicAddress {
  origin: string;
  canvasOrigin: string;
}

/** An address that answered as this Mirador, and where the search found it. */
export interface FoundAddress extends PublicAddress {
  /** tailnet: this machine's own name on its tailnet. devices: an address some device already reached it at. */
  how: "tailnet" | "devices";
}

/** How other devices reach a host, as it runs and as saved for its next start; the environment's settings can't be changed in Settings. */
export interface ReachabilitySettings {
  publicAddress: PublicAddress | null;
  savedPublicAddress: PublicAddress | null;
  publicAddressSetByEnvironment: boolean;
  /** The ports this host serves on: its own pages, and the libraries canvas pages load. */
  port: number;
  canvasAssetsPort: number;
  /** Whether the host listens for other devices over HTTPS itself, and on which port. */
  network: boolean;
  savedNetwork: boolean;
  networkSetByEnvironment: boolean;
  networkPort: number;
  networkCanvasPort: number;
  /** What is saved differs from what the host runs with. */
  restartNeeded: boolean;
  /** Of the certificate authority Mirador made for itself; invite links carry it so joining machines can pin it. */
  authorityFingerprint: string | null;
}

/** An entry of a conversation that holds the query, with the line around its first occurrence. */
export interface SearchHit {
  entryKey: string;
  at: number;
  snippet: { before: string; match: string; after: string };
}

/** An entry of a conversation's timeline, by its key, and how often a query occurs in it. */
export interface EntryMatchCount {
  key: string;
  count: number;
}

/** Its newest hits first. */
export interface ConversationMatches {
  conversationId: string;
  matches: number;
  hits: SearchHit[];
}

/** A prompt the user sends often, with {{parameters}} filled in each time. */
export interface PromptTemplate {
  id: string;
  name: string;
  text: string;
  createdAt: number;
}

export interface Profile {
  id: string;
  name: string;
  /** Fixed once created: the profile's conversations keep running on this agent. */
  harness: HarnessId;
  environment: string;
  prelaunch: string;
  /** The agent's model a conversation takes when it starts with the profile or moves to it; null leaves the agent's own. */
  model: string | null;
  /** The agent's mode a conversation takes when it starts with the profile or moves to it; null leaves the agent's own. */
  mode: string | null;
  /** The agent's effort level, taken like the mode; skipped when the conversation's model does not offer it. */
  effort: string | null;
  /** YOLO, taken like the mode. */
  bypassPermissions: boolean;
  /** Questions, taken like the mode. */
  askMode: AskMode;
  /** Claude Code only: false stops it compacting a long conversation that sits idle. Unset leaves it on, as Claude Code has it. */
  idleCompaction?: boolean;
  /**
   * True keeps the profile's conversations' prompt cache warm with a short hidden request every 4 minutes 40 seconds
   * while the user is away, for up to an hour and while those cost less than rewriting or re-reading it again. On
   * Claude Code it also sets the session's prompt cache to five minutes.
   */
  keepCacheWarm?: boolean;
  /** True when the profile runs a free or local model: Mirador ignores agent-reported cost in the statusline and counts room usage as $0.00. */
  freeModel?: boolean;
  /** Shown as a dot wherever the profile is named, so a workspace on the wrong one stands out. */
  color: Pastel | null;
  /** What it set for plugins' profile settings, by plugin and setting id; a setting it didn't set has its default. */
  pluginSettings?: Record<string, Record<string, string>>;
  /** The plugins its conversations go without, by name, sorted: no tools, guidance, statusline or commands of theirs. A plugin installed later is on. */
  pluginsOff: string[];
  /**
   * Claude Code only: Mirador keeps a token of its Claude subscription that its agents use in sandboxes alone, from
   * `claude setup-token`, as its sign-in on this computer stays here. The token itself never leaves the host.
   */
  sandboxSignedIn?: true;
  createdAt: number;
}

/** The values a pi agent's own config takes each provider's model keys and headers from, by name, and the provider of its profile's model. */
export interface ProviderKeyValues {
  byProvider: Record<string, string[]>;
  profilesProvider: string | null;
  /** Key-value names present in the host's environment (so room Agents settings list host-only keys too and let the owner hold them back). */
  inHostEnvironment?: string[];
}

/** A profile as a page gets it: for a page that reads its launch, with its agent's key values, which a host older than the page leaves out. */
export type ShownProfile = Profile & { providerKeyValues?: ProviderKeyValues };

/** What a new conversation starts: a profile, on its agent. No profile only until the first one is set up. */
export interface Launch {
  harness: HarnessId;
  profileId: string | null;
}

export type ConversationStatus = "idle" | "starting" | "running" | "error";

/** What Claude Code is doing with the conversation's session in a terminal, when it is open in one too. */
export type TerminalActivity = "working" | "waiting" | "idle";

export const terminalActivityLabels: Record<TerminalActivity, string> = { working: "working", waiting: "waiting for you", idle: "idle" };

export type Pastel = "rose" | "peach" | "butter" | "mint" | "teal" | "sky" | "lavender" | "lilac";

export const pastelLabels: Record<Pastel, string> = {
  rose: "Rose",
  peach: "Peach",
  butter: "Butter",
  mint: "Mint",
  teal: "Teal",
  sky: "Sky",
  lavender: "Lavender",
  lilac: "Lilac",
};

export const isPastel = (value: unknown): value is Pastel => typeof value === "string" && Object.hasOwn(pastelLabels, value);

/** How readily Claude Code puts things on the canvas: "often" adds guidance to its system prompt. */
export type CanvasUse = "as-needed" | "often";

export const canvasUseLabels: Record<CanvasUse, string> = { "as-needed": "As needed", often: "Often" };

/** How long a deleted conversation's canvas is kept, for Continue to bring back exactly if its session is continued. */
export type KeepDeletedCanvas = "7-days" | "30-days" | "forever";

export const keepDeletedCanvasLabels: Record<KeepDeletedCanvas, string> = { "7-days": "7 days", "30-days": "30 days", forever: "Forever" };

export const isKeepDeletedCanvas = (value: unknown): value is KeepDeletedCanvas => typeof value === "string" && Object.hasOwn(keepDeletedCanvasLabels, value);

export const DAY_MS = 24 * 60 * 60 * 1000;

/** How long nobody touches a conversation before the sidebar and the phone fold it under Older; off folds none. */
export const OLDER_AFTER_CHOICES = ["off", "1-day", "3-days", "1-week", "2-weeks", "1-month"] as const;

export type OlderAfter = (typeof OLDER_AFTER_CHOICES)[number];

export const DEFAULT_OLDER_AFTER: OlderAfter = "1-week";

export const isOlderAfter = (value: unknown): value is OlderAfter => OLDER_AFTER_CHOICES.includes(value as OlderAfter);

const olderAfterDays: Record<OlderAfter, number | null> = { off: null, "1-day": 1, "3-days": 3, "1-week": 7, "2-weeks": 14, "1-month": 30 };

/** That long in milliseconds; null when no conversation folds. */
export function olderAfterMs(olderAfter: OlderAfter): number | null {
  const days = olderAfterDays[olderAfter];
  return days === null ? null : days * DAY_MS;
}

/** How many of a workspace's conversations the sidebar lists before it folds the rest under More; all folds none. */
export const CONVERSATIONS_SHOWN_CHOICES = ["5", "8", "12", "all"] as const;

export type ConversationsShown = (typeof CONVERSATIONS_SHOWN_CHOICES)[number];

export const DEFAULT_CONVERSATIONS_SHOWN: ConversationsShown = "8";

export const isConversationsShown = (value: unknown): value is ConversationsShown => CONVERSATIONS_SHOWN_CHOICES.includes(value as ConversationsShown);

/** That many conversations; null when the list holds them all. */
export const shownAtMost = (shown: ConversationsShown): number | null => (shown === "all" ? null : Number(shown));

/** How long it is kept, in milliseconds; null to keep it until its session is continued. */
export const keptForMs = (keep: KeepDeletedCanvas): number | null => ({ "7-days": 7 * DAY_MS, "30-days": 30 * DAY_MS, forever: null })[keep];

/**
 * The oldest Claude Code Mirador can start: claude-agent-acp hands it a session's MCP servers and settings on stdin, behind
 * --await-initialize and --initialize-fields=settings, options older ones refuse. Every room session has settings.
 */
export const OLDEST_CLAUDE_CODE = "2.1.328";

/** The Claude Code the host runs: `configured` is the path set in Settings, empty to find claude on its own. */
export interface ClaudeProgram {
  configured: string;
  found: string | null;
  version: string | null;
  /** Set when its version is older than OLDEST_CLAUDE_CODE, so no conversation can start on it. */
  tooOld?: boolean;
  /** Set when a Windows .cmd or .bat was found that is not an npm JS shim, so Claude Code's SDK cannot start it. */
  unsupportedBatchFile?: string;
  /** Where the host looks for claude after PATH, and the command that installs Claude Code, both for the host's platform. */
  installFolders: string;
  installCommand: string;
}

export const isCanvasUse = (value: unknown): value is CanvasUse => typeof value === "string" && Object.hasOwn(canvasUseLabels, value);

/** When the host keeps its computer from sleeping while idle. */
export type KeepAwake = "never" | "while-working" | "always";

export const keepAwakeLabels: Record<KeepAwake, string> = { never: "Never", "while-working": "While agents work", always: "Always" };

export const isKeepAwake = (value: unknown): value is KeepAwake => typeof value === "string" && Object.hasOwn(keepAwakeLabels, value);

export interface Workspace {
  id: string;
  name: string;
  path: string;
  defaultLaunch: Launch;
  /** Picked by the user to tell workspaces apart in the sidebar. */
  color: Pastel | null;
  /** Its place in the sidebar's one order of workspaces and groups: among the workspaces and groups in its group, or in none. */
  position: number;
  /** The group it is shown in, or null for one in no group. */
  groupId: string | null;
  /** Where its new conversations work unless one is started otherwise. */
  newConversationsIn: ConversationPlace;
  /** A command run in each new worktree before its agent starts, such as one installing dependencies; "" for none. */
  worktreeSetup: string;
  /** Whether its own conversations' agents, outside any room, run in a sandbox of the workspace's, and how. */
  sandbox: SandboxSetting;
  /** Installed Mirador plugins opted in for this workspace's sandbox, by plugin name; empty by default. */
  sandboxPlugins: string[];
  /** Per-workspace plugin overrides by plugin name: true turns a plugin on here, false turns it off; absent follows the plugin's workspace default. */
  plugins?: Record<string, boolean>;
  /** What its new side chats may do; null for what Settings says. */
  sideChatAccess: SideChatAccess | null;
  /** Its folder is an empty one that agents you brought start in to work in a room's workspace: whatever runs there is held to what they are. */
  forBroughtAgents?: true;
  createdAt: number;
}

/** What a side chat may do: only read and search, or change files as its conversation does. */
export const SIDE_CHAT_ACCESS_CHOICES = ["read-only", "can-change-files"] as const;
export type SideChatAccess = (typeof SIDE_CHAT_ACCESS_CHOICES)[number];
export const DEFAULT_SIDE_CHAT_ACCESS: SideChatAccess = "read-only";
export const isSideChatAccess = (value: unknown): value is SideChatAccess => SIDE_CHAT_ACCESS_CHOICES.includes(value as SideChatAccess);

/** Where a conversation works: in its workspace's folder, with every other conversation there, or in a git worktree of its own. */
export const conversationPlaces = ["folder", "worktree"] as const;
export type ConversationPlace = (typeof conversationPlaces)[number];
export const isConversationPlace = (value: unknown): value is ConversationPlace => conversationPlaces.includes(value as ConversationPlace);

/**
 * Where a new conversation of the workspace works: in its folder while it is sandboxed, as its sandbox sees no worktree;
 * otherwise where it was asked to, or where the workspace starts its conversations.
 */
export const placeOfNewConversation = (workspace: Pick<Workspace, "sandbox" | "newConversationsIn">, startsIn?: ConversationPlace): ConversationPlace =>
  workspace.sandbox.on ? "folder" : (startsIn ?? workspace.newConversationsIn);

/**
 * A git worktree of the workspace's repository that Mirador made for a conversation, on a branch of its own. The
 * conversation works in `folder`: the worktree's top, or the workspace's own place below it when the workspace is a
 * folder inside its repository. A fork works in the worktree of the conversation it copies, so `id` names the
 * worktree, not a conversation.
 */
export interface ConversationWorktree {
  id: string;
  root: string;
  folder: string;
  branch: string;
}

/** The id of the folder a conversation works in: its own worktree's, or its workspace's. */
export const workingCopyIdOf = ({ workspaceId, worktree }: Pick<Conversation, "workspaceId" | "worktree">) => worktree?.id ?? workspaceId;

/** A conversation of an agent you brought into someone else's room, or a fork or side chat of one or of a room agent: never listed in normal chat lists. */
export const isBroughtConversation = ({ broughtIntoRoom, worksInRoomsWorkspace }: Pick<Conversation, "broughtIntoRoom" | "worksInRoomsWorkspace">) =>
  broughtIntoRoom === true || worksInRoomsWorkspace === true;

/** A conversation a room's tasks come into, of a room here or of one elsewhere an agent of yours was brought into: room text drives it, so it gets no more of Mirador than a room's agent does. */
export const worksForARoom = ({ roomId, broughtIntoRoom, worksInRoomsWorkspace }: Pick<Conversation, "roomId" | "broughtIntoRoom" | "worksInRoomsWorkspace">) =>
  roomId !== undefined || isBroughtConversation({ broughtIntoRoom, worksInRoomsWorkspace });

/** A folding heading in the sidebar for some of the workspaces and other groups, e.g. a client's, with a group per project in it. */
export interface WorkspaceGroup {
  id: string;
  name: string;
  /** The group it is in, null for none. */
  parentId: string | null;
  /** Its place in the order it shares with the workspaces and groups beside it. */
  position: number;
  createdAt: number;
}

/** What putting a workspace's files back to how they were before a turn does. */
export interface RestorePlan {
  restored: number;
  removed: number;
  /** Submodules that moved since: a restore leaves them as they are, since their files are their own repository's. */
  submodulesLeft?: number;
  /** Files that commits since changed, which a restore leaves as committed. */
  committed?: CommittedFiles;
}

/**
 * The files that differ from the turn's start because commits came in since, such as a pull's: how many, how many of
 * them were edited after the commits too, and how many commits, unless HEAD went to a commit not ahead of where it was.
 */
export interface CommittedFiles {
  files: number;
  editedSince: number;
  commits: number | null;
}

/** The paths a restore would touch, by what it does to them, for a dialog to list. */
export interface RestoreFiles {
  /** Created since, so a restore deletes them. */
  deleted: ListedPaths;
  putBack: ListedPaths;
  /** Changed by commits since, so a restore leaves them. */
  committed: ListedPaths;
}

/** The first paths of a kind, from the workspace's folder, and how many more there are. */
export interface ListedPaths {
  paths: string[];
  more: number;
}

export interface QueuedMessage {
  id: string;
  text: string;
  imageIds: string[];
  /** The person who wrote it; none when nobody did, as for a message from a script, Mirador or a plugin. */
  authorId?: string;
  /** Posted by a script the agent started (mirador message) rather than typed by the user. */
  fromScript?: true;
  /** Sent by Mirador itself, such as a nudge to go on or to use the canvas; also fromScript, as nobody may be watching. */
  fromMirador?: true;
  /** Sent by a plugin on its own, such as Delegate with a delegated task's reply: the plugin's title, as it was then. */
  fromPlugin?: string;
  /** Waits for the running turn to end, then goes out as the next message, instead of joining the turn (⌥Enter). */
  afterTurn?: true;
  /** Only on a room's message to one of its agents: the room message the agent is asked to answer. */
  roomMessageId?: string;
  /** Only on a task a room of another machine sent an agent this computer's owner brought there: which, by its id here. */
  broughtTaskId?: string;
  /** When it was written, which is before it goes out; none on a message queued by a host from before this was kept. */
  writtenAt?: number;
  /** The canvas question it answers, as no tool call waited on that answer. */
  answersQuestion?: string;
}

export interface ContextUsage {
  used: number;
  size: number;
  cost: { amount: number; currency: string } | null;
  /** The AI credits GitHub Copilot counts for the conversation; no money, so apart from the cost. */
  credits?: number;
}

/** The tokens one turn took, as the agent reported them when it ended. */
export interface TurnUsage {
  inputTokens: number;
  outputTokens: number;
  cachedReadTokens: number;
  cachedWriteTokens: number;
}

/** What a turn spent, as Mirador saw it end. */
export interface TurnSpend {
  /** The tokens of the turn's own model requests, not its subagents'; a killed turn has none, and an agent may report none. */
  usage?: TurnUsage;
  model?: string;
  /** When the prompt went to the agent; a turn that failed before has none. */
  startedAt?: number;
  /** The turn's own tool calls, not its subagents': about one model request each. */
  toolCalls?: number;
  /** How many files the agent's edit tools changed in the turn, its subagents' included; a turn that edited none has none. */
  filesEdited?: number;
  /** The context the agent last reported by the turn's end. */
  context?: { used: number; size: number };
  /** What the agent last reported the whole conversation cost by the turn's end. */
  costSoFar?: { amount: number; currency: string };
}

/** How much of a plan usage limit's window is used, 0 to 100, and when the window starts over, in epoch milliseconds (null before the window starts counting). */
export interface QuotaWindow {
  usedPercent: number;
  resetsAt: number | null;
}

/** The usage limits of a Claude, ChatGPT or Antigravity subscription: the rolling five-hour window and the weekly one. */
export interface PlanQuotas {
  fiveHour: QuotaWindow | null;
  sevenDay: QuotaWindow | null;
}

/** The host's part of a conversation's statusline; the page adds what it already knows. */
export interface StatuslineRender {
  gitBranch: string | null;
  /** Claude Code's `statusLine` command from the conversation's Claude settings, when one is set. */
  command: string | null;
  /** What the command printed, ANSI colours and all; null when it was not run or did not succeed. */
  output: string | null;
  error: string | null;
  errorAbout?: HostProblem;
  /** The plan's usage limits as the agent last reported them for the conversation's profile; null until it has. */
  quotas: PlanQuotas | null;
  /** The account the conversation's agent is signed in to, when known (Antigravity). */
  account: string | null;
  /** What the plugins show in the statusline, by plugin, in the order they loaded. */
  pluginChips: PluginStatuslineChips[];
  /** The plugins' advice on the conversation's context, for its context meter, in the order they loaded. */
  contextHints: PluginContextHint[];
  /** Known for a Claude Code conversation whose session wrote a prompt cache. */
  promptCache: PromptCache | null;
  /** Known for an Antigravity conversation once it has made a model request, since its implicit cache has no fixed lifetime. */
  promptCacheStats: PromptCacheStats | null;
  /** Set once Mirador kept the conversation's prompt cache warm since the user's last turn. */
  keptWarm: KeptWarm | null;
}

/** The model provider's cache of the conversation so far, which makes the next request cheaper while it lasts. */
export interface PromptCache {
  expiresAt: number;
  /** How long the cache lives after a request: 5 minutes or 1 hour, by the plan. */
  lifetimeMs: number;
}

/** Conversation-wide prompt cache hit rate and age since the last model request, where the cache has no fixed TTL. */
export interface PromptCacheStats {
  /** Whole-conversation share of input tokens served from cache, 0 to 100. */
  hitPercent: number;
  /** When the model was last reached in this conversation (epoch ms). */
  lastRequestAt: number;
  cachedReadTokens: number;
  totalInputTokens: number;
}

/** Why Mirador stopped keeping the conversation's prompt cache warm for this idle stretch. */
export type KeptWarmStopReason = "cost-cap" | "time-cap" | "cache-missed" | "unanswered" | "compacted";

/** The keep-alive state of a conversation's prompt cache since the user's last turn. */
export interface KeptWarm {
  /** Whether a keep-alive is scheduled (`armed`), currently in flight (`pinging`), or finished (`stopped`). */
  state: "armed" | "pinging" | "stopped";
  /** How many keep-alive pings were answered in this idle stretch (0 while waiting for the first). */
  count: number;
  /** When the last keep-alive ping was sent (epoch ms); null before the first ping. */
  lastAt: number | null;
  /** When the next keep-alive ping is scheduled (epoch ms); null while pinging or stopped. */
  nextAt: number | null;
  /** Why keeping warm stopped, when `state` is `"stopped"`. */
  stoppedReason?: KeptWarmStopReason;
}

/** A plugin's advice on a conversation's context. */
export interface PluginContextHint {
  plugin: string;
  title: string;
  text: string;
  /** Compact now, offered only where the conversation's agent has /compact. */
  action?: "compact";
}

/** A plugin's figures for a conversation's statusline, drawn together. */
export interface PluginStatuslineChips {
  plugin: string;
  title: string;
  chips: StatuslineChip[];
  /** The plugin has a window of its own, for a chip to open. */
  hasWindow: boolean;
}

/**
 * Why the conversation waits for you: a tool to approve, a canvas question to answer, a place its sandbox holds a
 * connection to for your answer, a turn that ended (or failed) while you looked elsewhere, or your own Unread mark.
 */
export type WaitingFor = "permission" | "question" | "network" | "finished" | "error" | "unread";

/** A tool the agent waits for your approval of: what it would do, and the answers the agent offers. */
export interface PendingPermissionRequest {
  kind: "permission";
  permissionId: string;
  title: string;
  /**
   * The kind of tool, as the agent says (read, edit, fetch, switch_mode for a plan…), so a list can answer a tool its
   * title says enough about and leave edits and plans to the conversation; null when the agent does not say.
   */
  toolKind: ToolKind | null;
  /**
   * The shell command it would run, cut short, and the agent's description of it; null for other tools, whose input,
   * diffs or plan only the conversation shows.
   */
  command: string | null;
  description: string | null;
  options: PermissionOption[];
}

/** A canvas question the agent waits on: its first question and that question's answers, without their pages. */
export interface PendingAsk {
  kind: "ask";
  itemId: string;
  question: string;
  choices: Pick<AskOption, "label" | "description" | "recommended">[];
  allowOther: boolean;
  /** The first question takes several answers. */
  multiple: boolean;
  /** How many questions it asks; the ones after the first show only in the conversation. */
  questions: number;
  /** It shows a page or previews, which only the conversation shows. */
  previews: boolean;
  /** The first question's answer is typed out of sight, which only the conversation does. */
  secret?: true;
}

/** What the agent waits on, so a list of waiting conversations can answer it without loading their events. */
export type PendingRequest = PendingPermissionRequest | PendingAsk;

/** While Claude's usage limit is reached, queued messages wait; the agent continues by itself at `continuesAt`, or only when told to (null). */
export interface UsageLimitWait {
  resetsAt: number | null;
  continuesAt: number | null;
}

/** A job an agent left running: a process, or a Docker or Podman container. */
export type WaitedJob = { kind: "process"; pid: number } | { kind: "container"; name: string };

/** Set up by `mirador when-done`: once the job ends, its message goes to the agent as your next message, or only to you. */
export interface JobWait {
  id: string;
  job: WaitedJob;
  /** The machine the job runs on, reached over ssh; null for this one. */
  sshHost: string | null;
  message: string;
  /** The agent gets the message and carries on; otherwise only you are told. */
  resume: boolean;
  since: number;
}

/** `gave-up`: the job could not be checked for too long, e.g. its machine stopped answering, so it may still run. */
export type JobWaitEnd = "ended" | "gave-up" | "stopped";

/** A plan usage limit window, named as plan_usage names it. */
export type PlanWindowName = "fiveHour" | "sevenDay";

/** How a fired alert reaches a working agent: at its next step (steered in), once its turn ends, or by stopping the turn. */
export type PlanAlertDelivery = "next-step" | "after-turn" | "interrupt";

/** What a fired alert does when its conversation is idle: start a turn, or go with the next message the agent gets. */
export type PlanAlertWhenIdle = "wake" | "next-message";

/** A reading that set an alert off, kept until the warning is delivered. */
export interface PlanAlertFiring {
  usedPercent: number;
  resetsAt: number | null;
  at: number;
}

/**
 * Armed by an agent with plan_usage_alert or `mirador when-usage`: once a reading of its profile's window (with no profile, its harness's) is at or over
 * `percent`, Mirador tells that conversation, once. Stored, so it outlasts a host restart.
 */
export interface PlanUsageAlert {
  id: string;
  window: PlanWindowName;
  percent: number;
  deliver: PlanAlertDelivery;
  whenIdle: PlanAlertWhenIdle;
  /** The agent's own instruction for when it fires; null for the standard one. */
  message: string | null;
  since: number;
  /** Fired while the conversation was idle, with whenIdle "next-message": the warning waits for the next prompt. Null while armed. */
  held: PlanAlertFiring | null;
}

/** `fired`: the agent was told then; `held`: it hears with the next message; `stopped`: the user stopped the alert. */
export type PlanUsageAlertOutcome = "fired" | "held" | "stopped";

export type AsyncTaskState = "running" | "paused" | "completed" | "failed" | "stopped";

/**
 * One of Claude Code's own background tasks, its commands started with run_in_background and the like, as the agent
 * reports them; they live and die with the agent process, so the host keeps them in memory only.
 */
export interface AsyncTask {
  id: string;
  /** What kind of task the agent says it is: "shell", "workflow", or another name. */
  taskType: string;
  description: string;
  state: AsyncTaskState;
  /** Whether the agent can still stop it; false once it ended. */
  canStop: boolean;
  /** The latest thing the agent said of the task, a progress beat or its end. */
  summary: string | null;
  /** The file the task writes its output to, once the agent names one. */
  outputFilePath: string | null;
  /** When the task appeared in Mirador; the agent's own start time does not reach us. */
  since: number;
}

/** A tool the agent waits for permission to run, the tool call it started last that has not finished, or that it is working after earlier tool calls in the turn. */
export interface Activity {
  kind: "permission" | "tool" | "working";
  title: string;
  /** Tool calls started in this turn so far, once at least one has begun. */
  toolCalls?: number;
  /** Titles of the commands the agent itself runs now, which stopping its turn ends; absent when there are none. */
  commands?: string[];
}

export type BusyWith =
  | "switching-profile"
  | "clearing-context"
  | "reloading-agent"
  | "going-back"
  | "loading-history"
  | "summarizing"
  | "reading-terminal-turns"
  | "making-worktree"
  | "setting-up-worktree"
  | "waiting-for-sandbox-folders"
  | "preparing-sandbox"
  | "starting-sandbox";

export const busyTexts: Record<BusyWith, string> = {
  "switching-profile": "Switching profile…",
  "clearing-context": "Clearing the context…",
  "reloading-agent": "Reloading the agent…",
  "going-back": "Going back…",
  "loading-history": "Loading the session's history…",
  summarizing: "Summarizing the conversation, so the fork starts small…",
  "reading-terminal-turns": "Reading the turns taken in the terminal…",
  "making-worktree": "Making the worktree…",
  "setting-up-worktree": "Setting up the worktree…",
  "waiting-for-sandbox-folders": "Waiting for the sandbox to restart with its folders…",
  "preparing-sandbox": "Setting up the sandbox; the first time, this takes a few minutes…",
  "starting-sandbox": "Starting the sandbox…",
};

/** The title a conversation has until its first message, the agent or the user names it. */
export const UNTITLED = "New conversation";

/** Still called by the default name, which the page shows in its own language. */
export const isUntitled = ({ title, titleSetByUser }: Pick<Conversation, "title" | "titleSetByUser">) => title === UNTITLED && !titleSetByUser;

export interface Conversation {
  id: string;
  workspaceId: string;
  harness: HarnessId;
  profileId: string | null;
  title: string;
  /** Once the user names a conversation, titles from the agent or the first message no longer replace it. */
  titleSetByUser: boolean;
  acpSessionId: string | null;
  askMode: AskMode;
  /** YOLO: the app approves whatever the agent asks permission for, without asking the user. */
  bypassPermissions: boolean;
  status: ConversationStatus;
  statusDetail: string | null;
  /** What the host is busy with while the conversation starts, for the page to say in its own language; statusDetail says it in English. */
  busyWith?: BusyWith;
  /** The problem statusDetail tells in English, when the host described it, for the page to say in its own language. */
  statusProblem?: HostProblem;
  openInTerminal: TerminalActivity | null;
  /** The agent's latest report of its context window; kept with the conversation, so it survives a host restart and empties when its context does. */
  contextUsage: ContextUsage | null;
  /** Messages sent while the agent was busy, oldest first: each joins the running turn at the agent's next step, or waits for the turn to end. */
  queuedMessages: QueuedMessage[];
  usageLimit: UsageLimitWait | null;
  jobWaits: JobWait[];
  /** Plan usage alerts the agent armed, and fired ones waiting for its next message. */
  planUsageAlerts: PlanUsageAlert[];
  /** Claude Code's own background tasks it reported this agent process; kept in memory only, as they die with it. */
  asyncTasks: AsyncTask[];
  /** A question, a turn that ended unseen and an Unread mark outlast a host restart; a permission request ends with its agent. */
  waitingFor: WaitingFor | null;
  /** The permission request or question it waits for, the oldest first; worked out from those, never stored. */
  pendingRequest: PendingRequest | null;
  /** The end of what the agent said last in a turn that ended unseen, for a phone's Waiting card; worked out from its events, never stored. */
  lastWords: string | null;
  /** What the agent does now, while a turn runs; kept in memory only. */
  activity: Activity | null;
  configOptions: SessionConfigOption[];
  /** Its place among its workspace's conversations in the sidebar. */
  position: number;
  /** Listed above the rest of its workspace, whatever the order. */
  favourite?: boolean;
  /** When the user last wrote in it; messages from scripts, plugins and Mirador itself don't count. */
  lastMessageAt?: number;
  /** When the agent last finished a turn in it. */
  lastReplyAt?: number;
  /** Only on a conversation that works in a git worktree rather than in its workspace's folder. */
  worktree?: ConversationWorktree;
  /** Only on a conversation a plugin's tool started, such as a delegated task. */
  startedBy?: StartedBy;
  /** Only on a fork: the conversation it was forked from, which its header links back to. */
  forkOf?: ForkOf;
  /** Only on a side chat: the conversation it asks about, beside which it shows and under which the sidebar lists it. */
  sideChatOf?: string;
  /** Only on a side chat that may change files as its conversation does: let to when it started, or switched since. */
  sideChatMayChangeFiles?: true;
  /** Only on a conversation whose side chats' access was switched: what its next side chats may do, ahead of its workspace and Settings. */
  sideChatAccess?: SideChatAccess;
  /** Only on an agent's conversation in a room, which no list of conversations shows: the room. */
  roomId?: string;
  /** Only on the conversation of an agent you brought into a room of someone else's machine, which the room's tasks come into. */
  broughtIntoRoom?: true;
  /** Only on that of an agent you brought to work in the room's workspace, on the room's machine, and on what is forked or asked beside it: its agent has nothing of this computer but its canvas. */
  worksInRoomsWorkspace?: true;
  /**
   * Only on a workspace's own conversation whose agent runs in the workspace's sandbox. A conversation can run there
   * whether the workspace starts new conversations in the sandbox or on this computer. A side chat goes with its conversation.
   */
  inSandbox?: true;
  /** What the user chose in its top bar for plugins' profile settings, by plugin and setting id; a setting not here follows the profile. */
  pluginSettings?: Record<string, Record<string, string>>;
  /** When the user wants to come back to it, put away or kept in the list until then. */
  reminder?: Reminder;
  /** Only on a conversation a plugin started of its own in a workspace, such as a routine's run: that plugin's name. It hears the conversation's activity whatever the profile or sandbox lets in. */
  ownedByPlugin?: string;
  /** Only on such a conversation that its plugin keeps in a fold of the sidebar until it brings it up into the list. */
  pluginFold?: PluginFold;
  createdAt: number;
  updatedAt: number;
}

/** A fold of a workspace's sidebar where a plugin keeps conversations it started, such as a routine's runs: its key, and the name the newest conversation in it shows. */
export interface PluginFold {
  key: string;
  name: string;
}

/** The conversation a fork came from, with its title as it was then, for when that conversation is deleted. */
export interface ForkOf {
  conversationId: string;
  title: string;
}

/** The conversation another one works for, which shows it above its composer and under it in the sidebar. */
export interface StartedBy {
  conversationId: string;
  plugin: string;
  /** Null until the plugin heard how its work ended, in this run of Mirador or the next. */
  reply: DelegatedReply | null;
  /** The user took it off the caller's list of delegated tasks. */
  dismissed: boolean;
}

/** How a started conversation's work ended, and the start of its agent's last message, for the caller's list. */
export interface DelegatedReply {
  ended: ConversationReply["ended"];
  opening: string | null;
}

export type CommandStream = "stdout" | "stderr";

/** Shells side by side in one tab of a workspace's terminal pane; the title is what the first shell last set, if anything. */
export const MAX_TERMINALS_PER_TAB = 4;

export interface TabTerminal {
  id: string;
  title: string | null;
  /** The program the terminal runs, by its base name without `.exe` (e.g. `zsh`, `pwsh`, `powershell`, `claude`). */
  program?: string;
}

export interface TerminalTab {
  id: string;
  name: string;
  /** In reading order. */
  terminals: TabTerminal[];
  layout: TerminalLayout;
}

export type ConversationEvent =
  | {
      type: "user-message";
      text: string;
      /** The person who wrote it; none when nobody did, as for a message from a script, Mirador or a plugin. */
      authorId?: string;
      attachedCommandIds?: string[];
      /** Revert notes that went to the agent ahead of this message, so they are not sent again. */
      attachedRevertIds?: string[];
      imageIds?: string[];
      fromScript?: true;
      fromMirador?: true;
      fromPlugin?: string;
      /** Only on a room's message to one of its agents: the room message the agent is asked to answer. */
      roomMessageId?: string;
      /** Only on a task a room of another machine sent an agent this computer's owner brought there: which, by its id here. */
      broughtTaskId?: string;
      /** When it was written, on a message that waited in the queue; one sent at once was written when it went out. */
      writtenAt?: number;
      /** The canvas question it answers, as no tool call waited on that answer. */
      answersQuestion?: string;
      /** Mirador's own message carrying on a turn that was cut short, such as "Continue where you left off.", which passes no question that turn asked. */
      continuesTurn?: true;
      /** The workspace's files as they were when this turn started, so the turn can be undone. Older logs only: newer ones say it in files-kept. */
      checkpoint?: string;
    }
  /** The workspace's files as they were when the turn that began with the message at `turnSeq` started, so it can be undone. */
  | { type: "files-kept"; turnSeq: number; checkpoint: string }
  | {
      type: "user-command";
      commandId: string;
      command: string;
      /** The person who ran it. */
      authorId?: string;
    }
  | { type: "user-command-output"; commandId: string; stream: CommandStream; text: string }
  | { type: "user-command-ended"; commandId: string; exitCode: number | null }
  | { type: "user-command-dropped"; commandIds: string[] }
  /**
   * Messages that joined a turn the user stopped before the agent answered them, by the seqs of their user-message
   * events: they go out again as the next turn and show there. `commandIds`: the commands whose output went with them.
   */
  | { type: "steered-messages-returned"; seqs: number[]; commandIds?: string[] }
  | { type: "acp"; update: SessionUpdate }
  /** `edits`: the files the tool would change, as the host found the change in each, for a request that changes files. */
  | { type: "permission"; permissionId: string; toolCall: ToolCallUpdate; options: PermissionOption[]; edits?: EditDiff[] }
  | { type: "permission-resolved"; permissionId: string; optionId: string | null }
  /** `cutShortByRestart`: the host came back up with nobody answering the turn, so it ended without a reply. */
  | ({ type: "turn-end"; stopReason: StopReason; cutShortByRestart?: true } & TurnSpend)
  /**
   * `agent`: the conversation moved to another agent. `freshSession`: it moved to a profile that keeps the agent's
   * sessions in another folder, so the agent starts a fresh session of its own. `handsOver`: it had begun, so the agent
   * at the move hears the conversation so far as text with its next message.
   * `from`: the profile it left; a profile id without a name is one deleted by then.
   */
  | {
      type: "profile-changed";
      profileName: string | null;
      agent?: HarnessId;
      freshSession?: true;
      handsOver?: true;
      from?: { profileId: string | null; profileName: string | null; harness: HarnessId };
    }
  /** From here on the agent works in a fresh session, with nothing of the conversation before in its context. */
  | { type: "context-cleared" }
  /** From here on the agent goes on in the same session, started again with its settings read anew. */
  | { type: "agent-reloaded" }
  /** The agent's process or session ended, and took the background work it had started with it, such as a subagent whose task ran. */
  | { type: "agent-process-ended" }
  /** A newer release of the agent is out; `command` runs its updater on the program the agent runs, as a `!` command. */
  | { type: "update-available"; harness: HarnessId; installed: string; latest: string; command: string }
  /**
   * `usageLimit`: the agent's usage limit stopped the turn; it resets at `resetsAt`, when the message names a time.
   * `authRequired`: the agent refused the prompt until the user signs in again.
   * `continuable`: the error ended a turn after its message went to the agent, so the agent can continue from it.
   * `endsTurn`: the turn failed with it, where other errors come before a turn starts or beside one.
   * `problem`: what the message says, when the host wrote it, for the page to say in its own language.
   * `handsOver`: a resume that failed started a fresh session, which owes the agent the conversation so far as text with its next message.
   * The spend: what a turn the error ended took, such as one a usage limit ended as if it had ended by itself.
   */
  | ({
      type: "error";
      message: string;
      problem?: HostProblem;
      usageLimit?: { resetsAt: number | null };
      authRequired?: true;
      continuable?: true;
      endsTurn?: true;
      handsOver?: true;
    } & TurnSpend)
  /** The agent's sign-in, started from the conversation in a terminal tab, ended. */
  | { type: "login-ended"; signedIn: boolean }
  /** The sandbox sign-in of the conversation's profile, started from it in a terminal tab, ended: `signedIn` where its token is kept. */
  | { type: "sandbox-sign-in-ended"; signedIn: boolean }
  | { type: "usage-limit-wait-stopped" }
  /** The user put the workspace's files back to how they were before one of its turns. */
  | { type: "revert"; revertId: string; toSeq: number; restored: number; removed: number; submodulesLeft?: number; committed?: CommittedFiles }
  | { type: "job-wait-ended"; wait: JobWait; end: JobWaitEnd }
  /** A plan usage alert fired or was stopped; `usedPercent` is the reading that set it off, null when stopped. */
  | { type: "plan-usage-alert"; alert: PlanUsageAlert; outcome: PlanUsageAlertOutcome; usedPercent: number | null };

/** An event that ended a turn: its end, or the error the turn failed with. */
export const endsTurnWithSpend = (event: ConversationEvent): event is Extract<ConversationEvent, { type: "turn-end" }> | (Extract<ConversationEvent, { type: "error" }> & { endsTurn: true }) =>
  event.type === "turn-end" || (event.type === "error" && event.endsTurn === true);

/** A harness session in a workspace directory or one of its worktrees, possibly started outside the app. */
export interface ExternalSession {
  sessionId: string;
  title: string | null;
  updatedAt: string | null;
  /** The conversation already driving this session in the app, if any. */
  conversationId: string | null;
  /** The session ran in a git worktree of the workspace, rather than its project folder. */
  inWorktree?: boolean;
  /** The profile and agent this session was listed from and continues on. */
  launch?: Launch;
}

/** One profile whose sessions could not be read while listing or searching across all profiles. */
export interface SessionSourceFailure {
  launch: Launch;
  message: string;
  problem?: HostProblem;
}

export type AdoptMode = "continue" | "fork";

/** An external session found by a search, with the line of its messages that matched. */
export interface SessionSearchHit extends ExternalSession {
  match: string | null;
}

export interface StoredEvent {
  seq: number;
  at: number;
  event: ConversationEvent;
}

export interface AskOption {
  label: string;
  description?: string;
  html?: string;
  /** The agent recommends it: marked on the canvas, and named in a spoken conversation. Several can be where several can be ticked. */
  recommended?: boolean;
}

/** One question of an ask: what the user is asked, and what they can choose from. */
export interface AskQuestion {
  question: string;
  html?: string;
  options: AskOption[];
  allowOther?: boolean;
  /** The user may tick several options; their answer lists the ones they ticked. */
  multiple?: boolean;
  /** The least width, in CSS pixels, the agent asked for each answer box. */
  optionWidth?: number;
  /** The answer is typed out of sight and goes to the agent alone: Mirador neither keeps nor shows it. */
  secret?: boolean;
}

/** What the user answered to a question that takes several: the options they ticked, and their own words beside them. */
export interface PickedSeveral {
  options: string[];
  own?: string;
}

/** What the user answered to one question: the option or their own words, and an optional note. */
export interface AskAnswerEntry {
  /** For a question that takes several, all of it on one line, to show. */
  label: string;
  /** For a question that takes several. */
  picked?: PickedSeveral;
  note?: string;
}

export type CanvasItemStatus = "shown" | "waiting" | "answered" | "cancelled";

export interface CanvasAnswer {
  /** The answer, or for several questions a short summary of all of them. */
  label: string;
  /** For a single question that takes several. */
  picked?: PickedSeveral;
  note?: string;
  /** For an ask of several questions: each answer beside its question. */
  answers?: (AskAnswerEntry & { question: string })[];
  deliveredAs: "tool-result" | "next-message";
  /** The person who gave it: in a room, who confirmed it. */
  answeredBy?: string;
}

export type CanvasItemKind = "show" | "ask" | "plugin";

/** What every canvas item carries, whatever its kind. */
/** Where a room's agent was when it made a page or question: the room message its turn answered, and the number of the room's latest message by then. */
export interface MadeInRoom {
  answering: string;
  afterSeq: number;
  /**
   * The owner prompted the agent's conversation itself while it answered that message, or the answer fills an agent's
   * form, which has no place to say who answered: either way it is the owner's alone to answer.
   */
  ownerAloneAnswers?: true;
}

export interface CanvasItemBase {
  id: string;
  conversationId: string;
  kind: CanvasItemKind;
  title: string;
  status: CanvasItemStatus;
  createdAt: number;
  madeInRoom?: MadeInRoom;
  /** When the item last changed, so a client catching up after a reconnect gets only the items that changed since. */
  updatedAt?: number;
}

export interface ShowItem extends CanvasItemBase {
  kind: "show";
  html?: string;
  /** Shown while nobody viewed the conversation, so what its first view reports goes to the agent. */
  unverified?: boolean;
  /** Errors its first view reported, which the agent hears of with the user's next message. */
  errorsForAgent?: string[];
}

/** A question the user answers from options: the one question in the item's own fields, or several in `questions`. */
export interface AskItem extends CanvasItemBase {
  kind: "ask";
  question?: string;
  /** HTML shown above the options: the explanation or mockup the question is about. */
  html?: string;
  options?: AskOption[];
  allowOther?: boolean;
  /** The user may tick several options; their answer lists the ones they ticked. */
  multiple?: boolean;
  /** The least width, in CSS pixels, the agent asked for each answer box. */
  optionWidth?: number;
  /** The answer is typed out of sight and goes to the agent alone: Mirador neither keeps nor shows it. */
  secret?: boolean;
  /** An ask of several questions, one page each; then `title` and `question` say so and name the first, for readers that know one question. */
  questions?: AskQuestion[];
  answer?: CanvasAnswer;
  /** Pages the agent showed since the user last wrote or answered, which a question carries so both are seen together. */
  shownBefore?: string[];
  /** Errors its pages reported, which the agent hears of with the answer or the user's next message. */
  errorsForAgent?: string[];
  /** Errors its pages reported that the agent has heard of, as each view of the question reports them again. */
  errorsHeard?: string[];
  /** The offer of an official plugin, cloned but not built, which Mirador installs when the user answers Install. */
  installsPluginOffer?: string;
  /** An installed plugin the agent asked to enable in this workspace, which Mirador turns on live when approved. */
  enablesWorkspacePlugin?: { workspaceId: string; plugin: string; title: string };
  /** Whether a tool call is still blocked waiting on this question's answer (true), or its answer arrives as the next message (false). */
  awaitsToolResult?: boolean;
}

/** An item a plugin's tool published; the plugin's canvas view draws it in a frame. */
export interface PluginCanvasItem extends CanvasItemBase {
  kind: "plugin";
  plugin: string;
  /** Which of the plugin's kinds of item it is. */
  type: string;
  icon: string;
  placement: PluginItemPlacement;
  /** An item in the tab: how far along it is, on the tab's toggle. */
  count?: string;
  data: unknown;
  /** The user took it out of the tab; only publishing a new one brings one back. */
  dismissed?: boolean;
  /** When the agent last changed it in place, for the tab's toggle to flash. */
  agentEditedAt?: number;
  /** What came of it, in a few words, beside its title. */
  outcome?: string;
  /** A new one takes room: full screen, or where its plugin's setting of `roomSetting` says. */
  opensWithRoom?: boolean;
  roomSetting?: string;
}

export type CanvasItem = ShowItem | AskItem | PluginCanvasItem;
