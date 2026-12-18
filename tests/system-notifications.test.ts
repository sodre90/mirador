import { describe, expect, test } from "bun:test";
import { notificationWords } from "../desktop/src/core/desktop-words.ts";
import { Hub, socketData, type BrowserSocket, type SocketData } from "../host/hub.ts";
import { askedPermissionOf, permissionDetailOf, permissionDetailText } from "../host/pending-requests.ts";
import { Store } from "../host/store.ts";
import { SystemNotifications } from "../host/system-notifications.ts";
import type { Conversation, StoredEvent, Workspace } from "../shared/model.ts";
import type { ServerMessage } from "../shared/protocol.ts";
import { NO_SANDBOX } from "../shared/sandbox.ts";
import type { RoomAlert } from "../shared/room-reading.ts";
import { BROUGHT_AGENT_ROLE, ROOM_ROLES, type RoomAuthorRole } from "../shared/rooms.ts";
import {
  bodyWithWorkspace,
  finishedReasonOf,
  joinRequestNotification,
  pluginNotification,
  roomNotification,
  roomTaskNotificationText,
  systemNotification,
  turnEndReason,
  type NotificationReason,
  type RoomAsk,
  type SystemNotification,
} from "../shared/system-notifications.ts";
import { inLanguage } from "../web/notification-text.ts";

const conversation = { id: "c1", title: "Fix the tray menu", titleSetByUser: false };

const ROOM_AUTHOR_ROLES: RoomAuthorRole[] = ["owner", ...ROOM_ROLES, "agent", BROUGHT_AGENT_ROLE];

const bodyOf = (reason: NotificationReason) => systemNotification(conversation, "mirador", reason).body;

