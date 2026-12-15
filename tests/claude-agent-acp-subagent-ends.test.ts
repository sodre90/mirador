import { afterAll, afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SessionUpdate } from "@agentclientprotocol/sdk/unstable";
import type { ConversationEvent } from "../shared/model.ts";
import { buildTimeline, subagentState, subagentsIn } from "../shared/timeline.ts";
import { removeOnceFree } from "./remove-once-free.ts";

setDefaultTimeout(30_000);

const ADAPTER = join(import.meta.dir, "../node_modules/@agentclientprotocol/claude-agent-acp/dist/index.js");
const scratch = mkdtempSync(join(tmpdir(), "claude-agent-acp-subagent-ends-"));
const started: Bun.Subprocess[] = [];
afterEach(() => started.splice(0).forEach((adapter) => adapter.kill()));
afterAll(() => removeOnceFree(scratch));

/** Stands in for Claude Code under claude-agent-acp: it answers the SDK's control requests, and sends the frames a prompt lists as JSON. A .js, as the SDK can't run a .cmd on Windows. */
const claude = join(scratch, "claude.js");
writeFileSync(
  claude,
  `
  if (process.argv.includes("--version")) { console.log("2.1.331 (Claude Code)"); process.exit(0); }
  const model = { value: "default", displayName: "Default", description: "" };
  const send = (frame) => process.stdout.write(JSON.stringify(frame) + "\\n");
  let session = "";
  let rest = "";
  for await (const chunk of process.stdin) {
    rest += chunk;
    const lines = rest.split("\\n");
    rest = lines.pop();
    for (const line of lines.filter(Boolean)) {
      const message = JSON.parse(line);
      if (message.type === "control_request") {
        const response = message.request.subtype === "initialize" ? { commands: [], agents: [], output_style: "default", available_output_styles: [], models: [model], account: {} } : {};
        send({ type: "control_response", response: { subtype: "success", request_id: message.request_id, response } });
      }
      if (message.type !== "user") continue;
      const said = message.message.content;
      const text = typeof said === "string" ? said : said.find((block) => block.type === "text").text;
      JSON.parse(text).forEach((frame, index) => send({ type: "system", uuid: "00000000-0000-4000-8000-" + String(index).padStart(12, "0"), session_id: session, ...frame }));
    }
  }
  `,
);

const ofAdapter = async (answered: ReadableStream<Uint8Array>, hear: (message: { id?: number; method?: string; params?: { update: SessionUpdate }; result?: { sessionId?: string }; error?: unknown }) => boolean) => {
  let rest = "";
  const decoder = new TextDecoder();
  for await (const chunk of answered) {
    rest += decoder.decode(chunk, { stream: true });
    const lines = rest.split("\n");
    rest = lines.pop()!;
    if (lines.filter(Boolean).some((line) => hear(JSON.parse(line)))) return;
  }
  throw new Error("claude-agent-acp ended before it told of every frame");
};

const MARKER = "toolu_every_frame_was_heard";

/** The subagent task statuses the patched claude-agent-acp announces for these frames of Claude Code's, in order. */
async function announcedFor(frames: object[]) {
  const config = join(scratch, `config-${crypto.randomUUID()}`);
  mkdirSync(config);
  const adapter = Bun.spawn([process.execPath, ADAPTER], {
    env: { ...process.env, CLAUDE_CODE_EXECUTABLE: claude, CLAUDE_CONFIG_DIR: config, ANTHROPIC_API_KEY: "sk-ant-none" },
    cwd: scratch,
    stdin: "pipe",
    stdout: "pipe",
    stderr: "ignore",
  });
  started.push(adapter);
  const request = (id: number, method: string, params: object) => {
    adapter.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    void adapter.stdin.flush();
  };
  const announced: { toolCallId: string; subagentTaskStatus: string }[] = [];
  request(0, "initialize", { protocolVersion: 1, clientCapabilities: { _meta: { jetbrains: { air: { version: 1, capabilities: ["asyncTasks"] } } } } });
  await ofAdapter(adapter.stdout, ({ id, params, result, error, method }) => {
    if (error) throw new Error(JSON.stringify(error));
    if (id === 0 && !method) request(1, "session/new", { cwd: scratch, mcpServers: [] });
    if (id === 1 && !method) request(2, "session/prompt", { sessionId: result!.sessionId, prompt: [{ type: "text", text: JSON.stringify([...frames, starts("marker", MARKER)]) }] });
    const update = params?.update;
    if (update?.sessionUpdate !== "tool_call_update") return false;
    const { subagentTaskStatus } = (update._meta?.claudeCode ?? {}) as { subagentTaskStatus?: string };
    if (subagentTaskStatus && update.toolCallId !== MARKER) announced.push({ toolCallId: update.toolCallId, subagentTaskStatus });
    return update.toolCallId === MARKER;
  });
  return announced;
}

