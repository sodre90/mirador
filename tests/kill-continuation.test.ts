import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type * as acp from "@agentclientprotocol/sdk";
import type { ConversationReply } from "../shared/canvas-plugins.ts";
import { loadConfig } from "../host/config.ts";
import { CanvasService } from "../host/canvas/service.ts";
import { ConversationService } from "../host/conversations.ts";
import { Hub } from "../host/hub.ts";
import { Store } from "../host/store.ts";
import { SystemNotifications } from "../host/system-notifications.ts";
import type { HarnessId, Profile } from "../shared/model.ts";

const scratch = realpathSync.native(mkdtempSync(join(tmpdir(), "kill-continuation-")));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const profileOf = (id: string, harness: HarnessId): Profile => ({
  id,
  name: id,
  harness,
  environment: "",
  prelaunch: "",
  model: null,
  mode: null,
  effort: null,
  bypassPermissions: false,
  askMode: "wait",
  color: null,
  pluginsOff: [],
  createdAt: 1,
});

interface RunningPrompt {
  sessionId: string;
  text: string;
  resolve: (response: acp.PromptResponse) => void;
  reject: (error: Error) => void;
}

/**
 * A sequence of fake shared agent processes on one profile: each `stop()` rejects every in-flight prompt (like a real
 * killed ACP process) and replaces the process with the next fake instance so `ensureSession` immediately gets a fresh
 * process for continuations.
 */
function setupSharedAgent(harness: HarnessId) {
  const dir = mkdtempSync(join(scratch, `${harness}-`));
  const project = join(dir, "project");
  const dataDir = join(dir, "data");
  mkdirSync(project, { recursive: true });
  mkdirSync(dataDir, { recursive: true });
  const store = new Store(":memory:");
  store.saveProfile(profileOf("p1", harness));
  store.insertWorkspace({ id: "w1", name: "app", path: project, defaultLaunch: { harness, profileId: "p1" }, createdAt: 1 });

  const conversations = new ConversationService(
    store,
    new Hub(),
    loadConfig({ MIRADOR_DATA_DIR: dataDir }),
    { mute: () => {}, unmute: () => {} } as never,
    { deleteConversation: () => {} } as never,
    { deleteConversation: () => {} } as never,
    new SystemNotifications(store, new Hub()),
  );
  const internal = conversations as unknown as {
    agentProcesses: Map<string, unknown>;
    mcpServer: (conversationId: string) => { type: "http"; name: string; url: string; headers: [] };
    harnessFor: (conversation: { profileId: string | null }) => unknown;
    handleSessionUpdate: (notification: acp.SessionNotification) => void;
    forceCancel: (conversationId: string) => Promise<void>;
    handleHarnessExit: (harness: unknown) => void;
  };
  internal.mcpServer = () => ({ type: "http", name: "canvas", url: "http://127.0.0.1:1/mcp", headers: [] });

  let processNumber = 0;
  let sessionNumber = 0;
  const promptsBySession = new Map<string, string[]>();
  const activePrompts = new Map<string, RunningPrompt>();
  let holdNextPrompt = false;
  let failNextStart = false;
  let replyForPrompt: (text: string) => string = (text) => `Working on: ${text}`;

  const makeProcess = () => {
    processNumber += 1;
    const myNumber = processNumber;
    const myInFlight = new Set<RunningPrompt>();
    const proc = {
      spec: { id: harness, label: harness, environment: {} },
      start: async () => {
        if (failNextStart) throw new Error("agent failed to start");
        return { agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} } } };
      },
      newSession: async () => {
        sessionNumber += 1;
        return { sessionId: `s-${sessionNumber}`, configOptions: [] };
      },
      resumeSession: async ({ sessionId }: { sessionId: string }) => ({ sessionId, configOptions: [] }),
      loadSession: async ({ sessionId }: { sessionId: string }) => ({ sessionId, configOptions: [] }),
      prompt: (sessionId: string, content: acp.ContentBlock[]) => {
        const text = content.map((block) => (block.type === "text" ? block.text : "")).join("");
        promptsBySession.set(sessionId, [...(promptsBySession.get(sessionId) ?? []), text]);
        // Record agent output so sessionHasRecord() is true and resume reuses sessionId.
        internal.handleSessionUpdate({
          sessionId,
          update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: replyForPrompt(text) } },
        });
        if (!holdNextPrompt) return Promise.resolve({ stopReason: "end_turn" as const });
        return new Promise<acp.PromptResponse>((resolve, reject) => {
          const entry: RunningPrompt = { sessionId, text, resolve, reject };
          myInFlight.add(entry);
          activePrompts.set(sessionId, entry);
        });
      },
      cancel: async () => {},
      closeSession: async () => {},
      stop: async () => {
        for (const entry of myInFlight) {
          activePrompts.delete(entry.sessionId);
          entry.reject(new Error(`process ${myNumber} killed`));
        }
        myInFlight.clear();
      },
    };
    return proc;
  };

  let currentProcess = makeProcess();
  internal.agentProcesses.set("p1", currentProcess);
  internal.harnessFor = () => {
    const existing = internal.agentProcesses.get("p1");
    if (existing) return existing;
    currentProcess = makeProcess();
    internal.agentProcesses.set("p1", currentProcess);
    return currentProcess;
  };

  return {
    store,
    conversations,
    internal,
    promptsBySession,
    activePrompts,
    setHoldNextPrompt: (hold: boolean) => (holdNextPrompt = hold),
    setFailNextStart: (fail: boolean) => (failNextStart = fail),
    setReplyForPrompt: (fn: (text: string) => string) => (replyForPrompt = fn),
    currentProcess: () => currentProcess,
  };
}

