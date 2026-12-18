import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { APP_PLUGIN_API, type AppliedPluginUpdate, type PluginManifest, type PluginUpdate, type PluginUpdateHeldBack, type PluginUpdateMode } from "../../shared/apps.ts";
import { HostProblemError } from "../../shared/host-problems.ts";
import { isNewerVersion } from "../../shared/newer-version.ts";
import { MIRADOR_VERSION } from "../../shared/version.ts";
import { renameWhenFree } from "../rename-when-free.ts";
import type { Store } from "../store.ts";
import { comparableRemote, gitOutput, type InstalledPlugins, type PluginPins, type Revocations, type UpdatesByItself } from "./installed-plugins.ts";
import { isPlainFolderName, parkedFolderOf, refuseUnlessPlainFolderName, removeOrLog, settleCutShortSwaps, swapPlugin } from "./plugin-swaps.ts";
import { messageOf, newerApiOf, pluginFiles, pluginFolders, readManifest, readRawManifest, type PluginLoadProblem } from "./plugins.ts";

/** A release Mirador installs only at the commit its tag pointed at when the catalog's maintainer read it. */
export interface PluginPin {
  /** The canonical repo the catalog names now; installs and updates move here when matched via `previousRepos`. */
  repo: string;
  release: string;
  commit: string;
}

/** An official plugin, by the name its plugin.json gives and the repo Mirador installs it from, with the release it is pinned to. */
export interface OfficialPlugin extends PluginPin {
  name: string;
  previousRepos?: string[];
}

/** What waits in the ready folder for one plugin: a built release, or why the release found waits for the user. */
export interface ReadyNote {
  folder: string;
  title: string;
  /** The plugin's commit when the update was prepared: once it is at another, the update no longer fits it. */
  fromCommit: string | null;
  from: string | null;
  to: string;
  commit: string | null;
  heldBack: PluginUpdateHeldBack | null;
  /** Prepared after a Mirador update in "with-mirador" mode to catch up at the next restart instead of waiting for another Mirador update. */
  dueAtNextStart?: boolean;
  /** Prepared while on an older Mirador for a plugin API newer than it spoke. */
  forNewerMirador?: boolean;
}

export interface ApplyReadyUpdatesOptions {
  /** Latest catalog pins before `older` fallback, for checking whether a future-API ready update is still pinned. */
  latestOfficial?: OfficialPlugin[];
  /** In "with-mirador" mode on a restart of the same Mirador, apply only catch-up updates marked `dueAtNextStart`. */
  onlyDueAtNextStart?: boolean;
  undone?: Record<string, string>;
  didntLoad?: Record<string, string>;
  maxApi?: number;
}

export interface PreparePluginUpdatesOptions {
  /** Plugin folders whose update check completed without error on this look. */
  checked?: ReadonlySet<string>;
  /** Whether the official plugin catalog was fetched since the host started, or has no remote URL. */
  catalogRefreshed?: boolean;
}

export interface ApplyReadyUpdatesAtStartOptions {
  rename?: typeof renameWhenFree;
  latestOfficial?: OfficialPlugin[];
  maxApi?: number;
}

export interface ReadyPluginUpdatesOptions {
  changed?: () => void;
  now?: () => number;
  latestOfficial?: () => OfficialPlugin[];
}

const FIRST_BUILD_RETRY_AFTER_MS = 60 * 60_000;
const BUILD_RETRIES_AT_LEAST_EVERY_MS = 24 * 60 * 60_000;

/** How long a build that failed `failures` times in a row waits for its next try: twice as long after each failure. */
export const buildRetryWaitMs = (failures: number) => Math.min(FIRST_BUILD_RETRY_AFTER_MS * 2 ** (failures - 1), BUILD_RETRIES_AT_LEAST_EVERY_MS);

interface FailedBuild {
  release: string;
  failures: number;
  retryAt: number;
}

const NOTE_FILE = "update.json";
const CLONE_FOLDER = "plugin";
/** A clone built for a newer plugin API lives under its own name so an older Mirador never swaps it in and marks it broken. */
const NEXT_CLONE_FOLDER = "next-plugin";

const cloneFolderOf = (readyFolder: string, note: Pick<ReadyNote, "folder" | "forNewerMirador">) =>
  join(readyFolder, note.folder, note.forNewerMirador ? NEXT_CLONE_FOLDER : CLONE_FOLDER);

export const readyFolderOf = (pluginsFolder: string) => `${pluginsFolder}-ready`;
export const previousFolderOf = (pluginsFolder: string) => `${pluginsFolder}-previous`;

