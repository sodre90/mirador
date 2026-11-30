import { constants, createWriteStream, type Stats } from "node:fs";
import { copyFile, lstat, mkdtemp, open, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import { inLimitedParallel } from "../limited-parallel.ts";
import type { Workspace } from "../../shared/model.ts";
import { changesIn, EXECUTABLE_MODE, SUBMODULE_MODE, WITHOUT_SAFECRLF, type Change, type CheckpointGit, type Entry, type Location } from "./git.ts";
import { HostProblemError } from "../../shared/host-problems.ts";

const FILE_MODES = new Set(["100644", EXECUTABLE_MODE]);
const CONVERTING_ATTRIBUTES = ["text", "eol", "crlf", "ident", "working-tree-encoding"];
const NOT_SET = new Set(["unspecified", "unset"]);

/** A pipe or a socket swapped in opens without waiting for a writer, and is then no file. */
const OPEN_WITHOUT_FOLLOWING = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
const FILES_COPIED_AT_ONCE = 16;
/** So copying a large repository's files for their first stage takes no more room than one batch of them. */
const FILES_COPIED_PER_BATCH = 500;

const inBatches = <T>(items: T[], size: number) => Array.from({ length: Math.ceil(items.length / size) }, (_, index) => items.slice(index * size, (index + 1) * size));

/**
 * Copies a file of the repository, named from its top, as it opens: unless it opens as a link or anything but a file, or
 * as a file no real path in the repository leads to, as when a folder on its path was a link out while it opened.
 */
async function copiedFromRepository(root: string, path: string, copy: string) {
  const full = join(root, path);
  const file = await open(full, OPEN_WITHOUT_FOLLOWING).catch(() => null);
  if (!file) return false;
  try {
    const opened = await file.stat();
    if (!opened.isFile() || !(await leadsTo(root, full, opened))) return false;
    await pipeline(file.createReadStream({ start: 0, autoClose: false }), createWriteStream(copy));
    return true;
  } finally {
    await file.close();
  }
}

/** Whether the path's real path is in the repository and is the file that opened. */
async function leadsTo(root: string, full: string, opened: Stats) {
  const real = await realpath(full).catch(() => null);
  const there = real?.startsWith(root + sep) ? await stat(real).catch(() => null) : null;
  return there !== null && there.dev === opened.dev && there.ino === opened.ino;
}

/** `git ls-files -s -z`: each entry's mode, object and stage, a tab, and its path, which may hold tabs of its own. */
function entriesIn(output: string) {
  return output.split("\0").filter(Boolean).map((line) => {
    const tab = line.indexOf("\t");
    const [mode = "", blob = ""] = line.slice(0, tab).split(" ");
    return { mode, blob, path: line.slice(tab + 1) };
  });
}

/** An entry `git ls-files --stage --others` gives of the index: its mode, object and stage, a tab, and its path; others are paths alone. */
const STAGED_ENTRY = /^(\d{6}) [0-9a-f]+ \d\t(.*)$/s;

/** `git check-attr -z`: a path, an attribute and its value, again and again. */
function attributesIn(output: string) {
  const fields = output.split("\0");
  const attributes = new Map<string, Map<string, string>>();
  Array.from({ length: Math.floor(fields.length / 3) }, (_, index) => fields.slice(index * 3, index * 3 + 3)).forEach(([path = "", attribute = "", value = ""]) => {
    attributes.set(path, (attributes.get(path) ?? new Map()).set(attribute, value));
  });
  return attributes;
}

/** The entries whose own bytes are another blob than the one git stores. */
function differingOf(entries: Entry[], ownBlobs: Map<string, string>) {
  return entries.flatMap((entry) => {
    const blob = ownBlobs.get(entry.path);
    return blob !== undefined && blob !== entry.blob ? [{ ...entry, blob }] : [];
  });
}

/** The tree of our staging index, the tree of the files' own bytes, and the paths a filter cleans. */
export type Staged = { converted: string; ownBytes: string; cleaned: string[] };

/**
 * What a stage left: our staging index's file as git last wrote it, and what it staged. git writes an index through a
 * lock file it renames, so a write by anyone else gives the file another identity.
 */
type OwnBytesState = Staged & { version: typeof OWN_BYTES_STATE_VERSION; staging: FileIdentity | null };
type FileIdentity = { ino: number; size: number; mtimeMs: number };
const OWN_BYTES_STATE_VERSION = 1;

/** A state of another version, or one that cannot be read, is no state: the next stage builds the index again. */
function stateIn(text: string): OwnBytesState | null {
  try {
    const state = JSON.parse(text) as OwnBytesState;
    return state.version === OWN_BYTES_STATE_VERSION ? state : null;
  } catch {
    return null;
  }
}

/**
 * Our staging index, and the files' own bytes beside it.
 *
 * git add stores a file as the repository's attributes ask: line endings converted, filters such as Git LFS run. Our
 * staging index keeps that form, so git can tell from the files' stat data which ones changed; a second index holds
 * each file's own bytes in its place, and a snapshot is that index's tree. A file a filter cleans stays in the filter's
 * form, so a large file LFS keeps elsewhere does not land in the repository, and comes back through the filter.
 */
export class OwnBytesStaging {
  constructor(private readonly git: CheckpointGit) {}

  /**
   * Writes the working tree into our index, which git compares against the files it hashed last time, and brings the
   * files' own bytes up to date with it. A nested git repository with no commit yet makes git refuse the whole add, so
   * those stay out of the snapshot.
   *
   * Only the files the add changed, and those whose stat data says they changed though git stores them as before, as an
   * edit of nothing but line endings does, are hashed again. While no file's own bytes differ from what git stores, the
   * staging index's tree is theirs too, with no second index to keep. The state that says what the last stage left is
   * taken away while a stage runs, so one that fails or never ends leaves the next to work it all out again.
   */
  async stageEverything(workspace: Workspace, location: Location): Promise<Staged> {
    const state = await this.stateGitStillHolds(workspace);
    const upToDate = state !== null && (await this.leftAsItWas(workspace, state));
    const beforeAdd = this.git.fileOf(workspace, ".before-add.index");
    if (upToDate) await copyFile(this.git.fileOf(workspace, ".index"), beforeAdd);
    const [statChanged, added] = await Promise.all([upToDate ? this.statChangedIn(workspace, beforeAdd) : Promise.resolve([]), this.addEverything(workspace, location)]);
    if (added.exitCode !== 0) {
      if (state) await this.putOwnBytesState(workspace, state);
      throw new HostProblemError({ code: "git-failed", command: "add", directory: workspace.path, output: added.stderr || added.stdout });
    }
    const converted = (await this.git.mustRun(workspace, ["write-tree"])).stdout;
    const staged = upToDate ? await this.followChanges(workspace, location, state, converted, statChanged) : await this.ownBytesFromScratch(workspace, location, converted);
    await this.putOwnBytesState(workspace, { ...staged, version: OWN_BYTES_STATE_VERSION, staging: await this.identityOf(this.git.fileOf(workspace, ".index")) });
    return staged;
  }

  /**
   * Every file but those of nested git repositories, submodules among them: an add that took one in would look at what
   * changed inside it, running git there on that repository's own config, which a sandboxed room's agent may have
   * written to run a program on this computer. Each goes in as the commit it is at instead.
   */
  private async addEverything(workspace: Workspace, location: Location) {
    const nested = await this.nestedRepositories(workspace);
    const excludes = nested.map((path) => `:(exclude,literal)${path}`);
    const added = await this.git.run(workspace, [...WITHOUT_SAFECRLF, "add", "-A", "--", ".", ...excludes], { pathspecMagic: true });
    if (added.exitCode === 0) await this.recordCommitsOf(workspace, location, nested);
    return added;
  }

  /** The nested git repositories: those git lists as one untracked folder each, and those our index holds as a commit. */
  private async nestedRepositories(workspace: Workspace) {
    const listed = await this.git.mustRun(workspace, ["ls-files", "-z", "--stage", "--others", "--exclude-standard"]);
    const nested = listed.stdout.split("\0").flatMap((entry) => {
      const staged = STAGED_ENTRY.exec(entry);
      if (staged) return staged[1] === SUBMODULE_MODE ? [staged[2]!] : [];
      return entry.endsWith("/") ? [entry.slice(0, -1)] : [];
    });
    return [...new Set(nested)];
  }

  /**
   * Each nested repository goes into our index as the commit its HEAD names, which reads no file of it; one with no commit
   * yet, or gone, goes out.
   */
  private async recordCommitsOf(workspace: Workspace, { atTop, prefix }: Location, nested: string[]) {
    const heads = await Promise.all(nested.map(async (path) => ({ path, commit: await this.headOf(workspace, path) })));
    const recorded = heads.flatMap(({ path, commit }) => (commit ? [`${SUBMODULE_MODE} ${commit}\t${prefix}${path}\0`] : []));
    const gone = heads.flatMap(({ path, commit }) => (commit ? [] : [`${path}\0`]));
    if (recorded.length > 0) await this.git.mustRun(atTop, ["update-index", "-z", "--add", "--index-info"], { input: recorded.join("") });
    if (gone.length > 0) await this.git.mustRun(workspace, ["update-index", "-z", "--force-remove", "--stdin"], { input: gone.join("") });
  }

  private async headOf(workspace: Workspace, path: string) {
    if (!(await lstat(join(workspace.path, path, ".git")).catch(() => null))) return null;
    const head = await this.git.run(workspace, ["-C", path, "rev-parse", "--verify", "--quiet", "HEAD"], { ownStore: false });
    return head.exitCode === 0 ? head.stdout.trim() || null : null;
  }

  /** Whether our staging index is the one the last stage left, and the index of own bytes is there if that stage needed one. */
  private async leftAsItWas(workspace: Workspace, state: OwnBytesState) {
    const staging = await this.identityOf(this.git.fileOf(workspace, ".index"));
    if (staging === null || JSON.stringify(staging) !== JSON.stringify(state.staging)) return false;
    return state.ownBytes === state.converted || (await this.identityOf(this.git.fileOf(workspace, ".own-bytes.index"))) !== null;
  }

  private async identityOf(file: string): Promise<FileIdentity | null> {
    const found = await stat(file).catch(() => null);
    return found && { ino: found.ino, size: found.size, mtimeMs: found.mtimeMs };
  }

  /** The files whose stat data differs from the copy of our index taken before the add, which runs meanwhile. */
  private async statChangedIn(workspace: Workspace, beforeAdd: string) {
    try {
      return changesIn((await this.git.mustRun(workspace, ["diff-files", "--ignore-submodules=dirty", "-z", "--raw"], { ownIndex: beforeAdd })).stdout);
    } finally {
      await rm(beforeAdd, { force: true });
    }
  }

  /** What the add changed, and the bytes of the files whose stat data changed, brought into the files' own bytes. */
  private async followChanges(workspace: Workspace, { atTop }: Location, last: Staged, converted: string, statChanged: Change[]): Promise<Staged> {
    const changed = converted === last.converted ? [] : changesIn((await this.git.mustRun(workspace, ["diff-tree", "-r", "-z", "--raw", "--no-renames", last.converted, converted])).stdout);
    const changedPaths = new Set(changed.map(({ path }) => path));
    const entries = [
      ...changed.map(({ toMode, toBlob, path }) => ({ mode: toMode, blob: toBlob, path })),
      ...statChanged.filter(({ path }) => !changedPaths.has(path)).map(({ fromMode, fromBlob, path }) => ({ mode: fromMode, blob: fromBlob, path })),
    ];
    if (entries.length === 0) return { ...last, converted };
    const { ownBlobs, cleaned } = await this.ownBytesOf(atTop, entries);
    const touched = new Set(entries.map(({ path }) => path));
    const allCleaned = [...last.cleaned.filter((path) => !touched.has(path)), ...cleaned].sort();
    const ownBytes =
      last.ownBytes === last.converted
        ? await this.ownBytesOver(workspace, atTop, converted, differingOf(entries, ownBlobs))
        : await this.updatedOwnBytes(workspace, atTop, entries.map((entry) => ({ ...entry, blob: ownBlobs.get(entry.path) ?? entry.blob })));
    return { converted, ownBytes, cleaned: allCleaned };
  }

  /** The files' own bytes worked out from every file of our staging index, git's conversions looked up for each. */
  private async ownBytesFromScratch(workspace: Workspace, { atTop }: Location, converted: string): Promise<Staged> {
    const entries = entriesIn((await this.git.mustRun(atTop, ["ls-files", "-s", "-z"])).stdout);
    const { ownBlobs, cleaned } = await this.ownBytesOf(atTop, entries);
    return { converted, ownBytes: await this.ownBytesOver(workspace, atTop, converted, differingOf(entries, ownBlobs)), cleaned: cleaned.sort() };
  }

  /** The tree of the staging tree with the files whose own bytes differ in their place, held by an index of its own from now on. */
  private async ownBytesOver(workspace: Workspace, atTop: Workspace, converted: string, differing: Entry[]) {
    if (differing.length === 0) return converted;
    await this.git.mustRun(workspace, ["read-tree", converted], { ownIndex: this.git.fileOf(workspace, ".own-bytes.index") });
    return this.updatedOwnBytes(workspace, atTop, differing);
  }

  /** Entries go into the index of own bytes as given, or out where git's mode for them says there is no file. */
  private async updatedOwnBytes(workspace: Workspace, atTop: Workspace, entries: Entry[]) {
    const ownIndex = this.git.fileOf(workspace, ".own-bytes.index");
    const input = entries.map(({ mode, blob, path }) => `${mode} ${blob}\t${path}\0`).join("");
    await this.git.mustRun(atTop, ["update-index", "-z", "--index-info"], { ownIndex, input });
    return (await this.git.mustRun(workspace, ["write-tree"], { ownIndex })).stdout;
  }

  /**
   * The blob of their own bytes for the files git may have converted, by path, and the paths a filter cleans, which keep
   * git's blob.
   */
  private async ownBytesOf(atTop: Workspace, entries: Entry[]) {
    const { cleaned, converted } = await this.conversionsOf(atTop, entries.filter(({ mode }) => FILE_MODES.has(mode)).map(({ path }) => path));
    const ownBlobs = await this.ownBlobsOf(atTop, [...converted].filter((path) => !cleaned.has(path)));
    return { ownBlobs, cleaned: [...cleaned] };
  }

  /**
   * Which of the files, by their path from the repository's top, a configured filter cleans, and which git's attributes
   * may convert in other ways, as line endings.
   */
  private async conversionsOf(atTop: Workspace, paths: string[]) {
    if (paths.length === 0) return { cleaned: new Set<string>(), converted: new Set<string>() };
    const input = paths.map((path) => `${path}\0`).join("");
    const listed = new TextDecoder().decode((await this.git.mustRunForBytes(atTop, ["check-attr", "-z", "--stdin", "filter", ...CONVERTING_ATTRIBUTES], { input })).stdout);
    const attributes = [...attributesIn(listed)];
    const filtering = attributes.some(([, values]) => !NOT_SET.has(values.get("filter") ?? "unspecified"));
    const drivers = filtering ? await this.cleaningFilters(atTop) : new Set<string>();
    const cleaned = attributes.filter(([, values]) => drivers.has(values.get("filter") ?? "")).map(([path]) => path);
    const converted = attributes.filter(([, values]) => CONVERTING_ATTRIBUTES.some((attribute) => !NOT_SET.has(values.get(attribute) ?? "unspecified"))).map(([path]) => path);
    return { cleaned: new Set(cleaned), converted: new Set(converted) };
  }

  /** The filters git's config gives a command to clean files with; one named in .gitattributes but not configured cleans nothing. */
  private async cleaningFilters(workspace: Workspace) {
    const listed = await this.git.run(workspace, ["config", "-z", "--get-regexp", "^filter\\..*\\.(clean|process)$"]);
    const keys = listed.stdout.split("\0").filter(Boolean).map((entry) => entry.split("\n")[0] ?? "");
    return new Set(keys.map((key) => key.slice("filter.".length, key.lastIndexOf("."))));
  }

  /**
   * The blob of each file's own bytes, written into the repository, by path. git would open each path anew, following
   * the links on it, and a sandbox can swap a file git just added, or a folder on its path, for a link out of the
   * workspace; so each file is copied, outside the workspace, from what it opened as, and git hashes the copies. A file
   * gone since the add, or no longer a file of the repository, keeps the blob the add gave it.
   */
  private async ownBlobsOf(atTop: Workspace, paths: string[]) {
    const blobs = new Map<string, string>();
    const root = await realpath(atTop.path);
    for (const batch of inBatches(paths, FILES_COPIED_PER_BATCH)) {
      const copies = await mkdtemp(join(tmpdir(), "mirador-own-bytes-"));
      try {
        const withCopies = batch.map((path, index) => ({ path, copy: join(copies, String(index)) }));
        const copied = (await inLimitedParallel(withCopies, FILES_COPIED_AT_ONCE, async (file) => ((await copiedFromRepository(root, file.path, file.copy)) ? [file] : []))).flat();
        if (copied.length === 0) continue;
        const hashed = await this.git.run(atTop, ["hash-object", "-w", "--no-filters", "--stdin-paths"], { input: copied.map(({ copy }) => `${copy}\n`).join("") });
        if (hashed.exitCode === 0) hashed.stdout.split("\n").forEach((blob, index) => blobs.set(copied[index]!.path, blob));
      } finally {
        await rm(copies, { recursive: true, force: true });
      }
    }
    return blobs;
  }

  /**
   * The last stage's state while git still has the trees it names. Those trees, and the blobs of our indexes, are in no
   * ref of the repository once the snapshots holding them are gone, so a git gc may prune them; our indexes then go too,
   * and the stage hashes every file again.
   */
  private async stateGitStillHolds(workspace: Workspace) {
    const state = await this.takeOwnBytesState(workspace);
    if (state === null || (await this.hasTrees(workspace, [state.converted, state.ownBytes]))) return state;
    await Promise.all([".index", ".own-bytes.index"].map((suffix) => rm(this.git.fileOf(workspace, suffix), { force: true })));
    return null;
  }

  private async hasTrees(workspace: Workspace, trees: string[]) {
    const checked = await this.git.run(workspace, ["cat-file", "--batch-check=%(objecttype)"], { input: `${[...new Set(trees)].join("\n")}\n` });
    return checked.exitCode === 0 && checked.stdout.split(/\r?\n/).every((type) => type === "tree");
  }

  private async takeOwnBytesState(workspace: Workspace) {
    const file = this.git.fileOf(workspace, ".own-bytes.json");
    const text = await readFile(file, "utf8").catch(() => null);
    await rm(file, { force: true });
    return text === null ? null : stateIn(text);
  }

  private async putOwnBytesState(workspace: Workspace, state: OwnBytesState) {
    const file = this.git.fileOf(workspace, ".own-bytes.json");
    await writeFile(`${file}.new`, JSON.stringify(state));
    await rename(`${file}.new`, file);
  }
}
