import { existsSync } from "node:fs";
import { mkdir, realpath, rm } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { HostProblemError } from "../shared/host-problems.ts";
import type { Landable, Landed } from "../shared/changes.ts";
import type { Conversation, ConversationWorktree, Workspace } from "../shared/model.ts";
import { git, mustGit, type GitCall } from "./git-command.ts";
import { landableOnto, landOnto, type LandingOptions } from "./landing.ts";

const SHORT_ID_LENGTH = 8;

const folderNameOf = ({ name, id }: Pick<Workspace, "id" | "name">) => `${name.replace(/[^\p{L}\p{N}._-]+/gu, "-")}-${id.slice(0, SHORT_ID_LENGTH)}`;

/** macOS temp folders reach their real place through a symlink, and git answers with the real one. */
const realPathOf = async (path: string): Promise<string> => {
  try {
    return await realpath(path);
  } catch {
    const parent = dirname(path);
    return parent === path ? resolve(path) : join(await realPathOf(parent), basename(path));
  }
};

/** Whether `cwd` is inside `worktreesDirectory`, i.e. one of the workspace's own worktrees, even one already deleted. */
export function isInWorktreesDirectory(cwd: string, worktreesDirectory: string): boolean {
  const rel = relative(worktreesDirectory, cwd);
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/**
 * Where the conversation works, as a workspace: its worktree, under the worktree's own id, so what Mirador keeps per
 * folder, such as the files of each turn, stays apart from the project folder's; else the workspace itself.
 */
export const workingCopyOf = (workspace: Workspace, { worktree }: Pick<Conversation, "worktree">): Workspace =>
  worktree ? { ...workspace, id: worktree.id, path: worktree.folder } : workspace;

/** The git worktrees conversations work in, kept in Mirador's data folder: `worktrees/<workspace>/<worktree>`. */
export class Worktrees {
  private readonly queues = new Map<string, Promise<unknown>>();
  private readonly repositories = new Map<string, Promise<string>>();

  constructor(private readonly dataDir: string) {}

  /** The folder holding this workspace's worktrees, with symlinks resolved as session `cwd`s record them. */
  async directoryOf(workspace: Pick<Workspace, "id" | "name">): Promise<string> {
    return join(await realPathOf(this.dataDir), "worktrees", folderNameOf(workspace));
  }

  /** One task at a time per repository, so workspaces on folders of one checkout wait for each other too. */
  private queue<T>(workspacePath: string, task: () => Promise<T>): Promise<T> {
    return this.repositoryOf(workspacePath).then((repository) => {
      const current = (this.queues.get(repository) ?? Promise.resolve()).catch(() => {}).then(task);
      this.queues.set(repository, current);
      return current;
    });
  }

  /** The git folder a checkout's folders and its worktrees share; the folder itself where git finds no repository. */
  private repositoryOf(workspacePath: string): Promise<string> {
    const known =
      this.repositories.get(workspacePath) ??
      git(workspacePath, ["rev-parse", "--git-common-dir"]).then(({ exitCode, stdout }) => (exitCode === 0 ? realPathOf(resolve(workspacePath, stdout.trim())) : workspacePath));
    this.repositories.set(workspacePath, known);
    return known;
  }

  /**
   * A worktree for a conversation of the workspace, not made yet: making it takes a while, and the conversation shows
   * meanwhile. With `from`, its branch is made at that commit of the repository rather than at what it has checked out.
   */
  async plan(workspace: Workspace, { from }: { from?: string } = {}): Promise<ConversationWorktree> {
    const placeInRepository = await this.mustHold(workspace);
    const id = crypto.randomUUID();
    const shortId = id.slice(0, SHORT_ID_LENGTH);
    const root = join(this.dataDir, "worktrees", folderNameOf(workspace), shortId);
    const branch = `mirador/${shortId}`;
    if (from !== undefined) await this.branchAtCommit(workspace, branch, from);
    return { id, root, folder: resolve(root, placeInRepository), branch };
  }

  /** The branch at the commit `from` names, a hash, branch or tag; a repository without it throws, naming it. */
  private branchAtCommit(workspace: Workspace, branch: string, from: string) {
    return this.queue(workspace.path, async () => {
      const commit = await git(workspace.path, ["rev-parse", "--verify", "--quiet", `${from}^{commit}`]);
      if (commit.exitCode !== 0) throw new Error(`The workspace's repository has no commit ${from}.`);
      await mustGit(workspace.path, ["branch", branch, commit.stdout.trim()]);
    });
  }

  /** git makes a worktree only of a repository with a commit to check out. Answers where the workspace's folder is inside its repository. */
  async mustHold(workspace: Workspace) {
    const [placeInRepository, head] = await Promise.all([
      git(workspace.path, ["rev-parse", "--show-prefix"]),
      git(workspace.path, ["rev-parse", "--verify", "--quiet", "HEAD"]),
    ]);
    if (placeInRepository.exitCode !== 0 || head.exitCode !== 0) throw new HostProblemError({ code: "worktree-needs-repository", directory: workspace.path });
    return placeInRepository.stdout.trim();
  }

  /** git alone tells a finished checkout from the folder a kill part-way through one leaves behind. */
  async isMade(worktree: ConversationWorktree) {
    if (!(await this.isCheckout(worktree.root))) return false;
    await mkdir(worktree.folder, { recursive: true });
    return true;
  }

  private async isCheckout(root: string) {
    const top = await git(root, ["rev-parse", "--show-toplevel"]);
    if (top.exitCode !== 0) return false;
    return (await realPathOf(top.stdout.trim())) === (await realPathOf(root));
  }

  /** On a new branch from what the workspace has checked out; a worktree whose folder was deleted comes back on the branch it had. */
  make(workspace: Workspace, worktree: ConversationWorktree, { ownersHooks }: GitCall): Promise<void> {
    return this.queue(workspace.path, async () => {
      if (!(await this.isCheckout(worktree.root))) await rm(worktree.root, { recursive: true, force: true });
      await git(workspace.path, ["worktree", "prune"]);
      const hasBranch = (await git(workspace.path, ["rev-parse", "--verify", "--quiet", `refs/heads/${worktree.branch}`])).exitCode === 0;
      await mustGit(workspace.path, ["worktree", "add", "--quiet", ...(hasBranch ? [worktree.root, worktree.branch] : ["-b", worktree.branch, worktree.root, "HEAD"])], undefined, { ownersHooks });
      await mkdir(worktree.folder, { recursive: true });
    });
  }

  /** The files that deleting the worktree would lose: changed or new, and not committed. Untracked files are capped so unignored installs don't inflate the count to tens of thousands. */
  async uncommittedFiles(worktree: ConversationWorktree) {
    if (!existsSync(worktree.root)) return 0;
    const status = await git(worktree.root, ["status", "--ignore-submodules=dirty", "--porcelain", "-z", "--no-renames", "--untracked-files=all"]);
    if (status.exitCode !== 0) return 0;
    const entries = status.stdout.split("\0").filter(Boolean);
    const trackedChanges = entries.filter((entry) => !entry.startsWith("??")).length;
    const untracked = entries.length - trackedChanges;
    return trackedChanges + Math.min(untracked, 1000);
  }

  landable(workspace: Workspace, worktree: ConversationWorktree, known: Pick<Landable, "hooksOff" | "squashedLast">): Promise<Landable> {
    return landableOnto(workspace.path, worktree.root, known);
  }

  /** One landing at a time per repository, so a second one finds the branch the first moved and rebases onto it. */
  land(workspace: Workspace, worktree: ConversationWorktree, options: LandingOptions): Promise<Landed> {
    return this.queue(workspace.path, () => landOnto(workspace.path, worktree.root, options));
  }

  /**
   * With its uncommitted files. Its branch goes too unless it has commits the workspace's branch lacks, which git
   * keeps; `keepsUnmergedBranch` false deletes it even then.
   */
  remove(workspace: Workspace, worktree: ConversationWorktree, { keepsUnmergedBranch = true }: { keepsUnmergedBranch?: boolean } = {}): Promise<void> {
    return this.queue(workspace.path, async () => {
      const removed = await git(workspace.path, ["worktree", "remove", "--force", worktree.root]);
      if (removed.exitCode !== 0) {
        await rm(worktree.root, { recursive: true, force: true });
        await git(workspace.path, ["worktree", "prune"]);
      }
      await git(workspace.path, ["branch", "--delete", ...(keepsUnmergedBranch ? [] : ["--force"]), worktree.branch]);
    });
  }
}
