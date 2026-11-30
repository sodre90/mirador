import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../host/config.ts";
import { ConversationService } from "../host/conversations.ts";
import { Hub } from "../host/hub.ts";
import { SystemNotifications } from "../host/system-notifications.ts";
import { Store } from "../host/store.ts";
import { buildTimeline, subagentState, subagentsIn, type SubagentState } from "../shared/timeline.ts";
import type * as acp from "@agentclientprotocol/sdk/unstable";
import type { ConversationEvent } from "../shared/model.ts";

const yourTurn: ConversationEvent[] = [{ type: "user-message", text: "Start the screenshot pass" }, { type: "turn-end", stopReason: "end_turn" }];

const scratch = mkdtempSync(join(tmpdir(), "conversation-agent-process-ended-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const taskOf = (toolCallId: string, subagentTaskStatus: string): acp.SessionNotification => ({
  sessionId: "s1",
  update: { sessionUpdate: "tool_call_update", toolCallId, _meta: { claudeCode: { subagentTaskStatus } } },
});
const eventUpdate = (toolCallId: string, subagentTaskStatus: string): ConversationEvent => ({ type: "acp", update: taskOf(toolCallId, subagentTaskStatus).update });

interface Internals {
  runtime(conversationId: string): { harness?: object; sessionId?: Promise<string>; subagentTasksAtWork: Set<string>; pendingPermissions: Map<string, object> };
  handleHarnessExit(harness: object): void;
  handleSessionUpdate(notification: acp.SessionNotification, fromHarness?: object): void;
  moveIdleConversationsOff(harness: object): void;
  releaseSession(conversationId: string, runtime: object, sessionId: string | null): Promise<void>;
  reloadAgent(conversationId: string): Promise<void>;
  freeSessionIfSettled(conversationId: string, options?: { justPutAway?: boolean }): Promise<void>;
  stopIdleOwnProcess(conversationId: string): void;
  bindSession(conversationId: string, sessionId: string, configOptions?: unknown): void;
  processToOpenOn(conversation: object): object;
  sessionRequest(conversationId: string): Promise<object>;
  agentProcesses: Map<string, object>;
  promptOutsideTurns(conversationId: string, text: string, options: { shown: boolean; answeredWithinMs?: number; stopGraceMs?: number }): Promise<acp.StopReason | null>;
  runOutsideTurn(conversationId: string, text: string, options: { shown: boolean }): Promise<{ failedReply: boolean } | null>;
  forkSessionAt(): Promise<string>;
  clearContext(conversationId: string): Promise<void>;
  openSession(conversationId: string): Promise<string>;
  ensureSession(conversationId: string): Promise<string>;
  handlePermissionRequest(request: acp.RequestPermissionRequest, signal: AbortSignal): Promise<acp.RequestPermissionResponse>;
  handleElicitationRequest(request: object, signal: AbortSignal): Promise<object>;
  rewind(conversationId: string, seq: number): Promise<{ fromSeq: number; throughSeq: number }>;
}

function storeWithWorkspace() {
  const store = new Store(":memory:");
  const project = join(scratch, `project-${crypto.randomUUID()}`);
  mkdirSync(project);
  store.saveProfile({ id: "p1", name: "p", harness: "claude", environment: "", prelaunch: "", model: null, mode: null, effort: null, bypassPermissions: false, askMode: "wait", color: null, pluginsOff: [], createdAt: 1 });
  store.insertWorkspace({ id: "w1", name: "p", path: project, defaultLaunch: { harness: "claude", profileId: "p1" }, createdAt: 1 });
  return store;
}

/** A host as it starts over `store`: its constructor reads every conversation's log, as it does after a restart. */
function hostOver(store: Store) {
  const config = loadConfig({ MIRADOR_DATA_DIR: join(scratch, `data-${crypto.randomUUID()}`) });
  return new ConversationService(store, new Hub(), config, {} as never, {} as never, {} as never, new SystemNotifications(store, new Hub()));
}

/** Not `create`, which opens a session on a real agent process at once. */
const insertConversation = (conversations: ConversationService) =>
  (conversations as unknown as { insertConversation(workspaceId: string, launch: object, title: string, titleSetByUser: boolean): { id: string } }).insertConversation("w1", { harness: "claude", profileId: "p1" }, "Untitled", false);

