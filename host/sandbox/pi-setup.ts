import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Profile } from "../../shared/model.ts";
import type { EnvironmentChoices } from "../../shared/room-agent-setup.ts";
import type { PiModelElsewhere } from "../../shared/sandbox.ts";
import { profileEnvironmentToCome } from "../acp/harnesses.ts";
import { holdsASecret } from "./agent-environment.ts";
import { secretsOf, type ModelApi, type ModelRoute } from "./model-proxy.ts";

/** What pi reads of its agent folder for its model, each file as parsed: null where it has none or it can't be read. */
export interface PiAgentFiles {
  models: unknown;
  settings: unknown;
  auth: unknown;
}

/** One model of a pi provider in the VM, with the index of the proxy route that serves it. */
export interface PiProviderModelInVm {
  model: Record<string, unknown>;
  routeIndex: number;
}

/** One models.json provider as the VM's pi gets it: without its address, key or headers, with its primary route index and each reachable model. */
export interface PiProviderInVm {
  routeIndex: number;
  provider: Record<string, unknown>;
  models: PiProviderModelInVm[];
}

/**
 * pi's reachable models.json providers as the VM's pi gets them, without their addresses, keys or headers (which the
 * model proxy keeps on this computer), and the settings that choose its model.
 */
export interface PiModelInVm {
  providers: Record<string, PiProviderInVm>;
  settings: Record<string, unknown>;
}

/** How a pi profile reaches its models through the model proxy: the routes, what the VM's pi gets, and the variables its keys and headers come from. */
export interface PiThroughProxy {
  routes: ModelRoute[];
  inVm: PiModelInVm;
  keyVariables: string[];
}

export type PiSandboxSetup = PiThroughProxy | { elsewhere: PiModelElsewhere };

const STOOD_IN_FOR: ModelApi[] = ["anthropic-messages", "openai-completions", "openai-responses", "google-generative-ai"];

const keyHeaderFor = (api: ModelApi, authHeader: unknown): ModelRoute["keyHeader"] => {
  if (authHeader === true) return "authorization";
  if (api === "anthropic-messages") return "x-api-key";
  if (api === "google-generative-ai") return "x-goog-api-key";
  return "authorization";
};

/** The settings that choose pi's model and how it asks for it; the rest name folders, packages and programs of this computer. */
const MODEL_SETTINGS = ["defaultProvider", "defaultModel", "defaultThinkingLevel", "enabledModels", "compaction", "httpIdleTimeoutMs", "retry"];

/** What of a provider the VM's pi never gets: the model proxy stands in for its address, key and headers, and the VM knows no other model of it. */
const KEPT_OF_THE_PROVIDER = ["baseUrl", "apiKey", "authHeader", "headers", "oauth", "models", "modelOverrides"];

/** What of a model the VM's pi gets from its provider or proxy instead. */
const KEPT_OF_A_MODEL = ["baseUrl", "api", "headers"];

type Named = Record<string, unknown>;

const isNamed = (value: unknown): value is Named => typeof value === "object" && value !== null && !Array.isArray(value);

const namedIn = (value: unknown, name: string): Named | null => (isNamed(value) && isNamed(value[name]) ? value[name] : null);

const without = (named: Named, kept: string[]) => Object.fromEntries(Object.entries(named).filter(([name]) => !kept.includes(name)));

const VARIABLE_REFERENCE = /\$(?:([$!])|\{([^}]*)\}|([A-Za-z_][A-Za-z0-9_]*))/g;

const VARIABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * A value of pi's config as pi resolves it: a command where it starts with `!`, else its text with `$NAME` and `${NAME}`
 * from the environment and `$$` and `$!` as `$` and `!`, undefined where a variable it names is unset or empty.
 */
export function piConfigValue(config: string, environment: Record<string, string>): { command: true } | { value: string | undefined; variables: string[] } {
  if (config.startsWith("!")) return { command: true };
  const variables: string[] = [];
  const value = config.replace(VARIABLE_REFERENCE, (reference, escaped?: string, braced?: string, bare?: string) => {
    if (escaped) return escaped;
    if (braced !== undefined && !VARIABLE_NAME.test(braced)) return reference;
    const name = braced ?? bare!;
    variables.push(name);
    return environment[name] ?? "";
  });
  return { value: variables.every((name) => environment[name]) ? value : undefined, variables };
}

type Resolved = { value: string; variables: string[] } | { elsewhere: PiModelElsewhere };

function resolved(config: string, environment: Record<string, string>): Resolved {
  const resolving = piConfigValue(config, environment);
  if ("command" in resolving) return { elsewhere: "key-from-command" };
  return resolving.value === undefined ? { elsewhere: "no-key" } : { value: resolving.value, variables: resolving.variables };
}

