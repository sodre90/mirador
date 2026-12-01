import type { ConversationEvent, StoredEvent } from "./model.ts";

/** What an agent keeps of a session; the commands and settings it lists on starting are not among them. */
export const updatesTheAgentRecords = new Set<string>(["user_message_chunk", "agent_message_chunk", "agent_thought_chunk", "tool_call"]);

/**
 * Once a message went to the agent, or the agent did anything, the conversation's session belongs to that agent, which
 * another cannot continue. `!` commands, errors and profile changes alone leave it empty.
 */
export const hasBegun = (events: StoredEvent[]) =>
  events.some(({ event }) => event.type === "user-message" || event.type === "turn-end" || (event.type === "acp" && updatesTheAgentRecords.has(event.update.sessionUpdate)));

export const isAgentMove = (event: ConversationEvent) => event.type === "profile-changed" && event.agent !== undefined;

/** From a /clear, or a move to another agent, the agent works in a session of its own, which holds nothing from before. */
export const startsSessionAfresh = (event: ConversationEvent) => event.type === "context-cleared" || isAgentMove(event);

/** The events of the session the agent works in now: those since it last started afresh. */
export const sinceSessionStartedAfresh = (events: StoredEvent[]) => events.slice(events.findLastIndex(({ event }) => startsSessionAfresh(event)) + 1);

/**
 * Claude Code keeps no record of a session until the agent works on a message in it, so a session without a finished
 * turn, agent output or replayed history cannot be resumed. Only what came since the session last started afresh counts.
 */
export function sessionHasRecord(events: StoredEvent[]) {
  return sinceSessionStartedAfresh(events).some(({ event }) => event.type === "turn-end" || (event.type === "acp" && updatesTheAgentRecords.has(event.update.sessionUpdate)));
}
