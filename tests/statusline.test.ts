import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SessionConfigOption } from "@agentclientprotocol/sdk/unstable";
import { chosenModel } from "../shared/config-options.ts";
import type { Conversation } from "../shared/model.ts";
import { claudeTranscriptPath, runStatusLineCommand, statusLineCommandIn, statuslineInput } from "../host/statusline.ts";
import { removeOnceFree } from "./remove-once-free.ts";

const modelOption: SessionConfigOption = {
  id: "model",
  name: "Model",
  category: "model",
  type: "select",
  currentValue: "opus",
  options: [{ group: "anthropic", name: "Anthropic", options: [{ value: "opus", name: "Opus 5.5" }] }],
};

const conversation: Conversation = {
  id: "c1",
  workspaceId: "w1",
  harness: "claude",
  profileId: null,
  title: "t",
  titleSetByUser: false,
  acpSessionId: "s1",
  askMode: "wait",
  bypassPermissions: false,
  status: "idle",
  statusDetail: null,
  openInTerminal: null,
  contextUsage: { used: 86_000, size: 200_000, cost: { amount: 0.25, currency: "USD" } },
  queuedMessages: [],
  usageLimit: null,
  jobWaits: [],
  planUsageAlerts: [],
  asyncTasks: [],
  waitingFor: null,
  pendingRequest: null,
  lastWords: null,
  activity: null,
  configOptions: [modelOption],
  position: 0,
  createdAt: 1_000,
  updatedAt: 1_000,
};

const configDirWith = (settings: unknown) => {
  const directory = mkdtempSync(join(tmpdir(), "mirador-statusline-"));
  writeFileSync(join(directory, "settings.json"), JSON.stringify(settings));
  return directory;
};

const isRunning = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const run = (command: string) => runStatusLineCommand(command, { input: { hello: "world" }, directory: tmpdir(), environment: { PATH: process.env.PATH! }, columns: 42 });

