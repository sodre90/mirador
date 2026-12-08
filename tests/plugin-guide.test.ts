import { describe, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claudeSessionMeta } from "../host/acp/harnesses.ts";
import { AppDocuments } from "../host/apps/documents.ts";
import { loadPlugins } from "../host/apps/plugins.ts";
import { Store } from "../host/store.ts";
import { APP_PLUGIN_API, PLUGIN_GUIDE_API } from "../shared/apps.ts";
import { canvasPluginHost, storeWithConversation } from "./canvas-plugin-host.ts";

const FIXTURES = join(import.meta.dir, "fixtures");
const BOARD_GUIDE = "# Working with Board\n\nShow a card only when the user has to press something.\n";
const COUNTER_GUIDE = readFileSync(join(FIXTURES, "apps", "counter", "GUIDE.md"), "utf8");

/** The board plugin in a folder of its own, its plugin.json changed, with a guide in its docs folder. */
function boardWith(manifestChange: Record<string, unknown>, guide: string | null = BOARD_GUIDE) {
  const folder = mkdtempSync(join(tmpdir(), "guided-plugins-"));
  cpSync(join(FIXTURES, "canvas-plugins", "board"), join(folder, "board"), { recursive: true });
  const manifest = join(folder, "board", "plugin.json");
  writeFileSync(manifest, JSON.stringify({ ...JSON.parse(readFileSync(manifest, "utf8")), ...manifestChange }));
  if (guide !== null) {
    mkdirSync(join(folder, "board", "docs"));
    writeFileSync(join(folder, "board", "docs", "guide.md"), guide);
  }
  return folder;
}

const guidedBoard = () => boardWith({ api: PLUGIN_GUIDE_API, guide: "docs/guide.md" });

/** Conversation c1's canvas server with the board plugin and the counter app, each with a guide. */
async function setUp() {
  const store = new Store(":memory:");
  store.insertWorkspace({ id: "w1", name: "p", path: mkdtempSync(join(tmpdir(), "guided-workspace-")), defaultLaunch: { harness: "claude", profileId: null }, createdAt: 1 });
  const { position: _, ...conversation } = storeWithConversation().findConversation("c1")!;
  store.insertConversation(conversation);
  const apps = new AppDocuments(store, (await loadPlugins(join(FIXTURES, "apps"))).apps, { openAppsChanged: () => {}, stateChanged: () => {} });
  const pluginsFolder = guidedBoard();
  return { ...(await canvasPluginHost(pluginsFolder, store, {}, { apps })), apps, pluginsFolder };
}

const profileWithBoardOff = (store: Store) => {
  store.saveProfile({ id: "quiet", name: "Quiet", harness: "claude", environment: "", prelaunch: "", model: null, mode: null, effort: null, bypassPermissions: false, askMode: "wait", color: null, pluginsOff: ["board"], createdAt: 1 });
  store.updateConversation({ ...store.findConversation("c1")!, profileId: "quiet" });
};

describe("plugin_guide", () => {
  test("answers with the guide of a canvas plugin and of an app, as their files are now", async () => {
    const { callTool, mcpRequest, plugins, pluginsFolder, apps } = await setUp();
    const { tools } = await mcpRequest("tools/list", {});
    const guideTool = tools.find(({ name }: { name: string }) => name === "plugin_guide");
    expect(guideTool._meta?.["anthropic/alwaysLoad"]).toBe(true);
    expect(JSON.stringify(guideTool), "the same in every session, whichever plugins have a guide").not.toMatch(/board|counter/);
    expect(claudeSessionMeta("often", { canvasPlugins: plugins.guidanceFor("c1") }).claudeCode.options.allowedTools).toContain("mcp__canvas__plugin_guide");

    expect(await callTool("plugin_guide", { plugin: "board" })).toEqual({ text: BOARD_GUIDE, isError: false });
    expect(await callTool("plugin_guide", { plugin: "counter" })).toEqual({ text: COUNTER_GUIDE, isError: false });

    writeFileSync(join(pluginsFolder, "board", "docs", "guide.md"), "Rewritten.");
    expect((await callTool("plugin_guide", { plugin: "board" })).text).toBe("Rewritten.");
    rmSync(join(pluginsFolder, "board", "docs", "guide.md"));
    expect(await callTool("plugin_guide", { plugin: "board" })).toEqual({ text: "Board's guide can't be read: docs/guide.md doesn't exist; build the plugin first?", isError: true });
    apps.stop();
  });

  test("refuses a plugin nobody installed, one without a guide, and one the conversation's profile turned off", async () => {
    const { callTool, apps, store } = await setUp();
    expect(await callTool("plugin_guide", { plugin: "kanban" })).toEqual({ text: "No plugin called kanban has a guide in this conversation; those that do: counter, board.", isError: true });

    profileWithBoardOff(store);
    expect(await callTool("plugin_guide", { plugin: "board" })).toEqual({ text: "No plugin called board has a guide in this conversation; those that do: counter.", isError: true });
    expect((await callTool("plugin_guide", { plugin: "counter" })).isError).toBe(false);
    apps.stop();
  });

  test("is no tool where no installed plugin has a guide", async () => {
    const { mcpRequest, plugins } = await canvasPluginHost(join(FIXTURES, "canvas-plugins"));
    const { tools } = await mcpRequest("tools/list", {});
    expect(tools.map(({ name }: { name: string }) => name)).not.toContain("plugin_guide");
    expect(plugins.guidanceFor("c1").toolNames).not.toContain("plugin_guide");
  });

  test("app_open and app_state point the agent to the app's guide", async () => {
    const { callTool, apps } = await setUp();
    const pointer = 'Counter on counter.json\nCounter\'s guide says how to work in it and which operations it takes: read plugin_guide({ plugin: "counter" }) once before you change the document.\n\nThe count is 0.';
    expect((await callTool("app_open", { app: "counter", file: "counter.json" })).text).toContain(pointer);
    expect((await callTool("app_state", {})).text).toStartWith(pointer);
    expect(apps.describe("c1", undefined), "an agent without plugin_guide, as one brought into a room, isn't pointed to it").not.toContain("plugin_guide");
    apps.stop();
  });
});

describe("a plugin.json that names a guide", () => {
  const problemsOf = async (folder: string) => (await loadPlugins(folder)).problems.map(({ message }) => message);

  test("loads from the plugin API that brought guides on", async () => {
    expect(await problemsOf(guidedBoard())).toEqual([]);
    expect(APP_PLUGIN_API).toBeGreaterThanOrEqual(PLUGIN_GUIDE_API);
  });

  test("is refused when it names an older plugin API, a guide that isn't there, or one outside its folder", async () => {
    expect(await problemsOf(boardWith({ guide: "docs/guide.md" }))).toEqual([`plugin.json names a guide, which plugin API ${PLUGIN_GUIDE_API} brought; it names API 9`]);
    expect(await problemsOf(boardWith({ api: PLUGIN_GUIDE_API, guide: "docs/guide.md" }, null))).toEqual(["docs/guide.md doesn't exist; build the plugin first?"]);
    expect((await problemsOf(boardWith({ api: PLUGIN_GUIDE_API, guide: "../guide.md" })))[0]).toContain("outside the plugin's folder");
    expect((await problemsOf(boardWith({ api: PLUGIN_GUIDE_API, guide: 7 })))[0]).toContain("plugin.json");
  });
});
