import { describe, expect, test } from "bun:test";
import { withPluginTurned, type ConversationPlugin, type PluginChoiceProfileSetting, type PluginProfileSetting, type PluginSettings } from "../shared/apps.ts";
import type { Profile } from "../shared/model.ts";
import {
  conversationPluginOverrideCount,
  conversationPluginSummary,
  foldedGroupLead,
  groupedToggles,
  hasOwnSettings,
  hidesEffortMenu,
  isOn,
  launchVariableOf,
  matchesSearch,
  missingSettings,
  needsSetup,
  opens,
  ownChoicesOf,
  pluginProfilesSummary,
  pluginProfilesSummaryText,
  pluginRows,
  pluginSettingsDiffer,
  rowDiffers,
  segmentedOptionsOf,
  settingBlocks,
  settingParts,
  shownSettings,
  showsEverySetting,
  summaryOf,
  visibleGroupSettings,
  visibleSettings,
  type PluginRow,
} from "../web/plugin-rows.ts";

const gatewayUrl: PluginProfileSetting = { id: "url", kind: "text", label: "Gateway URL", fallsBackTo: "GATEWAY_URL" };
const gatewayKey: PluginProfileSetting = { id: "key", kind: "secret", label: "Access key", fallsBackTo: "GATEWAY_KEY" };
const showSpend: PluginProfileSetting = { id: "spend", kind: "toggle", label: "Show spend", default: "off" };
const showBudget: PluginProfileSetting = { id: "budget", kind: "toggle", label: "Show budget", default: "on", shownWhen: "spend" };
const period: PluginProfileSetting = {
  id: "period",
  label: "Period",
  choices: [
    { value: "day", label: "Today" },
    { value: "month", label: "This month" },
  ],
  default: "day",
  shownWhen: "spend",
};

const meter: PluginRow = {
  plugin: "meter",
  title: "Meter",
  icon: null,
  tagline: null,
  tools: ["meter_read"],
  switchable: true,
  settings: [gatewayUrl, gatewayKey, showSpend, showBudget, period],
  groups: [],
  pluginSwitch: null,
  checksProfile: true,
};
const board: PluginRow = { plugin: "board", title: "Board", icon: null, tagline: null, tools: ["board_post", "board_read"], switchable: true, settings: [], groups: [], pluginSwitch: null, checksProfile: false };

const usesGateway: PluginProfileSetting = { id: "gateway", kind: "toggle", label: "Uses a gateway", default: "off", switchesPlugin: true };
const gatewayUrlOfSwitch: PluginProfileSetting = { ...gatewayUrl, shownWhen: "gateway" };
const spend: PluginRow = { plugin: "spend", title: "Spend", icon: null, tagline: null, tools: [], switchable: true, settings: [usesGateway, gatewayUrlOfSwitch, showSpend], groups: [], pluginSwitch: usesGateway, checksProfile: true };

const profile = (changes: Partial<{ pluginSettings: Record<string, Record<string, string>>; pluginsOff: string[]; environment: string }> = {}) => ({
  pluginSettings: {},
  pluginsOff: [],
  environment: "",
  ...changes,
});

const noProfiles: Profile[] = [];

