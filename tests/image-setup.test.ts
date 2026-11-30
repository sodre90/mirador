import { expect, test } from "bun:test";
import { vmEnvironment } from "../host/sandbox/agent-environment.ts";
import { isOwnersOtherSetupImage, setupBuildOf } from "../host/sandbox/image-setup.ts";
import {
  ENV_MOST,
  ENV_VALUE_MOST,
  envIn,
  envNameProblem,
  envText,
  envTextIn,
  imageSetupOf,
  NO_SANDBOX,
  roomSandbox,
  sameSandbox,
  sandboxFileText,
  sandboxSettingIn,
  SETUP_MOST,
  setupIn,
  workspaceSandbox,
} from "../shared/sandbox.ts";

const WORKSPACE = workspaceSandbox("w1");
const DEFAULT_BASE = { image: "mirador-sandbox-base:eb7ec4488e", content: "mirador-sandbox-base:eb7ec4488e" };

test("setup commands are kept as lines, without blanks at their ends or around them, and not at all where too long or holding a NUL", () => {
  expect(setupIn(["", "apt-get update  ", "if true; then\n  echo ok\nfi", "", "  "])).toEqual(["apt-get update", "if true; then", "  echo ok", "fi"]);
  expect(setupIn(["   ", ""])).toEqual([]);
  expect(setupIn("apt-get update")).toEqual([]);
  expect(setupIn(["echo a", 3])).toEqual([]);
  expect(setupIn(["echo \0"])).toEqual([]);
  expect(setupIn(["x".repeat(SETUP_MOST + 1)])).toEqual([]);
});

test("a setup gives variables of its own names alone, on one line each, never those the sandbox sets or that load code", () => {
  expect(envIn({ JAVA_HOME: "/usr/lib/jvm/java-17", PATH: "/opt/gradle/bin:$PATH", HOME: "/root", LD_PRELOAD: "/x.so", "1X": "y", MULTI: "a\nb", COUNT: 3 })).toEqual({
    JAVA_HOME: "/usr/lib/jvm/java-17",
    PATH: "/opt/gradle/bin:$PATH",
  });
  expect(envIn(["JAVA_HOME=/x"])).toEqual({});
  expect([envNameProblem("JAVA_HOME"), envNameProblem("https_proxy"), envNameProblem("GCONV_PATH"), envNameProblem("A-B"), envNameProblem("")]).toEqual([
    null,
    "set-by-sandbox",
    "set-by-sandbox",
    "not-a-name",
    "not-a-name",
  ]);
});

