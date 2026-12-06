import { afterAll, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import { loadConfig } from "../host/config.ts";
import { ConversationService } from "../host/conversations.ts";
import { Hub } from "../host/hub.ts";
import { Store } from "../host/store.ts";
import { SystemNotifications } from "../host/system-notifications.ts";
import { isInWorktreesDirectory, Worktrees } from "../host/worktrees.ts";
import type { Profile } from "../shared/model.ts";

const scratch = realpathSync.native(mkdtempSync(join(tmpdir(), "sessions-list-worktrees-")));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function initRepo(dir: string) {
  mkdirSync(dir, { recursive: true });
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "Test"], { cwd: dir });
  writeFileSync(join(dir, "README.md"), "hello\n");
  execFileSync("git", ["add", "README.md"], { cwd: dir });
  execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: dir });
}

const profileOf = (id: string, harness: "claude" | "opencode" | "antigravity", environment = ""): Profile => ({
  id,
  name: id,
  harness,
  environment,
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

function harnessHarness(
  harness: "claude" | "opencode" | "antigravity",
  pages: { sessions: { sessionId: string; cwd: string; title?: string; updatedAt?: string }[]; nextCursor?: string | null }[],
) {
  const calls: { cwd: string | undefined; cursor: string | undefined }[] = [];
  const agent = {
    spec: { id: harness, label: harness },
    start: async () => ({ agentCapabilities: { loadSession: true, sessionCapabilities: { list: {}, fork: {} } } }),
    listSessions: async (cwd?: string, cursor?: string) => {
      calls.push({ cwd, cursor });
      const index = cursor ? Number(cursor) : 0;
      return pages[index] ?? { sessions: [] };
    },
    loadSession: async () => ({}),
    closeSession: async () => {},
    stop: async () => {},
  };
  return { agent, calls };
}

test("isInWorktreesDirectory matches worktrees and their subfolders, not the parent or sibling workspaces", () => {
  const root = join(scratch, "worktrees", "app-12345678");
  expect(isInWorktreesDirectory(join(root, "abcd1234"), root)).toBe(true);
  expect(isInWorktreesDirectory(join(root, "abcd1234", "packages", "web"), root)).toBe(true);
  expect(isInWorktreesDirectory(root, root)).toBe(false);
  expect(isInWorktreesDirectory(join(scratch, "worktrees", "app-12345678-other", "abcd1234"), root)).toBe(false);
  expect(isInWorktreesDirectory(join(scratch, "project"), root)).toBe(false);
});

test("listSessionsInWorkspace includes deleted worktrees across pages, tags them inWorktree, and stops once full", async () => {
  const store = new Store(":memory:");
  const project = join(scratch, "proj-list");
  mkdirSync(project, { recursive: true });
  const dataDir = join(scratch, "data-list");
  mkdirSync(dataDir, { recursive: true });
  const profile = profileOf("p-claude", "claude");
  store.saveProfile(profile);
  const workspace = { id: "11111111-0000-0000-0000-000000000001", name: "app", path: project, defaultLaunch: { harness: "claude" as const, profileId: profile.id }, createdAt: 1 };
  store.insertWorkspace(workspace);
  const conversations = new ConversationService(store, new Hub(), loadConfig({ MIRADOR_DATA_DIR: dataDir }), {} as never, {} as never, {} as never, new SystemNotifications(store, new Hub()));

  const wtDir = await new Worktrees(dataDir).directoryOf(workspace);
  const otherWtDir = join(dataDir, "worktrees", "other-22222222");
  const { agent, calls } = harnessHarness("claude", [
    {
      sessions: [
        { sessionId: "elsewhere", cwd: join(scratch, "other-project"), title: "Other" },
        { sessionId: "other-wt", cwd: join(otherWtDir, "deadbeef"), title: "Other worktree" },
        { sessionId: "wt-deleted", cwd: join(wtDir, "5e9918fc"), title: "Deleted worktree" },
        { sessionId: "in-folder", cwd: project, title: "In folder" },
      ],
      nextCursor: "1",
    },
    {
      sessions: [
        // Duplicate across page boundary should be ignored.
        { sessionId: "wt-deleted", cwd: join(wtDir, "5e9918fc"), title: "Deleted worktree" },
        ...Array.from({ length: 30 }, (_, i) => ({ sessionId: `wt-more-${i}`, cwd: join(wtDir, `aa0000${String(i).padStart(2, "0")}`, "sub"), title: `More ${i}` })),
      ],
      nextCursor: "2",
    },
    {
      sessions: [{ sessionId: "never-fetched", cwd: project, title: "Too old" }],
    },
  ]);
  (conversations as unknown as { agentProcesses: Map<string, unknown> }).agentProcesses.set(profile.id, agent);

  const { sessions: listed } = await conversations.listSessionsInWorkspace(workspace.id, { harness: "claude", profileId: profile.id });

  expect(calls).toEqual([
    { cwd: undefined, cursor: undefined },
    { cwd: undefined, cursor: "1" },
  ]);
  expect(listed).toHaveLength(30);
  const claudeLaunch = { harness: "claude" as const, profileId: profile.id };
  expect(listed.slice(0, 3)).toEqual([
    { sessionId: "wt-deleted", title: "Deleted worktree", updatedAt: null, conversationId: null, launch: claudeLaunch, inWorktree: true },
    { sessionId: "in-folder", title: "In folder", updatedAt: null, conversationId: null, launch: claudeLaunch },
    { sessionId: "wt-more-0", title: "More 0", updatedAt: null, conversationId: null, launch: claudeLaunch, inWorktree: true },
  ]);
  expect(listed.some((s) => s.sessionId === "elsewhere" || s.sessionId === "other-wt" || s.sessionId === "never-fetched")).toBe(false);
});

test("searchSessionsInWorkspace finds messages in deleted worktree sessions for Claude Code and opencode", async () => {
  const store = new Store(":memory:");
  const project = join(scratch, "proj-search");
  mkdirSync(project, { recursive: true });
  const dataDir = join(scratch, "data-search");
  mkdirSync(dataDir, { recursive: true });

  const claudeConfig = join(scratch, "claude-cfg");
  const claudeWtProject = join(claudeConfig, "projects", "-fake-deleted-worktree");
  mkdirSync(claudeWtProject, { recursive: true });
  writeFileSync(
    join(claudeWtProject, "wt-claude-1.jsonl"),
    JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "text", text: "Let us build the pangolin tracker." }] } }) + "\n",
  );

  const xdgData = join(scratch, "xdg-data");
  mkdirSync(join(xdgData, "opencode"), { recursive: true });
  const db = new Database(join(xdgData, "opencode", "opencode.db"));
  db.run("CREATE TABLE session (id TEXT PRIMARY KEY, directory TEXT, title TEXT, time_updated INTEGER)");
  db.run("CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, data TEXT)");
  db.run("CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, time_created INTEGER, data TEXT)");
  db.query("INSERT INTO session VALUES ('wt-oc-1', '/gone', 'Old work', 1)").run();
  db.query("INSERT INTO message VALUES ('m1', 'wt-oc-1', ?)").run(JSON.stringify({ role: "assistant" }));
  db.query("INSERT INTO part VALUES ('p1', 'm1', 'wt-oc-1', 1, ?)").run(JSON.stringify({ type: "text", text: "Found the narwhal beacon." }));
  db.close();

  const claudeProfile = profileOf("p-claude", "claude", `CLAUDE_CONFIG_DIR=${claudeConfig}`);
  const opencodeProfile = profileOf("p-opencode", "opencode", `XDG_DATA_HOME=${xdgData}`);
  store.saveProfile(claudeProfile);
  store.saveProfile(opencodeProfile);
  const workspace = { id: "22222222-0000-0000-0000-000000000002", name: "app", path: project, defaultLaunch: { harness: "claude" as const, profileId: claudeProfile.id }, createdAt: 1 };
  store.insertWorkspace(workspace);
  const conversations = new ConversationService(store, new Hub(), loadConfig({ MIRADOR_DATA_DIR: dataDir }), {} as never, {} as never, {} as never, new SystemNotifications(store, new Hub()));
  const wtDir = await new Worktrees(dataDir).directoryOf(workspace);

  const claudeAgent = harnessHarness("claude", [
    { sessions: [{ sessionId: "wt-claude-1", cwd: join(wtDir, "5e9918fc"), title: "Reminders" }] },
  ]);
  const opencodeAgent = harnessHarness("opencode", [
    { sessions: [{ sessionId: "wt-oc-1", cwd: join(wtDir, "8a112233"), title: "Old work" }] },
  ]);
  const processes = (conversations as unknown as { agentProcesses: Map<string, unknown> }).agentProcesses;
  processes.set(claudeProfile.id, claudeAgent.agent);
  processes.set(opencodeProfile.id, opencodeAgent.agent);

  const { sessions: claudeHits } = await conversations.searchSessionsInWorkspace(workspace.id, { harness: "claude", profileId: claudeProfile.id }, "pangolin");
  expect(claudeHits).toEqual([
    {
      sessionId: "wt-claude-1",
      title: "Reminders",
      updatedAt: null,
      conversationId: null,
      launch: { harness: "claude", profileId: claudeProfile.id },
      inWorktree: true,
      match: "Let us build the pangolin tracker.",
    },
  ]);

  const { sessions: opencodeHits } = await conversations.searchSessionsInWorkspace(workspace.id, { harness: "opencode", profileId: opencodeProfile.id }, "narwhal");
  expect(opencodeHits).toEqual([
    {
      sessionId: "wt-oc-1",
      title: "Old work",
      updatedAt: null,
      conversationId: null,
      launch: { harness: "opencode", profileId: opencodeProfile.id },
      inWorktree: true,
      match: "Found the narwhal beacon.",
    },
  ]);
});

