import { RequestError, type ContentBlock, type SystemPrompt } from "@agentclientprotocol/sdk/unstable";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { HostProblemError } from "../../shared/host-problems.ts";
import type { UpdatableHarness } from "../../shared/agent-updates.ts";
import { harnessIds, harnessLabels, type CanvasUse, type HarnessId, type Profile } from "../../shared/model.ts";
import { canvasInstructions, canvasPluginInstructions, canvasUseGuidance, NO_CANVAS_PLUGINS, titleGuidance, type CanvasPluginGuidance } from "../canvas/guidance.ts";
import { PRE_ALLOWED_CANVAS_TOOLS, ROOM_CANVAS_TOOLS, ROOMS_WORKSPACE_CANVAS_TOOLS } from "../canvas/tool-names.ts";
import { antigravityJobWaitGuidance, jobWaitGuidance } from "../job-waits.ts";
import { sandboxGuidance, type SessionInSandbox } from "../sandbox/agent-guidance.ts";
import { sessionProxyEnvironment } from "../sandbox/agent-environment.ts";
import { applyEnvironment, parseEnvironment, type ProfileEnvironment } from "../../shared/profile-environment.ts";
import { ALL_OF_CLAUDE_SETUP, NONE_OF_CLAUDE_SETUP, type ClaudeSetup } from "../../shared/room-agent-setup.ts";
import { commandValues, readCommandValues, readMissingCommandValues } from "./environment-commands.ts";
import { claudeCommand, claudeProgramMissing, findClaudeProgram, isClaudeScript, isWindowsBatchFile, refuseTooOldClaudeCode, resolveClaudeProgram, scriptInWindowsShim } from "./claude-program.ts";
import { NO_PROTECTIONS, SETTING_SOURCES, type ClaudeProtections, type SettingSource } from "./claude-protections.ts";
import { findAntigravity } from "./antigravity-program.ts";
import { findCopilot } from "./copilot-program.ts";
import { findVibeAcp } from "./vibe-program.ts";
import { findDeepseek, runDeepseekCommand } from "./deepseek-program.ts";
import { CODEX_ROOMS_WORKSPACE_SYSTEM_PROMPT } from "./rooms-workspace-codex.ts";
import { agentEnvironment } from "./environment.ts";
import type { HarnessSpec } from "./harness.ts";
import { commandShell, powershellInvocation } from "../command-shell.ts";
import { currentPath, hostEnvironment } from "../current-path.ts";

const claudeAgentEntry = join(
  dirname(Bun.resolveSync("@agentclientprotocol/claude-agent-acp/package.json", import.meta.dir)),
  "dist/index.js",
);

/** Where opencode's installers put it, for hosts started without a login shell's PATH (e.g. by launchd). */
const opencodeInstallDirectories = ["/opt/homebrew/bin", "/usr/local/bin", join(homedir(), ".opencode", "bin")];

export const findOpencode = (path = currentPath()) => Bun.which("opencode", { PATH: path }) ?? Bun.which("opencode", { PATH: opencodeInstallDirectories.join(delimiter) });

/**
 * pi-acp is the ACP side of pi: it starts one `pi --mode rpc` per session. Looked up when pi starts, so a checkout whose
 * packages predate it still runs the other agents.
 */
const piAcpEntry = () => join(dirname(Bun.resolveSync("pi-acp/package.json", import.meta.dir)), "dist/index.js");

const findPi = (path = currentPath()) => Bun.which("pi", { PATH: path });

/** Where Codex's installers put it, for hosts started without a login shell's PATH (e.g. by launchd). */
const codexInstallDirectories = ["/opt/homebrew/bin", "/usr/local/bin", join(homedir(), ".local", "bin")];

const findCodex = (path = currentPath()) => Bun.which("codex", { PATH: path }) ?? Bun.which("codex", { PATH: codexInstallDirectories.join(delimiter) });

/** Looked up when Codex starts, as pi-acp is. */
const codexAcpEntry = () => join(dirname(Bun.resolveSync("@agentclientprotocol/codex-acp/package.json", import.meta.dir)), "dist/index.js");

function opencodeCommand(environment?: Record<string, string>): string[] {
  const executable = findOpencode(environment?.PATH);
  if (!executable) throw new HostProblemError({ code: "opencode-not-installed" });
  return [executable, "acp"];
}

function vibeCommand(environment: Record<string, string>): string[] {
  const executable = environment.VIBE_ACP_PATH || findVibeAcp(environment.PATH);
  if (!executable) throw new HostProblemError({ code: "vibe-not-installed" });
  return [executable];
}

