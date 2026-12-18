import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AppDocuments } from "../host/apps/documents.ts";
import { loadPlugins, readManifest } from "../host/apps/plugins.ts";
import { CanvasMcpEndpoints } from "../host/canvas/mcp.ts";
import { CanvasPlugins } from "../host/canvas/plugins.ts";
import { CanvasService, enableAnswerFor } from "../host/canvas/service.ts";
import { PLUGIN_ENABLE_TOOL } from "../host/canvas/guidance.ts";
import { APP_TOOLS, PLUGIN_GUIDE_TOOL, USE_TOOL_TOOL } from "../host/canvas/tool-names.ts";
import type { ConversationService } from "../host/conversations.ts";
import type { Hub } from "../host/hub.ts";
import type { PluginCatalog } from "../host/plugin-catalog.ts";
import { readSettingsFile } from "../host/settings-file/read-settings-file.ts";
import { Store } from "../host/store.ts";
import {
  effectivePluginsChosenOnly,
  isPluginManifest,
  isPluginScope,
  isWorkspacePluginDefault,
  PLUGIN_SCOPE_API,
  pluginEnabledInWorkspace,
  pluginNamesIn,
  pluginWorkspaceDefaultsIn,
  resolvedPluginScope,
  withPluginWorkspaceDefault,
  withWorkspacePluginTurned,
  workspacePluginsIn,
  workspacePluginsOff,
} from "../shared/apps.ts";
import { HostProblemError } from "../shared/host-problems.ts";
import type { Profile } from "../shared/model.ts";
import type { ServerMessage } from "../shared/protocol.ts";
import { type SandboxSetting } from "../shared/sandbox.ts";
import { pluginRows } from "../web/plugin-rows.ts";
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

