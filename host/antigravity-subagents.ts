import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type * as acp from "@agentclientprotocol/sdk/unstable";
import { ANTIGRAVITY_SUBAGENT_META_KEY, antigravitySessionOfCall } from "../shared/timeline.ts";

const ANTIGRAVITY_SUBAGENT_TOOL = "invoke_subagent";
/** Enough of a child transcript's first line to hold the launch message and its prompt. */
const LAUNCH_LINE_MOST_BYTES = 256 * 1024;
/** When Antigravity truncates a very long prompt in transcript.jsonl, its start still identifies the invocation. */
const TRUNCATED_PROMPT_PREFIX = 200;

const CHILD_LAUNCH_MESSAGE = /\[Message\][^\n]*?\bsender=([^\s]+)[^\n]*?\bcontent=([\s\S]*?)(?:\n<\/SYSTEM_MESSAGE>|$)/;

export interface AntigravitySubagentLaunch {
  sender: string | null;
  prompt: string;
}

/** Where Antigravity writes its brain folders (`~/.gemini/antigravity-cli`, under the profile's HOME when set). */
export function antigravityAppDataDir(environment: Record<string, string | undefined>): string {
  const home = environment.HOME || environment.USERPROFILE || process.env.HOME || homedir();
  return join(home, ".gemini", "antigravity-cli");
}

/** Reads the first line of an Antigravity subagent's transcript to learn who launched it and with which prompt. */
export function readAntigravitySubagentLaunch(appDataDir: string, childConversationId: string): AntigravitySubagentLaunch | null {
  const path = join(appDataDir, "brain", childConversationId, ".system_generated", "logs", "transcript.jsonl");
  const firstLine = readFirstLine(path, LAUNCH_LINE_MOST_BYTES);
  if (!firstLine) return null;
  try {
    const step = JSON.parse(firstLine) as { content?: unknown };
    if (typeof step.content !== "string") return null;
    const matched = CHILD_LAUNCH_MESSAGE.exec(step.content);
    if (!matched) return null;
    return { sender: matched[1] ?? null, prompt: matched[2] ?? "" };
  } catch {
    return null;
  }
}

function readFirstLine(path: string, mostBytes: number): string | null {
  let file: number | undefined;
  try {
    file = openSync(path, "r");
    const stats = fstatSync(file);
    if (!stats.isFile() || stats.size === 0) return null;
    const length = Math.min(stats.size, mostBytes);
    const buffer = Buffer.alloc(length);
    const bytesRead = readSync(file, buffer, 0, length, 0);
    const text = buffer.toString("utf8", 0, bytesRead);
    const newline = text.indexOf("\n");
    return newline === -1 ? text : text.slice(0, newline);
  } catch {
    return null;
  } finally {
    if (file !== undefined) closeSync(file);
  }
}

function promptMatches(invokedPrompt: string, transcriptPrompt: string): boolean {
  if (invokedPrompt === transcriptPrompt) return true;
  if (transcriptPrompt.length < TRUNCATED_PROMPT_PREFIX) return false;
  return invokedPrompt.startsWith(transcriptPrompt.slice(0, TRUNCATED_PROMPT_PREFIX));
}

function promptOfInvokeSubagent(update: acp.ToolCall | acp.ToolCallUpdate): string | null {
  const prompt = (update.rawInput as { Prompt?: unknown } | null | undefined)?.Prompt;
  return typeof prompt === "string" ? prompt : null;
}

/**
 * Pairs each Antigravity child conversation UUID (prefixed onto its tool calls) with the `invoke_subagent` tool call
 * that launched it, using the child's launch prompt from its local transcript.
 */
export class AntigravitySubagentLinks {
  private readonly invocations: { toolCallId: string; prompt: string }[] = [];
  private readonly seenInvocations = new Set<string>();
  private readonly parentByChild = new Map<string, string | null>();
  private readonly takenParents = new Set<string>();

  constructor(private readonly readLaunch: (childConversationId: string) => AntigravitySubagentLaunch | null) {}

  get hasInvocations() {
    return this.invocations.length > 0;
  }

  note(update: acp.SessionUpdate) {
    if (update.sessionUpdate !== "tool_call" && update.sessionUpdate !== "tool_call_update") return;
    const name = (update as { name?: unknown }).name;
    if (name !== ANTIGRAVITY_SUBAGENT_TOOL || this.seenInvocations.has(update.toolCallId)) return;
    const prompt = promptOfInvokeSubagent(update);
    if (prompt === null) return;
    this.seenInvocations.add(update.toolCallId);
    this.invocations.push({ toolCallId: update.toolCallId, prompt });
  }

  resolve(childConversationId: string, parentSessionId: string | null): string | null {
    if (this.parentByChild.has(childConversationId)) return this.parentByChild.get(childConversationId) ?? null;
    const launch = this.readLaunch(childConversationId);
    if (!launch) {
      this.parentByChild.set(childConversationId, null);
      return null;
    }
    const senderIsParent = !parentSessionId || !launch.sender || launch.sender === parentSessionId;
    const senderIsChild = typeof launch.sender === "string" && this.parentByChild.has(launch.sender);
    const matched =
      senderIsParent || senderIsChild
        ? this.invocations.find(({ toolCallId, prompt }) => {
            if (this.takenParents.has(toolCallId) || !promptMatches(prompt, launch.prompt)) return false;
            const ownerSession = antigravitySessionOfCall(toolCallId);
            return senderIsChild ? ownerSession === launch.sender : ownerSession === null;
          })
        : undefined;
    const parentToolCallId = matched?.toolCallId ?? null;
    if (parentToolCallId) this.takenParents.add(parentToolCallId);
    this.parentByChild.set(childConversationId, parentToolCallId);
    return parentToolCallId;
  }

  annotate(update: acp.SessionUpdate, parentSessionId: string | null): acp.SessionUpdate {
    if (update.sessionUpdate !== "tool_call" && update.sessionUpdate !== "tool_call_update") return update;
    if (update._meta?.[ANTIGRAVITY_SUBAGENT_META_KEY]) return update;
    const childConversationId = antigravitySessionOfCall(update.toolCallId);
    if (!childConversationId) return update;
    const parentToolCallId = this.resolve(childConversationId, parentSessionId);
    if (!parentToolCallId) return update;
    return {
      ...update,
      _meta: {
        ...update._meta,
        [ANTIGRAVITY_SUBAGENT_META_KEY]: { id: childConversationId, parentToolCallId },
      },
    };
  }
}
