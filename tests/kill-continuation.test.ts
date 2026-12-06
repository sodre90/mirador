import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type * as acp from "@agentclientprotocol/sdk";
import { loadConfig } from "../host/config.ts";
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
    { mute: () => {} } as never,
    {} as never,
    {} as never,
    new SystemNotifications(store, new Hub()),
  );
  const internal = conversations as unknown as {
    agentProcesses: Map<string, unknown>;
    mcpServer: (conversationId: string) => { type: "http"; name: string; url: string; headers: [] };
    harnessFor: (conversation: { profileId: string | null }) => unknown;
    handleSessionUpdate: (notification: acp.SessionNotification) => void;
    forceCancel: (conversationId: string) => Promise<void>;
  };
  internal.mcpServer = () => ({ type: "http", name: "canvas", url: "http://127.0.0.1:1/mcp", headers: [] });

  let processNumber = 0;
  let sessionNumber = 0;
  const promptsBySession = new Map<string, string[]>();
  const activePrompts = new Map<string, RunningPrompt>();
  let holdNextPrompt = false;

  const makeProcess = () => {
    processNumber += 1;
    const myNumber = processNumber;
    const myInFlight = new Set<RunningPrompt>();
    const proc = {
      spec: { id: harness, label: harness, environment: {} },
      start: async () => ({ agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} } } }),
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
          update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `Working on: ${text}` } },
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