async function waitFor<T, R extends T = T>(read: () => T, check: (value: T) => value is R): Promise<R>;
async function waitFor<T>(read: () => T, check: (value: T) => boolean): Promise<T>;
async function waitFor<T>(read: () => T, check: (value: T) => boolean): Promise<T> {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const value = read();
    if (check(value)) return value;
    await Bun.sleep(10);
  }
  throw new Error("Timed out waiting for condition");
}

test("restartProfile holds the queue of running turns before killing the process so continuation runs ahead of queued messages", async () => {
  const { conversations, promptsBySession, activePrompts, setHoldNextPrompt } = setupSharedAgent("opencode");
  const conv = conversations.create("w1");

  setHoldNextPrompt(true);
  const firstTurn = conversations.prompt(conv.id, "Long task");
  const sessionId = await waitFor(() => conversations.get(conv.id).acpSessionId, (id): id is string => id !== null && activePrompts.has(id));

  conversations.send(conv.id, "Queued follow-up", [], { afterTurn: true });
  expect(conversations.get(conv.id).queuedMessages.map(({ text }) => text)).toEqual(["Queued follow-up"]);

  // Let the continuation and the subsequent queued turn finish normally once restarted.
  setHoldNextPrompt(false);
  conversations.restartProfile("p1");
  await firstTurn;

  await waitFor(
    () => promptsBySession.get(sessionId) ?? [],
    (list) => list.length >= 3,
  );
  expect(promptsBySession.get(sessionId)).toEqual(["Long task", "Continue where you left off.", "Queued follow-up"]);
});