const matchesRepo = ({ repo, previousRepos }: Pick<OfficialPlugin, "repo" | "previousRepos">, remote: string) => {
  const target = comparableRemote(remote);
  return [repo, ...(previousRepos ?? [])].some((known) => comparableRemote(known) === target);
};

/** Official takes the name and the repo both; a plugin that only shares an official one's name is not. */
export function officialness(plugin: { name: string | null; remote: string | null }, official: OfficialPlugin[]): "official" | "name-only" | "none" {
  const named = official.filter(({ name }) => name === plugin.name);
  if (named.length === 0) return "none";
  const { remote } = plugin;
  return remote !== null && named.some((listed) => matchesRepo(listed, remote)) ? "official" : "name-only";
}

/** The pin of the official plugin this is, the first listed winning; null for a plugin that isn't official. */
export function pinOf(plugin: { name: string | null; remote: string | null }, official: OfficialPlugin[]): PluginPin | null {
  const { remote } = plugin;
  const pinned = remote === null ? undefined : official.find((listed) => listed.name === plugin.name && matchesRepo(listed, remote));
  return pinned ? { repo: pinned.repo, release: pinned.release, commit: pinned.commit } : null;
}

/** The pin of the official plugin cloned from `url`, for an install that names no branch or tag. */
export function pinOfRepo(url: string, official: OfficialPlugin[]): PluginPin | null {
  const pinned = official.find((listed) => matchesRepo(listed, url));
  return pinned ? { repo: pinned.repo, release: pinned.release, commit: pinned.commit } : null;
}

/**
 * What the user chose for the plugin's folder, else whether it is an official plugin cloned at a release: one cloned at
 * a branch would take every push, which nobody read.
 */
export const mayUpdateByItself = (plugin: { folder: string; name: string | null; remote: string | null; atRelease: boolean }, chosen: Record<string, boolean>, official: OfficialPlugin[]) =>
  chosen[plugin.folder] ?? (plugin.atRelease && officialness(plugin, official) === "official");

const hostModulesOf = (manifest: PluginManifest) => JSON.stringify([manifest.app?.host ?? null, manifest.canvas?.host ?? null]);

/**
 * Why a found update waits for the user rather than going in by itself, or null when nothing holds it back. Without the
 * update's plugin.json, before it is cloned, it decides what it can from the release, the name and the remote alone.
 * A build command or host modules count as changed when plugin.json names others; what the files hold isn't compared.
 */
export function heldBackBecause({
  release,
  undone,
  didntLoad,
  name,
  remote,
  official,
  uncommittedChanges,
  installed,
  update,
}: {
  release: string | null;
  /** The release of the plugin the user undid, or that didn't load. */
  undone: string | undefined;
  /** The release of the plugin that didn't load, when that is why it was taken back. */
  didntLoad?: string;
  /** The installed plugin's name, null when its plugin.json can't be read. */
  name: string | null;
  remote: string | null;
  official: OfficialPlugin[];
  /** Whether the installed plugin checkout has uncommitted changes to tracked files. */
  uncommittedChanges?: boolean;
  installed?: PluginManifest | null;
  update?: PluginManifest;
}): PluginUpdateHeldBack | null {
  if (release === null) return "not-a-release";
  if (name === null) return "unreadable-manifest";
  if (undone === release) return didntLoad === release ? "didnt-load" : "undone";
  if (officialness({ name, remote }, official) === "name-only") return "remote-changed";
  if (uncommittedChanges) return "uncommitted-changes";
  if (!update) return null;
  if (!installed) return "unreadable-manifest";
  if (update.name !== installed.name) return "renamed";
  if ((installed.build ?? null) !== (update.build ?? null)) return "build-changed";
  if (hostModulesOf(installed) !== hostModulesOf(update)) return "host-code-changed";
  return null;
}

/** A different Mirador than at the last start; the first start that records one counts as none. */
export const miradorUpdated = (before: string | null, now: string) => before !== null && before !== now;

export const appliesAtThisStart = (mode: PluginUpdateMode, before: string | null, now: string) =>
  mode === "any-restart" || (mode === "with-mirador" && miradorUpdated(before, now));

/** A host with `.git` in its source directory runs from a checkout, which a new commit updates; a release, its version. */
export async function miradorIdentity(sourceDir: string): Promise<string> {
  const commit = existsSync(join(sourceDir, ".git")) ? await gitOutput(sourceDir, ["rev-parse", "HEAD"]) : null;
  return commit ? `commit ${commit}` : `version ${MIRADOR_VERSION}`;
}

const isReadyNote = (value: unknown): value is ReadyNote => {
  const { folder, title, to } = (value ?? {}) as Partial<ReadyNote>;
  return isPlainFolderName(folder) && [title, to].every((text) => typeof text === "string" && text !== "");
};

