import type { ToolCallUpdate } from "@agentclientprotocol/sdk/unstable";

/**
 * codex-acp sends an MCP tool's call as a command titled `mcp.<server>.<tool>`; it goes by the name Claude Code gives
 * such calls, `mcp__<server>__<tool>`.
 */
export function codexMcpToolName(update: { _meta?: { [key: string]: unknown } | null; rawInput?: unknown }) {
  if (update._meta?.is_mcp_tool_call !== true) return null;
  const { server, tool } = (update.rawInput ?? {}) as { server?: unknown; tool?: unknown };
  return typeof server === "string" && typeof tool === "string" ? `mcp__${server}__${tool}` : null;
}

const ANTIGRAVITY_LAZY_MCP_TOOL = "call_mcp_tool";

/** Antigravity 1.5.27 offers an MCP server's lazy tools only through `call_mcp_tool`, which names the server and tool in its input. */
function lazyMcpToolName(rawInput: unknown) {
  const { ServerName, ToolName } = (rawInput ?? {}) as { ServerName?: unknown; ToolName?: unknown };
  return typeof ServerName === "string" && typeof ToolName === "string" && ServerName !== "" && ToolName !== "" ? `mcp__${ServerName}__${ToolName}` : null;
}

/**
 * Antigravity names an MCP tool `mcp_<server>_<tool>` and titles its call "Run mcp_<server>_<tool>"; it goes by Claude
 * Code's name, `mcp__<server>__<tool>`. The server's name ends at the first underscore, as the canvas server's does.
 */
export function antigravityMcpToolName(update: { name?: unknown; title?: string | null; rawInput?: unknown }) {
  const { name, title } = update;
  if (name === ANTIGRAVITY_LAZY_MCP_TOOL) return lazyMcpToolName(update.rawInput);
  if (typeof name !== "string" || title !== `Run ${name}`) return null;
  const [, server, tool] = /^mcp_([^_]+)_(.+)$/.exec(name) ?? [];
  return server && tool ? `mcp__${server}__${tool}` : null;
}

/** claude-agent-acp titles an MCP tool's call "<server>: <tool>"; it goes by the tool's own name, which the call's meta keeps. */
export function claudeCodeMcpToolName(update: { _meta?: { [key: string]: unknown } | null }) {
  const { toolName } = (update._meta?.claudeCode ?? {}) as { toolName?: unknown };
  return typeof toolName === "string" && toolName.startsWith("mcp__") ? toolName : null;
}

/** Vibe routes an MCP tool as `mcp_<server>.<tool>` and keeps that route in its tool-call metadata. */
export function vibeMcpToolName(update: { _meta?: { [key: string]: unknown } | null; title?: string | null }) {
  const { tool_name: toolName, effect_kind: effectKind } = update._meta ?? {};
  if (effectKind !== "tool" || typeof toolName !== "string" || (update.title != null && update.title !== toolName)) return null;
  const [, server, tool] = /^mcp_([^.]+)\.(.+)$/.exec(toolName) ?? [];
  return server && tool ? `mcp__${server}__${tool}` : null;
}

/** An MCP tool's call by Claude Code's name for it, from the agents that name or title such calls otherwise. */
export const mcpToolNameOf = (update: { _meta?: { [key: string]: unknown } | null; rawInput?: unknown; name?: unknown; title?: string | null }) =>
  claudeCodeMcpToolName(update) ?? codexMcpToolName(update) ?? antigravityMcpToolName(update) ?? vibeMcpToolName(update);

/** The one canvas tool through which agents run the plugin tools that are not in their tool list. */
export const USE_TOOL_TOOL = "use_tool";

/** A canvas tool's own name, as each agent prefixes it: `mcp__canvas__ask` in Claude Code, `canvas_ask` in opencode, `mcp_canvas_ask` in Antigravity. */
export const canvasToolName = (tool: string) => /^(?:mcp__canvas__|mcp_canvas_|mcp_canvas\.|canvas__|canvas_)(.+)$/.exec(tool)?.[1] ?? null;

/** A codex-acp MCP call's own arguments, unwrapped from its `{ server, tool, arguments }` wrapper. */
export function mcpArgumentsOf(rawInput: unknown, match?: { server?: string; tool?: string }): Record<string, unknown> | null {
  if (!rawInput || typeof rawInput !== "object") return null;
  const given = rawInput as { server?: unknown; tool?: unknown; arguments?: unknown };
  if (typeof given.server !== "string" || typeof given.tool !== "string") return null;
  if (match?.server !== undefined && given.server !== match.server) return null;
  if (match?.tool !== undefined && given.tool !== match.tool) return null;
  if (given.arguments && typeof given.arguments === "object" && !Array.isArray(given.arguments)) return given.arguments as Record<string, unknown>;
  if (given.arguments === undefined && Object.keys(given).every((key) => key === "server" || key === "tool")) return {};
  return null;
}

/** A use_tool call's payload: codex-acp puts an MCP call's arguments under `arguments`, beside the server and tool it names. */
export const useToolPayloadOf = (rawInput: unknown): { tool?: unknown; input?: unknown } =>
  (mcpArgumentsOf(rawInput, { server: "canvas", tool: USE_TOOL_TOOL }) ?? rawInput ?? {}) as { tool?: unknown; input?: unknown };

/** The tool a use_tool call names in its input, when it has one yet. */
const toolNamedIn = (rawInput: unknown): string | null => {
  const { tool } = useToolPayloadOf(rawInput);
  return typeof tool === "string" && tool !== "" ? tool : null;
};

/**
 * An MCP tool's call as "server · tool", or for a plugin's tool on the canvas server, "plugin's title · tool". A use_tool
 * call reads as the tool it ran, named in its raw input, whichever prefix the agent gives it.
 */
export function readableToolTitle(title: string, pluginToolTitles: Record<string, string>, rawInput?: unknown) {
  const wrapped = canvasToolName(title) === USE_TOOL_TOOL ? toolNamedIn(rawInput) : null;
  const mcpTool = title.match(/^mcp__(.+?)__(.+)$/);
  if (!mcpTool) return wrapped === null ? title : `${pluginToolTitles[wrapped] ?? "canvas"} · ${wrapped}`;
  const [, server = "", tool = ""] = mcpTool;
  const shown = wrapped ?? tool;
  const plugin = server === "canvas" ? pluginToolTitles[shown] : undefined;
  return `${plugin ?? server} · ${shown}`;
}

/** The tool an update is of, by the name its agent gives it. */
export const toolNameOf = (update: ToolCallUpdate & { name?: unknown }) => {
  const claudeName = ((update._meta?.claudeCode ?? {}) as { toolName?: unknown }).toolName;
  if (typeof claudeName === "string") return claudeName;
  const codexMcp = codexMcpToolName(update);
  if (codexMcp) return codexMcp;
  const vibeMcp = vibeMcpToolName(update);
  if (vibeMcp) return vibeMcp;
  if (typeof update.name === "string" && update.name) return update.name;
  return update.title || update.kind || "unknown";
};