describe("the Plugins tab's rows", () => {
  test("lists every plugin a profile can turn off or set something for, by title", () => {
    const acting: ConversationPlugin[] = [
      { plugin: "meter", title: "Meter", tools: ["meter_read"] },
      { plugin: "board", title: "Board", tools: ["board_post"] },
    ];
    const settings: PluginSettings[] = [
      { plugin: "meter", settings: [], chosen: {}, profileSettings: [gatewayUrl], checksProfile: true },
      { plugin: "delegate", settings: [], chosen: {}, profileSettings: [period] },
      { plugin: "theme", settings: [], chosen: {}, profileSettings: [] },
    ];
    const rows = pluginRows(acting, settings, { delegate: "Delegate", theme: "Theme" }, {});
    expect(rows.map(({ title, switchable, settings: shown, checksProfile }) => ({ title, switchable, settings: shown.length, checksProfile }))).toEqual([
      { title: "Board", switchable: true, settings: 0, checksProfile: false },
      { title: "Delegate", switchable: false, settings: 1, checksProfile: false },
      { title: "Meter", switchable: true, settings: 1, checksProfile: true },
    ]);
  });

  test("a plugin whose toggle is its switch has a switch even without tools, set by that toggle", () => {
    const [row] = pluginRows([], [{ plugin: "spend", settings: [], chosen: {}, profileSettings: spend.settings }], { spend: "Spend" }, {});
    expect(row).toMatchObject({ switchable: true, pluginSwitch: usesGateway });
  });

  test("a row shows the plugin's icon and what it does, and none for a plugin that names neither", () => {
    const acting: ConversationPlugin[] = [
      { plugin: "meter", title: "Meter", tools: ["meter_read"] },
      { plugin: "board", title: "Board", tools: ["board_post"] },
    ];
    const rows = pluginRows(acting, [], {}, { board: { icon: "<svg/>", tagline: "Posts notes for the team" } });
    expect(rows.map(({ plugin, icon, tagline }) => ({ plugin, icon, tagline }))).toEqual([
      { plugin: "board", icon: "<svg/>", tagline: "Posts notes for the team" },
      { plugin: "meter", icon: null, tagline: null },
    ]);
  });

  test("turning a plugin off names it once, sorted, and turning it on takes it out", () => {
    const turnedBoard = (pluginsOff: string[], on: boolean) => withPluginTurned({ pluginsOff }, "board", undefined, on).pluginsOff;
    expect(turnedBoard(["meter"], false)).toEqual(["board", "meter"]);
    expect(turnedBoard(["board", "meter"], false)).toEqual(["board", "meter"]);
    expect(turnedBoard(["board", "meter"], true)).toEqual(["meter"]);
  });

  test("a plugin with a switch is turned by it, keeping its other settings, and turning it on also takes it out of the plugins turned off", () => {
    const kept = { url: "https://typed.test", key: "s3cret" };
    const turnedOff = withPluginTurned({ pluginsOff: ["meter"], pluginSettings: { spend: { gateway: "on", ...kept } } }, "spend", usesGateway, false);
    expect(turnedOff).toEqual({ pluginsOff: ["meter"], pluginSettings: { spend: { gateway: "off", ...kept } } });
    const turnedOn = withPluginTurned({ pluginsOff: ["spend"], pluginSettings: {} }, "spend", usesGateway, true);
    expect(turnedOn).toEqual({ pluginsOff: [], pluginSettings: { spend: { gateway: "on" } } });
  });

  test("plugins with settings of their own stand apart from those that are only on or off, and only a row with settings or tools opens", () => {
    expect([meter, spend, board].map(hasOwnSettings)).toEqual([true, true, false]);
    expect(hasOwnSettings({ ...spend, settings: [usesGateway] })).toBe(false);
    expect(opens(board)).toBe(true);
    expect(opens({ ...board, tools: [] })).toBe(false);
    expect(opens({ ...spend, settings: [usesGateway] })).toBe(false);
  });

  test("toggles next to each other stand together, apart from the settings between them", () => {
    expect(groupedToggles([showSpend, showBudget, gatewayUrl, showSpend, period]).map((group) => group.map(({ id }) => id))).toEqual([["spend", "budget"], ["url"], ["spend"], ["period"]]);
  });

  test("search finds a plugin by its title, a setting's label or a tool", () => {
    expect(matchesSearch(meter, "  ")).toBe(true);
    expect(matchesSearch(meter, "met")).toBe(true);
    expect(matchesSearch(meter, "ACCESS")).toBe(true);
    expect(matchesSearch(meter, "meter_r")).toBe(true);
    expect(matchesSearch(meter, "board")).toBe(false);
  });
});