function readNote(readyFolder: string, folder: string): ReadyNote | null {
  try {
    const note: unknown = JSON.parse(readFileSync(join(readyFolder, folder, NOTE_FILE), "utf8"));
    return isReadyNote(note) && note.folder === folder ? note : null;
  } catch {
    return null;
  }
}

function entriesOf(folder: string): string[] {
  try {
    return existsSync(folder) ? readdirSync(folder) : [];
  } catch (error) {
    console.warn(`${folder} couldn't be listed: ${messageOf(error)}`);
    return [];
  }
}

/** Every note in the ready folder; a folder without one, as a preparation cut short or a corrupt note leaves, goes. */
function readNotes(readyFolder: string): ReadyNote[] {
  return entriesOf(readyFolder).flatMap((folder) => {
    const note = readNote(readyFolder, folder);
    if (!note) removeOrLog(join(readyFolder, folder));
    return note ? [note] : [];
  });
}

async function stillAt(plugin: string, commit: string | null) {
  try {
    return existsSync(plugin) && !lstatSync(plugin).isSymbolicLink() && commit !== null && (await gitOutput(plugin, ["rev-parse", "HEAD"])) === commit;
  } catch {
    return false;
  }
}

const isTemporaryHold = (heldBack: PluginUpdateHeldBack | null) => heldBack === "build-failed" || heldBack === "uncommitted-changes";

/**
 * Whether a plugin checkout has uncommitted changes (modified, deleted, staged or untracked non-ignored files);
 * null when git couldn't tell.
 */
async function uncommittedChangesIn(plugin: string): Promise<boolean | null> {
  const status = await gitOutput(plugin, ["--no-optional-locks", "status", "--porcelain", "--untracked-files=normal"]);
  return status === null ? null : status !== "";
}

async function currentPinOf(pluginFolder: string, official: OfficialPlugin[]): Promise<PluginPin | null> {
  if (official.length === 0) return null;
  const [manifest, remote] = await Promise.all([
    readManifest(pluginFolder).catch(() => null),
    gitOutput(pluginFolder, ["remote", "get-url", "origin"]),
  ]);
  return pinOf({ name: manifest?.name ?? null, remote }, official);
}

/**
 * Swaps each ready update in for its plugin, keeping the plugin it replaces in the previous folder, the latest one only.
 * A ready update prepared for a newer plugin API stays in the ready folder until a Mirador speaking that API starts,
 * unless the catalog revoked it or moved its pin away. One that no longer fits its plugin, fails full manifest or
 * security validation, or fails to swap in, goes, and leaves the plugin as it was; one that fails never stops the others.
 */
export async function applyReadyUpdates(
  pluginsFolder: string,
  revocations: Revocations,
  official: OfficialPlugin[] = [],
  rename = renameWhenFree,
  options: ApplyReadyUpdatesOptions = {},
): Promise<AppliedPluginUpdate[]> {
  const { latestOfficial = official, onlyDueAtNextStart = false, undone = {}, didntLoad = {}, maxApi = APP_PLUGIN_API } = options;
  const [readyFolder, previousFolder] = [readyFolderOf(pluginsFolder), previousFolderOf(pluginsFolder)];
  const applied: AppliedPluginUpdate[] = [];
  const candidates = readNotes(readyFolder).filter(({ heldBack, dueAtNextStart }) => heldBack === null && (!onlyDueAtNextStart || dueAtNextStart === true));
  for (const note of candidates) {
    let keepReady = false;
    try {
      const clone = cloneFolderOf(readyFolder, note);
      const installed = join(pluginsFolder, note.folder);
      if (!existsSync(clone) || !(await stillAt(installed, note.fromCommit))) continue;
      const head = await gitOutput(clone, ["rev-parse", "HEAD"]);
      const revoked = revocations.revocationOf(head);
      if (revoked !== null) {
        console.warn(`the ready update of the ${note.folder} plugin to ${note.to} goes, as the catalog revoked it: ${revoked}`);
        continue;
      }
      const rawManifest = await readRawManifest(clone);
      if (newerApiOf(rawManifest, maxApi) !== null) {
        const latestPin = await currentPinOf(installed, latestOfficial);
        if (latestPin !== null && (head !== latestPin.commit || note.to !== latestPin.release)) {
          console.warn(`the ready update of the ${note.folder} plugin to ${note.to} goes, as the catalog pins ${latestPin.release}`);
          continue;
        }
        keepReady = true;
        continue;
      }
      const pin = await currentPinOf(installed, official);
      if (pin !== null && (head !== pin.commit || note.to !== pin.release)) {
        console.warn(`the ready update of the ${note.folder} plugin to ${note.to} goes, as the catalog pins ${pin.release}`);
        continue;
      }
      const [installedManifest, installedRemote, updateManifest, uncommitted] = await Promise.all([
        readManifest(installed, maxApi).catch(() => null),
        gitOutput(installed, ["remote", "get-url", "origin"]),
        readManifest(clone, maxApi),
        uncommittedChangesIn(installed),
      ]);
      if (uncommitted === null) {
        console.warn(`the ready update of the ${note.folder} plugin to ${note.to} goes, as its git status couldn't be read`);
        continue;
      }
      pluginFiles(clone, updateManifest);
      const heldBack = heldBackBecause({
        release: note.to,
        undone: undone[note.folder],
        didntLoad: didntLoad[note.folder],
        name: installedManifest?.name ?? null,
        remote: installedRemote,
        official,
        uncommittedChanges: uncommitted,
        installed: installedManifest,
        update: updateManifest,
      });
      if (heldBack !== null) {
        console.warn(`the ready update of the ${note.folder} plugin to ${note.to} goes, as it needs your approval (${heldBack})`);
        continue;
      }
      const previous = join(previousFolder, note.folder);
      removeOrLog(previous);
      if (existsSync(previous)) continue;
      await swapPlugin(pluginsFolder, { folder: note.folder, movedOutTo: previous, movingIn: clone, whenCutShort: "roll-back" }, rename);
      applied.push({ folder: note.folder, title: note.title, from: note.from, to: note.to, restoredBecause: null });
    } catch (error) {
      console.warn(`the ready update of the ${note.folder} plugin to ${note.to} didn't go in: ${messageOf(error)}`);
    } finally {
      if (!keepReady) removeOrLog(join(readyFolder, note.folder));
    }
  }
  return applied;
}

