import { afterAll, afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SessionUpdate } from "@agentclientprotocol/sdk/unstable";
import { removeOnceFree } from "./remove-once-free.ts";

setDefaultTimeout(30_000);

const ADAPTER = join(import.meta.dir, "../node_modules/@agentclientprotocol/claude-agent-acp/dist/index.js");
const scratch = mkdtempSync(join(tmpdir(), "claude-agent-acp-classifier-note-"));
const started: Bun.Subprocess[] = [];
afterEach(() => started.splice(0).forEach((adapter) => adapter.kill()));
afterAll(() => removeOnceFree(scratch));

/**
 * Stands in for Claude Code under claude-agent-acp: on its first prompt it runs the PostToolUse hook the adapter
 * registered for mcp__canvas__ask, as Claude Code does once that tool returns, and reports what the hook answered.
 */
const claude = join(scratch, "claude.js");
writeFileSync(
  claude,
  `
  if (process.argv.includes("--version")) { console.log("2.1.345 (Claude Code)"); process.exit(0); }
  const model = { value: "default", displayName: "Default", description: "" };
  const send = (frame) => process.stdout.write(JSON.stringify(frame) + "\\n");
  let session = "";
  let noteHook = null;
  let rest = "";
  const say = (text) => send({
    type: "stream_event",
    uuid: "00000000-0000-4000-8000-000000000001",
    session_id: session,
    parent_tool_use_id: null,
    event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } },
  });
  for await (const chunk of process.stdin) {
    rest += chunk;
    const lines = rest.split("\\n");
    rest = lines.pop();
    for (const line of lines.filter(Boolean)) {
      const message = JSON.parse(line);
      if (message.type === "control_request") {
        if (message.request.subtype === "initialize") {
          const entry = (message.request.hooks?.PostToolUse ?? []).find(({ matcher }) => typeof matcher === "string" && new RegExp(matcher).test("mcp__canvas__ask"));
          noteHook = entry ? { id: entry.hookCallbackIds[0], matcher: entry.matcher } : null;
        }
        const response = message.request.subtype === "initialize"
          ? { commands: [], agents: [], output_style: "default", available_output_styles: [], models: [model], account: {}, settings_applied: true, mcp_servers_applied: true }
          : {};
        send({ type: "control_response", response: { subtype: "success", request_id: message.request_id, response } });
        continue;
      }
      if (message.type === "control_response" && message.response.request_id === "note-hook") {
        say("hook-output:" + JSON.stringify(message.response.response ?? null));
        continue;
      }
      if (message.type !== "user") continue;
      if (message.session_id) session = message.session_id;
      if (!noteHook) { say("no-note-hook"); continue; }
      say("matcher:" + noteHook.matcher);
      send({
        type: "control_request",
        request_id: "note-hook",
        request: {
          subtype: "hook_callback",
          callback_id: noteHook.id,
          tool_use_id: "toolu_note",
          input: { hook_event_name: "PostToolUse", session_id: session, tool_name: "mcp__canvas__ask", tool_input: {}, tool_response: [] },
        },
      });
    }
  }
  `,
);

interface Run {
  texts: string[];
  noteRequests: unknown[];
}

/** Starts a session with the given client capabilities, sends one prompt, and answers note requests with `note`. */
async function runWith(clientCapabilities: object, note: string | null, until: (texts: string[]) => boolean): Promise<Run> {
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
  const write = (frame: object) => {
    adapter.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...frame })}\n`);
    void adapter.stdin.flush();
  };
  const run: Run = { texts: [], noteRequests: [] };
  write({ id: 0, method: "initialize", params: { protocolVersion: 1, clientCapabilities } });
  let rest = "";
  const decoder = new TextDecoder();
  outer: for await (const chunk of adapter.stdout) {
    rest += decoder.decode(chunk, { stream: true });
    const lines = rest.split("\n");
    rest = lines.pop()!;
    for (const line of lines.filter(Boolean)) {
      const message = JSON.parse(line) as { id?: number | string; method?: string; params?: { update?: SessionUpdate }; result?: { sessionId?: string }; error?: unknown };
      if (message.error) throw new Error(JSON.stringify(message.error));
      if (message.method === "_mirador/classifier_note") {
        run.noteRequests.push(message.params);
        write({ id: message.id, result: { note } });
      } else if (message.id === 0 && !message.method) {
        write({ id: 1, method: "session/new", params: { cwd: scratch, mcpServers: [] } });
      } else if (message.id === 1 && !message.method) {
        write({ id: 2, method: "session/prompt", params: { sessionId: message.result!.sessionId!, prompt: [{ type: "text", text: "first turn" }] } });
      }
      const update = message.params?.update;
      if (update?.sessionUpdate === "agent_message_chunk" && update.content.type === "text") {
        run.texts.push(update.content.text);
        if (until(run.texts)) break outer;
      }
    }
  }
  return run;
}

const hookOutputOf = (texts: string[]) => {
  const output = texts.find((text) => text.startsWith("hook-output:"));
  return output === undefined ? undefined : JSON.parse(output.slice("hook-output:".length));
};

const noting = { _meta: { "mirador/classifierNotes": { tools: ["mcp__canvas__ask"] } } };

test("patched claude-agent-acp hands the host's note on a noted tool's result to Claude Code as classifierContext", async () => {
  const note = 'The user answered this question themselves. Answer: "Push".';
  const run = await runWith(noting, note, (texts) => hookOutputOf(texts) !== undefined);

  expect(run.texts).toContain("matcher:^(?:mcp__canvas__ask)$");
  expect(run.noteRequests).toEqual([{ sessionId: expect.any(String), toolUseId: "toolu_note" }]);
  expect(hookOutputOf(run.texts)).toEqual({ continue: true, hookSpecificOutput: { hookEventName: "PostToolUse", classifierContext: note } });
});

test("patched claude-agent-acp adds no classifierContext when the host has no note", async () => {
  const run = await runWith(noting, null, (texts) => hookOutputOf(texts) !== undefined);

  expect(run.noteRequests).toHaveLength(1);
  expect(hookOutputOf(run.texts)).toEqual({ continue: true });
});

test("patched claude-agent-acp registers no note hook for a client that does not ask for notes", async () => {
  const run = await runWith({}, "unused", (texts) => texts.includes("no-note-hook") || texts.some((text) => text.startsWith("matcher:")));

  expect(run.texts).toContain("no-note-hook");
  expect(run.noteRequests).toEqual([]);
});
