import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ownerOfSetupImage } from "../host/sandbox/image-setup.ts";
import { isSandboxKept, sameKept } from "../shared/sandbox-disk.ts";
import { PulledImages } from "../host/sandbox/pulled-images.ts";
import { toolFolderOf, toolInFolder, toolsFolderOf, ToolsFolder } from "../host/sandbox/tools-folder.ts";
import { FakeVmLauncher } from "./fake-vm-launcher.ts";
import { RUNS_SANDBOXES } from "./sandbox-computer.ts";

async function inFolder(use: (folder: string) => Promise<void>) {
  const folder = await mkdtemp(join(tmpdir(), "mirador-kept-"));
  try {
    await use(folder);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

test("a tools folder's name says the tool in it, a guard of any build, and its version", () => {
  expect(toolInFolder("guard-0123456789")).toEqual({ kind: "guard" });
  expect(toolInFolder("bun-1.4.4")).toEqual({ kind: "bun", version: "1.4.4" });
  expect(toolInFolder("node-22")).toEqual({ kind: "node", version: "22" });
  expect(toolInFolder("claude-2.1.330")).toEqual({ kind: "claude", version: "2.1.330" });
  expect(toolInFolder("pi-1.6.0")).toEqual({ kind: "pi", version: "1.6.0" });
  expect(toolInFolder("pi-")).toBeNull();
  expect(toolInFolder("something-else")).toBeNull();
  expect(toolFolderOf({ kind: "claude", version: "2.1.330" })).toBe("claude-2.1.330");
});

test.skipIf(!RUNS_SANDBOXES)("the tools folder lists each tool with the room it takes", () =>
  inFolder(async (dataDir) => {
    const root = toolsFolderOf(dataDir);
    await mkdir(join(root, "claude-2.1.330", "bin"), { recursive: true });
    await writeFile(join(root, "claude-2.1.330", "bin", "claude"), Buffer.alloc(128 * 1024, 1));
    await mkdir(join(root, "node-22"), { recursive: true });
    await mkdir(join(root, ".staging-abc"), { recursive: true });
    const tools = new ToolsFolder(dataDir, new FakeVmLauncher());
    const listed = (await tools.onDisk()).toSorted((one, other) => one.folder.localeCompare(other.folder));
    expect(listed.map(({ folder, tool }) => ({ folder, tool }))).toEqual([
      { folder: "claude-2.1.330", tool: { kind: "claude", version: "2.1.330" } },
      { folder: "node-22", tool: { kind: "node", version: "22" } },
    ]);
    expect(listed[0]!.bytes).toBeGreaterThanOrEqual(128 * 1024);
  }));

test("the tools folder removes a tool by its folder alone", () =>
  inFolder(async (dataDir) => {
    const root = toolsFolderOf(dataDir);
    await mkdir(join(root, "claude-2.1.330", "bin"), { recursive: true });
    await writeFile(join(root, "claude-2.1.330", "bin", "claude"), "claude");
    await mkdir(join(root, "node-22"), { recursive: true });
    await mkdir(join(root, ".staging-abc"), { recursive: true });
    const tools = new ToolsFolder(dataDir, new FakeVmLauncher());
    await tools.remove("../sandbox-tools/node-22");
    await tools.remove("claude-2.1.330");
    expect((await readdir(root)).toSorted()).toEqual([".staging-abc", "node-22"]);
  }));

test("a setup's image names whose setup built it", () => {
  const workspace = "0b6f2c1e-58d4-4a8e-9a43-4d2b8c6f0e11";
  expect(ownerOfSetupImage(`mirador-sandbox-setup:workspace-${workspace}-0123456789ab`)).toEqual({ kind: "workspace", id: workspace });
  expect(ownerOfSetupImage("localhost/mirador-sandbox-setup:room-r1-0123456789ab")).toEqual({ kind: "room", id: "r1" });
  expect(ownerOfSetupImage("mirador-sandbox-setup:room-r1-0123")).toBeNull();
  expect(ownerOfSetupImage("docker.io/library/ubuntu:24.04")).toBeNull();
});

test("the images Mirador pulled are kept for each kind of runtime by full name, across restarts", () =>
  inFolder(async (dataDir) => {
    const pulled = new PulledImages(dataDir);
    pulled.add("podman", "ubuntu:24.04");
    pulled.add("podman", "docker.io/library/ubuntu:24.04");
    pulled.add("podman", "team/dev:1");
    pulled.add("docker", "alpine:3.22");
    pulled.keepOnly("podman", new Set(["docker.io/library/ubuntu:24.04"]));
    const again = new PulledImages(dataDir);
    expect(again.of("podman")).toEqual(["docker.io/library/ubuntu:24.04"]);
    expect(again.of("docker")).toEqual(["docker.io/library/alpine:3.22"]);
    expect(again.of("apple-container")).toEqual([]);
    again.forget("docker", "alpine:3.22");
    expect(new PulledImages(dataDir).of("docker")).toEqual([]);
  }));

test("what Mirador pulled for Podman's light VMs is Podman's, as both run on the images of one store", () =>
  inFolder(async (dataDir) => {
    const pulled = new PulledImages(dataDir);
    pulled.add("podman-krun", "ubuntu:24.04");
    pulled.add("podman", "alpine:3.22");
    expect(new PulledImages(dataDir).of("podman")).toEqual(["docker.io/library/ubuntu:24.04", "docker.io/library/alpine:3.22"]);
    pulled.forget("podman", "ubuntu:24.04");
    expect(new PulledImages(dataDir).of("podman-krun")).toEqual(["docker.io/library/alpine:3.22"]);
  }));

test("a record of pulls that can't be read is an empty one", () =>
  inFolder(async (dataDir) => {
    await writeFile(join(dataDir, "sandbox-images-pulled.json"), "{ not json");
    expect(new PulledImages(dataDir).of("podman")).toEqual([]);
  }));

test("a page names something kept as an image by its name or a tool by its folder, which is all that tells two apart", () => {
  expect(isSandboxKept({ kind: "pulled-image", name: "docker.io/library/alpine:3.22" })).toBe(true);
  expect(isSandboxKept({ kind: "tool", folder: "claude-2.1.330", tool: null })).toBe(true);
  expect(isSandboxKept({ kind: "tool", name: "claude-2.1.330" })).toBe(false);
  expect(isSandboxKept({ kind: "volume", name: "x" })).toBe(false);
  expect(isSandboxKept(null)).toBe(false);
  expect(sameKept({ kind: "base-image", name: "mirador-sandbox-base:1", current: true }, { kind: "base-image", name: "mirador-sandbox-base:1", current: false })).toBe(true);
  expect(sameKept({ kind: "tool", folder: "pi-1.6.0", tool: null }, { kind: "pulled-image", name: "pi-1.6.0" })).toBe(false);
});
