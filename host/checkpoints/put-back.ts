import { rm } from "node:fs/promises";
import { resolve, sep } from "node:path";
import type { Workspace } from "../../shared/model.ts";
import { EXECUTABLE_MODE, SYMLINK_MODE, type CheckpointGit, type Entry, type Location } from "./git.ts";
import { verifyAndReadRestoreBlobs } from "./verify.ts";
import { openWorkspaceWriter } from "./within-folder.ts";
import { HostProblemError } from "../../shared/host-problems.ts";
import { asDisksCompare } from "../../shared/disk-names.ts";

/** The files a restore deletes, by their paths, and the snapshot's entries for those it writes back. */
export type PutBackPlan = { added: string[]; kept: Entry[] };

/** `.`, `..` or a name the disk reads as `.git`, which a tree a sandbox forged in the repository's objects can hold. */
const leavesTheFiles = (name: string) => name === "" || name === "." || name === ".." || [".git", "git~1"].includes(asDisksCompare(name));

/**
 * A path git reported names a file of this workspace, outside any repository's .git; any other path is not ours to
 * write or delete. git itself never puts such a path in a tree, but it reads a tree's objects without checking them.
 */
function withinWorkspace(workspace: Workspace, path: string) {
  const root = resolve(workspace.path);
  return !path.split(/[\\/]/).some(leavesTheFiles) && resolve(root, path).startsWith(root + sep);
}

/** Writes a snapshot's files back into the workspace, and deletes those the turn created. */
export class PutBack {
  constructor(private readonly git: CheckpointGit) {}

  /**
   * Writes back the files the snapshot holds as their own bytes, and through their filter those it holds cleaned. Every
   * commit, tree and blob is verified and read before any file is touched, so a snapshot git can no longer read, or one
   * with a forged alternate object, fails with the workspace as it was.
   */
  async ownBytes(workspace: Workspace, location: Location, commit: string, plan: PutBackPlan, cleaned: Set<string>) {
    const entries = plan.kept.filter(({ path }) => withinWorkspace(workspace, path));
    const added = plan.added.filter((path) => withinWorkspace(workspace, path));
    if (entries.length !== plan.kept.length || added.length !== plan.added.length) {
      throw new HostProblemError({ code: "snapshot-blob-unreadable", blob: commit, directory: workspace.path });
    }
    const contents = await this.contentsOf(workspace, location, commit, entries, added, (path) => cleaned.has(location.prefix + path));
    const linksAsLinks = entries.some(({ mode }) => mode === SYMLINK_MODE) && (await this.writesLinks(workspace));
    const writer = openWorkspaceWriter(workspace.path);
    try {
      for (const path of added) await writer.deleteFile(path);
      for (const entry of entries) {
        const bytes = contents.get(entry.path)!;
        if (entry.mode === SYMLINK_MODE && linksAsLinks) await writer.writeSymlink(entry.path, new TextDecoder().decode(bytes));
        else await writer.writeFile(entry.path, bytes, entry.mode === EXECUTABLE_MODE ? 0o777 : 0o666);
      }
    } finally {
      writer.close();
    }
  }

  /**
   * A snapshot from before files were kept as their own bytes holds them converted, so the files it puts back are checked
   * out as git does, from an index of their own: ours keeps the stat data that saves hashing every file again.
   */
  async asGitChecksOut(workspace: Workspace, location: Location, commit: string, plan: PutBackPlan) {
    const entries = plan.kept.filter(({ path }) => withinWorkspace(workspace, path));
    const added = plan.added.filter((path) => withinWorkspace(workspace, path));
    if (entries.length !== plan.kept.length || added.length !== plan.added.length) {
      throw new HostProblemError({ code: "snapshot-blob-unreadable", blob: commit, directory: workspace.path });
    }
    await verifyAndReadRestoreBlobs(this.git, workspace, location.prefix, commit, entries, added, true);
    const writer = openWorkspaceWriter(workspace.path);
    try {
      for (const path of added) await writer.deleteFile(path);
    } finally {
      writer.close();
    }
    if (entries.length === 0) return;
    const checkout = this.git.fileOf(workspace, ".restore.index");
    try {
      await rm(checkout, { force: true });
      await this.git.mustRun(workspace, ["read-tree", commit], { ownIndex: checkout });
      await this.git.mustRun(workspace, ["checkout-index", "-f", "-z", "--stdin"], { ownIndex: checkout, input: entries.map(({ path }) => `${path}\0`).join("") });
    } finally {
      await rm(checkout, { force: true });
    }
  }

  private async writesLinks(workspace: Workspace) {
    return (await this.git.run(workspace, ["config", "--type=bool", "core.symlinks"])).stdout !== "false";
  }

  /** Each entry's bytes by its path: every commit, tree and blob verified against its hash, and cleaned ones run through their filter. */
  private async contentsOf(workspace: Workspace, { atTop, prefix }: Location, commit: string, entries: Entry[], added: string[], isCleaned: (path: string) => boolean) {
    const throughFilter = ({ mode, path }: Entry) => mode !== SYMLINK_MODE && isCleaned(path);
    const blobs = await verifyAndReadRestoreBlobs(this.git, workspace, prefix, commit, entries, added, true);
    const contents = new Map<string, Uint8Array>();
    for (const entry of entries) {
      if (throughFilter(entry)) {
        contents.set(entry.path, (await this.git.mustRunForBytes(atTop, ["cat-file", "--filters", `--path=${prefix}${entry.path}`, entry.blob])).stdout);
      } else {
        contents.set(entry.path, blobs.get(entry.blob)!);
      }
    }
    return contents;
  }
}
