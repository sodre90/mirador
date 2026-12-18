import type { HostProblem } from "./host-problems.ts";
import { newestFirst } from "./newer-version.ts";
import { quoted } from "./quoted.ts";
/**
 * The plugin API version this Mirador speaks; a plugin.json names the one it was written for, and Mirador loads every
 * version up to its own. API 2 brought host tasks, streamed files and images in a view's message; API 3 brought canvas
 * tools and items; API 4 tells apply who made the change; API 5 lets a canvas tool message its agent and start a
 * conversation on another profile, and brings profile settings; API 6 brings a canvas plugin's own window, the
 * conversations' activity, canvas tools the user runs from the slash menu, and lets an app's view list the
 * workspace's files, read any of them, and open the app on another one; API 7 brings a canvas plugin's workspace tab,
 * whose view can start a conversation and add to the composer; API 8 lets a plugin title a conversation it starts and
 * choose its model and effort, and tells it what that conversation ran on; API 9 lets a profile setting's choices be
 * the models of the profile another of its settings chose; API 10 lets a canvas plugin stop a conversation its tool
 * started; API 11 brings a canvas plugin's background work, lists the profiles to its workspace tab, and lets a plugin
 * that says so in plugin.json start conversations of its own in a workspace; API 12 lets a canvas plugin's tool start
 * a conversation in a git worktree of its own, and tells a plugin the worktree a conversation it started works in; API
 * 13 lets a canvas plugin's actions start conversations as its tools do, lists the profiles to its tools and actions,
 * and lets its item's view open a conversation the plugin started from the item's conversation; API 14 lets a canvas
 * plugin start a conversation's worktree from a given commit, tells it the workspace a conversation works in, lets
 * its actions message a conversation it started, and tells it the tokens and cost of a conversation it started; it also
 * brings profile settings the user types or toggles, secrets among them, a canvas plugin's chips in the statusline, its
 * check of a profile's settings, the session an activity event happened in, and lets its window and background work
 * read the profiles' settings; API 15 tells a plugin the model and effort each profile sets; API 16 lets a plugin
 * delete a conversation it started, with its worktree and branch; API 17 lets a canvas plugin's workspace tab open a
 * conversation of its workspace; API 18 lets its workspace tab and background work ask a profile's agent for the models
 * and efforts it offers; API 19 lets one of a plugin's toggles be its switch for a profile; API 20 lets a typed setting
 * say a profile that has the plugin on needs it; API 21 lets an app's view read the workspace's git refs, a file as it
 * is at one of them and the files that differ from one, and hear when HEAD or the tags move; API 22 tells a canvas
 * plugin a conversation's turns, and its profile's, as Mirador recorded them, and lets it give advice on the
 * conversation's context for its context meter, with Compact now; API 23 gives each profile its id, which a workspace
 * tab and background work start conversations on and ask choices of, so a renamed profile stays theirs; API 24 lets a
 * workspace tab and background work notify the user, on this computer and on phones; API 25 reads times in plain words
 * for a canvas plugin and a workspace tab, as /remind does, with the user's morning; API 26 tells a canvas plugin the
 * model requests of a Claude Code conversation, and its profile's, each with its cache writes by how long they last, and
 * lets its advice on the context come as a promise; API 27 lets a canvas plugin report a conversation's real spend, e.g.
 * from a gateway's logs, in place of the agent's estimate; API 28 brings a canvas plugin's room tab, lets its background
 * work reach rooms where the plugin is enabled, lets a plugin that sets `postsInRooms` post messages into a room tagging
 * its agents, and tells it when a room agent's answer posts; API 29 adds recorded plan-limit samples and conversation
 * usage details to `usageHistory`, adds `keepCacheWarm` and `freeModel` to profiles and conversation kinds to turn
 * samples, and lets a plugin's window read usage overviews, profile requests, conversation details and usage stats
 * across profiles where the plugin is enabled; API 30 gives an app's view the documents the app opened before in its
 * workspace, as its state's `recentFiles`; API 31 adds `profileSettingGroups` (grouped profile settings with inline or
 * stacked layout), `choices: "all-profiles"` (including the current profile), `choices: { effortsOf }` for a profile's
 * effort levels, and `legacyId` for renaming profile settings without losing saved values; API 32 lets a plugin.json
 * name a guide, a markdown file the agent reads on demand with plugin_guide; API 33 lets an app's view say what the
 * user has selected in it, with `mirador.select`, for app_state and the messages the view sends to tell the agent;
 * API 34 lets a plugin's workspace tab or own window open a folder as a Mirador workspace with `mirador.openWorkspace`;
 * API 35 lets a workspace tab and background work keep a conversation they start in a fold of its own in the sidebar,
 * whose turn ends stay quiet, and bring one up into the workspace's list when it is worth the user's look; API 36 lets
 * a plugin.json declare `scope` (`"workspace"`, `"profile"`, or `"both"`) and `defaultWorkspaces` (`"every"` or `"chosen"`);
 * API 37 lets `guidanceFor` put tools of the plugin's straight into a conversation's tool list (`directTools`) and give a
 * line the agent hears with each message the user sends (`reminder`); API 38 lets a profile setting's `shownWhen` name a
 * choice and the value it must hold (`{ setting, is }`), a choice of two or three values ask to be drawn as a switch
 * (`display: "segmented"`), and the host module say what the settings will do (`describeSettings`); API 39 lets a
 * canvas host module export and import per-workspace plugin data through Mirador's settings transfer (`workspaceTransfer`).
 */
export const APP_PLUGIN_API = 39;

/** The first plugin API whose canvas host module may export and import per-workspace plugin data through settings transfer. */
export const PLUGIN_TRANSFER_API = 39;

/** The first plugin API whose profile settings may be shown by a choice's value, and drawn as a switch. */
export const PROFILE_SETTING_LAYOUT_API = 38;

/** The first plugin API whose canvas host module may say what its settings will do. */
export const DESCRIBE_SETTINGS_API = 38;

/** The first plugin API whose plugin.json may declare `scope` and `defaultWorkspaces`. */
export const PLUGIN_SCOPE_API = 36;

/** The first plugin API whose workspace tab and background work may keep the conversations they start in a sidebar fold. */
export const PLUGIN_FOLD_API = 35;

/** The first plugin API whose workspace tab or window may open a folder as a Mirador workspace. */
export const OPEN_WORKSPACE_PLUGIN_API = 34;

/** The first plugin API whose profile settings may declare groups, `"all-profiles"`, `{ effortsOf }`, or `legacyId`. */
export const PROFILE_SETTING_GROUPS_API = 31;

/** The first plugin API whose plugin.json may name a guide. */
export const PLUGIN_GUIDE_API = 32;

/** The first plugin API whose canvas host may report a conversation's real spend. */
export const CONVERSATION_SPEND_API = 27;

/** The first plugin API whose canvas host may have a room tab, reach rooms in background work, post in rooms, and hear room answers. */
export const ROOM_TAB_API = 28;

/**
 * The first plugin API whose profile settings may be typed or toggled, and whose canvas host may draw statusline chips,
 * check a profile's settings and read them from its window and background work.
 */
export const STATUSLINE_PLUGIN_API = 14;

/** The first plugin API whose toggle may be the plugin's switch for a profile. */
export const PLUGIN_SWITCH_API = 19;

/** The first plugin API whose typed profile setting may be required. */
export const REQUIRED_SETTING_API = 20;

/** The first plugin API whose canvas host may give advice on a conversation's context, and reads its turns. */
export const CONTEXT_HINT_API = 22;

/** The first plugin API whose canvas host may work in the background, and whose plugin.json may say it starts conversations. */
export const STARTS_CONVERSATIONS_PLUGIN_API = 11;

/** The first plugin API that starts conversations on a profile's id, and asks choices of it, where earlier ones took its name. */
export const PROFILE_ID_PLUGIN_API = 23;

/** The first plugin API whose canvas host may have a workspace tab. */
export const WORKSPACE_TAB_API = 7;

/** The first plugin API whose plugin.json may have a canvas part. */
export const CANVAS_PLUGIN_API = 3;

/** The first plugin API whose plugin.json may have profile settings. */
export const PROFILE_SETTINGS_PLUGIN_API = 5;

/** The first plugin API whose canvas host may have a window and hear activity. */
export const PLUGIN_WINDOW_API = 6;

/** The first plugin API whose canvas tools may be slash commands. */
export const PLUGIN_COMMAND_API = 6;

/**
 * A plugin's plugin.json. A plugin brings an app, a document that the agent and the user change together; canvas tools
 * and the items they show; or both.
 */
