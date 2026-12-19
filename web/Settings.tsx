import { knownEditorIds, knownEditorNames, type EditorSetting, type EditorState } from "../shared/editors.ts";
import { knownTerminalShellNames, type KnownTerminalShellId, type TerminalShellState } from "../shared/terminal-shells.ts";
import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { PUSH_RELAY_CHOICES, pushRelayChoiceOf, pushRelayHost, type PushRelayChoice, type PushRelayRequest, type PushRelaySetting } from "../shared/push.ts";
import { SHARE_LASTINGS, type ShareLasting } from "../shared/shares.ts";
import { GIF_CONTENT_FILTERS, GIF_PROVIDER_KEY_URLS, GIF_PROVIDERS, type GifContentFilter, type GifProvider, type GifSearchSetting, type GifSearchSettingsRequest } from "../shared/room-gifs.ts";
import { saveSetting } from "./saved-setting.ts";
import { CONVERSATIONS_SHOWN_CHOICES, OLDER_AFTER_CHOICES, OLDEST_CLAUDE_CODE, SIDE_CHAT_ACCESS_CHOICES, type CanvasUse, type KeepAwake, type KeepDeletedCanvas, type OlderAfter, type ConversationsShown, type ClaudeProgram, type Person, type Profile, type PromptTemplate, type SideChatAccess, type Workspace } from "../shared/model.ts";
import type { Room } from "../shared/rooms.ts";
import { LONGEST_PERSON_NAME, personName } from "../shared/person-names.ts";
import type { VoiceSettings as VoiceSettingsValue } from "../shared/voice.ts";
import type { VoiceEngineStatus } from "../shared/voice-engine.ts";
import type { NewerVersion } from "../shared/newer-version.ts";
import type { ConfigFileStatus } from "../shared/settings-file.ts";
import { engineFromNextStart, type SandboxEngines, type SandboxKind } from "../shared/sandbox.ts";
import { FontSizePreview, MachineColorPreview, ShellLookPreview, ShellOutputPreview, ThemePreview, WaitingPreview, WorkspaceColorPreview } from "./appearance-previews.tsx";
import { escStopsLabels, setEscStops, useEscStops, type EscStops } from "./esc-stop.ts";
import { enterWhileBusyLabels, setEnterWhileBusy, useEnterWhileBusy, type EnterWhileBusy } from "./busy-sending.ts";
import { formatBarLabels, messageBoxLabels, setFormatBar, setMessageBox, useFormatBar, useMessageBox, type FormatBarChoice, type MessageBox } from "./message-box.ts";
import { AgentUpdateSettings } from "./AgentUpdateSettings.tsx";
import { ColorSwatches } from "./ColorSwatches.tsx";
import { connection } from "./connection.ts";
import { useInDesktopApp } from "./desktop-bridge.ts";
import { DeviceSettings } from "./Devices.tsx";
import { externalImages, setExternalImages, useExternalImagesBlocked } from "./external-images.ts";
import { setEditsInCanvas, useEditsInCanvas } from "./edits-in-canvas.ts";
import { canvasScales, fontScaleLabels, useCanvasScale, useFontScale } from "./font-scale.ts";
import type { PageLibraries } from "../shared/canvas-export.ts";
import { setPageLibraries, usePageLibraries } from "./page-libraries.ts";
import { rememberSettingsSize } from "./paneLayouts.ts";
import { hints } from "./hints.ts";
import { formatNumber, locale, t } from "./i18n/index.ts";
import { chooseLanguage, language } from "./language.ts";
import { languageNames, type Language } from "../shared/i18n/languages.ts";
import { LONGEST_MACHINE_NAME } from "../shared/machines.ts";
import { NewerVersionNote, UpdateCheckButton } from "./NewerVersion.tsx";
import { machineColorStyleLabels, setMachineColorStyle, useMachineColorStyle } from "./machine-colors.ts";
import { profilePictureDataUrl } from "./profile-picture.ts";
import { PromptTemplateSettings } from "./PromptTemplates.tsx";
import { SandboxDiskSettings } from "./SandboxDiskSettings.tsx";
import { arrangements, paneLabels, sameSlots, type HideablePane, type LayoutDefault, type PaneId, type Slots } from "./layout.ts";
import {
  changeShellAppearance,
  DEFAULT_CUSTOM_SHELL_COLOURS,
  DEFAULT_SHELL_APPEARANCE,
  isFontFamily,
  shellColourLabels,
  shellFontSizeLabels,
  shellLookLabels,
  useShellAppearance,
  type ShellColours,
  type ShellFontSize,
} from "./shell-look.ts";
import { SettingsTransfer } from "./SettingsTransfer.tsx";
import { setShellOutputStyle, useShellOutputStyle } from "./shell-output.ts";
import { sideChatAccessLabels } from "./SideChat.tsx";
import { isMac } from "./shortcuts.ts";
import type { DevicesListed, SettingsPage } from "./state.ts";
import { notifies, setNotificationsWanted, useNotificationSetting, type NotificationSetting } from "./system-notifications.ts";
import {
  cursorStyleLabels,
  resetTerminalSettings,
  setCopyOnSelect,
  setTerminalSettings,
  TERMINAL_FONT_SIZES,
  TERMINAL_FONT_WEIGHTS_BOLD,
  TERMINAL_LETTER_SPACINGS,
  TERMINAL_LINE_HEIGHTS,
  TERMINAL_SCROLLBACKS,
  terminalFontList,
  terminalPresetLabels,
  useTerminalSettings,
  type TerminalCursorStyle,
  type TerminalPreset,
} from "./terminal-settings.ts";
import { themeLabels, useTheme } from "./theme.ts";
import { usePulsesOn } from "./pulses.ts";
import { VoiceSettings } from "./VoiceSettings.tsx";
import { useTimestampsShown } from "./timestamps.ts";
import { setCodeWrap, useCodeWrap } from "./code-wrap.ts";
import { NAME_FIELD_ATTRIBUTES, setTypingAids, useTypingAids, type TypingAids } from "./typing-aids.ts";
import { SettingsPageList, settingsPanel } from "./SettingsPages.tsx";
import { sandboxUnavailableText } from "./problem-text.ts";
import { BaseImageField } from "./Sandbox.tsx";
import { StartsAfreshWarning } from "./RoomAgentSetup.tsx";
import { useSentChoice } from "./sent-choice.ts";
import { SettingsSearchScope, SettingsSection, useSearchingSettings, useSettingRow } from "./SettingsSection.tsx";
import { setSpellCheck, useDesktopSpellCheckLanguages, useSpellCheck } from "./spell-check.ts";
import { spellingLanguageChoices, spellingLanguageName } from "./spelling-languages.ts";
import { useWaitingStyle, waitingStyleLabels } from "./waiting.ts";
import { setWorkspaceColorStyle, useWorkspaceColorStyle, workspaceColorStyleLabels } from "./workspace-colors.ts";

const text = t.settings;
const thumbnailLabels: Record<PaneId, string> = t.labels.thumbnail;
const startHiddenLabels: Record<HideablePane, string> = t.labels.startHidden;

const typingAidLabels: Record<keyof TypingAids, string> = {
  autocorrect: text.typing.autocorrect,
  predictions: text.typing.predictions,
};

const describe = ([left, top, bottom]: Slots) => text.layout.describe(paneLabels[left], paneLabels[top], paneLabels[bottom]);

function Thumbnail({ slots, hidden }: { slots: Slots; hidden: LayoutDefault["hidden"] }) {
  const isHidden = (pane: PaneId) => pane !== "conversation" && hidden[pane];
  return (
    <span className="layout-thumbnail" aria-hidden="true">
      {slots.map((pane, index) => (
        <span key={pane} className={`layout-thumbnail-pane slot-${index} pane-${pane} ${isHidden(pane) ? "starts-hidden" : ""}`}>
          {thumbnailLabels[pane]}
        </span>
      ))}
    </span>
  );
}

const pageLabels: Record<SettingsPage, string> = t.labels.settingsPage;
const settingsPages = Object.keys(pageLabels) as SettingsPage[];

