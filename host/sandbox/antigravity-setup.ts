import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import type { Profile } from "../../shared/model.ts";
import type { EnvironmentChoices } from "../../shared/room-agent-setup.ts";
import type { AntigravityModelElsewhere } from "../../shared/sandbox.ts";
import { profileEnvironmentToCome } from "../acp/harnesses.ts";
import { ANTIGRAVITY_LOCAL_ACTIONS, antigravitySettingsPath } from "../acp/rooms-workspace-antigravity.ts";
import { holdsASecret } from "./agent-environment.ts";
import { CLAUDE_FAMILIES, secretsOf, type ModelApi, type ModelRoute } from "./model-proxy.ts";

export const GEMINI_API = "https://generativelanguage.googleapis.com";
const GEMINI_FAMILIES = ["gemini"] as const;
const OPENAI_FAMILIES = ["gpt", "o1", "o3", "o4", "codex"] as const;

/** Antigravity config passed into the VM via MIRADOR_AGY_* and rendered into `<configFolder>/antigravity-cli/settings.json`. */
export interface AntigravityModelInVm {
  mode: "gateway" | "gemini";
  wireProtocol?: string;
  gatewayModels?: string;
  gatewayExtraModels?: string;
  settings: Record<string, unknown>;
}

export interface AntigravityThroughProxy {
  routes: ModelRoute[];
  inVm: AntigravityModelInVm;
}

export type AntigravitySandboxSetup = AntigravityThroughProxy | { elsewhere: AntigravityModelElsewhere };

type JsonObject = Record<string, unknown>;

const isJsonObject = (value: unknown): value is JsonObject => typeof value === "object" && value !== null && !Array.isArray(value);
const isWebAddress = (value: unknown): value is string => typeof value === "string" && /^https?:\/\//.test(value.trim());

function readJsonObject(path: string): JsonObject | null {
  if (!existsSync(path)) return null;
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    return isJsonObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function parseGatewayHeaders(raw: string | undefined): [string, string][] | null {
  const trimmed = raw?.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith("{")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (!isJsonObject(parsed)) return null;
      const headers: [string, string][] = [];
      for (const [name, value] of Object.entries(parsed)) {
        if (typeof value !== "string") return null;
        headers.push([name, value]);
      }
      return headers;
    } catch {
      return null;
    }
  }
  const headers: [string, string][] = [];
  for (const line of trimmed.split(/\r?\n/)) {
    const clean = line.trim();
    if (!clean) continue;
    const colon = clean.indexOf(":");
    if (colon <= 0) return null;
    headers.push([clean.slice(0, colon).trim(), clean.slice(colon + 1).trim()]);
  }
  return headers;
}

function parseModelList(raw: string | undefined): string[] {
  const trimmed = raw?.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return parsed.flatMap((entry) => {
          if (typeof entry === "string" && entry.trim()) return [entry.trim()];
          if (isJsonObject(entry) && typeof entry.id === "string" && entry.id.trim()) return [entry.id.trim()];
          return [];
        });
      }
    } catch {
      return [];
    }
  }
  return trimmed
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
}

/** agy sends a `gemini-api://` address whole as the model's name, so only a plain model name reaches the proxy as one. */
const plainModelName = (modelName: unknown) => (typeof modelName === "string" && !modelName.includes("://") ? modelName.trim() : "");

/** agy's custom models by the names they go by: their keys in `customModelsConfig.customModels`, and the models they name. */
function customModelIdsOf(customModelsConfig: unknown): string[] {
  if (!isJsonObject(customModelsConfig) || !isJsonObject(customModelsConfig.customModels)) return [];
  return Object.entries(customModelsConfig.customModels)
    .flatMap(([id, entry]) => [id.trim(), isJsonObject(entry) ? plainModelName(entry.modelName) : ""])
    .filter(Boolean);
}

function safeBaseSettings(userSettings: JsonObject | null, inRoom: boolean): JsonObject {
  const next: JsonObject = {
    agentMode: "",
    allowNonWorkspaceAccess: false,
    ...(inRoom ? { permissions: { ask: [...ANTIGRAVITY_LOCAL_ACTIONS] } } : {}),
  };
  if (typeof userSettings?.model === "string" && userSettings.model.trim()) next.model = userSettings.model.trim();
  if (isJsonObject(userSettings?.customModelsConfig)) next.customModelsConfig = userSettings.customModelsConfig;
  return next;
}

/**
 * Resolves how an Antigravity profile reaches its model through the sandbox model proxy:
 * - LLM Gateway (`AGY_LLM_GATEWAY_URL` + `AGY_LLM_GATEWAY_API_KEY` + wire protocol openai / openai-responses / anthropic / gemini)
 * - Gemini API key (`modelProvider: "gemini"` in settings.json with the `GEMINI_API_KEY` env var + optional `GOOGLE_GEMINI_BASE_URL`)
 * Refuses Google OAuth and GCP Vertex ADC sign-ins (`signs-in`), missing keys (`no-key`), and unsupported gateway protocols (`unsupported-provider`).
 */
