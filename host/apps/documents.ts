import { createHash } from "node:crypto";
import { closeSync, constants, copyFileSync, existsSync, fchmodSync, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, watch, type FSWatcher } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  APP_HISTORY_SHOWN,
  appHistoryEntries,
  appSelectionFrom,
  effectivePluginsChosenOnly,
  pluginEnabledInWorkspace,
  redoableEntry,
  resolvedPluginScope,
  undoableEntry,
  type AppAuthor,
  type AppChange,
  type AppDocumentState,
  type AppGitRefs,
  type AppMediaGrant,
  type AppRecentFile,
  type AppTaskContext,
  type AppTaskState,
  type AppWorkspaceFiles,
  type FileProblem,
  type OpenApp,
  type PluginScope,
  type WorkspacePluginDefault,
} from "../../shared/apps.ts";
import { type Conversation, type Workspace, workingCopyIdOf, worksForARoom } from "../../shared/model.ts";
import type { PermissionPreset } from "../../shared/room-permissions.ts";
import { agentStandIn, type Room, type RoomRole } from "../../shared/rooms.ts";
import { quoted } from "../../shared/quoted.ts";
import { isHeldConfigPath, workspaceSandbox } from "../../shared/sandbox.ts";
import { PLUGIN_GUIDE_TOOL } from "../canvas/tool-names.ts";
import type { EnableablePlugin } from "../canvas/guidance.ts";
import { toPosix } from "../paths.ts";
import { isHeld, renameWhenFree } from "../rename-when-free.ts";
import { belongsToSandbox, sandboxOfConversation } from "../sandbox/sandboxes.ts";
import type { AppChangeLogOf, Store } from "../store.ts";
import { isProjectFile, isScannedPath, projectFiles } from "../working-tree.ts";
import { workingCopyOf } from "../worktrees.ts";
import { AppMediaGrants } from "./media.ts";
import { AppProblem, appViewPath, guideOf, installedApp, messageOf, type AppPlugin, type PluginGuide } from "./plugins.ts";
import { watchWorkspaceGit, workspaceChangedSince, workspaceFileAt, workspaceGitRefs } from "./workspace-git.ts";

/** Editors save in several writes; an edit made outside Mirador is read once the file has been quiet this long. */
const OUTSIDE_EDIT_SETTLE_MS = 150;
/** On macOS, opening or closing an fs.watch restarts FSEvents asynchronously and can drop saves made in that window. */
const MACOS_WATCH_ARM_RECHECKS_MS = [250, 1_000];
const CHANGES_DESCRIBED = 10;
const OUTSIDE_EDIT_SUMMARY = "Edited outside Mirador";
const MAX_APP_FILE_BYTES = 10 * 1024 * 1024;
/** A task reports its progress as often as it likes; the views hear of it this often at most. */
const TASK_PROGRESS_INTERVAL_MS = 250;
/** How many times an operation is tried on a file that another program keeps saving just as Mirador writes it. */
const WRITE_TRIES = 3;

/** How a conversation comes to hold an app's document, which says whether its tab comes forward by itself. */
export type AppOpening =
  | /** Its agent opened it with app_open, its user opened it with /<app>:open, or its user asked to see a document open elsewhere. */ { kind: "opened" }
  | /** Its user picked the file in the app's view, which brings no tab forward anywhere. */ { kind: "in-view" }
  | /** Mirador started again on it, or its agent took it up from another conversation without naming it. */ { kind: "quiet" };

/** Whether a workspace-relative path names a dotenv file (.env, .env.*, .envrc) in any folder. */
export function isDotenvFile(path: string): boolean {
  const name = path.split("/").at(-1)?.toLowerCase() ?? "";
  return name === ".env" || name.startsWith(".env.") || name === ".envrc";
}

/** Why a view can't have the file it asked for, with the HTTP status that says so. */
export class AppFileRefused extends AppProblem {
  constructor(
    readonly status: 400 | 403 | 404 | 409 | 413,
    message: string,
  ) {
    super(message);
  }
}

export interface AppPublisher {
  openAppsChanged(openApps: OpenApp[]): void;
  stateChanged(state: AppDocumentState): void;
}

/**
 * A change with what redoes it and what undoes it: the plugin's operation and its inverse, or for an edit made outside
 * Mirador the file's text after it and before it, the latter null when Mirador didn't know it.
 */
interface LoggedChange extends AppChange {
  operation: unknown;
  inverse: unknown;
}

/** How many of a document's latest changes its log keeps. */
const APP_CHANGES_KEPT = 200;

/** A task under way, and how to stop it. */
interface RunningTask {
  state: AppTaskState;
  aborts: AbortController;
  progressFlush: ReturnType<typeof setTimeout> | undefined;
}

/** One watched folder on the way to a document's file, kept across re-arms while it stays the same live folder. */
interface FolderWatch {
  folder: string;
  watcher: FSWatcher;
  identity: string | null;
  stale: boolean;
  heard: (changed: string | null) => void;
}

/**
 * One file one or more conversations have open in one app: parsed once, watched once, changed in turn and stored in the
 * file. Its change log and its one task at a time are the file's, shared by whoever holds it.
 */
interface AppDocument {
  /** What an app's view and page name this document by, which no path of this machine shows in. */
  id: string;
  plugin: AppPlugin;
  /** The folder the document is in: a workspace's, or a worktree's. */
  workspaceId: string;
  /** The workspace that owns the folder: itself, or the workspace whose conversation works in the worktree. */
  ownerId: string;
  workspacePath: string;
  /** Relative to the workspace, as whoever opened the file first named it. */
  file: string;
  /** Where the file lies, under the name its folder lists it by: what saves write to and the watcher looks for. */
  path: string;
  /** The folder, the app and the file's path, which is what makes two names of one file, as through a link, one document. */
  key: string;
  document: unknown;
  problem: string | null;
  /**
   * When the problem is with reaching the file, not with what it holds: gone (deleted or moved), or unreadable (or
   * become a link out of the workspace). Its words then stand on their own, and knownHash still names the content last read.
   */
  fileProblem: FileProblem | null;
  /** The latest changes, the oldest first, which the store keeps too. */
  changes: LoggedChange[];
  nextSeq: number;
  /** Counts the user's undos and redos, which change the document under an agent that read it before. */
  historyMoves: number;
  /** Of the content Mirador knows the file holds: its own last write, or the outside edit it last read. */
  knownHash: string | null;
  /** Operations and outside edits take turns on the document, one at a time. */
  queue: Promise<unknown>;
  watchers: FolderWatch[];
  /** The folder the watcher listens in: the file's own, or while that is gone, the nearest one above it that is there. */
  watchedFolder: string | null;
  /** The folder whose watcher couldn't start, tried again only once something is heard of it from the folder above. */
  unwatchableFolder: string | null;
  settling: ReturnType<typeof setTimeout> | undefined;
  armChecks: ReturnType<typeof setTimeout>[];
  running: RunningTask | null;
  /** The latest task run on it, under way or ended. */
  task: AppTaskState | null;
}

/** One conversation's open app: the document its tab shows, and whether its agent brought that tab forward. */
interface OpenedIn {
  conversationId: string;
  app: string;
  documentId: string;
  shownAt: number | null;
  openedInView: boolean;
  /** What the conversation's user has selected in the app's view, as the view said it; null for nothing. */
  selection: string | null;
  /** The document's historyMoves when the conversation's agent last read it. */
  historyMovesRead: number;
}

/** The document a conversation took up from another conversation of its workspace, in words for its agent's tools to say. */
export type TakenUp = string | null;

const hashOf = (text: string) => createHash("sha256").update(text).digest("hex");

const documentIdOf = (key: string) => hashOf(key).slice(0, 16);

const pointerKeyOf = (conversationId: string, app: string) => `${conversationId}/${app}`;

const changeLogOf = (opened: AppDocument): AppChangeLogOf => ({ workspaceId: opened.ownerId, folderId: opened.workspaceId, app: opened.plugin.manifest.name, file: opened.file });

const publicChange = ({ operation: _, inverse: __, ...change }: LoggedChange): AppChange => change;

function latestKept(changes: LoggedChange[]): AppChange | null {
  const latest = changes.findLast(({ undone }) => !undone);
  return latest ? publicChange(latest) : null;
}

const documentStateOf = (opened: AppDocument, filesChange: number, gitChange: number, recentFiles: AppRecentFile[]): AppDocumentState => ({
  documentId: opened.id,
  workspaceId: opened.workspaceId,
  app: opened.plugin.manifest.name,
  file: opened.file,
  filesChange,
  gitChange,
  document: opened.document,
  lastChange: latestKept(opened.changes),
  history: opened.changes.slice(-APP_HISTORY_SHOWN).map(publicChange),
  problem: opened.problem,
  ...(opened.fileProblem && { fileProblem: opened.fileProblem }),
  task: opened.task,
  recentFiles,
});

const authorWords = (author: AppAuthor) => ({ agent: "agent", you: "user", outside: "edited outside Mirador" })[author.kind];

const realPathOrNull = (path: string) => {
  try {
    return realpathSync.native(path);
  } catch {
    return null;
  }
};

const isInside = (folder: string, path: string) => path.startsWith(folder + sep);

/** Where a path really lies, as far as it exists: the folders a new file will be made in may not be there yet. */
function realPathOfExistingPart(path: string): string {
  return realPathOrNull(path) ?? realPathOfExistingPart(dirname(path));
}

/** Where a path really lies, the part not made yet kept under the name it will be made by. */
function realPathOrItsFuture(path: string): string {
  return realPathOrNull(path) ?? join(realPathOrItsFuture(dirname(path)), basename(path));
}

/** The permission bits a file written again keeps; none on Windows, whose only bit, read-only, would refuse the write, nor through a link. */
const modeToKeep = (path: string): number | null => {
  if (process.platform === "win32") return null;
  const stats = lstatSync(path, { throwIfNoEntry: false });
  return stats && !stats.isSymbolicLink() ? stats.mode & 0o777 : null;
};

const fileGoneProblem = (file: string) =>
  `${file} was deleted or moved outside Mirador. If it was moved, open it where it is now with app_open; app_open on ${file} writes this document back to it.`;

/** Makes the document's folder where it's missing, refusing, named from the workspace, where it can't be: a file in its place. */
function folderMadeFor(opened: AppDocument) {
  try {
    mkdirSync(dirname(opened.path), { recursive: true });
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    throw new AppProblem(`${opened.file} can't be made: its folder can't be${code ? ` (${code})` : ""}.`);
  }
}

/** Which folder is at that path, by device and number, so a folder put back in its place is told apart from it; null when none is. */
function folderIdentity(path: string): string | null {
  try {
    const found = statSync(path, { throwIfNoEntry: false });
    return found?.isDirectory() ? `${found.dev}:${found.ino}` : null;
  } catch {
    return null;
  }
}

function isFolder(path: string): boolean {
  try {
    return statSync(path, { throwIfNoEntry: false })?.isDirectory() === true;
  } catch {
    return false;
  }
}

/**
 * The folder to watch for a file, and the name in it that leads to the file: the file's own, or of the folder above it
 * that's gone. It climbs no higher than the workspace's folder.
 */
function watchedFor(path: string, root: string): { folder: string; name: string } {
  let leadsTo = path;
  let folder = dirname(path);
  while (!isFolder(folder) && folder !== root && isInside(root, folder)) {
    leadsTo = folder;
    folder = dirname(folder);
  }
  return { folder, name: foldedName(basename(leadsTo)) };
}

/** A file the store kept open that went while Mirador was off: opening it again would make it anew, empty. */
class GoneWhileAway extends AppProblem {}

/** The file was saved outside Mirador while an operation was being written to it, which then wrote nothing. */
class ChangedWhileWriting extends AppProblem {
  constructor(file: string) {
    super(`${file} changed outside Mirador while it was being written, so nothing was written; try it again.`);
  }
}

/** The workspace's folder as links lead to it, which is how the document's own path is named. */
const realRootOf = (opened: AppDocument) => realPathOrNull(opened.workspacePath) ?? resolve(opened.workspacePath);

