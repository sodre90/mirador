import { afterAll, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { UpdatableHarness } from "../shared/agent-updates.ts";
import type { ConversationEvent, HarnessId, Profile } from "../shared/model.ts";
import { loadConfig } from "../host/config.ts";
import { ConversationService } from "../host/conversations.ts";
import { Hub } from "../host/hub.ts";
import { Store } from "../host/store.ts";
import { SystemNotifications } from "../host/system-notifications.ts";

const scratch = realpathSync.native(mkdtempSync(join(tmpdir(), "agent-update-notices-")));

/** Stands in for an agent's program: it says it is 0.1.0, and its update says it updated. */
const program = join(scratch, "agent-program");
writeFileSync(program, '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "0.1.0"; else echo "updated with $1"; fi\n');
chmodSync(program, 0o755);

let requests = 0;
const feed = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch: () => {
    requests += 1;
    return Response.json({ version: "9.0.0", tag_name: "v9.0.0", latest: { cli: { version: "9.0.0" } } });
  },
});
afterAll(() => {
  feed.stop(true);
  rmSync(scratch, { recursive: true, force: true });
});

const programVariableOf: Record<UpdatableHarness, string | null> = {
  claude: "CLAUDE_CODE_EXECUTABLE",
  codex: "CODEX_PATH",
  opencode: null,
  pi: "PI_ACP_PI_COMMAND",
  antigravity: "AGY_PATH",
};