/** Copilot asks permission for MCP tools, so the canvas tools that only show things in Mirador are allowed up front, as Claude Code's allowedTools are. */
const copilotCommand = (environment: Record<string, string>): string[] => [
  environment.COPILOT_PATH!,
  "--acp",
  "--allow-all-mcp-server-instructions",
  ...PRE_ALLOWED_CANVAS_TOOLS.flatMap((tool) => ["--allow-tool", `${CANVAS_SERVER_NAME}(${tool})`]),
];

/** The agents this machine has a program for. */
export function installedHarnesses(claudeProgramSetting: string): HarnessId[] {
  const programOf: Record<HarnessId, () => string | null> = {
    claude: () => findClaudeProgram(claudeProgramSetting),
    opencode: findOpencode,
    pi: () => findPi(),
    codex: () => findCodex(),
    copilot: () => findCopilot(currentPath()),
    antigravity: () => findAntigravity(currentPath()),
    vibe: () => findVibeAcp(currentPath()),
    deepseek: () => findDeepseek(currentPath()),
  };
  return harnessIds.filter((harness) => programOf[harness]() !== null);
}

const commandFor: Record<HarnessId, (environment: Record<string, string>) => string[]> = {
  claude: () => [process.execPath, claudeAgentEntry],
  opencode: opencodeCommand,
  pi: () => [process.execPath, piAcpEntry()],
  codex: () => [process.execPath, codexAcpEntry()],
  copilot: copilotCommand,
  antigravity: (environment) => [environment.AGY_PATH!, "acp"],
  vibe: vibeCommand,
  deepseek: (environment) => [environment.DSH_PATH!, "--profile", "acp"],
};

const AUTH_REQUIRED_CODE = RequestError.authRequired().code;
const INVALID_PARAMS_CODE = RequestError.invalidParams().code;

/** Vibe's answer to a request about a session not open in its process. */
export const isVibeSessionNotOpen = (error: unknown, sessionId: string) =>
  typeof error === "object" &&
  error !== null &&
  (error as { code?: unknown }).code === INVALID_PARAMS_CODE &&
  (error as { data?: { session_id?: unknown } }).data?.session_id === sessionId;

/** The agent refuses prompts until the user signs in again. */
export const isAuthRequiredError = (error: unknown) =>
  typeof error === "object" && error !== null && (error as { code?: unknown }).code === AUTH_REQUIRED_CODE;

const DEEPSEEK_AUTH_ERROR =
  /Sign in to DeepSeek to use the account provider|llm-deepseek: no API key for provider route|the API key resolved from \S+ is |ACCOUNT_SIGN_IN_REQUIRED|ACCOUNT_TOKEN_INVALID|MISSING_CREDENTIAL|\bstatus(?:\s+code)?\s*401\b|\bHTTP\s*401\b|\bAuthentication Fails\b/i;

/** Whether a DeepSeek Harness prompt failure indicates missing or rejected credentials (dsh-acp advertises no authMethods). */
export const isDeepseekAuthError = (message: string) => DEEPSEEK_AUTH_ERROR.test(message);

/**
 * Refuses to spawn `dsh` when its launcher exits 0 with no output — the silent failure mode on Node < 24,
 * where `import.meta.main` in `dsh`'s `lib/bin.js` is undefined.
 */
export async function refuseUnrunnableDeepseek(environment: Record<string, string>) {
  const program = environment.DSH_PATH;
  if (!program) return;
  const { status, stdout, stderr } = await runDeepseekCommand(program, ["--version"], environment, 10_000);
  if (status !== 0 || stdout.trim() !== "" || stderr.trim() !== "") return;
  const nodeRun = await runDeepseekCommand("node", ["--version"], environment, 5_000);
  const version = nodeRun.status === 0 ? nodeRun.stdout.trim().split("\n")[0] || undefined : undefined;
  throw new HostProblemError({ code: "deepseek-needs-newer-node", ...(version && { version }) });
}

/**
 * Each harness's own sign-in, run by the program the agent runs, so it signs in that installation. Codex's browser
 * sign-in finishes on the host's localhost, which a browser on another machine can't reach; from there it signs in with
 * a code instead.
 */
const loginCommandFor: Record<HarnessId, (environment: Record<string, string>, pageOnHost: boolean) => string[]> = {
  claude: (environment) => claudeCommand(environment.CLAUDE_CODE_EXECUTABLE!, "auth", "login"),
  opencode: (environment) => [opencodeCommand(environment)[0]!, "auth", "login"],
  pi: (environment) => [environment.PI_ACP_PI_COMMAND!],
  codex: (environment, pageOnHost) => [environment.CODEX_PATH!, "login", ...(pageOnHost ? [] : ["--device-auth"])],
  copilot: (environment) => [environment.COPILOT_PATH!, "login"],
  antigravity: (environment) => [environment.AGY_PATH!],
  vibe: (environment) => [...vibeCommand(environment), "--setup"],
  deepseek: (environment, pageOnHost) => [environment.DSH_PATH!, "web", ...(pageOnHost ? [] : ["--no-open"])],
};