/** A conversation whose log holds `events`, in a store a host starts over; `turnInFlight` says the host was killed mid-turn. */
function storeWithLog(events: ConversationEvent[], { turnInFlight = false } = {}) {
  const store = storeWithWorkspace();
  const conversation = insertConversation(hostOver(store));
  events.forEach((event) => store.appendEvent(conversation.id, event));
  if (turnInFlight) store.turnStarted(conversation.id);
  return { store, conversationId: conversation.id };
}

const storedEventsOf = (store: Store, conversationId: string) => store.listEvents(conversationId).map(({ event }) => event);
const processEndsOf = (store: Store, conversationId: string) => storedEventsOf(store, conversationId).filter((event) => event.type === "agent-process-ended").length;

const subagentLaunch = (toolCallId: string): ConversationEvent => ({
  type: "acp",
  update: { sessionUpdate: "tool_call", toolCallId, title: "Task", kind: "think", status: "pending", rawInput: { description: "Verify screenshot pass" }, _meta: { claudeCode: { toolName: "Agent" } } },
});
const subagentAnsweredAtOnce = (toolCallId: string): ConversationEvent => ({
  type: "acp",
  update: { sessionUpdate: "tool_call_update", toolCallId, _meta: { claudeCode: { toolName: "Agent", toolResponse: { isAsync: true, status: "async_launched" } } } },
});

/**
 * A Claude conversation whose log holds `events`, on an agent process that is a stand-in. The subagent flag is driven
 * through the real path, handleSessionUpdate, with the session `s1` registered to the conversation.
 */
function conversationWithLog(events: ConversationEvent[] = []) {
  const store = storeWithWorkspace();
  const conversations = hostOver(store);
  const conversation = insertConversation(conversations);
  events.forEach((event) => store.appendEvent(conversation.id, event));
  const agent = { closeSession: async () => {} };
  const internals = conversations as unknown as Internals & { sessions: { bind(conversationId: string, sessionId: string): void } };
  internals.sessions.bind(conversation.id, "s1");
  const runtime = internals.runtime(conversation.id);
  runtime.harness = agent;
  const eventsNow = () => store.listEvents(conversation.id).map(({ event }) => event);
  const processEnds = () => eventsNow().filter((event) => event.type === "agent-process-ended").length;
  const hear = (notification: acp.SessionNotification) => internals.handleSessionUpdate(notification);
  return { internals, conversationId: conversation.id, runtime, agent, store, hear, eventsNow, processEnds };
}

test("a task reported running is at work until it is reported ended, by any of the four ending statuses", () => {
  const { hear, runtime } = conversationWithLog();
  hear(taskOf("a1", "running"));
  hear(taskOf("a2", "running"));
  expect([...runtime.subagentTasksAtWork]).toEqual(["a1", "a2"]);
  for (const status of ["completed", "failed", "stopped", "killed"]) {
    hear(taskOf("a1", "running"));
    hear(taskOf("a1", status));
    expect(runtime.subagentTasksAtWork.has("a1"), status).toBe(false);
  }
  hear(taskOf("a2", "constructor"));
  expect(runtime.subagentTasksAtWork.has("a2"), "a status it does not know leaves the task at work").toBe(true);
});

test("a harness exit with a subagent task at work appends agent-process-ended once, and the flag is cleared", () => {
  const { internals, agent, hear, runtime, eventsNow, processEnds } = conversationWithLog(yourTurn);
  hear(taskOf("a1", "running"));
  internals.handleHarnessExit(agent);
  expect(eventsNow().at(-1)).toEqual({ type: "agent-process-ended" });
  expect(runtime.subagentTasksAtWork.size).toBe(0);
  internals.handleHarnessExit(agent);
  expect(processEnds()).toBe(1);
});

test("a harness exit with no subagent task at work appends nothing, though earlier tasks ended", () => {
  const { internals, agent, hear, eventsNow } = conversationWithLog(yourTurn);
  hear(taskOf("a1", "running"));
  hear(taskOf("a1", "completed"));
  internals.handleHarnessExit(agent);
  expect(eventsNow().some((event) => event.type === "agent-process-ended")).toBe(false);
});

