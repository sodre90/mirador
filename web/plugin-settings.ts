import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { parentProfileSettingOf, pluginsOffFor, profileSettingWhoseEffortsItLists, settingValue, workspacePluginsOff, type ConversationPlugin, type PluginChoiceProfileSetting, type PluginLook, type PluginProfileSetting, type PluginSettings } from "../shared/apps.ts";
import { categoryChoices } from "../shared/config-options.ts";
import { nameWithPrice } from "./model-names.ts";
import type { CanvasItem, Profile } from "../shared/model.ts";
import { itemRooms, type ItemRoom } from "../shared/canvas-plugins.ts";
import { connection } from "./connection.ts";
import { t } from "./i18n/index.ts";
import { randomId } from "../shared/random-id.ts";

let current: PluginSettings[] = [];
const listeners = new Set<() => void>();

let chosenOnlyCurrent: string[] = [];
const chosenOnlyListeners = new Set<() => void>();

function receive(pluginSettings: PluginSettings[]) {
  current = pluginSettings;
  listeners.forEach((listener) => listener());
  moveReviewPlacementFromThisBrowser();
}

function receiveChosenOnly(pluginsChosenOnly: string[]) {
  chosenOnlyCurrent = pluginsChosenOnly;
  chosenOnlyListeners.forEach((listener) => listener());
}

let pluginToolTitles: Record<string, string> = {};
let pluginTitles: Record<string, string> = {};
let pluginsOfConversations: ConversationPlugin[] = [];
let pluginLooks: Record<string, PluginLook> = {};

/** Each plugin's tools with the plugin's title, as the host last said; plugins change only with a restart, which sends a new snapshot. */
export const toolTitlesOfPlugins = () => pluginToolTitles;

/** Each loaded plugin's title, by name, as the host last said. */
export const titlesOfPlugins = () => pluginTitles;

/** The plugins a profile can turn off for its conversations, as the host last said; plugins change only with a restart. */
export const conversationPlugins = () => pluginsOfConversations;

/** Each loaded plugin's icon and tagline, by name, as the host last said. */
export const looksOfPlugins = () => pluginLooks;

connection.onMessage((message) => {
  if (message.type === "snapshot") {
    pluginToolTitles = message.pluginToolTitles ?? {};
    pluginTitles = message.pluginTitles ?? {};
    pluginsOfConversations = message.conversationPlugins;
    pluginLooks = message.pluginLooks;
    receiveChosenOnly(message.pluginsChosenOnly ?? []);
    receive(message.pluginSettings ?? []);
  }
  if (message.type === "plugins.settings") receive(message.pluginSettings);
  if (message.type === "plugins.workspace-defaults") receiveChosenOnly(message.pluginsChosenOnly);
});

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

const subscribeChosenOnly = (listener: () => void) => {
  chosenOnlyListeners.add(listener);
  return () => void chosenOnlyListeners.delete(listener);
};

export const usePluginSettings = () => useSyncExternalStore(subscribe, () => current);

/** Plugins whose default across workspaces is chosen-workspaces-only instead of every workspace. */
export const usePluginsChosenOnly = () => useSyncExternalStore(subscribeChosenOnly, () => chosenOnlyCurrent);

/** The plugins a conversation goes without: those its profile turned off, plus any not opted in for a sandbox or turned off for its workspace. */
export function usePluginsOff(
  profiles: Profile[],
  profileId: string | null,
  sandboxAllowed: readonly string[] | null = null,
  workspacePlugins: Record<string, boolean> | null = null,
) {
  const settings = usePluginSettings();
  const chosenOnly = usePluginsChosenOnly();
  const workspaceOnly = new Set(pluginsOfConversations.filter((entry) => entry.scope === "workspace").map(({ plugin }) => plugin));
  const profileOnly = new Set(pluginsOfConversations.filter((entry) => entry.scope === "profile").map(({ plugin }) => plugin));
  const profileOff = pluginsOffFor(
    profiles.find(({ id }) => id === profileId),
    settings,
  ).filter((plugin) => !workspaceOnly.has(plugin));
  const allKnown = [...new Set([...pluginsOfConversations.map(({ plugin }) => plugin), ...settings.map(({ plugin }) => plugin), ...Object.keys(pluginTitles)])];
  const sandboxOff = sandboxAllowed === null ? [] : allKnown.filter((plugin) => !sandboxAllowed.includes(plugin));
  const workspaceOff =
    sandboxAllowed === null && workspacePlugins !== null
      ? workspacePluginsOff(
          { plugins: workspacePlugins },
          chosenOnly,
          allKnown.filter((plugin) => !profileOnly.has(plugin)),
        )
      : [];
  const turnedOff = [...new Set([...profileOff, ...sandboxOff, ...workspaceOff])].sort().join("\n");
  return useMemo(() => (turnedOff === "" ? [] : turnedOff.split("\n")), [turnedOff]);
}