/** The program of its own the agent runs, which its version and updater are of; opencode is its agent process itself. */
export function agentProgramOf({ id, command, environment }: Pick<HarnessSpec, "id" | "command" | "environment">): string | null {
  const programOf: Record<HarnessId, () => string | undefined> = {
    claude: () => environment.CLAUDE_CODE_EXECUTABLE,
    opencode: () => command?.[0],
    pi: () => environment.PI_ACP_PI_COMMAND,
    codex: () => environment.CODEX_PATH,
    copilot: () => environment.COPILOT_PATH,
    antigravity: () => environment.AGY_PATH,
    vibe: () => environment.VIBE_ACP_PATH || command?.[0],
    deepseek: () => environment.DSH_PATH,
  };
  return programOf[id]() || null;
}

const updateSubcommandOf: Record<UpdatableHarness, string> = { claude: "update", codex: "update", opencode: "upgrade", pi: "update", antigravity: "update" };

/** The agent's own updater, which installs its newer release the way the program was installed. */
export const agentUpdateCommand = (harness: UpdatableHarness, program: string): string[] =>
  harness === "claude" ? claudeCommand(program, updateSubcommandOf.claude) : [program, updateSubcommandOf[harness]];

/**
 * The updater as a terminal tab runs it, through the shell, which on Windows also runs the .cmd npm installs; it exits
 * with the updater's status.
 */
export function agentUpdateInTerminal(harness: UpdatableHarness, program: string, shell: ReturnType<typeof commandShell>): string[] {
  const update = agentUpdateCommand(harness, program);
  if (shell.kind === "powershell") return [shell.program, "-NoLogo", "-NoProfile", "-Command", `${powershellInvocation(update)}\nexit $LASTEXITCODE`];
  return [shell.program, "-c", '"$@"', "mirador-update", ...update];
}

const powershellKeepOpenOnFailure = (command: string[]) =>
  [
    powershellInvocation(command),
    "if ($?) { exit 0 }",
    "$status = if ($LASTEXITCODE) { $LASTEXITCODE } else { 1 }",
    'Write-Host -NoNewline "`nSigning in ended with status $status. Press Enter to close this tab."',
    "[void][Console]::ReadLine()",
    "exit $status",
  ].join("\n");

/**
 * A failed sign-in keeps its tab open until Enter, so its output can be read; one that worked closes it. The command
 * comes in as arguments, so nothing in it is quoted for the shell.
 */
export const loginCommand = (harness: HarnessId, environment: Record<string, string>, shell = commandShell(() => "/bin/sh", environment), pageOnHost = true): string[] =>
  signInKeptOpenOnFailure(loginCommandFor[harness](environment, pageOnHost), shell);

/** A sign-in run in a terminal tab, which stays open where it fails, so what went wrong stays to read. */
export function signInKeptOpenOnFailure(signIn: string[], shell: ReturnType<typeof commandShell>): string[] {
  if (shell.kind === "powershell") return [shell.program, "-NoLogo", "-NoProfile", "-Command", powershellKeepOpenOnFailure(signIn)];
  const keepOpenOnFailure = '"$@" && exit 0; status=$?; printf "\\nSigning in ended with status %s. Press Enter to close this tab." "$status"; read -r _; exit "$status"';
  return [shell.program, "-c", keepOpenOnFailure, "mirador-login", ...signIn];
}

const slug = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/**
 * The profile's environment goes on the agent process itself, not on the session:
 * claude-agent-acp picks a session's model from its own ANTHROPIC_MODEL, and opencode
 * reads its configuration (OPENCODE_CONFIG_CONTENT, XDG_CONFIG_HOME, ...) at startup.
 */
export function harnessSpec(profile: Profile, claudeProgramSetting: string, given = allOfIt): HarnessSpec {
  const { harness } = profile;
  const environment = launchEnvironment(harness, profile, claudeProgramSetting, given);
  return {
    id: harness,
    command: commandFor[harness](environment),
    startsOneAtATime: harness === "opencode" || harness === "codex",
    label: `${harnessLabels[harness]} (${profile.name})`,
    logName: `${harness}-${slug(profile.name) || "profile"}-${profile.id.slice(0, 8)}`,
    environment,
    ...(hasCommandValues(profile) && {
      readEnvironment: async (signal) => {
        await readCommandValues(profile, profileEnvironment(profile), signal);
        return launchEnvironment(harness, profile, claudeProgramSetting, given);
      },
    }),
    prelaunch: profile.prelaunch,
    ...(harness === "claude" && { checkProgram: refuseTooOldClaudeCode, classifierNotedTools: CLASSIFIER_NOTED_TOOLS }),
    ...(harness === "deepseek" && { checkProgram: refuseUnrunnableDeepseek }),
  };
}

