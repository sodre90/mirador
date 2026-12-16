import { gzipSync } from "node:zlib";
import { isModelProviderVariable } from "../../shared/room-agent-setup.ts";
import { loadsCode, MODEL_KEY_VARIABLES, type ModelKeyVariable } from "../../shared/sandbox.ts";
import { CANVAS_SERVER_NAME } from "../acp/harnesses.ts";
import type { AntigravityModelInVm } from "./antigravity-setup.ts";
import { codexConfigTomlInVm, type CodexModelInVm } from "./codex-setup.ts";
import type { CopilotModelInVm } from "./copilot-setup.ts";
import type { OpencodeModelInVm } from "./opencode-setup.ts";
import type { PiModelInVm } from "./pi-setup.ts";
import { agentProgramsInVm, BUN_FOLDER_IN_VM, NODE_FOLDER_IN_VM, NODE_IN_VM, type AgentTools } from "./tools-folder.ts";
import type { BaseImage } from "./vm-launcher.ts";

/** What the agent's key variable holds in the VM: the model proxy on this computer puts the real key on each request. */
export const KEY_PLACEHOLDER = "kept-by-mirador";

/** The port of the VM's own 127.0.0.1 that leads to the sandbox's web proxy, its only way out besides its canvases and models. */
export const NETWORK_RELAY_PORT = 7703;

const WEB_PROXY = `http://127.0.0.1:${NETWORK_RELAY_PORT}`;
const THE_VMS_OWN = "localhost,127.0.0.1,::1";

/**
 * What has every JVM in the VM, Gradle and its wrapper among them, go through the web proxy: Java reads no proxy from
 * the environment, only from its own properties. Its own default keeps the VM's loopback direct.
 */
const JAVA_THROUGH_THE_PROXY = ["http", "https"].flatMap((scheme) => [`-D${scheme}.proxyHost=127.0.0.1`, `-D${scheme}.proxyPort=${NETWORK_RELAY_PORT}`]).join(" ");

/** The JVM options a room or workspace gives, followed by the proxy's, as the last of a property wins. */
const javaOptionsThroughTheProxy = (given: string | undefined) => (given ? `${given} ${JAVA_THROUGH_THE_PROXY}` : JAVA_THROUGH_THE_PROXY);

/** What has the VM's programs go through the web proxy, as each of them reads it, for anywhere but the VM itself. */
const THROUGH_THE_PROXY = {
  HTTP_PROXY: WEB_PROXY,
  http_proxy: WEB_PROXY,
  HTTPS_PROXY: WEB_PROXY,
  https_proxy: WEB_PROXY,
  NO_PROXY: THE_VMS_OWN,
  no_proxy: THE_VMS_OWN,
  JAVA_TOOL_OPTIONS: JAVA_THROUGH_THE_PROXY,
} as const;

/** The proxy's password, which tells it nothing: the name, a conversation's id, says whose request it is. */
const ASKER_PASSWORD = "sandbox";

/**
 * What has a session's JVMs (Java 9+, Gradle and its wrapper among them) answer the web proxy's 407 challenge under
 * its conversation's id, in JDK_JAVA_OPTIONS so it adds to JAVA_TOOL_OPTIONS without replacing the profile's own.
 * OpenJDK disables Basic auth for HTTPS CONNECT tunnels by default, so both disabledSchemes lists are cleared.
 */
function javaSessionProxyOptions(conversationId: string): string {
  const user = encodeURIComponent(conversationId);
  return [
    ...["http", "https"].flatMap((scheme) => [`-D${scheme}.proxyUser=${user}`, `-D${scheme}.proxyPassword=${ASKER_PASSWORD}`]),
    "-Djdk.http.auth.tunneling.disabledSchemes=",
    "-Djdk.http.auth.proxying.disabledSchemes=",
  ].join(" ");
}

/**
 * The web proxy as a session's commands go through it, under its conversation's id, so what they reach is told by
 * conversation. Git sends the name at once rather than wait for a 407, and JVMs send it through JDK_JAVA_OPTIONS once
 * challenged.
 */
export function sessionProxyEnvironment(conversationId: string): Record<string, string> {
  const proxy = `http://${encodeURIComponent(conversationId)}:${ASKER_PASSWORD}@127.0.0.1:${NETWORK_RELAY_PORT}`;
  return { HTTP_PROXY: proxy, http_proxy: proxy, HTTPS_PROXY: proxy, https_proxy: proxy, GIT_HTTP_PROXY_AUTHMETHOD: "basic", JDK_JAVA_OPTIONS: javaSessionProxyOptions(conversationId) };
}