export interface PluginManifest {
  name: string;
  title: string;
  /**
   * The plugin's release as x.y.z, which its repo tags v<version>; required of every plugin but those that come with
   * Mirador, which carry Mirador's version.
   */
  version?: string;
  api: number;
  app?: {
    /** The module, relative to the plugin's folder, whose exports are the plugin's AppHost. */
    host: string;
    /** One ES module, relative to the plugin's folder, that draws the app in a canvas frame with `window.mirador`. */
    view: string;
  };
  canvas?: {
    /** The module, relative to the plugin's folder, whose exports are the plugin's CanvasHost; it may be the app's host module too. */
    host: string;
    /** One ES module, relative to the plugin's folder, that draws the plugin's canvas items in a canvas frame with `window.mirador`. */
    view: string;
  };
  /**
   * A shell command that builds the plugin in its folder, e.g. "bun install && bun run build". Mirador runs it after
   * cloning the plugin's repo and after each update, with the Bun it runs on first on the PATH.
   */
  build?: string;
  /** What the user can set for the plugin, listed under it in Settings. */
  settings?: PluginSetting[];
  /** What the user can set for the plugin per profile, in the Profiles dialog; plugin API 5 brought them. */
  profileSettings?: PluginProfileSetting[];
  /** Named groups for organizing a plugin's `profileSettings`, e.g. delegation roles; plugin API 31 brought them. */
  profileSettingGroups?: PluginProfileSettingGroup[];
  /**
   * The plugin tells the conversation whose tool started a conversation how that conversation's first turn ended, with
   * `replied`'s `prompt`, so Mirador doesn't notify the user of that turn's end. Any api may name it: an older Mirador
   * ignores it and notifies as usual.
   */
  tellsCaller?: boolean;
  /**
   * The plugin starts conversations of its own in a workspace, from its background work or its workspace tab, such as a
   * routine that runs on a schedule; without it, `startConversation` there throws. Plugin API 11 brought it.
   */
  startsConversations?: boolean;
  /**
   * The plugin posts messages of its own in a room where it is enabled, from its background work or its room tab, such
   * as a routine that runs on a schedule; without it, `postMessage` there throws. Plugin API 28 brought it.
   */
  postsInRooms?: boolean;
  /**
   * A markdown file, relative to the plugin's folder, on how to work with the plugin, at whatever length that takes: for
   * an app, its working method, its document's format and the operations it takes. The agent reads it on demand with
   * plugin_guide({ plugin }), so it costs nothing until then; an app's app_open and app_state point to it, and a canvas
   * plugin's guidance line or tool descriptions should. Plugin API 32 brought it.
   */
  guide?: string;
  /**
   * Where the plugin can be turned on or off: `"workspace"` (workspace Plugins menu only; hidden from Profiles),
   * `"profile"` (Profiles only; hidden from Workspace Plugins), or `"both"`. Plugin API 36 brought it.
   */
  scope?: PluginScope;
  /**
   * For a workspace-scoped (or `"both"`) plugin: whether it starts enabled in `"every"` workspace or only in `"chosen"`
   * workspaces until the user changes its default in Mirador. Plugin API 36 brought it.
   */
  defaultWorkspaces?: WorkspacePluginDefault;
  /** An SVG file, relative to the plugin's folder, that stands for the plugin in Plugins…; a bad one leaves its monogram. */
  icon?: string;
  /** What the plugin does, in a sentence or a few, for its page in Plugins…; it shows instead of the catalog's once installed. */
  description?: string;
  /** A line on what it does, for its tile in Plugins…, up to 120 characters; it shows instead of the catalog's once installed. */
  tagline?: string;
  /** Pictures of the plugin at work, for its page in Plugins…; once installed they show instead of the catalog's. */
  screenshots?: PluginManifestPicture[];
}

/** A picture in the plugin's folder, a PNG, JPEG, GIF or WebP file, with what it shows; any other file is left out. */
export interface PluginManifestPicture {
  /** Relative to the plugin's folder, which it may not leave. */
  path: string;
  caption: string;
}

/**
 * What a plugin's host code exports. Mirador calls it in its own process: every call is guarded, and an error a call
 * throws is shown to whoever made the change, so its message should say what is wrong and what would work.
 */
export interface AppHost<Document = unknown> {
  /** Reads the document's file, bringing an older format up to date. */
  parse(text: string): Document;
  serialize(document: Document): string;
  /**
   * Applies one operation, made by the author, so a plugin can keep an operation for the user alone. The inverse is the
   * operation that undoes it; touched names what it changed, for the view to show.
   */
  apply(document: Document, operation: unknown, author: AppAuthor): { document: Document; inverse: unknown; summary: string; touched?: string[] };
  /** The document in words, for the agent. */
  describe(document: Document): string;
  /**
   * The document for a file the app edits rather than one of its own, both relative to the workspace, as a video editor keeps
   * clip.media.json for clip.mp4; null for the app's own document. With it, app_open takes the edited file itself.
   */
  documentFor?(file: string): string | null;
  /** A new document, for opening the app on a file that doesn't exist yet; `openedFile`, relative to the document's folder, is the file app_open was given for it through documentFor. */
  create?(openedFile?: string): Document;
  /** Longer work than an operation, such as rendering a video, by name: the agent runs one with app_run, the view with `mirador.run`. */
  tasks?: Record<string, AppTask<Document>>;
}

/** Runs outside the queue of operations, one task at a time for each document; whatever it throws is its problem, shown to whoever ran it. */
export interface AppTask<Document = unknown> {
  /** What it does, in a few words, for the agent and the view. */
  title: string;
  /** Resolves to a summary of what it did, for whoever ran it. */
  run(context: AppTaskContext<Document>): Promise<string>;
}

export interface AppTaskContext<Document = unknown> {
  /** The document as it was when the task started. */
  document: Document;
  /** The absolute path of a file in the folder of the document, or below it, which may not exist yet; a path that leads out of the folder throws. */
  file(path: string): string;
  documentFolder: string;
  workspaceFolder: string;
  pluginFolder: string;
  /** Who ran the task, for the operations it applies. */
  author: AppAuthor;
  /** Applies an operation as `apply` does, in turn with the others, as made by whoever ran the task. */
  apply(operation: unknown): Promise<AppChange>;
  /** How far along it is, from 0 to 1, or null when it can't tell; the views show it. */
  progress(done: number | null, text?: string): void;
  /** Aborted when the user stops the task, the app closes or Mirador stops. */
  signal: AbortSignal;
}

/** The latest task run on a document, as its views show it. */
export interface AppTaskState {
  name: string;
  title: string;
  runId: number;
  state: "running" | "done" | "failed" | "stopped";
  author: AppAuthor;
  done: number | null;
  text: string | null;
  /** What the task said it did, once done. */
  summary: string | null;
  problem: string | null;
  startedAt: number;
  endedAt: number | null;
}

export type AppAuthor =
  | { kind: "agent"; conversationId: string; turnSeq: number | null }
  | { kind: "you" }
  | { kind: "outside" };

export interface AppChange {
  seq: number;
  author: AppAuthor;
  summary: string;
  touched: string[];
  at: number;
  /** The user took it back with undo, and can redo it until the document changes again. */
  undone?: true;
}

/** How many of a document's latest changes its state carries for the history. */
export const APP_HISTORY_SHOWN = 50;

/** One line of a document's history: a change, or the changes an agent made one after another in one turn. */
export interface AppHistoryEntry<Change extends AppChange = AppChange> {
  changes: Change[];
  undone: boolean;
}

const madeInOneTurn = (one: AppAuthor, other: AppAuthor) =>
  one.kind === "agent" && other.kind === "agent" && one.conversationId === other.conversationId && one.turnSeq === other.turnSeq;

/** A document's changes as its history lists them, the oldest first. */
export function appHistoryEntries<Change extends AppChange>(changes: readonly Change[]): AppHistoryEntry<Change>[] {
  const entries: AppHistoryEntry<Change>[] = [];
  for (const change of changes) {
    const latest = entries.at(-1);
    const undone = change.undone === true;
    if (latest && latest.undone === undone && madeInOneTurn(latest.changes[0]!.author, change.author)) latest.changes.push(change);
    else entries.push({ changes: [change], undone });
  }
  return entries;
}

/** The entry undo takes back: the latest one still in the document. */
export const undoableEntry = <Change extends AppChange>(entries: readonly AppHistoryEntry<Change>[]) => entries.findLast(({ undone }) => !undone);

/** The entry redo brings back: the one taken back last. */
export const redoableEntry = <Change extends AppChange>(entries: readonly AppHistoryEntry<Change>[]) => entries.find(({ undone }) => undone);

/** An app the owner installed, and where its view's code is served on the canvas assets origin. */
export interface InstalledApp {
  name: string;
  title: string;
  viewPath: string;
  /** Whether the app plugin is switched per workspace, per profile, or both; omitted by older hosts (treated as "workspace"). */
  scope?: PluginScope;
}

/**
 * One conversation's open app, on one document of its workspace: the app's tab shows there and nowhere else. Another
 * conversation of the same workspace may have the same file open, which is the same document, or a file of its own.
 */
export interface OpenApp {
  /** The conversation whose canvas shows this document in the app's tab. */
  conversationId: string;
  /** The open document, which every conversation holding this file shares. */
  documentId: string;
  workspaceId: string;
  app: string;
  title: string;
  file: string;
  /**
   * When this conversation's agent last opened the app with app_open or ran one of its tasks with app_run, whose canvas
   * brings its tab forward, even on the file already open. Missing until it does, and for a document it took up itself.
   */
  shownAt?: number;
  /** This conversation's user picked the file in the app's view, which brings no tab forward anywhere. */
  openedInView?: true;
}