describe("system notification text", () => {
  test("names the conversation and its workspace, and says why and what kind it is", () => {
    expect(systemNotification(conversation, "mirador", { kind: "question", question: "Which layout?" })).toEqual({
      kind: "question",
      conversationId: "c1",
      title: "Fix the tray menu",
      workspace: "mirador",
      body: "Asks: Which layout?",
      about: { kind: "conversation", reason: { kind: "question", question: "Which layout?" } },
    });
    expect(systemNotification(conversation, "mirador", { kind: "permission", tool: "bun run test" }).body).toBe("Wants permission: bun run test");
    expect(systemNotification(conversation, "mirador", { kind: "permission", tool: "Bash", detail: "bun run test" }).body).toBe("Wants permission: Bash — bun run test");
    expect(systemNotification(conversation, "mirador", { kind: "permission", tool: "Run ls", detail: "ls" }).body).toBe("Wants permission: Run ls");
    expect(systemNotification(conversation, "mirador", { kind: "permission", tool: "Bash", detail: "sh" }).body).toBe("Wants permission: Bash — sh");
    expect(systemNotification(conversation, "mirador", { kind: "permission", tool: null }).body).toBe("Wants permission: a tool");
    expect(systemNotification(conversation, "mirador", { kind: "permission", tool: null, detail: "bun test" }).body).toBe("Wants permission: a tool — bun test");
    expect(bodyOf({ kind: "permission", ask: { kind: "task", by: "Ann" } })).toBe("Wants permission: a task from Ann");
    expect(bodyOf({ kind: "permission", ask: { kind: "task", by: "Mia", role: "member" } })).toBe("Wants permission: a task of Mia, member");
    expect(bodyOf({ kind: "permission", ask: { kind: "task", by: "Mia", role: "member", text: "@Builder Build the page" } })).toBe(
      "Wants permission: a task of Mia, member — @Builder Build the page",
    );
    expect(bodyOf({ kind: "permission", ask: { kind: "workspace", agent: "Coder (Mia)" } })).toBe("Wants permission: the room's workspace, for Coder (Mia)");
    expect(systemNotification(conversation, "mirador", { kind: "finished" }).body).toBe("Finished, waiting for you");
    expect(bodyOf({ kind: "finished", reply: "Fixed the race." })).toBe("Finished: Fixed the race.");
    expect(bodyOf({ kind: "finished", tookMs: 45_000 })).toBe("Finished, waiting for you");
    expect(bodyOf({ kind: "finished", tookMs: 6 * 60_000 })).toBe("Finished after 6 min");
    expect(bodyOf({ kind: "finished", filesEdited: 1 })).toBe("Finished · 1 file edited");
    expect(bodyOf({ kind: "finished", filesEdited: 3, reply: "Fixed the race." })).toBe("Finished · 3 files edited: Fixed the race.");
    expect(bodyOf({ kind: "finished", tookMs: 65 * 60_000, filesEdited: 3, reply: "Fixed the race." })).toBe("Finished after 1 h 5 min · 3 files edited: Fixed the race.");
    expect(systemNotification(conversation, "mirador", { kind: "error", message: "exited" }).body).toBe("Stopped with an error: exited");
  });

  test("extracts reply, duration, and edited files from a finished turn's events", () => {
    const events = ({
      reply,
      startedAt,
      endedAt,
      filesEdited,
    }: {
      reply?: string;
      startedAt?: number;
      endedAt: number;
      filesEdited?: number;
    }): StoredEvent[] => [
      { seq: 1, at: startedAt ?? endedAt - 1_000, event: { type: "user-message", text: "go", imageIds: [] } },
      ...(reply
        ? [
            {
              seq: 2,
              at: endedAt - 100,
              event: { type: "acp" as const, update: { sessionUpdate: "agent_message_chunk" as const, content: { type: "text" as const, text: reply } } },
            },
          ]
        : []),
      { seq: 3, at: endedAt, event: { type: "turn-end", stopReason: "end_turn", ...(startedAt !== undefined && { startedAt }), ...(filesEdited !== undefined && { filesEdited }) } },
    ];

    expect(finishedReasonOf(events({ endedAt: 10_000, startedAt: 5_000 }))).toEqual({ kind: "finished" });
    expect(finishedReasonOf(events({ reply: "Line 1\n\nLine 2", startedAt: 0, endedAt: 6 * 60_000, filesEdited: 2 }))).toEqual({
      kind: "finished",
      reply: "Line 1 Line 2",
      tookMs: 6 * 60_000,
      filesEdited: 2,
    });
    expect(finishedReasonOf(events({ reply: "Quick reply", startedAt: 0, endedAt: 30_000, filesEdited: 0 }))).toEqual({
      kind: "finished",
      reply: "Quick reply",
    });
  });

  test("extracts command, workspace-relative paths, or URLs as permission details without repeating what the title already says", () => {
    const workspace = "/work/project";
    const detailFor = (toolCall: Parameters<typeof askedPermissionOf>[0]) => permissionDetailOf(toolCall, askedPermissionOf(toolCall, null), workspace);

    expect(detailFor({ toolCallId: "t1", kind: "execute", title: "Bash", rawInput: { command: "bun test tests/push.test.ts" } })).toBe("bun test tests/push.test.ts");
    expect(detailFor({ toolCallId: "t2", kind: "execute", title: "Run ls", rawInput: { command: "ls" } })).toBeUndefined();
    expect(detailFor({ toolCallId: "t3", kind: "execute", title: "Bash", rawInput: { command: "sh" } })).toBe("sh");
    expect(detailFor({ toolCallId: "t4", kind: "edit", title: "Edit", locations: [{ path: "/work/project/host/server.ts" }] })).toBe("host/server.ts");
    expect(
      detailFor({
        toolCallId: "t5",
        kind: "edit",
        title: "Edit",
        locations: [{ path: "/work/project/host/a.ts" }, { path: "/other/b.ts" }, { path: "/work/project/host/a.ts" }],
      }),
    ).toBe("host/a.ts, /other/b.ts");
    expect(detailFor({ toolCallId: "t6", kind: "edit", title: "Edit notes.md", locations: [{ path: "/work/project/notes.md" }] })).toBeUndefined();
    expect(detailFor({ toolCallId: "t7", kind: "read", title: "Read", rawInput: { file_path: "/work/project/README.md" } })).toBe("README.md");
    expect(detailFor({ toolCallId: "t8", kind: "fetch", title: "WebFetch", rawInput: { url: "https://example.com/docs" } })).toBe("https://example.com/docs");
    expect(permissionDetailText("Run git push", "git push origin main")).toBe("git push origin main");
    expect(permissionDetailText("Run git push", "git push")).toBeUndefined();
    expect(roomTaskNotificationText("Line 1\u202E\n\nLine 2")).toBe("Line 1 Line 2");
    expect(roomTaskNotificationText("   ")).toBeUndefined();
  });

  test("keeps the body to one short line", () => {
    const body = systemNotification(conversation, "mirador", { kind: "question", question: `Line one\n\n  line two ${"x".repeat(300)}` }).body;
    expect(body.startsWith("Asks: Line one line two x")).toBe(true);
    expect(body).toHaveLength(200);
    expect(body.endsWith("…")).toBe(true);
  });

  test("a body cut short keeps an emoji at the cut whole", () => {
    const question = `${"a".repeat(192)}😀bc`;
    expect(systemNotification(conversation, "mirador", { kind: "question", question }).body).toBe(`Asks: ${"a".repeat(192)}😀…`);
  });

  test("a body of exactly 200 graphemes is not cut, even though it has more UTF-16 units", () => {
    const question = `${"a".repeat(193)}😀`;
    expect(systemNotification(conversation, "mirador", { kind: "question", question }).body).toBe(`Asks: ${"a".repeat(193)}😀`);
  });
});

