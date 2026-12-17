import type * as acp from "@agentclientprotocol/sdk/unstable";
import type { Activity } from "../shared/model.ts";
import { isInformational, isServerToolCallId } from "../shared/timeline.ts";
import { mcpToolNameOf } from "../shared/tool-title.ts";

const hasFinished = (status: acp.ToolCallStatus | null | undefined) => status === "completed" || status === "failed";

export const toolCallFinishedBy = (update: acp.SessionUpdate) =>
  (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update") && hasFinished(update.status) ? update.toolCallId : null;

const CLAUDE_CODE_SUBAGENT_TOOLS = new Set(["Agent", "Task"]);

const startsClaudeCodeSubagent = (update: acp.ToolCall | acp.ToolCallUpdate) => {
  const toolName = ((update._meta?.claudeCode ?? {}) as { toolName?: unknown }).toolName;
  return typeof toolName === "string" && CLAUDE_CODE_SUBAGENT_TOOLS.has(toolName);
};

/**
 * What the agent writes or starts next: the model at work on the turn, which the agent must hold by then. The API
 * answers a server tool call before anything else follows it, in its reply or, when the reply leaves it pending, at the
 * start of the next, so one still open by then never gets its answer: Claude Code gave up on the reply that made it.
 */
export const isAgentsNextStep = (update: acp.SessionUpdate) =>
  update.sessionUpdate === "tool_call" ||
  ((update.sessionUpdate === "agent_message_chunk" || update.sessionUpdate === "agent_thought_chunk") && !isInformational(update._meta));

/** The running turn's tool calls that have not finished yet, by id, with the title each was last given and the kind of tool the agent said it is. */
export class OpenToolCalls {
  private readonly titles = new Map<string, string>();
  private readonly kinds = new Map<string, acp.ToolKind>();
  /** Known from the call's start only: a later update of a subagent's call can come without the mark of its subagent. */
  private readonly subagentCalls = new Set<string>();
  /** The agent's own calls that started a subagent of Claude Code's, known once an update names the tool. */
  private readonly subagentStarts = new Set<string>();
  /** Calls of MCP tools, which Antigravity reports as commands (`kind: "execute"`). */
  private readonly mcpCalls = new Set<string>();

  get size() {
    return this.titles.size;
  }

  /** Of the open calls the agent made itself, leaving out those of its subagents, the one started first. */
  oldestOfMainAgent() {
    return [...this.titles.keys()].find((toolCallId) => !this.subagentCalls.has(toolCallId)) ?? null;
  }

  /** Of the open calls the agent made itself, leaving out those that started a subagent, the one started first. */
  oldestOfMainAgentStartingNoSubagent() {
    return [...this.titles.keys()].find((toolCallId) => !this.subagentCalls.has(toolCallId) && !this.subagentStarts.has(toolCallId)) ?? null;
  }

  ids() {
    return [...this.titles.keys()];
  }

  clear() {
    this.titles.clear();
    this.kinds.clear();
    this.subagentCalls.clear();
    this.subagentStarts.clear();
    this.mcpCalls.clear();
  }

  /** Whether the update finished a tool call, or showed one of the agent's server tool calls to have ended without its answer. */
  follow(update: acp.SessionUpdate, madeBySubagent = false) {
    const endedServerCalls = !madeBySubagent && isAgentsNextStep(update) && this.endServerCallsOfAgent("toolCallId" in update ? update.toolCallId : null);
    return this.followCall(update, madeBySubagent) || endedServerCalls;
  }

  private endServerCallsOfAgent(exceptToolCallId: string | null) {
    const ended = this.ids().filter((toolCallId) => toolCallId !== exceptToolCallId && isServerToolCallId(toolCallId) && !this.subagentCalls.has(toolCallId));
    ended.forEach((toolCallId) => this.forget(toolCallId));
    return ended.length > 0;
  }

  private followCall(update: acp.SessionUpdate, madeBySubagent: boolean) {
    if (update.sessionUpdate === "tool_call" && !hasFinished(update.status)) {
      this.titles.set(update.toolCallId, update.title);
      if (update.kind) this.kinds.set(update.toolCallId, update.kind);
      if (madeBySubagent) this.subagentCalls.add(update.toolCallId);
      this.followSubagentStart(update);
      this.followMcpCall(update);
      return false;
    }
    if (update.sessionUpdate !== "tool_call_update") return false;
    if (hasFinished(update.status)) {
      this.forget(update.toolCallId);
      return true;
    }
    if (!this.titles.has(update.toolCallId)) return false;
    if (update.title) this.titles.set(update.toolCallId, update.title);
    if (update.kind) this.kinds.set(update.toolCallId, update.kind);
    this.followSubagentStart(update);
    this.followMcpCall(update);
    return false;
  }

  private followSubagentStart(update: acp.ToolCall | acp.ToolCallUpdate) {
    if (startsClaudeCodeSubagent(update) && !this.subagentCalls.has(update.toolCallId)) this.subagentStarts.add(update.toolCallId);
  }

  private followMcpCall(update: acp.ToolCall | acp.ToolCallUpdate) {
    if (mcpToolNameOf(update) !== null) this.mcpCalls.add(update.toolCallId);
  }

  private forget(toolCallId: string) {
    this.titles.delete(toolCallId);
    this.kinds.delete(toolCallId);
    this.subagentCalls.delete(toolCallId);
    this.subagentStarts.delete(toolCallId);
    this.mcpCalls.delete(toolCallId);
  }

  /** The kind of tool an open tool call is, when the agent said. */
  kindOf(toolCallId: string) {
    return this.kinds.get(toolCallId) ?? null;
  }

  /** Titles of open command calls (`kind === "execute"`), in the order they started. */
  openExecuteTitles() {
    return [...this.titles.entries()]
      .filter(([toolCallId, title]) => this.kinds.get(toolCallId) === "execute" && title.trim() !== "")
      .map(([, title]) => title);
  }

  /** Titles of the commands the agent itself runs, which a stop of its turn ends with it: no subagent's, and no MCP tool's call. */
  openCommandsOfMainAgent() {
    return [...this.titles.entries()]
      .filter(([toolCallId, title]) => this.kinds.get(toolCallId) === "execute" && !this.subagentCalls.has(toolCallId) && !this.mcpCalls.has(toolCallId) && title.trim() !== "")
      .map(([, title]) => title);
  }

  /** The one started last. */
  latest() {
    return [...this.titles.values()].at(-1) ?? null;
  }
}

/** What a working agent does now: the tool it waits for permission to run, else the tool call it started last that has not finished, else that it works on after earlier tool calls. */
export function currentActivity(openToolCalls: OpenToolCalls, toolsAwaitingPermission: string[], toolCalls = 0): Activity | null {
  const commands = openToolCalls.openCommandsOfMainAgent();
  const details = { ...(toolCalls > 0 && { toolCalls }), ...(commands.length > 0 && { commands }) };
  const awaitingPermission = toolsAwaitingPermission.at(-1);
  if (awaitingPermission !== undefined) return { kind: "permission", title: awaitingPermission, ...details };
  const tool = openToolCalls.latest();
  if (tool !== null) return { kind: "tool", title: tool, ...details };
  return toolCalls > 0 ? { kind: "working", title: "", toolCalls } : null;
}