/** The agent user's home, in the VM's own /tmp: made by that user as its commands start, so no image need have it. */
export const HOME_IN_VM = "/tmp/mirador-home";

/** The shell the agents' commands run in. */
export const SHELL_IN_VM = "/bin/bash";

/**
 * What the agent programs read as they did in the image they came in: no updates of their own, nor any traffic besides
 * their model's, and pi only on what it was given.
 */
const AS_INSTALLED = {
  DISABLE_AUTOUPDATER: "1",
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
  PI_OFFLINE: "1",
  OPENCODE_DISABLE_AUTOUPDATE: "1",
  COPILOT_AUTO_UPDATE: "false",
  AGY_CLI_DISABLE_AUTO_UPDATE: "1",
} as const;

/**
 * Where the agent runs in the VM: its kind's programs, then the base image's own, so a project gets the Node.js and Bun
 * its image has, then Bun and Node.js from the tools folder where the image has none; the agent user's home, and its way out.
 */
export const vmEnvironment = (base: BaseImage, agent: AgentTools | null): Record<string, string> => ({
  PATH: [...(agent ? [agentProgramsInVm(agent)] : []), base.path ?? DEFAULT_PATH, BUN_FOLDER_IN_VM, NODE_FOLDER_IN_VM].join(":"),
  HOME: HOME_IN_VM,
  SHELL: SHELL_IN_VM,
  USER: AGENT_NAME,
  LOGNAME: AGENT_NAME,
  TMPDIR: "/tmp",
  ...THROUGH_THE_PROXY,
});

const DEFAULT_PATH = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";

/** The agent user's name, which no image need know. */
const AGENT_NAME = "mirador";

/** The names the VM sets for every agent, which nothing given to one replaces. */
const SET_BY_THE_VM = [...Object.keys(vmEnvironment({ image: "", path: null }, null)), ...Object.keys(AS_INSTALLED)];

/** Where Mirador's scripts are in the VM: host/sandbox/in-vm, mounted read-only. */
export const SCRIPTS_IN_VM = "/mirador/sandbox";

/** Where Mirador's opencode 2 canvas plugin is mounted read-only in the VM. */
export const OPENCODE_CANVAS_PLUGIN_IN_VM = "/mirador/opencode-canvas-plugin";

/** What pi-acp starts for pi in the VM: pi from the tools folder, on the tools folder's Node.js and the model setup Mirador gives it. */
export const PI_IN_VM = `${SCRIPTS_IN_VM}/pi.sh`;

/**
 * A Codex model catalog as gzip in base64, which codex.sh unpacks: Linux takes no variable over 128 KiB, and a catalog,
 * which holds each model's instructions, can be larger.
 */
const packedCatalog = (catalogJson: string) => gzipSync(catalogJson).toString("base64");

/** What codex-acp starts for Codex in the VM: writes CODEX_HOME config/auth/catalog as agent user and execs Codex. */
export const CODEX_IN_VM = `${SCRIPTS_IN_VM}/codex.sh`;

/** What Mirador starts for Antigravity in the VM: writes settings.json into its sandbox --gemini-dir and execs agy acp. */
export const AGY_IN_VM = `${SCRIPTS_IN_VM}/agy.sh`;

/** The agent user in the VM, never root: root could lift what the VM is held to. */
export const AGENT_USER = "1000:1000";

/**
 * Git in the VM works in any folder whoever owns it, as the VM's files are the owner's or the guard's: said in the
 * environment, which git trusts as it would its command line, after any config the agent was given there.
 */
export function withAnyFolderSafe(environment: Record<string, string>): Record<string, string> {
  const given = Number.parseInt(environment.GIT_CONFIG_COUNT ?? "", 10);
  const at = Number.isInteger(given) && given > 0 ? given : 0;
  return { ...environment, GIT_CONFIG_COUNT: String(at + 1), [`GIT_CONFIG_KEY_${at}`]: "safe.directory", [`GIT_CONFIG_VALUE_${at}`]: "*" };
}

/**
 * The agent kind of an agent in the VM, along with what its proxy setup needs rendered into the VM without secrets.
 */