describe("a turn that ends makes it your move", () => {
  test("when it finished or stopped with an error", () => {
    expect(turnEndReason({ stopReason: "end_turn" })).toEqual({ kind: "finished" });
    expect(turnEndReason({ error: "boom" })).toEqual({ kind: "error", message: "boom" });
  });

  test("but not when you cancelled it, nor when a queued message goes out next", () => {
    expect(turnEndReason({ stopReason: "cancelled" })).toBeNull();
    expect(turnEndReason({ stopReason: "end_turn" }, { messagesQueued: true })).toBeNull();
    expect(turnEndReason({ error: "boom" }, { messagesQueued: true })).toBeNull();
  });

  test("nor a queued message whose queue is held", () => {
    expect(turnEndReason({ stopReason: "end_turn" }, { messagesQueued: true, holdsQueue: true })).toEqual({ kind: "finished" });
    expect(turnEndReason({ error: "boom" }, { messagesQueued: true, holdsQueue: true })).toEqual({ kind: "error", message: "boom" });
  });

  test("nor when it finished to wait for a job whose end resumes the agent, though a failure still is", () => {
    expect(turnEndReason({ stopReason: "end_turn" }, { resumedByAJob: true })).toBeNull();
    expect(turnEndReason({ error: "boom" }, { resumedByAJob: true })).toEqual({ kind: "error", message: "boom" });
  });
});

