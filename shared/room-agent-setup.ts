import type { HarnessId, ProviderKeyValues } from "./model.ts";
import { parseEnvironment, type ProfileEnvironment } from "./profile-environment.ts";
import type { SandboxSetting } from "./sandbox.ts";

/**
 * What a room's Claude Code agents load of the owner's own Claude Code setup, each part on its own: the owner's settings
 * (their settings file with its hooks, their CLAUDE.md, rules, skills and MCP servers), the workspace's settings (its
 * .claude folder, CLAUDE.md files, rules, skills and MCP servers), every MCP server but Mirador's, every hook, and every
 * CLAUDE.md and rule with the owner's memory of the workspace. All off, they start clean.
 */
export interface ClaudeSetup {
  ownSettings: boolean;
  workspaceSettings: boolean;
  mcpServers: boolean;
  hooks: boolean;
  claudeMdAndMemory: boolean;
}

export type ClaudeSetupPart = keyof ClaudeSetup;

export const CLAUDE_SETUP_PARTS: ClaudeSetupPart[] = ["ownSettings", "workspaceSettings", "mcpServers", "hooks", "claudeMdAndMemory"];

export const ALL_OF_CLAUDE_SETUP: ClaudeSetup = { ownSettings: true, workspaceSettings: true, mcpServers: true, hooks: true, claudeMdAndMemory: true };

/** How much of the owner's Claude Code setup the room's agents load: all of it, none of it, or the parts chosen. */
export type ClaudeSetupChoice = "all" | "none" | "parts";

export const CLAUDE_SETUP_CHOICES: ClaudeSetupChoice[] = ["all", "none", "parts"];

export const NONE_OF_CLAUDE_SETUP: ClaudeSetup = { ownSettings: false, workspaceSettings: false, mcpServers: false, hooks: false, claudeMdAndMemory: false };

export function claudeSetupChoiceOf(setup: ClaudeSetup): ClaudeSetupChoice {
  const loaded = CLAUDE_SETUP_PARTS.filter((part) => setup[part]);
  return loaded.length === CLAUDE_SETUP_PARTS.length ? "all" : loaded.length === 0 ? "none" : "parts";
}

/** Every part the value names as on or off, the rest as a new room has them. */
export function claudeSetupIn(value: unknown): ClaudeSetup {
  const named = typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
  return Object.fromEntries(CLAUDE_SETUP_PARTS.map((part) => [part, typeof named[part] === "boolean" ? named[part] : ALL_OF_CLAUDE_SETUP[part]])) as unknown as ClaudeSetup;
}

/** Which of its profile's environment values a room's agent gets, by name, where the owner chose otherwise than the default. */
export type VariablesChosen = Record<string, boolean>;

/** What a room's agent gets of the environment beyond what it needs to run, as the room's owner chose. */
export interface EnvironmentChoices {
  variables: VariablesChosen;
  wholeHostEnvironment: boolean;
}

export const NO_ENVIRONMENT_CHOICES: EnvironmentChoices = { variables: {}, wholeHostEnvironment: false };

/** A name a profile's environment can set: the host takes no other as a choice. */
export const isVariableName = (name: unknown): name is string => typeof name === "string" && /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) && name.length <= 200;

const chosenFor = (chosen: VariablesChosen, name: string): boolean | undefined => (Object.hasOwn(chosen, name) ? chosen[name] : undefined);

/** How Claude Code reads a switch such as CLAUDE_CODE_USE_BEDROCK. */
export const switchedOn = (value: string | undefined) => ["1", "true", "yes", "on"].includes((value ?? "").trim().toLowerCase());

const MODEL_PROVIDERS = ["ANTHROPIC_", "OPENAI_", "AZURE_OPENAI_", "GEMINI_", "GOOGLE_GENERATIVE_AI_", "OPENROUTER_", "GROQ_", "MISTRAL_", "DEEPSEEK_", "XAI_", "CEREBRAS_", "OLLAMA_"];

