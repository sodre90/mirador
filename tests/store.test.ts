import { Database } from "bun:sqlite";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, setSystemTime, test } from "bun:test";
import type { CanvasItem, ContextUsage, Conversation, ConversationEvent, JobWait, Profile } from "../shared/model.ts";
import { Store } from "../host/store.ts";
import { defaultPromptTemplates } from "../shared/prompt-templates.ts";
import { sidebarIds, sidebarItems } from "../shared/sidebar-order.ts";
import { computerName } from "../host/machine-name.ts";
import { LONGEST_MACHINE_NAME } from "../shared/machines.ts";
import { ALL_OF_CLAUDE_SETUP } from "../shared/room-agent-setup.ts";
import { NO_SANDBOX } from "../shared/sandbox.ts";
import { messagesOfThread, unanswered } from "../shared/rooms.ts";

function seededStore() {
  const store = new Store(":memory:");
  store.insertWorkspace({ id: "w1", name: "project", path: "/tmp/project", defaultLaunch: { harness: "claude", profileId: null }, createdAt: 1 });
  const conversation: Conversation = {
    id: "c1",
    workspaceId: "w1",
    harness: "claude",
    profileId: null,
    title: "t",
    titleSetByUser: false,
    acpSessionId: null,
    askMode: "wait",
    bypassPermissions: false,
    status: "idle",
    statusDetail: null,
    openInTerminal: null,
    contextUsage: null,
    queuedMessages: [],
    usageLimit: null,
    jobWaits: [],
    planUsageAlerts: [],
    asyncTasks: [],
    waitingFor: null,
    pendingRequest: null,
    lastWords: null,
    activity: null,
    configOptions: [],
    position: 0,
    createdAt: 1,
    updatedAt: 1,
  };
  store.insertConversation(conversation);
  return { store, conversation };
}

const sidebarOrder = (store: Store) => sidebarIds(sidebarItems(store.listWorkspaces(), store.listWorkspaceGroups()));

const canvasItem: CanvasItem = { id: "i1", conversationId: "c1", kind: "show", title: "x", html: "<p>", status: "shown", createdAt: 1 };

const WAL_HEADER_BYTES = 32;
const WAL_FRAME_HEADER_BYTES = 24;

/** Each commit waits for the disk once, and leaves one frame in the write-ahead log that names the database's size. */
function commitsInWriteAheadLog(databasePath: string) {
  const log = readFileSync(`${databasePath}-wal`);
  const frameBytes = WAL_FRAME_HEADER_BYTES + log.readUInt32BE(8);
  const frameStarts = Array.from({ length: (log.length - WAL_HEADER_BYTES) / frameBytes }, (_, frame) => WAL_HEADER_BYTES + frame * frameBytes);
  return frameStarts.filter((start) => log.readUInt32BE(start + 4) !== 0).length;
}

