import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import {
  dependentSettingsOf,
  isTextSetting,
  profileSettingValue,
  profileSettingWhoseEffortsItLists,
  settingLabelWithGroup,
  withPluginTurned,
  type PluginChoiceProfileSetting,
  type PluginProfileSetting,
  type PluginProfileSettingGroup,
  type PluginTextProfileSetting,
} from "../shared/apps.ts";
import type { Profile } from "../shared/model.ts";
import type { ProfileDraft } from "../shared/protocol.ts";
import { connection } from "./connection.ts";
import { hints } from "./hints.ts";
import { formatList, t } from "./i18n/index.ts";
import { conversationPlugins, looksOfPlugins, titlesOfPlugins, useChoicesOf, usePluginSettings } from "./plugin-settings.ts";
import {
  foldedGroupLead,
  hasOwnSettings,
  isOn,
  launchVariableOf,
  matchesSearch,
  missingSettings,
  needsSetup,
  opens,
  pluginRows,
  readsEmpty,
  rowDiffers,
  segmentedOptionsOf,
  settingBlocks,
  shownSettings,
  showsEverySetting,
  summaryOf,
  visibleGroupSettings,
  type LaunchVariable,
  type PluginRow,
  type ProfilePlugins,
  type SettingBlock,
} from "./plugin-rows.ts";
import { PluginIcon } from "./PluginIcon.tsx";
import { SegmentedChoice } from "./SegmentedChoice.tsx";
import { UnsavedMark } from "./UnsavedMark.tsx";
import { useSettingsDescription, WhatHappens } from "./WhatHappens.tsx";
import { randomId } from "../shared/random-id.ts";

const words = t.profiles;
const tabWords = words.pluginsTab;

/** What the tab edits of the profile, with the Launch environment its typed settings may read. */
type ProfileForm = ProfilePlugins & { environment: string };

/** The plugin's check of the settings the form holds, answered for the form as it was when asked. */
function usePluginProfileCheck(plugin: string) {
  const [asking, setAsking] = useState<{ requestId: string; formKey: string } | null>(null);
  const [outcome, setOutcome] = useState<{ formKey: string; answer: string | null; problem: string | null } | null>(null);
  useEffect(
    () =>
      connection.onMessage((message) => {
        if (message.type !== "plugin.profile-checked" || message.requestId !== asking?.requestId) return;
        setOutcome({ formKey: asking.formKey, answer: message.answer, problem: message.problem });
        setAsking(null);
      }),
    [asking],
  );
  useEffect(
    () =>
      connection.onStatus((status) => {
        if (status !== "open") setAsking(null);
      }),
    [],
  );
  const check = (profile: ProfileDraft, formKey: string) => {
    const requestId = randomId();
    setOutcome(null);
    if (connection.send({ type: "plugin.check-profile", requestId, plugin, profile })) setAsking({ requestId, formKey });
  };
  return { check, checking: asking !== null, outcome };
}

function PluginProfileCheck({ plugin, missing, draft }: { plugin: string; missing: PluginTextProfileSetting[]; draft: () => ProfileDraft }) {
  const { check, checking, outcome } = usePluginProfileCheck(plugin);
  const reasonId = useId();
  const formKeyOf = (profile: ProfileDraft) => JSON.stringify([profile.environment, profile.pluginSettings?.[plugin] ?? {}]);
  const shownOutcome = outcome?.formKey === formKeyOf(draft()) ? outcome : null;
  const waitsForSettings = missing.length > 0;
  return (
    <div className="plugin-profile-check">
      <div className="plugin-check-row">
        <button type="button" disabled={checking || waitsForSettings} aria-describedby={waitsForSettings ? reasonId : undefined} onClick={() => check(draft(), formKeyOf(draft()))}>
          {checking ? words.checkingProfile : words.checkProfile}
        </button>
        {waitsForSettings && (
          <span className="plugin-hint" id={reasonId}>
            {tabWords.fillInFirst(formatList(missing.map(({ label }) => label)))}
          </span>
        )}
      </div>
      {shownOutcome && (
        <div className={`plugin-check-result${shownOutcome.problem === null ? "" : " problem"}`} role={shownOutcome.problem === null ? "status" : "alert"}>
          {shownOutcome.problem ?? shownOutcome.answer}
        </div>
      )}
    </div>
  );
}

