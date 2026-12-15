import type { Profile } from "../../shared/model.ts";
import type { EnvironmentChoices } from "../../shared/room-agent-setup.ts";
import type { CopilotModelElsewhere } from "../../shared/sandbox.ts";
import { profileEnvironmentToCome } from "../acp/harnesses.ts";
import { holdsASecret } from "./agent-environment.ts";
import { secretsOf, type ModelApi, type ModelRoute } from "./model-proxy.ts";

/** Copilot BYOK env values placed inside the VM (pointing at Mirador's model proxy with a placeholder key). */
export interface CopilotModelInVm {
  providerType: "openai" | "anthropic";
  wireApi?: "completions" | "responses";
  keyVariable: "COPILOT_PROVIDER_API_KEY" | "COPILOT_PROVIDER_BEARER_TOKEN";
  model?: string;
  wireModel?: string;
}

export interface CopilotThroughProxy {
  routes: ModelRoute[];
  inVm: CopilotModelInVm;
}

export type CopilotSandboxSetup = CopilotThroughProxy | { elsewhere: CopilotModelElsewhere };

const isWebAddress = (value: unknown): value is string => typeof value === "string" && /^https?:\/\//.test(value.trim());

function parseProviderHeaders(raw: string | undefined): [string, string][] | null {
  const trimmed = raw?.trim();
  if (!trimmed) return [];
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
    const headers: [string, string][] = [];
    for (const [name, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value !== "string") return null;
      headers.push([name, value]);
    }
    return headers;
  } catch {
    return null;
  }
}

/**
 * Resolves how a Copilot BYOK profile reaches its model through the sandbox model proxy:
 * - Requires `COPILOT_PROVIDER_BASE_URL` (otherwise it signs in via GitHub Copilot OAuth -> `signs-in`)
 * - Rejects `COPILOT_PROVIDER_API_KEY_COMMAND` (`key-from-command`)
 * - Supports `COPILOT_PROVIDER_TYPE` = `openai` (`completions` | `responses`) and `anthropic`
 * - Requires `COPILOT_PROVIDER_API_KEY` or `COPILOT_PROVIDER_BEARER_TOKEN`, and at least one model ID
 */
export function copilotSandboxSetupOf(environment: Record<string, string>, profileModel: string | null = null): CopilotSandboxSetup {
  if (environment.COPILOT_PROVIDER_API_KEY_COMMAND?.trim()) return { elsewhere: "key-from-command" };
  const baseUrl = environment.COPILOT_PROVIDER_BASE_URL?.trim();
  if (!baseUrl) return { elsewhere: "signs-in" };
  if (!isWebAddress(baseUrl)) return { elsewhere: "unsupported-provider" };

  const rawType = (environment.COPILOT_PROVIDER_TYPE?.trim() || "openai").toLowerCase();
  if (rawType !== "openai" && rawType !== "anthropic") return { elsewhere: "unsupported-provider" };
  const providerType: "openai" | "anthropic" = rawType;

  let api: ModelApi;
  let wireApi: "completions" | "responses" | undefined;
  if (providerType === "anthropic") {
    api = "anthropic-messages";
  } else {
    const rawWire = (environment.COPILOT_PROVIDER_WIRE_API?.trim() || "completions").toLowerCase();
    if (rawWire !== "completions" && rawWire !== "responses") return { elsewhere: "unsupported-provider" };
    wireApi = rawWire;
    api = rawWire === "responses" ? "openai-responses" : "openai-completions";
  }

  const bearer = environment.COPILOT_PROVIDER_BEARER_TOKEN?.trim();
  const apiKey = environment.COPILOT_PROVIDER_API_KEY?.trim();
  if (!bearer && !apiKey) return { elsewhere: "no-key" };

  const keyVariable: CopilotModelInVm["keyVariable"] = bearer ? "COPILOT_PROVIDER_BEARER_TOKEN" : "COPILOT_PROVIDER_API_KEY";
  const key = bearer || apiKey!;
  const keyHeader: ModelRoute["keyHeader"] = bearer ? "authorization" : api === "anthropic-messages" ? "x-api-key" : "authorization";

  const headers = parseProviderHeaders(environment.COPILOT_PROVIDER_HEADERS);
  if (headers === null) return { elsewhere: "unsupported-provider" };

  const model = environment.COPILOT_MODEL?.trim() || undefined;
  const wireModel = environment.COPILOT_PROVIDER_WIRE_MODEL?.trim() || undefined;
  const ids = [...new Set([wireModel, model, profileModel?.trim()].filter((x): x is string => Boolean(x)))];
  if (ids.length === 0) return { elsewhere: "no-model" };

  const route: ModelRoute = {
    upstream: baseUrl,
    api,
    key,
    keyHeader,
    headers,
    models: { families: [], ids },
  };
  const inVm: CopilotModelInVm = {
    providerType,
    ...(wireApi ? { wireApi } : {}),
    keyVariable,
    ...(model ? { model } : {}),
    ...(wireModel ? { wireModel } : {}),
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

/** Resolves a Copilot profile's sandbox model proxy setup from its environment. */
export function copilotSandboxSetupFor(profile: Profile, choices: EnvironmentChoices, roomModel: string | null = null): CopilotSandboxSetup {
  return copilotSandboxSetupOf(keyEnvironmentOf(profile, choices), roomModel ?? profile.model);
}