/** What a view shows: sent to the pages that have the document open, on every change. */
export interface AppDocumentState {
  /** The open document's id, which its views name it by. */
  documentId: string;
  workspaceId: string;
  app: string;
  /** The document's file, relative to the workspace. Missing from hosts before plugin API 6. */
  file?: string;
  /**
   * Counts, per workspace, the times its files may have changed: after a task ends, after an agent's turn and after an
   * open. A view's onFiles fires when it moves. Missing from hosts before plugin API 6.
   */
  filesChange?: number;
  /** Counts, per workspace, the times HEAD or its tags may have moved, once a view asked for its refs. A view's onGitChange fires when it moves. Missing from hosts before plugin API 21. */
  gitChange?: number;
  document: unknown;
  /**
   * The latest change that wasn't taken back. When an agent made it, a view highlights what its `touched` names, and Mirador says over the view
   * for a while what the agent did.
   */
  lastChange: AppChange | null;
  /** The latest changes, the oldest first, with those the user took back, for the app tab's history. */
  history: AppChange[];
  /** Why the file's content isn't shown: it stopped parsing after an edit made outside Mirador, or the file can't be reached. */
  problem: string | null;
  /** Set when the problem is with reaching the file rather than with what it holds; its content is then the last read. */
  fileProblem?: FileProblem;
  task: AppTaskState | null;
  /**
   * The documents the app opened in this workspace that are still there, the one opened last first, this one among them:
   * a view offers them to open again with `mirador.open`. Missing from hosts before plugin API 30.
   */
  recentFiles?: AppRecentFile[];
}

/** A document's file deleted or moved outside Mirador, or one it can't read anymore. */
export type FileProblem = "gone" | "unreadable";

/** A document an app opened in a workspace, by its file, relative to the workspace, and when it was last opened. */
export interface AppRecentFile {
  file: string;
  openedAt: number;
}

/** How many of the documents an app opened in a workspace Mirador remembers. */
export const APP_RECENT_FILES = 20;

/**
 * Where a plugin's folder came from: a git clone (its remote shown without credentials), a
 * link to a folder elsewhere, or a plain folder. A clone follows its branch, or, when it was cloned at a release's tag,
 * the releases.
 */
export type PluginSource =
  | { kind: "git"; remote: string | null; branch: string | null; release: string | null; commit: string; subject: string }
  | { kind: "linked"; target: string }
  | { kind: "folder" };

/** A folder in the plugins folder that holds a plugin.json, as the Plugins settings list it. */
export interface PluginInfo {
  folder: string;
  /** From its plugin.json, while that can be read. */
  name: string | null;
  title: string | null;
  version: string | null;
  source: PluginSource;
  /** Why it didn't load when Mirador started; null when it did. */
  problem: string | null;
  problemAbout?: HostProblem;
  /** Added or updated since Mirador started, which loads it as it is now only at its next start. */
  waitsForRestart: boolean;
  /** What its plugin.json brings; missing from a host older than it. */
  kinds?: PluginKind[];
  /** The canvas tools it gave the agent when Mirador started; none while it waits for a restart. Missing from a host older than it. */
  tools?: PluginTool[];
  /** The SVG its plugin.json names as its icon, when that is a small SVG file inside its folder. */
  icon?: string | null;
  /** Whether a release the host finds for it may go in without asking, once the plugin update mode isn't "ask". */
  updatesByItself: boolean;
  /** Whether it comes from an official plugin's repo under that plugin's name. Missing from a host older than this check. */
  official?: boolean;
  /** Its plugin.json's own description and tagline, null when it has none or they aren't text it can show. */
  description: string | null;
  tagline: string | null;
  /** The pictures its plugin.json lists that are images inside its folder, each at the host's URL for it. */
  screenshots: PluginScreenshot[];
  /** Why the catalog revoked the release in its folder, which Mirador doesn't load; null when it didn't. Missing from a host older than revocations. */
  revokedBecause?: string | null;
}

export type PluginKind = "app" | "canvas";

export interface PluginTool {
  name: string;
  description: string;
}

/** An official plugin, as the catalog of Mirador's plugins lists it. */
export interface CatalogPlugin {
  name: string;
  title: string;
  description: string;
  /** When an agent should offer it, completing "Recommend it when …". */
  recommendWhen: string;
  /** What git clones, which the catalog's README asks to be an https URL anyone can clone. */
  repo: string;
  /** Former repo addresses this plugin moved from, so existing installs stay official and move to `repo` on their next check or update. */
  previousRepos?: string[];
  /** The release Mirador installs and updates the plugin to, the newest the catalog's maintainer read that runs on this Mirador: never a newer tag. */
  release: string;
  /** The commit the release's tag pointed at when it was read; a clone at any other is refused, as the tag moved since. */
  commit: string;
  /** The plugin API the release needs; an entry without it is found out once cloned. */
  api?: number;
  /** The plugin's icon, as SVG text. */
  icon?: string;
  /** A line on what it does, for its tile; the description stands in without one. */
  tagline?: string;
  /** What its plugin.json brings, for the badges of a plugin not installed yet. */
  kinds?: PluginKind[];
  /** Pictures of the plugin at work, shown on its page in Plugins…. */
  screenshots?: PluginScreenshot[];
}

export interface PluginScreenshot {
  /** From the catalog, an https URL, as a raw file of the plugin's repo at its pinned commit; from an installed plugin, the host's URL for the file. */
  url: string;
  caption: string;
}

/** The most of an icon's SVG Mirador takes, from a plugin's folder or the catalog. */
export const MAX_PLUGIN_ICON_BYTES = 64 * 1024;

export const isPluginIcon = (svg: unknown): svg is string => typeof svg === "string" && svg.length <= MAX_PLUGIN_ICON_BYTES && /^\s*(<\?xml[^>]*>\s*)?<svg[\s>]/.test(svg);

const isScreenshot = (value: unknown): value is PluginScreenshot => {
  const { url, caption } = (typeof value === "object" && value !== null ? value : {}) as Partial<PluginScreenshot>;
  return typeof url === "string" && url.startsWith("https://") && typeof caption === "string";
};

const MAX_TAGLINE_LENGTH = 120;

/** A tagline a tile can show, from the catalog or a plugin's plugin.json. */
export const isTagline = (tagline: unknown): tagline is string => typeof tagline === "string" && tagline.trim() !== "" && tagline.length <= MAX_TAGLINE_LENGTH;

const PLUGIN_KINDS: readonly PluginKind[] = ["app", "canvas"];

const isPluginApi = (api: unknown): api is number => typeof api === "number" && Number.isInteger(api) && api >= 1;

const runsWithinApi = ({ api }: Pick<CatalogPlugin, "api">, maxApi: number) => !isPluginApi(api) || api <= maxApi;

/** Whether this Mirador speaks the plugin API the release needs. */
export const runsOnThisMirador = (plugin: Pick<CatalogPlugin, "api">) => runsWithinApi(plugin, APP_PLUGIN_API);

const CATALOG_RELEASE_FIELDS = ["release", "commit", "api", "description", "tagline", "kinds", "icon", "screenshots"] as const;

/** A release the catalog's maintainer read before the entry's own, for Miradors whose plugin API is too old for that one; a field it leaves out is the entry's. */
type OlderCatalogRelease = Pick<CatalogPlugin, "release" | "commit"> & { api: number } & Partial<Pick<CatalogPlugin, (typeof CATALOG_RELEASE_FIELDS)[number]>>;

function isOlderCatalogRelease(value: unknown): value is OlderCatalogRelease {
  const { release, commit, api, description } = (value ?? {}) as Partial<OlderCatalogRelease>;
  return isPluginVersion(release) && isCommit(commit) && isPluginApi(api) && (description === undefined || (typeof description === "string" && description !== ""));
}

/** The entry at its newest release that runs on this Mirador, as that release describes itself; at its own release when none does. */
function atNewestThatRuns({ older, ...entry }: CatalogPlugin & { older?: unknown }, maxApi = APP_PLUGIN_API): CatalogPlugin {
  if (runsWithinApi(entry, maxApi) || !Array.isArray(older)) return entry;
  const [newest] = older
    .filter(isOlderCatalogRelease)
    .filter((release) => runsWithinApi(release, maxApi))
    .sort((one, other) => newestFirst(one.release, other.release));
  if (!newest) return entry;
  return { ...entry, ...Object.fromEntries(CATALOG_RELEASE_FIELDS.flatMap((field) => (newest[field] === undefined ? [] : [[field, newest[field]]]))) };
}

const withoutOlder = ({ older: _older, ...entry }: CatalogPlugin & { older?: unknown }): CatalogPlugin => entry;

const isRepoAddress = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";

