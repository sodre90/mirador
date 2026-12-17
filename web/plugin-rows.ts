import {
  conversationSettingValue,
  isChoiceSetting,
  isProfileChoices,
  isProfileSetting,
  isTextSetting,
  parentProfileSettingOf,
  pluginsOffFor,
  profileSettingValue,
  profileSettingWhoseEffortsItLists,
  settingLabelWithGroup,
  storedSettingValue,
  switchOf,
  variableReadBy,
  type ConversationPlugin,
  type PluginChoiceProfileSetting,
  type PluginLook,
  type PluginProfileSetting,
  type PluginProfileSettingGroup,
  type PluginSettings,
  type PluginTextProfileSetting,
  type PluginToggleProfileSetting,
} from "../shared/apps.ts";
import type { Profile } from "../shared/model.ts";
import { parseEnvironment } from "../shared/profile-environment.ts";
import { formatList, t } from "./i18n/index.ts";

const words = t.profiles.pluginsTab;

export type ProfilePluginSettings = Record<string, Record<string, string>>;

/** All a summary reads of a profile: what names it, so a phone's slimmer profile list does too. */
type NamedProfile = Pick<Profile, "id" | "name">;

/** What the Plugins tab edits of a profile. */
export interface ProfilePlugins {
  pluginSettings: ProfilePluginSettings;
  pluginsOff: string[];
}

/** A plugin as the Plugins tab lists it: one a profile can turn off, one with settings of its own for each profile, or both. */
export interface PluginRow {
  plugin: string;
  title: string;
  /** The plugin's icon as an svg document, or null for none. */
  icon: string | null;
  /** What the plugin does, in a line, or null for none. */
  tagline: string | null;
  tools: string[];
  switchable: boolean;
  settings: PluginProfileSetting[];
  groups: PluginProfileSettingGroup[];
  /** The toggle the row's switch sets, when the plugin makes one its switch; else the switch turns the plugin off for the profile. */
  pluginSwitch: PluginToggleProfileSetting | null;
  checksProfile: boolean;
  /** Its host code says what the settings will do, in the What happens box. */
  describesSettings?: boolean;
}

/** Every plugin a profile can turn off or set something for, by title. Workspace-only plugins without profile settings are omitted. */
export function pluginRows(conversationPlugins: ConversationPlugin[], pluginSettings: PluginSettings[], titles: Record<string, string>, looks: Record<string, PluginLook>): PluginRow[] {
  const profileScoped = conversationPlugins.filter(({ scope }) => scope !== "workspace");
  const withProfileSettings = pluginSettings.filter(({ profileSettings = [] }) => profileSettings.length > 0);
  const names = [...new Set([...profileScoped.map(({ plugin }) => plugin), ...withProfileSettings.map(({ plugin }) => plugin)])];
  return names
    .map((plugin) => {
      const acting = profileScoped.find((each) => each.plugin === plugin);
      const anyActing = conversationPlugins.find((each) => each.plugin === plugin);
      const configured = withProfileSettings.find((each) => each.plugin === plugin);
      const pluginSwitch = switchOf(configured?.profileSettings) ?? null;
      return {
        plugin,
        title: acting?.title ?? anyActing?.title ?? titles[plugin] ?? plugin,
        icon: looks[plugin]?.icon ?? null,
        tagline: looks[plugin]?.tagline ?? null,
        tools: acting?.tools ?? anyActing?.tools ?? [],
        switchable: acting !== undefined || pluginSwitch !== null,
        settings: configured?.profileSettings ?? [],
        groups: configured?.profileSettingGroups ?? [],
        pluginSwitch,
        checksProfile: configured?.checksProfile === true,
        describesSettings: configured?.describesSettings === true,
      };
    })
    .sort((one, other) => one.title.localeCompare(other.title));
}

export const isOn = (row: PluginRow, profile: ProfilePlugins) =>
  !row.switchable || !pluginsOffFor(profile, [{ plugin: row.plugin, profileSettings: row.settings }]).includes(row.plugin);

const isSwitch = (setting: PluginProfileSetting) => setting.kind === "toggle" && setting.switchesPlugin === true;

/** Whether the plugin has settings of its own for each profile, besides its switch. */
export const hasOwnSettings = (row: PluginRow) => row.settings.some((setting) => !isSwitch(setting));

/** Whether the row has anything to show when opened: settings of its own, or tools to list. */
export const opens = (row: PluginRow) => hasOwnSettings(row) || row.tools.length > 0;