/**
 * At the host's start, before the plugins load: settles plugin swaps an earlier start cut short, puts the ready updates
 * in when the mode says this start is one for them (or they are catching up after a Mirador update), then records which
 * Mirador this is. Nothing here stops the host from starting; a failure leaves the plugins as they were.
 */
export async function applyReadyUpdatesAtStart(
  pluginsFolder: string,
  store: Store,
  sourceDir: string,
  revocations: Revocations,
  official: OfficialPlugin[] = [],
  options: ApplyReadyUpdatesAtStartOptions = {},
): Promise<AppliedPluginUpdate[]> {
  const { rename = renameWhenFree, latestOfficial = official, maxApi = APP_PLUGIN_API } = options;
  let applied: AppliedPluginUpdate[] = [];
  try {
    await settleCutShortSwaps(pluginsFolder, (folder, release, because) => store.rememberPluginUpdateUndone(folder, release, because));
    removeOrLog(parkedFolderOf(pluginsFolder));
    const now = await miradorIdentity(sourceDir);
    const before = store.miradorStartedAs();
    const mode = store.pluginUpdateMode();
    if (mode === "ask") {
      removeOrLog(readyFolderOf(pluginsFolder));
      store.setPluginUpdatesCatchingUp([]);
    } else {
      const updatedMirador = miradorUpdated(before, now);
      const applyAll = appliesAtThisStart(mode, before, now);
      applied = await applyReadyUpdates(pluginsFolder, revocations, official, rename, {
        latestOfficial,
        onlyDueAtNextStart: !applyAll,
        undone: store.pluginUpdatesUndone(),
        didntLoad: store.pluginUpdatesThatDidntLoad(),
        maxApi,
      });
      if (mode === "any-restart") {
        store.setPluginUpdatesCatchingUp([]);
      } else if (updatedMirador) {
        store.setPluginUpdatesCatchingUp(pluginFolders(pluginsFolder).map((folder) => basename(folder)));
      } else if (applied.length > 0) {
        const appliedFolders = new Set(applied.map(({ folder }) => folder));
        store.setPluginUpdatesCatchingUp(store.pluginUpdatesCatchingUp().filter((folder) => !appliedFolders.has(folder)));
      }
    }
    store.rememberMiradorStartedAs(now);
  } catch (error) {
    console.warn(`putting the ready plugin updates in failed, so the plugins not updated yet stay as they were: ${messageOf(error)}`);
  }
  return applied;
}

interface Status {
  release: string | null;
  heldBack: PluginUpdateHeldBack | null;
  dueAtNextStart: boolean;
}

/**
 * Prepares the releases the host finds for the plugins that may update by themselves: clones and builds each in the
 * ready folder, where it waits for a start the mode says, or notes why it waits for the user instead. A rollback from
 * a revoked release always waits for the user. Also what this start put in, for the user to undo.
 */