/** A catalog entry with only the extras this Mirador can show: a bad icon, picture, tagline, kind, former repo or plugin API is left out, not the plugin. */
function withShowableExtras({ icon, screenshots, tagline, kinds, api, previousRepos, ...plugin }: CatalogPlugin): CatalogPlugin {
  const showable = Array.isArray(screenshots) ? screenshots.filter(isScreenshot) : [];
  const knownKinds = Array.isArray(kinds) ? PLUGIN_KINDS.filter((kind) => kinds.includes(kind)) : [];
  const formerRepos = Array.isArray(previousRepos) ? previousRepos.filter(isRepoAddress) : [];
  return {
    ...plugin,
    ...(formerRepos.length > 0 ? { previousRepos: formerRepos } : {}),
    ...(isPluginIcon(icon) ? { icon } : {}),
    ...(showable.length > 0 ? { screenshots: showable } : {}),
    ...(isTagline(tagline) ? { tagline } : {}),
    ...(knownKinds.length > 0 ? { kinds: knownKinds } : {}),
    ...(isPluginApi(api) ? { api } : {}),
  };
}

function isCatalogPlugin(value: unknown): value is CatalogPlugin {
  if (typeof value !== "object" || value === null) return false;
  const { name, title, description, recommendWhen, repo, release, commit } = value as Partial<CatalogPlugin>;
  return (
    typeof name === "string" &&
    /^[a-z0-9][a-z0-9-]*$/.test(name) &&
    [title, description, recommendWhen].every((text) => typeof text === "string" && text !== "") &&
    typeof repo === "string" &&
    repo !== "" &&
    isPluginVersion(release) &&
    isCommit(commit)
  );
}

/** A release the catalog pulled back, by its commit, with why, in words for the plugin's users. */
export interface RevokedRelease {
  commit: string;
  reason: string;
}

/** A plugin Mirador runs from its start at a release the catalog revoked since, until a restart stops it. */
export interface RevokedPlugin {
  folder: string;
  title: string;
  reason: string;
}

const asRevokedRelease = (value: unknown): RevokedRelease[] => {
  const { commit, reason } = (value ?? {}) as Partial<RevokedRelease>;
  const lowerCaseCommit = typeof commit === "string" ? commit.toLowerCase() : null;
  return isCommit(lowerCaseCommit) && typeof reason === "string" && reason.trim() !== "" ? [{ commit: lowerCaseCommit, reason }] : [];
};

/** The releases the catalog revokes, leaving out entries this Mirador can't read; none from a catalog that lists none. */
export function revokedReleasesOf(catalog: unknown): RevokedRelease[] {
  const revoked = (catalog as { revoked?: unknown } | null)?.revoked;
  return Array.isArray(revoked) ? revoked.flatMap(asRevokedRelease) : [];
}

/** A full commit id, as a pin names it: an abbreviated one could match another commit. */
export const isCommit = (commit: unknown): commit is string => typeof commit === "string" && /^[0-9a-f]{40}$/.test(commit);

/** The catalog's plugins, each at its newest release that runs on this Mirador, leaving out entries this Mirador can't read, as a newer catalog may have. */
export function catalogPluginsOf(catalog: unknown, maxApi = APP_PLUGIN_API): CatalogPlugin[] | null {
  const plugins = (catalog as { plugins?: unknown } | null)?.plugins;
  return Array.isArray(plugins) ? plugins.filter(isCatalogPlugin).map((entry) => atNewestThatRuns(entry, maxApi)).map(withShowableExtras) : null;
}

/** The catalog's plugins at each entry's newest release, before falling back to `older` for this Mirador's plugin API. */
export function latestCatalogPluginsOf(catalog: unknown): CatalogPlugin[] | null {
  const plugins = (catalog as { plugins?: unknown } | null)?.plugins;
  return Array.isArray(plugins) ? plugins.filter(isCatalogPlugin).map(withoutOlder).map(withShowableExtras) : null;
}

/** A commit an update would bring. */
export interface PluginCommit {
  commit: string;
  subject: string;
}

/** What updating a plugin would bring, of what runs on this Mirador: a newer release, for a plugin that follows releases, and its commits, newest first. */
export interface PluginNews {
  release: string | null;
  commits: PluginCommit[];
  /** The release is the catalog's pin, no newer than the installed one, which the catalog revoked. */
  rollsBack: boolean;
}

/**
 * A plugin's repo, cloned but not built, for the user to agree to before any of its code runs: what installing it, or
 * updating to it, brings. Only the user's consent builds and installs it, by its id.
 */
export interface PluginOffer {
  id: string;
  name: string;
  title: string;
  version: string;
  /** Shown without credentials. */
  remote: string;
  branch: string | null;
  release: string | null;
  commit: string;
  subject: string;
  /** Runs as soon as the user agrees, with their permissions. */
  build: string | null;
  /** The modules that run inside Mirador with the user's permissions, by the part they serve. */
  hostCode: { part: "app" | "canvas"; file: string }[];
  /** For an update: the plugin's folder, and the commits it doesn't have yet, newest first. */
  replaces: { folder: string; commits: PluginCommit[] } | null;
}

/** Where the offer's code comes from: its repo, release or branch, and commit. */
export const offerSource = ({ remote, release, branch, commit, subject }: PluginOffer) =>
  [remote, release ? `release ${release}` : (branch ?? "default branch"), `${commit.slice(0, 12)} ${subject}`].join(" · ");

/** What of the offer's code runs, and when, a sentence each. */
export const offerRuns = ({ build, hostCode }: PluginOffer) => [
  build ? `Its build command, ${build}, runs as soon as you agree, with your permissions.` : "It has no build command.",
  ...hostCode.map(({ part, file }) => `${file}, the host code of its ${part === "app" ? "app" : "canvas tools"}, runs inside Mirador with your permissions from its next start.`),
];

/** A plugin from a git repo with news, as Mirador found by itself. */
export interface PluginUpdate extends PluginNews {
  folder: string;
  title: string;
  /** The plugin's commit when it was found: once it is updated past it, this is no longer news. */
  from: string;
  /** Cloned and built, waiting in the ready folder to go in at a start the plugin update mode says. */
  ready: boolean;
  /** When ready in "with-mirador" mode, goes in at the next restart to catch up with the Mirador update that just started. */
  appliesAtNextStart?: boolean;
  /** Why it waits for the user instead; null when it is ready, being prepared, or the mode is "ask". */
  heldBack: PluginUpdateHeldBack | null;
}

/** When plugin updates the host found go in without asking. */
export type PluginUpdateMode = "ask" | "with-mirador" | "any-restart";
export const isPluginUpdateMode = (value: unknown): value is PluginUpdateMode => value === "ask" || value === "with-mirador" || value === "any-restart";
/** Why a found update waits for the user instead of going in by itself. */
export type PluginUpdateHeldBack =
  | "not-a-release"
  | "build-changed"
  | "host-code-changed"
  | "remote-changed"
  | "uncommitted-changes"
  | "build-failed"
  | "undone"
  | "didnt-load"
  | "renamed"
  | "unreadable-manifest";
/** Why an update that went in was taken back out: the user undid it, or it didn't load. */
export type TakenBackBecause = "undone" | "didnt-load";
/** An update the host put in, or took back out, as it started. */
export interface AppliedPluginUpdate {
  folder: string;
  title: string;
  from: string | null;
  to: string;
  restoredBecause: string | null;
  /** The user undid it since: the plugin it replaced is back from the next start. */
  undone?: boolean;
}

/** What an app's view keeps in a workspace, as its localStorage: text by key. */
export type AppStorageItems = Record<string, string>;

/** How much an app's view may keep in a workspace, counted as localStorage counts it: the characters of its keys and values. */
export const APP_STORAGE_CHARACTERS = 1024 * 1024;

export const storageCharacters = (items: AppStorageItems) => Object.entries(items).reduce((sum, [key, value]) => sum + key.length + value.length, 0);

export const appKey = ({ workspaceId, app }: { workspaceId: string; app: string }) => `${workspaceId}/${app}`;

const appPath = ({ workspaceId, app }: { workspaceId: string; app: string }) => `/workspaces/${encodeURIComponent(workspaceId)}/apps/${encodeURIComponent(app)}`;

/**
 * The document an app's view shows, which its page and device ask about. The host gives a document its id when it opens
 * one, so two names of one file, as through a link, are the same document under either.
 */
export interface AppViewTarget {
  workspaceId: string;
  app: string;
  documentId: string;
}

const documentParam = ({ documentId }: { documentId: string }) => `&document=${encodeURIComponent(documentId)}`;

/** Where the host serves a file of the workspace to an app's view in signed-in pages and devices, `path` named from the document's folder. */
export const appFileUrl = (view: AppViewTarget, path: string) => `${appPath(view)}/file?path=${encodeURIComponent(path)}${documentParam(view)}`;

/** Where signed-in pages and devices ask for an address the view can stream a file of the workspace from; POST, answered with an AppMediaGrant. */
export const appMediaGrantUrl = (view: AppViewTarget, path: string) => `${appPath(view)}/media?path=${encodeURIComponent(path)}${documentParam(view)}`;