describe("a plugin's own switch", () => {
  test("reads the toggle, so a switch left at its default off is off, and the profile turning the plugin off wins", () => {
    expect(isOn(spend, profile())).toBe(false);
    expect(isOn(spend, profile({ pluginSettings: { spend: { gateway: "on" } } }))).toBe(true);
    expect(isOn(spend, profile({ pluginSettings: { spend: { gateway: "on" } }, pluginsOff: ["spend"] }))).toBe(false);
    expect(summaryOf(spend, profile(), noProfiles)).toBe("Off for this profile");
  });

  test("stays out of the row's settings and its summary, while the settings it shows come with it", () => {
    const valueOf = (setting: PluginProfileSetting) => (setting.id === "gateway" ? "on" : (setting.default ?? ""));
    expect(shownSettings(spend.settings, valueOf).map(({ id }) => id)).toEqual(["url", "spend"]);
    expect(showsEverySetting(spend.settings, valueOf)).toBe(true);
    expect(summaryOf(spend, profile({ pluginSettings: { spend: { gateway: "on", url: "https://typed.test" } } }), noProfiles)).toBe("Gateway URL: https://typed.test · Show spend: off");
  });

  test("a switch set back to its default is nothing to save", () => {
    const saved = { pluginSettings: {}, pluginsOff: [] as string[] };
    expect(rowDiffers(spend, { ...saved, pluginSettings: { spend: { gateway: "on" } } }, saved)).toBe(true);
    expect(rowDiffers(spend, { ...saved, pluginSettings: { spend: { gateway: "off" } } }, saved)).toBe(false);
  });
});

describe("a typed setting's Launch variable", () => {
  test("an empty setting reads its fallback, which the Launch environment sets, unsets or leaves out", () => {
    expect(launchVariableOf(gatewayUrl, "", "GATEWAY_URL=https://gateway.test")).toEqual({ name: "GATEWAY_URL", state: "set", value: "https://gateway.test" });
    expect(launchVariableOf(gatewayUrl, "", "-u GATEWAY_URL")).toEqual({ name: "GATEWAY_URL", state: "unset", value: "" });
    expect(launchVariableOf(gatewayUrl, "", "GATEWAY_URL=$(print-url)")).toEqual({ name: "GATEWAY_URL", state: "set", value: "$(print-url)" });
    expect(launchVariableOf(gatewayUrl, " ", "")).toEqual({ name: "GATEWAY_URL", state: "missing", value: "" });
  });

  test("$NAME reads that variable, and typed text reads none", () => {
    expect(launchVariableOf(gatewayKey, "$OTHER_KEY", "OTHER_KEY=k1\nGATEWAY_KEY=k2")).toEqual({ name: "OTHER_KEY", state: "set", value: "k1" });
    expect(launchVariableOf(gatewayUrl, "https://typed.test", "GATEWAY_URL=https://gateway.test")).toBeNull();
  });
});

describe("a closed row's summary", () => {
  test("a plugin turned off says so", () => {
    expect(summaryOf(meter, profile({ pluginsOff: ["meter"] }), noProfiles)).toBe("Off for this profile");
  });

  test("shows what the settings read, never a secret, and one toggle by its label", () => {
    const summary = summaryOf(meter, profile({ pluginSettings: { meter: { key: "s3cret" } }, environment: "GATEWAY_URL=https://gateway.test" }), noProfiles);
    expect(summary).toBe("Gateway URL: https://gateway.test · Show spend: off");
    expect(summary).not.toContain("s3cret");
  });

  test("settings shown behind a toggle join in once it is on, and several toggles are counted", () => {
    const summary = summaryOf(meter, profile({ pluginSettings: { meter: { url: "https://typed.test", spend: "on", period: "month" } } }), noProfiles);
    expect(summary).toBe("Gateway URL: https://typed.test · Period: This month · 2 of 2 options on");
  });

  test("an empty setting whose variable is missing reads as not set", () => {
    expect(summaryOf({ ...meter, settings: [gatewayUrl] }, profile(), noProfiles)).toBe("Gateway URL: not set");
  });

  test("a plugin with nothing to set says what it does, else counts its tools", () => {
    expect(summaryOf({ ...board, tagline: "Posts notes for the team" }, profile(), noProfiles)).toBe("Posts notes for the team");
    expect(summaryOf(board, profile(), noProfiles)).toBe("2 tools");
    expect(summaryOf({ ...board, tools: [] }, profile(), noProfiles)).toBe("Nothing to set for this profile");
  });
});