export class ReadyPluginUpdates {
  private readonly readyFolder: string;
  private readonly previousFolder: string;
  private readonly statuses = new Map<string, Status>();
  /** Counts the times each plugin's ready update was discarded, so a preparation under way meanwhile drops what it made. */
  private readonly discarded = new Map<string, number>();
  /** The builds that failed since this host started; one an earlier host noted is tried again at the first look. */
  private readonly failedBuilds = new Map<string, FailedBuild>();
  private preparing: Promise<void> = Promise.resolve();
  private applied: AppliedPluginUpdate[] = [];
  private revocations: Revocations = { revocationOf: () => null };

  private readonly changed: () => void;
  private readonly now: () => number;
  private readonly latestOfficial: () => OfficialPlugin[];

  constructor(
    private readonly pluginsFolder: string,
    private readonly plugins: InstalledPlugins,
    private readonly store: Store,
    private readonly official: () => OfficialPlugin[],
    options: ReadyPluginUpdatesOptions = {},
  ) {
    this.changed = options.changed ?? (() => {});
    this.now = options.now ?? Date.now;
    this.latestOfficial = options.latestOfficial ?? official;
    this.readyFolder = readyFolderOf(pluginsFolder);
    this.previousFolder = previousFolderOf(pluginsFolder);
    for (const note of readNotes(this.readyFolder)) this.statuses.set(note.folder, { release: note.to, heldBack: note.heldBack, dueAtNextStart: Boolean(note.dueAtNextStart) });
  }

  /** Refuses to undo back into a release the catalog has revoked since the update went in. */
  refusesRevokedFrom(revocations: Revocations) {
    this.revocations = revocations;
  }

  /** What installs and updates of an official plugin take: its pin, and nothing newer. */
  readonly pins: PluginPins = {
    ofPlugin: (plugin) => pinOf(plugin, this.official()),
    ofRepo: (url) => pinOfRepo(url, this.official()),
    latestOfPlugin: (plugin) => pinOf(plugin, this.latestOfficial()),
  };

  readonly updatesByItself: UpdatesByItself = (plugin) => mayUpdateByItself(plugin, this.store.pluginUpdatesByItself(), this.official());

  get appliedAtStart(): AppliedPluginUpdate[] {
    return this.applied;
  }

  /**
   * Takes what this start put in; one that didn't load goes back to the plugin it replaced, from the next start, and its
   * release is remembered so it doesn't go in by itself again.
   */
  async started(applied: AppliedPluginUpdate[], problems: PluginLoadProblem[]) {
    this.applied = await Promise.all(
      applied.map(async (update) => {
        const problem = problems.find(({ folder }) => basename(folder) === update.folder);
        if (!problem) return update;
        try {
          await this.plugins.putBack(update.folder, join(this.previousFolder, update.folder), update.to, "didnt-load");
          this.store.rememberPluginUpdateUndone(update.folder, update.to, "didnt-load");
          console.warn(`the ${update.folder} plugin at ${update.to} didn't load, so the one it replaced is back from the next start: ${problem.message}`);
          return { ...update, restoredBecause: problem.message };
        } catch (error) {
          this.store.rememberPluginUpdateUndone(update.folder, update.to, "didnt-load");
          console.warn(`the ${update.folder} plugin at ${update.to} didn't load, and putting back the one it replaced failed: ${messageOf(error)}`);
          return update;
        }
      }),
    );
  }

  /** The found updates with what is known of each: ready, or held back and why. */
  marked(found: PluginUpdate[]): PluginUpdate[] {
    const asking = this.store.pluginUpdateMode() === "ask";
    return found.map((update) => {
      const status = asking ? undefined : this.statuses.get(update.folder);
      const known = status && status.release === update.release ? status : null;
      const ready = known !== null && known.heldBack === null;
      return {
        ...update,
        ready,
        ...(ready && known.dueAtNextStart ? { appliesAtNextStart: true } : {}),
        heldBack: known?.heldBack ?? null,
      };
    });
  }

  /** Prepares the updates found, one plugin at a time, in the background; a newer release replaces an older ready one. */
  prepare(found: PluginUpdate[], options: PreparePluginUpdatesOptions = {}): Promise<void> {
    const done = this.preparing.then(() => this.prepareEach(found, options));
    this.preparing = done.catch((error) => console.warn(`preparing the plugin updates failed: ${messageOf(error)}`));
    return this.preparing;
  }