test("adopt opens a worktree session in a fresh worktree and keeps a project-folder session in the project folder", async () => {
  const store = new Store(":memory:");
  const project = join(scratch, "proj-adopt");
  initRepo(project);
  const dataDir = join(scratch, "data-adopt");
  mkdirSync(dataDir, { recursive: true });
  const profile = profileOf("p-claude", "claude");
  store.saveProfile(profile);
  const workspace = { id: "33333333-0000-0000-0000-000000000003", name: "app", path: project, defaultLaunch: { harness: "claude" as const, profileId: profile.id }, newConversationsIn: "worktree" as const, createdAt: 1 };
  store.insertWorkspace(workspace);
  const conversations = new ConversationService(store, new Hub(), loadConfig({ MIRADOR_DATA_DIR: dataDir }), {} as never, {} as never, {} as never, new SystemNotifications(store, new Hub()));
  const inside = conversations as unknown as { ensureSession: (id: string) => Promise<string> };
  inside.ensureSession = async () => "not-started";

  const fromWorktree = await conversations.adopt(workspace.id, { harness: "claude", profileId: profile.id }, { sessionId: "s-wt", title: "From worktree", inWorktree: true }, "continue");
  expect(fromWorktree.worktree).toBeDefined();
  expect(isInWorktreesDirectory(fromWorktree.worktree!.folder, await new Worktrees(dataDir).directoryOf(workspace))).toBe(true);

  const fromFolder = await conversations.adopt(workspace.id, { harness: "claude", profileId: profile.id }, { sessionId: "s-folder", title: "From terminal" }, "continue");
  expect(fromFolder.worktree).toBeUndefined();

  store.updateConversation({ ...fromWorktree, acpSessionId: "s-wt" });
  await expect(
    conversations.adopt(workspace.id, { harness: "claude", profileId: profile.id }, { sessionId: "s-wt", title: "From worktree", inWorktree: true }, "continue"),
  ).rejects.toMatchObject({ problem: { code: "session-already-open" } });
});