/** The agent started with its environment changed, also as read again when it starts. */
export const withEnvironment = (spec: HarnessSpec, changed: (environment: Record<string, string>) => Record<string, string>): HarnessSpec => {
  const { readEnvironment } = spec;
  return {
    ...spec,
    environment: changed(spec.environment),
    ...(readEnvironment && { readEnvironment: async (signal) => changed(await readEnvironment(signal)) }),
  };
};

const hasCommandValues = ({ environment }: Profile) => Object.keys(parseEnvironment(environment).commands).length > 0;

export const CANVAS_SERVER_NAME = "canvas";

/** The canvas tools whose result can carry the user's own decision, which Claude Code's auto mode classifier hears of from the host. */
const CLASSIFIER_NOTED_TOOLS = [`mcp__${CANVAS_SERVER_NAME}__ask`];

export const opencodeCanvasPlugin = { package: join(import.meta.dir, "opencode-canvas-plugin"), options: { server: CANVAS_SERVER_NAME } };

/**
 * opencode 2 loads the plugin that gives the agent the canvas tools themselves, after the profile's own plugins; opencode 1
 * ignores `plugins`. A configuration that is not plain JSON, such as JSONC with comments, stays as it is, and the agent
 * reaches the canvas tools through Code Mode.
 */
function withCanvasToolsPlugin(environment: Record<string, string>): Record<string, string> {
  const config: unknown = (() => {
    try {
      return JSON.parse(environment.OPENCODE_CONFIG_CONTENT ?? "{}");
    } catch {
      return null;
    }
  })();
  if (typeof config !== "object" || config === null || Array.isArray(config)) return environment;
  const { plugins = [] } = config as { plugins?: unknown };
  if (!Array.isArray(plugins)) return environment;
  return { ...environment, OPENCODE_CONFIG_CONTENT: JSON.stringify({ ...config, plugins: [...plugins, opencodeCanvasPlugin] }) };
}

/**
 * git status locks the index to save what it learned about the files. pi kills a command with SIGKILL on a timeout or a
 * cancel, which leaves the lock behind and stops the owner's own git add and commit.
 */
const GIT_STATUS_WITHOUT_LOCK = { GIT_OPTIONAL_LOCKS: "0" };

/** When Claude Code runs as a .js script (as npm installs it on Windows), the SDK launches it with `bun` from PATH; ensure Mirador's own Bun is reachable even in a packaged app. */
function withBunOnPath(environment: Record<string, string>): Record<string, string> {
  if (Bun.which("bun", { PATH: environment.PATH })) return environment;
  const bunDir = dirname(process.execPath);
  const path = environment.PATH ? `${environment.PATH}${delimiter}${bunDir}` : bunDir;
  return { ...environment, PATH: path };
}

/**
 * The agent's environment, with the profile's on top. claude-agent-acp runs the Claude Code in CLAUDE_CODE_EXECUTABLE
 * rather than the copy its SDK bundles; a profile may name its own.
 */
export function launchEnvironment(harness: HarnessId, profile: Profile | null, claudeProgramSetting: string, given = allOfIt): Record<string, string> {
  const environment: Record<string, string> = { ...GIT_STATUS_WITHOUT_LOCK, ...profileEnvironment(profile, given) };
  if (harness === "vibe") return environment;
  if (harness === "opencode") return withCanvasToolsPlugin(environment);
  if (harness === "pi") return piAcpEnvironment(environment);
  if (harness === "codex") return codexAcpEnvironment(environment);
  if (harness === "copilot") return copilotEnvironment(environment);
  if (harness === "antigravity") return antigravityEnvironment(environment);
  if (harness === "deepseek") return deepseekEnvironment(environment);
  if (environment.CLAUDE_CODE_EXECUTABLE) {
    const executable = environment.CLAUDE_CODE_EXECUTABLE;
    if (isWindowsBatchFile(executable)) {
      const script = scriptInWindowsShim(executable);
      if (!script) throw new HostProblemError({ code: "claude-program-batch-file", program: executable });
      return withBunOnPath({ ...environment, CLAUDE_CODE_EXECUTABLE: script });
    }
    return isClaudeScript(executable) ? withBunOnPath(environment) : environment;
  }
  const { program, unsupportedBatchFile } = resolveClaudeProgram(claudeProgramSetting, environment.PATH);
  if (!program) throw new HostProblemError(claudeProgramMissing(claudeProgramSetting, process.platform, unsupportedBatchFile));
  const next = { ...environment, CLAUDE_CODE_EXECUTABLE: program };
  return isClaudeScript(program) ? withBunOnPath(next) : next;
}

