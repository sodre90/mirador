import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AppDocuments } from "../host/apps/documents.ts";
import { loadPlugins } from "../host/apps/plugins.ts";
import { CanvasMcpEndpoints, type CanvasRequestFrom } from "../host/canvas/mcp.ts";
import { CanvasPlugins } from "../host/canvas/plugins.ts";
import type { CanvasService } from "../host/canvas/service.ts";
import { APP_TOOLS, PLUGIN_GUIDE_TOOL, USE_TOOL_TOOL } from "../host/canvas/tool-names.ts";
import type { ConversationService } from "../host/conversations.ts";
import type { Hub } from "../host/hub.ts";
import type { PluginCatalog } from "../host/plugin-catalog.ts";
import { WorkspaceSandboxes, type AgentTerminals, type WorkspaceConversations } from "../host/workspace-sandbox.ts";
import { HostProblemError } from "../shared/host-problems.ts";
import type { Profile } from "../shared/model.ts";
import { NO_SANDBOX, type SandboxSetting } from "../shared/sandbox.ts";
import { storeWithConversation } from "./canvas-plugin-host.ts";

const BOARD_FIXTURES = join(import.meta.dir, "fixtures", "canvas-plugins");
const APP_FIXTURES = join(import.meta.dir, "fixtures", "apps");
const SANDBOX_ON: SandboxSetting = { on: true, workFreely: true, allowsSharedKernel: false, network: "closed", alsoReaches: [], baseImage: null, setup: [], env: {}, keepsCaches: true };

const profile: Profile = {
  id: "p1",
  name: "Builder",
  harness: "claude",
  environment: "",
  prelaunch: "",
  model: null,
  mode: null,
  effort: null,
  bypassPermissions: false,
  askMode: "wait",
  color: null,
  pluginsOff: [],
  createdAt: 1,
};