/** Whether what a setting's `shownWhen` names holds: the toggle on, or the choice at its value; a setting nothing shows always shows. */
function isShownBy(setting: PluginProfileSetting, settings: readonly PluginProfileSetting[], valueOf: (setting: PluginProfileSetting) => string) {
  const { shownWhen } = setting;
  if (shownWhen === undefined) return true;
  const [id, value] = typeof shownWhen === "string" ? [shownWhen, "on"] : [shownWhen.setting, shownWhen.is];
  const named = settings.find((each) => each.id === id);
  return named !== undefined && valueOf(named) === value;
}

/** The settings shown under the row: those their `shownWhen` shows; never the plugin's switch, which is the row's. */
export const shownSettings = (settings: PluginProfileSetting[], valueOf: (setting: PluginProfileSetting) => string) =>
  settings.filter((setting) => isShownBy(setting, settings, valueOf) && !isSwitch(setting));

/** Whether every setting but the plugin's switch is shown, no toggle hiding any. */
export const showsEverySetting = (settings: PluginProfileSetting[], valueOf: (setting: PluginProfileSetting) => string) =>
  shownSettings(settings, valueOf).length === settings.filter((setting) => !isSwitch(setting)).length;

/** The settings in the order shown, toggles next to each other gathered into one group, every other setting a group of its own. */
export const groupedToggles = (settings: PluginProfileSetting[]) =>
  settings.reduce<PluginProfileSetting[][]>((groups, setting) => {
    const last = groups.at(-1);
    return setting.kind === "toggle" && last?.[0]?.kind === "toggle" ? [...groups.slice(0, -1), [...last, setting]] : [...groups, [setting]];
  }, []);

export type SettingBlock<S extends PluginProfileSetting = PluginProfileSetting> =
  | { kind: "group"; group: PluginProfileSettingGroup; settings: S[] }
  | { kind: "toggles"; settings: S[] }
  | { kind: "setting"; setting: S };

/** Organizes visible settings into named group cards (in order of first appearance), contiguous toggle lists, and standalone settings. */
export function settingBlocks<S extends PluginProfileSetting>(settings: S[], groups: readonly PluginProfileSettingGroup[] = []): SettingBlock<S>[] {
  const blocks: SettingBlock<S>[] = [];
  const emittedGroups = new Set<string>();
  for (const setting of settings) {
    if (setting.group) {
      const group = groups.find(({ id }) => id === setting.group);
      if (group) {
        if (emittedGroups.has(group.id)) continue;
        emittedGroups.add(group.id);
        blocks.push({ kind: "group", group, settings: settings.filter((each) => each.group === group.id) });
        continue;
      }
    }
    const last = blocks.at(-1);
    if (setting.kind === "toggle" && last?.kind === "toggles") {
      last.settings.push(setting);
    } else if (setting.kind === "toggle") {
      blocks.push({ kind: "toggles", settings: [setting] });
    } else {
      blocks.push({ kind: "setting", setting });
    }
  }
  return blocks;
}

/** The profile setting a group opens with, if it opens with one: a role, which needs a profile before anything else in it matters. */
const profileLeading = <S extends PluginProfileSetting>(groupSettings: S[]) => {
  const [first] = groupSettings;
  return first !== undefined && isProfileSetting(first) ? first : null;
};

/** The profile setting a group opens with while it reads None: the group then shows just that, folded to one line. */
export function foldedGroupLead<S extends PluginProfileSetting>(groupSettings: S[], valueOf: (setting: PluginProfileSetting) => string) {
  const lead = profileLeading(groupSettings);
  return lead !== null && valueOf(lead) === "" ? lead : null;
}

/** The blocks in their declared order, with settings outside groups that follow each other gathered into one run. */
export type SettingPart<S extends PluginProfileSetting = PluginProfileSetting> =
  | { kind: "group"; group: PluginProfileSettingGroup; settings: S[] }
  | { kind: "ungrouped"; settings: S[] };

export function settingParts<S extends PluginProfileSetting>(blocks: SettingBlock<S>[]): SettingPart<S>[] {
  return blocks.reduce<SettingPart<S>[]>((parts, block) => {
    if (block.kind === "group") return [...parts, block];
    const settings = block.kind === "toggles" ? block.settings : [block.setting];
    const last = parts.at(-1);
    return last?.kind === "ungrouped" ? [...parts.slice(0, -1), { kind: "ungrouped", settings: [...last.settings, ...settings] }] : [...parts, { kind: "ungrouped", settings }];
  }, []);
}

