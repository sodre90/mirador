import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** Custom Antigravity agent name used when a brought agent works in a room's workspace. */
export const ANTIGRAVITY_ROOMS_WORKSPACE_AGENT = "mirador-room-worker";

export const ANTIGRAVITY_ROOMS_WORKSPACE_SYSTEM_PROMPT =
  "You are an assistant brought into a shared room to work in the room's workspace. Use only the tools offered to you on the canvas MCP server: room_read, room_edit, and room_run act on the room's workspace, and show and ask draw on the canvas. You have no access to the computer you run on.";

/** Local Antigravity permission actions denied in a room's workspace, or forced to ask in a room's own agent. */
export const ANTIGRAVITY_LOCAL_ACTIONS = [
  "read_file(*)",
  "write_file(*)",
  "command(*)",
  "unsandboxed(*)",
  "read_url(*)",
  "execute_url(*)",
] as const;

/** Model and auth keys kept from ~/.gemini/antigravity-cli/settings.json; permissions, trusted workspaces and modes stay out. */
const KEPT_SETTINGS_KEYS = ["modelProvider", "customModelsConfig", "gcp", "model", "orchestrator", "enableOverages"] as const;

const STRIPPED_CONFIG_ENTRIES = ["mcp_config.json", "hooks.json", "plugins", "rules", "skills", "AGENTS.md", "GEMINI.md"];
const STRIPPED_ROOT_ENTRIES = ["AGENTS.md", "GEMINI.md"];

type JsonObject = Record<string, unknown>;

const isJsonObject = (value: unknown): value is JsonObject => typeof value === "object" && value !== null && !Array.isArray(value);

function readJsonObject(path: string): JsonObject | null {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    return isJsonObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** Where a user's Antigravity CLI keeps settings.json on this computer. */
export function antigravitySettingsPath(environment: Record<string, string | undefined>, homeDir?: string): string {
  const home = homeDir ?? environment.HOME ?? environment.USERPROFILE ?? homedir();
  return join(home, ".gemini", "antigravity-cli", "settings.json");
}

function keptModelSettings(sourceSettingsPath: string): JsonObject {
  const userSettings = existsSync(sourceSettingsPath) ? readJsonObject(sourceSettingsPath) : null;
  const kept: JsonObject = {};
  if (userSettings) {
    for (const key of KEPT_SETTINGS_KEYS) {
      if (key in userSettings) kept[key] = userSettings[key];
    }
  }
  return kept;
}

function cleanStaleCustomizations(isolatedGeminiDir: string) {
  const configDir = join(isolatedGeminiDir, "config");
  for (const name of STRIPPED_CONFIG_ENTRIES) rmSync(join(configDir, name), { recursive: true, force: true });
  for (const name of STRIPPED_ROOT_ENTRIES) rmSync(join(isolatedGeminiDir, name), { recursive: true, force: true });
}

const ROOM_WORKER_AGENT_MD = `---
name: ${ANTIGRAVITY_ROOMS_WORKSPACE_AGENT}
description: Assistant brought into a shared room to work in the room's workspace
excludeDefaultComponents: true
mainAgent: true
subagent: false
tools: []
---
${ANTIGRAVITY_ROOMS_WORKSPACE_SYSTEM_PROMPT}
`;

/**
 * Prepares an isolated `--gemini-dir` for a brought Antigravity agent working in a room's workspace:
 * - carries over only model/provider settings from the user's settings.json while keeping HOME intact for OS keyring OAuth;
 * - defines a custom agent with `excludeDefaultComponents: true` and `tools: []` so all built-in local/web/subagent tools
 *   are removed and only Mirador's canvas MCP tools are exposed;
 * - layers explicit `permissions.deny` rules for all local file, command, and URL actions as defense in depth.
 */
export function prepareAntigravityRoomsWorkspaceDir(
  environment: Record<string, string>,
  isolatedGeminiDir: string,
  options: { homeDir?: string } = {},
): Record<string, string> {
  const cliDir = join(isolatedGeminiDir, "antigravity-cli");
  const agentsDir = join(isolatedGeminiDir, "config", "agents");
  mkdirSync(cliDir, { recursive: true, mode: 0o700 });
  mkdirSync(agentsDir, { recursive: true, mode: 0o700 });
  cleanStaleCustomizations(isolatedGeminiDir);

  const settings: JsonObject = {
    ...keptModelSettings(antigravitySettingsPath(environment, options.homeDir)),
    agentMode: "",
    allowNonWorkspaceAccess: false,
    permissions: {
      deny: [...ANTIGRAVITY_LOCAL_ACTIONS],
      allow: ["mcp(canvas/*)"],
    },
  };
  writeFileSync(join(cliDir, "settings.json"), `${JSON.stringify(settings, null, 2)}\n`, { mode: 0o600 });
  writeFileSync(join(agentsDir, `${ANTIGRAVITY_ROOMS_WORKSPACE_AGENT}.md`), ROOM_WORKER_AGENT_MD, { mode: 0o600 });

  return { ...environment, AGY_CLI_DISABLE_AUTO_UPDATE: "1" };
}

/** Command line launching `agy acp` locked down to the room's workspace agent inside `isolatedGeminiDir`. */
export function antigravityRoomsWorkspaceCommand(program: string, isolatedGeminiDir: string): string[] {
  return [program, "acp", "--gemini-dir", isolatedGeminiDir, "--include-default-customizations=false", "--agent", ANTIGRAVITY_ROOMS_WORKSPACE_AGENT];
}

/**
 * Prepares an isolated `--gemini-dir` for a room's own Antigravity agent running on this computer:
 * forces every local file read/write, shell command, and URL fetch to ask Mirador via ACP `session/request_permission`,
 * so Mirador's room permission preset governs every action rather than the user's personal allow rules or auto mode.
 */
export function prepareAntigravityRoomDir(
  environment: Record<string, string>,
  isolatedGeminiDir: string,
  options: { homeDir?: string } = {},
): Record<string, string> {
  const cliDir = join(isolatedGeminiDir, "antigravity-cli");
  mkdirSync(cliDir, { recursive: true, mode: 0o700 });
  cleanStaleCustomizations(isolatedGeminiDir);

  const settings: JsonObject = {
    ...keptModelSettings(antigravitySettingsPath(environment, options.homeDir)),
    agentMode: "",
    allowNonWorkspaceAccess: false,
    permissions: {
      ask: [...ANTIGRAVITY_LOCAL_ACTIONS],
    },
  };
  writeFileSync(join(cliDir, "settings.json"), `${JSON.stringify(settings, null, 2)}\n`, { mode: 0o600 });

  return { ...environment, AGY_CLI_DISABLE_AUTO_UPDATE: "1" };
}

/** Command line launching a room's own `agy acp` with its isolated `--gemini-dir`. */
export function antigravityRoomCommand(program: string, isolatedGeminiDir: string): string[] {
  return [program, "acp", "--gemini-dir", isolatedGeminiDir];
}