const refusalOf = (opened: AppDocument) =>
  new AppProblem(opened.fileProblem ? opened.problem! : `${opened.file} can't be read: ${opened.problem}. Fix the file, or open it again with app_open.`);

/**
 * Gives a file written again the mode of the one it replaces, unless it has it already: a mount that makes its modes up
 * (vfat, some CIFS and FUSE) shows every file with the same one, and may refuse to change it.
 */
function keepMode(descriptor: number, mode: number) {
  if ((fstatSync(descriptor).mode & 0o777) === mode) return;
  try {
    fchmodSync(descriptor, mode);
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code !== "EPERM" && code !== "ENOTSUP" && code !== "EOPNOTSUPP") throw error;
  }
}

/** A workspace file's text, or null when it isn't there; named from the workspace when it can't be read, as the computer's path is no one else's business. */
function textOrNull(path: string, file: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === "ENOENT") return null;
    throw new AppProblem(`${file} can't be read${code ? ` (${code})` : ""}.`);
  }
}

/** Removes a temporary file after a write failed, without its own failure, such as Windows holding the file, hiding why. */
function removeLeavingErrorAlone(temporary: string) {
  try {
    rmSync(temporary, { force: true });
  } catch (error) {
    console.warn(`Can't remove ${basename(temporary)}: ${messageOf(error)}`);
  }
}

function isLinkToNothing(path: string): boolean {
  try {
    return lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() === true && !existsSync(path);
  } catch {
    return false;
  }
}

const foldedName = (name: string) => name.normalize("NFC").toLowerCase();

/**
 * Where an existing file really lies, under the name its folder lists it by. Bun's realpath gives the name the file was
 * last renamed to instead, which on a folder that ignores case may be another spelling of it.
 */
function listedPathOrNull(path: string): string | null {
  const real = realPathOrNull(path);
  if (real === null) return null;
  const names = readdirSync(dirname(real));
  if (names.includes(basename(real))) return real;
  const spellings = names.filter((name) => foldedName(name) === foldedName(basename(real)));
  return spellings.length === 1 ? join(dirname(real), spellings[0]!) : real;
}

/**
 * The path a document's file goes by: where it lies, under the name its folder lists it by, or, not made yet, where it
 * will be made. Two new files of one folder are two documents, and one file under two names, as through a link or in
 * another case, is one.
 */
const documentPathOf = (path: string) => listedPathOrNull(path) ?? join(realPathOrItsFuture(dirname(path)), basename(path));

/** Where a document's file goes by, and so the key of its document in that folder and app. */
interface Filed {
  path: string;
  key: string;
}

function filedAs(workspace: Workspace, plugin: AppPlugin, path: string): Filed {
  const filedPath = documentPathOf(path);
  return { path: filedPath, key: `${workspace.id}/${plugin.manifest.name}/${filedPath}` };
}

/** A file in the workspace, named from it: neither its name nor a link on the way may lead out of the workspace, into `.git`, or to a held config file. */
function fileInWorkspace(workspacePath: string, file: string) {
  const root = resolve(workspacePath);
  const path = resolve(root, file);
  const realRoot = realPathOrNull(root) ?? root;
  const leadsTo = realPathOfExistingPart(path);
  if (!isInside(root, path) || (leadsTo !== realRoot && !isInside(realRoot, leadsTo))) {
    throw new AppProblem(`${file} is outside the workspace; give a path inside ${root}.`);
  }
  const relativeFile = toPosix(relative(root, path));
  if (isInGitFolder(relativeFile)) throw new AppFileRefused(403, `${file} is in the repository's .git folder.`);
  if (isHeldConfigPath(relativeFile)) throw new AppFileRefused(403, `${file} is a protected configuration file and cannot be opened by an app.`);
  return { path, file: relativeFile };
}

/** The real folder of a document, and a path in it or below it: links that lead out of the folder are refused, and so is a file that doesn't exist unless `mayBeNew`. */
function pathInFolder(documentPath: string, path: unknown, { mayBeNew }: { mayBeNew: boolean }) {
  if (typeof path !== "string" || path === "" || isAbsolute(path)) throw new AppFileRefused(400, "Give the file's path relative to the document's folder.");
  const folder = realPathOrNull(dirname(documentPath));
  if (!folder) throw new AppFileRefused(404, "The document's folder doesn't exist.");
  const refusedAsOutside = new AppFileRefused(403, `${path} is outside the document's folder.`);
  const wanted = resolve(folder, path);
  if (!isInside(folder, wanted)) throw refusedAsOutside;
  const real = realPathOrNull(wanted);
  if (real) {
    if (!isInside(folder, real)) throw refusedAsOutside;
    return real;
  }
  if (!mayBeNew) throw new AppFileRefused(404, `${path} doesn't exist.`);
  const parent = realPathOrNull(dirname(wanted));
  if (!parent) throw new AppFileRefused(404, `The folder of ${path} doesn't exist.`);
  if (parent !== folder && !isInside(folder, parent)) throw refusedAsOutside;
  return join(parent, basename(wanted));
}

const isInGitFolder = (file: string) => file.split(/[\\/]/).includes(".git");

const isMedia = (file: string) => /^(image|video|audio)\//.test(Bun.file(file).type);

/** What a view asks of its document's workspace: a file to read or to stream, the list of its files, or its git history. */
export type AppViewAsk = { read: unknown } | { stream: unknown } | "files" | "history";

/** The real path of an existing file a view names from its document's folder: it may lead anywhere in the workspace but its .git folder, and no link on the way may lead out. */
function viewedFile(opened: AppDocument, path: unknown) {
  if (typeof path !== "string" || path === "" || isAbsolute(path)) throw new AppFileRefused(400, "Give the file's path relative to the document's folder.");
  const root = realPathOrNull(opened.workspacePath);
  if (!root) throw new AppFileRefused(404, "The workspace's folder doesn't exist.");
  const refusedAsOutside = new AppFileRefused(403, `${path} is outside the workspace.`);
  const wanted = resolve(dirname(opened.path), path);
  if (!isInside(root, wanted)) throw refusedAsOutside;
  const real = realPathOrNull(wanted);
  if (!real) throw new AppFileRefused(404, `${path} doesn't exist.`);
  if (!isInside(root, real)) throw refusedAsOutside;
  if (isInGitFolder(relative(root, real))) throw new AppFileRefused(403, `${path} is in the repository's .git folder.`);
  return real;
}

const taskNamesOf = (plugin: AppPlugin) => Object.keys(plugin.host.tasks ?? {});

/** What the agent's tools call a document: the app and the file it is open on. */
const documentWords = (opened: AppDocument) => `${opened.plugin.manifest.title} on ${opened.file}`;

/** Out loud about a document this conversation took up from another, so its agent knows whose file it reached. */
export const takenUpWords = (takenUp: TakenUp) => (takenUp === null ? "" : `${takenUp} was open in another conversation of this workspace, which this conversation took up.\n\n`);

/**
 * The document each conversation has open in each app, which its agent changes and its user watches. A file makes one
 * document however many conversations have it open, so its changes reach them all and one task runs on it at a time;
 * a conversation that opens another file leaves that document to whoever else still holds it.
 */
export class AppDocuments {
  private readonly documents = new Map<string, AppDocument>();
  private readonly media = new AppMediaGrants();
  /** The document one conversation has open in each app, by `${conversationId}/${app}`. */
  private readonly openedIn = new Map<string, OpenedIn>();
  /** By pointer key: the open under way, which the next open of that app in that conversation waits for, so each ends on the file asked for last. */
  private readonly openings = new Map<string, Promise<unknown>>();
  /** By document key: the open document being read or started, which conversations opening one file at once wait on. */
  private readonly making = new Map<string, Promise<AppDocument>>();
  /** By document key: how many opens wait for that document and haven't yet held it or been refused, which keep it open meanwhile. */
  private readonly opensUnderWay = new Map<string, number>();
  private taskRuns = 0;
  private writes = 0;
  /** Set only by tests: runs after an operation's text is in its temporary file, to save the file outside Mirador just then. */
  afterTemporaryWrite: ((path: string) => void) | null = null;
  /** Set only by tests: stands in for renameSync, to make a first rename fail as held and save the file before the retry. */
  renameFile: (from: string, to: string) => void = renameSync;
  /** By workspace: see AppDocumentState.filesChange. */
  private readonly filesChanges = new Map<string, number>();
  /** By workspace: see AppDocumentState.gitChange. */
  private readonly gitChanges = new Map<string, number>();
  /** By workspace: the watch on its git folders, from the first time a view asks for its refs until its last document closes. */
  private readonly gitWatches = new Map<string, { ready: Promise<boolean>; stop(): void }>();

  constructor(
    private readonly store: Store,
    private readonly plugins: AppPlugin[],
    private readonly publisher: AppPublisher,
    private readonly maxFileBytes = MAX_APP_FILE_BYTES,
  ) {}

  installed() {
    return this.plugins.map(installedApp);
  }

  /** Only the installed apps named in `names`, for rooms that opt in to specific plugins. */
  installedFor(names: readonly string[]) {
    const allowed = new Set(names);
    return this.plugins.filter(({ manifest }) => allowed.has(manifest.name)).map(installedApp);
  }

  /** The guides of every installed app. */
  guides(): PluginGuide[] {
    return this.plugins.flatMap(guideOf);
  }

  /** Effective scope of a loaded app plugin. */
  scopeOf(plugin: AppPlugin): PluginScope {
    return resolvedPluginScope(plugin.manifest, { hasWorkspaceTab: false, hostObserverOnly: false });
  }

  /** Manifest-declared `defaultWorkspaces` values across loaded app plugins. */
  manifestWorkspaceDefaults(): Record<string, WorkspacePluginDefault> {
    const defaults: Record<string, WorkspacePluginDefault> = {};
    for (const { manifest } of this.plugins) {
      if (manifest.defaultWorkspaces !== undefined) defaults[manifest.name] = manifest.defaultWorkspaces;
    }
    return defaults;
  }

  /** Whether a loaded app plugin (if any) can be turned on/off per workspace. */
  isWorkspaceScopedName(appName: string): boolean {
    const plugin = this.plugins.find(({ manifest }) => manifest.name === appName);
    return plugin === undefined || this.scopeOf(plugin) !== "profile";
  }

  /** The installed apps enabled in `workspaceId` (for non-room, non-sandbox conversations). */
  enabledInWorkspace(workspaceId: string): string[] {
    const workspace = this.store.findWorkspace(workspaceId);
    const chosenOnly = effectivePluginsChosenOnly(this.store.pluginWorkspaceDefaults(), this.manifestWorkspaceDefaults());
    return this.plugins
      .filter((plugin) => this.scopeOf(plugin) === "profile" || pluginEnabledInWorkspace(plugin.manifest.name, workspace, chosenOnly))
      .map(({ manifest }) => manifest.name);
  }

  /** Installed workspace-scoped apps that are off in this conversation's workspace solely by their "chosen workspaces only" default. */
  enableableFor(conversationId: string): EnableablePlugin[] {
    const conversation = this.store.findConversation(conversationId);
    if (!conversation || worksForARoom(conversation) || this.workspaceSandboxPluginsOf(conversation) !== null) return [];
    const workspace = this.store.findWorkspace(conversation.workspaceId);
    if (!workspace || workspace.forBroughtAgents) return [];
    const chosenOnly = effectivePluginsChosenOnly(this.store.pluginWorkspaceDefaults(), this.manifestWorkspaceDefaults());
    return this.plugins
      .filter(
        (plugin) =>
          this.scopeOf(plugin) !== "profile" &&
          chosenOnly.includes(plugin.manifest.name) &&
          workspace.plugins?.[plugin.manifest.name] === undefined,
      )
      .map(({ manifest }) => ({
        name: manifest.name,
        title: manifest.title,
        tagline: manifest.tagline ?? null,
        description: manifest.description ?? manifest.tagline ?? null,
        kind: "app" as const,
      }));
  }