/** A choice drawn as a switch: its fixed choices, or null for one drawn as a menu. */
export const segmentedOptionsOf = (setting: PluginChoiceProfileSetting) => (setting.display === "segmented" && Array.isArray(setting.choices) ? setting.choices : null);

/** Progressive disclosure inside a group: a group whose profile is None shows only that, and `{ modelsOf }` / `{ effortsOf }` settings hide while their parent profile is None. */
export function visibleGroupSettings<S extends PluginProfileSetting>(
  groupSettings: S[],
  allSettings: readonly PluginProfileSetting[],
  valueOf: (setting: PluginProfileSetting) => string,
): S[] {
  const lead = foldedGroupLead(groupSettings, valueOf);
  if (lead) return [lead];
  return groupSettings.filter((setting) => {
    const parentId = parentProfileSettingOf(setting);
    if (parentId === null) return true;
    const parent = allSettings.find(({ id }) => id === parentId);
    return parent ? valueOf(parent) !== "" : true;
  });
}

export function matchesSearch(row: PluginRow, query: string) {
  const wanted = query.trim().toLocaleLowerCase();
  return (
    wanted === "" ||
    [row.title, ...row.groups.map(({ label }) => label), ...row.settings.map(({ label }) => label), ...row.tools].some((text) => text.toLocaleLowerCase().includes(wanted))
  );
}

/** A variable of the profile's environment a typed setting reads, and whether its Launch environment sets it, unsets it, or leaves it to Mirador's own. */
export interface LaunchVariable {
  name: string;
  state: "set" | "unset" | "missing";
  value: string;
}

export function launchVariableOf(setting: PluginTextProfileSetting, value: string, environment: string): LaunchVariable | null {
  const name = variableReadBy(setting, value);
  if (name === undefined) return null;
  const { set, commands, unset } = parseEnvironment(environment);
  if (name in set) return { name, state: "set", value: set[name]! };
  if (name in commands) return { name, state: "set", value: `$(${commands[name]})` };
  return { name, state: unset.includes(name) ? "unset" : "missing", value: "" };
}

/** The typed settings the plugin needs that an on row shows empty: typed empty, or reading a variable the Launch environment doesn't set. */
export function missingSettings(row: PluginRow, profile: ProfilePlugins & { environment: string }): PluginTextProfileSetting[] {
  if (!isOn(row, profile)) return [];
  const valueOf = (setting: PluginProfileSetting) => profileSettingValue(profile.pluginSettings, row.plugin, setting);
  return visibleSettings(row.settings, row.groups, valueOf)
    .filter(isTextSetting)
    .filter(({ required }) => required === true)
    .filter((setting) => readsEmpty(setting, valueOf(setting), profile.environment));
}

/** Whether a typed setting gives its plugin nothing: its own text empty, or the variable it reads not set by the Launch environment. */
export function readsEmpty(setting: PluginTextProfileSetting, value: string, environment: string) {
  const variable = launchVariableOf(setting, value, environment);
  return (variable ? variable.value : value).trim() === "";
}

export const needsSetup = (row: PluginRow, profile: ProfilePlugins & { environment: string }) => missingSettings(row, profile).length > 0;

export const profilePluginsOf = (profile: Pick<Profile, "pluginSettings" | "pluginsOff" | "environment">) => ({
  pluginSettings: profile.pluginSettings ?? {},
  pluginsOff: profile.pluginsOff,
  environment: profile.environment,
});

/** How many profiles have a plugin on, and how many of those still need a required setting filled in. */
export function pluginProfilesSummary(row: PluginRow, profiles: Pick<Profile, "id" | "pluginSettings" | "pluginsOff" | "environment">[], turned: Record<string, boolean> = {}) {
  let on = 0;
  let needingSetup = 0;
  for (const profile of profiles) {
    const plugins = profilePluginsOf(profile);
    const turnedOn = profile.id in turned ? turned[profile.id]! : isOn(row, plugins);
    if (turnedOn) on++;
    if (turnedOn && needsSetup(row, plugins)) needingSetup++;
  }
  return { total: profiles.length, on, needingSetup };
}

/** One line for the plugin page's collapsed Profiles row: how many profiles have the plugin on, or how many hold settings for it. */
export function pluginProfilesSummaryText(row: PluginRow, on: number, total: number) {
  if (!row.switchable) return t.plugins.profilesCount(total);
  if (on === total) return t.plugins.profilesOnAll(total);
  if (on === 0) return t.plugins.profilesOffAll(total);
  return t.plugins.profilesOnSome(on, total);
}

