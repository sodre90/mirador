import type { SessionConfigOption } from "@agentclientprotocol/sdk/unstable";
import { useEffect, useId, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { staysOnItsAgent } from "../shared/agent-moves.ts";
import {
  conversationSettingValue,
  isChoiceSetting,
  parentProfileSettingOf,
  settingLabelWithGroup,
  settingValueFollowingProfile,
  storedSettingValue,
  type PluginChoiceProfileSetting,
  type PluginProfileSetting,
  type PluginProfileSettingGroup,
} from "../shared/apps.ts";
import { chosenModel, flatSelectOptions } from "../shared/config-options.ts";
import { nameWithPrice } from "./model-names.ts";
import { harnessLabels, worksForARoom, type AskMode, type Conversation, type Profile } from "../shared/model.ts";
import { agentBesideProfile } from "../shared/profile-label.ts";
import { offeredConfigOption, permissionsRuledByRoom } from "../shared/room-permissions.ts";
import { sharesKernel, type WorkspaceSandboxCheck } from "../shared/sandbox.ts";
import { placedBelowOnItsSide, useClosing, useKeptInWindow } from "./BarMenu.tsx";
import { choiceGroups } from "./choices.ts";
import { connection } from "./connection.ts";
import { hints } from "./hints.ts";
import { t } from "./i18n/index.ts";
import { conversationPluginOverrideCount, conversationPluginSummary, foldedGroupLead, hidesEffortMenu, ownChoicesOf, segmentedOptionsOf, settingBlocks, settingParts, visibleSettings } from "./plugin-rows.ts";
import { looksOfPlugins, titlesOfPlugins, useChoicesOf, usePluginSettings, usePluginsOff } from "./plugin-settings.ts";
import { PluginIcon } from "./PluginIcon.tsx";
import { ProfileDot } from "./ProfileDot.tsx";
import { kindOf, outsideSelinux, reasonsOf } from "./Sandbox.tsx";
import { SearchableSelect } from "./SearchableSelect.tsx";
import { SegmentedChoice, type SegmentedOption } from "./SegmentedChoice.tsx";
import { useSettingsDescription, WhatHappens } from "./WhatHappens.tsx";
import { sandboxFixedBy, type ConversationSandbox } from "./WorkspaceSandbox.tsx";

const words = t.chat;

/** Past this many choices a plain select is hard to scan: opencode lists every model of every provider. */
const SEARCHABLE_FROM_CHOICES = 20;

const configOptionHint = (option: SessionConfigOption) => [option.description, hints.configOption].filter(Boolean).join("\n\n");

function ConfigControl({ conversationId, option }: { conversationId: string; option: SessionConfigOption }) {
  const setValue = (value: string | boolean) => connection.send({ type: "conversation.set-config", conversationId, configId: option.id, value });
  if (option.type === "boolean") {
    return (
      <label className="config" data-hint={configOptionHint(option)}>
        <input type="checkbox" aria-label={option.name} checked={option.currentValue} onChange={(event) => setValue(event.target.checked)} />
        {option.name}
      </label>
    );
  }
  const choices = flatSelectOptions(option);
  if (choices.length > SEARCHABLE_FROM_CHOICES) {
    return (
      <SearchableSelect
        label={option.name}
        hint={configOptionHint(option)}
        value={option.currentValue}
        groups={choiceGroups(option)}
        onChange={setValue}
      />
    );
  }
  return (
    <label className="config" data-hint={configOptionHint(option)}>
      <span>{option.name}</span>
      <select aria-label={option.name} value={option.currentValue} onChange={(event) => setValue(event.target.value)}>
        {choices.map((choice) => (
          <option key={choice.value} value={choice.value} title={choice.description ?? undefined}>
            {nameWithPrice(choice)}
          </option>
        ))}
      </select>
    </label>
  );
}

/** The model, effort, mode and the like its agent offers; a room's tasks drive one that works for a room, so it gets these alone. */
const ConfigControls = ({ conversation }: { conversation: Conversation }) =>
  conversation.configOptions.map((option) => <ConfigControl key={option.id} conversationId={conversation.id} option={offeredConfigOption(conversation, option)} />);

/** The group of the other agents' profiles, which a begun conversation moves to with its history as text, unless it stays on its agent. */
function otherAgentsGroup(conversation: Conversation, begun: boolean) {
  if (!begun) return { label: words.header.otherAgents, disabled: false };
  if (staysOnItsAgent(conversation)) return { label: words.header.otherAgentsBegun, disabled: true };
  return { label: words.header.otherAgentsHandedOver, disabled: false };
}

/** Profiles of the conversation's own agent, then the other agents'. One that has no profile to run on asks for one. */
function ProfilePicker({ conversation, profiles, begun }: { conversation: Conversation; profiles: Profile[]; begun: boolean }) {
  const choices = profiles.filter(({ harness }) => harness === conversation.harness);
  const otherAgents = profiles.filter(({ harness }) => harness !== conversation.harness);
  const otherAgentsOffered = otherAgentsGroup(conversation, begun);
  const hasItsProfile = choices.some(({ id }) => id === conversation.profileId);
  return (
    <label className="config" data-hint={hints.profile}>
      <span>{words.header.profile}</span>
      <ProfileDot profile={profiles.find(({ id }) => id === conversation.profileId)} />
      <select
        aria-label={words.header.profile}
        value={hasItsProfile ? conversation.profileId! : ""}
        onChange={(event) => connection.send({ type: "conversation.set-profile", conversationId: conversation.id, profileId: event.target.value })}
      >
        {!hasItsProfile && (
          <option value="" disabled>
            {conversation.profileId === null ? words.header.pickProfile : words.header.deletedProfile}
          </option>
        )}
        {choices.map(({ id, name }) => (
          <option key={id} value={id}>
            {name}
          </option>
        ))}
        {otherAgents.length > 0 && (
          <optgroup label={otherAgentsOffered.label}>
            {otherAgents.map(({ id, name, harness }) => {
              const agent = agentBesideProfile(name, harness);
              return (
                <option key={id} value={id} disabled={otherAgentsOffered.disabled}>
                  {agent ? `${name} · ${agent}` : name}
                </option>
              );
            })}
          </optgroup>
        )}
      </select>
    </label>
  );
}

function YoloSwitch({ conversation }: { conversation: Conversation }) {
  return (
    <label
      className={`config yolo ${conversation.bypassPermissions ? "on" : ""}`}
      data-hint={hints.yolo}
    >
      <input
        type="checkbox"
        aria-label="YOLO"
        checked={conversation.bypassPermissions}
        onChange={(event) =>
          connection.send({ type: "conversation.set-bypass-permissions", conversationId: conversation.id, bypassPermissions: event.target.checked })
        }
      />
      YOLO
    </label>
  );
}

/** Moves this conversation into or out of its workspace's sandbox, whether or not the workspace starts new conversations there. */
function ConversationSandboxSwitch({ conversation, sandbox }: { conversation: Conversation; sandbox: ConversationSandbox }) {
  const sandboxWords = t.shell.workspaceSandbox;
  const fixedBy = sandboxFixedBy(conversation, sandbox.sandboxed);
  const [check, setCheck] = useState<WorkspaceSandboxCheck | null>(null);
  const [asking, setAsking] = useState<"in" | "out" | null>(null);
  useEffect(() => {
    if (sandbox.sandboxed || fixedBy !== null) return;
    let wanted = true;
    connection
      .sendAndAwait(
        (requestId) => ({ type: "workspace.check-sandbox", requestId, workspaceId: conversation.workspaceId }),
        (message, requestId) =>
          message.type === "workspace.sandbox-checked" && message.requestId === requestId
            ? { availability: message.availability, blockers: message.blockers, startsOn: message.startsOn, profilesThatRun: message.profilesThatRun }
            : undefined,
      )
      .then(
        (got) => wanted && setCheck(got),
        () => {},
      );
    return () => {
      wanted = false;
    };
  }, [conversation.workspaceId, sandbox.sandboxed, fixedBy]);

  const reasons = check ? reasonsOf(check) : [];
  const kind = kindOf(check);
  const needsSharedKernel = !sandbox.sandboxed && kind !== null && sharesKernel(kind) && !sandbox.setting.allowsSharedKernel;
  const withoutSelinux = outsideSelinux(check);
  const disabled = fixedBy !== null || (!sandbox.sandboxed && (check === null || reasons.length > 0));
  const move = (into: boolean, allowSharedKernel = false) => {
    setAsking(null);
    connection.send({
      type: "conversation.set-sandboxed",
      conversationId: conversation.id,
      sandboxed: into,
      ...(allowSharedKernel && { allowsSharedKernel: true }),
    });
  };
  const onToggle = (checked: boolean) => {
    if (!checked) {
      if (conversation.acpSessionId === null) move(false);
      else setAsking("out");
      return;
    }
    if (!needsSharedKernel && conversation.acpSessionId === null) move(true);
    else setAsking("in");
  };
  const note = fixedBy ?? (!sandbox.sandboxed && reasons.length > 0 ? reasons[0] : null);
  return (
    <>
      <label className={`config conversation-sandbox-switch ${sandbox.sandboxed ? "on" : ""}`}>
        <input
          type="checkbox"
          checked={sandbox.sandboxed}
          disabled={disabled || asking !== null}
          onChange={(event) => onToggle(event.target.checked)}
        />
        {sandboxWords.runInSandbox}
      </label>
      {note && <p className="hint conversation-settings-sandbox-note">{note}</p>}
      {asking !== null && (
        <div className="conversation-settings-sandbox-ask" role="alertdialog" aria-label={sandboxWords.conversationMenu}>
          {asking === "in" && needsSharedKernel && kind !== null && (
            <>
              <p>{t.rooms.sandbox.sharedKernel.warning(t.rooms.sandbox.engines[kind])}</p>
              {withoutSelinux && <p>{t.rooms.sandbox.sharedKernel.withoutSelinux}</p>}
            </>
          )}
          {conversation.acpSessionId !== null && <p>{asking === "in" ? sandboxWords.movesInAfresh : sandboxWords.movesOutAfresh}</p>}
          <div className="form-actions">
            <button type="button" className="link" onClick={() => setAsking(null)}>
              {sandboxWords.keepAsIs}
            </button>
            <button type="button" className="primary" onClick={() => move(asking === "in", asking === "in" && needsSharedKernel)}>
              {asking === "in" ? sandboxWords.moveIn : sandboxWords.moveOut}
            </button>
          </div>
        </div>
      )}
    </>
  );
}

const FOLLOWS_PROFILE = "\u0000profile";

interface ConversationPluginEntry {
  plugin: string;
  title: string;
  icon: string | null;
  /** Every setting the conversation can choose for itself, shown or not. */
  choiceSettings: PluginChoiceProfileSetting[];
  /** Those that show for what the conversation holds now. */
  shownChoiceSettings: PluginChoiceProfileSetting[];
  allSettings: PluginProfileSetting[];
  groups: PluginProfileSettingGroup[];
  describesSettings: boolean;
}

function Chevron() {
  return (
    <svg className="conversation-plugin-chevron" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m9 5 7 7-7 7" />
    </svg>
  );
}

/** Active plugins with choice profile settings this conversation can override over its profile. */
function useConversationPluginEntries(
  conversation: Conversation,
  profiles: Profile[],
  sandboxAllowed: readonly string[] | null,
  workspacePlugins: Record<string, boolean> | null,
): ConversationPluginEntry[] {
  const turnedOff = usePluginsOff(profiles, conversation.profileId, sandboxAllowed, workspacePlugins);
  const allPluginSettings = usePluginSettings();
  if (worksForARoom(conversation) || conversation.startedBy) return [];
  const profile = profiles.find(({ id }) => id === conversation.profileId);
  const titles = titlesOfPlugins();
  const looks = looksOfPlugins();
  return allPluginSettings
    .filter(({ plugin }) => !turnedOff.includes(plugin))
    .flatMap(({ plugin, profileSettings = [], profileSettingGroups = [], describesSettings }) => {
      const valueOf = (setting: PluginProfileSetting) => conversationSettingValue(conversation, profile, plugin, setting, profileSettings);
      const shownChoiceSettings = visibleSettings(profileSettings, profileSettingGroups, valueOf).filter(isChoiceSetting);
      if (shownChoiceSettings.length === 0) return [];
      return [
        {
          plugin,
          title: titles[plugin] ?? plugin,
          icon: looks[plugin]?.icon ?? null,
          choiceSettings: profileSettings.filter(isChoiceSetting),
          shownChoiceSettings,
          allSettings: profileSettings,
          groups: profileSettingGroups,
          describesSettings: describesSettings === true,
        },
      ];
    })
    .sort((one, other) => one.title.localeCompare(other.title));
}

/** A choice the plugin draws as a switch: picking the profile's own value follows the profile again, as × does. */
function PluginSettingSwitch({
  conversation,
  profiles,
  plugin,
  setting,
  settingsOfPlugin,
  groups,
  options,
}: {
  conversation: Conversation;
  profiles: Profile[];
  plugin: string;
  setting: PluginChoiceProfileSetting;
  settingsOfPlugin: PluginProfileSetting[];
  groups: PluginProfileSettingGroup[];
  options: readonly SegmentedOption[];
}) {
  const profile = profiles.find(({ id }) => id === conversation.profileId);
  const ownChoice = storedSettingValue(conversation.pluginSettings?.[plugin], setting);
  const profilesValue = settingValueFollowingProfile(conversation, profile, plugin, setting, settingsOfPlugin);
  const profilesLabel = options.find(({ value }) => value === profilesValue)?.label ?? profilesValue;
  const fullLabel = settingLabelWithGroup(setting, groups);
  const group = useRef<HTMLDivElement>(null);
  const choose = (value: string | null) =>
    connection.send({ type: "conversation.set-plugin-setting", conversationId: conversation.id, plugin, setting: setting.id, value });
  const followTheProfile = () => {
    const radios = [...(group.current?.querySelectorAll<HTMLInputElement>("input[type=radio]") ?? [])];
    (radios.find((radio) => radio.value === profilesValue) ?? radios.find((radio) => radio.checked))?.focus();
    choose(null);
  };
  return (
    <div ref={group} className="config-switch" data-hint={[setting.hint, hints.conversationPluginSwitch].filter(Boolean).join("\n\n")}>
      <span className="config-label" aria-hidden="true">
        {setting.label}
      </span>
      <SegmentedChoice
        label={fullLabel}
        options={options}
        value={ownChoice ?? profilesValue}
        overridden={ownChoice !== undefined}
        onChoose={(value) => choose(value === profilesValue ? null : value)}
      />
      {ownChoice !== undefined && (
        <button type="button" className="config-reset" aria-label={words.header.backToProfilesValue(fullLabel, profilesLabel)} onClick={followTheProfile}>
          ×
        </button>
      )}
    </div>
  );
}

function PluginSettingMenu({
  conversation,
  profiles,
  plugin,
  setting,
  settingsOfPlugin,
  groups,
}: {
  conversation: Conversation;
  profiles: Profile[];
  plugin: string;
  setting: PluginChoiceProfileSetting;
  settingsOfPlugin: PluginProfileSetting[];
  groups: PluginProfileSettingGroup[];
}) {
  const profile = profiles.find(({ id }) => id === conversation.profileId);
  const ownChoice = storedSettingValue(conversation.pluginSettings?.[plugin], setting);
  const choices = useChoicesOf(
    setting,
    settingsOfPlugin,
    profiles,
    conversation.profileId,
    (each) => conversationSettingValue(conversation, profile, plugin, each, settingsOfPlugin),
    ownChoice ?? "",
  );
  const menu = useRef<HTMLSelectElement>(null);
  if (hidesEffortMenu(setting, choices, ownChoice)) return null;
  const profilesValue = settingValueFollowingProfile(conversation, profile, plugin, setting, settingsOfPlugin);
  const profilesLabel = choices.find(({ value }) => value === profilesValue)?.label ?? (parentProfileSettingOf(setting) ? profilesValue : words.header.none);
  const ownChoices = ownChoicesOf(setting, choices, ownChoice);
  const shownLabel = ownChoice === undefined ? profilesLabel : ownChoices.find(({ value }) => value === ownChoice)!.label;
  const fullLabel = settingLabelWithGroup(setting, groups);
  const choose = (value: string | null) =>
    connection.send({ type: "conversation.set-plugin-setting", conversationId: conversation.id, plugin, setting: setting.id, value });
  const followTheProfile = () => {
    menu.current?.focus();
    choose(null);
  };
  return (
    <div className={`config sized-to-value${ownChoice !== undefined ? " overridden" : ""}`} data-hint={[setting.hint, hints.conversationPluginSetting].filter(Boolean).join("\n\n")}>
      <label className="config-choice">
        <span className="config-label">{setting.label}</span>
        <span className="config-value" aria-hidden="true">
          {shownLabel}
        </span>
        <select ref={menu} aria-label={fullLabel} value={ownChoice ?? FOLLOWS_PROFILE} onChange={(event) => choose(event.target.value === FOLLOWS_PROFILE ? null : event.target.value)}>
          <optgroup label={words.header.fromTheProfile}>
            <option value={FOLLOWS_PROFILE}>{profilesLabel}</option>
          </optgroup>
          <optgroup label={words.header.thisConversationOnly}>
            {ownChoices.map((choice) => (
              <option key={choice.value} value={choice.value}>
                {choice.label}
              </option>
            ))}
          </optgroup>
        </select>
      </label>
      {ownChoice !== undefined && (
        <button type="button" className="config-reset" aria-label={words.header.backToProfilesValue(fullLabel, profilesLabel)} onClick={followTheProfile}>
          ×
        </button>
      )}
    </div>
  );
}

function ConversationPluginGroup({
  group,
  folded,
  children,
}: {
  group: PluginProfileSettingGroup;
  folded: boolean;
  children: ReactNode;
}) {
  const headId = useId();
  return (
    <section className={`conversation-plugin-group${folded ? " folded" : ""}`} role="group" aria-labelledby={headId} data-group={group.id}>
      <div className="conversation-plugin-group-head" id={headId}>
        {group.label}
      </div>
      {group.hint && !folded && <p className="conversation-plugin-group-hint">{group.hint}</p>}
      <div className="controls">{children}</div>
    </section>
  );
}

function ConversationPluginPanel({
  conversation,
  profiles,
  entry,
  onClose,
}: {
  conversation: Conversation;
  profiles: Profile[];
  entry: ConversationPluginEntry;
  onClose: () => void;
}) {
  const profile = profiles.find(({ id }) => id === conversation.profileId);
  const overrideCount = conversationPluginOverrideCount(entry.shownChoiceSettings, conversation, entry.plugin);
  const convValueOf = (setting: PluginProfileSetting) => conversationSettingValue(conversation, profile, entry.plugin, setting, entry.allSettings);
  const parts = settingParts(settingBlocks(entry.shownChoiceSettings, entry.groups));
  const description = useSettingsDescription(
    entry.plugin,
    entry.describesSettings,
    JSON.stringify([
      conversation.id,
      conversation.pluginSettings?.[entry.plugin] ?? {},
      profile?.pluginSettings?.[entry.plugin] ?? {},
      profile?.environment ?? "",
      profiles.map(({ id, name }) => [id, name]),
    ]),
    () => ({ conversationId: conversation.id }),
  );
  const resetPlugin = () => {
    const values = conversation.pluginSettings?.[entry.plugin];
    const overriddenIds = new Set(entry.choiceSettings.filter((setting) => storedSettingValue(values, setting) !== undefined).map(({ id }) => id));
    for (const setting of entry.choiceSettings) {
      if (!overriddenIds.has(setting.id)) continue;
      const parentId = parentProfileSettingOf(setting);
      if (parentId !== null && overriddenIds.has(parentId)) continue;
      connection.send({ type: "conversation.set-plugin-setting", conversationId: conversation.id, plugin: entry.plugin, setting: setting.id, value: null });
    }
  };
  const renderSetting = (setting: PluginChoiceProfileSetting) => {
    const segmented = segmentedOptionsOf(setting);
    const props = { conversation, profiles, plugin: entry.plugin, setting, settingsOfPlugin: entry.allSettings, groups: entry.groups };
    return segmented ? <PluginSettingSwitch key={setting.id} {...props} options={segmented} /> : <PluginSettingMenu key={setting.id} {...props} />;
  };
  const renderedParts = parts.map((part) =>
    part.kind === "group" ? (
      <ConversationPluginGroup key={part.group.id} group={part.group} folded={foldedGroupLead(part.settings, convValueOf) !== null}>
        {part.settings.map(renderSetting)}
      </ConversationPluginGroup>
    ) : (
      <div key={part.settings[0]!.id} className="controls">
        {part.settings.map(renderSetting)}
      </div>
    ),
  );
  const descriptionAt = parts[0]?.kind === "ungrouped" ? 1 : 0;
  return (
    <section className="conversation-settings-plugin-panel" aria-label={words.header.pluginSettingsOf(entry.title)} data-plugin={entry.plugin}>
      <button type="button" className="link conversation-plugin-back" onClick={onClose}>
        ‹ {words.header.backToSettings}
      </button>
      <div className="conversation-plugin-panel-head">
        <PluginIcon name={entry.plugin} title={entry.title} icon={entry.icon} />
        <h4>{entry.title}</h4>
        {overrideCount > 0 && (
          <button type="button" className="link conversation-plugin-reset" onClick={resetPlugin}>
            {words.header.resetToProfile}
          </button>
        )}
        <button type="button" className="icon conversation-plugin-close" aria-label={words.header.closePluginSettings} onClick={onClose}>
          ×
        </button>
      </div>
      {profile && <p className="conversation-plugin-follows">{words.header.followsProfile(profile.name, overrideCount)}</p>}
      <div className="conversation-plugin-panel-body">
        {description === null ? renderedParts : [...renderedParts.slice(0, descriptionAt), <WhatHappens key="what-happens" text={description} />, ...renderedParts.slice(descriptionAt)]}
      </div>
    </section>
  );
}

function QuestionsMenu({ conversation }: { conversation: Conversation }) {
  return (
    <label className="config" data-hint={hints.questions}>
      <span>{words.header.questions}</span>
      <select
        aria-label={words.header.questions}
        value={conversation.askMode}
        onChange={(event) => connection.send({ type: "conversation.set-ask-mode", conversationId: conversation.id, askMode: event.target.value as AskMode })}
      >
        {(Object.keys(words.askMode) as AskMode[]).map((mode) => (
          <option key={mode} value={mode}>
            {words.askMode[mode]}
          </option>
        ))}
      </select>
    </label>
  );
}

function profileNameOf(conversation: Conversation, profile: Profile | undefined) {
  if (profile) return profile.name;
  return conversation.profileId === null ? words.header.pickProfile : words.header.deletedProfile;
}

/** Whether this conversation's settings are open, and the two places that share it: the button in the bar and what opens under it. */
export function useConversationSettings() {
  const toggle = useRef<HTMLButtonElement>(null);
  const popover = useRef<HTMLDivElement>(null);
  const [placement, setPlacement] = useState<CSSProperties | null>(null);
  const open = placement !== null;
  useClosing(open, [toggle, popover], () => setPlacement(null));
  return { toggle, popover, placement, flip: () => setPlacement(open || !toggle.current ? null : placedBelowOnItsSide(toggle.current)) };
}

type SettingsState = ReturnType<typeof useConversationSettings>;

/** Stands in for the profile and model where the bar has no room for them. */
function SettingsIcon() {
  return (
    <svg className="settings-icon" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
      <path d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11" />
      <circle cx="5.5" cy="4.5" r="1.4" fill="var(--panel)" />
      <circle cx="10.5" cy="8" r="1.4" fill="var(--panel)" />
      <circle cx="6.5" cy="11.5" r="1.4" fill="var(--panel)" />
    </svg>
  );
}

/** The conversation's profile, its agent where the name doesn't say it, and its model: what opens its settings. */
export function ConversationSettingsToggle({
  conversation,
  profiles,
  settings,
  label,
}: {
  conversation: Conversation;
  profiles: Profile[];
  settings: SettingsState;
  /** Names the button where it shows its icon alone. */
  label?: string;
}) {
  const profile = profiles.find(({ id }) => id === conversation.profileId);
  const agent = agentBesideProfile(profile?.name ?? null, conversation.harness);
  const model = chosenModel(conversation.configOptions);
  const summary = [profileNameOf(conversation, profile), agent, model?.name].filter(Boolean).join(" · ");
  return (
    <button
      ref={settings.toggle}
      type="button"
      className={`conversation-settings-toggle ${settings.placement ? "on" : ""}`}
      aria-label={label}
      aria-haspopup="dialog"
      aria-expanded={settings.placement !== null}
      data-agent={harnessLabels[conversation.harness]}
      data-hint={`${summary}\n\n${hints.conversationSettings}`}
      onClick={settings.flip}
    >
      <ProfileDot profile={profile} />
      <SettingsIcon />
      <span className="settings-summary">
        <span className="settings-profile">{profileNameOf(conversation, profile)}</span>
        {agent && (
          <>
            {" · "}
            <span className="settings-agent">{agent}</span>
          </>
        )}
        {model && (
          <>
            {" · "}
            <span className="settings-model">{model.name}</span>
          </>
        )}
      </span>
      <span className="settings-caret" aria-hidden="true">
        ▾
      </span>
    </button>
  );
}

/** Settings of this conversation alone: its profile only gave them their first values. */
export function ConversationSettingsPopover({
  conversation,
  profiles,
  begun,
  settings,
  sandboxAllowed = null,
  workspacePlugins = null,
  sandbox,
  title = words.header.settingsTitle,
  note = words.header.settingsNote,
  extra,
}: {
  conversation: Conversation;
  profiles: Profile[];
  begun: boolean;
  settings: SettingsState;
  sandboxAllowed?: readonly string[] | null;
  workspacePlugins?: Record<string, boolean> | null;
  sandbox?: ConversationSandbox;
  /** Where the conversation stands for something else, such as an agent you brought into a room, what they are the settings of. */
  title?: string;
  note?: string;
  /** Additional controls shown below the conversation's own controls, e.g. step sharing for a brought agent. */
  extra?: ReactNode;
}) {
  const [openPlugin, setOpenPlugin] = useState<string | null>(null);
  const pluginEntries = useConversationPluginEntries(conversation, profiles, sandboxAllowed, workspacePlugins);
  useEffect(() => {
    if (!settings.placement) setOpenPlugin(null);
  }, [settings.placement]);
  useEffect(() => {
    setOpenPlugin(null);
  }, [conversation.id]);
  useKeptInWindow(settings.popover, settings.placement);
  if (!settings.placement) return null;
  const activePlugin = pluginEntries.find(({ plugin }) => plugin === openPlugin) ?? null;
  const sideLeft = "right" in settings.placement;
  const profile = profiles.find(({ id }) => id === conversation.profileId);
  return (
    <div
      ref={settings.popover as RefObject<HTMLDivElement>}
      className={`conversation-settings${activePlugin ? " has-open-plugin" : ""}${sideLeft ? " side-left" : ""}`}
      role="dialog"
      aria-label={title}
      style={settings.placement}
    >
      <div className="conversation-settings-main">
        <h3>{title}</h3>
        <p className="conversation-settings-note">{note}</p>
        <div className="controls">
          {worksForARoom(conversation) ? (
            <>
              <ConfigControls conversation={conversation} />
              {!permissionsRuledByRoom(conversation) && <YoloSwitch conversation={conversation} />}
              {extra}
            </>
          ) : (
            <>
              <ProfilePicker conversation={conversation} profiles={profiles} begun={begun} />
              <ConfigControls conversation={conversation} />
              <YoloSwitch conversation={conversation} />
              <QuestionsMenu conversation={conversation} />
              {sandbox && <ConversationSandboxSwitch conversation={conversation} sandbox={sandbox} />}
              {extra}
            </>
          )}
        </div>
        {pluginEntries.length > 0 && (
          <div className="conversation-settings-plugins">
            <div className="conversation-settings-plugins-head">{words.header.plugins}</div>
            <div className="conversation-plugin-list">
              {pluginEntries.map((entry) => {
                const active = activePlugin?.plugin === entry.plugin;
                const overrideCount = conversationPluginOverrideCount(entry.shownChoiceSettings, conversation, entry.plugin);
                const summary = conversationPluginSummary(entry.shownChoiceSettings, entry.allSettings, entry.groups, conversation, profile, entry.plugin, profiles);
                return (
                  <button
                    key={entry.plugin}
                    type="button"
                    className={`conversation-plugin-row${active ? " active" : ""}`}
                    aria-expanded={active}
                    data-plugin={entry.plugin}
                    onClick={() => setOpenPlugin(active ? null : entry.plugin)}
                  >
                    <PluginIcon name={entry.plugin} title={entry.title} icon={entry.icon} />
                    <span className="conversation-plugin-text">
                      <span className="conversation-plugin-title-row">
                        <span className="conversation-plugin-title">{entry.title}</span>
                        {overrideCount > 0 && <span className="conversation-plugin-override-badge">{words.header.overriddenCount(overrideCount)}</span>}
                      </span>
                      {summary && <span className="conversation-plugin-summary">{summary}</span>}
                    </span>
                    <Chevron />
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>
      {activePlugin && <ConversationPluginPanel key={activePlugin.plugin} conversation={conversation} profiles={profiles} entry={activePlugin} onClose={() => setOpenPlugin(null)} />}
    </div>
  );
}
