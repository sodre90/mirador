import { expect, test } from "bun:test";
import { ENV_MOST, hasOwnSandboxImage, SETUP_MOST, sandboxFileText } from "../shared/sandbox.ts";
import { imageInEffect, imageWaiting, sandboxFileIn, type SandboxImage, type SandboxImageFile } from "../shared/sandbox-file.ts";

const jdk: SandboxImage = { baseImage: null, setup: ["apt-get update", "apt-get install -y openjdk-17-jdk"], env: { JAVA_HOME: "/usr/lib/jvm/java-17" } };
const fedora: SandboxImage = { baseImage: "fedora:41", setup: ["dnf install -y java-17-openjdk"], env: {} };
const ownSetting = { on: true, workFreely: true, allowsSharedKernel: false, network: "closed" as const, baseImage: "debian:12", setup: ["apt-get install -y make"], env: {} };
const ownImage: SandboxImage = { baseImage: "debian:12", setup: ["apt-get install -y make"], env: {} };

const fileOf = (read: SandboxImageFile["read"], approved: SandboxImage | null = null, kept: SandboxImage | null = null): SandboxImageFile => ({
  workspaceId: "w",
  path: "/work/mirador-sandbox.json",
  read,
  approved,
  kept,
});

test("what Copy as mirador-sandbox.json gives is read back as the same image", () => {
  for (const image of [jdk, fedora, { baseImage: null, setup: [], env: {} }]) expect(sandboxFileIn(sandboxFileText(image))).toEqual({ image });
  expect(hasOwnSandboxImage({ baseImage: null, setup: [], env: {} })).toBe(false);
  expect(hasOwnSandboxImage({ baseImage: "fedora:41", setup: [], env: {} })).toBe(true);
  expect(hasOwnSandboxImage({ baseImage: null, setup: ["make"], env: {} })).toBe(true);
  expect(hasOwnSandboxImage({ baseImage: null, setup: [], env: { A: "1" } })).toBe(true);
});

test("a file may leave out the base image, the commands or the variables, and its commands lose the blanks the dialog drops", () => {
  expect(sandboxFileIn('{"setup": ["", "apt-get update  ", "", "make\\nmake install", ""]}')).toEqual({
    image: { baseImage: null, setup: ["apt-get update", "", "make", "make install"], env: {} },
  });
  expect(sandboxFileIn('{"baseImage": null, "env": {"A": "1"}}')).toEqual({ image: { baseImage: null, setup: [], env: { A: "1" } } });
  expect(sandboxFileIn("{}")).toEqual({ image: { baseImage: null, setup: [], env: {} } });
});

test.each([
  ["not JSON", "{setup: []}", { kind: "not-json" }],
  ["a list", "[]", { kind: "not-an-object" }],
  ["a field it can't have", '{"setUp": ["make"]}', { kind: "unknown-field", field: "setUp" }],
  ["a base image that isn't an image's name", '{"baseImage": "Not An Image"}', { kind: "base-image" }],
  ["commands that aren't a list of lines", '{"setup": "make"}', { kind: "setup" }],
  ["a command that isn't text", '{"setup": ["make", 1]}', { kind: "setup" }],
  ["a command with a NUL", '{"setup": ["make\\u0000"]}', { kind: "setup" }],
  ["commands longer than a sandbox keeps", JSON.stringify({ setup: ["x".repeat(SETUP_MOST + 1)] }), { kind: "setup-too-long", most: SETUP_MOST }],
  ["variables that aren't names and values", '{"env": ["A=1"]}', { kind: "env" }],
  ["a variable that isn't a name", '{"env": {"A": "1", "NOT A NAME": "2"}}', { kind: "variable", name: "NOT A NAME", problem: "not-a-name" }],
  ["a variable the sandbox sets", '{"env": {"HOME": "/root"}}', { kind: "variable", name: "HOME", problem: "set-by-sandbox" }],
  ["a variable that has a program load code", '{"env": {"LD_PRELOAD": "/x.so"}}', { kind: "variable", name: "LD_PRELOAD", problem: "set-by-sandbox" }],
  ["a value that isn't text", '{"env": {"A": 1}}', { kind: "variable", name: "A", problem: "value" }],
  ["a value on two lines", '{"env": {"A": "1\\n2"}}', { kind: "variable", name: "A", problem: "value" }],
  ["more variables than a sandbox keeps", JSON.stringify({ env: Object.fromEntries(Array.from({ length: ENV_MOST + 1 }, (_, at) => [`V${at}`, "x"])) }), { kind: "too-many-variables", most: ENV_MOST }],
])("a file with %s describes no image, saying why, rather than one without it", (_, text, problem) => {
  expect(sandboxFileIn(text)).toEqual({ problem } as never);
});

test("a sandbox runs on the image its workspace's file last had built, while the file is there, else on its own setting's", () => {
  expect(imageInEffect(ownSetting, undefined)).toEqual(ownImage);
  expect(imageInEffect(ownSetting, fileOf({ image: jdk }))).toEqual(ownImage);
  expect(imageInEffect(ownSetting, fileOf({ image: fedora }, jdk))).toEqual(jdk);
  expect(imageInEffect(ownSetting, fileOf({ problem: { kind: "not-json" } }, jdk))).toEqual(jdk);
});

test("a file's image waits for the owner where the sandbox runs on another and they didn't keep that over it", () => {
  expect(imageWaiting(ownSetting, undefined)).toBeNull();
  expect(imageWaiting(ownSetting, fileOf({ problem: { kind: "not-json" } }))).toBeNull();
  expect(imageWaiting(ownSetting, fileOf({ image: jdk }))).toEqual(jdk);
  expect(imageWaiting(ownSetting, fileOf({ image: ownImage }))).toBeNull();
  expect(imageWaiting(ownSetting, fileOf({ image: jdk }, jdk))).toBeNull();
  expect(imageWaiting(ownSetting, fileOf({ image: fedora }, jdk))).toEqual(fedora);
  expect(imageWaiting(ownSetting, fileOf({ image: fedora }, jdk, fedora))).toBeNull();
  expect(imageWaiting(ownSetting, fileOf({ image: fedora }, jdk, jdk))).toEqual(fedora);
});