/** The settings that show for these values, in their declared order: those their `shownWhen` shows, less what a group's disclosure hides. */
export function visibleSettings(settings: PluginProfileSetting[], groups: readonly PluginProfileSettingGroup[], valueOf: (setting: PluginProfileSetting) => string) {
  const shown = shownSettings(settings, valueOf);
  const visible = new Set(
    settingBlocks(shown, groups).flatMap((block) =>
      block.kind === "group" ? visibleGroupSettings(block.settings, settings, valueOf) : block.kind === "toggles" ? block.settings : [block.setting],
    ),
  );
  return shown.filter((setting) => visible.has(setting));
}

/** A choice as its menu names it, without asking an agent for its models: a model or effort the profile chose shows by its id. */
export function choiceLabelOf(setting: PluginChoiceProfileSetting, value: string, profiles: NamedProfile[]) {
  if (isProfileChoices(setting.choices)) return profiles.find(({ id }) => id === value)?.name ?? t.plugins.none;
  if (Array.isArray(setting.choices)) return setting.choices.find((choice) => choice.value === value)?.label ?? value;
  return value || t.profiles.agentsDefault;
}

/** A group without a profile setting in one line, e.g. `Limits: 20 · Strict`. */
function groupSummaryPart(
  group: PluginProfileSettingGroup,
  groupSettings: PluginProfileSetting[],
  allSettings: readonly PluginProfileSetting[],
  valueOf: (setting: PluginProfileSetting) => string,
  profiles: NamedProfile[],
  environment: string,
): string | null {
  const visible = visibleGroupSettings(groupSettings, allSettings, valueOf);
  const items = visible.flatMap((setting) => {
    if (setting.kind === "secret" || setting.kind === "toggle") return [];
    if (isChoiceSetting(setting)) return [choiceLabelOf(setting, valueOf(setting), profiles)];
    const variable = launchVariableOf(setting, valueOf(setting), environment);
    return [(variable ? variable.value : valueOf(setting).trim()) || words.notSet];
  });
  return items.length > 0 ? words.settingIs(group.label, items.join(" · ")) : null;
}

/**
 * A plugin's shown settings in a few parts: the settings outside groups first, then the names of the groups whose
 * profile is set (None configured while none is), then any group without a profile setting as label and values.
 */
function summarizeSettings(
  shown: PluginProfileSetting[],
  allSettings: readonly PluginProfileSetting[],
  groups: readonly PluginProfileSettingGroup[],
  valueOf: (setting: PluginProfileSetting) => string,
  profiles: NamedProfile[],
  environment: string,
): string[] {
  const blocks = settingBlocks(shown, groups);
  const valued: string[] = [];
  const ungroupedToggles: PluginToggleProfileSetting[] = [];
  const profileLedGroups: { group: PluginProfileSettingGroup; set: boolean }[] = [];
  const otherGroups: string[] = [];
  for (const block of blocks) {
    if (block.kind === "group") {
      if (profileLeading(block.settings) !== null) {
        profileLedGroups.push({ group: block.group, set: foldedGroupLead(block.settings, valueOf) === null });
        continue;
      }
      const part = groupSummaryPart(block.group, block.settings, allSettings, valueOf, profiles, environment);
      if (part) otherGroups.push(part);
      continue;
    }
    if (block.kind === "toggles") {
      ungroupedToggles.push(...(block.settings as PluginToggleProfileSetting[]));
      continue;
    }
    const { setting } = block;
    if (setting.kind === "secret" || setting.kind === "toggle") continue;
    if (!isTextSetting(setting)) {
      valued.push(words.settingIs(setting.label, choiceLabelOf(setting, valueOf(setting), profiles)));
      continue;
    }
    const variable = launchVariableOf(setting, valueOf(setting), environment);
    valued.push(words.settingIs(setting.label, (variable ? variable.value : valueOf(setting).trim()) || words.notSet));
  }
  const togglesOn = ungroupedToggles.filter((toggle) => valueOf(toggle) === "on").length;
  const toggled =
    ungroupedToggles.length === 1
      ? [words.settingIs(settingLabelWithGroup(ungroupedToggles[0]!, groups), togglesOn === 1 ? words.on : words.offValue)]
      : ungroupedToggles.length > 1
        ? [words.togglesOn(togglesOn, ungroupedToggles.length)]
        : [];
  const setGroups = profileLedGroups.filter(({ set }) => set).map(({ group }) => group.label);
  const roles = profileLedGroups.length === 0 ? [] : [setGroups.length > 0 ? formatList(setGroups) : words.nothingConfigured];
  return [...valued, ...toggled, ...roles, ...otherGroups];
}