test("forceCancel of a sibling holds another running conversation's queue so its continuation runs ahead of queued messages", async () => {
  const { conversations, internal, promptsBySession, activePrompts, setHoldNextPrompt } = setupSharedAgent("opencode");
  const sibling = conversations.create("w1");
  const cancelled = conversations.create("w1");

  setHoldNextPrompt(true);
  const siblingTurn = conversations.prompt(sibling.id, "Sibling work");
  const cancelledTurn = conversations.prompt(cancelled.id, "Stop me");
  const siblingSession = await waitFor(() => conversations.get(sibling.id).acpSessionId, (id): id is string => id !== null && activePrompts.has(id));
  await waitFor(() => conversations.get(cancelled.id).acpSessionId, (id): id is string => id !== null && activePrompts.has(id));

  conversations.send(sibling.id, "Sibling queued next", [], { afterTurn: true });

  setHoldNextPrompt(false);
  await internal.forceCancel(cancelled.id);
  await Promise.all([siblingTurn, cancelledTurn]);

  await waitFor(
    () => promptsBySession.get(siblingSession) ?? [],
    (list) => list.length >= 3,
  );
  expect(promptsBySession.get(siblingSession)).toEqual(["Sibling work", "Continue where you left off.", "Sibling queued next"]);
});

test("/reload on a shared opencode process holds another running conversation's queue so its continuation runs before queued messages", async () => {
  const { conversations, promptsBySession, activePrompts, setHoldNextPrompt } = setupSharedAgent("opencode");
  const busy = conversations.create("w1");
  const reloader = conversations.create("w1");

  setHoldNextPrompt(true);
  const busyTurn = conversations.prompt(busy.id, "Work before reload");
  const busySession = await waitFor(() => conversations.get(busy.id).acpSessionId, (id): id is string => id !== null && activePrompts.has(id));

  conversations.send(busy.id, "After reload finishes", [], { afterTurn: true });

  setHoldNextPrompt(false);
  await conversations.prompt(reloader.id, "/reload");
  await busyTurn;

  await waitFor(
    () => promptsBySession.get(busySession) ?? [],
    (list) => list.length >= 3,
  );
  expect(promptsBySession.get(busySession)).toEqual(["Work before reload", "Continue where you left off.", "After reload finishes"]);
});

test("when a turn finishes with end_turn just as killAgent stops the process, letTheTurnRest releases the held queue so queued messages still run", async () => {
  const { conversations, promptsBySession, activePrompts, setHoldNextPrompt, currentProcess } = setupSharedAgent("opencode");
  const conv = conversations.create("w1");

  setHoldNextPrompt(true);
  const firstTurn = conversations.prompt(conv.id, "Almost done");
  const sessionId = await waitFor(() => conversations.get(conv.id).acpSessionId, (id): id is string => id !== null && activePrompts.has(id));
  conversations.send(conv.id, "Next in queue", [], { afterTurn: true });

  // Override stop() so the in-flight prompt resolves with end_turn instead of rejecting (racing the kill).
  const proc = currentProcess();
  proc.stop = async () => {
    const running = activePrompts.get(sessionId);
    activePrompts.delete(sessionId);
    running?.resolve({ stopReason: "end_turn" });
  };

  setHoldNextPrompt(false);
  conversations.restartProfile("p1");
  await firstTurn;

  await waitFor(
    () => promptsBySession.get(sessionId) ?? [],
    (list) => list.length >= 2,
  );
  // The first turn actually finished, so it is not continued again, and the queued message runs next.
  expect(promptsBySession.get(sessionId)).toEqual(["Almost done", "Next in queue"]);
});