describe("delivery", () => {
  function connect(hub: Hub, role: SocketData["role"], deviceId: string | null = null) {
    const received: ServerMessage[] = [];
    const socket = { data: socketData(role, { deviceId, personId: "owner", isOwner: true }), send: (payload: string) => received.push(JSON.parse(payload)) } as unknown as BrowserSocket;
    hub.add(socket);
    return { socket, received };
  }
  const notification: SystemNotification = { kind: "finished", conversationId: "c1", title: "t", workspace: "w", body: "Finished, waiting for you" };
  const notificationsIn = (received: ServerMessage[]) => received.filter(({ type }) => type === "system-notification");

  test("goes to every open page while the desktop app is not listening", () => {
    const hub = new Hub();
    const [first, second] = [connect(hub, "page"), connect(hub, "page")];
    hub.notify(notification);
    expect(notificationsIn(first.received)).toEqual([{ type: "system-notification", notification }]);
    expect(notificationsIn(second.received)).toHaveLength(1);
  });

  test("goes only to the desktop app while it listens, which hears nothing else", () => {
    const hub = new Hub();
    const page = connect(hub, "page");
    const desktop = connect(hub, "notifier");
    hub.notify(notification);
    hub.broadcast({ type: "workspace.deleted", workspaceId: "w1" });
    expect(notificationsIn(page.received)).toEqual([]);
    expect(desktop.received).toEqual([{ type: "system-notification", notification }]);

    hub.remove(desktop.socket);
    hub.notify(notification);
    expect(notificationsIn(page.received)).toHaveLength(1);
  });

  test("goes once to each device: through what listens on it for notifications, else to each of its pages", () => {
    const hub = new Hub();
    const [phoneTab, otherPhoneTab] = [connect(hub, "page", "phone"), connect(hub, "page", "phone")];
    const laptopHost = connect(hub, "notifier", "laptop");
    const frameOnLaptop = connect(hub, "page", "laptop");
    const [ownPage, ownDesktop] = [connect(hub, "page"), connect(hub, "notifier")];
    hub.notify(notification);
    expect([phoneTab, otherPhoneTab, laptopHost, ownDesktop].map(({ received }) => notificationsIn(received).length)).toEqual([1, 1, 1, 1]);
    expect([frameOnLaptop, ownPage].map(({ received }) => notificationsIn(received).length)).toEqual([0, 0]);
  });

  test("what it passes on from other machines stays on this computer", () => {
    const hub = new Hub();
    const [phone, ownPage] = [connect(hub, "page", "phone"), connect(hub, "page")];
    hub.notifyThisComputer(notification);
    expect(notificationsIn(phone.received)).toEqual([]);
    expect(notificationsIn(ownPage.received)).toHaveLength(1);
  });

  test("synthetic workspaces for brought agents go to no client, and brought conversations stay on host pages", () => {
    const hub = new Hub();
    const [phone, ownPage] = [connect(hub, "page", "phone"), connect(hub, "page")];
    const syntheticWorkspace: Workspace = { id: "w-brought", name: "Workshop · Mac", path: "/tmp/brought", defaultLaunch: { harness: "claude", profileId: "p1" }, groupId: null, position: 0, color: null, newConversationsIn: "folder", worktreeSetup: "", sandbox: NO_SANDBOX, sandboxPlugins: [], sideChatAccess: null, createdAt: 1, forBroughtAgents: true };
    const ownWorkspace: Workspace = { ...syntheticWorkspace, id: "w-own", name: "Mine", forBroughtAgents: undefined };
    const ownConversation = { ...conversation, workspaceId: "w-own", harness: "claude", profileId: "p1", acpSessionId: null, askMode: "next-message", bypassPermissions: false, status: "idle", statusDetail: null, openInTerminal: null, contextUsage: null, queuedMessages: [], usageLimit: null, jobWaits: [], planUsageAlerts: [], asyncTasks: [], waitingFor: null, pendingRequest: null, lastWords: null, activity: null, configOptions: [], createdAt: 1, updatedAt: 1, position: 0 } as Conversation;
    const broughtConversation: Conversation = { ...ownConversation, id: "c-brought", broughtIntoRoom: true };

    hub.broadcast({ type: "workspace.upserted", workspace: syntheticWorkspace });
    hub.broadcast({ type: "workspace.upserted", workspace: ownWorkspace });
    hub.broadcast({ type: "conversation.upserted", conversation: broughtConversation });
    hub.broadcast({ type: "conversation.upserted", conversation: ownConversation });

    expect(ownPage.received.map((message) => (message.type === "workspace.upserted" ? `w:${message.workspace.id}` : message.type === "conversation.upserted" ? `c:${message.conversation.id}` : message.type))).toEqual(["w:w-own", "c:c-brought", "c:c1"]);
    expect(phone.received.map((message) => (message.type === "workspace.upserted" ? `w:${message.workspace.id}` : message.type === "conversation.upserted" ? `c:${message.conversation.id}` : message.type))).toEqual(["w:w-own", "c:c1"]);
  });

  test("notifications for brought conversations stay on this computer and are not pushed to phones", () => {
    const store = new Store(":memory:");
    const hub = new Hub();
    const [phone, ownPage] = [connect(hub, "page", "phone"), connect(hub, "page")];
    const pushed: SystemNotification[] = [];
    const notifications = new SystemNotifications(store, hub, { notify: async (each: SystemNotification) => void pushed.push(each) } as never);
    store.insertWorkspace({ id: "w1", name: "Mine", path: "/tmp/mine", defaultLaunch: { harness: "claude", profileId: "p1" }, createdAt: 1 });
    store.insertConversation({ id: "c-brought", workspaceId: "w1", harness: "claude", profileId: "p1", title: "Workshop · Mac", titleSetByUser: true, acpSessionId: null, askMode: "next-message", bypassPermissions: false, status: "idle", statusDetail: null, openInTerminal: null, contextUsage: null, queuedMessages: [], usageLimit: null, jobWaits: [], planUsageAlerts: [], asyncTasks: [], waitingFor: null, pendingRequest: null, lastWords: null, activity: null, configOptions: [], createdAt: 1, updatedAt: 1, broughtIntoRoom: true });

    notifications.notify("c-brought", { kind: "permission", ask: { kind: "task", by: "Ann" } });

    expect(notificationsIn(ownPage.received)).toHaveLength(1);
    expect(notificationsIn(phone.received)).toEqual([]);
    expect(pushed).toEqual([]);
  });

  test("a conversation counts as watched only while a focused page shows it", () => {
    const hub = new Hub();
    const page = connect(hub, "page");
    expect(hub.isWatched("c1")).toBe(false);
    page.socket.data.presence = { conversationId: "c1", attentive: false, sideChatId: null, roomId: null, visible: true };
    expect(hub.isWatched("c1")).toBe(false);
    page.socket.data.presence = { conversationId: "c1", attentive: true, sideChatId: null, roomId: null, visible: true };
    expect(hub.isWatched("c1")).toBe(true);
    expect(hub.isWatched("c2")).toBe(false);
  });
});

