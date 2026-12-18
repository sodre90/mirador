import { describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig, shouldWatchSource } from "../host/config.ts";
import { ConversationService, agentFinishedItsTurn, interruptedTurnCommands, lastTurnRequest, openTurnTheAgentWorkedOn, turnWaitedOnAnswer, unfinishedTurnRequest } from "../host/conversations.ts";
import { OpenToolCalls } from "../host/activity.ts";
import { newestWaitingAsk } from "../shared/ask.ts";
import { Hub } from "../host/hub.ts";
import { CanvasService } from "../host/canvas/service.ts";
import { SystemNotifications } from "../host/system-notifications.ts";
import { HostRestart, hostCommandLine, relaunchOf, stoppedWithinTimeout, takeRelaunchEnvironment, takeRestartBackgroundTasks, takeTurnsStoppedForRestart, writeRestartBackgroundTasks } from "../host/restart.ts";
import { isRestartNote, mergeRestartBackgroundContext, restartBackgroundNote, withoutRestartNote, type RestartBackgroundContext } from "../shared/restart-note.ts";
import { buildTimeline } from "../shared/timeline.ts";
import { Store } from "../host/store.ts";
import type { AskMode, CanvasItem, ConversationEvent } from "../shared/model.ts";
import { isEdit, namesTheFolderItself, newestChangeIn, recordFileChange, snapshotFiles, SourceWatcher } from "../host/source-watcher.ts";

describe("hostCommandLine", () => {
  /** The desktop app does not run on Windows yet, and knows its host by host/main.ts, which a restart there gives as host\main.ts. */
  test.todoIf(process.platform === "win32")("restarts with the command line the host was started with, which the desktop app recognises its host by", () => {
    expect(hostCommandLine("bun", "/repo/host/main.ts", "/repo", [])).toEqual(["bun", "host/main.ts"]);
    expect(hostCommandLine("/opt/bun", "/repo/host/main.ts", "/repo", ["--flag"])).toEqual(["/opt/bun", "host/main.ts", "--flag"]);
  });
});

describe("takeTurnsStoppedForRestart", () => {
  test("tells the next host which turns the previous one stopped, once", () => {
    const dataDir = mkdtempSync(join(tmpdir(), "mirador-restart-"));
    const file = join(dataDir, "turns-stopped-for-restart.json");
    expect(takeTurnsStoppedForRestart(dataDir)).toEqual([]);
    writeFileSync(file, JSON.stringify(["c1", "c2"]));
    expect(takeTurnsStoppedForRestart(dataDir)).toEqual(["c1", "c2"]);
    expect(existsSync(file)).toBe(false);
    expect(takeTurnsStoppedForRestart(dataDir)).toEqual([]);
  });
});

