import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AppDocuments } from "../host/apps/documents.ts";
import { loadPlugins } from "../host/apps/plugins.ts";
import { CanvasMcpEndpoints } from "../host/canvas/mcp.ts";
import { CanvasPlugins } from "../host/canvas/plugins.ts";
import type { CanvasService } from "../host/canvas/service.ts";
import { APP_TOOLS, PLUGIN_GUIDE_TOOL, USE_TOOL_TOOL } from "../host/canvas/tool-names.ts";
import type { ConversationService } from "../host/conversations.ts";
import type { Hub } from "../host/hub.ts";
import type { PluginCatalog } from "../host/plugin-catalog.ts";
import { Store } from "../host/store.ts";
import {
  isWorkspacePluginDefault,
  pluginEnabledInWorkspace,
  pluginNamesIn,
  withWorkspacePluginTurned,
  workspacePluginsIn,
  workspacePluginsOff,
} from "../shared/apps.ts";
import { HostProblemError } from "../shared/host-problems.ts";
import type { Profile } from "../shared/model.ts";
import type { ServerMessage } from "../shared/protocol.ts";
import { type SandboxSetting } from "../shared/sandbox.ts";
import { readSettingsFile } from "../host/settings-file/read-settings-file.ts";
import { aStore, bringInAll, exportOf, importInto, textOf } from "./settings-move.ts";

const BOARD_FIXTURES = join(import.meta.dir, "fixtures", "canvas-plugins");
const TALLY_FIXTURES = join(import.meta.dir, "fixtures", "workspace-tab-plugins");
const METER_FIXTURES = join(import.meta.dir, "fixtures", "statusline-plugins");
const APP_FIXTURES = join(import.meta.dir, "fixtures", "apps");
const SANDBOX_ON: SandboxSetting = {
  on: true,
  workFreely: true,
  allowsSharedKernel: false,
  network: "closed",
  alsoReaches: [],
  baseImage: null,
  setup: [],
  env: {},
  keepsCaches: true,
};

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
  pluginSettings: { meter: { metered: "on", url: "https://meter.test" } },
  createdAt: 1,
};

describe("workspace plugin shared helpers", () => {
  test("validates defaults, names, and override maps cleanly", () => {
    expect(isWorkspacePluginDefault("every")).toBe(true);
    expect(isWorkspacePluginDefault("chosen")).toBe(true);
    expect(isWorkspacePluginDefault("never")).toBe(false);

    expect(pluginNamesIn(["stage", " ", "", "board", "stage", 42])).toEqual(["board", "stage"]);
    expect(pluginNamesIn("not-an-array")).toEqual([]);

    expect(workspacePluginsIn({ stage: true, board: false, "": true, bad: "yes" })).toEqual({ stage: true, board: false });
    expect(workspacePluginsIn(null)).toEqual({});
    expect(workspacePluginsIn(["stage"])).toEqual({});
  });

  test("computes enablement, disabled list, and tidy override updates", () => {
    const chosenOnly = ["stage"];
    expect(pluginEnabledInWorkspace("board", { plugins: {} }, chosenOnly)).toBe(true);
    expect(pluginEnabledInWorkspace("stage", { plugins: {} }, chosenOnly)).toBe(false);
    expect(pluginEnabledInWorkspace("board", { plugins: { board: false } }, chosenOnly)).toBe(false);
    expect(pluginEnabledInWorkspace("stage", { plugins: { stage: true } }, chosenOnly)).toBe(true);

    expect(workspacePluginsOff({ plugins: { board: false } }, chosenOnly, ["stage", "board", "counter"])).toEqual(["board", "stage"]);
    expect(workspacePluginsOff({ plugins: { stage: true } }, chosenOnly, ["stage", "board", "counter"])).toEqual([]);

    // Setting a plugin to its global default deletes the redundant override key.
    expect(withWorkspacePluginTurned({}, "board", false, chosenOnly)).toEqual({ board: false });
    expect(withWorkspacePluginTurned({ board: false }, "board", true, chosenOnly)).toEqual({});
    expect(withWorkspacePluginTurned({}, "stage", true, chosenOnly)).toEqual({ stage: true });
    expect(withWorkspacePluginTurned({ stage: true }, "stage", false, chosenOnly)).toEqual({});
    expect(withWorkspacePluginTurned({ board: false, stage: true }, "stage", null, chosenOnly)).toEqual({ board: false });
  });
});

