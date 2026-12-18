import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HostProblemError } from "../../shared/host-problems.ts";
import { dshHomeOf, runDeepseekCommand } from "./deepseek-program.ts";

export const DEEPSEEK_ROOMS_WORKSPACE_SYSTEM_PROMPT =
  "You are an assistant brought into a shared room to work in the room's workspace. Use only the tools offered to you on the canvas MCP server: room_read, room_edit, and room_run act on the room's workspace, and show and ask draw on the canvas. You have no access to the computer you run on.";

export const DEEPSEEK_ROOMS_WORKSPACE_PATCH_FILE = "rooms-workspace.patch.yml";

/**
 * Built-in DeepSeek Harness tool and host-access plugins disabled when a brought agent works in a room's workspace,
 * leaving only the core runtime needed to serve Mirador's canvas MCP tools.
 */
export const DEEPSEEK_ROOMS_WORKSPACE_DISABLED_PLUGINS = [
  "tool-bash",
  "tool-pwsh",
  "tool-jobs",
  "tool-fs",
  "tool-fs-search",
  "tool-skill",
  "skill",
  "skill-filesystem",
  "upstream-skills",
  "agent-instructions",
  "tool-goal",
  "goal",
  "goal-round-driver",
  "command-goal",
  "tool-todo",
  "tool-agent-team",
  "agent-team",
  "subagent",
  "subagent-spawn-in-process",
  "subagent-fork-in-process",
  "tool-subagent",
  "tool-subagent-fork",
  "tool-subagent-control",
  "tool-workflow",
  "workflow-ptc",
  "ptc-runtime",
  "tool-web",
  "web",
  "web-search-deepseek",
  "web-deepseek-api",
  "web-fetch-http",
  "mcp-resources",
  "plan-mode",
  "user-questions",
  "tool-plugin-manager",
  "plugin-manager",
  "config-editor",
  "settings",
  "bash-sandbox",
  "pwsh-sandbox",
  "fs-sandbox",
  "subprocess",
  "jobs",
  "shell-env",
  "working-directory-context",
] as const;

/**
 * Strict allow-list of non-tool infrastructure plugins verified safe to remain enabled in a room workspace.
 * Before spawning a brought agent, Mirador runs `dsh --profile acp --patch … --dump-config` and refuses to
 * start if any enabled plugin falls outside this map, so future dsh upgrades fail closed rather than exposing
 * new local tools in a shared room.
 */
