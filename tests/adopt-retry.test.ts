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

const scratch = realpathSync.native(mkdtempSync(join(tmpdir(), "adopt-retry-")));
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

interface FakeHarnessOptions {
  harness: HarnessId;
  onLoad: (sessionId: string, emit: (notification: acp.SessionNotification) => void) => Promise<acp.LoadSessionResponse>;
  onFork?: (sessionId: string) => Promise<{ sessionId: string }>;
}

function setupService(store: Store, dataDir: string, options: FakeHarnessOptions) {
  const conversations = new ConversationService(
    store,
    new Hub(),
    loadConfig({ MIRADOR_DATA_DIR: dataDir }),
    { mute: () => {} } as never,
    {} as never,
    {} as never,
    new SystemNotifications(store, new Hub()),
  );
  const calls = { load: [] as string[], fork: [] as string[], newSession: 0, prompts: [] as { sessionId: string; text: string }[] };
  const internal = conversations as unknown as {
    agentProcesses: Map<string, unknown>;
    handleSessionUpdate: (notification: acp.SessionNotification) => void;
    mcpServer: (conversationId: string) => { type: "http"; name: string; url: string; headers: [] };
  };
  internal.mcpServer = () => ({ type: "http", name: "canvas", url: "http://127.0.0.1:1/mcp", headers: [] });
  const fakeHarness = {
    spec: { id: options.harness, label: options.harness, environment: {} },
    start: async () => ({
      agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {}, fork: {} } },
    }),
    loadSession: async ({ sessionId }: { sessionId: string }) => {
      calls.load.push(sessionId);
      return options.onLoad(sessionId, (notification) => internal.handleSessionUpdate(notification));
    },
    forkSession: async ({ sessionId }: { sessionId: string }) => {
      calls.fork.push(sessionId);
      return options.onFork ? options.onFork(sessionId) : { sessionId: `${sessionId}-fork` };
    },
    newSession: async () => {
      calls.newSession += 1;
      return { sessionId: `fresh-${calls.newSession}`, configOptions: [] };
    },
    resumeSession: async ({ sessionId }: { sessionId: string }) => ({ sessionId, configOptions: [] }),
    prompt: async (sessionId: string, prompt: acp.ContentBlock[]) => {
      const text = prompt.map((block) => (block.type === "text" ? block.text : "")).join("");
      calls.prompts.push({ sessionId, text });
      return { stopReason: "end_turn" as const };
    },
    closeSession: async () => {},
    stop: async () => {},
  };
  return {
    conversations,
    calls,
    attachToProfile: (profileId: string) => internal.agentProcesses.set(profileId, fakeHarness),
  };
}

const replayChunk = (sessionId: string, text: string): acp.SessionNotification => ({
  sessionId,
  update: { sessionUpdate: "user_message_chunk", content: { type: "text", text } },
});

async function waitFor<T>(read: () => T, check: (value: T) => boolean) {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const value = read();
    if (check(value)) return value;
    await Bun.sleep(10);
  }
  throw new Error("Timed out waiting for condition");
}

test("a failed Continue retries loading the adopted session instead of silently starting a fresh one, and drops partial replay from the failed attempt", async () => {
  const project = join(scratch, "proj-claude");
  const dataDir = join(scratch, "data-claude");
  mkdirSync(project, { recursive: true });
  mkdirSync(dataDir, { recursive: true });
  const store = new Store(":memory:");
  store.saveProfile(profileOf("p1", "claude"));
  store.insertWorkspace({ id: "w1", name: "app", path: project, defaultLaunch: { harness: "claude", profileId: "p1" }, createdAt: 1 });

  let failLoad = true;
  const { conversations, calls, attachToProfile } = setupService(store, dataDir, {
    harness: "claude",
    onLoad: async (sessionId, emit) => {
      emit(replayChunk(sessionId, "Earlier from terminal"));
      if (failLoad) throw new Error("session file locked");
      return { configOptions: [] };
    },
  });
  attachToProfile("p1");

  const adopted = await conversations.adopt("w1", { harness: "claude", profileId: "p1" }, { sessionId: "ext-1", title: "From terminal" }, "continue");
  await waitFor(() => conversations.get(adopted.id).status, (status) => status === "error");
  expect(calls.load).toEqual(["ext-1"]);
  expect(calls.newSession).toBe(0);
  expect(store.pendingAdoptionOf(adopted.id)?.sessionId).toBe("ext-1");
  expect(store.listEvents(adopted.id)).toEqual([]);

  // While loadSession still fails, sending a message tries loadSession once and never falls back to newSession.
  await conversations.prompt(adopted.id, "First try while still locked");
  expect(calls.load).toEqual(["ext-1", "ext-1"]);
  expect(calls.newSession).toBe(0);
  expect(calls.prompts).toEqual([]);
  expect(store.pendingAdoptionOf(adopted.id)?.sessionId).toBe("ext-1");

  // Once the underlying problem clears, the next message replays history before the message and prompts the adopted session.
  failLoad = false;
  await conversations.prompt(adopted.id, "Now it works");
  expect(calls.load).toEqual(["ext-1", "ext-1", "ext-1"]);
  expect(calls.newSession).toBe(0);
  expect(store.pendingAdoptionOf(adopted.id)).toBeNull();
  expect(conversations.get(adopted.id).acpSessionId).toBe("ext-1");
  expect(calls.prompts).toEqual([{ sessionId: "ext-1", text: "Now it works" }]);

  const texts = store
    .listEvents(adopted.id)
    .flatMap(({ event }) => {
      if (event.type === "user-message") return [`user:${event.text}`];
      if (event.type === "acp" && event.update.sessionUpdate === "user_message_chunk" && event.update.content.type === "text") {
        return [`replay:${event.update.content.text}`];
      }
      return [];
    });
  expect(texts).toEqual(["user:First try while still locked", "replay:Earlier from terminal", "user:Now it works"]);
});