describe("a plugin that needs setup", () => {
  const needed = { ...gatewayUrl, required: true as const };
  const neededKey = { ...gatewayKey, required: true as const };
  const gauge: PluginRow = { ...meter, plugin: "gauge", title: "Gauge", settings: [needed, neededKey, showSpend] };
  const missingOf = (changes: Parameters<typeof profile>[0]) => missingSettings(gauge, profile(changes)).map(({ id }) => id);

  test("lacks a required setting left empty whose variable the Launch environment doesn't set, and says what to fill in", () => {
    expect(missingOf({})).toEqual(["url", "key"]);
    expect(needsSetup(gauge, profile())).toBe(true);
    expect(summaryOf(gauge, profile(), noProfiles)).toBe("Fill in Gateway URL and Access key");
  });

  test("counts a variable the Launch environment unsets, or sets empty, or a $NAME it lacks, as missing too", () => {
    expect(missingOf({ environment: "-u GATEWAY_URL\nGATEWAY_KEY=k1" })).toEqual(["url"]);
    expect(missingOf({ environment: "GATEWAY_URL=\nGATEWAY_KEY=k1" })).toEqual(["url"]);
    expect(missingOf({ environment: "GATEWAY_URL=https://gateway.test", pluginSettings: { gauge: { key: "$OTHER_KEY" } } })).toEqual(["key"]);
  });

  test("is set up once each required setting reads a value, typed or from Launch", () => {
    const setUp = profile({ environment: "GATEWAY_URL=https://gateway.test", pluginSettings: { gauge: { key: "s3cret" } } });
    expect(needsSetup(gauge, setUp)).toBe(false);
    expect(summaryOf(gauge, setUp, noProfiles)).toBe("Gateway URL: https://gateway.test · Show spend: off");
  });

  test("a plugin turned off, or a required setting a toggle hides, needs nothing", () => {
    expect(missingOf({ pluginsOff: ["gauge"] })).toEqual([]);
    const hidden: PluginRow = { ...gauge, settings: [showSpend, { ...needed, shownWhen: "spend" }] };
    expect(missingSettings(hidden, profile())).toEqual([]);
    expect(missingSettings(hidden, profile({ pluginSettings: { gauge: { spend: "on" } } })).map(({ id }) => id)).toEqual(["url"]);
  });
});

describe("unsaved plugin settings", () => {
  const saved = { pluginSettings: { meter: { url: "https://typed.test" } }, pluginsOff: [] as string[] };

  test("a row differs when turned or when a setting reads otherwise, not when a default is written out", () => {
    expect(rowDiffers(meter, { ...saved, pluginsOff: ["meter"] }, saved)).toBe(true);
    expect(rowDiffers(meter, { ...saved, pluginSettings: { meter: { url: "https://other.test" } } }, saved)).toBe(true);
    expect(rowDiffers(meter, { ...saved, pluginSettings: { meter: { url: "https://typed.test", spend: "off" } } }, saved)).toBe(false);
    expect(rowDiffers(board, { ...saved, pluginsOff: ["meter"] }, saved)).toBe(false);
  });

  test("the profile's plugin settings differ only where a setting reads otherwise", () => {
    const loaded: PluginSettings[] = [{ plugin: "meter", settings: [], chosen: {}, profileSettings: meter.settings }];
    expect(pluginSettingsDiffer({ meter: { spend: "off" } }, {}, loaded)).toBe(false);
    expect(pluginSettingsDiffer({ meter: { spend: "on" } }, {}, loaded)).toBe(true);
    expect(pluginSettingsDiffer({ gone: { anything: "x" } }, {}, loaded)).toBe(false);
  });
});