describe("statusline", () => {
  test("the command comes from Claude Code's statusLine setting", async () => {
    expect(await statusLineCommandIn(configDirWith({ statusLine: { type: "command", command: "~/.claude/statusline.sh" } }))).toBe("~/.claude/statusline.sh");
    expect(await statusLineCommandIn(configDirWith({ statusLine: { type: "static" } }))).toBeNull();
    expect(await statusLineCommandIn(configDirWith({}))).toBeNull();
    expect(await statusLineCommandIn(join(tmpdir(), "no-such-claude-config"))).toBeNull();
  });

  test("the transcript lives in a directory named after the project path", () => {
    expect(claudeTranscriptPath("/home/me/.claude", "/Users/me/.dotfiles/my_app", "s1")).toBe(
      join("/home/me/.claude", "projects", "-Users-me--dotfiles-my-app", "s1.jsonl"),
    );
  });

  test("the transcript's directory is named after the folder as Claude Code works in it, by the async realpath, long names and all", async () => {
    const folder = mkdtempSync(join(tmpdir(), "statusline-project-"));
    const asClaudeCodeWorksIn = (await realpath(folder)).replace(/[^a-zA-Z0-9]/g, "-");
    expect(claudeTranscriptPath("/home/me/.claude", folder, "s1")).toBe(join("/home/me/.claude", "projects", asClaudeCodeWorksIn, "s1.jsonl"));
  });

  test("Copilot's credits are no dollars in the cost", () => {
    const credited = { ...conversation, contextUsage: { used: 1, size: 2, cost: null, credits: 4.5 } };
    expect(statuslineInput(credited, "/work", null, null, 0).cost.total_cost_usd).toBe(0);
  });

  test("the input carries what Claude Code's statusline scripts read", () => {
    const input = statuslineInput(conversation, "/work", "/t.jsonl", null, 61_000);
    expect(input).toMatchObject({
      session_id: "s1",
      transcript_path: "/t.jsonl",
      cwd: "/work",
      model: { id: "opus", display_name: "Opus 5.5" },
      cost: { total_cost_usd: 0.25, total_duration_ms: 60_000 },
      context_window: {
        context_window_size: 200_000,
        used_percentage: 43,
        remaining_percentage: 57,
        current_usage: { input_tokens: 86_000, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
      },
    });
    expect(statuslineInput({ ...conversation, contextUsage: null }, "/work", null, null, 0).context_window.current_usage).toBeNull();
    expect(input).not.toHaveProperty("rate_limits");
  });

  test("the effort chosen reaches the command as Claude Code's effort.level, and is left out when the agent offers none or none is pinned", () => {
    const effortOption: SessionConfigOption = {
      id: "effort",
      name: "Effort",
      category: "thought_level",
      type: "select",
      currentValue: "max",
      options: [{ value: "default", name: "Default" }, { value: "high", name: "High" }, { value: "max", name: "Max" }],
    };
    expect(statuslineInput({ ...conversation, configOptions: [modelOption, effortOption] }, "/work", null, null, 0).effort).toEqual({ level: "max" });
    expect(statuslineInput(conversation, "/work", null, null, 0)).not.toHaveProperty("effort");
    const notPinned = { ...effortOption, currentValue: "default" };
    expect(statuslineInput({ ...conversation, configOptions: [modelOption, notPinned] }, "/work", null, null, 0)).not.toHaveProperty("effort");
  });

  test("the plan's usage limits reach the command as Claude Code's rate_limits, with only the windows known", () => {
    const quotas = { fiveHour: { usedPercent: 37, resetsAt: 1_791_149_400_000 }, sevenDay: null };
    expect(statuslineInput(conversation, "/work", null, quotas, 0).rate_limits).toEqual({ five_hour: { used_percentage: 37, resets_at: 1_791_149_400 } });
  });

  test("the command reads the input on stdin and sees the width in COLUMNS", async () => {
    expect(await run(`printf '\\033[1m%s\\033[0m %s\\n\\n' "$(cat)" "$COLUMNS"`)).toEqual({ output: '\x1b[1m{"hello":"world"}\x1b[0m 42' });
  });

  test("a failing command reports its exit code and first error line", async () => {
    expect(await run("echo 'no jq here' >&2; exit 3")).toEqual({
      error: "The statusline command exited with 3: no jq here",
      errorAbout: { code: "statusline-exited", exitCode: 3, firstError: "no jq here" },
    });
  });

  test("a background job left holding the output does not hold up the statusline", async () => {
    const started = Date.now();
    expect(await run("(sleep 10) & echo ready")).toEqual({ output: "ready" });
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  test("a command that runs too long is stopped, with what it started", async () => {
    const directory = mkdtempSync(join(tmpdir(), "mirador-statusline-slow-"));
    try {
      const slowProgram = `"${process.execPath}" -e "const fs = require('fs'); fs.writeFileSync('pid.tmp', String(process.pid)); fs.renameSync('pid.tmp', 'pid'); setTimeout(() => {}, 30000)"`;
      const environment = { PATH: process.env.PATH! };
      const result = await runStatusLineCommand(`${slowProgram}; echo after`, { input: {}, directory, environment, columns: 42, timeoutMs: 3_000 });
      expect(result).toEqual({ error: "The statusline command took longer than 3 s and was stopped.", errorAbout: { code: "statusline-timed-out", seconds: 3 } });
      const pidFile = join(directory, "pid");
      expect(existsSync(pidFile)).toBe(true);
      const program = Number(readFileSync(pidFile, "utf8").trim());
      expect(program).toBeGreaterThan(0);
      const deadline = Date.now() + 10_000;
      while (isRunning(program) && Date.now() < deadline) await Bun.sleep(20);
      expect(isRunning(program)).toBe(false);
    } finally {
      await removeOnceFree(directory);
    }
  });

  test("the model shown is the chosen option's name", () => {
    expect(chosenModel([modelOption])).toEqual({ id: "opus", name: "Opus 5.5", price: null });
    expect(chosenModel([])).toBeNull();
  });

  test("a model that Copilot prices carries its multiplier and price category, and a malformed one is ignored", () => {
    const priced = (_meta: Record<string, unknown> | null): SessionConfigOption => ({
      ...modelOption,
      options: [{ value: "opus", name: "Opus 5.5", _meta }],
    });
    expect(chosenModel([priced({ copilotUsage: "15x", copilotPriceCategory: "high" })])).toEqual({ id: "opus", name: "Opus 5.5", price: { category: "high", multiplier: "15x" } });
    expect(chosenModel([priced({ copilotUsage: "0.33x" })])?.price).toEqual({ category: null, multiplier: "0.33x" });
    expect(chosenModel([priced({ copilotPriceCategory: "very_high" })])?.price).toEqual({ category: "very_high", multiplier: null });
    expect(chosenModel([priced({ copilotUsage: "lots" })])?.price).toBeNull();
    expect(chosenModel([priced({ copilotUsage: 15 })])?.price).toBeNull();
    expect(chosenModel([priced({ copilotPriceCategory: "astronomical" })])?.price).toBeNull();
    expect(chosenModel([priced({ copilotPriceCategory: 3 })])?.price).toBeNull();
    expect(chosenModel([priced(null)])?.price).toBeNull();
  });
});