test("a planned kill, which moves idle conversations off the process before it exits, appends agent-process-ended too", () => {
  const { internals, agent, hear, runtime, processEnds } = conversationWithLog(yourTurn);
  hear(taskOf("a1", "running"));
  internals.moveIdleConversationsOff(agent);
  expect(runtime.harness).toBeUndefined();
  expect(processEnds()).toBe(1);
  internals.handleHarnessExit(agent);
  expect(processEnds(), "the exit no longer finds the conversation").toBe(1);
});

test("releasing the session appends agent-process-ended", async () => {
  const { internals, conversationId, runtime, hear, processEnds } = conversationWithLog(yourTurn);
  hear(taskOf("a1", "running"));
  await internals.releaseSession(conversationId, runtime, "s1");
  expect(processEnds()).toBe(1);
});

test("a host starting over a log with a subagent task left running appends agent-process-ended once, and an idle conversation shows the subagent stopped with no message sent", () => {
  const { store, conversationId } = storeWithLog([...yourTurn, subagentLaunch("b1"), eventUpdate("b1", "running"), subagentAnsweredAtOnce("b1")]);
  hostOver(store);
  expect(storedEventsOf(store, conversationId).at(-1)).toEqual({ type: "agent-process-ended" });
  expect(processEndsOf(store, conversationId)).toBe(1);
  const subagentStates = subagentsIn(buildTimeline(store.listEvents(conversationId))).map((block) => subagentState(block, false));
  expect(subagentStates).toEqual(["stopped"]);
});

test("a host starting again over the same log appends nothing more, the first start having ended the task", () => {
  const { store, conversationId } = storeWithLog([...yourTurn, subagentLaunch("b1"), eventUpdate("b1", "running"), subagentAnsweredAtOnce("b1")]);
  hostOver(store);
  hostOver(store);
  expect(processEndsOf(store, conversationId)).toBe(1);
});

test("a host starting over a log whose task ended appends nothing", () => {
  const { store, conversationId } = storeWithLog([...yourTurn, subagentLaunch("b1"), eventUpdate("b1", "running"), subagentAnsweredAtOnce("b1"), eventUpdate("b1", "completed")]);
  hostOver(store);
  expect(processEndsOf(store, conversationId)).toBe(0);
});

test("a host starting over a turn it was killed in ends the task left running, and the turn as cut short, each once", () => {
  const { store, conversationId } = storeWithLog([{ type: "user-message", text: "Go" }, subagentLaunch("b1"), eventUpdate("b1", "running"), subagentAnsweredAtOnce("b1")], { turnInFlight: true });
  hostOver(store);
  expect(storedEventsOf(store, conversationId).slice(-2)).toEqual([{ type: "agent-process-ended" }, { type: "turn-end", stopReason: "cancelled", cutShortByRestart: true }]);
  hostOver(store);
  expect(processEndsOf(store, conversationId)).toBe(1);
});

const agentSaid = (messageId: string): ConversationEvent => ({ type: "acp", update: { sessionUpdate: "agent_message_chunk", messageId, content: { type: "text", text: "On it" } } });
const turnLaunchingSubagent: ConversationEvent[] = [{ type: "user-message", text: "Verify the screenshots" }, agentSaid("m1"), subagentLaunch("b1"), eventUpdate("b1", "running"), subagentAnsweredAtOnce("b1"), { type: "turn-end", stopReason: "end_turn" }];
const nextMessage: ConversationEvent = { type: "user-message", text: "Now the release notes" };

/** Rewinds to `nextMessage`, the second message in the log, and returns the events that rewind appended. */
async function rewindToNextMessage(conversation: ReturnType<typeof conversationWithLog>) {
  const rewindPoint = conversation.store.listEvents(conversation.conversationId).findLast(({ event }) => event.type === "user-message")!.seq;
  const { throughSeq } = await conversation.internals.rewind(conversation.conversationId, rewindPoint);
  return conversation.store.listEvents(conversation.conversationId).filter(({ seq }) => seq > throughSeq).map(({ event }) => event);
}

test("a rewind past where a subagent's task ended appends agent-process-ended, so the kept log shows the subagent stopped", async () => {
  const conversation = conversationWithLog([...turnLaunchingSubagent, nextMessage, agentSaid("m2"), eventUpdate("b1", "completed"), { type: "turn-end", stopReason: "end_turn" }]);
  expect(await rewindToNextMessage(conversation)).toEqual([{ type: "agent-process-ended" }]);
  expect(conversation.runtime.subagentTasksAtWork.size).toBe(0);
  const subagentStates = subagentsIn(buildTimeline(conversation.store.listEvents(conversation.conversationId))).map((block) => subagentState(block, false));
  expect(subagentStates).toEqual(["stopped"]);
});