/**
 * pi-acp runs the pi in PI_ACP_PI_COMMAND, rather than whichever its own PATH finds, and keeps its startup notes (pi's
 * version, every skill) out of the conversation. A profile may set either itself. Mirador's patch leaves the check for a
 * newer pi to the host, which makes it without holding up the session (host/pi-updates.ts).
 */
function piAcpEnvironment(profileEnvironment: Record<string, string>): Record<string, string> {
  const environment: Record<string, string> = { PI_ACP_QUIET_STARTUP: "true", ...profileEnvironment, PI_ACP_UPDATE_CHECK: "off" };
  if (environment.PI_ACP_PI_COMMAND) return environment;
  const program = findPi(environment.PATH);
  if (!program) throw new HostProblemError({ code: "pi-not-installed" });
  return { ...environment, PI_ACP_PI_COMMAND: program };
}

/** codex-acp runs the Codex in CODEX_PATH, else the one its package bundles: Mirador runs the user's, as it does Claude Code. */
function codexAcpEnvironment(environment: Record<string, string>): Record<string, string> {
  if (environment.CODEX_PATH) return environment;
  const program = findCodex(environment.PATH);
  if (!program) throw new HostProblemError({ code: "codex-not-installed" });
  return { ...environment, CODEX_PATH: program };
}

/** Copilot runs the program in COPILOT_PATH, else the Copilot on the profile's PATH, as Codex does CODEX_PATH. */
function copilotEnvironment(environment: Record<string, string>): Record<string, string> {
  if (environment.COPILOT_PATH) return environment;
  const program = findCopilot(environment.PATH);
  if (!program) throw new HostProblemError({ code: "copilot-not-installed" });
  return { ...environment, COPILOT_PATH: program };
}

/** Antigravity runs the `agy` in AGY_PATH, else the one on the profile's PATH, as Copilot does COPILOT_PATH. */
function antigravityEnvironment(environment: Record<string, string>): Record<string, string> {
  if (environment.AGY_PATH) return environment;
  const program = findAntigravity(environment.PATH);
  if (!program) throw new HostProblemError({ code: "antigravity-not-installed" });
  return { ...environment, AGY_PATH: program };
}

/** DeepSeek Harness runs the `dsh` in DSH_PATH, else the one on the profile's PATH, as Antigravity does AGY_PATH. */
function deepseekEnvironment(environment: Record<string, string>): Record<string, string> {
  if (environment.DSH_PATH) return environment;
  const program = findDeepseek(environment.PATH);
  if (!program) throw new HostProblemError({ code: "deepseek-not-installed" });
  return { ...environment, DSH_PATH: program };
}

/** An agent process's environment of the host's and its profile's: the profile's on top of all the host's, or only what a room gives its agent. */
export type EnvironmentGiven = (host: Record<string, string>, profile: ProfileEnvironment) => Record<string, string>;

const allOfIt: EnvironmentGiven = applyEnvironment;

/** The profile's environment, once each command that gives a value of it has run since Mirador started. */
export async function profileEnvironmentOnceRead(profile: Profile | null): Promise<Record<string, string>> {
  if (profile) await readMissingCommandValues(profile, () => profileEnvironment(profile));
  return profileEnvironment(profile);
}

/** The profile's environment, with what its commands last printed; a command that has not run since Mirador started gives nothing yet. */
export function profileEnvironment(profile: Profile | null, given = allOfIt): Record<string, string> {
  if (!profile) return agentEnvironment(hostEnvironment());
  const environment = parseEnvironment(profile.environment);
  if (environment.errors.length > 0) {
    throw new HostProblemError({ code: "profile-environment-invalid", profile: profile.name, errors: environment.errors.join("; ") });
  }
  return given(agentEnvironment(hostEnvironment()), { ...environment, set: { ...environment.set, ...commandValues(profile) } });
}

/** The names the profile's agent will have once it starts: a command that has not run since Mirador started stands in for what it will print. */
export function profileEnvironmentToCome(profile: Profile, given = allOfIt): Record<string, string> {
  return profileEnvironment(profile, (host, environment) => given(host, { ...environment, set: { ...environment.commands, ...environment.set } }));
}

/** The variables a session in a sandbox runs its commands with; none where it works on this computer. */
const sandboxSessionEnvironment = (sandbox: SessionInSandbox | null) => (sandbox ? sessionProxyEnvironment(sandbox.conversationId) : {});

/**
 * opencode needs nothing: it offers no question tool over ACP, puts the canvas server's own instructions in its prompt,
 * and the user's own opencode permission settings apply unchanged. An agent in a room hears of no canvas tool but the
 * room's.
 */
