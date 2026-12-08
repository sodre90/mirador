import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claudeRoomSessionMeta, sessionMeta } from "../host/acp/harnesses.ts";
import { AppDocuments } from "../host/apps/documents.ts";
import { loadPlugins } from "../host/apps/plugins.ts";
import { broughtAppCatalogFor, runBroughtAppTool } from "../host/apps/tools.ts";
import { BroughtAgents, type BroughtSessions } from "../host/brought-agents.ts";
import { CanvasMcpEndpoints, type CanvasRequestFrom } from "../host/canvas/mcp.ts";
import { CanvasPlugins } from "../host/canvas/plugins.ts";
import type { RoomTools } from "../host/canvas/room-tools.ts";
import type { CanvasService } from "../host/canvas/service.ts";
import { APP_TOOLS, PLUGIN_GUIDE_TOOL, PLUGIN_LOAD_TOOL, ROOM_CANVAS_TOOLS, USE_TOOL_TOOL } from "../host/canvas/tool-names.ts";
import type { ConversationService } from "../host/conversations.ts";
import type { Hub, SocketData } from "../host/hub.ts";
import { admittedFromPerson, type PersonInRooms } from "../host/person-admission.ts";
import { conversationStandIn, personView } from "../host/person-view.ts";
import type { PluginCatalog } from "../host/plugin-catalog.ts";
import { RoomService, type RoomSessions } from "../host/rooms.ts";
import { pluginActionActor } from "../host/server.ts";
import type { SystemNotifications } from "../host/system-notifications.ts";
import type { AppDocumentState, OpenApp } from "../shared/apps.ts";
import { ALL_OF_CLAUDE_SETUP, roomSetupFingerprint, type RoomAgentKind } from "../shared/room-agent-setup.ts";
import { DEFAULT_PERMISSION_PRESET } from "../shared/room-permissions.ts";
import { NO_SANDBOX, type SandboxSetting } from "../shared/sandbox.ts";
import type { HarnessId, PluginCanvasItem, Profile } from "../shared/model.ts";
import type { ClientMessage, ServerMessage } from "../shared/protocol.ts";
import { agentStandIn } from "../shared/rooms.ts";
import { storeWithConversation } from "./canvas-plugin-host.ts";

/** An agent kind whose own config reads no key values. */
const kindOf = (harness: HarnessId): RoomAgentKind => ({ harness, keyValues: [] });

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

