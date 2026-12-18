import { describe, expect, test } from "bun:test";
import type { BroughtAgentHere } from "../shared/brought-agents.ts";
import type { Conversation, Machine, Workspace } from "../shared/model.ts";
import type { ServerMessage } from "../shared/protocol.ts";
import { NO_SANDBOX } from "../shared/sandbox.ts";
import { broughtTaskPrompt, parseBroughtTaskPrompt, parseRoomCatchUp } from "../shared/rooms.ts";
import { jumpToRoomMessageIn } from "../web/machine-place.ts";
import { initialStateFor, reducer, type AppState } from "../web/state.ts";
import { snapshotMessage } from "./snapshot-message.ts";

const conversation = (id: string, marks: Pick<Conversation, "broughtIntoRoom" | "worksInRoomsWorkspace"> = {}): Conversation => ({
  id,
  workspaceId: "w1",
  harness: "claude",
  profileId: "p1",
  title: id,
  titleSetByUser: true,
  acpSessionId: null,
  askMode: "next-message",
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
  createdAt: 1,
  updatedAt: 1,
  position: 0,
  ...marks,
});

const own = conversation("own");
const coder = conversation("coder", { broughtIntoRoom: true });
const inRoomsWorkspace = conversation("in-rooms-workspace", { worksInRoomsWorkspace: true });
const forkOfCoder = conversation("fork-of-coder", { broughtIntoRoom: true });

const annsMachine: Machine = { id: "m1", name: "Ann's machine", origin: "https://m1.example.ts.net", createdAt: 1, relayPort: 4620, joined: true, color: null, hostId: null, outOfRooms: false, asPerson: true, relayKey: null, peerToPeer: false, knocks: [], ownerName: null };
const coderInGarden: BroughtAgentHere = { id: "b1", machineId: "m1", roomId: "garden", agentId: "a1", profileId: "p1", workspaceId: "w1", othersTasks: "after-ok", conversationId: coder.id };

const serverSent = (state: AppState, message: ServerMessage) => reducer(state, { type: "server", message });
const loaded = (broughtShownInRooms: boolean, selected: string | null = null) =>
  serverSent(initialStateFor(selected, null, null, broughtShownInRooms), snapshotMessage({ conversations: [own, coder, inRoomsWorkspace, forkOfCoder], machines: [annsMachine], broughtAgents: [coderInGarden] }));
const ids = (conversations: Conversation[]) => conversations.map(({ id }) => id);

describe("the conversations of the agents you brought into rooms", () => {
  test("show in no chat list, whether or not the page shows other machines' rooms", () => {
    const shownInRooms = loaded(true);
    expect([ids(shownInRooms.conversations), ids(shownInRooms.broughtConversations)]).toEqual([["own"], ["coder", "in-rooms-workspace", "fork-of-coder"]]);
    const remote = loaded(false);
    expect([ids(remote.conversations), ids(remote.broughtConversations)]).toEqual([["own"], ["coder", "in-rooms-workspace", "fork-of-coder"]]);
  });

  test("synthetic forBroughtAgents workspaces are ignored in snapshots and updates", () => {
    const ownWorkspace: Workspace = { id: "w1", name: "mine", path: "/tmp/mine", defaultLaunch: { harness: "claude", profileId: "p1" }, groupId: null, position: 0, color: null, newConversationsIn: "folder", worktreeSetup: "", sandbox: NO_SANDBOX, sandboxPlugins: [], sideChatAccess: null, createdAt: 1 };
    const synthetic: Workspace = { ...ownWorkspace, id: "w-brought", name: "Garden · Ann's machine", path: "/tmp/brought-agents/m1-garden", forBroughtAgents: true };
    const fromSnapshot = serverSent(initialStateFor(null, null, null, false), snapshotMessage({ workspaces: [ownWorkspace, synthetic] }));
    expect(fromSnapshot.workspaces.map(({ id }) => id)).toEqual(["w1"]);
    const afterUpsert = serverSent(fromSnapshot, { type: "workspace.upserted", workspace: synthetic });
    expect(afterUpsert.workspaces.map(({ id }) => id)).toEqual(["w1"]);
  });

  test("one made or changed later goes where it shows", () => {
    const made = serverSent(loaded(true), { type: "conversation.upserted", conversation: conversation("another", { broughtIntoRoom: true }) });
    expect([ids(made.conversations), ids(made.broughtConversations)]).toEqual([["own"], ["coder", "in-rooms-workspace", "fork-of-coder", "another"]]);
  });

  test("picked, its room opens on the other machine with its work beside it; one with no room of its own changes nothing", () => {
    const state = loaded(true);
    const picked = reducer(state, { type: "select", conversationId: coder.id });
    expect([picked.selectedJoinedRoom, picked.broughtWorkShown, picked.selectedConversationId]).toEqual([{ machineId: "m1", roomId: "garden" }, coder.id, null]);
    expect(reducer(state, { type: "select", conversationId: forkOfCoder.id })).toMatchObject({ selectedJoinedRoom: null, broughtWorkShown: null, selectedConversationId: null });
    expect(reducer(loaded(false), { type: "select", conversationId: coder.id })).toMatchObject({ selectedJoinedRoom: null, broughtWorkShown: null, selectedConversationId: null });
  });

  test("a page loaded on one opens its room once the snapshot says it is one", () => {
    expect(loaded(true, coder.id)).toMatchObject({ selectedJoinedRoom: { machineId: "m1", roomId: "garden" }, broughtWorkShown: coder.id, selectedConversationId: null });
    expect(loaded(true, forkOfCoder.id)).toMatchObject({ selectedJoinedRoom: null, selectedConversationId: null });
    expect(loaded(false, coder.id)).toMatchObject({ selectedJoinedRoom: null, selectedConversationId: null });
  });

  test("its work stops showing as anything else is picked, or as it is deleted", () => {
    const shown = reducer(loaded(true), { type: "select", conversationId: coder.id });
    expect(reducer(shown, { type: "select", conversationId: own.id }).broughtWorkShown).toBeNull();
    expect(reducer(shown, { type: "select-joined-room", machineId: "m1", roomId: "garden" }).broughtWorkShown).toBeNull();
    const deleted = serverSent(reducer(shown, { type: "keep-brought-work", conversationIds: [coder.id] }), { type: "conversation.deleted", conversationId: coder.id });
    expect([deleted.broughtWorkShown, ids(deleted.broughtConversations), deleted.broughtWork]).toEqual([null, ["in-rooms-workspace", "fork-of-coder"], []]);
  });

  test("kept subscribed while their room shows, keeping what was loaded of those still in it", () => {
    const kept = reducer(loaded(true), { type: "keep-brought-work", conversationIds: [coder.id] });
    const loadedWork = { ...kept, broughtWork: kept.broughtWork.map((open) => ({ ...open, loaded: true })) };
    const both = reducer(loadedWork, { type: "keep-brought-work", conversationIds: [coder.id, inRoomsWorkspace.id] });
    expect(both.broughtWork.map(({ conversationId, loaded }) => [conversationId, loaded])).toEqual([
      [coder.id, true],
      [inRoomsWorkspace.id, false],
    ]);
    expect(reducer(both, { type: "keep-brought-work", conversationIds: [coder.id, inRoomsWorkspace.id] })).toBe(both);
  });
});