  /** Installed workspace-scoped apps whose effective default is "chosen workspaces only" (for opencode's shared profile server). */
  enableableByDefault(): EnableablePlugin[] {
    const chosenOnly = effectivePluginsChosenOnly(this.store.pluginWorkspaceDefaults(), this.manifestWorkspaceDefaults());
    return this.plugins
      .filter((plugin) => this.scopeOf(plugin) !== "profile" && chosenOnly.includes(plugin.manifest.name))
      .map(({ manifest }) => ({
        name: manifest.name,
        title: manifest.title,
        tagline: manifest.tagline ?? null,
        description: manifest.description ?? manifest.tagline ?? null,
        kind: "app" as const,
      }));
  }

  /** Instructions returned to the agent right after an app plugin is enabled live in a workspace. */
  enabledHandoffText(appName: string): string | null {
    const plugin = this.plugins.find(({ manifest }) => manifest.name === appName);
    if (!plugin) return null;
    const guide = plugin.manifest.guide !== undefined ? ` Read its guide first with ${PLUGIN_GUIDE_TOOL}({ plugin: "${plugin.manifest.name}" }).` : "";
    return `Open a file in ${plugin.manifest.title} with app_open({ app: "${plugin.manifest.name}", file: "<path>" }).${guide}`;
  }

  /** The guides of the apps a conversation's agent may open: in a room or sandbox, those enabled there; elsewhere, those enabled in the conversation's workspace. */
  guidesFor(conversationId: string): PluginGuide[] {
    const conversation = this.store.findConversation(conversationId);
    if (!conversation) return [];
    const room = typeof conversation.roomId === "string" ? this.store.findRoom(conversation.roomId) : undefined;
    if (worksForARoom(conversation) && !room) return [];
    const sandbox = this.workspaceSandboxPluginsOf(conversation);
    const enabled = room ? room.plugins : sandbox !== null ? sandbox : this.enabledInWorkspace(conversation.workspaceId);
    return this.plugins.filter(({ manifest }) => enabled.includes(manifest.name)).flatMap(guideOf);
  }

  /** The room a pointer's conversation belongs to (either a host agent's conversation or a brought agent's stand-in). */
  private roomIdOfPointer(conversationId: string): string | null {
    const convRoom = this.store.findConversation(conversationId)?.roomId;
    if (typeof convRoom === "string") return convRoom;
    return this.broughtAgentRoom(conversationId)?.room.id ?? null;
  }

  private broughtAgentRoom(conversationId: string): { room: Room; agentId: string } | null {
    const slash = conversationId.indexOf("/");
    if (slash <= 0 || slash !== conversationId.lastIndexOf("/")) return null;
    const roomId = conversationId.slice(0, slash);
    const agentId = conversationId.slice(slash + 1);
    const room = this.store.findRoom(roomId);
    if (!room?.agents.some((agent) => agent.profileId === agentId && agent.brought !== undefined)) return null;
    return { room, agentId };
  }

  /** The rooms whose agents currently hold `documentId` open (and still have that app enabled). */
  roomsHoldingDocument(documentId: string): string[] {
    const opened = this.documents.get(documentId);
    if (!opened) return [];
    const rooms = new Set<string>();
    for (const pointer of this.openedIn.values()) {
      if (pointer.documentId !== documentId) continue;
      const roomId = this.roomIdOfPointer(pointer.conversationId);
      if (roomId && this.store.findRoom(roomId)?.plugins.includes(pointer.app)) rooms.add(roomId);
    }
    return [...rooms];
  }

  /** Whether `documentId` is open under `appName` by an agent of `roomId` (and that app is still enabled in the room). */
  isOpenInRoom(documentId: string, roomId: string, appName: string): boolean {
    const opened = this.documents.get(documentId);
    if (!opened || opened.plugin.manifest.name !== appName) return false;
    const room = this.store.findRoom(roomId);
    if (!room || !room.plugins.includes(appName)) return false;
    return [...this.openedIn.values()].some(
      (pointer) => pointer.documentId === documentId && pointer.app === appName && this.roomIdOfPointer(pointer.conversationId) === roomId,
    );
  }

  /** Drops open pointers for apps that were turned off in a room, closing documents nobody else holds. */
  forgetRoomApps(roomId: string, removedApps: readonly string[]) {
    if (removedApps.length === 0) return;
    const removed = new Set(removedApps);
    let changed = false;
    for (const [key, pointer] of [...this.openedIn]) {
      if (!removed.has(pointer.app)) continue;
      if (this.roomIdOfPointer(pointer.conversationId) !== roomId) continue;
      this.openedIn.delete(key);
      if (!this.broughtAgentRoom(pointer.conversationId)) this.store.forgetOpenApp(pointer.conversationId, pointer.app);
      changed = true;
    }
    if (!changed) return;
    for (const opened of [...this.documents.values()]) if (!this.isHeld(opened)) this.close(opened.id);
    this.publishOpenApps();
  }

  /** Drops open pointers for apps turned off in a workspace's sandbox, closing documents nobody else holds. */
  /** Forgets open apps disabled for a workspace's normal (non-room, non-sandbox) conversations. */
  forgetWorkspaceApps(workspaceId: string, removedApps: readonly string[]) {
    if (removedApps.length === 0) return;
    const removed = new Set(removedApps);
    let changed = false;
    for (const [key, pointer] of [...this.openedIn]) {
      if (!removed.has(pointer.app)) continue;
      const conversation = this.store.findConversation(pointer.conversationId);
      if (!conversation || conversation.workspaceId !== workspaceId || conversation.roomId !== undefined || sandboxOfConversation(this.store, conversation) !== null) continue;
      this.openedIn.delete(key);
      this.store.forgetOpenApp(pointer.conversationId, pointer.app);
      changed = true;
    }
    if (!changed) return;
    for (const opened of [...this.documents.values()]) if (!this.isHeld(opened)) this.close(opened.id);
    this.publishOpenApps();
  }

  forgetWorkspaceSandboxApps(workspaceId: string, removedApps: readonly string[]) {
    if (removedApps.length === 0) return;
    const removed = new Set(removedApps);
    const owner = workspaceSandbox(workspaceId);
    let changed = false;
    for (const [key, pointer] of [...this.openedIn]) {
      if (!removed.has(pointer.app)) continue;
      const conversation = this.store.findConversation(pointer.conversationId);
      if (!conversation || !belongsToSandbox(conversation, owner)) continue;
      this.openedIn.delete(key);
      this.store.forgetOpenApp(pointer.conversationId, pointer.app);
      changed = true;
    }
    if (!changed) return;
    for (const opened of [...this.documents.values()]) if (!this.isHeld(opened)) this.close(opened.id);
    this.publishOpenApps();
  }

  /** Drops open app pointers held by a brought agent that left a room. */
  forgetBroughtAgent(roomId: string, agentId: string) {
    const standIn = agentStandIn(roomId, agentId);
    let changed = false;
    for (const pointer of this.pointersOf(standIn)) {
      this.openedIn.delete(pointerKeyOf(standIn, pointer.app));
      changed = true;
    }
    if (!changed) return;
    for (const opened of [...this.documents.values()]) if (!this.isHeld(opened)) this.close(opened.id);
    this.publishOpenApps();
  }

  /** The view's code for a path the canvas assets serve, or null when no plugin's view is there. */
  viewCode(pathname: string): Uint8Array<ArrayBuffer> | null {
    return this.plugins.find((plugin) => appViewPath(plugin) === pathname)?.view.code ?? null;
  }

  /** What every conversation has open, each its own app tab: an app open on two files in one workspace shows twice. */
  openApps(): OpenApp[] {
    return [...this.openedIn.values()].map((pointer) => this.openAppOf(pointer));
  }

  /** Says whether an app's view asks over the app and workspace of the document it names: a view reaches no file of another's. */
  shownOver(documentId: string, workspaceId: string, appName: string) {
    const opened = this.documentOf(documentId);
    if (opened.workspaceId !== workspaceId || opened.plugin.manifest.name !== appName) throw new AppFileRefused(404, `No ${appName} document of this workspace is open as ${documentId}.`);
  }

  /**
   * The document of an app that a view naming only its folder and app shows, as phones did before each conversation had a
   * document of its own: the one a conversation of that folder showed last, or null when none has the app open.
   */
  lastShownIn(folderId: string, appName: string): string | null {
    const shownLast = this.openedInForFolder(folderId)
      .filter((pointer) => pointer.app === appName)
      .reduce<OpenedIn | null>((last, pointer) => (last === null || (pointer.shownAt ?? 0) >= (last.shownAt ?? 0) ? pointer : last), null);
    return shownLast?.documentId ?? null;
  }

  /** What a page that shows an open document gets, or null when that document closed. */
  state(documentId: string): AppDocumentState | null {
    const opened = this.documents.get(documentId);
    return opened ? this.stateOf(opened) : null;
  }

  /** Opens again, quietly, what each conversation had open, as the store kept it. */
  async reopenAll() {
    for (const { conversationId, workspaceId: folderId, app, file } of this.store.listOpenApps()) {
      if (!this.worksIn(conversationId, folderId)) {
        this.store.forgetOpenApp(conversationId, app);
        continue;
      }
      try {
        await this.open(conversationId, app, file, { kind: "quiet" });
      } catch (error) {
        if (error instanceof GoneWhileAway) this.store.forgetOpenApp(conversationId, app);
        console.warn(`Couldn't open ${app} on ${file} again for ${conversationId}: ${messageOf(error)}`);
      }
    }
  }

  /** Whether the conversation works in that folder, where what it kept open lies: a file it kept in a folder it no longer works in is opened nowhere else. */
  private worksIn(conversationId: string, folderId: string) {
    const conversation = this.store.findConversation(conversationId);
    return conversation !== undefined && workingCopyIdOf(conversation) === folderId;
  }

  /**
   * Opens the conversation's app on the file, in its own tab. The file makes the document: a conversation that already
   * has it open keeps its own tab on it, and one document serves them both.
   */
  async open(conversationId: string, appName: string, file: string, opening: AppOpening = { kind: "opened" }): Promise<OpenApp> {
    return this.afterOpeningsOf(conversationId, appName, () => this.openNow(conversationId, appName, file, opening));
  }

  /**
   * Opens the conversation's app on the file as its user asked with /<app>:open: as app_open does, but never off a task
   * under way that only this conversation holds, which leaving would stop.
   */
  async openAsUserAsked(conversationId: string, appName: string, file: string): Promise<OpenApp> {
    return this.afterOpeningsOf(conversationId, appName, () =>
      this.openNow(conversationId, appName, file, { kind: "opened" }, (leaving) => this.taskLeftBehind(leaving, conversationId, appName)),
    );
  }

  /**
   * Opens a document another conversation of the workspace has, in this conversation, as its user asked to see it here:
   * after any open already under way for this conversation's app, so the choice the user made last is the one that stands.
   */
  async useIn(conversationId: string, documentId: string): Promise<OpenApp> {
    const appName = this.documentOf(documentId).plugin.manifest.name;
    return this.afterOpeningsOf(conversationId, appName, () => this.takenUpByUser(conversationId, appName, documentId));
  }

  /** The take-up itself, once the conversation's other openings have settled: of a document in the folder it works in, and never off a task that only it holds. */
  private takenUpByUser(conversationId: string, appName: string, documentId: string): OpenApp {
    const opened = this.documentOf(documentId);
    if (opened.workspaceId !== workingCopyIdOf(this.conversationOf(conversationId))) throw new AppProblem(`${documentWords(opened)} is open in another folder than the one this conversation works in.`);
    const refusal = this.refusalToLeave(conversationId, appName, opened, (leaving) => this.taskLeftBehind(leaving, conversationId, appName));
    if (refusal !== null) throw refusal;
    return this.openAppOf(this.noteOpenedIn(conversationId, opened, { kind: "opened" }));
  }

  /** Runs an opening of this conversation's app once the openings already under way have ended, so each ends on the file asked for last. */
  private afterOpeningsOf<T>(conversationId: string, appName: string, opening: () => T | Promise<T>): Promise<T> {
    return this.chainedOn(this.openings, pointerKeyOf(conversationId, appName), opening);
  }

