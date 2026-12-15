import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { Profile } from "../../shared/model.ts";
import type { EnvironmentChoices } from "../../shared/room-agent-setup.ts";
import type { OpencodeModelElsewhere } from "../../shared/sandbox.ts";
import { profileEnvironmentToCome } from "../acp/harnesses.ts";
import { parseJsonc, substituteConfigTokens } from "../acp/rooms-workspace-opencode.ts";
import { holdsASecret } from "./agent-environment.ts";
import { CLAUDE_FAMILIES, secretsOf, type ModelApi, type ModelRoute } from "./model-proxy.ts";

/** One opencode provider as the VM's opencode gets it, pointing at its route on the model proxy with no secret. */
export interface OpencodeProviderInVm {
  routeIndex: number;
  api: ModelApi;
  config: Record<string, unknown>;
}

/** The sanitized opencode config passed into the VM via OPENCODE_CONFIG_CONTENT. */
export interface OpencodeModelInVm {
  model?: string;
  smallModel?: string;
  providers: Record<string, OpencodeProviderInVm>;
  permission?: unknown;
  permissions?: unknown;
}

export interface OpencodeThroughProxy {
  routes: ModelRoute[];
  inVm: OpencodeModelInVm;
  keyVariables: string[];
}

export type OpencodeSandboxSetup = OpencodeThroughProxy | { elsewhere: OpencodeModelElsewhere };

type JsonObject = Record<string, unknown>;

const isJsonObject = (value: unknown): value is JsonObject => typeof value === "object" && value !== null && !Array.isArray(value);
const isWebAddress = (value: unknown): value is string => typeof value === "string" && /^https?:\/\//.test(value.trim());

const OPENAI_FAMILIES = ["gpt", "o1", "o3", "o4", "codex"] as const;
const GEMINI_FAMILIES = ["gemini"] as const;

interface BuiltinProviderSpec {
  upstream: string;
  api: ModelApi;
  keyHeader: ModelRoute["keyHeader"];
  envKeys: readonly string[];
  families: readonly string[];
}

const BUILTIN_PROVIDERS: Record<string, BuiltinProviderSpec> = {
  anthropic: { upstream: "https://api.anthropic.com", api: "anthropic-messages", keyHeader: "x-api-key", envKeys: ["ANTHROPIC_API_KEY"], families: CLAUDE_FAMILIES },
  openai: { upstream: "https://api.openai.com/v1", api: "openai-responses", keyHeader: "authorization", envKeys: ["OPENAI_API_KEY"], families: OPENAI_FAMILIES },
  google: {
    upstream: "https://generativelanguage.googleapis.com/v1beta",
    api: "google-generative-ai",
    keyHeader: "x-goog-api-key",
    envKeys: ["GOOGLE_GENERATIVE_AI_API_KEY", "GEMINI_API_KEY"],
    families: GEMINI_FAMILIES,
  },
  openrouter: { upstream: "https://openrouter.ai/api/v1", api: "openai-completions", keyHeader: "authorization", envKeys: ["OPENROUTER_API_KEY"], families: [] },
  groq: { upstream: "https://api.groq.com/openai/v1", api: "openai-completions", keyHeader: "authorization", envKeys: ["GROQ_API_KEY"], families: [] },
  mistral: { upstream: "https://api.mistral.ai/v1", api: "openai-completions", keyHeader: "authorization", envKeys: ["MISTRAL_API_KEY"], families: [] },
  deepseek: { upstream: "https://api.deepseek.com/v1", api: "openai-completions", keyHeader: "authorization", envKeys: ["DEEPSEEK_API_KEY"], families: [] },
  xai: { upstream: "https://api.x.ai/v1", api: "openai-completions", keyHeader: "authorization", envKeys: ["XAI_API_KEY"], families: [] },
  cerebras: { upstream: "https://api.cerebras.ai/v1", api: "openai-completions", keyHeader: "authorization", envKeys: ["CEREBRAS_API_KEY"], families: [] },
};

const CONFIG_FILENAMES = ["config.json", "opencode.json", "opencode.jsonc"] as const;
const STRIPPED_PROVIDER_OPTIONS = new Set(["baseURL", "baseUrl", "apiKey", "headers", "fetch"]);
const STRIPPED_MODEL_KEYS = new Set(["headers", "apiKey", "baseURL", "baseUrl"]);
const ENV_TOKEN_PATTERN = /\{env:([A-Za-z_][A-Za-z0-9_]*)\}/g;