async function workspacePluginHarness() {
  const dir = mkdtempSync(join(tmpdir(), "mirador-ws-plugins-"));
  const wsOneDir = join(dir, "ws-one");
  const wsTwoDir = join(dir, "ws-two");
  const dbPath = join(dir, "state.sqlite");
  writeFileSync(join(dir, "placeholder"), "");
  Bun.spawnSync(["mkdir", "-p", wsOneDir, wsTwoDir]);
  writeFileSync(join(wsOneDir, "count.counter"), JSON.stringify({ count: 0 }));
  writeFileSync(join(wsTwoDir, "count.counter"), JSON.stringify({ count: 0 }));

  const store = new Store(dbPath);
  store.saveProfile(profile);
  store.insertWorkspace({ id: "w1", name: "alpha", path: wsOneDir, defaultLaunch: { harness: "claude", profileId: "p1" }, createdAt: 1 });
  store.insertWorkspace({ id: "w2", name: "beta", path: wsTwoDir, defaultLaunch: { harness: "claude", profileId: "p1" }, createdAt: 2 });

  const baseConversation = {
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
    asyncTasks: [],
    waitingFor: null,
    pendingRequest: null,
    lastWords: null,
    activity: null,
    configOptions: [],
    queuedMessages: [],
    contextUsage: null,
  };
  store.insertConversation({ ...baseConversation, id: "c1", workspaceId: "w1", title: "Alpha chat", acpSessionId: "s1", createdAt: 1, updatedAt: 1 });
  store.insertConversation({ ...baseConversation, id: "c2", workspaceId: "w2", title: "Beta chat", acpSessionId: "s2", createdAt: 2, updatedAt: 2 });
  store.insertConversation({ ...baseConversation, id: "c1-sb", workspaceId: "w1", title: "Alpha sandbox", acpSessionId: "s3", inSandbox: true, createdAt: 3, updatedAt: 3 });

  const publishedTabStates: { workspaceId: string; message: ServerMessage }[] = [];
  const hub = {
    broadcast: () => {},
    publishToConversation: () => {},
    publishToRoom: () => {},
    publishToPluginWindows: () => {},
    publishToPluginTabs: (workspaceId: string, message: ServerMessage) => {
      publishedTabStates.push({ workspaceId, message });
    },
  } as unknown as Hub;

  const [loadedBoard, loadedTally, loadedMeter, loadedApps] = await Promise.all([
    loadPlugins(BOARD_FIXTURES),
    loadPlugins(TALLY_FIXTURES),
    loadPlugins(METER_FIXTURES),
    loadPlugins(APP_FIXTURES),
  ]);
  expect(loadedBoard.problems).toEqual([]);
  expect(loadedTally.problems).toEqual([]);
  expect(loadedMeter.problems).toEqual([]);
  expect(loadedApps.problems).toEqual([]);

  const canvasPlugins = new CanvasPlugins(store, hub, [...loadedBoard.canvases, ...loadedTally.canvases, ...loadedMeter.canvases]);
  const catalog = { all: [], notInstalled: () => [] } as unknown as PluginCatalog;
  canvasPlugins.offersFrom(catalog);

  const apps = new AppDocuments(store, loadedApps.apps, { openAppsChanged: () => {}, stateChanged: () => {} });
  const endpoints = new CanvasMcpEndpoints({
    canvas: {} as CanvasService,
    conversations: { conversationOfSession: async () => "c1", latestTurnSeq: () => 1 } as unknown as ConversationService,
    assetsOrigin: "http://127.0.0.1:4601",
    apps,
    canvasPlugins,
    catalog,
    store,
  });

  const mcpRequest = async (conversationId: string, method: string, params: Record<string, unknown> = {}) => {
    const request = new Request(`http://127.0.0.1/mcp/${conversationId}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", "MCP-Protocol-Version": "2025-11-25" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    const response = await endpoints.handle(conversationId, request);
    const body = await response.text();
    const payload = body
      .split("\n")
      .find((line) => line.startsWith("data: "))
      ?.slice("data: ".length);
    return JSON.parse(payload ?? body);
  };

  const toolNames = async (conversationId: string) =>
    ((await mcpRequest(conversationId, "tools/list")).result.tools as { name: string }[]).map(({ name }) => name).sort();

  const cleanUp = () => {
    apps.stop();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  };

  return { store, dbPath, canvasPlugins, apps, endpoints, publishedTabStates, toolNames, mcpRequest, cleanUp };
}

describe("per-workspace plugin gating", () => {
  test("persists workspace overrides and global chosen-only defaults across store reopen", async () => {
    const h = await workspacePluginHarness();
    try {
      expect(h.store.findWorkspace("w1")?.plugins).toEqual({});
      expect(h.store.pluginsChosenOnly()).toEqual([]);

      h.store.setWorkspacePlugins("w1", { board: false, tally: true });
      h.store.setPluginsChosenOnly(["tally", "board", "tally"]);
      expect(h.store.findWorkspace("w1")?.plugins).toEqual({ board: false, tally: true });
      expect(h.store.pluginsChosenOnly()).toEqual(["board", "tally"]);

      const reopened = new Store(h.dbPath);
      try {
        expect(reopened.findWorkspace("w1")?.plugins).toEqual({ board: false, tally: true });
        expect(reopened.pluginsChosenOnly()).toEqual(["board", "tally"]);
      } finally {
        reopened.close();
      }
    } finally {
      h.cleanUp();
    }
  });

  test("disabling canvas, workspace-tab, and app plugins in one workspace gates tools, tabs, slash commands, and apps while leaving another workspace intact", async () => {
    const h = await workspacePluginHarness();
    try {
      // Initially enabled everywhere.
      expect(await h.toolNames("c1")).toEqual(expect.arrayContaining(["show_card", "app_open", USE_TOOL_TOOL, PLUGIN_GUIDE_TOOL]));
      expect(await h.toolNames("c2")).toEqual(expect.arrayContaining(["show_card", "app_open", USE_TOOL_TOOL, PLUGIN_GUIDE_TOOL]));
      const initialTabs = await Promise.all(h.canvasPlugins.workspaceTabStateMessages("w1"));
      expect(initialTabs).toEqual([expect.objectContaining({ type: "plugin-tab.state", plugin: "tally", shown: true })]);

      // Open Counter in both workspaces before disabling it in w1.
      await h.apps.open("c1", "counter", "count.counter");
      await h.apps.open("c2", "counter", "count.counter");
      expect(h.apps.openApps()).toHaveLength(2);

      // Disable board, tally, and counter in w1 alone.
      h.store.setWorkspacePlugins("w1", { board: false, tally: false, counter: false });
      h.apps.forgetWorkspaceApps("w1", ["counter"]);
      h.canvasPlugins.workspacePluginsChanged("w1", ["tally"]);

      // MCP tools drop Board and Counter in c1, while c2 keeps all of them.
      const c1Tools = await h.toolNames("c1");
      expect(c1Tools).not.toContain("show_card");
      for (const appTool of APP_TOOLS) expect(c1Tools).not.toContain(appTool);
      expect(await h.toolNames("c2")).toEqual(expect.arrayContaining(["show_card", ...APP_TOOLS]));

      // Guidance excludes Board in c1, keeps it in c2.
      expect(h.canvasPlugins.guidanceFor("c1").toolNames).not.toContain("show_card");
      expect(h.canvasPlugins.guidanceFor("c2").toolNames).toContain("show_card");

      // Slash command fails with plugin-off-for-workspace in c1.
      let caught: unknown;
      try {
        await h.canvasPlugins.runCommand("c1", "board:show_card", 'title="Hi" text="There"');
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(HostProblemError);
      expect((caught as HostProblemError).problem).toEqual({ code: "plugin-off-for-workspace", plugin: "Board", workspace: "alpha" });

      // Workspace tab reports shown: false and rejects actions in w1, stays shown in w2.
      const w1Tabs = await Promise.all(h.canvasPlugins.workspaceTabStateMessages("w1"));
      expect(w1Tabs).toEqual([expect.objectContaining({ type: "plugin-tab.state", plugin: "tally", shown: false })]);
      await expect(h.canvasPlugins.actInWorkspaceTab("tally", "w1", { type: "count" })).rejects.toThrow("Tally isn't enabled in this workspace.");
      const w2Tabs = await Promise.all(h.canvasPlugins.workspaceTabStateMessages("w2"));
      expect(w2Tabs).toEqual([expect.objectContaining({ type: "plugin-tab.state", plugin: "tally", shown: true })]);

      // Live tab state push fired for w1.
      await Bun.sleep(10);
      expect(h.publishedTabStates).toContainEqual({
        workspaceId: "w1",
        message: expect.objectContaining({ type: "plugin-tab.state", plugin: "tally", shown: false }),
      });

      // Open Counter document was forgotten in c1, kept in c2, and reopening in c1 is refused.
      expect(h.apps.openApps().map(({ conversationId }) => conversationId)).toEqual(["c2"]);
      expect(h.apps.guidesFor("c1")).toEqual([]);
      expect(h.apps.guidesFor("c2").map(({ plugin }) => plugin)).toContain("counter");
      await expect(h.apps.open("c1", "counter", "count.counter")).rejects.toThrow("Counter isn't enabled in this workspace.");
    } finally {
      h.cleanUp();
    }
  });

  test("global chosen-workspaces-only default disables plugins everywhere except opted-in workspaces", async () => {
    const h = await workspacePluginHarness();
    try {
      h.store.setPluginsChosenOnly(["board", "tally", "counter"]);
      h.store.setWorkspacePlugins("w2", { board: true, tally: true, counter: true });

      expect(await h.toolNames("c1")).not.toContain("show_card");
      expect(await h.toolNames("c1")).not.toContain("app_open");
      expect(await h.toolNames("c2")).toEqual(expect.arrayContaining(["show_card", "app_open"]));

      const [w1Tab] = await Promise.all(h.canvasPlugins.workspaceTabStateMessages("w1"));
      const [w2Tab] = await Promise.all(h.canvasPlugins.workspaceTabStateMessages("w2"));
      expect(w1Tab).toMatchObject({ type: "plugin-tab.state", plugin: "tally", shown: false });
      expect(w2Tab).toMatchObject({ type: "plugin-tab.state", plugin: "tally", shown: true });
    } finally {
      h.cleanUp();
    }
  });

  test("observer-only plugins stay profile-scoped and sandbox allowlists stay independent of workspace plugin settings", async () => {
    const h = await workspacePluginHarness();
    try {
      // Meter is marked observerOnly in conversationPlugins so UI doesn't treat it as a workspace plugin.
      const listed = h.canvasPlugins.conversationPlugins();
      expect(listed.find(({ plugin }) => plugin === "meter")?.observerOnly).toBe(true);
      expect(listed.find(({ plugin }) => plugin === "board")?.observerOnly).toBeUndefined();

      // Even if someone stored meter: false in w1, host-side statusline observer still runs for the profile.
      h.store.setWorkspacePlugins("w1", { meter: false, board: false });
      const chips = h.canvasPlugins.statuslineChips("c1");
      expect(chips.length).toBeGreaterThan(0);

      // Workspace sandbox allowlist stays independent: opting board into w1's sandbox exposes it in c1-sb even when board is off for normal conversations in w1.
      h.store.setWorkspaceSandbox("w1", SANDBOX_ON);
      h.store.setWorkspaceSandboxPlugins("w1", ["board"]);
      expect(await h.toolNames("c1")).not.toContain("show_card");
      expect(await h.toolNames("c1-sb")).toContain("show_card");
    } finally {
      h.cleanUp();
    }
  });

  test("settings export and import round-trips pluginsChosenOnly and ignores invalid entries", async () => {
    const from = aStore();
    from.setPluginsChosenOnly(["stage", "board"]);
    const file = exportOf(from);
    expect(file.preferences?.pluginsChosenOnly).toEqual(["board", "stage"]);

    const to = aStore();
    const report = await bringInAll(importInto(to), textOf({ ...file }));
    expect(report.problems).toEqual([]);
    expect(to.pluginsChosenOnly()).toEqual(["board", "stage"]);

    const readBad = readSettingsFile(JSON.stringify({ schemaVersion: 1, preferences: { pluginsChosenOnly: "not-a-list" } }));
    expect(readBad.file?.preferences?.pluginsChosenOnly).toBeUndefined();
    expect(readBad.problems).toContainEqual({ code: "settings-entry-invalid", kind: "preference", name: "pluginsChosenOnly", field: "pluginsChosenOnly" });
  });
});