test("a delegated conversation cut by a sibling forceCancel does not report stopped, and delivers its finished reply once continued", async () => {
  const { conversations, internal, activePrompts, setHoldNextPrompt, setReplyForPrompt } = setupSharedAgent("opencode");
  const heard: { conversationId: string; reply: ConversationReply }[] = [];
  conversations.hearRepliesWith(
    (started, _startedBy, reply) => {
      heard.push({ conversationId: started.id, reply });
    },
    () => true,
  );

  const caller = conversations.create("w1");
  const sibling = conversations.create("w1");

  setHoldNextPrompt(true);
  setReplyForPrompt((text) => (text === "Continue where you left off." ? "Blast radius: 3 files." : "Partial investigation…"));
  const delegated = conversations.startBeside(caller.id, "delegate", "p1", "CB-35582 FSTAB_VALIDATION blast radius", "Blast radius");
  const siblingTurn = conversations.prompt(sibling.id, "Sibling task");

  await waitFor(() => conversations.get(delegated.id).acpSessionId, (id): id is string => id !== null && activePrompts.has(id));
  await waitFor(() => conversations.get(sibling.id).acpSessionId, (id): id is string => id !== null && activePrompts.has(id));

  // Force-stopping the sibling kills the shared agent process and continues the delegated conversation.
  setHoldNextPrompt(false);
  await internal.forceCancel(sibling.id);
  await siblingTurn;

  await waitFor(() => heard.length, (count) => count >= 1);
  expect(heard).toHaveLength(1);
  expect(heard[0]).toMatchObject({
    conversationId: delegated.id,
    reply: { ended: "finished", text: "Blast radius: 3 files." },
  });
  expect(conversations.get(delegated.id).startedBy?.reply).toEqual({
    ended: "finished",
    opening: "Blast radius: 3 files.",
  });
});

test("a delegated conversation cut by restartProfile delivers its finished reply once continued, or failed if continuation cannot reopen", async () => {
  const { conversations, activePrompts, setHoldNextPrompt, setFailNextStart, setReplyForPrompt } = setupSharedAgent("opencode");
  const heard: { conversationId: string; reply: ConversationReply }[] = [];
  conversations.hearRepliesWith(
    (started, _startedBy, reply) => {
      heard.push({ conversationId: started.id, reply });
    },
    () => true,
  );

  const caller = conversations.create("w1");
  setHoldNextPrompt(true);
  setReplyForPrompt((text) => (text === "Continue where you left off." ? "Finished after profile edit." : "Mid-way…"));
  const delegated = conversations.startBeside(caller.id, "delegate", "p1", "Check migration", "Migration");
  await waitFor(() => conversations.get(delegated.id).acpSessionId, (id): id is string => id !== null && activePrompts.has(id));

  setHoldNextPrompt(false);
  conversations.restartProfile("p1");

  await waitFor(() => heard.length, (count) => count >= 1);
  expect(heard).toHaveLength(1);
  expect(heard[0]).toMatchObject({
    conversationId: delegated.id,
    reply: { ended: "finished", text: "Finished after profile edit." },
  });

  // When continuation itself fails to reopen the agent, the caller hears "failed" rather than hanging.
  setHoldNextPrompt(true);
  const failing = conversations.startBeside(caller.id, "delegate", "p1", "Will fail on restart", "Failing");
  await waitFor(() => conversations.get(failing.id).acpSessionId, (id): id is string => id !== null && activePrompts.has(id));

  setFailNextStart(true);
  setHoldNextPrompt(false);
  conversations.restartProfile("p1");

  await waitFor(() => heard.length, (count) => count >= 2);
  expect(heard[1]).toMatchObject({
    conversationId: failing.id,
    reply: { ended: "failed" },
  });
});

test("force-stopping a delegated conversation itself still reports stopped to its caller", async () => {
  const { conversations, internal, activePrompts, setHoldNextPrompt } = setupSharedAgent("opencode");
  const heard: { conversationId: string; reply: ConversationReply }[] = [];
  conversations.hearRepliesWith(
    (started, _startedBy, reply) => {
      heard.push({ conversationId: started.id, reply });
    },
    () => true,
  );

  const caller = conversations.create("w1");
  setHoldNextPrompt(true);
  const delegated = conversations.startBeside(caller.id, "delegate", "p1", "Stop directly", "Stop me");
  await waitFor(() => conversations.get(delegated.id).acpSessionId, (id): id is string => id !== null && activePrompts.has(id));

  await internal.forceCancel(delegated.id);

  await waitFor(() => heard.length, (count) => count >= 1);
  expect(heard).toHaveLength(1);
  expect(heard[0]).toMatchObject({
    conversationId: delegated.id,
    reply: { ended: "stopped" },
  });
});