export type SandboxedKind =
  | { harness: "claude"; keyVariable: ModelKeyVariable }
  | { harness: "pi"; model: PiModelInVm; keyVariables: string[] }
  | { harness: "opencode"; model: OpencodeModelInVm; keyVariables: string[] }
  | { harness: "codex"; model: CodexModelInVm; keyVariables: string[] }
  | { harness: "copilot"; model: CopilotModelInVm }
  | { harness: "antigravity"; model: AntigravityModelInVm };

/** Where an agent finds its own in the VM: its model, through the model proxy's relay, and its kind's folder of settings and sessions. */
export interface AgentPlacesInVm {
  modelBaseUrl: string;
  configFolder: string;
}

/** Values of this computer's that mean nothing in the VM, or that the model proxy keeps on this computer. */
const KEPT_ON_THIS_COMPUTER = [...MODEL_KEY_VARIABLES, "ANTHROPIC_BASE_URL", "ANTHROPIC_CUSTOM_HEADERS", "CLAUDE_CONFIG_DIR", "SSH_AUTH_SOCK", "ALL_PROXY", "all_proxy", "MIRADOR_URL", "MIRADOR_SCRIPT_TOKEN"];


/** pi's places on this computer, which its VM has none of. */
const PI_PLACES_HERE = ["PI_CODING_AGENT_DIR", "PI_ACP_PI_COMMAND", "PI_CODING_AGENT_SESSION_DIR", "PI_PACKAGE_DIR"];

