import { afterEach, beforeEach, expect, test } from "bun:test";
import type { ClientMessage, ServerMessage } from "../shared/protocol.ts";
import { connection, type ConnectionStatus } from "../web/connection.ts";
import { sideChatShownBeside, startSideChat } from "../web/side-chats.ts";

let dispatch!: (message: ServerMessage) => void;
let setStatus!: (status: ConnectionStatus) => void;
let sent: ClientMessage[] = [];

const listenerCount = () => {
  const internal = connection as unknown as { messageListeners: Set<unknown>; statusListeners: Set<unknown> };
  return { messages: internal.messageListeners.size, status: internal.statusListeners.size };
};

beforeEach(() => {
  sent = [];
  connection.useTransport({
    connect(onMessage, onStatus) {
      dispatch = onMessage;
      setStatus = onStatus;
      onStatus("open");
      onMessage({
        type: "snapshot",
        hostRunId: "test-run",
        you: "owner",
        ownerId: "owner",
        workspaces: [],
        workspaceGroups: [],
        conversations: [],
        rooms: [],
        roomConversations: [],
        roomApprovals: [],
        roomTasksWaiting: [],
        roomWorkspaceWaiting: [],
        roomInvites: [],
        roomJoiners: [],
        waitingToJoin: [],
        sandboxSetups: [],
        heldChanges: [],
        networkQuestions: [],
        sandboxesHoldingTooMany: [],
        sandboxFolders: [],
        sandboxImageFiles: [],
        broughtAgents: [],
        broughtTasks: [],
        broughtConversations: [],
        roomsWithPeopleHere: [],
        roomReadings: [],
        profiles: [],
        people: [],
        devices: [],
        machines: [],
        machineStatuses: [],
        promptTemplates: [],
        canvasUse: "normal",
        keepAwake: "never",
        reminderMorning: 540,
        keepDeletedCanvas: "month",
        olderAfter: "never",
        shareLasting: "day",
        conversationsShown: "all",
        sideChatAccess: "read-only",
        claudeProgram: { setting: "", found: null },
        scriptProgram: { setting: "", found: null },
        sandboxEngines: { available: false, why: "turned-off" },
        sandboxBaseImage: null,
        editor: { setting: { editor: "idea" }, found: [], opensIn: "IDEA" },
        machineName: "Test",
        computerName: "Test",
        pushRelay: { enabled: false, url: null },
        gifSearch: { enabled: false },
        avatar: null,
        voiceSettings: { enabled: false, language: "en", inputDeviceId: null, sendAutomatically: false, speakReplies: false, voice: null, rate: 1, engine: "system", model: null },
        voiceEngine: { kind: "unavailable" },
        installedApps: [],
        openApps: [],
        pluginUpdates: [],
        pluginUpdateMode: "ask",
        pluginsUpdatedAtStart: [],
        revokedPlugins: [],
        version: "0.0.0",
        newerVersion: null,
        configFile: { path: "", status: "missing" },
        homeDir: "/tmp",
      } as unknown as ServerMessage);
    },
    send(message) {
      sent.push(message);
    },
  });
  connection.connect();
});

afterEach(() => {
  setStatus("open");
});

test("startSideChat rejects with the host's error on conversation.side-chat.failed and unsubscribes its listeners", async () => {
  const before = listenerCount();
  const starting = startSideChat("c1", "What does this do?");
  const request = sent.find((message) => message.type === "conversation.side-chat.start");
  expect(request).toBeDefined();

  dispatch({
    type: "conversation.side-chat.failed",
    requestId: (request as Extract<ClientMessage, { type: "conversation.side-chat.start" }>).requestId,
    message: "That profile no longer exists.",
    problem: { code: "profile-gone" },
  });

  await expect(starting).rejects.toThrow(/profile/i);
  expect(listenerCount()).toEqual(before);
});

test("startSideChat rejects on timeout and unsubscribes its listeners", async () => {
  const before = listenerCount();
  const starting = startSideChat("c2", "Waiting forever", { timeoutMs: 30 });
  await expect(starting).rejects.toThrow(/timed out/i);
  expect(listenerCount()).toEqual(before);
});

test("startSideChat rejects if the host disconnects and unsubscribes its listeners", async () => {
  const before = listenerCount();
  const starting = startSideChat("c3", "Connection drops");
  setStatus("reconnecting");
  await expect(starting).rejects.toThrow(/Not connected/i);
  expect(listenerCount()).toEqual(before);
});

test("startSideChat runs onStarted before showing the side chat and unsubscribes its listeners", async () => {
  const before = listenerCount();
  const order: string[] = [];
  const starting = startSideChat("c4", "Works fine", {
    onStarted: () => {
      order.push(`onStarted:${sideChatShownBeside("c4") ? "shown" : "not-shown"}`);
    },
  });
  const request = sent.find((message) => message.type === "conversation.side-chat.start") as Extract<ClientMessage, { type: "conversation.side-chat.start" }>;
  dispatch({ type: "conversation.side-chat.started", requestId: request.requestId, sideChatId: "sc-4" });

  expect(await starting).toBe("sc-4");
  expect(order).toEqual(["onStarted:not-shown"]);
  expect(sideChatShownBeside("c4")).toEqual({ sideChatId: "sc-4" });
  expect(listenerCount()).toEqual(before);
});