const starts = (taskId: string, toolCallId: string, placement: object = { is_backgrounded: true }) => ({
  subtype: "task_started",
  task_id: taskId,
  tool_use_id: toolCallId,
  description: "Verify screenshot pass",
  task_type: "local_agent",
  subagent_type: "general-purpose",
  ...placement,
});
const atWorkInBackground = (...taskIds: string[]) => ({ subtype: "background_tasks_changed", tasks: taskIds.map((task_id) => ({ task_id, task_type: "local_agent", description: "Verify screenshot pass" })) });
const ends = (taskId: string, toolCallId: string, status: string) => ({ subtype: "task_notification", task_id: taskId, tool_use_id: toolCallId, status, output_file: "", summary: "" });
const updated = (taskId: string, patch: object) => ({ subtype: "task_updated", task_id: taskId, patch });
const resumedBySendMessage = (taskId: string, toolUseId = "sm1") => ({
  type: "user",
  parent_tool_use_id: null,
  tool_use_result: { success: true, resumedAgentId: taskId },
  message: { role: "user", content: [{ type: "tool_result", tool_use_id: toolUseId, content: "ok" }] },
});

const statusesOf = async (toolCallId: string, frames: object[]) => (await announcedFor(frames)).filter((task) => task.toolCallId === toolCallId).map(({ subagentTaskStatus }) => subagentTaskStatus);

/** What the timeline shows of a subagent started in the background with `statuses` announced of its task. */
function shownWith(statuses: string[]) {
  const acp = (update: SessionUpdate): ConversationEvent => ({ type: "acp", update });
  const events: ConversationEvent[] = [
    { type: "user-message", text: "Go" },
    acp({ sessionUpdate: "tool_call", toolCallId: "b1", title: "Task", kind: "think", status: "pending", _meta: { claudeCode: { toolName: "Agent" } } }),
    acp({ sessionUpdate: "tool_call_update", toolCallId: "b1", _meta: { claudeCode: { toolName: "Agent", toolResponse: { isAsync: true } } } }),
    { type: "turn-end", stopReason: "end_turn" },
    ...statuses.map((subagentTaskStatus) => acp({ sessionUpdate: "tool_call_update", toolCallId: "b1", _meta: { claudeCode: { subagentTaskStatus } } })),
  ];
  return subagentsIn(buildTimeline(events.map((event, index) => ({ seq: index + 1, at: index, event })))).map((block) => subagentState(block, false));
}

test("a background subagent whose end never came is announced stopped, once, as it leaves the background tasks at work", async () => {
  const statuses = await statusesOf("b1", [starts("t1", "b1"), atWorkInBackground("t1"), atWorkInBackground(), atWorkInBackground()]);
  expect(statuses).toEqual(["running", "stopped"]);
  expect(shownWith(statuses)).toEqual(["stopped"]);
});

test.each([
  ["completed", "done"],
  ["failed", "failed"],
])("an end that comes late as %s after all is announced too, and is what shows", async (status, shownAs) => {
  const statuses = await statusesOf("b1", [starts("t1", "b1"), atWorkInBackground("t1"), atWorkInBackground(), ends("t1", "b1", status)]);
  expect(statuses).toEqual(["running", "stopped", status]);
  expect(shownWith(statuses) as string[]).toEqual([shownAs]);
});