  /** Runs its turn once what is already under way under that key has ended, and holds the key while it does. */
  private async chainedOn<T>(underWay: Map<string, Promise<unknown>>, key: string, turn: () => T | Promise<T>): Promise<T> {
    const queued = (underWay.get(key) ?? Promise.resolve()).catch(() => {}).then(turn);
    underWay.set(key, queued);
    try {
      return await queued;
    } finally {
      if (underWay.get(key) === queued) underWay.delete(key);
    }
  }

  /**
   * Validates the app and file path an agent is about to open without reading or creating anything on disk,
   * and reports whether the document is already open in this room so strict rooms only gate new files.
   */
  describeOpenForApproval(conversationId: string, appName: string, file: string): { app: string; appTitle: string; file: string; alreadyOpen: boolean } {
    const plugin = this.plugin(appName);
    const brought = this.broughtAgentRoom(conversationId);
    const conversation = brought ? null : this.conversationOf(conversationId);
    const room = brought ? brought.room : typeof conversation?.roomId === "string" ? this.store.findRoom(conversation.roomId) : undefined;
    if ((brought || typeof conversation?.roomId === "string") && !room?.plugins.includes(appName)) {
      throw new AppProblem(`${plugin.manifest.title} isn't enabled in this room.`);
    }
    const { workspace } = brought ? this.folderOfRoom(brought.room) : this.folderOf(conversation!);
    const documentFile = this.guarded(() => plugin.host.documentFor?.(file)) ?? file;
    const target = fileInWorkspace(workspace.path, documentFile);
    if (documentFile !== file) fileInWorkspace(workspace.path, file);
    const filed = filedAs(workspace, plugin, target.path);
    const existing = this.documents.get(documentIdOf(filed.key)) ?? this.openUnderAnotherSpelling(workspace, plugin, filed);
    const alreadyOpen =
      existing !== undefined &&
      room !== undefined &&
      [...this.openedIn.values()].some((pointer) => pointer.documentId === existing.id && this.roomIdOfPointer(pointer.conversationId) === room.id);
    return { app: plugin.manifest.name, appTitle: plugin.manifest.title, file: target.file, alreadyOpen };
  }

  /**
   * Validates and names the task an agent is about to run without starting it, so a room can ask an approver first.
   */
  describeTaskForApproval(conversationId: string, appName: string | undefined, name: string): { app: string; appTitle: string; taskTitle: string; file: string } {
    const { opened } = this.openFor(conversationId, appName);
    const { manifest, host } = opened.plugin;
    const task = Object.hasOwn(host.tasks ?? {}, name) ? host.tasks![name]! : null;
    if (!task) {
      const names = taskNamesOf(opened.plugin);
      throw new AppProblem(`${manifest.title} has no task called ${name}; ${names.length > 0 ? `its tasks: ${names.join(", ")}` : "it has no tasks"}.`);
    }
    if (opened.running) throw new AppProblem(`${opened.running.state.title} is still running; wait for it to end, or stop it in the app.`);
    if (opened.problem) throw refusalOf(opened);
    return { app: manifest.name, appTitle: manifest.title, taskTitle: task.title, file: opened.file };
  }

  /**
   * Starts one of the app's tasks on the conversation's document, or on the workspace's one it takes up, bringing its
   * tab forward; `ended` resolves to the task's summary once it is done, or rejects with its problem.
   */
  startTask(conversationId: string, appName: string | undefined, name: string, author: AppAuthor): { ended: Promise<string>; file: string; takenUp: TakenUp } {
    const { opened, takenUp } = this.openFor(conversationId, appName);
    if (author.kind === "agent") this.showIn(opened, author.conversationId);
    return { ...this.startTaskOn(opened, name, author), file: opened.file, takenUp };
  }

  /** Changes the conversation's document, and says which file it was, as another conversation may have moved it since the agent looked. */
  async apply(conversationId: string, appName: string | undefined, operation: unknown, author: AppAuthor): Promise<AppChange & { file: string; takenUp: TakenUp }> {
    const { opened, takenUp } = this.openFor(conversationId, appName);
    if (author.kind === "agent") this.noteOpenedIn(author.conversationId, opened, { kind: "quiet" });
    try {
      return { ...(await this.applyTo(opened, operation, author)), file: opened.file, takenUp };
    } catch (error) {
      const pointer = this.openedIn.get(pointerKeyOf(conversationId, opened.plugin.manifest.name));
      const movedSinceRead = pointer !== undefined && pointer.documentId === opened.id && opened.historyMoves > pointer.historyMovesRead;
      if (!(error instanceof AppProblem) || !movedSinceRead) throw error;
      throw new AppProblem(`${error.message} The user has undone or redone changes since you last read the document: call app_state.`);
    }
  }

  /** The user takes back the latest entry of the document's history: one change, or all an agent made in one turn. */
  undoFromView(documentId: string): Promise<void> {
    const opened = this.documentOf(documentId);
    return this.movedInHistory(opened, () => {
      const entry = undoableEntry(appHistoryEntries(opened.changes));
      if (!entry) throw new AppProblem("There is nothing to undo.");
      const document = [...entry.changes].reverse().reduce((document, change) => this.withChangeUndone(opened, document, change), opened.document);
      return { document, applied: () => entry.changes.forEach((change) => (change.undone = true)), changed: entry.changes };
    });
  }

  /** The user brings back the entry taken back last, as whoever made its changes. */
  redoFromView(documentId: string): Promise<void> {
    const opened = this.documentOf(documentId);
    return this.movedInHistory(opened, () => {
      const entry = redoableEntry(appHistoryEntries(opened.changes));
      if (!entry) throw new AppProblem("There is nothing to redo.");
      let document = opened.document;
      const inverses = entry.changes.map((change) => {
        const redone = this.withChangeRedone(opened, document, change);
        document = redone.document;
        return redone.inverse;
      });
      const applied = () =>
        entry.changes.forEach((change, index) => {
          delete change.undone;
          change.inverse = inverses[index];
        });
      return { document, applied, changed: entry.changes };
    });
  }

  /** An operation the user made in an open document's view. */
  async applyFromView(documentId: string, operation: unknown): Promise<AppChange & { file: string }> {
    const opened = this.documentOf(documentId);
    return { ...(await this.applyTo(opened, operation, { kind: "you" })), file: opened.file };
  }

  /**
   * The document in the plugin's words, and the latest changes, for the agent, saying first what it took up from
   * another conversation, since the agent asked for the app without opening a file of its own.
   */
  describe(conversationId: string, appName: string | undefined, { namesGuide = false }: { namesGuide?: boolean } = {}): string {
    const { opened, takenUp } = this.openFor(conversationId, appName);
    const pointer = this.openedIn.get(pointerKeyOf(conversationId, opened.plugin.manifest.name));
    if (pointer?.documentId === opened.id) pointer.historyMovesRead = opened.historyMoves;
    return takenUpWords(takenUp) + this.described(opened, namesGuide, pointer?.selection ?? null);
  }

  /**
   * Keeps what a conversation's user has selected in its app's view, for app_state to tell its agent; nothing is sent to
   * the agent. A view still showing a document the conversation has left says nothing of the one it holds now.
   */
  selectFromView(conversationId: string, appName: string, documentId: string, reported: unknown) {
    const pointer = this.openedIn.get(pointerKeyOf(conversationId, appName));
    if (pointer?.documentId === documentId) pointer.selection = appSelectionFrom(reported);
  }

  /**
   * Starts a task a view asked for. Two views of one document may both ask for it, as a media view asks for its probe, so
   * the same task already running is no problem: the views show it under way.
   */
  runFromView(documentId: string, name: string): Promise<unknown> {
    const opened = this.documentOf(documentId);
    if (opened.running?.state.name === name) return Promise.resolve();
    return this.startTaskOn(opened, name, { kind: "you" }).ended.catch(() => {});
  }

  /** Stops the task an open document has under way. */
  stopTask(documentId: string) {
    this.documentOf(documentId).running?.aborts.abort();
  }

  /**
   * Refuses a room's person what isn't theirs to see of an open document's workspace. Under ask-everything, only the
   * open document itself is shown; otherwise a guest also streams non-ignored media and members and up see the files
   * git tracks or doesn't ignore (and outside a repository, every project file except dotenv files) and its history.
   */
  async refuseUnshown(documentId: string, role: RoomRole, asked: AppViewAsk, permissions: PermissionPreset = "read-freely") {
    const opened = this.documentOf(documentId);
    if (typeof asked === "string") {
      if (permissions === "ask-everything") {
        throw new AppFileRefused(403, "This room asks before reading the workspace, so its files and history stay the owner's.");
      }
      if (role === "guest") throw new AppFileRefused(403, "A guest sees the document alone, not the workspace's files or history.");
      return;
    }
    const path = "read" in asked ? asked.read : asked.stream;
    const file = viewedFile(opened, path);
    if (file === realPathOrNull(opened.path)) return;
    if (permissions === "ask-everything") {
      throw new AppFileRefused(403, `This room asks before reading the workspace, so ${path} stays the owner's.`);
    }
    if (role === "guest" && !("stream" in asked && isMedia(file))) throw new AppFileRefused(403, `A guest sees the document and its media alone, not ${path}.`);
    const fromWorkspace = toPosix(relative(realPathOrNull(opened.workspacePath)!, file));
    if (!(await isProjectFile(opened.workspacePath, fromWorkspace))) throw new AppFileRefused(403, `${path} isn't one of the files the room sees: what git ignores stays the owner's.`);
    if (isDotenvFile(fromWorkspace)) {
      throw new AppFileRefused(403, `${path} isn't one of the files the room sees: environment files stay the owner's.`);
    }
  }

  /** The real path of a file for an open document's view, named from the folder of that document and anywhere in its workspace. */
  fileForView(documentId: string, path: unknown, maxBytes = this.maxFileBytes): string {
    const file = viewedFile(this.documentOf(documentId), path);
    const stats = statSync(file);
    if (!stats.isFile()) throw new AppFileRefused(400, `${path} isn't a file.`);
    if (stats.size > maxBytes) throw new AppFileRefused(413, `${path} is larger than ${maxBytes / 1024 / 1024} MB.`);
    return file;
  }

  /** An address on the canvas assets that streams a file for an open document's view, of any size, while the document stays open. */
  mediaGrant(documentId: string, path: unknown, roomScope?: { roomId: string; personId: string }): AppMediaGrant {
    const scope = roomScope ? `room:${roomScope.roomId}:person:${roomScope.personId}` : undefined;
    return this.media.grant(documentId, this.fileForView(documentId, path, Infinity), scope);
  }

  /** Ends media grants issued to non-owner room callers in `roomId` (optionally for one person alone). */
  revokeRoomMedia(roomId: string, personId?: string) {
    if (personId !== undefined) this.media.revokeWhere((scope) => scope === `room:${roomId}:person:${personId}`);
    else this.media.revokeWhere((scope) => scope.startsWith(`room:${roomId}:person:`));
  }

  /** Ends every room media grant issued to `personId` across all rooms (e.g. when their devices are revoked). */
  revokePersonMedia(personId: string) {
    this.media.revokeWhere((scope) => scope.endsWith(`:person:${personId}`));
  }

  /** The files of the workspace an open document is in, for its view to show; omits dotenv files for room people. */
  async workspaceFiles(documentId: string, forRoomPerson = false): Promise<AppWorkspaceFiles> {
    const { workspacePath } = this.documentOf(documentId);
    const listed = await projectFiles(workspacePath);
    if (!forRoomPerson) return listed;
    return { ...listed, files: listed.files.filter((file) => !isDotenvFile(file)) };
  }

  /**
   * The git refs of the workspace an open document is in, for its view; from then on, its views hear when HEAD or the tags
   * move. A workspace that isn't a repository yet is watched once a later call finds that it is.
   */
  async gitRefs(documentId: string): Promise<AppGitRefs | null> {
    const opened = this.documentOf(documentId);
    // Armed before the refs are read, so a commit in between still reaches the views.
    await this.watchGitOf(opened);
    return workspaceGitRefs(opened.workspacePath);
  }

