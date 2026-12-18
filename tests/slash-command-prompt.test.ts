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
import type { Profile } from "../shared/model.ts";

const scratch = realpathSync.native(mkdtempSync(join(tmpdir(), "slash-command-prompt-")));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const profile: Profile = {
  id: "p1",
  name: "Claude",
  harness: "claude",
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
};

test("slash commands reach the agent without notes, plugin reminders or held plan-usage alerts ahead of them, leaving them for the next message", async () => {
  const project = join(scratch, "project");
  const dataDir = join(scratch, "data");
  mkdirSync(project, { recursive: true });
  mkdirSync(dataDir, { recursive: true });
  const store = new Store(":memory:");
  store.saveProfile(profile);
  store.insertWorkspace({ id: "w1", name: "app", path: project, defaultLaunch: { harness: "claude", profileId: "p1" }, createdAt: 1 });

  const conversations = new ConversationService(
    store,
    new Hub(),
    loadConfig({ MIRADOR_DATA_DIR: dataDir }),
    { mute: () => {} } as never,
    {} as never,
    {} as never,
    new SystemNotifications(store, new Hub()),
  );

  const prompts: acp.ContentBlock[][] = [];
  const internal = conversations as unknown as {
    agentProcesses: Map<string, unknown>;
    mcpServer: (conversationId: string) => { type: "http"; name: string; url: string; headers: [] };
    planUsageAlerts: { arm: (id: string, req: unknown, at: number) => { id: string }; hold: (id: string, alert: unknown, firing: unknown) => void; heldIn: (id: string) => unknown[] };
  };
  internal.mcpServer = () => ({ type: "http", name: "canvas", url: "http://127.0.0.1:1/mcp", headers: [] });
  internal.agentProcesses.set("p1", {
    spec: { id: "claude", label: "Claude", environment: {} },
    start: async () => ({ agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {}, fork: {} } } }),
    newSession: async () => ({ sessionId: "s1", configOptions: [] }),
    prompt: async (_sessionId: string, prompt: acp.ContentBlock[]) => {
      prompts.push(prompt);
      return { stopReason: "end_turn" as const };
    },
    stop: async () => ({ kind: "stopped" as const }),
  });

  let canvasNoteHeard = 0;
  let canvasNotePending = true;
  conversations.hearCanvasNotesFrom((_conversationId, { fromUser }) => [
    ...(canvasNotePending
      ? [
          {
            text: "A plugin setting changed.",
            heard: () => {
              canvasNoteHeard++;
              canvasNotePending = false;
            },
          },
        ]
      : []),
    ...(fromUser ? [{ text: "Delegate: hand broad reading to a scout.", heard: () => {} }] : []),
  ]);

  const conversation = conversations.create("w1");
  const armed = internal.planUsageAlerts.arm(
    conversation.id,
    { kind: "arm", window: "fiveHour", percent: 80, deliver: "next-step", whenIdle: "next-message", message: "Wrap up." },
    100,
  );
  internal.planUsageAlerts.hold(conversation.id, armed, { usedPercent: 85, resetsAt: 5000, at: 200 });

  await conversations.send(conversation.id, "/compact");

  expect(prompts).toHaveLength(1);
  expect(prompts[0]).toEqual([{ type: "text", text: "/compact" }]);
  expect(canvasNoteHeard).toBe(0);
  expect(internal.planUsageAlerts.heldIn(conversation.id)).toHaveLength(1);

  await conversations.send(conversation.id, "Continue the work.");

  expect(prompts).toHaveLength(2);
  expect(prompts[1]!.map((block) => (block.type === "text" ? block.text : ""))).toEqual([
    expect.stringContaining("Wrap up."),
    "A plugin setting changed.\n\nDelegate: hand broad reading to a scout.\n\nContinue the work.",
  ]);
  expect(canvasNoteHeard).toBe(1);
  expect(internal.planUsageAlerts.heldIn(conversation.id)).toHaveLength(0);
});