test("a rewind to after a subagent's task ended appends nothing", async () => {
  const conversation = conversationWithLog([...turnLaunchingSubagent, eventUpdate("b1", "completed"), nextMessage, agentSaid("m2"), { type: "turn-end", stopReason: "end_turn" }]);
  expect(await rewindToNextMessage(conversation)).toEqual([]);
  expect(conversation.processEnds()).toBe(0);
});

test("a rewind ends a subagent's task still at work once, and closes the session the conversation had", async () => {
  const conversation = conversationWithLog([...turnLaunchingSubagent, nextMessage, agentSaid("m2"), { type: "turn-end", stopReason: "end_turn" }]);
  const { internals, conversationId, runtime, store, hear } = conversation;
  const closed: string[] = [];
  runtime.harness = { closeSession: async (sessionId: string) => void closed.push(sessionId) };
  internals.forkSessionAt = async () => "forked";
  store.updateConversation({ ...store.findConversation(conversationId)!, acpSessionId: "s1" });
  hear(taskOf("b1", "running"));
  expect(await rewindToNextMessage(conversation)).toEqual([{ type: "agent-process-ended" }]);
  expect(closed).toEqual(["s1"]);
  expect(store.findConversation(conversationId)?.acpSessionId).toBe("forked");
});

test("an update from the session a rewind leaves, arriving while it is being closed, lands nowhere", async () => {
  const conversation = conversationWithLog([...turnLaunchingSubagent, nextMessage, agentSaid("m2"), { type: "turn-end", stopReason: "end_turn" }]);
  const { internals, conversationId, runtime, store, hear, eventsNow } = conversation;
  const closing = Promise.withResolvers<void>();
  const closeStarted = Promise.withResolvers<void>();
  runtime.harness = {
    closeSession: async () => {
      closeStarted.resolve();
      await closing.promise;
    },
  };
  internals.forkSessionAt = async () => "forked";
  store.updateConversation({ ...store.findConversation(conversationId)!, acpSessionId: "s1" });
  const rewinding = rewindToNextMessage(conversation);
  await closeStarted.promise;
  const keptEvents = eventsNow().length;
  hear(taskOf("b1", "running"));
  expect(eventsNow().length).toBe(keptEvents);
  expect(runtime.subagentTasksAtWork.size).toBe(0);
  closing.resolve();
  expect(await rewinding).toEqual([{ type: "agent-process-ended" }]);
  expect(runtime.subagentTasksAtWork.size).toBe(0);
});

/** The conversation's subagent, launched and at work, with a keep-alive, which shows nothing, in flight until `answered`. */
function withKeepAliveInFlight() {
  const conversation = conversationWithLog(yourTurn);
  const { internals, conversationId, runtime, hear } = conversation;
  for (const event of [subagentLaunch("b1"), subagentAnsweredAtOnce("b1")]) if (event.type === "acp") hear({ sessionId: "s1", update: event.update });
  hear(taskOf("b1", "running"));
  let answer = (_: { stopReason: acp.StopReason }) => {};
  runtime.harness = { closeSession: async () => {}, prompt: () => new Promise((resolve) => (answer = resolve)) };
  runtime.sessionId = Promise.resolve("s1");
  const settled = internals.promptOutsideTurns(conversationId, "keep warm", { shown: false });
  const answered = async () => {
    await Promise.resolve();
    answer({ stopReason: "end_turn" });
    expect(await settled).toBe("end_turn");
  };
  const subagents = () => subagentsIn(buildTimeline(conversation.store.listEvents(conversationId))).map((block) => subagentState(block, false));
  return { ...conversation, answered, subagents };
}

