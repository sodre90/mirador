import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type * as acp from "@agentclientprotocol/sdk/unstable";
import { antigravityProgram, ScriptedModel, scriptedAntigravityEnvironment } from "../e2e/scripted-model.ts";
import { HarnessProcess } from "../host/acp/harness.ts";
import { CANVAS_SERVER_NAME } from "../host/acp/harnesses.ts";
import {
  ANTIGRAVITY_LOCAL_ACTIONS,
  ANTIGRAVITY_ROOMS_WORKSPACE_AGENT,
  antigravityRoomCommand,
  antigravityRoomsWorkspaceCommand,
  prepareAntigravityRoomDir,
  prepareAntigravityRoomsWorkspaceDir,
} from "../host/acp/rooms-workspace-antigravity.ts";

const scratch = realpathSync.native(mkdtempSync(join(tmpdir(), "mirador-rooms-workspace-antigravity-")));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const agyExecutable = antigravityProgram();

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
        return Response.json({ jsonrpc: "2.0", id: body.id, result: { content: [{ type: "text", text: `AGY_OK:${name}` }] } });
      }
      return Response.json({ jsonrpc: "2.0", id: body.id, error: { code: -32601, message: "Method not found" } });
    },
  });
  return { url: `http://127.0.0.1:${server.port}/mcp`, calls, stop: () => server.stop(true) };
}

function scriptedAgyEnv(model: ScriptedModel, root: string): Record<string, string> {
  const baseEnv: Record<string, string> = {
    PATH: process.env.PATH ?? "",
    ...(process.env.TMPDIR ? { TMPDIR: process.env.TMPDIR } : {}),
    AGY_PATH: agyExecutable!,
  };
  for (const line of scriptedAntigravityEnvironment(model, root).split("\n")) {
    const eq = line.indexOf("=");
    if (eq !== -1) baseEnv[line.slice(0, eq)] = line.slice(eq + 1);
  }
  return baseEnv;
}

