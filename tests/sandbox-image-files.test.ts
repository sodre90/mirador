import { afterEach, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SandboxImageFiles } from "../host/sandbox-image-files.ts";
import { readSandboxFile } from "../host/sandbox/sandbox-file-read.ts";
import { Store } from "../host/store.ts";
import type { ServerMessage } from "../shared/protocol.ts";
import { ALL_OF_CLAUDE_SETUP } from "../shared/room-agent-setup.ts";
import { DEFAULT_PERMISSION_PRESET } from "../shared/room-permissions.ts";
import { NO_SANDBOX, ownerKey, roomSandbox, SANDBOX_FILE, sandboxFileText, workspaceSandbox, type SandboxOwner, type SandboxSetting } from "../shared/sandbox.ts";
import { SANDBOX_FILE_MOST, type SandboxImage } from "../shared/sandbox-file.ts";
import { RUNS_SANDBOXES } from "./sandbox-computer.ts";

const SANDBOX_ON: SandboxSetting = { on: true, workFreely: true, allowsSharedKernel: false, network: "closed", alsoReaches: [], baseImage: null, setup: [], env: {}, keepsCaches: true };
const jdk: SandboxImage = { baseImage: null, setup: ["apt-get install -y openjdk-17-jdk"], env: { JAVA_HOME: "/usr/lib/jvm/java-17" } };
const gradle: SandboxImage = { baseImage: "eclipse-temurin:17", setup: ["apt-get install -y gradle"], env: {} };
const OWN: SandboxImage = { baseImage: null, setup: [], env: {} };

const folders: string[] = [];
afterEach(() => folders.splice(0).forEach((folder) => rmSync(folder, { recursive: true, force: true })));

function aFolder() {
  const folder = mkdtempSync(join(tmpdir(), "sandbox-file-"));
  folders.push(folder);
  return folder;
}

test("a workspace's file is read as what it describes, and nothing where it isn't there", () => {
  const folder = aFolder();
  expect(readSandboxFile(folder)).toBeNull();
  expect(readSandboxFile(join(folder, "gone"))).toBeNull();
  writeFileSync(join(folder, SANDBOX_FILE), sandboxFileText(jdk));
  expect(readSandboxFile(folder)).toEqual({ image: jdk });
});

test("a link or a folder in the file's place is no file, and is read without being followed", () => {
  const elsewhere = aFolder();
  writeFileSync(join(elsewhere, "real.json"), sandboxFileText(jdk));
  const linked = aFolder();
  symlinkSync(join(elsewhere, "real.json"), join(linked, SANDBOX_FILE));
  const withFolder = aFolder();
  mkdirSync(join(withFolder, SANDBOX_FILE));
  for (const folder of [linked, withFolder]) expect(readSandboxFile(folder)).toEqual({ problem: { kind: "not-a-file" } });
});

test.skipIf(!RUNS_SANDBOXES)("a pipe in the file's place is no file, and is read without being waited on", () => {
  const withPipe = aFolder();
  execFileSync("mkfifo", [join(withPipe, SANDBOX_FILE)]);
  expect(readSandboxFile(withPipe)).toEqual({ problem: { kind: "not-a-file" } });
});

test("a file bigger than a sandbox file may be, or not UTF-8, describes no image", () => {
  const big = aFolder();
  writeFileSync(join(big, SANDBOX_FILE), `{"setup": ["${"x".repeat(SANDBOX_FILE_MOST)}"]}`);
  expect(readSandboxFile(big)).toEqual({ problem: { kind: "too-big", most: SANDBOX_FILE_MOST } });
  const latin1 = aFolder();
  writeFileSync(join(latin1, SANDBOX_FILE), Buffer.from([0x7b, 0x22, 0xe9, 0x22, 0x3a, 0x31, 0x7d]));
  expect(readSandboxFile(latin1)).toEqual({ problem: { kind: "not-json" } });
});

/** A workspace with its sandbox on, a room of it with its sandbox on and its own image, and one with it off. */
function workspaceWithRooms() {
  const folder = aFolder();
  const store = new Store(":memory:");
  store.insertWorkspace({ id: "w1", name: "project", path: folder, defaultLaunch: { harness: "claude", profileId: null }, createdAt: 1 });
  store.setWorkspaceSandbox("w1", SANDBOX_ON);
  const room = (id: string, sandbox: SandboxSetting) =>
    store.insertRoom({ id, name: id, workspaceId: "w1", agents: [], people: [], permissions: DEFAULT_PERMISSION_PRESET, peoplesTasksWait: true, claudeSetup: ALL_OF_CLAUDE_SETUP, agentsReadGuests: true, membersBringAgents: true, broughtAgentsFollowPermissions: false, sandbox, plugins: [], createdAt: 1 });
  room("r1", { ...SANDBOX_ON, setup: ["apt-get install -y make"] });
  room("r2", NO_SANDBOX);
  const told: Extract<ServerMessage, { type: "sandbox.image-file" }>[] = [];
  const startedAfresh: string[] = [];
  const files = () =>
    new SandboxImageFiles(store, { broadcast: (message) => void told.push(message as (typeof told)[number]) }, readSandboxFile, (owner: SandboxOwner) => void startedAfresh.push(ownerKey(owner)));
  const write = (image: SandboxImage) => writeFileSync(join(folder, SANDBOX_FILE), sandboxFileText(image));
  return { folder, store, told, startedAfresh, files, write, remove: () => rmSync(join(folder, SANDBOX_FILE)) };
}

