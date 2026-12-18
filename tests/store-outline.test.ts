import { describe, expect, setSystemTime, test } from "bun:test";
import type { ConversationEvent, StoredEvent } from "../shared/model.ts";
import { Store } from "../host/store.ts";
import { agentFinishedItsTurn, openTurnTheAgentWorkedOn, unfinishedTurnRequest } from "../host/conversations.ts";
import { hasBegun, sessionHasRecord } from "../shared/conversation-begun.ts";
import { hasBegunSinceCleared } from "../shared/agent-moves.ts";
import { messageLeftForSandboxSignIn } from "../shared/try-again.ts";
import { subagentTaskLeftRunning } from "../shared/timeline.ts";

const acp = (update: Record<string, unknown>) => ({ type: "acp", update }) as ConversationEvent;
const thought = acp({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "hmm" } });
const reply = acp({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ok" } });
const replayedMessage = acp({ sessionUpdate: "user_message_chunk", content: { type: "text", text: "earlier" } });
const toolCall = acp({ sessionUpdate: "tool_call", toolCallId: "t1", title: "ls" });
const toolCallDone = acp({ sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed" });
const commands = acp({ sessionUpdate: "available_commands_update", availableCommands: [] });
const subagentTask = (toolCallId: string, subagentTaskStatus: string) => acp({ sessionUpdate: "tool_call_update", toolCallId, _meta: { claudeCode: { subagentTaskStatus } } });
const message = (text: string): ConversationEvent => ({ type: "user-message", text });
const turnEnd: ConversationEvent = { type: "turn-end", stopReason: "end_turn" };
const cancelled: ConversationEvent = { type: "turn-end", stopReason: "cancelled" };
const cutShortByRestart = { type: "turn-end", stopReason: "cancelled", cutShortByRestart: true } as ConversationEvent;
const failedTurn: ConversationEvent = { type: "error", message: "boom", endsTurn: true };
const besideTheTurn: ConversationEvent = { type: "error", message: "beside" };
const cleared: ConversationEvent = { type: "context-cleared" };
const movedAgent: ConversationEvent = { type: "profile-changed", profileName: null, agent: "pi" };
const movedFolder: ConversationEvent = { type: "profile-changed", profileName: "work", freshSession: true, handsOver: true };
const resumeFailed: ConversationEvent = {
  type: "error",
  message: "Could not resume the previous agent session (Session not found); starting a fresh one.",
  problem: { code: "could-not-resume", cause: "Session not found" },
  handsOver: true,
};
const signInWanted: ConversationEvent = {
  type: "error",
  message: "sign in",
  endsTurn: true,
  problem: { code: "workspace-sandbox-not-ready", why: { kind: "blocked", blocker: { kind: "agent-signs-in-elsewhere", agent: "Subscriber", how: "subscription" } } },
} as ConversationEvent;

type LoggedEvent = ConversationEvent | ((seqs: number[]) => ConversationEvent);

function storeWith(events: LoggedEvent[]) {
  const store = new Store(":memory:");
  store.insertWorkspace({ id: "w1", name: "project", path: "/tmp/project", defaultLaunch: { harness: "claude", profileId: null }, createdAt: 1 });
  return withConversation(store, "c1", events);
}

function withConversation(store: Store, id: string, events: LoggedEvent[]) {
  store.insertConversation({
    id,
    workspaceId: "w1",
    harness: "claude",
    profileId: null,
    title: "t",
    titleSetByUser: false,
    acpSessionId: null,
    askMode: "wait",
    bypassPermissions: false,
    status: "idle",
    statusDetail: null,
    openInTerminal: null,
    contextUsage: null,
    queuedMessages: [],
    usageLimit: null,
    jobWaits: [],
    planUsageAlerts: [],
    asyncTasks: [],
    waitingFor: null,
    pendingRequest: null,
    lastWords: null,
    activity: null,
    configOptions: [],
    createdAt: 1,
    updatedAt: 1,
  });
  const seqs: number[] = [];
  events.forEach((event) => seqs.push(store.appendEvent(id, typeof event === "function" ? event(seqs) : event).seq));
  return store;
}

const logs: Record<string, LoggedEvent[]> = {
  "nothing yet": [],
  "commands, errors beside a turn and a profile change, no agent output": [commands, besideTheTurn, { type: "profile-changed", profileName: "work" }],
  "a finished turn with tools": [message("a"), thought, toolCall, toolCallDone, reply, turnEnd],
  "a turn the agent works on, still open": [message("a"), turnEnd, message("b"), thought, reply],
  "a message the agent hasn't worked on yet": [message("a"), thought, turnEnd, message("b")],
  "output only before a /clear": [message("a"), reply, turnEnd, cleared, message("b")],
  "output only before a move to another agent": [message("a"), reply, turnEnd, movedAgent],
  "output only before a move to another session folder": [message("a"), reply, turnEnd, movedFolder],
  "output only before a session that could not be resumed": [message("a"), reply, turnEnd, resumeFailed],
  "a turn the host was killed in": [message("a"), reply, cutShortByRestart],
  "a stopped turn": [message("a"), thought, cancelled],
  "a turn that failed, then an error beside it": [message("a"), reply, failedTurn, besideTheTurn],
  "steered messages that went back to the queue": [message("a"), message("steer"), reply, (seqs) => ({ type: "steered-messages-returned", seqs: [seqs[1]!] }), cancelled],
  "a replayed session, its user messages only": [replayedMessage, replayedMessage],
  "tool updates and commands after the last output": [message("a"), toolCall, reply, toolCallDone, commands, toolCallDone],
  "a turn the sandbox refused for want of a sign-in": [message("a"), signInWanted],
  "a refused turn left behind by a /clear": [message("a"), signInWanted, cleared],
};

function seededRandom(seed: number) {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) % 2 ** 32;
    return state / 2 ** 32;
  };
}

const kindOf = (event: LoggedEvent) =>
  typeof event === "function" ? "steered-messages-returned" : event.type === "acp" ? event.update.sessionUpdate : event.type;

const helpers: Record<string, (events: StoredEvent[]) => unknown> = {
  hasBegun,
  hasBegunSinceCleared,
  sessionHasRecord,
  openTurnTheAgentWorkedOn,
  agentFinishedItsTurn,
  unfinishedTurnRequest,
  messageLeftForSandboxSignIn,
};

describe("a conversation in outline", () => {
  for (const [log, events] of Object.entries(logs)) {
    test(`answers as the whole log does: ${log}`, () => {
      const store = storeWith(events);
      const outline = store.listOutline("c1");
      const whole = store.listEvents("c1");
      for (const [name, helper] of Object.entries(helpers)) expect({ [name]: helper(outline) }).toEqual({ [name]: helper(whole) });
    });
  }

  test("answers as the whole log does for thousands of logs mixed at random", () => {
    const vocabulary = [message("a"), thought, reply, replayedMessage, toolCall, toolCallDone, commands, turnEnd, cancelled, cutShortByRestart, failedTurn, besideTheTurn, cleared, movedAgent, movedFolder, resumeFailed, signInWanted];
    const random = seededRandom(20261202);
    const pick = () => vocabulary[Math.floor(random() * vocabulary.length)]!;
    const store = storeWith([]);
    const differing = Array.from({ length: 3000 }, () => Array.from({ length: Math.floor(random() * 9) }, pick)).flatMap((events, index) => {
      withConversation(store, `random-${index}`, events);
      const outline = store.listOutline(`random-${index}`);
      const whole = store.listEvents(`random-${index}`);
      return Object.entries(helpers)
        .filter(([, helper]) => !Bun.deepEquals(helper(outline), helper(whole)))
        .map(([name]) => ({ helper: name, log: events.map(kindOf) }));
    });
    expect(differing.slice(0, 3)).toEqual([]);
  });

  test("holds Mirador's own events and only the agent's latest recorded update, in order", () => {
    const store = storeWith([message("a"), thought, reply, toolCall, toolCallDone, commands, turnEnd]);
    expect(store.listOutline("c1").map(({ seq, event }) => [seq, event.type === "acp" ? event.update.sessionUpdate : event.type])).toEqual([
      [1, "user-message"],
      [4, "tool_call"],
      [7, "turn-end"],
    ]);
  });
});

describe("what a host killed hard left open", () => {
  const leftRunning = {
    "a subagent task still running": [message("a"), subagentTask("t1", "running"), reply],
    "a subagent task that ended": [message("a"), subagentTask("t1", "running"), subagentTask("t1", "completed")],
    "a task running before the agent's process ended": [subagentTask("t1", "running"), { type: "agent-process-ended" }, message("b")],
    "a task started again after the agent's process ended": [subagentTask("t1", "running"), { type: "agent-process-ended" }, subagentTask("t2", "running")],
    "a task running when the host was killed in its turn": [message("a"), subagentTask("t1", "running"), cutShortByRestart],
    "a task whose tool call then completed without a subagent status": [message("a"), subagentTask("t1", "running"), toolCallDone],
  } as Record<string, ConversationEvent[]>;

  for (const [log, events] of Object.entries(leftRunning)) {
    test(`is told from Mirador's events and the subagent tasks as from the whole log: ${log}`, () => {
      const store = storeWith(events);
      expect(subagentTaskLeftRunning(store.listHostAndSubagentTaskEvents("c1"))).toBe(subagentTaskLeftRunning(store.listEvents("c1")));
    });
  }

  test("reads a permission and its answer among them", () => {
    const store = storeWith([
      { type: "permission", permissionId: "p1", toolCall: { toolCallId: "t1" }, options: [] } as ConversationEvent,
      reply,
      { type: "permission-resolved", permissionId: "p1", optionId: "allow" },
    ]);
    expect(store.listHostAndSubagentTaskEvents("c1").map(({ event }) => event.type)).toEqual(["permission", "permission-resolved"]);
  });
});

test("the events since a moment are those stored then or later, in order", () => {
  setSystemTime(new Date("2026-12-02T10:00:00Z"));
  const store = storeWith([message("a"), thought]);
  setSystemTime(new Date("2026-12-02T10:01:00Z"));
  const steeredAt = Date.now();
  store.appendEvent("c1", reply);
  store.appendEvent("c1", message("steer"));
  setSystemTime(new Date("2026-12-02T10:02:00Z"));
  store.appendEvent("c1", turnEnd);
  setSystemTime();
  expect(store.listEventsSince("c1", steeredAt).map(({ seq }) => seq)).toEqual([3, 4, 5]);
  expect(store.listEventsSince("c1", 0).map(({ seq }) => seq)).toEqual([1, 2, 3, 4, 5]);
  expect(store.listEventsSince("c1", Date.parse("2026-12-02T11:00:00Z"))).toEqual([]);
});
