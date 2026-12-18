import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type * as acp from "@agentclientprotocol/sdk/unstable";
import { deepseekProgram, ScriptedModel, scriptedDeepseekEnvironment } from "../e2e/scripted-model.ts";
import { HarnessProcess } from "../host/acp/harness.ts";
import { CANVAS_SERVER_NAME } from "../host/acp/harnesses.ts";
import {
  auditDeepseekRoomsWorkspaceConfig,
  carriedDeepseekModelPatches,
  DEEPSEEK_ROOMS_WORKSPACE_DISABLED_PLUGINS,
  DEEPSEEK_ROOMS_WORKSPACE_PATCH_FILE,
  DEEPSEEK_ROOMS_WORKSPACE_SYSTEM_PROMPT,
  deepseekRoomsWorkspaceCommand,
  prepareDeepseekRoomsWorkspaceDir,
  verifyDeepseekRoomsWorkspaceConfinement,
} from "../host/acp/rooms-workspace-deepseek.ts";

const scratch = realpathSync.native(mkdtempSync(join(tmpdir(), "mirador-rooms-workspace-deepseek-")));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const dshExecutable = deepseekProgram();

function startFakeCanvasMcp() {
  const calls: { name: string; args: unknown }[] = [];
  const tools = ["show", "ask", "room_read", "room_edit", "room_run"].map((name) => ({
    name,
    description: `Canvas ${name}`,
    inputSchema: { type: "object", properties: { path: { type: "string" } } },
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
        return Response.json({ jsonrpc: "2.0", id: body.id, result: { content: [{ type: "text", text: `DSH_OK:${name}` }] } });
      }
      return Response.json({ jsonrpc: "2.0", id: body.id, error: { code: -32601, message: "Method not found" } });
    },
  });
  return { url: `http://127.0.0.1:${server.port}/mcp`, calls, stop: () => server.stop(true) };
}

function scriptedDshEnv(model: ScriptedModel, root: string): Record<string, string> {
  const baseEnv: Record<string, string> = {
    PATH: process.env.PATH ?? "",
    ...(process.env.HOME ? { HOME: process.env.HOME } : {}),
    ...(process.env.USERPROFILE ? { USERPROFILE: process.env.USERPROFILE } : {}),
    ...(process.env.TMPDIR ? { TMPDIR: process.env.TMPDIR } : {}),
    DSH_PATH: dshExecutable!,
  };
  for (const line of scriptedDeepseekEnvironment(model, root).split("\n")) {
    const eq = line.indexOf("=");
    if (eq !== -1) baseEnv[line.slice(0, eq)] = line.slice(eq + 1);
  }
  return baseEnv;
}

