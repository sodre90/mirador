import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SessionNotification, SessionUpdate } from "@agentclientprotocol/sdk/unstable";
import { CanvasService } from "../host/canvas/service.ts";
import { loadConfig } from "../host/config.ts";
import { ConversationService, type HearReply } from "../host/conversations.ts";
import { Hub } from "../host/hub.ts";
import { SystemNotifications } from "../host/system-notifications.ts";
import { Store } from "../host/store.ts";
import type { ConversationReply } from "../shared/canvas-plugins.ts";

const scratch = mkdtempSync(join(tmpdir(), "plugin-started-stop-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const callerAgent = {
  spec: { id: "opencode", label: "opencode" },
  start: async () => ({}),
  newSession: async () => ({ sessionId: `caller-${crypto.randomUUID()}` }),
  prompt: async () => ({ stopReason: "end_turn" }),
  closeSession: async () => {},
};

/** An agent whose turn runs until cancelled, as a long review's does; `onCancel` hears the cancel before the turn ends. */
function hangingAgent(onCancel: (sessionId: string) => void = () => {}) {
  const prompted = Promise.withResolvers<void>();
  const cancelled = Promise.withResolvers<void>();
  let cancels = 0;
  const agent = {
    spec: { id: "opencode", label: "opencode" },
    start: async () => ({}),
    newSession: async () => ({ sessionId: `helper-${crypto.randomUUID()}` }),
    prompt: async () => {
      prompted.resolve();
      await cancelled.promise;
      return { stopReason: "cancelled" };
    },
    cancel: async (sessionId: string) => {
      cancels += 1;
      onCancel(sessionId);
      cancelled.resolve();
    },
    closeSession: async () => {},
  };
  return { agent, prompted: prompted.promise, cancels: () => cancels };
}

/** An agent whose turn ends by itself at once. */
function quickAgent() {
  let cancels = 0;
  const agent = {
    spec: { id: "opencode", label: "opencode" },
    start: async () => ({}),
    newSession: async () => ({ sessionId: `helper-${crypto.randomUUID()}` }),
    prompt: async () => ({ stopReason: "end_turn" }),
    cancel: async () => void (cancels += 1),
    closeSession: async () => {},
  };
  return { agent, cancels: () => cancels };
}

/** A caller whose plugin starts conversations on the Helper profile, whose agent is `helper`; `replies` collects what the plugin hears. */
function callerBesideHelper(helper: unknown) {
  const store = new Store(":memory:");
  const project = join(scratch, `project-${crypto.randomUUID()}`);
  mkdirSync(project);
  const profile = { prelaunch: "", model: null, mode: null, bypassPermissions: false, askMode: "wait" as const, color: null, pluginsOff: [], createdAt: 1 };
  store.saveProfile({ ...profile, id: "caller", name: "Caller", harness: "opencode", environment: "", effort: null });
  store.saveProfile({ ...profile, id: "helper", name: "Helper", harness: "opencode", environment: "", effort: null });
  store.insertWorkspace({ id: "w1", name: "p", path: project, defaultLaunch: { harness: "opencode", profileId: "caller" }, createdAt: 1 });
  const config = loadConfig({ MIRADOR_DATA_DIR: join(scratch, `data-${crypto.randomUUID()}`) });
  const notifier = { mute() {}, unmute() {} };
  const conversations = new ConversationService(store, new Hub(), config, notifier as never, {} as never, {} as never, new SystemNotifications(store, new Hub()));
  const agentProcesses = (conversations as unknown as { agentProcesses: Map<string, unknown> }).agentProcesses;
  agentProcesses.set("caller", callerAgent);
  agentProcesses.set("helper", helper);
  const replies: ConversationReply[] = [];
  const replied = Promise.withResolvers<void>();
  const hearReply: HearReply = (_started, _startedBy, reply) => {
    replies.push(reply);
    replied.resolve();
  };
  conversations.hearRepliesWith(hearReply, () => true);
  const caller = conversations.create("w1");
  return { conversations, store, callerId: caller.id, replies, replied: replied.promise };
}

test("stopping a conversation a plugin started cancels its turn, and the plugin hears it end as stopped", async () => {
  const { agent, prompted, cancels } = hangingAgent();
  const { conversations, callerId, replies, replied } = callerBesideHelper(agent);

  const started = conversations.startBeside(callerId, "board", "Helper", "Review the change");
  await prompted;

  await conversations.stopStarted(callerId, "board", started.id);

  expect(cancels()).toBe(1);
  await replied;
  expect(replies).toEqual([{ text: null, ended: "stopped" }]);
});

test("stopping a conversation before its first message reaches the agent cancels the turn once it does", async () => {
  const { agent, prompted, cancels } = hangingAgent();
  const { conversations, callerId, replies, replied } = callerBesideHelper(agent);

  const started = conversations.startBeside(callerId, "board", "Helper", "Review the change");
  await conversations.stopStarted(callerId, "board", started.id);
  expect(cancels()).toBe(0);

  await prompted;
  await replied;
  expect(cancels()).toBe(1);
  expect(replies).toEqual([{ text: null, ended: "stopped" }]);
});

test("stopping one another caller or another plugin started throws, and its turn goes on", async () => {
  const { agent, prompted, cancels } = hangingAgent();
  const { conversations, callerId, replies, replied } = callerBesideHelper(agent);

  const started = conversations.startBeside(callerId, "board", "Helper", "Review the change");
  await prompted;
  const otherCaller = conversations.create("w1");

  await expect(conversations.stopStarted(otherCaller.id, "board", started.id)).rejects.toThrow("wasn't started by the board plugin from this conversation");
  await expect(conversations.stopStarted(callerId, "other", started.id)).rejects.toThrow("wasn't started by the other plugin from this conversation");
  expect(cancels()).toBe(0);
  expect(await Promise.race([replied.then(() => true), Bun.sleep(50).then(() => false)]), "the turn goes on").toBe(false);

  await conversations.stopStarted(callerId, "board", started.id);
  expect(cancels()).toBe(1);
  await replied;
  expect(replies.map(({ ended }) => ended)).toEqual(["stopped"]);
});

test("stopping one whose turn already ended, or an unknown conversation, resolves without effect", async () => {
  const { agent, cancels } = quickAgent();
  const { conversations, callerId, replied } = callerBesideHelper(agent);

  const started = conversations.startBeside(callerId, "board", "Helper", "Review the change");
  await replied;

  await conversations.stopStarted(callerId, "board", started.id);
  await conversations.stopStarted(callerId, "board", "no-such-conversation");

  expect(cancels()).toBe(0);
});

const QUESTION_CALL = "toolu_question";

/**
 * A conversation the plugin started whose turn waits on a canvas question, and whose agent, cancelled, reports the
 * question's tool call failed, as Claude Code does.
 */
async function startedWaitingOnQuestion() {
  let reportUpdate: (sessionId: string, update: SessionUpdate) => void = () => {};
  const { agent, prompted } = hangingAgent((sessionId) => reportUpdate(sessionId, { sessionUpdate: "tool_call_update", toolCallId: QUESTION_CALL, status: "failed" }));
  const { conversations, store, callerId, replied } = callerBesideHelper(agent);
  reportUpdate = (sessionId, update) => (conversations as unknown as { handleSessionUpdate: (notification: SessionNotification) => void }).handleSessionUpdate({ sessionId, update });
  const canvas = new CanvasService(store, new Hub(), conversations, new SystemNotifications(store, new Hub()), []);
  conversations.withdrawsQuestionsWith((conversationId) => canvas.withdrawWaitingAsks(conversationId));
  conversations.hearFinishedToolCallsWith((conversationId, toolCallId, ending) => canvas.toolCallFinished(conversationId, toolCallId, ending));
  const started = conversations.startBeside(callerId, "board", "Helper", "Review the change");
  await prompted;
  const question = canvas.openAsk(started.id, { question: "Which volume?", options: [{ label: "A" }, { label: "B" }] });
  void canvas.waitForAnswerDuringTurn(question, new AbortController().signal, null, QUESTION_CALL).catch(() => {});
  const questionStatus = () => store.findCanvasItem(question.id)?.status;
  return { conversations, callerId, startedId: started.id, replied, questionStatus };
}

test("stopping a conversation a plugin started takes back the question its turn waits on, as Stop does", async () => {
  const { conversations, callerId, startedId, replied, questionStatus } = await startedWaitingOnQuestion();

  await conversations.stopStarted(callerId, "board", startedId);
  await replied;

  expect(questionStatus()).toBe("cancelled");
});

test("any other stop of that turn, as a room's, takes back the question whose call the agent reports failed", async () => {
  const { conversations, startedId, replied, questionStatus } = await startedWaitingOnQuestion();

  await conversations.cancel(startedId);
  await replied;

  expect(questionStatus()).toBe("cancelled");
});

test("a host restart's stop of that turn leaves its question open, for the answer to carry the turn on", async () => {
  const { conversations, startedId, questionStatus } = await startedWaitingOnQuestion();

  expect(await conversations.prepareForRestart()).toEqual([startedId]);

  expect(questionStatus()).toBe("waiting");
});