test.each([
  ["completed", "done"],
  ["failed", "failed"],
  ["killed", "stopped"],
])("a subagent task that ends as %s while a keep-alive is in flight shows as ended, and nothing more of the keep-alive shows", async (status, shownAs) => {
  const { hear, runtime, eventsNow, answered, subagents } = withKeepAliveInFlight();
  expect(subagents()).toEqual(["running"]);
  const before = eventsNow();
  hear(taskOf("b1", status));
  hear({ sessionId: "s1", update: { sessionUpdate: "tool_call_update", toolCallId: "b1", status: "completed", _meta: { claudeCode: { toolName: "Agent" } } } });
  hear({ sessionId: "s1", update: { sessionUpdate: "agent_message_chunk", messageId: "m9", content: { type: "text", text: "ok" } } });
  expect(eventsNow()).toEqual([...before, eventUpdate("b1", status)]);
  expect(subagents()).toEqual([shownAs as SubagentState]);
  expect(runtime.subagentTasksAtWork.size).toBe(0);
  await answered();
  expect(eventsNow(), "the keep-alive's answer adds nothing").toEqual([...before, eventUpdate("b1", status)]);
});

test("the end of a subagent task heard during a keep-alive opens no turn and leaves no unread mark", async () => {
  const { internals, conversationId, store, hear, answered } = withKeepAliveInFlight();
  const conversations = internals as unknown as ConversationService;
  const marks = () => {
    const { status, lastReplyAt, lastMessageAt, waitingFor } = conversations.get(conversationId) as unknown as Record<string, unknown>;
    return { status, lastReplyAt, lastMessageAt, waitingFor, unseen: store.listUnseenTurnEnds() };
  };
  const before = marks();
  hear(taskOf("b1", "completed"));
  expect(marks()).toEqual(before);
  await answered();
  expect(marks()).toEqual(before);
});

test("a keep-alive the usage limit refused is still told from its hidden reply, around the end of a subagent task that shows", async () => {
  const { internals, conversationId, runtime, hear, eventsNow } = conversationWithLog(yourTurn);
  hear(taskOf("b1", "running"));
  const before = eventsNow();
  runtime.sessionId = Promise.resolve("s1");
  const reply = (text: string) => hear({ sessionId: "s1", update: { sessionUpdate: "agent_message_chunk", messageId: "0b6a2a4e-3f0c-4b57-9d35-5a7c1c0f7b11", content: { type: "text", text } } });
  runtime.harness = {
    closeSession: async () => {},
    prompt: async () => {
      reply("You've hit your session limit");
      hear(taskOf("b1", "completed"));
      reply(" · resets 6:20pm (Europe/Budapest)");
      return { stopReason: "end_turn" };
    },
  };
  expect((await internals.runOutsideTurn(conversationId, "keep warm", { shown: false }))?.failedReply).toBe(true);
  expect(eventsNow()).toEqual([...before, eventUpdate("b1", "completed")]);
});

test("force-stopping an agent that ignores cancelling a keep-alive ends its subagent's task, once", async () => {
  const { internals, conversationId, runtime, hear, processEnds } = conversationWithLog(yourTurn);
  hear(taskOf("b1", "running"));
  const exited = Promise.withResolvers<never>();
  const agent = {
    closeSession: async () => {},
    cancel: async () => {},
    prompt: () => exited.promise,
    stop: async () => {
      internals.handleHarnessExit(agent);
      exited.reject(new Error("force-stopped"));
    },
  };
  runtime.harness = agent;
  runtime.sessionId = Promise.resolve("s1");
  expect(await internals.promptOutsideTurns(conversationId, "keep warm", { shown: false, answeredWithinMs: 5, stopGraceMs: 5 })).toBeNull();
  expect(processEnds()).toBe(1);
  expect(runtime.subagentTasksAtWork.size).toBe(0);
});