/** A conversation that ran a turn before, so it has a session, on a profile whose pre-launch command runs until `releasePrelaunch`. */
function conversationWithSlowStartingAgent() {
  const scratch = mkdtempSync(join(tmpdir(), "mirador-restart-start-"));
  const prelaunchStarted = join(scratch, "prelaunch-started");
  const prelaunchReleased = join(scratch, "prelaunch-released");
  const workspacePath = join(scratch, "project");
  mkdirSync(workspacePath);
  const store = new Store(":memory:");
  const prelaunch = `touch '${prelaunchStarted}'; while [ ! -e '${prelaunchReleased}' ]; do sleep 0.05; done; exit 3`;
  store.saveProfile({ id: "p1", name: "slow start", harness: "claude", environment: "CLAUDE_CODE_EXECUTABLE=/usr/bin/false", prelaunch, model: null, mode: null, effort: null, bypassPermissions: false, askMode: "wait", color: null, pluginsOff: [], createdAt: 1 });
  store.insertWorkspace({ id: "w1", name: "project", path: workspacePath, defaultLaunch: { harness: "claude", profileId: "p1" }, createdAt: 1 });
  store.insertConversation({
    id: "c1",
    workspaceId: "w1",
    harness: "claude",
    profileId: "p1",
    title: "t",
    titleSetByUser: false,
    acpSessionId: "session-of-an-earlier-turn",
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
  const config = loadConfig({ MIRADOR_DATA_DIR: join(scratch, "data") });
  const conversations = new ConversationService(store, new Hub(), config, {} as never, {} as never, {} as never, new SystemNotifications(store, new Hub()));
  return {
    conversations,
    prelaunchHasStarted: () => existsSync(prelaunchStarted),
    releasePrelaunch: () => writeFileSync(prelaunchReleased, ""),
  };
}

describe("prepareForRestart", () => {
  test("stops a turn whose agent is still starting, and names it for the next host to continue", async () => {
    const { conversations, prelaunchHasStarted, releasePrelaunch } = conversationWithSlowStartingAgent();
    conversations.send("c1", "Fix the build").catch(() => {});
    while (!prelaunchHasStarted()) await Bun.sleep(20);

    const prepared = conversations.prepareForRestart();
    setTimeout(releasePrelaunch, 200);
    expect(await prepared).toEqual(["c1"]);
    expect(conversations.runningTurnsCount()).toBe(0);
  });
});

/**
 * A next host whose store holds a conversation with these events already written, on a profile whose agent fails to
 * start; `beforeStart` sees the store as the previous host left it.
 */
function hostWithEvents(events: ConversationEvent[], store = new Store(":memory:"), beforeStart = () => {}) {
  const scratch = mkdtempSync(join(tmpdir(), "mirador-restart-resume-"));
  const workspacePath = join(scratch, "project");
  mkdirSync(workspacePath);
  store.saveProfile({ id: "p1", name: "failing", harness: "claude", environment: "CLAUDE_CODE_EXECUTABLE=/usr/bin/false", prelaunch: "", model: null, mode: null, effort: null, bypassPermissions: false, askMode: "wait", color: null, pluginsOff: [], createdAt: 1 });
  store.insertWorkspace({ id: "w1", name: "project", path: workspacePath, defaultLaunch: { harness: "claude", profileId: "p1" }, createdAt: 1 });
  store.insertConversation({
    id: "c1",
    workspaceId: "w1",
    harness: "claude",
    profileId: "p1",
    title: "t",
    titleSetByUser: false,
    acpSessionId: "session-of-an-earlier-turn",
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
  events.forEach((event) => store.appendEvent("c1", event));
  beforeStart();
  const config = loadConfig({ MIRADOR_DATA_DIR: join(scratch, "data") });
  const forgetful = { unmute() {}, deleteConversation() {} } as never;
  return new ConversationService(store, new Hub(), config, forgetful, forgetful, forgetful, new SystemNotifications(store, new Hub()));
}

describe("a host continuing turns the previous one stopped for a restart", () => {
  const said = (text: string): ConversationEvent => ({ type: "user-message", text });
  const worked: ConversationEvent = { type: "acp", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "on it" } } };
  const ended: ConversationEvent = { type: "turn-end", stopReason: "end_turn" };
  const cancelled: ConversationEvent = { type: "turn-end", stopReason: "cancelled" };

  test("leaves a turn the agent finished during the wait alone, rather than send its message a second time", () => {
    const conversations = hostWithEvents([said("What colour is the sky?"), worked, ended]);
    conversations.resumeAfterRestart(["c1"]);
    expect(conversations.get("c1").status).toBe("idle");
    void conversations.shutdown();
  });

  test("re-sends an open turn's own message, not the previous turn's", () => {
    const events = [said("What colour is the sky?"), worked, ended, said("Fix the build")].map((event, index) => ({ seq: index + 1, at: index, event }));
    expect(unfinishedTurnRequest(events)).toEqual({ text: "Fix the build", firstText: "Fix the build", imageIds: [], beganAt: 3 });
  });

  test("still continues a turn the stop really cut short", () => {
    const conversations = hostWithEvents([said("What colour is the sky?"), worked, ended, said("Fix the build"), worked]);
    conversations.resumeAfterRestart(["c1"]);
    expect(conversations.get("c1").status).toBe("starting");
    void conversations.shutdown();
  });

  test("holds a message sent while it reopens the session behind the turn it continues", async () => {
    const conversations = hostWithEvents([said("Fix the build"), worked]);
    conversations.resumeAfterRestart(["c1"]);
    await conversations.send("c1", "And run the tests");
    expect(conversations.get("c1").queuedMessages.map(({ text }) => text)).toEqual(["And run the tests"]);
    void conversations.shutdown();
  });

  test("sends the message it held once the session fails to reopen, rather than keep it waiting", async () => {
    const store = new Store(":memory:");
    const conversations = hostWithEvents([said("Fix the build"), worked], store);
    const userMessages = () => store.listEvents("c1").flatMap(({ event }) => (event.type === "user-message" ? [event.text] : []));
    conversations.resumeAfterRestart(["c1"]);
    await conversations.send("c1", "And run the tests");
    while (!userMessages().includes("And run the tests")) await Bun.sleep(20);
    expect(conversations.get("c1").queuedMessages).toEqual([]);
    void conversations.shutdown();
  });

  test("continues a turn the stop cut short with its own request", () => {
    const events = [said("What colour is the sky?"), worked, ended, said("Fix the build"), worked, cancelled].map((event, index) => ({ seq: index + 1, at: index, event }));
    expect(unfinishedTurnRequest(events)?.firstText).toBe("Fix the build");
  });

  test("asks for nothing when the agent finished the turn itself", () => {
    const events = [said("What colour is the sky?"), worked, ended].map((event, index) => ({ seq: index + 1, at: index, event }));
    expect(unfinishedTurnRequest(events)).toBeNull();
  });

  test("goes idle when no turn asks for a resending, rather than continue some other turn", () => {
    const conversations = hostWithEvents([said("What colour is the sky?"), worked, ended, cancelled]);
    conversations.resumeAfterRestart(["c1"]);
    expect(conversations.get("c1").status).toBe("idle");
    void conversations.shutdown();
  });
});

describe("tasks of a room elsewhere queued in a brought agent's conversation", () => {
  const roomTask = (id: string, broughtTaskId: string) => ({ id, text: `room task ${broughtTaskId}`, imageIds: [], fromScript: true as const, fromMirador: true as const, afterTurn: true as const, broughtTaskId });
  const stillToRun = (kept: string[], settleLost = (_conversationId: string) => {}) => ({ conversationsHoldingTasks: () => new Set<string>(), stillToRun: (taskId: string) => kept.includes(taskId), settleLost });

  /** The tasks the conversation has in hand each time it says some may be lost. */
  function followed(conversations: ConversationService, kept: string[] = []) {
    const inHand: string[][] = [];
    conversations.followsBroughtTasksOf(stillToRun(kept, (conversationId) => void inHand.push(conversations.broughtTasksInHand(conversationId))));
    return inHand;
  }
  const taskSaid = (broughtTaskId: string): ConversationEvent => ({ type: "user-message", text: "room task", broughtTaskId });
  const began: ConversationEvent = { type: "acp", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "on it" } } };

  test("one no longer to run is left out once its turn comes, also after a restart, and the next goes", async () => {
    const store = new Store(":memory:");
    const conversations = hostWithEvents([], store, () => store.saveQueuedMessages("c1", [roomTask("q1", "gone"), roomTask("q2", "kept")]));
    conversations.followsBroughtTasksOf(stillToRun(["kept"]));
    const userMessages = () => store.listEvents("c1").flatMap(({ event }) => (event.type === "user-message" ? [event.text] : []));
    conversations.resumeAfterRestart([]);
    while (!userMessages().includes("room task kept")) await Bun.sleep(20);
    expect(userMessages()).toEqual(["room task kept"]);
    void conversations.shutdown();
  });

  test("the ones the room no longer waits for are taken out of the queue", () => {
    const store = new Store(":memory:");
    const conversations = hostWithEvents([], store, () => store.saveQueuedMessages("c1", [roomTask("q1", "t1"), { id: "q2", text: "mine", imageIds: [] }, roomTask("q3", "t3")]));
    conversations.dropQueuedBroughtTasks("c1", ["t1", "t3"]);
    expect(conversations.get("c1").queuedMessages.map(({ id }) => id)).toEqual(["q2"]);
    expect(store.findConversation("c1")!.queuedMessages.map(({ id }) => id)).toEqual(["q2"]);
    void conversations.shutdown();
  });

  test("one whose turn the last host died in may be lost, the ones still queued are in hand", () => {
    const store = new Store(":memory:");
    const conversations = hostWithEvents([taskSaid("t1"), began], store, () => store.saveQueuedMessages("c1", [roomTask("q2", "t2")]));
    const inHand = followed(conversations, ["t2"]);
    conversations.resumeAfterRestart([]);
    expect(inHand).toEqual([["t2"]]);
    void conversations.shutdown();
  });

  test("one you take out of the queue may be lost, the ones behind it are in hand", () => {
    const store = new Store(":memory:");
    const conversations = hostWithEvents([], store, () => store.saveQueuedMessages("c1", [roomTask("q1", "t1"), roomTask("q2", "t2")]));
    const inHand = followed(conversations);
    conversations.removeQueuedMessage("c1", "q1");
    expect(inHand).toEqual([["t2"]]);
    void conversations.shutdown();
  });

  test("all of a deleted conversation may be lost", () => {
    const store = new Store(":memory:");
    const conversations = hostWithEvents([], store, () => store.saveQueuedMessages("c1", [roomTask("q1", "t1")]));
    const inHand = followed(conversations);
    conversations.delete("c1");
    expect(inHand).toEqual([[]]);
    void conversations.shutdown();
  });

  test("one whose turn the stop cut short goes on with the turn that continues it, and may be lost once that can't start", async () => {
    const events = [taskSaid("t1"), began, { type: "turn-end", stopReason: "cancelled" } satisfies ConversationEvent];
    expect(unfinishedTurnRequest(events.map((event, index) => ({ seq: index + 1, at: index, event })))?.broughtTaskId).toBe("t1");
    const conversations = hostWithEvents(events);
    const inHand = followed(conversations, ["t1"]);
    conversations.resumeAfterRestart(["c1"]);
    expect(inHand).toEqual([]);
    while (inHand.length === 0) await Bun.sleep(20);
    expect(inHand).toEqual([[]]);
    void conversations.shutdown();
  });

  test("one whose turn a finished agent ended as the host stopped may be lost at once", () => {
    const conversations = hostWithEvents([taskSaid("t1"), began, { type: "turn-end", stopReason: "end_turn" }]);
    const inHand = followed(conversations, ["t1"]);
    conversations.resumeAfterRestart(["c1"]);
    expect(inHand).toEqual([[]]);
    void conversations.shutdown();
  });
});

