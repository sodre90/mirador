import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface CachedAsset {
  body: Bun.BunFile;
  bytes: number;
  headers: [string, string][];
  etag: string | null;
}

interface KeptAsset {
  machineId: string;
  bodyFile: string;
  metaFile: string;
  bytes: number;
  headers: [string, string][];
  etag: string | null;
}

interface AssetMeta {
  pathname: string;
  bytes: number;
  headers: [string, string][];
  etag: string | null;
}

const BODY = ".body";
const META = ".json";

const keyOf = (machineId: string, pathname: string) => `${machineId}\0${pathname}`;
const fileNameOf = (pathname: string) => createHash("sha256").update(pathname).digest("hex");

function writeWhole(file: string, data: string | Uint8Array) {
  const unfinished = `${file}.${randomBytes(4).toString("hex")}.tmp`;
  writeFileSync(unfinished, data, { mode: 0o600 });
  renameSync(unfinished, file);
}

function removeQuietly(path: string) {
  try {
    rmSync(path, { recursive: true, force: true });
  } catch (error) {
    console.error(`removing ${path} from the relays' cache failed:`, error instanceof Error ? error.message : error);
  }
}

function markUsed(file: string) {
  const now = new Date();
  try {
    utimesSync(file, now, now);
  } catch {}
}

/**
 * The public immutable assets relays fetched from machines (hashed bundle chunks), on disk in least recently used order
 * up to a total size. Sandboxed opaque-origin frames (invited rooms) reuse no HTTP cache across mounts, and a host
 * restart empties memory, so without it a machine's bundle comes through its tunnel again, megabytes at tunnel speed.
 */
export class RelayAssetCache {
  private readonly entries = new Map<string, KeptAsset>();
  private totalBytes = 0;

  constructor(
    private readonly folder: string,
    private readonly maxEntryBytes: number,
    private readonly maxTotalBytes: number,
  ) {
    this.takeBackKept();
  }

  get(machineId: string, pathname: string): CachedAsset | null {
    const key = keyOf(machineId, pathname);
    const entry = this.entries.get(key);
    if (!entry) return null;
    if (!existsSync(entry.bodyFile)) {
      this.forget(key, entry);
      return null;
    }
    this.entries.delete(key);
    this.entries.set(key, entry);
    markUsed(entry.bodyFile);
    return { body: Bun.file(entry.bodyFile), bytes: entry.bytes, headers: entry.headers, etag: entry.etag };
  }

  set(machineId: string, pathname: string, { bytes, headers, etag }: { bytes: Uint8Array; headers: [string, string][]; etag: string | null }) {
    if (bytes.byteLength > this.maxEntryBytes) return;
    const key = keyOf(machineId, pathname);
    const previous = this.entries.get(key);
    if (previous) this.forget(key, previous);
    const machineFolder = this.folderOf(machineId);
    const name = fileNameOf(pathname);
    const entry: KeptAsset = { machineId, bodyFile: join(machineFolder, `${name}${BODY}`), metaFile: join(machineFolder, `${name}${META}`), bytes: bytes.byteLength, headers, etag };
    try {
      mkdirSync(machineFolder, { recursive: true, mode: 0o700 });
      writeWhole(entry.metaFile, JSON.stringify({ pathname, bytes: entry.bytes, headers, etag } satisfies AssetMeta));
      writeWhole(entry.bodyFile, bytes);
    } catch (error) {
      console.error(`keeping ${pathname} of a machine's bundle on disk failed:`, error instanceof Error ? error.message : error);
      this.removeFiles(entry);
      return;
    }
    this.entries.set(key, entry);
    this.totalBytes += entry.bytes;
    this.evictOverLimit();
  }

  clearMachine(machineId: string) {
    [...this.entries].filter(([, entry]) => entry.machineId === machineId).forEach(([key]) => this.drop(key));
    removeQuietly(this.folderOf(machineId));
  }

  private folderOf(machineId: string) {
    return join(this.folder, machineId);
  }

  /** What an earlier run kept, in the order it was last used; a meta whose body is missing or of another size was cut short, and goes. */
  private takeBackKept() {
    if (!existsSync(this.folder)) return;
    const kept = readdirSync(this.folder, { withFileTypes: true })
      .filter((machineFolder) => machineFolder.isDirectory())
      .flatMap((machineFolder) => {
        try {
          return this.keptIn(machineFolder.name);
        } catch (error) {
          console.error(`reading what the relays kept for ${machineFolder.name} failed:`, error instanceof Error ? error.message : error);
          return [];
        }
      })
      .sort((a, b) => a.usedAt - b.usedAt);
    kept.forEach(({ pathname, entry }) => {
      this.entries.set(keyOf(entry.machineId, pathname), entry);
      this.totalBytes += entry.bytes;
    });
    this.evictOverLimit();
  }

  private keptIn(machineId: string) {
    const machineFolder = this.folderOf(machineId);
    const files = readdirSync(machineFolder);
    files.filter((file) => file.endsWith(".tmp")).forEach((file) => removeQuietly(join(machineFolder, file)));
    return files
      .filter((file) => file.endsWith(META))
      .flatMap((metaName) => {
        const metaFile = join(machineFolder, metaName);
        const bodyFile = join(machineFolder, `${metaName.slice(0, -META.length)}${BODY}`);
        try {
          const meta = JSON.parse(readFileSync(metaFile, "utf8")) as AssetMeta;
          const body = statSync(bodyFile);
          if (body.size !== meta.bytes) throw new Error("cut short");
          return [{ pathname: meta.pathname, usedAt: body.mtimeMs, entry: { machineId, bodyFile, metaFile, bytes: meta.bytes, headers: meta.headers, etag: meta.etag } }];
        } catch {
          this.removeFiles({ bodyFile, metaFile });
          return [];
        }
      });
  }

  private evictOverLimit() {
    for (const [key] of this.entries) {
      if (this.totalBytes <= this.maxTotalBytes) break;
      this.drop(key);
    }
  }

  private drop(key: string) {
    const entry = this.entries.get(key);
    if (entry) this.forget(key, entry);
  }

  private forget(key: string, entry: KeptAsset) {
    this.entries.delete(key);
    this.totalBytes -= entry.bytes;
    this.removeFiles(entry);
  }

  private removeFiles({ bodyFile, metaFile }: Pick<KeptAsset, "bodyFile" | "metaFile">) {
    removeQuietly(bodyFile);
    removeQuietly(metaFile);
  }
}