const profileOf = (id: string, harness: HarnessId, environment: string): Profile => ({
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

const environmentOf = (harness: UpdatableHarness) => {
  const variable = programVariableOf[harness];
  return variable ? { [variable]: program } : {};
};

/**
 * A conversation service whose profile p1 runs `harness` with the stand-in program, and p2 runs opencode, each on a fake
 * agent process that notes its agent when stopped.
 */
function setUp(harness: UpdatableHarness) {
  const dir = mkdtempSync(join(scratch, `${harness}-`));
  const project = join(dir, "project");
  mkdirSync(project, { recursive: true });
  const store = new Store(":memory:");
  const environmentLines = (agent: UpdatableHarness) => Object.entries(environmentOf(agent)).map(([name, value]) => `${name}=${value}`).join("\n");
  store.saveProfile(profileOf("p1", harness, environmentLines(harness)));
  store.saveProfile(profileOf("p2", "opencode", ""));
  store.insertWorkspace({ id: "w1", name: "app", path: project, defaultLaunch: { harness, profileId: "p1" }, createdAt: 1 });
  const conversations = new ConversationService(
    store,
    new Hub(),
    loadConfig({ MIRADOR_DATA_DIR: join(dir, "data"), MIRADOR_AGENT_RELEASES: "off", [`MIRADOR_${harness.toUpperCase()}_RELEASE_URL`]: `http://127.0.0.1:${feed.port}/${harness}` }),
    { mute: () => {}, unmute: () => {} } as never,
    { deleteConversation: () => {} } as never,
    { deleteConversation: () => {} } as never,
    new SystemNotifications(store, new Hub()),
  );
  const internal = conversations as unknown as {
    agentProcesses: Map<string, unknown>;
    mcpServer: () => { type: "http"; name: string; url: string; headers: [] };
    harnessFor: (launch: { harness: UpdatableHarness; profileId: string }) => unknown;
    ensureSession: (conversationId: string) => Promise<string>;
  };
  internal.mcpServer = () => ({ type: "http", name: "canvas", url: "http://127.0.0.1:1/mcp", headers: [] });
  const stopped: UpdatableHarness[] = [];
  let started = 0;
  internal.harnessFor = ({ harness: agent, profileId }) => {
    const existing = internal.agentProcesses.get(profileId);
    if (existing) return existing;
    const number = ++started;
    const fresh = {
      spec: { id: agent, label: agent, command: agent === "opencode" ? [program, "acp"] : [process.execPath, "acp.js"], environment: environmentOf(agent) },
      start: async () => ({ agentCapabilities: { loadSession: true } }),
      newSession: async () => ({ sessionId: `s-${number}`, configOptions: [] }),
      loadSession: async ({ sessionId }: { sessionId: string }) => ({ sessionId, configOptions: [] }),
      prompt: async () => ({ stopReason: "end_turn" }),
      cancel: async () => {},
      closeSession: async () => {},
      stop: async () => void stopped.push(agent),
    };
    internal.agentProcesses.set(profileId, fresh);
    return fresh;
  };
  const events = (conversationId: string) => store.listOutline(conversationId).map(({ event }) => event);
  const notices = (conversationId: string) => events(conversationId).filter((event): event is Extract<ConversationEvent, { type: "update-available" }> => event.type === "update-available");
  return { store, conversations, stopped, events, notices, openSession: (conversationId: string) => internal.ensureSession(conversationId) };
}

async function waitFor(check: () => boolean) {
  const deadline = Date.now() + 5_000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("Timed out waiting for condition");
    await Bun.sleep(10);
  }
}

test.skipIf(process.platform === "win32")("a new conversation of every agent says a newer release is out, with the command of the agent's own updater", async () => {
  for (const harness of ["claude", "codex", "opencode", "pi", "antigravity"] as const) {
    const { conversations, notices, openSession } = setUp(harness);
    const conversation = conversations.create("w1");
    await openSession(conversation.id);
    await waitFor(() => notices(conversation.id).length === 1);
    expect(notices(conversation.id)).toEqual([{ type: "update-available", harness, installed: "0.1.0", latest: "9.0.0", command: `${program} ${harness === "opencode" ? "upgrade" : "update"}` }]);
  }
});

test.skipIf(process.platform === "win32")("an agent the owner doesn't care about says nothing of its newer release, and asks no feed", async () => {
  const { store, conversations, notices, openSession } = setUp("codex");
  store.setAgentsWithoutUpdateNotices(["codex"]);
  requests = 0;
  const conversation = conversations.create("w1");
  await openSession(conversation.id);
  await Bun.sleep(100);
  expect(notices(conversation.id)).toEqual([]);
  expect(requests).toBe(0);
});

test.skipIf(process.platform === "win32")("the notice's update runs the updater as a ! command, then restarts the agent's idle process on the new program", async () => {
  const { conversations, stopped, events, notices, openSession } = setUp("codex");
  const conversation = conversations.create("w1");
  await openSession(conversation.id);
  await waitFor(() => notices(conversation.id).length === 1);

  await conversations.updateAgent(conversation.id, "codex");
  await waitFor(() => stopped.length === 1);
  const ran = events(conversation.id).filter((event) => event.type === "user-command" || event.type === "user-command-ended");
  expect(ran.map((event) => event.type)).toEqual(["user-command", "user-command-ended"]);
  expect(ran[0]).toMatchObject({ command: `${program} update` });
  expect(ran[1]).toMatchObject({ exitCode: 0 });
  expect(stopped).toEqual(["codex"]);
});

test.skipIf(process.platform === "win32")("a conversation moved to another agent before it began still updates the agent its notice is about", async () => {
  const { conversations, stopped, events, notices, openSession } = setUp("codex");
  const conversation = conversations.create("w1");
  await openSession(conversation.id);
  await waitFor(() => notices(conversation.id).length === 1);
  await conversations.setProfile(conversation.id, "p2");
  expect(conversations.get(conversation.id).harness).toBe("opencode");

  await conversations.updateAgent(conversation.id, "codex");
  await waitFor(() => stopped.length === 1);
  expect(events(conversation.id).find((event) => event.type === "user-command")).toMatchObject({ command: `${program} update` });
  expect(stopped).toEqual(["codex"]);
});

test.skipIf(process.platform === "win32")("a second update of an agent is refused while one runs, from the notice or from Settings, and goes once that one ended", async () => {
  const { conversations, stopped, notices, openSession } = setUp("codex");
  const conversation = conversations.create("w1");
  await openSession(conversation.id);
  await waitFor(() => notices(conversation.id).length === 1);
  const running = { code: "agent-update-running" };

  const fromSettings = Promise.withResolvers<number>();
  conversations.whileUpdatingAgent("codex", program, () => ({ exited: fromSettings.promise }));
  await expect(conversations.updateAgent(conversation.id, "codex")).rejects.toMatchObject({ problem: running });
  expect(() => conversations.whileUpdatingAgent("codex", program, () => ({ exited: new Promise<number>(() => {}) }))).toThrow(
    expect.objectContaining({ problem: { ...running, program } }),
  );
  fromSettings.resolve(1);
  await fromSettings.promise;

  const fromTheNotice = conversations.updateAgent(conversation.id, "codex");
  await expect(conversations.updateAgent(conversation.id, "codex")).rejects.toMatchObject({ problem: running });
  await fromTheNotice;
  await waitFor(() => stopped.length === 1);
  expect(stopped).toEqual(["codex"]);
});

test("an update that finished is heard of, one that failed is not", async () => {
  const { conversations } = setUp("codex");
  const heard: UpdatableHarness[] = [];
  conversations.hearAgentUpdatesWith((harness) => heard.push(harness));

  const failing = Promise.withResolvers<number>();
  conversations.whileUpdatingAgent("claude", program, () => ({ exited: failing.promise }));
  failing.resolve(1);
  const finishing = Promise.withResolvers<number>();
  await waitFor(() => {
    try {
      conversations.whileUpdatingAgent("claude", program, () => ({ exited: finishing.promise }));
      return true;
    } catch {
      return false;
    }
  });
  expect(heard).toEqual([]);
  finishing.resolve(0);
  await waitFor(() => heard.length === 1);
  expect(heard).toEqual(["claude"]);
});

test("runningAgentUpdates lists standalone updates while running and clears them on exit", async () => {
  const { conversations } = setUp("codex");
  expect(conversations.runningAgentUpdates()).toEqual([]);

  const first = Promise.withResolvers<number>();
  conversations.whileUpdatingAgent("codex", program, () => ({ terminalId: "term-1", exited: first.promise }), "p-codex");
  expect(conversations.runningAgentUpdates()).toEqual([{ harness: "codex", program, profileId: "p-codex", terminalId: "term-1" }]);

  // An update started without a standalone terminalId/profileId is not listed as a followable standalone update.
  const withoutTerminal = Promise.withResolvers<number>();
  conversations.whileUpdatingAgent("claude", "/bin/claude", () => ({ exited: withoutTerminal.promise }));
  expect(conversations.runningAgentUpdates()).toEqual([{ harness: "codex", program, profileId: "p-codex", terminalId: "term-1" }]);

  first.resolve(0);
  await waitFor(() => conversations.runningAgentUpdates().length === 0);

  const failing = Promise.withResolvers<number>();
  conversations.whileUpdatingAgent("codex", program, () => ({ terminalId: "term-2", exited: failing.promise }), "p-codex");
  expect(conversations.runningAgentUpdates()).toEqual([{ harness: "codex", program, profileId: "p-codex", terminalId: "term-2" }]);
  failing.resolve(2);
  await waitFor(() => conversations.runningAgentUpdates().length === 0);

  withoutTerminal.resolve(1);
  await withoutTerminal.promise;
});

test("an agent without a notice in the conversation has no updater to run from it", async () => {
  const { conversations } = setUp("codex");
  const conversation = conversations.create("w1");
  await expect(conversations.updateAgent(conversation.id, "pi")).rejects.toMatchObject({ problem: { code: "agent-has-no-such-command", line: "update" } });
});

test("the agents without update notices are kept once each, in the agents' order, leaving out any Mirador can't update", () => {
  const store = new Store(":memory:");
  expect(store.agentsWithoutUpdateNotices()).toEqual([]);
  store.setAgentsWithoutUpdateNotices(["pi", "codex", "pi"]);
  expect(store.agentsWithoutUpdateNotices()).toEqual(["codex", "pi"]);
  store.setAgentsWithoutUpdateNotices(["copilot" as UpdatableHarness, "vibe" as UpdatableHarness, "claude"]);
  expect(store.agentsWithoutUpdateNotices()).toEqual(["claude"]);
  store.setAgentsWithoutUpdateNotices([]);
  expect(store.agentsWithoutUpdateNotices()).toEqual([]);
});