describe("questions still waiting when a new host starts", () => {
  const waitingAsk = (id: string, conversationId: string, question = "Which fix?", createdAt = 1) => ({
    id,
    conversationId,
    kind: "ask" as const,
    title: question,
    question,
    options: [{ label: "Restart" }, { label: "Patch" }],
    status: "waiting" as const,
    createdAt,
  });
  const askedInATurn = (store: Store) => {
    store.appendEvent("blocked-turn", { type: "user-message", text: "Fix the build." });
    store.saveCanvasItem(waitingAsk("ask-on-waiting-turn", "blocked-turn", "Which fix?", Date.now()));
  };

  function hostWithWaitingAsks(beforeStart: (store: Store) => void = () => {}) {
    const scratch = mkdtempSync(join(tmpdir(), "mirador-restart-asks-"));
    const workspacePath = join(scratch, "project");
    mkdirSync(workspacePath);
    const store = new Store(":memory:");
    store.insertWorkspace({ id: "w1", name: "project", path: workspacePath, defaultLaunch: { harness: "claude", profileId: null }, createdAt: 1 });
    const conversation = (id: string, askMode: AskMode, roomId?: string) =>
      store.insertConversation({
        ...(roomId && { roomId }),
        id,
        workspaceId: "w1",
        harness: "claude",
        profileId: null,
        title: id,
        titleSetByUser: false,
        acpSessionId: "session-of-an-earlier-turn",
        askMode,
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
    conversation("blocked-turn", "wait");
    conversation("next-message-turn", "next-message");
    conversation("room-agent", "next-message", "room");
    store.saveCanvasItem(waitingAsk("ask-on-waiting-turn", "blocked-turn"));
    store.saveCanvasItem(waitingAsk("ask-for-next-message", "next-message-turn"));
    store.saveCanvasItem(waitingAsk("later-ask-for-next-message", "next-message-turn", "Which test?", 2));
    store.saveCanvasItem(waitingAsk("ask-in-room", "room-agent"));
    beforeStart(store);
    const config = loadConfig({ MIRADOR_DATA_DIR: join(scratch, "data") });
    return { store, waitingAsk, conversations: new ConversationService(store, new Hub(), config, {} as never, {} as never, {} as never, new SystemNotifications(store, new Hub())) };
  }

  test("the question a blocked tool call waited on is withdrawn, as the host that was waiting on it is gone", () => {
    const { store, conversations } = hostWithWaitingAsks((store) => {
      askedInATurn(store);
      store.turnStarted("blocked-turn");
    });
    conversations.resumeAfterRestart([]);
    expect(store.findCanvasItem("ask-on-waiting-turn")?.status).toBe("cancelled");
    expect(conversations.get("blocked-turn").waitingFor).toBeNull();
    void conversations.shutdown();
  });

  test("the question whose tool call gave up waiting before the host went down goes on needing an answer, as the agent was told", () => {
    const { store, conversations } = hostWithWaitingAsks((store) => {
      askedInATurn(store);
      store.appendEvent("blocked-turn", { type: "turn-end", stopReason: "end_turn" });
    });
    conversations.resumeAfterRestart([]);
    expect(store.findCanvasItem("ask-on-waiting-turn")?.status).toBe("waiting");
    expect(conversations.get("blocked-turn").waitingFor).toBe("question");
    void conversations.shutdown();
  });

  test("an earlier turn's question goes on needing an answer when the host goes down in a later turn", () => {
    const { store, conversations } = hostWithWaitingAsks((store) => {
      store.appendEvent("blocked-turn", { type: "user-message", text: "Meanwhile, check the docs." });
      store.turnStarted("blocked-turn");
    });
    conversations.resumeAfterRestart([]);
    expect(store.findCanvasItem("ask-on-waiting-turn")?.status).toBe("waiting");
    void conversations.shutdown();
  });

  test("the question whose answer comes as the next message goes on needing one", () => {
    const { store, conversations } = hostWithWaitingAsks();
    conversations.resumeAfterRestart([]);
    expect(store.findCanvasItem("ask-for-next-message")?.status).toBe("waiting");
    expect(conversations.get("next-message-turn").waitingFor).toBe("question");
    expect(conversations.get("next-message-turn").pendingRequest).not.toBeNull();
    void conversations.shutdown();
  });

  test("of several open questions, the one asked last is the one the conversation waits on, then and as more come", () => {
    const { store, waitingAsk, conversations } = hostWithWaitingAsks();
    conversations.resumeAfterRestart([]);
    expect(conversations.get("next-message-turn").pendingRequest).toMatchObject({ kind: "ask", itemId: "later-ask-for-next-message", question: "Which test?" });

    store.saveCanvasItem(waitingAsk("newest-ask", "next-message-turn", "Which branch?", 3));
    conversations.questionsChanged("next-message-turn");
    expect(conversations.get("next-message-turn").pendingRequest).toMatchObject({ itemId: "newest-ask", question: "Which branch?" });
    void conversations.shutdown();
  });

  test("a question the user wrote past stays open but needs nothing, also to a new host; a script's message doesn't pass it", () => {
    const { store, conversations } = hostWithWaitingAsks((store) => {
      store.appendEvent("blocked-turn", { type: "user-message", text: "The tests finished.", fromScript: true });
      store.appendEvent("next-message-turn", { type: "user-message", text: "Use the other branch." });
    });
    expect(conversations.get("blocked-turn").waitingFor).toBe("question");
    expect(conversations.get("next-message-turn").waitingFor).toBeNull();
    expect(conversations.get("next-message-turn").pendingRequest).toBeNull();
    expect(store.findCanvasItem("later-ask-for-next-message")?.status).toBe("waiting");
    void conversations.shutdown();
  });

  test("a room agent's question goes on needing an answer after a message in another of the room's threads", () => {
    const { conversations } = hostWithWaitingAsks((store) => store.appendEvent("room-agent", { type: "user-message", text: "What about the docs?" }));
    expect(conversations.get("room-agent").waitingFor).toBe("question");
    void conversations.shutdown();
  });

  test("written past while a tool call still waits on its answer, the question needs the user until that call stops waiting, and is then taken back", async () => {
    const { store, conversations } = hostWithWaitingAsks((store) => store.appendEvent("next-message-turn", { type: "user-message", text: "Also check the docs." }));
    const canvas = new CanvasService(store, new Hub(), conversations, new SystemNotifications(store, new Hub()), ["http://127.0.0.1:4601"]);
    conversations.seesAnswersAwaitedWith((itemId) => canvas.hasWaiter(itemId));
    const toolCall = new AbortController();
    const outcome = canvas.waitForAnswer(store.findCanvasItem("later-ask-for-next-message")!, toolCall.signal).catch(() => "stopped waiting");
    conversations.questionsChanged("next-message-turn");
    expect(conversations.get("next-message-turn").waitingFor).toBe("question");

    toolCall.abort();
    expect(await outcome).toBe("stopped waiting");
    expect(conversations.get("next-message-turn").waitingFor).toBeNull();
    expect(store.findCanvasItem("later-ask-for-next-message")?.status).toBe("cancelled");
    void conversations.shutdown();
  });

  test("the question of a turn the new host takes up again stays open for the answer to go to that turn", () => {
    const { store, conversations } = hostWithWaitingAsks();
    conversations.resumeAfterRestart(["blocked-turn"]);
    expect(store.findCanvasItem("ask-on-waiting-turn")?.status).toBe("waiting");
    expect(conversations.get("blocked-turn").waitingFor).toBe("question");
    void conversations.shutdown();
  });

  test("a question recorded as waiting on a tool result is withdrawn on restart even without a turn in flight", () => {
    const { store, conversations } = hostWithWaitingAsks((store) => {
      store.saveCanvasItem({ ...waitingAsk("ask-on-waiting-turn", "blocked-turn"), awaitsToolResult: true });
    });
    conversations.resumeAfterRestart([]);
    expect(store.findCanvasItem("ask-on-waiting-turn")?.status).toBe("cancelled");
    expect(conversations.get("blocked-turn").waitingFor).toBeNull();
    void conversations.shutdown();
  });

  test("a question whose answer is already expected as the next message stays open even when its turn crashed", () => {
    const { store, conversations } = hostWithWaitingAsks((store) => {
      store.appendEvent("blocked-turn", { type: "user-message", text: "Fix the build." });
      store.saveCanvasItem({ ...waitingAsk("ask-on-waiting-turn", "blocked-turn", "Which fix?", Date.now()), awaitsToolResult: false });
      store.turnStarted("blocked-turn");
    });
    conversations.resumeAfterRestart([]);
    expect(store.findCanvasItem("ask-on-waiting-turn")?.status).toBe("waiting");
    expect(conversations.get("blocked-turn").waitingFor).toBe("question");
    void conversations.shutdown();
  });
});

describe("turnWaitedOnAnswer", () => {
  const asked = (createdAt: number) => ({ askMode: "wait" as AskMode, askedAt: createdAt, turnBeganAt: 1_000 });

  test("is the question the turn was blocked on: asked after it began, and answered as the tool's result", () => {
    expect(turnWaitedOnAnswer(asked(1_500))).toBe(true);
    expect(turnWaitedOnAnswer({ ...asked(1_500), askMode: "next-message" })).toBe(false);
  });

  test("is none a question an earlier turn left open, or none when nothing waits", () => {
    expect(turnWaitedOnAnswer(asked(900))).toBe(false);
    expect(turnWaitedOnAnswer(asked(1_000))).toBe(true);
    expect(turnWaitedOnAnswer({ ...asked(1_500), askedAt: null })).toBe(false);
  });
});

describe("newestWaitingAsk", () => {
  const question = (createdAt: number, status: "waiting" | "answered" = "waiting"): CanvasItem => ({ id: `ask-${createdAt}`, conversationId: "c1", kind: "ask", title: "Which?", status, createdAt });
  const page: CanvasItem = { id: "page", conversationId: "c1", kind: "show", title: "Page", status: "shown", createdAt: 2_000 };

  test("is the question the latest turn asked, not one an earlier turn left open", () => {
    const newest = newestWaitingAsk([question(900), question(1_500), page]);
    expect(newest?.id).toBe("ask-1500");
    expect(turnWaitedOnAnswer({ askMode: "wait", askedAt: newest?.createdAt ?? null, turnBeganAt: 1_000 })).toBe(true);
  });

  test("is an earlier turn's question when only that one waits, and none when none does", () => {
    expect(newestWaitingAsk([question(900), question(1_500, "answered")])?.id).toBe("ask-900");
    expect(newestWaitingAsk([question(1_500, "answered"), page])).toBeUndefined();
  });
});

describe("a reply owed to the plugin whose tool started a conversation", () => {
  const said: ConversationEvent = { type: "user-message", text: "Find the callers" };
  const worked: ConversationEvent = { type: "acp", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Found 3." } } };
  const ended: ConversationEvent = { type: "turn-end", stopReason: "end_turn" };

  /** Conversation c1, which the board plugin's tool started from c0, as the previous host left it. */
  function hostOwingAReply(events: ConversationEvent[], { diedInTheTurn = false, callerDeleted = false } = {}) {
    const store = new Store(":memory:");
    const conversations = hostWithEvents(events, store, () => {
      if (!callerDeleted) store.insertConversation({ ...store.findConversation("c1")!, id: "c0" });
      store.recordStartedBy("c1", { conversationId: "c0", plugin: "board" });
      if (diedInTheTurn) store.turnStarted("c1");
    });
    const heard: unknown[] = [];
    conversations.hearRepliesWith(
      (started, { conversationId, plugin }, reply) => void heard.push({ started, caller: conversationId, plugin, reply }),
      () => true,
    );
    return { conversations, store, heard };
  }

  /** Starting the agent's process to continue the turn takes seconds on a loaded machine. */
  const HEARD_WITHIN_MS = 20_000;
  const heardSoon = async (heard: unknown[]) => {
    const givesUpAt = Date.now() + HEARD_WITHIN_MS;
    while (heard.length === 0 && Date.now() < givesUpAt) await Bun.sleep(20);
    return heard;
  };
  const TEST_TIMEOUT_MS = HEARD_WITHIN_MS + 10_000;

  test("is told at the next start for a turn that ended as the previous host stopped, and kept for the caller's list", async () => {
    const { conversations, store, heard } = hostOwingAReply([said, worked, ended]);
    conversations.resumeAfterRestart([]);
    expect(await heardSoon(heard)).toEqual([{ started: { id: "c1", profile: "failing" }, caller: "c0", plugin: "board", reply: { text: "Found 3.", ended: "finished" } }]);
    expect(store.findConversation("c1")!.startedBy).toEqual({ conversationId: "c0", plugin: "board", reply: { ended: "finished", opening: "Found 3." }, dismissed: false });
    void conversations.shutdown();
  }, TEST_TIMEOUT_MS);

  test("says the turn failed when the previous host died in it", async () => {
    const { conversations, heard } = hostOwingAReply([said, worked], { diedInTheTurn: true });
    conversations.resumeAfterRestart([]);
    expect(await heardSoon(heard)).toMatchObject([{ reply: { text: "Found 3.", ended: "failed" } }]);
    void conversations.shutdown();
  }, TEST_TIMEOUT_MS);

  test("says the turn failed when the next host can't continue it", async () => {
    const { conversations, heard } = hostOwingAReply([said, worked, { type: "turn-end", stopReason: "cancelled" }]);
    conversations.resumeAfterRestart(["c1"]);
    expect(await heardSoon(heard)).toMatchObject([{ reply: { ended: "failed" } }]);
    void conversations.shutdown();
  }, TEST_TIMEOUT_MS);

  test("is told once: a reply already given isn't owed again", async () => {
    const { conversations, store, heard } = hostOwingAReply([said, worked, ended]);
    store.recordDelegatedReply("c1", { ended: "finished", opening: "Found 3." });
    conversations.resumeAfterRestart([]);
    await Bun.sleep(50);
    expect(heard).toEqual([]);
    void conversations.shutdown();
  });

  test("goes to no plugin when its caller was deleted, but is kept all the same", async () => {
    const { conversations, store, heard } = hostOwingAReply([said, worked, ended], { callerDeleted: true });
    conversations.resumeAfterRestart([]);
    await Bun.sleep(50);
    expect(heard).toEqual([]);
    expect(store.findConversation("c1")!.startedBy!.reply).toEqual({ ended: "finished", opening: "Found 3." });
    void conversations.shutdown();
  });

  test("a conversation a plugin's tool started can't start another", () => {
    const { conversations } = hostOwingAReply([said, worked, ended]);
    expect(() => conversations.startBeside("c1", "board", "failing", "Again")).toThrow("A plugin's tool started this conversation, so it can't start another");
    void conversations.shutdown();
  });
});

describe("HostRestart", () => {
  test("goes through with a restart whose turns could not be stopped, rather than leave the host holding every queue", async () => {
    const conversations = { prepareForRestart: () => Promise.reject(new Error("The agent is not running")) } as unknown as ConversationService;
    const hub = { broadcast: () => {} } as unknown as Hub;
    let servicesStopped = false;
    let relaunches = 0;
    const restart = new HostRestart(hub, conversations, mkdtempSync(join(tmpdir(), "mirador-restart-")), async () => void (servicesStopped = true), () => void relaunches++);

    await restart.restart();
    expect(servicesStopped).toBe(true);
    expect(relaunches).toBe(1);
  });

  test("refuses before it stops anything when nothing would start the host again", async () => {
    let turnsStopped = false;
    const conversations = { prepareForRestart: async () => ((turnsStopped = true), []) } as unknown as ConversationService;
    const hub = { broadcast: () => {} } as unknown as Hub;
    const restart = new HostRestart(hub, conversations, mkdtempSync(join(tmpdir(), "mirador-restart-")), async () => {}, null);

    await expect(restart.restart()).rejects.toThrow("restart it from the tray or the terminal");
    expect(turnsStopped).toBe(false);
  });
});

describe("relaunchOf", () => {
  test("re-executes the host in place where the system can", () => {
    expect(relaunchOf({}, "darwin", true)).toEqual({ by: "re-executing", exitCodeIfItFails: 1 });
  });

  test("exits with the code its supervisor restarts it on when re-executing fails, so it does not live on half stopped", () => {
    expect(relaunchOf({ MIRADOR_RESTART_EXIT_CODE: "75" }, "linux", true)).toEqual({ by: "re-executing", exitCodeIfItFails: 75 });
  });

  test("on Windows, leaves it to the scheduled task or the desktop app that started the host", () => {
    expect(relaunchOf({ MIRADOR_SCHEDULED_TASK: "Mirador host 4600 S-1-5-21-1" }, "win32", true)).toEqual({ by: "scheduled-task", task: "Mirador host 4600 S-1-5-21-1" });
    expect(relaunchOf({ MIRADOR_RESTART_EXIT_CODE: "75" }, "win32", true)).toEqual({ by: "exit-code", exitCode: 75 });
  });

  test("is taken out of the environment, with the pid written where the app asked, so the host's programs do not act on it", () => {
    const pidFile = join(mkdtempSync(join(tmpdir(), "mirador-relaunch-")), "data", "background-host.pid");
    const env: Record<string, string | undefined> = { MIRADOR_SCHEDULED_TASK: "Mirador-host-4600-S-1", MIRADOR_PID_FILE: pidFile, MIRADOR_RESTART_EXIT_CODE: "75", PATH: "/bin" };
    expect(takeRelaunchEnvironment(env, "win32", false)).toEqual({ by: "scheduled-task", task: "Mirador-host-4600-S-1" });
    expect(env).toEqual({ PATH: "/bin" });
    expect(readFileSync(pidFile, "utf8")).toBe(`${process.pid}\n`);
  });

  test("is none for a host that nothing would start again", () => {
    expect(relaunchOf({}, "win32", true)).toBeNull();
    expect(relaunchOf({ MIRADOR_RESTART_EXIT_CODE: "soon" }, "win32", false)).toBeNull();
    expect(relaunchOf({}, "linux", false)).toBeNull();
  });
});

describe("lastTurnRequest", () => {
  const stored = (events: ConversationEvent[]) => events.map((event, index) => ({ seq: index + 1, at: index, event }));
  const said = (text: string, imageIds?: string[]): ConversationEvent => ({ type: "user-message", text, ...(imageIds && { imageIds }) });
  const cancelled: ConversationEvent = { type: "turn-end", stopReason: "cancelled" };

  test("is what the user asked in the turn a restart stopped: the message that started it and those that joined it", () => {
    const events = stored([said("first"), { type: "turn-end", stopReason: "end_turn" }, said("Fix the build", ["img-1"]), said("and the docs"), cancelled]);
    expect(lastTurnRequest(events)).toEqual({ text: "Fix the build\n\nand the docs", firstText: "Fix the build", imageIds: ["img-1"], beganAt: 2 });
  });

  test("leaves out a message that joined the turn but went out again after it, as the agent never answered it", () => {
    const events = stored([said("Fix the build"), said("and the docs"), cancelled, { type: "steered-messages-returned", seqs: [2] }]);
    expect(lastTurnRequest(events)).toEqual({ text: "Fix the build", firstText: "Fix the build", imageIds: [], beganAt: 0 });
  });

  test("counts a turn that failed as ended, and finds nothing in a turn without a message", () => {
    expect(lastTurnRequest(stored([said("lost"), { type: "error", message: "boom" }, said("Try again"), cancelled]))?.firstText).toBe("Try again");
    expect(lastTurnRequest(stored([said("done"), { type: "turn-end", stopReason: "end_turn" }, cancelled]))).toBeNull();
    expect(lastTurnRequest([])).toBeNull();
  });
});

describe("agentFinishedItsTurn", () => {
  const stored = (events: ConversationEvent[]) => events.map((event, index) => ({ seq: index + 1, at: index, event }));
  const said = (text: string): ConversationEvent => ({ type: "user-message", text });
  const worked: ConversationEvent = { type: "acp", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "on it" } } };

  test("is one the agent wrapped up itself, as a turn that finishes during the wait for a restart", () => {
    expect(agentFinishedItsTurn(stored([said("Fix the build"), worked, { type: "turn-end", stopReason: "end_turn" }]))).toBe(true);
  });

  test("is none a stop cut short, one that failed, or one still open", () => {
    expect(agentFinishedItsTurn(stored([said("go"), worked, { type: "turn-end", stopReason: "cancelled" }]))).toBe(false);
    expect(agentFinishedItsTurn(stored([said("go"), worked, { type: "error", message: "boom" }]))).toBe(false);
    expect(agentFinishedItsTurn(stored([said("go"), worked]))).toBe(false);
    expect(agentFinishedItsTurn(stored([said("first"), worked, { type: "turn-end", stopReason: "end_turn" }, said("go"), worked]))).toBe(false);
    expect(agentFinishedItsTurn(stored([]))).toBe(false);
  });
});

describe("openTurnTheAgentWorkedOn", () => {
  const stored = (events: ConversationEvent[]) => events.map((event, index) => ({ seq: index + 1, at: index, event }));
  const said = (text: string): ConversationEvent => ({ type: "user-message", text });
  const worked: ConversationEvent = { type: "acp", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "on it" } } };
  const stopped: ConversationEvent = { type: "turn-end", stopReason: "cancelled" };

  test("is a turn the agent worked on that nothing ended, since the host died in the middle of it", () => {
    expect(openTurnTheAgentWorkedOn(stored([said("go"), worked]))).toBe(true);
    expect(openTurnTheAgentWorkedOn(stored([said("Fix it"), worked, worked]))).toBe(true);
    expect(openTurnTheAgentWorkedOn(stored([said("first"), worked, { type: "turn-end", stopReason: "end_turn" }, said("go"), worked]))).toBe(true);
  });

  test("is none the log ends, whether the agent finished, was stopped or failed", () => {
    expect(openTurnTheAgentWorkedOn(stored([said("go"), worked, { type: "turn-end", stopReason: "end_turn" }]))).toBe(false);
    expect(openTurnTheAgentWorkedOn(stored([said("go"), worked, stopped]))).toBe(false);
    expect(openTurnTheAgentWorkedOn(stored([said("go"), worked, { type: "error", message: "ACP connection closed" }]))).toBe(false);
    expect(openTurnTheAgentWorkedOn(stored([]))).toBe(false);
  });

  test("is none the agent never worked on, which has no session a resume could continue", () => {
    expect(openTurnTheAgentWorkedOn(stored([said("go")]))).toBe(false);
    expect(openTurnTheAgentWorkedOn(stored([said("first"), worked, stopped, said("go")]))).toBe(false);
  });
});

