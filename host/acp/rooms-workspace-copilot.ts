import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { ROOMS_WORKSPACE_CANVAS_TOOLS } from "../canvas/tool-names.ts";
import { copilotHomeOf } from "../copilot-credits.ts";

const CANVAS_SERVER_NAME = "canvas";
const SAFE_TOOL_NAME = /^[A-Za-z0-9_.-]+$/;

/** Auth and model selection keys kept from ~/.copilot/config.json; trusted folders, URLs, hooks and MCP configs stay out. */
const KEPT_CONFIG_KEYS = ["logged_in_users", "last_logged_in_user", "model", "reasoning_effort", "context"] as const;

const STRIPPED_FROM_ISOLATED = ["mcp-config.json", "agents", "skills", "instructions", "plugins", "hooks"];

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

function mirrorSecretFile(source: string, destination: string) {
  if (!existsSync(source)) {
    rmSync(destination, { force: true });
    return;
  }
  copyFileSync(source, destination);
  if (process.platform !== "win32") chmodSync(destination, 0o600);
}

/** The canvas MCP tool names a brought Copilot agent working in a room's workspace may see and call. */
export function copilotRoomsWorkspaceTools(pluginToolNames: readonly string[] = []): string[] {
  const safePlugins = pluginToolNames.filter((name) => SAFE_TOOL_NAME.test(name));
  return [...new Set([...ROOMS_WORKSPACE_CANVAS_TOOLS, ...safePlugins])];
}

/**
 * The Copilot CLI invocation for a brought agent working in a room's workspace: disables built-in MCPs and custom
 * instructions, denies shell/write/url access, and restricts `--available-tools` solely to Mirador's canvas tools.
 */
export function copilotRoomsWorkspaceCommand(program: string, pluginToolNames: readonly string[] = []): string[] {
  const allowedTools = copilotRoomsWorkspaceTools(pluginToolNames);
  return [
    program,
    "--acp",
    "--allow-all-mcp-server-instructions",
    "--disable-builtin-mcps",
    "--no-custom-instructions",
    "--disallow-temp-dir",
    "--available-tools",
    ...allowedTools.map((tool) => `${CANVAS_SERVER_NAME}-${tool}`),
    "--deny-tool",
    "shell",
    "--deny-tool",
    "write",
    "--deny-tool",
    "url",
    ...allowedTools.flatMap((tool) => ["--allow-tool", `${CANVAS_SERVER_NAME}(${tool})`]),
  ];
}

/**
 * Prepares an isolated COPILOT_HOME for a brought Copilot agent working in a room's workspace, carrying over only
 * login/model keys of config.json (and hosts.json when present) and stripping COPILOT_ALLOW_ALL and custom instructions.
 */
export function copilotRoomsWorkspaceEnvironment(
  environment: Record<string, string>,
  isolatedDir: string,
  options: { homeDir?: string } = {},
): Record<string, string> {
  const sourceDir = environment.COPILOT_HOME ? copilotHomeOf(environment) : join(options.homeDir ?? environment.HOME ?? homedir(), ".copilot");
  mkdirSync(isolatedDir, { recursive: true, mode: 0o700 });
  mirrorSecretFile(join(sourceDir, "hosts.json"), join(isolatedDir, "hosts.json"));

  const userConfig = readJsonObject(join(sourceDir, "config.json"));
  const keptConfig: JsonObject = {};
  if (userConfig) {
    for (const key of KEPT_CONFIG_KEYS) {
      if (key in userConfig) keptConfig[key] = userConfig[key];
    }
  }
  writeFileSync(join(isolatedDir, "config.json"), `${JSON.stringify(keptConfig, null, 2)}\n`, { mode: 0o600 });

  for (const name of STRIPPED_FROM_ISOLATED) rmSync(join(isolatedDir, name), { recursive: true, force: true });

  const next: Record<string, string> = { ...environment, COPILOT_HOME: isolatedDir, COPILOT_AUTO_UPDATE: "false" };
  delete next.COPILOT_ALLOW_ALL;
  delete next.COPILOT_CUSTOM_INSTRUCTIONS_DIRS;
  return next;
}
