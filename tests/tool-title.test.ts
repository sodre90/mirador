import { expect, test } from "bun:test";
import type { SessionUpdate } from "@agentclientprotocol/sdk/unstable";
import type { StoredEvent } from "../shared/model.ts";
import { buildTimeline, type ToolBlock } from "../shared/timeline.ts";
import { canvasToolName, mcpToolNameOf, readableToolTitle, toolNameOf, vibeMcpToolName } from "../shared/tool-title.ts";

test("an MCP tool reads as server · tool, and a plugin's tool on the canvas server as the plugin's title · tool", () => {
  const plugins = { delegate: "Delegate" };
  expect(readableToolTitle("mcp__canvas__delegate", plugins)).toBe("Delegate · delegate");
  expect(readableToolTitle("mcp__canvas__show", plugins)).toBe("canvas · show");
  expect(readableToolTitle("mcp__github__delegate", plugins)).toBe("github · delegate");
  expect(readableToolTitle("Read a.ts", plugins)).toBe("Read a.ts");
});

test("a use_tool call reads as the plugin's title · the tool it ran, named in its input, under each agent's prefix", () => {
  const plugins = { review: "Code review" };
  const input = { tool: "review", input: { title: "Retry payments" } };
  expect(readableToolTitle("mcp__canvas__use_tool", plugins, input)).toBe("Code review · review");
  expect(readableToolTitle("canvas_use_tool", plugins, input)).toBe("Code review · review");
  expect(readableToolTitle("mcp_canvas_use_tool", plugins, input)).toBe("Code review · review");
  expect(readableToolTitle("mcp__canvas__use_tool", plugins, { tool: "show_card" })).toBe("canvas · show_card");
  expect(readableToolTitle("mcp__canvas__use_tool", plugins)).toBe("canvas · use_tool");
  expect(readableToolTitle("mcp__canvas__use_tool", plugins, {})).toBe("canvas · use_tool");
  expect(readableToolTitle("mcp__github__use_tool", plugins, input)).toBe("github · use_tool");
  expect(readableToolTitle("mcp__canvas__use_tool", plugins, { server: "canvas", tool: "use_tool", arguments: input })).toBe("Code review · review");
});

const shownTitleOf = (updates: object[], pluginToolTitles: Record<string, string>) => {
  const events: StoredEvent[] = updates.map((update, index) => ({ seq: index + 1, at: index, event: { type: "acp", update: update as SessionUpdate } }));
  const [block] = buildTimeline(events) as ToolBlock[];
  return readableToolTitle(block!.title, pluginToolTitles, block!.rawInput);
};

test("Vibe's mcp_<server>.<tool> route reads by Claude Code's name for the call", () => {
  const call = { toolCallId: "call_vibe", title: "mcp_canvas.show", kind: "other" as const, _meta: { tool_name: "mcp_canvas.show", effect_kind: "tool" } };
  expect(vibeMcpToolName(call)).toBe("mcp__canvas__show");
  expect(mcpToolNameOf(call)).toBe("mcp__canvas__show");
  expect(toolNameOf(call)).toBe("mcp__canvas__show");
  expect(canvasToolName("mcp_canvas.show")).toBe("show");
  expect(vibeMcpToolName({ ...call, title: "Show a page" })).toBeNull();
  expect(vibeMcpToolName({ ...call, _meta: { ...call._meta, effect_kind: "shell" } })).toBeNull();
  expect(vibeMcpToolName({ ...call, _meta: { tool_name: "file_system.read_file", effect_kind: "tool" } })).toBeNull();
});

test("a Vibe canvas call reads as canvas · show in the timeline", () => {
  const call = { toolCallId: "call_vibe", title: "mcp_canvas.show", kind: "other", status: "pending", rawInput: { title: "Plan", html: "<p>x</p>" }, _meta: { tool_name: "mcp_canvas.show", effect_kind: "tool" } };
  expect(
    shownTitleOf(
      [
        { sessionUpdate: "tool_call", ...call },
        { sessionUpdate: "tool_call_update", toolCallId: "call_vibe", status: "completed" },
      ],
      {},
    ),
  ).toBe("canvas · show");
});

test("Claude Code's MCP calls, which claude-agent-acp titles server: tool, read by the tool's own name, a use_tool call as the tool it ran", () => {
  const claudeCodeCall = (toolCallId: string, toolName: string, title: string) => ({ toolCallId, title, kind: "other", _meta: { claudeCode: { toolName } } });
  const useTool = claudeCodeCall("call_1", "mcp__canvas__use_tool", "canvas: use_tool");
  expect(
    shownTitleOf(
      [
        { sessionUpdate: "tool_call", ...useTool, name: "mcp__canvas__use_tool", status: "pending", rawInput: {} },
        { sessionUpdate: "tool_call_update", ...useTool, rawInput: { tool: "show_card", input: { title: "Greeting" } } },
        { sessionUpdate: "tool_call_update", toolCallId: "call_1", status: "completed" },
      ],
      { show_card: "Board" },
    ),
  ).toBe("Board · show_card");
  expect(shownTitleOf([{ sessionUpdate: "tool_call", ...claudeCodeCall("call_2", "mcp__github__list_issues", "github: list_issues"), status: "pending" }], {})).toBe("github · list_issues");
  expect(shownTitleOf([{ sessionUpdate: "tool_call", ...claudeCodeCall("call_3", "Read", "Read a.ts"), kind: "read", status: "pending" }], {})).toBe("Read a.ts");
});