/** Where an app's view lists the workspace's files; GET, answered with AppWorkspaceFiles. */
export const appFilesUrl = (view: AppViewTarget) => `${appPath(view)}/files?${documentParam(view).slice(1)}`;

/**
 * Where an app's view opens the app on another file of the workspace, as app_open does: the conversation's own document
 * moves, and no other conversation's tab follows it; POST.
 */
export const appOpenUrl = (view: { workspaceId: string; app: string; conversationId: string }, file: string) =>
  `${appPath(view)}/open?file=${encodeURIComponent(file)}&conversation=${encodeURIComponent(view.conversationId)}`;

/**
 * The workspace's files, relative to it with /: in a repository those git tracks and the untracked ones it doesn't
 * ignore, elsewhere every file but the folders tools keep their state in. A long list stops, and says so.
 */
export interface AppWorkspaceFiles {
  files: string[];
  truncated: boolean;
}

/** Where an app's view reads the workspace's git refs; GET, answered with AppGitRefs, or null outside a repository. */
export const appGitRefsUrl = (view: AppViewTarget) => `${appPath(view)}/git/refs?${documentParam(view).slice(1)}`;

/** Where an app's view reads a file of the workspace, named from it, as it is at a git ref; GET, answered with the file, or 404 when it isn't there. */
export const appGitFileUrl = (view: AppViewTarget, ref: string, path: string) =>
  `${appPath(view)}/git/file?ref=${encodeURIComponent(ref)}&path=${encodeURIComponent(path)}${documentParam(view)}`;

/** Where an app's view lists the workspace's files that differ from a git ref; GET, answered with a string[]. */
export const appGitChangedUrl = (view: AppViewTarget, ref: string) => `${appPath(view)}/git/changed?ref=${encodeURIComponent(ref)}${documentParam(view)}`;

/** A repository's HEAD and tags, as an app's view reads them. */
export interface AppGitRefs {
  /** The commit HEAD names (its SHA); null in a repository with no commits yet. */
  head: string | null;
  /** Newest first. `date` is the tag's date, or its commit's for a lightweight tag, in ISO 8601. */
  tags: { name: string; commit: string; date: string }[];
}

/** Where the canvas assets serve streamed files, so the canvas pages' policy lets media and images load from there. */
export const APP_MEDIA_PATH = "/media/";

/** The path on the canvas assets an app's view streams one file from, in ranges, for as long as the app stays open. */
export interface AppMediaGrant {
  path: string;
}

/** How many images one message from an app's view may carry. */
export const MAX_APP_PROMPT_IMAGES = 4;

/** The most of a selection, in characters, that reaches the agent. */
export const MAX_APP_SELECTION = 4000;

/**
 * What the user has selected in an app's view, in the app's own words for the agent, such as "group living and shape
 * s12", as the view reported it: null for nothing selected, and for anything that isn't text.
 */
export function appSelectionFrom(reported: unknown): string | null {
  if (typeof reported !== "string" || !reported.trim()) return null;
  const selection = reported.trim();
  return selection.length > MAX_APP_SELECTION ? `${selection.slice(0, MAX_APP_SELECTION - 1)}…` : selection;
}

/**
 * The user's message from an app's view: it names the app and its file, and quotes what the user has selected there, so
 * the agent knows what it is about. A selection reads as a mark on a canvas page does (shared/page-marks.ts).
 */
export function appPromptText({ title, file }: OpenApp, text: string, selection: string | null = null) {
  const tools = "(app_state reads it, apply changes it)";
  if (selection === null) return `About ${file}, open in ${title} ${tools}:\n\n${text.trim()}`;
  return `About this selection in ${file}, open in ${title} ${tools}:\n\n${quoted(selection)}\n\n${text.trim()}`;
}

const isHostAndView = (part: unknown) =>
  typeof part === "object" && part !== null && typeof (part as { host?: unknown }).host === "string" && typeof (part as { view?: unknown }).view === "string";

/** A setting a plugin declares in its plugin.json: one of a few choices, stored by Mirador and the same in every browser. */
export interface PluginSetting {
  id: string;
  label: string;
  /** A sentence on what it does, its tooltip in Settings. */
  hint?: string;
  choices: { value: string; label: string }[];
  default: string;
}

/** The models the agent of a profile offers: the profile chosen in the plugin's profile setting of this id, whose choices are profiles. */
export interface ModelsOfProfileSetting {
  modelsOf: string;
}

/** The effort levels the agent of a profile offers: the profile chosen in the plugin's profile setting of this id. Plugin API 31 brought them. */
export interface EffortsOfProfileSetting {
  effortsOf: string;
  /** Optional sibling model setting id whose profile matches `effortsOf`. */
  modelOf?: string;
}

export type PluginProfileSettingGroupLayout = "stack" | "inline";

/** A named section of a plugin's profile settings, shown together in Profiles and a conversation's settings. Plugin API 31 brought them. */
export interface PluginProfileSettingGroup {
  id: string;
  label: string;
  hint?: string;
  layout?: PluginProfileSettingGroupLayout;
}

/** A choice of the plugin's with fixed choices, and the value it must hold for a setting to show. Plugin API 38 brought it. */
export interface ShownWhenChoice {
  setting: string;
  is: string;
}

interface ProfileSettingBasics {
  id: string;
  label: string;
  /** A sentence on what it does, shown under the setting in the Profiles dialog. */
  hint?: string;
  /**
   * The id of one of the plugin's toggles: the setting shows only while that toggle is on (plugin API 14); or a choice
   * with fixed choices and one of its values, as `{ setting, is }`: the setting shows only while that choice holds it
   * (plugin API 38).
   */
  shownWhen?: string | ShownWhenChoice;
  /** The id of one of the plugin's `profileSettingGroups`: settings sharing a group render together. Plugin API 31 brought it. */
  group?: string;
  /** An earlier setting id this setting replaced: saved values under `legacyId` still read until overwritten. Plugin API 31 brought it. */
  legacyId?: string;
}

/**
 * What a profile can set for a plugin: one of its choices; with `choices: "profiles"`, another profile by its id, or
 * none as ""; with `choices: "all-profiles"`, any profile including the current one; with `choices: { modelsOf }`, a
 * model of the profile another setting chose, by the id its agent gives it, or the agent's own as ""; or with
 * `choices: { effortsOf }`, an effort level of that profile's agent. Profiles, models and efforts have "" as their
 * default. Plugin API 9 brought the models; API 31 brought `"all-profiles"` and `{ effortsOf }`. A conversation can
 * choose these for itself in its header, over its profile's.
 */
export interface PluginChoiceProfileSetting extends ProfileSettingBasics {
  kind?: undefined;
  choices: { value: string; label: string }[] | "profiles" | "all-profiles" | ModelsOfProfileSetting | EffortsOfProfileSetting;
  default: string;
  /** Two or three fixed choices drawn side by side as a switch, in place of a menu. Plugin API 38 brought it. */
  display?: "segmented";
}

/**
 * Text the user types for a profile, such as a URL; a secret, such as an access key, shows masked and reaches only the
 * pages that edit profiles, as the profile's environment does. A value written as $NAME reads that variable of the
 * profile's environment, and an empty one the variable `fallsBackTo` names, if any; the plugin gets the value read.
 * Plugin API 14 brought them.
 */
export interface PluginTextProfileSetting extends ProfileSettingBasics {
  kind: "text" | "secret";
  /** What the empty field shows; one whose `fallsBackTo` the Launch environment sets shows that value, masked for a secret. */
  placeholder?: string;
  /** A variable of the profile's environment the setting reads while it is empty, e.g. ANTHROPIC_BASE_URL. */
  fallsBackTo?: string;
  default?: "";
  /**
   * A profile that has the plugin on needs it, while the setting shows: the Profiles dialog says the plugin needs setup
   * until the field holds a value or its Launch environment sets the variable it reads. Plugin API 20 brought it.
   */
  required?: true;
}

/** On or off for a profile, as "on" and "off". Plugin API 14 brought it. */
export interface PluginToggleProfileSetting extends ProfileSettingBasics {
  kind: "toggle";
  default: ToggleValue;
  /**
   * The plugin's switch for a profile: the Profiles dialog shows it as the plugin's own switch, and while it is off the
   * profile's conversations get nothing of the plugin, as when the profile turns the plugin off. At most one toggle of a
   * plugin, shown by no other toggle. Plugin API 19 brought it.
   */
  switchesPlugin?: true;
}

export type ToggleValue = "on" | "off";

export type PluginProfileSetting = PluginChoiceProfileSetting | PluginTextProfileSetting | PluginToggleProfileSetting;

/** Only a setting with choices can be chosen for one conversation, over its profile's. */
export const isChoiceSetting = (setting: PluginProfileSetting): setting is PluginChoiceProfileSetting => setting.kind === undefined;

export const isTextSetting = (setting: PluginProfileSetting): setting is PluginTextProfileSetting => setting.kind === "text" || setting.kind === "secret";