test("every variable the VM sets for its agents, but PATH, which the image's own setup leads, is one a setup can't give", () => {
  const setByTheVm = [...Object.keys(vmEnvironment({ image: "", path: null }, null)), "JDK_JAVA_OPTIONS", "DISABLE_AUTOUPDATER", "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "PI_OFFLINE"];
  expect(setByTheVm.filter((name) => name !== "PATH" && envNameProblem(name) !== "set-by-sandbox")).toEqual([]);
});

test("a sandbox's setup is part of it: a change of the commands or a variable is a change of the sandbox, and none is no setup", () => {
  const withJdk = sandboxSettingIn({ ...NO_SANDBOX, on: true, setup: ["apt-get install -y openjdk-17-jdk"], env: { JAVA_HOME: "/usr/lib/jvm/java-17" } });
  expect(sameSandbox(withJdk, { ...withJdk, setup: ["apt-get install -y openjdk-21-jdk"] })).toBe(false);
  expect(sameSandbox(withJdk, { ...withJdk, env: { JAVA_HOME: "/usr/lib/jvm/java-21" } })).toBe(false);
  expect(sameSandbox(withJdk, { ...withJdk, env: { JAVA_HOME: "/usr/lib/jvm/java-17" } })).toBe(true);
  expect(imageSetupOf(withJdk)).toEqual({ setup: ["apt-get install -y openjdk-17-jdk"], env: { JAVA_HOME: "/usr/lib/jvm/java-17" } });
  expect(imageSetupOf(NO_SANDBOX)).toBeNull();
});

test("the recipe sets the variables, quoted as written, then runs the commands as one script as root, with no question asked", () => {
  const { recipe } = setupBuildOf(WORKSPACE, DEFAULT_BASE, { setup: ["apt-get update", 'echo "it\'s \\done"'], env: { JAVA_HOME: '/usr/lib/jvm/"17"', PATH: "/opt/gradle/bin:$PATH" } });
  expect(recipe).toBe(
    [
      "FROM mirador-sandbox-base:eb7ec4488e",
      "USER 0:0",
      "ARG DEBIAN_FRONTEND=noninteractive",
      'ENV JAVA_HOME="/usr/lib/jvm/\\"17\\""',
      'ENV PATH="/opt/gradle/bin:$PATH"',
      'RUN ["/bin/sh","-eux","-c","apt-get update\\necho \\"it\'s \\\\done\\""]',
      "",
    ].join("\n"),
  );
  expect(setupBuildOf(WORKSPACE, DEFAULT_BASE, { setup: [], env: { JAVA_HOME: "/x" } }).recipe).not.toContain("RUN");
});

test("the image a setup makes is named by its owner, and by its base's content and recipe, so another of either is another image", () => {
  const jdk = { setup: ["apt-get install -y openjdk-17-jdk"], env: {} };
  const { tag } = setupBuildOf(WORKSPACE, DEFAULT_BASE, jdk);
  expect(tag).toMatch(/^mirador-sandbox-setup:workspace-w1-[0-9a-f]{12}$/);
  expect(setupBuildOf(WORKSPACE, DEFAULT_BASE, jdk).tag).toBe(tag);
  expect(setupBuildOf(WORKSPACE, { ...DEFAULT_BASE, content: "sha256:other" }, jdk).tag).not.toBe(tag);
  expect(setupBuildOf(WORKSPACE, DEFAULT_BASE, { ...jdk, env: { A: "1" } }).tag).not.toBe(tag);
  expect(setupBuildOf(roomSandbox("w1"), DEFAULT_BASE, jdk).tag).toStartWith("mirador-sandbox-setup:room-w1-");
});

test("an owner's other setup images are told apart as each runtime lists them, and another owner's never are", () => {
  const kept = "mirador-sandbox-setup:workspace-w1-aaaaaaaaaaaa";
  expect(isOwnersOtherSetupImage("docker.io/library/mirador-sandbox-setup:workspace-w1-bbbbbbbbbbbb", WORKSPACE, kept)).toBe(true);
  expect(isOwnersOtherSetupImage("localhost/mirador-sandbox-setup:workspace-w1-bbbbbbbbbbbb", WORKSPACE, kept)).toBe(true);
  expect(isOwnersOtherSetupImage(`docker.io/library/${kept}`, WORKSPACE, kept)).toBe(false);
  expect(isOwnersOtherSetupImage("mirador-sandbox-setup:workspace-w10-bbbbbbbbbbbb", WORKSPACE, kept)).toBe(false);
  expect(isOwnersOtherSetupImage("mirador-sandbox-setup:workspace-w1-x-bbbbbbbbbbbb", WORKSPACE, kept)).toBe(false);
  expect(isOwnersOtherSetupImage("mirador-sandbox-setup:room-w1-bbbbbbbbbbbb", WORKSPACE, null)).toBe(false);
  expect(isOwnersOtherSetupImage("mirador-sandbox-base:eb7ec4488e", WORKSPACE, null)).toBe(false);
});

test("mirador-sandbox.json holds the base image where the sandbox names its own, its setup and its variables", () => {
  const setting = { ...NO_SANDBOX, setup: ["apt-get install -y openjdk-17-jdk"], env: { JAVA_HOME: "/usr/lib/jvm/java-17" } };
  expect(JSON.parse(sandboxFileText(setting))).toEqual({ setup: ["apt-get install -y openjdk-17-jdk"], env: { JAVA_HOME: "/usr/lib/jvm/java-17" } });
  expect(JSON.parse(sandboxFileText({ ...setting, baseImage: "fedora:41" }))).toMatchObject({ baseImage: "fedora:41" });
  expect(sandboxFileText(setting)).toEndWith("}\n");
});

test("the variables are written one NAME=value a line, and read back with the lines that give none told by their number", () => {
  const read = envTextIn("JAVA_HOME=/usr/lib/jvm/java-17\n\n  GRADLE_OPTS=-Xmx2g -Dorg.gradle.daemon=false  \nHOME=/root\njust words\nA-B=1");
  expect(read.env).toEqual({ JAVA_HOME: "/usr/lib/jvm/java-17", GRADLE_OPTS: "-Xmx2g -Dorg.gradle.daemon=false" });
  expect(read.problems).toEqual([
    { line: 4, name: "HOME", problem: "set-by-sandbox" },
    { line: 5, name: "just words", problem: "not-a-name" },
    { line: 6, name: "A-B", problem: "not-a-name" },
  ]);
  expect(envTextIn(envText(read.env)).env).toEqual(read.env);
  expect(envTextIn("EMPTY=").env).toEqual({ EMPTY: "" });
});

test("the variables written are those the sandbox keeps, a value too long or one past the most told by its line rather than dropped", () => {
  const many = Array.from({ length: ENV_MOST + 1 }, (_, at) => `V${at}=${at}`);
  const read = envTextIn([`LONG=${"x".repeat(ENV_VALUE_MOST + 1)}`, ...many].join("\n"));
  expect(read.problems).toEqual([
    { line: 1, name: "LONG", problem: "value-too-long" },
    { line: ENV_MOST + 2, name: `V${ENV_MOST}`, problem: "past-the-most" },
  ]);
  expect(envIn(read.env)).toEqual(read.env);
});