test("listSessionsInWorkspace sorts directory-grouped sessions newest first across the project folder and worktrees", async () => {
  const store = new Store(":memory:");
  const project = join(scratch, "proj-agy-order");
  mkdirSync(project, { recursive: true });
  const dataDir = join(scratch, "data-agy-order");
  mkdirSync(dataDir, { recursive: true });
  const profile = profileOf("p-agy", "antigravity");
  store.saveProfile(profile);
  const workspace = { id: "44444444-0000-0000-0000-000000000004", name: "app", path: project, defaultLaunch: { harness: "antigravity" as const, profileId: profile.id }, createdAt: 1 };
  store.insertWorkspace(workspace);
  const conversations = new ConversationService(store, new Hub(), loadConfig({ MIRADOR_DATA_DIR: dataDir }), {} as never, {} as never, {} as never, new SystemNotifications(store, new Hub()));
  const wtDir = await new Worktrees(dataDir).directoryOf(workspace);

  const oldFolderSessions = Array.from({ length: 30 }, (_, i) => ({
    sessionId: `old-folder-${i}`,
    cwd: project,
    title: `Old folder ${i}`,
    updatedAt: new Date(Date.UTC(2026, 9, 1, 0, 0, 30 - i)).toISOString(),
  }));
  const { agent, calls } = harnessHarness("antigravity", [
    {
      sessions: [
        ...oldFolderSessions,
        { sessionId: "other-project", cwd: join(scratch, "other"), title: "Other", updatedAt: "2026-12-01T15:00:00Z" },
      ],
      nextCursor: "1",
    },
    {
      sessions: [
        { sessionId: "wt-older", cwd: join(wtDir, "bbbb2222"), title: "Yesterday worktree", updatedAt: "2026-11-30T10:00:00Z" },
        { sessionId: "wt-newest", cwd: join(wtDir, "aaaa1111"), title: "Today worktree", updatedAt: "2026-12-01T14:00:00Z" },
        { sessionId: "folder-recent", cwd: project, title: "Recent folder", updatedAt: "2026-12-01T12:00:00Z" },
        { sessionId: "wt-undated", cwd: join(wtDir, "cccc3333"), title: "Undated worktree" },
      ],
    },
  ]);
  (conversations as unknown as { agentProcesses: Map<string, unknown> }).agentProcesses.set(profile.id, agent);

  const { sessions: listed } = await conversations.listSessionsInWorkspace(workspace.id, { harness: "antigravity", profileId: profile.id });

  expect(calls).toEqual([
    { cwd: undefined, cursor: undefined },
    { cwd: undefined, cursor: "1" },
  ]);
  expect(listed).toHaveLength(30);
  expect(listed.slice(0, 4).map(({ sessionId, inWorktree }) => ({ sessionId, inWorktree }))).toEqual([
    { sessionId: "wt-newest", inWorktree: true },
    { sessionId: "folder-recent", inWorktree: undefined },
    { sessionId: "wt-older", inWorktree: true },
    { sessionId: "old-folder-0", inWorktree: undefined },
  ]);
  expect(listed.some(({ sessionId }) => sessionId === "wt-undated" || sessionId === "old-folder-29")).toBe(false);
});