/** Long enough for anything else an edit makes the watch tell of to show too, once what was expected has. */
const SETTLE_MS = 200;

/** GitHub's macOS runners can miss an edit made just after a watch starts, which a user's edit never is, so it is made again until heard. */
const EDIT_AGAIN_MS = 500;

/** Makes the edit, and again while unheard, until the watch tells of each of `expected`, then gives all it told. */
async function toldOnceExpected(edited: string[], expected: string[], edit: () => void, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  let editAgainAt = 0;
  while (!expected.every((listener) => edited.includes(listener)) && Date.now() < deadline) {
    if (Date.now() >= editAgainAt) {
      edit();
      editAgainAt = Date.now() + EDIT_AGAIN_MS;
    }
    await Bun.sleep(20);
  }
  await Bun.sleep(SETTLE_MS);
  return [...new Set(edited)].sort();
}

/** One file edited in a source folder of its own, under a watch of its own, so that nothing told late of another edit mixes in. */
async function staleAfterEditing(file: string, expected: string[]) {
  const sourceDir = mkdtempSync(join(tmpdir(), "mirador-source-"));
  ["web", "shared", "host/acp", "plugins/tally"].forEach((directory) => mkdirSync(join(sourceDir, directory), { recursive: true }));
  // macOS reports writes from the last few milliseconds before a watch starts.
  await Bun.sleep(200);
  const edited: string[] = [];
  const watcher = new SourceWatcher(sourceDir, { uiEdited: () => edited.push("ui"), hostEdited: () => edited.push("host") });
  watcher.start();
  try {
    return await toldOnceExpected(edited, expected, () => writeFileSync(join(sourceDir, file), "export {};\n"));
  } finally {
    watcher.stop();
  }
}