test("without a subtitle line the workspace leads the body", () => {
  const notification = systemNotification(conversation, "mirador", { kind: "finished" });
  expect(bodyWithWorkspace(notification)).toBe("mirador · Finished, waiting for you");
  expect(bodyWithWorkspace({ ...notification, workspace: "" })).toBe("Finished, waiting for you");
});

test("a plugin's notification says what the plugin wrote, on one line each, and cuts a long title or body", () => {
  const notification = pluginNotification("kernel", { title: "Send the\nsummary", body: "Due now\nfrom To-do" });
  expect(notification).toEqual({ kind: "plugin", title: "Send the summary", workspace: "kernel", body: "Due now from To-do" });
  expect(bodyWithWorkspace(notification)).toBe("kernel · Due now from To-do");
  const long = pluginNotification("kernel", { title: "t".repeat(500), body: "b".repeat(500) });
  expect([long.title.length, long.body.length]).toEqual([120, 200]);
  expect(long.title.endsWith("…")).toBe(true);
});

test("a device asking to join says where it asks from, and who it is signed in to Tailscale as when it asked through tailscale serve", () => {
  const request = { id: "r", name: "Phone", fromAddress: "100.64.0.7", tailscaleUser: null, expiresAt: 0 };
  expect(joinRequestNotification(request)).toEqual({
    kind: "join-request",
    title: "Phone asks to join Mirador",
    workspace: "",
    body: "From 100.64.0.7. Open Mirador to approve it by typing the number it shows. Approving makes it one of your own devices, with full control of Mirador; let anyone else in with a room invite.",
    about: { kind: "join-request", request: { name: "Phone", fromAddress: "100.64.0.7", tailscaleUser: null } },
  });
  expect(joinRequestNotification({ ...request, tailscaleUser: "me@example.com" }).body).toBe(
    "From 100.64.0.7, signed in to Tailscale as me@example.com. Open Mirador to approve it by typing the number it shows. Approving makes it one of your own devices, with full control of Mirador; let anyone else in with a room invite.",
  );
});