  private async prepareEach(found: PluginUpdate[], options: PreparePluginUpdatesOptions = {}) {
    if (this.store.pluginUpdateMode() === "ask") return;
    const installed = await this.plugins.list();
    const foundFolders = new Set(found.map(({ folder }) => folder));
    const future = await this.plugins.futureUpdatesFound(foundFolders);
    const latestOfficial = this.latestOfficial();
    for (const folder of this.store.pluginUpdatesCatchingUp()) {
      const plugin = installed.find((each) => each.folder === folder);
      if (!plugin?.updatesByItself || plugin.source.kind !== "git" || plugin.source.release === null) {
        this.retireCatchingUp(folder);
        continue;
      }
      if (!foundFolders.has(folder) && options.checked?.has(folder)) {
        const remote = await gitOutput(join(this.pluginsFolder, plugin.folder), ["remote", "get-url", "origin"]);
        const isOfficial = officialness({ name: plugin.name, remote }, latestOfficial) === "official";
        if (!isOfficial || (options.catalogRefreshed ?? true)) this.retireCatchingUp(folder);
      }
    }
    const activeFolders = new Set([...foundFolders, ...future.map(({ folder }) => folder)]);
    for (const folder of [...this.statuses.keys()].filter((folder) => !activeFolders.has(folder))) await this.discardWhenStale(folder);
    for (const update of found) {
      const plugin = installed.find(({ folder }) => folder === update.folder);
      if (!plugin?.updatesByItself || plugin.source.kind !== "git") {
        this.discard(update.folder);
        this.retireCatchingUp(update.folder);
        continue;
      }
      if (plugin.source.commit !== update.from) continue;
      if (update.rollsBack) {
        this.discard(update.folder);
        this.retireCatchingUp(update.folder);
        continue;
      }
      const pluginFolder = join(this.pluginsFolder, plugin.folder);
      const known = this.statuses.get(update.folder);
      const wantsDueAtNextStart =
        this.store.pluginUpdateMode() === "with-mirador" &&
        (this.isCatchingUp(update.folder) || Boolean(known?.dueAtNextStart));
      const cached = await this.checkCachedStatus(update, pluginFolder, known);
      if (cached.keep) {
        if (known!.heldBack === null && wantsDueAtNextStart && !known!.dueAtNextStart) this.markDueAtNextStart(update.folder);
        if (known!.heldBack !== null && !isTemporaryHold(known!.heldBack)) this.retireCatchingUp(update.folder);
        continue;
      }
      const uncommitted = cached.uncommitted ?? (await this.readUncommittedChanges(update.folder, pluginFolder));
      if (uncommitted === null) continue;
      const remote = await gitOutput(pluginFolder, ["remote", "get-url", "origin"]);
      const decided = {
        release: update.release,
        undone: this.store.pluginUpdatesUndone()[update.folder],
        didntLoad: this.store.pluginUpdatesThatDidntLoad()[update.folder],
        name: plugin.name,
        remote,
        official: this.official(),
        uncommittedChanges: uncommitted,
      };
      const heldBack = heldBackBecause(decided);
      if (heldBack || decided.release === null) {
        this.setStatus(update.folder, { release: update.release, heldBack, dueAtNextStart: false });
        removeOrLog(join(this.readyFolder, update.folder));
        if (!isTemporaryHold(heldBack)) this.retireCatchingUp(update.folder);
        continue;
      }
      if (!isNewerVersion(decided.release, plugin.version ?? "")) continue;
      const outcome = await this.prepareRelease(update, decided.release, decided, { dueAtNextStart: wantsDueAtNextStart, allowNewerApi: false });
      if (outcome === "held-back") this.retireCatchingUp(update.folder);
    }
    for (const update of future) {
      const plugin = installed.find(({ folder }) => folder === update.folder);
      if (!plugin?.updatesByItself || plugin.source.kind !== "git") continue;
      if (plugin.source.commit !== update.from) continue;
      const pluginFolder = join(this.pluginsFolder, plugin.folder);
      const cached = await this.checkCachedStatus(update, pluginFolder, this.statuses.get(update.folder));
      if (cached.keep) continue;
      const uncommitted = cached.uncommitted ?? (await this.readUncommittedChanges(update.folder, pluginFolder));
      if (uncommitted === null) continue;
      const remote = await gitOutput(pluginFolder, ["remote", "get-url", "origin"]);
      const decided = {
        release: update.release,
        undone: this.store.pluginUpdatesUndone()[update.folder],
        didntLoad: this.store.pluginUpdatesThatDidntLoad()[update.folder],
        name: plugin.name,
        remote,
        official: latestOfficial,
        uncommittedChanges: uncommitted,
      };
      const heldBack = heldBackBecause(decided);
      if (heldBack) {
        this.setStatus(update.folder, { release: update.release, heldBack, dueAtNextStart: false });
        removeOrLog(join(this.readyFolder, update.folder));
        continue;
      }
      if (officialness({ name: plugin.name, remote }, latestOfficial) === "official" && update.pin?.release !== update.release) continue;
      if (!isNewerVersion(update.release, plugin.version ?? "")) continue;
      await this.prepareRelease(update, update.release, decided, { dueAtNextStart: false, allowNewerApi: true, pin: update.pin });
    }
  }

