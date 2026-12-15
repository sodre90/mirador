import type * as acp from "@agentclientprotocol/sdk/unstable";
import type { TerminalActivity } from "../shared/model.ts";
import { KEEP_WARM_PROMPT } from "./prompt-cache-keep-alive.ts";

const isKeepAlivePrompt = (update: acp.SessionUpdate) =>
  update.sessionUpdate === "user_message_chunk" && update.content.type === "text" && update.content.text.includes(KEEP_WARM_PROMPT);

/** Drops Mirador's own hidden keep-alive prompts and their replies so a terminal catch-up never shows them. */
function withoutKeepAlives(notifications: acp.SessionNotification[]): acp.SessionNotification[] {
  const kept: acp.SessionNotification[] = [];
  let inKeepAlive = false;
  for (const notification of notifications) {
    if (notification.update.sessionUpdate === "user_message_chunk") inKeepAlive = isKeepAlivePrompt(notification.update);
    if (!inKeepAlive) kept.push(notification);
  }
  return kept;
}

/** What a replayed session holds after the agent's message `messageId`: the turns taken since, elsewhere. Nothing when the message is not in it. */
export function updatesAfter(replayed: acp.SessionNotification[], messageId: string): acp.SessionNotification[] {
  const lastChunk = replayed.findLastIndex(({ update }) => update.sessionUpdate === "agent_message_chunk" && update.messageId === messageId);
  return lastChunk === -1 ? [] : withoutKeepAlives(replayed.slice(lastChunk + 1));
}

/**
 * Tells when the user has finished working on a conversation's session in a terminal: it worked there (or waited for
 * them) and is idle now, or the terminal closed. That stays so until the conversation has caught up.
 */
export class TerminalWork {
  private readonly worked = new Set<string>();

  /** Whether the conversation has turns from a terminal to catch up with, as of the activity seen now. */
  seen(conversationId: string, activity: TerminalActivity | null): boolean {
    if (activity === "working" || activity === "waiting") {
      this.worked.add(conversationId);
      return false;
    }
    return this.worked.has(conversationId);
  }

  /** Whether the conversation has turns from a terminal not caught up yet. */
  pending(conversationId: string): boolean {
    return this.worked.has(conversationId);
  }

  pendingIds(): Iterable<string> {
    return this.worked;
  }

  caughtUp(conversationId: string) {
    this.worked.delete(conversationId);
  }
}
