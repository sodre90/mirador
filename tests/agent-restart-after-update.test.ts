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

const scratch = realpathSync.native(mkdtempSync(join(tmpdir(), "agent-restart-after-update-")));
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

/** One profile's fake shared agent process, replaced by a fresh one once stopped, whose prompts are held until released. */
function setUpAgent(harness: HarnessId) {
  const dir = mkdtempSync(join(scratch, `${harness}-`));
  const project = join(dir, "project");
  mkdirSync(project, { recursive: true });
  const store = new Store(":memory:");
  store.saveProfile(profileOf("p1", harness));
  store.insertWorkspace({ id: "w1", name: "app", path: project, defaultLaunch: { harness, profileId: "p1" }, createdAt: 1 });
  const conversations = new ConversationService(
    store,
    new Hub(),
    loadConfig({ MIRADOR_DATA_DIR: join(dir, "data"), MIRADOR_AGENT_RELEASES: "off" }),
    { mute: () => {}, unmute: () => {} } as never,
    { deleteConversation: () => {} } as never,
    { deleteConversation: () => {} } as never,
    new SystemNotifications(store, new Hub()),
  );
  const internal = conversations as unknown as {
    agentProcesses: Map<string, unknown>;
    mcpServer: () => { type: "http"; name: string; url: string; headers: [] };
    harnessFor: () => unknown;
  };
  internal.mcpServer = () => ({ type: "http", name: "canvas", url: "http://127.0.0.1:1/mcp", headers: [] });

  const held: ((response: acp.PromptResponse) => void)[] = [];
  const stopped: number[] = [];
  let started = 0;
  let sessions = 0;
  const makeProcess = () => {
    const number = ++started;
    return {
      number,
      spec: { id: harness, label: harness, environment: {} },
      start: async () => ({ agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} } } }),
      newSession: async () => ({ sessionId: `s-${++sessions}`, configOptions: [] }),
      resumeSession: async ({ sessionId }: { sessionId: string }) => ({ sessionId, configOptions: [] }),
      loadSession: async ({ sessionId }: { sessionId: string }) => ({ sessionId, configOptions: [] }),
      prompt: () => new Promise<acp.PromptResponse>((resolve) => held.push(resolve)),
      cancel: async () => {},
      closeSession: async () => {},
      stop: async () => {
        stopped.push(number);
        held.splice(0).forEach((resolve) => resolve({ stopReason: "cancelled" }));
      },
    };
  };
  internal.harnessFor = () => {
    const existing = internal.agentProcesses.get("p1");
    if (existing) return existing;
    const fresh = makeProcess();
    internal.agentProcesses.set("p1", fresh);
    return fresh;
  };
  const finishHeldTurns = () => held.splice(0).forEach((resolve) => resolve({ stopReason: "end_turn" }));
  const processNow = () => (internal.agentProcesses.get("p1") as { number: number } | undefined)?.number;
  return { conversations, held, stopped, finishHeldTurns, processNow };
}

async function waitFor(check: () => boolean) {
  const deadline = Date.now() + 5_000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("Timed out waiting for condition");
    await Bun.sleep(10);
  }
}

test("an updated agent that runs one process for all its conversations restarts only once its turn ends, and its next turn runs on a fresh process", async () => {
  const { conversations, held, stopped, finishHeldTurns, processNow } = setUpAgent("opencode");
  const conversation = conversations.create("w1");
  const turn = conversations.prompt(conversation.id, "Long work");
  await waitFor(() => held.length === 1);

  conversations.restartAgentOnceIdle("opencode");
  await Bun.sleep(50);
  expect(stopped).toEqual([]);

  finishHeldTurns();
  await turn;
  await waitFor(() => stopped.length === 1);
  expect(stopped).toEqual([1]);
  expect(processNow()).toBeUndefined();

  const next = conversations.prompt(conversation.id, "More work");
  await waitFor(() => held.length === 1);
  expect(processNow()).toBe(2);
  finishHeldTurns();
  await next;
  expect(stopped).toEqual([1]);
});

test("an updated agent whose process has nothing at work restarts at once", async () => {
  const { conversations, held, stopped, finishHeldTurns } = setUpAgent("codex");
  const conversation = conversations.create("w1");
  const turn = conversations.prompt(conversation.id, "Quick");
  await waitFor(() => held.length === 1);
  finishHeldTurns();
  await turn;

  conversations.restartAgentOnceIdle("codex");
  await waitFor(() => stopped.length === 1);
});

test("an update of another agent, or of one that starts its program for each session, leaves the process running", async () => {
  for (const [harness, updated] of [
    ["opencode", "codex"],
    ["claude", "claude"],
    ["pi", "pi"],
  ] as const) {
    const { conversations, held, stopped, finishHeldTurns } = setUpAgent(harness);
    const conversation = conversations.create("w1");
    const turn = conversations.prompt(conversation.id, "Quick");
    await waitFor(() => held.length === 1);
    finishHeldTurns();
    await turn;

    conversations.restartAgentOnceIdle(updated);
    await Bun.sleep(50);
    expect(stopped).toEqual([]);
  }
});