  /** A file of an open document's workspace, named from it, as it is at a git ref; null when it isn't there at that ref. */
  gitFileAt(documentId: string, ref: unknown, path: unknown, forRoomPerson = false): Promise<ArrayBuffer | null> {
    if (forRoomPerson && typeof path === "string") {
      const normalized = toPosix(path).replace(/^\/+/, "");
      if (isDotenvFile(normalized) || !isScannedPath(normalized)) {
        throw new AppFileRefused(403, `${path} isn't one of the files the room sees.`);
      }
    }
    return workspaceFileAt(this.documentOf(documentId).workspacePath, ref, path, this.maxFileBytes);
  }

  /** The files of an open document's workspace that differ from a git ref, named from it. */
  gitChangedSince(documentId: string, ref: unknown): Promise<string[]> {
    return workspaceChangedSince(this.documentOf(documentId).workspacePath, ref);
  }

  /** Watches the workspace's git folders, unless they are watched already; one that isn't a repository is tried again next time. */
  private async watchGitOf(opened: AppDocument) {
    const { workspaceId, workspacePath } = opened;
    const known = this.gitWatches.get(workspaceId);
    if (known) return void (await known.ready);
    const watch = watchWorkspaceGit(workspacePath, () => {
      this.gitChanges.set(workspaceId, (this.gitChanges.get(workspaceId) ?? 0) + 1);
      for (const each of this.documents.values()) if (each.workspaceId === workspaceId) this.publisher.stateChanged(this.stateOf(each));
    });
    this.gitWatches.set(workspaceId, watch);
    if (await watch.ready) return;
    watch.stop();
    if (this.gitWatches.get(workspaceId) === watch) this.gitWatches.delete(workspaceId);
  }

  /**
   * Opens the conversation's app on another existing file of its workspace, as its view asks: as app_open does, but
   * bringing no tab forward. The task the document left would stop is refused until it ends, unless another conversation
   * holds that document too and its task goes on running for them.
   */
  async openFromView(conversationId: string, appName: string, file: unknown): Promise<OpenApp> {
    if (typeof file !== "string" || file === "" || isAbsolute(file)) throw new AppFileRefused(400, "Give the file's path relative to the workspace.");
    return this.afterOpeningsOf(conversationId, appName, () => this.movedFrom(conversationId, appName, file));
  }

  /** The move itself, once the conversation's other openings have settled: the document it leaves, the task under way on it, and the file asked for are all read here, as they stand when the move happens. */
  private async movedFrom(conversationId: string, appName: string, file: string): Promise<OpenApp> {
    const { opened } = this.openFor(conversationId, appName);
    const { path, file: named } = fileInWorkspace(opened.workspacePath, file);
    if (isInGitFolder(named)) throw new AppFileRefused(403, `${file} is in the repository's .git folder.`);
    if (!statSync(path, { throwIfNoEntry: false })?.isFile()) throw new AppFileRefused(404, `${file} doesn't exist.`);
    return this.openNow(conversationId, appName, file, { kind: "in-view" }, (leaving) => this.taskLeftBehind(leaving, conversationId, appName));
  }

  /** Why the app may not be moved off the document it holds: a task under way on it that no other conversation would go on holding. */
  private taskLeftBehind(leaving: AppDocument, conversationId: string, appName: string): AppProblem | null {
    if (!leaving.running || !this.heldOnlyBy(leaving, conversationId, appName)) return null;
    return new AppFileRefused(409, `${leaving.running.state.title} is still running; wait for it to end, or stop it, before opening another file.`);
  }

  /** Whether this one conversation is the only one holding that document, so its leaving closes it and stops what runs on it. */
  private heldOnlyBy(opened: AppDocument, conversationId: string, appName: string) {
    return [...this.openedIn.values()].every((pointer) => pointer.documentId !== opened.id || (pointer.conversationId === conversationId && pointer.app === appName));
  }

  /** The file a path on the canvas assets streams, while its document is open. */
  mediaFile(pathname: string): string | null {
    return this.media.fileAt(pathname);
  }

  /** Tells the views of the workspace's documents to list its files again, as a task, an agent's turn or an open may have changed them. */
  filesMayHaveChanged(workspaceId: string) {
    this.filesChanges.set(workspaceId, (this.filesChanges.get(workspaceId) ?? 0) + 1);
    for (const opened of this.documents.values()) if (opened.workspaceId === workspaceId) this.publisher.stateChanged(this.stateOf(opened));
  }

  forgetWorkspace(workspaceId: string) {
    this.closeMatching((opened) => opened.ownerId === workspaceId);
  }

  /** Closes the documents open in a worktree whose folder is gone. */
  forgetFolder(folderId: string) {
    this.closeMatching((opened) => opened.workspaceId === folderId);
  }

  /** Takes away what a conversation had open, closing the documents no other conversation holds. */
  forgetConversation(conversationId: string) {
    for (const pointer of this.pointersOf(conversationId)) this.openedIn.delete(pointerKeyOf(conversationId, pointer.app));
    for (const opened of [...this.documents.values()]) if (!this.isHeld(opened)) this.close(opened.id);
    this.publishOpenApps();
  }

  stop() {
    for (const opened of [...this.documents.values()]) this.close(opened.id);
    this.openedIn.clear();
  }

  /** Opted-in plugins for a conversation running in its workspace's sandbox; null when it runs on this computer or in a room. */
  private workspaceSandboxPluginsOf(conversation: Conversation | null): string[] | null {
    if (!conversation || conversation.roomId !== undefined) return null;
    if (sandboxOfConversation(this.store, conversation) === null) return null;
    return this.store.findWorkspace(conversation.workspaceId)?.sandboxPlugins ?? [];
  }

  /**
   * What the agent's tools work on: the document this conversation has open in the app, or the one its workspace (or room) has,
   * which this conversation takes up quietly and is told it did. Where the workspace holds several, they are named.
   */
  private openFor(conversationId: string, appName: string | undefined): { opened: AppDocument; takenUp: TakenUp } {
    const brought = this.broughtAgentRoom(conversationId);
    const conversation = brought ? null : this.conversationOf(conversationId);
    const roomId = brought ? brought.room.id : typeof conversation?.roomId === "string" ? conversation.roomId : null;
    const room = brought ? brought.room : roomId ? this.store.findRoom(roomId) : undefined;
    if (roomId && appName !== undefined && !room?.plugins.includes(appName)) {
      throw new AppProblem(`${appName} isn't enabled in this room.`);
    }
    const sandboxPlugins = this.workspaceSandboxPluginsOf(conversation);
    if (sandboxPlugins !== null && appName !== undefined && !sandboxPlugins.includes(appName)) {
      throw new AppProblem(`${appName} isn't enabled in this sandbox.`);
    }
    const workspaceApps = !room && sandboxPlugins === null && conversation ? this.enabledInWorkspace(conversation.workspaceId) : null;
    if (workspaceApps !== null && appName !== undefined && this.plugins.some(({ manifest }) => manifest.name === appName) && !workspaceApps.includes(appName)) {
      throw new AppProblem(`${appName} isn't enabled in this workspace.`);
    }
    const allowed = room ? new Set(room.plugins) : sandboxPlugins !== null ? new Set(sandboxPlugins) : workspaceApps !== null ? new Set(workspaceApps) : null;
    const here = this.pointersOf(conversationId, appName).filter((pointer) => allowed === null || allowed.has(pointer.app));
    if (here.length > 1) throw new AppProblem(`Several apps are open in this conversation (${this.wordsOf(here.map((pointer) => this.documentOf(pointer.documentId)))}); say which with app.`);
    if (here.length === 1) return { opened: this.documentOf(here[0]!.documentId), takenUp: null };
    const elsewhere = roomId
      ? this.documentsOpenInRoom(roomId, appName, allowed)
      : this.documentsOpenIn(workingCopyIdOf(conversation!), appName, allowed);
    if (elsewhere.length === 1) {
      const opened = elsewhere[0]!;
      this.noteOpenedIn(conversationId, opened, { kind: "quiet" });
      return { opened, takenUp: documentWords(opened) };
    }
    if (elsewhere.length > 1) throw new AppProblem(`${this.wordsOf(elsewhere)} are open in other conversations of this ${roomId ? "room" : "workspace"}; open the one you want with app_open.`);
    const others = this.pointersOf(conversationId)
      .filter((pointer) => allowed === null || allowed.has(pointer.app))
      .map((pointer) => this.documentOf(pointer.documentId));
    if (others.length > 0) throw new AppProblem(`${appName} isn't open in this conversation; open here: ${this.wordsOf(others)}.`);
    const available = allowed ? this.plugins.filter(({ manifest }) => allowed.has(manifest.name)) : this.plugins;
    throw new AppProblem(`No app is open in this conversation${appName === undefined ? "" : ` called ${appName}`}. Open one with app_open; installed: ${available.map(({ manifest }) => manifest.name).join(", ") || "none"}.`);
  }

  /**
   * Opens the file and puts this conversation's app on it, refusing where the file can't be reached or the conversation
   * or its document went while the file was being read. `refuseLeaving` is asked, at the moment of the move and not
   * before, whether the app may leave the document it holds then.
   */
  private async openNow(
    conversationId: string,
    appName: string,
    file: string,
    opening: AppOpening,
    refuseLeaving?: (leaving: AppDocument) => AppProblem | null,
  ): Promise<OpenApp> {
    const plugin = this.plugin(appName);
    const brought = this.broughtAgentRoom(conversationId);
    const conversation = brought ? null : this.conversationOf(conversationId);
    const room = brought ? brought.room : typeof conversation?.roomId === "string" ? this.store.findRoom(conversation.roomId) : undefined;
    if ((brought || typeof conversation?.roomId === "string") && !room?.plugins.includes(appName)) {
      throw new AppProblem(`${plugin.manifest.title} isn't enabled in this room.`);
    }
    const sandboxPlugins = this.workspaceSandboxPluginsOf(conversation);
    if (sandboxPlugins !== null && !sandboxPlugins.includes(appName)) {
      throw new AppProblem(`${plugin.manifest.title} isn't enabled in this sandbox.`);
    }
    if (!room && sandboxPlugins === null && conversation && !this.enabledInWorkspace(conversation.workspaceId).includes(appName)) {
      throw new AppProblem(`${plugin.manifest.title} isn't enabled in this workspace.`);
    }
    const { workspace, ownerId } = brought ? this.folderOfRoom(brought.room) : this.folderOf(conversation!);
    const documentFile = this.guarded(() => plugin.host.documentFor?.(file)) ?? file;
    const target = fileInWorkspace(workspace.path, documentFile);
    const openedFile = documentFile === file ? undefined : toPosix(relative(dirname(target.path), fileInWorkspace(workspace.path, file).path));
    const filed = filedAs(workspace, plugin, target.path);
    this.opensUnderWay.set(filed.key, (this.opensUnderWay.get(filed.key) ?? 0) + 1);
    let opened: AppDocument;
    try {
      opened = await this.documentOpening(plugin, workspace, ownerId, target, filed, openedFile, opening);
    } finally {
      this.oneOpenLessOf(filed.key);
    }
    const stillHere = brought ? this.broughtAgentRoom(conversationId) !== null : Boolean(this.store.findConversation(conversationId));
    if (!stillHere) throw this.goneBeforeItWasHeld(opened, new AppProblem(`No conversation ${conversationId} holds an app open.`));
    if (!this.isStillOpen(opened)) throw this.goneBeforeItWasHeld(opened, new AppProblem(`${documentWords(opened)} closed while it was being opened; open it again with app_open.`));
    const refusal = refuseLeaving === undefined ? null : this.refusalToLeave(conversationId, appName, opened, refuseLeaving);
    if (refusal !== null) throw this.goneBeforeItWasHeld(opened, refusal);
    return this.openAppOf(this.noteOpenedIn(conversationId, opened, opening));
  }

