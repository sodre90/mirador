import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { backgroundTasksDisabledInSettings, envValueInSettings } from "../host/acp/claude-protections.ts";
import { stopsSubagentsWhenSteered } from "../host/acp/harness.ts";
import { whatKeepsQueuedMessagesOut } from "../host/conversations.ts";

const free = { hasSession: true, ownToolCall: null, queueHold: null, agentSteers: true };

describe("whatKeepsQueuedMessagesOut", () => {
  test("nothing keeps them out of a turn whose agent steers, with no tool call of its own open and the queue not held", () => {
    expect(whatKeepsQueuedMessagesOut(free)).toBeNull();
  });

  test("names the agent's own open tool call by its id and kind, never its title", () => {
    expect(whatKeepsQueuedMessagesOut({ ...free, ownToolCall: { toolCallId: "toolu_01", kind: "execute" } })).toBe(
      "the agent's own tool call toolu_01 (execute) is still open",
    );
    expect(whatKeepsQueuedMessagesOut({ ...free, ownToolCall: { toolCallId: "toolu_02", kind: null } })).toBe("the agent's own tool call toolu_02 is still open");
  });

  test("says what holds the queue, and when the agent cannot steer", () => {
    expect(whatKeepsQueuedMessagesOut({ ...free, queueHold: "the host is stopping" })).toBe("the host is stopping");
    expect(whatKeepsQueuedMessagesOut({ ...free, agentSteers: false })).toBe("its agent cannot take messages into a running turn");
  });

  test("a missing session comes first, then an open tool call, then a held queue", () => {
    const everything = { hasSession: false, ownToolCall: { toolCallId: "toolu_01", kind: null }, queueHold: "the host is stopping", agentSteers: false };
    expect(whatKeepsQueuedMessagesOut(everything)).toBe("the conversation has no agent session");
    expect(whatKeepsQueuedMessagesOut({ ...everything, hasSession: true })).toBe("the agent's own tool call toolu_01 is still open");
    expect(whatKeepsQueuedMessagesOut({ ...everything, hasSession: true, ownToolCall: null })).toBe("the host is stopping");
  });
});

describe("stopsSubagentsWhenSteered", () => {
  test("Claude Code with its background tasks off stops the subagents a steered message finds, however the switch is written", () => {
    ["1", "true", "TRUE", " yes ", "on"].forEach((value) => expect(stopsSubagentsWhenSteered("claude", { CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: value })).toBe(true));
  });

  test("Claude Code with background tasks on, or the switch off, moves them to the background", () => {
    expect(stopsSubagentsWhenSteered("claude", {})).toBe(false);
    ["0", "false", "", "off"].forEach((value) => expect(stopsSubagentsWhenSteered("claude", { CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: value })).toBe(false));
  });

  test("the switch means nothing to another agent", () => {
    expect(stopsSubagentsWhenSteered("pi", { CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1" })).toBe(false);
  });
});

describe("CLAUDE_CODE_DISABLE_BACKGROUND_TASKS in Claude settings files", () => {
  const scratch = mkdtempSync(join(tmpdir(), "steering-wait-settings-"));
  afterAll(() => rmSync(scratch, { recursive: true, force: true }));

  test("follows Claude Code's source precedence (user < project < local < managed) and ignores unloaded sources", () => {
    const off = { env: { CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "0" } };
    const on = { env: { CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1" } };

    expect(envValueInSettings("CLAUDE_CODE_DISABLE_BACKGROUND_TASKS", ["user", "project", "local"], { user: on })).toBe("1");
    expect(envValueInSettings("CLAUDE_CODE_DISABLE_BACKGROUND_TASKS", ["user", "project", "local"], { user: on, project: off })).toBe("0");
    expect(envValueInSettings("CLAUDE_CODE_DISABLE_BACKGROUND_TASKS", ["user", "project", "local"], { user: off, project: on, local: off })).toBe("0");
    expect(envValueInSettings("CLAUDE_CODE_DISABLE_BACKGROUND_TASKS", ["user", "project", "local"], { local: off, managed: on })).toBe("1");
    expect(envValueInSettings("CLAUDE_CODE_DISABLE_BACKGROUND_TASKS", ["project", "local"], { user: on })).toBeUndefined();
    expect(envValueInSettings("CLAUDE_CODE_DISABLE_BACKGROUND_TASKS", ["user"], { user: { env: "not-an-object" } })).toBeUndefined();
  });

  test("reads user, project, local and managed settings files on disk", async () => {
    const dir = mkdtempSync(join(scratch, "case-"));
    const configDir = join(dir, "config");
    const workspace = join(dir, "workspace");
    const managed = join(dir, "managed-settings.json");
    mkdirSync(configDir, { recursive: true });
    mkdirSync(join(workspace, ".claude"), { recursive: true });

    expect(await backgroundTasksDisabledInSettings(configDir, workspace, ["user", "project", "local"], managed)).toBe(false);

    writeFileSync(join(configDir, "settings.json"), JSON.stringify({ env: { CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1" } }));
    expect(await backgroundTasksDisabledInSettings(configDir, workspace, ["user", "project", "local"], managed)).toBe(true);
    expect(await backgroundTasksDisabledInSettings(configDir, workspace, ["project", "local"], managed)).toBe(false);

    writeFileSync(join(workspace, ".claude", "settings.local.json"), JSON.stringify({ env: { CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "0" } }));
    expect(await backgroundTasksDisabledInSettings(configDir, workspace, ["user", "project", "local"], managed)).toBe(false);

    writeFileSync(managed, JSON.stringify({ env: { CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "true" } }));
    expect(await backgroundTasksDisabledInSettings(configDir, workspace, ["user", "project", "local"], managed)).toBe(true);
    expect(await backgroundTasksDisabledInSettings(configDir, workspace, ["user", "project", "local"], null)).toBe(false);
  });
});
