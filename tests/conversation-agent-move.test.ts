import { Database } from "bun:sqlite";
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { ContentBlock } from "@agentclientprotocol/sdk/unstable";
import { loadConfig } from "../host/config.ts";
import { ConversationService } from "../host/conversations.ts";
import { Hub } from "../host/hub.ts";
import { Store } from "../host/store.ts";
import { SystemNotifications } from "../host/system-notifications.ts";
import { HostProblemError } from "../shared/host-problems.ts";
import type { HarnessId } from "../shared/model.ts";
import { DEFAULT_PERMISSION_PRESET } from "../shared/room-permissions.ts";
import { ALL_OF_CLAUDE_SETUP } from "../shared/room-agent-setup.ts";
import type { SandboxSetting } from "../shared/sandbox.ts";

const scratch = mkdtempSync(join(tmpdir(), "conversation-agent-move-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** An agent that answers every message at once and writes down the texts of each message it got. */
function agentOf(harness: HarnessId, name: string, holds = false, refusesResume = false) {
  const prompts: string[][] = [];
  const resumed: string[] = [];
  let sessions = 0;
  let held: ((response: { stopReason: string }) => void) | undefined;
  const agent = {
    spec: { id: harness, label: harness },
    start: async () => ({ agentCapabilities: { sessionCapabilities: { resume: {} } } }),
    newSession: async () => ({ sessionId: `${name}-session-${++sessions}`, configOptions: [] }),
    resumeSession: async ({ sessionId }: { sessionId: string }) => {
      resumed.push(sessionId);
      if (refusesResume) throw new Error(`No conversation found with session ID: ${sessionId}`);
      return { configOptions: [] };
    },
    prompt: async (_sessionId: string, prompt: ContentBlock[]) => {
      prompts.push(prompt.flatMap((block) => (block.type === "text" ? [block.text] : [])));
      if (!holds) return { stopReason: "end_turn" };
      return await new Promise<{ stopReason: string }>((resolve) => {
        held = resolve;
      });
    },
    cancel: async () => {
      held?.({ stopReason: "cancelled" });
      held = undefined;
    },
    closeSession: async () => {},
    stop: async () => {},
  };
  return { agent, prompts, resumed };
}

const baseProfile = { prelaunch: "", model: null, mode: null, effort: null, bypassPermissions: false, askMode: "wait" as const, color: null, pluginsOff: [], createdAt: 1 };

function serviceOn(
  profiles: { id: string; name: string; harness: HarnessId; environment?: string }[],
  holds: string[] = [],
  refusesResume: string[] = [],
) {
  const store = new Store(":memory:");
  const project = join(scratch, `project-${crypto.randomUUID()}`);
  mkdirSync(project);
  const agents = profiles.map(({ id, name, harness, environment = "" }) => {
    store.saveProfile({ ...baseProfile, id, name, harness, environment });
    return agentOf(harness, id, holds.includes(id), refusesResume.includes(id));
  });
  const launch = { harness: profiles[0]!.harness, profileId: profiles[0]!.id };
  store.insertWorkspace({ id: "w1", name: "p", path: project, defaultLaunch: launch, createdAt: 1 });
  const conversations = new ConversationService(store, new Hub(), loadConfig({ MIRADOR_DATA_DIR: join(scratch, `data-${crypto.randomUUID()}`) }), { mute() {}, unmute() {} } as never, {} as never, {} as never, new SystemNotifications(store, new Hub()));
  const processes = (conversations as unknown as { agentProcesses: Map<string, unknown> }).agentProcesses;
  profiles.forEach(({ id }, index) => processes.set(id, agents[index]!.agent));
  const conversation = conversations.create("w1", launch);
  return { store, conversations, conversation, agents };
}

const serviceOnTwoAgents = () =>
  serviceOn([
    { id: "p1", name: "Gemini", harness: "opencode" },
    { id: "p2", name: "Work", harness: "pi" },
  ]);

async function until(condition: () => boolean, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("timed out waiting");
    await Bun.sleep(10);
  }
}

test("a begun conversation moves to another agent, which hears the conversation so far with its first message only", async () => {
  const { store, conversations, conversation, agents } = serviceOnTwoAgents();
  const [first, second] = agents;
  await conversations.send(conversation.id, "plan the parser", []);
  await until(() => first!.prompts.length === 1 && conversations.get(conversation.id).status === "idle");

  await conversations.setProfile(conversation.id, "p2");
  await until(() => conversations.get(conversation.id).status === "idle");
  expect(conversations.get(conversation.id).harness).toBe("pi");
  expect(store.listEvents(conversation.id).findLast(({ event }) => event.type === "profile-changed")?.event).toMatchObject({ agent: "pi", handsOver: true });

  await conversations.send(conversation.id, "go on", []);
  await until(() => second!.prompts.length === 1 && conversations.get(conversation.id).status === "idle");
  const [brief, message] = second!.prompts[0]!;
  expect(brief).toContain("<conversation>\nUser: plan the parser\n</conversation>");
  expect(brief).not.toContain("go on");
  expect(message).toBe("go on");

  await conversations.send(conversation.id, "and the tests", []);
  await until(() => second!.prompts.length === 2);
  expect(second!.prompts[1]).toEqual(["and the tests"]);
  expect(first!.prompts).toHaveLength(1);
});

test("a begun conversation moves to another profile of its agent in another session folder, which starts afresh and hears the conversation so far", async () => {
  const { store, conversations, conversation, agents } = serviceOn([
    { id: "p1", name: "Claude A", harness: "claude", environment: `CLAUDE_CONFIG_DIR=${join(scratch, "claude-a")}` },
    { id: "p2", name: "Claude B", harness: "claude", environment: `CLAUDE_CONFIG_DIR=${join(scratch, "claude-b")}` },
  ]);
  const [first, second] = agents;
  await conversations.send(conversation.id, "plan the parser", []);
  await until(() => first!.prompts.length === 1 && conversations.get(conversation.id).status === "idle");

  await conversations.setProfile(conversation.id, "p2");
  await until(() => conversations.get(conversation.id).status === "idle");
  expect(conversations.get(conversation.id)).toMatchObject({ harness: "claude", profileId: "p2" });
  const moved = store.listEvents(conversation.id).findLast(({ event }) => event.type === "profile-changed")?.event;
  expect(moved).toMatchObject({ profileName: "Claude B", freshSession: true, handsOver: true });
  expect(moved).not.toHaveProperty("agent");
  expect(second!.resumed).toEqual([]);

  await conversations.send(conversation.id, "go on", []);
  await until(() => second!.prompts.length === 1 && conversations.get(conversation.id).status === "idle");
  const [brief, message] = second!.prompts[0]!;
  expect(brief).toContain("<conversation>\nUser: plan the parser\n</conversation>");
  expect(brief).not.toContain("go on");
  expect(message).toBe("go on");
});

test("a begun conversation moves to another profile of its agent in the same session folder, which resumes its session without a brief", async () => {
  const folder = `CLAUDE_CONFIG_DIR=${join(scratch, "claude-shared")}`;
  const { store, conversations, conversation, agents } = serviceOn([
    { id: "p1", name: "Claude A", harness: "claude", environment: folder },
    { id: "p2", name: "Claude A again", harness: "claude", environment: `${folder}\nANTHROPIC_MODEL=opus` },
  ]);
  const [first, second] = agents;
  await conversations.send(conversation.id, "plan the parser", []);
  await until(() => first!.prompts.length === 1 && conversations.get(conversation.id).status === "idle");

  await conversations.setProfile(conversation.id, "p2");
  await until(() => conversations.get(conversation.id).status === "idle");
  const moved = store.listEvents(conversation.id).findLast(({ event }) => event.type === "profile-changed")?.event;
  expect(moved).toMatchObject({ profileName: "Claude A again" });
  expect(moved).not.toHaveProperty("freshSession");
  expect(moved).not.toHaveProperty("handsOver");
  expect(second!.resumed).toEqual(["p1-session-1"]);

  await conversations.send(conversation.id, "go on", []);
  await until(() => second!.prompts.length === 1 && conversations.get(conversation.id).status === "idle");
  expect(second!.prompts[0]).toEqual(["go on"]);
});

test("a switch to the same folder whose session the agent cannot resume starts fresh with the brief of the conversation", async () => {
  const folder = join(scratch, `claude-shared-${crypto.randomUUID()}`);
  const { store, conversations, conversation, agents } = serviceOn(
    [
      { id: "p1", name: "Claude A", harness: "claude", environment: `CLAUDE_CONFIG_DIR=${folder}` },
      { id: "p2", name: "Claude B", harness: "claude", environment: `CLAUDE_CONFIG_DIR=${folder}` },
    ],
    [],
    ["p2"],
  );
  const [first, second] = agents;
  await conversations.send(conversation.id, "plan the parser", []);
  await until(() => first!.prompts.length === 1 && conversations.get(conversation.id).status === "idle");

  await conversations.setProfile(conversation.id, "p2");
  await until(() => conversations.get(conversation.id).status === "idle");
  expect(second!.resumed).toEqual(["p1-session-1"]);
  const events = store.listEvents(conversation.id);
  expect(events.findLast(({ event }) => event.type === "profile-changed")?.event).toMatchObject({ profileName: "Claude B" });
  const failed = events.findLast(({ event }) => event.type === "error" && event.problem?.code === "could-not-resume")?.event;
  expect(failed).toMatchObject({ problem: { code: "could-not-resume" }, handsOver: true });

  await conversations.send(conversation.id, "go on", []);
  await until(() => second!.prompts.length === 1 && conversations.get(conversation.id).status === "idle");
  const [brief, message] = second!.prompts[0]!;
  expect(brief).toContain("previous session could not be reopened");
  expect(brief).toContain("User: plan the parser");
  expect(message).toBe("go on");
});

test("a switch away from a deleted profile starts a fresh session with the brief, as its session folder is unknown", async () => {
  const { store, conversations, conversation, agents } = serviceOn([
    { id: "p1", name: "Claude A", harness: "claude", environment: `CLAUDE_CONFIG_DIR=${join(scratch, "claude-a")}` },
    { id: "p2", name: "Claude B", harness: "claude", environment: "" },
  ]);
  const [first, second] = agents;
  await conversations.send(conversation.id, "plan the parser", []);
  await until(() => first!.prompts.length === 1 && conversations.get(conversation.id).status === "idle");
  store.deleteProfile("p1");

  await conversations.setProfile(conversation.id, "p2");
  await until(() => conversations.get(conversation.id).status === "idle");
  const moved = store.listEvents(conversation.id).findLast(({ event }) => event.type === "profile-changed")?.event;
  expect(moved).toMatchObject({ profileName: "Claude B", freshSession: true, handsOver: true });
  expect(second!.resumed).toEqual([]);

  await conversations.send(conversation.id, "go on", []);
  await until(() => second!.prompts.length === 1 && conversations.get(conversation.id).status === "idle");
  const [brief, message] = second!.prompts[0]!;
  expect(brief).toContain("<conversation>\nUser: plan the parser\n</conversation>");
  expect(message).toBe("go on");
});

test("a switch away from a deleted profile resumes its session where the new profile's store still holds it", async () => {
  const folder = join(scratch, `claude-shared-${crypto.randomUUID()}`);
  const { store, conversations, conversation, agents } = serviceOn([
    { id: "p1", name: "Claude A", harness: "claude", environment: `CLAUDE_CONFIG_DIR=${folder}` },
    { id: "p2", name: "Claude B", harness: "claude", environment: `CLAUDE_CONFIG_DIR=${folder}` },
  ]);
  const [first, second] = agents;
  await conversations.send(conversation.id, "plan the parser", []);
  await until(() => first!.prompts.length === 1 && conversations.get(conversation.id).status === "idle");
  mkdirSync(join(folder, "projects", "-project"), { recursive: true });
  writeFileSync(join(folder, "projects", "-project", "p1-session-1.jsonl"), "");
  store.deleteProfile("p1");

  await conversations.setProfile(conversation.id, "p2");
  await until(() => conversations.get(conversation.id).status === "idle");
  const moved = store.listEvents(conversation.id).findLast(({ event }) => event.type === "profile-changed")?.event;
  expect(moved).toMatchObject({ profileName: "Claude B" });
  expect(moved).not.toHaveProperty("freshSession");
  expect(second!.resumed).toEqual(["p1-session-1"]);
});

test("a switch away from a deleted codex profile resumes its session where the new profile's store still holds it", async () => {
  const codexHome = join(scratch, `codex-shared-${crypto.randomUUID()}`);
  const { store, conversations, conversation, agents } = serviceOn([
    { id: "p1", name: "Codex A", harness: "codex", environment: `CODEX_HOME=${codexHome}` },
    { id: "p2", name: "Codex B", harness: "codex", environment: `CODEX_HOME=${codexHome}` },
  ]);
  const [first, second] = agents;
  await conversations.send(conversation.id, "plan the parser", []);
  await until(() => first!.prompts.length === 1 && conversations.get(conversation.id).status === "idle");
  const rollout = join(codexHome, "sessions", "2025", "01", "05", "rollout-2025-01-05T12-00-00-p1-session-1.jsonl");
  mkdirSync(dirname(rollout), { recursive: true });
  writeFileSync(rollout, "");
  store.deleteProfile("p1");

  await conversations.setProfile(conversation.id, "p2");
  await until(() => conversations.get(conversation.id).status === "idle");
  const moved = store.listEvents(conversation.id).findLast(({ event }) => event.type === "profile-changed")?.event;
  expect(moved).toMatchObject({ profileName: "Codex B" });
  expect(moved).not.toHaveProperty("freshSession");
  expect(second!.resumed).toEqual(["p1-session-1"]);
});

test("a switch away from a deleted opencode profile resumes its session where opencode 2.x keeps it in the new profile's store", async () => {
  const dataHome = join(scratch, `opencode-shared-${crypto.randomUUID()}`);
  const { store, conversations, conversation, agents } = serviceOn([
    { id: "p1", name: "opencode A", harness: "opencode", environment: `XDG_DATA_HOME=${dataHome}` },
    { id: "p2", name: "opencode B", harness: "opencode", environment: `XDG_DATA_HOME=${dataHome}` },
  ]);
  const [first, second] = agents;
  await conversations.send(conversation.id, "plan the parser", []);
  await until(() => first!.prompts.length === 1 && conversations.get(conversation.id).status === "idle");
  mkdirSync(join(dataHome, "opencode"), { recursive: true });
  const database = new Database(join(dataHome, "opencode", "opencode.db"));
  database.run("CREATE TABLE session_v2 (id TEXT PRIMARY KEY)");
  database.run("INSERT INTO session_v2 (id) VALUES ('p1-session-1')");
  database.close();
  store.deleteProfile("p1");

  await conversations.setProfile(conversation.id, "p2");
  await until(() => conversations.get(conversation.id).status === "idle");
  const moved = store.listEvents(conversation.id).findLast(({ event }) => event.type === "profile-changed")?.event;
  expect(moved).toMatchObject({ profileName: "opencode B" });
  expect(moved).not.toHaveProperty("freshSession");
  expect(second!.resumed).toEqual(["p1-session-1"]);
});

test("a turn a fresh-session profile switch stopped goes out again with the brief", async () => {
  const { store, conversations, conversation, agents } = serviceOn(
    [
      { id: "p1", name: "Claude A", harness: "claude", environment: `CLAUDE_CONFIG_DIR=${join(scratch, "claude-a")}` },
      { id: "p2", name: "Claude B", harness: "claude", environment: `CLAUDE_CONFIG_DIR=${join(scratch, "claude-b")}` },
    ],
    ["p1"],
  );
  const [first, second] = agents;
  const sending = conversations.send(conversation.id, "plan the parser", []).catch(() => {});
  await until(() => first!.prompts.length === 1 && conversations.get(conversation.id).status === "running");

  await conversations.setProfile(conversation.id, "p2");
  await until(() => second!.prompts.length === 1 && conversations.get(conversation.id).status === "idle");
  await sending;
  const moved = store.listEvents(conversation.id).findLast(({ event }) => event.type === "profile-changed")?.event;
  expect(moved).toMatchObject({ profileName: "Claude B", freshSession: true, handsOver: true });
  expect(second!.resumed).toEqual([]);
  const prompt = second!.prompts[0]!;
  expect(prompt.some((text) => text.includes("<mirador-handover>"))).toBe(true);
  expect(prompt.some((text) => text.includes("User: plan the parser"))).toBe(true);
  expect(prompt.at(-1)).toBe("plan the parser");
});

test("a profile switch that changes a pi agent's session folder stays in its session, as pi-acp finds sessions across it", async () => {
  const { store, conversations, conversation, agents } = serviceOn([
    { id: "p1", name: "Pi A", harness: "pi", environment: `PI_CODING_AGENT_DIR=${join(scratch, "pi-a")}` },
    { id: "p2", name: "Pi B", harness: "pi", environment: `PI_CODING_AGENT_DIR=${join(scratch, "pi-b")}` },
  ]);
  const [first, second] = agents;
  await conversations.send(conversation.id, "plan the parser", []);
  await until(() => first!.prompts.length === 1 && conversations.get(conversation.id).status === "idle");

  await conversations.setProfile(conversation.id, "p2");
  await until(() => conversations.get(conversation.id).status === "idle");
  const moved = store.listEvents(conversation.id).findLast(({ event }) => event.type === "profile-changed")?.event;
  expect(moved).not.toHaveProperty("freshSession");
  expect(moved).not.toHaveProperty("handsOver");
  expect(second!.resumed).toEqual(["p1-session-1"]);
});

test("a profile switch in a sandboxed room keeps the session: its sandbox folder holds the agent's sessions whichever profile it runs", async () => {
  const store = new Store(":memory:");
  const project = join(scratch, `project-${crypto.randomUUID()}`);
  mkdirSync(project);
  const sandbox: SandboxSetting = { on: true, workFreely: true, allowsSharedKernel: false, network: "closed", alsoReaches: [], baseImage: null, setup: [], env: {}, keepsCaches: true };
  const profiles = [
    { id: "p1", name: "Claude A", harness: "claude" as const, environment: `CLAUDE_CONFIG_DIR=${join(scratch, "claude-a")}` },
    { id: "p2", name: "Claude B", harness: "claude" as const, environment: `CLAUDE_CONFIG_DIR=${join(scratch, "claude-b")}` },
  ];
  const agents = profiles.map(({ id, name, harness, environment }) => {
    store.saveProfile({ ...baseProfile, id, name, harness, environment });
    return agentOf(harness, id);
  });
  const launch = { harness: "claude" as const, profileId: "p1" };
  store.insertWorkspace({ id: "w1", name: "p", path: project, defaultLaunch: launch, createdAt: 1 });
  store.insertRoom({ id: "r1", name: "Launch", workspaceId: "w1", agents: [], people: [], permissions: DEFAULT_PERMISSION_PRESET, peoplesTasksWait: true, claudeSetup: ALL_OF_CLAUDE_SETUP, agentsReadGuests: true, membersBringAgents: true, broughtAgentsFollowPermissions: false, sandbox, plugins: [], createdAt: 1 });
  const conversations = new ConversationService(store, new Hub(), loadConfig({ MIRADOR_DATA_DIR: join(scratch, `data-${crypto.randomUUID()}`) }), { mute() {}, unmute() {} } as never, {} as never, {} as never, new SystemNotifications(store, new Hub()));
  const conversation = conversations.startInRoom("r1", "w1", launch, "Launch: Builder");
  const processes = (conversations as unknown as { agentProcesses: Map<string, unknown> }).agentProcesses;
  const [first, second] = agents;
  processes.set(`p1/${conversation.id}`, first!.agent);
  await conversations.send(conversation.id, "plan the parser", []);
  await until(() => first!.prompts.length === 1 && conversations.get(conversation.id).status === "idle");

  processes.set(`p2/${conversation.id}`, second!.agent);
  await conversations.setProfile(conversation.id, "p2");
  await until(() => conversations.get(conversation.id).status === "idle");
  const moved = store.listEvents(conversation.id).findLast(({ event }) => event.type === "profile-changed")?.event;
  expect(moved).toMatchObject({ profileName: "Claude B" });
  expect(moved).not.toHaveProperty("freshSession");
  expect(moved).not.toHaveProperty("handsOver");
  expect(second!.resumed).toEqual(["p1-session-1"]);
});

test("a profile switch in a room without its own sandbox starts fresh by the room's environment, which the room agent is told again", async () => {
  const store = new Store(":memory:");
  const project = join(scratch, `project-${crypto.randomUUID()}`);
  mkdirSync(project);
  const profiles = [
    { id: "p1", name: "Claude A", harness: "claude" as const, environment: `CLAUDE_CONFIG_DIR=${join(scratch, "claude-room-a")}` },
    { id: "p2", name: "Claude B", harness: "claude" as const, environment: `CLAUDE_CONFIG_DIR=${join(scratch, "claude-room-b")}` },
  ];
  const agents = profiles.map(({ id, name, harness, environment }) => {
    store.saveProfile({ ...baseProfile, id, name, harness, environment });
    return agentOf(harness, id);
  });
  const launch = { harness: "claude" as const, profileId: "p1" };
  store.insertWorkspace({ id: "w1", name: "p", path: project, defaultLaunch: launch, createdAt: 1 });
  const sandbox: SandboxSetting = { on: false, workFreely: true, allowsSharedKernel: false, network: "closed", alsoReaches: [], baseImage: null, setup: [], env: {}, keepsCaches: true };
  store.insertRoom({ id: "r1", name: "Launch", workspaceId: "w1", agents: [], people: [], permissions: DEFAULT_PERMISSION_PRESET, peoplesTasksWait: true, claudeSetup: ALL_OF_CLAUDE_SETUP, agentsReadGuests: true, membersBringAgents: true, broughtAgentsFollowPermissions: false, sandbox, plugins: [], createdAt: 1 });
  const conversations = new ConversationService(store, new Hub(), loadConfig({ MIRADOR_DATA_DIR: join(scratch, `data-${crypto.randomUUID()}`) }), { mute() {}, unmute() {} } as never, {} as never, {} as never, new SystemNotifications(store, new Hub()));
  const conversation = conversations.startInRoom("r1", "w1", launch, "Launch: Builder");
  const processes = (conversations as unknown as { agentProcesses: Map<string, unknown> }).agentProcesses;
  const [first, second] = agents;
  processes.set(`p1/${conversation.id}`, first!.agent);
  await conversations.send(conversation.id, "plan the parser", []);
  await until(() => first!.prompts.length === 1 && conversations.get(conversation.id).status === "idle");

  processes.set(`p2/${conversation.id}`, second!.agent);
  await conversations.setProfile(conversation.id, "p2");
  await until(() => conversations.get(conversation.id).status === "idle");
  const moved = store.listEvents(conversation.id).findLast(({ event }) => event.type === "profile-changed")?.event;
  expect(moved).toMatchObject({ profileName: "Claude B", freshSession: true, handsOver: true });
  expect(second!.resumed).toEqual([]);
  const runtime = (conversations as unknown as { runtime(id: string): { roomContextLost?: boolean } }).runtime(conversation.id);
  expect(runtime.roomContextLost).toBe(true);

  await conversations.send(conversation.id, "and now", []);
  await until(() => second!.prompts.length === 1 && conversations.get(conversation.id).status === "idle");
  expect(second!.prompts[0]!.join("")).not.toContain("<mirador-handover>");
});

test("a side chat stays on its agent once it has begun", async () => {
  const { conversations, conversation, agents } = serviceOnTwoAgents();
  const first = agents[0]!;
  const sideChat = conversations.startSideChat(conversation.id, "What does this do");
  await until(() => first.prompts.length === 1 && conversations.get(sideChat.id).status === "idle");

  await expect(conversations.setProfile(sideChat.id, "p2")).rejects.toBeInstanceOf(HostProblemError);
  expect(conversations.get(sideChat.id).harness).toBe("opencode");
});

test("a side chat whose profile switch starts a fresh session is told again what it is and the main conversation", async () => {
  const { conversations, conversation, agents } = serviceOn([
    { id: "p1", name: "Claude A", harness: "claude", environment: `CLAUDE_CONFIG_DIR=${join(scratch, "claude-side-a")}` },
    { id: "p2", name: "Claude B", harness: "claude", environment: `CLAUDE_CONFIG_DIR=${join(scratch, "claude-side-b")}` },
  ]);
  const [first, second] = agents;
  await conversations.send(conversation.id, "plan the parser", []);
  await until(() => first!.prompts.length === 1 && conversations.get(conversation.id).status === "idle");
  const sideChat = conversations.startSideChat(conversation.id, "What does this do");
  await until(() => first!.prompts.length === 2 && conversations.get(sideChat.id).status === "idle");

  await conversations.setProfile(sideChat.id, "p2");
  await until(() => conversations.get(sideChat.id).status === "idle");
  await conversations.send(sideChat.id, "and now", []);
  await until(() => second!.prompts.length === 1 && conversations.get(sideChat.id).status === "idle");
  const prompt = second!.prompts[0]!;
  expect(prompt.some((text) => text.includes("<mirador-side-chat>") && text.includes("User: plan the parser"))).toBe(true);
  expect(prompt.some((text) => text.includes("<mirador-handover>") && text.includes("User: What does this do"))).toBe(true);
  expect(prompt.at(-1)).toBe("and now");
  expect(first!.prompts).toHaveLength(2);
});

test("a side chat whose profile switch cannot resume its session is told again what it is, the main conversation and what it said", async () => {
  const folder = join(scratch, `claude-side-shared-${crypto.randomUUID()}`);
  const { conversations, conversation, agents } = serviceOn(
    [
      { id: "p1", name: "Claude A", harness: "claude", environment: `CLAUDE_CONFIG_DIR=${folder}` },
      { id: "p2", name: "Claude B", harness: "claude", environment: `CLAUDE_CONFIG_DIR=${folder}` },
    ],
    [],
    ["p2"],
  );
  const [first, second] = agents;
  await conversations.send(conversation.id, "plan the parser", []);
  await until(() => first!.prompts.length === 1 && conversations.get(conversation.id).status === "idle");
  const sideChat = conversations.startSideChat(conversation.id, "What does this do");
  await until(() => first!.prompts.length === 2 && conversations.get(sideChat.id).status === "idle");

  await conversations.setProfile(sideChat.id, "p2");
  await until(() => conversations.get(sideChat.id).status === "idle");
  expect(second!.resumed).toEqual(["p1-session-2"]);
  await conversations.send(sideChat.id, "and now", []);
  await until(() => second!.prompts.length === 1 && conversations.get(sideChat.id).status === "idle");
  const prompt = second!.prompts[0]!;
  expect(prompt.some((text) => text.includes("<mirador-side-chat>") && text.includes("User: plan the parser"))).toBe(true);
  expect(prompt.some((text) => text.includes("<mirador-handover>") && text.includes("User: What does this do"))).toBe(true);
  expect(prompt.at(-1)).toBe("and now");
  expect(first!.prompts).toHaveLength(2);
});

test("a side chat whose profile switch starts a fresh session is told again what it is after a restart before its next message", async () => {
  const { store, conversations, conversation, agents } = serviceOn([
    { id: "p1", name: "Claude A", harness: "claude", environment: `CLAUDE_CONFIG_DIR=${join(scratch, "claude-side-restart-a")}` },
    { id: "p2", name: "Claude B", harness: "claude", environment: `CLAUDE_CONFIG_DIR=${join(scratch, "claude-side-restart-b")}` },
  ]);
  const [first] = agents;
  await conversations.send(conversation.id, "plan the parser", []);
  await until(() => first!.prompts.length === 1 && conversations.get(conversation.id).status === "idle");
  const sideChat = conversations.startSideChat(conversation.id, "What does this do");
  await until(() => first!.prompts.length === 2 && conversations.get(sideChat.id).status === "idle");
  await conversations.setProfile(sideChat.id, "p2");
  await until(() => conversations.get(sideChat.id).status === "idle");

  const restarted = new ConversationService(store, new Hub(), loadConfig({ MIRADOR_DATA_DIR: join(scratch, `data-${crypto.randomUUID()}`) }), { mute() {}, unmute() {} } as never, {} as never, {} as never, new SystemNotifications(store, new Hub()));
  const second = agentOf("claude", "p2-after-restart");
  (restarted as unknown as { agentProcesses: Map<string, unknown> }).agentProcesses.set("p2", second.agent);
  await restarted.send(sideChat.id, "and now", []);
  await until(() => second.prompts.length === 1 && restarted.get(sideChat.id).status === "idle");
  const prompt = second.prompts[0]!;
  expect(prompt.some((text) => text.includes("<mirador-side-chat>") && text.includes("User: plan the parser"))).toBe(true);
  expect(prompt.some((text) => text.includes("<mirador-handover>") && text.includes("User: What does this do"))).toBe(true);
  expect(prompt.at(-1)).toBe("and now");

  await restarted.send(sideChat.id, "and then", []);
  await until(() => second.prompts.length === 2 && restarted.get(sideChat.id).status === "idle");
  expect(second.prompts[1]).toEqual(["and then"]);
});

test("a session whose resume fails as the next message opens it, after a restart, hears the conversation before that message, and the message once", async () => {
  const { store, conversations, conversation, agents } = serviceOn([{ id: "p1", name: "Claude", harness: "claude" }]);
  const [first] = agents;
  await conversations.send(conversation.id, "plan the parser", []);
  await until(() => first!.prompts.length === 1 && conversations.get(conversation.id).status === "idle");

  const restarted = new ConversationService(store, new Hub(), loadConfig({ MIRADOR_DATA_DIR: join(scratch, `data-${crypto.randomUUID()}`) }), { mute() {}, unmute() {} } as never, {} as never, {} as never, new SystemNotifications(store, new Hub()));
  const sessionGone = agentOf("claude", "p1-again", false, true);
  (restarted as unknown as { agentProcesses: Map<string, unknown> }).agentProcesses.set("p1", sessionGone.agent);
  await restarted.send(conversation.id, "go on", []);
  await until(() => sessionGone.prompts.length === 1 && restarted.get(conversation.id).status === "idle");

  expect(sessionGone.resumed).toEqual(["p1-session-1"]);
  const [brief, message] = sessionGone.prompts[0]!;
  expect(brief).toContain("previous session could not be reopened");
  expect(brief).toContain("<conversation>\nUser: plan the parser\n</conversation>");
  expect(message).toBe("go on");
});
