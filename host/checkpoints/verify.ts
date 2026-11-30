import type { Workspace } from "../../shared/model.ts";
import { HostProblemError } from "../../shared/host-problems.ts";
import type { CheckpointGit, Entry } from "./git.ts";

const TREE_MODE = "040000";
const ROOT_TREE_LINE = /^tree ([0-9a-f]{40,64})\n/;

type TreeEntry = { mode: string; oid: string };

function hashOf(type: string, body: Uint8Array, expectedLength: number) {
  const hasher = new Bun.CryptoHasher(expectedLength === 64 ? "sha256" : "sha1");
  hasher.update(`${type} ${body.byteLength}\0`);
  hasher.update(body);
  return hasher.digest("hex");
}

function parseTree(body: Uint8Array, hashBytes: number): Map<string, TreeEntry> | null {
  const entries = new Map<string, TreeEntry>();
  const decoder = new TextDecoder();
  let at = 0;
  while (at < body.byteLength) {
    const space = body.indexOf(0x20, at);
    if (space === -1) return null;
    const nul = body.indexOf(0x00, space + 1);
    if (nul === -1 || nul + 1 + hashBytes > body.byteLength) return null;
    const mode = decoder.decode(body.subarray(at, space)).padStart(6, "0");
    const name = decoder.decode(body.subarray(space + 1, nul));
    const oid = Buffer.from(body.subarray(nul + 1, nul + 1 + hashBytes)).toString("hex");
    entries.set(name, { mode, oid });
    at = nul + 1 + hashBytes;
  }
  return entries;
}

class VerifiedBatchReader {
  private readonly reader: ReadableStreamDefaultReader<Uint8Array>;
  private buffer = new Uint8Array(0);

  constructor(
    private readonly child: Awaited<ReturnType<CheckpointGit["spawnCatFileBatch"]>>,
    private readonly directory: string,
  ) {
    this.reader = child.stdout.getReader();
  }

  async readVerified(oid: string, expectedType: "commit" | "tree" | "blob"): Promise<Uint8Array> {
    this.child.stdin.write(`${oid}\n`);
    await this.child.stdin.flush();
    const header = await this.readLine();
    const [, type = "", sizeText = ""] = header.split(" ");
    if (type !== expectedType) throw new HostProblemError({ code: "snapshot-blob-unreadable", blob: oid, directory: this.directory });
    const size = Number(sizeText);
    const body = await this.readExact(size);
    await this.readExact(1);
    if (hashOf(expectedType, body, oid.length) !== oid) {
      throw new HostProblemError({ code: "snapshot-blob-unreadable", blob: oid, directory: this.directory });
    }
    return body;
  }

  async close() {
    this.child.stdin.end();
    this.reader.releaseLock();
    await this.child.exited;
  }

  private async readLine(): Promise<string> {
    while (true) {
      const nl = this.buffer.indexOf(0x0a);
      if (nl !== -1) {
        const line = new TextDecoder().decode(this.buffer.subarray(0, nl));
        this.buffer = this.buffer.subarray(nl + 1);
        return line;
      }
      await this.fill();
    }
  }

  private async readExact(length: number): Promise<Uint8Array> {
    while (this.buffer.byteLength < length) await this.fill();
    const out = this.buffer.slice(0, length);
    this.buffer = this.buffer.subarray(length);
    return out;
  }

  private async fill() {
    const { value, done } = await this.reader.read();
    if (done) throw new Error("unexpected end of git cat-file --batch");
    const next = new Uint8Array(this.buffer.byteLength + value.byteLength);
    next.set(this.buffer);
    next.set(value, this.buffer.byteLength);
    this.buffer = next;
  }
}

/**
 * Verifies every object a restore relies on against its hash, and returns each kept blob's bytes.
 *
 * git reads loose objects without checking their hash; even with new checkpoint objects kept in Mirador's own store,
 * unchanged trees and blobs from before a turn live in the repository's `.git/objects` (an alternate), which a sandbox
 * VM can overwrite. Checking the commit, every ancestor tree of every restored or deleted path, and every restored blob
 * before touching the workspace stops a forged alternate from writing held config files or deleting real ones.
 */
export async function verifyAndReadRestoreBlobs(
  git: CheckpointGit,
  workspace: Workspace,
  prefix: string,
  commit: string,
  kept: Entry[],
  added: string[],
  readBlobs: boolean,
): Promise<Map<string, Uint8Array>> {
  const blobs = new Map<string, Uint8Array>();
  if (kept.length === 0 && added.length === 0) return blobs;

  const child = await git.spawnCatFileBatch(workspace);
  const batch = new VerifiedBatchReader(child, workspace.path);
  try {
    const commitBytes = await batch.readVerified(commit, "commit");
    const rootTree = ROOT_TREE_LINE.exec(new TextDecoder().decode(commitBytes))?.[1];
    if (!rootTree) throw new HostProblemError({ code: "snapshot-blob-unreadable", blob: commit, directory: workspace.path });

    const hashBytes = rootTree.length / 2;
    const trees = new Map<string, Map<string, TreeEntry>>();
    const treeOf = async (oid: string) => {
      const cached = trees.get(oid);
      if (cached) return cached;
      const parsed = parseTree(await batch.readVerified(oid, "tree"), hashBytes);
      if (!parsed) throw new HostProblemError({ code: "snapshot-blob-unreadable", blob: oid, directory: workspace.path });
      trees.set(oid, parsed);
      return parsed;
    };

    const lookupInSnapshot = async (fullPath: string): Promise<TreeEntry | null> => {
      const parts = fullPath.split("/").filter(Boolean);
      if (parts.length === 0) return null;
      let current = await treeOf(rootTree);
      for (const folder of parts.slice(0, -1)) {
        const next = current.get(folder);
        if (!next || next.mode !== TREE_MODE) return null;
        current = await treeOf(next.oid);
      }
      return current.get(parts.at(-1)!) ?? null;
    };

    for (const entry of kept) {
      const found = await lookupInSnapshot(prefix + entry.path);
      if (!found || found.mode !== entry.mode || found.oid !== entry.blob) {
        throw new HostProblemError({ code: "snapshot-blob-unreadable", blob: entry.blob, directory: workspace.path });
      }
    }

    for (const path of added) {
      if ((await lookupInSnapshot(prefix + path)) !== null) {
        throw new HostProblemError({ code: "snapshot-blob-unreadable", blob: commit, directory: workspace.path });
      }
    }

    if (readBlobs) {
      for (const blob of new Set(kept.map(({ blob }) => blob))) {
        blobs.set(blob, await batch.readVerified(blob, "blob"));
      }
    }
    return blobs;
  } finally {
    await batch.close().catch(() => {});
  }
}