/** A turn held in its prompt, with a canvas whose questions the conversations can withdraw, one of them left open by an earlier turn. */
async function turnHeldBesideCanvas() {
  const { store, conversations, internal, activePrompts, setHoldNextPrompt, currentProcess } = setupSharedAgent("opencode");
  const canvas = new CanvasService(store, new Hub(), conversations, new SystemNotifications(store, new Hub()), []);
  conversations.withdrawsQuestionsWith((conversationId) => canvas.withdrawWaitingAsks(conversationId));
  const conversation = conversations.create("w1");
  const ask = (question: string) => canvas.openAsk(conversation.id, { question, options: [{ label: "A" }, { label: "B" }] });
  const leftByEarlierTurn = ask("Left by an earlier turn?");
  await Bun.sleep(5);
  setHoldNextPrompt(true);
  const turn = conversations.prompt(conversation.id, "Long task");
  const sessionId = await waitFor(() => conversations.get(conversation.id).acpSessionId, (id): id is string => id !== null && activePrompts.has(id));
  const statusOf = (item: { id: string }) => store.findCanvasItem(item.id)?.status;
  const failThePrompt = async () => {
    activePrompts.get(sessionId)!.reject(new Error("the agent is gone"));
    await turn;
  };
  const agentProcessDies = () => {
    internal.handleHarnessExit(currentProcess());
    return failThePrompt();
  };
  return { ask, leftByEarlierTurn, statusOf, failThePrompt, agentProcessDies };
}

test("an agent process that dies mid-turn takes the question its turn waited on with it", async () => {
  const { ask, statusOf, agentProcessDies } = await turnHeldBesideCanvas();
  const askedInTurn = ask("Asked in this turn?");

  await agentProcessDies();

  expect(statusOf(askedInTurn)).toBe("cancelled");
});

test("an agent process that dies mid-turn leaves open a question only an earlier turn asked", async () => {
  const { leftByEarlierTurn, statusOf, agentProcessDies } = await turnHeldBesideCanvas();

  await agentProcessDies();

  expect(statusOf(leftByEarlierTurn)).toBe("waiting");
});

test("a turn that fails while its agent process lives keeps its question open", async () => {
  const { ask, statusOf, failThePrompt } = await turnHeldBesideCanvas();
  const askedInTurn = ask("Asked in this turn?");

  await failThePrompt();

  expect(statusOf(askedInTurn)).toBe("waiting");
});

test("deleting a conversation while its turn fails ends the turn quietly without throwing", async () => {
  const { store, conversations, internal, activePrompts, setHoldNextPrompt, currentProcess } = setupSharedAgent("opencode");
  const conversation = conversations.create("w1");
  setHoldNextPrompt(true);
  const turn = conversations.prompt(conversation.id, "Long task");
  const sessionId = await waitFor(() => conversations.get(conversation.id).acpSessionId, (id): id is string => id !== null && activePrompts.has(id));

  conversations.delete(conversation.id);
  internal.handleHarnessExit(currentProcess());
  activePrompts.get(sessionId)!.reject(new Error("the agent is gone"));

  await expect(turn).resolves.toBeUndefined();
  expect(store.hasConversation(conversation.id)).toBe(false);
});

test("deleting a conversation right as its turn finishes ends the turn quietly without throwing", async () => {
  const { store, conversations, activePrompts, setHoldNextPrompt } = setupSharedAgent("opencode");
  store.setCanvasUse("often");
  const conversation = conversations.create("w1");
  setHoldNextPrompt(true);
  const turn = conversations.prompt(conversation.id, "Long task");
  const sessionId = await waitFor(() => conversations.get(conversation.id).acpSessionId, (id): id is string => id !== null && activePrompts.has(id));

  conversations.delete(conversation.id);
  activePrompts.get(sessionId)!.resolve({ stopReason: "end_turn" });

  await expect(turn).resolves.toBeUndefined();
  expect(store.hasConversation(conversation.id)).toBe(false);
});
