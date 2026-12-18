import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type * as acp from "@agentclientprotocol/sdk";
import { RequestError } from "@agentclientprotocol/sdk/unstable";
import { CANVAS_GUIDANCE_URI, vibeCanvasGuidance } from "../host/acp/harnesses.ts";
import { canvasInstructions, namesItsOwnConversation, titleGuidance } from "../host/canvas/guidance.ts";
import { loadConfig } from "../host/config.ts";
import { ConversationService } from "../host/conversations.ts";
import { Hub } from "../host/hub.ts";
import { Store } from "../host/store.ts";
import { SystemNotifications } from "../host/system-notifications.ts";
import type { HarnessId, Profile } from "../shared/model.ts";

const scratch = realpathSync.native(mkdtempSync(join(tmpdir(), "vibe-canvas-guidance-")));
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

type Replay = (sessionId: string) => acp.SessionNotification[];
/** What the agent keeps of each session it was prompted in, as Vibe does, outliving Mirador's host. */
type Histories = Map<string, acp.ContentBlock[]>;

function storeWith(harness: HarnessId) {
  const project = join(scratch, crypto.randomUUID());
  mkdirSync(project, { recursive: true });
  const store = new Store(":memory:");
  store.saveProfile(profileOf("p1", harness));
  store.insertWorkspace({ id: "w1", name: "app", path: project, defaultLaunch: { harness, profileId: "p1" }, createdAt: 1 });
  return store;
}

function hostOn(
  store: Store,
  harness: HarnessId,
  {
    replay = () => [],
    failFirstPrompt = false,
    histories = new Map(),
    forkError,
  }: { replay?: Replay; failFirstPrompt?: boolean; histories?: Histories; forkError?: Error } = {},
) {
  const dataDir = join(scratch, crypto.randomUUID());
  mkdirSync(dataDir, { recursive: true });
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
    handleSessionUpdate: (notification: acp.SessionNotification) => void;
    mcpServer: (conversationId: string) => { type: "http"; name: string; url: string; headers: [] };
  };
  internal.mcpServer = () => ({ type: "http", name: "canvas", url: "http://127.0.0.1:1/mcp", headers: [] });
  const calls = { newSession: 0, resumed: [] as string[], loaded: [] as string[], closed: [] as string[], forks: [] as { sessionId: string; mcpServers?: unknown[] }[], prompts: [] as acp.ContentBlock[][] };
  const open = new Set<string>();
  const historyOf = (sessionId: string) => (histories.get(sessionId) ?? []).map((content) => ({ sessionId, update: { sessionUpdate: "user_message_chunk" as const, content } }));
  let promptsToFail = failFirstPrompt ? 1 : 0;
  internal.agentProcesses.set("p1", {
    spec: { id: harness, label: harness, environment: {} },
    start: async () => ({ agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {}, fork: {} } } }),
    newSession: async () => {
      const sessionId = `fresh-${++calls.newSession}`;
      open.add(sessionId);
      return { sessionId, configOptions: [] };
    },
    resumeSession: async ({ sessionId }: { sessionId: string }) => {
      calls.resumed.push(sessionId);
      open.add(sessionId);
      return { sessionId, configOptions: [] };
    },
    loadSession: async ({ sessionId }: { sessionId: string }) => {
      calls.loaded.push(sessionId);
      open.add(sessionId);
      [...replay(sessionId), ...historyOf(sessionId)].forEach((notification) => internal.handleSessionUpdate(notification));
      return { configOptions: [] };
    },
    forkSession: async ({ sessionId, mcpServers }: { sessionId: string; mcpServers?: unknown[] }) => {
      calls.forks.push({ sessionId, mcpServers });
      if (forkError) throw forkError;
      if (harness === "vibe" && !open.has(sessionId)) throw new RequestError(-32602, `Session not found: ${sessionId}`, { session_id: sessionId });
      open.add(`${sessionId}-fork`);
      histories.set(`${sessionId}-fork`, [...(histories.get(sessionId) ?? [])]);
      return { sessionId: `${sessionId}-fork` };
    },
    prompt: async (sessionId: string, prompt: acp.ContentBlock[]) => {
      calls.prompts.push(prompt);
      histories.set(sessionId, [...(histories.get(sessionId) ?? []), ...prompt]);
      if (promptsToFail-- > 0) throw new Error("the agent went away");
      return { stopReason: "end_turn" as const };
    },
    setSessionConfigOption: async () => ({ configOptions: [] }),
    closeSession: async (sessionId: string) => {
      calls.closed.push(sessionId);
      open.delete(sessionId);
    },
    stop: async () => {},
  });
  return { conversations, calls };
}

