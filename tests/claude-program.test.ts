import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { HarnessProcess } from "../host/acp/harness.ts";
import {
  claudeCommand,
  claudeProgramLookUps,
  claudeProgramMissing,
  claudeProgramReport,
  findClaudeProgram,
  isTooOldClaudeCode,
  refuseTooOldClaudeCode,
  resolveClaudeProgram,
  scriptInWindowsShim,
  versionOf,
} from "../host/acp/claude-program.ts";
import { harnessSpec, launchEnvironment } from "../host/acp/harnesses.ts";
import { claudeConfigDir } from "../host/terminal-sessions.ts";
import { englishProblem, HostProblemError } from "../shared/host-problems.ts";
import { OLDEST_CLAUDE_CODE, type ClaudeProgram, type Profile } from "../shared/model.ts";
import { fakeProgram } from "./fake-program.ts";

const programIn = (directory: string, name: string, script = `console.log("9.9.9 (Claude Code)");`) => fakeProgram(directory, name, script);
/** On Windows, fakeProgram writes name.cmd wrapping name.js, which resolveClaudeProgram unwraps to name.js for the SDK. */
const resolvedFake = (program: string) => (process.platform === "win32" ? program.replace(/\.cmd$/i, ".js") : program);
const hangs = (seconds: number) => `setTimeout(() => {}, ${seconds * 1000});`;

const scratch = () => mkdtempSync(join(tmpdir(), "claude-program-"));

/** The state letter follows the last ") ": the program's name before it, in parentheses, may itself hold spaces and parentheses. */
const stateLetter = (pid: number) => {
  const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
  return stat[stat.lastIndexOf(") ") + 2];
};

/**
 * A zombie (Z) has ended and waits for whatever adopted it to reap it. While that reaps it, the kernel shows it dead (X)
 * for a moment before its pid goes, so a program seen ended can read as X a moment later.
 */
const hasEnded = (pid: number) => ["Z", "X"].includes(stateLetter(pid)!);

