import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { harnessSpec, installedHarnesses, launchEnvironment, loginCommand, sessionMeta, sessionSystemPrompt } from "../host/acp/harnesses.ts";
import { findVibeAcp } from "../host/acp/vibe-program.ts";
import { modelInSandbox } from "../host/sandbox/sandbox-control.ts";
import { isUpdatableHarness } from "../shared/agent-updates.ts";
import { worksInRoomsWorkspaces } from "../shared/brought-agents.ts";
import { HostProblemError } from "../shared/host-problems.ts";
import { harnessForks, harnessRewinds, type Profile } from "../shared/model.ts";
import { NO_ENVIRONMENT_CHOICES, heldToAskingInRooms } from "../shared/room-agent-setup.ts";
import { runsInSandbox } from "../shared/sandbox.ts";
import { canHoldSideChatsToReading, sideChatModeOf } from "../shared/side-chats.ts";
import { harnessSteers } from "../web/busy-sending.ts";
import { fakeProgram } from "./fake-program.ts";

const skipOnWindows = process.platform === "win32" ? test.skip : test;
const skipWhereVibeIsInstalled = findVibeAcp("") !== null ? test.skip : test;
const vibeProfile = { id: "p-vibe-1234", name: "Work", harness: "vibe", environment: "", prelaunch: "" } as Profile;
const posixShell = { kind: "posix", program: "/bin/sh" } as const;

function withPath<T>(path: string, run: () => T): T {
  const saved = process.env.PATH;
  const savedVibe = process.env.VIBE_ACP_PATH;
  process.env.PATH = path;
  delete process.env.VIBE_ACP_PATH;
  try {
    return run();
  } finally {
    process.env.PATH = saved;
    if (savedVibe === undefined) delete process.env.VIBE_ACP_PATH;
    else process.env.VIBE_ACP_PATH = savedVibe;
  }
}

const folderWithVibe = () => {
  const folder = mkdtempSync(join(tmpdir(), "mirador-vibe-"));
  return { folder, program: fakeProgram(folder, "vibe-acp", "") };
};

test("Vibe runs as vibe-acp", () => {
  const { folder, program } = folderWithVibe();
  const spec = withPath(folder, () => harnessSpec(vibeProfile, ""));
  expect(spec.command).toEqual([program]);
  expect(spec.label).toBe("Mistral Vibe (Work)");
  expect(spec.startsOneAtATime).toBe(false);
});

test("a profile's VIBE_ACP_PATH is the program Vibe runs and signs in with", () => {
  const profile = { ...vibeProfile, environment: "VIBE_ACP_PATH=/opt/other/vibe-acp\nVIBE_HOME=/tmp/vibe-work" };
  const environment = launchEnvironment("vibe", profile, "");
  expect(harnessSpec(profile, "").command).toEqual(["/opt/other/vibe-acp"]);
  expect(environment.VIBE_HOME).toBe("/tmp/vibe-work");
  expect(environment.CLAUDE_CODE_EXECUTABLE).toBeUndefined();
  expect(loginCommand("vibe", environment, posixShell).slice(-2)).toEqual(["/opt/other/vibe-acp", "--setup"]);
});

skipOnWindows("vibe-acp is looked up on the profile's PATH, not only the host's", () => {
  const { folder, program } = folderWithVibe();
  const empty = mkdtempSync(join(tmpdir(), "mirador-vibe-none-"));
  const profile = { ...vibeProfile, environment: `PATH=${folder}${delimiter}${empty}` };
  expect(withPath(empty, () => harnessSpec(profile, "")).command[0]).toBe(program);
});

skipWhereVibeIsInstalled("without vibe-acp the agent does not start and says Mistral Vibe is not installed", () => {
  const empty = mkdtempSync(join(tmpdir(), "mirador-vibe-none-"));
  const error = withPath(empty, () => {
    try {
      harnessSpec(vibeProfile, "");
    } catch (caught) {
      return caught;
    }
  });
  expect(error).toBeInstanceOf(HostProblemError);
  expect((error as HostProblemError).problem).toEqual({ code: "vibe-not-installed" });
});

test("Vibe counts as installed when vibe-acp is on PATH", () => {
  const { folder } = folderWithVibe();
  expect(withPath(folder, () => installedHarnesses("")).includes("vibe")).toBe(true);
});

test("signing in to Vibe runs vibe-acp --setup", () => {
  const { folder, program } = folderWithVibe();
  expect(withPath(folder, () => loginCommand("vibe", launchEnvironment("vibe", vibeProfile, ""), posixShell)).slice(-2)).toEqual([program, "--setup"]);
});

test("Vibe takes no ACP system prompt or harness-specific session metadata", () => {
  expect(sessionMeta("vibe", "often", { canvasAssetsOrigin: "http://127.0.0.1:4601" })).toBeUndefined();
  expect(sessionSystemPrompt("vibe", "often")).toBeUndefined();
});

test("Vibe keeps to the capabilities Mirador has verified", () => {
  expect(harnessForks.vibe).toBe(true);
  expect(harnessRewinds.vibe).toBe(false);
  expect(harnessSteers.vibe).toBe(false);
  expect(runsInSandbox("vibe")).toBe(false);
  expect(worksInRoomsWorkspaces("vibe")).toBe(false);
  expect(isUpdatableHarness("vibe")).toBe(false);
  expect(heldToAskingInRooms("vibe")).toBe(false);
  expect(sideChatModeOf("vibe")).toBeNull();
  expect(canHoldSideChatsToReading("vibe")).toBe(false);
  expect(modelInSandbox(vibeProfile, NO_ENVIRONMENT_CHOICES, {})).toEqual({ blocker: { kind: "agent-kind-coming", agent: "Work", harness: "vibe" } });
});