  private async readUncommittedChanges(folder: string, pluginFolder: string): Promise<boolean | null> {
    const uncommitted = await uncommittedChangesIn(pluginFolder);
    if (uncommitted === null) console.warn(`couldn't read git status of the ${folder} plugin; skipping auto-update preparation`);
    return uncommitted;
  }

  private async checkCachedStatus(
    update: Pick<PluginUpdate, "folder" | "release">,
    pluginFolder: string,
    known: Status | undefined,
  ): Promise<{ keep: boolean; uncommitted?: boolean }> {
    if (!known || known.release !== update.release || (known.heldBack === "build-failed" && !this.buildRetryStillWaits(update))) {
      return { keep: false };
    }
    if (known.heldBack !== null && known.heldBack !== "uncommitted-changes") return { keep: true };
    const uncommitted = await this.readUncommittedChanges(update.folder, pluginFolder);
    if (uncommitted === null) return { keep: true };
    const dirtinessChanged = (known.heldBack === null && uncommitted) || (known.heldBack === "uncommitted-changes" && !uncommitted);
    return { keep: !dirtinessChanged, uncommitted };
  }

  /** Clones the release, and builds it only when nothing holds it back, as a changed build command would run code the user hasn't agreed to. */
  private async prepareRelease(
    update: { folder: string; title: string; from: string },
    release: string,
    decided: Parameters<typeof heldBackBecause>[0],
    options: { dueAtNextStart: boolean; allowNewerApi: boolean; pin?: PluginPin | null },
  ): Promise<"ready" | "held-back" | "build-failed" | "skipped"> {
    const discardsBefore = this.discarded.get(update.folder) ?? 0;
    const cloned = await this.plugins
      .cloneRelease(update.folder, release, options.allowNewerApi ? { allowNewerApi: true, pin: options.pin } : undefined)
      .catch((error) => {
        console.warn(`cloning ${release} of the ${update.folder} plugin to update it by itself failed; it is tried again at the next look: ${messageOf(error)}`);
        return null;
      });
    if (!cloned) return "skipped";
    try {
      const fitsThePlugin = cloned.installedCommit?.startsWith(update.from) && isNewerVersion(release, cloned.installed?.version ?? "");
      if (!fitsThePlugin) return "skipped";
      let heldBack = heldBackBecause({ ...decided, remote: cloned.remote, installed: cloned.installed, update: cloned.manifest });
      if (!heldBack) {
        await this.plugins.buildClone(cloned.staged, cloned.manifest).catch((error) => {
          console.warn(`building ${release} of the ${update.folder} plugin failed, so it waits for you: ${messageOf(error)}`);
          heldBack = "build-failed";
        });
        this.noteBuildOutcome(update.folder, release, heldBack !== null);
      }
      if ((this.discarded.get(update.folder) ?? 0) !== discardsBefore || this.store.pluginUpdateMode() === "ask") return "skipped";
      const dueAtNextStart = !heldBack && options.dueAtNextStart && !options.allowNewerApi && this.store.pluginUpdateMode() === "with-mirador";
      const note: ReadyNote = {
        folder: update.folder,
        title: update.title,
        fromCommit: cloned.installedCommit,
        from: cloned.installed?.version ?? null,
        to: release,
        commit: cloned.commit,
        heldBack,
        ...(dueAtNextStart ? { dueAtNextStart: true } : {}),
        ...(options.allowNewerApi ? { forNewerMirador: true } : {}),
      };
      await this.keep(note, heldBack ? null : cloned.staged);
      return heldBack === null ? "ready" : heldBack === "build-failed" ? "build-failed" : "held-back";
    } finally {
      removeOrLog(cloned.staged);
    }
  }

  private buildRetryStillWaits({ folder, release }: Pick<PluginUpdate, "folder" | "release">) {
    const failed = this.failedBuilds.get(folder);
    return failed !== undefined && failed.release === release && this.now() < failed.retryAt;
  }

  private noteBuildOutcome(folder: string, release: string, failed: boolean) {
    if (!failed) return void this.failedBuilds.delete(folder);
    const before = this.failedBuilds.get(folder);
    const failures = before?.release === release ? before.failures + 1 : 1;
    this.failedBuilds.set(folder, { release, failures, retryAt: this.now() + buildRetryWaitMs(failures) });
  }

