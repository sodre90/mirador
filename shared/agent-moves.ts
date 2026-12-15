import { failedToResume, hasBegun, startsANewSession, updatesTheAgentRecords } from "./conversation-begun.ts";
import { worksForARoom, type Conversation, type ConversationEvent, type StoredEvent } from "./model.ts";

/**
 * A side chat, and a conversation that works for a room, stay on the agent they began on: what such a conversation
 * hears beside its messages, its brief or its room's rules, would not reach the agent it moved to.
 */
export const staysOnItsAgent = (conversation: Pick<Conversation, "roomId" | "broughtIntoRoom" | "worksInRoomsWorkspace" | "sideChatOf">) =>
  worksForARoom(conversation) || conversation.sideChatOf !== undefined;

/** A message the agent took in: it answered, worked, or failed only after the message had reached it. */
const agentTookInAMessage = ({ event }: StoredEvent) =>
  event.type === "turn-end" || (event.type === "error" && event.continuable === true) || (event.type === "acp" && updatesTheAgentRecords.has(event.update.sessionUpdate));

/** Whether the agent took in a message since the conversation last moved to a session of its own, or since it began. */
export const tookInAMessageSinceItsMove = (events: StoredEvent[]) => events.slice(events.findLastIndex(({ event }) => startsANewSession(event)) + 1).some(agentTookInAMessage);

/** Whether the conversation has anything for another agent to hear: a /clear with nothing since leaves it nothing. */
export const hasBegunSinceCleared = (events: StoredEvent[]) => hasBegun(events.slice(events.findLastIndex(({ event }) => event.type === "context-cleared") + 1));

/**
 * The events the agent a begun conversation moved to a session of its own still has to hear of, as text with its next
 * message: those before the move, since the context was last cleared, without the message `sendingSeq` that goes out
 * with them, which a resume that failed as that message opened the session comes after. Null when it owes none: the
 * conversation never moved to a session of its own once begun, its context was cleared since, or the agent already took
 * in a message after the move.
 */
export function eventsToHandOver(events: StoredEvent[], sendingSeq = Infinity): StoredEvent[] | null {
  const movedAt = events.findLastIndex(({ event }) => startsANewSession(event));
  const move = events[movedAt]?.event;
  if (!handsOverOnTheMove(move)) return null;
  if (tookInAMessageSinceItsMove(events)) return null;
  const clearedAt = events.findLastIndex(({ event }) => event.type === "context-cleared");
  if (clearedAt > movedAt) return null;
  const handedOver = events.slice(clearedAt + 1, movedAt).filter(({ seq }) => seq < sendingSeq);
  return hasBegun(handedOver) ? handedOver : null;
}

const handsOverOnTheMove = (event: ConversationEvent | undefined) =>
  event?.type === "profile-changed" ? event.handsOver === true : event !== undefined && failedToResume(event) && event.handsOver === true;

const HANDOVER_TAG = "mirador-handover";

export type HandoverReason = "another-session" | "another-agent" | "session-lost";

const handoverOpening: Record<HandoverReason, string> = {
  "another-session": "The user moved this conversation to you from another session, which you cannot see. Here is the conversation so far, as text:",
  "another-agent": "The user moved this conversation to you from another coding agent, whose session you cannot see. Here is the conversation so far, as text:",
  "session-lost":
    "The previous session could not be reopened, so the conversation with the user carries on in a new session that does not hold what came before. Here is the conversation so far, as text:",
};

/** What the agent a conversation moved to hears ahead of its first message there. */
export const handoverBrief = (conversation: string, reason: HandoverReason = "another-session") =>
  [
    `<${HANDOVER_TAG}>`,
    handoverOpening[reason],
    `<conversation>\n${conversation}\n</conversation>`,
    "What was changed in that session is in the workspace's files. Carry on from here with the user's message that follows.",
    `</${HANDOVER_TAG}>`,
  ].join("\n");

export const isHandoverBrief = (text: string) => text.startsWith(`<${HANDOVER_TAG}>`);

/**
 * The user's own words of a message, without the brief that went ahead of them: an agent that replays its session, as
 * a fork of it does, sends the brief back as the user's words, in the same chunk as them or in one of its own.
 */
export function withoutHandoverBrief(text: string) {
  if (!isHandoverBrief(text)) return text;
  const briefEnd = text.indexOf(`</${HANDOVER_TAG}>`);
  return briefEnd === -1 ? "" : text.slice(briefEnd + `</${HANDOVER_TAG}>`.length).trimStart();
}