interface PluginProfileFieldProps {
  setting: PluginProfileSetting;
  settingsOfPlugin: PluginProfileSetting[];
  groups: PluginProfileSettingGroup[];
  profileId: string | undefined;
  profiles: Profile[];
  environment: string;
  valueOf: (setting: PluginProfileSetting) => string;
  onChoose: (value: string) => void;
}

function PluginProfileField(props: PluginProfileFieldProps) {
  const { setting, groups, valueOf, onChoose, environment } = props;
  const fullLabel = settingLabelWithGroup(setting, groups);
  if (isTextSetting(setting)) return <PluginTextField setting={setting} fullLabel={fullLabel} value={valueOf(setting)} environment={environment} onChoose={onChoose} />;
  if (setting.kind === "toggle") {
    return (
      <label className="plugin-toggle">
        <input type="checkbox" aria-label={words.pluginSetting(fullLabel)} checked={valueOf(setting) === "on"} onChange={(event) => onChoose(event.target.checked ? "on" : "off")} />
        <span>
          <span className="plugin-field-label">{setting.label}</span>
          {setting.hint && <span className="plugin-hint">{setting.hint}</span>}
        </span>
      </label>
    );
  }
  return <PluginChoiceField {...props} setting={setting} fullLabel={fullLabel} />;
}

function launchVariableHint(variable: LaunchVariable, empty: boolean) {
  if (variable.state === "unset") return tabWords.launchUnsets(variable.name);
  if (variable.state === "missing") return tabWords.launchLacks(variable.name);
  return empty ? tabWords.emptyUsesLaunch(variable.name) : tabWords.readsLaunch(variable.name);
}

function PluginTextField({ setting, fullLabel, value, environment, onChoose }: { setting: PluginTextProfileSetting; fullLabel: string; value: string; environment: string; onChoose: (value: string) => void }) {
  const [revealed, setRevealed] = useState(false);
  const inputId = useId();
  const secret = setting.kind === "secret";
  const empty = value.trim() === "";
  const variable = launchVariableOf(setting, value, environment);
  const inherited = empty && variable?.state === "set";
  const placeholder = inherited ? (secret ? "••••••••" : variable.value) : setting.placeholder;
  const required = setting.required === true;
  return (
    <div className="plugin-field">
      <label className="plugin-field-label" htmlFor={inputId}>
        {setting.label}
        {required && <span className="plugin-required">{tabWords.required}</span>}
      </label>
      <div className="plugin-text-input">
        <input
          id={inputId}
          type={secret && !revealed ? "password" : "text"}
          aria-label={words.pluginSetting(fullLabel)}
          aria-required={required}
          data-missing={(required && readsEmpty(setting, value, environment)) || undefined}
          value={value}
          placeholder={placeholder}
          autoComplete="off"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          onChange={(event) => onChoose(event.target.value)}
        />
        {variable && <span className={`plugin-pill${variable.state === "set" ? "" : " missing"}`}>{variable.state === "set" ? tabWords.fromLaunch : tabWords.notInLaunch}</span>}
        {setting.fallsBackTo && !empty && (
          <button type="button" className="link" aria-label={tabWords.useLaunchValueOf(setting.label)} onClick={() => onChoose("")}>
            {tabWords.useLaunchValue}
          </button>
        )}
        {secret && !empty && (
          <button type="button" className="link" aria-pressed={revealed} aria-label={revealed ? words.hideSecretOf(setting.label) : words.showSecretOf(setting.label)} onClick={() => setRevealed(!revealed)}>
            {revealed ? words.hideSecret : words.showSecret}
          </button>
        )}
      </div>
      {setting.hint && <p className="plugin-hint">{setting.hint}</p>}
      <p className="plugin-hint">{variable ? launchVariableHint(variable, empty) : hints.pluginTextSetting}</p>
      {secret && <p className="plugin-hint">{tabWords.secretKept}</p>}
    </div>
  );
}