describe("SourceWatcher", () => {
  test("a folder it can't watch shows its edits only after a restart, and the others are still watched", async () => {
    const sourceDir = mkdtempSync(join(tmpdir(), "mirador-source-"));
    ["web", "host"].forEach((directory) => mkdirSync(join(sourceDir, directory), { recursive: true }));
    chmodSync(join(sourceDir, "web"), 0o000);
    await Bun.sleep(200);
    const edited: string[] = [];
    const watcher = new SourceWatcher(sourceDir, { uiEdited: () => edited.push("ui"), hostEdited: () => edited.push("host") });
    try {
      expect(() => watcher.start()).not.toThrow();
      expect(await toldOnceExpected(edited, ["host"], () => writeFileSync(join(sourceDir, "host", "main.ts"), "export {};\n"))).toEqual(["host"]);
    } finally {
      watcher.stop();
      chmodSync(join(sourceDir, "web"), 0o755);
    }
  });

  test("an edit in web/ makes the UI stale, in host/ or plugins/ the host, and in shared/ both", async () => {
    expect(await staleAfterEditing("web/App.tsx", ["ui"])).toEqual(["ui"]);
    expect(await staleAfterEditing("host/acp/harness.ts", ["host"])).toEqual(["host"]);
    expect(await staleAfterEditing("plugins/tally/view.ts", ["host"])).toEqual(["host"]);
    expect(await staleAfterEditing("shared/model.ts", ["host", "ui"])).toEqual(["host", "ui"]);
  });

  test("the listener is told which file was edited, by its path in the source folder", async () => {
    const sourceDir = mkdtempSync(join(tmpdir(), "mirador-source-"));
    ["web/chat", "shared", "host"].forEach((directory) => mkdirSync(join(sourceDir, directory), { recursive: true }));
    await Bun.sleep(200);
    const edited: string[] = [];
    const watcher = new SourceWatcher(sourceDir, { uiEdited: (path) => edited.push(path), hostEdited: () => {} });
    watcher.start();
    try {
      const bubble = join("web", "chat", "Bubble.tsx");
      expect(await toldOnceExpected(edited, [bubble], () => writeFileSync(join(sourceDir, bubble), "export {};\n"))).toEqual([bubble]);
    } finally {
      watcher.stop();
    }
  });

  test("a change Linux tells of without a name is an edit", () => {
    const sourceDir = mkdtempSync(join(tmpdir(), "mirador-source-"));
    mkdirSync(join(sourceDir, "acp"));
    writeFileSync(join(sourceDir, "main.ts"), "export {};\n");
    expect(isEdit(sourceDir, undefined)).toBe(true);
    expect(isEdit(sourceDir, null)).toBe(true);
    expect(isEdit(sourceDir, "main.ts")).toBe(true);
    expect(isEdit(sourceDir, "acp")).toBe(false);
  });

  test("an event naming the watched folder itself, as macOS sends under load, is no edit by its name alone", () => {
    const sourceDir = mkdtempSync(join(tmpdir(), "mirador-source-"));
    const web = join(sourceDir, "web");
    mkdirSync(web);
    expect(namesTheFolderItself(web, "web")).toBe(true);
    expect(namesTheFolderItself(web, "App.tsx")).toBe(false);
    expect(namesTheFolderItself(web, null)).toBe(false);
    writeFileSync(join(web, "web"), "a file named as its folder\n");
    expect(namesTheFolderItself(web, "web")).toBe(false);
  });

  test("a look into a folder finds when anything in it last changed: a file removed, or one edited deep down", async () => {
    const web = mkdtempSync(join(tmpdir(), "mirador-source-"));
    mkdirSync(join(web, "chat", "bubbles"), { recursive: true });
    writeFileSync(join(web, "chat", "bubbles", "Bubble.tsx"), "export {};\n");
    writeFileSync(join(web, "App.tsx"), "export {};\n");
    const before = newestChangeIn(web);
    await Bun.sleep(20);
    rmSync(join(web, "App.tsx"));
    expect(newestChangeIn(web)).toBeGreaterThan(before);
    const later = new Date(Date.now() + 60_000);
    utimesSync(join(web, "chat", "bubbles", "Bubble.tsx"), later, later);
    expect(newestChangeIn(web)).toBe(later.getTime());
    expect(newestChangeIn(join(web, "missing"))).toBe(0);
  });

  test("replacing a watched folder, as a deploy can, makes the UI stale, and edits in the new folder are heard", async () => {
    const sourceDir = mkdtempSync(join(tmpdir(), "mirador-source-"));
    ["web", "shared", "host"].forEach((directory) => mkdirSync(join(sourceDir, directory)));
    await Bun.sleep(200);
    const edited: string[] = [];
    const watcher = new SourceWatcher(sourceDir, { uiEdited: () => edited.push("ui"), hostEdited: () => edited.push("host") });
    watcher.start();
    try {
      renameSync(join(sourceDir, "web"), join(sourceDir, "web.old"));
      mkdirSync(join(sourceDir, "web"));
      expect(await toldOnceExpected(edited, ["ui"], () => writeFileSync(join(sourceDir, "web", "App.tsx"), "export {};\n"))).toEqual(["ui"]);
      edited.length = 0;
      expect(await toldOnceExpected(edited, ["ui"], () => writeFileSync(join(sourceDir, "web", "Other.tsx"), "export {};\n"))).toEqual(["ui"]);
    } finally {
      watcher.stop();
    }
  }, 15_000);

  test("loading a module is not an edit, though Windows tells of its folder then", async () => {
    const sourceDir = mkdtempSync(join(tmpdir(), "mirador-source-"));
    ["web", "shared", "host/acp"].forEach((directory) => mkdirSync(join(sourceDir, directory), { recursive: true }));
    writeFileSync(join(sourceDir, "host", "acp", "harness.ts"), "export const loaded = true;\n");
    await Bun.sleep(200);
    const edited: string[] = [];
    const watcher = new SourceWatcher(sourceDir, { uiEdited: () => edited.push("ui"), hostEdited: () => edited.push("host") });
    watcher.start();
    try {
      expect((await import(join(sourceDir, "host", "acp", "harness.ts"))).loaded).toBe(true);
      await Bun.sleep(300);
      expect(edited).toEqual([]);
    } finally {
      watcher.stop();
    }
  });

  test("a file event whose file did not change (as Windows sends on reads or metadata touches) is ignored, while edits, additions and removals count", () => {
    const folder = mkdtempSync(join(tmpdir(), "mirador-stamps-"));
    mkdirSync(join(folder, "acp"));
    const mainFile = join(folder, "main.ts");
    const harnessFile = join(folder, "acp", "harness.ts");
    writeFileSync(mainFile, "export const v = 1;\n");
    writeFileSync(harnessFile, "export {};\n");
    const files = snapshotFiles(folder);

    expect(recordFileChange(folder, "main.ts", files)).toBe(false);
    expect(recordFileChange(folder, "acp", files)).toBe(false);
    expect(recordFileChange(folder, "never-existed.ts", files)).toBe(false);

    writeFileSync(mainFile, "export const v = 22;\n");
    expect(recordFileChange(folder, "main.ts", files)).toBe(true);
    expect(recordFileChange(folder, "main.ts", files)).toBe(false);

    writeFileSync(join(folder, "added.ts"), "export {};\n");
    expect(recordFileChange(folder, "added.ts", files)).toBe(true);
    expect(recordFileChange(folder, "added.ts", files)).toBe(false);

    rmSync(harnessFile);
    expect(recordFileChange(folder, join("acp", "harness.ts"), files)).toBe(true);
    expect(recordFileChange(folder, join("acp", "harness.ts"), files)).toBe(false);
  });

  test("only a git checkout watches its source by default; a release copy without .git watches only when explicitly turned on", () => {
    const releaseCopy = mkdtempSync(join(tmpdir(), "mirador-release-"));
    const checkout = mkdtempSync(join(tmpdir(), "mirador-checkout-"));
    mkdirSync(join(checkout, ".git"));

    expect(shouldWatchSource({}, releaseCopy)).toBe(false);
    expect(shouldWatchSource({ MIRADOR_SOURCE_WATCH: "on" }, releaseCopy)).toBe(true);
    expect(shouldWatchSource({}, checkout)).toBe(true);
    expect(shouldWatchSource({ MIRADOR_SOURCE_WATCH: "off" }, checkout)).toBe(false);

    const dataDir = mkdtempSync(join(tmpdir(), "mirador-config-data-"));
    expect(loadConfig({ MIRADOR_DATA_DIR: dataDir }, releaseCopy).watchesSource).toBe(false);
    expect(loadConfig({ MIRADOR_DATA_DIR: dataDir }, checkout).watchesSource).toBe(true);
  });
});