  private async keep(note: ReadyNote, clone: string | null) {
    refuseUnlessPlainFolderName(note.folder);
    const folder = join(this.readyFolder, note.folder);
    removeOrLog(folder);
    mkdirSync(folder, { recursive: true });
    if (clone) await renameWhenFree(clone, cloneFolderOf(this.readyFolder, note));
    writeFileSync(join(folder, NOTE_FILE), JSON.stringify(note));
    this.setStatus(note.folder, { release: note.to, heldBack: note.heldBack, dueAtNextStart: Boolean(note.dueAtNextStart) });
  }

  private markDueAtNextStart(folder: string) {
    const note = readNote(this.readyFolder, folder);
    if (!note || note.heldBack !== null || note.dueAtNextStart) return;
    writeFileSync(join(this.readyFolder, folder, NOTE_FILE), JSON.stringify({ ...note, dueAtNextStart: true }));
    this.setStatus(folder, { release: note.to, heldBack: null, dueAtNextStart: true });
  }

  private async discardWhenStale(folder: string) {
    const note = readNote(this.readyFolder, folder);
    const installed = join(this.pluginsFolder, folder);
    if (note && (await stillAt(installed, note.fromCommit)) && this.revocations.revocationOf(note.commit) === null) {
      const pin = await currentPinOf(installed, note.forNewerMirador ? this.latestOfficial() : this.official());
      if (pin === null || (note.to === pin.release && note.commit === pin.commit)) return;
    }
    if (note || !existsSync(installed)) this.discard(folder);
  }

  private setStatus(folder: string, status: Status) {
    const known = this.statuses.get(folder);
    this.statuses.set(folder, status);
    if (known?.release !== status.release || known?.heldBack !== status.heldBack || known?.dueAtNextStart !== status.dueAtNextStart) this.changed();
  }

  private isCatchingUp(folder: string) {
    return this.store.pluginUpdatesCatchingUp().includes(folder);
  }

  private retireCatchingUp(folder: string) {
    const catchingUp = this.store.pluginUpdatesCatchingUp();
    if (catchingUp.includes(folder)) this.store.setPluginUpdatesCatchingUp(catchingUp.filter((each) => each !== folder));
  }

  /** Only for a plugin in the plugins folder: a name from the page could lead anywhere. */
  private async refuseUnlessInstalled(folder: string) {
    refuseUnlessPlainFolderName(folder);
    if (!(await this.plugins.list()).some((plugin) => plugin.folder === folder)) throw new HostProblemError({ code: "plugin-not-installed", folder });
  }

  /** The user's choice for the plugin; turning it off discards its ready update. */
  async setUpdatesByItself(folder: string, updatesByItself: boolean) {
    await this.refuseUnlessInstalled(folder);
    this.store.setPluginUpdatesByItself(folder, updatesByItself);
    if (!updatesByItself) {
      this.discard(folder);
      this.retireCatchingUp(folder);
    }
  }

  /** A removed plugin's ready update and choices go with it. */
  forget(folder: string) {
    this.store.forgetPluginUpdateChoices(folder);
    this.discard(folder);
  }

  /** The plugin's ready update goes, as when the user turns updating by itself off for it, or removes the plugin. */
  discard(folder: string) {
    refuseUnlessPlainFolderName(folder);
    this.discarded.set(folder, (this.discarded.get(folder) ?? 0) + 1);
    removeOrLog(join(this.readyFolder, folder));
    if (this.statuses.delete(folder)) this.changed();
  }

  /** Every ready update goes, as when the user switches back to asking. */
  discardAll() {
    this.store.setPluginUpdatesCatchingUp([]);
    for (const folder of new Set([...this.statuses.keys(), ...entriesOf(this.readyFolder)])) if (isPlainFolderName(folder)) this.discard(folder);
  }

  /**
   * Puts back the plugin an update replaced at this start, from the next start, and remembers the release so it doesn't
   * go in by itself again; the user can still update to it by hand.
   */
  async undo(folder: string) {
    await this.refuseUnlessInstalled(folder);
    const update = this.applied.find((applied) => applied.folder === folder && applied.restoredBecause === null && !applied.undone);
    const previous = join(this.previousFolder, folder);
    const version = update && (await readManifest(join(this.pluginsFolder, folder)).catch(() => null))?.version;
    if (!update || version !== update.to || !existsSync(previous)) throw new HostProblemError({ code: "plugin-update-not-undoable" });
    const revoked = this.revocations.revocationOf(await gitOutput(previous, ["rev-parse", "HEAD"]));
    if (revoked !== null) throw new HostProblemError({ code: "plugin-release-revoked", reason: revoked });
    await this.plugins.putBack(folder, previous, update.to);
    this.store.rememberPluginUpdateUndone(folder, update.to);
    this.retireCatchingUp(folder);
    this.applied = this.applied.map((applied) => (applied === update ? { ...applied, undone: true } : applied));
  }
}
