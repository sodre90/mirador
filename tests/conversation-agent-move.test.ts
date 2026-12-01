import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ContentBlock } from "@agentclientprotocol/sdk/unstable";
import { loadConfig } from "../host/config.ts";
import { ConversationService } from "../host/conversations.ts";
import { Hub } from "../host/hub.ts";
import { Store } from "../host/store.ts";
import { SystemNotifications } from "../host/system-notifications.ts";
import { HostProblemError } from "../shared/host-problems.ts";
import type { HarnessId } from "../shared/model.ts";

const scratch = mkdtempSync(join(tmpdir(), "conversation-agent-move-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** An agent that answers every message at once and writes down the texts of each message it got. */
function agentOf(harness: HarnessId) {
  const prompts: string[][] = [];
  let sessions = 0;
  const agent = {
    spec: { id: harness, label: harness },
    start: async () => ({}),
    newSession: async () => ({ sessionId: `${harness}-session-${++sessions}`, configOptions: [] }),
    prompt: async (_sessionId: string, prompt: ContentBlock[]) => {
      prompts.push(prompt.flatMap((block) => (block.type === "text" ? [block.text] : [])));
      return { stopReason: "end_turn" };
    },
    cancel: async () => {},
    closeSession: async () => {},
  };
  return { agent, prompts };
}

function serviceOnTwoAgents() {
  const store = new Store(":memory:");
  const project = join(scratch, `project-${crypto.randomUUID()}`);
  mkdirSync(project);
  const profile = { environment: "", prelaunch: "", model: null, mode: null, effort: null, bypassPermissions: false, askMode: "wait" as const, color: null, pluginsOff: [], createdAt: 1 };
  store.saveProfile({ ...profile, id: "p1", name: "Gemini", harness: "opencode" });
  store.saveProfile({ ...profile, id: "p2", name: "Work", harness: "pi" });
  store.insertWorkspace({ id: "w1", name: "p", path: project, defaultLaunch: { harness: "opencode", profileId: "p1" }, createdAt: 1 });
  const conversations = new ConversationService(store, new Hub(), loadConfig({ MIRADOR_DATA_DIR: join(scratch, `data-${crypto.randomUUID()}`) }), { mute() {}, unmute() {} } as never, {} as never, {} as never, new SystemNotifications(store, new Hub()));
  const first = agentOf("opencode");
  const second = agentOf("pi");
  const processes = (conversations as unknown as { agentProcesses: Map<string, unknown> }).agentProcesses;
  processes.set("p1", first.agent);
  processes.set("p2", second.agent);
  const conversation = conversations.create("w1", { harness: "opencode", profileId: "p1" });
  return { store, conversations, conversation, first, second };
}

async function until(condition: () => boolean, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("timed out waiting");
    await Bun.sleep(10);
  }
}

test("a begun conversation moves to another agent, which hears the conversation so far with its first message only", async () => {
  const { store, conversations, conversation, first, second } = serviceOnTwoAgents();
  await conversations.send(conversation.id, "plan the parser", []);
  await until(() => first.prompts.length === 1 && conversations.get(conversation.id).status === "idle");

  await conversations.setProfile(conversation.id, "p2");
  await until(() => conversations.get(conversation.id).status === "idle");
  expect(conversations.get(conversation.id).harness).toBe("pi");
  expect(store.listEvents(conversation.id).findLast(({ event }) => event.type === "profile-changed")?.event).toMatchObject({ agent: "pi", handsOver: true });

  await conversations.send(conversation.id, "go on", []);
  await until(() => second.prompts.length === 1 && conversations.get(conversation.id).status === "idle");
  const [brief, message] = second.prompts[0]!;
  expect(brief).toContain("<conversation>\nUser: plan the parser\n</conversation>");
  expect(brief).not.toContain("go on");
  expect(message).toBe("go on");

  await conversations.send(conversation.id, "and the tests", []);
  await until(() => second.prompts.length === 2);
  expect(second.prompts[1]).toEqual(["and the tests"]);
  expect(first.prompts).toHaveLength(1);
});

test("a side chat stays on its agent once it has begun", async () => {
  const { conversations, conversation, first } = serviceOnTwoAgents();
  const sideChat = conversations.startSideChat(conversation.id, "What does this do");
  await until(() => first.prompts.length === 1 && conversations.get(sideChat.id).status === "idle");

  await expect(conversations.setProfile(sideChat.id, "p2")).rejects.toBeInstanceOf(HostProblemError);
  expect(conversations.get(sideChat.id).harness).toBe("opencode");
});
