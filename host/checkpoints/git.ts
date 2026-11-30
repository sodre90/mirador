import { GIT_WITHOUT_REPOSITORY_PROGRAMS, repositoryAsCommitted } from "../git-environment.ts";
import { readFileSync, statSync } from "node:fs";
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { delimiter, dirname, join, resolve } from "node:path";
import type { Workspace } from "../../shared/model.ts";
import { HostProblemError } from "../../shared/host-problems.ts";

/** Mirador's own commits need no identity or signing setup from the user's git config. */
export const IDENTITY = ["-c", "user.name=mirador", "-c", "user.email=mirador@localhost", "-c", "commit.gpgsign=false"];
const WITHOUT_AUTOCRLF = ["-c", "core.autocrlf=false"];
/** A snapshot ref names its workspace twice under the data folder, which can run past Windows' 260 characters. */
const LONG_PATHS = ["-c", "core.longpaths=true"];
/**
 * core.safecrlf=true makes git add refuse a file whose line endings it would not check out as they are. Undo keeps each
 * file's own bytes beside what git stores and a tour only shows the diff, so neither needs that check. A file a filter
 * cleans is the one undo checks out, through the filter, with git's line endings, as it does without the setting.
 */
export const WITHOUT_SAFECRLF = ["-c", "core.safecrlf=false"];

export const SUBMODULE_MODE = "160000";
export const SYMLINK_MODE = "120000";
export const EXECUTABLE_MODE = "100755";
/** The mode git gives the side of a change that has no file; given to update-index, it takes the path out. */
export const NO_FILE_MODE = "000000";

/**
 * Where git runs on paths from the repository's top, the workspace folder's own path from there, the user's index, and
 * HEAD, which is "" before the first commit.
 */
export type Location = { atTop: Workspace; prefix: string; usersIndex: string; head: string };

export type Entry = { mode: string; blob: string; path: string };
export type Change = ReturnType<typeof changesIn>[number];

/**
 * git's `-z --raw` output: each change's modes, objects and status (":100644 100644 <old> <new> M"), then its path, each
 * ended by NUL, with names left as they are.
 */
export function changesIn(output: string) {
  const fields = output.split("\0").filter(Boolean);
  return fields.flatMap((field, index) => {
    if (index % 2 === 1) return [];
    const [fromMode = "", toMode = "", fromBlob = "", toBlob = "", status = ""] = field.slice(1).split(" ");
    return [{ status, path: fields[index + 1] ?? "", fromMode, toMode, fromBlob, toBlob, submodule: fromMode === SUBMODULE_MODE || toMode === SUBMODULE_MODE }];
  });
}

type GitOptions = { input?: string; index?: string; ownIndex?: string; pathspecMagic?: boolean; ownStore?: boolean };

const quoteAlternate = (folder: string) => (folder.includes(delimiter) || folder.startsWith('"') ? `"${folder.replace(/[\\"]/g, "\\$&")}"` : folder);

/**
 * The repository's own objects folder, resolved without reading `.git/commondir` from a regular `.git` folder that a
 * sandbox VM may have written. Linked worktrees (a `.git` file) follow their gitdir and commondir.
 */
function repositoryObjectsOf(directory: string): string | null {
  for (let folder = resolve(directory); ; folder = dirname(folder)) {
    const dotGit = join(folder, ".git");
    const entry = statSync(dotGit, { throwIfNoEntry: false });
    if (entry?.isDirectory() && statSync(join(dotGit, "HEAD"), { throwIfNoEntry: false })) return join(dotGit, "objects");
    if (entry?.isFile()) {
      const match = /^gitdir:\s*(.+)$/.exec(readFileSync(dotGit, "utf8").trim());
      if (!match) return null;
      const gitDir = resolve(folder, match[1]!.trim());
      const commonFile = join(gitDir, "commondir");
      const commonDir = statSync(commonFile, { throwIfNoEntry: false }) ? resolve(gitDir, readFileSync(commonFile, "utf8").trim()) : gitDir;
      return join(commonDir, "objects");
    }
    if (dirname(folder) === folder) return null;
  }
}

/**
 * git as checkpoints run it: in the workspace's repository, writing objects, refs and indexes into Mirador's own data
 * folder so a sandbox VM can neither read objects git staged nor forge snapshot objects in `.git/objects`.
 */
export class CheckpointGit {
  private readonly readyStores = new Set<string>();

  constructor(private readonly dataDir: string) {}

  /** One of our files for the workspace, such as its staging index, named by the workspace and the suffix. */
  fileOf(workspace: Workspace, suffix: string) {
    return join(this.dataDir, "checkpoints", `${workspace.id}${suffix}`);
  }

  /** Our bare store for the workspace's snapshot objects and refs, outside the repository's `.git`. */
  storeDirOf(workspace: Workspace) {
    return this.fileOf(workspace, ".git");
  }

  async deleteFilesOf(workspace: Workspace) {
    const folder = join(this.dataDir, "checkpoints");
    const prefix = `${workspace.id}.`;
    const ours = (await readdir(folder).catch(() => [])).filter((name) => name.startsWith(prefix));
    this.readyStores.delete(this.storeDirOf(workspace));
    await Promise.all(ours.map((name) => rm(join(folder, name), { recursive: true, force: true })));
  }