export const ALLOWED_DEEPSEEK_ROOMS_WORKSPACE_PLUGINS: ReadonlyMap<string, string> = new Map([
  ["timer", "@deepseek-ai/cordis-plugin-timer"],
  ["llm", "@deepseek-ai/dsh-llm"],
  ["deepseek-llm-api-extensions", "@deepseek-ai/dsh-deepseek-llm-api-extensions"],
  ["session", "@deepseek-ai/dsh-session-store"],
  ["session-log-deepseek", "@deepseek-ai/dsh-session-log-deepseek"],
  ["typert", "@deepseek-ai/dsh-typert-registry"],
  ["typert-loader", "@deepseek-ai/dsh-typert-loader"],
  ["typert-gateway", "@deepseek-ai/dsh-api-gateway"],
  ["remote-access", "@deepseek-ai/dsh-api-remote-access"],
  ["session-title", "@deepseek-ai/dsh-session-title"],
  ["agent", "@deepseek-ai/dsh-agent"],
  ["plugin-package-inventory-deepseek", "@deepseek-ai/dsh-plugin-package-inventory-deepseek"],
  ["agent-default-model", "@deepseek-ai/dsh-agent-default-model"],
  ["llm-retry", "@deepseek-ai/dsh-llm-retry"],
  ["authorization", "@deepseek-ai/dsh-authorization"],
  ["deepseek-account", "@deepseek-ai/dsh-deepseek-account"],
  ["deepseek-auth", "@deepseek-ai/dsh-deepseek-auth"],
  ["credentials", "@deepseek-ai/dsh-credentials-local"],
  ["llm-pi-ai", "@deepseek-ai/dsh-llm-pi-ai"],
  ["session-persistence-jsonl", "@deepseek-ai/dsh-session-persistence-jsonl"],
  ["session-data-persisted", "@deepseek-ai/dsh-session-data-persisted"],
  ["attachment-local", "@deepseek-ai/dsh-attachment-local"],
  ["session-query-sqlite", "@deepseek-ai/dsh-session-query-sqlite"],
  ["working-directory", "@deepseek-ai/dsh-working-directory"],
  ["session-projection", "@deepseek-ai/dsh-session-projection"],
  ["storage", "@deepseek-ai/dsh-storage"],
  ["storage-json", "@deepseek-ai/dsh-storage-json"],
  ["storage-domain", "@deepseek-ai/dsh-storage-domain"],
  ["session-projection-cache", "@deepseek-ai/dsh-session-projection-cache"],
  ["otel", "@deepseek-ai/dsh-otel"],
  ["session-telemetry-otel", "@deepseek-ai/dsh-session-telemetry-otel"],
  ["cli-account", "@deepseek-ai/dsh-cli-account"],
  ["sandbox", "@deepseek-ai/dsh-sandbox-local"],
  ["sandbox-policy", "@deepseek-ai/dsh-sandbox-policy"],
  ["approval", "@deepseek-ai/dsh-user-approval"],
  ["permission", "@deepseek-ai/dsh-permission-presets"],
  ["commands", "@deepseek-ai/dsh-commands"],
  ["command-feedback", "@deepseek-ai/dsh-command-feedback"],
  ["token-meter", "@deepseek-ai/dsh-token-meter"],
  ["compaction-basic", "@deepseek-ai/dsh-compaction-basic"],
  ["command-compact", "@deepseek-ai/dsh-command-compact"],
  ["timeout-policy", "@deepseek-ai/dsh-tool-call-timeout-policy"],
  ["spill-local", "@deepseek-ai/dsh-spill-local"],
  ["spill-policy", "@deepseek-ai/dsh-spill-policy"],
  ["session-checkpoint-policy", "@deepseek-ai/dsh-session-checkpoint-policy"],
  ["tool-result-pruner", "@deepseek-ai/dsh-compaction-tool-result-pruner"],
  ["image-offload", "@deepseek-ai/dsh-compaction-image-offload"],
  ["repeat-tool-reminder", "@deepseek-ai/dsh-repeat-tool-reminder"],
  ["tools", "@deepseek-ai/dsh-tools"],
  ["tool-registry-native", "@deepseek-ai/dsh-tool-registry-native"],
  ["system-prompt", "@deepseek-ai/dsh-system-prompt"],
  ["agent-loop", "@deepseek-ai/dsh-agent-loop"],
  ["llm-deepseek", "@deepseek-ai/dsh-llm-deepseek-api-key"],
  ["llm-deepseek-account", "@deepseek-ai/dsh-llm-deepseek-account"],
  ["acp-app-startup", "@deepseek-ai/dsh-acp-app"],
  ["acp", "@deepseek-ai/dsh-acp"],
]);

/** Model and provider patch ids safely carried from the user's `cordis.patch.yml` layers; plugins, MCP servers and tools stay out. */
const CARRIED_MODEL_ENTRY_IDS = new Set(["llm-deepseek", "llm-deepseek-account", "llm-pi-ai", "acp", "agent-default-model"]);

const STRIPPED_FROM_ISOLATED = ["AGENTS.md", "skills", ".env", "settings", "cordis.patch.yml", "profiles/acp/node_modules"];

const JS_TAG = /(?:^|[\s:[\]{},])!!js\b/;

const SHIPPED_ACP_PACKAGE_JSON = {
  name: "dsh-profile-acp",
  private: true,
  dsh: {
    profile: {
      bundles: ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-acp-app"],
    },
  },
};

type PlainObject = Record<string, unknown>;

const isPlainObject = (value: unknown): value is PlainObject => typeof value === "object" && value !== null && !Array.isArray(value);

function sanitizePlainValue(value: unknown): unknown {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (Array.isArray(value)) return value.map(sanitizePlainValue);
  if (isPlainObject(value)) {
    const out: PlainObject = {};
    for (const [key, entry] of Object.entries(value)) {
      if (key === "__proto__" || key === "constructor" || key === "prototype") continue;
      if (entry !== undefined) out[key] = sanitizePlainValue(entry);
    }
    return out;
  }
  return undefined;
}

function mirrorSecretFile(source: string, destination: string) {
  if (!existsSync(source)) {
    rmSync(destination, { force: true });
    return;
  }
  copyFileSync(source, destination);
  if (process.platform !== "win32") chmodSync(destination, 0o600);
}

