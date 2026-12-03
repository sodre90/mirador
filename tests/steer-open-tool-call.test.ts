import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ContentBlock, SessionNotification } from "@agentclientprotocol/sdk/unstable";
import { loadConfig } from "../host/config.ts";
import { agentProcessKey, ConversationService } from "../host/conversations.ts";
import { Hub } from "../host/hub.ts";
import { Store } from "../host/store.ts";
import { SystemNotifications } from "../host/system-notifications.ts";

const scratch = mkdtempSync(join(tmpdir(), "steer-open-tool-call-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const sessionId = "ses_steer";

/** A Claude conversation whose agent holds its turn open, and answers whether it can steer only when told to. */
function turnHeldOpen() {
  const store = new Store(":memory:");
  const project = join(scratch, `project-${crypto.randomUUID()}`);
  mkdirSync(project);
  store.saveProfile({ id: "p1", name: "p", harness: "claude", environment: "", prelaunch: "", model: null, mode: null, effort: null, bypassPermissions: false, askMode: "wait", color: null, pluginsOff: [], createdAt: 1 });
  store.insertWorkspace({ id: "w1", name: "p", path: project, defaultLaunch: { harness: "claude", profileId: "p1" }, createdAt: 1 });
  const conversations = new ConversationService(store, new Hub(), loadConfig({ MIRADOR_DATA_DIR: join(scratch, `data-${crypto.randomUUID()}`) }), {} as never, {} as never, {} as never, new SystemNotifications(store, new Hub()));
  const internals = conversations as unknown as {
    agentProcesses: Map<string, unknown>;
    sessions: { bind(conversationId: string, sessionId: string): void };
    runtime(conversationId: string): { running: boolean };
    handleSessionUpdate(notification: SessionNotification): void;
  };
  const conversation = conversations.create("w1", { harness: "claude", profileId: "p1" });
  store.updateConversation({ ...store.findConversation(conversation.id)!, acpSessionId: sessionId });
  const steered: ContentBlock[][] = [];
  const turnEnd = Promise.withResolvers<{ stopReason: string }>();
  const askedCanSteer = Promise.withResolvers<void>();
  const canSteer = Promise.withResolvers<boolean>();
  const agent = {
    prompt: () => turnEnd.promise,
    stopsSubagentsWhenSteered: () => false,
    canSteer: () => {
      askedCanSteer.resolve();
      return canSteer.promise;
    },
    steer: async (_sessionId: string, prompt: ContentBlock[]) => {
      steered.push(prompt);
      return "injected";
    },
    cancel: async () => turnEnd.resolve({ stopReason: "cancelled" }),
  };
  internals.agentProcesses.set(agentProcessKey({ id: "p1", harness: "claude" }, conversation, false), agent);
  internals.sessions.bind(conversation.id, sessionId);
  Object.assign(internals.runtime(conversation.id), { sessionId: Promise.resolve(sessionId), harness: agent });
  return {
    conversations,
    conversation,
    steered,
    running: () => internals.runtime(conversation.id).running,
    emit: (update: SessionNotification["update"]) => internals.handleSessionUpdate({ sessionId, update }),
    askedCanSteer: askedCanSteer.promise,
    answerCanSteer: canSteer.resolve,
    endTurn: () => turnEnd.resolve({ stopReason: "end_turn" }),
  };
}

async function until(condition: () => boolean, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("timed out waiting");
    await Bun.sleep(5);
  }
}

test("a queued message waits for a tool call the agent opened while it was made ready to join the turn, then joins", async () => {
  const { conversations, conversation, steered, running, emit, askedCanSteer, answerCanSteer, endTurn } = turnHeldOpen();
  const turn = conversations.send(conversation.id, "Fix the build");
  await until(running);

  await conversations.send(conversation.id, "and the docs");
  await askedCanSteer;
  emit({ sessionUpdate: "tool_call", toolCallId: "toolu_main", title: "Bash", kind: "execute", status: "pending" });
  answerCanSteer(true);
  await Bun.sleep(50);

  expect(steered).toEqual([]);
  expect(conversations.get(conversation.id).queuedMessages.map(({ text }) => text)).toEqual(["and the docs"]);

  emit({ sessionUpdate: "tool_call_update", toolCallId: "toolu_main", status: "completed" });
  await until(() => steered.length === 1);
  expect(conversations.get(conversation.id).queuedMessages).toEqual([]);
  endTurn();
  await turn;
});
