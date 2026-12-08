import { existsSync } from "node:fs";
import type { Landable, Landed } from "../shared/changes.ts";
import { HostProblemError } from "../shared/host-problems.ts";
import { git, mustGit, type GitCall } from "./git-command.ts";

const pathsIn = (nulSeparated: string) => nulSeparated.split("\0").filter(Boolean);

const topLevelOf = async (folder: string) => (await mustGit(folder, ["rev-parse", "--show-toplevel"])).trim();

async function checkedOutBranch(checkout: string) {
  const branch = await git(checkout, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  return branch.exitCode === 0 ? branch.stdout.trim() : null;
}

const commitOf = async (folder: string, revision: string) => (await mustGit(folder, ["rev-parse", "--verify", "--quiet", `${revision}^{commit}`])).trim();

const changedBetween = async (folder: string, from: string, to: string) => pathsIn(await mustGit(folder, ["diff", "--ignore-submodules=dirty", "--name-only", "--no-renames", "-z", from, to]));

/** Changed, staged or new files, as git status names them: two status letters and a space before each path. */
async function uncommittedPaths(folder: string) {
  const status = await mustGit(folder, ["status", "--ignore-submodules=dirty", "--porcelain", "-z", "--no-renames", "--untracked-files=all"]);
  return pathsIn(status).map((entry) => entry.slice(3));
}

const sharedPaths = (some: string[], others: string[]) => {
  const otherSet = new Set(others);
  return some.filter((path) => otherSet.has(path));
};

/**
 * A rebase, merge, cherry-pick or revert left half done. In the worktree, its HEAD is no finished work to land, and our rebase's
 * abort would throw it away; in the project folder, the fast-forward would fail after the worktree was already rebased.
 */
async function isMidOperation(folder: string) {
  const markers = await Promise.all(["rebase-merge", "rebase-apply", "MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD"].map((name) => mustGit(folder, ["rev-parse", "--path-format=absolute", "--git-path", name])));
  return markers.some((marker) => existsSync(marker.trim()));
}

async function refuseHalfDoneOperations(...folders: string[]) {
  for (const folder of folders) if (await isMidOperation(folder)) throw new HostProblemError({ code: "landing-mid-operation", directory: folder });
}

const subjectsBetween = async (folder: string, from: string, to: string) => (await mustGit(folder, ["log", "--format=%s", "--reverse", `${from}..${to}`])).split("\n").filter(Boolean);

/** How the worktree's commits stand against the branch the project folder has checked out. */
export async function landableOnto(projectFolder: string, worktree: string, { hooksOff, squashedLast }: Pick<Landable, "hooksOff" | "squashedLast">): Promise<Landable> {
  const branch = await checkedOutBranch(await topLevelOf(projectFolder));
  const uncommittedFiles = (await uncommittedPaths(worktree)).length;
  if (branch === null) return { branch, ahead: 0, behind: 0, subjects: [], uncommittedFiles, hooksOff, squashedLast };
  const [behind, ahead] = (await mustGit(worktree, ["rev-list", "--left-right", "--count", `refs/heads/${branch}...HEAD`])).trim().split(/\s+/).map(Number);
  const subjects = await subjectsBetween(worktree, `refs/heads/${branch}`, "HEAD");
  return { branch, ahead: ahead ?? 0, behind: behind ?? 0, subjects, uncommittedFiles, hooksOff, squashedLast };
}

async function rebaseOnto(worktree: string, target: string, branch: string, call: GitCall) {
  const rebased = await git(worktree, ["rebase", "--autostash", "--quiet", target], "", call);
  if (rebased.exitCode === 0) return;
  const conflicted = pathsIn((await git(worktree, ["diff", "--ignore-submodules=dirty", "--name-only", "--diff-filter=U", "-z"])).stdout);
  await git(worktree, ["rebase", "--abort"], "", call);
  throw new HostProblemError({ code: "landing-conflicts", branch, paths: conflicted });
}

const signsCommits = async (folder: string) => (await git(folder, ["config", "--get", "--type=bool", "commit.gpgsign"])).stdout.trim() === "true";

/**
 * Makes one commit of all the worktree's commits since `base`, with the files `head` has, and moves the worktree's branch
 * to it. The index and the files stay as they are, so what is staged or edited there is still staged or edited.
 */
async function squashSince(worktree: string, base: string, head: string, message: string) {
  const squashed = await mustGit(worktree, ["commit-tree", ...((await signsCommits(worktree)) ? ["-S"] : []), "-p", base, "-F", "-", `${head}^{tree}`], message);
  await mustGit(worktree, ["reset", "--soft", "--quiet", squashed.trim()]);
}

export interface LandingOptions extends GitCall {
  mayRebase: () => boolean;
  /** The message of the one commit the worktree's commits land as; left out, they land as they are. */
  squashInto?: string;
}

/**
 * Brings the worktree's commits onto the branch the project folder has checked out, by a fast-forward of that folder, so
 * its branch, index and files move together. When the branch moved on meanwhile, the commits are rebased onto it first,
 * the worktree's uncommitted edits set aside and put back. With `squashInto`, they land as one commit with that message.
 * Every refusal comes before anything changes, or puts the worktree's branch back where it was, and whether it may
 * rewrite the worktree's commits is asked only then. Landing is the owner's own act, so their hooks run as their own
 * git would run them, where the call says so.
 */
export async function landOnto(projectFolder: string, worktree: string, { mayRebase, squashInto, ownersHooks }: LandingOptions): Promise<Landed> {
  if (squashInto?.trim() === "") throw new HostProblemError({ code: "commit-needs-message" });
  const checkout = await topLevelOf(projectFolder);
  await refuseHalfDoneOperations(checkout, worktree);
  const branch = await checkedOutBranch(checkout);
  if (branch === null) throw new HostProblemError({ code: "landing-needs-branch", directory: checkout });
  const [target, head] = await Promise.all([commitOf(checkout, `refs/heads/${branch}`), commitOf(worktree, "HEAD")]);
  const base = (await mustGit(worktree, ["merge-base", target, head])).trim();
  if (base === head) throw new HostProblemError({ code: "nothing-to-land", branch });
  const overlapping = sharedPaths(await changedBetween(worktree, base, head), await uncommittedPaths(checkout));
  if (overlapping.length > 0) throw new HostProblemError({ code: "landing-overlaps-uncommitted", branch, paths: overlapping });
  const rebased = base !== target;
  if (rebased) {
    if (!mayRebase()) throw new HostProblemError({ code: "landing-rebase-while-working", branch });
    const clashing = sharedPaths(await changedBetween(worktree, base, target), await uncommittedPaths(worktree));
    if (clashing.length > 0) throw new HostProblemError({ code: "landing-worktree-edits-clash", branch, paths: clashing });
  }
  if (squashInto !== undefined) {
    if (!mayRebase()) throw new HostProblemError({ code: "landing-squash-while-working" });
    await squashSince(worktree, base, head, squashInto);
  }
  if (rebased) {
    await rebaseOnto(worktree, target, branch, { ownersHooks }).catch(async (error) => {
      if (squashInto !== undefined) await mustGit(worktree, ["reset", "--soft", "--quiet", head]);
      throw error;
    });
  }
  const landing = await commitOf(worktree, "HEAD");
  await mustGit(checkout, ["merge", "--ff-only", "--no-overwrite-ignore", "--quiet", landing], undefined, { ownersHooks });
  const subjects = await subjectsBetween(checkout, target, landing);
  const revision = (await mustGit(checkout, ["rev-parse", "--short", landing])).trim();
  return { branch, revision, subjects, rebased };
}
