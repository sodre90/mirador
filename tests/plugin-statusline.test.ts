import { describe, expect, test } from "bun:test";
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadPlugins } from "../host/apps/plugins.ts";
import { PluginSettingsStore } from "../host/plugin-settings.ts";
import { costOfPluginChips, offeringCompactWhereItCan, statuslineInput } from "../host/statusline.ts";
import { readTextSetting, type PluginTextProfileSetting } from "../shared/apps.ts";
import { ALL_OF_CLAUDE_SETUP } from "../shared/room-agent-setup.ts";
import { DEFAULT_PERMISSION_PRESET } from "../shared/room-permissions.ts";
import { NO_SANDBOX } from "../shared/sandbox.ts";
import type { CanvasHost, PluginActivityEvent, StatuslineContext } from "../shared/canvas-plugins.ts";
import type { Profile } from "../shared/model.ts";
import { canvasPluginHost, storeWithConversation } from "./canvas-plugin-host.ts";

const FIXTURES = join(import.meta.dir, "fixtures", "statusline-plugins");

const profile = (pluginSettings: Record<string, string>, environment = "METER_URL=https://meter.test\nMETER_KEY=key-from-env-1234\nOTHER_KEY=other-key-5678"): Profile => ({
  id: "p1",
  name: "Metered",
  harness: "claude",
  environment,
  prelaunch: "",
  model: null,
  mode: null,
  effort: null,
  bypassPermissions: false,
  askMode: "wait",
  color: null,
  pluginSettings: { meter: pluginSettings },
  pluginsOff: [],
  createdAt: 1,
});

/** Conversation c1 on the Metered profile, with the meter plugin loaded. */
async function meteredConversation(pluginSettings: Record<string, string>, environment?: string) {
  const store = storeWithConversation();
  store.saveProfile(profile(pluginSettings, environment));
  store.updateConversation({ ...store.findConversation("c1")!, profileId: "p1", acpSessionId: "session-1", title: "Gateway spend" });
  return canvasPluginHost(FIXTURES, store);
}

