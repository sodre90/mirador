import { afterAll, describe, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadPlugins } from "../host/apps/plugins.ts";
import { loadConfig } from "../host/config.ts";
import { ConversationService } from "../host/conversations.ts";
import { Hub } from "../host/hub.ts";
import { Store } from "../host/store.ts";
import { SystemNotifications } from "../host/system-notifications.ts";
import type { CanvasHost, PluginBackgroundContext, WorkspaceConversationStart } from "../shared/canvas-plugins.ts";
import type { PluginFold, Profile } from "../shared/model.ts";
import type { ServerMessage } from "../shared/protocol.ts";
import type { NotificationReason } from "../shared/system-notifications.ts";
import type { SessionConfigOption } from "@agentclientprotocol/sdk/unstable";
import starter from "./fixtures/background-plugins/starter/host.ts";
import { canvasPluginHost, storeWithConversation } from "./canvas-plugin-host.ts";

const FIXTURES = join(import.meta.dir, "fixtures", "background-plugins");
const FIXTURES_NAMING_PROFILES = join(import.meta.dir, "fixtures", "plugins-naming-profiles");
const settled = () => new Promise((resolve) => setTimeout(resolve, 150));
const scratch = mkdtempSync(join(tmpdir(), "plugin-background-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const profile = (id: string, name: string, harness: Profile["harness"]) =>
  ({ id, name, harness, environment: "", prelaunch: "", model: null, mode: null, effort: null, bypassPermissions: false, askMode: "wait", color: null, pluginsOff: [], createdAt: 1 }) as Profile;

/** The model choice of a Claude Code whose environment names the model behind its sonnet alias. */
const sonnetNamed = (name: string): SessionConfigOption => ({ id: "model", name: "Model", category: "model", type: "select", currentValue: "sonnet", options: [{ value: "sonnet", name }] });

function storeWithProfiles() {
  const store = storeWithConversation();
  store.saveProfile(profile("p2", "Night runs", "codex"));
  store.saveProfile(profile("p1", "Claude", "claude"));
  return store;
}

/** The starter plugin, with what Mirador was asked to start in a workspace for it. */
async function starterHost(hosts: Record<string, CanvasHost> = {}, store = storeWithProfiles(), folder = FIXTURES) {
  const host = await canvasPluginHost(folder, store, hosts);
  const starts: { workspaceId: string; pluginTitle: string; start: Omit<WorkspaceConversationStart, "fold">; ownedBy: { plugin: string; fold?: PluginFold } }[] = [];
  host.plugins.startsWorkspaceConversationsWith(async (workspaceId, pluginTitle, start, ownedBy) => {
    starts.push({ workspaceId, pluginTitle, start, ownedBy });
    return { id: "started", profile: store.findProfile(start.profileId)!.name };
  });
  const broughtUp: { workspaceId: string; plugin: string; conversationId: string }[] = [];
  host.plugins.bringsUpConversationsWith((workspaceId, plugin, conversationId) => void broughtUp.push({ workspaceId, plugin, conversationId }));
  return { ...host, starts, broughtUp };
}

/** The starter plugin's folder, its plugin.json for that API. */
function starterForApi(api: number) {
  const folder = mkdtempSync(join(scratch, "plugins-"));
  cpSync(join(FIXTURES, "starter"), join(folder, "starter"), { recursive: true });
  const manifestFile = join(folder, "starter", "plugin.json");
  writeFileSync(manifestFile, JSON.stringify({ ...JSON.parse(readFileSync(manifestFile, "utf8")), api }));
  return folder;
}

/** A tab whose action starts the conversation it is given, or brings up the one it names. */
const passingTab: NonNullable<CanvasHost["workspaceTab"]> = {
  state: () => ({}),
  action: (action, { startConversation, bringUp }) => {
    const asked = action as { start?: WorkspaceConversationStart; bringUp?: string };
    return asked.start ? startConversation(asked.start) : bringUp(asked.bringUp!);
  },
};

describe("a plugin's background work", () => {
  test("starts once Mirador asks, with the workspaces open and each one's context as its tab has it", async () => {
    let handed: PluginBackgroundContext | undefined;
    const { plugins } = await starterHost({ starter: { ...starter, background: (context) => void (handed = context) } });
    expect(handed).toBeUndefined();
    plugins.startBackgroundWork();
    expect(handed!.workspaces()).toEqual([{ id: "w1", name: "p", folder: "/tmp/p" }]);
    expect(handed!.inWorkspace("w1").workspace).toEqual({ id: "w1", name: "p", folder: "/tmp/p" });
    expect(() => handed!.inWorkspace("nowhere")).toThrow("No workspace nowhere is open in Mirador.");
  });

  test("keeps what it stores for a workspace where the workspace's tab finds it", async () => {
    let handed: PluginBackgroundContext | undefined;
    const tab = { state: ({ storage }: { storage: { get(key: string): unknown } }) => ({ lastRun: storage.get("last-run") ?? null }) };
    const { plugins } = await starterHost({ starter: { ...starter, background: (context) => void (handed = context), workspaceTab: tab } });
    plugins.startBackgroundWork();
    handed!.inWorkspace("w1").storage.set("last-run", 42);
    handed!.storage.set("everywhere", true);
    const [message] = await Promise.all(plugins.workspaceTabStateMessages("w1"));
    expect(message).toMatchObject({ state: { lastRun: 42 } });
    expect(handed!.inWorkspace("w1").sharedStorage.get("everywhere")).toBe(true);
  });

  test("that throws, at once or later, is the plugin's alone: other plugins' work still starts", async () => {
    const started: string[] = [];
    const folder = mkdtempSync(join(scratch, "plugins-"));
    cpSync(join(FIXTURES, "starter"), join(folder, "starter"), { recursive: true });
    cpSync(join(FIXTURES, "starter"), join(folder, "second"), { recursive: true });
    const secondManifest = join(folder, "second", "plugin.json");
    writeFileSync(secondManifest, readFileSync(secondManifest, "utf8").replace('"name": "starter"', '"name": "second"'));
    const { plugins } = await canvasPluginHost(folder, storeWithProfiles(), {
      starter: {
        ...starter,
        background: () => {
          throw new Error("broken at once");
        },
      },
      second: { ...starter, background: async () => void started.push("second") },
    });
    plugins.startBackgroundWork();
    expect(started).toEqual(["second"]);
  });
});

describe("a plugin's workspace context", () => {
  test("lists Mirador's profiles by name, each with its id and the agent it runs", async () => {
    const { plugins } = await starterHost();
    const [message] = await Promise.all(plugins.workspaceTabStateMessages("w1"));
    expect(message).toMatchObject({ state: { profiles: [{ id: "p1", name: "Claude" }, { id: "p2", name: "Night runs" }] } });
    let handed: PluginBackgroundContext | undefined;
    const withBackground = await starterHost({ starter: { ...starter, background: (context) => void (handed = context) } });
    withBackground.plugins.startBackgroundWork();
    expect(handed!.inWorkspace("w1").profiles()).toEqual([
      { id: "p1", name: "Claude", agent: "claude", model: null, effort: null },
      { id: "p2", name: "Night runs", agent: "codex", model: null, effort: null },
    ]);
  });

  test("names a profile's model as its agent last said, not as an older conversation on the profile listed it", async () => {
    const store = storeWithProfiles();
    store.saveProfile({ ...store.findProfile("p1")!, model: "sonnet" });
    store.updateConversation({ ...store.findConversation("c1")!, profileId: "p1", configOptions: [sonnetNamed("qwen3.8-flash")] });
    let handed: PluginBackgroundContext | undefined;
    const { plugins } = await starterHost({ starter: { ...starter, background: (context) => void (handed = context) } }, store);
    plugins.startBackgroundWork();
    const modelOfClaude = () => handed!.inWorkspace("w1").profiles().find(({ id }) => id === "p1")!.model;
    expect(modelOfClaude(), "before its agent answered").toEqual({ id: "sonnet", name: "qwen3.8-flash" });
    plugins.knowsProfileChoicesWith(() => [sonnetNamed("mistral-5-nano")]);
    expect(modelOfClaude()).toEqual({ id: "sonnet", name: "mistral-5-nano" });
  });

  test("a tab whose state lists the profiles gets it again, in every workspace, when a profile is saved or deleted", async () => {
    const { plugins, toPluginTabs } = await starterHost();
    await Promise.all(plugins.workspaceTabStateMessages("w1"));
    plugins.profilesChanged();
    await settled();
    expect(toPluginTabs).toEqual([
      expect.objectContaining({ type: "plugin-tab.state", plugin: "starter", workspaceId: "w1", state: { profiles: [{ id: "p1", name: "Claude" }, { id: "p2", name: "Night runs" }] } }),
    ]);
  });

  test("asks a profile's agent for its models and the efforts of the model it starts on, grouped models listed one by one", async () => {
    let handed: PluginBackgroundContext | undefined;
    const { plugins } = await starterHost({ starter: { ...starter, background: (context) => void (handed = context) } });
    const asked: string[] = [];
    plugins.asksProfileChoicesWith(async (profileId): Promise<SessionConfigOption[]> => {
      asked.push(profileId);
      return [
        { id: "mode", name: "Mode", category: "mode", type: "select", currentValue: "default", options: [{ value: "default", name: "Default" }] },
        {
          id: "model",
          name: "Model",
          category: "model",
          type: "select",
          currentValue: "default",
          options: [
            { group: "large", name: "Large", options: [{ value: "default", name: "Default (recommended)" }, { value: "opus", name: "Opus" }] },
            { group: "small", name: "Small", options: [{ value: "haiku", name: "Haiku" }] },
          ],
        },
        { id: "effort", name: "Effort", category: "thought_level", type: "select", currentValue: "low", options: [{ value: "low", name: "Low" }, { value: "high", name: "High" }] },
      ];
    });
    plugins.startBackgroundWork();
    expect(await handed!.inWorkspace("w1").profileChoices("p1")).toEqual({
      models: [
        { id: "default", name: "Default (recommended)" },
        { id: "opus", name: "Opus" },
        { id: "haiku", name: "Haiku" },
      ],
      efforts: [
        { id: "low", name: "Low" },
        { id: "high", name: "High" },
      ],
    });
    expect(asked).toEqual(["p1"]);
  });

  test("passes on an agent that didn't answer as null, and one that offers no choice of model or effort as none", async () => {
    let handed: PluginBackgroundContext | undefined;
    const { plugins } = await starterHost({ starter: { ...starter, background: (context) => void (handed = context) } });
    plugins.startBackgroundWork();
    plugins.asksProfileChoicesWith(async () => null);
    expect(await handed!.inWorkspace("w1").profileChoices("p1")).toBeNull();
    plugins.asksProfileChoicesWith(async () => [{ id: "mode", name: "Mode", category: "mode", type: "select", currentValue: "default", options: [{ value: "default", name: "Default" }] }]);
    expect(await handed!.inWorkspace("w1").profileChoices("p2")).toEqual({ models: [], efforts: [] });
  });

  test("a tab that never read the profiles isn't asked again when they change", async () => {
    const { plugins, toPluginTabs } = await starterHost({ starter: { ...starter, workspaceTab: { state: () => ({}) } } });
    await Promise.all(plugins.workspaceTabStateMessages("w1"));
    plugins.profilesChanged();
    await settled();
    expect(toPluginTabs).toEqual([]);
  });

  test("starts a conversation in its workspace, shown as the plugin's, for a plugin whose plugin.json says it does", async () => {
    const { plugins, starts } = await starterHost();
    expect(await plugins.actInWorkspaceTab("starter", "w1", { profileId: "p2" })).toEqual({ id: "started", profile: "Night runs" });
    expect(starts).toEqual([{ workspaceId: "w1", pluginTitle: "Starter", start: { profileId: "p2", prompt: "Check the results", title: "Results" }, ownedBy: { plugin: "starter" } }]);
  });

  test("refuses to start one for a plugin whose plugin.json doesn't say it does", async () => {
    const folder = mkdtempSync(join(scratch, "plugins-"));
    cpSync(join(FIXTURES, "starter"), join(folder, "starter"), { recursive: true });
    const manifestFile = join(folder, "starter", "plugin.json");
    const { startsConversations: _, ...manifest } = JSON.parse(readFileSync(manifestFile, "utf8"));
    writeFileSync(manifestFile, JSON.stringify(manifest));
    const { plugins } = await canvasPluginHost(folder, storeWithProfiles());
    expect(plugins.actInWorkspaceTab("starter", "w1", { profileId: "p1" })).rejects.toThrow(
      "Starter can't start conversations of its own: its plugin.json doesn't set startsConversations.",
    );
  });
});

describe("a plugin's fold for the conversations it starts", () => {
  const start = { profileId: "p2", prompt: "Check the price", title: "Price watch · 12 Dec" };

  test("keeps a conversation in the fold it names, by the plugin's name, for a plugin for API 35", async () => {
    const { plugins, starts } = await starterHost({ starter: { ...starter, workspaceTab: passingTab } }, storeWithProfiles(), starterForApi(35));
    await plugins.actInWorkspaceTab("starter", "w1", { start: { ...start, fold: { key: "r1", name: "  Price watch  " } } });
    expect(starts).toEqual([{ workspaceId: "w1", pluginTitle: "Starter", start, ownedBy: { plugin: "starter", fold: { key: "r1", name: "Price watch" } } }]);
  });

  test("lets a plugin for an older API start one in the list, whatever it asks", async () => {
    const { plugins, starts } = await starterHost({ starter: { ...starter, workspaceTab: passingTab } }, storeWithProfiles(), starterForApi(34));
    await plugins.actInWorkspaceTab("starter", "w1", { start: { ...start, fold: { key: "r1", name: "Price watch" } } });
    expect(starts).toEqual([{ workspaceId: "w1", pluginTitle: "Starter", start, ownedBy: { plugin: "starter" } }]);
  });

  test("refuses a fold without a key or a name", async () => {
    const { plugins, starts } = await starterHost({ starter: { ...starter, workspaceTab: passingTab } }, storeWithProfiles(), starterForApi(35));
    for (const fold of [{ key: "", name: "Price watch" }, { key: "r1", name: " " }, { key: "r1" }]) {
      expect(plugins.actInWorkspaceTab("starter", "w1", { start: { ...start, fold } })).rejects.toThrow("fold takes { key, name }: a key and a name that aren't empty, both text.");
    }
    expect(starts).toEqual([]);
  });

  test("brings one up in the tab's workspace, as the plugin's", async () => {
    const { plugins, broughtUp } = await starterHost({ starter: { ...starter, workspaceTab: passingTab } }, storeWithProfiles(), starterForApi(35));
    await plugins.actInWorkspaceTab("starter", "w1", { bringUp: "run-1" });
    expect(broughtUp).toEqual([{ workspaceId: "w1", plugin: "starter", conversationId: "run-1" }]);
  });
});

describe("a plugin for an API before 23, which names profiles", () => {
  async function olderStarter() {
    const { plugins } = await canvasPluginHost(FIXTURES_NAMING_PROFILES, storeWithProfiles());
    const starts: WorkspaceConversationStart[] = [];
    plugins.startsWorkspaceConversationsWith(async (_workspaceId, _pluginTitle, start) => {
      starts.push(start);
      return { id: "started", profile: "Night runs" };
    });
    const asked: string[] = [];
    plugins.asksProfileChoicesWith(async (profileId) => {
      asked.push(profileId);
      return [{ id: "effort", name: "Effort", category: "thought_level", type: "select", currentValue: "low", options: [{ value: "low", name: "Low" }] }];
    });
    const act = (action: unknown) => plugins.actInWorkspaceTab("older-starter", "w1", action);
    return { act, starts, asked };
  }

  test("starts a conversation on the profile of that name, whatever its case", async () => {
    const { act, starts } = await olderStarter();
    expect(await act({ profile: "night runs" })).toEqual({ id: "started", profile: "Night runs" });
    expect(starts).toEqual([{ profileId: "p2", prompt: "Check the older results", title: "Older results" }]);
  });

  test("asks the choices of the profile of that name", async () => {
    const { act, asked } = await olderStarter();
    expect(await act({ profile: "Claude", choices: true })).toEqual({ models: [], efforts: [{ id: "low", name: "Low" }] });
    expect(asked).toEqual(["p1"]);
  });

  test("is told the profiles there are when none has that name", async () => {
    const { act, starts, asked } = await olderStarter();
    const unknown = "There is no profile named Gone; the profiles are Claude, Night runs.";
    await expect(act({ profile: "Gone" })).rejects.toThrow(unknown);
    await expect(act({ profile: "Gone", choices: true })).rejects.toThrow(unknown);
    expect([starts, asked]).toEqual([[], []]);
  });
});

describe("loading a plugin with background work", () => {
  function starterCopy(change: (manifest: Record<string, unknown>) => Record<string, unknown>, hostSource?: string) {
    const folder = mkdtempSync(join(scratch, "plugins-"));
    cpSync(join(FIXTURES, "starter"), join(folder, "starter"), { recursive: true });
    const manifestFile = join(folder, "starter", "plugin.json");
    writeFileSync(manifestFile, JSON.stringify(change(JSON.parse(readFileSync(manifestFile, "utf8")))));
    if (hostSource) writeFileSync(join(folder, "starter", "host.ts"), hostSource);
    return folder;
  }

  test("refuses background work in a plugin for an API before it, and background that isn't a function", async () => {
    const older = await loadPlugins(starterCopy((manifest) => ({ ...manifest, api: 10 }), `export default { items: {}, tools: {}, background() {} };`));
    expect(older.problems.map(({ message }) => message)).toEqual(["the canvas host module works in the background, which plugin API 11 brought; plugin.json names API 10"]);
    const notAFunction = await loadPlugins(starterCopy((manifest) => manifest, `export default { items: {}, tools: {}, background: "nightly" };`));
    expect(notAFunction.problems.map(({ message }) => message)).toEqual(["the canvas host module needs background only as a function"]);
  });

  test("takes startsConversations in plugin.json only as true or false", async () => {
    const unclear = await loadPlugins(starterCopy((manifest) => ({ ...manifest, startsConversations: "yes" })));
    expect(unclear.canvases).toEqual([]);
    expect(unclear.problems).toHaveLength(1);
  });
});

/** The helper profile's agent answering as `answer` says when asked what it offers, with what plugins heard of it; conversation c1 on it hears its agent list options. */
function agentOfHelperAnswering(conversations: ConversationService, answer: () => SessionConfigOption[] | null | Promise<SessionConfigOption[] | null>) {
  const service = conversations as unknown as {
    askProfileChoices: () => Promise<SessionConfigOption[] | null>;
    profileChoicesCache: Map<string, { at: number }>;
    saveConfigOptions: (conversationId: string, configOptions: SessionConfigOption[]) => void;
  };
  service.askProfileChoices = async () => answer();
  const heard: string[] = [];
  conversations.hearProfileChoicesWith((profileId) => void heard.push(profileId));
  const askedLongAgo = () => void (service.profileChoicesCache.get("helper")!.at = 0);
  const conversationListed = (configOptions: SessionConfigOption[]) => service.saveConfigOptions("c1", configOptions);
  return { heard, askedLongAgo, conversationListed };
}

/**
 * A conversation service whose Helper profile's agent answers each prompt at once, or once `turnHeld` settles, or fails
 * with `fails`, with the prompts it got; with `told`, what it tells the user goes there.
 */
function serviceWithHelper({ told, turnHeld, fails }: { told?: { conversationId: string; kind: NotificationReason["kind"] }[]; turnHeld?: Promise<void>; fails?: string } = {}) {
  const store = new Store(":memory:");
  const project = join(scratch, `project-${crypto.randomUUID()}`);
  mkdirSync(project);
  store.saveProfile({ ...profile("helper", "Helper", "opencode"), bypassPermissions: true, askMode: "next-message" });
  store.insertWorkspace({ id: "w1", name: "p", path: project, defaultLaunch: { harness: "opencode", profileId: null }, createdAt: 1 });
  const config = loadConfig({ MIRADOR_DATA_DIR: join(scratch, `data-${crypto.randomUUID()}`) });
  const notifications = new SystemNotifications(store, new Hub());
  if (told) notifications.notify = (conversationId, reason) => void told.push({ conversationId, kind: reason.kind });
  const hub = new Hub();
  const published: ServerMessage[] = [];
  const broadcast = hub.broadcast.bind(hub);
  hub.broadcast = (message) => {
    published.push(message);
    broadcast(message);
  };
  const conversations = new ConversationService(store, hub, config, {} as never, {} as never, {} as never, notifications);
  const prompted = Promise.withResolvers<string>();
  const agent = {
    spec: { id: "opencode", label: "opencode" },
    start: async () => ({}),
    newSession: async () => ({ sessionId: "session-1" }),
    prompt: async (_sessionId: string, blocks: { type: string; text?: string }[]) => {
      prompted.resolve(blocks.map(({ text }) => text ?? "").join(""));
      await turnHeld;
      if (fails) throw new Error(fails);
      return { stopReason: "end_turn" };
    },
    closeSession: async () => {},
    stop: async () => {},
  };
  (conversations as unknown as { agentProcesses: Map<string, unknown> }).agentProcesses.set("helper", agent);
  /** The conversation as the pages heard of it last. */
  const lastPublished = (conversationId: string) =>
    published.flatMap((message) => (message.type === "conversation.upserted" && message.conversation.id === conversationId ? [message.conversation] : [])).at(-1);
  return { store, conversations, prompted: prompted.promise, lastPublished };
}

async function turnEnded(store: Store, conversationId: string, endedWith: "turn-end" | "error" = "turn-end") {
  const deadline = Date.now() + 10_000;
  while (!store.listEventsFrom(conversationId, 0).some(({ event }) => event.type === endedWith)) {
    if (Date.now() >= deadline) throw new Error(`conversation ${conversationId} did not record ${endedWith} within 10 s`);
    await Bun.sleep(20);
  }
  await settled();
}

describe("a conversation a plugin keeps in a fold", () => {
  const fold = { key: "r1", name: "Price watch" };
  const ownedBy = { plugin: "routines", fold };
  const start = { profileId: "helper", prompt: "Check the price", title: "Price watch · 12 Dec" };

  test("stands in its fold, and its turn end neither tells the user nor marks it waiting", async () => {
    const told: { conversationId: string; kind: NotificationReason["kind"] }[] = [];
    const { store, conversations } = serviceWithHelper({ told });
    const started = await conversations.startForPlugin("w1", "Routines", start, ownedBy);
    expect(conversations.get(started.id)).toMatchObject({ ownedByPlugin: "routines", pluginFold: fold });
    await turnEnded(store, started.id);
    expect(told).toEqual([]);
    expect(conversations.get(started.id).waitingFor).toBeNull();
  });

  test("brought up once its turn ended, moves into the list and tells the user as its turn end would have", async () => {
    const told: { conversationId: string; kind: NotificationReason["kind"] }[] = [];
    const { store, conversations, lastPublished } = serviceWithHelper({ told });
    const started = await conversations.startForPlugin("w1", "Routines", start, ownedBy);
    await turnEnded(store, started.id);
    conversations.bringUpForPlugin("w1", "routines", started.id);
    expect(store.findConversation(started.id)!.pluginFold).toBeUndefined();
    expect(told).toEqual([{ conversationId: started.id, kind: "finished" }]);
    expect(lastPublished(started.id)).toMatchObject({ waitingFor: "finished" });
    expect(lastPublished(started.id)!.pluginFold).toBeUndefined();
  });

  test("brought up by its plugin as it hears the turn end, tells the user once", async () => {
    const told: { conversationId: string; kind: NotificationReason["kind"] }[] = [];
    const { store, conversations } = serviceWithHelper({ told });
    conversations.hearActivityWith((conversationId, activity) => {
      if (activity.kind === "turn-ended") queueMicrotask(() => conversations.bringUpForPlugin("w1", "routines", conversationId));
    });
    const started = await conversations.startForPlugin("w1", "Routines", start, ownedBy);
    await turnEnded(store, started.id);
    expect(store.findConversation(started.id)!.pluginFold).toBeUndefined();
    expect(told).toEqual([{ conversationId: started.id, kind: "finished" }]);
  });

  test("brought up after its turn failed, tells the user it failed", async () => {
    const told: { conversationId: string; kind: NotificationReason["kind"] }[] = [];
    const { store, conversations, lastPublished } = serviceWithHelper({ told, fails: "The agent went away" });
    const started = await conversations.startForPlugin("w1", "Routines", start, ownedBy);
    await turnEnded(store, started.id, "error");
    expect(told).toEqual([]);
    conversations.bringUpForPlugin("w1", "routines", started.id);
    expect(told).toEqual([{ conversationId: started.id, kind: "error" }]);
    expect(lastPublished(started.id)).toMatchObject({ waitingFor: "error" });
  });

  test("brought up while at work, tells the user when its turn ends", async () => {
    const told: { conversationId: string; kind: NotificationReason["kind"] }[] = [];
    const turn = Promise.withResolvers<void>();
    const { store, conversations, prompted } = serviceWithHelper({ told, turnHeld: turn.promise });
    const started = await conversations.startForPlugin("w1", "Routines", start, ownedBy);
    await prompted;
    conversations.bringUpForPlugin("w1", "routines", started.id);
    expect(told).toEqual([]);
    turn.resolve();
    await turnEnded(store, started.id);
    expect(told).toEqual([{ conversationId: started.id, kind: "finished" }]);
  });

  test("written in by the user, becomes theirs: it stands in the list, and its turn ends tell them", async () => {
    const told: { conversationId: string; kind: NotificationReason["kind"] }[] = [];
    const { store, conversations, lastPublished } = serviceWithHelper({ told });
    const started = await conversations.startForPlugin("w1", "Routines", start, ownedBy);
    await turnEnded(store, started.id);
    const before = store.listEventsFrom(started.id, 0).filter(({ event }) => event.type === "turn-end").length;
    await conversations.send(started.id, "Why did the price drop?");
    expect(lastPublished(started.id)!.pluginFold).toBeUndefined();
    for (let tries = 0; tries < 100 && store.listEventsFrom(started.id, 0).filter(({ event }) => event.type === "turn-end").length === before; tries++) await Bun.sleep(20);
    await settled();
    expect(told).toEqual([{ conversationId: started.id, kind: "finished" }]);
  });

  test("once it asks the user something, becomes theirs: it stands in the list, after they answer too", async () => {
    const { store, conversations, lastPublished } = serviceWithHelper();
    const started = await conversations.startForPlugin("w1", "Routines", start, ownedBy);
    await turnEnded(store, started.id);
    const question = { id: "ask-1", conversationId: started.id, kind: "ask", title: "Which shop?", status: "waiting", createdAt: Date.now() } as const;
    store.saveCanvasItem(question);
    conversations.questionsChanged(started.id);
    expect(lastPublished(started.id)).toMatchObject({ waitingFor: "question" });
    expect(lastPublished(started.id)!.pluginFold).toBeUndefined();
    store.saveCanvasItem({ ...question, status: "answered" });
    conversations.questionsChanged(started.id);
    expect(lastPublished(started.id)!.waitingFor).toBeNull();
    expect(store.findConversation(started.id)!.pluginFold).toBeUndefined();
  });

  test("is brought up only by the plugin that keeps it, in its own workspace, and once", async () => {
    const told: { conversationId: string; kind: NotificationReason["kind"] }[] = [];
    const { store, conversations } = serviceWithHelper({ told });
    const started = await conversations.startForPlugin("w1", "Routines", start, ownedBy);
    await turnEnded(store, started.id);
    expect(() => conversations.bringUpForPlugin("w1", "delegate", started.id)).toThrow(`Conversation ${started.id} wasn't started by the delegate plugin, so it can't bring it up.`);
    expect(() => conversations.bringUpForPlugin("w2", "routines", started.id)).toThrow(`There is no conversation ${started.id} in this workspace.`);
    conversations.bringUpForPlugin("w1", "routines", started.id);
    conversations.bringUpForPlugin("w1", "routines", started.id);
    expect(told).toHaveLength(1);
  });
});

describe("a conversation a plugin starts in a workspace", () => {
  test("stands at the top of the workspace on the profile with that id, takes the profile's defaults, and works on the prompt shown as the plugin's", async () => {
    const { store, conversations, prompted } = serviceWithHelper();
    const started = await conversations.startForPlugin("w1", "Routines", { profileId: "helper", prompt: "Check last night's e2e results", title: "Daily e2e · 13 Nov" });
    expect(started).toEqual({ id: expect.any(String), profile: "Helper" });
    expect(conversations.get(started.id)).toMatchObject({
      workspaceId: "w1",
      profileId: "helper",
      title: "Daily e2e · 13 Nov",
      titleSetByUser: true,
      bypassPermissions: true,
      askMode: "next-message",
    });
    expect(conversations.get(started.id).startedBy).toBeUndefined();
    expect(await prompted).toContain("Check last night's e2e results");
    const [message] = store.listEventsFrom(started.id, 0).filter(({ event }) => event.type === "user-message");
    expect(message!.event).toMatchObject({ type: "user-message", text: "Check last night's e2e results", fromPlugin: "Routines" });
  });

  test("still starts on a profile renamed since the plugin kept its id, and gives the profile's name as it is now", async () => {
    const { store, conversations } = serviceWithHelper();
    store.saveProfile({ ...store.findProfile("helper")!, name: "Night helper" });
    const started = await conversations.startForPlugin("w1", "Routines", { profileId: "helper", prompt: "Check last night's e2e results" });
    expect(started).toEqual({ id: expect.any(String), profile: "Night helper" });
    expect(conversations.get(started.id).profileId).toBe("helper");
  });

  test("tells a plugin what the agent of the profile with that id offers", async () => {
    const { conversations } = serviceWithHelper();
    const offered: SessionConfigOption[] = [{ id: "effort", name: "Effort", category: "thought_level", type: "select", currentValue: "low", options: [{ value: "low", name: "Low" }] }];
    (conversations as unknown as { profileChoicesCache: Map<string, { at: number; model: string | null; options: SessionConfigOption[] }> }).profileChoicesCache.set("helper", { at: Date.now(), model: null, options: offered });
    expect(await conversations.profileChoicesForPlugin("helper")).toEqual(offered);
    await expect(conversations.profileChoicesForPlugin("nightly")).rejects.toThrow("No profile has the id nightly: it may have been deleted.");
  });

  test("remembers what a profile's agent answered over an older conversation's options, and tells plugins only when the answer differs", async () => {
    const { store, conversations } = serviceWithHelper();
    store.insertConversation({ ...storeWithConversation().findConversation("c1")!, profileId: "helper", configOptions: [sonnetNamed("qwen3.8-flash")] });
    let answer: SessionConfigOption[] | null = [sonnetNamed("mistral-5-nano")];
    const { heard, askedLongAgo } = agentOfHelperAnswering(conversations, () => answer);
    expect(conversations.lastKnownProfileChoices("helper"), "before its agent answered").toEqual([sonnetNamed("qwen3.8-flash")]);

    await conversations.profileChoices("helper");
    expect(conversations.lastKnownProfileChoices("helper")).toEqual([sonnetNamed("mistral-5-nano")]);
    askedLongAgo();
    await conversations.profileChoices("helper");
    expect(heard, "once: asked again, it said the same").toEqual(["helper"]);
    askedLongAgo();
    answer = null;
    await conversations.profileChoices("helper");
    expect(heard, "an agent that didn't answer tells nothing").toEqual(["helper"]);
    expect(conversations.lastKnownProfileChoices("helper")).toEqual([sonnetNamed("mistral-5-nano")]);

    conversations.restartProfile("helper");
    expect(conversations.lastKnownProfileChoices("helper"), "a launch that changed forgets the answer").toEqual([sonnetNamed("qwen3.8-flash")]);
    answer = [sonnetNamed("mistral-5-nano")];
    await conversations.profileChoices("helper");
    expect(heard).toEqual(["helper", "helper"]);
  });

  test("what a profile's agent answered outlives Mirador's restart, and goes once its agent is updated", async () => {
    const { store, conversations } = serviceWithHelper();
    store.insertConversation({ ...storeWithConversation().findConversation("c1")!, profileId: "helper", configOptions: [sonnetNamed("qwen3.8-flash")] });
    agentOfHelperAnswering(conversations, () => [sonnetNamed("mistral-5-nano")]);
    await conversations.profileChoices("helper");
    const restarted = new ConversationService(store, new Hub(), loadConfig({ MIRADOR_DATA_DIR: join(scratch, `data-${crypto.randomUUID()}`) }), {} as never, {} as never, {} as never, new SystemNotifications(store, new Hub()));
    expect(restarted.lastKnownProfileChoices("helper")).toEqual([sonnetNamed("mistral-5-nano")]);

    restarted.restartAgentOnceIdle("opencode");
    expect(restarted.lastKnownProfileChoices("helper"), "an updated agent may name its models anew").toEqual([sonnetNamed("qwen3.8-flash")]);

    store.saveProfile({ ...store.findProfile("helper")!, id: "local", name: "Claude Local", harness: "claude" });
    store.setOfferedOptions("local", [sonnetNamed("mistral-5-nano")]);
    restarted.restartClaudeAgents();
    expect(store.offeredOptionsOf("local"), "another Claude Code program may name its models anew").toBeNull();

    store.setOfferedOptions("local", [sonnetNamed("mistral-5-nano")]);
    store.deleteProfile("local");
    expect(store.offeredOptionsOf("local"), "a deleted profile leaves no answer behind").toBeNull();
  });

  test("drops an answer that comes after the profile's launch changed", async () => {
    const { conversations } = serviceWithHelper();
    const late = Promise.withResolvers<SessionConfigOption[] | null>();
    const { heard } = agentOfHelperAnswering(conversations, () => late.promise);
    const asking = conversations.profileChoices("helper");
    conversations.restartProfile("helper");
    late.resolve([sonnetNamed("qwen3.8-flash")]);
    await asking;
    expect(conversations.lastKnownProfileChoices("helper")).toEqual([]);
    expect(heard).toEqual([]);
  });

  test("a conversation whose agent lists other models than the profile's agent answered with outdates that answer, and tells plugins", async () => {
    const { store, conversations } = serviceWithHelper();
    store.insertConversation({ ...storeWithConversation().findConversation("c1")!, profileId: "helper", configOptions: [] });
    const { heard, conversationListed } = agentOfHelperAnswering(conversations, () => [sonnetNamed("mistral-5-nano")]);
    await conversations.profileChoices("helper");

    conversationListed([sonnetNamed("mistral-5-nano")]);
    conversationListed([]);
    expect(heard, "the same models, or none listed, leave the answer as it was").toEqual(["helper"]);
    conversationListed([sonnetNamed("mistral-6")]);
    expect(conversations.lastKnownProfileChoices("helper")).toEqual([sonnetNamed("mistral-6")]);
    expect(heard).toEqual(["helper", "helper"]);
  });

  test("drops an answer asked for before a conversation's agent listed other models", async () => {
    const { store, conversations } = serviceWithHelper();
    store.insertConversation({ ...storeWithConversation().findConversation("c1")!, profileId: "helper", configOptions: [] });
    let answer: SessionConfigOption[] | Promise<SessionConfigOption[] | null> = [sonnetNamed("mistral-5-nano")];
    const { askedLongAgo, conversationListed } = agentOfHelperAnswering(conversations, () => answer);
    await conversations.profileChoices("helper");
    askedLongAgo();
    const late = Promise.withResolvers<SessionConfigOption[] | null>();
    answer = late.promise;
    const asking = conversations.profileChoices("helper");
    conversationListed([sonnetNamed("mistral-6")]);
    late.resolve([sonnetNamed("mistral-5-nano")]);
    await asking;
    expect(conversations.lastKnownProfileChoices("helper")).toEqual([sonnetNamed("mistral-6")]);
  });

  test("refuses a profile id no profile has, and a workspace that isn't open", async () => {
    const { conversations } = serviceWithHelper();
    expect(conversations.startForPlugin("w1", "Routines", { profileId: "nightly", prompt: "p" })).rejects.toThrow("No profile has the id nightly: it may have been deleted.");
    expect(conversations.startForPlugin("nowhere", "Routines", { profileId: "helper", prompt: "p" })).rejects.toThrow();
  });
});