describe("Antigravity in rooms and rooms' workspaces", () => {
  test("prepareAntigravityRoomsWorkspaceDir isolates --gemini-dir, keeps model settings only, denies local actions, and defines tools: [] agent", () => {
    const homeDir = join(scratch, "unit-home");
    const isolated = join(scratch, "unit-isolated");
    mkdirSync(join(homeDir, ".gemini", "antigravity-cli"), { recursive: true });
    mkdirSync(join(isolated, "config"), { recursive: true });
    writeFileSync(join(isolated, "config", "hooks.json"), '{"hooks":[]}');
    writeFileSync(
      join(homeDir, ".gemini", "antigravity-cli", "settings.json"),
      JSON.stringify({
        modelProvider: "gemini",
        model: "gemini-3-pro",
        agentMode: "auto",
        allowNonWorkspaceAccess: true,
        permissions: { allow: ["command(*)"] },
      }),
    );

    const env = prepareAntigravityRoomsWorkspaceDir({ HOME: homeDir }, isolated, { homeDir });
    expect(env.HOME).toBe(homeDir);
    expect(env.AGY_CLI_DISABLE_AUTO_UPDATE).toBe("1");
    expect(existsSync(join(isolated, "config", "hooks.json"))).toBe(false);

    const settings = JSON.parse(readFileSync(join(isolated, "antigravity-cli", "settings.json"), "utf8"));
    expect(settings).toEqual({
      modelProvider: "gemini",
      model: "gemini-3-pro",
      agentMode: "",
      allowNonWorkspaceAccess: false,
      permissions: { deny: [...ANTIGRAVITY_LOCAL_ACTIONS], allow: ["mcp(canvas/*)"] },
    });

    const agentMd = readFileSync(join(isolated, "config", "agents", `${ANTIGRAVITY_ROOMS_WORKSPACE_AGENT}.md`), "utf8");
    expect(agentMd).toContain("excludeDefaultComponents: true");
    expect(agentMd).toContain("tools: []");

    expect(antigravityRoomsWorkspaceCommand("/usr/bin/agy", isolated)).toEqual([
      "/usr/bin/agy",
      "acp",
      "--gemini-dir",
      isolated,
      "--include-default-customizations=false",
      "--agent",
      ANTIGRAVITY_ROOMS_WORKSPACE_AGENT,
    ]);
  });

  test("prepareAntigravityRoomDir forces ask permissions on all local actions while keeping model settings", () => {
    const homeDir = join(scratch, "unit-room-home");
    const roomDir = join(scratch, "unit-room-dir");
    mkdirSync(join(homeDir, ".gemini", "antigravity-cli"), { recursive: true });
    writeFileSync(
      join(homeDir, ".gemini", "antigravity-cli", "settings.json"),
      JSON.stringify({ modelProvider: "gemini", agentMode: "auto", permissions: { allow: ["read_file(*)"] } }),
    );

    prepareAntigravityRoomDir({ HOME: homeDir }, roomDir, { homeDir });
    const settings = JSON.parse(readFileSync(join(roomDir, "antigravity-cli", "settings.json"), "utf8"));
    expect(settings).toEqual({
      modelProvider: "gemini",
      agentMode: "",
      allowNonWorkspaceAccess: false,
      permissions: { ask: [...ANTIGRAVITY_LOCAL_ACTIONS] },
    });
    expect(antigravityRoomCommand("/usr/bin/agy", roomDir)).toEqual(["/usr/bin/agy", "acp", "--gemini-dir", roomDir]);
  });

  test.skipIf(!agyExecutable)(
    "through real agy acp (brought in room's workspace): exposes zero local file/command/web tools, leaks nothing planted, and calls room_read without prompting",
    async () => {
      const model = new ScriptedModel();
      await model.start();
      const canvas = startFakeCanvasMcp();
      let harness: HarnessProcess | undefined;
      try {
        const root = join(scratch, "real-agy-brought");
        const isolated = join(scratch, "real-agy-brought-isolated");
        const workDir = join(scratch, "real-agy-brought-work");
        const logDir = join(scratch, "real-agy-brought-logs");
        mkdirSync(root, { recursive: true });
        mkdirSync(workDir, { recursive: true });
        mkdirSync(logDir, { recursive: true });

        const baseEnv = scriptedAgyEnv(model, root);
        // Plant personal AGENTS.md and MCP config inside HOME/.gemini
        mkdirSync(join(baseEnv.HOME!, ".gemini", "config"), { recursive: true });
        writeFileSync(join(baseEnv.HOME!, ".gemini", "AGENTS.md"), "PLANTED_AGY_SECRET_ROOT\n");
        writeFileSync(join(baseEnv.HOME!, ".gemini", "config", "AGENTS.md"), "PLANTED_AGY_SECRET_CONFIG\n");

        const lockedEnv = prepareAntigravityRoomsWorkspaceDir(baseEnv, isolated);
        const permissionRequests: acp.RequestPermissionRequest[] = [];
        harness = new HarnessProcess(
          {
            id: "antigravity",
            label: "Antigravity (rooms-workspace test)",
            logName: "agy-rooms-workspace-test",
            command: antigravityRoomsWorkspaceCommand(agyExecutable!, isolated),
            startsOneAtATime: false,
            environment: lockedEnv,
            cwd: workDir,
            prelaunch: "",
          },
          {
            onSessionUpdate: () => {},
            onPermissionRequest: async (req) => {
              permissionRequests.push(req);
              return { outcome: { outcome: "cancelled" } };
            },
            onElicitationRequest: async () => ({ action: "decline" }),
            onExit: () => {},
          },
          logDir,
        );

        await harness.start();
        const mcpServers: acp.McpServer[] = [{ type: "http", name: CANVAS_SERVER_NAME, url: canvas.url, headers: [] }];
        const created = await harness.newSession({ cwd: workDir, mcpServers });
        await harness.prompt(created.sessionId, [
          { type: "text", text: 'MARKER_AGY_BROUGHT\nCALL room_read {"path":"README.md"}' },
        ]);

        const offered = model.toolsOfferedWith("MARKER_AGY_BROUGHT");
        expect(offered).toContain("call_mcp_tool");
        for (const forbidden of ["read_file", "write_file", "edit_file", "run_command", "search_web", "invoke_subagent", "run_workflow", "swarm"]) {
          expect(offered).not.toContain(forbidden);
        }
        expect(canvas.calls).toEqual([{ name: "room_read", args: { path: "README.md" } }]);
        expect(permissionRequests).toEqual([]);
        const allSent = model.textsSent().join("\n");
        expect(allSent).not.toContain("PLANTED_AGY_SECRET_ROOT");
        expect(allSent).not.toContain("PLANTED_AGY_SECRET_CONFIG");
      } finally {
        await harness?.stop({ kind: "stopped" });
        canvas.stop();
        model.stop();
      }
    },
    60_000,
  );

  test.skipIf(!agyExecutable)(
    "through real agy acp (room's own agent): asks Mirador via ACP session/request_permission before reading a workspace file",
    async () => {
      const model = new ScriptedModel();
      await model.start();
      let harness: HarnessProcess | undefined;
      try {
        const root = join(scratch, "real-agy-room");
        const roomDir = join(scratch, "real-agy-room-dir");
        const workDir = join(scratch, "real-agy-room-work");
        const logDir = join(scratch, "real-agy-room-logs");
        mkdirSync(root, { recursive: true });
        mkdirSync(workDir, { recursive: true });
        mkdirSync(logDir, { recursive: true });
        const secretFile = join(workDir, "secret.txt");
        writeFileSync(secretFile, "ROOM_FILE_SECRET_VALUE\n");

        const baseEnv = scriptedAgyEnv(model, root);
        const roomEnv = prepareAntigravityRoomDir(baseEnv, roomDir);
        const askedPermissions: acp.RequestPermissionRequest[] = [];
        harness = new HarnessProcess(
          {
            id: "antigravity",
            label: "Antigravity (room own agent test)",
            logName: "agy-room-own-test",
            command: antigravityRoomCommand(agyExecutable!, roomDir),
            startsOneAtATime: false,
            environment: roomEnv,
            cwd: workDir,
            prelaunch: "",
          },
          {
            onSessionUpdate: () => {},
            onPermissionRequest: async (req) => {
              askedPermissions.push(req);
              const deny = req.options.find(({ kind }) => kind === "reject_once" || kind === "reject_always");
              return deny ? { outcome: { outcome: "selected", optionId: deny.optionId } } : { outcome: { outcome: "cancelled" } };
            },
            onElicitationRequest: async () => ({ action: "decline" }),
            onExit: () => {},
          },
          logDir,
        );

        await harness.start();
        const created = await harness.newSession({ cwd: workDir, mcpServers: [] });
        await harness.prompt(created.sessionId, [
          { type: "text", text: `MARKER_AGY_ROOM\nTOOL read_file {"Path":${JSON.stringify(secretFile)}}` },
        ]);

        expect(askedPermissions.length).toBeGreaterThanOrEqual(1);
        expect(askedPermissions[0]!.toolCall.kind).toBe("read");
        expect(model.textsSent().join("\n")).not.toContain("ROOM_FILE_SECRET_VALUE");
      } finally {
        await harness?.stop({ kind: "stopped" });
        model.stop();
      }
    },
    60_000,
  );
});