const OPENCODE_PLACES_HERE = ["OPENCODE_CONFIG", "OPENCODE_CONFIG_DIR", "OPENCODE_CONFIG_CONTENT", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME"];

const CODEX_PLACES_HERE = ["CODEX_HOME", "CODEX_PATH", "OPENAI_API_KEY", "OPENAI_BASE_URL", "INITIAL_AGENT_MODE"];

const COPILOT_PLACES_HERE = [
  "COPILOT_HOME",
  "COPILOT_PATH",
  "COPILOT_GITHUB_TOKEN",
  "GH_TOKEN",
  "GITHUB_TOKEN",
  "COPILOT_PROVIDER_BASE_URL",
  "COPILOT_PROVIDER_TYPE",
  "COPILOT_PROVIDER_WIRE_API",
  "COPILOT_PROVIDER_API_KEY",
  "COPILOT_PROVIDER_BEARER_TOKEN",
  "COPILOT_PROVIDER_API_KEY_COMMAND",
  "COPILOT_PROVIDER_HEADERS",
  "COPILOT_MODEL",
  "COPILOT_PROVIDER_WIRE_MODEL",
  "COPILOT_ALLOW_ALL",
  "COPILOT_CUSTOM_INSTRUCTIONS_DIRS",
];

const ANTIGRAVITY_PLACES_HERE = [
  "AGY_PATH",
  "AGY_LLM_GATEWAY_URL",
  "AGY_LLM_GATEWAY_API_KEY",
  "AGY_LLM_GATEWAY_WIRE_PROTOCOL",
  "AGY_LLM_GATEWAY_HEADERS",
  "AGY_LLM_GATEWAY_MODELS",
  "AGY_LLM_GATEWAY_EXTRA_MODELS",
  "GEMINI_API_KEY",
  "GOOGLE_GEMINI_BASE_URL",
  "GOOGLE_APPLICATION_CREDENTIALS",
  "GOOGLE_CLOUD_PROJECT",
  "GOOGLE_CLOUD_LOCATION",
  "GOOGLE_CLOUD_QUOTA_PROJECT",
];

/** pi in the VM gets no model provider's values, as its key and any other provider's would be among them, nor any its key or headers come from. */
const keptFromPi = (keyVariables: string[]) => (name: string) => PI_PLACES_HERE.includes(name) || isModelProviderVariable(name) || keyVariables.includes(name);

const keptFromOpencode = (keyVariables: string[]) => (name: string) => OPENCODE_PLACES_HERE.includes(name) || isModelProviderVariable(name) || keyVariables.includes(name);

const keptFromCodex = (keyVariables: string[]) => (name: string) => CODEX_PLACES_HERE.includes(name) || isModelProviderVariable(name) || keyVariables.includes(name);

const keptFromCopilot = (name: string) => COPILOT_PLACES_HERE.includes(name) || isModelProviderVariable(name);

const keptFromAntigravity = (name: string) => ANTIGRAVITY_PLACES_HERE.includes(name) || isModelProviderVariable(name);

function keptFrom(kind: SandboxedKind): (name: string) => boolean {
  if (kind.harness === "pi") return keptFromPi(kind.keyVariables);
  if (kind.harness === "opencode") return keptFromOpencode(kind.keyVariables);
  if (kind.harness === "codex") return keptFromCodex(kind.keyVariables);
  if (kind.harness === "copilot") return keptFromCopilot;
  if (kind.harness === "antigravity") return keptFromAntigravity;
  return () => false;
}

const routeUrl = (modelBaseUrl: string, routeIndex: number) => (routeIndex === 0 ? modelBaseUrl : `${modelBaseUrl}/r/${routeIndex}`);

/** The models.json of the VM's pi: its reachable providers, each reached through its own route on the model proxy, with a key that is none. */
const piModelsIn = ({ providers }: PiModelInVm, modelBaseUrl: string) => ({
  providers: Object.fromEntries(
    Object.entries(providers).map(([providerId, { routeIndex, provider, models }]) => [
      providerId,
      {
        ...provider,
        models: models.map(({ model, routeIndex: modelRoute }) =>
          modelRoute === routeIndex ? model : { ...model, baseUrl: routeUrl(modelBaseUrl, modelRoute) },
        ),
        baseUrl: routeUrl(modelBaseUrl, routeIndex),
        apiKey: KEY_PLACEHOLDER,
      },
    ]),
  ),
});

const opencodeConfigIn = (model: OpencodeModelInVm, modelBaseUrl: string) => ({
  ...(model.model ? { model: model.model } : {}),
  ...(model.smallModel ? { small_model: model.smallModel } : {}),
  enabled_providers: Object.keys(model.providers),
  provider: Object.fromEntries(
    Object.entries(model.providers).map(([providerId, { routeIndex, api, config }]) => {
      const base = routeUrl(modelBaseUrl, routeIndex);
      const baseURL = api === "anthropic-messages" ? `${base}/v1` : base;
      const existingOptions = typeof config.options === "object" && config.options !== null && !Array.isArray(config.options) ? (config.options as Record<string, unknown>) : {};
      return [providerId, { ...config, options: { ...existingOptions, baseURL, apiKey: KEY_PLACEHOLDER } }];
    }),
  ),
  plugins: [{ package: OPENCODE_CANVAS_PLUGIN_IN_VM, options: { server: CANVAS_SERVER_NAME } }],
  ...(model.permission !== undefined ? { permission: model.permission } : {}),
  ...(model.permissions !== undefined ? { permissions: model.permissions } : {}),
});

function ownValuesInVm(kind: SandboxedKind, version: string, { modelBaseUrl, configFolder }: AgentPlacesInVm): Record<string, string> {
  if (kind.harness === "claude") {
    const claudeCode = `${agentProgramsInVm({ harness: "claude", version })}/claude`;
    return { CLAUDE_CONFIG_DIR: configFolder, ANTHROPIC_BASE_URL: modelBaseUrl, [kind.keyVariable]: KEY_PLACEHOLDER, CLAUDE_CODE_EXECUTABLE: claudeCode };
  }
  if (kind.harness === "pi") {
    return {
      PI_CODING_AGENT_DIR: configFolder,
      PI_ACP_PI_COMMAND: PI_IN_VM,
      MIRADOR_PI_MODELS: JSON.stringify(piModelsIn(kind.model, modelBaseUrl)),
      MIRADOR_PI_SETTINGS: JSON.stringify(kind.model.settings),
      MIRADOR_PI_NODE: NODE_IN_VM,
    };
  }
  if (kind.harness === "opencode") {
    return {
      XDG_CONFIG_HOME: `${configFolder}/config`,
      XDG_DATA_HOME: `${configFolder}/data`,
      XDG_STATE_HOME: `${configFolder}/state`,
      XDG_CACHE_HOME: `${configFolder}/cache`,
      OPENCODE_CONFIG_CONTENT: JSON.stringify(opencodeConfigIn(kind.model, modelBaseUrl)),
      OPENCODE_DISABLE_MODELS_FETCH: "1",
      OPENCODE_DISABLE_CLAUDE_CODE: "1",
      OPENCODE_DISABLE_CLAUDE_CODE_SKILLS: "1",
    };
  }
  if (kind.harness === "codex") {
    return {
      CODEX_HOME: configFolder,
      CODEX_PATH: CODEX_IN_VM,
      OPENAI_API_KEY: KEY_PLACEHOLDER,
      MIRADOR_CODEX_CONFIG: codexConfigTomlInVm(kind.model, modelBaseUrl, configFolder),
      MIRADOR_CODEX_AUTH: JSON.stringify({ auth_mode: "apikey", OPENAI_API_KEY: KEY_PLACEHOLDER }),
      ...(kind.model.catalogJson ? { MIRADOR_CODEX_CATALOG: packedCatalog(kind.model.catalogJson) } : {}),
      MIRADOR_CODEX_NODE: NODE_IN_VM,
    };
  }
  if (kind.harness === "copilot") {
    return {
      COPILOT_HOME: configFolder,
      COPILOT_OFFLINE: "true",
      COPILOT_PROVIDER_BASE_URL: modelBaseUrl,
      COPILOT_PROVIDER_TYPE: kind.model.providerType,
      ...(kind.model.wireApi ? { COPILOT_PROVIDER_WIRE_API: kind.model.wireApi } : {}),
      [kind.model.keyVariable]: KEY_PLACEHOLDER,
      ...(kind.model.model ? { COPILOT_MODEL: kind.model.model } : {}),
      ...(kind.model.wireModel ? { COPILOT_PROVIDER_WIRE_MODEL: kind.model.wireModel } : {}),
    };
  }
  return {
    AGY_GEMINI_DIR: configFolder,
    MIRADOR_AGY_SETTINGS: JSON.stringify(kind.model.settings),
    ...(kind.model.mode === "gateway"
      ? {
          AGY_LLM_GATEWAY_URL: modelBaseUrl,
          AGY_LLM_GATEWAY_API_KEY: KEY_PLACEHOLDER,
          ...(kind.model.wireProtocol ? { AGY_LLM_GATEWAY_WIRE_PROTOCOL: kind.model.wireProtocol } : {}),
          ...(kind.model.gatewayModels ? { AGY_LLM_GATEWAY_MODELS: kind.model.gatewayModels } : {}),
          ...(kind.model.gatewayExtraModels ? { AGY_LLM_GATEWAY_EXTRA_MODELS: kind.model.gatewayExtraModels } : {}),
        }
      : {
          GOOGLE_GEMINI_BASE_URL: modelBaseUrl,
          GEMINI_API_KEY: KEY_PLACEHOLDER,
        }),
  };
}

/** A secret short enough to turn up by chance in any text is no secret worth looking for. */
const SECRET_LEAST_LENGTH = 8;

export const holdsASecret = (secrets: string[]) => (text: string) => secrets.some((secret) => secret.length >= SECRET_LEAST_LENGTH && text.includes(secret));

/** An agent in the VM: its kind, at the version its programs are, on the base image its VM runs. */
export interface AgentInItsVm {
  kind: SandboxedKind;
  version: string;
  base: BaseImage;
}

/**
 * The environment of an agent in the VM: what its room or workspace gives it, without its key or headers, which never
 * enter the VM, nor any value that holds one of them; with the VM's own places, its kind's folder, and the model proxy's
 * relay as its API.
 */
export function environmentInVm(given: Record<string, string>, { kind, version, base }: AgentInItsVm, places: AgentPlacesInVm, secrets: string[]): Record<string, string> {
  const kept = keptFrom(kind);
  const holdsOne = holdsASecret(secrets);
  const passedOn = Object.entries(given).filter(([name, value]) => !KEPT_ON_THIS_COMPUTER.includes(name) && !loadsCode(name) && !SET_BY_THE_VM.includes(name) && !kept(name) && !holdsOne(value));
  const javaOptionsGiven = given.JAVA_TOOL_OPTIONS;
  const javaOptionsKept = javaOptionsGiven && !holdsOne(javaOptionsGiven) ? javaOptionsGiven : undefined;
  const inVm = { ...vmEnvironment(base, { harness: kind.harness, version }), JAVA_TOOL_OPTIONS: javaOptionsThroughTheProxy(javaOptionsKept) };
  return withAnyFolderSafe({ ...Object.fromEntries(passedOn), ...inVm, ...AS_INSTALLED, ...ownValuesInVm(kind, version, places) });
}
