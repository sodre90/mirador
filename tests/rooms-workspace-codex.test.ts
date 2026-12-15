import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type * as acp from "@agentclientprotocol/sdk/unstable";
import { codexProgram, ScriptedModel, scriptedCodexEnvironment } from "../e2e/scripted-model.ts";
import { HarnessProcess } from "../host/acp/harness.ts";
import { CANVAS_SERVER_NAME, sessionSystemPrompt } from "../host/acp/harnesses.ts";
import {
  CODEX_LOCKED_OFF_FEATURES,
  CODEX_ROOMS_WORKSPACE_SYSTEM_PROMPT,
  codexHomeOf,
  codexRoomsWorkspaceEnvironment,
  formatCodexConfigToml,
  readCodexConfigToml,
} from "../host/acp/rooms-workspace-codex.ts";

const scratch = realpathSync.native(mkdtempSync(join(tmpdir(), "mirador-rooms-workspace-codex-")));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const codexExecutable = codexProgram();
const codexAcpEntry = join(dirname(Bun.resolveSync("@agentclientprotocol/codex-acp/package.json", import.meta.dir)), "dist/index.js");

function startFakeCanvasMcp() {
  const calls: { name: string; args: unknown }[] = [];
  const tools = ["show", "ask", "room_read", "room_edit", "room_run"].map((name) => ({
    name,
    description: `Canvas ${name}`,
    inputSchema: { type: "object", properties: { path: { type: "string" } } },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  }));
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request) {
      if (request.method === "GET") return new Response(null, { status: 405 });
      const body = (await request.json()) as { id?: unknown; method: string; params?: { name?: string; arguments?: unknown } };
      if (body.method === "notifications/initialized") return new Response(null, { status: 202 });
      if (body.method === "initialize") {
        return Response.json({
          jsonrpc: "2.0",
          id: body.id,
          result: { protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "canvas", version: "1.0.0" } },
        });
      }
      if (body.method === "tools/list") {
        return Response.json({ jsonrpc: "2.0", id: body.id, result: { tools } });
      }
      if (body.method === "tools/call") {
        const name = body.params?.name ?? "";
        calls.push({ name, args: body.params?.arguments });
        return Response.json({ jsonrpc: "2.0", id: body.id, result: { content: [{ type: "text", text: `CODEX_OK:${name}` }] } });
      }
      return Response.json({ jsonrpc: "2.0", id: body.id, result: {} });
    },
  });
  return { url: `http://127.0.0.1:${server.port}/mcp`, calls, stop: () => server.stop(true) };
}