const isRunning = (pid: number) => {
  try {
    if (process.platform === "linux") return !hasEnded(pid);
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** taskkill ends the program under a claude.cmd a moment after cmd.exe; a program sent SIGKILL is gone at once. */
const KILL_GRACE_MS = process.platform === "win32" ? 3_000 : 0;
/** SIGKILL reaches a whole process group asynchronously, and on a loaded CI runner takes seconds to. */
const GROUP_KILL_GRACE_MS = 10_000;

async function runsOnAfter(pid: number, graceMs: number) {
  const deadline = Date.now() + graceMs;
  while (isRunning(pid) && Date.now() < deadline) await Bun.sleep(20);
  return isRunning(pid);
}

/** Longer and longer, as a loaded machine can take longer than a short timeout to start the program. */
const VERSION_TIMEOUTS_MS = [2_000, 4_000, 8_000, 16_000];

async function pidOfTimedOut(program: string, pidFile: string) {
  for (const timeout of VERSION_TIMEOUTS_MS) {
    expect(await versionOf(program, timeout)).toBeNull();
    const pid = existsSync(pidFile) ? Number(readFileSync(pidFile, "utf8")) : 0;
    if (pid) return pid;
  }
  throw new Error(`${program} never got to write ${pidFile}`);
}

test("without a program set, claude is found on PATH; a program set in Settings is used only if it can run", () => {
  const onPath = scratch();
  const claude = programIn(onPath, "claude");
  expect(findClaudeProgram("", onPath)).toBe(resolvedFake(claude));

  const elsewhere = programIn(scratch(), "claude-nightly");
  expect(findClaudeProgram(elsewhere, onPath)).toBe(resolvedFake(elsewhere));
  expect(findClaudeProgram(join(scratch(), "missing"), onPath)).toBeNull();
});

test("Settings shows the program found and the version it reports", async () => {
  const program = programIn(scratch(), "claude");
  const expected = resolvedFake(program);
  const reports: ClaudeProgram[] = [];
  await claudeProgramLookUps((reported) => reports.push(reported))(program);
  expect(reports).toEqual([
    claudeProgramReport(program, expected, null),
    claudeProgramReport(program, expected, "9.9.9 (Claude Code)"),
  ]);

  const missing = join(scratch(), "missing");
  const missingReports: ClaudeProgram[] = [];
  await claudeProgramLookUps((reported) => missingReports.push(reported))(missing);
  expect(missingReports).toEqual([claudeProgramReport(missing, null, null)]);
});

test("Settings shows the program found while its version is still unknown", async () => {
  const program = programIn(scratch(), "claude", hangs(30));
  const reports: ClaudeProgram[] = [];
  const lookUp = claudeProgramLookUps((reported) => reports.push(reported), 1000)(program);
  expect(reports).toEqual([claudeProgramReport(program, resolvedFake(program), null)]);
  await lookUp;
});

test("a lookup overtaken by a newer one does not report over it", async () => {
  const directory = scratch();
  const hanging = programIn(directory, "hanging", hangs(30));
  const working = programIn(directory, "working");
  const reports: ClaudeProgram[] = [];
  const lookUp = claudeProgramLookUps((reported) => reports.push(reported), 8000);
  const staleLookUp = lookUp(hanging);
  await lookUp(working);
  await staleLookUp;
  expect(reports.at(-1)).toEqual(claudeProgramReport(working, resolvedFake(working), "9.9.9 (Claude Code)"));
}, 30_000);

test("a claude that hangs on --version is given up on and killed, on Windows with what its claude.cmd runs, and left as found with no version", async () => {
  const directory = scratch();
  const pidFile = join(directory, "pid");
  const hanging = programIn(directory, "hanging", `require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); ${hangs(30)}`);
  expect(await runsOnAfter(await pidOfTimedOut(hanging, pidFile), KILL_GRACE_MS)).toBe(false);
}, 45_000);

test("a version check is given up on within its timeout when a wrapper's child holds stdout open", async () => {
  const wrapper = programIn(scratch(), "wrapper", `require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(hangs(30))}], { stdio: ["ignore", "inherit", "ignore"] }); ${hangs(30)}`);
  const started = Date.now();
  expect(await versionOf(wrapper, 2000)).toBeNull();
  expect(Date.now() - started).toBeLessThan(10_000);
}, 20_000);

test("a version check that times out on a wrapper ends the program the wrapper started", async () => {
  const directory = scratch();
  const pidFile = join(directory, "grandchild-pid");
  const grandchild = `require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); ${hangs(30)}`;
  const wrapper = programIn(directory, "wrapper", `require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(grandchild)}], { stdio: "ignore" }); ${hangs(30)}`);
  expect(await runsOnAfter(await pidOfTimedOut(wrapper, pidFile), GROUP_KILL_GRACE_MS)).toBe(false);
}, 45_000);

test("a version check is given up on within its timeout when the program ignores SIGTERM", async () => {
  const ignoresTerm = programIn(scratch(), "ignores-term", `process.on("SIGTERM", () => {}); ${hangs(30)}`);
  const started = Date.now();
  expect(await versionOf(ignoresTerm, 2000)).toBeNull();
  expect(Date.now() - started).toBeLessThan(10_000);
}, 20_000);

test("Claude Code's agent is told which program to run, a profile may name its own, and a missing one says how to install it", () => {
  const program = programIn(scratch(), "claude");
  expect(launchEnvironment("claude", null, program).CLAUDE_CODE_EXECUTABLE).toBe(resolvedFake(program));
  expect(launchEnvironment("opencode", null, program).CLAUDE_CODE_EXECUTABLE).toBeUndefined();

  const profile = { name: "Work", environment: "CLAUDE_CODE_EXECUTABLE=/opt/work/claude" } as Profile;
  expect(launchEnvironment("claude", profile, program).CLAUDE_CODE_EXECUTABLE).toBe("/opt/work/claude");

  const missing = join(scratch(), "missing");
  expect(() => launchEnvironment("claude", null, missing)).toThrow(`The Claude Code program set in Settings › Host, ${missing}, does not exist or cannot run.`);
});

test("a Claude Code older than Mirador needs is told by the version it says, and one that says none is not", () => {
  expect(isTooOldClaudeCode("2.1.300 (Claude Code)")).toBe(true);
  expect(isTooOldClaudeCode("2.1.326 (Claude Code)")).toBe(true);
  expect(isTooOldClaudeCode("2.1.328-beta.1 (Claude Code)")).toBe(true);
  expect(isTooOldClaudeCode(`${OLDEST_CLAUDE_CODE} (Claude Code)`)).toBe(false);
  expect(isTooOldClaudeCode("2.2.0 (Claude Code)")).toBe(false);
  expect(isTooOldClaudeCode("command not found")).toBe(false);
  expect(isTooOldClaudeCode(null)).toBe(false);
  expect(claudeProgramReport("", "/usr/local/bin/claude", "2.1.300 (Claude Code)").tooOld).toBe(true);
  expect(claudeProgramReport("", "/usr/local/bin/claude", "2.1.341 (Claude Code)").tooOld).toBeUndefined();
});

test("Mirador needs the Claude Code claude-agent-acp says it needs to hand over MCP servers and settings at startup, no older than its Agent SDK's", () => {
  const acp = dirname(Bun.resolveSync("@agentclientprotocol/claude-agent-acp/package.json", import.meta.dir));
  const sdk = readFileSync(Bun.resolveSync("@anthropic-ai/claude-agent-sdk", acp), "utf8");
  const sdkNeeds = /--await-initialize\), which needs Claude Code (\d+\.\d+\.\d+) or newer/.exec(sdk)?.[1];
  const adapterNeeds = /must be Claude Code (\d+\.\d+\.\d+) or newer/.exec(readFileSync(join(acp, "README.md"), "utf8"))?.[1];
  expect(adapterNeeds).toBe(OLDEST_CLAUDE_CODE);
  expect(Bun.semver.order(sdkNeeds!, OLDEST_CLAUDE_CODE)).toBeLessThanOrEqual(0);
});

test("a Claude Code too old for Mirador is refused before its agent starts, naming the program, its version and the one needed", async () => {
  const directory = scratch();
  const old = resolvedFake(programIn(directory, "old-claude", `console.log("2.1.300 (Claude Code)");`));
  const refused = await refuseTooOldClaudeCode({ CLAUDE_CODE_EXECUTABLE: old }).catch((error: unknown) => error);
  expect(refused).toBeInstanceOf(HostProblemError);
  expect((refused as HostProblemError).problem).toEqual({ code: "claude-program-too-old", program: old, version: "2.1.300", oldest: OLDEST_CLAUDE_CODE });
  expect((refused as HostProblemError).message).toBe(
    `Claude Code 2.1.300 (${old}) is too old: Mirador needs ${OLDEST_CLAUDE_CODE} or newer. Update it with \`claude update\`, or set a newer claude in Settings › Host.`,
  );

  await refuseTooOldClaudeCode({ CLAUDE_CODE_EXECUTABLE: resolvedFake(programIn(directory, "claude")) });
  await refuseTooOldClaudeCode({ CLAUDE_CODE_EXECUTABLE: resolvedFake(programIn(directory, "broken-claude", "process.exit(1);")) });
  await refuseTooOldClaudeCode({});

  const profile = { id: "old", name: "Old", harness: "claude", environment: "", prelaunch: "" } as Profile;
  const agent = new HarnessProcess(
    harnessSpec(profile, old),
    { onSessionUpdate: () => {}, onPermissionRequest: async () => ({ outcome: { outcome: "cancelled" } }) as never, onElicitationRequest: async () => ({ action: "cancel" }), onExit: () => {} },
    directory,
  );
  await expect(agent.start()).rejects.toThrow(`Claude Code 2.1.300 (${old}) is too old`);
  expect(existsSync(join(directory, `${agent.spec.logName}.log`))).toBe(false);
});

test("Windows npm/pnpm .cmd shims unwrap to their .js entrypoint while custom .cmd wrappers are refused", async () => {
  const directory = scratch();
  const cli = join(directory, "node_modules", "@anthropic-ai", "claude-code", "cli.js");
  mkdirSync(join(directory, "node_modules", "@anthropic-ai", "claude-code"), { recursive: true });
  writeFileSync(cli, `console.log("2.1.0 (Claude Code)");\n`);

  const npmShim = join(directory, "claude-npm.cmd");
  writeFileSync(
    npmShim,
    [
      "@ECHO off",
      "GOTO start",
      ":find_dp0",
      "SET dp0=%~dp0",
      "EXIT /b",
      ":start",
      "SETLOCAL",
      "CALL :find_dp0",
      'IF EXIST "%dp0%\\node.exe" (',
      '  SET "_prog=%dp0%\\node.exe"',
      ") ELSE (",
      '  SET "_prog=node"',
      "  SET PATHEXT=%PATHEXT:;.JS;=;%",
      ")",
      'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@anthropic-ai\\claude-code\\cli.js" %*',
    ].join("\r\n"),
  );
  expect(scriptInWindowsShim(npmShim)).toBe(cli);

  const pnpmShim = join(directory, "claude-pnpm.cmd");
  writeFileSync(
    pnpmShim,
    [
      "@SETLOCAL",
      '@IF EXIST "%~dp0\\node.exe" (',
      '  "%~dp0\\node.exe" "%~dp0\\node_modules\\@anthropic-ai\\claude-code\\cli.js" %*',
      ") ELSE (",
      '  node "%~dp0\\node_modules\\@anthropic-ai\\claude-code\\cli.js" %*',
      ")",
    ].join("\r\n"),
  );
  expect(scriptInWindowsShim(pnpmShim)).toBe(cli);

  const customWrapper = join(directory, "claude-wrapper.cmd");
  writeFileSync(customWrapper, '@echo off\r\n"C:\\Users\\owner\\.local\\bin\\claude.exe" %*\r\n');
  expect(scriptInWindowsShim(customWrapper)).toBeNull();

  const customEnvWrapper = join(directory, "claude-env.cmd");
  writeFileSync(customEnvWrapper, '@echo off\r\nset ANTHROPIC_FOO=1\r\nnode "%~dp0\\node_modules\\@anthropic-ai\\claude-code\\cli.js" %*\r\n');
  expect(scriptInWindowsShim(customEnvWrapper)).toBeNull();

  expect(claudeCommand(cli, "--version")).toEqual([process.execPath, cli, "--version"]);
  expect(claudeCommand("C:\\bin\\claude.exe", "--version")).toEqual(["C:\\bin\\claude.exe", "--version"]);
  expect(await versionOf(cli)).toBe("2.1.0 (Claude Code)");
  expect(englishProblem(claudeProgramMissing(customWrapper, "win32", customWrapper))).toBe(
    `Claude Code cannot start from ${customWrapper}: Windows cannot run a .cmd or .bat wrapper here. Use claude.exe or a .js file in Settings › Host instead.`,
  );

  if (process.platform === "win32") {
    expect(resolveClaudeProgram(npmShim)).toEqual({ program: cli });
    expect(resolveClaudeProgram(customWrapper)).toEqual({ program: null, unsupportedBatchFile: customWrapper });
    expect(() => launchEnvironment("claude", null, customWrapper)).toThrow(`Claude Code cannot start from ${customWrapper}`);
    const reports: ClaudeProgram[] = [];
    await claudeProgramLookUps((reported) => reports.push(reported))(customWrapper);
    expect(reports).toEqual([claudeProgramReport(customWrapper, null, null, customWrapper)]);
  }
});

test("without Claude Code, the host names the folders it looked in and the install command for its own platform", () => {
  expect(englishProblem(claudeProgramMissing("", "darwin"))).toBe(
    "Claude Code is not installed: no claude on PATH or in ~/.local/bin, /opt/homebrew/bin or /usr/local/bin. Install it with `curl -fsSL https://claude.ai/install.sh | bash`, or set its path in Settings › Host.",
  );
  expect(englishProblem(claudeProgramMissing("", "win32"))).toBe(
    "Claude Code is not installed: no claude on PATH or in %USERPROFILE%\\.local\\bin. Install it with `irm https://claude.ai/install.ps1 | iex`, or set its path in Settings › Host.",
  );
  expect(claudeProgramReport("", null, null)).toMatchObject({ installCommand: process.platform === "win32" ? "irm https://claude.ai/install.ps1 | iex" : "curl -fsSL https://claude.ai/install.sh | bash" });
});

test("Claude Code's agent environment inherits CLAUDE_CONFIG_DIR from the host environment, and a profile may override it", () => {
  const program = programIn(scratch(), "claude");
  const isolatedDir = join(scratch(), "claude-config");
  const original = process.env.CLAUDE_CONFIG_DIR;
  try {
    process.env.CLAUDE_CONFIG_DIR = isolatedDir;
    expect(launchEnvironment("claude", null, program).CLAUDE_CONFIG_DIR).toBe(isolatedDir);

    const defaultProfile = { name: "Default", environment: "CLAUDE_CODE_MAX_RETRIES=0" } as Profile;
    const defaultEnv = launchEnvironment("claude", defaultProfile, program);
    expect(defaultEnv.CLAUDE_CONFIG_DIR).toBe(isolatedDir);
    expect(claudeConfigDir(defaultEnv)).toBe(isolatedDir);

    const customProfile = { name: "Custom", environment: "CLAUDE_CONFIG_DIR=/custom/dir" } as Profile;
    const customEnv = launchEnvironment("claude", customProfile, program);
    expect(customEnv.CLAUDE_CONFIG_DIR).toBe("/custom/dir");
    expect(claudeConfigDir(customEnv)).toBe("/custom/dir");
  } finally {
    if (original === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = original;
  }
});
