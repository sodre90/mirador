import { hasBegun, updatesTheAgentRecords } from "./conversation-begun.ts";
import { worksForARoom, type Conversation, type ConversationEvent, type StoredEvent } from "./model.ts";

/**
 * A side chat, and a conversation that works for a room, stay on the agent they began on: what such a conversation
 * hears beside its messages, its brief or its room's rules, would not reach the agent it moved to.
 */
export const staysOnItsAgent = (conversation: Pick<Conversation, "roomId" | "broughtIntoRoom" | "worksInRoomsWorkspace" | "sideChatOf">) =>
  worksForARoom(conversation) || conversation.sideChatOf !== undefined;

export const isAgentMove = (event: ConversationEvent) => event.type === "profile-changed" && event.agent !== undefined;

/** What the agent the conversation runs on now has seen in its own sessions: the events since it last moved to another agent. */
export const sinceAgentMoved = (events: StoredEvent[]) => events.slice(events.findLastIndex(({ event }) => isAgentMove(event)) + 1);

/** Whether the conversation moved to another agent after the event at `seq`, so the agent it runs on now never had that point in a session. */
export const agentMovedAfter = (events: StoredEvent[], seq: number) => events.some(({ seq: at, event }) => at > seq && isAgentMove(event));

/** A message the agent took in: it answered, worked, or failed only after the message had reached it. */
const agentTookInAMessage = ({ event }: StoredEvent) =>
  event.type === "turn-end" || (event.type === "error" && event.continuable === true) || (event.type === "acp" && updatesTheAgentRecords.has(event.update.sessionUpdate));

/** Whether the conversation has anything for another agent to hear: a /clear with nothing since leaves it nothing. */
export const hasBegunSinceCleared = (events: StoredEvent[]) => hasBegun(events.slice(events.findLastIndex(({ event }) => event.type === "context-cleared") + 1));

/**
 * The events the agent a begun conversation moved to still has to hear of, as text with its next message: those before
 * the move, since the context was last cleared. Null when it owes none: the conversation never moved once begun, its
 * context was cleared since, or the agent already took in a message after the move.
 */
export function eventsToHandOver(events: StoredEvent[]): StoredEvent[] | null {
  const movedAt = events.findLastIndex(({ event }) => isAgentMove(event));
  const move = events[movedAt]?.event;
  if (move?.type !== "profile-changed" || !move.handsOver) return null;
  if (events.slice(movedAt + 1).some(agentTookInAMessage)) return null;
  const clearedAt = events.findLastIndex(({ event }) => event.type === "context-cleared");
  return clearedAt > movedAt ? null : events.slice(clearedAt + 1, movedAt);
}

const HANDOVER_TAG = "mirador-handover";

/** What the agent a conversation moved to hears ahead of its first message there. */
export const handoverBrief = (conversation: string) =>
  [
    `<${HANDOVER_TAG}>`,
    "The user moved this conversation to you from another coding agent, whose session you cannot see. Here is the conversation so far, as text:",
    `<conversation>\n${conversation}\n</conversation>`,
    "What that agent changed is in the workspace's files. Carry on from here with the user's message that follows.",
    `</${HANDOVER_TAG}>`,
  ].join("\n");

/**
 * The user's own words of a message, without the brief that went ahead of them: an agent that replays its session, as
 * a fork of it does, sends the brief back as the user's words, in the same chunk as them or in one of its own.
 */
export function withoutHandoverBrief(text: string) {
  if (!text.startsWith(`<${HANDOVER_TAG}>`)) return text;
  const briefEnd = text.indexOf(`</${HANDOVER_TAG}>`);
  return briefEnd === -1 ? "" : text.slice(briefEnd + `</${HANDOVER_TAG}>`.length).trimStart();
}