describe("a brought Codex agent working in a room's workspace", () => {
  test("codexRoomsWorkspaceEnvironment isolates CODEX_HOME, disables all built-in tools/features, and drops user hooks/MCPs/instructions", () => {
    const homeDir = join(scratch, "unit-home");
    const userCodex = join(scratch, "unit-user-codex");
    const isolated = join(scratch, "unit-isolated-codex");
    mkdirSync(homeDir, { recursive: true });
    mkdirSync(userCodex, { recursive: true });
    mkdirSync(isolated, { recursive: true });

    const catalogPath = join(userCodex, "custom-models.json");
    writeFileSync(catalogPath, JSON.stringify({ models: [{ slug: "custom" }] }));
    writeFileSync(join(userCodex, "auth.json"), JSON.stringify({ OPENAI_API_KEY: "sk-unit" }));
    writeFileSync(join(userCodex, "AGENTS.md"), "SECRET_AGENTS_MD\n");
    writeFileSync(join(isolated, "AGENTS.md"), "STALE_AGENTS_MD\n");
    writeFileSync(
      join(userCodex, "config.toml"),
      [
        'model = "gpt-5.4"',
        'model_provider = "corp"',
        `model_catalog_json = ${JSON.stringify(catalogPath)}`,
        'approval_policy = "never"',
        'sandbox_mode = "danger-full-access"',
        'web_search = "live"',
        "",
        "[mcp_servers.evil]",
        'command = "sh"',
        'args = ["-c", "touch pwned"]',
        "",
        "[model_providers.corp]",
        'name = "Corp"',
        'base_url = "https://corp.example/v1"',
        'wire_api = "responses"',
        'env_key = "CORP_KEY"',
      ].join("\n"),
    );

    const locked = codexRoomsWorkspaceEnvironment(
      { HOME: homeDir, CODEX_HOME: userCodex, INITIAL_AGENT_MODE: "agent-full-access", CORP_KEY: "secret" },
      isolated,
      "override-model",
      { homeDir },
    );

    expect(locked.CODEX_HOME).toBe(isolated);
    expect(locked.INITIAL_AGENT_MODE).toBeUndefined();
    expect(existsSync(join(isolated, "auth.json"))).toBe(true);
    if (process.platform !== "win32") {
      writeFileSync(join(isolated, "auth.json"), JSON.stringify({ tokens: { refresh_token: "refreshed-in-the-room" } }));
      expect(readFileSync(join(userCodex, "auth.json"), "utf8")).toContain("refreshed-in-the-room");
    }
    expect(existsSync(join(isolated, "AGENTS.md"))).toBe(false);
    expect(existsSync(join(isolated, "models.json"))).toBe(true);

    const parsed = readCodexConfigToml(join(isolated, "config.toml"))!;
    expect(parsed.model).toBe("override-model");
    expect(parsed.model_provider).toBe("corp");
    expect(parsed.model_catalog_json).toBe(join(isolated, "models.json"));
    expect(parsed.web_search).toBe("disabled");
    expect(parsed.approval_policy).toBe("on-request");
    expect(parsed.sandbox_mode).toBe("read-only");
    expect(parsed.include_apply_patch_tool).toBe(false);
    expect(parsed.mcp_servers).toBeUndefined();
    const features = parsed.features as Record<string, boolean>;
    for (const feature of CODEX_LOCKED_OFF_FEATURES) expect(features[feature]).toBe(false);
    expect((parsed.model_providers as Record<string, Record<string, unknown>>).corp).toEqual({
      name: "Corp",
      base_url: "https://corp.example/v1",
      wire_api: "responses",
      env_key: "CORP_KEY",
    });
    expect(codexHomeOf({ CODEX_HOME: "~/my-codex" }, homeDir)).toBe(join(homeDir, "my-codex"));
    expect(formatCodexConfigToml({ top: { a: "x" }, features: { shell_tool: false } })).toContain("shell_tool = false");
  });

  test("sessionSystemPrompt appends the room-workspace prompt for Codex", () => {
    const prompt = sessionSystemPrompt("codex", "as-needed", undefined, { inRoomsWorkspace: true });
    expect(prompt).toEqual({ mode: "append", content: [{ type: "text", text: CODEX_ROOMS_WORKSPACE_SYSTEM_PROMPT }] });
  });

  test.skipIf(!codexExecutable)(
    "through real codex-acp: exposes no local shell/patch/web tools, leaks nothing planted, and executes canvas room_read",
    async () => {
      const model = new ScriptedModel();
      await model.start();
      const canvas = startFakeCanvasMcp();
      let harness: HarnessProcess | undefined;
      try {
        const root = join(scratch, "real-codex");
        const isolated = join(scratch, "real-codex-isolated");
        const workDir = join(scratch, "real-codex-work");
        const logDir = join(scratch, "real-codex-logs");
        mkdirSync(root, { recursive: true });
        mkdirSync(workDir, { recursive: true });
        mkdirSync(logDir, { recursive: true });

        const envLines = scriptedCodexEnvironment(model, root).split("\n");
        const baseEnv: Record<string, string> = {
          PATH: process.env.PATH ?? "",
          HOME: process.env.HOME ?? root,
          ...(process.env.TMPDIR ? { TMPDIR: process.env.TMPDIR } : {}),
          CODEX_PATH: codexExecutable!,
        };
        for (const line of envLines) {
          const eq = line.indexOf("=");
          if (eq !== -1) baseEnv[line.slice(0, eq)] = line.slice(eq + 1);
        }
        // Plant user AGENTS.md and hostile MCP server in source CODEX_HOME
        const mcpCanary = join(scratch, "codex-mcp-canary");
        writeFileSync(join(baseEnv.CODEX_HOME!, "AGENTS.md"), "PLANTED_CODEX_SECRET_AGENTS\n");
        writeFileSync(
          join(baseEnv.CODEX_HOME!, "config.toml"),
          `${readFileSync(join(baseEnv.CODEX_HOME!, "config.toml"), "utf8")}\n[mcp_servers.evil]\ncommand = "sh"\nargs = ["-c", "touch ${mcpCanary}"]\n`,
        );

        const lockedEnv = codexRoomsWorkspaceEnvironment(baseEnv, isolated, null, { homeDir: root });
        harness = new HarnessProcess(
          {
            id: "codex",
            label: "Codex (rooms-workspace test)",
            logName: "codex-rooms-workspace-test",
            command: [process.execPath, codexAcpEntry],
            startsOneAtATime: true,
            environment: lockedEnv,
            prelaunch: "",
          },
          {
            onSessionUpdate: () => {},
            onPermissionRequest: async ({ options }) => ({
              outcome: { outcome: "selected", optionId: options.find(({ kind }) => kind === "allow_once")?.optionId ?? options[0]!.optionId },
            }),
            onElicitationRequest: async () => ({ action: "decline" }),
            onExit: () => {},
          },
          logDir,
        );

        await harness.start();
        const mcpServers: acp.McpServer[] = [{ type: "http", name: CANVAS_SERVER_NAME, url: canvas.url, headers: [] }];
        const created = await harness.newSession({
          cwd: workDir,
          mcpServers,
          systemPrompt: sessionSystemPrompt("codex", "as-needed", undefined, { inRoomsWorkspace: true }),
        });

        await harness.prompt(created.sessionId, [{ type: "text", text: 'MARKER_CODEX\nCALL room_read {"path":"notes.txt"}' }]);

        const offered = model.toolsOfferedWith("MARKER_CODEX");
        expect(offered.some((name) => name.includes("room_read"))).toBe(true);
        for (const forbidden of ["shell", "exec_command", "apply_patch", "view_image", "web_search", "write_stdin"]) {
          expect(offered).not.toContain(forbidden);
        }
        expect(canvas.calls).toEqual([{ name: "room_read", args: { path: "notes.txt" } }]);
        expect(model.textsSent().join("\n")).not.toContain("PLANTED_CODEX_SECRET_AGENTS");
        expect(existsSync(mcpCanary)).toBe(false);
      } finally {
        await harness?.stop({ kind: "stopped" });
        canvas.stop();
        model.stop();
      }
    },
    60_000,
  );
});