describe("workspace plugin & scope shared helpers", () => {
  test("validates scopes, defaults, names, and override maps cleanly", () => {
    expect(isPluginScope("workspace")).toBe(true);
    expect(isPluginScope("profile")).toBe(true);
    expect(isPluginScope("both")).toBe(true);
    expect(isPluginScope("global")).toBe(false);

    expect(isWorkspacePluginDefault("every")).toBe(true);
    expect(isWorkspacePluginDefault("chosen")).toBe(true);
    expect(isWorkspacePluginDefault("never")).toBe(false);

    expect(pluginNamesIn(["stage", " ", "", "board", "stage", 42])).toEqual(["board", "stage"]);
    expect(pluginNamesIn("not-an-array")).toEqual([]);

    expect(pluginWorkspaceDefaultsIn({ stage: "every", jira: "chosen", bad: "never", "": "chosen" })).toEqual({ stage: "every", jira: "chosen" });
    expect(pluginWorkspaceDefaultsIn(["stage"])).toEqual({});

    expect(workspacePluginsIn({ stage: true, board: false, "": true, bad: "yes" })).toEqual({ stage: true, board: false });
    expect(workspacePluginsIn(null)).toEqual({});
    expect(workspacePluginsIn(["stage"])).toEqual({});
  });

  test("resolves plugin scope explicitly or via capability inference", () => {
    const canvas = { host: "host.ts", view: "view.js" };
    const app = { host: "host.ts", view: "view.js" };

    // Explicit scope always wins.
    expect(resolvedPluginScope({ scope: "profile" }, { hasWorkspaceTab: true, hostObserverOnly: false })).toBe("profile");
    expect(resolvedPluginScope({ scope: "workspace" }, { hasWorkspaceTab: false, hostObserverOnly: false })).toBe("workspace");
    expect(resolvedPluginScope({ scope: "both", app }, { hasWorkspaceTab: true, hostObserverOnly: false })).toBe("both");

    // Inferred defaults when scope is omitted:
    // Workspace-tab or app plugin without profileSettings -> workspace (Commander, Stage, To-do, House planner)
    expect(resolvedPluginScope({}, { hasWorkspaceTab: true, hostObserverOnly: false })).toBe("workspace");
    expect(resolvedPluginScope({ app }, { hasWorkspaceTab: false, hostObserverOnly: false })).toBe("workspace");
    // Host-observer-only without workspaceTab/app -> profile (LiteLLM, Meter)
    expect(resolvedPluginScope({}, { hasWorkspaceTab: false, hostObserverOnly: true })).toBe("profile");
    // Canvas plugin with tools/items (and/or profileSettings) without workspaceTab -> both (Board, Review, Checklist)
    expect(resolvedPluginScope({}, { hasWorkspaceTab: false, hostObserverOnly: false })).toBe("both");
    expect(resolvedPluginScope({ app, profileSettings: [{ id: "k", label: "K", kind: "text" }] }, { hasWorkspaceTab: false, hostObserverOnly: false })).toBe("both");
    expect(isPluginManifest({ name: "ok", title: "Ok", version: "1.0.0", api: 36, canvas, scope: "workspace", defaultWorkspaces: "chosen" })).toBe(true);
    // Invalid combinations rejected by isPluginManifest:
    expect(isPluginManifest({ name: "bad1", title: "Bad", version: "1.0.0", api: 36, canvas, scope: "profile", defaultWorkspaces: "chosen" })).toBe(false);
    expect(
      isPluginManifest({
        name: "bad2",
        title: "Bad",
        version: "1.0.0",
        api: 36,
        canvas,
        scope: "workspace",
        profileSettings: [{ id: "on", label: "On", kind: "toggle", default: "off", switchesPlugin: true }],
      }),
    ).toBe(false);
  });

  test("combines manifest defaultWorkspaces with user overrides cleanly", () => {
    const manifestDefaults = { stage: "chosen" as const };
    expect(effectivePluginsChosenOnly({}, manifestDefaults)).toEqual(["stage"]);
    expect(effectivePluginsChosenOnly({ stage: "every" }, manifestDefaults)).toEqual([]);
    expect(effectivePluginsChosenOnly({ jira: "chosen" }, manifestDefaults)).toEqual(["jira", "stage"]);

    expect(withPluginWorkspaceDefault({}, "stage", "every", "chosen")).toEqual({ stage: "every" });
    expect(withPluginWorkspaceDefault({ stage: "every" }, "stage", "chosen", "chosen")).toEqual({});
    expect(withPluginWorkspaceDefault({}, "board", "chosen", "every")).toEqual({ board: "chosen" });
    expect(withPluginWorkspaceDefault({ board: "chosen" }, "board", "every", "every")).toEqual({});
  });

  test("computes enablement, disabled list, and tidy workspace override updates", () => {
    const chosenOnly = ["stage"];
    expect(pluginEnabledInWorkspace("board", { plugins: {} }, chosenOnly)).toBe(true);
    expect(pluginEnabledInWorkspace("stage", { plugins: {} }, chosenOnly)).toBe(false);
    expect(pluginEnabledInWorkspace("board", { plugins: { board: false } }, chosenOnly)).toBe(false);
    expect(pluginEnabledInWorkspace("stage", { plugins: { stage: true } }, chosenOnly)).toBe(true);

    expect(workspacePluginsOff({ plugins: { board: false } }, chosenOnly, ["stage", "board", "counter"])).toEqual(["board", "stage"]);
    expect(workspacePluginsOff({ plugins: { stage: true } }, chosenOnly, ["stage", "board", "counter"])).toEqual([]);

    expect(withWorkspacePluginTurned({}, "board", false, chosenOnly)).toEqual({ board: false });
    expect(withWorkspacePluginTurned({ board: false }, "board", true, chosenOnly)).toEqual({});
    expect(withWorkspacePluginTurned({}, "stage", true, chosenOnly)).toEqual({ stage: true });
    expect(withWorkspacePluginTurned({ stage: true }, "stage", false, chosenOnly)).toEqual({});
    expect(withWorkspacePluginTurned({ board: false, stage: true }, "stage", null, chosenOnly)).toEqual({ board: false });
  });

  test("pluginRows hides workspace-only plugins without profileSettings and keeps non-switch profileSettings as non-switchable", () => {
    const rows = pluginRows(
      [
        { plugin: "commander", title: "Commander", tools: ["commander_state"], scope: "workspace" },
        { plugin: "stage", title: "Stage", tools: ["stage_snap"], scope: "workspace" },
        { plugin: "board", title: "Board", tools: ["show_card"], scope: "both" },
        { plugin: "litellm", title: "LiteLLM", tools: [], scope: "profile" },
      ],
      [
        { plugin: "stage", settings: [], chosen: {}, profileSettings: [{ id: "model", label: "Model", kind: "text" }] },
      ],
      { commander: "Commander", stage: "Stage", board: "Board", litellm: "LiteLLM" },
      {},
    );
    expect(rows.map(({ plugin, switchable }) => ({ plugin, switchable }))).toEqual([
      { plugin: "board", switchable: true },
      { plugin: "litellm", switchable: true },
      { plugin: "stage", switchable: false },
    ]);
  });

  test("readManifest enforces Plugin API 36 for scope and defaultWorkspaces", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mirador-scope-api-"));
    try {
      const oldFolder = join(dir, "old-scope");
      mkdirSync(oldFolder, { recursive: true });
      writeFileSync(
        join(oldFolder, "plugin.json"),
        JSON.stringify({ name: "old-scope", title: "Old", version: "1.0.0", api: 35, scope: "workspace", canvas: { host: "host.ts", view: "view.js" } }),
      );
      let caught: unknown;
      try {
        await readManifest(oldFolder);
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(HostProblemError);
      expect((caught as HostProblemError).problem).toEqual({ code: "plugin-scope-needs-newer-api", brought: PLUGIN_SCOPE_API, named: 35 });

      const validFolder = join(dir, "new-scope");
      mkdirSync(validFolder, { recursive: true });
      writeFileSync(
        join(validFolder, "plugin.json"),
        JSON.stringify({
          name: "new-scope",
          title: "New",
          version: "1.0.0",
          api: PLUGIN_SCOPE_API,
          scope: "workspace",
          defaultWorkspaces: "chosen",
          canvas: { host: "host.ts", view: "view.js" },
        }),
      );
      const manifest = await readManifest(validFolder);
      expect(manifest.scope).toBe("workspace");
      expect(manifest.defaultWorkspaces).toBe("chosen");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

function writeExtraScopePlugins(dir: string) {
  const pluginsRoot = join(dir, "extra-plugins");
  // API 36 workspace-only plugin that defaults to chosen workspaces only.
  const preview = join(pluginsRoot, "preview");
  mkdirSync(preview, { recursive: true });
  writeFileSync(
    join(preview, "plugin.json"),
    JSON.stringify({
      name: "preview",
      title: "Preview",
      version: "1.0.0",
      api: PLUGIN_SCOPE_API,
      scope: "workspace",
      defaultWorkspaces: "chosen",
      tagline: "Live preview browser for web workspaces.",
      canvas: { host: "host.ts", view: "view.js" },
    }),
  );
  writeFileSync(join(preview, "view.js"), "export default function() {}");
  writeFileSync(
    join(preview, "host.ts"),
    `export default {
      items: {},
      tools: { preview_snap: { description: "Snap", input: { type: "object", properties: {} }, run: () => "snapped" } },
      workspaceTab: { state: () => ({ ok: true }) },
    };\n`,
  );

  // API 36 profile-only plugin with a tool.
  const advisor = join(pluginsRoot, "advisor");
  mkdirSync(advisor, { recursive: true });
  writeFileSync(
    join(advisor, "plugin.json"),
    JSON.stringify({
      name: "advisor",
      title: "Advisor",
      version: "1.0.0",
      api: PLUGIN_SCOPE_API,
      scope: "profile",
      canvas: { host: "host.ts", view: "view.js" },
    }),
  );
  writeFileSync(join(advisor, "view.js"), "export default function() {}");
  writeFileSync(
    join(advisor, "host.ts"),
    `export default {
      items: {},
      tools: { ask_advisor: { description: "Advise", input: { type: "object", properties: {} }, run: () => "advised" } },
    };\n`,
  );
  return pluginsRoot;
}

async function workspacePluginHarness() {
  const dir = mkdtempSync(join(tmpdir(), "mirador-ws-plugins-"));
  const wsOneDir = join(dir, "ws-one");
  const wsTwoDir = join(dir, "ws-two");
  const dbPath = join(dir, "state.sqlite");
  mkdirSync(wsOneDir, { recursive: true });
  mkdirSync(wsTwoDir, { recursive: true });
  writeFileSync(join(wsOneDir, "count.counter"), JSON.stringify({ count: 0 }));
  writeFileSync(join(wsTwoDir, "count.counter"), JSON.stringify({ count: 0 }));
  const extraDir = writeExtraScopePlugins(dir);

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

  const [loadedBoard, loadedTally, loadedMeter, loadedExtra, loadedApps] = await Promise.all([
    loadPlugins(BOARD_FIXTURES),
    loadPlugins(TALLY_FIXTURES),
    loadPlugins(METER_FIXTURES),
    loadPlugins(extraDir),
    loadPlugins(APP_FIXTURES),
  ]);
  expect(loadedBoard.problems).toEqual([]);
  expect(loadedTally.problems).toEqual([]);
  expect(loadedMeter.problems).toEqual([]);
  expect(loadedExtra.problems).toEqual([]);
  expect(loadedApps.problems).toEqual([]);

  const canvasPlugins = new CanvasPlugins(store, hub, [
    ...loadedBoard.canvases,
    ...loadedTally.canvases,
    ...loadedMeter.canvases,
    ...loadedExtra.canvases,
  ]);
  const catalog = { all: [], notInstalled: () => [] } as unknown as PluginCatalog;
  canvasPlugins.offersFrom(catalog);

  const apps = new AppDocuments(store, loadedApps.apps, { openAppsChanged: () => {}, stateChanged: () => {} });
  canvasPlugins.enableableAppsFrom(
    (conversationId) => apps.enableableFor(conversationId),
    () => apps.enableableByDefault(),
  );

  const sentMessages: { conversationId: string; text: string }[] = [];
  const conversationsStub = {
    conversationOfSession: async () => "c1",
    latestTurnSeq: () => 1,
    get: (id: string) => store.findConversation(id)!,
    questionsChanged: () => {},
    send: async (conversationId: string, text: string) => {
      sentMessages.push({ conversationId, text });
    },
  } as unknown as ConversationService;
  const canvas = new CanvasService(store, hub, conversationsStub, { notify: () => {} } as unknown as ConstructorParameters<typeof CanvasService>[3], ["http://127.0.0.1:4601"]);
  canvas.enablesPluginsWith({
    enable: (workspaceId, plugin, conversationId, accepted) => {
      const workspace = store.findWorkspace(workspaceId);
      const title = canvasPlugins.pluginTitles()[plugin] ?? apps.installed().find(({ name }) => name === plugin)?.title ?? plugin;
      if (!workspace) return `${title} wasn't enabled because the workspace no longer exists.`;
      if (!accepted) return `${title} stays off in ${workspace.name}.`;
      store.setWorkspacePlugins(workspaceId, { ...workspace.plugins, [plugin]: true });
      canvasPlugins.workspacePluginsChanged(workspaceId, [plugin]);
      const handoff = [canvasPlugins.enabledHandoffText(plugin, conversationId), apps.enabledHandoffText(plugin)].filter(Boolean).join("\n\n");
      return [`${title} is now enabled in ${workspace.name} (live, no restart needed).`, handoff].filter(Boolean).join("\n\n");
    },
  });

  const endpoints = new CanvasMcpEndpoints({
    canvas,
    conversations: conversationsStub,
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

  return { store, dbPath, canvas, canvasPlugins, apps, endpoints, publishedTabStates, sentMessages, toolNames, mcpRequest, cleanUp };
}

describe("per-workspace plugin gating and API 36 scope enforcement", () => {
  test("persists workspace overrides and user default overrides across store reopen", async () => {
    const h = await workspacePluginHarness();
    try {
      expect(h.store.findWorkspace("w1")?.plugins).toEqual({});
      expect(h.store.pluginWorkspaceDefaults()).toEqual({});

      h.store.setWorkspacePlugins("w1", { board: false, tally: true });
      h.store.setPluginWorkspaceDefaults({ tally: "chosen", preview: "every" });
      expect(h.store.findWorkspace("w1")?.plugins).toEqual({ board: false, tally: true });
      expect(h.store.pluginWorkspaceDefaults()).toEqual({ tally: "chosen", preview: "every" });

      const reopened = new Store(h.dbPath);
      try {
        expect(reopened.findWorkspace("w1")?.plugins).toEqual({ board: false, tally: true });
        expect(reopened.pluginWorkspaceDefaults()).toEqual({ tally: "chosen", preview: "every" });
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
      // Initially enabled everywhere (except Preview which declares defaultWorkspaces: "chosen").
      expect(await h.toolNames("c1")).toEqual(expect.arrayContaining(["show_card", "app_open", "ask_advisor", USE_TOOL_TOOL, PLUGIN_GUIDE_TOOL]));
      expect(await h.toolNames("c1")).not.toContain("preview_snap");
      expect(await h.toolNames("c2")).toEqual(expect.arrayContaining(["show_card", "app_open", "ask_advisor", USE_TOOL_TOOL, PLUGIN_GUIDE_TOOL]));
      const initialTabs = await Promise.all(h.canvasPlugins.workspaceTabStateMessages("w1"));
      expect(initialTabs).toContainEqual(expect.objectContaining({ type: "plugin-tab.state", plugin: "tally", shown: true }));
      expect(initialTabs).toContainEqual(expect.objectContaining({ type: "plugin-tab.state", plugin: "preview", shown: false }));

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
      expect(w1Tabs).toContainEqual(expect.objectContaining({ type: "plugin-tab.state", plugin: "tally", shown: false }));
      await expect(h.canvasPlugins.actInWorkspaceTab("tally", "w1", { type: "count" })).rejects.toThrow("Tally isn't enabled in this workspace.");
      const w2Tabs = await Promise.all(h.canvasPlugins.workspaceTabStateMessages("w2"));
      expect(w2Tabs).toContainEqual(expect.objectContaining({ type: "plugin-tab.state", plugin: "tally", shown: true }));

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

  test("manifest defaultWorkspaces: 'chosen' starts off until opted in or overridden to 'every' by the user", async () => {
    const h = await workspacePluginHarness();
    try {
      // Preview declares defaultWorkspaces: "chosen": starts off in both w1 and w2.
      expect(await h.toolNames("c1")).not.toContain("preview_snap");
      expect(await h.toolNames("c2")).not.toContain("preview_snap");

      // Turning Preview on in w2 alone enables it only there.
      h.store.setWorkspacePlugins("w2", { preview: true });
      expect(await h.toolNames("c1")).not.toContain("preview_snap");
      expect(await h.toolNames("c2")).toContain("preview_snap");

      // User flipping Preview's global default to "every" overrides its manifest default across workspaces.
      h.store.setPluginWorkspaceDefaults({ preview: "every" });
      expect(await h.toolNames("c1")).toContain("preview_snap");
      expect(await h.toolNames("c2")).toContain("preview_snap");
    } finally {
      h.cleanUp();
    }
  });

  test("scope enforcement ignores profile.pluginsOff for workspace-only plugins and ignores workspace overrides for profile-only plugins", async () => {
    const h = await workspacePluginHarness();
    try {
      const listed = h.canvasPlugins.conversationPlugins();
      expect(listed.find(({ plugin }) => plugin === "meter")?.scope).toBe("profile");
      expect(listed.find(({ plugin }) => plugin === "advisor")?.scope).toBe("profile");
      expect(listed.find(({ plugin }) => plugin === "preview")?.scope).toBe("workspace");
      expect(listed.find(({ plugin }) => plugin === "board")?.scope).toBe("both");
      expect(h.apps.installed().find(({ name }) => name === "counter")?.scope).toBe("workspace");

      // Workspace-only plugin (preview) ignores profile.pluginsOff even if stored there.
      h.store.setWorkspacePlugins("w1", { preview: true, advisor: false, meter: false, board: false });
      h.store.saveProfile({ ...profile, pluginsOff: ["preview"] });
      expect(h.canvasPlugins.pluginsOffFor(h.store.findProfile("p1"))).not.toContain("preview");
      expect(await h.toolNames("c1")).toContain("preview_snap");

      // Profile-only plugins (advisor, meter) ignore workspace overrides.
      expect(await h.toolNames("c1")).toContain("ask_advisor");
      const chips = h.canvasPlugins.statuslineChips("c1");
      expect(chips.length).toBeGreaterThan(0);

      // Turning advisor off on the profile DOES disable it.
      h.store.saveProfile({ ...profile, pluginsOff: ["advisor"] });
      expect(await h.toolNames("c1")).not.toContain("ask_advisor");

      // Workspace sandbox allowlist stays independent of workspace plugin settings.
      h.store.setWorkspaceSandbox("w1", SANDBOX_ON);
      h.store.setWorkspaceSandboxPlugins("w1", ["board"]);
      expect(await h.toolNames("c1")).not.toContain("show_card");
      expect(await h.toolNames("c1-sb")).toContain("show_card");
    } finally {
      h.cleanUp();
    }
  });

  test("settings export and import round-trips pluginWorkspaceDefaults and ignores invalid entries", async () => {
    const from = aStore();
    from.setPluginWorkspaceDefaults({ stage: "every", board: "chosen" });
    const file = exportOf(from);
    expect(file.preferences?.pluginWorkspaceDefaults).toEqual({ stage: "every", board: "chosen" });

    const to = aStore();
    const report = await bringInAll(importInto(to), textOf({ ...file }));
    expect(report.problems).toEqual([]);
    expect(to.pluginWorkspaceDefaults()).toEqual({ stage: "every", board: "chosen" });

    const readBad = readSettingsFile(JSON.stringify({ schemaVersion: 1, preferences: { pluginWorkspaceDefaults: { stage: "invalid" } } }));
    expect(readBad.file?.preferences?.pluginWorkspaceDefaults).toBeUndefined();
    expect(readBad.problems).toContainEqual({ code: "settings-entry-invalid", kind: "preference", name: "pluginWorkspaceDefaults", field: "pluginWorkspaceDefaults" });
  });

  test("plugin_enable surfaces chosen-only installed plugins (respecting explicit offs, profile offs, and sandboxes) and enables live on canvas approval", async () => {
    const h = await workspacePluginHarness();
    try {
      // Preview starts off by defaultWorkspaces: "chosen", so it is enableable and advertised in guidance & MCP tools.
      expect(h.canvasPlugins.enableableFor("c1").map(({ name }) => name)).toEqual(["preview"]);
      expect(h.canvasPlugins.guidanceFor("c1").toolNames).toContain(PLUGIN_ENABLE_TOOL);
      expect(h.canvasPlugins.guidanceFor("c1").instructions.join("\n")).toContain("preview (Preview): Live preview browser for web workspaces.");
      expect(await h.toolNames("c1")).toContain(PLUGIN_ENABLE_TOOL);

      // Explicit workspace off for Board is respected: Board is NOT enableable, and calling plugin_enable on it is refused.
      h.store.setWorkspacePlugins("w1", { board: false });
      expect(h.canvasPlugins.enableableFor("c1").map(({ name }) => name)).toEqual(["preview"]);
      const refused = await h.mcpRequest("c1", "tools/call", { name: PLUGIN_ENABLE_TOOL, arguments: { name: "board", reason: "Want board" } });
      expect(refused.result.isError).toBe(true);
      expect(h.canvas.list("c1")).toHaveLength(0);

      // Sandboxed conversation never gets plugin_enable.
      h.store.setWorkspaceSandbox("w1", SANDBOX_ON);
      expect(h.canvasPlugins.enableableFor("c1-sb")).toEqual([]);
      expect(h.canvasPlugins.guidanceFor("c1-sb").toolNames).not.toContain(PLUGIN_ENABLE_TOOL);

      // App plugin with "chosen" default also becomes enableable.
      h.store.setPluginWorkspaceDefaults({ counter: "chosen" });
      expect(h.canvasPlugins.enableableFor("c1").map(({ name }) => name)).toEqual(["counter", "preview"]);

      // Agent calls plugin_enable while an earlier non-blocking question is still open -> closes the older one and tells the agent.
      const earlierAsk = h.canvas.openAsk("c1", { question: "Commit before enabling?", options: [{ label: "Yes" }, { label: "No" }] });
      const asked = await h.mcpRequest("c1", "tools/call", { name: PLUGIN_ENABLE_TOOL, arguments: { name: "preview", reason: "Inspect live web UI" } });
      expect(asked.result.isError).not.toBe(true);
      expect(asked.result.content[0].text).toContain("End your turn now.");
      expect(asked.result.content[0].text).toContain("- Commit before enabling?");
      expect(h.store.findCanvasItem(earlierAsk.id)?.status).toBe("cancelled");
      const firstAsk = h.canvas.list("c1").at(-1);
      expect(firstAsk?.kind).toBe("ask");
      if (firstAsk?.kind === "ask") {
        expect(firstAsk.question).toBe("Enable Preview for alpha?");
        expect(firstAsk.options?.map(({ label }) => label)).toEqual([enableAnswerFor("alpha"), "Not now"]);
        expect(firstAsk.enablesWorkspacePlugin).toEqual({ workspaceId: "w1", plugin: "preview", title: "Preview" });
        // Declining keeps Preview off and notifies the agent.
        h.canvas.answer(firstAsk.id, { label: "Not now" });
      }
      await Bun.sleep(10);
      expect(await h.toolNames("c1")).not.toContain("preview_snap");
      expect(h.sentMessages.at(-1)?.text).toContain("Preview stays off in alpha.");

      // Asking again and approving enables Preview live immediately and hands back its tools.
      await h.mcpRequest("c1", "tools/call", { name: PLUGIN_ENABLE_TOOL, arguments: { name: "preview", reason: "Inspect live web UI" } });
      const secondAsk = h.canvas.list("c1").at(-1);
      expect(secondAsk?.kind).toBe("ask");
      if (secondAsk?.kind === "ask") h.canvas.answer(secondAsk.id, { label: enableAnswerFor("alpha") });
      await Bun.sleep(10);

      expect(h.store.findWorkspace("w1")?.plugins?.preview).toBe(true);
      expect(await h.toolNames("c1")).toContain("preview_snap");
      expect(await h.toolNames("c2")).not.toContain("preview_snap");
      expect(h.sentMessages.at(-1)?.text).toContain("Preview is now enabled in alpha (live, no restart needed).");
      expect(h.sentMessages.at(-1)?.text).toContain("preview_snap");

      // Once Counter is back to default "every" and Preview is enabled, no enableable plugins remain -> plugin_enable disappears.
      h.store.setPluginWorkspaceDefaults({});
      expect(h.canvasPlugins.enableableFor("c1")).toEqual([]);
      expect(await h.toolNames("c1")).not.toContain(PLUGIN_ENABLE_TOOL);
    } finally {
      h.cleanUp();
    }
  });
});
