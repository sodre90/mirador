import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../host/config.ts";
import { ConversationService } from "../host/conversations.ts";
import { Hub } from "../host/hub.ts";
import { SystemNotifications } from "../host/system-notifications.ts";
import { Store } from "../host/store.ts";
import type { HarnessId } from "../shared/model.ts";
import { storeWithConversation } from "./canvas-plugin-host.ts";

const scratch = mkdtempSync(join(tmpdir(), "conversation-create-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const profileOn = (id: string, harness: HarnessId) =>
  ({ id, name: id, harness, environment: "", prelaunch: "", model: null, mode: null, effort: null, bypassPermissions: false, askMode: "wait", color: null, pluginsOff: [] as string[], createdAt: 1 }) as const;

function hostWithAWorkspaceOnClaude() {
  const store = new Store(":memory:");
  store.saveProfile(profileOn("claude-profile", "claude"));
  store.saveProfile(profileOn("opencode-profile", "opencode"));
  store.insertWorkspace({ id: "w1", name: "p", path: join(scratch, "project"), defaultLaunch: { harness: "claude", profileId: "claude-profile" }, createdAt: 1 });
  const config = loadConfig({ MIRADOR_DATA_DIR: join(scratch, `data-${crypto.randomUUID()}`) });
  return { store, conversations: new ConversationService(store, new Hub(), config, {} as never, {} as never, {} as never, new SystemNotifications(store, new Hub())) };
}

test("a conversation asked for without an agent starts on the workspace's default as the host has it, just changed too", () => {
  const { store, conversations } = hostWithAWorkspaceOnClaude();
  store.setWorkspaceDefaultLaunch("w1", { harness: "opencode", profileId: "opencode-profile" });

  const conversation = conversations.create("w1");

  expect(conversation).toMatchObject({ harness: "opencode", profileId: "opencode-profile" });
});

test("a conversation asked for on an agent starts on that one", () => {
  const { conversations } = hostWithAWorkspaceOnClaude();

  expect(conversations.create("w1", { harness: "opencode", profileId: "opencode-profile" })).toMatchObject({ harness: "opencode" });
});

test("a conversation asked for in a workspace that is gone says so", () => {
  const { conversations } = hostWithAWorkspaceOnClaude();

  expect(() => conversations.create("gone")).toThrow("The workspace no longer exists.");
});

test("when worktree or session open fails, initial prompt is not run and status remains error", async () => {
  const { conversations } = hostWithAWorkspaceOnClaude();
  (conversations as any).worktrees = { isMade: async () => false, make: () => Promise.reject(new Error("Setup failed")) };
  const worktree = { id: "wt1", root: join(scratch, "wt1"), folder: join(scratch, "wt1"), branch: "mirador/wt1" };
  const created = conversations.create("w1", undefined, "Initial prompt", undefined, {}, worktree);
  await Bun.sleep(10);
  expect((conversations as any).runtime(created.id).turn).toBeUndefined();
  expect(conversations.get(created.id).status).toBe("error");
});

const worktreeAt = (id: string) => ({ id, root: join(scratch, id), folder: join(scratch, id), branch: `mirador/${id}` });

test("a workspace loses the uncommitted files of each of its worktrees once, though a fork works in the same one", async () => {
  const { conversations } = hostWithAWorkspaceOnClaude();
  const shared = worktreeAt("shared");
  const own = worktreeAt("own");
  (conversations as any).worktrees = { isMade: async () => true, uncommittedFiles: async ({ id }: { id: string }) => (id === "shared" ? 3 : 2) };
  conversations.create("w1", undefined, undefined, undefined, {}, shared);
  conversations.create("w1", undefined, undefined, undefined, {}, shared);
  conversations.create("w1", undefined, undefined, undefined, {}, own);

  expect(await conversations.uncommittedFilesLostInWorkspace("w1")).toBe(5);
});

test("a workspace whose conversations work in its project folder loses no uncommitted files", async () => {
  const { conversations } = hostWithAWorkspaceOnClaude();
  conversations.create("w1");

  expect(await conversations.uncommittedFilesLostInWorkspace("w1")).toBe(0);
});

test("a conversation loses its worktree's uncommitted files though a task it handed over works there, for the task closes with it", async () => {
  const { store, conversations } = hostWithAWorkspaceOnClaude();
  const shared = worktreeAt("shared");
  (conversations as any).worktrees = { isMade: async () => true, uncommittedFiles: async () => 2 };
  const caller = conversations.create("w1", undefined, undefined, undefined, {}, shared);
  const task = conversations.create("w1", undefined, undefined, undefined, {}, shared);
  store.recordStartedBy(task.id, { conversationId: caller.id, plugin: "board" });

  expect(await conversations.uncommittedFilesLostWith(caller.id)).toBe(2);
});

test("a conversation loses no uncommitted files while a fork works in its worktree too", async () => {
  const { conversations } = hostWithAWorkspaceOnClaude();
  const shared = worktreeAt("shared");
  (conversations as any).worktrees = { isMade: async () => true, uncommittedFiles: async () => 2 };
  const own = conversations.create("w1", undefined, undefined, undefined, {}, shared);
  conversations.create("w1", undefined, undefined, undefined, {}, shared);

  expect(await conversations.uncommittedFilesLostWith(own.id)).toBe(0);
});

test("a conversation with no worktree of its own still loses a delegated task's uncommitted files in the task's own worktree", async () => {
  const { store, conversations } = hostWithAWorkspaceOnClaude();
  (conversations as any).worktrees = { isMade: async () => true, uncommittedFiles: async ({ id }: { id: string }) => (id === "task" ? 3 : 0) };
  const caller = conversations.create("w1");
  const task = conversations.create("w1", undefined, undefined, undefined, {}, worktreeAt("task"));
  store.recordStartedBy(task.id, { conversationId: caller.id, plugin: "race" });

  expect(await conversations.uncommittedFilesLostWith(caller.id)).toBe(3);
  expect((await conversations.worktreesLostWith(caller.id)).map(({ worktree }) => worktree.branch)).toEqual(["mirador/task"]);
});

test("a delegated task's own worktree stays while a fork works in it too", async () => {
  const { store, conversations } = hostWithAWorkspaceOnClaude();
  (conversations as any).worktrees = { isMade: async () => true, uncommittedFiles: async () => 3 };
  const caller = conversations.create("w1");
  const task = conversations.create("w1", undefined, undefined, undefined, {}, worktreeAt("task"));
  store.recordStartedBy(task.id, { conversationId: caller.id, plugin: "race" });
  conversations.create("w1", undefined, undefined, undefined, {}, worktreeAt("task"));

  expect(await conversations.uncommittedFilesLostWith(caller.id)).toBe(0);
});

test("conversations deleted together lose a worktree only they work in once, which neither loses alone", async () => {
  const { conversations } = hostWithAWorkspaceOnClaude();
  (conversations as any).worktrees = { isMade: async () => true, uncommittedFiles: async ({ id }: { id: string }) => (id === "shared" ? 3 : 2) };
  const first = conversations.create("w1", undefined, undefined, undefined, {}, worktreeAt("shared"));
  const fork = conversations.create("w1", undefined, undefined, undefined, {}, worktreeAt("shared"));
  const own = conversations.create("w1", undefined, undefined, undefined, {}, worktreeAt("own"));

  expect(await conversations.uncommittedFilesLostWith(first.id)).toBe(0);
  expect(await conversations.uncommittedFilesLostWith(first.id, fork.id)).toBe(3);
  expect((await conversations.worktreesLostWith(first.id, fork.id, own.id)).map(({ worktree }) => worktree.branch)).toEqual(["mirador/shared", "mirador/own"]);
  expect(await conversations.uncommittedFilesLostWith(first.id, fork.id, own.id)).toBe(5);
});

/** A new conversation is starting until its agent session opens, which none does here: this one counts as opened. */
function createdAndOpened(conversations: ConversationService) {
  const conversation = conversations.create("w1");
  (conversations as any).statusOverrides.set(conversation.id, { status: "idle" });
  return conversation;
}

test("conversations deleted together leave out those gone, at work, waiting for the user or with a reminder, and take failed ones", () => {
  const { conversations } = hostWithAWorkspaceOnClaude();
  const resting = createdAndOpened(conversations);
  const failed = createdAndOpened(conversations);
  const working = createdAndOpened(conversations);
  const finished = createdAndOpened(conversations);
  const reminded = createdAndOpened(conversations);
  (conversations as any).statusOverrides.set(failed.id, { status: "error" });
  (conversations as any).statusOverrides.set(working.id, { status: "running" });
  (conversations as any).unseenTurnEnds.set(finished.id, "finished");
  (conversations as any).store.setReminder(reminded.id, { at: Date.now() + 60_000, mode: "keep" });

  expect(conversations.stillResting([resting.id, failed.id, working.id, finished.id, reminded.id, "gone"])).toEqual([resting.id, failed.id]);
});

test("conversations deleted together leave out one whose agent's background task still runs, which deleting it would stop, but not one whose task ended", () => {
  const { conversations } = hostWithAWorkspaceOnClaude();
  const withTaskRunning = createdAndOpened(conversations);
  const withTaskEnded = createdAndOpened(conversations);
  const asyncTasks = (conversations as any).asyncTasks;
  const spawned = (asyncTaskId: string) => ({ sessionUpdate: "async_task_spawned", asyncTaskId, name: "sleep", taskType: "shell", description: "sleep 30", showInTranscript: false, canStop: true });
  asyncTasks.apply(withTaskRunning.id, spawned("running"));
  asyncTasks.apply(withTaskEnded.id, spawned("ended"));
  asyncTasks.apply(withTaskEnded.id, { sessionUpdate: "async_task_state_update", asyncTaskId: "ended", state: "completed" });

  expect(conversations.stillResting([withTaskRunning.id, withTaskEnded.id])).toEqual([withTaskEnded.id]);
});

test("conversations deleted together leave out a favourite, which the user marked to keep, and one whose task is a favourite", () => {
  const { conversations } = hostWithAWorkspaceOnClaude();
  const resting = createdAndOpened(conversations);
  const favourite = createdAndOpened(conversations);
  const delegating = createdAndOpened(conversations);
  const favouriteTask = createdAndOpened(conversations);
  (conversations as any).store.recordStartedBy(favouriteTask.id, { conversationId: delegating.id, plugin: "delegate" });
  conversations.setFavourite(favourite.id, true);
  conversations.setFavourite(favouriteTask.id, true);

  expect(conversations.stillResting([resting.id, favourite.id, delegating.id])).toEqual([resting.id]);
});

test("conversations deleted together leave out one whose task works, or that waits on a job or runs in a terminal, as deleting it would stop them", () => {
  const { conversations } = hostWithAWorkspaceOnClaude();
  const delegating = createdAndOpened(conversations);
  const task = createdAndOpened(conversations);
  const restingCaller = createdAndOpened(conversations);
  const restingTask = createdAndOpened(conversations);
  const inTerminal = createdAndOpened(conversations);
  const store = (conversations as any).store;
  store.recordStartedBy(task.id, { conversationId: delegating.id, plugin: "delegate" });
  store.recordStartedBy(restingTask.id, { conversationId: restingCaller.id, plugin: "delegate" });
  (conversations as any).statusOverrides.set(task.id, { status: "running" });
  (conversations as any).terminalActivity.set(inTerminal.id, "idle");

  expect(conversations.stillResting([delegating.id, restingCaller.id, inTerminal.id])).toEqual([restingCaller.id]);
});

function hostWithAWorktreeConversation(uncommittedFiles: number) {
  const store = storeWithConversation();
  const worktree = worktreeAt("wt1");
  const { position: _, ...conversation } = store.findConversation("c1")!;
  store.insertConversation({ ...conversation, id: "c2", worktree });
  store.saveOpenApp("c2", "w1", "wt1", "counter", "counter.json");
  store.saveAppStorageItem("wt1", "counter", "zoom", "2");
  const config = loadConfig({ MIRADOR_DATA_DIR: join(scratch, `data-${crypto.randomUUID()}`) });
  const files = { deleteConversation: () => {} };
  const conversations = new ConversationService(store, new Hub(), config, {} as never, files as never, files as never, new SystemNotifications(store, new Hub()));
  const forgotten: string[] = [];
  conversations.hearWorktreeRemovalsWith((folderId) => forgotten.push(folderId));
  (conversations as any).worktrees = { remove: async () => {}, uncommittedFiles: async () => uncommittedFiles };
  (conversations as any).checkpoints = { forget: async () => {} };
  return { store, conversations, forgotten };
}

test("removing a worktree forgets its app state and tells the apps that keep its documents", async () => {
  const { store, conversations, forgotten } = hostWithAWorktreeConversation(0);

  conversations.delete("c2");
  await Bun.sleep(10);

  expect(forgotten).toEqual(["wt1"]);
  expect(store.listOpenApps()).toEqual([]);
  expect(store.appStorage("wt1", "counter")).toEqual({});
});

test("keeps a worktree's app state when uncommitted files keep the worktree", async () => {
  const { store, conversations, forgotten } = hostWithAWorktreeConversation(3);

  conversations.delete("c2", { keepsUncommittedWork: true });
  await Bun.sleep(10);

  expect(forgotten).toEqual([]);
  expect(store.listOpenApps()).toEqual([]);
  expect(store.appStorage("wt1", "counter")).toEqual({ zoom: "2" });
});

test("a conversation deleted takes away what its sandbox asks you about its connections", () => {
  const store = storeWithConversation();
  const config = loadConfig({ MIRADOR_DATA_DIR: join(scratch, `data-${crypto.randomUUID()}`) });
  const files = { deleteConversation: () => {} };
  const conversations = new ConversationService(store, new Hub(), config, {} as never, files as never, files as never, new SystemNotifications(store, new Hub()));
  const left: string[][] = [];
  conversations.followsNetworkAsksOf({ conversationsAsking: () => new Set(), conversationsLeft: (conversationIds) => void left.push(conversationIds) });

  conversations.delete("c1");

  expect(left).toEqual([["c1"]]);
});