const guidanceIn = (prompt: acp.ContentBlock[] | undefined) =>
  (prompt ?? []).filter((block) => block.type === "resource" && block.resource.uri === CANVAS_GUIDANCE_URI);

const replayedGuidance = (sessionId: string): acp.SessionNotification => ({
  sessionId,
  update: { sessionUpdate: "user_message_chunk", content: vibeCanvasGuidance("as-needed", "http://assets.example") },
});

const replayedWords = (sessionId: string, text: string): acp.SessionNotification => ({
  sessionId,
  update: { sessionUpdate: "user_message_chunk", content: { type: "text", text } },
});

test("Vibe's guidance is the canvas server's instructions, without asking it to name the conversation, which it does itself", () => {
  const guidance = vibeCanvasGuidance("as-needed", "http://assets.example");
  expect(guidance).toEqual({
    type: "resource",
    resource: { uri: CANVAS_GUIDANCE_URI, mimeType: "text/plain", text: `# Canvas server instructions\n${canvasInstructions("http://assets.example")}` },
    _meta: { automatic: true },
  });
  expect(guidance.type === "resource" && "text" in guidance.resource && guidance.resource.text).not.toContain(titleGuidance());
  expect(namesItsOwnConversation("vibe")).toBe(true);
});

test("a new Vibe session hears the canvas guidance once, after the first message's own words", async () => {
  const store = storeWith("vibe");
  const { conversations, calls } = hostOn(store, "vibe");
  const conversation = conversations.create("w1");
  await conversations.prompt(conversation.id, "Draw the architecture");
  await conversations.prompt(conversation.id, "Now the sequence");
  expect(calls.prompts).toHaveLength(2);
  expect(calls.prompts[0]![0]).toMatchObject({ type: "text", text: expect.stringContaining("Draw the architecture") });
  expect(guidanceIn(calls.prompts[0])).toHaveLength(1);
  expect(calls.prompts[0]!.at(-1)).toEqual(guidanceIn(calls.prompts[0])[0]!);
  expect(guidanceIn(calls.prompts[1])).toEqual([]);
});

test("a slash command Vibe runs itself leaves the guidance for the next message", async () => {
  const store = storeWith("vibe");
  const { conversations, calls } = hostOn(store, "vibe");
  const conversation = conversations.create("w1");
  await conversations.prompt(conversation.id, "  /mcp");
  await conversations.prompt(conversation.id, "Show me a chart");
  expect(guidanceIn(calls.prompts[0])).toEqual([]);
  expect(guidanceIn(calls.prompts[1])).toHaveLength(1);
});

test("a message that never reached Vibe leaves the guidance for the next one", async () => {
  const store = storeWith("vibe");
  const { conversations, calls } = hostOn(store, "vibe", { failFirstPrompt: true });
  const conversation = conversations.create("w1");
  await conversations.prompt(conversation.id, "First");
  await conversations.prompt(conversation.id, "Again");
  expect(guidanceIn(calls.prompts[0])).toHaveLength(1);
  expect(guidanceIn(calls.prompts.at(-1))).toHaveLength(1);
});

test("a Vibe session reopened after a host restart is loaded, and isn't told the guidance its history holds", async () => {
  const store = storeWith("vibe");
  const histories: Histories = new Map();
  const before = hostOn(store, "vibe", { histories });
  const conversation = before.conversations.create("w1");
  await before.conversations.prompt(conversation.id, "Before the restart");
  expect(guidanceIn(before.calls.prompts[0])).toHaveLength(1);

  const after = hostOn(store, "vibe", { histories });
  await after.conversations.prompt(conversation.id, "After the restart");
  expect(after.calls.loaded).toEqual(["fresh-1"]);
  expect(after.calls.resumed).toEqual([]);
  expect(after.calls.newSession).toBe(0);
  expect(guidanceIn(after.calls.prompts[0])).toEqual([]);
  const replayed = store.listEvents(conversation.id).filter(({ event }) => event.type === "acp" && event.update.sessionUpdate === "user_message_chunk");
  expect(replayed).toEqual([]);
});

test("a Vibe session that heard only a slash command before a host restart is told the guidance after it", async () => {
  const store = storeWith("vibe");
  const histories: Histories = new Map();
  const before = hostOn(store, "vibe", { histories });
  const conversation = before.conversations.create("w1");
  await before.conversations.prompt(conversation.id, "/mcp");

  const after = hostOn(store, "vibe", { histories });
  await after.conversations.prompt(conversation.id, "Draw it");
  expect(after.calls.loaded).toEqual(["fresh-1"]);
  expect(guidanceIn(after.calls.prompts[0])).toHaveLength(1);
});