/** Whether a variable is one of a model provider's own, such as its key, as pi and opencode read them. */
export const isModelProviderVariable = (name: string) => MODEL_PROVIDERS.some((prefix) => name.startsWith(prefix));
const BEDROCK = ["AWS_REGION", "AWS_PROFILE", "AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_SESSION_TOKEN", "AWS_BEARER_TOKEN_BEDROCK"];
const VERTEX = ["CLOUD_ML_REGION", "VERTEX_REGION_", "GOOGLE_APPLICATION_CREDENTIALS", "GOOGLE_CLOUD_PROJECT"];
const CLAUDE_CODE_SETTINGS = ["ENABLE_TOOL_SEARCH", "DISABLE_", "MAX_THINKING_TOKENS", "MAX_MCP_OUTPUT_TOKENS", "MCP_TIMEOUT", "MCP_TOOL_TIMEOUT", "BASH_DEFAULT_TIMEOUT_MS", "BASH_MAX_TIMEOUT_MS", "BASH_MAX_OUTPUT_LENGTH", "USE_BUILTIN_RIPGREP"];

/**
 * Where an agent finds its programs and keeps its settings and sign-in. A profile that names one always gives it: kept
 * from the agent, it would fall back to the owner's own folder.
 */
const LOCATIONS = ["PATH", "HOME", "CLAUDE_CONFIG_DIR", "CODEX_HOME", "COPILOT_HOME", "DSH_HOME", "DSH_AGENTS_HOME", "PI_CODING_AGENT_DIR", "OPENCODE_CONFIG", "OPENCODE_CONFIG_DIR", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME", "VIBE_HOME"];

/** What every program on this computer expects to find, on Windows in any case: who and where the user is, their language and terminal. */
const BASICS_OF_THIS_COMPUTER = [
  ...["PATH", "HOME", "USER", "LOGNAME", "SHELL", "TMPDIR", "LANG", "LC_", "TERM"],
  ...["SYSTEMROOT", "SYSTEMDRIVE", "WINDIR", "COMSPEC", "PATHEXT", "USERPROFILE", "USERNAME", "APPDATA", "LOCALAPPDATA", "TEMP", "TMP"],
];

/** Claude Code reaches Bedrock and Vertex with their own sign-ins, when its environment turns them on. */
const claudeCloudSignIns = (environment: Record<string, string>) => [
  ...(switchedOn(environment.CLAUDE_CODE_USE_BEDROCK) ? BEDROCK : []),
  ...(switchedOn(environment.CLAUDE_CODE_USE_VERTEX) ? VERTEX : []),
];

/**
 * The variables each agent kind reads for its program, settings, model and sign-in: names, and beginnings of
 * names where they end in `_`.
 */
const agentsOwnVariables: Record<HarnessId, (environment: Record<string, string>) => string[]> = {
  claude: (environment) => ["ANTHROPIC_", "CLAUDE_", ...CLAUDE_CODE_SETTINGS, ...claudeCloudSignIns(environment)],
  opencode: () => ["OPENCODE_", "XDG_", ...MODEL_PROVIDERS],
  pi: () => ["PI_", ...MODEL_PROVIDERS],
  codex: () => ["CODEX_", "OPENAI_"],
  copilot: () => ["COPILOT_", "GH_TOKEN", "GITHUB_TOKEN"],
  antigravity: () => [
    "AGY_",
    "GEMINI_API_KEY",
    "GOOGLE_GEMINI_",
    "GOOGLE_CLOUD_PROJECT",
    "GOOGLE_CLOUD_LOCATION",
    "GOOGLE_CLOUD_QUOTA_PROJECT",
    "GOOGLE_APPLICATION_CREDENTIALS",
  ],
  vibe: () => ["VIBE_", "MISTRAL_"],
  deepseek: () => ["DSH_", ...MODEL_PROVIDERS],
};

const named = (name: string, by: string) => (by.endsWith("_") ? name.startsWith(by) : name === by);

/** Named like those an agent reads, yet no agent runs on them: a key that manages a whole account, and what tells another program's session. */
const NO_AGENT_RUNS_ON = [/_ADMIN_(API_)?KEY$/, /^CODEX_COMPANION_/];

const readByItsKind = (harness: HarnessId, name: string, environment: Record<string, string>) =>
  agentsOwnVariables[harness](environment).some((by) => named(name, by)) && !NO_AGENT_RUNS_ON.some((pattern) => pattern.test(name));

const basicOfThisComputer = (name: string) => BASICS_OF_THIS_COMPUTER.some((by) => named(name.toUpperCase(), by));

/** Of a computer's environment, only what every program on it expects to find. */
export const basicEnvironment = (environment: Record<string, string>) => Object.fromEntries(Object.entries(environment).filter(([name]) => basicOfThisComputer(name)));

export const alwaysGiven = (name: string) => LOCATIONS.includes(name);

/** A room's agent as the room gives it values: its kind, and the values its own config takes its model's key and headers from, by name. */
export interface RoomAgentKind {
  harness: HarnessId;
  keyValues: readonly string[];
  /** Key-value names of `keyValues` that exist in the host's environment, so Agents settings list them even when absent from the profile. */
  hostKeyValues?: readonly string[];
}

export const NO_PROVIDER_KEY_VALUES: ProviderKeyValues = { byProvider: {}, profilesProvider: null };

/** The provider of a model named as pi names its models, `provider/id`; null for one named without it. */
export function providerOfModel(model: string | null) {
  const [provider, ...id] = (model?.trim() ?? "").split("/");
  return provider && id.length > 0 ? provider : null;
}

/**
 * A room's agent as the room gives it values, on its model: the one the room chose for it, else its profile's. Of what
 * its own config reads, it gets by default only the key values of that model's provider; none where its host named
 * none, as a host older than the page doesn't.
 */
export function roomAgentKind(harness: HarnessId, roomModel: string | null, { byProvider, profilesProvider, inHostEnvironment }: ProviderKeyValues = NO_PROVIDER_KEY_VALUES): RoomAgentKind {
  const provider = providerOfModel(roomModel) ?? profilesProvider;
  const keyValues = provider !== null && Object.hasOwn(byProvider, provider) ? byProvider[provider]! : [];
  const hostKeyValues = inHostEnvironment ? keyValues.filter((name) => inHostEnvironment.includes(name)) : [];
  return hostKeyValues.length > 0 ? { harness, keyValues, hostKeyValues } : { harness, keyValues };
}

/** Whether a room's agent gets one of its profile's values unless the owner chooses otherwise: the basics, what its kind reads to run, and its models' keys. */
export function givenByDefault({ harness, keyValues }: RoomAgentKind, name: string, environment: ProfileEnvironment) {
  return alwaysGiven(name) || basicOfThisComputer(name) || readByItsKind(harness, name, environment.set) || keyValues.includes(name);
}

const givenInRoom = (kind: RoomAgentKind, name: string, environment: ProfileEnvironment, chosen: VariablesChosen) =>
  alwaysGiven(name) || (chosenFor(chosen, name) ?? givenByDefault(kind, name, environment));

export interface ProfileVariable {
  name: string;
  given: boolean;
  /** Always given, as `alwaysGiven` says. */
  fixed: boolean;
}

/** The values the profile's environment sets, after them those a command prints, and any host-only key values the agent's model reads, each with whether the room's agent gets it. */
export function profileVariablesInRoom(kind: RoomAgentKind, environmentText: string, chosen: VariablesChosen): ProfileVariable[] {
  const environment = parseEnvironment(environmentText);
  const fromProfile = Object.keys({ ...environment.set, ...environment.commands });
  const fromHost = (kind.hostKeyValues ?? []).filter((name) => !fromProfile.includes(name) && !environment.unset.includes(name));
  return [...fromProfile, ...fromHost].map((name) => ({ name, given: givenInRoom(kind, name, environment, chosen), fixed: alwaysGiven(name) }));
}

const givenNames = (kind: RoomAgentKind, environmentText: string, chosen: VariablesChosen) =>
  profileVariablesInRoom(kind, environmentText, chosen).flatMap(({ name, given }) => (given ? [name] : []));

/**
 * Whether a room's agent, moved from one model to another, gets other values of its profile, as a pi agent does on
 * another provider's model: its session was started under the values it got, so it starts afresh.
 */
export function modelChangeChangesValuesGiven(
  { harness, environment, providerKeyValues }: { harness: HarnessId; environment: string; providerKeyValues?: ProviderKeyValues },
  chosen: VariablesChosen,
  from: string | null,
  to: string | null,
) {
  const givenOn = (model: string | null) => givenNames(roomAgentKind(harness, model, providerKeyValues), environment, chosen);
  return JSON.stringify(givenOn(from)) !== JSON.stringify(givenOn(to));
}

/** Windows reads a name in any case, so a name withheld in one case is withheld in all of them, wherever the host runs. */
const without = (environment: Record<string, string>, withheld: string[]) => {
  const withheldInAnyCase = new Set(withheld.map((name) => name.toUpperCase()));
  return Object.fromEntries(Object.entries(environment).filter(([name]) => !withheldInAnyCase.has(name.toUpperCase())));
};

/**
 * A room's agent's process environment. Of the profile's values, those it is given; every other name the profile sets or
 * unsets stays unset, so the host's value of it never stands in for the profile's. Of the host's environment, the basics
 * every program expects and what its kind reads to run, or, where the owner turned that on, all of it.
 */
export function environmentInRoom(kind: RoomAgentKind, host: Record<string, string>, profile: ProfileEnvironment, { variables, wholeHostEnvironment }: EnvironmentChoices): Record<string, string> {
  const { harness, keyValues } = kind;
  const given = Object.fromEntries(Object.entries(profile.set).filter(([name]) => givenInRoom(kind, name, profile, variables)));
  const withheld = [
    ...profile.unset,
    ...Object.keys({ ...profile.set, ...profile.commands }).filter((name) => !Object.hasOwn(given, name)),
    ...keyValues.filter((name) => chosenFor(variables, name) === false),
  ];
  const hostLeft = without(host, withheld);
  const reaching = { ...hostLeft, ...given };
  const fromHost = wholeHostEnvironment
    ? hostLeft
    : Object.fromEntries(Object.entries(hostLeft).filter(([name]) => basicOfThisComputer(name) || readByItsKind(harness, name, reaching) || keyValues.includes(name)));
  return { ...fromHost, ...given };
}

/** What a room's agent session was started under: a session started under anything else is not taken up again. */
export function roomSetupFingerprint(
  kind: RoomAgentKind,
  environmentText: string,
  { variables, wholeHostEnvironment }: EnvironmentChoices,
  claudeSetup: ClaudeSetup,
  sandbox: SandboxSetting,
  plugins: string[] = [],
) {
  const given = givenNames(kind, environmentText, variables);
  const loaded = kind.harness === "claude" ? CLAUDE_SETUP_PARTS.filter((part) => claudeSetup[part]) : [];
  return JSON.stringify({
    given: given.toSorted(),
    wholeHostEnvironment,
    loaded,
    ...(sandbox.on && { sandbox: sandbox.workFreely ? "works-freely" : "preset" }),
    ...(plugins.length > 0 && { plugins: [...plugins].sort() }),
  });
}

/** Whether a change of what a room's agent gets leaves it with less: then its turn under way stops at once. */
export const narrows = (before: boolean, after: boolean) => before && !after;

export const narrowsClaudeSetup = (before: ClaudeSetup, after: ClaudeSetup) => CLAUDE_SETUP_PARTS.some((part) => narrows(before[part], after[part]));

/**
 * The agents whose room sessions the host can't hold to asking on this computer: Codex reads any file in its read-only
 * mode without asking, opencode and pi may run tools without asking, and Copilot, Vibe and DeepSeek Harness have no
 * per-read asking lockdown on this computer. Claude Code and Antigravity ask Mirador before every local read, edit,
 * command, and URL fetch.
 */
const UNCONFINED_IN_ROOMS: HarnessId[] = ["codex", "opencode", "pi", "copilot", "vibe", "deepseek"];

export const heldToAskingInRooms = (harness: HarnessId) => !UNCONFINED_IN_ROOMS.includes(harness);
