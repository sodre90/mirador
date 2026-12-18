import { Fragment, useEffect, useMemo, useState, type FormEvent, type MutableRefObject } from "react";
import type { SessionConfigOption } from "@agentclientprotocol/sdk/unstable";
import { categoryChoices, flatSelectOptions, knownChoices } from "../shared/config-options.ts";
import { nameWithPrice } from "./model-names.ts";
import { harnessIds, harnessLabels, type AskMode, type Conversation, type HarnessId, type Pastel, type Profile } from "../shared/model.ts";
import { maskSecrets, parseEnvironment } from "../shared/profile-environment.ts";
import type { ProfileDraft, ProfileTestResult } from "../shared/protocol.ts";
import { ColorSwatches } from "./ColorSwatches.tsx";
import { ConfirmButton } from "./ConfirmButton.tsx";
import { connection } from "./connection.ts";
import { hostErrorText } from "./host-error.ts";
import { hints } from "./hints.ts";
import { t } from "./i18n/index.ts";
import { pluginSettingsNow } from "./plugin-settings.ts";
import { pluginSettingsDiffer, type ProfilePluginSettings } from "./plugin-rows.ts";
import { ProfilePluginsTab, usePluginsTabHasRows } from "./ProfilePluginsTab.tsx";
import { UnsavedMark } from "./UnsavedMark.tsx";
import { ProfileDot } from "./ProfileDot.tsx";
import { rememberProfilesSize } from "./paneLayouts.ts";
import { useTypingAidAttributes } from "./typing-aids.ts";
import { randomId } from "../shared/random-id.ts";

const words = t.profiles;
const environmentFormat = words.environmentFormat;

const NEW_PROFILE = "new";

const environmentPlaceholders: Record<HarnessId, string> = {
  claude: `ANTHROPIC_BASE_URL=http://localhost:8080
ANTHROPIC_AUTH_TOKEN=$(security find-generic-password -s gateway -w)
ANTHROPIC_MODEL=qwen3-coder
-u ANTHROPIC_API_KEY`,
  opencode: `OPENCODE_CONFIG=/Users/you/.config/opencode/work.json
# or inline, merged over your opencode config:
OPENCODE_CONFIG_CONTENT='{"model":"llama.cpp/qwen3"}'`,
  pi: `PI_CODING_AGENT_DIR=/Users/you/.pi/work
# or another pi than the one on PATH:
PI_ACP_PI_COMMAND=/opt/homebrew/bin/pi`,
  codex: `CODEX_HOME=/Users/you/.codex-work
# or settings over your Codex config, as JSON:
CODEX_CONFIG='{"model":"gpt-5.6-luna"}'`,
  copilot: `COPILOT_HOME=/Users/you/.copilot-work
# or a token from a keychain or vault instead of copilot login:
COPILOT_GITHUB_TOKEN=$(op read op://vault/copilot/token)`,
  antigravity: `# an OpenAI-compatible endpoint instead of the Google sign-in:
AGY_LLM_GATEWAY_URL=http://localhost:8080
AGY_LLM_GATEWAY_WIRE_PROTOCOL=openai
AGY_LLM_GATEWAY_API_KEY=$(security find-generic-password -s gateway -w)`,
  vibe: `VIBE_HOME=/Users/you/.vibe-work
MISTRAL_API_KEY=$(security find-generic-password -s mistral -w)
VIBE_AUTH_MECHANISM=api_key`,
  deepseek: `DSH_HOME=/Users/you/.dsh-work
# or an API key from a keychain or vault:
DEEPSEEK_API_KEY=$(security find-generic-password -s deepseek -w)`,
};

