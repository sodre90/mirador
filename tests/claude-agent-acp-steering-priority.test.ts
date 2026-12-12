import { afterAll, afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SessionUpdate } from "@agentclientprotocol/sdk/unstable";
import { removeOnceFree } from "./remove-once-free.ts";

setDefaultTimeout(30_000);

const ADAPTER = join(import.meta.dir, "../node_modules/@agentclientprotocol/claude-agent-acp/dist/index.js");
const scratch = mkdtempSync(join(tmpdir(), "claude-agent-acp-steering-priority-"));
const started: Bun.Subprocess[] = [];
afterEach(() => started.splice(0).forEach((adapter) => adapter.kill()));
afterAll(() => removeOnceFree(scratch));

/** Stands in for Claude Code under claude-agent-acp: echoes the first prompt's start, then reports the priority of each steered user message it receives. */
const claude = join(scratch, "claude.js");
writeFileSync(
  claude,
  `
  if (process.argv.includes("--version")) { console.log("2.1.335 (Claude Code)"); process.exit(0); }
  const model = { value: "default", displayName: "Default", description: "" };
  const send = (frame) => process.stdout.write(JSON.stringify(frame) + "\\n");
  let session = "";
  let seen = 0;
  let rest = "";
  for await (const chunk of process.stdin) {
    rest += chunk;
    const lines = rest.split("\\n");
    rest = lines.pop();
    for (const line of lines.filter(Boolean)) {
      const message = JSON.parse(line);
      if (message.type === "control_request") {
        const response = message.request.subtype === "initialize"
          ? { commands: [], agents: [], output_style: "default", available_output_styles: [], models: [model], account: {}, settings_applied: true, mcp_servers_applied: true }
          : {};
        send({ type: "control_response", response: { subtype: "success", request_id: message.request_id, response } });
        continue;
      }
      if (message.type !== "user") continue;
      if (message.session_id) session = message.session_id;
      seen += 1;
      const text = seen === 1 ? "turn-started" : "steer-priority:" + String(message.priority);
      send({
        type: "stream_event",
        uuid: "00000000-0000-4000-8000-" + String(seen).padStart(12, "0"),
        session_id: session,
        parent_tool_use_id: null,
        event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } },
      });
    }
  }
  `,
);

test("patched claude-agent-acp delivers _session/steering at priority now when no user-input request is open", async () => {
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

  let sessionId = "";
  let steerOutcome: string | undefined;
  let steerPriority: string | undefined;

  request(0, "initialize", { protocolVersion: 1, clientCapabilities: {} });
  let rest = "";
  const decoder = new TextDecoder();
  outer: for await (const chunk of adapter.stdout) {
    rest += decoder.decode(chunk, { stream: true });
    const lines = rest.split("\n");
    rest = lines.pop()!;
    for (const line of lines.filter(Boolean)) {
      const message = JSON.parse(line) as {
        id?: number;
        method?: string;
        params?: { update?: SessionUpdate };
        result?: { sessionId?: string; outcome?: string };
        error?: unknown;
      };
      if (message.error) throw new Error(JSON.stringify(message.error));
      if (message.id === 0 && !message.method) {
        request(1, "session/new", { cwd: scratch, mcpServers: [] });
      } else if (message.id === 1 && !message.method) {
        sessionId = message.result!.sessionId!;
        request(2, "session/prompt", { sessionId, prompt: [{ type: "text", text: "first turn" }] });
      } else if (message.id === 3 && !message.method) {
        steerOutcome = message.result?.outcome;
      }
      const update = message.params?.update;
      if (update?.sessionUpdate === "agent_message_chunk" && update.content.type === "text") {
        if (update.content.text === "turn-started") {
          request(3, "_session/steering", {
            sessionId,
            prompt: [{ type: "text", text: "steer now" }],
            _meta: { steering: { idleBehavior: "promptRequired" } },
          });
        } else if (update.content.text.startsWith("steer-priority:")) {
          steerPriority = update.content.text.slice("steer-priority:".length);
          if (steerOutcome !== undefined) break outer;
        }
      }
      if (steerOutcome !== undefined && steerPriority !== undefined) break outer;
    }
  }

  expect(steerOutcome).toBe("injected");
  expect(steerPriority).toBe("now");
});
