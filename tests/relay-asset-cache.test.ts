import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, rmSync, truncateSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RelayAssetCache } from "../host/relay-asset-cache.ts";

const folders: string[] = [];
afterEach(() => folders.splice(0).forEach((folder) => rmSync(folder, { recursive: true, force: true })));
const newFolder = () => {
  const folder = mkdtempSync(join(tmpdir(), "mirador-relay-asset-cache-"));
  folders.push(folder);
  return folder;
};

const asset = (text: string, etag: string | null = null) => ({ bytes: new TextEncoder().encode(text), headers: [["content-type", "text/javascript"]] as [string, string][], etag });
const textOf = async (cache: RelayAssetCache, machineId: string, pathname: string) => (await cache.get(machineId, pathname)?.body.text()) ?? null;
const bodyFiles = (folder: string, machineId: string) => readdirSync(join(folder, machineId)).filter((file) => file.endsWith(".body"));

describe("RelayAssetCache", () => {
  test("a new cache on the same folder serves what an earlier one kept, with its headers and etag", async () => {
    const folder = newFolder();
    new RelayAssetCache(folder, 100, 1000).set("machine-a", "/index-1.js", asset("one", '"e1"'));

    const reopened = new RelayAssetCache(folder, 100, 1000);
    const kept = reopened.get("machine-a", "/index-1.js")!;
    expect(await kept.body.text()).toBe("one");
    expect(kept.bytes).toBe(3);
    expect(kept.headers).toEqual([["content-type", "text/javascript"]]);
    expect(kept.etag).toBe('"e1"');
    expect(reopened.get("machine-b", "/index-1.js")).toBeNull();
  });

  test("over its total size it lets go of the least recently used, in the order used before a reopen too", async () => {
    const folder = newFolder();
    const cache = new RelayAssetCache(folder, 10, 10);
    cache.set("m", "/a.js", asset("aaaa"));
    cache.set("m", "/b.js", asset("bbbb"));
    const usedLongAgo = new Date(Date.now() - 60_000);
    bodyFiles(folder, "m").forEach((file) => utimesSync(join(folder, "m", file), usedLongAgo, usedLongAgo));
    cache.get("m", "/a.js");

    const reopened = new RelayAssetCache(folder, 10, 10);
    reopened.set("m", "/c.js", asset("cccc"));
    expect(await textOf(reopened, "m", "/b.js")).toBeNull();
    expect(await textOf(reopened, "m", "/a.js")).toBe("aaaa");
    expect(await textOf(reopened, "m", "/c.js")).toBe("cccc");
    expect(bodyFiles(folder, "m")).toHaveLength(2);
  });

  test("keeps nothing bigger than an entry may be", () => {
    const folder = newFolder();
    const cache = new RelayAssetCache(folder, 3, 100);
    cache.set("m", "/big.js", asset("four"));
    expect(cache.get("m", "/big.js")).toBeNull();
    expect(existsSync(join(folder, "m"))).toBe(false);
  });

  test("drops a kept body that was cut short or removed", () => {
    const folder = newFolder();
    const cache = new RelayAssetCache(folder, 100, 1000);
    cache.set("m", "/cut.js", asset("whole"));
    cache.set("m", "/gone.js", asset("here"));
    const [cut] = bodyFiles(folder, "m");
    truncateSync(join(folder, "m", cut!), 2);

    const reopened = new RelayAssetCache(folder, 100, 1000);
    const left = bodyFiles(folder, "m");
    expect(left).toHaveLength(1);
    rmSync(join(folder, "m", left[0]!));
    expect(reopened.get("m", "/cut.js")).toBeNull();
    expect(reopened.get("m", "/gone.js")).toBeNull();
    expect(readdirSync(join(folder, "m"))).toEqual([]);
  });

  test("clearing a machine removes its files and leaves other machines' alone", async () => {
    const folder = newFolder();
    const cache = new RelayAssetCache(folder, 100, 1000);
    cache.set("gone", "/a.js", asset("a"));
    cache.set("staying", "/a.js", asset("b"));
    cache.clearMachine("gone");
    expect(cache.get("gone", "/a.js")).toBeNull();
    expect(existsSync(join(folder, "gone"))).toBe(false);
    expect(await textOf(new RelayAssetCache(folder, 100, 1000), "staying", "/a.js")).toBe("b");
  });
});