describe("the plugin page's collapsed Profiles summary", () => {
  const needed = { ...gatewayUrl, required: true as const };
  const gauge: PluginRow = { ...meter, plugin: "gauge", title: "Gauge", settings: [needed] };
  const nonSwitchable: PluginRow = { ...meter, switchable: false };
  const named = (id: string, changes: Parameters<typeof profile>[0] = {}) => ({ id, ...profile(changes) });

  test("counts profiles that have the plugin on and those still needing setup, honouring pending switches", () => {
    const profiles = [
      named("p1", { environment: "GATEWAY_URL=https://gateway.test" }),
      named("p2"),
      named("p3", { pluginsOff: ["gauge"] }),
    ];
    expect(pluginProfilesSummary(gauge, profiles)).toEqual({ total: 3, on: 2, needingSetup: 1 });
    expect(pluginProfilesSummary(gauge, profiles, { p2: false })).toEqual({ total: 3, on: 1, needingSetup: 0 });
    expect(pluginProfilesSummary(gauge, profiles, { p3: true })).toEqual({ total: 3, on: 3, needingSetup: 1 });
  });

  test("summarizes all on, all off, mixed, single profile, and non-switchable plugins", () => {
    expect(pluginProfilesSummaryText(meter, 1, 1)).toBe("On for 1 profile");
    expect(pluginProfilesSummaryText(meter, 4, 4)).toBe("On for all 4 profiles");
    expect(pluginProfilesSummaryText(meter, 0, 1)).toBe("Off for 1 profile");
    expect(pluginProfilesSummaryText(meter, 0, 4)).toBe("Off for all 4 profiles");
    expect(pluginProfilesSummaryText(meter, 2, 4)).toBe("On for 2 of 4 profiles");
    expect(pluginProfilesSummaryText(nonSwitchable, 1, 1)).toBe("1 profile");
    expect(pluginProfilesSummaryText(nonSwitchable, 4, 4)).toBe("4 profiles");
  });
});