  /** Why the app may not leave the document it holds in that app for `going`, at this moment; null when it holds none, stays on it, or may leave it. */
  private refusalToLeave(conversationId: string, appName: string, going: AppDocument, refuseLeaving: (leaving: AppDocument) => AppProblem | null): AppProblem | null {
    const held = this.openedIn.get(pointerKeyOf(conversationId, appName));
    const leaving = held === undefined ? undefined : this.documents.get(held.documentId);
    return leaving === undefined || leaving.id === going.id ? null : refuseLeaving(leaving);
  }

  private oneOpenLessOf(key: string) {
    const left = (this.opensUnderWay.get(key) ?? 1) - 1;
    if (left > 0) this.opensUnderWay.set(key, left);
    else this.opensUnderWay.delete(key);
  }

  /** Why an open is refused when its conversation went, its document closed, or it may not leave the one it holds: a document nobody holds anymore goes with it. */
  private goneBeforeItWasHeld(opened: AppDocument, why: AppProblem) {
    this.closeUnlessHeld(opened.id);
    return why;
  }

  /**
   * The document of that file in that folder, read from it or started on it: two conversations opening one file at once
   * start it once. The folder is part of the document's name because two workspaces can cover one folder, and a file
   * opened from each is a document of its own workspace, answerable to its own conversations.
   */
  private async documentOpening(
    plugin: AppPlugin,
    workspace: Workspace,
    ownerId: string,
    target: { path: string; file: string },
    filed: Filed,
    openedFile: string | undefined,
    opening: AppOpening,
  ): Promise<AppDocument> {
    const already = this.documents.get(documentIdOf(filed.key)) ?? this.openUnderAnotherSpelling(workspace, plugin, filed);
    if (already) return this.refreshUnlessRead(already, opening);
    const making = this.making.get(filed.key);
    if (making) return making;
    const made = this.readDocument(plugin, workspace, ownerId, target, filed, openedFile, opening);
    this.making.set(filed.key, made);
    try {
      return await made;
    } finally {
      if (this.making.get(filed.key) === made) this.making.delete(filed.key);
    }
  }

  /**
   * An open document of that folder and app whose file another program saved under another spelling of its name: Windows
   * then lists the file by the new spelling, which files it under another key.
   */
  private openUnderAnotherSpelling(workspace: Workspace, plugin: AppPlugin, filed: Filed): AppDocument | undefined {
    const folder = dirname(filed.path);
    const name = foldedName(basename(filed.path));
    return [...this.documents.values()].find(
      (opened) =>
        opened.workspaceId === workspace.id &&
        opened.plugin.manifest.name === plugin.manifest.name &&
        dirname(opened.path) === folder &&
        foldedName(basename(opened.path)) === name &&
        listedPathOrNull(opened.path) === filed.path,
    );
  }

  /**
   * Reads the file, or makes it where it doesn't exist. A link to nothing is refused before anything is made: Windows
   * would make the file it leads to, wherever that is.
   */
  private async readDocument(
    plugin: AppPlugin,
    workspace: Workspace,
    ownerId: string,
    target: { path: string; file: string },
    filed: Filed,
    openedFile: string | undefined,
    opening: AppOpening,
  ): Promise<AppDocument> {
    const text = textOrNull(filed.path, target.file);
    if (text === null && isLinkToNothing(filed.path)) throw new AppProblem(`${target.file} can't be made: it is a link to a file that doesn't exist.`);
    if (text === null && opening.kind === "quiet") throw new GoneWhileAway(`${target.file} was deleted or moved while Mirador was off.`);
    const document = text === null ? this.created(plugin, target.file, openedFile) : this.guarded(() => plugin.host.parse(text));
    const logOf: AppChangeLogOf = { workspaceId: ownerId, folderId: workspace.id, app: plugin.manifest.name, file: target.file };
    if (text === null) this.store.forgetAppChanges(logOf);
    const log = this.store.appChangeLog<LoggedChange>(logOf);
    const opened: AppDocument = {
      id: documentIdOf(filed.key),
      plugin,
      workspaceId: workspace.id,
      ownerId,
      workspacePath: workspace.path,
      file: target.file,
      path: filed.path,
      key: filed.key,
      document,
      problem: null,
      fileProblem: null,
      changes: log.changes,
      nextSeq: log.nextSeq,
      historyMoves: 0,
      knownHash: text === null ? null : hashOf(text),
      queue: Promise.resolve(),
      watchers: [],
      watchedFolder: null,
      unwatchableFolder: null,
      settling: undefined,
      armChecks: [],
      running: null,
      task: null,
    };
    if (text === null && !(await this.madeFirst(opened, this.guarded(() => plugin.host.serialize(document))))) {
      return this.madeElsewhere(plugin, workspace, ownerId, target, filed, openedFile, opening);
    }
    const editedWhileClosed = text !== null && log.changes.length > 0 && log.knownHash !== opened.knownHash;
    if (editedWhileClosed) this.logged(opened, { kind: "outside" }, OUTSIDE_EDIT_SUMMARY, [], text, null);
    this.documents.set(opened.id, opened);
    this.watch(opened);
    this.filesMayHaveChanged(opened.workspaceId);
    return opened;
  }

  /**
   * The document of a new file someone else made first, between this open looking for it and making it: another
   * conversation, perhaps under another spelling of its name on a folder that ignores case, or another program.
   */
  private madeElsewhere(
    plugin: AppPlugin,
    workspace: Workspace,
    ownerId: string,
    target: { path: string; file: string },
    filed: Filed,
    openedFile: string | undefined,
    opening: AppOpening,
  ) {
    const existing = filedAs(workspace, plugin, filed.path);
    if (existing.key === filed.key) return this.readDocument(plugin, workspace, ownerId, target, filed, openedFile, opening);
    const named = { path: existing.path, file: toPosix(join(dirname(target.file), basename(existing.path))) };
    return this.documentOpening(plugin, workspace, ownerId, named, existing, undefined, opening);
  }

  /**
   * Reads the file again, as whoever opens it now may have fixed it, and writes the document back to it when it is gone and
   * they asked for it there by name; a task under way is left to write it.
   */
  private refreshUnlessRead(opened: AppDocument, opening: AppOpening): Promise<AppDocument> {
    if (opened.running) return Promise.resolve(opened);
    return this.queued(opened, async () => {
      if (!this.isStillOpen(opened)) return opened;
      this.takeInWhatChanged(opened);
      if (opened.fileProblem === "gone" && opening.kind === "opened") await this.makeAgain(opened);
      return opened;
    });
  }

  /** Writes the document back to its file, gone from under it, as whoever opens the file asks for it there again. */
  private async makeAgain(opened: AppDocument) {
    const made = await this.madeFirst(opened, this.guarded(() => opened.plugin.host.serialize(opened.document)));
    if (!this.isStillOpen(opened)) return;
    this.watch(opened);
    if (!made) return this.takeOutsideEdit(opened);
    opened.problem = null;
    opened.fileProblem = null;
    this.filesMayHaveChanged(opened.workspaceId);
  }

  /** Gives this conversation the document, bringing its tab forward when its agent opened it, and closing the one it leaves that nobody else holds. */
  private noteOpenedIn(conversationId: string, opened: AppDocument, opening: AppOpening): OpenedIn {
    const key = pointerKeyOf(conversationId, opened.plugin.manifest.name);
    const before = this.openedIn.get(key);
    if (before?.documentId === opened.id && opening.kind !== "opened") return before;
    const pointer: OpenedIn = {
      conversationId,
      app: opened.plugin.manifest.name,
      documentId: opened.id,
      shownAt: opening.kind === "opened" ? Date.now() : null,
      openedInView: opening.kind === "in-view",
      selection: before?.documentId === opened.id ? before.selection : null,
      historyMovesRead: before?.documentId === opened.id ? before.historyMovesRead : opened.historyMoves,
    };
    if (!this.broughtAgentRoom(conversationId)) this.store.saveOpenApp(conversationId, opened.ownerId, opened.workspaceId, pointer.app, opened.file);
    this.openedIn.set(key, pointer);
    if (opening.kind !== "quiet") this.noteRecent(opened);
    if (before && before.documentId !== opened.id) this.closeUnlessHeld(before.documentId);
    this.publishOpenApps();
    return pointer;
  }

  /** Brings the app's tab forward in the conversation, as its agent wants the user to see the app. */
  private showIn(opened: AppDocument, conversationId: string) {
    this.noteOpenedIn(conversationId, opened, { kind: "opened" });
  }

  private pointersOf(conversationId: string, appName?: string) {
    return [...this.openedIn.values()].filter((pointer) => pointer.conversationId === conversationId && (appName === undefined || pointer.app === appName));
  }

  /** The open documents of one app, or of every app, that any conversation of a folder holds. */
  private documentsOpenIn(folderId: string, appName: string | undefined, allowed: ReadonlySet<string> | null = null): AppDocument[] {
    const held = this.openedInForFolder(folderId).filter((pointer) => allowed === null || allowed.has(pointer.app));
    const ofApp = appName === undefined ? held : held.filter((pointer) => pointer.app === appName);
    const distinct = [...new Set(ofApp.map((pointer) => pointer.documentId))];
    return distinct.map((documentId) => this.documentOf(documentId));
  }

  /** The open documents of one app, or of every enabled app, held by another agent of the same room. */
  private documentsOpenInRoom(roomId: string, appName: string | undefined, allowedInRoom: ReadonlySet<string> | null): AppDocument[] {
    const held = [...this.openedIn.values()].filter(
      (pointer) =>
        this.roomIdOfPointer(pointer.conversationId) === roomId &&
        (appName === undefined || pointer.app === appName) &&
        (allowedInRoom === null || allowedInRoom.has(pointer.app)),
    );
    const distinct = [...new Set(held.map((pointer) => pointer.documentId))];
    return distinct.map((documentId) => this.documentOf(documentId));
  }

  private openedInForFolder(folderId: string) {
    return [...this.openedIn.values()].filter((pointer) => this.documentOf(pointer.documentId).workspaceId === folderId);
  }

  private wordsOf(documents: AppDocument[]) {
    return documents.map(documentWords).join(", ");
  }

  private openAppOf(pointer: OpenedIn): OpenApp {
    const opened = this.documentOf(pointer.documentId);
    return {
      conversationId: pointer.conversationId,
      documentId: opened.id,
      workspaceId: opened.workspaceId,
      app: pointer.app,
      title: opened.plugin.manifest.title,
      file: opened.file,
      ...(pointer.shownAt !== null && { shownAt: pointer.shownAt }),
      ...(pointer.openedInView && { openedInView: true as const }),
    };
  }

  private documentOf(documentId: string): AppDocument {
    const opened = this.documents.get(documentId);
    if (!opened) throw new AppFileRefused(404, `No app has that document open anymore: ${documentId}. Open it again with app_open.`);
    return opened;
  }

  private applyTo(opened: AppDocument, operation: unknown, author: AppAuthor): Promise<AppChange> {
    return this.queued(opened, async () => {
      const { host, manifest } = opened.plugin;
      for (let tries = 1; ; tries++) {
        if (!this.isStillOpen(opened)) throw new AppProblem(`${manifest.title} closed on ${opened.file}.`);
        this.takeInWhatChanged(opened);
        if (opened.problem) throw refusalOf(opened);
        if (tries > WRITE_TRIES) throw new AppProblem(`${opened.file} kept changing outside Mirador while the operation was being written; try it again.`);
        const applied = this.guarded(() => host.apply(opened.document, operation, author));
        if (typeof applied?.summary !== "string") throw new AppProblem(`${manifest.title} gave no summary of that operation, which is a bug in the plugin.`);
        try {
          await this.write(opened, this.guarded(() => host.serialize(applied.document)));
        } catch (error) {
          if (error instanceof ChangedWhileWriting) continue;
          throw error;
        }
        opened.document = applied.document;
        const change = this.logged(opened, author, applied.summary, applied.touched ?? [], operation, applied.inverse);
        this.publishWhileOpen(opened);
        return publicChange(change);
      }
    });
  }