/** One-line summary of a plugin's effective choice settings in a conversation, for the Conversation Settings popover's Plugins section. */
export function conversationPluginSummary(
  settings: PluginChoiceProfileSetting[],
  allSettings: readonly PluginProfileSetting[],
  groups: readonly PluginProfileSettingGroup[],
  conversation: { pluginSettings?: Record<string, Record<string, string>> },
  profile: Pick<Profile, "pluginSettings"> | undefined,
  plugin: string,
  profiles: NamedProfile[],
) {
  const valueOf = (setting: PluginProfileSetting) => conversationSettingValue(conversation, profile, plugin, setting, allSettings);
  return summarizeSettings(settings, allSettings, groups, valueOf, profiles, "").join(" · ");
}

/** How many choice settings of `plugin` the conversation explicitly overrides over its profile. */
export function conversationPluginOverrideCount(
  settings: readonly PluginChoiceProfileSetting[],
  conversation: { pluginSettings?: Record<string, Record<string, string>> },
  plugin: string,
) {
  const values = conversation.pluginSettings?.[plugin];
  return settings.filter((setting) => storedSettingValue(values, setting) !== undefined).length;
}

export interface OfferedChoice {
  value: string;
  label: string;
}

/** The choices a conversation's menu offers as its own: the listed ones, plus its current own choice when that is no longer listed, such as a deleted profile. */
export function ownChoicesOf(setting: PluginChoiceProfileSetting, offered: readonly OfferedChoice[], ownChoice: string | undefined): OfferedChoice[] {
  if (ownChoice === undefined || offered.some(({ value }) => value === ownChoice)) return [...offered];
  const label = isProfileChoices(setting.choices) ? t.chat.header.deletedProfile : ownChoice || t.profiles.agentsDefault;
  return [...offered, { value: ownChoice, label }];
}

/** An effort menu with nothing to choose between stays out of a conversation's settings, unless the conversation holds a choice of its own there. */
export const hidesEffortMenu = (setting: PluginChoiceProfileSetting, offered: readonly OfferedChoice[], ownChoice: string | undefined) =>
  profileSettingWhoseEffortsItLists(setting) !== null && offered.length <= 1 && ownChoice === undefined;

/** A row's one line while closed: off, else what it needs filled in, else what its shown settings hold (a secret never), else what it does or how many tools it gives. */
export function summaryOf(row: PluginRow, profile: ProfilePlugins & { environment: string }, profiles: NamedProfile[]) {
  if (!isOn(row, profile)) return words.off;
  const missing = missingSettings(row, profile);
  if (missing.length > 0) return words.fillIn(formatList(missing.map(({ label }) => label)));
  const valueOf = (setting: PluginProfileSetting) => profileSettingValue(profile.pluginSettings, row.plugin, setting);
  const parts = summarizeSettings(shownSettings(row.settings, valueOf), row.settings, row.groups, valueOf, profiles, profile.environment);
  if (parts.length > 0) return parts.join(" · ");
  return row.tagline ?? (row.tools.length > 0 ? words.tools(row.tools.length) : words.nothingToSet);
}

/** Whether a plugin's row holds what isn't saved: turned on or off, or a setting that reads otherwise, a default written out reading as the default. */
export const rowDiffers = (row: PluginRow, profile: ProfilePlugins, saved: ProfilePlugins) =>
  isOn(row, profile) !== isOn(row, saved) ||
  row.settings.some((setting) => profileSettingValue(profile.pluginSettings, row.plugin, setting) !== profileSettingValue(saved.pluginSettings, row.plugin, setting));

/** Whether two profiles' plugin settings read otherwise for any plugin; a setting set to its default reads as one not set. */
export const pluginSettingsDiffer = (one: ProfilePluginSettings, other: ProfilePluginSettings, pluginSettings: PluginSettings[]) =>
  pluginSettings.some(({ plugin, profileSettings = [] }) => profileSettings.some((setting) => profileSettingValue(one, plugin, setting) !== profileSettingValue(other, plugin, setting)));