export function antigravitySandboxSetupOf(
  userSettings: JsonObject | null,
  environment: Record<string, string>,
  profileModel: string | null = null,
  { inRoom = false }: { inRoom?: boolean } = {},
): AntigravitySandboxSetup {
  const configuredModel = profileModel?.trim() || (typeof userSettings?.model === "string" ? userSettings.model.trim() : "") || "";
  const customIds = customModelIdsOf(userSettings?.customModelsConfig);

  const gatewayUrl = environment.AGY_LLM_GATEWAY_URL?.trim();
  if (gatewayUrl) {
    if (!isWebAddress(gatewayUrl)) return { elsewhere: "unsupported-provider" };
    const key = environment.AGY_LLM_GATEWAY_API_KEY?.trim();
    if (!key) return { elsewhere: "no-key" };

    const wireProtocol = (environment.AGY_LLM_GATEWAY_WIRE_PROTOCOL?.trim() || "openai").toLowerCase();
    let api: ModelApi;
    let keyHeader: ModelRoute["keyHeader"];
    let pathPrefix: "/v1" | "/v1beta" | undefined;
    let defaultFamilies: readonly string[];

    if (wireProtocol === "openai") {
      api = "openai-completions";
      keyHeader = "authorization";
      pathPrefix = "/v1";
      defaultFamilies = [...OPENAI_FAMILIES, ...CLAUDE_FAMILIES, ...GEMINI_FAMILIES];
    } else if (wireProtocol === "openai-responses") {
      api = "openai-responses";
      keyHeader = "authorization";
      pathPrefix = "/v1";
      defaultFamilies = [...OPENAI_FAMILIES, ...CLAUDE_FAMILIES, ...GEMINI_FAMILIES];
    } else if (wireProtocol === "anthropic") {
      api = "anthropic-messages";
      keyHeader = "x-api-key";
      pathPrefix = undefined;
      defaultFamilies = CLAUDE_FAMILIES;
    } else if (wireProtocol === "gemini") {
      api = "google-generative-ai";
      keyHeader = "x-goog-api-key";
      pathPrefix = "/v1beta";
      defaultFamilies = GEMINI_FAMILIES;
    } else {
      return { elsewhere: "unsupported-provider" };
    }

    const headers = parseGatewayHeaders(environment.AGY_LLM_GATEWAY_HEADERS);
    if (headers === null) return { elsewhere: "unsupported-provider" };

    const gatewayModels = environment.AGY_LLM_GATEWAY_MODELS?.trim();
    const gatewayExtraModels = environment.AGY_LLM_GATEWAY_EXTRA_MODELS?.trim();
    const explicitList = [...parseModelList(gatewayModels), ...parseModelList(gatewayExtraModels)];
    const ids = [...new Set([...(configuredModel ? [configuredModel] : []), ...customIds, ...explicitList])];
    const hasExplicitGatewayList = Boolean(gatewayModels);

    const route: ModelRoute = {
      upstream: gatewayUrl,
      api,
      key,
      keyHeader,
      headers,
      ...(pathPrefix ? { pathPrefix } : {}),
      models: { families: hasExplicitGatewayList ? [] : defaultFamilies, ids },
      ...(!hasExplicitGatewayList ? { discoverModels: true } : {}),
    };
    const inVm: AntigravityModelInVm = {
      mode: "gateway",
      wireProtocol,
      ...(gatewayModels ? { gatewayModels } : {}),
      ...(gatewayExtraModels ? { gatewayExtraModels } : {}),
      settings: safeBaseSettings(userSettings, inRoom),
    };
    if (holdsASecret(secretsOf(route))(JSON.stringify(inVm))) return { elsewhere: "unsupported-provider" };
    return { routes: [route], inVm };
  }

  // GEMINI_API_KEY alone leaves agy on this computer on its Google sign-in: the sandbox must not bill the key instead.
  const provider = typeof userSettings?.modelProvider === "string" ? userSettings.modelProvider.trim().toLowerCase() : "";
  if (provider !== "gemini") return { elsewhere: "signs-in" };
  const geminiKey = environment.GEMINI_API_KEY?.trim();
  if (!geminiKey) return { elsewhere: "no-key" };

  const geminiBaseUrl = environment.GOOGLE_GEMINI_BASE_URL?.trim() || GEMINI_API;
  if (!isWebAddress(geminiBaseUrl)) return { elsewhere: "unsupported-provider" };

  const ids = [...new Set([...(configuredModel ? [configuredModel] : []), ...customIds])];
  const route: ModelRoute = {
    upstream: geminiBaseUrl,
    api: "google-generative-ai",
    key: geminiKey,
    keyHeader: "x-goog-api-key",
    pathPrefix: "/v1beta",
    headers: [],
    models: { families: GEMINI_FAMILIES, ids },
    discoverModels: true,
  };
  const inVm: AntigravityModelInVm = {
    mode: "gemini",
    settings: { ...safeBaseSettings(userSettings, inRoom), modelProvider: "gemini" },
  };
  if (holdsASecret(secretsOf(route))(JSON.stringify(inVm))) return { elsewhere: "unsupported-provider" };
  return { routes: [route], inVm };
}

function keyEnvironmentOf(profile: Profile, { variables }: EnvironmentChoices): Record<string, string> {
  try {
    return Object.fromEntries(Object.entries(profileEnvironmentToCome(profile)).filter(([name]) => variables[name] !== false));
  } catch {
    return {};
  }
}

/** Resolves an Antigravity profile's sandbox model proxy setup from its settings.json and environment. */
export function antigravitySandboxSetupFor(
  profile: Profile,
  choices: EnvironmentChoices,
  roomModel: string | null = null,
  options: { inRoom?: boolean } = {},
): AntigravitySandboxSetup {
  const environment = keyEnvironmentOf(profile, choices);
  const homeDir = environment.HOME || environment.USERPROFILE || homedir();
  const userSettings = readJsonObject(antigravitySettingsPath(environment, homeDir));
  return antigravitySandboxSetupOf(userSettings, environment, roomModel ?? profile.model, options);
}
