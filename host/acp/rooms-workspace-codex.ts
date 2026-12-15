import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";

export const CODEX_ROOMS_WORKSPACE_SYSTEM_PROMPT =
  "You are an assistant brought into a shared room to work in the room's workspace. Use only the tools offered to you: room_read, room_edit, and room_run act on the room's workspace, and show and ask draw on the canvas. You have no access to the computer you run on.";

/** Built-in Codex features disabled when a brought agent works in a room's workspace, leaving only Mirador's canvas MCP tools. */
export const CODEX_LOCKED_OFF_FEATURES = [
  "shell_tool",
  "unified_exec",
  "view_image",
  "browser_use",
  "computer_use",
  "apps",
  "plugins",
  "hooks",
  "multi_agent",
  "image_generation",
  "sleep_tool",
  "skill_search",
  "goals",
  "code_mode",
  "code_mode_host",
  "guardian_approval",
] as const;

const CARRIED_TOP_STRINGS = ["model", "model_provider", "model_reasoning_effort", "openai_base_url", "chatgpt_base_url", "service_tier"] as const;

const CARRIED_PROVIDER_KEYS = [
  "name",
  "base_url",
  "wire_api",
  "env_key",
  "env_key_instructions",
  "http_headers",
  "env_http_headers",
  "query_params",
  "requires_openai_auth",
  "request_max_retries",
  "stream_max_retries",
  "stream_idle_timeout_ms",
  "supports_websockets",
] as const;

const STRIPPED_FROM_ISOLATED = ["AGENTS.md", "CLAUDE.md", "skills", "plugins", "hooks", "prompts"];

type PlainObject = Record<string, unknown>;

const isPlainObject = (value: unknown): value is PlainObject => typeof value === "object" && value !== null && !Array.isArray(value);

const expandHome = (rawPath: string, homeDir: string) =>
  rawPath === "~" ? homeDir : rawPath.startsWith("~/") ? join(homeDir, rawPath.slice(2)) : rawPath;

/** Where Codex keeps its config, auth and sessions: CODEX_HOME, else ~/.codex. */
export function codexHomeOf(environment: Record<string, string | undefined>, homeDir = environment.HOME || environment.USERPROFILE || homedir()): string {
  const named = environment.CODEX_HOME?.trim();
  return named ? resolve(expandHome(named, homeDir)) : join(homeDir, ".codex");
}