function deepMerge(base: JsonObject, override: JsonObject): JsonObject {
  const merged: JsonObject = { ...base };
  for (const [key, value] of Object.entries(override)) {
    const existing = merged[key];
    merged[key] = isJsonObject(existing) && isJsonObject(value) ? deepMerge(existing, value) : value;
  }
  return merged;
}

function collectEnvTokens(value: unknown, names: Set<string>) {
  if (typeof value === "string") {
    for (const match of value.matchAll(ENV_TOKEN_PATTERN)) {
      if (match[1]) names.add(match[1]);
    }
    return;
  }
  if (Array.isArray(value)) value.forEach((item) => collectEnvTokens(item, names));
  else if (isJsonObject(value)) Object.values(value).forEach((entry) => collectEnvTokens(entry, names));
}

function readJsoncObject(path: string): JsonObject | null {
  if (!existsSync(path)) return null;
  try {
    const parsed = parseJsonc(readFileSync(path, "utf8"));
    return isJsonObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function readOpencodeFiles(environment: Record<string, string>, homeDir: string): { config: JsonObject; auth: JsonObject; keyVariables: string[] } {
  const envTokens = new Set<string>();
  let config: JsonObject = {};

  const mergeFile = (filePath: string) => {
    const parsed = readJsoncObject(filePath);
    if (!parsed) return;
    collectEnvTokens(parsed, envTokens);
    try {
      const substituted = substituteConfigTokens(parsed, environment, dirname(filePath), homeDir);
      if (isJsonObject(substituted)) config = deepMerge(config, substituted);
    } catch {
      // Unreadable {file:...} reference leaves prior config intact.
    }
  };

  const xdgConfigHome = environment.XDG_CONFIG_HOME?.trim() || join(homeDir, ".config");
  for (const filename of CONFIG_FILENAMES) mergeFile(join(xdgConfigHome, "opencode", filename));

  const customConfig = environment.OPENCODE_CONFIG?.trim();
  if (customConfig) mergeFile(customConfig);

  const customConfigDir = environment.OPENCODE_CONFIG_DIR?.trim();
  if (customConfigDir) {
    for (const filename of CONFIG_FILENAMES) mergeFile(join(customConfigDir, filename));
  }

  const inline = environment.OPENCODE_CONFIG_CONTENT?.trim();
  if (inline) {
    try {
      const parsed = parseJsonc(inline);
      if (isJsonObject(parsed)) {
        collectEnvTokens(parsed, envTokens);
        const substituted = substituteConfigTokens(parsed, environment, homeDir, homeDir);
        if (isJsonObject(substituted)) config = deepMerge(config, substituted);
      }
    } catch {
      // Ignore malformed inline JSONC.
    }
  }

  const xdgDataHome = environment.XDG_DATA_HOME?.trim() || join(homeDir, ".local", "share");
  const auth = readJsoncObject(join(xdgDataHome, "opencode", "auth.json")) ?? {};
  return { config, auth, keyVariables: [...envTokens].sort() };
}

function apiForNpm(npm: unknown): { api: ModelApi; keyHeader: ModelRoute["keyHeader"] } | null {
  if (typeof npm !== "string" || !npm.trim()) return { api: "openai-completions", keyHeader: "authorization" };
  if (npm === "@ai-sdk/anthropic") return { api: "anthropic-messages", keyHeader: "x-api-key" };
  if (npm === "@ai-sdk/openai") return { api: "openai-responses", keyHeader: "authorization" };
  if (npm === "@ai-sdk/openai-compatible") return { api: "openai-completions", keyHeader: "authorization" };
  if (npm === "@ai-sdk/google") return { api: "google-generative-ai", keyHeader: "x-goog-api-key" };
  return null;
}

function splitModel(model: string | null | undefined): { providerId: string; modelId: string } | null {
  const trimmed = model?.trim() ?? "";
  const slash = trimmed.indexOf("/");
  if (slash <= 0 || slash === trimmed.length - 1) return null;
  return { providerId: trimmed.slice(0, slash), modelId: trimmed.slice(slash + 1) };
}

function extractHeaders(raw: unknown): [string, string][] | null {
  if (raw === undefined) return [];
  if (!isJsonObject(raw)) return null;
  const headers: [string, string][] = [];
  for (const [name, value] of Object.entries(raw)) {
    if (typeof value !== "string") return null;
    headers.push([name, value]);
  }
  return headers;
}

function sanitizeProviderForVm(provider: JsonObject | null): JsonObject {
  if (!provider) return {};
  const copy: JsonObject = {};
  for (const [key, value] of Object.entries(provider)) {
    if (key === "options") {
      if (isJsonObject(value)) {
        const cleanOptions: JsonObject = {};
        for (const [optKey, optVal] of Object.entries(value)) {
          if (!STRIPPED_PROVIDER_OPTIONS.has(optKey)) cleanOptions[optKey] = optVal;
        }
        if (Object.keys(cleanOptions).length > 0) copy.options = cleanOptions;
      }
      continue;
    }
    if (key === "models" && isJsonObject(value)) {
      const cleanModels: JsonObject = {};
      for (const [modelId, modelEntry] of Object.entries(value)) {
        if (isJsonObject(modelEntry)) {
          cleanModels[modelId] = Object.fromEntries(Object.entries(modelEntry).filter(([k]) => !STRIPPED_MODEL_KEYS.has(k)));
        }
      }
      copy.models = cleanModels;
      continue;
    }
    copy[key] = value;
  }
  return copy;
}

function resolveProvider(
  providerId: string,
  providerEntry: JsonObject | null,
  authEntry: JsonObject | null,
  environment: Record<string, string>,
  extraModelIds: string[],
): { route: ModelRoute; vmConfig: JsonObject } | { elsewhere: OpencodeModelElsewhere } {
  const builtin = BUILTIN_PROVIDERS[providerId];
  const options = isJsonObject(providerEntry?.options) ? providerEntry.options : null;

  let api: ModelApi;
  let keyHeader: ModelRoute["keyHeader"];
  let upstream: string;
  let families: readonly string[];

  if (providerEntry && (options?.baseURL !== undefined || options?.baseUrl !== undefined || providerEntry.npm !== undefined)) {
    const mapped = providerEntry.npm !== undefined ? apiForNpm(providerEntry.npm) : builtin ? { api: builtin.api, keyHeader: builtin.keyHeader } : apiForNpm(undefined);
    if (!mapped) return { elsewhere: "unsupported-provider" };
    api = mapped.api;
    keyHeader = mapped.keyHeader;
    const rawUrl = options?.baseURL ?? options?.baseUrl ?? builtin?.upstream;
    if (!isWebAddress(rawUrl)) return { elsewhere: "unsupported-provider" };
    upstream = rawUrl.trim();
    families = builtin ? builtin.families : [];
  } else if (builtin) {
    api = builtin.api;
    keyHeader = builtin.keyHeader;
    upstream = builtin.upstream;
    families = builtin.families;
  } else {
    return { elsewhere: "unsupported-provider" };
  }

  const headers = extractHeaders(options?.headers);
  if (headers === null) return { elsewhere: "unsupported-provider" };

  // Key resolution order: explicit provider.options.apiKey -> auth.json (api) -> env vars. OAuth-only auth blocks.
  const optionKey = typeof options?.apiKey === "string" ? options.apiKey.trim() : "";
  const authType = typeof authEntry?.type === "string" ? authEntry.type : "";
  const authKey = authType === "api" && typeof authEntry?.key === "string" ? authEntry.key.trim() : "";
  const envKey = builtin?.envKeys.map((name) => environment[name]?.trim() ?? "").find(Boolean) ?? "";

  if (!optionKey && !authKey && !envKey) {
    if (authType === "oauth") return { elsewhere: "signs-in" };
    return { elsewhere: "no-key" };
  }
  const key = optionKey || authKey || envKey;

  const configuredModelIds = isJsonObject(providerEntry?.models) ? Object.keys(providerEntry.models) : [];
  const ids = [...new Set([...configuredModelIds, ...extraModelIds])];
  if (ids.length === 0 && families.length === 0) {
    return { elsewhere: "no-default-model" };
  }

  const route: ModelRoute = {
    upstream,
    api,
    key,
    keyHeader,
    headers,
    models: { families, ids },
    ...(families.length === 0 && configuredModelIds.length === 0 ? { discoverModels: true } : {}),
  };
  const vmConfig = sanitizeProviderForVm(providerEntry);
  if (holdsASecret(secretsOf(route))(JSON.stringify(vmConfig))) return { elsewhere: "unsupported-provider" };
  return { route, vmConfig };
}

/**
 * Resolves how an opencode profile reaches its model(s) through the sandbox model proxy, stripping all real API keys,
 * upstream URLs, custom headers, user MCPs, instructions, and plugins before anything enters the VM.
 */
export function opencodeSandboxSetupOf(
  config: JsonObject,
  auth: JsonObject,
  environment: Record<string, string>,
  profileModel: string | null = null,
  keyVariables: string[] = [],
): OpencodeSandboxSetup {
  const configuredProviders: JsonObject = {
    ...(isJsonObject(config.providers) ? config.providers : {}),
    ...(isJsonObject(config.provider) ? config.provider : {}),
  };
  const enabledList = Array.isArray(config.enabled_providers) ? config.enabled_providers.filter((x): x is string => typeof x === "string") : null;
  const disabledSet = new Set(Array.isArray(config.disabled_providers) ? config.disabled_providers.filter((x): x is string => typeof x === "string") : []);
  const providerAllowed = (id: string) => !disabledSet.has(id) && (enabledList === null || enabledList.includes(id));

  const targetModelText = profileModel?.trim() || (typeof config.model === "string" ? config.model.trim() : "");
  const targetModel = splitModel(targetModelText);
  const smallModelText = typeof config.small_model === "string" ? config.small_model.trim() : "";
  const smallModel = splitModel(smallModelText);

  const routes: ModelRoute[] = [];
  const providersInVm: Record<string, OpencodeProviderInVm> = {};
  const allSecrets = new Set<string>();

  const addProvider = (providerId: string, extraModels: string[], required: boolean): OpencodeModelElsewhere | null => {
    const entry = isJsonObject(configuredProviders[providerId]) ? configuredProviders[providerId] : null;
    const authEntry = isJsonObject(auth[providerId]) ? auth[providerId] : null;
    const resolved = resolveProvider(providerId, entry, authEntry, environment, extraModels);
    if ("elsewhere" in resolved) return required ? resolved.elsewhere : null;
    const nextSecrets = [...allSecrets, ...secretsOf(resolved.route)];
    const candidateVm: Record<string, OpencodeProviderInVm> = {
      ...providersInVm,
      [providerId]: { routeIndex: routes.length, api: resolved.route.api, config: resolved.vmConfig },
    };
    if (holdsASecret(nextSecrets)(JSON.stringify(candidateVm))) return required ? "unsupported-provider" : null;
    routes.push(resolved.route);
    providersInVm[providerId] = { routeIndex: routes.length - 1, api: resolved.route.api, config: resolved.vmConfig };
    secretsOf(resolved.route).forEach((s) => allSecrets.add(s));
    return null;
  };

  if (targetModel) {
    const extra = [targetModel.modelId, ...(smallModel?.providerId === targetModel.providerId ? [smallModel.modelId] : [])];
    const failure = addProvider(targetModel.providerId, extra, true);
    if (failure) return { elsewhere: failure };
  }

  const candidateIds = [
    ...new Set([
      ...Object.keys(configuredProviders),
      ...(smallModel ? [smallModel.providerId] : []),
      ...Object.keys(BUILTIN_PROVIDERS),
    ]),
  ];

  for (const providerId of candidateIds) {
    if (providerId in providersInVm) continue;
    if (!providerAllowed(providerId)) continue;
    const extra = smallModel?.providerId === providerId ? [smallModel.modelId] : [];
    addProvider(providerId, extra, false);
  }

  if (routes.length === 0) {
    const hasOauth = Object.values(auth).some((entry) => isJsonObject(entry) && entry.type === "oauth");
    return { elsewhere: hasOauth ? "signs-in" : "no-default-model" };
  }

  const inVm: OpencodeModelInVm = {
    ...(targetModelText ? { model: targetModelText } : {}),
    ...(smallModel && smallModel.providerId in providersInVm ? { smallModel: smallModelText } : {}),
    providers: providersInVm,
    ...(config.permission !== undefined ? { permission: config.permission } : {}),
    ...(config.permissions !== undefined ? { permissions: config.permissions } : {}),
  };

  if (holdsASecret([...allSecrets])(JSON.stringify(inVm))) return { elsewhere: "unsupported-provider" };
  return { routes, inVm, keyVariables };
}

function keyEnvironmentOf(profile: Profile, { variables }: EnvironmentChoices): Record<string, string> {
  try {
    return Object.fromEntries(Object.entries(profileEnvironmentToCome(profile)).filter(([name]) => variables[name] !== false));
  } catch {
    return {};
  }
}

/** Resolves an opencode profile's sandbox model proxy setup from its config files, auth.json, and environment. */
export function opencodeSandboxSetupFor(profile: Profile, choices: EnvironmentChoices, roomModel: string | null = null): OpencodeSandboxSetup {
  const environment = keyEnvironmentOf(profile, choices);
  const homeDir = environment.HOME || environment.USERPROFILE || homedir();
  const { config, auth, keyVariables } = readOpencodeFiles(environment, homeDir);
  return opencodeSandboxSetupOf(config, auth, environment, roomModel ?? profile.model, keyVariables);
}
