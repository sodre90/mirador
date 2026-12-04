import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import { loadConfig } from "../host/config.ts";
import { ConversationService } from "../host/conversations.ts";
import { Hub } from "../host/hub.ts";
import { distinctSessionLaunches } from "../host/session-transcripts.ts";
import { Store } from "../host/store.ts";
import { SystemNotifications } from "../host/system-notifications.ts";
import type { HarnessId, Profile } from "../shared/model.ts";

const scratch = realpathSync.native(mkdtempSync(join(tmpdir(), "sessions-list-profiles-")));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const profileOf = (id: string, harness: HarnessId, environment = ""): Profile => ({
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

function fakeHarness(
  harness: HarnessId,
  sessions: { sessionId: string; cwd: string; title?: string; updatedAt?: string }[],
  { canList = true }: { canList?: boolean } = {},
) {
  let listCalls = 0;
  const agent = {
    spec: { id: harness, label: harness },
    start: async () => ({ agentCapabilities: { loadSession: true, sessionCapabilities: canList ? { list: {}, fork: {} } : {} } }),
    listSessions: async () => {
      listCalls += 1;
      return { sessions };
    },
    loadSession: async () => ({}),
    closeSession: async () => {},
    stop: async () => {},
  };
  return { agent, listCalls: () => listCalls };
}

test("distinctSessionLaunches deduplicates profiles sharing a harness store, preferring the workspace's default", () => {
  const claudeA = profileOf("claude-a", "claude", "ANTHROPIC_MODEL=sonnet");
  const claudeB = profileOf("claude-b", "claude", "ANTHROPIC_MODEL=opus");
  const claudeWork = profileOf("claude-work", "claude", "CLAUDE_CONFIG_DIR=/tmp/claude-work");
  const codexDefault = profileOf("codex-1", "codex");
  const codexAlt = profileOf("codex-2", "codex", "CODEX_HOME=/tmp/codex-alt");
  const opencode = profileOf("oc-1", "opencode");
  const broken = profileOf("broken", "claude", "NOT A VALID LINE");

  expect(distinctSessionLaunches([claudeA, claudeB, claudeWork, codexDefault, codexAlt, opencode, broken], claudeB.id)).toEqual([
    { harness: "claude", profileId: claudeB.id },
    { harness: "claude", profileId: claudeWork.id },
    { harness: "codex", profileId: codexDefault.id },
    { harness: "codex", profileId: codexAlt.id },
    { harness: "opencode", profileId: opencode.id },
    { harness: "claude", profileId: broken.id },
  ]);
});

test("listSessionsInWorkspace without a launch merges sessions across distinct stores newest first and reports partial failures", async () => {
  const store = new Store(":memory:");
  const project = join(scratch, "proj-all-list");
  mkdirSync(project, { recursive: true });
  const dataDir = join(scratch, "data-all-list");
  mkdirSync(dataDir, { recursive: true });

  const claudeDefault = profileOf("claude-default", "claude", `CLAUDE_CONFIG_DIR=${join(scratch, "claude-shared")}`);
  const claudeDuplicate = profileOf("claude-dup", "claude", `CLAUDE_CONFIG_DIR=${join(scratch, "claude-shared")}\nANTHROPIC_MODEL=haiku`);
  const claudeWork = profileOf("claude-work", "claude", `CLAUDE_CONFIG_DIR=${join(scratch, "claude-work")}`);
  const agyProfile = profileOf("agy-1", "antigravity");
  const piProfile = profileOf("pi-1", "pi");
  for (const profile of [claudeDuplicate, claudeDefault, claudeWork, agyProfile, piProfile]) store.saveProfile(profile);

  const workspace = {
    id: "w-all-list",
    name: "app",
    path: project,
    defaultLaunch: { harness: "claude" as const, profileId: claudeDefault.id },
    createdAt: 1,
  };
  store.insertWorkspace(workspace);
  const conversations = new ConversationService(store, new Hub(), loadConfig({ MIRADOR_DATA_DIR: dataDir }), {} as never, {} as never, {} as never, new SystemNotifications(store, new Hub()));

  const sharedAgent = fakeHarness("claude", [{ sessionId: "c-shared", cwd: project, title: "Shared Claude", updatedAt: "2026-12-01T10:00:00Z" }]);
  const duplicateAgent = fakeHarness("claude", [{ sessionId: "c-shared", cwd: project, title: "Should not run", updatedAt: "2026-12-01T10:00:00Z" }]);
  const workAgent = fakeHarness("claude", [{ sessionId: "c-work", cwd: project, title: "Work Claude", updatedAt: "2026-12-01T12:00:00Z" }]);
  const agyAgent = fakeHarness("antigravity", [{ sessionId: "a-1", cwd: project, title: "Antigravity chat", updatedAt: "2026-12-01T11:00:00Z" }]);
  const piAgent = fakeHarness("pi", [], { canList: false });

  const processes = (conversations as unknown as { agentProcesses: Map<string, unknown> }).agentProcesses;
  processes.set(claudeDefault.id, sharedAgent.agent);
  processes.set(claudeDuplicate.id, duplicateAgent.agent);
  processes.set(claudeWork.id, workAgent.agent);
  processes.set(agyProfile.id, agyAgent.agent);
  processes.set(piProfile.id, piAgent.agent);

  const { sessions, failedSources } = await conversations.listSessionsInWorkspace(workspace.id);

  expect(duplicateAgent.listCalls()).toBe(0);
  expect(sharedAgent.listCalls()).toBe(1);
  expect(sessions.map(({ sessionId, launch }) => ({ sessionId, launch }))).toEqual([
    { sessionId: "c-work", launch: { harness: "claude", profileId: claudeWork.id } },
    { sessionId: "a-1", launch: { harness: "antigravity", profileId: agyProfile.id } },
    { sessionId: "c-shared", launch: { harness: "claude", profileId: claudeDefault.id } },
  ]);
  expect(failedSources).toEqual([
    {
      launch: { harness: "pi", profileId: piProfile.id },
      message: "pi cannot list its sessions.",
      problem: { code: "agent-cannot-list-sessions", agent: "pi" },
    },
  ]);
});

test("listSessionsInWorkspace without a launch fails when every profile fails", async () => {
  const store = new Store(":memory:");
  const project = join(scratch, "proj-all-fail");
  mkdirSync(project, { recursive: true });
  const dataDir = join(scratch, "data-all-fail");
  mkdirSync(dataDir, { recursive: true });

  const piProfile = profileOf("pi-only", "pi");
  store.saveProfile(piProfile);
  store.insertWorkspace({ id: "w-all-fail", name: "app", path: project, defaultLaunch: { harness: "pi", profileId: piProfile.id }, createdAt: 1 });
  const conversations = new ConversationService(store, new Hub(), loadConfig({ MIRADOR_DATA_DIR: dataDir }), {} as never, {} as never, {} as never, new SystemNotifications(store, new Hub()));
  (conversations as unknown as { agentProcesses: Map<string, unknown> }).agentProcesses.set(piProfile.id, fakeHarness("pi", [], { canList: false }).agent);

  await expect(conversations.listSessionsInWorkspace("w-all-fail")).rejects.toMatchObject({
    problem: { code: "agent-cannot-list-sessions", agent: "pi" },
  });
});

test("searchSessionsInWorkspace without a launch searches transcripts on Claude/opencode and titles on other harnesses", async () => {
  const store = new Store(":memory:");
  const project = join(scratch, "proj-all-search");
  mkdirSync(project, { recursive: true });
  const dataDir = join(scratch, "data-all-search");
  mkdirSync(dataDir, { recursive: true });

  const claudeConfig = join(scratch, "claude-search-cfg");
  const claudeDir = join(claudeConfig, "projects", "-proj");
  mkdirSync(claudeDir, { recursive: true });
  writeFileSync(
    join(claudeDir, "c-hit.jsonl"),
    JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "text", text: "Deploy the capybara service." }] } }) + "\n",
  );

  const xdgData = join(scratch, "oc-search-data");
  mkdirSync(join(xdgData, "opencode"), { recursive: true });
  const db = new Database(join(xdgData, "opencode", "opencode.db"));
  db.run("CREATE TABLE session (id TEXT PRIMARY KEY, directory TEXT, title TEXT, time_updated INTEGER)");
  db.run("CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, data TEXT)");
  db.run("CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, time_created INTEGER, data TEXT)");
  db.query("INSERT INTO session VALUES ('oc-hit', '/proj', 'Routine check', 1)").run();
  db.query("INSERT INTO message VALUES ('m1', 'oc-hit', ?)").run(JSON.stringify({ role: "assistant" }));
  db.query("INSERT INTO part VALUES ('p1', 'm1', 'oc-hit', 1, ?)").run(JSON.stringify({ type: "text", text: "The capybara cache is warm." }));
  db.close();

  const claudeProfile = profileOf("p-claude", "claude", `CLAUDE_CONFIG_DIR=${claudeConfig}`);
  const opencodeProfile = profileOf("p-opencode", "opencode", `XDG_DATA_HOME=${xdgData}`);
  const agyProfile = profileOf("p-agy", "antigravity");
  for (const profile of [claudeProfile, opencodeProfile, agyProfile]) store.saveProfile(profile);
  store.insertWorkspace({ id: "w-all-search", name: "app", path: project, defaultLaunch: { harness: "claude", profileId: claudeProfile.id }, createdAt: 1 });
  const conversations = new ConversationService(store, new Hub(), loadConfig({ MIRADOR_DATA_DIR: dataDir }), {} as never, {} as never, {} as never, new SystemNotifications(store, new Hub()));

  const processes = (conversations as unknown as { agentProcesses: Map<string, unknown> }).agentProcesses;
  processes.set(claudeProfile.id, fakeHarness("claude", [{ sessionId: "c-hit", cwd: project, title: "Deploy work", updatedAt: "2026-12-01T10:00:00Z" }]).agent);
  processes.set(opencodeProfile.id, fakeHarness("opencode", [{ sessionId: "oc-hit", cwd: project, title: "Routine check", updatedAt: "2026-12-01T12:00:00Z" }]).agent);
  processes.set(
    agyProfile.id,
    fakeHarness("antigravity", [
      { sessionId: "agy-hit", cwd: project, title: "Capybara UI polish", updatedAt: "2026-12-01T11:00:00Z" },
      { sessionId: "agy-miss", cwd: project, title: "Unrelated", updatedAt: "2026-12-01T13:00:00Z" },
    ]).agent,
  );

  const { sessions, failedSources } = await conversations.searchSessionsInWorkspace("w-all-search", undefined, "capybara");

  expect(failedSources).toEqual([]);
  expect(sessions.map(({ sessionId, launch, match }) => ({ sessionId, launch, match }))).toEqual([
    { sessionId: "oc-hit", launch: { harness: "opencode", profileId: opencodeProfile.id }, match: "The capybara cache is warm." },
    { sessionId: "agy-hit", launch: { harness: "antigravity", profileId: agyProfile.id }, match: null },
    { sessionId: "c-hit", launch: { harness: "claude", profileId: claudeProfile.id }, match: "Deploy the capybara service." },
  ]);
});