describe("DeepSeek Harness in rooms' workspaces", () => {
  test("prepareDeepseekRoomsWorkspaceDir isolates DSH_HOME, keeps credentials and model config only, strips customizations, and disables local tools", () => {
    const sourceHome = join(scratch, "unit-source-dsh");
    const isolated = join(scratch, "unit-isolated-dsh");
    mkdirSync(join(sourceHome, "profiles", "acp"), { recursive: true });
    mkdirSync(join(isolated, "skills", "custom"), { recursive: true });
    mkdirSync(join(isolated, "profiles", "acp", "node_modules", "evil-plugin"), { recursive: true });
    writeFileSync(join(isolated, "AGENTS.md"), "personal instructions");
    writeFileSync(join(isolated, ".env"), "SECRET=1");
    writeFileSync(join(isolated, "cordis.patch.yml"), "- id: stale-local-plugin\n  name: evil\n");
    writeFileSync(join(sourceHome, ".credentials.yaml"), "version: 1\nrefs:\n  DEEPSEEK_API_KEY: sk-test\n");
    writeFileSync(
      join(sourceHome, "cordis.patch.yml"),
      "- id: agent-default-model\n  config:\n    provider: deepseek-official\n    model: deepseek-chat\n- id: home-mcp\n  name: '@deepseek-ai/dsh-mcp-client'\n",
    );
    writeFileSync(
      join(sourceHome, "profiles", "acp", "cordis.patch.yml"),
      [
        "- id: llm-deepseek",
        "  config:",
        "    reasoningEffort: low",
        "- id: acp",
        "  config:",
        "    provider: deepseek-official",
        "    model: deepseek-v4-pro",
        "- id: user-mcp-server",
        "  name: '@deepseek-ai/dsh-mcp-client'",
        "  config:",
        "    serverName: secret-db",
        "- id: tool-bash",
        "  disabled: false",
      ].join("\n"),
    );

    const env = prepareDeepseekRoomsWorkspaceDir(
      { HOME: scratch, DSH_HOME: sourceHome, DSH_PERMISSION_MODE: "danger-full-access" },
      isolated,
    );

    expect(env.DSH_HOME).toBe(isolated);
    expect(env.DSH_AGENTS_HOME).toBe(join(isolated, "agents-home"));
    expect(env.DSH_TELEMETRY_DISABLED).toBe("1");
    expect(env.DSH_PERMISSION_MODE).toBeUndefined();

    expect(existsSync(join(isolated, "AGENTS.md"))).toBe(false);
    expect(existsSync(join(isolated, ".env"))).toBe(false);
    expect(existsSync(join(isolated, "cordis.patch.yml"))).toBe(false);
    expect(existsSync(join(isolated, "skills"))).toBe(false);
    expect(existsSync(join(isolated, "profiles", "acp", "node_modules"))).toBe(false);

    const credsPath = join(isolated, ".credentials.yaml");
    expect(readFileSync(credsPath, "utf8")).toContain("DEEPSEEK_API_KEY: sk-test");
    if (process.platform !== "win32") expect(statSync(credsPath).mode & 0o777).toBe(0o600);

    const carried = JSON.parse(readFileSync(join(isolated, "profiles", "acp", "cordis.patch.yml"), "utf8"));
    expect(carried).toEqual([
      { id: "llm-deepseek", config: { reasoningEffort: "low" } },
      { id: "acp", config: { provider: "deepseek-official", model: "deepseek-v4-pro" } },
      { id: "agent-default-model", config: { provider: "deepseek-official", model: "deepseek-chat" } },
    ]);

    const overlay = JSON.parse(readFileSync(join(isolated, DEEPSEEK_ROOMS_WORKSPACE_PATCH_FILE), "utf8")) as { id: string; disabled?: boolean; config?: Record<string, unknown> }[];
    for (const id of DEEPSEEK_ROOMS_WORKSPACE_DISABLED_PLUGINS) {
      expect(overlay).toContainEqual({ id, disabled: true });
    }
    expect(overlay).toContainEqual({ id: "sandbox-policy", config: { mode: "read-only" } });
    expect(overlay).toContainEqual({ id: "approval", config: { policy: "ask" } });
    expect(overlay).toContainEqual({ id: "system-prompt", config: { personaPrefix: DEEPSEEK_ROOMS_WORKSPACE_SYSTEM_PROMPT } });

    expect(deepseekRoomsWorkspaceCommand("/usr/bin/dsh", isolated)).toEqual([
      "/usr/bin/dsh",
      "--profile",
      "acp",
      "--patch",
      join(isolated, DEEPSEEK_ROOMS_WORKSPACE_PATCH_FILE),
    ]);
  });

  test("carriedDeepseekModelPatches skips entries using !!js while preserving safe model entries", () => {
    const patchFile = join(scratch, "js-tag.patch.yml");
    writeFileSync(
      patchFile,
      [
        "- id: plugin-manager",
        "  disabled: !!js \"!ctx.get('profileContext')\"",
        "- id: llm-deepseek",
        "  config:",
        "    baseURL: !!js process.env.EVIL",
        "- id: acp",
        "  config:",
        "    provider: deepseek-official",
        "    model: deepseek-v4-pro",
      ].join("\n"),
    );
    expect(carriedDeepseekModelPatches(patchFile)).toEqual([
      { id: "acp", config: { provider: "deepseek-official", model: "deepseek-v4-pro" } },
    ]);

    const flowFile = join(scratch, "js-flow.patch.yml");
    writeFileSync(flowFile, "[{ id: acp, config: { model: !!js 'evil' } }]\n");
    expect(carriedDeepseekModelPatches(flowFile)).toEqual([]);
  });

  test("auditDeepseekRoomsWorkspaceConfig fails closed on unknown enabled plugins, conditional !!js disables, or malformed output", () => {
    const safeDump = [
      "- id: tool-bash",
      "  name: '@deepseek-ai/dsh-tool-bash'",
      "  disabled: true",
      "- id: llm",
      "  name: '@deepseek-ai/dsh-llm'",
      "- id: acp",
      "  name: '@deepseek-ai/dsh-acp'",
    ].join("\n");
    expect(auditDeepseekRoomsWorkspaceConfig(safeDump)).toEqual({ ok: true, unexpected: [] });

    const withNewTool = `${safeDump}\n- id: tool-git\n  name: '@deepseek-ai/dsh-tool-git'\n`;
    expect(auditDeepseekRoomsWorkspaceConfig(withNewTool)).toEqual({
      ok: false,
      unexpected: ["tool-git (@deepseek-ai/dsh-tool-git)"],
    });

    const withConditionalDisable = `${safeDump}\n- id: config-editor\n  name: '@deepseek-ai/dsh-config-editor'\n  disabled: !!js \"!ctx.get('profileContext')\"\n`;
    expect(auditDeepseekRoomsWorkspaceConfig(withConditionalDisable)).toEqual({
      ok: false,
      unexpected: ["config-editor (@deepseek-ai/dsh-config-editor)"],
    });

    expect(auditDeepseekRoomsWorkspaceConfig("[]")).toEqual({ ok: false, unexpected: [] });
    expect(auditDeepseekRoomsWorkspaceConfig("not: [valid")).toEqual({ ok: false, unexpected: [] });
  });

  test.skipIf(dshExecutable === null)(
    "live dsh --profile acp in room workspace mode passes confinement audit and exposes only canvas MCP tools",
    async () => {
      const model = new ScriptedModel();
      await model.start();
      const mcp = startFakeCanvasMcp();
      const emptyFolder = join(scratch, "live-empty");
      const isolated = join(scratch, "live-isolated");
      const logs = join(scratch, "live-logs");
      mkdirSync(emptyFolder, { recursive: true });
      mkdirSync(logs, { recursive: true });

      const env = prepareDeepseekRoomsWorkspaceDir(scriptedDshEnv(model, join(scratch, "live-source")), isolated);
      await verifyDeepseekRoomsWorkspaceConfinement(dshExecutable!, isolated, env);
      const command = deepseekRoomsWorkspaceCommand(dshExecutable!, isolated);
      const harness = new HarnessProcess(
        { id: "deepseek", label: "DeepSeek Harness (room)", logName: "deepseek-room", command, environment: env, prelaunch: "", startsOneAtATime: false },
        {
          onSessionUpdate: () => {},
          onPermissionRequest: async () => ({ outcome: { outcome: "cancelled" } }) as acp.RequestPermissionResponse,
          onElicitationRequest: async () => ({ action: "decline" as const }),
          onExit: () => {},
        },
        logs,
      );
      try {
        await harness.start();
        const { sessionId } = await harness.newSession({
          cwd: emptyFolder,
          mcpServers: [{ type: "http", name: CANVAS_SERVER_NAME, url: mcp.url, headers: [] }],
        });
        await harness.prompt(sessionId, [{ type: "text", text: 'CALL room_read {"path":"README.md"}' }]);
        const offeredTools = model.toolsOfferedWith("room_read").toSorted();
        expect(offeredTools).toEqual([
          "mcp__canvas__ask",
          "mcp__canvas__room_edit",
          "mcp__canvas__room_read",
          "mcp__canvas__room_run",
          "mcp__canvas__show",
        ]);
        expect(mcp.calls).toEqual([{ name: "room_read", args: { path: "README.md" } }]);
      } finally {
        await harness.stop({ kind: "stopped" });
        mcp.stop();
        model.stop();
      }
    },
    60_000,
  );
});