export function SettingsDialog({
  page: openedAt,
  devices,
  promptTemplates,
  canvasUse,
  keepAwake,
  reminderMorning,
  keepDeletedCanvas,
  olderAfter,
  shareLasting,
  conversationsShown,
  sideChatAccess,
  claudeProgram,
  scriptProgram,
  sandboxEngines,
  sandboxBaseImage,
  sandboxStartsAfresh,
  editor,
  terminalShells,
  machineName,
  computerName,
  pushRelay,
  gifSearch,
  avatar,
  you,
  people,
  ownerId,
  voiceSettings,
  voiceEngine,
  profiles,
  workspaces,
  rooms,
  version,
  newerVersion,
  configFile,
  layoutDefault,
  onChange,
  onClose,
}: {
  page: SettingsPage | undefined;
  devices: DevicesListed | null;
  promptTemplates: PromptTemplate[];
  canvasUse: CanvasUse;
  keepAwake: KeepAwake;
  reminderMorning: number;
  keepDeletedCanvas: KeepDeletedCanvas;
  olderAfter: OlderAfter;
  shareLasting: ShareLasting;
  conversationsShown: ConversationsShown;
  sideChatAccess: SideChatAccess;
  claudeProgram: ClaudeProgram;
  scriptProgram: string;
  sandboxEngines: SandboxEngines;
  sandboxBaseImage: string | null;
  sandboxStartsAfresh: number;
  editor: EditorState;
  terminalShells: TerminalShellState;
  machineName: string | null;
  computerName: string;
  pushRelay: PushRelaySetting;
  gifSearch: GifSearchSetting;
  avatar: string | null;
  /** The person this page signed in as; undefined until the host said who. */
  you: Person | undefined;
  /** Whose each device is. */
  people: Person[];
  ownerId: string | null;
  voiceSettings: VoiceSettingsValue;
  voiceEngine: VoiceEngineStatus;
  profiles: Profile[];
  workspaces: Workspace[];
  rooms: Room[];
  version: string;
  newerVersion: NewerVersion | null;
  configFile: ConfigFileStatus | null | undefined;
  layoutDefault: LayoutDefault;
  onChange: (layoutDefault: LayoutDefault) => void;
  onClose: () => void;
}) {
  const [page, setPage] = useState<SettingsPage>(openedAt ?? "appearance");
  const [query, setQuery] = useState("");
  const searching = query.trim() !== "";
  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => event.key === "Escape" && !event.defaultPrevented && onClose();
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [onClose]);
  const choosePage = (chosen: SettingsPage) => {
    setQuery("");
    setPage(chosen);
  };

  const pages: Record<SettingsPage, () => ReactNode> = {
    appearance: () => (
      <>
        {you && <OwnProfileSettings person={you} nameless={t.chat.author.owner} />}
        <ProfilePictureSettings picture={avatar} />
        <AppearanceSettings />
      </>
    ),
    conversations: () => (
      <>
        <SendingSettings />
        <GifSearchSettings gifSearch={gifSearch} />
        {isMac && <TypingSettings />}
        <ReminderSettings morning={reminderMorning} />
        <ConversationsShownSettings shown={conversationsShown} />
        <OlderConversationSettings olderAfter={olderAfter} />
        <ShareSettings lasting={shareLasting} />
        <SideChatSettings access={sideChatAccess} />
      </>
    ),
    transcript: () => <TranscriptSettings />,
    templates: () => <PromptTemplateSettings templates={promptTemplates} configFileTemplateIds={configFile?.promptTemplateIds ?? []} />,
    files: () => (
      <>
        <FileLinkSettings scriptProgram={scriptProgram} />
        <EditorSettings editor={editor} />
        <ExternalImageSettings />
      </>
    ),
    host: () => (
      <>
        <AgentSettings claudeProgram={claudeProgram} />
        <AgentUpdateSettings />
        <KeepAwakeSettings keepAwake={keepAwake} />
        <SandboxEngineSettings engines={sandboxEngines} baseImage={sandboxBaseImage} startsAfresh={sandboxStartsAfresh} />
        <SandboxDiskSettings workspaces={workspaces} rooms={rooms} profiles={profiles} />
      </>
    ),
    voice: () => <VoiceSettings settings={voiceSettings} engine={voiceEngine} profiles={profiles} />,
    terminal: () => (
      <>
        <TerminalShellSettings shells={terminalShells} />
        <TerminalSettings />
      </>
    ),
    canvas: () => (
      <>
        <CanvasSettings canvasUse={canvasUse} keepDeletedCanvas={keepDeletedCanvas} />
        <EditApprovalSettings />
        <SavedPageSettings />
      </>
    ),
    layout: () => <LayoutSettings layoutDefault={layoutDefault} onChange={onChange} />,
    devices: () => (
      <>
        <MachineNameSettings machineName={machineName} computerName={computerName} />
        <DeviceSettings listed={devices} people={people} ownerId={ownerId} />
      </>
    ),
    notifications: () => (
      <>
        <NotificationSettings />
        <PushRelaySettings pushRelay={pushRelay} />
      </>
    ),
    transfer: () => <SettingsTransfer configFile={configFile} defaultBaseImageStartsAfresh={sandboxStartsAfresh} />,
    about: () => <AboutSettings version={version} newerVersion={newerVersion} claudeProgram={claudeProgram} />,
  };

  return (
    <div className="modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div className="modal settings" role="dialog" aria-label={text.title} ref={rememberSettingsSize}>
        <header>
          <h2>{text.title}</h2>
          <SearchField query={query} onSearch={setQuery} />
          <button className="icon" title={text.close} aria-label={text.close} onClick={onClose}>
            ×
          </button>
        </header>
        <div className="settings-body">
          <SettingsPageList pages={settingsPages} labels={pageLabels} label={text.pagesLabel} page={searching ? null : page} onChoose={choosePage} />
          {searching ? (
            <div className="settings-page settings-search-results" role="region" aria-label={text.search.results}>
              {settingsPages.map((id) => (
                <SettingsSearchScope key={id} query={query} page={pageLabels[id]}>
                  <div className="settings-search-page">
                    <h3 className="settings-search-page-name">{pageLabels[id]}</h3>
                    {pages[id]()}
                  </div>
                </SettingsSearchScope>
              ))}
              <p className="hint settings-nothing-found">{text.search.nothingFound}</p>
            </div>
          ) : (
            <div className="settings-page" {...settingsPanel(page)}>
              {pages[page]()}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/** Finds settings on every page by their words; Esc empties it, and only then closes Settings. */
function SearchField({ query, onSearch }: { query: string; onSearch: (query: string) => void }) {
  const emptyOnEscape = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key !== "Escape" || query === "") return;
    event.preventDefault();
    onSearch("");
  };
  return (
    <input
      type="search"
      className="settings-search"
      value={query}
      placeholder={text.search.placeholder}
      aria-label={text.search.label}
      onChange={(event) => onSearch(event.target.value)}
      onKeyDown={emptyOnEscape}
      {...NAME_FIELD_ATTRIBUTES}
    />
  );
}

function LayoutSettings({ layoutDefault, onChange }: { layoutDefault: LayoutDefault; onChange: (layoutDefault: LayoutDefault) => void }) {
  const startHidden = (pane: HideablePane, hidden: boolean) => onChange({ ...layoutDefault, hidden: { ...layoutDefault.hidden, [pane]: hidden } });
  const row = useSettingRow();
  return (
    <SettingsSection
      title={text.layout.title}
      scope="browser"
      hint={
        <>
          {text.layout.hintStart} <em>{text.layout.resetCommand}</em> {text.layout.hintEnd}
        </>
      }
      foundAlsoBy={[text.layout.hintStart, text.layout.resetCommand, text.layout.hintEnd, text.layout.arrangement]}
    >
      <div className="arrangements" role="radiogroup" aria-label={text.layout.arrangement}>
        {arrangements.map((slots) => {
          const chosen = sameSlots(slots, layoutDefault.slots);
          return (
            <button
              key={slots.join()}
              type="button"
              role="radio"
              aria-checked={chosen}
              aria-label={describe(slots)}
              className={`arrangement ${chosen ? "chosen" : ""}`}
              onClick={() => onChange({ ...layoutDefault, slots })}
            >
              <Thumbnail slots={slots} hidden={layoutDefault.hidden} />
            </button>
          );
        })}
      </div>
      <div className="start-hidden">
        {(["canvas", "terminals"] as const).map((pane) => (
          <label key={pane} {...row(startHiddenLabels[pane])}>
            <input type="checkbox" checked={layoutDefault.hidden[pane]} onChange={(event) => startHidden(pane, event.target.checked)} />
            {startHiddenLabels[pane]}
          </label>
        ))}
      </div>
    </SettingsSection>
  );
}

/** A choice between looks, each option a small picture of how the app looks with it. */
function PictureChoice<Option extends string>({
  name,
  hint,
  labels,
  options = Object.keys(labels) as Option[],
  chosen,
  columns,
  onChoose,
  preview,
}: {
  name: string;
  hint: string;
  labels: Record<Option, string>;
  /** In order: Object.keys puts number-like keys first, whatever order the labels were written in. */
  options?: Option[];
  chosen: Option;
  columns?: number;
  onChoose: (option: Option) => void;
  preview: (option: Option) => ReactNode;
}) {
  const row = useSettingRow();
  return (
    <div className="picture-choice" {...row(name, hint, ...Object.values<string>(labels))}>
      <div className="picture-choice-name">{name}</div>
      <div
        className="picture-options"
        role="radiogroup"
        aria-label={name}
        style={columns ? { gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` } : undefined}
      >
        {options.map((option) => (
          <button
            key={option}
            type="button"
            role="radio"
            aria-checked={option === chosen}
            className={`picture-option ${option === chosen ? "chosen" : ""}`}
            onClick={() => onChoose(option)}
          >
            <span className="picture-preview" aria-hidden="true">
              {preview(option)}
            </span>
            {labels[option]}
          </button>
        ))}
      </div>
    </div>
  );
}

/** `nameless` is what everyone else reads in place of the person's name while they have none. */
export function OwnProfileSettings({ person, nameless }: { person: Person; nameless: string }) {
  const [name, setName] = useState(person.name);
  const [refusal, setRefusal] = useState<string | null>(null);
  useEffect(() => setName(person.name), [person.name]);
  const save = async (profile: Pick<Person, "name" | "color">) => setRefusal(await saveSetting((requestId) => ({ type: "person.set-own-profile", requestId, ...profile })));
  const saveName = () => {
    if (personName(name) !== person.name) void save({ name, color: person.color });
  };
  const row = useSettingRow();
  return (
    <SettingsSection className="own-profile" title={text.ownProfile.title} scope="host" hint={text.ownProfile.hint(nameless)}>
      <div className="sending-settings">
        <label {...row(text.ownProfile.name)}>
          {text.ownProfile.name}
          <input
            type="text"
            value={name}
            maxLength={LONGEST_PERSON_NAME}
            spellCheck={false}
            onChange={(event) => setName(event.target.value)}
            onBlur={saveName}
            onKeyDown={(event) => event.key === "Enter" && saveName()}
          />
        </label>
        <div className="own-profile-colour" {...row(text.ownProfile.colour)}>
          {text.ownProfile.colour}
          <ColorSwatches label={text.ownProfile.colour} chosen={person.color} focusChosen={false} onChoose={(color) => void save({ name, color })} />
        </div>
      </div>
      {refusal && (
        <p className="hint own-profile-refused" role="alert">
          {refusal}
        </p>
      )}
    </SettingsSection>
  );
}

export function ProfilePictureSettings({
  picture,
  onSave = (image) => connection.send({ type: "settings.set-avatar", image }),
}: {
  picture: string | null;
  onSave?: (image: string | null) => void;
}) {
  const [refusal, setRefusal] = useState("");
  const chooseFile = async (file: File | undefined) => {
    if (!file) return;
    try {
      onSave(await profilePictureDataUrl(file));
      setRefusal("");
    } catch (error) {
      setRefusal(error instanceof Error ? error.message : String(error));
    }
  };
  return (
    <SettingsSection data-hint={hints.profilePicture} title={text.profilePicture.title} scope="host" hint={text.profilePicture.hint} foundAlsoBy={[hints.profilePicture]}>
      <div className="profile-picture">
        {picture && <img className="profile-picture-preview" src={picture} alt="" />}
        <input
          type="file"
          accept="image/*"
          aria-label={text.profilePicture.title}
          onChange={(event) => {
            void chooseFile(event.target.files?.[0]);
            event.target.value = "";
          }}
        />
        {picture && <button type="button" onClick={() => onSave(null)}>{text.profilePicture.remove}</button>}
        {refusal && (
          <p className="hint profile-picture-refused" role="alert">
            {refusal}
          </p>
        )}
      </div>
    </SettingsSection>
  );
}

function AppearanceSettings() {
  const [theme, setTheme] = useTheme();
  const [pulsesOn, setPulsesOn] = usePulsesOn();
  const [fontScale, setFontScale] = useFontScale();
  const [canvasScale, setCanvasScale] = useCanvasScale();
  const [waitingStyle, setWaitingStyle] = useWaitingStyle();
  const workspaceColorStyle = useWorkspaceColorStyle();
  const machineColorStyle = useMachineColorStyle();
  const row = useSettingRow();
  return (
    <SettingsSection title={text.appearance.title} scope="browser">
      <LanguageSetting />
      <PictureChoice
        name={text.appearance.textSize}
        hint={hints.textSize}
        labels={fontScaleLabels}
        chosen={fontScale}
        columns={5}
        onChoose={setFontScale}
        preview={(option) => <FontSizePreview scale={option} />}
      />
      <PictureChoice
        name={text.appearance.canvasTextSize}
        hint={hints.canvasTextSize}
        labels={{ app: text.appearance.sameAsAppText, ...fontScaleLabels }}
        options={canvasScales}
        chosen={canvasScale}
        columns={6}
        onChoose={setCanvasScale}
        preview={(option) => <FontSizePreview scale={option === "app" ? fontScale : option} />}
      />
      <PictureChoice name={text.appearance.theme} hint={hints.theme} labels={themeLabels} chosen={theme} onChoose={setTheme} preview={(option) => <ThemePreview theme={option} />} />
      <PictureChoice
        name={text.appearance.waitingForYou}
        hint={hints.waitingStyle}
        labels={waitingStyleLabels}
        chosen={waitingStyle}
        onChoose={setWaitingStyle}
        preview={(option) => <WaitingPreview style={option} />}
      />
      <PictureChoice
        name={text.appearance.workspaceColours}
        hint={hints.workspaceColorStyle}
        labels={workspaceColorStyleLabels}
        chosen={workspaceColorStyle}
        onChoose={setWorkspaceColorStyle}
        preview={(option) => <WorkspaceColorPreview style={option} />}
      />
      <PictureChoice
        name={text.appearance.machineColours}
        hint={hints.machineColorStyle}
        labels={machineColorStyleLabels}
        chosen={machineColorStyle}
        onChoose={setMachineColorStyle}
        preview={(option) => <MachineColorPreview style={option} />}
      />
      <div className="appearance-settings">
        <label {...row(text.appearance.pulseStatusDots, hints.pulses)}>
          <input type="checkbox" checked={pulsesOn} onChange={(event) => setPulsesOn(event.target.checked)} />
          {text.appearance.pulseStatusDots}
        </label>
      </div>
    </SettingsSection>
  );
}

/** How the messages of a conversation look: the shell commands in them, their times, and their code blocks' long lines. */
function TranscriptSettings() {
  const [timestampsShown, setTimestampsShown] = useTimestampsShown();
  const codeWrap = useCodeWrap();
  const shellOutputStyle = useShellOutputStyle();
  const shellAppearance = useShellAppearance();
  const row = useSettingRow();
  return (
    <SettingsSection title={t.labels.settingsPage.transcript} scope="browser">
      <PictureChoice
        name={text.appearance.shellCommands}
        hint={hints.shellOutputStyle}
        labels={t.labels.shellOutputStyle}
        chosen={shellOutputStyle}
        onChoose={setShellOutputStyle}
        preview={(option) => <ShellOutputPreview style={option} />}
      />
      <PictureChoice
        name={text.appearance.shellColours}
        hint={hints.shellLook}
        labels={shellLookLabels}
        chosen={shellAppearance.look}
        columns={5}
        onChoose={(look) => changeShellAppearance({ look })}
        preview={(look) => <ShellLookPreview look={look} />}
      />
      <ShellLookSettings />
      <div className="appearance-settings">
        <label {...row(text.appearance.showTimestamps, hints.timestamps)}>
          <input type="checkbox" checked={timestampsShown} onChange={(event) => setTimestampsShown(event.target.checked)} />
          {text.appearance.showTimestamps}
        </label>
        <label {...row(text.appearance.wrapCodeLines, hints.codeWrap)}>
          <input type="checkbox" checked={codeWrap === "wrap"} onChange={(event) => setCodeWrap(event.target.checked ? "wrap" : "scroll")} />
          {text.appearance.wrapCodeLines}
        </label>
      </div>
    </SettingsSection>
  );
}

function LanguageSetting() {
  const row = useSettingRow();
  return (
    <div className="sending-settings">
      <label {...row(text.appearance.language, text.appearance.languageHint)}>
        {text.appearance.language}
        <select value={language} onChange={(event) => chooseLanguage(event.target.value as Language)}>
          {Object.entries(languageNames).map(([value, name]) => (
            <option key={value} value={value} lang={value}>
              {name}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}

function ShellLookSettings() {
  const { look, custom, font, size } = useShellAppearance();
  const [fontTyped, setFontTyped] = useState(font);
  const fontRefused = fontTyped.trim() !== "" && !isFontFamily(fontTyped);
  const typeFont = (typed: string) => {
    setFontTyped(typed);
    changeShellAppearance({ font: typed });
  };
  const fontAsDefault = font === DEFAULT_SHELL_APPEARANCE.font && size === DEFAULT_SHELL_APPEARANCE.size;
  const row = useSettingRow();
  return (
    <div className="appearance-settings shell-look-settings">
      {look === "custom" && (
        <div className="shell-colours" {...row(text.appearance.shellColours, undefined, ...Object.values(shellColourLabels))}>
          {(Object.keys(shellColourLabels) as (keyof ShellColours)[]).map((part) => (
            <label key={part}>
              <input type="color" value={custom[part]} onChange={(event) => changeShellAppearance({ custom: { ...custom, [part]: event.target.value } })} />
              {shellColourLabels[part]}
            </label>
          ))}
          <button type="button" className="link" onClick={() => changeShellAppearance({ custom: DEFAULT_CUSTOM_SHELL_COLOURS })}>
            {text.appearance.resetColours}
          </button>
        </div>
      )}
      <label {...row(text.appearance.shellFont, hints.shellFont)}>
        {text.appearance.shellFont}
        <input type="text" value={fontTyped} placeholder={text.appearance.shellFontPlaceholder} spellCheck={false} aria-invalid={fontRefused} onChange={(event) => typeFont(event.target.value)} />
      </label>
      <label {...row(text.appearance.shellTextSize, hints.shellFontSize)}>
        {text.appearance.shellTextSize}
        <select value={size} onChange={(event) => changeShellAppearance({ size: event.target.value as ShellFontSize })}>
          {Object.entries(shellFontSizeLabels).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <button
        type="button"
        className="link"
        disabled={fontAsDefault}
        onClick={() => {
          setFontTyped(DEFAULT_SHELL_APPEARANCE.font);
          changeShellAppearance({ font: DEFAULT_SHELL_APPEARANCE.font, size: DEFAULT_SHELL_APPEARANCE.size });
        }}
      >
        {text.resetFont}
      </button>
      {fontRefused && <p className="hint shell-font-refused">{text.fontRefused}</p>}
    </div>
  );
}

function SpellingLanguages() {
  const spellCheck = useSpellCheck();
  const available = useDesktopSpellCheckLanguages();
  const [pending, setPending] = useState("");
  const row = useSettingRow();
  const fieldset = useRef<HTMLFieldSetElement>(null);
  if (!spellCheck.enabled || available.length === 0) return null;
  const choices = spellingLanguageChoices(available, locale);
  const chosen = spellCheck.languages.filter((tag) => available.includes(tag));
  const addable = choices
    .map((choice) => ({ ...choice, grouped: choice.options.length > 1, options: choice.options.filter((option) => !spellCheck.languages.includes(option.tag)) }))
    .filter((choice) => choice.options.length > 0);
  const canAdd = addable.some((choice) => choice.options.some((option) => option.tag === pending));
  const add = () => {
    if (!canAdd) return;
    setPending("");
    setSpellCheck({ ...spellCheck, languages: [...spellCheck.languages, pending] });
    requestAnimationFrame(() => {
      const select = fieldset.current?.querySelector<HTMLElement>("select");
      const lastRemoveButton = [...(fieldset.current?.querySelectorAll<HTMLElement>("button[data-tag]") ?? [])].at(-1);
      (select ?? lastRemoveButton)?.focus();
    });
  };
  const remove = (tag: string) => {
    const index = chosen.indexOf(tag);
    const neighbour = chosen[index + 1] ?? chosen[index - 1];
    setSpellCheck({ ...spellCheck, languages: spellCheck.languages.filter((other) => other !== tag) });
    requestAnimationFrame(() => {
      const buttons = [...(fieldset.current?.querySelectorAll<HTMLElement>("button[data-tag]") ?? [])];
      (buttons.find((button) => button.dataset.tag === neighbour) ?? fieldset.current?.querySelector<HTMLElement>("select"))?.focus();
    });
  };
  return (
    <fieldset className="spell-check-languages" ref={fieldset} {...row(text.sending.spellingLanguages, undefined, text.sending.spellingLanguagesHint, ...choices.flatMap((choice) => [choice.label, ...choice.options.map((option) => option.label)]))}>
      <legend>{text.sending.spellingLanguages}</legend>
      {chosen.map((tag) => {
        const name = spellingLanguageName(tag, choices);
        return (
          <span key={tag} className="spell-check-language">
            {name}
            <button type="button" className="icon" data-tag={tag} aria-label={text.sending.removeSpellingLanguage(name)} onClick={() => remove(tag)}>
              ×
            </button>
          </span>
        );
      })}
      {addable.length > 0 && (
        <select
          aria-label={text.sending.addSpellingLanguage}
          value={canAdd ? pending : ""}
          onChange={(event) => setPending(event.target.value)}
        >
          <option value="" disabled>
            {text.sending.addSpellingLanguage}
          </option>
          {addable.map((choice) =>
            choice.grouped ? (
              <optgroup key={choice.base} label={choice.label}>
                {choice.options.map((option) => (
                  <option key={option.tag} value={option.tag}>
                    {option.label}
                  </option>
                ))}
              </optgroup>
            ) : (
              <option key={choice.base} value={choice.options[0].tag}>
                {choice.label}
              </option>
            ),
          )}
        </select>
      )}
      {addable.length > 0 && (
        <button type="button" disabled={!canAdd} onClick={add}>
          {text.sending.addSpellingLanguageButton}
        </button>
      )}
      <p className="hint">{text.sending.spellingLanguagesHint}</p>
    </fieldset>
  );
}

function SendingSettings() {
  const spellCheck = useSpellCheck();
  const enterWhileBusy = useEnterWhileBusy();
  const escStops = useEscStops();
  const messageBox = useMessageBox();
  const formatBar = useFormatBar();
  const row = useSettingRow();
  return (
    <>
      <SettingsSection title={text.sending.messageBox} scope="browser">
        <div className="sending-settings">
          <label {...row(text.sending.box, hints.messageBox)}>
            {text.sending.box}
            <select value={messageBox} onChange={(event) => setMessageBox(event.target.value as MessageBox)}>
              {Object.entries(messageBoxLabels).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          {messageBox === "formatted" && (
            <label {...row(text.sending.formattingButtons, hints.formatBarSetting)}>
              {text.sending.formattingButtons}
              <select value={formatBar} onChange={(event) => setFormatBar(event.target.value as FormatBarChoice)}>
                {Object.entries(formatBarLabels).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label {...row(text.sending.spellCheck, hints.spellCheck)}>
            <input type="checkbox" checked={spellCheck.enabled} onChange={(event) => setSpellCheck({ ...spellCheck, enabled: event.target.checked })} />
            {text.sending.spellCheck}
          </label>
        </div>
        <SpellingLanguages />
      </SettingsSection>
      <SettingsSection title={text.sending.whileAgentWorks} scope="browser" hint={text.sending.whileAgentWorksHint}>
        <div className="sending-settings">
          <label {...row(text.sending.enter, hints.enterWhileBusy)}>
            {text.sending.enter}
            <select value={enterWhileBusy} onChange={(event) => setEnterWhileBusy(event.target.value as EnterWhileBusy)}>
              {Object.entries(enterWhileBusyLabels).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label {...row(text.sending.escStops, hints.escStops)}>
            {text.sending.escStops}
            <select value={escStops} onChange={(event) => setEscStops(event.target.value as EscStops)}>
              {Object.entries(escStopsLabels).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        </div>
      </SettingsSection>
    </>
  );
}

const trimmed = (value: number) => value.toFixed(2).replace(/0+$/, "").replace(/\.$/, "");

function TerminalShellSettings({ shells }: { shells: TerminalShellState }) {
  const row = useSettingRow();
  const missingChosen = shells.setting !== null && !shells.found.some(({ id }) => id === shells.setting);
  const choose = (value: string) => connection.send({ type: "settings.set-terminal-shell", shell: value === "" ? null : (value as KnownTerminalShellId) });
  return (
    <SettingsSection title={text.terminal.shellSection} scope="host" hint={text.terminal.shellHint}>
      <div className="terminal-settings">
        <label {...row(text.terminal.shell, hints.terminalShell)}>
          {text.terminal.shell}
          <select value={shells.setting ?? ""} onChange={(event) => choose(event.target.value)}>
            <option value="">{text.terminal.shellDefault(shells.defaultLabel)}</option>
            {shells.found.map(({ id, label }) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
            {missingChosen && shells.setting && (
              <option value={shells.setting}>{text.terminal.shellNotFound(knownTerminalShellNames[shells.setting])}</option>
            )}
          </select>
        </label>
      </div>
    </SettingsSection>
  );
}

function TerminalSettings() {
  const row = useSettingRow();
  const settings = useTerminalSettings();
  const [fontTyped, setFontTyped] = useState(settings.fontFamily);
  useEffect(() => setFontTyped(settings.fontFamily), [settings.fontFamily]);
  const fontRefused = fontTyped.trim() !== "" && !isFontFamily(fontTyped);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const searching = useSearchingSettings();
  const typeFont = (typed: string) => {
    setFontTyped(typed);
    if (typed.trim() === "" || isFontFamily(typed)) setTerminalSettings({ fontFamily: typed });
  };
  return (
    <SettingsSection title={text.terminal.title} scope="browser">
      <div className="terminal-settings">
        <label {...row(text.terminal.colourPreset, hints.terminalPreset)}>
          {text.terminal.colourPreset}
          <select value={settings.preset} onChange={(event) => setTerminalSettings({ preset: event.target.value as TerminalPreset })}>
            {Object.entries(terminalPresetLabels).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label {...row(text.terminal.font, hints.terminalFontFamily)}>
          {text.terminal.font}
          <input
            type="text"
            className="terminal-font"
            value={fontTyped}
            placeholder={text.terminal.fontPlaceholder}
            spellCheck={false}
            aria-invalid={fontRefused}
            onChange={(event) => typeFont(event.target.value)}
          />
        </label>
        <button
          type="button"
          className="link"
          disabled={settings.fontFamily === ""}
          onClick={() => {
            setFontTyped("");
            setTerminalSettings({ fontFamily: "" });
          }}
        >
          {text.resetFont}
        </button>
        <div className="terminal-font-preview" aria-hidden="true" style={{ fontFamily: terminalFontList(settings.fontFamily) }}>
          {text.terminal.fontPreview}
        </div>
        {fontRefused && <p className="hint terminal-font-refused">{text.fontRefused}</p>}
        <label {...row(text.terminal.fontSize, hints.terminalFontSize)}>
          {text.terminal.fontSize}
          <select value={settings.fontSize} onChange={(event) => setTerminalSettings({ fontSize: Number(event.target.value) })}>
            {TERMINAL_FONT_SIZES.map((size) => (
              <option key={size} value={size}>
                {size} px
              </option>
            ))}
          </select>
        </label>
        <details className="settings-advanced" open={advancedOpen || searching} onToggle={(event) => setAdvancedOpen(event.currentTarget.open)}>
          <summary>{text.terminal.advanced}</summary>
          <div className="settings-advanced-rows">
            <label {...row(text.terminal.lineHeight, hints.terminalLineHeight)}>
              {text.terminal.lineHeight}
              <input
                type="range"
                min={TERMINAL_LINE_HEIGHTS.min}
                max={TERMINAL_LINE_HEIGHTS.max}
                step={TERMINAL_LINE_HEIGHTS.step}
                value={settings.lineHeight}
                onChange={(event) => setTerminalSettings({ lineHeight: Number(event.target.value) })}
              />
              <span className="terminal-setting-value" aria-hidden="true">{trimmed(settings.lineHeight)}×</span>
            </label>
            <label {...row(text.terminal.letterSpacing, hints.terminalLetterSpacing)}>
              {text.terminal.letterSpacing}
              <input
                type="range"
                min={TERMINAL_LETTER_SPACINGS.min}
                max={TERMINAL_LETTER_SPACINGS.max}
                step={TERMINAL_LETTER_SPACINGS.step}
                value={settings.letterSpacing}
                onChange={(event) => setTerminalSettings({ letterSpacing: Number(event.target.value) })}
              />
              <span className="terminal-setting-value" aria-hidden="true">{trimmed(settings.letterSpacing)} px</span>
            </label>
            <label {...row(text.terminal.cursorStyle, hints.terminalCursorStyle)}>
              {text.terminal.cursorStyle}
              <select value={settings.cursorStyle} onChange={(event) => setTerminalSettings({ cursorStyle: event.target.value as TerminalCursorStyle })}>
                {Object.entries(cursorStyleLabels).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label {...row(text.terminal.cursorBlink, hints.terminalCursorBlink)}>
              <input type="checkbox" checked={settings.cursorBlink} onChange={(event) => setTerminalSettings({ cursorBlink: event.target.checked })} />
              {text.terminal.cursorBlink}
            </label>
            <label {...row(text.terminal.boldWeight, hints.terminalFontWeightBold)}>
              {text.terminal.boldWeight}
              <select value={settings.fontWeightBold} onChange={(event) => setTerminalSettings({ fontWeightBold: Number(event.target.value) })}>
                {TERMINAL_FONT_WEIGHTS_BOLD.map((weight) => (
                  <option key={weight} value={weight}>
                    {weight}
                  </option>
                ))}
              </select>
            </label>
            <label {...row(text.terminal.scrollback, hints.terminalScrollback)}>
              {text.terminal.scrollback}
              <select value={settings.scrollback} onChange={(event) => setTerminalSettings({ scrollback: Number(event.target.value) })}>
                {TERMINAL_SCROLLBACKS.map((lines) => (
                  <option key={lines} value={lines}>
                    {text.terminal.scrollbackLines(formatNumber(lines))}
                  </option>
                ))}
              </select>
            </label>
          </div>
        </details>
        <label {...row(text.terminal.copyOnSelect, hints.copyOnSelect)}>
          <input type="checkbox" checked={settings.copyOnSelect} onChange={(event) => setCopyOnSelect(event.target.checked)} />
          {text.terminal.copyOnSelect}
        </label>
        <button type="button" className="link" onClick={resetTerminalSettings}>
          {text.terminal.resetToDefaults}
        </button>
      </div>
    </SettingsSection>
  );
}

function AboutSettings({ version, newerVersion, claudeProgram }: { version: string; newerVersion: NewerVersion | null; claudeProgram: ClaudeProgram }) {
  const row = useSettingRow();
  return (
    <SettingsSection title={text.about.title} scope="host" hint={`Mirador ${version}`}>
      <div {...row(t.shell.newerVersion.checkForUpdates, undefined, hints.checkForUpdates)}>
        <NewerVersionNote newerVersion={newerVersion} />
        <UpdateCheckButton version={version} newerVersion={newerVersion} />
      </div>
      <p className="hint">Claude Code: {foundClaudeProgram(claudeProgram)}</p>
    </SettingsSection>
  );
}

function foundClaudeProgram({ configured, found, version, tooOld, unsupportedBatchFile, installCommand }: ClaudeProgram) {
  if (found && version && tooOld) return text.about.runsTooOld(found, version, OLDEST_CLAUDE_CODE);
  if (found) return version ? text.about.runsVersion(found, version) : text.about.runs(found);
  if (unsupportedBatchFile) return text.about.unsupportedBatchFile(unsupportedBatchFile);
  if (configured) return text.about.nothingRuns;
  return text.about.notInstalled(installCommand);
}

function AgentSettings({ claudeProgram }: { claudeProgram: ClaudeProgram }) {
  const row = useSettingRow();
  const [path, setPath] = useState(claudeProgram.configured);
  useEffect(() => setPath(claudeProgram.configured), [claudeProgram.configured]);
  const save = () => {
    if (path.trim() !== claudeProgram.configured) connection.send({ type: "settings.set-claude-program", path: path.trim() });
  };
  return (
    <SettingsSection title="Claude Code" scope="host" hint={text.agents.hint}>
      <div className="sending-settings">
        <label {...row(text.program, hints.claudeProgram(claudeProgram.installFolders))}>
          {text.program}
          <input
            type="text"
            className="claude-program"
            value={path}
            placeholder={text.agents.programPlaceholder}
            spellCheck={false}
            onChange={(event) => setPath(event.target.value)}
            onBlur={save}
            onKeyDown={(event) => event.key === "Enter" && save()}
          />
        </label>
      </div>
      <p className="hint claude-program-found" role="status">
        {foundClaudeProgram(claudeProgram)}
      </p>
    </SettingsSection>
  );
}

const timeOfDay = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;

function ReminderSettings({ morning }: { morning: number }) {
  const row = useSettingRow();
  const setMorning = (value: string) => {
    const [hours, minutes] = value.split(":").map(Number);
    if (hours !== undefined && minutes !== undefined) connection.send({ type: "settings.set-reminder-morning", minutes: hours * 60 + minutes });
  };
  return (
    <SettingsSection title={t.reminders.settingsTitle} scope="host" hint={t.reminders.morningHint}>
      <div className="sending-settings">
        <label {...row(t.reminders.morning)}>
          {t.reminders.morning}
          <input type="time" className="reminder-morning" value={timeOfDay(morning)} onChange={(event) => event.target.value && setMorning(event.target.value)} />
        </label>
      </div>
    </SettingsSection>
  );
}

function ConversationsShownSettings({ shown }: { shown: ConversationsShown }) {
  const row = useSettingRow();
  return (
    <SettingsSection title={text.conversationsShown.title} scope="host" hint={text.conversationsShown.hint}>
      <div className="sending-settings">
        <label {...row(text.conversationsShown.atMost)}>
          {text.conversationsShown.atMost}
          <select className="conversations-shown" value={shown} onChange={(event) => connection.send({ type: "settings.set-conversations-shown", shown: event.target.value as ConversationsShown })}>
            {CONVERSATIONS_SHOWN_CHOICES.map((choice) => (
              <option key={choice} value={choice}>
                {t.labels.conversationsShown[choice]}
              </option>
            ))}
          </select>
        </label>
      </div>
    </SettingsSection>
  );
}

function SideChatSettings({ access }: { access: SideChatAccess }) {
  const row = useSettingRow();
  return (
    <SettingsSection title={text.sideChats.title} scope="host" hint={text.sideChats.hint}>
      <div className="sending-settings">
        <label {...row(text.sideChats.access, hints.sideChatAccess)}>
          {text.sideChats.access}
          <select
            className="side-chat-access-setting"
            value={access}
            onChange={(event) => connection.send({ type: "settings.set-side-chat-access", sideChatAccess: event.target.value as SideChatAccess })}
          >
            {SIDE_CHAT_ACCESS_CHOICES.map((choice) => (
              <option key={choice} value={choice}>
                {sideChatAccessLabels[choice]}
              </option>
            ))}
          </select>
        </label>
      </div>
    </SettingsSection>
  );
}

function ShareSettings({ lasting }: { lasting: ShareLasting }) {
  const row = useSettingRow();
  return (
    <SettingsSection title={text.shares.title} scope="host" hint={text.shares.hint}>
      <div className="sending-settings">
        <label {...row(text.shares.lasting)}>
          {text.shares.lasting}
          <select className="share-lasting-default" value={lasting} onChange={(event) => connection.send({ type: "settings.set-share-lasting", lasting: event.target.value as ShareLasting })}>
            {SHARE_LASTINGS.map((choice) => (
              <option key={choice} value={choice}>
                {t.shares.lastings[choice]}
              </option>
            ))}
          </select>
        </label>
      </div>
    </SettingsSection>
  );
}

function OlderConversationSettings({ olderAfter }: { olderAfter: OlderAfter }) {
  const row = useSettingRow();
  return (
    <SettingsSection title={text.olderConversations.title} scope="host" hint={text.olderConversations.hint}>
      <div className="sending-settings">
        <label {...row(text.olderConversations.after)}>
          {text.olderConversations.after}
          <select className="older-after" value={olderAfter} onChange={(event) => connection.send({ type: "settings.set-older-after", olderAfter: event.target.value as OlderAfter })}>
            {OLDER_AFTER_CHOICES.map((choice) => (
              <option key={choice} value={choice}>
                {t.labels.olderAfter[choice]}
              </option>
            ))}
          </select>
        </label>
      </div>
    </SettingsSection>
  );
}

function KeepAwakeSettings({ keepAwake }: { keepAwake: KeepAwake }) {
  const row = useSettingRow();
  return (
    <SettingsSection title={text.sleep.title} scope="host" hint={text.sleep.hint}>
      <div className="sending-settings">
        <label {...row(text.sleep.keepAwake, hints.keepAwake)}>
          {text.sleep.keepAwake}
          <select value={keepAwake} onChange={(event) => connection.send({ type: "settings.set-keep-awake", keepAwake: event.target.value as KeepAwake })}>
            {Object.entries(t.labels.keepAwake).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
      </div>
    </SettingsSection>
  );
}

const engineWords = t.rooms.sandbox.engines;

function SandboxEngineSettings({ engines, baseImage, startsAfresh }: { engines: SandboxEngines; baseImage: string | null; startsAfresh: number }) {
  const row = useSettingRow();
  const [shownBaseImage, chooseBaseImage] = useSentChoice(baseImage, (chosen: string | null) => connection.send({ type: "settings.set-sandbox-base-image", baseImage: chosen }));
  const [waiting, setWaiting] = useState<{ baseImage: string | null } | null>(null);
  useEffect(() => {
    connection.send({ type: "settings.ask-sandbox-engines" });
  }, []);
  const words = text.sandboxes;
  const { found, inUse, setByEnvironment } = engines;
  const next = engineFromNextStart(engines);
  const nextFound = found.find(({ kind }) => kind === next);
  const whyNot = nextFound && !nextFound.availability.available ? sandboxUnavailableText(nextFound.availability.why, t.problems) : null;
  return (
    <SettingsSection title={words.title} scope="host" hint={words.hint} className="sandbox-engine-settings">
      <div className="sending-settings">
        {found.length === 0 ? (
          !setByEnvironment && <p className="hint sandbox-engine-none">{words.noEngine}</p>
        ) : (
          <label {...row(words.engine, hints.sandboxEngine)}>
            {words.engine}
            <select
              value={next ?? ""}
              onChange={(event) => connection.send({ type: "settings.set-sandbox-engine", engine: event.target.value as SandboxKind })}
            >
              {found.map(({ kind, availability }) => (
                <option key={kind} value={kind} disabled={!availability.available && kind !== next}>
                  {availability.available ? engineWords[kind] : words.cantRun(engineWords[kind])}
                </option>
              ))}
            </select>
          </label>
        )}
        {whyNot && <p className="hint sandbox-engine-why-not">{whyNot}</p>}
        {setByEnvironment && <p className="hint sandbox-engine-environment">{words.setByEnvironment}</p>}
        {next !== inUse && next !== null && inUse !== null && <p className="hint sandbox-engine-next-start">{words.fromNextStart(engineWords[next], engineWords[inUse])}</p>}
        {next === "docker" && <p className="hint sandbox-engine-docker-read-only">{words.dockerReadOnly}</p>}
        <div {...row(words.defaultBaseImage, undefined, words.defaultBaseImageHint)}>
          <BaseImageField
            id="settings"
            label={words.defaultBaseImage}
            baseImage={waiting ? waiting.baseImage : shownBaseImage}
            placeholder={t.rooms.sandbox.baseImage.placeholder}
            kind={inUse ?? next}
            disabled={waiting !== null}
            onUse={(chosen) => (startsAfresh > 0 ? setWaiting({ baseImage: chosen }) : chooseBaseImage(chosen))}
          />
          <p className="hint sandbox-base-image-default">{words.defaultBaseImageHint}</p>
          {waiting && (
            <StartsAfreshWarning
              text={words.defaultBaseImageStartsAfresh(startsAfresh)}
              onConfirm={() => {
                chooseBaseImage(waiting.baseImage);
                setWaiting(null);
              }}
              onKeep={() => setWaiting(null)}
            />
          )}
        </div>
      </div>
    </SettingsSection>
  );
}

function CanvasSettings({ canvasUse, keepDeletedCanvas }: { canvasUse: CanvasUse; keepDeletedCanvas: KeepDeletedCanvas }) {
  const row = useSettingRow();
  return (
    <SettingsSection title={text.canvas.title} scope="host" hint={text.canvas.hint}>
      <div className="sending-settings">
        <label {...row(text.canvas.use, hints.canvasUse)}>
          {text.canvas.use}
          <select value={canvasUse} onChange={(event) => connection.send({ type: "settings.set-canvas-use", canvasUse: event.target.value as CanvasUse })}>
            {Object.entries(t.labels.canvasUse).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label {...row(text.canvas.keepDeleted, hints.keepDeletedCanvas)}>
          {text.canvas.keepDeleted}
          <select value={keepDeletedCanvas} onChange={(event) => connection.send({ type: "settings.set-keep-deleted-canvas", keep: event.target.value as KeepDeletedCanvas })}>
            {Object.entries(t.labels.keepDeletedCanvas).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
      </div>
    </SettingsSection>
  );
}

function SavedPageSettings() {
  const row = useSettingRow();
  const libraries = usePageLibraries();
  return (
    <SettingsSection title={text.savedPages.title} scope="browser" hint={text.savedPages.hint}>
      <div className="sending-settings">
        <label {...row(text.savedPages.libraries, hints.pageLibrariesSetting)}>
          {text.savedPages.libraries}
          <select value={libraries} onChange={(event) => setPageLibraries(event.target.value as PageLibraries)}>
            {Object.entries(t.labels.pageLibraries).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
      </div>
    </SettingsSection>
  );
}

function EditApprovalSettings() {
  const row = useSettingRow();
  const editsInCanvas = useEditsInCanvas();
  return (
    <SettingsSection title={text.editApprovals.title} scope="browser" hint={text.editApprovals.hint}>
      <div className="sending-settings">
        <label {...row(text.editApprovals.inCanvas, hints.editsInCanvasSetting)}>
          <input type="checkbox" checked={editsInCanvas} onChange={(event) => setEditsInCanvas(event.target.checked)} />
          {text.editApprovals.inCanvas}
        </label>
      </div>
    </SettingsSection>
  );
}

const blockedNotice: Partial<Record<NotificationSetting["permission"], string>> = {
  denied: text.notifications.denied,
  unsupported: text.notifications.unsupported,
};

function NotificationSettings() {
  const row = useSettingRow();
  const setting = useNotificationSetting();
  const desktopApp = useInDesktopApp();
  if (desktopApp) {
    return <SettingsSection title={text.notifications.title} scope="browser" hint={text.notifications.desktopApp} />;
  }
  const notice = blockedNotice[setting.permission];
  return (
    <SettingsSection title={text.notifications.title} scope="browser" hint={text.notifications.browser}>
      <div className="notification-settings">
        <label {...row(text.notifications.notifyInBrowser)}>
          <input
            type="checkbox"
            checked={notifies(setting)}
            disabled={setting.permission === "unsupported"}
            onChange={(event) => void setNotificationsWanted(event.target.checked)}
          />
          {text.notifications.notifyInBrowser}
        </label>
      </div>
      {notice && <p className="hint">{notice}</p>}
    </SettingsSection>
  );
}

function ExternalImageSettings() {
  const row = useSettingRow();
  const choice = externalImages.use();
  const stillBlocked = useExternalImagesBlocked();
  return (
    <SettingsSection title={text.externalImages.title} scope="browser" hint={text.externalImages.hint}>
      <div className="external-images">
        <label {...row(text.externalImages.asLinks)}>
          <input type="checkbox" checked={choice === "blocked"} onChange={(event) => setExternalImages(event.target.checked ? "blocked" : "shown")} />
          {text.externalImages.asLinks}
        </label>
      </div>
      {choice === "shown" && stillBlocked && (
        <p className="hint">
          {text.externalImages.loadAfterReload}{" "}
          <button type="button" className="link" onClick={() => location.reload()}>
            {text.externalImages.reload}
          </button>
        </p>
      )}
    </SettingsSection>
  );
}

type ScriptOpener = "text-editor" | "program";

const scriptOpenerLabels: Record<ScriptOpener, string> = { "text-editor": text.fileLinks.textEditor, program: text.fileLinks.programYouName };

function FileLinkSettings({ scriptProgram }: { scriptProgram: string }) {
  const row = useSettingRow();
  const [opener, setOpener] = useState<ScriptOpener>(scriptProgram ? "program" : "text-editor");
  const [program, setProgram] = useState(scriptProgram);
  useEffect(() => {
    setOpener(scriptProgram ? "program" : "text-editor");
    setProgram(scriptProgram);
  }, [scriptProgram]);
  const save = (named: string) => {
    if (named.trim() !== scriptProgram) connection.send({ type: "settings.set-script-program", program: named.trim() });
  };
  const choose = (chosen: ScriptOpener) => {
    setOpener(chosen);
    if (chosen === "text-editor") save("");
  };
  return (
    <SettingsSection title={text.fileLinks.title} scope="host" hint={text.fileLinks.hint}>
      <div className="sending-settings">
        <label {...row(text.fileLinks.scriptsOpenIn, hints.scriptProgram)}>
          {text.fileLinks.scriptsOpenIn}
          <select value={opener} onChange={(event) => choose(event.target.value as ScriptOpener)}>
            {Object.entries(scriptOpenerLabels).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        {opener === "program" && (
          <label {...row(text.program)}>
            {text.program}
            <input
              type="text"
              className="script-program"
              value={program}
              placeholder={text.fileLinks.programPlaceholder}
              spellCheck={false}
              onChange={(event) => setProgram(event.target.value)}
              onBlur={() => save(program)}
              onKeyDown={(event) => event.key === "Enter" && save(program)}
            />
          </label>
        )}
      </div>
    </SettingsSection>
  );
}

type EditorChoice = EditorSetting["editor"];

function EditorSettings({ editor }: { editor: EditorState }) {
  const row = useSettingRow();
  const [choice, setChoice] = useState<EditorChoice>(editor.setting.editor);
  const savedCommand = editor.setting.editor === "custom" ? editor.setting.command : "";
  const [command, setCommand] = useState(savedCommand);
  useEffect(() => {
    setChoice(editor.setting.editor);
    setCommand(savedCommand);
  }, [editor.setting.editor, savedCommand]);
  const firstFound = editor.found[0];
  const labelOf = (option: EditorChoice) => {
    if (option === "first-found") return firstFound ? text.editor.firstFound(knownEditorNames[firstFound]) : text.editor.firstFoundNone;
    if (option === "custom") return text.editor.command;
    return editor.found.includes(option) ? knownEditorNames[option] : text.editor.notFound(knownEditorNames[option]);
  };
  const choose = (chosen: EditorChoice) => {
    setChoice(chosen);
    if (chosen !== "custom") connection.send({ type: "settings.set-editor", setting: { editor: chosen } });
  };
  const saveCommand = () => {
    if (command.trim() !== savedCommand) connection.send({ type: "settings.set-editor", setting: { editor: "custom", command } });
  };
  return (
    <SettingsSection title={text.editor.title} scope="host" hint={text.editor.hint}>
      <div className="sending-settings">
        <label {...row(text.editor.opensIn, hints.editor)}>
          {text.editor.opensIn}
          <select className="editor-choice" value={choice} onChange={(event) => choose(event.target.value as EditorChoice)}>
            {(["first-found", ...knownEditorIds, "custom"] as const).map((option) => (
              <option key={option} value={option}>
                {labelOf(option)}
              </option>
            ))}
          </select>
        </label>
        {choice === "custom" && (
          <label {...row(text.editor.commandLine, hints.editorCommand)}>
            {text.editor.commandLine}
            <input
              type="text"
              className="editor-command"
              value={command}
              placeholder={text.editor.commandPlaceholder}
              spellCheck={false}
              onChange={(event) => setCommand(event.target.value)}
              onBlur={saveCommand}
              onKeyDown={(event) => event.key === "Enter" && saveCommand()}
            />
          </label>
        )}
      </div>
    </SettingsSection>
  );
}

function MachineNameSettings({ machineName, computerName }: { machineName: string | null; computerName: string }) {
  const row = useSettingRow();
  const [name, setName] = useState(machineName ?? "");
  useEffect(() => setName(machineName ?? ""), [machineName]);
  const save = () => {
    if (name.trim() !== (machineName ?? "")) connection.send({ type: "settings.set-machine-name", machineName: name });
  };
  return (
    <SettingsSection title={text.machine.title} scope="host">
      <div className="sending-settings">
        <label {...row(text.machine.name, hints.machineName)}>
          {text.machine.name}
          <input
            type="text"
            className="machine-name"
            value={name}
            placeholder={computerName}
            maxLength={LONGEST_MACHINE_NAME}
            spellCheck={false}
            onChange={(event) => setName(event.target.value)}
            onBlur={save}
            onKeyDown={(event) => event.key === "Enter" && save()}
          />
        </label>
      </div>
    </SettingsSection>
  );
}

function PushRelaySettings({ pushRelay }: { pushRelay: PushRelaySetting }) {
  const row = useSettingRow();
  const savedChoice = pushRelayChoiceOf(pushRelay);
  const miradorRelay = pushRelayHost(pushRelay.miradorRelay);
  const [unsavedChoice, setUnsavedChoice] = useState<PushRelayChoice | null>(null);
  const choice = unsavedChoice ?? savedChoice;
  const [address, setAddress] = useState(pushRelay.address ?? "");
  const [token, setToken] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => setAddress(pushRelay.address ?? ""), [pushRelay.address]);
  const save = async (relay: PushRelayRequest) => {
    const saved = await saveSetting((requestId) => ({ type: "settings.set-push-relay", requestId, relay }));
    setProblem(saved);
    if (saved) return;
    setToken("");
    setUnsavedChoice((unsaved) => (unsaved === relay.choice ? null : unsaved));
  };
  const saveOwnRelay = () => save({ choice: "own", address, token: token.trim() || null });
  const choose = (chosen: PushRelayChoice) => {
    setUnsavedChoice(chosen);
    setProblem(null);
    if (chosen !== "own") void save({ choice: chosen });
  };
  const labelOf = (option: PushRelayChoice) => (option === "mirador" ? text.pushRelay.choices.mirador(miradorRelay ?? "") : text.pushRelay.choices[option]);
  return (
    <SettingsSection title={text.pushRelay.title} scope="host" hint={text.pushRelay.hint}>
      <div className="sending-settings push-relay">
        <label {...row(text.pushRelay.relay, hints.pushRelayChoice)}>
          {text.pushRelay.relay}
          <select className="push-relay-choice" value={choice} onChange={(event) => choose(event.target.value as PushRelayChoice)}>
            {PUSH_RELAY_CHOICES.filter((option) => option !== "mirador" || miradorRelay).map((option) => (
              <option key={option} value={option}>
                {labelOf(option)}
              </option>
            ))}
          </select>
        </label>
        {choice === "own" && (
          <>
            <label {...row(text.pushRelay.address, hints.pushRelayAddress)}>
              {text.pushRelay.address}
              <input type="url" className="push-relay-address" value={address} placeholder="https://push.example.com" spellCheck={false} onChange={(event) => setAddress(event.target.value)} />
            </label>
            <label {...row(text.pushRelay.token, hints.pushRelayToken)}>
              {text.pushRelay.token}
              <input
                type="password"
                className="push-relay-token"
                value={token}
                placeholder={pushRelay.tokenSet ? text.pushRelay.tokenSet : ""}
                autoComplete="off"
                onChange={(event) => setToken(event.target.value)}
                onKeyDown={(event) => event.key === "Enter" && void saveOwnRelay()}
              />
            </label>
            <button className="push-relay-save" onClick={() => void saveOwnRelay()}>
              {text.pushRelay.save}
            </button>
          </>
        )}
      </div>
      <p className="hint push-relay-hint">{text.pushRelay.chosen[choice]}</p>
      {problem && <p className="push-relay-problem">{problem}</p>}
    </SettingsSection>
  );
}

function TypingSettings() {
  const row = useSettingRow();
  const typingAids = useTypingAids();
  return (
    <SettingsSection title={text.typing.title} scope="browser" hint={text.typing.hint}>
      <div className="typing-aids">
        {(["autocorrect", "predictions"] as const).map((aid) => (
          <label key={aid} {...row(typingAidLabels[aid])}>
            <input type="checkbox" checked={typingAids[aid]} onChange={(event) => setTypingAids({ ...typingAids, [aid]: event.target.checked })} />
            {typingAidLabels[aid]}
          </label>
        ))}
      </div>
    </SettingsSection>
  );
}

function GifSearchSettings({ gifSearch }: { gifSearch: GifSearchSetting }) {
  const row = useSettingRow();
  const gifText = text.roomGifs;
  const roomGifWords = t.rooms.gifs;
  const [provider, setProvider] = useState<GifProvider>(gifSearch.provider);
  const [filter, setFilter] = useState<GifContentFilter>(gifSearch.filter);
  const [keyInput, setKeyInput] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => setProvider(gifSearch.provider), [gifSearch.provider]);
  useEffect(() => setFilter(gifSearch.filter), [gifSearch.filter]);

  const keySet = provider === "klipy" ? gifSearch.klipyKeySet : gifSearch.giphyKeySet;
  const keyFromEnv = provider === "klipy" ? gifSearch.klipyKeyFromEnv : gifSearch.giphyKeyFromEnv;

  const save = async (request: GifSearchSettingsRequest, clearKeyInput = false) => {
    setSaving(true);
    const saved = await saveSetting((requestId) => ({ type: "settings.set-gif-search", requestId, settings: request }));
    setSaving(false);
    setProblem(saved);
    if (!saved && clearKeyInput) setKeyInput("");
  };

  const saveAll = () =>
    save(
      {
        provider,
        filter,
        ...(keyInput.trim() && (provider === "klipy" ? { klipyKey: keyInput.trim() } : { giphyKey: keyInput.trim() })),
      },
      true,
    );

  const clearKey = () =>
    save(
      {
        provider,
        filter,
        ...(provider === "klipy" ? { klipyKey: "" } : { giphyKey: "" }),
      },
      true,
    );

  return (
    <SettingsSection title={gifText.title} scope="host" hint={gifText.hint}>
      <div className="sending-settings gif-search-settings">
        <label {...row(gifText.provider, hints.gifProvider)}>
          {gifText.provider}
          <select
            className="gif-provider-choice"
            value={provider}
            onChange={(event) => {
              const next = event.target.value as GifProvider;
              setProvider(next);
              setKeyInput("");
              void save({ provider: next, filter });
            }}
          >
            {GIF_PROVIDERS.map((each) => (
              <option key={each} value={each}>
                {roomGifWords.providers[each]}
              </option>
            ))}
          </select>
        </label>
        <label {...row(gifText.filter, hints.gifFilter)}>
          {gifText.filter}
          <select
            className="gif-filter-choice"
            value={filter}
            onChange={(event) => {
              const next = event.target.value as GifContentFilter;
              setFilter(next);
              void save({ provider, filter: next });
            }}
          >
            {GIF_CONTENT_FILTERS.map((each) => (
              <option key={each} value={each}>
                {roomGifWords.filters[each]}
              </option>
            ))}
          </select>
        </label>
        <label {...row(gifText.apiKey, hints.gifApiKey)}>
          {gifText.apiKey}
          <input
            type="password"
            className="gif-api-key"
            value={keyInput}
            placeholder={keyFromEnv ? gifText.keyFromEnv : keySet ? gifText.keySaved : gifText.keyPlaceholder}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => setKeyInput(event.target.value)}
            onKeyDown={(event) => event.key === "Enter" && void saveAll()}
          />
        </label>
        <div className="gif-search-settings-actions">
          <button type="button" className="gif-search-save" disabled={saving || !keyInput.trim()} onClick={() => void saveAll()}>
            {gifText.save}
          </button>
          {keySet && !keyFromEnv && (
            <button type="button" className="gif-search-clear" disabled={saving} onClick={() => void clearKey()}>
              {gifText.clearKey}
            </button>
          )}
          <a href={GIF_PROVIDER_KEY_URLS[provider]} target="_blank" rel="noreferrer" className="room-gif-key-link">
            {roomGifWords.getFreeKey(roomGifWords.providers[provider])}
          </a>
        </div>
      </div>
      {problem && <p className="gif-search-settings-problem">{problem}</p>}
    </SettingsSection>
  );
}