describe("grouped profile settings (API 31)", () => {
  const scoutProfile: PluginProfileSetting = { id: "scout-profile", legacyId: "delegate-to", group: "scout", label: "Profile", choices: "all-profiles", default: "" };
  const scoutModel: PluginProfileSetting = { id: "scout-model", legacyId: "delegate-model", group: "scout", label: "Model", choices: { modelsOf: "scout-profile" }, default: "" };
  const scoutEffort: PluginProfileSetting = { id: "scout-effort", group: "scout", label: "Effort", choices: { effortsOf: "scout-profile", modelOf: "scout-model" }, default: "" };
  const advisorProfile: PluginProfileSetting = { id: "advisor-profile", group: "advisor", label: "Profile", choices: "all-profiles", default: "" };
  const advisorModel: PluginProfileSetting = { id: "advisor-model", group: "advisor", label: "Model", choices: { modelsOf: "advisor-profile" }, default: "" };
  const advisorEffort: PluginProfileSetting = { id: "advisor-effort", group: "advisor", label: "Effort", choices: { effortsOf: "advisor-profile", modelOf: "advisor-model" }, default: "" };
  const groups = [
    { id: "scout", label: "Scout", layout: "inline" as const, hint: "Cheap exploration" },
    { id: "advisor", label: "Advisor", layout: "inline" as const, hint: "Second opinion" },
  ];
  const delegateRow: PluginRow = {
    plugin: "delegate",
    title: "Delegate",
    icon: null,
    tagline: null,
    tools: ["delegate"],
    switchable: true,
    settings: [scoutProfile, scoutModel, scoutEffort, advisorProfile, advisorModel, advisorEffort],
    groups,
    pluginSwitch: null,
    checksProfile: false,
  };
  const deepseek = { id: "p-deep", name: "Local DeepSeek" } as Profile;
  const codex = { id: "p-codex", name: "Codex" } as Profile;

  test("groups settings into ordered blocks and matches group labels in search", () => {
    const blocks = settingBlocks(delegateRow.settings, delegateRow.groups);
    expect(blocks.map((block) => (block.kind === "group" ? [block.group.id, block.settings.length] : block.kind))).toEqual([
      ["scout", 3],
      ["advisor", 3],
    ]);
    expect(matchesSearch(delegateRow, "advisor")).toBe(true);
    expect(matchesSearch(delegateRow, "reviewer")).toBe(false);
  });

  test("hides modelsOf and effortsOf inside a group while its parent profile is None", () => {
    const empty = visibleGroupSettings([scoutProfile, scoutModel, scoutEffort], delegateRow.settings, () => "");
    expect(empty.map(({ id }) => id)).toEqual(["scout-profile"]);
    expect(foldedGroupLead([scoutProfile, scoutModel, scoutEffort], () => "")?.id).toBe("scout-profile");
    expect(foldedGroupLead([scoutProfile, scoutModel, scoutEffort], (setting) => (setting.id === "scout-profile" ? deepseek.id : ""))).toBeNull();

    const chosen = visibleGroupSettings([scoutProfile, scoutModel, scoutEffort], delegateRow.settings, (setting) => (setting.id === "scout-profile" ? deepseek.id : ""));
    expect(chosen.map(({ id }) => id)).toEqual(["scout-profile", "scout-model", "scout-effort"]);
  });

  test("names the groups whose profile is set, reads legacyId values, and reports None configured when none is", () => {
    expect(summaryOf(delegateRow, profile(), [deepseek, codex])).toBe("None configured");
    expect(
      summaryOf(
        delegateRow,
        profile({ pluginSettings: { delegate: { "delegate-to": deepseek.id, "delegate-model": "haiku" } } }),
        [deepseek, codex],
      ),
    ).toBe("Scout");
    expect(
      summaryOf(
        delegateRow,
        profile({
          pluginSettings: {
            delegate: {
              "scout-profile": deepseek.id,
              "advisor-profile": codex.id,
              "advisor-model": "gpt-5.4",
              "advisor-effort": "xhigh",
            },
          },
        }),
        [deepseek, codex],
      ),
    ).toBe("Scout and Advisor");
  });

  test("summarizes conversation overrides and counts overridden settings accurately", () => {
    const choiceSettings = [scoutProfile, scoutModel, scoutEffort, advisorProfile, advisorModel, advisorEffort];
    const baseProfile = { pluginSettings: { delegate: { "scout-profile": deepseek.id } } };
    expect(conversationPluginOverrideCount(choiceSettings, {}, "delegate")).toBe(0);
    expect(conversationPluginSummary(choiceSettings, delegateRow.settings, groups, {}, baseProfile, "delegate", [deepseek, codex])).toBe("Scout");

    const overridden = { pluginSettings: { delegate: { "advisor-profile": codex.id, "advisor-effort": "high" } } };
    expect(conversationPluginOverrideCount(choiceSettings, overridden, "delegate")).toBe(2);
    expect(conversationPluginSummary(choiceSettings, delegateRow.settings, groups, overridden, baseProfile, "delegate", [deepseek, codex])).toBe("Scout and Advisor");
  });

  test("a conversation's own choice that is no longer offered stays in its menu under a readable name", () => {
    const offeredProfiles = [{ value: deepseek.id, label: deepseek.name }];
    expect(ownChoicesOf(scoutProfile as PluginChoiceProfileSetting, offeredProfiles, "p-gone")).toEqual([...offeredProfiles, { value: "p-gone", label: "Deleted profile" }]);
    expect(ownChoicesOf(scoutProfile as PluginChoiceProfileSetting, offeredProfiles, deepseek.id)).toEqual(offeredProfiles);
    expect(ownChoicesOf(scoutProfile as PluginChoiceProfileSetting, offeredProfiles, undefined)).toEqual(offeredProfiles);

    const offeredModels = [{ value: "haiku", label: "Haiku" }];
    expect(ownChoicesOf(scoutModel as PluginChoiceProfileSetting, offeredModels, "")).toEqual([...offeredModels, { value: "", label: "Agent's default" }]);
    expect(ownChoicesOf(scoutModel as PluginChoiceProfileSetting, offeredModels, "sonnet")).toEqual([...offeredModels, { value: "sonnet", label: "sonnet" }]);
  });

  test("an effort menu with nothing to choose between hides, unless the conversation overrides it", () => {
    const effort = scoutEffort as PluginChoiceProfileSetting;
    const oneEffort = [{ value: "", label: "Agent's default" }];
    expect(hidesEffortMenu(effort, oneEffort, undefined)).toBe(true);
    expect(hidesEffortMenu(effort, [], undefined)).toBe(true);
    expect(hidesEffortMenu(effort, oneEffort, "high")).toBe(false);
    expect(hidesEffortMenu(effort, [...oneEffort, { value: "high", label: "High" }], undefined)).toBe(false);
    expect(hidesEffortMenu(scoutModel as PluginChoiceProfileSetting, oneEffort, undefined)).toBe(false);
  });
});