/** The profile settings each loaded plugin declares and doesn't keep secret, by plugin name: all a page that doesn't edit profiles sees of them. */
export type ShownProfileSettings = Record<string, string[]>;

/**
 * The profile's plugin settings for a page that doesn't edit profiles: only those a loaded plugin declares as not
 * secret, so what a plugin that is gone, failed to load or renamed a setting kept stays on this computer.
 */
export function withoutSecrets(pluginSettings: Record<string, Record<string, string>> | undefined, shown: ShownProfileSettings) {
  if (!pluginSettings) return pluginSettings;
  return Object.fromEntries(
    Object.entries(pluginSettings).flatMap(([plugin, values]) => {
      const shownIds = shown[plugin];
      return shownIds ? [[plugin, Object.fromEntries(Object.entries(values).filter(([id]) => shownIds.includes(id)))]] : [];
    }),
  );
}

const ENVIRONMENT_REFERENCE = /^\$([A-Za-z_][A-Za-z0-9_]*)$/;

/** The variable of the environment a typed setting's value reads: the one $NAME names, or while empty what `fallsBackTo` names; none for text typed out. */
export const variableReadBy = ({ fallsBackTo }: PluginTextProfileSetting, value: string): string | undefined =>
  value.trim().match(ENVIRONMENT_REFERENCE)?.[1] ?? (value.trim() === "" ? fallsBackTo : undefined);

/** A typed setting's value as its plugin reads it: $NAME reads that variable of the environment, and empty what `fallsBackTo` names. */
export function readTextSetting(setting: PluginTextProfileSetting, value: string, environment: Record<string, string>) {
  const variable = variableReadBy(setting, value);
  return variable === undefined ? value.trim() : (environment[variable] ?? "");
}

/** Whether a choice setting picks a profile (either other profiles only, or all profiles including self). */
export const isProfileChoices = (choices: PluginChoiceProfileSetting["choices"]): choices is "profiles" | "all-profiles" =>
  choices === "profiles" || choices === "all-profiles";

/** Whether a profile setting chooses another (or any) Mirador profile by id. */
export const isProfileSetting = (setting: PluginProfileSetting): setting is PluginChoiceProfileSetting & { choices: "profiles" | "all-profiles" } =>
  isChoiceSetting(setting) && isProfileChoices(setting.choices);

/** The id of the setting whose profile's models are this setting's choices; null for a setting with other choices. */
export const profileSettingWhoseModelsItLists = (setting: PluginProfileSetting) =>
  isChoiceSetting(setting) && typeof setting.choices === "object" && !Array.isArray(setting.choices) && "modelsOf" in setting.choices ? setting.choices.modelsOf : null;

/** The id of the setting whose profile's effort levels are this setting's choices; null for a setting with other choices. */
export const profileSettingWhoseEffortsItLists = (setting: PluginProfileSetting) =>
  isChoiceSetting(setting) && typeof setting.choices === "object" && !Array.isArray(setting.choices) && "effortsOf" in setting.choices ? setting.choices.effortsOf : null;

/** The id of the sibling model setting paired with an `{ effortsOf }` setting, if declared. */
export const modelSettingWhoseEffortsItFollows = (setting: PluginProfileSetting) =>
  isChoiceSetting(setting) && typeof setting.choices === "object" && !Array.isArray(setting.choices) && "effortsOf" in setting.choices ? (setting.choices.modelOf ?? null) : null;

/** The profile setting id a `{ modelsOf }` or `{ effortsOf }` setting depends on; null for any other setting. */
export const parentProfileSettingOf = (setting: PluginProfileSetting) => profileSettingWhoseModelsItLists(setting) ?? profileSettingWhoseEffortsItLists(setting);

/** The settings whose choices are the models of the profile this setting chose: a choice of theirs holds only for that profile. */
export const modelSettingsOf = (settings: PluginProfileSetting[], profileSettingId: string) =>
  settings.filter((setting): setting is PluginChoiceProfileSetting => profileSettingWhoseModelsItLists(setting) === profileSettingId);

/** The settings whose choices (models or efforts) belong to the profile this setting chose: a choice of theirs holds only for that profile. */
export const dependentSettingsOf = (settings: PluginProfileSetting[], profileSettingId: string) =>
  settings.filter((setting): setting is PluginChoiceProfileSetting => parentProfileSettingOf(setting) === profileSettingId);

/** Full human-readable label for a setting when shown outside its group card (aria labels, summaries, mid-conversation notes). */
export function settingLabelWithGroup(setting: Pick<PluginProfileSetting, "label" | "group">, groups: readonly PluginProfileSettingGroup[] = []): string {
  if (!setting.group) return setting.label;
  const group = groups.find(({ id }) => id === setting.group);
  return group ? `${group.label} · ${setting.label}` : setting.label;
}

/** A loaded plugin's settings, with the values the user chose; a setting not chosen yet has its default. */
export interface PluginSettings {
  plugin: string;
  settings: PluginSetting[];
  chosen: Record<string, string>;
  /** Kept with each profile, as its `pluginSettings`. */
  profileSettings?: PluginProfileSetting[];
  /** Named sections for `profileSettings`, from plugin.json. */
  profileSettingGroups?: PluginProfileSettingGroup[];
  /** Its host code checks a profile's settings, from the Profiles dialog's Test connection button. */
  checksProfile?: true;
  /** Its host code says what its settings will do, for the What happens box. */
  describesSettings?: true;
}

/** How a loaded plugin shows outside Plugins…: its plugin.json's icon, when that is a small SVG inside its folder, and its tagline. */
export interface PluginLook {
  icon: string | null;
  tagline: string | null;
}

/** Where a plugin can be turned on or off: per workspace, per profile, or both. */
export type PluginScope = "workspace" | "profile" | "both";

export const isPluginScope = (value: unknown): value is PluginScope => value === "workspace" || value === "profile" || value === "both";

/**
 * Resolves a plugin's effective scope: explicit `manifest.scope` when declared, otherwise inferred from its capabilities
 * so older plugins work cleanly out of the box (host observers → `"profile"`; workspace-tab or app plugins without
 * profile settings → `"workspace"`; everything else → `"both"`).
 */
export function resolvedPluginScope(
  manifest: Pick<PluginManifest, "scope" | "profileSettings" | "app">,
  capabilities: { hasWorkspaceTab: boolean; hostObserverOnly: boolean },
): PluginScope {
  if (manifest.scope !== undefined) return manifest.scope;
  const hasProfileSettings = (manifest.profileSettings?.length ?? 0) > 0;
  if (capabilities.hostObserverOnly && !capabilities.hasWorkspaceTab && manifest.app === undefined) return "profile";
  if (!hasProfileSettings && (capabilities.hasWorkspaceTab || manifest.app !== undefined)) return "workspace";
  return "both";
}

/** A plugin that gives a conversation something of its own (tools, guidance, notes, a statusline, or hearing its activity). */
export interface ConversationPlugin {
  plugin: string;
  title: string;
  /** Its tools' names on the canvas server. */
  tools: string[];
  /** Whether this plugin is toggled per workspace, per profile, or both; omitted by older hosts. */
  scope?: PluginScope;
}

const defaultOf = (setting: PluginProfileSetting) => setting.default ?? "";

/** Reads a stored setting value from a plugin's key-value map, falling back to `legacyId` when the new id isn't stored yet. */
export const storedSettingValue = (values: Record<string, string> | undefined, setting: Pick<PluginProfileSetting, "id" | "legacyId">) =>
  values?.[setting.id] ?? (setting.legacyId ? values?.[setting.legacyId] : undefined);

/** What a profile set for a plugin's profile setting, else the setting's default. */
export const profileSettingValue = (profilePluginSettings: Record<string, Record<string, string>> | undefined, plugin: string, setting: PluginProfileSetting) =>
  storedSettingValue(profilePluginSettings?.[plugin], setting) ?? defaultOf(setting);

/** The toggle that is the plugin's switch for a profile, if it has one. */
export const switchOf = (settings: PluginProfileSetting[] = []) =>
  settings.find((setting): setting is PluginToggleProfileSetting => setting.kind === "toggle" && setting.switchesPlugin === true);

/**
 * The plugins a profile's conversations go without, each once and sorted: those it turned off, and those whose switch
 * reads off for it. Without a profile, each switch reads its default.
 */
/** Whether a plugin starts on in every workspace or only in workspaces where the user turns it on. */
export type WorkspacePluginDefault = "every" | "chosen";

export const isWorkspacePluginDefault = (value: unknown): value is WorkspacePluginDefault => value === "every" || value === "chosen";

/** Unique, sorted non-empty plugin names from stored or wire data. */
export function pluginNamesIn(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((name): name is string => typeof name === "string" && name.trim() !== ""))].sort();
}

/** Validated user overrides for plugins' global workspace defaults (`plugin -> "every" | "chosen"`). */
export function pluginWorkspaceDefaultsIn(value: unknown): Record<string, WorkspacePluginDefault> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  const out: Record<string, WorkspacePluginDefault> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (key.trim() !== "" && isWorkspacePluginDefault(entry)) out[key] = entry;
  }
  return out;
}

