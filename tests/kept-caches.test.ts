import { afterAll, expect, test } from "bun:test";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KEPT_CACHES, linkKeptCaches } from "../host/sandbox/in-vm/link-kept-caches.ts";
import { emptyKeptCaches, keptCachesSize, madeKeptCaches, removeKeptCaches } from "../host/sandbox/kept-caches.ts";
import { RUNS_SANDBOXES } from "./sandbox-computer.ts";

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "kept-caches-")));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const KEPT_NAMES = ["bun-install-cache", "cache", "gradle-caches", "gradle-wrapper-dists", "maven-repository", "npm"];
const newFolder = (name: string) => join(scratch, `${name}-${crypto.randomUUID()}`);

test.skipIf(!RUNS_SANDBOXES)("the agent user's home links each package manager's downloads to the folder kept for it, and nothing else of the home is kept", () => {
  const [home, kept] = [newFolder("home"), newFolder("kept")];

  linkKeptCaches(home, kept);

  expect(lstatSync(home).mode & 0o777).toBe(0o700);
  expect(Object.fromEntries(KEPT_CACHES.map(({ inHome }) => [inHome, readlinkSync(join(home, inHome))]))).toEqual({
    ".gradle/caches": join(kept, "gradle-caches"),
    ".gradle/wrapper/dists": join(kept, "gradle-wrapper-dists"),
    ".m2/repository": join(kept, "maven-repository"),
    ".npm": join(kept, "npm"),
    ".bun/install/cache": join(kept, "bun-install-cache"),
    ".cache": join(kept, "cache"),
  });
  expect(readdirSync(home).sort()).toEqual([".bun", ".cache", ".gradle", ".m2", ".npm"]);
  expect(readdirSync(join(home, ".gradle")).sort()).toEqual(["caches", "wrapper"]);
  expect(lstatSync(join(home, ".gradle")).isDirectory()).toBe(true);
});

test.skipIf(!RUNS_SANDBOXES)("run in a VM, the script links the home it is given to the kept folder it is given, and says how it is used otherwise", async () => {
  const [home, kept] = [newFolder("home"), newFolder("kept")];
  const script = join(import.meta.dir, "../host/sandbox/in-vm/link-kept-caches.ts");

  const linked = Bun.spawnSync([process.execPath, script, home, kept]);
  const misused = Bun.spawnSync([process.execPath, script, "relative-home"]);

  expect(linked.exitCode).toBe(0);
  expect(readlinkSync(join(home, ".npm"))).toBe(join(kept, "npm"));
  expect(misused.exitCode).toBe(2);
  expect(misused.stderr.toString()).toContain("usage: bun link-kept-caches.ts <home> <kept folder>");
});

test.skipIf(!RUNS_SANDBOXES)("the kept folder has a folder for each package manager, measured as it takes room on disk, and none where nothing is kept", async () => {
  const kept = newFolder("kept");
  expect(await keptCachesSize(kept)).toBe(0);

  await madeKeptCaches(kept);
  await madeKeptCaches(kept);
  writeFileSync(join(kept, "npm", "left-pad.tgz"), Buffer.alloc(300_000, 1));

  expect(readdirSync(kept).sort()).toEqual(KEPT_NAMES);
  expect(lstatSync(kept).mode & 0o777).toBe(0o700);
  expect(await keptCachesSize(kept)).toBeGreaterThanOrEqual(300_000);
  expect(await keptCachesSize(kept)).toBeLessThan(400_000);
});

test.skipIf(!RUNS_SANDBOXES)("emptying deletes what was downloaded and leaves each package manager's folder, following no link the agents planted to this computer's files", async () => {
  const [kept, owners] = [newFolder("kept"), newFolder("owners-documents")];
  mkdirSync(join(owners, "taxes"), { recursive: true });
  writeFileSync(join(owners, "taxes", "2026.txt"), "the owner's own");
  await madeKeptCaches(kept);
  writeFileSync(join(kept, "gradle-caches", "modules.bin"), "downloaded");
  symlinkSync(owners, join(kept, "cache", "planted-inside"));
  renameSync(join(kept, "npm"), join(kept, "npm-moved-away"));
  symlinkSync(owners, join(kept, "npm"));
  symlinkSync(owners, join(kept, "planted-beside"));

  expect(await keptCachesSize(kept)).toBeLessThan(100_000);
  await emptyKeptCaches(kept);

  expect(readdirSync(kept).sort()).toEqual(KEPT_NAMES);
  KEPT_NAMES.forEach((name) => expect([name, lstatSync(join(kept, name)).isDirectory(), readdirSync(join(kept, name))]).toEqual([name, true, []]));
  expect(readFileSync(join(owners, "taxes", "2026.txt"), "utf8")).toBe("the owner's own");
});

test("making the kept folder leaves a link the agents planted for a package manager's folder as it is, and what it leads to untouched", async () => {
  const [kept, owners] = [newFolder("kept"), newFolder("owners-documents")];
  mkdirSync(owners);
  mkdirSync(kept);
  symlinkSync(owners, join(kept, "npm"));

  await madeKeptCaches(kept);

  expect(lstatSync(join(kept, "npm")).isSymbolicLink()).toBe(true);
  expect(readdirSync(owners)).toEqual([]);
});

test("emptying a kept folder that isn't there makes none, and removing one takes all of it, the owner's files a link leads to left alone", async () => {
  const [kept, owners] = [newFolder("kept"), newFolder("owners-documents")];
  await emptyKeptCaches(kept);
  expect(existsSync(kept)).toBe(false);

  mkdirSync(owners);
  writeFileSync(join(owners, "notes.txt"), "the owner's own");
  await madeKeptCaches(kept);
  symlinkSync(owners, join(kept, "cache", "planted"));
  await removeKeptCaches(kept);

  expect(existsSync(kept)).toBe(false);
  expect(readFileSync(join(owners, "notes.txt"), "utf8")).toBe("the owner's own");
});