describe("stoppedWithinTimeout", () => {
  test("settles as soon as the services have stopped, not after the timeout", async () => {
    const startedAt = Date.now();
    await stoppedWithinTimeout(() => Bun.sleep(20), 5_000);
    expect(Date.now() - startedAt).toBeLessThan(2_000);
  });

  test("settles after the timeout when a service never stops", async () => {
    const startedAt = Date.now();
    await stoppedWithinTimeout(() => new Promise(() => {}), 100);
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(90);
  });

  test("starts stopping the services", async () => {
    let started = false;
    await stoppedWithinTimeout(async () => void (started = true), 100);
    expect(started).toBe(true);
  });
});

describe("surviving background tasks across a restart", () => {
  test("restartBackgroundNote names surviving commands, background tasks, and job waits, and returns null when nothing could survive", () => {
    const empty: RestartBackgroundContext = { restarted: "host", asyncTasks: [], openCommands: [], ranCommands: false };
    expect(restartBackgroundNote(empty)).toBeNull();

    const note = restartBackgroundNote(
      {
        restarted: "host",
        openCommands: ["Run npm run dev"],
        ranCommands: true,
        asyncTasks: [{ description: "Build server", taskType: "local_bash", outputFilePath: "/tmp/build.log" }],
      },
      [{ job: { kind: "process", pid: 4242 }, sshHost: null, message: "check build.log" }],
    )!;
    expect(isRestartNote(note)).toBe(true);
    expect(note).toContain("Mirador restarted");
    expect(note).toContain("- Run npm run dev");
    expect(note).toContain("- Build server [local_bash] (output: /tmp/build.log)");
    expect(note).toContain("- process 4242 — on exit: check build.log");
    expect(note).toContain("do not start a duplicate");
    expect(withoutRestartNote(`${note}\n\nContinue where you left off.`)).toBe("Continue where you left off.");
    expect(withoutRestartNote(note)).toBe("");
    expect(withoutRestartNote("Continue where you left off.")).toBe("Continue where you left off.");

    const agentNote = restartBackgroundNote({ restarted: "agent", asyncTasks: [], openCommands: [], ranCommands: true })!;
    expect(agentNote).toContain("Your agent process restarted");
    expect(agentNote).toContain("do not start a duplicate");
  });

  test("mergeRestartBackgroundContext deduplicates tasks and commands and upgrades agent restarts to host restarts", () => {
    const first: RestartBackgroundContext = {
      restarted: "agent",
      asyncTasks: [{ description: "Dev server", taskType: "local_bash", outputFilePath: "/tmp/dev.log" }],
      openCommands: ["Run npm run dev"],
      ranCommands: true,
    };
    const merged = mergeRestartBackgroundContext(first, {
      restarted: "host",
      asyncTasks: [
        { description: "Dev server", taskType: "local_bash", outputFilePath: "/tmp/dev.log" },
        { description: "Watcher", taskType: "local_bash", outputFilePath: null },
      ],
      openCommands: ["Run npm run dev", "Run bun test"],
      ranCommands: false,
    });
    expect(merged).toEqual({
      restarted: "host",
      asyncTasks: [
        { description: "Dev server", taskType: "local_bash", outputFilePath: "/tmp/dev.log" },
        { description: "Watcher", taskType: "local_bash", outputFilePath: null },
      ],
      openCommands: ["Run npm run dev", "Run bun test"],
      ranCommands: true,
    });
  });

  test("buildTimeline strips a replayed restart note from user_message_chunk", () => {
    const note = restartBackgroundNote({ restarted: "host", asyncTasks: [], openCommands: ["Run dev"], ranCommands: true })!;
    const blocks = buildTimeline([
      { seq: 1, at: 1, event: { type: "acp", update: { sessionUpdate: "user_message_chunk", content: { type: "text", text: `${note}\n\nContinue where you left off.` } } } },
    ]);
    expect(blocks).toMatchObject([{ kind: "user", text: "Continue where you left off." }]);
  });

  test("takeRestartBackgroundTasks reads the snapshot once and tolerates missing or corrupt files", () => {
    const dataDir = mkdtempSync(join(tmpdir(), "mirador-restart-bg-"));
    const snapshot: Record<string, RestartBackgroundContext> = {
      c1: { restarted: "host", asyncTasks: [], openCommands: ["Run sleep 60"], ranCommands: true },
    };
    expect(takeRestartBackgroundTasks(dataDir)).toEqual({});
    writeRestartBackgroundTasks(dataDir, snapshot);
    expect(takeRestartBackgroundTasks(dataDir)).toEqual(snapshot);
    expect(takeRestartBackgroundTasks(dataDir)).toEqual({});

    writeRestartBackgroundTasks(dataDir, snapshot);
    writeRestartBackgroundTasks(dataDir, {});
    expect(takeRestartBackgroundTasks(dataDir)).toEqual({});

    writeFileSync(join(dataDir, "restart-background-tasks.json"), "{not json");
    expect(takeRestartBackgroundTasks(dataDir)).toEqual({});
    expect(existsSync(join(dataDir, "restart-background-tasks.json"))).toBe(false);
  });

  test("OpenToolCalls.openExecuteTitles keeps only open execute tool calls", () => {
    const open = new OpenToolCalls();
    open.follow({ sessionUpdate: "tool_call", toolCallId: "t1", title: "Read app.ts", kind: "read", status: "in_progress" });
    open.follow({ sessionUpdate: "tool_call", toolCallId: "t2", title: "Run dev server", kind: "execute", status: "in_progress" });
    open.follow({ sessionUpdate: "tool_call", toolCallId: "t3", title: "Run tests", kind: "execute", status: "in_progress" });
    open.follow({ sessionUpdate: "tool_call_update", toolCallId: "t3", status: "completed" });
    expect(open.openExecuteTitles()).toEqual(["Run dev server"]);
  });

  test("interruptedTurnCommands finds open and finished execute calls from the last interrupted turn only", () => {
    const stored = (events: ConversationEvent[]) => events.map((event, index) => ({ seq: index + 1, at: index, event }));
    const earlierTurn: ConversationEvent[] = [
      { type: "user-message", text: "first" },
      { type: "acp", update: { sessionUpdate: "tool_call", toolCallId: "old", title: "Run old", kind: "execute", status: "in_progress" } },
      { type: "acp", update: { sessionUpdate: "tool_call_update", toolCallId: "old", status: "completed" } },
      { type: "turn-end", stopReason: "end_turn" },
    ];
    expect(
      interruptedTurnCommands(
        stored([
          ...earlierTurn,
          { type: "user-message", text: "second" },
          { type: "acp", update: { sessionUpdate: "tool_call", toolCallId: "c1", title: "Read file", kind: "read", status: "in_progress" } },
          { type: "turn-end", stopReason: "cancelled", cutShortByRestart: true },
        ]),
      ),
    ).toEqual({ openCommands: [], ranCommands: false });

    expect(
      interruptedTurnCommands(
        stored([
          ...earlierTurn,
          { type: "user-message", text: "second" },
          { type: "acp", update: { sessionUpdate: "tool_call", toolCallId: "c1", title: "Run nohup server &", kind: "execute", status: "in_progress" } },
          { type: "acp", update: { sessionUpdate: "tool_call_update", toolCallId: "c1", status: "completed" } },
          { type: "acp", update: { sessionUpdate: "tool_call", toolCallId: "c2", title: "Run sleep 60", kind: "execute", status: "in_progress" } },
          { type: "turn-end", stopReason: "cancelled", cutShortByRestart: true },
        ]),
      ),
    ).toEqual({ openCommands: ["Run sleep 60"], ranCommands: true });

    expect(
      interruptedTurnCommands(
        stored([
          ...earlierTurn,
          { type: "user-message", text: "second" },
          { type: "acp", update: { sessionUpdate: "tool_call", toolCallId: "c1", title: "Run nohup server &", kind: "execute", status: "in_progress" } },
          { type: "acp", update: { sessionUpdate: "tool_call_update", toolCallId: "c1", status: "completed" } },
          { type: "turn-end", stopReason: "cancelled", cutShortByRestart: true },
        ]),
      ),
    ).toEqual({ openCommands: [], ranCommands: true });
  });
});