const ownEnvironmentOf = (credential: Named | null): Record<string, string> =>
  isNamed(credential?.env) ? Object.fromEntries(Object.entries(credential.env).filter((entry): entry is [string, string] => typeof entry[1] === "string" && entry[1] !== "")) : {};

/**
 * The provider's key as pi takes it: auth.json's credential where it has one, which shuts out models.json's key; an
 * OAuth sign-in being none the proxy can hold.
 */
function keyOf(provider: Named, credential: Named | null, environment: Record<string, string>): Resolved {
  if (credential?.type === "oauth" || provider.oauth !== undefined) return { elsewhere: "signs-in" };
  if (credential?.type === "api_key") return typeof credential.key === "string" ? resolved(credential.key, environment) : { elsewhere: "no-key" };
  return typeof provider.apiKey === "string" ? resolved(provider.apiKey, environment) : { elsewhere: "no-key" };
}

function mergedRawHeaders(providerHeaders: unknown, modelHeaders: unknown): [string, string][] | null {
  if (modelHeaders !== undefined && !isNamed(modelHeaders)) return null;
  const merged = new Map<string, [string, string]>();
  for (const source of [providerHeaders, modelHeaders]) {
    if (!isNamed(source)) continue;
    for (const [name, value] of Object.entries(source)) {
      if (typeof value === "string") merged.set(name.toLowerCase(), [name, value]);
    }
  }
  return [...merged.values()];
}

/** Headers with their values resolved, as pi does on each request: one it can't resolve fails the request, so the proxy can't stand in. */
function headersOf(provider: Named, model: Named, environment: Record<string, string>): { headers: [string, string][]; variables: string[] } | { elsewhere: PiModelElsewhere } {
  const given = mergedRawHeaders(provider.headers, model.headers);
  if (!given) return { elsewhere: "unsupported-provider" };
  const headers: [string, string][] = [];
  const variables: string[] = [];
  for (const [name, config] of given) {
    const value = resolved(config, environment);
    if ("elsewhere" in value) return value;
    headers.push([name, value.value]);
    variables.push(...value.variables);
  }
  return { headers, variables };
}

const apiOf = (provider: Named, model: Named) => model.api ?? provider.api;

const addressOf = (provider: Named, model: Named) => model.baseUrl ?? provider.baseUrl;

const isWebAddress = (value: unknown): value is string => typeof value === "string" && /^https?:\/\//.test(value);

const isStoodInFor = (api: unknown): api is ModelApi => STOOD_IN_FOR.includes(api as ModelApi);

const providerModelsOf = (provider: Named | null) => (Array.isArray(provider?.models) ? provider.models.filter(isNamed) : []);

/** The profile's chosen model (`provider/id` or bare `id`) over settings.json's defaultProvider and defaultModel. */
function chosenPiModel(
  providers: Named | null,
  settings: Named | null,
  profileModel: string | null,
): { providerId: string; provider: Named; modelId: string } | { elsewhere: PiModelElsewhere } {
  const fromProfile = profileModel?.trim() || null;
  const pick = (providerId: string, modelId: string) => {
    const provider = namedIn(providers, providerId);
    const chosen = providerModelsOf(provider).find(({ id }) => id === modelId);
    return provider && chosen ? { providerId, provider, modelId } : { elsewhere: "built-in-provider" as const };
  };
  if (fromProfile !== null) {
    const slash = fromProfile.indexOf("/");
    if (slash !== -1) {
      const providerId = fromProfile.slice(0, slash);
      const modelId = fromProfile.slice(slash + 1);
      return providerId && modelId ? pick(providerId, modelId) : { elsewhere: "built-in-provider" };
    }
    const defaultProvider = typeof settings?.defaultProvider === "string" ? settings.defaultProvider : null;
    if (defaultProvider) {
      const fromDefault = pick(defaultProvider, fromProfile);
      if (!("elsewhere" in fromDefault)) return fromDefault;
    }
    for (const [providerId, value] of Object.entries(providers ?? {})) {
      if (!isNamed(value)) continue;
      if (providerModelsOf(value).some(({ id }) => id === fromProfile)) return { providerId, provider: value, modelId: fromProfile };
    }
    return { elsewhere: "built-in-provider" };
  }
  const { defaultProvider, defaultModel } = settings ?? {};
  if (typeof defaultProvider !== "string" || typeof defaultModel !== "string") return { elsewhere: "no-default-model" };
  return pick(defaultProvider, defaultModel);
}

interface ResolvedModelTarget {
  id: string;
  model: Named;
  upstream: string;
  api: ModelApi;
  keyHeader: ModelRoute["keyHeader"];
  headers: [string, string][];
  variables: string[];
}