describe("a plugin's statusline chips", () => {
  test("follow what the conversation's profile set, reading an empty field from the variable it falls back to", async () => {
    const { plugins } = await meteredConversation({ metered: "on", tier: "pro" });
    expect(plugins.statuslineChips("c1")).toEqual([
      {
        plugin: "meter",
        title: "Meter",
        hasWindow: true,
        chips: [
          { text: "⏱", hint: "Meter at https://meter.test" },
          { text: "Total pro", level: "warn", stale: true },
          { text: "Session $1.25", hint: "Session session-1 of Gateway spend", cost: { amount: 1.25, currency: "USD" }, opensWindow: { action: { show: "Gateway spend" } } },
        ],
      },
    ]);
  });

  test("show nothing for a profile that left the meter off, or a plugin whose hook fails", async () => {
    expect((await meteredConversation({})).plugins.statuslineChips("c1")).toEqual([]);
    const failing: CanvasHost = {
      items: {},
      tools: {},
      statusline: () => {
        throw new Error("the cache is broken");
      },
    };
    const store = storeWithConversation();
    const { plugins } = await canvasPluginHost(FIXTURES, store, { meter: failing });
    expect(plugins.statuslineChips("c1")).toEqual([]);
  });

  test("keep only what Mirador draws of a chip, and leave out chips without text", async () => {
    const sloppy: CanvasHost = {
      items: {},
      tools: {},
      statusline: () => [{ text: "" }, { text: "Fine", level: "loud", cost: { amount: "1", currency: "USD" }, extra: true } as never, { text: "Opens", opensWindow: true }],
    };
    const { plugins } = await canvasPluginHost(FIXTURES, (await meteredConversation({ metered: "on" })).store, { meter: sloppy });
    expect(plugins.statuslineChips("c1")[0]!.chips).toEqual([{ text: "Fine" }, { text: "Opens", opensWindow: true }]);
  });

  test("activity names the session it happened in, so a plugin can keep every session the conversation had", async () => {
    const heard: PluginActivityEvent[] = [];
    const { store } = await meteredConversation({ metered: "on" });
    const { plugins } = await canvasPluginHost(FIXTURES, store, { meter: { items: {}, tools: {}, activity: (event) => void heard.push(event) } });
    plugins.activity("c1", { kind: "turn-ended", ended: "finished" });
    store.updateConversation({ ...store.findConversation("c1")!, acpSessionId: "session-2" });
    plugins.activity("c1", { kind: "turn-started" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(heard.map(({ sessionId }) => sessionId)).toEqual(["session-1", "session-2"]);
  });

  test("a chip's cost takes the place of the agent's in what the user's statusline command reads", async () => {
    const { plugins, store } = await meteredConversation({ metered: "on" });
    const conversation = { ...store.findConversation("c1")!, contextUsage: { used: 10, size: 100, cost: { amount: 3.5, currency: "USD" } } };
    expect(statuslineInput(conversation, "/work", null, null, 0).cost.total_cost_usd).toBe(3.5);
    expect(statuslineInput(conversation, "/work", null, null, 0, costOfPluginChips(plugins.statuslineChips("c1"))).cost.total_cost_usd).toBe(1.25);
    expect(statuslineInput(conversation, "/work", null, null, 0, null, true).cost.total_cost_usd).toBe(0);
  });

  test("host-observer-only plugins still see room conversations without being opted in to Room → Plugins", async () => {
    const heard: PluginActivityEvent[] = [];
    const { store } = await meteredConversation({ metered: "on" });
    store.insertRoom({
      id: "r1",
      name: "Workshop",
      workspaceId: "w1",
      agents: [{ profileId: "p1", conversationId: "c-room", answering: null, model: null, effort: null, variables: {}, wholeHostEnvironment: false }],
      people: [],
      permissions: DEFAULT_PERMISSION_PRESET,
      peoplesTasksWait: true,
      claudeSetup: ALL_OF_CLAUDE_SETUP,
      agentsReadGuests: true,
      membersBringAgents: false,
      broughtAgentsFollowPermissions: false,
      sandbox: NO_SANDBOX,
      plugins: [],
      createdAt: 1,
    });
    store.insertConversation({ ...store.findConversation("c1")!, id: "c-room", roomId: "r1" });
    const { plugins } = await canvasPluginHost(FIXTURES, store, {
      meter: {
        items: {},
        tools: {},
        statusline: () => [{ text: "Session $0.50", cost: { amount: 0.5, currency: "USD" } }],
        activity: (event) => void heard.push(event),
        conversationSpend: async () => ({ entries: [{ at: 1_500, amount: 0.5, currency: "USD" }] }),
      },
    });
    expect(plugins.statuslineChips("c-room")[0]?.chips[0]?.text).toBe("Session $0.50");
    expect(await plugins.conversationSpend("c-room", null)).toEqual({ entries: [{ at: 1_500, amount: 0.5, currency: "USD" }] });
    plugins.activity("c-room", { kind: "turn-ended", ended: "finished" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(heard.map(({ kind }) => kind)).toEqual(["turn-ended"]);
  });

  test("conversationSpend ignores profiles that turned the plugin off and returns null when the hook fails or times out", async () => {
    const { store } = await meteredConversation({ metered: "off" });
    const { plugins: offPlugins } = await canvasPluginHost(FIXTURES, store, {
      meter: { items: {}, tools: {}, conversationSpend: async () => ({ entries: [{ at: 10, amount: 1, currency: "USD" }] }) },
    });
    expect(await offPlugins.conversationSpend("c1", null)).toBeNull();

    const { store: onStore } = await meteredConversation({ metered: "on" });
    const { plugins: slowPlugins } = await canvasPluginHost(FIXTURES, onStore, {
      meter: { items: {}, tools: {}, conversationSpend: () => new Promise(() => {}) },
    });
    expect(await slowPlugins.conversationSpend("c1", null, 20)).toBeNull();
  });
});

describe("a plugin's advice on the context", () => {
  const advising = (hint: (context: StatuslineContext) => unknown): CanvasHost => ({ items: {}, tools: {}, contextHint: hint as CanvasHost["contextHint"] });

  test("reads the conversation's turns", async () => {
    const { store } = await meteredConversation({ metered: "on" });
    store.appendEvent("c1", { type: "turn-end", stopReason: "end_turn", toolCalls: 4, context: { used: 150_000, size: 200_000 } });
    const advice = advising(({ usageHistory }) => {
      const last = usageHistory.turns().at(-1)!;
      return { text: `${last.toolCalls} tool calls re-read ${last.context!.used} tokens`, action: "compact" };
    });
    const { plugins } = await canvasPluginHost(FIXTURES, store, { meter: advice });
    expect(await plugins.contextHints("c1")).toEqual([{ plugin: "meter", title: "Meter", text: "4 tool calls re-read 150000 tokens", action: "compact" }]);
  });

  test("offers Compact now only where the agent has /compact, asking only when a hint would offer it", () => {
    const plain = { plugin: "meter", title: "Meter", text: "Re-reads 150k" };
    const compacting = { ...plain, action: "compact" as const };
    const asked: string[] = [];
    const agentCompacts = (answer: boolean) => () => {
      asked.push(String(answer));
      return answer;
    };
    expect(offeringCompactWhereItCan([plain], agentCompacts(true))).toEqual([plain]);
    expect(asked).toEqual([]);
    expect(offeringCompactWhereItCan([compacting], agentCompacts(true))).toEqual([compacting]);
    expect(offeringCompactWhereItCan([compacting, plain], agentCompacts(false))).toEqual([plain, plain]);
  });

  test("leaves out a plugin that gives none, fails, or gives no text, and keeps only what Mirador shows", async () => {
    const { store } = await meteredConversation({ metered: "on" });
    const hintsOf = async (hint: (context: StatuslineContext) => unknown) => (await canvasPluginHost(FIXTURES, store, { meter: advising(hint) })).plugins.contextHints("c1");
    expect(await hintsOf(() => null)).toEqual([]);
    expect(await hintsOf(() => ({ text: " " }))).toEqual([]);
    expect(await hintsOf(() => "compact soon")).toEqual([]);
    expect(
      await hintsOf(() => {
        throw new Error("no history");
      }),
    ).toEqual([]);
    expect(await hintsOf(() => ({ text: "Fine", action: "clear", extra: true }))).toEqual([{ plugin: "meter", title: "Meter", text: "Fine" }]);
  });

  test("may come as a promise, and is left out when it doesn't come in time or fails", async () => {
    const { store } = await meteredConversation({ metered: "on" });
    const hintsOf = async (hint: (context: StatuslineContext) => unknown) => (await canvasPluginHost(FIXTURES, store, { meter: advising(hint) })).plugins.contextHints("c1", 50);
    expect(await hintsOf(async () => ({ text: "Read first", action: "compact" }))).toEqual([{ plugin: "meter", title: "Meter", text: "Read first", action: "compact" }]);
    expect(await hintsOf(async () => ({ text: " " }))).toEqual([]);
    expect(await hintsOf(() => new Promise(() => {}))).toEqual([]);
    expect(await hintsOf(async () => Promise.reject(new Error("no transcript")))).toEqual([]);
  });

  test("is none for a profile that turned the plugin off", async () => {
    const { store } = await meteredConversation({});
    const { plugins } = await canvasPluginHost(FIXTURES, store, { meter: advising(() => ({ text: "Compact" })) });
    expect(await plugins.contextHints("c1")).toEqual([]);
  });
});

describe("a plugin's own switch", () => {
  const alwaysCharting: CanvasHost = {
    items: {},
    tools: {},
    guidance: { instructions: "Read the meter before spending." },
    statusline: () => [{ text: "Meter" }],
  };

  test("left off, or at its default off, the profile's conversations get nothing of the plugin, whatever its hooks would give", async () => {
    const leftOff: Record<string, string>[] = [{}, { metered: "off" }];
    for (const settings of leftOff) {
      const { store } = await meteredConversation(settings);
      const { plugins } = await canvasPluginHost(FIXTURES, store, { meter: alwaysCharting });
      expect(plugins.statuslineChips("c1")).toEqual([]);
      expect(plugins.guidanceFor("c1").instructions).not.toContain("Read the meter before spending.");
      expect(plugins.pluginsOffFor(store.findProfile("p1"))).toEqual(["meter"]);
    }
  });

  test("on, they get it, unless the profile turned the plugin off itself", async () => {
    const { store } = await meteredConversation({ metered: "on" });
    const { plugins } = await canvasPluginHost(FIXTURES, store, { meter: alwaysCharting });
    expect(plugins.statuslineChips("c1")[0]!.chips).toEqual([{ text: "Meter" }]);
    expect(plugins.guidanceFor("c1").instructions).toContain("Read the meter before spending.");
    expect(plugins.pluginsOffFor({ ...store.findProfile("p1")!, pluginsOff: ["meter"] })).toEqual(["meter"]);
  });
});

describe("typed profile settings", () => {
  test("$NAME reads that variable of the profile's environment, and a typed value stands as it is", async () => {
    const { plugins } = await meteredConversation({ metered: "on", url: " https://typed.test ", key: "$OTHER_KEY" });
    expect(await plugins.checkProfile("meter", { ...profile({ metered: "on", url: " https://typed.test ", key: "$OTHER_KEY" }) })).toBe("Reached https://typed.test with a key ending 5678");
    const setting: PluginTextProfileSetting = { id: "key", label: "Key", kind: "secret", fallsBackTo: "METER_KEY" };
    expect(readTextSetting(setting, "", { METER_KEY: "from-env" })).toBe("from-env");
    expect(readTextSetting(setting, "$MISSING", {})).toBe("");
    expect(readTextSetting(setting, "$not a name", {})).toBe("$not a name");
  });

  test("the check reads the Profiles dialog's unsaved form, and says what its plugin threw", async () => {
    const { plugins } = await meteredConversation({ metered: "on" });
    const unsaved = profile({ metered: "on" }, "METER_URL=https://unsaved.test\nMETER_KEY=unsaved-9999");
    expect(await plugins.checkProfile("meter", unsaved)).toBe("Reached https://unsaved.test with a key ending 9999");
    await expect(plugins.checkProfile("meter", profile({ metered: "on" }, ""))).rejects.toThrow("Give the meter's URL.");
    await expect(plugins.checkProfile("board", unsaved)).rejects.toThrow("No plugin named board is installed.");
    expect(plugins.checkingProfiles()).toEqual(new Set(["meter"]));
  });

  test("a plugin says what the settings will do: the Profiles dialog's unsaved ones, or a conversation's own", async () => {
    const describing: CanvasHost = { items: {}, tools: {}, describeSettings: (setting) => `Tier ${setting("tier")}, metering ${setting("metered") ?? "off"}.` };
    const { store } = await meteredConversation({ metered: "on", tier: "basic" });
    const { plugins } = await canvasPluginHost(FIXTURES, store, { meter: describing });
    expect(await plugins.describeSettings("meter", { profile: profile({ metered: "on", tier: "pro" }) })).toBe("Tier pro, metering on.");
    expect(await plugins.describeSettings("meter", { conversationId: "c1" })).toBe("Tier basic, metering on.");
    store.updateConversation({ ...store.findConversation("c1")!, pluginSettings: { meter: { tier: "pro" } } });
    expect(await plugins.describeSettings("meter", { conversationId: "c1" })).toBe("Tier pro, metering on.");
    expect(await plugins.describeSettings("board", { conversationId: "c1" })).toBeNull();
    expect(await plugins.describeSettings("meter", { conversationId: "gone" }), "a deleted conversation gets no description").toBeNull();
    expect(await plugins.describeSettings("meter", null as never)).toBeNull();
    expect(await plugins.describeSettings("meter", {} as never)).toBeNull();
    expect(await plugins.describeSettings("meter", { profile: null } as never)).toBeNull();
    expect(plugins.describingSettings()).toEqual(new Set(["meter"]));
  });

  test("a description that is blank, fails or takes too long shows nothing", async () => {
    const { store } = await meteredConversation({ metered: "on" });
    const describedAs = async (describeSettings: CanvasHost["describeSettings"]) =>
      (await canvasPluginHost(FIXTURES, store, { meter: { items: {}, tools: {}, describeSettings } })).plugins.describeSettings("meter", { conversationId: "c1" }, 50);
    expect(await describedAs(() => "  ")).toBeNull();
    expect(await describedAs(() => null)).toBeNull();
    expect(
      await describedAs(() => {
        throw new Error("no tier");
      }),
    ).toBeNull();
    expect(await describedAs(() => new Promise((resolve) => setTimeout(() => resolve("Late."), 500)))).toBeNull();
    expect(await describedAs(async () => Promise.reject(new Error("later")))).toBeNull();
    expect(await describedAs(async () => " Soon. ")).toBe("Soon.");
  });

  test("a conversation's own choice holds only for a setting with choices", async () => {
    const { plugins, store } = await meteredConversation({ metered: "on", "show-total": "on", tier: "basic" });
    store.updateConversation({ ...store.findConversation("c1")!, pluginSettings: { meter: { metered: "off", "show-total": "off", tier: "pro" } } });
    expect(plugins.statuslineChips("c1")[0]!.chips.map(({ text }) => text)).toEqual(["⏱", "Total pro", "Session $1.25"]);
  });

  test("the plugin's window reads each profile's settings by the profile's name", async () => {
    const { plugins } = await meteredConversation({ metered: "on" });
    expect(plugins.windowStateMessage("meter")).toMatchObject({ state: { showing: null, metered: ["Metered"] }, problem: null });
    await plugins.actInWindow("meter", { show: "Gateway spend" });
    expect(plugins.windowStateMessage("meter")).toMatchObject({ state: { showing: "Gateway spend" } });
  });

  test("the settings store names the settings that aren't secret, and refuses a typed or toggled setting as one conversation's choice", async () => {
    const { canvases } = await loadPlugins(FIXTURES);
    const settings = new PluginSettingsStore(storeWithConversation(), [canvases[0]!.manifest], new Set(["meter"]));
    expect(settings.shownProfileSettings()).toEqual({ meter: ["metered", "url", "show-total", "tier"] });
    expect(settings.all()[0]).toMatchObject({ plugin: "meter", checksProfile: true });
    expect(settings.all()[0]?.describesSettings).toBeUndefined();
    expect(new PluginSettingsStore(storeWithConversation(), [canvases[0]!.manifest], new Set(), new Set(["meter"])).all()[0]).toMatchObject({ describesSettings: true });
    expect(() => settings.assertChosenPerConversation("meter", "tier")).not.toThrow();
    expect(() => settings.assertChosenPerConversation("meter", "metered")).toThrow("Uses the meter is set in the profile, not for one conversation.");
    expect(() => settings.assertChosenPerConversation("meter", "key")).toThrow("Meter key is set in the profile, not for one conversation.");
  });
});

describe("loading a plugin with typed settings or statusline chips", () => {
  function meterCopy(change: (manifest: Record<string, unknown>) => Record<string, unknown>, hostSource?: string) {
    const folder = mkdtempSync(join(tmpdir(), "statusline-plugins-"));
    cpSync(join(FIXTURES, "meter"), join(folder, "meter"), { recursive: true });
    const manifestFile = join(folder, "meter", "plugin.json");
    writeFileSync(manifestFile, JSON.stringify(change(JSON.parse(readFileSync(manifestFile, "utf8")))));
    if (hostSource) writeFileSync(join(folder, "meter", "host.ts"), hostSource);
    return folder;
  }
  const messagesOf = async (folder: string) => (await loadPlugins(folder)).problems.map(({ message }) => message);
  const settingsOf = (manifest: Record<string, unknown>) => manifest.profileSettings as Record<string, unknown>[];

  test("refuses them in a plugin.json for an API before them", async () => {
    expect(await messagesOf(meterCopy((manifest) => ({ ...manifest, api: 13 })))).toEqual([
      "plugin.json has profile settings to type or toggle, which plugin API 14 brought; it names API 13",
    ]);
    const chipsOnly = meterCopy((manifest) => ({ ...manifest, api: 13, profileSettings: settingsOf(manifest).filter(({ id }) => id === "tier") }));
    expect(await messagesOf(chipsOnly)).toEqual(["the canvas host module draws statusline chips or checks profiles, which plugin API 14 brought; plugin.json names API 13"]);
  });

  test("refuses a setting shown by something other than a toggle, a typed setting with a default, and a toggle that is neither on nor off", async () => {
    const changed = (id: string, change: Record<string, unknown>) =>
      meterCopy((manifest) => ({ ...manifest, profileSettings: settingsOf(manifest).map((setting) => (setting.id === id ? { ...setting, ...change } : setting)) }));
    for (const folder of [changed("url", { shownWhen: "tier" }), changed("url", { default: "https://x" }), changed("metered", { default: "yes" }), changed("key", { fallsBackTo: "not a name" })]) {
      expect((await messagesOf(folder))[0]).toContain("each of its settings, if any, an id of its own");
    }
  });

  test("refuses a switch in a plugin.json for an API before it, on anything but a toggle, twice, or shown by another toggle", async () => {
    expect(await messagesOf(meterCopy((manifest) => ({ ...manifest, api: 18 })))).toEqual(["plugin.json makes a toggle the plugin's switch for a profile, which plugin API 19 brought; it names API 18"]);
    const withSettings = (change: (settings: Record<string, unknown>[]) => Record<string, unknown>[]) => meterCopy((manifest) => ({ ...manifest, profileSettings: change(settingsOf(manifest)) }));
    for (const folder of [
      withSettings((settings) => settings.map((setting) => (setting.id === "tier" ? { ...setting, switchesPlugin: true } : setting))),
      withSettings((settings) => settings.map((setting) => (setting.id === "show-total" ? { ...setting, switchesPlugin: true, shownWhen: undefined } : setting))),
      withSettings((settings) => settings.map((setting) => (setting.id === "show-total" ? { ...setting, switchesPlugin: true } : { ...setting, switchesPlugin: undefined }))),
      withSettings((settings) => settings.map((setting) => (setting.id === "metered" ? { ...setting, switchesPlugin: "yes" } : setting))),
    ]) {
      expect((await messagesOf(folder))[0]).toContain("each of its settings, if any, an id of its own");
    }
  });

  test("refuses a required setting in a plugin.json for an API before it, and anything but a typed setting as required", async () => {
    const withoutSwitch = (manifest: Record<string, unknown>) => settingsOf(manifest).map(({ switchesPlugin: _, ...setting }) => setting);
    expect(await messagesOf(meterCopy((manifest) => ({ ...manifest, api: 19 })))).toEqual(["plugin.json makes a profile setting required, which plugin API 20 brought; it names API 19"]);
    expect(await messagesOf(meterCopy((manifest) => ({ ...manifest, api: 18, profileSettings: withoutSwitch(manifest) })))).toEqual([
      "plugin.json makes a profile setting required, which plugin API 20 brought; it names API 18",
    ]);
    const changed = (id: string, change: Record<string, unknown>) =>
      meterCopy((manifest) => ({ ...manifest, profileSettings: settingsOf(manifest).map((setting) => (setting.id === id ? { ...setting, ...change } : setting)) }));
    for (const folder of [changed("tier", { required: true }), changed("show-total", { required: true }), changed("url", { required: false }), changed("key", { required: "yes" })]) {
      expect((await messagesOf(folder))[0]).toContain("each of its settings, if any, an id of its own");
    }
  });

  test("refuses a statusline or check that isn't a function", async () => {
    expect(await messagesOf(meterCopy((manifest) => manifest, `export default { items: {}, tools: {}, statusline: [], checkProfile: "yes" };`))).toEqual([
      "the canvas host module needs statusline only as a function; checkProfile only as a function",
    ]);
  });

  test("refuses advice on the context in a plugin.json for an API before it, or as anything but a function", async () => {
    const advising = `export default { items: {}, tools: {}, contextHint: () => null };`;
    expect(await messagesOf(meterCopy((manifest) => ({ ...manifest, api: 21 }), advising))).toEqual([
      "the canvas host module gives advice on the context, which plugin API 22 brought; plugin.json names API 21",
    ]);
    expect(await messagesOf(meterCopy((manifest) => ({ ...manifest, api: 22 }), advising))).toEqual([]);
    expect(await messagesOf(meterCopy((manifest) => ({ ...manifest, api: 22 }), `export default { items: {}, tools: {}, contextHint: "compact" };`))).toEqual([
      "the canvas host module needs contextHint only as a function",
    ]);
  });

  test("refuses describeSettings in a plugin.json for an API before 38, or as anything but a function", async () => {
    const describing = `export default { items: {}, tools: {}, describeSettings: () => "Meters every turn." };`;
    expect(await messagesOf(meterCopy((manifest) => ({ ...manifest, api: 37 }), describing))).toEqual([
      "the canvas host module says what its settings will do, which plugin API 38 brought; plugin.json names API 37",
    ]);
    expect(await messagesOf(meterCopy((manifest) => ({ ...manifest, api: 38 }), describing))).toEqual([]);
    expect(await messagesOf(meterCopy((manifest) => ({ ...manifest, api: 38 }), `export default { items: {}, tools: {}, describeSettings: "Meters" };`))).toEqual([
      "the canvas host module needs describeSettings only as a function",
    ]);
  });

  test("refuses conversationSpend in a plugin.json for an API before 27, or as anything but a function", async () => {
    const reporting = `export default { items: {}, tools: {}, conversationSpend: () => null };`;
    expect(await messagesOf(meterCopy((manifest) => ({ ...manifest, api: 26 }), reporting))).toEqual([
      "the canvas host module reports a conversation's spend, which plugin API 27 brought; plugin.json names API 26",
    ]);
    expect(await messagesOf(meterCopy((manifest) => ({ ...manifest, api: 27 }), reporting))).toEqual([]);
    expect(await messagesOf(meterCopy((manifest) => ({ ...manifest, api: 27 }), `export default { items: {}, tools: {}, conversationSpend: 5 };`))).toEqual([
      "the canvas host module needs conversationSpend only as a function",
    ]);
  });
});