/** The plugins' settings as the host last said, outside a component. */
export const pluginSettingsNow = () => current;

interface SettingChoice {
  value: string;
  label: string;
}

interface ProfileAgentChoices {
  models: SettingChoice[];
  efforts: SettingChoice[];
}

const NO_AGENT_CHOICES: ProfileAgentChoices = { models: [], efforts: [] };

/** What the profile's agent says its models and efforts are, asked each time another profile is named; empty while it answers, when it did not, and without a profile. */
function useAgentChoicesOfProfile(profileId: string | null): ProfileAgentChoices {
  const [choices, setChoices] = useState<ProfileAgentChoices>(NO_AGENT_CHOICES);
  useEffect(() => {
    setChoices(NO_AGENT_CHOICES);
    if (!profileId) return;
    const requestId = randomId();
    const stopListening = connection.onMessage((message) => {
      if (message.type !== "profile.choices.got" || message.requestId !== requestId) return;
      const options = message.configOptions ?? [];
      setChoices({
        models: categoryChoices(options, "model").map((choice) => ({ value: choice.value, label: nameWithPrice(choice) })),
        efforts: categoryChoices(options, "thought_level").map((choice) => ({ value: choice.value, label: choice.name })),
      });
    });
    connection.send({ type: "profile.choices.get", requestId, profileId });
    return stopListening;
  }, [profileId]);
  return choices;
}

/**
 * What a profile setting offers. One whose choices are `"profiles"` offers the others, never the profile itself, and
 * none; `"all-profiles"` includes the profile itself too. One whose choices are a profile's models or efforts offers
 * the agent's own and those of the profile `valueOf` its parent setting, and `chosen` even while that profile's agent
 * hasn't listed it.
 */
export function useChoicesOf(
  setting: PluginChoiceProfileSetting,
  settingsOfPlugin: PluginProfileSetting[],
  profiles: Profile[],
  ownId: string | null | undefined,
  valueOf: (setting: PluginProfileSetting) => string,
  chosen: string,
): SettingChoice[] {
  const parentId = parentProfileSettingOf(setting);
  const profileSetting = parentId !== null ? settingsOfPlugin.find(({ id }) => id === parentId) : undefined;
  const { models, efforts } = useAgentChoicesOfProfile(profileSetting ? valueOf(profileSetting) || null : null);
  if (setting.choices === "profiles") return [{ value: "", label: t.plugins.none }, ...profiles.filter(({ id }) => id !== ownId).map(({ id, name }) => ({ value: id, label: name }))];
  if (setting.choices === "all-profiles") {
    return [
      { value: "", label: t.plugins.none },
      ...profiles.map(({ id, name }) => ({ value: id, label: id === ownId ? t.profiles.thisProfile(name) : name })),
    ];
  }
  if (Array.isArray(setting.choices)) return setting.choices;
  const listed = profileSettingWhoseEffortsItLists(setting) !== null ? efforts : models;
  const chosenButUnlisted = chosen !== "" && !listed.some(({ value }) => value === chosen) ? [{ value: chosen, label: chosen }] : [];
  return [{ value: "", label: t.profiles.agentsDefault }, ...listed, ...chosenButUnlisted];
}

export const choosePluginSetting = (plugin: string, setting: string, value: string) => connection.send({ type: "plugins.choose-setting", plugin, setting, value });

/** Before plugins had settings, this browser remembered where reviews open. */
const LEGACY_REVIEW_PLACEMENT_KEY = "mirador-review-placement";

function moveReviewPlacementFromThisBrowser() {
  try {
    const remembered = localStorage.getItem(LEGACY_REVIEW_PLACEMENT_KEY);
    if (remembered === null) return;
    const review = current.find(({ plugin }) => plugin === "review");
    if (!review?.settings.some(({ id }) => id === "open-reviews")) return;
    if (review.chosen["open-reviews"] === undefined && itemRooms.some((room) => room === remembered)) choosePluginSetting("review", "open-reviews", remembered);
    localStorage.removeItem(LEGACY_REVIEW_PLACEMENT_KEY);
  } catch {}
}

/** The room a plugin's item takes when it opens: what its plugin's setting says, else full screen. */
export function roomOf(item: CanvasItem): ItemRoom {
  if (item.kind !== "plugin" || !item.roomSetting) return "fullscreen";
  const chosen = settingValue(
    current.find(({ plugin }) => plugin === item.plugin),
    item.roomSetting,
  );
  return itemRooms.find((room) => room === chosen) ?? "fullscreen";
}