test("a side chat on a copy of a Vibe session is told the guidance only when the copy doesn't hold it", async () => {
  for (const [first, owed] of [
    ["Draw the architecture", 0],
    ["/mcp", 1],
  ] as const) {
    const store = storeWith("vibe");
    const { conversations, calls } = hostOn(store, "vibe");
    const conversation = conversations.create("w1");
    await conversations.prompt(conversation.id, first);
    conversations.startSideChat(conversation.id, "What does it do?");
    const deadline = Date.now() + 5_000;
    while (calls.prompts.length < 2 && Date.now() < deadline) await Bun.sleep(10);
    expect(calls.prompts).toHaveLength(2);
    expect({ first, owed: guidanceIn(calls.prompts[1]).length }).toEqual({ first, owed });
    expect(calls.forks.map(({ mcpServers }) => mcpServers)).toEqual([[expect.objectContaining({ name: "canvas" })]]);
  }
});

test("an adopted Vibe session is told the guidance unless its history holds it, which the transcript leaves out", async () => {
  const store = storeWith("vibe");
  const { conversations, calls } = hostOn(store, "vibe", {
    replay: (sessionId) => (sessionId === "told" ? [replayedWords(sessionId, "Earlier"), replayedGuidance(sessionId)] : [replayedWords(sessionId, "Earlier")]),
  });
  const told = await conversations.adopt("w1", { harness: "vibe", profileId: "p1" }, { sessionId: "told", title: "Told" }, "continue");
  const untold = await conversations.adopt("w1", { harness: "vibe", profileId: "p1" }, { sessionId: "untold", title: "Untold" }, "continue");
  await conversations.prompt(told.id, "Carry on");
  await conversations.prompt(untold.id, "Carry on");
  expect(guidanceIn(calls.prompts[0])).toEqual([]);
  expect(guidanceIn(calls.prompts[1])).toHaveLength(1);
  const replayed = store.listEvents(told.id).flatMap(({ event }) => (event.type === "acp" && event.update.sessionUpdate === "user_message_chunk" ? [event.update.content] : []));
  expect(replayed).toEqual([{ type: "text", text: "Earlier" }]);
});

test("another agent's prompts carry no Vibe guidance", async () => {
  const store = storeWith("claude");
  const { conversations, calls } = hostOn(store, "claude");
  const conversation = conversations.create("w1");
  await conversations.prompt(conversation.id, "Hello");
  expect(guidanceIn(calls.prompts[0])).toEqual([]);
});

test("a Vibe session left behind by a host restart is opened to be forked into a side chat or a fork, and closed again", async () => {
  const store = storeWith("vibe");
  const histories: Histories = new Map();
  const before = hostOn(store, "vibe", { histories });
  const conversation = before.conversations.create("w1");
  await before.conversations.prompt(conversation.id, "Draw the architecture");

  const after = hostOn(store, "vibe", { histories });
  after.conversations.startSideChat(conversation.id, "What does it do?");
  const deadline = Date.now() + 5_000;
  while (after.calls.prompts.length < 1 && Date.now() < deadline) await Bun.sleep(10);
  expect(after.calls.loaded).toEqual(["fresh-1", "fresh-1-fork"]);
  expect(after.calls.closed).toContain("fresh-1");
  expect(after.calls.newSession).toBe(0);
  expect(guidanceIn(after.calls.prompts[0])).toEqual([]);

  const forked = after.conversations.fork(conversation.id);
  await after.conversations.prompt(forked.id, "Carry on in the fork");
  expect(after.calls.loaded.filter((id) => id === "fresh-1")).toHaveLength(2);
  expect(after.conversations.get(forked.id).acpSessionId).toBe("fresh-1-fork");
  expect(after.calls.newSession).toBe(0);
});

test("a fork Vibe refuses for another reason than a session not open is refused, and no session is opened or closed for it", async () => {
  const store = storeWith("vibe");
  const histories: Histories = new Map();
  const before = hostOn(store, "vibe", { histories });
  const conversation = before.conversations.create("w1");
  await before.conversations.prompt(conversation.id, "Draw the architecture");

  const after = hostOn(store, "vibe", { histories, forkError: new RequestError(-32603, "disk full") });
  const forked = after.conversations.fork(conversation.id);
  await after.conversations.prompt(forked.id, "Carry on in the fork");
  expect(after.calls.forks).toHaveLength(1);
  expect(after.calls.loaded).toEqual([]);
  expect(after.calls.closed).toEqual([]);
  expect(after.calls.prompts).toEqual([]);
});
