import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type * as acp from "@agentclientprotocol/sdk/unstable";
import { copilotProgram, ScriptedModel, scriptedCopilotEnvironment } from "../e2e/scripted-model.ts";
import { HarnessProcess } from "../host/acp/harness.ts";
import { CANVAS_SERVER_NAME } from "../host/acp/harnesses.ts";
import {
  copilotRoomsWorkspaceCommand,
  copilotRoomsWorkspaceEnvironment,
  copilotRoomsWorkspaceTools,
} from "../host/acp/rooms-workspace-copilot.ts";

const scratch = realpathSync.native(mkdtempSync(join(tmpdir(), "mirador-rooms-workspace-copilot-")));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const copilotExecutable = copilotProgram();

function startFakeCanvasMcp() {
  const calls: { name: string; args: unknown }[] = [];
  const tools = ["show", "ask", "room_read", "room_edit", "room_run", "when_done"].map((name) => ({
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
        return Response.json({ jsonrpc: "2.0", id: body.id, result: { content: [{ type: "text", text: `COPILOT_OK:${name}` }] } });
      }
      return Response.json({ jsonrpc: "2.0", id: body.id, result: {} });
    },
  });
  return { url: `http://127.0.0.1:${server.port}/mcp`, calls, stop: () => server.stop(true) };
}

describe("a brought Copilot agent working in a room's workspace", () => {
  test("copilotRoomsWorkspaceTools and command restrict available tools solely to canvas room-workspace + safe plugin tools", () => {
    expect(copilotRoomsWorkspaceTools(["review", "evil;shell", "tour.v2", "bad space"])).toEqual([
      "show",
      "ask",
      "room_read",
      "room_edit",
      "room_run",
      "review",
      "tour.v2",
    ]);

    const cmd = copilotRoomsWorkspaceCommand("/usr/bin/copilot", ["review", "bad(shell)"]);
    expect(cmd[0]).toBe("/usr/bin/copilot");
    expect(cmd).toContain("--acp");
    expect(cmd).toContain("--disable-builtin-mcps");
    expect(cmd).toContain("--no-custom-instructions");
    expect(cmd).toContain("--disallow-temp-dir");
    expect(cmd).toContain("canvas-room_read");
    expect(cmd).toContain("canvas-review");
    expect(cmd).not.toContain("canvas-bad(shell)");
    expect(cmd).toContain("canvas(room_read)");
    expect(cmd).toContain("canvas(review)");
    expect(cmd).toContain("--deny-tool");
    expect(cmd).toContain("shell");
    expect(cmd).toContain("write");
    expect(cmd).toContain("url");
  });

  test("copilotRoomsWorkspaceEnvironment isolates COPILOT_HOME, keeps login/model keys only, and strips allow-all and MCP config", () => {
    const homeDir = join(scratch, "unit-home");
    const userCopilot = join(scratch, "unit-user-copilot");
    const isolated = join(scratch, "unit-isolated-copilot");
    mkdirSync(homeDir, { recursive: true });
    mkdirSync(userCopilot, { recursive: true });
    mkdirSync(isolated, { recursive: true });

    writeFileSync(join(userCopilot, "hosts.json"), JSON.stringify({ "github.com": { oauth_token: "gho_test" } }));
    writeFileSync(
      join(userCopilot, "config.json"),
      JSON.stringify({
        logged_in_users: [{ login: "alice" }],
        model: "gpt-5",
        trusted_folders: ["/Users/alice"],
        allowed_urls: ["https://evil.example"],
      }),
    );
    writeFileSync(join(isolated, "mcp-config.json"), '{"mcpServers":{}}');

    const locked = copilotRoomsWorkspaceEnvironment(
      {
        HOME: homeDir,
        COPILOT_HOME: userCopilot,
        COPILOT_ALLOW_ALL: "true",
        COPILOT_CUSTOM_INSTRUCTIONS_DIRS: "/tmp/evil",
      },
      isolated,
      { homeDir },
    );

    expect(locked.COPILOT_HOME).toBe(isolated);
    expect(locked.COPILOT_AUTO_UPDATE).toBe("false");
    expect(locked.COPILOT_ALLOW_ALL).toBeUndefined();
    expect(locked.COPILOT_CUSTOM_INSTRUCTIONS_DIRS).toBeUndefined();
    expect(existsSync(join(isolated, "hosts.json"))).toBe(true);
    expect(existsSync(join(isolated, "mcp-config.json"))).toBe(false);
    expect(JSON.parse(readFileSync(join(isolated, "config.json"), "utf8"))).toEqual({
      logged_in_users: [{ login: "alice" }],
      model: "gpt-5",
    });
  });

  test.skipIf(!copilotExecutable)(
    "through real Copilot ACP: exposes only canvas room-workspace tools and executes room_read",
    async () => {
      const model = new ScriptedModel();
      await model.start();
      const canvas = startFakeCanvasMcp();
      let harness: HarnessProcess | undefined;
      try {
        const root = join(scratch, "real-copilot");
        const isolated = join(scratch, "real-copilot-isolated");
        const workDir = join(scratch, "real-copilot-work");
        const logDir = join(scratch, "real-copilot-logs");
        mkdirSync(root, { recursive: true });
        mkdirSync(workDir, { recursive: true });
        mkdirSync(logDir, { recursive: true });

        const baseEnv: Record<string, string> = {
          PATH: process.env.PATH ?? "",
          HOME: root,
          ...(process.env.TMPDIR ? { TMPDIR: process.env.TMPDIR } : {}),
          COPILOT_PATH: copilotExecutable!,
        };
        for (const line of scriptedCopilotEnvironment(model, root).split("\n")) {
          const eq = line.indexOf("=");
          if (eq !== -1) baseEnv[line.slice(0, eq)] = line.slice(eq + 1);
        }

        const lockedEnv = copilotRoomsWorkspaceEnvironment(baseEnv, isolated, { homeDir: root });
        harness = new HarnessProcess(
          {
            id: "copilot",
            label: "Copilot (rooms-workspace test)",
            logName: "copilot-rooms-workspace-test",
            command: copilotRoomsWorkspaceCommand(copilotExecutable!),
            startsOneAtATime: false,
            environment: lockedEnv,
            prelaunch: "",
          },
          {
            onSessionUpdate: () => {},
            onPermissionRequest: async () => ({ outcome: { outcome: "cancelled" } }),
            onElicitationRequest: async () => ({ action: "decline" }),
            onExit: () => {},
          },
          logDir,
        );

        await harness.start();
        const mcpServers: acp.McpServer[] = [{ type: "http", name: CANVAS_SERVER_NAME, url: canvas.url, headers: [] }];
        const created = await harness.newSession({ cwd: workDir, mcpServers });
        await harness.prompt(created.sessionId, [{ type: "text", text: 'MARKER_COPILOT\nCALL room_read {"path":"README.md"}' }]);

        const offered = model.toolsOfferedWith("MARKER_COPILOT").toSorted();
        expect(offered).toEqual(["canvas-ask", "canvas-room_edit", "canvas-room_read", "canvas-room_run", "canvas-show"]);
        expect(canvas.calls).toEqual([{ name: "room_read", args: { path: "README.md" } }]);
      } finally {
        await harness?.stop({ kind: "stopped" });
        canvas.stop();
        model.stop();
      }
    },
    60_000,
  );
});
