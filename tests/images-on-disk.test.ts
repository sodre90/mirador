import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appleImagesIn, storageFolderIn, unpackedBytes } from "../host/sandbox/apple-container.ts";
import { diskUsageOf } from "../host/sandbox/disk-usage.ts";
import { dockerImagesIn } from "../host/sandbox/docker.ts";
import { podmanImagesIn } from "../host/sandbox/podman.ts";
import { RUNS_SANDBOXES } from "./sandbox-computer.ts";

const digest = (character: string) => `sha256:${character.repeat(64)}`;

async function inFolder(use: (folder: string) => Promise<void>) {
  const folder = await mkdtemp(join(tmpdir(), "mirador-on-disk-"));
  try {
    await use(folder);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

test("container's inspect gives each image's name, index and download size, its platforms' sizes added up", () => {
  const inspected = JSON.stringify([
    { name: "docker.io/library/alpine:3.22", index: { digest: digest("a") }, variants: [{ size: 4129037 }, { size: 100 }] },
    { name: "mirador-sandbox-base:eb7ec4488e", index: { digest: digest("b") }, variants: [] },
    { index: { digest: digest("c") } },
    { name: "odd:1", index: { digest: "sha256:../../elsewhere" } },
  ]);
  expect(appleImagesIn(inspected)).toEqual([
    { name: "docker.io/library/alpine:3.22", index: digest("a"), downloadBytes: 4129137 },
    { name: "mirador-sandbox-base:eb7ec4488e", index: digest("b"), downloadBytes: 0 },
  ]);
  expect(appleImagesIn("not json")).toEqual([]);
});

test("container's status says where it keeps its images", () => {
  const appRoot = "/Users/someone/Library/Application Support/com.apple.container/";
  expect(storageFolderIn(JSON.stringify({ status: "running", appRoot }))).toBe(appRoot);
  expect(storageFolderIn("{}")).toBeNull();
});

test.skipIf(!RUNS_SANDBOXES)("an image's unpacked room is that of the snapshot of each platform its index names that container unpacked", () =>
  inFolder(async (storage) => {
    const blobs = join(storage, "content", "blobs", "sha256");
    await mkdir(blobs, { recursive: true });
    await writeFile(join(blobs, "a".repeat(64)), JSON.stringify({ manifests: [{ digest: digest("d") }, { digest: digest("e") }] }));
    const unpacked = join(storage, "snapshots", "e".repeat(64));
    await mkdir(unpacked, { recursive: true });
    await writeFile(join(unpacked, "snapshot"), Buffer.alloc(256 * 1024, 1));
    expect(await unpackedBytes(storage, digest("a"))).toBeGreaterThanOrEqual(256 * 1024);
    expect(await unpackedBytes(storage, digest("f"))).toBeNull();
  }));

test("Docker's inspect gives the room the image of each name listed takes", () => {
  const inspected = JSON.stringify([
    { RepoTags: ["node:22-bookworm-slim"], Size: 220000000 },
    { RepoTags: ["mirador-sandbox-base:eb7ec4488e", "other:1"], Size: 290000000 },
  ]);
  expect(dockerImagesIn(inspected, ["node:22-bookworm-slim", "other:1", "gone:1"])).toEqual([
    { name: "node:22-bookworm-slim", bytes: 220000000, downloadSize: false },
    { name: "other:1", bytes: 290000000, downloadSize: false },
  ]);
});

test("Podman lists the room each image takes by each of its names", () => {
  const listed = JSON.stringify([
    { Names: ["docker.io/library/alpine:3.22"], Size: 8500000 },
    { Names: ["localhost/mirador-sandbox-base:eb7ec4488e", "localhost/again:1"], Size: 290000000 },
    { Size: 5 },
  ]);
  expect(podmanImagesIn(listed)).toEqual([
    { name: "docker.io/library/alpine:3.22", bytes: 8500000, downloadSize: false },
    { name: "localhost/mirador-sandbox-base:eb7ec4488e", bytes: 290000000, downloadSize: false },
    { name: "localhost/again:1", bytes: 290000000, downloadSize: false },
  ]);
});

test.skipIf(!RUNS_SANDBOXES)("du counts the room of each path there, and leaves out one that is not", () =>
  inFolder(async (folder) => {
    await writeFile(join(folder, "file"), Buffer.alloc(64 * 1024, 1));
    const used = await diskUsageOf([folder, join(folder, "missing")]);
    expect([...used.keys()]).toEqual([folder]);
    expect(used.get(folder)).toBeGreaterThanOrEqual(64 * 1024);
  }));