/**
 * Effective list of chosen-workspaces-only plugins, sorted: combines each loaded plugin's manifest `defaultWorkspaces`
 * with any explicit user overrides saved in Mirador.
 */
export function effectivePluginsChosenOnly(
  userDefaults: Readonly<Record<string, WorkspacePluginDefault>>,
  manifestDefaults: Readonly<Record<string, WorkspacePluginDefault>>,
): string[] {
  const names = new Set([...Object.keys(manifestDefaults), ...Object.keys(userDefaults)]);
  return [...names].filter((name) => (userDefaults[name] ?? manifestDefaults[name] ?? "every") === "chosen").sort();
}

/** Updates the stored map of user overrides for plugins' global workspace defaults, dropping entries that match the plugin's manifest default. */
export function withPluginWorkspaceDefault(
  userDefaults: Readonly<Record<string, WorkspacePluginDefault>>,
  plugin: string,
  defaultMode: WorkspacePluginDefault,
  manifestDefault: WorkspacePluginDefault = "every",
): Record<string, WorkspacePluginDefault> {
  const next = { ...userDefaults };
  if (defaultMode === manifestDefault) delete next[plugin];
  else next[plugin] = defaultMode;
  return next;
}

/** Validated per-workspace plugin overrides (`plugin -> boolean`) from stored JSON. */
export function workspacePluginsIn(value: unknown): Record<string, boolean> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  const out: Record<string, boolean> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (key.trim() !== "" && typeof entry === "boolean") out[key] = entry;
  }
  return out;
}

/** Whether `plugin` is enabled in `workspace`, given the plugins whose default is chosen-workspaces-only. */
export function pluginEnabledInWorkspace(
  plugin: string,
  workspace: { plugins?: Record<string, boolean> } | undefined,
  chosenOnly: readonly string[],
): boolean {
  const override = workspace?.plugins?.[plugin];
  if (override !== undefined) return override;
  return !chosenOnly.includes(plugin);
}

/** Plugins from `allPlugins` that are turned off in `workspace`, sorted. */
export function workspacePluginsOff(
  workspace: { plugins?: Record<string, boolean> } | undefined,
  chosenOnly: readonly string[],
  allPlugins: readonly string[],
): string[] {
  return [...new Set(allPlugins)].filter((plugin) => !pluginEnabledInWorkspace(plugin, workspace, chosenOnly)).sort();
}

/**
 * Updates a workspace's plugin overrides for `plugin`: `on === null` clears the override to follow the global default;
 * otherwise stores the override only when it differs from the global default so the map stays tidy.
 */
export function withWorkspacePluginTurned(
  overrides: Record<string, boolean> | undefined,
  plugin: string,
  on: boolean | null,
  chosenOnly: readonly string[],
): Record<string, boolean> {
  const next = { ...overrides };
  const defaultOn = !chosenOnly.includes(plugin);
  if (on === null || on === defaultOn) delete next[plugin];
  else next[plugin] = on;
  return next;
}

export function pluginsOffFor(profile: { pluginsOff: string[]; pluginSettings?: Record<string, Record<string, string>> } | undefined, plugins: { plugin: string; profileSettings?: PluginProfileSetting[] }[]) {
  const switchedOff = plugins.filter(({ plugin, profileSettings }) => {
    const pluginSwitch = switchOf(profileSettings);
    return pluginSwitch !== undefined && profileSettingValue(profile?.pluginSettings, plugin, pluginSwitch) !== "on";
  });
  return [...new Set([...(profile?.pluginsOff ?? []), ...switchedOff.map(({ plugin }) => plugin)])].sort();
}

/**
 * A profile's plugins with one turned on or off: on takes it out of the profile's plugins off and sets its switch on;
 * off sets its switch off when it has one, else adds it to the plugins off. Each plugin named once and sorted, as the
 * host keeps them.
 */
export function withPluginTurned<Plugins extends { pluginsOff: string[]; pluginSettings?: Record<string, Record<string, string>> }>(
  profile: Plugins,
  plugin: string,
  pluginSwitch: PluginToggleProfileSetting | undefined,
  on: boolean,
): Plugins {
  const pluginsOff = on ? profile.pluginsOff.filter((name) => name !== plugin) : pluginSwitch ? profile.pluginsOff : [...new Set([...profile.pluginsOff, plugin])].sort();
  if (!pluginSwitch) return { ...profile, pluginsOff };
  const switched = { ...profile.pluginSettings?.[plugin], [pluginSwitch.id]: on ? "on" : "off" };
  return { ...profile, pluginsOff, pluginSettings: { ...profile.pluginSettings, [plugin]: switched } };
}

type WithPluginSettings = { pluginSettings?: Record<string, Record<string, string>> } | undefined;

/**
 * What the setting is for a conversation that didn't choose it itself: what its profile set, else the default. A model
 * or effort the profile set belongs to the profile it set too, so a conversation that chose another profile has the default.
 */
export function settingValueFollowingProfile(
  conversation: WithPluginSettings,
  profile: WithPluginSettings,
  plugin: string,
  setting: PluginProfileSetting,
  settingsOfPlugin?: readonly PluginProfileSetting[],
) {
  const parentId = parentProfileSettingOf(setting);
  const parentSetting = parentId !== null ? settingsOfPlugin?.find(({ id }) => id === parentId) : undefined;
  const parentChosen =
    parentId !== null &&
    (parentSetting ? storedSettingValue(conversation?.pluginSettings?.[plugin], parentSetting) : conversation?.pluginSettings?.[plugin]?.[parentId]) !== undefined;
  return parentChosen ? defaultOf(setting) : profileSettingValue(profile?.pluginSettings, plugin, setting);
}

/** What the conversation chose for the setting, else what its profile set, else the default; only a setting with choices is the conversation's to choose. */
export const conversationSettingValue = (
  conversation: WithPluginSettings,
  profile: WithPluginSettings,
  plugin: string,
  setting: PluginProfileSetting,
  settingsOfPlugin?: readonly PluginProfileSetting[],
) =>
  (isChoiceSetting(setting) ? storedSettingValue(conversation?.pluginSettings?.[plugin], setting) : undefined) ??
  settingValueFollowingProfile(conversation, profile, plugin, setting, settingsOfPlugin);

export const settingValue = (settings: PluginSettings | undefined, id: string): string | undefined =>
  settings?.chosen[id] ?? settings?.settings.find((setting) => setting.id === id)?.default;

const isText = (value: unknown): value is string => typeof value === "string" && value !== "";

function isPluginSetting(value: unknown): value is PluginSetting {
  if (typeof value !== "object" || value === null) return false;
  const { id, label, hint, choices, default: fallback } = value as Partial<PluginSetting>;
  const isChoice = (choice: unknown) => typeof choice === "object" && choice !== null && isText((choice as { value?: unknown }).value) && isText((choice as { label?: unknown }).label);
  return (
    isText(id) &&
    /^[a-z0-9][a-z0-9-]*$/.test(id) &&
    isText(label) &&
    (hint === undefined || typeof hint === "string") &&
    Array.isArray(choices) &&
    choices.length > 0 &&
    choices.every(isChoice) &&
    choices.some((choice) => choice.value === fallback)
  );
}

const SLUG = /^[a-z0-9][a-z0-9-]*$/;

const isModelsOfProfileSetting = (choices: unknown): choices is ModelsOfProfileSetting =>
  typeof choices === "object" &&
  choices !== null &&
  !Array.isArray(choices) &&
  isText((choices as Partial<ModelsOfProfileSetting>).modelsOf) &&
  !("effortsOf" in choices);

const isEffortsOfProfileSetting = (choices: unknown): choices is EffortsOfProfileSetting => {
  if (typeof choices !== "object" || choices === null || Array.isArray(choices) || "modelsOf" in choices) return false;
  const { effortsOf, modelOf } = choices as Partial<EffortsOfProfileSetting>;
  return isText(effortsOf) && (modelOf === undefined || isText(modelOf));
};

function isPluginProfileSettingGroup(value: unknown): value is PluginProfileSettingGroup {
  if (typeof value !== "object" || value === null) return false;
  const { id, label, hint, layout } = value as Partial<PluginProfileSettingGroup>;
  return (
    isText(id) &&
    SLUG.test(id) &&
    isText(label) &&
    (hint === undefined || typeof hint === "string") &&
    (layout === undefined || layout === "stack" || layout === "inline")
  );
}

const ENVIRONMENT_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

const toggleValues: unknown[] = ["on", "off"] satisfies ToggleValue[];

/** A typed or toggled setting is held to the choice rules with a stand-in choice, for its id, label and hint. */
const asChoiceSetting = (value: object, fallback = "") => ({ ...value, choices: [{ value: "none", label: "None" }], default: "none", ...(fallback && { default: fallback }) });