describe("Store", () => {
  test("a new workspace and a new conversation go first, and they keep the order they are given", () => {
    const { store, conversation } = seededStore();
    store.insertWorkspace({ id: "w2", name: "second", path: "/tmp/second", defaultLaunch: { harness: "claude", profileId: null }, createdAt: 2 });
    const later = store.insertConversation({ ...conversation, id: "c2", createdAt: 2 });
    const elsewhere = store.insertConversation({ ...conversation, id: "c3", workspaceId: "w2", createdAt: 3 });
    expect(store.listWorkspaces().map(({ id }) => id)).toEqual(["w2", "w1"]);
    expect([later.position, elsewhere.position]).toEqual([-1, 0]);

    store.setSidebarOrder(["w1", "w2"]);
    store.setConversationOrder(["c1", "c2"]);
    expect(store.listWorkspaces().map(({ id }) => id)).toEqual(["w1", "w2"]);
    expect(store.findConversation("c1")?.position).toBe(0);
    expect(store.findConversation("c2")?.position).toBe(1);
  });

  test("keeps when the user last wrote and when the agent last finished, not counting messages from anything else", () => {
    const { store } = seededStore();
    const times = () => {
      const { lastMessageAt, lastReplyAt } = store.findConversation("c1")!;
      return { lastMessageAt, lastReplyAt };
    };
    expect(times()).toEqual({ lastMessageAt: undefined, lastReplyAt: undefined });
    for (const from of [{ fromScript: true }, { fromMirador: true }, { fromPlugin: true }] as object[]) {
      store.appendEvent("c1", { type: "user-message", text: "not the user", ...from } as ConversationEvent);
    }
    expect(times()).toEqual({ lastMessageAt: undefined, lastReplyAt: undefined });
    const written = store.appendEvent("c1", { type: "user-message", text: "hi" });
    expect(times()).toEqual({ lastMessageAt: written.at, lastReplyAt: undefined });
    const ended = store.appendEvent("c1", { type: "turn-end", stopReason: "end_turn" });
    expect(times()).toEqual({ lastMessageAt: written.at, lastReplyAt: ended.at });
  });

  test("an error that ends the turn counts as when the agent last finished, one beside the turn does not", () => {
    const { store } = seededStore();
    store.appendEvent("c1", { type: "error", message: "beside the turn" });
    expect(store.findConversation("c1")!.lastReplyAt).toBeUndefined();
    const failed = store.appendEvent("c1", { type: "error", message: "the turn failed", endsTurn: true });
    expect(store.findConversation("c1")!.lastReplyAt).toBe(failed.at);
  });

  test("a turn the host was killed in ends without counting as a reply", () => {
    const { store } = seededStore();
    const replied = store.appendEvent("c1", { type: "turn-end", stopReason: "end_turn" });
    store.appendEvent("c1", { type: "user-message", text: "go on" });
    const ended = store.endTurnCutShortByRestart("c1");
    expect(store.listEvents("c1").at(-1)).toMatchObject({ seq: ended.seq, event: { type: "turn-end", stopReason: "cancelled" } });
    expect(store.findConversation("c1")!.lastReplyAt).toBe(replied.at);
  });

  test("a rewind keeps the time of the last reply, not that of a turn the host was killed in", () => {
    const { store } = seededStore();
    setSystemTime(new Date("2026-10-02T10:00:00Z"));
    const replied = store.appendEvent("c1", { type: "turn-end", stopReason: "end_turn" });
    setSystemTime(new Date("2026-10-02T10:01:00Z"));
    store.appendEvent("c1", { type: "user-message", text: "go on" });
    setSystemTime(new Date("2026-10-02T10:02:00Z"));
    store.endTurnCutShortByRestart("c1");
    setSystemTime(new Date("2026-10-02T10:03:00Z"));
    const later = store.appendEvent("c1", { type: "turn-end", stopReason: "end_turn" });
    setSystemTime();

    store.deleteEventsFrom("c1", later.seq);
    expect(store.findConversation("c1")!.lastReplyAt).toBe(replied.at);
  });

  test("a database from before these times does not count a turn the host was killed in as a reply", () => {
    const path = join(mkdtempSync(join(tmpdir(), "mirador-order-")), "state.sqlite");
    const { conversation } = seededStore();
    const store = new Store(path);
    store.insertWorkspace({ id: "w1", name: "project", path: "/tmp/project", defaultLaunch: { harness: "claude", profileId: null }, createdAt: 1 });
    store.insertConversation(conversation);
    setSystemTime(new Date("2026-10-02T10:00:00Z"));
    const replied = store.appendEvent("c1", { type: "turn-end", stopReason: "end_turn" });
    setSystemTime(new Date("2026-10-02T10:01:00Z"));
    store.endTurnCutShortByRestart("c1");
    setSystemTime();
    const older = new Database(path);
    older.run("ALTER TABLE conversations DROP COLUMN last_message_at");
    older.run("ALTER TABLE conversations DROP COLUMN last_reply_at");
    older.close();

    expect(new Store(path).findConversation("c1")!.lastReplyAt).toBe(replied.at);
  });

  test("a database from before these times gets them from its events", () => {
    const path = join(mkdtempSync(join(tmpdir(), "mirador-order-")), "state.sqlite");
    const { conversation } = seededStore();
    const store = new Store(path);
    store.insertWorkspace({ id: "w1", name: "project", path: "/tmp/project", defaultLaunch: { harness: "claude", profileId: null }, createdAt: 1 });
    store.insertConversation(conversation);
    const written = store.appendEvent("c1", { type: "user-message", text: "hi" });
    store.appendEvent("c1", { type: "user-message", text: "from a script", fromScript: true } as ConversationEvent);
    const ended = store.appendEvent("c1", { type: "turn-end", stopReason: "end_turn" });
    const older = new Database(path);
    older.run("ALTER TABLE conversations DROP COLUMN last_message_at");
    older.run("ALTER TABLE conversations DROP COLUMN last_reply_at");
    older.close();

    expect(new Store(path).findConversation("c1")).toMatchObject({ lastMessageAt: written.at, lastReplyAt: ended.at });
  });

  test("a favourite survives saving a conversation read before it became one, and goes when removed", () => {
    const { store } = seededStore();
    const readBefore = store.findConversation("c1")!;
    store.setFavourite("c1", true);
    store.updateConversation(readBefore);
    expect(store.findConversation("c1")!.favourite).toBe(true);
    store.setFavourite("c1", false);
    expect(store.findConversation("c1")!.favourite).toBeUndefined();
  });

  test("room invites connect peer to peer until the owner chooses this machine's address", () => {
    const store = new Store(":memory:");
    expect(store.roomInvitesConnect()).toBe("peer-to-peer");
    store.setRoomInvitesConnect("address");
    expect(store.roomInvitesConnect()).toBe("address");
    store.setRoomInvitesConnect("peer-to-peer");
    expect(store.roomInvitesConnect()).toBe("peer-to-peer");
  });

  test("browser links connect peer to peer until the owner chooses this machine's address, apart from room invites", () => {
    const store = new Store(":memory:");
    expect(store.browserLinksConnect()).toBe("peer-to-peer");
    store.setBrowserLinksConnect("address");
    expect([store.browserLinksConnect(), store.roomInvitesConnect()]).toEqual(["address", "peer-to-peer"]);
  });

  test("remembers the chosen conversation order, and starts from the custom one", () => {
    const { store } = seededStore();
    expect(store.chosenConversationOrder()).toEqual({ by: "custom", direction: "ascending" });
    store.setChosenConversationOrder({ by: "reply", direction: "ascending" });
    expect(store.chosenConversationOrder()).toEqual({ by: "reply", direction: "ascending" });
  });

  test("numbers events per conversation from 1 in append order", () => {
    const { store } = seededStore();
    store.appendEvent("c1", { type: "user-message", text: "a" });
    store.appendEvent("c1", { type: "user-message", text: "b" });
    expect(store.listEvents("c1").map(({ seq }) => seq)).toEqual([1, 2]);
  });

  test("lists only the events of the types asked for, of that conversation, in order", () => {
    const { store, conversation } = seededStore();
    store.insertConversation({ ...conversation, id: "c2" });
    store.appendEvent("c1", { type: "user-message", text: "a" });
    store.appendEvent("c1", { type: "turn-end", stopReason: "end_turn" });
    store.appendEvent("c2", { type: "revert", revertId: "r0", toSeq: 1, restored: 0, removed: 0 });
    store.appendEvent("c1", { type: "revert", revertId: "r1", toSeq: 1, restored: 1, removed: 0 });
    store.appendEvent("c1", { type: "user-message", text: "b" });
    expect(store.listEventsOfTypes("c1", ["user-message", "revert"]).map(({ seq, event }) => [seq, event.type])).toEqual([
      [1, "user-message"],
      [3, "revert"],
      [4, "user-message"],
    ]);
  });

  test("finds the files kept for a turn by the seq of the message that began it", () => {
    const { store } = seededStore();
    store.appendEvent("c1", { type: "user-message", text: "a" });
    store.appendEvent("c1", { type: "files-kept", turnSeq: 1, checkpoint: "abc" });
    store.appendEvent("c1", { type: "user-message", text: "b" });
    expect(store.filesKeptFor("c1", 1)).toBe("abc");
    expect(store.filesKeptFor("c1", 3)).toBeNull();
  });

  test("the latest turn starts at the latest message whose files were kept, in the message or after it", () => {
    const { store } = seededStore();
    store.appendEvent("c1", { type: "user-message", text: "old", checkpoint: "abc" });
    expect(store.latestTurnStart("c1")).toMatchObject({ seq: 1, checkpoint: "abc" });
    store.appendEvent("c1", { type: "user-message", text: "new" });
    store.appendEvent("c1", { type: "files-kept", turnSeq: 2, checkpoint: "def" });
    store.appendEvent("c1", { type: "user-message", text: "joined" });
    expect(store.latestTurnStart("c1")).toMatchObject({ seq: 2, checkpoint: "def" });
  });

  test("with no files kept, the latest turn starts at the latest message", () => {
    const { store } = seededStore();
    store.appendEvent("c1", { type: "user-message", text: "a" });
    store.appendEvent("c1", { type: "user-message", text: "b" });
    expect(store.latestTurnStart("c1")).toMatchObject({ seq: 2, checkpoint: null });
  });

  test("dropping the events from a point on leaves the ones before, and does not hand their numbers out again", () => {
    const { store } = seededStore();
    ["a", "b", "c"].forEach((text) => store.appendEvent("c1", { type: "user-message", text }));
    store.deleteEventsFrom("c1", 2);
    expect(store.listEvents("c1").map(({ seq }) => seq)).toEqual([1]);
    store.appendEvent("c1", { type: "user-message", text: "d" });
    expect(store.listEvents("c1").map(({ seq }) => seq)).toEqual([1, 4]);
  });

  test("a rewind moves the times the sidebar orders by back to the events it leaves", () => {
    const { store } = seededStore();
    setSystemTime(new Date("2026-10-02T10:00:00Z"));
    const first = store.appendEvent("c1", { type: "user-message", text: "a" });
    setSystemTime(new Date("2026-10-02T10:01:00Z"));
    const ended = store.appendEvent("c1", { type: "turn-end", stopReason: "end_turn" });
    setSystemTime(new Date("2026-10-02T10:02:00Z"));
    const second = store.appendEvent("c1", { type: "user-message", text: "b" });
    setSystemTime(new Date("2026-10-02T10:03:00Z"));
    const failed = store.appendEvent("c1", { type: "error", message: "boom", endsTurn: true });
    setSystemTime();

    store.deleteEventsFrom("c1", failed.seq);
    expect(store.findConversation("c1")).toMatchObject({ lastMessageAt: second.at, lastReplyAt: ended.at });
    store.deleteEventsFrom("c1", second.seq);
    expect(store.findConversation("c1")).toMatchObject({ lastMessageAt: first.at, lastReplyAt: ended.at });
    store.deleteEventsFrom("c1", first.seq);
    expect(store.findConversation("c1")!.lastMessageAt).toBeUndefined();
    expect(store.findConversation("c1")!.lastReplyAt).toBeUndefined();
  });

  test("the numbers a rewind frees are not handed out again after reopening the database either", () => {
    const path = join(mkdtempSync(join(tmpdir(), "mirador-store-")), "state.sqlite");
    const store = new Store(path);
    store.insertWorkspace({ id: "w1", name: "project", path: "/tmp/project", defaultLaunch: { harness: "claude", profileId: null }, createdAt: 1 });
    store.insertConversation(seededStore().conversation);
    ["a", "b", "c"].forEach((text) => store.appendEvent("c1", { type: "user-message", text }));
    store.deleteEventsFrom("c1", 2);
    store.close();
    const reopened = new Store(path);
    reopened.appendEvent("c1", { type: "user-message", text: "d" });
    expect(reopened.listEvents("c1").map(({ seq }) => seq)).toEqual([1, 4]);
    reopened.close();
  });

  test("a phone whose last event a rewind took away while it was gone gets no continuation, however many events came since", () => {
    const { store } = seededStore();
    ["a", "b", "c", "d"].forEach((text) => store.appendEvent("c1", { type: "user-message", text }));
    const phoneHeldThrough = 4;
    expect(store.eventsMissedAfter("c1", phoneHeldThrough)).toEqual([]);
    store.deleteEventsFrom("c1", 3);
    ["e", "f", "g"].forEach((text) => store.appendEvent("c1", { type: "user-message", text }));
    expect(store.eventsMissedAfter("c1", phoneHeldThrough)).toBeNull();
    expect(store.eventsMissedAfter("c1", 2)?.map(({ seq }) => seq)).toEqual([5, 6, 7]);
    expect(store.eventsMissedAfter("c1", 7)).toEqual([]);
    expect(store.eventsMissedAfter("c1", 0)).toBeNull();
  });

  test("a turn is recorded while it runs, and taken once by the host that comes after the one it ran on", () => {
    const { store } = seededStore();
    store.turnStarted("c1");
    expect(store.takeTurnsInFlight()).toEqual(["c1"]);
    expect(store.takeTurnsInFlight()).toEqual([]);
    store.turnStarted("c1");
    store.turnEnded("c1");
    expect(store.takeTurnsInFlight()).toEqual([]);
  });

  test("the latest turns start at a user message, and the first turn takes along what came before it", () => {
    const { store } = seededStore();
    const reply = { type: "acp", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ok" } } } as const;
    store.appendEvent("c1", { type: "acp", update: { sessionUpdate: "available_commands_update", availableCommands: [] } });
    ["first", "second", "third"].forEach((text) => {
      store.appendEvent("c1", { type: "user-message", text });
      store.appendEvent("c1", reply);
    });
    expect(store.latestTurns("c1", 2)).toEqual({ fromSeq: 4, hasEarlier: true });
    expect(store.latestTurns("c1", 3)).toEqual({ fromSeq: 0, hasEarlier: false });
    expect(store.latestTurns("c1", 10)).toEqual({ fromSeq: 0, hasEarlier: false });
    expect(store.turnsBefore("c1", 4, 1)).toEqual({ fromSeq: 0, hasEarlier: false });
    expect(store.listEventsBetween("c1", 4, 6).map(({ seq }) => seq)).toEqual([4, 5]);
    expect(store.findEvent("c1", 6)?.event).toEqual({ type: "user-message", text: "third" });
    expect(store.findEvent("c1", 99)).toBeNull();
  });

  test("a page's part of the history is the newest whole turns that reach the size it is given, and the rest is earlier", () => {
    const { store } = seededStore();
    const reply = (text: string) => ({ type: "acp", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } }) as const;
    store.appendEvent("c1", { type: "acp", update: { sessionUpdate: "available_commands_update", availableCommands: [] } });
    ["first", "second", "third"].forEach((text) => {
      store.appendEvent("c1", { type: "user-message", text });
      store.appendEvent("c1", reply("x".repeat(1_000)));
    });
    expect(store.newestTurnsWithin("c1", Number.MAX_SAFE_INTEGER, 1)).toBe(6);
    expect(store.newestTurnsWithin("c1", Number.MAX_SAFE_INTEGER, 1_500)).toBe(4);
    expect(store.newestTurnsWithin("c1", 6, 1)).toBe(4);
    expect(store.newestTurnsWithin("c1", Number.MAX_SAFE_INTEGER, 1_000_000)).toBe(0);
    expect([5, 6, 7, 1].map((seq) => store.turnStartOf("c1", seq))).toEqual([4, 6, 6, 0]);
    expect([1, 2].map((seq) => store.hasEventsBefore("c1", seq))).toEqual([false, true]);
  });

  test("a tool call's raw output is the last one it reported, as stored", () => {
    const { store } = seededStore();
    const update = (rawOutput: unknown) => ({ type: "acp", update: { sessionUpdate: "tool_call_update", toolCallId: "t1", rawOutput } }) as ConversationEvent;
    store.appendEvent("c1", update({ output: "partial" }));
    store.appendEvent("c1", update({ output: "done", interrupted: false, metadata: { exit: 0 } }));
    store.appendEvent("c1", update(null));
    store.appendEvent("c1", { type: "acp", update: { sessionUpdate: "tool_call_update", toolCallId: "t2", status: "completed" } });
    expect(store.latestRawOutput("c1", "t1")).toEqual({ output: "done", interrupted: false, metadata: { exit: 0 } });
    expect(store.latestRawOutput("c1", "t2")).toBeNull();
  });

  test("a tool call's reports are its own in its conversation, the first and every update, in order", () => {
    const { store, conversation } = seededStore();
    store.insertConversation({ ...conversation, id: "c2" });
    const report = (sessionUpdate: string, toolCallId: string, status: string) => ({ type: "acp", update: { sessionUpdate, toolCallId, status } }) as ConversationEvent;
    store.appendEvent("c1", report("tool_call", "t1", "pending"));
    store.appendEvent("c1", report("tool_call", "t2", "pending"));
    store.appendEvent("c2", report("tool_call", "t1", "failed"));
    store.appendEvent("c1", { type: "user-message", text: "meanwhile" });
    store.appendEvent("c1", report("tool_call_update", "t1", "completed"));
    expect(store.toolCallReports("c1", "t1").map(({ status }) => status)).toEqual(["pending", "completed"]);
    expect(store.toolCallReports("c2", "t1").map(({ status }) => status)).toEqual(["failed"]);
    expect(store.toolCallReports("c1", "t3")).toEqual([]);
  });

  test("a conversation's messages, turn ends and tool calls are found among the agent's updates, without another conversation's", () => {
    const { store, conversation } = seededStore();
    store.insertConversation({ ...conversation, id: "c2" });
    const chunk = { type: "acp", update: { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "hmm" } } } as ConversationEvent;
    const toolCall = (sessionUpdate: string, toolCallId: string) => ({ type: "acp", update: { sessionUpdate, toolCallId } }) as ConversationEvent;
    store.appendEvent("c2", { type: "user-message", text: "elsewhere", imageIds: ["other"] });
    store.appendEvent("c2", { type: "turn-end", stopReason: "end_turn" });
    store.appendEvent("c2", toolCall("tool_call", "t0"));
    expect([store.firstMessageAt("c1"), store.lastUserMessageAt("c1"), store.latestTurnEvent("c1")]).toEqual([null, null, null]);

    store.appendEvent("c1", chunk);
    const first = store.appendEvent("c1", { type: "user-message", text: "first", imageIds: ["a", "b"] });
    store.appendEvent("c1", chunk);
    store.appendEvent("c1", toolCall("tool_call", "t1"));
    store.appendEvent("c1", chunk);
    store.appendEvent("c1", toolCall("tool_call_update", "t1"));
    store.appendEvent("c1", { type: "acp", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "done" } } });
    const ended = store.appendEvent("c1", { type: "turn-end", stopReason: "end_turn" });
    const second = store.appendEvent("c1", { type: "user-message", text: "second" });
    store.appendEvent("c1", toolCall("tool_call", "t2"));
    const failed = store.appendEvent("c1", { type: "error", message: "boom", endsTurn: true });
    store.appendEvent("c1", chunk);

    expect(store.firstMessageAt("c1")).toBe(first.at);
    expect(store.lastUserMessageAt("c1")).toBe(second.at);
    expect(store.turnEndTimes("c1")).toEqual([ended.at, failed.at]);
    expect(store.turnEndTimes("c1", second.seq)).toEqual([failed.at]);
    expect(store.sentImageIds("c1")).toEqual(["a", "b"]);
    expect(store.latestTurnEvent("c1")).toEqual({ type: "error", message: "boom", endsTurn: true });
    store.appendEvent("c1", { type: "usage-limit-wait-stopped" });
    expect(store.latestTurnEvent("c1")).toEqual({ type: "usage-limit-wait-stopped" });
    expect(store.toolCallEventsFrom("c1", 0).map(({ event }) => event.type === "acp" && event.update.sessionUpdate === "tool_call" && event.update.toolCallId)).toEqual(["t1", false, "t2"]);
    expect(store.toolCallEventsFrom("c1", second.seq).map(({ seq }) => seq)).toEqual([second.seq + 1]);
  });

  test("updates a conversation's persisted fields but always loads it idle", () => {
    const { store, conversation } = seededStore();
    store.saveProfile({ id: "p1", name: "work", harness: "claude", environment: "", prelaunch: "", model: null, mode: null, effort: null, bypassPermissions: false, askMode: "wait", color: null, pluginsOff: [], createdAt: 1 });
    const running: Conversation = { ...conversation, profileId: "p1", title: "renamed", askMode: "next-message", bypassPermissions: true, acpSessionId: "s1", status: "running" };
    store.updateConversation(running);
    expect(store.findConversation("c1")).toMatchObject({ profileId: "p1", title: "renamed", askMode: "next-message", bypassPermissions: true, acpSessionId: "s1", status: "idle" });
  });

  test("upserts canvas items by id", () => {
    const { store } = seededStore();
    store.saveCanvasItem(canvasItem);
    store.saveCanvasItem({ ...canvasItem, title: "y" });
    expect(store.listCanvasItems("c1").map(({ title }) => title)).toEqual(["y"]);
  });

  test("deleting a workspace removes its conversations, events and canvas items", () => {
    const { store } = seededStore();
    store.appendEvent("c1", { type: "user-message", text: "a" });
    store.saveCanvasItem(canvasItem);
    store.deleteWorkspace("w1");
    expect(store.listConversations()).toEqual([]);
    expect(store.listEvents("c1")).toEqual([]);
    expect(store.listCanvasItems("c1")).toEqual([]);
  });

  test("saves profiles and forgets a deleted one as a workspace default, keeping its agent", () => {
    const { store } = seededStore();
    const profile: Profile = { id: "p1", name: "work", harness: "opencode", environment: "A=1", prelaunch: "", model: null, mode: null, effort: null, bypassPermissions: false, askMode: "wait", color: null, pluginsOff: [], createdAt: 1 };
    store.saveProfile(profile);
    const changed = { ...profile, environment: "A=2", mode: "plan", effort: "high", bypassPermissions: true, askMode: "next-message" as const, color: "mint" as const };
    store.saveProfile(changed);
    store.setWorkspaceDefaultLaunch("w1", { harness: "opencode", profileId: "p1" });
    expect(store.listProfiles()).toEqual([changed]);
    expect(store.findWorkspace("w1")?.defaultLaunch).toEqual({ harness: "opencode", profileId: "p1" });
    store.deleteProfile("p1");
    expect(store.findWorkspace("w1")?.defaultLaunch).toEqual({ harness: "opencode", profileId: null });
  });

  test("remembers a workspace's colour until the user takes it away", () => {
    const { store } = seededStore();
    expect(store.findWorkspace("w1")?.color).toBeNull();
    store.setWorkspaceColor("w1", "sky");
    expect(store.findWorkspace("w1")?.color).toBe("sky");
    store.setWorkspaceColor("w1", null);
    expect(store.listWorkspaces()[0]?.color).toBeNull();
  });

  test("a new group goes first, before the workspaces too, and groups keep the order and names they are given", () => {
    const { store } = seededStore();
    store.insertWorkspaceGroup({ id: "g1", name: "Clients", parentId: null, createdAt: 1 });
    store.insertWorkspaceGroup({ id: "g2", name: "Own", parentId: null, createdAt: 2 });
    expect(sidebarOrder(store)).toEqual(["g2", "g1", "w1"]);
    store.setSidebarOrder(["g1", "w1", "g2"]);
    store.renameWorkspaceGroup("g1", "Customers");
    expect(store.listWorkspaceGroups().map(({ name }) => name)).toEqual(["Customers", "Own"]);
    expect(sidebarOrder(store)).toEqual(["g1", "w1", "g2"]);

    expect(store.findWorkspace("w1")?.groupId).toBeNull();
    store.setWorkspaceGroup("w1", "g1");
    expect(store.findWorkspace("w1")?.groupId).toBe("g1");
  });

  test("deleting a group leaves its workspaces where it was, in their order, in no group, and keeps the other groups'", () => {
    const { store } = seededStore();
    ["w2", "w3", "w4"].forEach((id, index) =>
      store.insertWorkspace({ id, name: id, path: `/tmp/${id}`, defaultLaunch: { harness: "claude", profileId: null }, createdAt: index + 2 }),
    );
    store.insertWorkspaceGroup({ id: "g1", name: "Gone", parentId: null, createdAt: 1 });
    store.insertWorkspaceGroup({ id: "g2", name: "Kept", parentId: null, createdAt: 2 });
    store.setWorkspaceGroup("w1", "g1");
    store.setWorkspaceGroup("w3", "g1");
    store.setWorkspaceGroup("w4", "g2");
    store.setSidebarOrder(["w2", "g1", "w1", "w3", "g2", "w4"]);

    store.deleteWorkspaceGroup("g1");
    expect(store.listWorkspaceGroups().map(({ id }) => id)).toEqual(["g2"]);
    expect(sidebarOrder(store)).toEqual(["w2", "w1", "w3", "g2", "w4"]);
    expect(store.listWorkspaces().map(({ id, groupId }) => [id, groupId])).toEqual([
      ["w2", null],
      ["w1", null],
      ["w3", null],
      ["w4", "g2"],
    ]);
  });

  test("a group goes into another and keeps it; deleting it leaves its workspaces and groups where it was, in the group it was in", () => {
    const { store } = seededStore();
    ["w2", "w3"].forEach((id, index) => store.insertWorkspace({ id, name: id, path: `/tmp/${id}`, defaultLaunch: { harness: "claude", profileId: null }, createdAt: index + 2 }));
    store.insertWorkspaceGroup({ id: "acme", name: "Acme", parentId: null, createdAt: 1 });
    store.insertWorkspaceGroup({ id: "billing", name: "Billing", parentId: "acme", createdAt: 2 });
    store.insertWorkspaceGroup({ id: "old", name: "Old", parentId: null, createdAt: 3 });
    store.setWorkspaceGroupParent("old", "billing");
    store.setWorkspaceGroup("w1", "billing");
    store.setWorkspaceGroup("w2", "old");
    store.setWorkspaceGroup("w3", "acme");
    store.setSidebarOrder(["acme", "billing", "w1", "old", "w2", "w3"]);
    expect(store.findWorkspaceGroup("old")?.parentId).toBe("billing");

    store.deleteWorkspaceGroup("billing");
    expect(sidebarOrder(store)).toEqual(["acme", "w1", "old", "w2", "w3"]);
    expect(store.findWorkspaceGroup("old")?.parentId).toBe("acme");
    expect(store.findWorkspace("w1")?.groupId).toBe("acme");
    expect(store.findWorkspace("w2")?.groupId).toBe("old");
  });

  test("keeps the sidebar as it looked when the groups had an order of their own, below the workspaces in none, and numbers it only once", () => {
    const path = join(mkdtempSync(join(tmpdir(), "mirador-store-")), "state.sqlite");
    const store = new Store(path);
    ["a", "b", "c", "d", "e"].forEach((id) => store.insertWorkspace({ id, name: id, path: `/tmp/${id}`, defaultLaunch: { harness: "claude", profileId: null }, createdAt: 1 }));
    store.insertWorkspaceGroup({ id: "g1", name: "One", parentId: null, createdAt: 1 });
    store.insertWorkspaceGroup({ id: "g2", name: "Two", parentId: null, createdAt: 2 });
    store.close();
    const old = new Database(path);
    old.run("DELETE FROM settings WHERE key = 'sidebar_order'");
    const placeWorkspace = old.query("UPDATE workspaces SET position = ?, group_id = ? WHERE id = ?");
    placeWorkspace.run(0, "g2", "a");
    placeWorkspace.run(1, null, "b");
    placeWorkspace.run(2, "g1", "c");
    placeWorkspace.run(3, null, "d");
    placeWorkspace.run(4, "gone", "e");
    old.query("UPDATE workspace_groups SET position = ? WHERE id = ?").run(0, "g1");
    old.query("UPDATE workspace_groups SET position = ? WHERE id = ?").run(1, "g2");
    old.close();

    const shared = new Store(path);
    expect(sidebarOrder(shared)).toEqual(["b", "d", "e", "g1", "c", "g2", "a"]);
    expect(shared.findWorkspace("e")?.groupId).toBeNull();
    shared.setSidebarOrder(["g2", "a", "b", "d", "e", "g1", "c"]);
    shared.close();
    const reopened = new Store(path);
    expect(sidebarOrder(reopened)).toEqual(["g2", "a", "b", "d", "e", "g1", "c"]);
    reopened.close();
  });

  test("remembers a machine's colour until the user takes it away", () => {
    const store = new Store(":memory:");
    store.insertMachine({ id: "m1", name: "Home server", origin: "https://home-server.example", createdAt: 1 });
    expect(store.findMachine("m1")?.color).toBeNull();
    store.setMachineColor("m1", "teal");
    expect(store.findMachine("m1")?.color).toBe("teal");
    store.setMachineColor("m1", null);
    expect(store.listMachines()[0]?.color).toBeNull();
  });

  test("remembers a machine's remote editor setting until cleared", () => {
    const store = new Store(":memory:");
    store.insertMachine({ id: "m1", name: "Home server", origin: "https://home-server.example", createdAt: 1 });
    expect(store.findMachine("m1")?.editor).toBeUndefined();
    store.setMachineEditor("m1", { sshHost: "alice@devbox", command: "my-ed {ssh} {file}:{line}" });
    expect(store.findMachine("m1")?.editor).toEqual({ sshHost: "alice@devbox", command: "my-ed {ssh} {file}:{line}" });
    store.setMachineEditor("m1", null);
    expect(store.listMachines()[0]?.editor).toBeUndefined();
  });

  test("keeps the name this computer gives a machine, and lists it by that name", () => {
    const store = new Store(":memory:");
    store.insertMachine({ id: "m1", name: "Home server", origin: "https://home-server.example", createdAt: 1 });
    store.renameMachine("m1", "Studio");
    expect(store.findMachine("m1")?.name).toBe("Studio");
    expect(store.listMachines()[0]?.name).toBe("Studio");
  });

  test("keeps the id a machine's Mirador goes by, once this host has heard it", () => {
    const store = new Store(":memory:");
    store.insertMachine({ id: "m1", name: "Home server", origin: "https://home-server.example", createdAt: 1 });
    expect(store.findMachine("m1")?.hostId).toBeNull();
    store.setMachineHostId("m1", "home-server-id");
    expect(store.listMachines()[0]?.hostId).toBe("home-server-id");
  });

  test("keeps machines out of the rail until shown again by their address, or by their id at another address", () => {
    const store = new Store(":memory:");
    store.hideMachine({ name: "Pi", origin: "https://pi.example", hostId: null });
    store.hideMachine({ name: "NAS", origin: "https://nas.example", hostId: "nas-id" });
    store.hideMachine({ name: "Pi again", origin: "https://pi.example", hostId: "pi-id" });
    expect(store.hiddenMachines()).toEqual([
      { name: "NAS", origin: "https://nas.example", hostId: "nas-id" },
      { name: "Pi again", origin: "https://pi.example", hostId: "pi-id" },
    ]);
    store.showMachineAgain({ origin: "https://nas.other-address.example", hostId: "nas-id" });
    store.showMachineAgain({ origin: "https://elsewhere.example", hostId: null });
    expect(store.hiddenMachines()).toEqual([{ name: "Pi again", origin: "https://pi.example", hostId: "pi-id" }]);
    store.showMachineAgain({ origin: "https://pi.example", hostId: null });
    expect(store.hiddenMachines()).toEqual([]);
  });

  test("goes by an id of its own, made once and kept", () => {
    const path = join(mkdtempSync(join(tmpdir(), "mirador-store-")), "state.sqlite");
    const store = new Store(path);
    const id = store.hostId();
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(store.hostId()).toBe(id);
    store.close();
    const reopened = new Store(path);
    expect(reopened.hostId()).toBe(id);
    reopened.close();
  });

  test("keeps job waits until they end, and drops them with their conversation", () => {
    const { store, conversation } = seededStore();
    store.insertConversation({ ...conversation, id: "c2" });
    const build: JobWait = { id: "j1", job: { kind: "container", name: "build" }, sshHost: "me@fedora", message: "Build done", resume: false, since: 5 };
    const sleep: JobWait = { id: "j2", job: { kind: "process", pid: 42 }, sshHost: null, message: "Slept", resume: true, since: 7 };
    store.addJobWait("c1", build);
    store.addJobWait("c2", sleep);
    expect(store.listJobWaits()).toEqual([
      { conversationId: "c1", wait: build },
      { conversationId: "c2", wait: sleep },
    ]);
    store.deleteJobWait("j1");
    store.deleteConversation("c2");
    expect(store.listJobWaits()).toEqual([]);
  });

  test("keeps the agent a conversation moved to", () => {
    const { store, conversation } = seededStore();
    store.updateConversation({ ...conversation, harness: "opencode", profileId: null });
    expect(store.findConversation("c1")?.harness).toBe("opencode");
  });

  test("remembers that the user named a conversation", () => {
    const { store, conversation } = seededStore();
    store.updateConversation({ ...conversation, title: "Login bug", titleSetByUser: true });
    expect(store.findConversation("c1")).toMatchObject({ title: "Login bug", titleSetByUser: true });
  });

  test("keeps a profile's agent when it is saved again", () => {
    const { store } = seededStore();
    const profile: Profile = { id: "p1", name: "work", harness: "claude", environment: "", prelaunch: "", model: null, mode: null, effort: null, bypassPermissions: false, askMode: "wait", color: null, pluginsOff: [], createdAt: 1 };
    store.saveProfile(profile);
    store.saveProfile({ ...profile, harness: "opencode" });
    expect(store.findProfile("p1")?.harness).toBe("claude");
  });

  test("keeps queued messages, unseen turn ends and Unread marks across reopening the database", () => {
    const path = join(mkdtempSync(join(tmpdir(), "mirador-store-")), "state.sqlite");
    const store = new Store(path);
    store.insertWorkspace({ id: "w1", name: "project", path: "/tmp/project", defaultLaunch: { harness: "claude", profileId: null }, createdAt: 1 });
    store.insertConversation({ ...seededStore().conversation, id: "c1" });
    store.insertConversation({ ...seededStore().conversation, id: "c2" });
    store.insertConversation({ ...seededStore().conversation, id: "c3" });
    const queued = [{ id: "q1", text: "after this turn", imageIds: ["img1"], fromScript: true as const }];
    store.saveQueuedMessages("c1", queued);
    store.setUnseenTurnEnd("c1", "finished");
    store.setUnseenTurnEnd("c2", "error");
    store.setUnseenTurnEnd("c2", null);
    store.setUnseenTurnEnd("c3", "unread");
    store.close();
    const reopened = new Store(path);
    expect(reopened.findConversation("c1")?.queuedMessages).toEqual(queued);
    expect(reopened.findConversation("c2")?.queuedMessages).toEqual([]);
    expect(reopened.listUnseenTurnEnds()).toEqual([
      ["c1", "finished"],
      ["c3", "unread"],
    ]);
    reopened.close();
  });

  test("keeps a conversation's last context usage across reopening the database, and forgets it when emptied", () => {
    const path = join(mkdtempSync(join(tmpdir(), "mirador-store-")), "state.sqlite");
    const store = new Store(path);
    store.insertWorkspace({ id: "w1", name: "project", path: "/tmp/project", defaultLaunch: { harness: "claude", profileId: null }, createdAt: 1 });
    store.insertConversation({ ...seededStore().conversation, id: "c1" });
    store.insertConversation({ ...seededStore().conversation, id: "c2" });
    const usage: ContextUsage = { used: 42_500, size: 100_000, cost: { amount: 1.25, currency: "USD" } };
    store.setContextUsage("c1", usage);
    store.setContextUsage("c2", usage);
    store.setContextUsage("c2", null);
    expect(store.findConversation("c1")?.contextUsage).toEqual(usage);
    store.updateConversation(store.findConversation("c1")!);
    store.close();
    const reopened = new Store(path);
    expect(reopened.findConversation("c1")?.contextUsage).toEqual(usage);
    expect(reopened.findConversation("c2")?.contextUsage).toBeNull();
    expect(reopened.listContextUsages()).toEqual([["c1", usage]]);
    reopened.close();
  });

  test("Copilot's credits persist beside the cost, and a row saved without them loads as before", () => {
    const store = new Store(":memory:");
    store.insertWorkspace({ id: "w1", name: "project", path: "/tmp/project", defaultLaunch: { harness: "claude", profileId: null }, createdAt: 1 });
    store.insertConversation({ ...seededStore().conversation, id: "c1" });
    store.insertConversation({ ...seededStore().conversation, id: "c2" });
    store.setContextUsage("c1", { used: 1, size: 2, cost: null, credits: 0 });
    store.setContextUsage("c2", { used: 1, size: 2, cost: null });
    expect(store.findConversation("c1")?.contextUsage).toEqual({ used: 1, size: 2, cost: null, credits: 0 });
    expect(store.findConversation("c2")?.contextUsage?.credits).toBeUndefined();
    store.close();
  });

  test("starts with the default prompt templates once: one the user deletes stays deleted after reopening", () => {
    const path = join(mkdtempSync(join(tmpdir(), "mirador-store-")), "state.sqlite");
    const store = new Store(path);
    expect(store.listPromptTemplates().map(({ id }) => id)).toEqual(defaultPromptTemplates.map(({ id }) => id).toSorted());
    store.savePromptTemplate({ id: "t1", name: "a mine", text: "Review {{Pull request}}", createdAt: 5 });
    store.savePromptTemplate({ id: "t1", name: "Mine", text: "Explain {{Path}}", createdAt: 9 });
    defaultPromptTemplates.forEach(({ id }) => store.deletePromptTemplate(id));
    store.close();
    const reopened = new Store(path);
    expect(reopened.listPromptTemplates()).toEqual([{ id: "t1", name: "Mine", text: "Explain {{Path}}", createdAt: 5 }]);
    reopened.close();
  });

  test("a host made before defaults were tracked gets only the ones added since, keeping the user's edits and deletions", () => {
    const pathWith = (templates: string) => {
      const path = join(mkdtempSync(join(tmpdir(), "mirador-store-")), "state.sqlite");
      const old = new Database(path);
      old.run("CREATE TABLE prompt_templates (id TEXT PRIMARY KEY, name TEXT NOT NULL, text TEXT NOT NULL, created_at INTEGER NOT NULL)");
      if (templates) old.run(`INSERT INTO prompt_templates VALUES ${templates}`);
      old.close();
      return path;
    };
    const names = (store: Store) => store.listPromptTemplates().map(({ name, text }) => (name === "Deep PR review" ? `${name}: ${text}` : name));

    const edited = new Store(pathWith("('default-deep-pr-review', 'Deep PR review', 'my own words', 1)"));
    expect(names(edited)).toEqual(["Code tour", "Deep PR review: my own words", "Start on a ticket"]);
    edited.close();

    const deletedPath = pathWith("");
    const deleted = new Store(deletedPath);
    expect(names(deleted)).toEqual(["Code tour", "Start on a ticket"]);
    deleted.deletePromptTemplate("default-code-tour");
    deleted.close();
    const reopened = new Store(deletedPath);
    expect(names(reopened)).toEqual(["Start on a ticket"]);
    reopened.close();
  }, 60_000);

  test("opens scripts in the system's text editor until Settings name a program, also after reopening", () => {
    const path = join(mkdtempSync(join(tmpdir(), "mirador-store-")), "state.sqlite");
    const store = new Store(path);
    expect(store.scriptProgramSetting()).toBe("");
    store.setScriptProgramSetting("code");
    store.close();
    const reopened = new Store(path);
    expect(reopened.scriptProgramSetting()).toBe("code");
    reopened.setScriptProgramSetting("");
    expect(reopened.scriptProgramSetting()).toBe("");
    reopened.close();
  });

  test("opens files in the first editor found until Settings name one, also after reopening", () => {
    const path = join(mkdtempSync(join(tmpdir(), "mirador-store-")), "state.sqlite");
    const store = new Store(path);
    expect(store.editorSetting()).toEqual({ editor: "first-found" });
    store.setEditorSetting({ editor: "custom", command: "nvim +{line} {file}" });
    store.close();
    const reopened = new Store(path);
    expect(reopened.editorSetting()).toEqual({ editor: "custom", command: "nvim +{line} {file}" });
    reopened.setEditorSetting({ editor: "first-found" });
    expect(reopened.editorSetting()).toEqual({ editor: "first-found" });
    reopened.close();
  });

  test("goes by its computer's name until Settings name the machine, trimmed and kept short, also after reopening", () => {
    const path = join(mkdtempSync(join(tmpdir(), "mirador-store-")), "state.sqlite");
    const store = new Store(path);
    expect(store.machineNameSetting()).toBeNull();
    expect(store.machineName()).toBe(computerName());
    store.setMachineNameSetting("  Studio Mac  ");
    store.close();
    const reopened = new Store(path);
    expect(reopened.machineName()).toBe("Studio Mac");
    reopened.setMachineNameSetting("x".repeat(LONGEST_MACHINE_NAME + 5));
    expect(reopened.machineName()).toBe("x".repeat(LONGEST_MACHINE_NAME));
    reopened.setMachineNameSetting("   ");
    expect(reopened.machineNameSetting()).toBeNull();
    expect(reopened.machineName()).toBe(computerName());
    reopened.close();
  });

  test("keeps the profile picture until Settings remove it, also after reopening, and mirrors it on the owner's person record", () => {
    const path = join(mkdtempSync(join(tmpdir(), "mirador-store-")), "state.sqlite");
    const store = new Store(path);
    const ownerId = store.ownerId();
    expect(store.avatarSetting()).toBeNull();
    expect(store.listPeople().find(({ id }) => id === ownerId)?.avatar).toBeUndefined();
    store.setAvatarSetting("data:image/png;base64,cG5n");
    expect(store.listPeople().find(({ id }) => id === ownerId)?.avatar).toBe("data:image/png;base64,cG5n");
    store.insertPerson({ id: "mia", name: "Mia", color: null });
    store.setPersonAvatar("mia", "data:image/png;base64,bWlh");
    store.close();
    const reopened = new Store(path);
    expect(reopened.avatarSetting()).toBe("data:image/png;base64,cG5n");
    expect(reopened.listPeople().find(({ id }) => id === ownerId)?.avatar).toBe("data:image/png;base64,cG5n");
    expect(reopened.listPeople().find(({ id }) => id === "mia")?.avatar).toBe("data:image/png;base64,bWlh");
    reopened.setAvatarSetting(null);
    reopened.setPersonAvatar("mia", null);
    expect(reopened.avatarSetting()).toBeNull();
    expect(reopened.listPeople().find(({ id }) => id === ownerId)?.avatar).toBeUndefined();
    expect(reopened.listPeople().find(({ id }) => id === "mia")?.avatar).toBeUndefined();
    reopened.close();
  });

  test("keeps a conversation's reminder until it is taken away, whatever else is saved meanwhile", () => {
    const { store, conversation } = seededStore();
    expect(store.findConversation("c1")?.reminder).toBeUndefined();
    store.setReminder("c1", { at: 5, mode: "away", note: "the e2e" });
    expect(store.findConversation("c1")?.reminder).toEqual({ at: 5, mode: "away", note: "the e2e" });
    store.updateConversation({ ...conversation, title: "renamed" });
    expect(store.findConversation("c1")?.reminder).toEqual({ at: 5, mode: "away", note: "the e2e" });
    store.setReminder("c1", { at: 5, mode: "away", due: true });
    expect(store.findConversation("c1")?.reminder).toEqual({ at: 5, mode: "away", due: true });
    store.setReminder("c1", null);
    expect(store.findConversation("c1")?.reminder).toBeUndefined();
  });

  test("takes morning as 09:00 until Settings move it, also after reopening", () => {
    const path = join(mkdtempSync(join(tmpdir(), "mirador-store-")), "state.sqlite");
    const store = new Store(path);
    expect(store.reminderMorning()).toBe(9 * 60);
    store.setReminderMorning(7 * 60 + 30);
    store.close();
    const reopened = new Store(path);
    expect(reopened.reminderMorning()).toBe(7 * 60 + 30);
    reopened.close();
  });

  test("lets the computer sleep until Settings say to keep it awake, also after reopening", () => {
    const path = join(mkdtempSync(join(tmpdir(), "mirador-store-")), "state.sqlite");
    const store = new Store(path);
    expect(store.keepAwake()).toBe("never");
    store.setKeepAwake("while-working");
    store.close();
    const reopened = new Store(path);
    expect(reopened.keepAwake()).toBe("while-working");
    reopened.close();
  });

  test("sandboxes run on Mirador's base until Settings name another image, also after reopening", () => {
    const path = join(mkdtempSync(join(tmpdir(), "mirador-store-")), "state.sqlite");
    const store = new Store(path);
    expect(store.sandboxBaseImageSetting()).toBeNull();
    store.setSandboxBaseImageSetting("ghcr.io/me/base:1");
    store.close();
    const reopened = new Store(path);
    expect(reopened.sandboxBaseImageSetting()).toBe("ghcr.io/me/base:1");
    reopened.setSandboxBaseImageSetting(null);
    expect(reopened.sandboxBaseImageSetting()).toBeNull();
    reopened.close();
  });

  test("asks before each plugin update until Plugins say otherwise, and keeps the choices for plugins updating by themselves, also after reopening", () => {
    const path = join(mkdtempSync(join(tmpdir(), "mirador-store-")), "state.sqlite");
    const store = new Store(path);
    expect(store.pluginUpdateMode()).toBe("ask");
    expect(store.pluginUpdatesByItself()).toEqual({});
    expect(store.pluginUpdatesUndone()).toEqual({});
    expect(store.pluginUpdatesCatchingUp()).toEqual([]);
    expect(store.miradorStartedAs()).toBeNull();
    store.setPluginUpdateMode("with-mirador");
    store.setPluginUpdatesByItself("review", false);
    store.setPluginUpdatesByItself("counter", true);
    store.rememberPluginUpdateUndone("review", "1.0.12");
    store.rememberPluginUpdateUndone("counter", "2.0.0", "didnt-load");
    store.setPluginUpdatesCatchingUp(["review", "counter", "review", ""]);
    store.rememberMiradorStartedAs("0.9.0");
    store.close();
    const reopened = new Store(path);
    expect(reopened.pluginUpdateMode()).toBe("with-mirador");
    expect(reopened.pluginUpdatesByItself()).toEqual({ review: false, counter: true });
    expect(reopened.pluginUpdatesUndone()).toEqual({ review: "1.0.12", counter: "2.0.0" });
    expect(reopened.pluginUpdatesThatDidntLoad()).toEqual({ counter: "2.0.0" });
    expect(reopened.pluginUpdatesCatchingUp()).toEqual(["review", "counter"]);
    reopened.forgetPluginUpdateChoices("review");
    expect(reopened.pluginUpdatesCatchingUp()).toEqual(["counter"]);
    reopened.setPluginUpdatesCatchingUp([]);
    expect(reopened.pluginUpdatesCatchingUp()).toEqual([]);
    reopened.rememberPluginUpdateUndone("counter", "2.0.0");
    expect(reopened.pluginUpdatesThatDidntLoad(), "undone by the user since").toEqual({});
    expect(reopened.miradorStartedAs()).toBe("0.9.0");
    reopened.close();
  });

  test("tells Claude Code to use the canvas often until Settings say otherwise, also after reopening", () => {
    const path = join(mkdtempSync(join(tmpdir(), "mirador-store-")), "state.sqlite");
    const store = new Store(path);
    expect(store.canvasUse()).toBe("often");
    store.setCanvasUse("as-needed");
    store.close();
    const reopened = new Store(path);
    expect(reopened.canvasUse()).toBe("as-needed");
    reopened.setCanvasUse("often");
    expect(reopened.canvasUse()).toBe("often");
    reopened.close();
  });

  test("sets up a new database in one commit, as each one waits for the disk", () => {
    const path = join(mkdtempSync(join(tmpdir(), "mirador-store-")), "state.sqlite");
    const store = new Store(path);
    expect(commitsInWriteAheadLog(path)).toBe(1);
    expect(store.listPromptTemplates()).toHaveLength(defaultPromptTemplates.length);
    store.close();
  });

  test("adds the profile and agent columns to a database created before they existed", () => {
    const path = join(mkdtempSync(join(tmpdir(), "mirador-store-")), "state.sqlite");
    const old = new Database(path);
    old.run("CREATE TABLE workspaces (id TEXT PRIMARY KEY, name TEXT NOT NULL, path TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL)");
    old.run(`CREATE TABLE conversations (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, harness TEXT NOT NULL, title TEXT NOT NULL,
      acp_session_id TEXT, ask_mode TEXT NOT NULL, config_options TEXT NOT NULL DEFAULT '[]', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`);
    old.run("INSERT INTO workspaces VALUES ('w1', 'p', '/tmp/p', 1)");
    old.run("INSERT INTO conversations (id, workspace_id, harness, title, ask_mode, created_at, updated_at) VALUES ('c1', 'w1', 'claude', 't', 'wait', 1, 1)");
    old.run("CREATE TABLE profiles (id TEXT PRIMARY KEY, name TEXT NOT NULL, environment TEXT NOT NULL, prelaunch TEXT NOT NULL, created_at INTEGER NOT NULL)");
    old.run("INSERT INTO profiles VALUES ('p1', 'work', 'A=1', '', 1)");
    old.close();
    const store = new Store(path);
    expect(store.findWorkspace("w1")?.defaultLaunch).toEqual({ harness: "claude", profileId: null });
    expect(store.findConversation("c1")?.profileId).toBeNull();
    expect(store.findProfile("p1")?.harness).toBe("claude");
    expect(store.findConversation("c1")).toMatchObject({ titleSetByUser: false, bypassPermissions: false, queuedMessages: [], position: 0 });
    expect(store.findWorkspace("w1")).toMatchObject({ position: 0, color: null, groupId: null });
    expect(store.listWorkspaceGroups()).toEqual([]);
    expect(store.listUnseenTurnEnds()).toEqual([]);
    expect(store.listPromptTemplates()).toHaveLength(defaultPromptTemplates.length);
    store.close();
  });

  test("keeps the apps a workspace had open, and their storage, when they come to be kept per folder and per conversation", () => {
    const path = join(mkdtempSync(join(tmpdir(), "mirador-store-")), "state.sqlite");
    const { conversation } = seededStore();
    const before = new Store(path);
    before.insertWorkspace({ id: "w1", name: "project", path: "/tmp/project", defaultLaunch: { harness: "claude", profileId: null }, createdAt: 1 });
    before.insertConversation({ ...conversation, id: "c1" });
    before.close();
    new Database(path).run(`
      DROP TABLE IF EXISTS open_apps; DROP TABLE IF EXISTS app_conversations; DROP TABLE IF EXISTS app_storage;
      CREATE TABLE open_apps (workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, app TEXT NOT NULL, file TEXT NOT NULL, PRIMARY KEY (workspace_id, app));
      CREATE TABLE app_conversations (workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, app TEXT NOT NULL,
        conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE, PRIMARY KEY (workspace_id, app, conversation_id));
      CREATE TABLE app_storage (workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, app TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL,
        PRIMARY KEY (workspace_id, app, key));
      INSERT INTO open_apps VALUES ('w1', 'counter', 'counter.json');
      INSERT INTO app_conversations VALUES ('w1', 'counter', 'c1');
      INSERT INTO app_storage VALUES ('w1', 'counter', 'zoom', '2');
    `);

    const store = new Store(path);
    expect(store.listOpenApps()).toEqual([{ conversationId: "c1", workspaceId: "w1", app: "counter", file: "counter.json" }]);
    expect(store.appStorage("w1", "counter")).toEqual({ zoom: "2" });
    store.deleteConversation("c1");
    expect(store.listOpenApps()).toEqual([]);
    store.deleteWorkspace("w1");
    expect(store.appStorage("w1", "counter")).toEqual({});
    store.close();
  });

  test("an app one Mirador kept open per folder is open, in this new one, in each conversation that showed it", () => {
    const path = join(mkdtempSync(join(tmpdir(), "mirador-store-")), "state.sqlite");
    const { conversation } = seededStore();
    const before = new Store(path);
    before.insertWorkspace({ id: "w1", name: "project", path: "/tmp/project", defaultLaunch: { harness: "claude", profileId: null }, createdAt: 1 });
    ["c1", "c2", "c3"].forEach((id) => before.insertConversation({ ...conversation, id }));
    before.close();
    new Database(path).run(`
      DROP TABLE IF EXISTS open_apps; DROP TABLE IF EXISTS app_conversations; DROP TABLE IF EXISTS app_storage;
      CREATE TABLE open_apps (workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, folder_id TEXT NOT NULL, app TEXT NOT NULL, file TEXT NOT NULL,
        PRIMARY KEY (folder_id, app));
      CREATE TABLE app_conversations (workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, folder_id TEXT NOT NULL, app TEXT NOT NULL,
        conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE, PRIMARY KEY (folder_id, app, conversation_id));
      CREATE TABLE app_storage (workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, folder_id TEXT NOT NULL, app TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL,
        PRIMARY KEY (folder_id, app, key));
      INSERT INTO open_apps VALUES ('w1', 'w1', 'counter', 'counter.json'), ('w1', 'w1', 'notes', 'notes.json'), ('w1', 'wt1', 'counter', 'other.json');
      INSERT INTO app_conversations VALUES ('w1', 'w1', 'counter', 'c1'), ('w1', 'w1', 'counter', 'c2'), ('w1', 'wt1', 'counter', 'c3');
      INSERT INTO app_storage VALUES ('w1', 'wt1', 'counter', 'zoom', '2');
    `);

    const store = new Store(path);
    expect(store.listOpenApps().map(({ conversationId, workspaceId, file }) => `${conversationId} ${workspaceId} ${file}`).toSorted()).toEqual([
      "c1 w1 counter.json",
      "c2 w1 counter.json",
      "c3 wt1 other.json",
    ]);
    expect(store.appStorage("wt1", "counter")).toEqual({ zoom: "2" });
    store.deleteConversation("c2");
    expect(store.listOpenApps().map(({ conversationId }) => conversationId)).toEqual(["c1", "c3"]);
    const tables = (new Database(path).query("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map(({ name }) => name);
    expect(tables).not.toContain("app_conversations");
    store.close();
  });

  test("a conversation that showed one app in two folders comes to be open in the one it works in", () => {
    const path = join(mkdtempSync(join(tmpdir(), "mirador-store-")), "state.sqlite");
    const { conversation } = seededStore();
    const before = new Store(path);
    before.insertWorkspace({ id: "w1", name: "project", path: "/tmp/project", defaultLaunch: { harness: "claude", profileId: null }, createdAt: 1 });
    before.insertConversation({ ...conversation, id: "c1", worktree: { id: "wt1", root: "/tmp/wt1", folder: "/tmp/wt1", branch: "mirador/wt1" } });
    before.insertConversation({ ...conversation, id: "c2" });
    before.close();
    new Database(path).run(`
      DROP TABLE IF EXISTS open_apps; DROP TABLE IF EXISTS app_conversations; DROP TABLE IF EXISTS app_storage;
      CREATE TABLE open_apps (workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, folder_id TEXT NOT NULL, app TEXT NOT NULL, file TEXT NOT NULL,
        PRIMARY KEY (folder_id, app));
      CREATE TABLE app_conversations (workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, folder_id TEXT NOT NULL, app TEXT NOT NULL,
        conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE, PRIMARY KEY (folder_id, app, conversation_id));
      INSERT INTO open_apps VALUES ('w1', 'w1', 'counter', 'counter.json'), ('w1', 'wt1', 'counter', 'other.json');
      INSERT INTO app_conversations VALUES ('w1', 'w1', 'counter', 'c1'), ('w1', 'wt1', 'counter', 'c1'), ('w1', 'w1', 'counter', 'c2');
    `);

    const store = new Store(path);
    expect(store.listOpenApps().map(({ conversationId, workspaceId, file }) => `${conversationId} ${workspaceId} ${file}`).toSorted()).toEqual([
      "c1 wt1 other.json",
      "c2 w1 counter.json",
    ]);
    store.close();
  });

  test("apps open from before Mirador noted which conversations showed them start with none open, and their storage stays", () => {
    const path = join(mkdtempSync(join(tmpdir(), "mirador-store-")), "state.sqlite");
    const before = new Store(path);
    before.insertWorkspace({ id: "w1", name: "project", path: "/tmp/project", defaultLaunch: { harness: "claude", profileId: null }, createdAt: 1 });
    before.close();
    new Database(path).run(`
      DROP TABLE IF EXISTS open_apps; DROP TABLE IF EXISTS app_conversations; DROP TABLE IF EXISTS app_storage;
      CREATE TABLE open_apps (workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, folder_id TEXT NOT NULL, app TEXT NOT NULL, file TEXT NOT NULL,
        PRIMARY KEY (folder_id, app));
      CREATE TABLE app_storage (workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, folder_id TEXT NOT NULL, app TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL,
        PRIMARY KEY (folder_id, app, key));
      INSERT INTO open_apps VALUES ('w1', 'w1', 'counter', 'counter.json');
      INSERT INTO app_storage VALUES ('w1', 'w1', 'counter', 'zoom', '2');
    `);

    const store = new Store(path);
    expect(store.listOpenApps()).toEqual([]);
    expect(store.appStorage("w1", "counter")).toEqual({ zoom: "2" });
    store.close();
  });

  test("a conversation's slash commands are its agent's last list, else the latest of another with its agent and profile, its workspace first", () => {
    const { store, conversation } = seededStore();
    store.insertWorkspace({ id: "w2", name: "other", path: "/tmp/other", defaultLaunch: { harness: "claude", profileId: null }, createdAt: 1 });
    const listing = (...names: string[]) => ({
      type: "acp" as const,
      update: { sessionUpdate: "available_commands_update" as const, availableCommands: names.map((name) => ({ name, description: name })) },
    });
    const names = (id: string) => store.latestAvailableCommands({ ...conversation, id }).map(({ name }) => name);
    store.insertConversation({ ...conversation, id: "same-workspace" });
    store.insertConversation({ ...conversation, id: "other-workspace", workspaceId: "w2" });
    store.insertConversation({ ...conversation, id: "opencode", harness: "opencode" });
    store.insertConversation({ ...conversation, id: "fresh" });

    expect(names("fresh")).toEqual([]);
    store.appendEvent("other-workspace", listing("elsewhere"));
    store.appendEvent("opencode", listing("opencode-only"));
    expect(names("fresh")).toEqual(["elsewhere"]);
    store.appendEvent("same-workspace", listing("here"));
    expect(names("fresh")).toEqual(["here"]);
    store.appendEvent("c1", listing("own-old"));
    store.appendEvent("c1", listing("own"));
    store.appendEvent("same-workspace", listing("here-newer"));
    expect(names("c1")).toEqual(["own"]);
    store.close();
  });

  test("a conversation that moved to another agent no longer counts for the commands of the agent it left, and counts for the one it joined only once that one lists", () => {
    const { store, conversation } = seededStore();
    const listing = (name: string) => ({
      type: "acp" as const,
      update: { sessionUpdate: "available_commands_update" as const, availableCommands: [{ name, description: name }] },
    });
    const movedToOpencode = { type: "profile-changed" as const, profileName: "local", agent: "opencode" as const };
    const opencode = { ...conversation, harness: "opencode" as const };
    const names = (id: string) => store.latestAvailableCommands({ ...opencode, id }).map(({ name }) => name);
    store.insertConversation({ ...opencode, id: "moved" });
    store.insertConversation({ ...opencode, id: "fresh" });

    store.appendEvent("moved", listing("claude-only"));
    store.appendEvent("moved", movedToOpencode);
    expect(names("moved")).toEqual([]);
    expect(names("fresh")).toEqual([]);

    store.appendEvent("moved", listing("opencode-only"));
    expect(names("moved")).toEqual(["opencode-only"]);
    expect(names("fresh")).toEqual(["opencode-only"]);
    store.close();
  });

  test("a change of profile on the same agent keeps a conversation's commands", () => {
    const { store, conversation } = seededStore();
    store.appendEvent(conversation.id, {
      type: "acp",
      update: { sessionUpdate: "available_commands_update", availableCommands: [{ name: "kept", description: "kept" }] },
    });
    store.appendEvent(conversation.id, { type: "profile-changed", profileName: "other" });
    expect(store.latestAvailableCommands(conversation).map(({ name }) => name)).toEqual(["kept"]);
    store.close();
  });

  test("a move to a profile that keeps sessions in another folder forgets the commands of the session it left", () => {
    const { store, conversation } = seededStore();
    store.appendEvent(conversation.id, {
      type: "acp",
      update: { sessionUpdate: "available_commands_update", availableCommands: [{ name: "old", description: "old" }] },
    });
    store.appendEvent(conversation.id, { type: "profile-changed", profileName: "elsewhere", freshSession: true });
    expect(store.latestAvailableCommands(conversation)).toEqual([]);
    store.close();
  });

  test("conversations from before they kept their agent's commands get them from their events once, leaving out lists from before a fresh session", () => {
    const path = join(mkdtempSync(join(tmpdir(), "mirador-store-")), "state.sqlite");
    const { conversation } = seededStore();
    const listing = (name: string) => ({
      type: "acp" as const,
      update: { sessionUpdate: "available_commands_update" as const, availableCommands: [{ name, description: name }] },
    });
    const before = new Store(path);
    before.insertWorkspace({ id: "w1", name: "project", path: "/tmp/project", defaultLaunch: { harness: "claude", profileId: null }, createdAt: 1 });
    before.insertConversation({ ...conversation, id: "listed" });
    before.insertConversation({ ...conversation, id: "moved", harness: "opencode" });
    before.insertConversation({ ...conversation, id: "elsewhere", harness: "opencode" });
    before.insertConversation({ ...conversation, id: "fresh" });
    before.appendEvent("listed", listing("older"));
    before.appendEvent("listed", listing("latest"));
    before.appendEvent("moved", listing("claude-only"));
    before.appendEvent("moved", { type: "profile-changed", profileName: "local", agent: "opencode" });
    before.appendEvent("elsewhere", listing("claude-only"));
    before.appendEvent("elsewhere", { type: "profile-changed", profileName: "local", freshSession: true });
    before.close();
    const forgetCommands = (alsoTheFilling: boolean) => {
      const old = new Database(path);
      old.run("UPDATE conversations SET agent_commands = NULL, agent_commands_at = NULL");
      if (alsoTheFilling) old.run("DELETE FROM settings WHERE key = 'agent_commands_filled'");
      old.close();
    };
    const namesAfterOpening = (id: string, harness: Conversation["harness"] = "claude") => {
      const store = new Store(path);
      const names = store.latestAvailableCommands({ ...conversation, id, harness }).map(({ name }) => name);
      store.close();
      return names;
    };

    forgetCommands(true);
    expect(namesAfterOpening("listed")).toEqual(["latest"]);
    expect(namesAfterOpening("fresh"), "another conversation on the agent and profile lends its list").toEqual(["latest"]);
    expect(namesAfterOpening("moved", "opencode"), "listed by the agent it left").toEqual([]);
    expect(namesAfterOpening("elsewhere", "opencode"), "listed by the session it left").toEqual([]);
    forgetCommands(false);
    expect(namesAfterOpening("listed"), "filled once, not at every start").toEqual([]);
  });

  test("what was typed in a workspace's other conversations comes newest first, without other events or workspaces", () => {
    const { store, conversation } = seededStore();
    store.insertWorkspace({ id: "w2", name: "other", path: "/tmp/other", defaultLaunch: { harness: "claude", profileId: null }, createdAt: 1 });
    store.insertConversation({ ...conversation, id: "c2" });
    store.insertConversation({ ...conversation, id: "other-workspace", workspaceId: "w2" });
    store.appendEvent("c2", { type: "user-message", text: "older" });
    store.appendEvent("c2", { type: "turn-end", stopReason: "end_turn" });
    store.appendEvent("c1", { type: "user-message", text: "own" });
    store.appendEvent("other-workspace", { type: "user-message", text: "elsewhere" });
    store.appendEvent("c2", { type: "user-command", commandId: "u1", command: "ls" });

    expect(store.typedInWorkspace("w1", "c1")).toEqual([
      { type: "user-command", commandId: "u1", command: "ls" },
      { type: "user-message", text: "older" },
    ]);
    store.close();
  });

  test("what was typed in a conversation before an event comes newest first, without its other events or later ones", () => {
    const { store } = seededStore();
    store.appendEvent("c1", { type: "user-message", text: "first", imageIds: ["i1"] });
    store.appendEvent("c1", { type: "turn-end", stopReason: "end_turn" });
    store.appendEvent("c1", { type: "user-command", commandId: "u1", command: "ls" });
    const held = store.appendEvent("c1", { type: "user-message", text: "held" });

    expect(store.typedBefore("c1", held.seq)).toEqual([
      { type: "user-command", commandId: "u1", command: "ls" },
      { type: "user-message", text: "first", imageIds: ["i1"] },
    ]);
    store.close();
  });

  test("dismisses finished delegations of a caller, or of a specific plugin, leaving working and already-dismissed ones untouched", () => {
    const { store, conversation } = seededStore();
    store.insertConversation({ ...conversation, id: "c2" });
    store.insertConversation({ ...conversation, id: "c3" });
    store.insertConversation({ ...conversation, id: "c4" });
    store.insertConversation({ ...conversation, id: "c5" });

    store.recordStartedBy("c2", { conversationId: "c1", plugin: "council" });
    store.recordStartedBy("c3", { conversationId: "c1", plugin: "council" });
    store.recordStartedBy("c4", { conversationId: "c1", plugin: "board" });
    store.recordStartedBy("c5", { conversationId: "c1", plugin: "council" });

    store.recordDelegatedReply("c2", { ended: "finished", opening: "Done 2" });
    store.recordDelegatedReply("c3", { ended: "finished", opening: "Done 3" });
    store.recordDelegatedReply("c4", { ended: "finished", opening: "Done 4" });

    const clearedCouncil = store.dismissFinishedDelegations("c1", "council");
    expect(clearedCouncil.sort()).toEqual(["c2", "c3"]);
    expect(store.findConversation("c2")?.startedBy?.dismissed).toBe(true);
    expect(store.findConversation("c3")?.startedBy?.dismissed).toBe(true);
    expect(store.findConversation("c4")?.startedBy?.dismissed).toBe(false);
    expect(store.findConversation("c5")?.startedBy?.dismissed).toBe(false);

    const clearedAll = store.dismissFinishedDelegations("c1");
    expect(clearedAll).toEqual(["c4"]);
    expect(store.findConversation("c4")?.startedBy?.dismissed).toBe(true);
    expect(store.findConversation("c5")?.startedBy?.dismissed).toBe(false);

    expect(store.dismissFinishedDelegations("c1")).toEqual([]);
    store.close();
  });

  test("finds the conversations a plugin's tool started from a caller, dismissed ones too, and none for one that started none", () => {
    const { store, conversation } = seededStore();
    store.insertConversation({ ...conversation, id: "c2" });
    store.insertConversation({ ...conversation, id: "c3" });
    store.insertConversation({ ...conversation, id: "c4" });
    store.recordStartedBy("c2", { conversationId: "c1", plugin: "delegate" });
    store.recordStartedBy("c3", { conversationId: "c1", plugin: "council" });
    store.dismissDelegation("c3");

    expect(store.conversationsStartedBy("c1").sort()).toEqual(["c2", "c3"]);
    expect(store.conversationsStartedBy("c2")).toEqual([]);
    expect(store.conversationsStartedBy("c4")).toEqual([]);
    store.close();
  });

  test("forgets the marks dismissed delegated tasks kept from before dismissing took them, on reopening the database", () => {
    const path = join(mkdtempSync(join(tmpdir(), "mirador-store-")), "state.sqlite");
    const store = new Store(path);
    const { conversation } = seededStore();
    store.insertWorkspace({ id: "w1", name: "project", path: "/tmp/project", defaultLaunch: { harness: "claude", profileId: null }, createdAt: 1 });
    ["c1", "c2", "c3"].forEach((id) => store.insertConversation({ ...conversation, id }));
    store.recordStartedBy("c2", { conversationId: "c1", plugin: "delegate" });
    store.recordStartedBy("c3", { conversationId: "c1", plugin: "delegate" });
    ["c1", "c2", "c3"].forEach((id) => store.setUnseenTurnEnd(id, "finished"));
    store.dismissDelegation("c2");
    store.close();

    const reopened = new Store(path);
    expect(reopened.listUnseenTurnEnds()).toEqual([
      ["c1", "finished"],
      ["c3", "finished"],
    ]);
    reopened.close();
  });

  test("keeps no more keys that are over than it is told, letting those that end soonest go, and lets each go when its time ends", () => {
    const store = new Store(":memory:");
    const over = (key: string, until: number) => ({ key, address: `fd00::${until}`, kind: "invite" as const, until });
    expect(store.addKeyOver(over("first", 30), 2)).toEqual([]);
    expect(store.addKeyOver(over("second", 10), 2)).toEqual([]);
    expect(store.addKeyOver(over("first", 99), 2)).toEqual([]);
    expect(store.addKeyOver(over("third", 20), 2)).toEqual(["second"]);
    expect(store.keysOver().map(({ key }) => key)).toEqual(["third", "first"]);
    expect(store.isKeyOver("second")).toBe(false);
    expect(store.isKeyOver("third")).toBe(true);
    expect(store.takeKeysOverEndedBy(20)).toEqual(["third"]);
    expect(store.takeKeysOverEndedBy(20)).toEqual([]);
    expect(store.keysOver()).toEqual([{ key: "first", address: "fd00::30", kind: "invite", until: 30 }]);
  });

  test("an invite keeps its one-time key by its public half until it expires, and hands an expired one out once", () => {
    const store = new Store(":memory:");
    store.insertWorkspace({ id: "w1", name: "project", path: "/tmp/project", defaultLaunch: { harness: "claude", profileId: null }, createdAt: 1 });
    store.insertRoom({ id: "r1", name: "Launch", workspaceId: "w1", agents: [], permissions: "read-freely", people: [], peoplesTasksWait: true, claudeSetup: ALL_OF_CLAUDE_SETUP, agentsReadGuests: true, membersBringAgents: true, broughtAgentsFollowPermissions: false, sandbox: NO_SANDBOX, plugins: [], createdAt: 1 });
    store.addInvite("device code", 100);
    store.addRoomInvite({ id: "i1", roomId: "r1", role: "member", expiresAt: 200, seats: 1, letsIn: "at-once" }, "room code");
    store.addInvite("keyless code", 100);
    store.setInviteJoinKey("device code", { key: "device key", address: "fd00::1" });
    store.setInviteJoinKey("room code", { key: "room key", address: "fd00::2" });
    expect(store.waitingInviteJoinKeys(50)).toEqual([
      { codeKey: "device code", key: "device key", address: "fd00::1", expiresAt: 100, admits: false },
      { codeKey: "room code", key: "room key", address: "fd00::2", expiresAt: 200, admits: true },
    ]);
    expect(store.takeExpiredInviteJoinKeys(150)).toEqual([{ key: "device key", address: "fd00::1" }]);
    expect(store.takeExpiredInviteJoinKeys(150)).toEqual([]);
    expect(store.waitingInviteJoinKeys(150)).toEqual([{ codeKey: "room code", key: "room key", address: "fd00::2", expiresAt: 200, admits: true }]);
    expect(store.deleteRoomInvite("i1")).toBe("room code");
    expect(store.waitingInviteJoinKeys(150)).toEqual([]);
  });

  test("migrating from outside_sandbox marks only conversations of sandboxed workspaces without outside_sandbox as inSandbox", () => {
    const path = join(mkdtempSync(join(tmpdir(), "mirador-store-")), "state.sqlite");
    const db = new Database(path, { create: true });
    db.run(`
      CREATE TABLE workspaces (id TEXT PRIMARY KEY, name TEXT NOT NULL, path TEXT NOT NULL UNIQUE, default_harness TEXT NOT NULL DEFAULT 'claude', default_profile_id TEXT, sandbox TEXT NOT NULL DEFAULT '{}', created_at INTEGER NOT NULL);
      CREATE TABLE conversations (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, harness TEXT NOT NULL, title TEXT NOT NULL, acp_session_id TEXT, ask_mode TEXT NOT NULL, config_options TEXT NOT NULL DEFAULT '[]', room_id TEXT, outside_sandbox INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
      INSERT INTO workspaces (id, name, path, sandbox, created_at) VALUES
        ('w-on', 'on', '/tmp/on', '{"on":true,"workFreely":true,"allowsSharedKernel":false,"network":"closed","alsoReaches":[]}', 1),
        ('w-off', 'off', '/tmp/off', '{}', 1);
      INSERT INTO conversations (id, workspace_id, harness, title, ask_mode, room_id, outside_sandbox, created_at, updated_at) VALUES
        ('c-in', 'w-on', 'claude', 'In', 'always', NULL, 0, 1, 1),
        ('c-out', 'w-on', 'claude', 'Out', 'always', NULL, 1, 2, 2),
        ('c-room', 'w-on', 'claude', 'Room', 'always', 'r1', 0, 3, 3),
        ('c-off', 'w-off', 'claude', 'Off', 'always', NULL, 0, 4, 4);
    `);
    db.close();

    const store = new Store(path);
    expect(store.findConversation("c-in")?.inSandbox).toBe(true);
    expect(store.findConversation("c-out")?.inSandbox).toBeUndefined();
    expect(store.findConversation("c-room")?.inSandbox).toBeUndefined();
    expect(store.findConversation("c-off")?.inSandbox).toBeUndefined();
    store.close();
  });

  test("reopening folds the threads an agent's handover inside a thread started back into that thread, with their calls and steps", () => {
    const path = join(mkdtempSync(join(tmpdir(), "mirador-store-")), "state.sqlite");
    const before = new Store(path);
    const ownerId = before.ownerId();
    const author = { personId: ownerId };
    before.insertWorkspace({ id: "w1", name: "project", path: "/tmp/project", defaultLaunch: { harness: "claude", profileId: null }, createdAt: 1 });
    before.insertRoom({ id: "r1", name: "Launch", workspaceId: "w1", agents: [], permissions: "read-freely", people: [], peoplesTasksWait: true, claudeSetup: ALL_OF_CLAUDE_SETUP, agentsReadGuests: true, membersBringAgents: true, broughtAgentsFollowPermissions: false, sandbox: NO_SANDBOX, plugins: [], createdAt: 1 });
    const asked = before.appendRoomMessage({ id: "m1", roomId: "r1", at: 1, author, text: "@Builder start", tags: ["builder"], threadId: null });
    const buildersThread = { id: "t-builder", roomId: "r1", messageId: asked.id, profileId: "builder" };
    before.insertRoomThread(buildersThread);
    const handoverToReviewer = before.appendRoomMessage({ id: "m2", roomId: "r1", at: 2, author: { profileId: "builder" }, text: "Over to Reviewer", tags: ["reviewer"], threadId: buildersThread.id, answers: asked.id });
    before.insertRoomThread({ id: "t-reviewer", roomId: "r1", messageId: handoverToReviewer.id, profileId: "reviewer" });
    const untaggedFollowUp = before.appendRoomMessage({ id: "m3", roomId: "r1", at: 3, author, text: "Also check edge cases", tags: [], threadId: "t-reviewer" });
    const handoverToTester = before.appendRoomMessage({ id: "m4", roomId: "r1", at: 4, author: { profileId: "reviewer" }, text: "Asking Tester", tags: ["tester"], threadId: "t-reviewer", answers: handoverToReviewer.id });
    const followUpAnswer = before.appendRoomMessage({ id: "m5", roomId: "r1", at: 5, author: { profileId: "reviewer" }, text: "Edge cases hold", tags: [], threadId: "t-reviewer", answers: untaggedFollowUp.id });
    before.insertWorkspaceCall({ id: "c1", roomId: "r1", agentId: "reviewer", threadId: "t-reviewer", at: 4, kind: "read", about: "README.md", state: "done", diff: null, result: null, answeredBy: null });
    before.upsertBroughtStep({ id: "s1", roomId: "r1", agentId: "reviewer", threadId: "t-reviewer", at: 4, kind: "text", delta: "reading" });
    before.insertRoomThread({ id: "t-tester", roomId: "r1", messageId: handoverToTester.id, profileId: "tester" });
    const testersAnswer = before.appendRoomMessage({ id: "m6", roomId: "r1", at: 6, author: { profileId: "tester" }, text: "Tests green", tags: [], threadId: "t-tester", answers: handoverToTester.id });
    before.close();

    const reopened = new Store(path);
    const messages = reopened.listRoomMessages("r1");
    const threads = reopened.listRoomThreads("r1");
    expect(threads).toEqual([buildersThread]);
    expect(messagesOfThread({ messages, threads }, buildersThread).map(({ id }) => id)).toEqual([asked, handoverToReviewer, untaggedFollowUp, handoverToTester, followUpAnswer, testersAnswer].map(({ id }) => id));
    expect(messages.find(({ id }) => id === untaggedFollowUp.id)!.tags).toEqual(["reviewer"]);
    expect(unanswered({ messages, threads })).toEqual([]);
    expect(reopened.listWorkspaceCalls("r1").map(({ threadId }) => threadId)).toEqual([buildersThread.id]);
    expect(reopened.listBroughtSteps("r1").map(({ threadId }) => threadId)).toEqual([buildersThread.id]);
    reopened.close();
  });

  test("configures SQLite cache, in-memory temp store and indexes so hot reads avoid temp sorts and full scans", () => {
    const path = join(mkdtempSync(join(tmpdir(), "mirador-store-")), "state.sqlite");
    const store = new Store(path);
    const db = (store as unknown as { db: Database }).db;
    expect((db.query("PRAGMA cache_size").get() as { cache_size: number }).cache_size).toBe(-65536);
    expect((db.query("PRAGMA temp_store").get() as { temp_store: number }).temp_store).toBe(2);
    if (process.platform !== "win32") {
      expect((db.query("PRAGMA mmap_size").get() as { mmap_size: number }).mmap_size).toBeGreaterThanOrEqual(268435456);
    }

    const planOf = (sql: string, ...params: (string | number)[]) =>
      (db.query(`EXPLAIN QUERY PLAN ${sql}`).all(...params) as { detail: string }[]).map(({ detail }) => detail).join("\n");

    const listConversationsPlan = planOf("SELECT id FROM conversations ORDER BY created_at");
    expect(listConversationsPlan).toContain("conversations_by_created_at");
    expect(listConversationsPlan).not.toContain("TEMP B-TREE");

    const canvasPlan = planOf("SELECT item FROM canvas_items WHERE conversation_id = ? ORDER BY created_at", "c1");
    expect(canvasPlan).toContain("canvas_items_by_conversation");
    expect(canvasPlan).not.toContain("TEMP B-TREE");

    const configPlan = planOf("SELECT config_options FROM conversations WHERE profile_id = ? AND config_options != '[]' ORDER BY updated_at DESC, rowid DESC LIMIT 1", "p1");
    expect(configPlan).toContain("conversations_by_profile_updated");
    expect(configPlan).not.toContain("TEMP B-TREE");

    const roomPlan = planOf("SELECT id FROM conversations WHERE room_id = ? ORDER BY created_at", "r1");
    expect(roomPlan).toContain("conversations_by_room");
    expect(roomPlan).not.toContain("TEMP B-TREE");

    const turnEndsPlan = planOf(
      `SELECT events.conversation_id FROM events INDEXED BY host_events_by_type_at
       JOIN conversations ON conversations.id = events.conversation_id
       WHERE json_extract(event, '$.type') <> 'acp' AND json_extract(event, '$.type') IN ('turn-end', 'error') AND at >= ?`,
      0,
    );
    expect(turnEndsPlan).toContain("host_events_by_type_at");

    const typedPlan = planOf(
      `SELECT e.event FROM conversations c
       JOIN events e INDEXED BY host_events_by_conversation ON e.conversation_id = c.id
       WHERE c.workspace_id = ? AND c.id != ? AND json_extract(e.event, '$.type') <> 'acp'
         AND json_extract(e.event, '$.type') IN ('user-message', 'user-command')
       ORDER BY e.at DESC, e.seq DESC LIMIT 10`,
      "w1",
      "c1",
    );
    expect(typedPlan).toContain("conversations_by_workspace");
    expect(typedPlan).toContain("host_events_by_conversation");
    store.close();
  });

  test("lists Claude sessions and sandboxed workspaces directly without reading full conversation rows", () => {
    const { store, conversation } = seededStore();
    store.insertWorkspace({ id: "w2", name: "other", path: "/tmp/other", defaultLaunch: { harness: "claude", profileId: null }, createdAt: 2 });
    store.insertRoom({
      id: "r1",
      name: "Launch",
      workspaceId: "w2",
      agents: [],
      permissions: "read-freely",
      people: [],
      peoplesTasksWait: true,
      claudeSetup: ALL_OF_CLAUDE_SETUP,
      agentsReadGuests: true,
      membersBringAgents: true,
      broughtAgentsFollowPermissions: false,
      sandbox: NO_SANDBOX,
      plugins: [],
      createdAt: 1,
    });
    store.updateConversation({ ...conversation, acpSessionId: "s-plain" });
    store.insertConversation({ ...conversation, id: "c-no-session", acpSessionId: null, inSandbox: true });
    store.insertConversation({ ...conversation, id: "c-opencode", harness: "opencode", acpSessionId: "s-open" });
    store.insertConversation({ ...conversation, id: "c-room", workspaceId: "w2", roomId: "r1", acpSessionId: "s-room", inSandbox: true });
    store.appendEvent("c1", { type: "acp", update: { sessionUpdate: "available_commands_update", availableCommands: [{ name: "review", description: "Review" }] } });

    expect(store.listClaudeSessions()).toEqual([
      { id: "c1", workspaceId: "w1", profileId: null, acpSessionId: "s-plain" },
      { id: "c-room", workspaceId: "w2", profileId: null, acpSessionId: "s-room", roomId: "r1", inSandbox: true },
    ]);
    expect(store.hasSandboxedConversationInWorkspace("w1")).toBe(true);
    expect(store.hasSandboxedConversationInWorkspace("w2")).toBe(false);
    expect(store.workspacesWithSandboxedConversations()).toEqual(["w1"]);
    expect(store.latestAvailableCommands(store.findConversation("c1")!).map(({ name }) => name)).toEqual(["review"]);
  });
});
