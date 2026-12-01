import type { SessionConfigOption } from "@agentclientprotocol/sdk/unstable";
import { useEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { staysOnItsAgent } from "../shared/agent-moves.ts";
import { conversationSettingValue, isChoiceSetting, profileSettingWhoseModelsItLists, settingValueFollowingProfile, type PluginChoiceProfileSetting, type PluginProfileSetting } from "../shared/apps.ts";
import { chosenModel, flatSelectOptions } from "../shared/config-options.ts";
import { nameWithPrice } from "./model-names.ts";
import { harnessLabels, worksForARoom, type AskMode, type Conversation, type Profile } from "../shared/model.ts";
import { agentBesideProfile } from "../shared/profile-label.ts";
import { offeredConfigOption, permissionsRuledByRoom } from "../shared/room-permissions.ts";
import { sharesKernel, type WorkspaceSandboxCheck } from "../shared/sandbox.ts";
import { placedBelowOnItsSide, useClosing } from "./BarMenu.tsx";
import { choiceGroups } from "./choices.ts";
import { connection } from "./connection.ts";
import { hints } from "./hints.ts";
import { t } from "./i18n/index.ts";
import { useChoicesOf, usePluginSettings, usePluginsOff } from "./plugin-settings.ts";
import { ProfileDot } from "./ProfileDot.tsx";
import { kindOf, outsideSelinux, reasonsOf } from "./Sandbox.tsx";
import { SearchableSelect } from "./SearchableSelect.tsx";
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
            {otherAgents.map(({ id, name, harness }) => (
              <option key={id} value={id} disabled={otherAgentsOffered.disabled}>
                {name} · {harnessLabels[harness]}
              </option>
            ))}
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

/** Each plugin's profile settings with choices, chosen for this conversation over what its profile sets; a conversation a plugin's tool started has none, nor one whose profile or sandbox goes without the plugin. */
function PluginSettingMenus({ conversation, profiles, sandboxAllowed = null }: { conversation: Conversation; profiles: Profile[]; sandboxAllowed?: readonly string[] | null }) {
  const turnedOff = usePluginsOff(profiles, conversation.profileId, sandboxAllowed);
  const withProfileSettings = usePluginSettings()
    .filter(({ plugin }) => !turnedOff.includes(plugin))
    .flatMap(({ plugin, profileSettings = [] }) => profileSettings.filter(isChoiceSetting).map((setting) => ({ plugin, setting, settingsOfPlugin: profileSettings })));
  if (conversation.startedBy) return null;
  return withProfileSettings.map(({ plugin, setting, settingsOfPlugin }) => (
    <PluginSettingMenu key={`${plugin}/${setting.id}`} conversation={conversation} profiles={profiles} plugin={plugin} setting={setting} settingsOfPlugin={settingsOfPlugin} />
  ));
}

function PluginSettingMenu({
  conversation,
  profiles,
  plugin,
  setting,
  settingsOfPlugin,
}: {
  conversation: Conversation;
  profiles: Profile[];
  plugin: string;
  setting: PluginChoiceProfileSetting;
  settingsOfPlugin: PluginProfileSetting[];
}) {
  const profile = profiles.find(({ id }) => id === conversation.profileId);
  const ownChoice = conversation.pluginSettings?.[plugin]?.[setting.id];
  const choices = useChoicesOf(setting, settingsOfPlugin, profiles, conversation.profileId, (each) => conversationSettingValue(conversation, profile, plugin, each), ownChoice ?? "");
  const profilesValue = settingValueFollowingProfile(conversation, profile, plugin, setting);
  const profilesLabel = choices.find(({ value }) => value === profilesValue)?.label ?? (profileSettingWhoseModelsItLists(setting) ? profilesValue : words.header.none);
  return (
    <label className="config" data-hint={[setting.hint, hints.conversationPluginSetting].filter(Boolean).join("\n\n")}>
      <span>{setting.label}</span>
      <select
        aria-label={setting.label}
        value={ownChoice ?? FOLLOWS_PROFILE}
        onChange={(event) =>
          connection.send({
            type: "conversation.set-plugin-setting",
            conversationId: conversation.id,
            plugin,
            setting: setting.id,
            value: event.target.value === FOLLOWS_PROFILE ? null : event.target.value,
          })
        }
      >
        <option value={FOLLOWS_PROFILE}>{words.header.profilesChoice(profilesLabel)}</option>
        {choices.map((choice) => (
          <option key={choice.value} value={choice.value}>
            {choice.label}
          </option>
        ))}
      </select>
    </label>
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
export function ConversationSettingsToggle({ conversation, profiles, settings }: { conversation: Conversation; profiles: Profile[]; settings: SettingsState }) {
  const profile = profiles.find(({ id }) => id === conversation.profileId);
  const agent = agentBesideProfile(profile?.name ?? null, conversation.harness);
  const model = chosenModel(conversation.configOptions);
  const summary = [profileNameOf(conversation, profile), agent, model?.name].filter(Boolean).join(" · ");
  return (
    <button
      ref={settings.toggle}
      type="button"
      className={`conversation-settings-toggle ${settings.placement ? "on" : ""}`}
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
  sandbox?: ConversationSandbox;
  /** Where the conversation stands for something else, such as an agent you brought into a room, what they are the settings of. */
  title?: string;
  note?: string;
  /** Additional controls shown below the conversation's own controls, e.g. step sharing for a brought agent. */
  extra?: ReactNode;
}) {
  if (!settings.placement) return null;
  return (
    <div ref={settings.popover as RefObject<HTMLDivElement>} className="conversation-settings" role="dialog" aria-label={title} style={settings.placement}>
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
            <PluginSettingMenus conversation={conversation} profiles={profiles} sandboxAllowed={sandboxAllowed} />
            <QuestionsMenu conversation={conversation} />
            {sandbox && <ConversationSandboxSwitch conversation={conversation} sandbox={sandbox} />}
            {extra}
          </>
        )}
      </div>
    </div>
  );
}