/** A conversation being cleared, with a subagent's task at work in its session, which is being closed until `closed`. */
async function beingCleared({ opens = async () => "s2" }: { opens?: () => Promise<string> } = {}) {
  const conversation = conversationWithLog(turnLaunchingSubagent);
  const { internals, conversationId, runtime, store, hear } = conversation;
  const closing = Promise.withResolvers<void>();
  const closeStarted = Promise.withResolvers<void>();
  runtime.harness = {
    closeSession: async () => {
      closeStarted.resolve();
      await closing.promise;
    },
  };
  runtime.sessionId = Promise.resolve("s1");
  store.updateConversation({ ...store.findConversation(conversationId)!, acpSessionId: "s1" });
  hear(taskOf("b1", "running"));
  internals.openSession = async () => {
    const opened = await opens();
    internals.sessions.bind(conversationId, opened);
    return opened;
  };
  const asking = new AbortController();
  const ask = (toolCallId: string) =>
    internals.handlePermissionRequest(
      { sessionId: "s1", toolCall: { toolCallId, title: "Run make" }, options: [{ optionId: "yes", name: "Allow", kind: "allow_once" }] },
      asking.signal,
    );
  const askedBefore = ask("t1");
  await until(() => runtime.pendingPermissions.size === 1);
  const clearing = internals.clearContext(conversationId);
  await closeStarted.promise;
  const closed = async () => {
    closing.resolve();
    await clearing;
  };
  const subagents = () => subagentsIn(buildTimeline(store.listEvents(conversationId))).map((block) => subagentState(block, false));
  return { ...conversation, ask, askedBefore, asking, closed, subagents };
}

const until = async (holds: () => boolean) => {
  while (!holds()) await Bun.sleep(1);
};

test.each(["running", "completed"])("a subagent task's %s from the session a /clear leaves, arriving while it is being closed, lands nowhere", async (status) => {
  const { hear, runtime, eventsNow, closed, subagents } = await beingCleared();
  const cleared = eventsNow();
  expect(cleared.slice(-2)).toEqual([{ type: "agent-process-ended" }, { type: "context-cleared" }]);
  hear(taskOf("b1", status));
  expect(eventsNow()).toEqual(cleared);
  expect(runtime.subagentTasksAtWork.size).toBe(0);
  await closed();
  expect(eventsNow()).toEqual(cleared);
  expect(subagents()).toEqual(["stopped"]);
});

test("a permission asked by the session a /clear leaves is turned away while it is being closed, and one asked before is settled as the agent drops it", async () => {
  const { internals, runtime, ask, askedBefore, asking, eventsNow, closed } = await beingCleared();
  const cancelled = { outcome: { outcome: "cancelled" as const } };
  const cleared = eventsNow();
  const askedLate = ask("t2");
  await Bun.sleep(20);
  expect(runtime.pendingPermissions.size).toBe(1);
  expect(eventsNow()).toEqual(cleared);
  expect(await askedLate).toEqual(cancelled);
  expect(await internals.handleElicitationRequest({ sessionId: "s1", mode: "form", message: "Which?", requestedSchema: { type: "object", properties: {} } }, asking.signal)).toEqual({ action: "cancel" });
  asking.abort();
  expect(await askedBefore).toEqual(cancelled);
  expect(runtime.pendingPermissions.size).toBe(0);
  expect(eventsNow().at(-1)).toMatchObject({ type: "permission-resolved", optionId: null });
  await closed();
});

test("a /clear that can't open a fresh session still hears nothing of the one it left, and the next one opened is heard", async () => {
  let fails = true;
  const { internals, conversationId, runtime, store, hear, eventsNow, closed, subagents } = await beingCleared({
    opens: async () => {
      if (fails) throw new Error("no session");
      return "s2";
    },
  });
  await closed();
  expect((internals as unknown as ConversationService).get(conversationId)).toMatchObject({ status: "error", statusDetail: "no session", acpSessionId: null });
  const failed = eventsNow();
  hear(taskOf("b1", "running"));
  expect(eventsNow()).toEqual(failed);
  expect(subagents()).toEqual(["stopped"]);
  fails = false;
  expect(await internals.ensureSession(conversationId)).toBe("s2");
  hear({ ...taskOf("b2", "running"), sessionId: "s2" });
  expect([...runtime.subagentTasksAtWork]).toEqual(["b2"]);
  expect(store.listEvents(conversationId)).toHaveLength(failed.length + 1);
});