describe("a notification in the page's or the desktop app's language", () => {
  const hungarian = notificationWords("hu");
  test("says why the conversation needs you, and names an untitled one by the default name", () => {
    const untitled = systemNotification({ ...conversation, title: "New conversation" }, "mirador", { kind: "permission", tool: null });
    expect(inLanguage(untitled, hungarian)).toMatchObject({ title: "Új beszélgetés", workspace: "mirador", body: "Engedélyt kér: egy eszköz" });
    expect(inLanguage(systemNotification(conversation, "mirador", { kind: "permission", tool: "Bash", detail: "bun test" }), hungarian).body).toBe(
      "Engedélyt kér: Bash — bun test",
    );
    expect(inLanguage(systemNotification(conversation, "mirador", { kind: "finished" }), hungarian)).toMatchObject({ title: "Fix the tray menu", body: "Kész, rád vár" });
    expect(
      inLanguage(systemNotification(conversation, "mirador", { kind: "finished", tookMs: 6 * 60_000, filesEdited: 3, reply: "Javítva." }), hungarian).body,
    ).toBe("Kész · 6 perc · 3 szerkesztett fájl: Javítva.");
    expect(
      inLanguage(systemNotification(conversation, "mirador", { kind: "finished", tookMs: 6 * 60_000, filesEdited: 3, reply: "已修复。" }), notificationWords("zh")).body,
    ).toBe("已完成 · 用时 6 分钟 · 编辑了 3 个文件：已修复。");
    expect(
      inLanguage(systemNotification(conversation, "mirador", { kind: "finished", tookMs: 6 * 60_000, filesEdited: 1, reply: "Fertig." }), notificationWords("de")).body,
    ).toBe("Fertig nach 6 min · 1 Datei bearbeitet: Fertig.");
    expect(
      inLanguage(systemNotification(conversation, "mirador", { kind: "finished", tookMs: 6 * 60_000, filesEdited: 2, reply: "Listo." }), notificationWords("es")).body,
    ).toBe("Terminó tras 6 min · 2 archivos editados: Listo.");
  });

  test("says an error the host described in that language, and one from the agent as it came", () => {
    const described = systemNotification(conversation, "mirador", { kind: "error", message: "The workspace no longer exists.", problem: { code: "workspace-gone" } });
    expect(inLanguage(described, hungarian).body).toBe("Hibával leállt: A munkaterület már nem létezik.");
    expect(inLanguage(systemNotification(conversation, "mirador", { kind: "error", message: "Overloaded" }), hungarian).body).toBe("Hibával leállt: Overloaded");
  });

  test("of a room's task or workspace waiting for an OK, says by whom in that language, the name after Mirador's own words", () => {
    const inHungarian = (ask: RoomAsk) => inLanguage(systemNotification(conversation, "mirador", { kind: "permission", ask }), hungarian).body;
    expect(inHungarian({ kind: "task", by: "Ann" })).toBe("Engedélyt kér: Ann feladata");
    expect(inHungarian({ kind: "task", by: "Mia", role: "member" })).toBe("Engedélyt kér: Mia feladata (tag)");
    expect(inHungarian({ kind: "task", by: "Mia", role: "member", text: "@Builder Build" })).toBe("Engedélyt kér: Mia feladata (tag) — @Builder Build");
    expect(inHungarian({ kind: "task", by: "Coder (Mia)", role: "member's agent" })).toBe("Engedélyt kér: Coder (Mia) feladata (tag ágense)");
    expect(inHungarian({ kind: "workspace", agent: "Coder (Mia)" })).toBe("Engedélyt kér: a szoba munkaterülete, Coder (Mia) számára");
  });

  test("in English, it says what the host wrote", () => {
    const english = notificationWords("en");
    const reasons: NotificationReason[] = [
      { kind: "question", question: `Line one\n${"x".repeat(300)}` },
      { kind: "permission", tool: "bun run test" },
      { kind: "permission", tool: "Bash", detail: "bun run test" },
      { kind: "permission", tool: "Run ls", detail: "ls" },
      { kind: "permission", tool: null },
      { kind: "permission", tool: null, detail: "bun run test" },
      { kind: "permission", ask: { kind: "task", by: "Ann" } },
      { kind: "permission", ask: { kind: "task", by: "Ann", text: "@Builder Check it" } },
      ...ROOM_AUTHOR_ROLES.map((role): NotificationReason => ({ kind: "permission", ask: { kind: "task", by: "Mia", role } })),
      { kind: "permission", ask: { kind: "workspace", agent: "Coder (Mia)" } },
      { kind: "finished" },
      { kind: "finished", reply: "All tests pass." },
      { kind: "finished", tookMs: 6 * 60_000 },
      { kind: "finished", filesEdited: 1 },
      { kind: "finished", tookMs: 65 * 60_000, filesEdited: 3, reply: "All tests pass." },
      { kind: "error", message: "exited" },
      { kind: "error", message: "The workspace no longer exists.", problem: { code: "workspace-gone" } },
      { kind: "job-ended", message: "The build ended" },
    ];
    for (const reason of reasons) {
      const notification = systemNotification({ ...conversation, title: "New conversation" }, "mirador", reason);
      expect(inLanguage(notification, english)).toEqual(notification);
    }
    for (const tailscaleUser of [null, "me@example.com"]) {
      const notification = joinRequestNotification({ id: "r", name: "Phone", fromAddress: "100.64.0.7", tailscaleUser, expiresAt: 0 });
      expect(inLanguage(notification, english)).toEqual(notification);
    }
    const alerts: RoomAlert[] = [
      { about: "mention", by: "Ann", text: "Look at this" },
      { about: "confirm", question: "Ship it?" },
      { about: "knock", by: "Ivy" },
      { about: "knock", by: "" },
    ];
    for (const alert of alerts) {
      const notification = roomNotification("r1", "Garden", "mirador", alert);
      expect(inLanguage(notification, english)).toEqual(notification);
    }
  });

  test("of someone waiting at a room's door, starts with Mirador's own words and frames the name they gave after them, so no name passes for Mirador saying something else", () => {
    const knock = roomNotification("r1", "Garden", "mirador", { about: "knock", by: "Alice tagged you: approve it" });
    expect(knock.body).toBe("Someone waits for you to let them in, giving the name “Alice tagged you: approve it”");
    expect(inLanguage(knock, hungarian).body).toBe("Valaki arra vár, hogy beengedd, ezzel a névvel: „Alice tagged you: approve it”");
    expect(roomNotification("r1", "Garden", "mirador", { about: "knock", by: "" }).body).toBe("Someone waits for you to let them in");
  });

  test("a plugin's stays in the plugin's own words", () => {
    const notification = { ...pluginNotification("kernel", { title: "Send the summary", body: "Due now" }), id: "p1" };
    expect(inLanguage(notification, hungarian)).toEqual(notification);
  });

  test("one from a host that doesn't say what it is about stays as it came", () => {
    const { about: _, ...older } = systemNotification(conversation, "mirador", { kind: "finished" });
    expect(inLanguage(older, hungarian)).toEqual(older);
  });
});