  /** Works out the document an undo or a redo leaves, writes it, and only then marks the log: a step that fails changes nothing. */
  private movedInHistory(opened: AppDocument, move: () => { document: unknown; applied: () => void; changed: LoggedChange[] }): Promise<void> {
    return this.queued(opened, async () => {
      if (!this.isStillOpen(opened)) throw new AppProblem(`${opened.plugin.manifest.title} closed on ${opened.file}.`);
      this.takeInWhatChanged(opened);
      if (opened.problem) throw refusalOf(opened);
      const { document, applied, changed } = move();
      try {
        await this.write(opened, this.guarded(() => opened.plugin.host.serialize(document)));
      } catch (error) {
        if (error instanceof ChangedWhileWriting) {
          if (this.isStillOpen(opened)) this.takeInWhatChanged(opened);
          if (opened.problem) throw refusalOf(opened);
        }
        throw error;
      }
      opened.document = document;
      applied();
      opened.historyMoves += 1;
      this.store.saveAppChanges(changeLogOf(opened), changed, [], opened.knownHash!, opened.nextSeq);
      this.publishWhileOpen(opened);
    });
  }

  private withChangeUndone(opened: AppDocument, document: unknown, change: LoggedChange): unknown {
    const { host } = opened.plugin;
    if (change.author.kind !== "outside") return this.guarded(() => host.apply(document, change.inverse, { kind: "you" })).document;
    const before = change.inverse;
    if (typeof before !== "string") throw new AppProblem(`What ${opened.file} held before it was edited outside Mirador isn't known, so that edit can't be undone.`);
    return this.guarded(() => host.parse(before));
  }

  private withChangeRedone(opened: AppDocument, document: unknown, change: LoggedChange): { document: unknown; inverse: unknown } {
    const { host } = opened.plugin;
    if (change.author.kind === "outside") return { document: this.guarded(() => host.parse(change.operation as string)), inverse: change.inverse };
    return this.guarded(() => host.apply(document, change.operation, change.author));
  }

  private described(opened: AppDocument, namesGuide: boolean, selection: string | null): string {
    const { name, title, guide } = opened.plugin.manifest;
    const guideLine = namesGuide && guide !== undefined ? `\n${title}'s guide says how to work in it and which operations it takes: read ${PLUGIN_GUIDE_TOOL}({ plugin: "${name}" }) once before you change the document.` : "";
    const heading = `${documentWords(opened)}${guideLine}`;
    if (opened.problem) return `${heading}\n\n${opened.fileProblem ? opened.problem : `The file can't be read: ${opened.problem}`}`;
    const description = this.guarded(() => opened.plugin.host.describe(opened.document));
    const recent = opened.changes.slice(-CHANGES_DESCRIBED).map(({ seq, author, summary, undone }) => `${seq}. ${authorWords(author)}: ${summary}${undone ? " (the user undid it)" : ""}`);
    return [
      heading,
      description,
      ...(selection === null ? [] : [`The user has selected in the app:\n${quoted(selection)}`]),
      recent.length > 0 ? `Latest changes:\n${recent.join("\n")}` : "No changes yet.",
      ...this.tasksDescribed(opened),
    ].join("\n\n");
  }

  private tasksDescribed(opened: AppDocument): string[] {
    const tasks = Object.entries(opened.plugin.host.tasks ?? {});
    if (tasks.length === 0) return [];
    const listed = `Tasks, which app_run runs:\n${tasks.map(([name, { title }]) => `- ${name}: ${title}`).join("\n")}`;
    const last = opened.task;
    if (!last) return [listed];
    const how = { running: `running${last.done === null ? "" : `, ${Math.round(last.done * 100)}%`}${last.text ? `: ${last.text}` : ""}`, done: `done: ${last.summary}`, failed: `failed: ${last.problem}`, stopped: "stopped" }[last.state];
    return [listed, `The latest task, ${last.name}, run by the ${authorWords(last.author)}: ${how}`];
  }

  private startTaskOn(opened: AppDocument, name: string, author: AppAuthor): { ended: Promise<string> } {
    const { manifest, host } = opened.plugin;
    const task = Object.hasOwn(host.tasks ?? {}, name) ? host.tasks![name]! : null;
    if (!task) {
      const names = taskNamesOf(opened.plugin);
      throw new AppProblem(`${manifest.title} has no task called ${name}; ${names.length > 0 ? `its tasks: ${names.join(", ")}` : "it has no tasks"}.`);
    }
    if (opened.running) throw new AppProblem(`${opened.running.state.title} is still running; wait for it to end, or stop it in the app.`);
    if (opened.problem) throw refusalOf(opened);
    const running: RunningTask = {
      state: { name, title: task.title, runId: ++this.taskRuns, state: "running", author, done: null, text: null, summary: null, problem: null, startedAt: Date.now(), endedAt: null },
      aborts: new AbortController(),
      progressFlush: undefined,
    };
    opened.running = running;
    this.showTask(opened, running.state);
    const ended = (async () => {
      try {
        const summary = await task.run(this.taskContext(opened, running));
        if (running.aborts.signal.aborted) throw new AppProblem("stopped");
        if (typeof summary !== "string") throw new AppProblem(`${manifest.title} gave no summary of its ${name} task, which is a bug in the plugin.`);
        this.endTask(opened, running, { state: "done", summary });
        return summary;
      } catch (error) {
        const stopped = running.aborts.signal.aborted;
        this.endTask(opened, running, stopped ? { state: "stopped" } : { state: "failed", problem: messageOf(error) });
        throw new AppProblem(stopped ? `${task.title} was stopped before it ended.` : messageOf(error));
      }
    })();
    return { ended };
  }

  private taskContext(opened: AppDocument, running: RunningTask): AppTaskContext {
    return {
      document: opened.document,
      file: (path) => pathInFolder(opened.path, path, { mayBeNew: true }),
      documentFolder: dirname(opened.path),
      workspaceFolder: opened.workspacePath,
      pluginFolder: opened.plugin.folder,
      author: running.state.author,
      apply: (operation) => this.applyTo(opened, operation, running.state.author),
      progress: (done, text) => {
        if (running.state.state !== "running") return;
        running.state = { ...running.state, done: typeof done === "number" ? Math.min(1, Math.max(0, done)) : null, text: text ?? running.state.text };
        running.progressFlush ??= setTimeout(() => {
          running.progressFlush = undefined;
          if (running.state.state === "running") this.showTask(opened, running.state);
        }, TASK_PROGRESS_INTERVAL_MS);
      },
      signal: running.aborts.signal,
    };
  }

  private endTask(opened: AppDocument, running: RunningTask, ending: Pick<AppTaskState, "state"> & Partial<AppTaskState>) {
    clearTimeout(running.progressFlush);
    running.progressFlush = undefined;
    running.state = { ...running.state, ...ending, endedAt: Date.now() };
    if (opened.running === running) opened.running = null;
    opened.task = running.state;
    this.filesMayHaveChanged(opened.workspaceId);
  }

  private showTask(opened: AppDocument, task: AppTaskState) {
    opened.task = task;
    this.publishWhileOpen(opened);
  }

  /** The same file opened again after this one closed is another document under the same id. */
  private isStillOpen(opened: AppDocument) {
    return this.documents.get(opened.id) === opened;
  }

  /** A document no conversation holds open has nothing more to show the pages. */
  private publishWhileOpen(opened: AppDocument) {
    if (this.isStillOpen(opened)) this.publisher.stateChanged(this.stateOf(opened));
  }

  private stateOf(opened: AppDocument) {
    return documentStateOf(opened, this.filesChanges.get(opened.workspaceId) ?? 0, this.gitChanges.get(opened.workspaceId) ?? 0, this.recentFilesStillThere(opened));
  }

  /** The documents the app opened in the document's folder, the one opened last first, without those whose file is gone since. */
  private recentFilesStillThere(opened: AppDocument): AppRecentFile[] {
    return this.store.recentAppFiles(opened.workspaceId, opened.plugin.manifest.name).filter(({ file }) => existsSync(join(opened.workspacePath, file)));
  }

  /** Remembers the document as the one its app opened last in its folder, and tells the views of the app's other documents there. */
  private noteRecent(opened: AppDocument) {
    const app = opened.plugin.manifest.name;
    this.store.saveRecentAppFile(opened.ownerId, opened.workspaceId, app, opened.file, Date.now());
    for (const each of this.documents.values()) if (each.workspaceId === opened.workspaceId && each.plugin === opened.plugin) this.publishWhileOpen(each);
  }

  /** Whether a conversation holds the document, or an open of it is under way that is about to. */
  private isHeld(opened: AppDocument) {
    return this.opensUnderWay.has(opened.key) || [...this.openedIn.values()].some((pointer) => pointer.documentId === opened.id);
  }

  private closeUnlessHeld(documentId: string) {
    const opened = this.documents.get(documentId);
    if (opened && !this.isHeld(opened)) this.close(documentId);
  }

  private closeMatching(matches: (opened: AppDocument) => boolean) {
    const closing = [...this.documents.values()].filter(matches);
    for (const opened of closing) this.close(opened.id);
    if (closing.length > 0) this.publishOpenApps();
  }

  /** Takes the document away from every conversation holding it, stops what it was doing, and lets its streamed files go. */
  private close(documentId: string) {
    const opened = this.documents.get(documentId);
    if (!opened) return;
    for (const [key, pointer] of [...this.openedIn]) if (pointer.documentId === documentId) this.openedIn.delete(key);
    for (const { watcher } of opened.watchers) watcher.close();
    opened.watchers = [];
    clearTimeout(opened.settling);
    this.clearArmChecks(opened);
    opened.running?.aborts.abort();
    this.media.revoke(documentId);
    this.documents.delete(documentId);
    if (![...this.documents.values()].some((each) => each.workspaceId === opened.workspaceId)) {
      this.gitWatches.get(opened.workspaceId)?.stop();
      this.gitWatches.delete(opened.workspaceId);
    }
    this.publishOpenApps();
  }

  private publishOpenApps() {
    this.publisher.openAppsChanged(this.openApps());
  }

  /** The conversation an agent works for, whose folder its apps open in. */
  private conversationOf(conversationId: string): Conversation {
    const conversation = this.store.findConversation(conversationId);
    if (!conversation) throw new AppProblem(`No conversation ${conversationId} holds an app open.`);
    return conversation;
  }

  /** The folder a conversation works in, and the workspace that owns it: its own worktree's, or its workspace's. */
  private folderOf(conversation: Conversation): { workspace: Workspace; ownerId: string } {
    const owner = this.store.findWorkspace(conversation.workspaceId);
    if (!owner) throw new AppProblem("That workspace no longer exists.");
    return { workspace: workingCopyOf(owner, conversation), ownerId: owner.id };
  }

  private folderOfRoom(room: Room): { workspace: Workspace; ownerId: string } {
    const owner = this.store.findWorkspace(room.workspaceId);
    if (!owner) throw new AppProblem("That workspace no longer exists.");
    return { workspace: owner, ownerId: owner.id };
  }

  private plugin(name: string) {
    const plugin = this.plugins.find(({ manifest }) => manifest.name === name);
    if (!plugin) throw new AppProblem(`No app is called ${name}. Installed: ${this.plugins.map(({ manifest }) => manifest.name).join(", ") || "none"}.`);
    return plugin;
  }

  private created(plugin: AppPlugin, file: string, openedFile: string | undefined) {
    const { create } = plugin.host;
    if (!create) throw new AppProblem(`${file} doesn't exist, and ${plugin.manifest.title} can't start a new one; give the path of an existing file.`);
    return this.guarded(() => create.call(plugin.host, openedFile));
  }

  /** Plugin code runs in the host's process: whatever it throws becomes a problem for whoever asked, and nothing changes. */
  private guarded<T>(call: () => T): T {
    try {
      return call();
    } catch (error) {
      throw error instanceof AppProblem ? error : new AppProblem(messageOf(error));
    }
  }