function resolveModelTarget(
  provider: Named,
  model: Named,
  keyEnvironment: Record<string, string>,
): ResolvedModelTarget | { elsewhere: PiModelElsewhere } {
  const id = typeof model.id === "string" && model.id.length > 0 ? model.id : null;
  const api = apiOf(provider, model);
  const upstream = addressOf(provider, model);
  if (!id || !isStoodInFor(api) || !isWebAddress(upstream)) return { elsewhere: "unsupported-provider" };
  const headers = headersOf(provider, model, keyEnvironment);
  if ("elsewhere" in headers) return headers;
  return {
    id,
    model,
    upstream,
    api,
    keyHeader: keyHeaderFor(api, provider.authHeader),
    headers: headers.headers,
    variables: headers.variables,
  };
}

const targetSignature = ({ upstream, api, keyHeader, headers }: Pick<ResolvedModelTarget, "upstream" | "api" | "keyHeader" | "headers">) =>
  JSON.stringify([upstream, api, keyHeader, headers]);

interface ResolvedProvider {
  providerId: string;
  providerMeta: Named;
  primaryApi: ModelApi;
  routes: ModelRoute[];
  models: PiProviderModelInVm[];
  keyVariables: string[];
  secrets: string[];
}

function buildProvider(
  providerId: string,
  provider: Named,
  credential: Named | null,
  environment: Record<string, string>,
  requiredModelId: string | null,
): ResolvedProvider | { elsewhere: PiModelElsewhere } {
  const providerModels = providerModelsOf(provider);
  const requiredModel = requiredModelId === null ? null : providerModels.find(({ id }) => id === requiredModelId) ?? null;
  if (requiredModelId !== null && !requiredModel) return { elsewhere: "built-in-provider" };
  if (providerModels.length === 0) return { elsewhere: "built-in-provider" };

  const keyEnvironment = { ...environment, ...ownEnvironmentOf(credential) };
  const key = keyOf(provider, credential, keyEnvironment);
  if ("elsewhere" in key) return key;

  const routes: ModelRoute[] = [];
  const routeIndexBySignature = new Map<string, number>();
  const models: PiProviderModelInVm[] = [];
  const variables = new Set<string>(key.variables);
  const secrets = new Set<string>([key.value]);
  let primaryApi: ModelApi | null = null;
  const providerMeta = without(provider, KEPT_OF_THE_PROVIDER);

  if (requiredModel) {
    const requiredTarget = resolveModelTarget(provider, requiredModel, keyEnvironment);
    if ("elsewhere" in requiredTarget) return requiredTarget;
    primaryApi = requiredTarget.api;
    const sig = targetSignature(requiredTarget);
    routeIndexBySignature.set(sig, 0);
    routes.push({
      upstream: requiredTarget.upstream,
      api: requiredTarget.api,
      key: key.value,
      keyHeader: requiredTarget.keyHeader,
      headers: requiredTarget.headers,
      models: { families: [], ids: [] },
    });
    requiredTarget.variables.forEach((variable) => variables.add(variable));
    requiredTarget.headers.forEach(([, value]) => secrets.add(value));
  }

  for (const model of providerModels) {
    const isRequired = requiredModel !== null && model === requiredModel;
    const target = resolveModelTarget(provider, model, keyEnvironment);
    if ("elsewhere" in target) {
      if (isRequired) return target;
      continue;
    }
    const candidateApi = primaryApi ?? target.api;
    const vmModel = {
      ...without(target.model, KEPT_OF_A_MODEL),
      ...(target.api !== candidateApi ? { api: target.api } : {}),
    };
    const modelSecrets = target.headers.map(([, value]) => value);
    const candidateSecrets = [...secrets, ...modelSecrets];
    const candidateText = JSON.stringify({ providerMeta, models: [...models.map((m) => m.model), vmModel] });
    if (holdsASecret(candidateSecrets)(candidateText)) {
      if (isRequired) return { elsewhere: "unsupported-provider" };
      continue;
    }
    if (primaryApi === null) primaryApi = target.api;
    const sig = targetSignature(target);
    let routeIndex = routeIndexBySignature.get(sig);
    if (routeIndex === undefined) {
      routeIndex = routes.length;
      routeIndexBySignature.set(sig, routeIndex);
      routes.push({
        upstream: target.upstream,
        api: target.api,
        key: key.value,
        keyHeader: target.keyHeader,
        headers: target.headers,
        models: { families: [], ids: [] },
      });
    }
    const route = routes[routeIndex]!;
    if (!route.models.ids.includes(target.id)) route.models.ids.push(target.id);
    models.push({ model: vmModel, routeIndex });
    target.variables.forEach((variable) => variables.add(variable));
    modelSecrets.forEach((secret) => secrets.add(secret));
  }

  if (primaryApi === null || routes.length === 0) return { elsewhere: "unsupported-provider" };
  return {
    providerId,
    providerMeta: { ...providerMeta, api: primaryApi },
    primaryApi,
    routes,
    models,
    keyVariables: [...variables],
    secrets: [...secrets],
  };
}

