import { expect, test } from "bun:test";
import { mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { HarnessProcess } from "../host/acp/harness.ts";
import { harnessSpec, installedHarnesses, launchEnvironment, loginCommand, sessionMeta, sessionSystemPrompt } from "../host/acp/harnesses.ts";
import { findAntigravity } from "../host/acp/antigravity-program.ts";
import { antigravityJobWaitGuidance } from "../host/job-waits.ts";
import { existingDirectory } from "../host/conversations.ts";
import { canvasInstructions, canvasUseGuidance, titleGuidance } from "../host/canvas/guidance.ts";
import { canvasToolName } from "../host/canvas/tool-names.ts";
import { HostProblemError } from "../shared/host-problems.ts";
import { harnessRewinds, type Profile } from "../shared/model.ts";
import { antigravityMcpToolName, readableToolTitle } from "../shared/tool-title.ts";
import type { SessionUpdate } from "@agentclientprotocol/sdk/unstable";
import { buildTimeline } from "../shared/timeline.ts";
import { harnessSteers } from "../web/busy-sending.ts";
import { fakeProgram } from "./fake-program.ts";

const skipOnWindows = process.platform === "win32" ? test.skip : test;
/** Mirador also looks in the installer's folders, so a machine with its own agy there cannot show an absent one. */
const skipWhereAntigravityIsInstalled = findAntigravity("") !== null ? test.skip : test;

const antigravityProfile = { id: "p-antigravity-1234", name: "Work", harness: "antigravity", environment: "", prelaunch: "" } as Profile;
const origin = "http://127.0.0.1:4601";
const posixShell = { kind: "posix", program: "/bin/sh" } as const;

function withPath<T>(path: string, run: () => T): T {
  const saved = process.env.PATH;
  const savedAgy = process.env.AGY_PATH;
  process.env.PATH = path;
  delete process.env.AGY_PATH;
  try {
    return run();
  } finally {
    process.env.PATH = saved;
    if (savedAgy === undefined) delete process.env.AGY_PATH;
    else process.env.AGY_PATH = savedAgy;
  }
}

const folderWithAgy = () => {
  const folder = mkdtempSync(join(tmpdir(), "mirador-agy-"));
  return { folder, program: fakeProgram(folder, "agy", "") };
};

test("Antigravity runs as agy acp", () => {
  const { folder, program } = folderWithAgy();
  const spec = withPath(folder, () => harnessSpec(antigravityProfile, ""));
  expect(spec.command).toEqual([program, "acp"]);
  expect(spec.label).toBe("Antigravity (Work)");
  expect(spec.startsOneAtATime).toBe(false);
});

test("a profile's AGY_PATH is the agy Antigravity runs and signs in with, as it is", () => {
  const profile = { ...antigravityProfile, environment: "AGY_PATH=/opt/other/agy" };
  expect(harnessSpec(profile, "").command).toEqual(["/opt/other/agy", "acp"]);
  expect(loginCommand("antigravity", launchEnvironment("antigravity", profile, ""), posixShell).at(-1)).toBe("/opt/other/agy");
});

skipOnWindows("agy is looked up on the profile's PATH, not only the host's", () => {
  const { folder, program } = folderWithAgy();
  const empty = mkdtempSync(join(tmpdir(), "mirador-agy-none-"));
  const profile = { ...antigravityProfile, environment: `PATH=${folder}${delimiter}${empty}` };
  expect(withPath(empty, () => harnessSpec(profile, "")).command[0]).toBe(program);
});

skipWhereAntigravityIsInstalled("without an agy program the agent does not start and says Antigravity is not installed", () => {
  const empty = mkdtempSync(join(tmpdir(), "mirador-agy-none-"));
  const error = withPath(empty, () => {
    try {
      harnessSpec(antigravityProfile, "");
    } catch (caught) {
      return caught;
    }
  });
  expect(error).toBeInstanceOf(HostProblemError);
  expect((error as HostProblemError).problem).toEqual({ code: "antigravity-not-installed" });
});

test("Antigravity counts as installed when an agy is on PATH", () => {
  const { folder } = folderWithAgy();
  expect(withPath(folder, () => installedHarnesses("")).includes("antigravity")).toBe(true);
});

test("signing in to Antigravity runs agy itself, which asks for the sign-in", () => {
  const { folder, program } = folderWithAgy();
  expect(withPath(folder, () => loginCommand("antigravity", launchEnvironment("antigravity", antigravityProfile, ""), posixShell)).at(-1)).toBe(program);
});

const appendixOf = (canvasUse: "often" | "as-needed", options: Parameters<typeof sessionMeta>[2] = { canvasAssetsOrigin: origin }) =>
  (sessionMeta("antigravity", canvasUse, options) as { antigravity: { systemPrompt: { append: string } } }).antigravity.systemPrompt.append;

test("Antigravity hears the canvas instructions, the canvas use guidance when used often, and the rule for jobs left running in its system prompt's appendix", () => {
  const canvas = `# Canvas server instructions\n${canvasInstructions(origin)}`;
  expect(appendixOf("often")).toBe(`${canvas}\n\n${canvasUseGuidance()}\n\n${titleGuidance()}\n\n${antigravityJobWaitGuidance()}`);
  expect(appendixOf("as-needed")).toBe(`${canvas}\n\n${titleGuidance()}\n\n${antigravityJobWaitGuidance()}`);
  expect(sessionSystemPrompt("antigravity", "often")).toBeUndefined();
});

test("Antigravity is told to leave long jobs to Mirador's when_done, since a command of its own keeps the user out until it ends and Stop ends it", () => {
  const rule = antigravityJobWaitGuidance("linux");
  expect(rule).toContain("start it with `nohup <command> > <log> 2>&1 &`, which returns at once");
  expect(rule).toContain("nor with your command tool's own background or async option");
  expect(rule).toContain("the user can't send you anything");
  expect(rule).toContain("the command ends with your turn");
  expect(rule).toContain("call the canvas's when_done tool with that pid and end your turn");
  expect(rule).not.toContain("mirador when-done");
  expect(rule).not.toContain("run_in_background");
});

test("an Antigravity in a room hears no rule for jobs left running, as Claude Code there does not", () => {
  expect(appendixOf("often", { canvasAssetsOrigin: origin, inRoom: true })).not.toContain("# Jobs left running");
});

test("Antigravity neither rewinds nor takes messages into a running turn", () => {
  expect(harnessRewinds.antigravity).toBe(false);
  expect(harnessSteers.antigravity).toBe(false);
});

test("Antigravity's name for a canvas tool, mcp_canvas_<tool>, reads as the canvas tool", () => {
  expect(canvasToolName("mcp_canvas_show")).toBe("show");
  expect(canvasToolName("mcp_canvas_update_checklist")).toBe("update_checklist");
  expect(canvasToolName("mcp_other_show")).toBeNull();
});

test("Antigravity's MCP calls, titled Run mcp_<server>_<tool>, go by Claude Code's name for them", () => {
  expect(antigravityMcpToolName({ name: "mcp_canvas_update_checklist", title: "Run mcp_canvas_update_checklist" })).toBe("mcp__canvas__update_checklist");
  expect(antigravityMcpToolName({ name: "mcp_github_list_issues", title: "Run mcp_github_list_issues" })).toBe("mcp__github__list_issues");
  expect(antigravityMcpToolName({ name: "run_command", title: "echo hi" })).toBeNull();
  expect(antigravityMcpToolName({ name: "mcp_canvas_show", title: "Something else" })).toBeNull();
  const lazyCall = { name: "call_mcp_tool", title: "MCP Tool show", rawInput: { ServerName: "canvas", ToolName: "show", Arguments: {} } };
  expect(antigravityMcpToolName(lazyCall)).toBe("mcp__canvas__show");
  expect(antigravityMcpToolName({ ...lazyCall, rawInput: {} })).toBeNull();
});

test("an Antigravity canvas call reads as canvas · show in the timeline", () => {
  const call = { toolCallId: "call_1", name: "mcp_canvas_show", title: "Run mcp_canvas_show", kind: "other" };
  const updates = [
    { sessionUpdate: "tool_call", ...call, status: "in_progress" },
    { sessionUpdate: "tool_call_update", ...call, status: "completed" },
  ] as SessionUpdate[];
  const [block] = buildTimeline(updates.map((update, seq) => ({ seq, at: seq, event: { type: "acp", update } })));
  expect(block?.kind).toBe("tool");
  expect(readableToolTitle((block as { title: string }).title, {})).toBe("canvas · show");
});

test("existingDirectory resolves symlinks to a real directory and returns undefined for missing paths or files", () => {
  const folder = mkdtempSync(join(tmpdir(), "mirador-existing-dir-"));
  const file = join(folder, "file.txt");
  writeFileSync(file, "hello");
  expect(existingDirectory(folder)).toBe(realpathSync(folder));
  expect(existingDirectory(file)).toBeUndefined();
  expect(existingDirectory(join(folder, "does-not-exist"))).toBeUndefined();
  if (process.platform !== "win32") {
    const link = join(folder, "link");
    symlinkSync(folder, link);
    expect(existingDirectory(link)).toBe(realpathSync(folder));
  }
});

test("HarnessProcess spawns the agent in its configured working directory, both directly and through launching", async () => {
  const logDir = mkdtempSync(join(tmpdir(), "mirador-harness-cwd-logs-"));
  const targetDir = realpathSync(mkdtempSync(join(tmpdir(), "mirador-harness-cwd-target-")));
  const script = join(logDir, "report-cwd.ts");
  writeFileSync(
    script,
    `const lines = process.stdin;
let buffer = "";
lines.on("data", (chunk) => {
  buffer += chunk.toString();
  for (const line of buffer.split("\\n")) {
    if (!line.trim()) continue;
    const msg = JSON.parse(line);
    if (msg.method === "initialize") {
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: msg.params.protocolVersion, agentInfo: { name: process.cwd(), version: "1" }, agentCapabilities: {} } }) + "\\n");
    }
  }
  buffer = "";
});
`,
  );
  const listener = {
    onSessionUpdate: () => {},
    onPermissionRequest: async () => ({ outcome: { outcome: "cancelled" } }) as never,
    onElicitationRequest: async () => ({ action: "cancel" as const }),
    onExit: () => {},
  };

  const direct = new HarnessProcess(
    { id: "antigravity", label: "Direct cwd", logName: "direct-cwd", command: [process.execPath, script], environment: { ...process.env } as Record<string, string>, cwd: targetDir, prelaunch: "", startsOneAtATime: false },
    listener,
    logDir,
  );
  const directInit = await direct.start();
  expect(directInit.agentInfo?.name).toBe(targetDir);
  await direct.stop({ kind: "stopped" });

  const viaLaunching = new HarnessProcess(
    {
      id: "antigravity",
      label: "Launching cwd",
      logName: "launching-cwd",
      command: [process.execPath, script],
      environment: { ...process.env } as Record<string, string>,
      prelaunch: "",
      startsOneAtATime: false,
      launching: async (environment) => ({ command: [process.execPath, script], environment, cwd: targetDir }),
    },
    listener,
    logDir,
  );
  const launchedInit = await viaLaunching.start();
  expect(launchedInit.agentInfo?.name).toBe(targetDir);
  await viaLaunching.stop({ kind: "stopped" });
}, 15_000);