function PluginChoiceField({ setting, fullLabel, settingsOfPlugin, profileId, profiles, valueOf, onChoose }: PluginProfileFieldProps & { setting: PluginChoiceProfileSetting; fullLabel: string }) {
  const value = valueOf(setting);
  const choices = useChoicesOf(setting, settingsOfPlugin, profiles, profileId, valueOf, value);
  const selectId = useId();
  const segmented = segmentedOptionsOf(setting);
  if (profileSettingWhoseEffortsItLists(setting) !== null && choices.length <= 1) return null;
  if (segmented) {
    return (
      <div className="plugin-field">
        <span className="plugin-field-label" aria-hidden="true">
          {setting.label}
        </span>
        <SegmentedChoice label={words.pluginSetting(fullLabel)} options={segmented} value={value} onChoose={onChoose} />
        {setting.hint && <p className="plugin-hint">{setting.hint}</p>}
      </div>
    );
  }
  return (
    <div className="plugin-field">
      <label className="plugin-field-label" htmlFor={selectId}>
        {setting.label}
      </label>
      <select id={selectId} aria-label={words.pluginSetting(fullLabel)} value={value} onChange={(event) => onChoose(event.target.value)}>
        {choices.map((choice) => (
          <option key={choice.value} value={choice.value}>
            {choice.label}
          </option>
        ))}
      </select>
      {setting.hint && <p className="plugin-hint">{setting.hint}</p>}
    </div>
  );
}