/**
 * How pi with these files and this environment reaches its models through the model proxy, or why the proxy can't stand
 * in for its model (the profile's choice, else settings.json's default): the chosen model has to be one of a
 * models.json provider's on an API the proxy speaks with a key of its own, and every other reachable models.json
 * provider and model is proxied alongside it on its own route.
 */
export function piSandboxSetupOf(
  { models, settings, auth }: PiAgentFiles,
  environment: Record<string, string>,
  profileModel: string | null = null,
): PiSandboxSetup {
  const settingsObject = isNamed(settings) ? settings : null;
  const allProviders = namedIn(models, "providers");
  const picked = chosenPiModel(allProviders, settingsObject, profileModel);
  if ("elsewhere" in picked) return picked;

  const { providerId: targetProvider, provider: primaryProvider, modelId: targetModel } = picked;
  const primary = buildProvider(targetProvider, primaryProvider, namedIn(auth, targetProvider), environment, targetModel);
  if ("elsewhere" in primary) return primary;

  const keptSettings: Named = {
    ...(settingsObject ? Object.fromEntries(Object.entries(settingsObject).filter(([name]) => MODEL_SETTINGS.includes(name))) : {}),
    defaultProvider: targetProvider,
    defaultModel: targetModel,
  };

  const routes: ModelRoute[] = [...primary.routes];
  const providers: Record<string, PiProviderInVm> = {
    [primary.providerId]: {
      routeIndex: 0,
      provider: primary.providerMeta,
      models: primary.models,
    },
  };
  const keyVariables = new Set<string>(primary.keyVariables);
  const allSecrets = new Set<string>(primary.secrets);

  if (holdsASecret([...allSecrets])(JSON.stringify({ providers, settings: keptSettings }))) {
    return { elsewhere: "unsupported-provider" };
  }

  for (const [providerId, rawProvider] of Object.entries(allProviders!)) {
    if (providerId === targetProvider || !isNamed(rawProvider)) continue;
    const built = buildProvider(providerId, rawProvider, namedIn(auth, providerId), environment, null);
    if ("elsewhere" in built) continue;
    const offset = routes.length;
    const entry: PiProviderInVm = {
      routeIndex: offset,
      provider: built.providerMeta,
      models: built.models.map(({ model, routeIndex }) => ({ model, routeIndex: offset + routeIndex })),
    };
    const nextSecrets = [...allSecrets, ...built.secrets];
    const nextProviders = { ...providers, [providerId]: entry };
    if (holdsASecret(nextSecrets)(JSON.stringify({ providers: nextProviders, settings: keptSettings }))) continue;
    routes.push(...built.routes);
    providers[providerId] = entry;
    built.keyVariables.forEach((variable) => keyVariables.add(variable));
    built.secrets.forEach((secret) => allSecrets.add(secret));
  }

  const inVm: PiModelInVm = { providers, settings: keptSettings };
  if (holdsASecret(routes.flatMap(secretsOf))(JSON.stringify(inVm))) return { elsewhere: "unsupported-provider" };
  return { routes, inVm, keyVariables: [...keyVariables] };
}

const parsedFile = (path: string): unknown => {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
};

/** pi's agent folder, as pi takes it from its environment. */
export const piAgentFolderOf = (environment: Record<string, string>) => {
  const named = environment.PI_CODING_AGENT_DIR;
  if (!named) return join(homedir(), ".pi", "agent");
  return named === "~" || named.startsWith("~/") ? join(homedir(), named.slice(1)) : named;
};

export const piAgentFilesIn = (folder: string): PiAgentFiles => ({
  models: parsedFile(join(folder, "models.json")),
  settings: parsedFile(join(folder, "settings.json")),
  auth: parsedFile(join(folder, "auth.json")),
});

/**
 * What pi resolves its key from on this computer: the profile's whole environment over this computer's, but for the
 * values a room's owner kept from its agent. The key goes no further than the model proxy, so it need not be among what
 * the agent is given.
 */
function keyEnvironmentOf(profile: Profile, { variables }: EnvironmentChoices) {
  try {
    return Object.fromEntries(Object.entries(profileEnvironmentToCome(profile)).filter(([name]) => variables[name] !== false));
  } catch {
    return {};
  }
}

/** How a pi profile's agent reaches its models through the model proxy, as its room or workspace gives it its environment. */
export function piSandboxSetupFor(profile: Profile, choices: EnvironmentChoices): PiSandboxSetup {
  const environment = keyEnvironmentOf(profile, choices);
  return piSandboxSetupOf(piAgentFilesIn(piAgentFolderOf(environment)), environment, profile.model);
}