async function roomPluginHarness(sandbox: SandboxSetting = NO_SANDBOX) {
  const store = storeWithConversation();
  store.saveProfile(profile);
  for (const [id, name] of [["mia", "Mia"], ["ava", "Ava"], ["gus", "Gus"]] as const) {
    store.insertPerson({ id, name, color: null });
  }
  const c1 = store.findConversation("c1")!;
  store.insertRoom({
    id: "r1",
    name: "Launch",
    workspaceId: "w1",
    agents: [{ profileId: "p1", conversationId: "c-room", answering: null, model: null, effort: null, variables: {}, wholeHostEnvironment: false }],
    people: [
      { personId: "mia", role: "member" },
      { personId: "ava", role: "approver" },
      { personId: "gus", role: "guest" },
    ],
    permissions: DEFAULT_PERMISSION_PRESET,
    peoplesTasksWait: true,
    claudeSetup: ALL_OF_CLAUDE_SETUP,
    agentsReadGuests: true,
    membersBringAgents: true,
    broughtAgentsFollowPermissions: false,
    sandbox,
    plugins: [],
    createdAt: 1,
  });
  store.insertConversation({ ...c1, id: "c-room", profileId: "p1", roomId: "r1" });
  store.appendEvent("c-room", { type: "user-message", text: "@Builder hi", roomMessageId: "m1" });

  const toRoom: { roomId: string; message: ServerMessage }[] = [];
  const toConversation: { conversationId: string; message: ServerMessage }[] = [];
  const hub = {
    broadcast: () => {},
    publishToConversation: (conversationId: string, message: ServerMessage) => void toConversation.push({ conversationId, message }),
    publishToRoom: (roomId: string, message: ServerMessage) => void toRoom.push({ roomId, message }),
    publishToPluginWindows: () => {},
    publishToPluginTabs: () => {},
  } as unknown as Hub;

  const loaded = await loadPlugins(BOARD_FIXTURES);
  expect(loaded.problems).toEqual([]);
  const plugins = new CanvasPlugins(store, hub, loaded.canvases);
  const catalog = {
    all: [],
    notInstalled: () => [{ name: "neo-manuscript", title: "NeoManuscript", description: "LaTeX", recommendWhen: "writing papers", repo: "https://example.invalid/r", release: "1.0.0", commit: "a".repeat(40) }],
  } as unknown as PluginCatalog;
  plugins.offersFrom(catalog);

  const roomPrompts: { roomId: string; personId: string; profileId: string; answeringMessageId: string | undefined; text: string }[] = [];
  plugins.sendsRoomPromptsWith((roomId, personId, profileId, answeringMessageId, text) => {
    roomPrompts.push({ roomId, personId, profileId, answeringMessageId, text });
  });

  const startedConversations: string[] = [];
  plugins.startsConversationsWith((_caller, _plugin, profileName, prompt) => {
    startedConversations.push(`${profileName}:${prompt}`);
    return { id: "child-1", profile: profileName };
  });

  const endpoints = new CanvasMcpEndpoints({
    canvas: {} as CanvasService,
    conversations: { conversationOfSession: async () => "c-room" } as unknown as ConversationService,
    assetsOrigin: "http://127.0.0.1:4601",
    canvasPlugins: plugins,
    catalog,
    store,
    rooms: {} as RoomTools,
  });

  const mcpRequest = async (from: CanvasRequestFrom, method: string, params: Record<string, unknown> = {}) => {
    const request = new Request("http://127.0.0.1/mcp/c-room", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", "MCP-Protocol-Version": "2025-11-25" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    const response = await (from === "sandbox" ? endpoints.handleFromSandbox("c-room", request) : endpoints.handle("c-room", request));
    const body = await response.text();
    const payload = body
      .split("\n")
      .find((line) => line.startsWith("data: "))
      ?.slice("data: ".length);
    return JSON.parse(payload ?? body);
  };

  const toolNames = async (from: CanvasRequestFrom = "this-computer") =>
    ((await mcpRequest(from, "tools/list")).result.tools as { name: string }[]).map(({ name }) => name).sort();

  const callTool = async (name: string, args: object, from: CanvasRequestFrom = "this-computer") => {
    const { result } = await mcpRequest(from, "tools/call", { name, arguments: args });
    return { text: result.content[0].text as string, isError: result.isError === true };
  };

  return { store, plugins, endpoints, toRoom, toConversation, roomPrompts, startedConversations, toolNames, callTool };
}

describe("room plugins (slice 1)", () => {
  test("a new room opts into no plugins by default, and enabling one exposes its canvas tools without plugin_install on both computer and sandbox", async () => {
    const { store, plugins, toolNames } = await roomPluginHarness(SANDBOX_ON);

    expect(await toolNames("this-computer")).toEqual([...ROOM_CANVAS_TOOLS].sort());
    expect(await toolNames("sandbox")).toEqual([...ROOM_CANVAS_TOOLS].sort());
    expect(plugins.guidanceFor("c-room").toolNames).toEqual([]);

    store.setRoomPlugins("r1", ["board"]);

    const expected = [...ROOM_CANVAS_TOOLS, "finish_step", "hand_over", "pin_card", "show_card", "show_report", "track_steps", "change_verdict", "use_tool"].sort();
    expect(await toolNames("this-computer")).toEqual(expected);
    expect(await toolNames("sandbox")).toEqual(expected);
    expect(await toolNames("this-computer")).not.toContain("plugin_install");
    expect(await toolNames("this-computer")).not.toContain("when_done");
    expect(plugins.guidanceFor("c-room").toolNames).not.toContain("plugin_install");
  });

  test("claude, pi and antigravity room session metadata include only plugins enabled for the room", async () => {
    const { store, plugins } = await roomPluginHarness();

    const beforeClaude = claudeRoomSessionMeta("often", { canvasPlugins: plugins.guidanceFor("c-room") });
    expect(beforeClaude.claudeCode.options.allowedTools).toEqual(ROOM_CANVAS_TOOLS.map((tool) => `mcp__canvas__${tool}`));
    expect(beforeClaude.systemPrompt.append).not.toContain("show_card");

    store.setRoomPlugins("r1", ["board"]);
    const guidance = plugins.guidanceFor("c-room");
    const afterClaude = claudeRoomSessionMeta("often", { canvasPlugins: guidance });
    expect(afterClaude.claudeCode.options.allowedTools).toContain("mcp__canvas__show_card");
    expect(afterClaude.claudeCode.options.allowedTools).not.toContain("mcp__canvas__plugin_install");
    expect(afterClaude.systemPrompt.append).toContain("show_card");

    const piMeta = sessionMeta("pi", "often", { canvasAssetsOrigin: "http://127.0.0.1:4601", canvasPlugins: guidance, inRoom: true });
    expect((piMeta as { systemPrompt: { append: string } }).systemPrompt.append).toContain("show_card");
  });

  test("publishing a plugin item in a room attaches madeInRoom and broadcasts canvas.upserted to the room", async () => {
    const { store, callTool, toRoom } = await roomPluginHarness();
    store.setRoomPlugins("r1", ["board"]);

    const reply = await callTool("show_card", { title: "Sprint", text: "Check items" });
    expect(reply.isError).toBe(false);

    const items = store.listCanvasItems("c-room") as PluginCanvasItem[];
    expect(items).toHaveLength(1);
    expect(items[0]!.madeInRoom).toEqual({ answering: "m1", afterSeq: 0 });
    expect(toRoom.some(({ roomId, message }) => roomId === "r1" && message.type === "canvas.upserted" && message.item.id === items[0]!.id)).toBe(true);
  });

  test("room plugin actions gate openInEditor to owner, gate startConversation to owner/approver, and route prompts through the room", async () => {
    const { store, plugins, callTool, roomPrompts, startedConversations } = await roomPluginHarness();
    store.setRoomPlugins("r1", ["board"]);
    await callTool("show_card", { title: "Sprint", text: "Check items" });
    const itemId = store.listCanvasItems("c-room")[0]!.id;

    // Non-guest member can press the card and trigger a room-routed prompt.
    expect(await plugins.act(itemId, { kind: "press" }, { personId: "mia", isOwner: false, mayApprove: false })).toEqual({ presses: 1 });
    await plugins.act(itemId, { kind: "ask", text: "Please check line 10" }, { personId: "mia", isOwner: false, mayApprove: false });
    expect(roomPrompts).toEqual([{ roomId: "r1", personId: "mia", profileId: "p1", answeringMessageId: "m1", text: "Please check line 10" }]);

    // Test direct action context guards with a custom plugin action calling openInEditor & startConversation.
    const guarded = new CanvasPlugins(store, { publishToConversation: () => {}, publishToRoom: () => {} } as unknown as Hub, [
      {
        folder: "/tmp/g",
        manifest: { name: "guard", title: "Guard", version: "1.0.0", api: 25, canvas: { host: "h.ts", view: "v.js" } },
        view: { code: new Uint8Array(), hash: "h" },
        host: {
          items: { x: { icon: "x", placement: "page" } },
          tools: {},
          async action(_item, action, ctx) {
            if (action === "editor") return ctx.openInEditor("/tmp/a.ts", 1);
            if (action === "start") return ctx.startConversation({ profile: "Builder", prompt: "go" });
          },
        },
      },
    ]);
    guarded.startsConversationsWith((_c, _p, profileName, prompt) => {
      startedConversations.push(`${profileName}:${prompt}`);
      return { id: "child-2", profile: profileName };
    });
    store.saveCanvasItem({ id: "g1", conversationId: "c-room", kind: "plugin", plugin: "guard", type: "x", icon: "x", placement: "page", title: "G", data: {}, status: "shown", createdAt: 2, updatedAt: 2 });

    await expect(guarded.act("g1", "editor", { personId: "ava", isOwner: false, mayApprove: true })).rejects.toThrow(/Only the room's owner/);
    await expect(guarded.act("g1", "start", { personId: "mia", isOwner: false, mayApprove: false })).rejects.toThrow(/Only the room's owner or an approver/);
    expect(await guarded.act("g1", "start", { personId: "ava", isOwner: false, mayApprove: true })).toEqual({ id: "child-2", profile: "Builder" });
    expect(startedConversations).toEqual(["Builder:go"]);
  });

  test("RoomService.setPlugins persists sorted names, notifies listeners, restarts working host agents, and updates setup fingerprint", () => {
    const store = storeWithConversation();
    store.saveProfile(profile);
    const restarted: { id: string; stopsTurn: boolean }[] = [];
    const changedRooms: string[] = [];
    const sessions = {
      startInRoom: () => {
        throw new Error("unused");
      },
      send: async () => {},
      deleteWithAllItHolds: () => {},
      waitingPermissions: () => [],
      answerPermission: () => {},
      followRoomPreset: async () => {},
      followRoomAgentModel: async () => {},
      takeQueuedRoomPrompts: () => [],
      startAfreshInRoom: (conversationId: string, { stopsTurn }: { stopsTurn: boolean }) => void restarted.push({ id: conversationId, stopsTurn }),
    } satisfies RoomSessions;
    const hub = { broadcast: () => {}, publishToRoom: () => {}, sendToAgentsOf: () => false } as unknown as Hub;
    const notifications = { notify: () => {}, roomTaskHeld: () => {} } as unknown as SystemNotifications;
    const rooms = new RoomService(store, hub, sessions, notifications, "/tmp/data");
    rooms.hearPluginsChangedWith((roomId) => changedRooms.push(roomId));

    const room = rooms.create("Launch", "w1", ["p1"], "read-freely");
    expect(room.plugins).toEqual([]);
    store.insertConversation({ ...store.findConversation("c1")!, id: "c-host", profileId: "p1", roomId: room.id });
    store.setRoomAgentConversation(room.id, "p1", "c-host");

    rooms.setPlugins(room.id, ["review", "checklist", "review"]);
    expect(store.findRoom(room.id)!.plugins).toEqual(["checklist", "review"]);
    expect(changedRooms).toEqual([room.id]);
    expect(restarted).toEqual([{ id: "c-host", stopsTurn: false }]);

    rooms.setPlugins(room.id, ["checklist"]);
    expect(store.findRoom(room.id)!.plugins).toEqual(["checklist"]);
    expect(restarted.at(-1)).toEqual({ id: "c-host", stopsTurn: true });

    const fpNone = roomSetupFingerprint(kindOf("claude"), "", { variables: {}, wholeHostEnvironment: false }, ALL_OF_CLAUDE_SETUP, NO_SANDBOX, []);
    const fpBoard = roomSetupFingerprint(kindOf("claude"), "", { variables: {}, wholeHostEnvironment: false }, ALL_OF_CLAUDE_SETUP, NO_SANDBOX, ["board"]);
    expect(fpBoard).not.toBe(fpNone);
  });

  test("person admission and person view allow members to view/act on room plugin items, keep guests read-only, and hide unenabled plugins", async () => {
    const { store } = await roomPluginHarness();
    store.setRoomPlugins("r1", ["board"]);
    const personFor = (role: "member" | "guest"): PersonInRooms => ({
      roleIn: (roomId) => (roomId === "r1" ? role : null),
      conversationBehind: () => null,
      roomOfCanvasItem: (itemId) => (itemId === "item-in-room" ? "r1" : itemId === "item-other-room" ? "r2" : null),
    });

    expect(admittedFromPerson({ type: "canvas.item-action", requestId: "req1", itemId: "item-in-room", action: { kind: "press" } }, personFor("member"))).toBeDefined();
    expect(admittedFromPerson({ type: "canvas.dismiss", itemId: "item-in-room" }, personFor("member"))).toBeDefined();
    expect(() => admittedFromPerson({ type: "canvas.item-action", requestId: "req1", itemId: "item-in-room", action: {} }, personFor("guest"))).toThrow();
    expect(() => admittedFromPerson({ type: "canvas.dismiss", itemId: "item-in-room" }, personFor("guest"))).toThrow();
    expect(() => admittedFromPerson({ type: "canvas.item-action", requestId: "req1", itemId: "item-outside", action: {} }, personFor("member"))).toThrow();
    expect(() => admittedFromPerson({ type: "canvas.item-action", requestId: "req1", itemId: "item-other-room", action: {} }, personFor("member"))).toThrow();
    expect(() => admittedFromPerson({ type: "room.set-plugins", roomId: "r1", plugins: ["board"] }, personFor("member"))).toThrow();

    const views = { board: "/apps/board/abc/canvas.js", secret: "/apps/secret/def/canvas.js" };
    const filter = personView(store, () => views);
    const socket = {
      personId: "mia",
      isOwner: false,
      canvasAssetsOrigin: "http://127.0.0.1:4601",
      roomsShown: new Set<string>(),
      roomSubscriptions: new Set<string>(),
      agentConversationsShown: new Map(),
      subscriptions: new Set<string>(),
      lowDataSubscriptions: new Set<string>(),
      carriesAgents: false,
    } as unknown as SocketData;

    const shownViews = filter({ type: "plugins.views", installedApps: [], canvasViews: views }, socket);
    expect(shownViews).toEqual([{ type: "plugins.views", installedApps: [], canvasViews: { board: "/apps/board/abc/canvas.js" } }]);

    const acted = filter({ type: "canvas.item-acted", requestId: "req1", reply: { presses: 1 }, problem: null }, socket);
    expect(acted).toEqual([{ type: "canvas.item-acted", requestId: "req1", reply: { presses: 1 }, problem: null }]);
  });
});

describe("room app plugins (slice 2)", () => {
  test("app tools appear on room agents only when enabled, isolate room take-up from private workspace docs, and drop when disabled", async () => {
    const workspaceDir = mkdtempSync(join(tmpdir(), "mirador-room-apps-"));
    try {
      const { store, plugins } = await roomPluginHarness(SANDBOX_ON);
      store.insertWorkspace({ id: "w-real", name: "Proj", path: workspaceDir, defaultLaunch: { harness: "claude", profileId: null }, createdAt: 1 });
      const roomConv = store.findConversation("c-room")!;
      store.deleteConversation("c-room");
      store.insertConversation({ ...roomConv, workspaceId: "w-real" });
      store.insertConversation({ ...roomConv, id: "c-room-2", workspaceId: "w-real", profileId: "p2", roomId: "r1" });
      store.insertConversation({ ...roomConv, id: "c-private", workspaceId: "w-real", profileId: "p1", roomId: undefined });
      store.setRoomAgentConversation("r1", "p1", "c-room");

      const loadedApps = await loadPlugins(APP_FIXTURES);
      expect(loadedApps.problems).toEqual([]);
      const openEvents: OpenApp[][] = [];
      const stateEvents: AppDocumentState[] = [];
      const apps = new AppDocuments(store, loadedApps.apps, {
        openAppsChanged: (open) => openEvents.push(open),
        stateChanged: (state) => stateEvents.push(state),
      });

      const endpoints = new CanvasMcpEndpoints({
        canvas: {} as CanvasService,
        conversations: { conversationOfSession: async () => "c-room", latestTurnSeq: () => 1 } as unknown as ConversationService,
        assetsOrigin: "http://127.0.0.1:4601",
        apps,
        canvasPlugins: plugins,
        store,
        rooms: {} as RoomTools,
      });

      const mcp = async (from: CanvasRequestFrom, method: string, params: Record<string, unknown> = {}) => {
        const request = new Request("http://127.0.0.1/mcp/c-room", {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", "MCP-Protocol-Version": "2025-11-25" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        });
        const response = await (from === "sandbox" ? endpoints.handleFromSandbox("c-room", request) : endpoints.handle("c-room", request));
        const body = await response.text();
        const payload = body.split("\n").find((line) => line.startsWith("data: "))?.slice("data: ".length) ?? body;
        return JSON.parse(payload);
      };
      const toolNames = async (from: CanvasRequestFrom = "this-computer") =>
        ((await mcp(from, "tools/list")).result.tools as { name: string }[]).map(({ name }) => name).sort();

      expect(await toolNames("this-computer")).toEqual([...ROOM_CANVAS_TOOLS].sort());
      expect(await toolNames("sandbox")).toEqual([...ROOM_CANVAS_TOOLS].sort());
      await expect(apps.open("c-room", "counter", "room.counter.json")).rejects.toThrow(/isn't enabled in this room/);

      const privateOpen = await apps.open("c-private", "counter", "private.counter.json");
      store.setRoomPlugins("r1", ["counter"]);
      expect(await toolNames("this-computer"), "with the guide of the app the room enabled").toEqual([...ROOM_CANVAS_TOOLS, ...APP_TOOLS, PLUGIN_GUIDE_TOOL].sort());
      expect(apps.guidesFor("c-room").map(({ plugin }) => plugin)).toEqual(["counter"]);
      expect(await toolNames("sandbox")).toEqual([...ROOM_CANVAS_TOOLS, ...APP_TOOLS, PLUGIN_GUIDE_TOOL].sort());
      expect(() => apps.describe("c-room", "counter")).toThrow(/No app is open/);

      const roomOpen = await apps.open("c-room", "counter", "room.counter.json");
      expect(apps.isOpenInRoom(roomOpen.documentId, "r1", "counter")).toBe(true);
      expect(apps.isOpenInRoom(privateOpen.documentId, "r1", "counter")).toBe(false);
      expect(apps.describe("c-room-2", "counter")).toContain("Counter on room.counter.json");

      const filter = personView(store, () => ({}), apps);
      const socket = {
        personId: "mia",
        isOwner: false,
        canvasAssetsOrigin: "http://127.0.0.1:4601",
        roomsShown: new Set<string>(["r1"]),
        sawOpenApps: false,
        roomSubscriptions: new Set<string>(),
        agentConversationsShown: new Map(),
        subscriptions: new Set<string>(),
        lowDataSubscriptions: new Set<string>(),
        appSubscriptions: new Set<string>(),
        carriesAgents: false,
      } as unknown as SocketData;

      const shownOpen = filter({ type: "apps.open", openApps: apps.openApps() }, socket);
      expect(shownOpen).toEqual([
        {
          type: "apps.open",
          openApps: [
            expect.objectContaining({
              documentId: roomOpen.documentId,
              workspaceId: "r1",
              conversationId: conversationStandIn("r1", "p1", "c-room"),
              app: "counter",
              file: "room.counter.json",
            }),
          ],
        },
      ]);

      expect(filter({ type: "app.state", state: apps.state(privateOpen.documentId)! }, socket)).toEqual([]);
      expect(apps.state(roomOpen.documentId)!.recentFiles).toEqual([expect.objectContaining({ file: "room.counter.json" }), expect.objectContaining({ file: "private.counter.json" })]);
      expect(filter({ type: "app.state", state: apps.state(roomOpen.documentId)! }, socket)).toEqual([
        { type: "app.state", state: expect.objectContaining({ documentId: roomOpen.documentId, workspaceId: "r1", app: "counter" }) },
      ]);
      expect(filter({ type: "app.state", state: apps.state(roomOpen.documentId)! }, socket)[0]).not.toHaveProperty("state.recentFiles");

      apps.forgetRoomApps("r1", ["counter"]);
      store.setRoomPlugins("r1", []);
      expect(apps.guidesFor("c-room"), "a room that doesn't enable the app gets no guide of it").toEqual([]);
      expect(await toolNames("this-computer")).toEqual([...ROOM_CANVAS_TOOLS].sort());
      expect(apps.isOpenInRoom(roomOpen.documentId, "r1", "counter")).toBe(false);
      expect(apps.state(privateOpen.documentId)).not.toBeNull();
      expect(filter({ type: "apps.open", openApps: apps.openApps() }, socket)).toEqual([{ type: "apps.open", openApps: [] }]);

      apps.stop();
    } finally {
      rmSync(workspaceDir, { recursive: true, force: true });
    }
  });

  test("person admission enforces room app roles: members apply, only approvers run/stop tasks, guests view only", () => {
    const personFor = (role: "approver" | "member" | "guest"): PersonInRooms => ({
      roleIn: (roomId) => (roomId === "r1" ? role : null),
      conversationBehind: () => null,
      isAppDocumentInRoom: (documentId, roomId, app) => documentId === "doc-room" && roomId === "r1" && app === "counter",
    });

    expect(admittedFromPerson({ type: "app.subscribe", workspaceId: "r1", app: "counter", documentId: "doc-room" }, personFor("guest"))).toBeDefined();
    expect(admittedFromPerson({ type: "app.subscribe", workspaceId: "r1", app: "counter", documentId: "doc-private" }, personFor("member"))).toBeNull();

    expect(admittedFromPerson({ type: "app.apply", workspaceId: "r1", app: "counter", documentId: "doc-room", op: { op: "add", by: 1 } }, personFor("member"))).toBeDefined();
    expect(() => admittedFromPerson({ type: "app.apply", workspaceId: "r1", app: "counter", documentId: "doc-room", op: { op: "add", by: 1 } }, personFor("guest"))).toThrow();
    expect(() => admittedFromPerson({ type: "app.apply", workspaceId: "r1", app: "counter", documentId: "doc-private", op: { op: "add", by: 1 } }, personFor("approver"))).toThrow();
    for (const type of ["app.undo", "app.redo"] as const) {
      expect(admittedFromPerson({ type, workspaceId: "r1", app: "counter", documentId: "doc-room" }, personFor("member"))).toBeDefined();
      expect(() => admittedFromPerson({ type, workspaceId: "r1", app: "counter", documentId: "doc-room" }, personFor("guest"))).toThrow();
      expect(() => admittedFromPerson({ type, workspaceId: "r1", app: "counter", documentId: "doc-private" }, personFor("approver"))).toThrow();
    }

    expect(admittedFromPerson({ type: "app.run", workspaceId: "r1", app: "counter", documentId: "doc-room", task: "count-up" }, personFor("approver"))).toBeDefined();
    expect(admittedFromPerson({ type: "app.stop-task", workspaceId: "r1", app: "counter", documentId: "doc-room" }, personFor("approver"))).toBeDefined();
    expect(() => admittedFromPerson({ type: "app.run", workspaceId: "r1", app: "counter", documentId: "doc-room", task: "count-up" }, personFor("member"))).toThrow();
    expect(() => admittedFromPerson({ type: "app.stop-task", workspaceId: "r1", app: "counter", documentId: "doc-room" }, personFor("member"))).toThrow();
    expect(() => admittedFromPerson({ type: "app.open-file", requestId: "r", conversationId: "c", app: "counter", file: "a.json" }, personFor("approver"))).toThrow();
  });
});

describe("room plugin approver gates (slice 3)", () => {
  test("app_run and plugin startConversation wait for an approver in rooms (including sandboxed rooms), support deny and allow-for-task, and hold member prompts when peoplesTasksWait is on", async () => {
    const workspaceDir = mkdtempSync(join(tmpdir(), "mirador-room-gates-"));
    try {
      const store = storeWithConversation();
      store.saveProfile(profile);
      store.insertWorkspace({ id: "w-real", name: "Proj", path: workspaceDir, defaultLaunch: { harness: "claude", profileId: null }, createdAt: 1 });
      for (const [id, name] of [["mia", "Mia"], ["ava", "Ava"]] as const) store.insertPerson({ id, name, color: null });

      const sentToAgent: string[] = [];
      const sessions = {
        startInRoom: () => {
          throw new Error("unused");
        },
        send: async (_convId: string, text: string) => void sentToAgent.push(text),
        deleteWithAllItHolds: () => {},
        waitingPermissions: () => [],
        answerPermission: () => {},
        followRoomPreset: async () => {},
        followRoomAgentModel: async () => {},
        takeQueuedRoomPrompts: () => [],
        startAfreshInRoom: () => {},
      } satisfies RoomSessions;
      const hub = { broadcast: () => {}, publishToRoom: () => {}, publishToConversation: () => {}, publishToPluginWindows: () => {}, publishToPluginTabs: () => {}, sendToAgentsOf: () => false } as unknown as Hub;
      const notifications = { notify: () => {}, roomTaskHeld: () => {} } as unknown as SystemNotifications;
      const rooms = new RoomService(store, hub, sessions, notifications, "/tmp/data");
      const room = rooms.create("Secure", "w-real", ["p1"], "read-freely");
      rooms.setPersonRole(room.id, "mia", "member");
      rooms.setPersonRole(room.id, "ava", "approver");
      store.insertConversation({ ...store.findConversation("c1")!, id: "c-sec", workspaceId: "w-real", profileId: "p1", roomId: room.id });
      store.setRoomAgentConversation(room.id, "p1", "c-sec");
      rooms.setPlugins(room.id, ["board", "counter"]);

      const loadedApps = await loadPlugins(APP_FIXTURES);
      const loadedCanvas = await loadPlugins(BOARD_FIXTURES);
      const apps = new AppDocuments(store, loadedApps.apps, { openAppsChanged: () => {}, stateChanged: () => {} });
      const plugins = new CanvasPlugins(store, hub, loadedCanvas.canvases);
      const started: string[] = [];
      plugins.startsConversationsWith((_c, _p, targetProfile, prompt) => {
        started.push(`${targetProfile}:${prompt}`);
        return { id: "child-1", profile: targetProfile };
      });
      plugins.approvesHostActionsWith((convId, req) => rooms.approveHostAction(convId, req));
      plugins.sendsRoomPromptsWith((roomId, personId, profileId, answering, text) => void rooms.writeFromPlugin(roomId, personId, profileId, answering, text));

      const endpoints = new CanvasMcpEndpoints({
        canvas: {} as CanvasService,
        conversations: { conversationOfSession: async () => "c-sec", latestTurnSeq: () => 1 } as unknown as ConversationService,
        assetsOrigin: "http://127.0.0.1:4601",
        apps,
        canvasPlugins: plugins,
        store,
        rooms: {} as RoomTools,
        approveHostAction: (convId, req) => rooms.approveHostAction(convId, req),
      });

      const callTool = async (name: string, args: object, from: CanvasRequestFrom = "this-computer") => {
        const request = new Request("http://127.0.0.1/mcp/c-sec", {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", "MCP-Protocol-Version": "2025-11-25" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
        });
        const response = await (from === "sandbox" ? endpoints.handleFromSandbox("c-sec", request) : endpoints.handle("c-sec", request));
        const body = await response.text();
        const payload = body.split("\n").find((line) => line.startsWith("data: "))?.slice("data: ".length) ?? body;
        const { result } = JSON.parse(payload);
        return { text: result.content[0].text as string, isError: result.isError === true };
      };

      await apps.open("c-sec", "counter", "count.counter.json");

      // 1. app_run waits for approver; member cannot approve; deny blocks execution.
      const deniedRun = callTool("app_run", { app: "counter", task: "count-up" });
      await new Promise((r) => setTimeout(r, 20));
      const waiting1 = rooms.approvals(room.id);
      expect(waiting1).toHaveLength(1);
      expect(waiting1[0]!.request.title).toContain("Count up");
      expect(() => rooms.approve(room.id, "p1", waiting1[0]!.request.permissionId, "allow", "mia")).toThrow();
      rooms.approve(room.id, "p1", waiting1[0]!.request.permissionId, "deny", "ava");
      expect(await deniedRun).toEqual({ isError: true, text: "Whoever approves in the room said no." });

      // 2. allow-for-task runs the task and skips asking a second time in the same turn, until turnEnded resets it.
      const allowedRun = callTool("app_run", { app: "counter", task: "count-up" });
      await new Promise((r) => setTimeout(r, 20));
      const waiting2 = rooms.approvals(room.id);
      expect(waiting2).toHaveLength(1);
      rooms.approve(room.id, "p1", waiting2[0]!.request.permissionId, "allow-for-task", "ava");
      expect((await allowedRun).isError).toBe(false);
      // Second call in same turn runs immediately without asking.
      expect((await callTool("app_run", { app: "counter", task: "count-up" })).isError).toBe(false);
      rooms.turnEnded("c-sec", 1);

      // 3. Sandboxed room STILL gates app_run and app_open (for new files) even with never-asks + workFreely!
      store.setRoomPermissions(room.id, "never-asks");
      store.setRoomSandbox(room.id, SANDBOX_ON);
      const sandboxRun = callTool("app_run", { app: "counter", task: "count-up" }, "sandbox");
      await new Promise((r) => setTimeout(r, 20));
      const waitingSandbox = rooms.approvals(room.id);
      expect(waitingSandbox).toHaveLength(1);
      rooms.approve(room.id, "p1", waitingSandbox[0]!.request.permissionId, "allow", "ava");
      expect((await sandboxRun).isError).toBe(false);

      // Opening an already-open document in this room succeeds without re-prompting.
      expect((await callTool("app_open", { app: "counter", file: "count.counter.json" }, "sandbox")).isError).toBe(false);

      // Opening a new file in a sandboxed room waits for approver; deny blocks without creating it; allow opens it.
      const deniedOpen = callTool("app_open", { app: "counter", file: "new-sandbox.counter.json" }, "sandbox");
      await new Promise((r) => setTimeout(r, 20));
      const waitingOpen1 = rooms.approvals(room.id);
      expect(waitingOpen1).toHaveLength(1);
      expect(waitingOpen1[0]!.request.title).toContain("Open Counter on new-sandbox.counter.json");
      rooms.approve(room.id, "p1", waitingOpen1[0]!.request.permissionId, "deny", "ava");
      expect(await deniedOpen).toEqual({ isError: true, text: "Whoever approves in the room said no." });

      const allowedOpen = callTool("app_open", { app: "counter", file: "new-sandbox.counter.json" }, "sandbox");
      await new Promise((r) => setTimeout(r, 20));
      const waitingOpen2 = rooms.approvals(room.id);
      expect(waitingOpen2).toHaveLength(1);
      rooms.approve(room.id, "p1", waitingOpen2[0]!.request.permissionId, "allow", "ava");
      expect((await allowedOpen).isError).toBe(false);

      // Non-sandboxed ask-everything room also gates app_open on new files, while read-freely opens directly.
      store.setRoomSandbox(room.id, NO_SANDBOX);
      store.setRoomPermissions(room.id, "ask-everything");
      const askOpen = callTool("app_open", { app: "counter", file: "ask-all.counter.json" });
      await new Promise((r) => setTimeout(r, 20));
      const waitingAskOpen = rooms.approvals(room.id);
      expect(waitingAskOpen).toHaveLength(1);
      rooms.approve(room.id, "p1", waitingAskOpen[0]!.request.permissionId, "deny", "ava");
      expect(await askOpen).toEqual({ isError: true, text: "Whoever approves in the room said no." });

      store.setRoomPermissions(room.id, "read-freely");
      expect((await callTool("app_open", { app: "counter", file: "read-freely.counter.json" })).isError).toBe(false);
      // Restore sandboxed state for subsequent checks below.
      store.setRoomPermissions(room.id, "never-asks");
      store.setRoomSandbox(room.id, SANDBOX_ON);

      // 4. Canvas plugin tool calling startConversation (hand_over) waits for approver too.
      const handOver = callTool("hand_over", { profile: "Builder", task: "Inspect build" });
      await new Promise((r) => setTimeout(r, 20));
      const waitingStart = rooms.approvals(room.id);
      expect(waitingStart).toHaveLength(1);
      expect(waitingStart[0]!.request.title).toContain("start a conversation on Builder");
      rooms.approve(room.id, "p1", waitingStart[0]!.request.permissionId, "allow", "ava");
      expect((await handOver).isError).toBe(false);
      expect(started).toEqual(["Builder:Inspect build"]);

      // 5. Member prompt from a plugin card waits as a RoomTaskApproval when peoplesTasksWait is true.
      expect(store.findRoom(room.id)!.peoplesTasksWait).toBe(true);
      await callTool("show_card", { title: "Board", text: "Hi" });
      const cardId = store.listCanvasItems("c-sec")[0]!.id;
      await plugins.act(cardId, { kind: "ask", text: "Please review" }, { personId: "mia", isOwner: false, mayApprove: false });
      expect(sentToAgent).toEqual([]);
      expect(rooms.tasksWaiting(room.id)).toHaveLength(1);
      expect(rooms.tasksWaiting(room.id)[0]!.text).toBe("Please review");
      rooms.answerTask(room.id, rooms.tasksWaiting(room.id)[0]!.messageId, "allow", "ava");
      expect(rooms.tasksWaiting(room.id)).toHaveLength(0);
      expect(sentToAgent.length).toBeGreaterThan(0);

      apps.stop();
    } finally {
      rmSync(workspaceDir, { recursive: true, force: true });
    }
  });
});

describe("brought agent plugin proxying (slice 4)", () => {
  test("room host proxies enabled canvas & app plugins to brought agents, gates mutating calls behind approvers, runs read-only app_state directly, and attributes items to the brought agent", async () => {
    const workspaceDir = mkdtempSync(join(tmpdir(), "mirador-brought-plugins-"));
    const emptyFolders = mkdtempSync(join(tmpdir(), "mirador-brought-empty-"));
    try {
      // Room host setup
      const hostStore = storeWithConversation();
      hostStore.saveProfile(profile);
      hostStore.insertWorkspace({ id: "w-real", name: "Proj", path: workspaceDir, defaultLaunch: { harness: "claude", profileId: null }, createdAt: 1 });
      hostStore.insertPerson({ id: "mia", name: "Mia", color: null });
      hostStore.insertPerson({ id: "ava", name: "Ava", color: null });

      const loadedCanvas = await loadPlugins(BOARD_FIXTURES);
      const loadedApps = await loadPlugins(APP_FIXTURES);
      const toBringer: ServerMessage[] = [];
      let bringerOnline = false;
      const hostHub = {
        broadcast: () => {},
        publishToRoom: () => {},
        publishToConversation: () => {},
        publishToPluginWindows: () => {},
        publishToPluginTabs: () => {},
        carriesAgentsOf: (personId: string) => personId === "mia" && bringerOnline,
        sendToAgentsOf: (personId: string, message: ServerMessage) => {
          if (personId !== "mia" || !bringerOnline) return false;
          toBringer.push(message);
          broughtAgents.heard("m-host", message);
          return true;
        },
      } as unknown as Hub;
      const hostPlugins = new CanvasPlugins(hostStore, hostHub, loadedCanvas.canvases);
      const hostApps = new AppDocuments(hostStore, loadedApps.apps, { openAppsChanged: () => {}, stateChanged: () => {} });
      const hostSessions = {
        startInRoom: () => {
          throw new Error("unused");
        },
        send: async () => {},
        deleteWithAllItHolds: () => {},
        waitingPermissions: () => [],
        answerPermission: () => {},
        followRoomPreset: async () => {},
        followRoomAgentModel: async () => {},
        takeQueuedRoomPrompts: () => [],
        startAfreshInRoom: () => {},
      } satisfies RoomSessions;
      const notifications = { notify: () => {}, roomTaskHeld: () => {} } as unknown as SystemNotifications;
      const rooms = new RoomService(hostStore, hostHub, hostSessions, notifications, "/tmp/data");
      rooms.proxiesPluginsWith({
        catalogFor: (roomPlugins) => {
          const c = hostPlugins.broughtCatalogFor(roomPlugins);
          const a = broughtAppCatalogFor(hostApps, roomPlugins);
          return { tools: [...c.tools, ...a.tools], instructions: [...c.instructions, ...a.instructions] };
        },
        isReadOnlyTool: (tool, args) => tool === "app_state" || tool === PLUGIN_LOAD_TOOL || (tool === USE_TOOL_TOOL && args.input === undefined),
        describeCall: (roomId, agentId, tool, args) => ({
          title: `Run ${tool}`,
          detail: JSON.stringify(args).slice(0, 80),
          allowanceKey: `brought:${roomId}:${agentId}:${tool}`,
        }),
        run: (roomId, agentId, answeringMessageId, tool, args, signal) =>
          APP_TOOLS.includes(tool)
            ? runBroughtAppTool(hostApps, roomId, agentId, tool, args)
            : hostPlugins.runBroughtTool(roomId, agentId, answeringMessageId, tool, args, signal),
        forgetAgent: (roomId, agentId) => hostApps.forgetBroughtAgent(roomId, agentId),
      });

      const room = rooms.create("Studio", "w-real", ["p1"], "read-freely");
      rooms.setPersonRole(room.id, "mia", "member");
      rooms.setPersonRole(room.id, "ava", "approver");
      rooms.setPeoplesTasksWait(room.id, false);
      rooms.setPlugins(room.id, ["board", "counter"]);

      // Bringer Mirador setup (no local plugins installed!)
      const bringerStore = storeWithConversation();
      bringerStore.saveProfile({ ...profile, id: "p-coder", name: "Coder" });
      bringerStore.insertMachine({ id: "m-host", name: "Host", origin: "http://127.0.0.1:4600", createdAt: 1 });
      bringerStore.setMachineDeviceToken("m-host", "t");
      bringerStore.setMachineJoinedAs("m-host", { asPerson: true, relayKey: null });
      bringerStore.setMachineRooms("m-host", [{ id: room.id, name: room.name, unread: 0, mentions: 0, toConfirm: 0, toApprove: 0, muted: false }]);

      const toHost: ClientMessage[] = [];
      let localConvId = "";
      let activeBroughtTaskLocalId = "";
      const bringerSessions: BroughtSessions = {
        createBroughtIntoRoom: (workspaceId, launch, title, inRoomsWorkspace) => {
          localConvId = "c-brought";
          const conv = { ...bringerStore.findConversation("c1")!, id: localConvId, workspaceId, profileId: launch.profileId, title, broughtIntoRoom: true as const, ...(inRoomsWorkspace && { worksInRoomsWorkspace: true as const }) };
          bringerStore.insertConversation(conv);
          return conv;
        },
        send: async (convId, text, _imgs, opts) => {
          activeBroughtTaskLocalId = opts.broughtTaskId;
          const seq = bringerStore.appendEvent(convId, { type: "user-message", text, broughtTaskId: opts.broughtTaskId }).seq;
          broughtAgents.turnStarted(convId, seq);
        },
        cancel: async () => {},
        heldTasksChanged: () => {},
        dropQueuedBroughtTasks: () => {},
        broughtTasksInHand: () => (activeBroughtTaskLocalId ? [activeBroughtTaskLocalId] : []),
      };
      const broughtAgents = new BroughtAgents(
        bringerStore,
        { broadcast: () => {} },
        {
          send: (_machineId, message) => {
            toHost.push(message);
            if (message.type === "room.bring-agent") {
              const agentId = rooms.bringAgent(message.roomId, "mia", message.name, message.harness, message.worksInRoom);
              queueMicrotask(() => broughtAgents.heard("m-host", { type: "room.agent-brought", personId: "mia", requestId: message.requestId, roomId: message.roomId, agentId, problem: null }));
            } else if (message.type === "room.plugin-call") {
              void rooms.pluginCalled({ personId: "mia", roomId: message.roomId, agentId: message.agentId, taskId: message.taskId, callId: message.callId, tool: message.tool, args: message.args });
            } else if (message.type === "room.plugin-call-stopped") {
              rooms.pluginCallStopped({ personId: "mia", roomId: message.roomId, agentId: message.agentId, callId: message.callId });
            } else if (message.type === "room.take-agent-out") {
              rooms.takeAgentOut(message.roomId, message.agentId, "mia");
            }
            return true;
          },
        },
        bringerSessions,
        notifications,
        emptyFolders,
      );

      bringerOnline = true;
      rooms.broughtAgentsHere({ personId: "mia", isOwner: false, carriesAgents: false });
      await broughtAgents.bring("m-host", room.id, "p-coder", "w1", "any-time");
      const broughtAgentId = hostStore.findRoom(room.id)!.agents.find(({ brought }) => brought !== undefined)!.profileId;

      const bringerMcp = new CanvasMcpEndpoints({
        canvas: {} as CanvasService,
        conversations: { conversationOfSession: async () => localConvId } as unknown as ConversationService,
        assetsOrigin: "http://127.0.0.1:4601",
        store: bringerStore,
        broughtPlugins: broughtAgents,
      });

      const mcp = async (method: string, params: Record<string, unknown> = {}) => {
        const request = new Request(`http://127.0.0.1/mcp/${localConvId}`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", "MCP-Protocol-Version": "2025-11-25" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        });
        const response = await bringerMcp.handle(localConvId, request);
        const body = await response.text();
        const payload = body.split("\n").find((line) => line.startsWith("data: "))?.slice("data: ".length) ?? body;
        return JSON.parse(payload);
      };
      const callTool = async (name: string, args: object) => {
        const { result } = await mcp("tools/call", { name, arguments: args });
        return { text: result.content[0].text as string, isError: result.isError === true };
      };

      // 1. Proxied room plugin & app tools appear on the brought agent's MCP server.
      const listed = ((await mcp("tools/list")).result.tools as { name: string }[]).map(({ name }) => name);
      expect(listed).toContain("show_card");
      expect(listed).toContain("app_open");
      expect(listed).toContain("app_state");
      expect(listed).not.toContain("plugin_install");

      // 2. Outside an active task, proxied calls are refused.
      expect(await callTool("show_card", { title: "Early", text: "Nope" })).toEqual({
        isError: true,
        text: "You work in the room's workspace only during a turn on a task the room gave you.",
      });

      // 3. Tag the brought agent to start an active task.
      rooms.write(room.id, hostStore.ownerId(), "Check status", [broughtAgentId], null);
      await new Promise((r) => setTimeout(r, 20));

      // 4. Mutating canvas plugin call waits for approver; once approved, publishes under agentStandIn and supports member interaction.
      const cardCall = callTool("show_card", { title: "Brought Card", text: "From Mia's Coder" });
      await new Promise((r) => setTimeout(r, 20));
      const waitingCard = rooms.approvals(room.id);
      expect(waitingCard).toHaveLength(1);
      expect(waitingCard[0]!.profileId).toBe(broughtAgentId);
      rooms.approve(room.id, broughtAgentId, waitingCard[0]!.request.permissionId, "allow", "ava");
      expect((await cardCall).isError).toBe(false);

      const roomCanvas = rooms.canvas(room.id);
      const card = roomCanvas.find((item): item is PluginCanvasItem => item.kind === "plugin" && item.title === "Brought Card")!;
      expect(card).toBeDefined();
      expect(card.conversationId).toBe(agentStandIn(room.id, broughtAgentId));
      expect(await hostPlugins.act(card.id, { kind: "press" }, { personId: "mia", isOwner: false, mayApprove: false })).toEqual({ presses: 1 });

      // 5. Brought agent cannot start conversations on the room host via plugin tools.
      const handOver = callTool("hand_over", { profile: "Builder", task: "Do stuff" });
      await new Promise((r) => setTimeout(r, 20));
      rooms.approve(room.id, broughtAgentId, rooms.approvals(room.id)[0]!.request.permissionId, "allow", "ava");
      expect(await handOver).toEqual({ isError: true, text: "Brought agents cannot start conversations on the room's machine." });

      // 6. Brought agent opens Counter app (gated), reads app_state directly (no approval!), and applies a change (gated).
      const openCall = callTool("app_open", { app: "counter", file: "brought.counter.json" });
      await new Promise((r) => setTimeout(r, 20));
      rooms.approve(room.id, broughtAgentId, rooms.approvals(room.id)[0]!.request.permissionId, "allow", "ava");
      expect((await openCall).text).toContain("Counter is open on brought.counter.json");
      const openDoc = hostApps.openApps().find(({ file }) => file === "brought.counter.json")!;
      expect(openDoc.conversationId).toBe(agentStandIn(room.id, broughtAgentId));
      expect(hostApps.isOpenInRoom(openDoc.documentId, room.id, "counter")).toBe(true);

      // Read-only app_state runs immediately without any approval card!
      const stateCall = await callTool("app_state", { app: "counter" });
      expect(stateCall.isError).toBe(false);
      expect(stateCall.text).toContain("Counter on brought.counter.json");
      expect(rooms.approvals(room.id)).toHaveLength(0);

      // Taking out the brought agent forgets its open app pointer.
      rooms.takeAgentOut(room.id, broughtAgentId, hostStore.ownerId());
      expect(hostApps.isOpenInRoom(openDoc.documentId, room.id, "counter")).toBe(false);

      hostApps.stop();
    } finally {
      rmSync(workspaceDir, { recursive: true, force: true });
      rmSync(emptyFolders, { recursive: true, force: true });
    }
  });

  test("a room approver can run approver-gated actions on a brought agent's plugin item, while a non-approver or another room's approver cannot", async () => {
    const { store, startedConversations } = await roomPluginHarness();
    store.insertPerson({ id: "zoe", name: "Zoe", color: null });
    store.insertRoom({
      id: "r2",
      name: "Other",
      workspaceId: "w1",
      agents: [],
      people: [{ personId: "zoe", role: "approver" }],
      permissions: DEFAULT_PERMISSION_PRESET,
      peoplesTasksWait: true,
      claudeSetup: ALL_OF_CLAUDE_SETUP,
      agentsReadGuests: true,
      membersBringAgents: true,
      broughtAgentsFollowPermissions: false,
      sandbox: NO_SANDBOX,
      plugins: [],
      createdAt: 2,
    });
    const guarded = new CanvasPlugins(store, { publishToConversation: () => {}, publishToRoom: () => {} } as unknown as Hub, [
      {
        folder: "/tmp/g",
        manifest: { name: "guard", title: "Guard", version: "1.0.0", api: 25, canvas: { host: "h.ts", view: "v.js" } },
        view: { code: new Uint8Array(), hash: "h" },
        host: {
          items: { x: { icon: "x", placement: "page" } },
          tools: {},
          async action(_item, action, ctx) {
            if (action === "start") return ctx.startConversation({ profile: "Builder", prompt: "follow up" });
          },
        },
      },
    ]);
    guarded.startsConversationsWith((_c, _p, profileName, prompt) => {
      startedConversations.push(`${profileName}:${prompt}`);
      return { id: "child-brought", profile: profileName };
    });

    store.addBroughtAgent("r1", "brought-agent-1", { personId: "mia", name: "Coder", harness: "claude" }, true);
    const broughtItem: PluginCanvasItem = {
      id: "brought-g1",
      conversationId: agentStandIn("r1", "brought-agent-1"),
      kind: "plugin",
      plugin: "guard",
      type: "x",
      icon: "x",
      placement: "page",
      title: "Brought Guard",
      data: {},
      status: "shown",
      createdAt: 3,
      updatedAt: 3,
    };
    store.saveRoomBroughtCanvasItem("r1", "brought-agent-1", broughtItem);

    const avaActor = pluginActionActor(store, broughtItem.id, { personId: "ava", isOwner: false });
    const miaActor = pluginActionActor(store, broughtItem.id, { personId: "mia", isOwner: false });
    const zoeActor = pluginActionActor(store, broughtItem.id, { personId: "zoe", isOwner: false });

    expect(avaActor).toEqual({ personId: "ava", isOwner: false, mayApprove: true });
    expect(miaActor).toEqual({ personId: "mia", isOwner: false, mayApprove: false });
    expect(zoeActor).toEqual({ personId: "zoe", isOwner: false, mayApprove: false });

    await expect(guarded.act(broughtItem.id, "start", miaActor)).rejects.toThrow(/Only the room's owner or an approver/);
    await expect(guarded.act(broughtItem.id, "start", zoeActor)).rejects.toThrow(/Only the room's owner or an approver/);
    expect(await guarded.act(broughtItem.id, "start", avaActor)).toEqual({ id: "child-brought", profile: "Builder" });
    expect(startedConversations).toEqual(["Builder:follow up"]);
  });
});

describe("room tabs and room posting (API 28)", () => {
  test("roomTab exposes room agents, isolates room storage, posts with fromPlugin, hears roomAnswer, and gates background rooms() to enabled rooms", async () => {
    const store = storeWithConversation();
    store.saveProfile(profile);
    store.insertPerson({ id: "mia", name: "Mia", color: null });
    const baseRoom = {
      workspaceId: "w1",
      agents: [{ profileId: "p1", conversationId: null, answering: null, model: null, effort: null, variables: {}, wholeHostEnvironment: false }],
      people: [],
      permissions: DEFAULT_PERMISSION_PRESET,
      peoplesTasksWait: true,
      claudeSetup: ALL_OF_CLAUDE_SETUP,
      agentsReadGuests: true,
      membersBringAgents: true,
      broughtAgentsFollowPermissions: false,
      sandbox: NO_SANDBOX,
      createdAt: 1,
    };
    store.insertRoom({ ...baseRoom, id: "r1", name: "Enabled Room", plugins: ["sched"] });
    store.insertRoom({ ...baseRoom, id: "r2", name: "Quiet Room", plugins: [] });
    store.addBroughtAgent("r1", "b1", { personId: "mia", name: "Coder", harness: "opencode" }, true);

    const posted: { roomId: string; pluginTitle: string; text: string; tags?: string[] }[] = [];
    const answers: { roomId: string; messageId: string; agentId: string; ended: string }[] = [];
    const tabPublished: ServerMessage[] = [];
    const hub = {
      publishToConversation: () => {},
      publishToRoom: () => {},
      publishToRoomTabs: (_roomId: string, msg: ServerMessage) => tabPublished.push(msg),
    } as unknown as Hub;

    let bgRooms: string[] = [];
    const plugins = new CanvasPlugins(store, hub, [
      {
        folder: "/tmp/sched",
        manifest: { name: "sched", title: "Scheduler", version: "1.0.0", api: 28, postsInRooms: true, canvas: { host: "h.ts", view: "v.js" } },
        view: { code: new Uint8Array(), hash: "h" },
        host: {
          items: {},
          tools: {},
          background(ctx) {
            bgRooms = ctx.rooms().map(({ id }) => id);
          },
          roomTab: {
            state(ctx) {
              return { room: ctx.room.name, count: ctx.storage.get("n") ?? 0, agents: ctx.agents() };
            },
            action(action, ctx) {
              const asked = action as { kind: string; text?: string; tags?: string[] };
              if (asked.kind === "inc") {
                const n = Number(ctx.storage.get("n") ?? 0) + 1;
                ctx.storage.set("n", n);
                ctx.changed();
                return n;
              }
              if (asked.kind === "post") return ctx.postMessage({ text: asked.text ?? "", tags: asked.tags });
              return null;
            },
          },
          roomAnswer(event, ctx) {
            answers.push({ roomId: ctx.room.id, messageId: event.messageId, agentId: event.agentId, ended: event.ended });
          },
        },
      },
      {
        folder: "/tmp/nopost",
        manifest: { name: "nopost", title: "NoPost", version: "1.0.0", api: 28, canvas: { host: "h.ts", view: "v.js" } },
        view: { code: new Uint8Array(), hash: "h2" },
        host: {
          items: {},
          tools: {},
          roomTab: {
            state: () => ({}),
            action: (_a, ctx) => ctx.postMessage({ text: "nope" }),
          },
        },
      },
    ]);
    plugins.postsInRoomsWith((roomId, pluginTitle, post) => {
      posted.push({ roomId, pluginTitle, text: post.text, tags: post.tags });
      return { id: "m-1", roomId, at: 1234 };
    });

    // background.rooms() sees ONLY enabled rooms
    plugins.startBackgroundWork();
    expect(bgRooms).toEqual(["r1"]);

    // roomTabTitles & roomTabStateMessages
    expect(plugins.roomTabTitles()).toEqual({ sched: "Scheduler", nopost: "NoPost" });
    const r1States = await Promise.all(plugins.roomTabStateMessages("r1"));
    expect(r1States).toHaveLength(1);
    expect(r1States[0]).toMatchObject({
      type: "room-tab.state",
      plugin: "sched",
      roomId: "r1",
      shown: true,
      problem: null,
      state: {
        room: "Enabled Room",
        count: 0,
        agents: [
          { id: "p1", name: "Builder", agent: "claude", brought: false, here: true },
          { id: "b1", name: "Coder (Mia)", agent: "opencode", brought: true, here: true },
        ],
      },
    });
    expect(await Promise.all(plugins.roomTabStateMessages("r2"))).toEqual([]);

    // Actions work on enabled room, refuse disabled room, and refuse postMessage without postsInRooms
    expect(await plugins.actInRoomTab("sched", "r1", { kind: "inc" })).toBe(1);
    expect(await plugins.actInRoomTab("sched", "r1", { kind: "post", text: "Morning check", tags: ["p1"] })).toEqual({ id: "m-1", roomId: "r1", at: 1234 });
    expect(posted).toEqual([{ roomId: "r1", pluginTitle: "Scheduler", text: "Morning check", tags: ["p1"] }]);
    await expect(plugins.actInRoomTab("sched", "r2", { kind: "inc" })).rejects.toThrow(/not enabled/);

    store.setRoomPlugins("r1", ["nopost", "sched"]);
    await expect(plugins.actInRoomTab("nopost", "r1", {})).rejects.toThrow(/postsInRooms/);

    // roomAnswer reaches enabled rooms only
    plugins.roomAnswered("r1", { roomId: "r1", messageId: "m-1", answerId: "a-1", agentId: "p1", ended: "finished", at: 2000 });
    plugins.roomAnswered("r2", { roomId: "r2", messageId: "m-2", answerId: "a-2", agentId: "p1", ended: "finished", at: 2001 });
    expect(answers).toEqual([{ roomId: "r1", messageId: "m-1", agentId: "p1", ended: "finished" }]);

    // Debounced state push after changed()
    await new Promise((r) => setTimeout(r, 140));
    expect(tabPublished.some((m) => m.type === "room-tab.state" && m.plugin === "sched" && (m.state as { count: number }).count === 1)).toBe(true);
  });

  test("person admission and person view let approvers act on room tabs, let members view read-only, and hide room tabs from guests", () => {
    const store = storeWithConversation();
    for (const [id, name] of [["ava", "Ava"], ["mia", "Mia"], ["gus", "Gus"]] as const) {
      store.insertPerson({ id, name, color: null });
    }
    store.insertRoom({
      id: "r1",
      name: "Studio",
      workspaceId: "w1",
      agents: [],
      people: [
        { personId: "ava", role: "approver" },
        { personId: "mia", role: "member" },
        { personId: "gus", role: "guest" },
      ],
      permissions: DEFAULT_PERMISSION_PRESET,
      peoplesTasksWait: true,
      claudeSetup: ALL_OF_CLAUDE_SETUP,
      agentsReadGuests: true,
      membersBringAgents: true,
      broughtAgentsFollowPermissions: false,
      sandbox: NO_SANDBOX,
      plugins: ["routines"],
      createdAt: 1,
    });

    const personIn = (personId: string): PersonInRooms => ({
      roleIn: (roomId) => store.findRoom(roomId)?.people.find((p) => p.personId === personId)?.role ?? null,
      conversationBehind: () => null,
      isPluginEnabledInRoom: (roomId, plugin) => store.findRoom(roomId)?.plugins.includes(plugin) === true,
    });

    // Subscribe: approver & member allowed; guest refused
    expect(admittedFromPerson({ type: "room-tab.subscribe", roomId: "r1" }, personIn("ava"))).toEqual({ type: "room-tab.subscribe", roomId: "r1" });
    expect(admittedFromPerson({ type: "room-tab.subscribe", roomId: "r1" }, personIn("mia"))).toEqual({ type: "room-tab.subscribe", roomId: "r1" });
    expect(() => admittedFromPerson({ type: "room-tab.subscribe", roomId: "r1" }, personIn("gus"))).toThrow();

    // Action: only approver on enabled plugin allowed; member, guest, and unenabled plugin refused
    expect(admittedFromPerson({ type: "room-tab.action", requestId: "req-1", plugin: "routines", roomId: "r1", action: {} }, personIn("ava"))).toBeDefined();
    expect(() => admittedFromPerson({ type: "room-tab.action", requestId: "req-2", plugin: "routines", roomId: "r1", action: {} }, personIn("mia"))).toThrow();
    expect(() => admittedFromPerson({ type: "room-tab.action", requestId: "req-3", plugin: "routines", roomId: "r1", action: {} }, personIn("gus"))).toThrow();
    expect(() => admittedFromPerson({ type: "room-tab.action", requestId: "req-4", plugin: "other", roomId: "r1", action: {} }, personIn("ava"))).toThrow();

    // Person view: room-tab.state visible to approver & member for enabled plugin; hidden from guest & unenabled plugin
    const filter = personView(store, () => ({ routines: "/apps/routines/v.js" }), undefined, () => ({ routines: "Routines", other: "Other" }));
    const sock = (personId: string) =>
      ({ personId, isOwner: false, roomsShown: new Set(["r1"]), roomSubscriptions: new Set(["r1"]), roomTabSubscriptions: new Set(["r1"]), agentConversationsShown: new Map(), carriesAgents: false }) as unknown as SocketData;

    const stateMsg: ServerMessage = { type: "room-tab.state", plugin: "routines", roomId: "r1", seq: 1, shown: true, state: { ok: true }, problem: null };
    const otherMsg: ServerMessage = { type: "room-tab.state", plugin: "other", roomId: "r1", seq: 2, shown: true, state: {}, problem: null };
    expect(filter(stateMsg, sock("ava"))).toEqual([stateMsg]);
    expect(filter(stateMsg, sock("mia"))).toEqual([stateMsg]);
    expect(filter(stateMsg, sock("gus"))).toEqual([]);
    expect(filter(otherMsg, sock("ava"))).toEqual([]);

    // plugins.views exposes roomTabs to non-guests, omits for guests
    expect(filter({ type: "plugins.views", installedApps: [], canvasViews: { routines: "/apps/routines/v.js" } }, sock("mia"))).toEqual([
      { type: "plugins.views", installedApps: [], canvasViews: { routines: "/apps/routines/v.js" }, roomTabs: { routines: "Routines" } },
    ]);
    expect(filter({ type: "plugins.views", installedApps: [], canvasViews: { routines: "/apps/routines/v.js" } }, sock("gus"))).toEqual([
      { type: "plugins.views", installedApps: [], canvasViews: { routines: "/apps/routines/v.js" } },
    ]);
  });

  test("RoomService.postFromPlugin stores fromPlugin, starts host agent thread without waiting, and emits room.message", () => {
    const dir = mkdtempSync(join(tmpdir(), "mirador-room-post-"));
    try {
      const store = storeWithConversation();
      store.saveProfile(profile);
      const published: ServerMessage[] = [];
      const askedPrompts: string[] = [];
      const hub = {
        broadcast: (m: ServerMessage) => published.push(m),
        publishToRoom: (_roomId: string, m: ServerMessage) => published.push(m),
        carriesAgentsOf: () => false,
        sendToAgentsOf: () => false,
      } as unknown as Hub;
      const sessions = {
        startInRoom: (_roomId: string, workspaceId: string, launch: { harness: "claude"; profileId: string }, title: string) => {
          const c = { ...store.findConversation("c1")!, id: "c-room-1", workspaceId, harness: launch.harness, profileId: launch.profileId, title, roomId: _roomId };
          store.insertConversation(c);
          return c;
        },
        send: (_conversationId: string, text: string) => {
          askedPrompts.push(text);
          return Promise.resolve();
        },
        isRunning: () => false,
        cancelInRoom: () => Promise.resolve(),
        startAfreshInRoom: () => {},
        deleteWithAllItHolds: () => {},
        isSessionOpen: () => false,
        setRoomModel: () => {},
        clearSession: () => {},
      } as unknown as RoomSessions;
      const rooms = new RoomService(store, hub, sessions, { notify: () => {} } as unknown as SystemNotifications, dir);
      const room = rooms.create("Ops", "w1", ["p1"], DEFAULT_PERMISSION_PRESET);
      const posted = rooms.postFromPlugin(room.id, "Routines", { text: "Daily check", tags: ["p1"] });
      expect(posted.fromPlugin).toBe("Routines");
      expect(posted.tags).toEqual(["p1"]);
      expect(store.findRoomMessage(posted.id)?.fromPlugin).toBe("Routines");
      expect(askedPrompts).toHaveLength(1);
      expect(askedPrompts[0]).toContain("Daily check");
      expect(published.some((m) => m.type === "room.message" && m.message.id === posted.id && m.message.fromPlugin === "Routines")).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