test("one the background tasks name again after they left it out is announced running again", async () => {
  const statuses = await statusesOf("b1", [starts("t1", "b1"), atWorkInBackground(), atWorkInBackground("t1")]);
  expect(statuses).toEqual(["running", "stopped", "running"]);
  expect(shownWith(statuses)).toEqual(["running"]);
});

test("one whose end did come is announced ended by that alone", async () => {
  expect(await statusesOf("b1", [starts("t1", "b1"), atWorkInBackground("t1"), updated("t1", { status: "completed" }), atWorkInBackground()])).toEqual(["running", "completed"]);
});

const foreground = starts("t1", "b1", { is_backgrounded: false });

test("a subagent in the foreground is announced nothing: its tool call ends it, as it does a turn that is cancelled", async () => {
  expect(await announcedFor([foreground, atWorkInBackground()])).toEqual([]);
  expect(await announcedFor([foreground, updated("t1", { status: "running" }), updated("t1", { status: "pending" })])).toEqual([]);
});

test("a subagent in the foreground is still announced how it ended", async () => {
  expect(await statusesOf("b1", [foreground, updated("t1", { status: "completed" })])).toEqual(["completed"]);
});

test.each<[string, object[], string[]]>([
  ["a placement update", [updated("t1", { is_backgrounded: true })], ["running"]],
  ["a placement update that says it runs", [updated("t1", { is_backgrounded: true, status: "running" })], ["running"]],
  ["the same placement update twice", [updated("t1", { is_backgrounded: true }), updated("t1", { is_backgrounded: true })], ["running"]],
  ["the background tasks naming it twice", [atWorkInBackground("t1"), atWorkInBackground("t1")], ["running"]],
  ["a placement update that says it completed", [updated("t1", { is_backgrounded: true, status: "completed" })], ["completed"]],
])("a subagent moved to the background is announced once, however the move is told: %s", async (_move, move, announced) => {
  expect(await statusesOf("b1", [foreground, ...move])).toEqual(announced);
});

test("a subagent moved to the background after a level left it out is announced stopped when a later level leaves it out", async () => {
  const statuses = await statusesOf("b1", [foreground, atWorkInBackground(), updated("t1", { is_backgrounded: true }), atWorkInBackground()]);
  expect(statuses).toEqual(["running", "stopped"]);
  expect(shownWith(statuses)).toEqual(["stopped"]);
});

test("a subagent resumed after a level left it out is announced stopped when a later level leaves it out again", async () => {
  const statuses = await statusesOf("b1", [starts("t1", "b1"), atWorkInBackground(), updated("t1", { status: "running" }), atWorkInBackground()]);
  expect(statuses).toEqual(["running", "stopped", "running", "stopped"]);
});

test("a subagent whose placement Claude Code left out, once the background tasks name it, is announced stopped when they leave it out", async () => {
  expect(await statusesOf("b1", [starts("t1", "b1", {}), atWorkInBackground("t1"), atWorkInBackground()])).toEqual(["running", "stopped"]);
});

test("a background task that is no subagent is announced no end", async () => {
  expect(await announcedFor([starts("t1", "b1", { is_backgrounded: true, task_type: "local_bash", subagent_type: undefined }), atWorkInBackground("t1"), atWorkInBackground()])).toEqual([]);
});

test("a subagent whose placement Claude Code left out, which the background tasks never name, is announced no end", async () => {
  expect(await statusesOf("b1", [starts("t1", "b1", {}), atWorkInBackground()])).toEqual(["running"]);
});

test("a finished subagent resumed by a SendMessage result is announced running once, and stopped if a later level leaves it out", async () => {
  const statuses = await statusesOf("b1", [starts("t1", "b1"), ends("t1", "b1", "completed"), resumedBySendMessage("t1"), atWorkInBackground("t1"), atWorkInBackground()]);
  expect(statuses).toEqual(["running", "completed", "running", "stopped"]);
  expect(shownWith(statuses.slice(0, 3))).toEqual(["running"]);
  expect(shownWith(statuses)).toEqual(["stopped"]);
  expect(await statusesOf("b1", [starts("t1", "b1"), ends("t1", "b1", "completed"), updated("t1", { status: "running" }), resumedBySendMessage("t1")])).toEqual([
    "running",
    "completed",
    "running",
  ]);
});