function ToolList({ heading, tools }: { heading: string; tools: string[] }) {
  return (
    <div className="plugin-tools">
      <div className="plugin-subhead">{heading}</div>
      <ul>
        {tools.map((tool) => (
          <li key={tool}>
            <code>{tool}</code>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Chevron() {
  return (
    <svg className="plugin-chevron" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m9 5 7 7-7 7" />
    </svg>
  );
}

interface PluginRowViewProps {
  row: PluginRow;
  open: boolean;
  onToggleOpen: () => void;
  form: ProfileForm;
  saved: ProfilePlugins;
  profileId: string | undefined;
  profiles: Profile[];
  onChooseSetting: (plugin: string, settingId: string, value: string, legacyId?: string) => void;
  onTurn: (on: boolean) => void;
  draft: () => ProfileDraft;
}

function PluginRowView({ row, open, onToggleOpen, form, saved, profileId, profiles, onChooseSetting, onTurn, draft }: PluginRowViewProps) {
  const titleId = useId();
  const summaryId = useId();
  const unsavedId = useId();
  const bodyId = useId();
  const on = isOn(row, form);
  const unsaved = rowDiffers(row, form, saved);
  const missing = missingSettings(row, form);
  const opensInPlace = opens(row);
  const describedBy = unsaved ? `${summaryId} ${unsavedId}` : summaryId;
  const valueOf = (setting: PluginProfileSetting) => profileSettingValue(form.pluginSettings, row.plugin, setting);
  const shown = shownSettings(row.settings, valueOf);
  const blocks = settingBlocks(shown, row.groups);
  const description = useSettingsDescription(row.plugin, row.describesSettings === true && on && open, JSON.stringify([form.environment, form.pluginSettings[row.plugin] ?? {}, profiles.map(({ id, name }) => [id, name])]), () => ({ profile: draft() }));
  const chooseSetting = (setting: PluginProfileSetting) => (value: string) => {
    onChooseSetting(row.plugin, setting.id, value, setting.legacyId);
    dependentSettingsOf(row.settings, setting.id).forEach((dependent) => onChooseSetting(row.plugin, dependent.id, dependent.default, dependent.legacyId));
  };
  const label = (
    <>
      <PluginIcon name={row.plugin} title={row.title} icon={row.icon} />
      <span className="plugin-text">
        <span className="plugin-row-name">
          <span className="plugin-row-title" id={titleId}>
            {row.title}
          </span>
          {missing.length > 0 && <span className="plugin-pill missing">{tabWords.needsSetup}</span>}
          {unsaved && <UnsavedMark id={unsavedId} />}
        </span>
        <span className="plugin-summary" id={summaryId}>
          {summaryOf(row, form, profiles)}
        </span>
      </span>
    </>
  );
  return (
    <section className={`plugin-row${on ? " on" : ""}`} role="group" aria-labelledby={titleId} data-plugin={row.plugin}>
      <div className="plugin-row-head">
        {opensInPlace ? (
          <button type="button" className="plugin-disclose" aria-labelledby={titleId} aria-describedby={describedBy} aria-expanded={open} aria-controls={bodyId} onClick={onToggleOpen}>
            {label}
            <Chevron />
          </button>
        ) : (
          <div className="plugin-row-label">{label}</div>
        )}
        {row.switchable && (
          <label className="plugin-switch">
            <input
              type="checkbox"
              role="switch"
              aria-label={tabWords.use(row.title)}
              aria-describedby={opensInPlace ? undefined : describedBy}
              checked={on}
              onChange={(event) => onTurn(event.target.checked)}
            />
            <span className="plugin-switch-track" aria-hidden="true" />
          </label>
        )}
      </div>
      {opensInPlace && (
        <div className="plugin-body" id={bodyId} hidden={!open}>
          {on ? (
            <>
              {shown.length === 0 && row.tools.length === 0 && <p className="plugin-hint">{tabWords.nothingToSet}</p>}
              {withWhatHappens(
                blocks,
                description,
                blocks.map((block) => {
                  const fieldOf = (setting: PluginProfileSetting) => (
                    <PluginProfileField
                      key={setting.id}
                      setting={setting}
                      settingsOfPlugin={row.settings}
                      groups={row.groups}
                      profileId={profileId}
                      profiles={profiles}
                      environment={form.environment}
                      valueOf={valueOf}
                      onChoose={chooseSetting(setting)}
                    />
                  );
                  if (block.kind === "group") {
                    const visible = visibleGroupSettings(block.settings, row.settings, valueOf);
                    return (
                      <ProfileSettingGroup key={block.group.id} group={block.group} folded={foldedGroupLead(block.settings, valueOf) !== null}>
                        {visible.map(fieldOf)}
                      </ProfileSettingGroup>
                    );
                  }
                  if (block.kind === "toggles") {
                    return block.settings.length > 1 ? (
                      <div key={block.settings[0]!.id} className="plugin-toggles">
                        {block.settings.map(fieldOf)}
                      </div>
                    ) : (
                      block.settings.map(fieldOf)
                    );
                  }
                  return fieldOf(block.setting);
                }),
              )}
              {row.checksProfile && showsEverySetting(row.settings, valueOf) && <PluginProfileCheck plugin={row.plugin} missing={missing} draft={draft} />}
              {row.tools.length > 0 && <ToolList heading={tabWords.toolsItGives} tools={row.tools} />}
            </>
          ) : (
            <>
              <p className="plugin-hint">{tabWords.turnOnToUse(row.title)}</p>
              {row.tools.length > 0 && <ToolList heading={tabWords.toolsItWouldGive} tools={row.tools} />}
            </>
          )}
        </div>
      )}
    </section>
  );
}

/** The rendered blocks with the plugin's What happens box after those before its first group, as a conversation's settings place it. */
function withWhatHappens(blocks: SettingBlock[], description: string | null, rendered: ReactNode[]) {
  if (description === null) return rendered;
  const firstGroup = blocks.findIndex((block) => block.kind === "group");
  const at = firstGroup === -1 ? blocks.length : firstGroup;
  return [...rendered.slice(0, at), <WhatHappens key="what-happens" text={description} />, ...rendered.slice(at)];
}

function ProfileSettingGroup({ group, folded, children }: { group: PluginProfileSettingGroup; folded: boolean; children: ReactNode }) {
  const headId = useId();
  return (
    <section className={`plugin-setting-group${group.layout === "inline" ? " inline" : ""}${folded ? " folded" : ""}`} role="group" aria-labelledby={headId} data-group={group.id}>
      <div className="plugin-setting-group-head" id={headId}>
        {group.label}
      </div>
      {group.hint && !folded && <p className="plugin-hint">{group.hint}</p>}
      <div className="plugin-setting-group-fields">{children}</div>
    </section>
  );
}

function PluginGroup({ heading, children }: { heading: string; children: ReactNode }) {
  const headingId = useId();
  return (
    <div className="plugin-group" role="group" aria-labelledby={headingId}>
      <h4 className="plugin-group-head" id={headingId}>
        {heading}
      </h4>
      {children}
    </div>
  );
}

export const usePluginRows = () => pluginRows(conversationPlugins(), usePluginSettings(), titlesOfPlugins(), looksOfPlugins());

/** Whether the profile has anything to set on the Plugins tab: a plugin to turn off, or a plugin's setting. */
export const usePluginsTabHasRows = () => usePluginRows().length > 0;

/**
 * Every plugin a profile can turn off or set something for, those with settings of their own first: each a row with its
 * icon, its switch and a line of what it holds or lacks, which opens in place to its settings, built from its plugin.json
 * alone, and the tools it gives the agent.
 */
export function ProfilePluginsTab({
  profileId,
  profiles,
  form,
  saved,
  onChooseSetting,
  onPluginsTurned,
  initiallyOpen,
  draft,
}: {
  profileId: string | undefined;
  profiles: Profile[];
  form: ProfileForm;
  saved: ProfilePlugins;
  onChooseSetting: (plugin: string, settingId: string, value: string, legacyId?: string) => void;
  onPluginsTurned: (plugins: ProfilePlugins) => void;
  initiallyOpen?: string;
  draft: () => ProfileDraft;
}) {
  const rows = usePluginRows();
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<string[]>(initiallyOpen ? [initiallyOpen] : []);
  const [focusingMissing, setFocusingMissing] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const rowsRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!focusingMissing) return;
    rowsRef.current?.querySelector<HTMLElement>("[data-missing]")?.focus();
    setFocusingMissing(false);
  }, [focusingMissing]);
  useEffect(() => {
    if (initiallyOpen) rowsRef.current?.querySelector(`[data-plugin="${CSS.escape(initiallyOpen)}"]`)?.scrollIntoView({ block: "start" });
  }, [initiallyOpen]);
  const shownRows = rows.filter((row) => matchesSearch(row, query));
  const groups = [
    { heading: tabWords.withSettings, rows: shownRows.filter(hasOwnSettings) },
    { heading: tabWords.onOrOffOnly, rows: shownRows.filter((row) => !hasOwnSettings(row)) },
  ].filter((group) => group.rows.length > 0);
  const switchable = rows.filter(({ switchable }) => switchable);
  const onCount = switchable.filter((row) => isOn(row, form)).length;
  const needingSetup = rows.filter((row) => needsSetup(row, form)).map(({ plugin }) => plugin);
  const openRows = (plugins: string[]) => setOpen((current) => [...new Set([...current, ...plugins])]);
  const toggleOpen = (plugin: string) => setOpen((current) => (current.includes(plugin) ? current.filter((name) => name !== plugin) : [...current, plugin]));
  const turn = (row: PluginRow, on: boolean) => {
    const { pluginsOff, pluginSettings } = withPluginTurned(form, row.plugin, row.pluginSwitch ?? undefined, on);
    onPluginsTurned({ pluginsOff, pluginSettings });
    if (on && opens(row)) openRows([row.plugin]);
  };
  const showNeedingSetup = () => {
    setQuery("");
    openRows(needingSetup);
    setFocusingMissing(true);
  };
  const clearSearch = () => {
    setQuery("");
    searchRef.current?.focus();
  };
  const clearOnEscape = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== "Escape" || query === "") return;
    event.stopPropagation();
    setQuery("");
  };
  return (
    <>
      <p className="hint">{tabWords.intro}</p>
      <div className="plugins-toolbar">
        <input
          ref={searchRef}
          type="search"
          className="plugins-search"
          aria-label={tabWords.search}
          placeholder={tabWords.search}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={clearOnEscape}
        />
        {switchable.length > 0 && <span className="plugins-tally">{tabWords.onOfAll(onCount, switchable.length)}</span>}
        {needingSetup.length > 0 && (
          <button type="button" className="link plugins-needing-setup" onClick={showNeedingSetup}>
            {tabWords.needSetupCount(needingSetup.length)}
          </button>
        )}
      </div>
      <div className="plugin-rows" ref={rowsRef}>
        {shownRows.length === 0 && (
          <p className="plugin-hint">
            {tabWords.noMatch(query.trim())}{" "}
            <button type="button" className="link" onClick={clearSearch}>
              {tabWords.clearSearch}
            </button>
          </p>
        )}
        {groups.map((group) => (
          <PluginGroup key={group.heading} heading={group.heading}>
            {group.rows.map((row) => (
              <PluginRowView
                key={row.plugin}
                row={row}
                open={open.includes(row.plugin)}
                onToggleOpen={() => toggleOpen(row.plugin)}
                form={form}
                saved={saved}
                profileId={profileId}
                profiles={profiles}
                onChooseSetting={onChooseSetting}
                onTurn={(on) => turn(row, on)}
                draft={draft}
              />
            ))}
          </PluginGroup>
        ))}
      </div>
    </>
  );
}