const imageOf = (files: SandboxImageFiles, owner: SandboxOwner) => files.imageOf(owner);
const WORKSPACE = workspaceSandbox("w1");
const ROOM = roomSandbox("r1");

test("a file found for the first time runs nothing until the owner has its image built, which the workspace's and its rooms' sandboxes on then start afresh on", () => {
  const { told, startedAfresh, files: newFiles, write } = workspaceWithRooms();
  write(jdk);
  const files = newFiles();

  expect(imageOf(files, WORKSPACE)).toEqual(OWN);
  expect(imageOf(files, ROOM)).toEqual({ ...OWN, setup: ["apt-get install -y make"] });
  expect(told.map(({ file }) => file?.read)).toEqual([{ image: jdk }]);
  expect(startedAfresh).toEqual([]);

  files.answer("w1", jdk, "build");

  expect(imageOf(files, WORKSPACE)).toEqual(jdk);
  expect(imageOf(files, ROOM)).toEqual(jdk);
  expect(startedAfresh).toEqual([ownerKey(WORKSPACE), ownerKey(ROOM)]);
  expect(told.at(-1)?.file).toMatchObject({ approved: jdk, kept: null });
});

test("what the owner had built is kept, and runs once the host starts again, without starting anything afresh", () => {
  const { startedAfresh, files: newFiles, write } = workspaceWithRooms();
  write(jdk);
  newFiles().answer("w1", jdk, "build");
  startedAfresh.length = 0;

  const restarted = newFiles();
  restarted.lookAtEvery();

  expect(imageOf(restarted, WORKSPACE)).toEqual(jdk);
  expect(startedAfresh).toEqual([]);
});

test("a new image in the file waits while the one built runs, until built, or kept over it until the file describes yet another", () => {
  const { told, startedAfresh, files: newFiles, write } = workspaceWithRooms();
  write(jdk);
  const files = newFiles();
  files.answer("w1", jdk, "build");
  startedAfresh.length = 0;

  write(gradle);
  files.lookAt("w1");
  expect(told.at(-1)?.file).toMatchObject({ read: { image: gradle }, approved: jdk, kept: null });
  expect(imageOf(files, WORKSPACE)).toEqual(jdk);

  files.answer("w1", gradle, "keep");
  expect(told.at(-1)?.file).toMatchObject({ approved: jdk, kept: gradle });
  expect(imageOf(files, WORKSPACE)).toEqual(jdk);
  expect(startedAfresh).toEqual([]);

  files.answer("w1", gradle, "build");
  expect(imageOf(files, WORKSPACE)).toEqual(gradle);
  expect(told.at(-1)?.file).toMatchObject({ approved: gradle, kept: null });
  expect(startedAfresh).toEqual([ownerKey(WORKSPACE), ownerKey(ROOM)]);
});

test("an answer to an image the file no longer describes changes nothing", () => {
  const { store, startedAfresh, files: newFiles, write } = workspaceWithRooms();
  write(jdk);
  const files = newFiles();
  files.lookAt("w1");
  write(gradle);

  files.answer("w1", jdk, "build");

  expect(store.sandboxFileAnswersOf("w1")).toEqual({ approved: null, kept: null });
  expect(imageOf(files, WORKSPACE)).toEqual(OWN);
  expect(startedAfresh).toEqual([]);
});

test("the file gone, the sandboxes run on their own settings again, starting afresh, and on what was built once it is back", () => {
  const { told, startedAfresh, files: newFiles, write, remove } = workspaceWithRooms();
  write(jdk);
  const files = newFiles();
  files.answer("w1", jdk, "build");
  startedAfresh.length = 0;

  remove();
  files.lookAt("w1");
  expect(told.at(-1)).toEqual({ type: "sandbox.image-file", workspaceId: "w1", file: null });
  expect(imageOf(files, WORKSPACE)).toEqual(OWN);
  expect(startedAfresh).toEqual([ownerKey(WORKSPACE), ownerKey(ROOM)]);

  write(jdk);
  files.lookAtFileOf(ROOM);
  expect(imageOf(files, ROOM)).toEqual(jdk);
  expect(startedAfresh).toHaveLength(4);
});

test("a file that can't be used leaves the sandboxes on what they run on, and only a sandbox whose image changes starts afresh", () => {
  const { startedAfresh, files: newFiles, write, folder } = workspaceWithRooms();
  write(OWN);
  const files = newFiles();
  files.answer("w1", OWN, "build");
  expect(startedAfresh).toEqual([ownerKey(ROOM)]);

  writeFileSync(join(folder, SANDBOX_FILE), "{not json");
  files.lookAt("w1");
  expect(files.all()).toEqual([expect.objectContaining({ read: { problem: { kind: "not-json" } }, approved: OWN })]);
  expect(imageOf(files, ROOM)).toEqual(OWN);
  expect(startedAfresh).toEqual([ownerKey(ROOM)]);
});

test("a workspace gone takes its file with it", () => {
  const { told, files: newFiles, write } = workspaceWithRooms();
  write(jdk);
  const files = newFiles();
  files.lookAt("w1");
  files.workspaceGone("w1");
  expect(files.all()).toEqual([]);
  expect(told.at(-1)).toEqual({ type: "sandbox.image-file", workspaceId: "w1", file: null });
});
