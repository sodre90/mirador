import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import type { Profile } from "../../shared/model.ts";
import type { EnvironmentChoices } from "../../shared/room-agent-setup.ts";
import type { CodexModelElsewhere } from "../../shared/sandbox.ts";
import { profileEnvironmentToCome } from "../acp/harnesses.ts";
import { codexHomeOf, formatCodexConfigToml, readCodexConfigToml } from "../acp/rooms-workspace-codex.ts";
import { holdsASecret } from "./agent-environment.ts";
import { secretsOf, type ModelApi, type ModelRoute } from "./model-proxy.ts";

/** OpenAI model families Codex and its side tasks may request on the standard OpenAI provider. */
export const CODEX_FAMILIES = ["gpt", "o1", "o3", "o4", "codex"] as const;

export const OPENAI_API = "https://api.openai.com/v1";

/** Codex config handed into the VM via MIRADOR_CODEX_* (rendered by in-vm/codex.sh into CODEX_HOME). */
export interface CodexModelInVm {
  top: Record<string, unknown>;
  wireApi: "responses" | "chat";
  providerName: string;
  catalogJson: string | null;
}

export interface CodexThroughProxy {
  routes: ModelRoute[];
  inVm: CodexModelInVm;
  keyVariables: string[];
}

export type CodexSandboxSetup = CodexThroughProxy | { elsewhere: CodexModelElsewhere };

type PlainObject = Record<string, unknown>;

const isPlainObject = (value: unknown): value is PlainObject => typeof value === "object" && value !== null && !Array.isArray(value);
const isWebAddress = (value: unknown): value is string => typeof value === "string" && /^https?:\/\//.test(value.trim());

const expandHome = (rawPath: string, homeDir: string) =>
  rawPath === "~" ? homeDir : rawPath.startsWith("~/") ? join(homeDir, rawPath.slice(2)) : rawPath;

