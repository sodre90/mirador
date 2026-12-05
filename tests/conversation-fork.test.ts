import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../host/config.ts";
import { ConversationService } from "../host/conversations.ts";
import { Hub } from "../host/hub.ts";
import { SystemNotifications } from "../host/system-notifications.ts";
import { Store } from "../host/store.ts";
import type { Conversation, HarnessId } from "../shared/model.ts";

const scratch = mkdtempSync(join(tmpdir(), "conversation-fork-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const profileOn = (id: string, harness: HarnessId) =>
  ({ id, name: id, harness, environment: "", prelaunch: "", model: null, mode: null, effort: null, bypassPermissions: false, askMode: "wait", color: null, pluginsOff: [] as string[], createdAt: 1 }) as const;

const textOf = (prompt: { type: string; text?: string }[]) => prompt.map(({ text }) => text ?? "").join("");

/** Stands in for the profile's agent process, keeping what the host asked of it; it answers a /compact once told how it ended. */
function agentThatForks({ canFork }: { canFork: boolean }) {
  const forked: string[] = [];
  const loaded: string[] = [];
  const prompted: string[] = [];
  const cancelled: string[] = [];
  let endSummary = (_stopReason: string) => {};
  const agent = {
    spec: { label: "opencode" },
    start: async () => ({ agentCapabilities: { loadSession: true, sessionCapabilities: canFork ? { fork: {} } : {} } }),
    forkSession: async ({ sessionId }: { sessionId: string }) => {
      forked.push(sessionId);
      return { sessionId: `fork-of-${sessionId}` };
    },
    loadSession: async ({ sessionId }: { sessionId: string }) => {
      loaded.push(sessionId);
      return { configOptions: [] };
    },
    closeSession: async () => {},
    prompt: async (_sessionId: string, prompt: { type: string; text?: string }[]) => {
      const text = textOf(prompt);
      prompted.push(text);
      if (!text.startsWith("/compact")) return { stopReason: "end_turn" };
      return { stopReason: await new Promise<string>((resolve) => (endSummary = resolve)) };
    },
    cancel: async (sessionId: string) => {
      cancelled.push(sessionId);
      endSummary("cancelled");
    },
  };
  return { agent, forked, loaded, prompted, cancelled, answerSummary: (stopReason = "end_turn") => endSummary(stopReason) };
}

function hostWithAConversationOnOpencode({ canFork = true } = {}) {
  const store = new Store(":memory:");
  const project = join(scratch, `project-${crypto.randomUUID()}`);
  mkdirSync(project);
  store.saveProfile(profileOn("opencode-profile", "opencode"));
  store.saveProfile(profileOn("other-opencode-profile", "opencode"));
  store.insertWorkspace({ id: "w1", name: "p", path: project, defaultLaunch: { harness: "opencode", profileId: "other-opencode-profile" }, createdAt: 1 });
  const config = loadConfig({ MIRADOR_DATA_DIR: join(scratch, `data-${crypto.randomUUID()}`) });
  const conversations = new ConversationService(store, new Hub(), config, {} as never, {} as never, {} as never, new SystemNotifications(store, new Hub()));
  const fake = agentThatForks({ canFork });
  (conversations as unknown as { agentProcesses: Map<string, unknown> }).agentProcesses.set("opencode-profile", fake.agent);
  const original = conversations.create("w1", { harness: "opencode", profileId: "opencode-profile" });
  return { store, conversations, original, ...fake };
}

/** The session holds a finished turn, as the agent keeps it. */
function withAFinishedTurn(store: Store, conversation: Conversation, changes: Partial<Conversation> = {}) {
  store.updateConversation({ ...conversation, acpSessionId: "original-session", ...changes });
  store.appendEvent(conversation.id, { type: "user-message", text: "hello" });
  store.appendEvent(conversation.id, { type: "turn-end", stopReason: "end_turn" });
}

/** The agent last said it has a /compact, taking words after it where `hint` is given. */
function offeringCompact(store: Store, conversation: Conversation, hint?: string) {
  const compact = { name: "compact", description: "Free up context by summarizing the conversation so far", ...(hint && { input: { hint } }) };
  store.appendEvent(conversation.id, { type: "acp", update: { sessionUpdate: "available_commands_update", availableCommands: [compact] } });
}

async function until(condition: () => boolean) {
  for (let tries = 0; tries < 500 && !condition(); tries++) await Bun.sleep(10);
}

async function openedOrFailed(conversations: ConversationService, conversationId: string) {
  const isDone = () => {
    const { acpSessionId, status } = conversations.get(conversationId);
    return status === "error" || (acpSessionId !== null && status === "idle");
  };
  for (let tries = 0; tries < 100 && !isDone(); tries++) await Bun.sleep(10);
  return conversations.get(conversationId);
}

test("forking a conversation copies its agent session into a new conversation on the same profile and leaves the original alone", async () => {
  const { store, conversations, original, forked, loaded } = hostWithAConversationOnOpencode();
  withAFinishedTurn(store, original, { title: "Plan the trip" });
  expect(conversations.canFork(original.id)).toBe(true);

  const fork = conversations.fork(original.id);

  expect(fork).toMatchObject({ workspaceId: "w1", harness: "opencode", profileId: "opencode-profile", title: "Fork: Plan the trip" });
  expect((await openedOrFailed(conversations, fork.id)).acpSessionId).toBe("fork-of-original-session");
  expect(forked).toEqual(["original-session"]);
  expect(loaded).toEqual(["fork-of-original-session"]);
  expect(store.findConversation(original.id)).toMatchObject({ acpSessionId: "original-session", title: "Plan the trip" });
});

test("a fork goes on with the plugins its original had loaded, as its copy of the session says it did", () => {
  const { store, conversations, original } = hostWithAConversationOnOpencode();
  withAFinishedTurn(store, original, { title: "Plan the trip" });
  store.savePluginLoaded(original.id, "race");
  expect(store.loadedPlugins(conversations.fork(original.id).id)).toEqual(["race"]);
});

test("a fork keeps which conversation it came from and that one's title then, through the original's deletion", async () => {
  const { store, conversations, original } = hostWithAConversationOnOpencode();
  withAFinishedTurn(store, original, { title: "Plan the trip" });

  const fork = conversations.fork(original.id, undefined, { title: "Book the hotels" });
  await openedOrFailed(conversations, fork.id);
  store.deleteConversation(original.id);

  expect(fork.forkOf).toEqual({ conversationId: original.id, title: "Plan the trip" });
  expect(store.findConversation(fork.id)?.forkOf).toEqual({ conversationId: original.id, title: "Plan the trip" });
});

test("a fork keeps a title the user gave the conversation safe from its agent's renaming, as the original does", async () => {
  const renamedByItsAgent = async (titleSetByUser: boolean) => {
    const { store, conversations, original } = hostWithAConversationOnOpencode();
    withAFinishedTurn(store, original, { title: "Plan the trip", titleSetByUser });
    const fork = await openedOrFailed(conversations, conversations.fork(original.id).id);
    const update = { sessionUpdate: "session_info_update", title: "json" };
    (conversations as unknown as { handleSessionUpdate(notification: unknown): void }).handleSessionUpdate({ sessionId: fork.acpSessionId, update });
    return conversations.get(fork.id);
  };

  expect(await renamedByItsAgent(true)).toMatchObject({ title: "Fork: Plan the trip", titleSetByUser: true });
  expect((await renamedByItsAgent(false)).title, "a title the agent gave stays the agent's to change").not.toBe("Fork: Plan the trip");
});

test("a conversation whose agent has no session, or one it has not worked in yet, has nothing to fork", () => {
  const { store, conversations, original } = hostWithAConversationOnOpencode();
  const nothingToFork = "This conversation has no agent session to fork yet. Send it a message first.";

  expect(conversations.canFork(original.id)).toBe(false);
  expect(() => conversations.fork(original.id)).toThrow(nothingToFork);
  store.updateConversation({ ...original, acpSessionId: "started-but-empty" });
  expect(conversations.canFork(original.id)).toBe(false);
  expect(() => conversations.fork(original.id)).toThrow(nothingToFork);
  expect(store.listConversations()).toHaveLength(1);
});

test("forking on an agent that cannot fork sessions says so in the new conversation", async () => {
  const { store, conversations, original, forked } = hostWithAConversationOnOpencode({ canFork: false });
  withAFinishedTurn(store, original);

  const fork = await openedOrFailed(conversations, conversations.fork(original.id).id);

  expect(fork).toMatchObject({ status: "error", statusDetail: "opencode cannot fork sessions." });
  expect(forked).toEqual([]);
});

test("a fork the user names takes that name, which its agent's renaming leaves alone, and a blank one keeps the usual name", async () => {
  const { store, conversations, original } = hostWithAConversationOnOpencode();
  withAFinishedTurn(store, original, { title: "Plan the trip" });

  const named = await openedOrFailed(conversations, conversations.fork(original.id, undefined, { title: "  Book the hotels " }).id);
  const update = { sessionUpdate: "session_info_update", title: "json" };
  (conversations as unknown as { handleSessionUpdate(notification: unknown): void }).handleSessionUpdate({ sessionId: named.acpSessionId, update });

  expect(conversations.get(named.id)).toMatchObject({ title: "Book the hotels", titleSetByUser: true });
  expect(conversations.fork(original.id, undefined, { title: "  " })).toMatchObject({ title: "Fork: Plan the trip" });
});

test("a fork that starts from a summary sends its agent /compact with the focus once its session is open, and a message sent meanwhile waits for it", async () => {
  const { store, conversations, original, prompted, answerSummary } = hostWithAConversationOnOpencode();
  withAFinishedTurn(store, original);
  offeringCompact(store, original, "<optional custom summarization instructions>");

  const fork = conversations.fork(original.id, undefined, { summary: { focus: "the hotel bookings" } });
  await conversations.send(fork.id, "Book the first one");

  expect(conversations.get(fork.id).queuedMessages.map(({ text }) => text)).toEqual(["Book the first one"]);
  await until(() => prompted.length === 1);
  expect(prompted).toEqual(["/compact the hotel bookings"]);
  expect(conversations.get(fork.id)).toMatchObject({ busyWith: "summarizing" });
  await Bun.sleep(50);
  expect(prompted).toHaveLength(1);

  answerSummary();
  await until(() => prompted.length === 2);
  expect(prompted[1]!.split("\n").at(-1)).toBe("Book the first one");
  expect(conversations.get(fork.id).busyWith).not.toBe("summarizing");
  expect(store.listEvents(fork.id).filter(({ event }) => event.type === "error")).toEqual([]);
});

test("a summary the agent doesn't finish says so in the fork, which goes on with the whole conversation", async () => {
  const { store, conversations, original, prompted, answerSummary } = hostWithAConversationOnOpencode();
  withAFinishedTurn(store, original);
  offeringCompact(store, original);

  const fork = conversations.fork(original.id, undefined, { summary: { focus: "ignored without words after /compact" } });
  await until(() => prompted.length === 1);
  expect(prompted).toEqual(["/compact"]);
  answerSummary("refusal");

  const failed = () => store.listEvents(fork.id).flatMap(({ event }) => (event.type === "error" ? [event.problem] : []));
  await until(() => failed().length > 0);
  expect(failed()).toEqual([{ code: "fork-summary-failed" }]);
  expect(conversations.get(fork.id)).toMatchObject({ status: "idle" });
});

test("Stop while the fork sums up the conversation stops the summary without calling it failed", async () => {
  const { store, conversations, original, prompted, cancelled } = hostWithAConversationOnOpencode();
  withAFinishedTurn(store, original);
  offeringCompact(store, original);

  const fork = conversations.fork(original.id, undefined, { summary: { focus: "" } });
  await until(() => prompted.length === 1);
  await conversations.cancel(fork.id);

  expect(cancelled).toEqual(["fork-of-original-session"]);
  await until(() => conversations.get(fork.id).status === "idle");
  expect(conversations.get(fork.id).busyWith).toBeUndefined();
  expect(store.listEvents(fork.id).filter(({ event }) => event.type === "error")).toEqual([]);
});

test("a conversation whose agent offers no /compact can't be forked from a summary", () => {
  const { store, conversations, original } = hostWithAConversationOnOpencode();
  withAFinishedTurn(store, original);

  expect(() => conversations.fork(original.id, undefined, { summary: { focus: "" } })).toThrow("This conversation's agent offers no /compact, so a fork of it can't start from a summary.");
  expect(store.listConversations()).toHaveLength(1);
});