test("a late update from a process moved off an idle conversation lands nowhere, and is not replayed when the session reopens", () => {
  const { internals, conversationId, runtime, agent, store, eventsNow, processEnds } = conversationWithLog(turnLaunchingSubagent);
  internals.agentProcesses.set("p1", agent);
  internals.handleSessionUpdate(taskOf("b1", "running"), agent);
  internals.moveIdleConversationsOff(agent);
  const stopped = eventsNow();
  internals.handleSessionUpdate(taskOf("b1", "running"), agent);
  internals.handleHarnessExit(agent);
  expect(eventsNow()).toEqual(stopped);
  expect(runtime.subagentTasksAtWork.size).toBe(0);
  expect(processEnds()).toBe(1);
  // Reopening the same session on a fresh process does not replay what the dying process emitted.
  const freshAgent = { closeSession: async () => {} };
  runtime.harness = freshAgent;
  internals.bindSession(conversationId, "s1", []);
  expect(eventsNow()).toEqual(stopped);
  expect(runtime.subagentTasksAtWork.size).toBe(0);
  const subagents = subagentsIn(buildTimeline(store.listEvents(conversationId))).map((block) => subagentState(block, false));
  expect(subagents).toEqual(["stopped"]);
});

test("a late update from the session a /reload leaves lands nowhere while it closes, and is not replayed when it reopens", async () => {
  const { internals, conversationId, runtime, store, hear, eventsNow } = conversationWithLog(turnLaunchingSubagent);
  const closing = Promise.withResolvers<void>();
  const closeStarted = Promise.withResolvers<void>();
  const harness = {
    closeSession: async () => {
      closeStarted.resolve();
      await closing.promise;
    },
    start: async () => ({ agentCapabilities: { sessionCapabilities: { resume: {} } } }),
    resumeSession: async () => ({ configOptions: [] }),
  };
  internals.agentProcesses.set("p1", harness);
  runtime.harness = harness;
  runtime.sessionId = Promise.resolve("s1");
  store.updateConversation({ ...store.findConversation(conversationId)!, acpSessionId: "s1" });
  internals.processToOpenOn = () => {
    runtime.harness = harness;
    return harness;
  };
  internals.sessionRequest = async () => ({ cwd: scratch, mcpServers: [], _meta: {} });
  hear(taskOf("b1", "running"));
  const reloading = internals.reloadAgent(conversationId);
  await closeStarted.promise;
  const reloaded = eventsNow();
  expect(reloaded.slice(-2)).toEqual([{ type: "agent-process-ended" }, { type: "agent-reloaded" }]);
  internals.handleSessionUpdate(taskOf("b1", "running"), harness);
  expect(eventsNow()).toEqual(reloaded);
  expect(runtime.subagentTasksAtWork.size).toBe(0);
  closing.resolve();
  await reloading;
  expect(eventsNow()).toEqual(reloaded);
  expect(runtime.subagentTasksAtWork.size).toBe(0);
  const subagents = subagentsIn(buildTimeline(store.listEvents(conversationId))).map((block) => subagentState(block, false));
  expect(subagents).toEqual(["stopped"]);
});

test("a put-away conversation keeps its session while a subagent task is at work, and frees it once the task ends", async () => {
  const { internals, conversationId, runtime, store, hear } = conversationWithLog(turnLaunchingSubagent);
  const closed: string[] = [];
  runtime.harness = {
    closeSession: async (sessionId: string) => void closed.push(sessionId),
    reopening: async () => ({ close: true, resume: true, load: true }),
  };
  runtime.sessionId = Promise.resolve("s1");
  store.setReminder(conversationId, { at: Date.now() + 60_000, mode: "away" });
  hear(taskOf("b1", "running"));
  await internals.freeSessionIfSettled(conversationId, { justPutAway: true });
  expect(closed).toEqual([]);
  expect(runtime.harness).toBeDefined();
  hear(taskOf("b1", "completed"));
  await internals.freeSessionIfSettled(conversationId, { justPutAway: true });
  expect(closed).toEqual(["s1"]);
  expect(runtime.harness).toBeUndefined();
});

test("an idle own process stays alive while a subagent task is at work, and stops once it ends", () => {
  const { internals, conversationId, runtime, hear } = conversationWithLog(turnLaunchingSubagent);
  let stopped = 0;
  const ownProcess = {
    closeSession: async () => {},
    stop: async () => {
      stopped += 1;
    },
  };
  internals.agentProcesses.set(`p1/${conversationId}`, ownProcess);
  runtime.harness = ownProcess;
  hear(taskOf("b1", "running"));
  internals.stopIdleOwnProcess(conversationId);
  expect(stopped).toBe(0);
  expect(runtime.harness).toBe(ownProcess);
  hear(taskOf("b1", "completed"));
  internals.stopIdleOwnProcess(conversationId);
  expect(stopped).toBe(1);
});
