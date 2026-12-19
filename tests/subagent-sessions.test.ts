import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type * as acp from "@agentclientprotocol/sdk/unstable";
import { HarnessProcess } from "../host/acp/harness.ts";
import { opencodeSubagentSessionOf } from "../host/conversations.ts";
import { SubagentSessions } from "../host/subagent-sessions.ts";
import { removeOnceFree } from "./remove-once-free.ts";

test("a subagent's session belongs to the conversation whose updates named it, until that conversation is deleted", async () => {
  const sessions = new SubagentSessions();
  sessions.record("ses_child", "first");
  sessions.record("ses_child", "second");
  expect(await sessions.conversationOf("ses_child")).toBe("first");
  sessions.forget("first");
  expect(await sessions.conversationOf("ses_child", 10)).toBeUndefined();
});

test("a call from a session no update has named yet waits for the update, or a moment and no longer", async () => {
  const sessions = new SubagentSessions();
  const waiting = sessions.conversationOf("ses_child", 1_000);
  setTimeout(() => sessions.record("ses_child", "first"), 20);
  expect(await waiting).toBe("first");

  const startedAt = Date.now();
  expect(await sessions.conversationOf("ses_never_named", 50)).toBeUndefined();
  expect(Date.now() - startedAt).toBeLessThan(1_000);
});

test("opencode 2 names a subagent's session in the meta of every update it reports for it", () => {
  const update = (meta: Record<string, unknown> | undefined) => ({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "hi" }, _meta: meta }) as acp.SessionUpdate;
  expect(opencodeSubagentSessionOf(update({ "opencode/child-session": { id: "ses_child", parentID: "ses_root", depth: 1 } }))).toBe("ses_child");
  expect(opencodeSubagentSessionOf(update(undefined))).toBeNull();
  expect(opencodeSubagentSessionOf(update({ "opencode/child-session": { id: 7 } }))).toBeNull();
});

test("an opencode harness asks for child-session updates and forwards opencode/session/child_update notifications", async () => {
  const directory = mkdtempSync(join(tmpdir(), "mirador-opencode-child-update-"));
  const script = join(directory, "agent.js");
  writeFileSync(
    script,
    `
process.stdin.on("data", (chunk) => {
  for (const line of chunk.toString().split("\\n")) {
    if (!line.trim()) continue;
    const request = JSON.parse(line);
    if (request.method !== "initialize") continue;
    const optedIn = request.params?.clientCapabilities?._meta?.["opencode/child-session-updates"] === true;
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result: { protocolVersion: 1, agentCapabilities: {}, authMethods: [] } }) + "\\n");
    if (!optedIn) continue;
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0",
      method: "opencode/session/child_update",
      params: { rootSessionId: "ses_root", childSessionId: "ses_child", parentSessionId: "ses_root", depth: 1, title: "Scripted subagent", type: "status", status: "created" },
    }) + "\\n");
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0",
      method: "opencode/session/child_update",
      params: {
        rootSessionId: "ses_root",
        childSessionId: "ses_child",
        parentSessionId: "ses_root",
        depth: 1,
        title: "Scripted subagent",
        type: "update",
        update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "from child" } },
      },
    }) + "\\n");
  }
});
process.stdin.resume();
`,
  );
  const subagentSessions: [string, string][] = [];
  const updates: acp.SessionNotification[] = [];
  const harness = new HarnessProcess(
    { id: "opencode", label: "Test opencode", logName: "test", command: [process.execPath, script], environment: {}, prelaunch: "", startsOneAtATime: false },
    {
      onSessionUpdate: (notification) => updates.push(notification),
      onSubagentSession: (root, child) => subagentSessions.push([root, child]),
      onPermissionRequest: async () => ({ outcome: { outcome: "cancelled" } }) as never,
      onElicitationRequest: async () => ({ action: "cancel" }),
      onExit: () => {},
    },
    directory,
  );
  try {
    await harness.start();
    const deadline = Date.now() + 5_000;
    while ((subagentSessions.length < 2 || updates.length < 1) && Date.now() < deadline) await Bun.sleep(10);
    expect(subagentSessions).toEqual([
      ["ses_root", "ses_child"],
      ["ses_root", "ses_child"],
    ]);
    expect(updates).toEqual([
      {
        sessionId: "ses_root",
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "from child" },
          _meta: { "opencode/child-session": { id: "ses_child", parentID: "ses_root", depth: 1, title: "Scripted subagent" } },
        },
      },
    ]);
  } finally {
    await harness.stop({ kind: "stopped" });
    await removeOnceFree(directory);
  }
}, 15_000);