describe("settings shown by a choice, folded roles and the switch (API 38)", () => {
  const delegation: PluginProfileSetting = {
    id: "delegation",
    label: "Delegation",
    display: "segmented",
    choices: [
      { value: "when-it-helps", label: "When it helps" },
      { value: "lead", label: "Lead and delegate" },
    ],
    default: "when-it-helps",
  };
  const scoutProfile: PluginProfileSetting = { id: "scout-profile", group: "scout", label: "Profile", choices: "all-profiles", default: "" };
  const scoutModel: PluginProfileSetting = { id: "scout-model", group: "scout", label: "Model", choices: { modelsOf: "scout-profile" }, default: "" };
  const scoutTakes: PluginProfileSetting = {
    id: "scout-takes",
    group: "scout",
    label: "Takes",
    shownWhen: { setting: "delegation", is: "lead" },
    choices: [
      { value: "wide", label: "Wide searches" },
      { value: "any", label: "Any lookup" },
    ],
    default: "wide",
  };
  const advisorProfile: PluginProfileSetting = { id: "advisor-profile", group: "advisor", label: "Profile", choices: "all-profiles", default: "" };
  const settings = [delegation, scoutProfile, scoutModel, scoutTakes, advisorProfile];
  const groups = [
    { id: "scout", label: "Scout" },
    { id: "advisor", label: "Advisor" },
  ];
  const row: PluginRow = {
    plugin: "delegate",
    title: "Delegate",
    icon: null,
    tagline: null,
    tools: ["delegate"],
    switchable: true,
    settings,
    groups,
    pluginSwitch: null,
    checksProfile: false,
  };
  const deepseek = { id: "p-deep", name: "Local DeepSeek" } as Profile;
  const valuesOf = (values: Record<string, string>) => (setting: PluginProfileSetting) => values[setting.id] ?? (setting.kind === undefined ? setting.default : "");
  const ids = (shown: PluginProfileSetting[]) => shown.map(({ id }) => id);

  test("a setting shown by a choice shows only while that choice holds its value", () => {
    expect(ids(shownSettings(settings, valuesOf({})))).toEqual(["delegation", "scout-profile", "scout-model", "advisor-profile"]);
    expect(ids(shownSettings(settings, valuesOf({ delegation: "lead" })))).toEqual(["delegation", "scout-profile", "scout-model", "scout-takes", "advisor-profile"]);
  });

  test("a role whose profile is None shows only its profile, whatever else would show", () => {
    expect(ids(visibleSettings(settings, groups, valuesOf({ delegation: "lead" })))).toEqual(["delegation", "scout-profile", "advisor-profile"]);
    expect(ids(visibleSettings(settings, groups, valuesOf({ delegation: "lead", "scout-profile": deepseek.id })))).toEqual([
      "delegation",
      "scout-profile",
      "scout-model",
      "scout-takes",
      "advisor-profile",
    ]);
  });

  test("the summary puts settings outside groups first, then the roles that are set", () => {
    expect(summaryOf(row, profile(), [deepseek])).toBe("Delegation: When it helps · None configured");
    expect(summaryOf(row, profile({ pluginSettings: { delegate: { delegation: "lead", "scout-profile": deepseek.id } } }), [deepseek])).toBe("Delegation: Lead and delegate · Scout");
  });

  test("a conversation counts and summarizes only what shows for its own values", () => {
    const shownFor = (conversation: { pluginSettings?: Record<string, Record<string, string>> }) =>
      visibleSettings(settings, groups, (setting) => conversation.pluginSettings?.delegate?.[setting.id] ?? (setting.kind === undefined ? setting.default : "")).filter(
        (setting): setting is PluginChoiceProfileSetting => setting.kind === undefined,
      );
    const hiddenTakes = { pluginSettings: { delegate: { "scout-profile": deepseek.id, "scout-takes": "any" } } };
    expect(conversationPluginOverrideCount(shownFor(hiddenTakes), hiddenTakes, "delegate")).toBe(1);
    const leading = { pluginSettings: { delegate: { delegation: "lead", "scout-profile": deepseek.id, "scout-takes": "any" } } };
    expect(conversationPluginOverrideCount(shownFor(leading), leading, "delegate")).toBe(3);
    expect(conversationPluginSummary(shownFor(leading), settings, groups, leading, undefined, "delegate", [deepseek])).toBe("Delegation: Lead and delegate · Scout");
  });

  test("a group without a profile setting keeps its label and values in the summary, after the roles", () => {
    const limit: PluginProfileSetting = { id: "limit", group: "limits", label: "Turns", choices: [{ value: "20", label: "20" }], default: "20" };
    const withLimits: PluginRow = { ...row, settings: [...settings, limit], groups: [...groups, { id: "limits", label: "Limits" }] };
    expect(summaryOf(withLimits, profile({ pluginSettings: { delegate: { "advisor-profile": deepseek.id } } }), [deepseek])).toBe("Delegation: When it helps · Advisor · Limits: 20");
  });

  test("a required field inside a role whose profile is None doesn't ask to be filled in", () => {
    const scoutKey: PluginProfileSetting = { id: "scout-key", group: "scout", label: "Key", kind: "secret", required: true };
    const withKey: PluginRow = { ...row, settings: [...settings, scoutKey] };
    expect(missingSettings(withKey, profile()).map(({ id }) => id)).toEqual([]);
    expect(missingSettings(withKey, profile({ pluginSettings: { delegate: { "scout-profile": deepseek.id } } })).map(({ id }) => id)).toEqual(["scout-key"]);
  });

  test("blocks keep their declared order, with settings outside groups that follow each other in one run", () => {
    const after: PluginProfileSetting = { id: "after", label: "After", choices: [{ value: "a", label: "A" }], default: "a" };
    const parts = settingParts(settingBlocks([delegation, after, scoutProfile, advisorProfile, after], groups));
    expect(parts.map((part) => (part.kind === "group" ? part.group.id : ids(part.settings).join("+")))).toEqual(["delegation+after", "scout", "advisor", "after"]);
  });

  test("only a choice the plugin asks to draw as a switch gets one", () => {
    expect(segmentedOptionsOf(delegation as PluginChoiceProfileSetting)?.map(({ value }) => value)).toEqual(["when-it-helps", "lead"]);
    expect(segmentedOptionsOf(scoutTakes as PluginChoiceProfileSetting)).toBeNull();
  });
});