export function sessionMeta(
  harness: HarnessId,
  canvasUse: CanvasUse,
  {
    canvasAssetsOrigin,
    withoutUserSettings = false,
    canvasPlugins = NO_CANVAS_PLUGINS,
    idleCompaction = true,
    keepCacheWarm = false,
    inRoom = false,
    inRoomsWorkspace = false,
    claudeSetup = ALL_OF_CLAUDE_SETUP,
    keptProtections = NO_PROTECTIONS,
    keptModel,
    sandbox = null,
  }: {
    canvasAssetsOrigin: string;
    withoutUserSettings?: boolean;
    canvasPlugins?: CanvasPluginGuidance;
    idleCompaction?: boolean;
    keepCacheWarm?: boolean;
    inRoom?: boolean;
    inRoomsWorkspace?: boolean;
    claudeSetup?: ClaudeSetup;
    keptProtections?: ClaudeProtections;
    keptModel?: string;
    /** The sandbox the agent works in; null where it works on this computer. */
    sandbox?: SessionInSandbox | null;
  },
) {
  if (harness === "claude" && inRoomsWorkspace) return claudeRoomsWorkspaceSessionMeta(canvasUse, idleCompaction, canvasPlugins, keptModel);
  if (harness === "claude")
    return inRoom
      ? claudeRoomSessionMeta(canvasUse, { withoutUserSettings, canvasPlugins, idleCompaction, claudeSetup, keptProtections, keptModel, sandbox })
      : claudeSessionMeta(canvasUse, { withoutUserSettings, canvasPlugins, idleCompaction, keepCacheWarm, sandbox });
  if (harness === "pi")
    return inRoom
      ? { systemPrompt: { append: [roomCanvasPromptAppendix(canvasUse, canvasAssetsOrigin, canvasPlugins), ...sandboxGuidance(sandbox)].join("\n\n") }, ...(sandbox && { env: sandboxSessionEnvironment(sandbox) }) }
      : piSessionMeta(canvasUse, canvasAssetsOrigin, canvasPlugins, sandbox);
  if (harness === "antigravity")
    return inRoom
      ? { antigravity: { systemPrompt: { append: [roomCanvasPromptAppendix(canvasUse, canvasAssetsOrigin, canvasPlugins), ...sandboxGuidance(sandbox)].join("\n\n") } } }
      : antigravitySessionMeta(canvasUse, canvasAssetsOrigin, canvasPlugins, sandbox);
  return undefined;
}

/**
 * ACP's own appended system prompt, which Codex takes; the others get theirs through `_meta`. The canvas server's
 * instructions reach Codex as the description of the canvas tools, and its job waits go through the when_done tool.
 */
export function sessionSystemPrompt(
  harness: HarnessId,
  canvasUse: CanvasUse,
  canvasPlugins = NO_CANVAS_PLUGINS,
  { inRoomsWorkspace = false, sandbox = null }: { inRoomsWorkspace?: boolean; sandbox?: SessionInSandbox | null } = {},
): SystemPrompt | undefined {
  if (harness !== "codex") return undefined;
  const parts = [
    ...(inRoomsWorkspace ? [CODEX_ROOMS_WORKSPACE_SYSTEM_PROMPT] : []),
    ...(canvasUse === "often" ? [canvasUseGuidance(canvasPlugins)] : []),
    ...sandboxGuidance(sandbox),
  ].filter(Boolean);
  if (parts.length === 0) return undefined;
  return { mode: "append", content: [{ type: "text", text: parts.join("\n\n") }] };
}

/**
 * pi leaves the instructions of MCP servers whose tools it declares directly out of its prompt, so the canvas server's
 * come in the text Mirador's pi-acp patch appends, which adds `env` to pi's variables too. Its job waits go through the
 * canvas's when_done tool, as opencode's do.
 */
export function piSessionMeta(canvasUse: CanvasUse, canvasAssetsOrigin: string, canvasPlugins = NO_CANVAS_PLUGINS, sandbox: SessionInSandbox | null = null) {
  return { systemPrompt: { append: [canvasPromptAppendix(canvasUse, canvasAssetsOrigin, canvasPlugins), ...sandboxGuidance(sandbox)].join("\n\n") }, ...(sandbox && { env: sandboxSessionEnvironment(sandbox) }) };
}

/**
 * Antigravity keeps the instructions of MCP servers from its model, so the canvas server's come in the text it appends
 * to its system prompt (`_meta.antigravity.systemPrompt.append`), as pi's do, with the rule for jobs it leaves running.
 */
export function antigravitySessionMeta(canvasUse: CanvasUse, canvasAssetsOrigin: string, canvasPlugins = NO_CANVAS_PLUGINS, sandbox: SessionInSandbox | null = null) {
  return {
    antigravity: { systemPrompt: { append: [canvasPromptAppendix(canvasUse, canvasAssetsOrigin, canvasPlugins), antigravityJobWaitGuidance(), ...sandboxGuidance(sandbox)].join("\n\n") } },
  };
}