/** Reads and parses a Codex TOML config file; null where missing or unreadable. */
export function readCodexConfigToml(path: string): PlainObject | null {
  if (!existsSync(path)) return null;
  try {
    const parsed: unknown = Bun.TOML.parse(readFileSync(path, "utf8"));
    return isPlainObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

const BARE_TOML_KEY = /^[A-Za-z0-9_-]+$/;

export const tomlKey = (key: string) => (BARE_TOML_KEY.test(key) ? key : JSON.stringify(key));

function tomlValue(value: unknown): string | null {
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (Array.isArray(value)) {
    const items = value.map(tomlValue);
    return items.every((item): item is string => item !== null) ? `[${items.join(", ")}]` : null;
  }
  if (isPlainObject(value)) {
    const entries = Object.entries(value).flatMap(([k, v]) => {
      const encoded = tomlValue(v);
      return encoded === null ? [] : [`${tomlKey(k)} = ${encoded}`];
    });
    return `{ ${entries.join(", ")} }`;
  }
  return null;
}

/** Serializes a Codex config object (top-level keys, `[features]`, and `[model_providers.<id>]`) to TOML. */
export function formatCodexConfigToml(config: {
  top: Record<string, unknown>;
  features?: Record<string, boolean>;
  modelProviders?: Record<string, PlainObject>;
}): string {
  const lines: string[] = [];
  for (const [key, value] of Object.entries(config.top)) {
    const encoded = tomlValue(value);
    if (encoded !== null) lines.push(`${tomlKey(key)} = ${encoded}`);
  }
  if (config.features && Object.keys(config.features).length > 0) {
    lines.push("", "[features]");
    for (const [key, value] of Object.entries(config.features)) lines.push(`${tomlKey(key)} = ${value ? "true" : "false"}`);
  }
  for (const [providerId, provider] of Object.entries(config.modelProviders ?? {})) {
    lines.push("", `[model_providers.${tomlKey(providerId)}]`);
    for (const [key, value] of Object.entries(provider)) {
      const encoded = tomlValue(value);
      if (encoded !== null) lines.push(`${tomlKey(key)} = ${encoded}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

/**
 * Links the sign-in rather than copying it: a ChatGPT sign-in's refresh token works once, so a copy that refreshed would
 * leave the user's own Codex signed out. Codex writes the file through the link. Copied where no link can be made.
 */
function linkSignIn(source: string, destination: string) {
  rmSync(destination, { force: true });
  if (!existsSync(source)) return;
  try {
    symlinkSync(source, destination);
  } catch {
    copyFileSync(source, destination);
    if (process.platform !== "win32") chmodSync(destination, 0o600);
  }
}

function carriedModelProviders(raw: unknown): Record<string, PlainObject> {
  if (!isPlainObject(raw)) return {};
  const kept: Record<string, PlainObject> = {};
  for (const [providerId, entry] of Object.entries(raw)) {
    if (!isPlainObject(entry)) continue;
    const provider: PlainObject = {};
    for (const key of CARRIED_PROVIDER_KEYS) {
      if (key in entry) provider[key] = entry[key];
    }
    if (Object.keys(provider).length > 0) kept[providerId] = provider;
  }
  return kept;
}

/**
 * Prepares an isolated CODEX_HOME for a brought Codex agent working in a room's workspace:
 * - links auth.json, and carries over only model/provider routing and any custom model catalog from config.toml;
 * - disables all built-in shell, patch, image, web, browser, computer, plugin, hook, app, and subagent tools so only
 *   Mirador's canvas MCP tools are offered;
 * - strips INITIAL_AGENT_MODE so the profile's full-access mode never overrides read-only lockdown.
 */
export function codexRoomsWorkspaceEnvironment(
  environment: Record<string, string>,
  isolatedDir: string,
  profileModel: string | null = null,
  options: { homeDir?: string } = {},
): Record<string, string> {
  const homeDir = options.homeDir ?? environment.HOME ?? homedir();
  const sourceDir = codexHomeOf(environment, homeDir);
  mkdirSync(isolatedDir, { recursive: true, mode: 0o700 });
  linkSignIn(join(sourceDir, "auth.json"), join(isolatedDir, "auth.json"));

  const userConfig = readCodexConfigToml(join(sourceDir, "config.toml"));
  const top: Record<string, unknown> = {};
  if (userConfig) {
    for (const key of CARRIED_TOP_STRINGS) {
      if (typeof userConfig[key] === "string" && userConfig[key].trim() !== "") top[key] = userConfig[key];
    }
    if (typeof userConfig.model_catalog_json === "string" && userConfig.model_catalog_json.trim() !== "") {
      const rawCatalog = expandHome(userConfig.model_catalog_json.trim(), homeDir);
      const sourceCatalog = isAbsolute(rawCatalog) ? rawCatalog : resolve(sourceDir, rawCatalog);
      const copiedCatalog = join(isolatedDir, "models.json");
      if (existsSync(sourceCatalog)) {
        copyFileSync(sourceCatalog, copiedCatalog);
        top.model_catalog_json = copiedCatalog;
      }
    }
  }
  const chosenModel = profileModel?.trim();
  if (chosenModel) top.model = chosenModel;

  top.web_search = "disabled";
  top.approval_policy = "on-request";
  top.approvals_reviewer = "user";
  top.sandbox_mode = "read-only";
  top.include_apply_patch_tool = false;
  top.check_for_update_on_startup = false;

  const features = Object.fromEntries(CODEX_LOCKED_OFF_FEATURES.map((name) => [name, false]));
  const modelProviders = carriedModelProviders(userConfig?.model_providers);
  writeFileSync(join(isolatedDir, "config.toml"), formatCodexConfigToml({ top, features, modelProviders }), { mode: 0o600 });

  for (const name of STRIPPED_FROM_ISOLATED) rmSync(join(isolatedDir, name), { recursive: true, force: true });

  const next: Record<string, string> = { ...environment, CODEX_HOME: isolatedDir };
  delete next.INITIAL_AGENT_MODE;
  return next;
}