test("sessions held or pending adoption in another workspace are hidden from listing and refused on fork or continue", async () => {
  const store = new Store(":memory:");
  const project = join(scratch, "proj-two-workspaces");
  mkdirSync(project, { recursive: true });
  const projectLink = join(scratch, "proj-two-workspaces-link");
  symlinkSync(project, projectLink, "junction");
  const dataDir = join(scratch, "data-two-workspaces");
  mkdirSync(dataDir, { recursive: true });
  const profile = profileOf("p-claude", "claude");
  store.saveProfile(profile);
  const first = { id: "55555555-0000-0000-0000-000000000001", name: "first", path: project, defaultLaunch: { harness: "claude" as const, profileId: profile.id }, createdAt: 1 };
  const second = { id: "55555555-0000-0000-0000-000000000002", name: "second", path: projectLink, defaultLaunch: { harness: "claude" as const, profileId: profile.id }, createdAt: 2 };
  store.insertWorkspace(first);
  store.insertWorkspace(second);
  const conversations = new ConversationService(store, new Hub(), loadConfig({ MIRADOR_DATA_DIR: dataDir }), {} as never, {} as never, {} as never, new SystemNotifications(store, new Hub()));
  const inside = conversations as unknown as { ensureSession: (id: string) => Promise<string> };
  inside.ensureSession = async () => "not-started";

  const loadedInFirst = await conversations.adopt(first.id, { harness: "claude", profileId: profile.id }, { sessionId: "s-loaded", title: "Loaded" }, "continue");
  store.updateConversation({ ...loadedInFirst, acpSessionId: "s-loaded" });
  store.setPendingAdoption(loadedInFirst.id, null);

  const pendingInFirst = await conversations.adopt(first.id, { harness: "claude", profileId: profile.id }, { sessionId: "s-pending", title: "Pending" }, "continue");
  expect(pendingInFirst.acpSessionId).toBeNull();

  const { agent } = harnessHarness("claude", [
    {
      sessions: [
        { sessionId: "s-loaded", cwd: project, title: "Loaded" },
        { sessionId: "s-pending", cwd: project, title: "Pending" },
        { sessionId: "s-free", cwd: project, title: "Free" },
      ],
    },
  ]);
  (conversations as unknown as { agentProcesses: Map<string, unknown> }).agentProcesses.set(profile.id, agent);

  const listedInFirst = await conversations.listSessionsInWorkspace(first.id, { harness: "claude", profileId: profile.id });
  expect(listedInFirst.sessions.map(({ sessionId, conversationId }) => ({ sessionId, conversationId }))).toEqual([
    { sessionId: "s-loaded", conversationId: loadedInFirst.id },
    { sessionId: "s-pending", conversationId: pendingInFirst.id },
    { sessionId: "s-free", conversationId: null },
  ]);

  const listedInSecond = await conversations.listSessionsInWorkspace(second.id, { harness: "claude", profileId: profile.id });
  expect(listedInSecond.sessions.map(({ sessionId }) => sessionId)).toEqual(["s-free"]);

  await expect(
    conversations.adopt(second.id, { harness: "claude", profileId: profile.id }, { sessionId: "s-loaded", title: "Loaded" }, "fork"),
  ).rejects.toMatchObject({ problem: { code: "session-already-open" } });
  await expect(
    conversations.adopt(second.id, { harness: "claude", profileId: profile.id }, { sessionId: "s-pending", title: "Pending" }, "fork"),
  ).rejects.toMatchObject({ problem: { code: "session-already-open" } });
});