function isPluginProfileSetting(value: unknown): value is PluginProfileSetting {
  if (typeof value !== "object" || value === null) return false;
  const setting = value as Partial<Record<keyof PluginTextProfileSetting | keyof PluginChoiceProfileSetting, unknown>>;
  const { kind, choices, default: fallback, shownWhen, group, legacyId, display } = setting;
  if (shownWhen !== undefined && !isText(shownWhen) && !isShownWhenChoice(shownWhen)) return false;
  if (display !== undefined && !(display === "segmented" && kind === undefined && Array.isArray(choices) && choices.length >= 2 && choices.length <= 3)) return false;
  if (group !== undefined && !isText(group)) return false;
  if (legacyId !== undefined && !(isText(legacyId) && SLUG.test(legacyId))) return false;
  const { switchesPlugin } = value as Partial<PluginToggleProfileSetting>;
  if (switchesPlugin !== undefined && (kind !== "toggle" || switchesPlugin !== true || shownWhen !== undefined)) return false;
  const { required } = value as Partial<PluginTextProfileSetting>;
  if (required !== undefined && ((kind !== "text" && kind !== "secret") || required !== true)) return false;
  if (kind === "text" || kind === "secret") {
    const { placeholder, fallsBackTo } = setting;
    return (
      isPluginSetting(asChoiceSetting(value)) &&
      (fallback ?? "") === "" &&
      (placeholder === undefined || typeof placeholder === "string") &&
      (fallsBackTo === undefined || (typeof fallsBackTo === "string" && ENVIRONMENT_NAME.test(fallsBackTo)))
    );
  }
  if (kind === "toggle") return isPluginSetting(asChoiceSetting(value)) && toggleValues.includes(fallback);
  if (kind !== undefined) return false;
  if (choices === "profiles" || choices === "all-profiles" || isModelsOfProfileSetting(choices) || isEffortsOfProfileSetting(choices)) {
    return isPluginSetting(asChoiceSetting(value)) && (fallback ?? "") === "";
  }
  return isPluginSetting(value);
}

const dependentSettingsNameProfileSettings = (settings: PluginProfileSetting[]) =>
  settings.every((setting) => {
    const parentId = parentProfileSettingOf(setting);
    if (parentId !== null && !settings.some((each) => each.id === parentId && isProfileSetting(each))) return false;
    const modelOf = modelSettingWhoseEffortsItFollows(setting);
    return modelOf === null || settings.some((each) => each.id === modelOf && profileSettingWhoseModelsItLists(each) === parentId);
  });

const isShownWhenChoice = (value: unknown): value is ShownWhenChoice =>
  typeof value === "object" && value !== null && isText((value as Partial<ShownWhenChoice>).setting) && typeof (value as Partial<ShownWhenChoice>).is === "string";

/** A toggle's id names a toggle; `{ setting, is }` names another fixed choice, shown by nothing itself, that offers `is`. */
const shownWhenNamesWhatShowsIt = (settings: PluginProfileSetting[]) =>
  settings.every((setting) => {
    const { shownWhen } = setting;
    if (shownWhen === undefined) return true;
    if (typeof shownWhen === "string") return settings.some(({ id, kind }) => id === shownWhen && kind === "toggle");
    const named = settings.find(({ id }) => id === shownWhen.setting);
    return (
      named !== undefined &&
      named !== setting &&
      named.shownWhen === undefined &&
      isChoiceSetting(named) &&
      Array.isArray(named.choices) &&
      named.choices.some(({ value }) => value === shownWhen.is)
    );
  });

const groupsMatchDeclared = (settings: PluginProfileSetting[], groups: PluginProfileSettingGroup[] = []) =>
  settings.every(({ group }) => group === undefined || groups.some(({ id }) => id === group));

const legacyIdsAreDistinct = (settings: PluginProfileSetting[]) => {
  const ids = new Set(settings.map(({ id }) => id));
  const legacyIds = settings.flatMap(({ legacyId }) => (legacyId === undefined ? [] : [legacyId]));
  return new Set(legacyIds).size === legacyIds.length && legacyIds.every((id) => !ids.has(id));
};

/** Whether one of the plugin's profile settings is required, which plugin API 20 brought. */
export const hasRequiredSetting = (settings: PluginProfileSetting[] = []) => settings.some((setting) => isTextSetting(setting) && setting.required === true);

/** Whether the plugin's profile settings use what plugin API 14 brought: typed and toggled settings, or settings shown by a toggle. */
export const usesTypedProfileSettings = (settings: PluginProfileSetting[] = []) => settings.some(({ kind, shownWhen }) => kind !== undefined || typeof shownWhen === "string");

/** Whether the plugin's profile settings use what plugin API 38 brought: a setting shown by a choice's value, or one drawn as a switch. */
export const usesProfileSettingLayoutApi = (settings: PluginProfileSetting[] = []) =>
  settings.some((setting) => typeof setting.shownWhen === "object" || (isChoiceSetting(setting) && setting.display !== undefined));

/** Whether the manifest uses what plugin API 31 brought: profile setting groups, `"all-profiles"`, `{ effortsOf }`, or `legacyId`. */
export const usesProfileSettingGroupsApi = ({ profileSettingGroups, profileSettings = [] }: Pick<PluginManifest, "profileSettingGroups" | "profileSettings">) =>
  profileSettingGroups !== undefined ||
  profileSettings.some(
    (setting) =>
      setting.group !== undefined ||
      setting.legacyId !== undefined ||
      (isChoiceSetting(setting) && (setting.choices === "all-profiles" || profileSettingWhoseEffortsItLists(setting) !== null)),
  );

const haveDistinctIds = (settings: { id: string }[]) => new Set(settings.map(({ id }) => id)).size === settings.length;

/** A release number as plugins give it: x.y.z, nothing after. */
export const isPluginVersion = (version: unknown): version is string => typeof version === "string" && /^\d+\.\d+\.\d+$/.test(version);

/**
 * What a release for a newer plugin API needs in plugin.json to be cloned and built ahead of a Mirador update: a newer
 * API may add manifest fields this Mirador doesn't recognise yet, so the newer Mirador runs `isPluginManifest` before
 * swapping it in.
 */
export function isFutureApiManifest(value: unknown, maxApi = APP_PLUGIN_API): value is PluginManifest {
  if (typeof value !== "object" || value === null) return false;
  const { name, title, version, api, app, canvas, build } = value as Partial<PluginManifest>;
  return (
    typeof name === "string" &&
    /^[a-z0-9][a-z0-9-]*$/.test(name) &&
    typeof title === "string" &&
    isPluginVersion(version) &&
    typeof api === "number" &&
    Number.isInteger(api) &&
    api > maxApi &&
    (app !== undefined || canvas !== undefined) &&
    (app === undefined || isHostAndView(app)) &&
    (canvas === undefined || isHostAndView(canvas)) &&
    (build === undefined || typeof build === "string")
  );
}

export function isPluginManifest(value: unknown): value is PluginManifest {
  if (typeof value !== "object" || value === null) return false;
  const { name, title, version, api, app, canvas, build, settings, profileSettings, profileSettingGroups, tellsCaller, startsConversations, postsInRooms, guide, scope, defaultWorkspaces } =
    value as Partial<PluginManifest>;
  return (
    typeof name === "string" &&
    /^[a-z0-9][a-z0-9-]*$/.test(name) &&
    typeof title === "string" &&
    (version === undefined || isPluginVersion(version)) &&
    typeof api === "number" &&
    (app !== undefined || canvas !== undefined) &&
    (app === undefined || isHostAndView(app)) &&
    (canvas === undefined || isHostAndView(canvas)) &&
    (build === undefined || typeof build === "string") &&
    (settings === undefined || (Array.isArray(settings) && settings.every(isPluginSetting) && haveDistinctIds(settings))) &&
    (profileSettingGroups === undefined || (Array.isArray(profileSettingGroups) && profileSettingGroups.every(isPluginProfileSettingGroup) && haveDistinctIds(profileSettingGroups))) &&
    (profileSettings === undefined ||
      (Array.isArray(profileSettings) &&
        profileSettings.every(isPluginProfileSetting) &&
        haveDistinctIds(profileSettings) &&
        legacyIdsAreDistinct(profileSettings) &&
        dependentSettingsNameProfileSettings(profileSettings) &&
        shownWhenNamesWhatShowsIt(profileSettings) &&
        groupsMatchDeclared(profileSettings, profileSettingGroups) &&
        profileSettings.filter((setting) => setting.kind === "toggle" && setting.switchesPlugin === true).length <= 1)) &&
    (tellsCaller === undefined || typeof tellsCaller === "boolean") &&
    (startsConversations === undefined || typeof startsConversations === "boolean") &&
    (postsInRooms === undefined || typeof postsInRooms === "boolean") &&
    (guide === undefined || isText(guide)) &&
    (scope === undefined || isPluginScope(scope)) &&
    (defaultWorkspaces === undefined || isWorkspacePluginDefault(defaultWorkspaces)) &&
    !(scope === "profile" && defaultWorkspaces !== undefined) &&
    !(scope === "workspace" && Array.isArray(profileSettings) && profileSettings.some((setting) => setting.kind === "toggle" && setting.switchesPlugin === true))
  );
}