describe("parsing brought-agent task cards and room jump messages", () => {
  test("extracts the triggering message, seq, thread seq, and earlier count from a framed room catch-up", () => {
    const catchUp = [
      'You are an attendee of the room "workshop" in Mirador.',
      "New messages in the room, the last one for you:",
      "#218 [owner] sodre90, 2026-12-01 16:38 UTC:",
      "> aws security group needs updating",
      "#226 [approver] Tomi, 2026-12-01 16:43 UTC (in thread #178):",
      "> pls update the README",
      "#243 [member's agent] aillm-gateway-claude (Tomi), 2026-12-01 16:54 UTC (in thread #217, replying to #217):",
      "> @Claude CLDR (Misi), yes: both clouds need it.",
      "> Second line of the ask.",
    ].join("\n");

    expect(parseRoomCatchUp(catchUp)).toEqual({
      asked: "@Claude CLDR (Misi), yes: both clouds need it.\nSecond line of the ask.",
      messageSeq: 243,
      threadSeq: 217,
      earlierCount: 2,
      hasWholeText: true,
    });

    const wrapped = broughtTaskPrompt({
      roomName: "workshop",
      machineName: "Ann's machine",
      by: { role: "member's agent", name: "aillm-gateway-claude (Tomi)" },
      text: catchUp,
      inRoomsWorkspace: false,
    });
    expect(parseBroughtTaskPrompt(wrapped)).toEqual({
      asked: "@Claude CLDR (Misi), yes: both clouds need it.\nSecond line of the ask.",
      messageSeq: 243,
      threadSeq: 217,
      earlierCount: 2,
      hasWholeText: true,
    });
  });

  test("handles top-level framed messages without a thread and plain unframed task text", () => {
    const topLevel = [
      "New messages in the room, the last one for you:",
      "#12 [owner] Ann, 2026-12-01 10:00 UTC:",
      "> @Coder (Mia) check status",
    ].join("\n");
    expect(parseRoomCatchUp(topLevel)).toEqual({
      asked: "@Coder (Mia) check status",
      messageSeq: 12,
      threadSeq: null,
      earlierCount: 0,
      hasWholeText: true,
    });
    expect(parseRoomCatchUp("Plain task without headers")).toEqual({
      asked: "Plain task without headers",
      messageSeq: null,
      threadSeq: null,
      earlierCount: 0,
      hasWholeText: false,
    });
  });

  test("validates parent-to-frame room jump messages", () => {
    expect(jumpToRoomMessageIn({ type: "mirador:jump-to-room-message", roomId: "r1", messageSeq: 243, threadSeq: 217 })).toEqual({
      roomId: "r1",
      messageSeq: 243,
      threadSeq: 217,
    });
    expect(jumpToRoomMessageIn({ type: "mirador:jump-to-room-message", roomId: "r1", messageSeq: 12 })).toEqual({
      roomId: "r1",
      messageSeq: 12,
    });
    expect(jumpToRoomMessageIn({ type: "mirador:jump-to-room-message", roomId: "r1" })).toBeNull();
    expect(jumpToRoomMessageIn({ type: "mirador:jump-to-room-message", roomId: "", messageSeq: 1 })).toBeNull();
    expect(jumpToRoomMessageIn({ type: "mirador:jump-to-room-message", roomId: "r1", messageSeq: 0 })).toBeNull();
  });
});