async function workspaceSandboxHarness() {
  const dir = mkdtempSync(join(tmpdir(), "mirador-ws-sandbox-plugins-"));
  writeFileSync(join(dir, "count.counter"), JSON.stringify({ count: 0 }));
  const store = storeWithConversation();
  store.saveProfile(profile);
  const w1 = store.findWorkspace("w1")!;
  store.deleteWorkspace(w1.id);
  store.insertWorkspace({ id: "w1", name: "proj", path: dir, defaultLaunch: { harness: "claude", profileId: "p1" }, createdAt: 1 });
  const baseConversation = {
    workspaceId: "w1",
    harness: "claude" as const,
    profileId: "p1",
    titleSetByUser: false,
    askMode: "wait" as const,
    bypassPermissions: false,
    status: "idle" as const,
    statusDetail: null,
    openInTerminal: null,
    usageLimit: null,
    jobWaits: [],
    planUsageAlerts: [],
    asyncTasks: [],
    waitingFor: null,
    pendingRequest: null,
    lastWords: null,
    activity: null,
    configOptions: [],
    queuedMessages: [],
    contextUsage: null,
  };
  store.insertConversation({
    ...baseConversation,
    id: "c1",
    title: "Sandboxed",
    acpSessionId: "s1",
    inSandbox: true,
    createdAt: 1,
    updatedAt: 1,
  });
  store.insertConversation({
    ...baseConversation,
    id: "c-out",
    title: "Outside",
    acpSessionId: "s2",
    createdAt: 2,
    updatedAt: 2,
  });
  store.setWorkspaceSandbox("w1", SANDBOX_ON);

  const hub = {
    broadcast: () => {},
    publishToConversation: () => {},
    publishToRoom: () => {},
    publishToPluginWindows: () => {},
    publishToPluginTabs: () => {},
  } as unknown as Hub;

  const loadedCanvas = await loadPlugins(BOARD_FIXTURES);
  expect(loadedCanvas.problems).toEqual([]);
  const loadedApps = await loadPlugins(APP_FIXTURES);
  expect(loadedApps.problems).toEqual([]);

  const canvasPlugins = new CanvasPlugins(store, hub, loadedCanvas.canvases);
  const catalog = {
    all: [],
    notInstalled: () => [{ name: "neo-manuscript", title: "NeoManuscript", description: "LaTeX", recommendWhen: "writing papers", repo: "https://example.invalid/r", release: "1.0.0", commit: "a".repeat(40) }],
  } as unknown as PluginCatalog;
  canvasPlugins.offersFrom(catalog);

  const apps = new AppDocuments(store, loadedApps.apps, { openAppsChanged: () => {}, stateChanged: () => {} });

  const restarts: { ids: string[]; stopsTurn: boolean }[] = [];
  const conversationsStub: WorkspaceConversations = {
    startAfreshUnderNewSetup: (ids, { stopsTurn }) => void restarts.push({ ids, stopsTurn }),
    republishAll: () => {},
  };
  const terminalsStub: AgentTerminals = { closeAgentPrograms: () => {}, conversationsLeftSandbox: () => {} };
  const workspaceSandboxes = new WorkspaceSandboxes(store, hub, conversationsStub, terminalsStub);

  const endpoints = new CanvasMcpEndpoints({
    canvas: {} as CanvasService,
    conversations: { conversationOfSession: async () => "c1", latestTurnSeq: () => 1 } as unknown as ConversationService,
    assetsOrigin: "http://127.0.0.1:4601",
    apps,
    canvasPlugins,
    catalog,
    store,
  });

  workspaceSandboxes.hearPluginsChangedWith((workspaceId, removed) => {
    if (removed.length > 0) apps.forgetWorkspaceSandboxApps(workspaceId, removed);
    endpoints.toolsChangedForWorkspaceSandbox(workspaceId);
  });

  const mcpRequest = async (from: CanvasRequestFrom, conversationId: string, method: string, params: Record<string, unknown> = {}) => {
    const request = new Request(`http://127.0.0.1/mcp/${conversationId}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", "MCP-Protocol-Version": "2025-11-25" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    const response = await (from === "sandbox" ? endpoints.handleFromSandbox(conversationId, request) : endpoints.handle(conversationId, request));
    const body = await response.text();
    const payload = body
      .split("\n")
      .find((line) => line.startsWith("data: "))
      ?.slice("data: ".length);
    return JSON.parse(payload ?? body);
  };

  const toolNames = async (from: CanvasRequestFrom, conversationId = "c1") =>
    ((await mcpRequest(from, conversationId, "tools/list")).result.tools as { name: string }[]).map(({ name }) => name).sort();

  const callTool = async (name: string, args: object, from: CanvasRequestFrom = "sandbox", conversationId = "c1") => {
    const { result } = await mcpRequest(from, conversationId, "tools/call", { name, arguments: args });
    return { text: result.content[0].text as string, isError: result.isError === true };
  };

  const cleanUp = () => {
    apps.stop();
    rmSync(dir, { recursive: true, force: true });
  };

  return { store, canvasPlugins, apps, workspaceSandboxes, restarts, toolNames, callTool, cleanUp };
}

describe("workspace sandbox plugin opt-in", () => {
  test("by default, a sandboxed workspace exposes only show and ask, with no plugin guidance or plugin_install", async () => {
    const h = await workspaceSandboxHarness();
    try {
      expect(await h.toolNames("sandbox")).toEqual(["ask", "show"]);
      expect(await h.toolNames("this-computer")).toEqual(["ask", "show"]);
      expect(h.canvasPlugins.guidanceFor("c1")).toEqual({ toolNames: [], instructions: [], often: [] });

      // A conversation outside the sandbox still gets the full unsandboxed toolset.
      expect(await h.toolNames("this-computer", "c-out")).toEqual(expect.arrayContaining(["when_done", "show_card", "app_open", "plugin_install"]));
    } finally {
      h.cleanUp();
    }
  });

  test("opting in a canvas plugin exposes its tools and guidance without host tools or plugin_install, and honours profile pluginsOff", async () => {
    const h = await workspaceSandboxHarness();
    try {
      h.workspaceSandboxes.setPlugins("w1", ["board", "board", " "]);
      expect(h.store.findWorkspace("w1")?.sandboxPlugins).toEqual(["board"]);
      expect(h.restarts).toEqual([{ ids: ["c1"], stopsTurn: false }]);

      const expected = ["ask", "change_verdict", "finish_step", "hand_over", "pin_card", "show", "show_card", "show_report", "track_steps", USE_TOOL_TOOL].sort();
      expect(await h.toolNames("sandbox")).toEqual(expected);
      expect(await h.toolNames("this-computer")).toEqual(expected);
      expect(h.canvasPlugins.guidanceFor("c1").toolNames).not.toContain("plugin_install");
      expect(h.canvasPlugins.guidanceFor("c1").toolNames).toContain("show_card");

      const published = await h.callTool("show_card", { title: "Review", text: "Looks good" });
      expect(published.isError).toBe(false);
      expect(published.text).toMatch(/^Shown as /);

      // Turning the plugin off on the profile hides it in the sandbox too.
      h.store.saveProfile({ ...profile, pluginsOff: ["board"] });
      expect(await h.toolNames("sandbox")).toEqual(["ask", "show"]);
    } finally {
      h.cleanUp();
    }
  });

  test("turning a plugin off in the sandbox stops turns in sandboxed conversations and leaves conversations outside untouched", async () => {
    const h = await workspaceSandboxHarness();
    try {
      h.workspaceSandboxes.setPlugins("w1", ["board"]);
      h.restarts.length = 0;

      h.workspaceSandboxes.setPlugins("w1", []);
      expect(h.restarts).toEqual([{ ids: ["c1"], stopsTurn: true }]);
      expect(await h.toolNames("sandbox")).toEqual(["ask", "show"]);
    } finally {
      h.cleanUp();
    }
  });

  test("late sandbox requests after moving outside or turning the sandbox off never receive opted-in plugins", async () => {
    const h = await workspaceSandboxHarness();
    try {
      h.workspaceSandboxes.setPlugins("w1", ["board"]);
      expect(await h.toolNames("sandbox", "c1")).toContain("show_card");

      // A conversation outside the sandbox gets show/ask alone over the sandbox socket.
      expect(await h.toolNames("sandbox", "c-out")).toEqual(["ask", "show"]);

      // Turning the workspace switch off while c1 stays in the sandbox keeps opted-in plugins for c1.
      h.store.setWorkspaceSandbox("w1", NO_SANDBOX);
      expect(await h.toolNames("sandbox", "c1")).toContain("show_card");

      // Once c1 leaves the sandbox, late VM calls get show/ask alone even though sandboxPlugins is remembered.
      h.store.setInSandbox(["c1"], false);
      expect(await h.toolNames("sandbox", "c1")).toEqual(["ask", "show"]);
      expect(h.store.findWorkspace("w1")?.sandboxPlugins).toEqual(["board"]);
    } finally {
      h.cleanUp();
    }
  });

  test("opting in an app plugin exposes app tools, refuses non-opted-in apps, and forgets open sandbox apps when turned off", async () => {
    const h = await workspaceSandboxHarness();
    try {
      // Refused before opt-in.
      await expect(h.apps.open("c1", "counter", "count.counter")).rejects.toThrow("Counter isn't enabled in this sandbox.");

      // Outside conversation can open it without opt-in.
      await h.apps.open("c-out", "counter", "count.counter");

      h.workspaceSandboxes.setPlugins("w1", ["counter"]);
      expect(await h.toolNames("sandbox")).toEqual(["ask", "show", ...APP_TOOLS, PLUGIN_GUIDE_TOOL].sort());

      const opened = await h.callTool("app_open", { app: "counter", file: "count.counter" });
      expect(opened.isError).toBe(false);
      expect(opened.text).toContain("Counter is open on count.counter");
      expect(h.apps.openApps().filter(({ conversationId }) => conversationId === "c1")).toHaveLength(1);

      // Turning counter off drops the sandboxed conversation's open app, leaving the outside conversation's open.
      h.workspaceSandboxes.setPlugins("w1", []);
      expect(await h.toolNames("sandbox")).toEqual(["ask", "show"]);
      expect(h.apps.openApps().filter(({ conversationId }) => conversationId === "c1")).toHaveLength(0);
      expect(h.apps.openApps().filter(({ conversationId }) => conversationId === "c-out")).toHaveLength(1);
    } finally {
      h.cleanUp();
    }
  });

  test("running a slash command for a plugin not opted into the sandbox fails with plugin-off-for-sandbox", async () => {
    const h = await workspaceSandboxHarness();
    try {
      let caught: unknown;
      try {
        await h.canvasPlugins.runCommand("c1", "board:show_card", "");
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(HostProblemError);
      expect((caught as HostProblemError).problem).toEqual({ code: "plugin-off-for-sandbox", plugin: "Board" });
    } finally {
      h.cleanUp();
    }
  });
});