function useSaveProfile(onSaved: (profileId: string) => void) {
  const [pendingRequest, setPendingRequest] = useState<string | null>(null);
  const [saveProblem, setSaveProblem] = useState<string | null>(null);
  useEffect(
    () =>
      connection.onMessage((message) => {
        if (message.type === "profile.saved" && message.requestId === pendingRequest) {
          setPendingRequest(null);
          onSaved(message.profileId);
        }
        if (message.type === "error" && pendingRequest !== null) {
          setSaveProblem(message.message);
          setPendingRequest(null);
        }
      }),
    [pendingRequest, onSaved],
  );
  useEffect(
    () =>
      connection.onStatus((status) => {
        if (status !== "open") setPendingRequest(null);
      }),
    [],
  );
  const save = (profile: ProfileDraft) => {
    const requestId = randomId();
    setSaveProblem(null);
    if (connection.send({ type: "profile.save", requestId, profile })) setPendingRequest(requestId);
  };
  return { save, saving: pendingRequest !== null, saveProblem };
}

/**
 * The answer to a profile's test. It comes back tagged with the launch the test was asked for, so an editor whose
 * settings changed since then does not show an answer about settings it no longer has.
 */
function useProfileTest() {
  const [asking, setAsking] = useState<{ requestId: string; launch: string } | null>(null);
  const [answer, setAnswer] = useState<{ launch: string; result: ProfileTestResult } | null>(null);
  useEffect(
    () =>
      connection.onMessage((message) => {
        if (message.type !== "profile.tested" || message.requestId !== asking?.requestId) return;
        setAnswer({ launch: asking.launch, result: message.result });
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
  const test = (profile: ProfileDraft, launch: string) => {
    const requestId = randomId();
    setAnswer(null);
    if (connection.send({ type: "profile.test", requestId, profile })) setAsking({ requestId, launch });
  };
  return { test, testing: asking !== null, answer };
}

function EnvironmentField({
  value,
  harness,
  onChange,
  startRevealed,
}: {
  value: string;
  harness: HarnessId;
  onChange: (value: string) => void;
  startRevealed: boolean;
}) {
  const [revealed, setRevealed] = useState(startRevealed);
  const typingAidAttributes = useTypingAidAttributes();
  if (!revealed) {
    return (
      <div className="environment-preview">
        <pre aria-label={words.environmentHidden}>{maskSecrets(value) || words.nothingSet}</pre>
        <button onClick={() => setRevealed(true)}>{words.editEnvironment}</button>
      </div>
    );
  }
  return (
    <textarea
      {...typingAidAttributes}
      aria-label={words.environment}
      className="environment"
      rows={10}
      spellCheck={false}
      placeholder={environmentPlaceholders[harness]}
      value={value}
      onChange={(event) => onChange(event.target.value)}
    />
  );
}

const AGENTS_OWN_CHOICE = "";

/** Agent's default first, then the choices the agent lists, and the profile's own if the agent has not offered it. A model says what it costs where the agent says. */
function dropdownChoices(conversations: Conversation[], harness: HarnessId, category: "mode" | "thought_level" | "model", saved: string, fetched: SessionConfigOption[] | null) {
  const known = (fetched ? categoryChoices(fetched, category) : knownChoices(conversations, harness, category)).map((choice) => ({ value: choice.value, name: category === "model" ? nameWithPrice(choice) : choice.name }));
  const savedButUnknown = saved !== AGENTS_OWN_CHOICE && !known.some(({ value }) => value === saved) ? [{ value: saved, name: saved }] : [];
  return [{ value: AGENTS_OWN_CHOICE, name: words.agentsDefault }, ...known, ...savedButUnknown];
}

/** What the profile's agent itself says it offers on the profile's model, asked each time its editor opens and each time its saved launch or model changes; null while it answers or when it did not. */
function useAgentChoices(profile: Profile | undefined) {
  const [fetched, setFetched] = useState<SessionConfigOption[] | null>(null);
  const savedLaunchAndModel = profile ? JSON.stringify([profile.environment, profile.prelaunch, profile.model]) : "";
  useEffect(() => {
    if (!profile?.id) return;
    setFetched(null);
    const requestId = randomId();
    const stopListening = connection.onMessage((message) => {
      if (message.type === "profile.choices.got" && message.requestId === requestId) setFetched(message.configOptions);
    });
    connection.send({ type: "profile.choices.get", requestId, profileId: profile.id });
    return stopListening;
  }, [profile?.id, savedLaunchAndModel]);
  return fetched;
}

interface ProfileForm {
  name: string;
  harness: HarnessId;
  environment: string;
  prelaunch: string;
  model: string;
  mode: string;
  effort: string;
  bypassPermissions: boolean;
  askMode: AskMode;
  idleCompaction: boolean;
  keepCacheWarm: boolean;
  freeModel: boolean;
  color: Pastel | null;
  pluginSettings: ProfilePluginSettings;
  pluginsOff: string[];
}

const savedForm = (profile: Profile): ProfileForm => ({
  name: profile.name,
  harness: profile.harness,
  environment: profile.environment,
  prelaunch: profile.prelaunch,
  model: profile.model ?? AGENTS_OWN_CHOICE,
  mode: profile.mode ?? AGENTS_OWN_CHOICE,
  effort: profile.effort ?? AGENTS_OWN_CHOICE,
  bypassPermissions: profile.bypassPermissions,
  askMode: profile.askMode,
  idleCompaction: profile.idleCompaction ?? true,
  keepCacheWarm: profile.keepCacheWarm ?? false,
  freeModel: profile.freeModel ?? false,
  color: profile.color,
  pluginSettings: profile.pluginSettings ?? {},
  pluginsOff: profile.pluginsOff,
});

const blankForm = (harness: HarnessId, name: string): ProfileForm => ({
  name,
  harness,
  environment: "",
  prelaunch: "",
  model: AGENTS_OWN_CHOICE,
  mode: AGENTS_OWN_CHOICE,
  effort: AGENTS_OWN_CHOICE,
  bypassPermissions: false,
  askMode: "wait",
  idleCompaction: true,
  keepCacheWarm: false,
  freeModel: false,
  color: null,
  pluginSettings: {},
  pluginsOff: [],
});

type FormField = keyof ProfileForm;

const editorTabs = ["launch", "defaults", "plugins"] as const;
type EditorTab = (typeof editorTabs)[number];

const fieldsOfTab: Record<EditorTab, FormField[]> = {
  launch: ["name", "harness", "color", "environment", "prelaunch"],
  defaults: ["model", "mode", "effort", "bypassPermissions", "askMode", "idleCompaction", "keepCacheWarm", "freeModel"],
  plugins: ["pluginSettings", "pluginsOff"],
};

const allFields = editorTabs.flatMap((tab) => fieldsOfTab[tab]);

const fieldDiffers = (form: ProfileForm, other: ProfileForm, field: FormField) =>
  field === "pluginSettings" ? pluginSettingsDiffer(form.pluginSettings, other.pluginSettings, pluginSettingsNow()) : JSON.stringify(form[field]) !== JSON.stringify(other[field]);

const differsIn = (form: ProfileForm, other: ProfileForm, fields: FormField[]) => fields.some((field) => fieldDiffers(form, other, field));

type ChangeForm = (change: (form: ProfileForm) => ProfileForm) => void;

function ProfileEditor({
  profile,
  form,
  saved,
  onChange,
  tab,
  onTab,
  profiles,
  conversations,
  installedAgents,
  isOnlyProfile = false,
  inConfigFile = false,
  openPlugin,
  onMoreOptions,
  onSaved,
}: {
  profile: Profile | undefined;
  form: ProfileForm;
  /** What the form is compared with: the profile as saved, or a new profile's empty form. */
  saved: ProfileForm;
  onChange: ChangeForm;
  tab: EditorTab;
  onTab: (tab: EditorTab) => void;
  profiles: Profile[];
  conversations: Conversation[];
  installedAgents: HarnessId[];
  isOnlyProfile?: boolean;
  inConfigFile?: boolean;
  /** The plugin whose row the Plugins tab opens with. */
  openPlugin?: string;
  /** Given while the editor shows only what a first profile needs. */
  onMoreOptions?: () => void;
  onSaved: (profileId: string) => void;
}) {
  const { name, harness, environment, prelaunch, model, mode, effort, bypassPermissions, askMode, idleCompaction, keepCacheWarm, freeModel, color, pluginSettings, pluginsOff } = form;
  const set = (fields: Partial<ProfileForm>) => onChange((current) => ({ ...current, ...fields }));
  const choosePluginSetting = (plugin: string, settingId: string, value: string, legacyId?: string) =>
    onChange((current) => {
      const next = { ...current.pluginSettings[plugin], [settingId]: value };
      if (legacyId) delete next[legacyId];
      return { ...current, pluginSettings: { ...current.pluginSettings, [plugin]: next } };
    });
  const [savedOnce, setSavedOnce] = useState(false);
  const agentChoices = useAgentChoices(profile);
  const typingAidAttributes = useTypingAidAttributes();
  const { save, saving, saveProblem } = useSaveProfile((profileId) => {
    setSavedOnce(true);
    onSaved(profileId);
  });
  const launchKey = JSON.stringify([harness, environment, prelaunch]);
  const { test, testing, answer } = useProfileTest();
  const testResult = answer?.launch === launchKey ? answer.result : null;
  const { errors } = useMemo(() => parseEnvironment(environment), [environment]);
  const pluginsTabHasRows = usePluginsTabHasRows();
  const shownTabs = editorTabs.filter((each) => each !== "plugins" || pluginsTabHasRows);
  const openTab = shownTabs.includes(tab) ? tab : "launch";
  const unchanged = profile && !differsIn(form, saved, allFields);
  const restartsAgent = profile && differsIn(form, saved, ["environment", "prelaunch"]);
  const models = dropdownChoices(conversations, harness, "model", model, agentChoices);
  const modes = dropdownChoices(conversations, harness, "mode", mode, agentChoices);
  const efforts = dropdownChoices(conversations, harness, "thought_level", effort, agentChoices);
  const offersAChoice = (choices: unknown[]) => choices.length > 1;

  const deleteProfile = () => profile && connection.send({ type: "profile.delete", profileId: profile.id });

  /** What the form holds, as the host takes it: to save, and to test before saving. */
  const draft = (): ProfileDraft => ({
    id: profile?.id,
    name,
    harness,
    environment,
    prelaunch,
    model: model || null,
    mode: mode || null,
    effort: effort || null,
    bypassPermissions,
    askMode,
    ...(harness === "claude" && !idleCompaction && { idleCompaction: false }),
    ...(keepCacheWarm && { keepCacheWarm: true }),
    ...(freeModel && { freeModel: true }),
    color,
    pluginSettings,
    pluginsOff,
  });

  const nameField = (
    <label>
      <span>{words.name}</span>
      <input {...typingAidAttributes} aria-label={words.nameLabel} value={name} placeholder={words.namePlaceholder} onChange={(event) => set({ name: event.target.value })} />
    </label>
  );

  const agentField = !profile && (
    <label>
      <span>{words.agent}</span>
      <select
        aria-label={words.agentLabel}
        value={harness}
        onChange={(event) => {
          const picked = event.target.value as HarnessId;
          set({ harness: picked, model: AGENTS_OWN_CHOICE, mode: AGENTS_OWN_CHOICE, effort: AGENTS_OWN_CHOICE, ...(name === harnessLabels[harness] && { name: harnessLabels[picked] }) });
        }}
      >
        {harnessIds.map((id) => (
          <option key={id} value={id} disabled={!installedAgents.includes(id)}>
            {installedAgents.includes(id) ? harnessLabels[id] : words.notInstalled(harnessLabels[id])}
          </option>
        ))}
      </select>
    </label>
  );

  const actions = (
    <div className="form-actions">
      <button type="submit" disabled={saving || errors.length > 0 || !name.trim() || unchanged}>
        {profile ? words.save : words.create}
      </button>
      <button type="button" data-hint={hints.profileTest} disabled={testing || errors.length > 0} onClick={() => test(draft(), launchKey)}>
        {testing ? words.testing : words.test}
      </button>
      {profile && !isOnlyProfile && (
        <ConfirmButton className="danger" label={words.deleteLabel} armedText={words.deleteArmed} armedHint={hints.deleteProfileArmed} onConfirm={deleteProfile}>
          {words.delete}
        </ConfirmButton>
      )}
      {isOnlyProfile && (
        <span className="only-profile" data-hint={hints.onlyProfile}>
          <button type="button" className="danger" aria-label={words.deleteLabel} disabled>
            {words.delete}
          </button>
        </span>
      )}
      {onMoreOptions && (
        <button type="button" className="link" onClick={onMoreOptions}>
          {words.moreOptions}
        </button>
      )}
      {savedOnce && unchanged && <span className="saved">{words.saved}</span>}
    </div>
  );

  const testPanel = testResult && (
    <div className={`profile-test-result${testResult.ok ? "" : " problem"}`} role={testResult.ok ? "status" : "alert"} aria-label={words.testResultLabel}>
      {testResult.ok ? (
        <>
          <div className="hint">{words.testAnswered((testResult.tookMs / 1000).toFixed(1))}</div>
          {testResult.configOptions.length === 0 ? (
            <div className="hint">{words.testNoSettings}</div>
          ) : (
            <dl>
              {testResult.configOptions.map((option) => (
                <Fragment key={option.id}>
                  <dt>{option.name}</dt>
                  <dd>
                    {option.type === "select" ? (
                      flatSelectOptions(option).map((choice) => (
                        <span
                          key={choice.value}
                          className={choice.value === option.currentValue ? "current" : undefined}
                          aria-label={choice.value === option.currentValue ? `${choice.name} (${words.testCurrent})` : undefined}
                        >
                          {choice.name}
                        </span>
                      ))
                    ) : (
                      <span className="current">{String(option.currentValue)}</span>
                    )}
                  </dd>
                </Fragment>
              ))}
            </dl>
          )}
        </>
      ) : (
        <div>{hostErrorText(testResult)}</div>
      )}
    </div>
  );

  const saveForm = (event: FormEvent) => {
    event.preventDefault();
    save(draft());
  };

  if (onMoreOptions) {
    return (
      <form className="profile-editor" onSubmit={saveForm}>
        {agentField}
        {nameField}
        {testPanel}
        {actions}
      </form>
    );
  }

  const tabId = (each: EditorTab) => `profile-tab-${each}`;
  const panelOf = (each: EditorTab) => ({ role: "tabpanel", "aria-labelledby": tabId(each), hidden: each !== openTab, className: "profile-panel" });

  return (
    <form className="profile-editor" onSubmit={saveForm}>
      <h3 className="profile-heading">
        {profile && <ProfileDot profile={{ ...profile, color }} />}
        {name.trim() || words.newProfileHeading}
        <span className="profile-agent">{harnessLabels[harness]}</span>
      </h3>
      <div className="profile-tabs" role="tablist" aria-label={words.tabsLabel}>
        {shownTabs.map((each) => (
          <button key={each} type="button" role="tab" id={tabId(each)} aria-selected={each === openTab} onClick={() => onTab(each)}>
            {words.tabs[each]}
            {differsIn(form, saved, fieldsOfTab[each]) && <UnsavedMark />}
          </button>
        ))}
      </div>
      <div className="profile-panels">
        <div {...panelOf("launch")}>
          <div className="name-and-colour">
            {nameField}
            <div data-hint={hints.profileColour}>
              <div className="field-label">{words.colour}</div>
              <ColorSwatches label={words.colourLabel} chosen={color} focusChosen={false} onChoose={(chosen) => set({ color: chosen })} />
            </div>
          </div>
          {agentField}
          {profile?.sandboxSignedIn && (
            <div className="profile-sandbox-sign-in">
              <span>{words.sandboxSignedIn}</span>
              <button
                type="button"
                className="link"
                onClick={() => connection.send({ type: "profile.remove-sandbox-sign-in", profileId: profile.id })}
              >
                {words.removeSandboxSignIn}
              </button>
            </div>
          )}
          <div className="field-label">{words.environment}</div>
          <EnvironmentField value={environment} harness={harness} onChange={(value) => set({ environment: value })} startRevealed={!profile || environment !== saved.environment} />
          <div className="hint">
            {environmentFormat.commandHintBefore}
            <code>KEY=$(command)</code>
            {environmentFormat.commandHintAfter}
          </div>
          <details className="environment-format">
            <summary>{words.format}</summary>
            <div className="hint">
              {environmentFormat.onePerLine}
              <code>KEY=value</code>
              {environmentFormat.afterKeyValue}
              <code>KEY=$(command)</code>
              {environmentFormat.toRun}
              <code>$(security find-generic-password -s gateway -w)</code>
              {environmentFormat.orCommand}
              <code>$(op read op://vault/item/token)</code>
              {environmentFormat.afterCommandExample}
              <code>-u KEY</code>
              {environmentFormat.toUnset}
              <code>{environmentFormat.comment}</code>
              {environmentFormat.afterComment}
              <code>claude_env=( … )</code>
              {environmentFormat.afterArray}
              <code>$VAR</code>
              {environmentFormat.notExpanded}
            </div>
          </details>
          <label data-hint={hints.profilePrelaunch}>
            <span>{words.prelaunch}</span>
            <textarea
              {...typingAidAttributes}
              aria-label={words.prelaunch}
              rows={3}
              spellCheck={false}
              placeholder="lsof -ti:8083 >/dev/null || (python3 ~/proxy.py >> ~/proxy.log 2>&1 &)"
              value={prelaunch}
              onChange={(event) => set({ prelaunch: event.target.value })}
            />
          </label>
        </div>
        <div {...panelOf("defaults")}>
          <div className="hint">{words.defaultsIntro}</div>
          {offersAChoice(models) && (
            <label data-hint={hints.profileModel}>
              <span>{words.model}</span>
              <select aria-label={words.modelLabel} value={model} onChange={(event) => set({ model: event.target.value })}>
                {models.map((choice) => (
                  <option key={choice.value} value={choice.value}>
                    {choice.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          {offersAChoice(modes) && (
            <label data-hint={hints.profileMode}>
              <span>{words.mode}</span>
              <select aria-label={words.modeLabel} value={mode} onChange={(event) => set({ mode: event.target.value })}>
                {modes.map((choice) => (
                  <option key={choice.value} value={choice.value}>
                    {choice.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          {offersAChoice(efforts) && (
            <label data-hint={hints.profileEffort}>
              <span>{words.effort}</span>
              <select aria-label={words.effortLabel} value={effort} onChange={(event) => set({ effort: event.target.value })}>
                {efforts.map((choice) => (
                  <option key={choice.value} value={choice.value}>
                    {choice.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label>
            <span>{words.questions}</span>
            <select aria-label={words.questionsLabel} value={askMode} onChange={(event) => set({ askMode: event.target.value as AskMode })}>
              {(Object.keys(t.chat.askMode) as AskMode[]).map((choice) => (
                <option key={choice} value={choice}>
                  {t.chat.askMode[choice]}
                </option>
              ))}
            </select>
          </label>
          <label className="checkbox" data-hint={hints.profileYolo}>
            <input type="checkbox" aria-label={words.yoloLabel} checked={bypassPermissions} onChange={(event) => set({ bypassPermissions: event.target.checked })} />
            <span>{words.yolo}</span>
          </label>
          {harness === "claude" && (
            <label className="checkbox" data-hint={hints.profileIdleCompaction}>
              <input type="checkbox" aria-label={words.idleCompactionLabel} checked={idleCompaction} onChange={(event) => set({ idleCompaction: event.target.checked })} />
              <span>{words.idleCompaction}</span>
            </label>
          )}
          <label className="checkbox" data-hint={harness === "claude" ? hints.profileKeepCacheWarm : hints.profileKeepCacheWarmOther}>
            <input type="checkbox" aria-label={words.keepCacheWarmLabel} checked={keepCacheWarm} onChange={(event) => set({ keepCacheWarm: event.target.checked })} />
            <span>{words.keepCacheWarm}</span>
          </label>
          <label className="checkbox" data-hint={hints.profileFreeModel}>
            <input type="checkbox" aria-label={words.freeModelLabel} checked={freeModel} onChange={(event) => set({ freeModel: event.target.checked })} />
            <span>{words.freeModel}</span>
          </label>
        </div>
        {pluginsTabHasRows && (
          <div {...panelOf("plugins")}>
            <ProfilePluginsTab
              profileId={profile?.id}
              profiles={profiles}
              form={form}
              saved={saved}
              onChooseSetting={choosePluginSetting}
              onPluginsTurned={({ pluginsOff, pluginSettings }) => set({ pluginsOff, pluginSettings })}
              initiallyOpen={openPlugin}
              draft={draft}
            />
          </div>
        )}
      </div>
      <footer className="profile-footer">
        {testPanel}
        {saveProblem && (
          <div className="form-errors" role="alert">
            {saveProblem}
          </div>
        )}
        {errors.length > 0 && (
          <ul className="form-errors">
            {errors.map((error) => (
              <li key={error}>{error}</li>
            ))}
          </ul>
        )}
        {actions}
        {restartsAgent && <div className="hint">{words.restartHint}</div>}
        {inConfigFile && <div className="hint">{t.settings.transfer.inConfigFile}</div>}
      </footer>
    </form>
  );
}

/** With no profile yet, the main pane offers the first: an agent this machine has, named after it, run as it is set up here. */
export function FirstProfile({ installedAgents, conversations }: { installedAgents: HarnessId[]; conversations: Conversation[] }) {
  if (installedAgents.length === 0) {
    return (
      <div className="empty-state">
        <h2>{words.installAgentTitle}</h2>
        <p>{words.installAgentText}</p>
      </div>
    );
  }
  return (
    <div className="empty-state first-profile">
      <h2>{words.firstProfileTitle}</h2>
      <p>{words.firstProfileText}</p>
      <FirstProfileEditor installedAgents={installedAgents} conversations={conversations} />
    </div>
  );
}

/** Agent, name and Create profile; More options opens the rest. */
function FirstProfileEditor({ installedAgents, conversations }: { installedAgents: HarnessId[]; conversations: Conversation[] }) {
  const [namedAfterAgent] = useState(() => blankForm(installedAgents[0], harnessLabels[installedAgents[0]]));
  const [form, setForm] = useState(namedAfterAgent);
  const [tab, setTab] = useState<EditorTab>("launch");
  const [showsEverything, setShowsEverything] = useState(false);
  return (
    <ProfileEditor
      profile={undefined}
      form={form}
      saved={namedAfterAgent}
      onChange={setForm}
      tab={tab}
      onTab={setTab}
      profiles={[]}
      conversations={conversations}
      installedAgents={installedAgents}
      onMoreOptions={showsEverything ? undefined : () => setShowsEverything(true)}
      onSaved={() => {}}
    />
  );
}

export function ProfilesDialog({
  profiles,
  conversations,
  installedAgents,
  configFileProfileIds,
  pluginRow: openedAt,
  guardLeave,
  onClose,
}: {
  profiles: Profile[];
  conversations: Conversation[];
  installedAgents: HarnessId[];
  configFileProfileIds: string[];
  /** The plugin row to open on the profile's Plugins tab, until another profile is picked. */
  pluginRow?: { profileId: string; plugin: string };
  /** Set while there are unsaved edits so another overlay opening asks before dropping them. */
  guardLeave?: MutableRefObject<((leave: () => void) => void) | null>;
  onClose: () => void;
}) {
  const [pluginRow, setPluginRow] = useState(openedAt);
  const [selectedId, setSelectedId] = useState(openedAt?.profileId ?? profiles[0]?.id ?? NEW_PROFILE);
  const [tab, setTab] = useState<EditorTab>(openedAt ? "plugins" : "launch");
  const [drafts, setDrafts] = useState<Record<string, ProfileForm>>({});
  const [pendingLeave, setPendingLeave] = useState<(() => void) | null>(null);
  const selected = profiles.find(({ id }) => id === selectedId);
  const selectedKey = selected?.id ?? NEW_PROFILE;

  const newProfileForm = blankForm(installedAgents[0] ?? "claude", "");
  const savedFormOf = (key: string) => {
    const profile = profiles.find(({ id }) => id === key);
    return profile ? savedForm(profile) : newProfileForm;
  };
  const hasUnsavedEdits = (key: string) => key in drafts && differsIn(drafts[key], savedFormOf(key), allFields);
  const editedProfileNames = [...profiles.filter(({ id }) => hasUnsavedEdits(id)).map(({ name }) => name), ...(hasUnsavedEdits(NEW_PROFILE) ? [words.newProfileHeading] : [])];
  const hasEdits = editedProfileNames.length > 0;

  const select = (key: string) => {
    setSelectedId(key);
    setPluginRow(undefined);
  };
  const changeSelectedForm: ChangeForm = (change) => setDrafts((current) => ({ ...current, [selectedKey]: change(current[selectedKey] ?? savedFormOf(selectedKey)) }));
  const forgetDraftOnceSaved = (profileId: string) => {
    setDrafts(({ [selectedKey]: savedDraft, ...others }) => others);
    setSelectedId(profileId);
  };

  useEffect(() => {
    if (selectedId !== NEW_PROFILE && !selected) setSelectedId(profiles[0]?.id ?? NEW_PROFILE);
  }, [selectedId, selected, profiles]);

  useEffect(() => {
    if (!hasEdits) setPendingLeave(null);
  }, [hasEdits]);

  useEffect(() => {
    if (!guardLeave) return;
    guardLeave.current = hasEdits ? (leave) => setPendingLeave(() => leave) : null;
    return () => {
      guardLeave.current = null;
    };
  }, [guardLeave, hasEdits]);

  useEffect(() => {
    if (!hasEdits) return;
    const warnBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warnBeforeUnload);
    return () => window.removeEventListener("beforeunload", warnBeforeUnload);
  }, [hasEdits]);

  const close = () => (hasEdits ? setPendingLeave(() => onClose) : onClose());
  const discardAndLeave = () => {
    const leave = pendingLeave ?? onClose;
    if (guardLeave) guardLeave.current = null;
    setPendingLeave(null);
    leave();
  };

  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (pendingLeave !== null) setPendingLeave(null);
      else if (hasEdits) setPendingLeave(() => onClose);
      else onClose();
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [onClose, hasEdits, pendingLeave]);

  return (
    <div className="modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && close()}>
      <div className="modal profiles" role="dialog" aria-label={words.title} ref={rememberProfilesSize}>
        <header>
          <h2>{words.title}</h2>
          <button className="icon" title={words.close} aria-label={words.close} onClick={close}>
            ×
          </button>
        </header>
        <p className="hint">{words.dialogHint}</p>
        {pendingLeave !== null && (
          <div className="warning unsaved-on-close" role="alertdialog" aria-label={words.unsaved}>
            <span>{words.unsavedOnClose(editedProfileNames)}</span>
            <button autoFocus onClick={() => setPendingLeave(null)}>
              {words.keepEditing}
            </button>
            <button className="danger" onClick={discardAndLeave}>
              {words.discardAndClose}
            </button>
          </div>
        )}
        <div className="profiles-body">
          <ul className="profile-list">
            {profiles.map((profile) => (
              <li key={profile.id} className={profile.id === selectedId ? "selected" : ""} onClick={() => select(profile.id)}>
                <ProfileDot profile={profile} />
                {profile.name}
                {hasUnsavedEdits(profile.id) && <UnsavedMark />}
                <span className="profile-agent">{harnessLabels[profile.harness]}</span>
              </li>
            ))}
            <li className={selectedId === NEW_PROFILE ? "selected" : ""} onClick={() => select(NEW_PROFILE)}>
              {words.newProfile}
              {hasUnsavedEdits(NEW_PROFILE) && <UnsavedMark />}
            </li>
          </ul>
          <ProfileEditor
            key={selectedKey}
            profile={selected}
            form={drafts[selectedKey] ?? savedFormOf(selectedKey)}
            saved={savedFormOf(selectedKey)}
            onChange={changeSelectedForm}
            tab={tab}
            onTab={setTab}
            profiles={profiles}
            conversations={conversations}
            installedAgents={installedAgents}
            isOnlyProfile={profiles.length === 1 && selected !== undefined}
            inConfigFile={configFileProfileIds.includes(selectedKey)}
            openPlugin={pluginRow?.profileId === selectedKey ? pluginRow.plugin : undefined}
            onSaved={forgetDraftOnceSaved}
          />
        </div>
      </div>
    </div>
  );
}