  async run(workspace: Workspace, args: string[], options: GitOptions = {}) {
    const { stdout, stderr, exitCode } = await this.runForBytes(workspace, args, options);
    return { stdout: new TextDecoder().decode(stdout).trim(), stderr, exitCode };
  }

  /** git for the calls whose failure the user has to hear about, rather than one that only answers a question. */
  async mustRun(workspace: Workspace, args: string[], options: GitOptions = {}) {
    const result = await this.run(workspace, args, options);
    if (result.exitCode !== 0) throw new HostProblemError({ code: "git-failed", command: args[0], directory: workspace.path, output: result.stderr || result.stdout });
    return result;
  }

  /** Like `mustRun`, with git's output as the bytes it wrote. */
  async mustRunForBytes(workspace: Workspace, args: string[], options: GitOptions = {}) {
    const result = await this.runForBytes(workspace, args, options);
    if (result.exitCode !== 0) throw new HostProblemError({ code: "git-failed", command: args[0], directory: workspace.path, output: result.stderr });
    return result;
  }

  /** Runs git against Mirador's own bare checkpoint store for this workspace (refs and GC). */
  async runInStore(workspace: Workspace, args: string[], { input }: { input?: string } = {}) {
    const store = await this.ensureStore(workspace);
    const child = Bun.spawn(["git", ...GIT_WITHOUT_REPOSITORY_PROGRAMS, "--git-dir", store, ...IDENTITY, ...LONG_PATHS, ...args], {
      env: { ...process.env, ...this.objectsEnvironment(workspace, store) },
      stdin: input === undefined ? "ignore" : new Blob([input]),
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr, exitCode] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    return { stdout: stdout.trim(), stderr: stderr.trim(), exitCode };
  }

  async mustRunInStore(workspace: Workspace, args: string[], options: { input?: string } = {}) {
    const result = await this.runInStore(workspace, args, options);
    if (result.exitCode !== 0) throw new HostProblemError({ code: "git-failed", command: args[0], directory: workspace.path, output: result.stderr || result.stdout });
    return result;
  }

  /** Spawns an interactive `git cat-file --batch` over Mirador's checkpoint store and the repository's alternates. */
  async spawnCatFileBatch(workspace: Workspace) {
    const store = await this.ensureStore(workspace);
    return Bun.spawn(["git", ...GIT_WITHOUT_REPOSITORY_PROGRAMS, "-C", workspace.path, "cat-file", "--batch"], {
      env: { ...process.env, ...repositoryAsCommitted(workspace.path), ...this.objectsEnvironment(workspace, store) },
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    });
  }

  private async ensureStore(workspace: Workspace) {
    const store = this.storeDirOf(workspace);
    if (this.readyStores.has(store)) return store;
    await Promise.all([mkdir(join(store, "objects"), { recursive: true }), mkdir(join(store, "refs"), { recursive: true })]);
    await writeFile(join(store, "HEAD"), "ref: refs/heads/main\n", { flag: "wx" }).catch(() => {});
    this.readyStores.add(store);
    return store;
  }

  private objectsEnvironment(workspace: Workspace, store: string): Record<string, string> {
    const repoObjects = repositoryObjectsOf(workspace.path);
    const alternates = [repoObjects ? quoteAlternate(repoObjects) : null, process.env.GIT_ALTERNATE_OBJECT_DIRECTORIES].filter(Boolean).join(delimiter);
    return {
      GIT_OBJECT_DIRECTORY: join(store, "objects"),
      ...(alternates ? { GIT_ALTERNATE_OBJECT_DIRECTORIES: alternates } : {}),
    };
  }

  /**
   * On our staging index unless told another; paths given to git are taken as they are, never as patterns, unless
   * `pathspecMagic` asks for git's own matching, which an exclude pathspec needs. Files go into our own indexes and back
   * out without core.autocrlf's conversion, while the user's index is compared with their own.
   */
  private async runForBytes(workspace: Workspace, args: string[], { input, index, ownIndex, pathspecMagic, ownStore = true }: GitOptions = {}) {
    await mkdir(join(this.dataDir, "checkpoints"), { recursive: true });
    const storeEnv = ownStore ? this.objectsEnvironment(workspace, await this.ensureStore(workspace)) : {};
    const conversion = index === undefined ? WITHOUT_AUTOCRLF : [];
    const child = Bun.spawn(["git", ...GIT_WITHOUT_REPOSITORY_PROGRAMS, "-C", workspace.path, ...IDENTITY, ...conversion, ...args], {
      env: {
        ...process.env,
        ...repositoryAsCommitted(workspace.path),
        ...storeEnv,
        GIT_INDEX_FILE: index ?? ownIndex ?? this.fileOf(workspace, ".index"),
        GIT_LITERAL_PATHSPECS: pathspecMagic ? "0" : "1",
      },
      stdin: input === undefined ? "ignore" : new Blob([input]),
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr, exitCode] = await Promise.all([new Response(child.stdout).bytes(), new Response(child.stderr).text(), child.exited]);
    return { stdout, stderr: stderr.trim(), exitCode };
  }
}