function canvasPromptAppendix(canvasUse: CanvasUse, canvasAssetsOrigin: string, canvasPlugins: CanvasPluginGuidance) {
  return [...canvasPromptParts(canvasUse, canvasAssetsOrigin, canvasPlugins), titleGuidance()].join("\n\n");
}

/** A room's agent is not asked to name its conversation, which only the owner opens, and hears only of plugins enabled for its room. */
const roomCanvasPromptAppendix = (canvasUse: CanvasUse, canvasAssetsOrigin: string, canvasPlugins = NO_CANVAS_PLUGINS) =>
  canvasPromptParts(canvasUse, canvasAssetsOrigin, canvasPlugins).join("\n\n");

/** Where Vibe's canvas guidance says it comes from, by which Mirador knows it again in a session's replayed history. */
export const CANVAS_GUIDANCE_URI = "mirador://canvas-guidance";

/**
 * Vibe keeps ACP's system prompt, its `_meta` and the instructions of MCP servers from its model, so the canvas server's
 * come with a session's first message as an embedded resource: Vibe hands its model that, yet keeps it out of the
 * session's title and preview and out of the text it reads slash commands from. Vibe names its conversations itself.
 */
export const vibeCanvasGuidance = (canvasUse: CanvasUse, canvasAssetsOrigin: string, canvasPlugins = NO_CANVAS_PLUGINS): ContentBlock => ({
  type: "resource",
  resource: { uri: CANVAS_GUIDANCE_URI, mimeType: "text/plain", text: roomCanvasPromptAppendix(canvasUse, canvasAssetsOrigin, canvasPlugins) },
  _meta: { automatic: true },
});

export const isCanvasGuidance = (content: ContentBlock) => content.type === "resource" && content.resource.uri === CANVAS_GUIDANCE_URI;

const canvasPromptParts = (canvasUse: CanvasUse, canvasAssetsOrigin: string, canvasPlugins: CanvasPluginGuidance) => [
  `# Canvas server instructions\n${canvasInstructions(canvasAssetsOrigin, canvasPlugins)}`,
  ...(canvasUse === "often" ? [canvasUseGuidance(canvasPlugins)] : []),
];

/**
 * Session options Claude Code reads from `_meta.claudeCode.options` (claude-agent-acp).
 * AskUserQuestion is disabled so questions go through the visual `ask` tool instead. Idle compaction left on sends no
 * setting, so a user's own `idleCompaction: false` in their Claude Code settings still holds. Keeping the cache warm
 * puts the conversation on the five-minute prompt cache, which Mirador's keep-alive requests renew.
 */
export function claudeSessionMeta(
  canvasUse: CanvasUse,
  { withoutUserSettings = false, canvasPlugins = NO_CANVAS_PLUGINS, idleCompaction = true, keepCacheWarm = false, sandbox = null as SessionInSandbox | null } = {},
) {
  const settings = { ...(!idleCompaction && { idleCompaction: false }), ...(keepCacheWarm && { promptCacheTtl: "5m" }) };
  return {
    systemPrompt: {
      append: [...(canvasUse === "often" ? [canvasUseGuidance(canvasPlugins)] : []), canvasPluginInstructions(canvasPlugins), jobWaitGuidance(), ...sandboxGuidance(sandbox)].filter(Boolean).join("\n\n"),
    },
    claudeCode: {
      options: {
        ...(withoutUserSettings && { settingSources: ["project", "local"] }),
        ...(Object.keys(settings).length > 0 && { settings }),
        env: { CLAUDE_NOTIFIER: "0", ...sandboxSessionEnvironment(sandbox) },
        allowedTools: [...PRE_ALLOWED_CANVAS_TOOLS, ...canvasPlugins.toolNames].map((tool) => `mcp__${CANVAS_SERVER_NAME}__${tool}`),
        disallowedTools: ["AskUserQuestion"],
      },
    },
  };
}

/**
 * Claude Code's accept-edits mode changes a CLAUDE.md unasked, and later sessions load it; it asks before the rest of
 * these itself. In a room they ask, so the host can leave them to the owner.
 */
const ROOM_ASKS_BEFORE_EDITING = ["Edit(**/CLAUDE.md)", "Edit(**/CLAUDE.local.md)", "Edit(**/.claude/**)", "Edit(**/.mcp.json)"];

/**
 * A room's agent hears of no job waits, and only the room's canvas tools and plugins enabled for the room run without
 * asking. It loads of the owner's Claude Code setup what the room's owner chose, keeping the protections of the settings
 * it leaves out.
 */