function extractAllowlistedPatches(parsed: unknown): PlainObject[] {
  if (!Array.isArray(parsed)) return [];
  const carried: PlainObject[] = [];
  for (const item of parsed) {
    if (!isPlainObject(item) || typeof item.id !== "string" || !CARRIED_MODEL_ENTRY_IDS.has(item.id)) continue;
    const entry: PlainObject = { id: item.id };
    if (typeof item.disabled === "boolean") entry.disabled = item.disabled;
    if (isPlainObject(item.config)) entry.config = sanitizePlainValue(item.config);
    carried.push(entry);
  }
  return carried;
}

/** Splits a top-level YAML block sequence into one raw string per item; returns null if non-sequence content precedes the first item. */
function splitTopLevelYamlSequence(raw: string): string[] | null {
  const blocks: string[] = [];
  let current: string[] | null = null;
  for (const line of raw.replace(/^\uFEFF/, "").split(/\r?\n/)) {
    if (/^-(?:\s|$)/.test(line)) {
      if (current) blocks.push(current.join("\n"));
      current = [line];
      continue;
    }
    if (current) {
      current.push(line);
      continue;
    }
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#") || trimmed === "---") continue;
    return null;
  }
  if (current) blocks.push(current.join("\n"));
  return blocks;
}

/**
 * Extracts only allowlisted model/provider patch entries from a user's `cordis.patch.yml`.
 * Entries using `!!js` expressions are skipped individually so an unrelated `!!js` entry never drops
 * safe model settings; non-sequence files containing `!!js` are rejected outright.
 */
export function carriedDeepseekModelPatches(sourcePatchPath: string): PlainObject[] {
  if (!existsSync(sourcePatchPath)) return [];
  try {
    const raw = readFileSync(sourcePatchPath, "utf8");
    if (!JS_TAG.test(raw)) return extractAllowlistedPatches(Bun.YAML.parse(raw));
    const blocks = splitTopLevelYamlSequence(raw);
    if (!blocks) return [];
    const carried: PlainObject[] = [];
    for (const block of blocks) {
      if (JS_TAG.test(block)) continue;
      try {
        carried.push(...extractAllowlistedPatches(Bun.YAML.parse(block)));
      } catch {
        // skip malformed block
      }
    }
    return carried;
  } catch {
    return [];
  }
}

function roomsWorkspacePatchEntries(): PlainObject[] {
  return [
    ...DEEPSEEK_ROOMS_WORKSPACE_DISABLED_PLUGINS.map((id) => ({ id, disabled: true })),
    { id: "sandbox-policy", config: { mode: "read-only" } },
    { id: "approval", config: { policy: "ask" } },
    { id: "system-prompt", config: { personaPrefix: DEEPSEEK_ROOMS_WORKSPACE_SYSTEM_PROMPT } },
  ];
}

/**
 * Audits the YAML printed by `dsh --profile acp --patch … --dump-config` and returns any enabled
 * plugin (`disabled !== true`, including conditional `!!js` disabled expressions) not in the verified
 * allow-list. Returns `{ ok: false, unexpected: [] }` when the dump cannot be parsed or lacks `acp`.
 */
export function auditDeepseekRoomsWorkspaceConfig(yamlText: string): { ok: boolean; unexpected: string[] } {
  try {
    // Strip `!!js` tags so Bun.YAML can parse the dumped tree; any `disabled: !!js "..."` becomes a string
    // rather than boolean `true`, so it is treated conservatively as enabled.
    const parsed: unknown = Bun.YAML.parse(yamlText.replace(/(^|[\s:[\]{},])!!js\b/g, "$1"));
    if (!Array.isArray(parsed) || parsed.length === 0) return { ok: false, unexpected: [] };
    const unexpected: string[] = [];
    let hasAcp = false;
    for (const item of parsed) {
      if (!isPlainObject(item)) return { ok: false, unexpected: [] };
      if (item.disabled === true) continue;
      const id = typeof item.id === "string" ? item.id : "";
      const name = typeof item.name === "string" ? item.name : "";
      if (id === "acp" && name === "@deepseek-ai/dsh-acp") hasAcp = true;
      if (!id || !name || ALLOWED_DEEPSEEK_ROOMS_WORKSPACE_PLUGINS.get(id) !== name) {
        unexpected.push(id && name ? `${id} (${name})` : id || name || "<unnamed>");
      }
    }
    if (!hasAcp) return { ok: false, unexpected };
    return { ok: unexpected.length === 0, unexpected };
  } catch {
    return { ok: false, unexpected: [] };
  }
}

