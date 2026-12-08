import { existsSync, readdirSync, statSync, watch, type FSWatcher, type WatchListener } from "node:fs";
import { basename, join } from "node:path";

type EditListener = "uiEdited" | "hostEdited";

/** The page bundle is built from web/ and shared/; the host process runs host/ and shared/, and loads plugins/ when it starts. */
const listenersByDirectory: Record<string, EditListener[]> = { web: ["uiEdited"], shared: ["uiEdited", "hostEdited"], host: ["hostEdited"], plugins: ["hostEdited"] };

/** Windows tells of a folder whenever Bun loads a module from it; an edit tells of the file. */
const isFolder = (path: string) => statSync(path, { throwIfNoEntry: false })?.isDirectory() ?? false;

/** Linux leaves the name out when the watched folder itself is replaced, as a deploy can do, which is an edit too. */
export const isEdit = (directory: string, name: string | null | undefined) => !name || !isFolder(join(directory, name));

/**
 * Under load, macOS can tell of the watched folder itself, by its own name, rather than of what changed in it, as when
 * it dropped events: only a look into the folder tells whether anything changed.
 */
export const namesTheFolderItself = (directory: string, name: string | null | undefined) => name === basename(directory) && !existsSync(join(directory, name));

export type FileStamp = { mtimeMs: number; size: number; ino: number };

const normalizeKey = (name: string) => name.replaceAll("\\", "/");

const sameStamp = (one: FileStamp, other: FileStamp) => one.mtimeMs === other.mtimeMs && one.size === other.size && one.ino === other.ino;

const changedAt = (path: string) => statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? 0;

/** When anything in the folder last changed, a file added, edited or removed; 0 for a folder that can't be read. */
export function newestChangeIn(directory: string) {
  try {
    return readdirSync(directory, { recursive: true }).reduce<number>((newest, name) => Math.max(newest, changedAt(join(directory, String(name)))), changedAt(directory));
  } catch {
    return 0;
  }
}

/** What every file in `directory` looks like right now, so a read or metadata event that changed no file is ignored. */
export function snapshotFiles(directory: string): Map<string, FileStamp> {
  const files = new Map<string, FileStamp>();
  try {
    for (const entry of readdirSync(directory, { recursive: true })) {
      const name = String(entry);
      const stat = statSync(join(directory, name), { throwIfNoEntry: false });
      if (stat && !stat.isDirectory()) files.set(normalizeKey(name), { mtimeMs: stat.mtimeMs, size: stat.size, ino: stat.ino });
    }
  } catch {}
  return files;
}

/**
 * Checks whether `name` under `directory` actually changed against `files` and updates `files` in place.
 * Windows ReadDirectoryChangesW can fire for a file whose content never changed (access time, antivirus scan, or a
 * lazy module load); ignoring unchanged stamps prevents false "code changed" banners.
 */
export function recordFileChange(directory: string, name: string, files: Map<string, FileStamp>): boolean {
  const key = normalizeKey(name);
  const stat = statSync(join(directory, name), { throwIfNoEntry: false });
  if (stat?.isDirectory()) return false;
  if (stat) {
    const next: FileStamp = { mtimeMs: stat.mtimeMs, size: stat.size, ino: stat.ino };
    const previous = files.get(key);
    if (previous && sameStamp(previous, next)) return false;
    files.set(key, next);
    return true;
  }
  let removed = files.delete(key);
  const prefix = `${key}/`;
  for (const existing of [...files.keys()]) {
    if (existing.startsWith(prefix)) {
      files.delete(existing);
      removed = true;
    }
  }
  return removed;
}

const filesDiffer = (before: Map<string, FileStamp>, after: Map<string, FileStamp>) => {
  if (before.size !== after.size) return true;
  for (const [key, stamp] of after) {
    const previous = before.get(key);
    if (!previous || !sameStamp(previous, stamp)) return true;
  }
  return false;
};

const inodeOf = (path: string) => statSync(path, { throwIfNoEntry: false })?.ino;

/** A folder that can't be watched, as when Linux has no inotify instance left for the user, shows its edits only after a restart rather than stopping the host. */
function watchOrWarn(path: string, options: { recursive?: boolean }, listener: WatchListener<string>): FSWatcher | undefined {
  try {
    return watch(path, options, listener);
  } catch (error) {
    console.warn(`Edits to ${path} show only after a restart, as it can't be watched: ${error instanceof Error ? error.message : String(error)}`);
    return undefined;
  }
}

/** A deploy can move a watched folder away and put a new one in its place: Linux keeps watching the old folder, and Windows tells that watch nothing. */
type FolderWatch = { watcher: FSWatcher; ino: number; newestChange: number; files: Map<string, FileStamp> };

/** Watches Mirador's own source, so a page reload gets fresh UI code and the page can tell that the host runs old code. */
export class SourceWatcher {
  private sourceWatch?: FSWatcher;
  private readonly folderWatches = new Map<string, FolderWatch>();

  constructor(
    private readonly sourceDir: string,
    /** Each listener is given what was edited, relative to the source folder: a file, or a folder replaced or named by no event. */
    private readonly on: Record<EditListener, (edited: string) => void>,
  ) {}

  start() {
    Object.keys(listenersByDirectory).forEach((directory) => this.watchFolder(directory));
    this.sourceWatch = watchOrWarn(this.sourceDir, {}, (_event, name) => {
      if (name && Object.hasOwn(listenersByDirectory, name)) this.folderMayBeReplaced(name);
    });
  }

  stop() {
    this.sourceWatch?.close();
    this.folderWatches.forEach(({ watcher }) => watcher.close());
    this.folderWatches.clear();
  }

  private watchFolder(directory: string) {
    this.folderWatches.get(directory)?.watcher.close();
    this.folderWatches.delete(directory);
    const path = join(this.sourceDir, directory);
    const ino = inodeOf(path);
    if (ino === undefined) return;
    const files = snapshotFiles(path);
    const newestChange = newestChangeIn(path);
    const watcher = watchOrWarn(path, { recursive: true }, (_event, name) => {
      if (namesTheFolderItself(path, name)) this.lookForChanges(directory);
      else if (!name) this.edited(directory, directory);
      else if (recordFileChange(path, name, files)) this.edited(directory, join(directory, name));
    });
    if (watcher) this.folderWatches.set(directory, { watcher, ino, newestChange, files });
  }

  private lookForChanges(directory: string) {
    const folderWatch = this.folderWatches.get(directory);
    if (!folderWatch) return;
    const path = join(this.sourceDir, directory);
    const newestChange = newestChangeIn(path);
    const current = snapshotFiles(path);
    if (newestChange <= folderWatch.newestChange && !filesDiffer(folderWatch.files, current)) return;
    folderWatch.newestChange = newestChange;
    folderWatch.files.clear();
    current.forEach((stamp, key) => folderWatch.files.set(key, stamp));
    this.edited(directory, directory);
  }

  private folderMayBeReplaced(directory: string) {
    if (inodeOf(join(this.sourceDir, directory)) === this.folderWatches.get(directory)?.ino) return;
    this.watchFolder(directory);
    this.edited(directory, directory);
  }

  private edited(directory: string, edited: string) {
    listenersByDirectory[directory]?.forEach((listener) => this.on[listener](edited));
  }
}
