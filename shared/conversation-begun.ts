import type { ConversationEvent, StoredEvent } from "./model.ts";

/** What an agent keeps of a session; the commands and settings it lists on starting are not among them. */
export const updatesTheAgentRecords = new Set<string>(["user_message_chunk", "agent_message_chunk", "agent_thought_chunk", "tool_call"]);

/**
 * Once a message went to the agent, or the agent did anything, the conversation's session belongs to that agent, which
 * another cannot continue. `!` commands, errors and profile changes alone leave it empty.
 */
export const hasBegun = (events: StoredEvent[]) =>
  events.some(({ event }) => event.type === "user-message" || event.type === "turn-end" || (event.type === "acp" && updatesTheAgentRecords.has(event.update.sessionUpdate)));

/** An agent session Mirador could not reopen, so it opened a fresh one instead. */
export const failedToResume = (event: ConversationEvent): event is Extract<ConversationEvent, { type: "error" }> =>
  event.type === "error" && event.problem?.code === "could-not-resume";

/**
 * A profile change that gives the agent a session it did not have before: to another agent, or to a profile that
 * keeps the agent's sessions in another folder (`freshSession`). A profile change on the same agent in the same
 * folder keeps its session. A resume that failed starts a fresh session too: the session the agent had could not be
 * reopened, so it goes on in a fresh one.
 */
export const startsANewSession = (event: ConversationEvent) =>
  (event.type === "profile-changed" && (event.agent !== undefined || event.freshSession === true)) || failedToResume(event);

/** From a /clear, or a move that starts a session of the agent's own, it works in a session, which holds nothing from before. */
export const startsSessionAfresh = (event: ConversationEvent) => event.type === "context-cleared" || startsANewSession(event);

/** The events of the session the agent works in now: those since it last started afresh. */
export const sinceSessionStartedAfresh = (events: StoredEvent[]) => events.slice(events.findLastIndex(({ event }) => startsSessionAfresh(event)) + 1);

/**
 * Claude Code keeps no record of a session until the agent works on a message in it, so a session without a finished
 * turn, agent output or replayed history cannot be resumed. Only what came since the session last started afresh counts.
 */
export function sessionHasRecord(events: StoredEvent[]) {
  return sinceSessionStartedAfresh(events).some(({ event }) => event.type === "turn-end" || (event.type === "acp" && updatesTheAgentRecords.has(event.update.sessionUpdate)));
}