function readJsonObject(path: string): PlainObject | null {
  if (!existsSync(path)) return null;
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    return isPlainObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function catalogSlugsOf(rawCatalog: string | null): string[] {
  if (!rawCatalog) return [];
  try {
    const parsed: unknown = JSON.parse(rawCatalog);
    if (!isPlainObject(parsed) || !Array.isArray(parsed.models)) return [];
    return parsed.models.flatMap((entry) => (isPlainObject(entry) && typeof entry.slug === "string" && entry.slug.trim() ? [entry.slug.trim()] : []));
  } catch {
    return [];
  }
}

function hasChatGptOAuth(auth: PlainObject | null): boolean {
  if (!auth) return false;
  if (typeof auth.auth_mode === "string" && auth.auth_mode.toLowerCase().includes("chatgpt")) return true;
  if (isPlainObject(auth.tokens) && Object.keys(auth.tokens).length > 0) return true;
  return false;
}

/**
 * Resolves how Codex reaches its model through the sandbox model proxy:
 * - Standard OpenAI provider (`OPENAI_API_KEY` from env or auth.json, optional `OPENAI_BASE_URL`)
 * - Custom `[model_providers.<id>]` in config.toml (`wire_api = "responses"` or `"chat"`, `env_key` / `http_headers` / `env_http_headers`),
 *   which gets the OpenAI key only with `requires_openai_auth`, and no key without it or `env_key`, as Codex sends it
 * Refuses ChatGPT OAuth sign-in (`signs-in`), missing API keys (`no-key`), and unsupported providers (`unsupported-provider`).
 */
export function codexSandboxSetupOf(
  config: PlainObject | null,
  auth: PlainObject | null,
  catalogJson: string | null,
  environment: Record<string, string>,
  profileModel: string | null = null,
): CodexSandboxSetup {
  const keyVariables = new Set<string>(["OPENAI_API_KEY"]);
  const chosenModel = profileModel?.trim() || (typeof config?.model === "string" ? config.model.trim() : "") || "";
  const catalogSlugs = catalogSlugsOf(catalogJson);
  const explicitIds = [...new Set([...(chosenModel ? [chosenModel] : []), ...catalogSlugs])];

  const modelProviderId = typeof config?.model_provider === "string" ? config.model_provider.trim() : "";
  const customProviders = isPlainObject(config?.model_providers) ? config.model_providers : null;
  const customProvider = modelProviderId && modelProviderId !== "openai" && customProviders && isPlainObject(customProviders[modelProviderId])
    ? customProviders[modelProviderId]
    : null;

  let upstream: string;
  let api: ModelApi;
  let wireApi: "responses" | "chat";
  let providerName: string;
  let key: string;
  let headers: [string, string][] = [];
  let families: readonly string[];

  if (modelProviderId && modelProviderId !== "openai" && !customProvider) {
    return { elsewhere: "unsupported-provider" };
  }

  if (customProvider) {
    if (!isWebAddress(customProvider.base_url)) return { elsewhere: "unsupported-provider" };
    upstream = customProvider.base_url.trim();
    const rawWire = typeof customProvider.wire_api === "string" ? customProvider.wire_api.trim() : "responses";
    if (rawWire === "responses") {
      wireApi = "responses";
      api = "openai-responses";
    } else if (rawWire === "chat") {
      wireApi = "chat";
      api = "openai-completions";
    } else {
      return { elsewhere: "unsupported-provider" };
    }
    providerName = typeof customProvider.name === "string" && customProvider.name.trim() ? customProvider.name.trim() : modelProviderId;

    if (isPlainObject(customProvider.http_headers)) {
      for (const [hName, hVal] of Object.entries(customProvider.http_headers)) {
        if (typeof hVal !== "string") return { elsewhere: "unsupported-provider" };
        headers.push([hName, hVal]);
      }
    }
    if (isPlainObject(customProvider.env_http_headers)) {
      for (const [hName, envName] of Object.entries(customProvider.env_http_headers)) {
        if (typeof envName !== "string" || !envName.trim()) return { elsewhere: "unsupported-provider" };
        keyVariables.add(envName);
        const val = environment[envName]?.trim();
        if (!val) return { elsewhere: "no-key" };
        headers.push([hName, val]);
      }
    }

    const envKeyName = typeof customProvider.env_key === "string" ? customProvider.env_key.trim() : "";
    if (envKeyName) {
      keyVariables.add(envKeyName);
      const val = environment[envKeyName]?.trim();
      if (!val) return { elsewhere: "no-key" };
      key = val;
    } else if (customProvider.requires_openai_auth === true) {
      const apiKey = environment.OPENAI_API_KEY?.trim() || (typeof auth?.OPENAI_API_KEY === "string" ? auth.OPENAI_API_KEY.trim() : "");
      if (!apiKey) return { elsewhere: hasChatGptOAuth(auth) ? "signs-in" : "no-key" };
      key = apiKey;
    } else {
      key = "";
    }
    families = explicitIds.length > 0 && customProvider.requires_openai_auth !== true ? [] : CODEX_FAMILIES;
  } else {
    const apiKey = environment.OPENAI_API_KEY?.trim() || (typeof auth?.OPENAI_API_KEY === "string" ? auth.OPENAI_API_KEY.trim() : "");
    if (!apiKey) return { elsewhere: hasChatGptOAuth(auth) ? "signs-in" : "no-key" };
    const rawBase = environment.OPENAI_BASE_URL?.trim() || (typeof config?.openai_base_url === "string" ? config.openai_base_url.trim() : "") || OPENAI_API;
    if (!isWebAddress(rawBase)) return { elsewhere: "unsupported-provider" };
    upstream = rawBase;
    api = "openai-responses";
    wireApi = "responses";
    providerName = "OpenAI";
    key = apiKey;
    families = CODEX_FAMILIES;
  }

  const route: ModelRoute = {
    upstream,
    api,
    key,
    keyHeader: "authorization",
    headers,
    models: { families, ids: explicitIds },
  };

  const top: Record<string, unknown> = {
    model_provider: "mirador",
    check_for_update_on_startup: false,
  };
  if (chosenModel) top.model = chosenModel;
  if (typeof config?.model_reasoning_effort === "string" && config.model_reasoning_effort.trim()) {
    top.model_reasoning_effort = config.model_reasoning_effort.trim();
  }
  if (typeof config?.service_tier === "string" && config.service_tier.trim()) {
    top.service_tier = config.service_tier.trim();
  }

  const inVm: CodexModelInVm = { top, wireApi, providerName, catalogJson };
  const secrets = secretsOf(route);
  if (holdsASecret(secrets)(JSON.stringify(inVm))) return { elsewhere: "unsupported-provider" };
  return { routes: [route], inVm, keyVariables: [...keyVariables].sort() };
}

/** Renders the VM's CODEX_HOME/config.toml pointing at `modelBaseUrl` with no secrets. */
export function codexConfigTomlInVm(inVm: CodexModelInVm, modelBaseUrl: string, configFolder: string): string {
  const top: Record<string, unknown> = {
    ...inVm.top,
    ...(inVm.catalogJson ? { model_catalog_json: `${configFolder}/models.json` } : {}),
  };
  return formatCodexConfigToml({
    top,
    modelProviders: {
      mirador: {
        name: inVm.providerName,
        base_url: modelBaseUrl,
        wire_api: inVm.wireApi,
        env_key: "OPENAI_API_KEY",
      },
    },
  });
}

function keyEnvironmentOf(profile: Profile, { variables }: EnvironmentChoices): Record<string, string> {
  try {
    return Object.fromEntries(Object.entries(profileEnvironmentToCome(profile)).filter(([name]) => variables[name] !== false));
  } catch {
    return {};
  }
}

/** Resolves a Codex profile's sandbox model proxy setup from CODEX_HOME and its environment. */
export function codexSandboxSetupFor(profile: Profile, choices: EnvironmentChoices, roomModel: string | null = null): CodexSandboxSetup {
  const environment = keyEnvironmentOf(profile, choices);
  const homeDir = environment.HOME || environment.USERPROFILE || homedir();
  const codexHome = codexHomeOf(environment, homeDir);
  const config = readCodexConfigToml(join(codexHome, "config.toml"));
  const auth = readJsonObject(join(codexHome, "auth.json"));
  let catalogJson: string | null = null;
  if (typeof config?.model_catalog_json === "string" && config.model_catalog_json.trim()) {
    const expanded = expandHome(config.model_catalog_json.trim(), homeDir);
    const resolvedPath = isAbsolute(expanded) ? expanded : resolve(codexHome, expanded);
    if (existsSync(resolvedPath)) {
      try {
        catalogJson = readFileSync(resolvedPath, "utf8");
      } catch {
        catalogJson = null;
      }
    }
  }
  return codexSandboxSetupOf(config, auth, catalogJson, environment, roomModel ?? profile.model);
}