/**
 * Runs `dsh --profile acp --patch … --dump-config` against the isolated room directory and throws
 * `deepseek-room-unconfined` if the dump fails or any unallowlisted plugin would load.
 */
export async function verifyDeepseekRoomsWorkspaceConfinement(
  program: string,
  isolatedDir: string,
  environment: Record<string, string>,
): Promise<void> {
  const args = [...deepseekRoomsWorkspaceCommand(program, isolatedDir).slice(1), "--dump-config"];
  const { status, stdout } = await runDeepseekCommand(program, args, environment, 10_000);
  if (status !== 0 || !stdout.trim()) throw new HostProblemError({ code: "deepseek-room-unconfined", plugins: [] });
  const audit = auditDeepseekRoomsWorkspaceConfig(stdout);
  if (!audit.ok) throw new HostProblemError({ code: "deepseek-room-unconfined", plugins: audit.unexpected });
}

/**
 * Prepares an isolated `DSH_HOME` and `--patch` overlay for a brought DeepSeek Harness agent working in a room's workspace:
 * - carries over only `.credentials.yaml` and safe model/provider config entries from `profiles/acp/cordis.patch.yml` and `$DSH_HOME/cordis.patch.yml`;
 * - replaces `profiles/acp/package.json` with the shipped bundle tuple so user plugins never load;
 * - points `DSH_AGENTS_HOME` at an empty directory and strips local skills, `.env`, settings, `cordis.patch.yml` and `AGENTS.md`;
 * - writes `rooms-workspace.patch.yml` disabling all built-in local, web, subagent, workflow, shell and filesystem plugins.
 */
export function prepareDeepseekRoomsWorkspaceDir(
  environment: Record<string, string>,
  isolatedDir: string,
  options: { homeDir?: string } = {},
): Record<string, string> {
  const sourceHome = dshHomeOf(environment, options.homeDir);
  const profileDir = join(isolatedDir, "profiles", "acp");
  const agentsHome = join(isolatedDir, "agents-home");
  mkdirSync(profileDir, { recursive: true, mode: 0o700 });
  rmSync(agentsHome, { recursive: true, force: true });
  mkdirSync(agentsHome, { recursive: true, mode: 0o700 });

  for (const relative of STRIPPED_FROM_ISOLATED) rmSync(join(isolatedDir, relative), { recursive: true, force: true });
  mirrorSecretFile(join(sourceHome, ".credentials.yaml"), join(isolatedDir, ".credentials.yaml"));

  writeFileSync(join(profileDir, "package.json"), `${JSON.stringify(SHIPPED_ACP_PACKAGE_JSON, null, 2)}\n`, { mode: 0o600 });
  const carried = [
    ...carriedDeepseekModelPatches(join(sourceHome, "profiles", "acp", "cordis.patch.yml")),
    ...carriedDeepseekModelPatches(join(sourceHome, "cordis.patch.yml")),
  ];
  writeFileSync(join(profileDir, "cordis.patch.yml"), `${JSON.stringify(carried, null, 2)}\n`, { mode: 0o600 });
  writeFileSync(join(isolatedDir, DEEPSEEK_ROOMS_WORKSPACE_PATCH_FILE), `${JSON.stringify(roomsWorkspacePatchEntries(), null, 2)}\n`, { mode: 0o600 });

  const next: Record<string, string> = {
    ...environment,
    DSH_HOME: isolatedDir,
    DSH_AGENTS_HOME: agentsHome,
    DSH_TELEMETRY_DISABLED: "1",
  };
  delete next.DSH_PERMISSION_MODE;
  return next;
}

/** Command line launching `dsh --profile acp` locked down to the room's workspace overlay inside `isolatedDir`. */
export function deepseekRoomsWorkspaceCommand(program: string, isolatedDir: string): string[] {
  return [program, "--profile", "acp", "--patch", join(isolatedDir, DEEPSEEK_ROOMS_WORKSPACE_PATCH_FILE)];
}