test("a failed Continue (such as a held Codex session) survives a host restart and replays ahead of the next message", async () => {
  const project = join(scratch, "proj-codex");
  const dataDir = join(scratch, "data-codex");
  mkdirSync(project, { recursive: true });
  mkdirSync(dataDir, { recursive: true });
  const store = new Store(":memory:");
  store.saveProfile(profileOf("p-codex", "codex"));
  store.insertWorkspace({ id: "w-codex", name: "app", path: project, defaultLaunch: { harness: "codex", profileId: "p-codex" }, createdAt: 1 });

  const firstHost = setupService(store, dataDir, {
    harness: "codex",
    onLoad: async () => {
      throw new Error("thread_active_writer");
    },
  });
  firstHost.attachToProfile("p-codex");

  const adopted = await firstHost.conversations.adopt("w-codex", { harness: "codex", profileId: "p-codex" }, { sessionId: "codex-held-1", title: "Held" }, "continue");
  await waitFor(() => firstHost.conversations.get(adopted.id).status, (status) => status === "error");
  expect(firstHost.conversations.get(adopted.id).statusProblem).toEqual({ code: "codex-session-held" });
  expect(store.pendingAdoptionOf(adopted.id)?.sessionId).toBe("codex-held-1");
  // Cannot open the same held session a second time while its adoption is pending.
  await expect(
    firstHost.conversations.adopt("w-codex", { harness: "codex", profileId: "p-codex" }, { sessionId: "codex-held-1", title: "Held" }, "continue"),
  ).rejects.toMatchObject({ problem: { code: "session-already-open" } });

  // Simulate a full host restart: brand new ConversationService backed by the same Store.
  const secondHost = setupService(store, dataDir, {
    harness: "codex",
    onLoad: async (sessionId, emit) => {
      emit(replayChunk(sessionId, "Before restart"));
      return { configOptions: [] };
    },
  });
  secondHost.attachToProfile("p-codex");

  await secondHost.conversations.prompt(adopted.id, "After restart");
  expect(secondHost.calls.load).toEqual(["codex-held-1"]);
  expect(secondHost.calls.newSession).toBe(0);
  expect(secondHost.calls.prompts).toEqual([{ sessionId: "codex-held-1", text: "After restart" }]);
  expect(store.pendingAdoptionOf(adopted.id)).toBeNull();
  const texts = store.listEvents(adopted.id).flatMap(({ event }) => {
    if (event.type === "user-message") return [`user:${event.text}`];
    if (event.type === "acp" && event.update.sessionUpdate === "user_message_chunk" && event.update.content.type === "text") {
      return [`replay:${event.update.content.text}`];
    }
    return [];
  });
  expect(texts).toEqual(["replay:Before restart", "user:After restart"]);
});

test("a failed Fork after forkSession succeeded retries loadSession on the forked id without forking a second copy, and /clear lets the user start fresh", async () => {
  const project = join(scratch, "proj-fork");
  const dataDir = join(scratch, "data-fork");
  mkdirSync(project, { recursive: true });
  mkdirSync(dataDir, { recursive: true });
  const store = new Store(":memory:");
  store.saveProfile(profileOf("p-fork", "claude"));
  store.insertWorkspace({ id: "w-fork", name: "app", path: project, defaultLaunch: { harness: "claude", profileId: "p-fork" }, createdAt: 1 });

  let failLoad = true;
  const { conversations, calls, attachToProfile } = setupService(store, dataDir, {
    harness: "claude",
    onFork: async () => ({ sessionId: "forked-once" }),
    onLoad: async (sessionId, emit) => {
      if (failLoad) throw new Error("transient load failure");
      emit(replayChunk(sessionId, "Forked history"));
      return { configOptions: [] };
    },
  });
  attachToProfile("p-fork");

  const forked = await conversations.adopt("w-fork", { harness: "claude", profileId: "p-fork" }, { sessionId: "orig-1", title: "Original" }, "fork");
  await waitFor(() => conversations.get(forked.id).status, (status) => status === "error");
  expect(calls.fork).toEqual(["orig-1"]);
  expect(calls.load).toEqual(["forked-once"]);
  expect(store.pendingAdoptionOf(forked.id)).toMatchObject({ sessionId: "forked-once", mode: "continue" });

  failLoad = false;
  await conversations.prompt(forked.id, "Go on in fork");
  expect(calls.fork).toEqual(["orig-1"]);
  expect(calls.load).toEqual(["forked-once", "forked-once"]);
  expect(calls.newSession).toBe(0);
  expect(calls.prompts).toEqual([{ sessionId: "forked-once", text: "Go on in fork" }]);

  // A separate failed Continue can still be explicitly abandoned with /clear.
  failLoad = true;
  const abandoned = await conversations.adopt("w-fork", { harness: "claude", profileId: "p-fork" }, { sessionId: "broken-1", title: "Broken" }, "continue");
  await waitFor(() => conversations.get(abandoned.id).status, (status) => status === "error");
  expect(store.pendingAdoptionOf(abandoned.id)?.sessionId).toBe("broken-1");

  await conversations.prompt(abandoned.id, "/clear");
  expect(store.pendingAdoptionOf(abandoned.id)).toBeNull();
  expect(calls.newSession).toBe(1);
});