export function claudeRoomSessionMeta(
  canvasUse: CanvasUse,
  {
    withoutUserSettings = false,
    canvasPlugins = NO_CANVAS_PLUGINS,
    idleCompaction = true,
    claudeSetup = ALL_OF_CLAUDE_SETUP,
    keptProtections = NO_PROTECTIONS,
    keptModel,
    sandbox = null,
  }: { withoutUserSettings?: boolean; canvasPlugins?: CanvasPluginGuidance; idleCompaction?: boolean; claudeSetup?: ClaudeSetup; keptProtections?: ClaudeProtections; keptModel?: string; sandbox?: SessionInSandbox | null } = {},
) {
  const { env, disallowedTools } = claudeSessionMeta(canvasUse, { sandbox }).claudeCode.options;
  const { deny, ask, sandbox: claudeSandbox } = keptProtections;
  const settings = {
    ...(!idleCompaction && { idleCompaction: false }),
    ...(keptModel && { model: keptModel }),
    ...settingsLeavingOut(claudeSetup),
    permissions: { ...(deny.length > 0 && { deny }), ask: [...ask, ...ROOM_ASKS_BEFORE_EDITING] },
    ...(claudeSandbox && { sandbox: claudeSandbox }),
  };
  const loaded = settingSourcesLoaded(claudeSetup, withoutUserSettings);
  return {
    systemPrompt: { append: [canvasUse === "often" ? canvasUseGuidance(canvasPlugins) : "", canvasPluginInstructions(canvasPlugins), ...sandboxGuidance(sandbox)].filter(Boolean).join("\n\n") },
    claudeCode: {
      options: {
        ...(loaded.length < SETTING_SOURCES.length && { settingSources: loaded }),
        settings,
        ...(!claudeSetup.mcpServers && { strictMcpConfig: true }),
        env,
        allowedTools: [...ROOM_CANVAS_TOOLS, ...canvasPlugins.toolNames].map((tool) => `mcp__${CANVAS_SERVER_NAME}__${tool}`),
        disallowedTools,
      },
    },
  };
}

/** Claude Code starts its Chrome server on the user's own word, kept in its variable or its config, whatever MCP servers a session is held to. */
const NO_CLAUDE_IN_CHROME = { CLAUDE_CODE_ENABLE_CFC: "0" };

/**
 * An agent you brought to work in a room's workspace has none of Claude Code's own tools and loads nothing of your setup,
 * so that nothing the room says has it read, change or run anything of this computer, nor hears of a repository its empty
 * folder may be inside.
 */
export function claudeRoomsWorkspaceSessionMeta(canvasUse: CanvasUse, idleCompaction = true, canvasPlugins = NO_CANVAS_PLUGINS, keptModel?: string) {
  const meta = claudeRoomSessionMeta(canvasUse, { idleCompaction, canvasPlugins, claudeSetup: NONE_OF_CLAUDE_SETUP, keptModel });
  const { options } = meta.claudeCode;
  const allowedTools = [...ROOMS_WORKSPACE_CANVAS_TOOLS, ...canvasPlugins.toolNames].map((tool) => `mcp__${CANVAS_SERVER_NAME}__${tool}`);
  return {
    ...meta,
    claudeCode: { options: { ...options, tools: [] as string[], allowedTools, env: { ...options.env, ...NO_CLAUDE_IN_CHROME }, settings: { ...options.settings, includeGitInstructions: false } } },
  };
}

/** Claude Code loads every source of settings unless told which: the owner's own, and the workspace's shared and local ones. */
export const settingSourcesLoaded = ({ ownSettings, workspaceSettings }: ClaudeSetup, withoutUserSettings: boolean): SettingSource[] =>
  SETTING_SOURCES.filter((source) => (source === "user" ? ownSettings && !withoutUserSettings : workspaceSettings));

/** The sources of settings a room's owner leaves out, whose protections its Claude Code sessions keep; a test host's skip the user's own altogether. */
export const settingSourcesLeftOut = (claudeSetup: ClaudeSetup, withoutUserSettings: boolean) =>
  SETTING_SOURCES.filter((source) => !settingSourcesLoaded(claudeSetup, false).includes(source) && !(withoutUserSettings && source === "user"));

/** Claude Code's own settings that leave hooks, and CLAUDE.md files, rules and memory, out of a session, wherever they come from. */
const settingsLeavingOut = ({ hooks, claudeMdAndMemory }: ClaudeSetup) => ({
  ...(!hooks && { disableAllHooks: true }),
  ...(!claudeMdAndMemory && { claudeMdExcludes: ["**/CLAUDE.md", "**/CLAUDE.local.md", "**/rules/**"], autoMemoryEnabled: false }),
});