  private queued<T>(opened: AppDocument, run: () => Promise<T>): Promise<T> {
    const result = opened.queue.then(run);
    opened.queue = result.catch(() => {});
    return result;
  }

  /** Adds a change to the document's log, where it takes the place of the changes the user took back, which can't be redone after it. */
  private logged(opened: AppDocument, author: AppAuthor, summary: string, touched: string[], operation: unknown, inverse: unknown) {
    const change: LoggedChange = { seq: opened.nextSeq++, author, summary, touched, at: Date.now(), operation, inverse };
    const kept = [...opened.changes.filter(({ undone }) => !undone), change].slice(-APP_CHANGES_KEPT);
    const dropped = opened.changes.filter((before) => !kept.includes(before));
    opened.changes = kept;
    this.store.saveAppChanges(changeLogOf(opened), [change], dropped.map(({ seq }) => seq), opened.knownHash!, opened.nextSeq);
    return change;
  }

  /** Ensures neither the document path nor any existing parent folder became a symlink escaping the workspace. */
  private assertTargetInsideWorkspace(opened: AppDocument) {
    const realRoot = realRootOf(opened);
    const leadsTo = realPathOfExistingPart(opened.path);
    if (leadsTo !== realRoot && !isInside(realRoot, leadsTo)) {
      throw new AppProblem(`${opened.file} is outside the workspace.`);
    }
    const existing = lstatSync(opened.path, { throwIfNoEntry: false });
    if (existing?.isSymbolicLink()) throw new AppProblem(`${opened.file} is a symbolic link and cannot be written.`);
  }

  /**
   * The temporary file takes the mode of the file it replaces, so a script stays executable and a private file stays
   * private; a new file gets the usual 0666 less the umask.
   */
  private async writeTemporaryWithoutFollowing(temporary: string, text: string, replacedMode: number | null) {
    const descriptor = openSync(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), replacedMode === null ? 0o666 : 0o600);
    try {
      try {
        await Bun.write(Bun.file(descriptor), text);
        if (replacedMode !== null) keepMode(descriptor, replacedMode);
      } finally {
        closeSync(descriptor);
      }
    } catch (error) {
      removeLeavingErrorAlone(temporary);
      throw error;
    }
  }

  /**
   * Written whole and renamed into place, so neither a reader nor the watcher ever sees half a file. When the file is no
   * longer as Mirador last read or wrote it, as another program saved or deleted it while the text was being written,
   * nothing is written and ChangedWhileWriting is thrown. That is checked again right before each try at the rename, with
   * nothing awaited between the two; a save in the few microseconds left between them is still lost, which only a lock
   * the other program honours could prevent.
   */
  private async write(opened: AppDocument, text: string) {
    const temporary = this.temporaryOf(opened);
    try {
      this.assertTargetInsideWorkspace(opened);
      await this.writeTemporaryWithoutFollowing(temporary, text, modeToKeep(opened.path));
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      if (code === "ENOENT" || code === "ENOTDIR") throw new ChangedWhileWriting(opened.file);
      throw error;
    }
    try {
      this.afterTemporaryWrite?.(opened.path);
      await renameWhenFree(temporary, opened.path, (from, to) => {
        if (!this.isAsLastKnown(opened)) throw new ChangedWhileWriting(opened.file);
        this.renameFile(from, to);
      });
    } catch (error) {
      removeLeavingErrorAlone(temporary);
      throw error;
    }
    opened.knownHash = hashOf(text);
  }

  /**
   * Whether the file is as Mirador last read or wrote it. On Windows, a read error from a file another process holds open
   * throws as it is so renameWhenFree retries it; any other read failure counts as changed so applyTo re-reads and reports
   * the file problem without leaking the computer's path.
   */
  private isAsLastKnown(opened: AppDocument): boolean {
    try {
      this.assertTargetInsideWorkspace(opened);
      if (!lstatSync(opened.path, { throwIfNoEntry: false })?.isFile()) return false;
      return hashOf(readFileSync(opened.path, "utf8")) === opened.knownHash;
    } catch (error) {
      if (error instanceof AppProblem) throw error;
      if (process.platform === "win32" && isHeld(error)) throw error;
      return false;
    }
  }

  /** Makes the document's new file unless one is there by then, made by another conversation or program meanwhile: false then, and nothing is written. */
  private async madeFirst(opened: AppDocument, text: string): Promise<boolean> {
    this.assertTargetInsideWorkspace(opened);
    folderMadeFor(opened);
    this.assertTargetInsideWorkspace(opened);
    const temporary = this.temporaryOf(opened);
    await this.writeTemporaryWithoutFollowing(temporary, text, null);
    try {
      this.assertTargetInsideWorkspace(opened);
      copyFileSync(temporary, opened.path, constants.COPYFILE_EXCL);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
      throw error;
    } finally {
      removeLeavingErrorAlone(temporary);
    }
    opened.knownHash = hashOf(text);
    return true;
  }

  /** A file beside the document's to write into first, named for this one write, so two writes at once never share it. */
  private temporaryOf(opened: AppDocument) {
    return join(dirname(opened.path), `.${basename(opened.path)}.mirador-${process.pid}-${++this.writes}`);
  }

  private clearArmChecks(opened: AppDocument) {
    for (const timer of opened.armChecks) clearTimeout(timer);
    opened.armChecks = [];
  }

  /**
   * Hears every change to the document's file, under any spelling of its name: on a folder that ignores case that is the
   * same file, and elsewhere a needless look finds it unchanged. It hears a folder on the way to it go too, in each
   * folder up to the workspace's, as macOS and Windows don't tell a watcher of its own folder going, and Linux doesn't of
   * one above it moving; those act only once the folder on the way is another than it was, as macOS tells them of every
   * save under it. While the file's folder is gone it listens in the nearest one above that is there, for it to come back.
   */
  private watch(opened: AppDocument) {
    this.clearArmChecks(opened);
    const previous = new Map(opened.watchers.map((entry) => [entry.folder, entry]));
    const next: FolderWatch[] = [];
    let watchersChanged = false;
    opened.watchedFolder = null;
    opened.unwatchableFolder = null;
    const root = realRootOf(opened);
    const { folder, name } = watchedFor(opened.path, root);
    const settleThenRead = () => {
      clearTimeout(opened.settling);
      opened.settling = setTimeout(() => void this.readOutsideEdit(opened), OUTSIDE_EDIT_SETTLE_MS);
    };
    const folderMayHaveGone = () => {
      opened.watchedFolder = null;
      opened.unwatchableFolder = null;
      settleThenRead();
    };
    const staleFrom = (path: string) => {
      for (const entry of opened.watchers) {
        if (entry.folder === path || isInside(path, entry.folder)) entry.stale = true;
      }
    };
    const listen = (inFolder: string, heard: (changed: string | null) => void): boolean => {
      const identity = folderIdentity(inFolder);
      const kept = previous.get(inFolder);
      if (kept) {
        previous.delete(inFolder);
        if (!kept.stale && identity !== null && kept.identity === identity) {
          kept.heard = heard;
          next.push(kept);
          return true;
        }
        kept.watcher.close();
        watchersChanged = true;
      }
      try {
        const entry: FolderWatch = {
          folder: inFolder,
          identity,
          stale: false,
          heard,
          watcher: watch(inFolder, (_event, changed) => entry.heard(changed === null ? null : foldedName(changed))),
        };
        watchersChanged = true;
        entry.watcher.on("error", () => {
          entry.stale = true;
          folderMayHaveGone();
        });
        next.push(entry);
        return true;
      } catch (error) {
        console.warn(`Can't watch ${opened.file} for edits made outside Mirador: ${messageOf(error)}`);
        return false;
      }
    };
    const folderName = foldedName(basename(folder));
    const listening = listen(folder, (changed) => {
      if (changed === null || changed === folderName) {
        staleFrom(folder);
        folderMayHaveGone();
      } else if (changed === name) {
        settleThenRead();
      }
    });
    if (listening) opened.watchedFolder = folder;
    else opened.unwatchableFolder = folder;
    for (let below = folder; below !== root && isInside(root, below); below = dirname(below)) {
      const leadsOn = foldedName(basename(below));
      const identity = folderIdentity(below);
      listen(dirname(below), (changed) => {
        if (changed !== null && changed !== leadsOn) return;
        if (!listening || folderIdentity(below) !== identity) {
          staleFrom(below);
          folderMayHaveGone();
        }
      });
    }
    if (previous.size > 0) watchersChanged = true;
    for (const { watcher } of previous.values()) watcher.close();
    opened.watchers = next;
    if (process.platform === "darwin" && watchersChanged) {
      opened.armChecks = MACOS_WATCH_ARM_RECHECKS_MS.map((delay) => setTimeout(() => void this.readOutsideEdit(opened), delay));
    }
  }

  /** The document as Mirador would write it, for undoing the outside edit that replaces it; null for one that couldn't be read. */
  private textKnownOf(opened: AppDocument): string | null {
    if (opened.problem) return null;
    try {
      return opened.plugin.host.serialize(opened.document);
    } catch {
      return null;
    }
  }

  private readOutsideEdit(opened: AppDocument) {
    return this.queued(opened, async () => {
      if (!this.isStillOpen(opened)) return;
      this.takeInWhatChanged(opened);
    }).catch((error) => console.warn(`Can't take in what was done to ${opened.file} outside Mirador: ${messageOf(error)}`));
  }

  /** Takes in what was done to the file, and again after moving the watchers, for what was done before they listened. */
  private takeInWhatChanged(opened: AppDocument) {
    this.takeOutsideEdit(opened);
    if (this.watchAgainIfMoved(opened)) this.takeOutsideEdit(opened);
  }

  /** Moves the watcher to the folder it should listen in, its file's or the nearest one above it that is there, when that changed; true then. */
  private watchAgainIfMoved(opened: AppDocument): boolean {
    const folder = watchedFor(opened.path, realRootOf(opened)).folder;
    if (folder === opened.watchedFolder || folder === opened.unwatchableFolder) return false;
    this.watch(opened);
    return true;
  }

  /**
   * Takes in what was done to the file since Mirador last read or wrote it, and publishes it: an edit, or the file going
   * or becoming unreadable, which leaves the document a problem that refuses operations, so none makes the file again.
   * Run in the document's queue, before an operation too: the watcher hears a change only once it settles, and an
   * operation written over it meanwhile would lose it.
   */
  private takeOutsideEdit(opened: AppDocument) {
    let text: string | null;
    try {
      text = this.textOnDisk(opened);
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      return this.hasFileProblem(opened, "unreadable", error instanceof AppProblem ? error.message : `${opened.file} can't be read${code ? ` (${code})` : ""}.`);
    }
    if (text === null) return this.hasFileProblem(opened, "gone", fileGoneProblem(opened.file));
    const hash = hashOf(text);
    if (hash === opened.knownHash && !opened.problem) return;
    const edited = hash !== opened.knownHash;
    const problemBefore = opened.problem;
    opened.knownHash = hash;
    opened.fileProblem = null;
    try {
      const before = edited ? this.textKnownOf(opened) : null;
      opened.document = opened.plugin.host.parse(text);
      opened.problem = null;
      if (edited) this.logged(opened, { kind: "outside" }, OUTSIDE_EDIT_SUMMARY, [], text, before);
    } catch (error) {
      opened.problem = messageOf(error);
    }
    if (edited || opened.problem !== problemBefore) this.publishWhileOpen(opened);
  }

  private hasFileProblem(opened: AppDocument, kind: FileProblem, problem: string) {
    if (opened.fileProblem === kind && opened.problem === problem) return;
    if (kind === "gone") {
      opened.watchedFolder = null;
      opened.unwatchableFolder = null;
    }
    opened.problem = problem;
    opened.fileProblem = kind;
    this.publishWhileOpen(opened);
  }

  /** The file as it is now, or null when it isn't there; a file that became a link out of the workspace is refused unread. */
  private textOnDisk(opened: AppDocument): string | null {
    this.assertTargetInsideWorkspace(opened);
    return textOrNull(opened.path, opened.file);
  }
}
