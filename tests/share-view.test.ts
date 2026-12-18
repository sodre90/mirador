import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hub, socketData } from "../host/hub.ts";
import { readersPageBefore } from "../host/low-data.ts";
import { admittedFromPerson, type PersonInRooms } from "../host/person-admission.ts";
import { conversationBehindStandIn, personView } from "../host/person-view.ts";
import { RoomService, type RoomSessions } from "../host/rooms.ts";
import { sharedConversationText, shareName, type Scrubbing } from "../host/shared-view.ts";
import { sharedPagePart } from "../host/shared-page.ts";
import { shareBecomingRoom, startedFromPart } from "../host/started-from.ts";
import { Store } from "../host/store.ts";
import { HostProblemError } from "../shared/host-problems.ts";
import type { AskItem, CanvasItem, Conversation, ConversationEvent, ShowItem, StoredEvent } from "../shared/model.ts";
import type { ServerMessage } from "../shared/protocol.ts";
import { ALL_OF_CLAUDE_SETUP } from "../shared/room-agent-setup.ts";
import { peopleReadingInBrowsers, PROFILES_MODEL, type Room } from "../shared/rooms.ts";
import { NO_SANDBOX, NO_SANDBOX_ENGINES } from "../shared/sandbox.ts";
import { DEFAULT_GIF_SEARCH_SETTING } from "../shared/room-gifs.ts";
import { isShareRoom, linkReaderPersonId, sharedConversationStandIn, type ShareVisibility } from "../shared/shares.ts";

const WORKSPACE = "/Users/owner/project";
const SECRET = "owners-own-secret-value";
const SHARE = "share-room";
const STAND_IN = sharedConversationStandIn(SHARE);
const scrubbing = (): Scrubbing => ({ secrets: [SECRET], places: [{ path: WORKSPACE, shownAs: "" }] });

const conversation: Conversation = {
  id: "c1",
  workspaceId: "w1",
  harness: "claude",
  profileId: "p1",
  title: `Fix ${WORKSPACE}/app.ts`,
  titleSetByUser: false,
  acpSessionId: "s1",
  askMode: "wait",
  bypassPermissions: false,
  status: "running",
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
  activity: { kind: "tool", title: `Read ${WORKSPACE}/.env`, toolCalls: 3 },
  configOptions: [],
  position: 0,
  createdAt: 1,
  updatedAt: 2,
};

const acp = (update: Record<string, unknown>) => ({ type: "acp", update }) as ConversationEvent;
const stored = (seq: number, event: ConversationEvent): StoredEvent => ({ seq, at: seq, event });
const reply = (seq: number, text: string) => stored(seq, acp({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } }));
const thought = (seq: number, text: string) => stored(seq, acp({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text } }));
const step = (seq: number) => stored(seq, acp({ sessionUpdate: "tool_call", toolCallId: "t1", title: `Read ${WORKSPACE}/.env`, status: "completed", rawInput: { command: `cat ${WORKSPACE}/.env` } }));

const turnEnd = (seq: number) => stored(seq, { type: "turn-end", stopReason: "end_turn" } as ConversationEvent);
/** A reply whose secret the agent split around a step that readers of its replies alone don't see. */
const secretSplitAroundAStep = [reply(1, `The key is ${SECRET.slice(0, 10)}`), step(2), reply(3, `${SECRET.slice(10)} now.\n`), turnEnd(4)];
const userMessage = (seq: number, text: string) => stored(seq, { type: "user-message", text } as ConversationEvent);
/** A turn whose reply holds a secret the agent split between two chunks, and a turn after it. */
const secretSplitBetweenChunks = [
  userMessage(1, "Go on."),
  reply(2, `The key is ${SECRET.slice(0, 10)}`),
  reply(3, `${SECRET.slice(10)} now.\n`),
  turnEnd(4),
  userMessage(5, "And then?"),
  reply(6, "Done.\n"),
  turnEnd(7),
];
const storedIn = (store: Store, events: StoredEvent[]) => events.forEach(({ event }) => store.appendEvent(conversation.id, event));
const textsOfEvents = (events: StoredEvent[]) => events.map(({ seq, event }) => [seq, event.type === "acp" && "content" in event.update ? (event.update.content as { text?: string }).text : event.type]);
const eventsIn = (messages: ServerMessage[]) => messages.flatMap((message) => ("events" in message ? message.events : []));

function aShare({ visibility = "steps", expiresAt = null }: { visibility?: ShareVisibility; expiresAt?: number | null } = {}) {
  const store = new Store(":memory:");
  store.insertWorkspace({ id: "w1", name: "project", path: WORKSPACE, defaultLaunch: { harness: "claude", profileId: null }, createdAt: 1 });
  store.insertPerson({ id: "reader", name: "Rita", color: null });
  store.insertPerson({ id: "stranger", name: "Sam", color: null });
  store.insertConversation(conversation);
  const room: Room = {
    id: SHARE,
    name: "Fix app.ts",
    workspaceId: "w1",
    agents: [],
    permissions: "ask-everything",
    people: [{ personId: "reader", role: "guest" }],
    peoplesTasksWait: true,
    claudeSetup: ALL_OF_CLAUDE_SETUP,
    agentsReadGuests: true,
    membersBringAgents: false,
    broughtAgentsFollowPermissions: false,
    sandbox: NO_SANDBOX,
    plugins: [],
    createdAt: 1,
    shares: { conversationId: conversation.id, visibility, expiresAt },
  };
  store.insertRoom(room);
  const view = personView(store, undefined, undefined, undefined, scrubbing);
  const reader = socketData("page", { deviceId: "d1", personId: "reader", isOwner: false });
  const stranger = socketData("page", { deviceId: "d2", personId: "stranger", isOwner: false });
  return { store, view, reader, stranger, room: store.findRoom(SHARE)! };
}

/** What the host knows a person by when it admits what they send, as the server builds it. */
const personIn = (store: Store, personId: string): PersonInRooms => ({
  roleIn: (roomId) => store.findRoom(roomId)?.people.find((person) => person.personId === personId)?.role ?? null,
  conversationBehind: (standIn) => conversationBehindStandIn(store, personId, standIn),
  roomOfCanvasItem: (itemId) => store.pageShareOf(itemId)?.id ?? null,
  readsOnlyIn: (roomId) => isShareRoom(store.findRoom(roomId)),
});

const history = (events: StoredEvent[], canvas: CanvasItem[] = []): ServerMessage => ({ type: "conversation.history", conversationId: conversation.id, events, canvas });
const live = (event: StoredEvent): ServerMessage => ({ type: "conversation.event", conversationId: conversation.id, event });
const textsIn = (messages: ServerMessage[]) => JSON.stringify(messages);
function refusal(send: () => unknown) {
  try {
    send();
    return "admitted";
  } catch (error) {
    return error instanceof HostProblemError ? error.problem.code : "unreadable";
  }
}

describe("the readers of a shared conversation", () => {
  test("know it by its stand-in alone, with its title and what the agent does scrubbed", () => {
    const { view, reader } = aShare();
    const [seen] = view({ type: "conversation.upserted", conversation }, reader);
    expect(seen).toMatchObject({ type: "conversation.upserted", conversation: { id: STAND_IN, roomId: SHARE, workspaceId: "", activity: { kind: "tool", toolCalls: 3 } } });
    expect(textsIn([seen!])).not.toContain(WORKSPACE);
    expect(textsIn([seen!])).not.toContain('"c1"');
  });

  test("see only that the agent works, not on what, when the share shows its replies alone", () => {
    const { view, reader } = aShare({ visibility: "replies" });
    const [seen] = view({ type: "conversation.upserted", conversation }, reader);
    expect(seen).toMatchObject({ conversation: { activity: { kind: "working", title: "" } } });
  });

  test("are the only ones to hear of it with the room, not people outside it", () => {
    const { view, stranger, room } = aShare();
    expect(view({ type: "room.upserted", room }, stranger)).toEqual([]);
  });

  test("hear of it with the room, under its stand-in, and see the room name it by the stand-in too", () => {
    const { view, reader, room } = aShare();
    const messages = view({ type: "room.upserted", room }, reader);
    expect(messages.find((message) => message.type === "room.upserted")).toMatchObject({ room: { shares: { conversationId: STAND_IN, visibility: "steps" } } });
    expect(messages.find((message) => message.type === "conversation.upserted")).toMatchObject({ conversation: { id: STAND_IN } });
  });

  test("get its history at the share's visibility, scrubbed, and its pages but no plugin's", () => {
    const { view, reader } = aShare();
    const page: CanvasItem = { id: "page-1", conversationId: conversation.id, kind: "show", title: `Plan for ${WORKSPACE}`, status: "shown", createdAt: 1, html: `<p>${SECRET}</p>` };
    const review: CanvasItem = { id: "review-1", conversationId: conversation.id, kind: "plugin", plugin: "review", type: "review", icon: "", placement: "page", title: "Review", status: "shown", createdAt: 1, data: {} };
    const [seen] = view(history([reply(1, "Looking.\n"), thought(2, "Hmm.\n"), step(3)], [page, review]), reader);
    expect(seen).toMatchObject({ type: "conversation.history", conversationId: STAND_IN });
    if (seen?.type !== "conversation.history") throw new Error("no history");
    expect(seen.events.map(({ seq, event }) => [seq, event.type === "acp" ? event.update.sessionUpdate : event.type])).toEqual([
      [1, "agent_message_chunk"],
      [3, "tool_call"],
    ]);
    expect(seen.events[1]!.event).toEqual(acp({ sessionUpdate: "tool_call", toolCallId: "t1", title: "Read .env", status: "completed" }));
    expect(seen.canvas.map(({ id, conversationId }) => [id, conversationId])).toEqual([["page-1", STAND_IN]]);
    expect(textsIn([seen])).not.toContain(SECRET);
    expect(textsIn([seen])).not.toContain(WORKSPACE);
  });

  test("read it live, a secret split between two chunks masked whole", () => {
    const { view, reader } = aShare();
    view(history([]), reader);
    const first = view(live(reply(1, `The key is ${SECRET.slice(0, 10)}`)), reader);
    const second = view(live(reply(2, `${SECRET.slice(10)} now.\n`)), reader);
    expect(first).toEqual([]);
    expect(textsIn(second)).not.toContain(SECRET.slice(10));
    expect(second).toEqual([{ type: "conversation.event", conversationId: STAND_IN, event: reply(1, "The key is ••• now.\n") }]);
  });

  test("get a secret split around a step they don't see masked whole, in their history and a page back alike", () => {
    const { view, reader } = aShare({ visibility: "replies" });
    const fromHistory = view(history(secretSplitAroundAStep), reader);
    const fromEarlier = view({ type: "conversation.earlier", requestId: "r1", conversationId: conversation.id, beforeSeq: 5, events: secretSplitAroundAStep, hasEarlier: false }, reader);
    [fromHistory, fromEarlier].forEach((messages) => {
      expect(textsIn(messages)).not.toContain(SECRET.slice(10));
      expect(textsOfEvents(eventsIn(messages))).toEqual([
        [3, "The key is ••• now.\n"],
        [4, "turn-end"],
      ]);
    });
  });

  test("get no part of a message in a page back asked to end inside it, so a secret split between its chunks stays masked", () => {
    const { store, view, reader } = aShare({ visibility: "replies" });
    storedIn(store, secretSplitBetweenChunks);
    const pageBefore = (beforeSeq: number) => {
      const admitted = admittedFromPerson({ type: "conversation.load-earlier", requestId: "r1", conversationId: STAND_IN, beforeSeq }, personIn(store, "reader"));
      if (admitted?.type !== "conversation.load-earlier") throw new Error("not admitted");
      return view({ type: "conversation.earlier", requestId: "r1", beforeSeq, ...readersPageBefore(store, admitted.conversationId, admitted.beforeSeq) }, reader);
    };
    expect(textsIn(pageBefore(3))).not.toContain(SECRET.slice(0, 10));
    expect(eventsIn(pageBefore(3))).toEqual([]);
    expect(textsOfEvents(eventsIn(pageBefore(5))).map(([, text]) => text)).toEqual(["user-message", "The key is ••• now.\n", "turn-end"]);
  });

  test("see from then on only what the share shows after the owner narrows it", () => {
    const { store, view, reader } = aShare({ visibility: "everything" });
    view(history([]), reader);
    expect(view(live(thought(1, "Considering.\n")), reader)).toHaveLength(1);
    store.setShare(SHARE, { visibility: "replies", expiresAt: null });
    expect(view(live(thought(2, "More.\n")), reader)).toEqual([]);
    expect(view(live(step(3)), reader)).toEqual([]);
    expect(view(live(reply(4, "Done.\n")), reader)).toHaveLength(1);
  });

  test("keep the words held back of a message being written when the owner changes what they see", () => {
    const { store, view, reader } = aShare({ visibility: "steps" });
    view(history([]), reader);
    expect(view(live(reply(1, "The first half ")), reader)).toEqual([]);
    store.setShare(SHARE, { visibility: "everything", expiresAt: null });
    expect(view(live(reply(2, "and the rest.\n")), reader)).toEqual([{ type: "conversation.event", conversationId: STAND_IN, event: reply(1, "The first half and the rest.\n") }]);
  });

  test("never get thinking held back before the owner showed them replies alone", () => {
    const { store, view, reader } = aShare({ visibility: "everything" });
    view(history([]), reader);
    expect(view(live(thought(1, "Half a thought ")), reader)).toEqual([]);
    store.setShare(SHARE, { visibility: "replies", expiresAt: null });
    expect(view(live(reply(2, "Done.\n")), reader)).toEqual([{ type: "conversation.event", conversationId: STAND_IN, event: reply(2, "Done.\n") }]);
  });

  test("follow it by its stand-in, which names nothing once the share ran out", () => {
    expect(conversationBehindStandIn(aShare().store, "reader", STAND_IN)).toBe(conversation.id);
    expect(conversationBehindStandIn(aShare().store, "stranger", STAND_IN)).toBeNull();
    expect(conversationBehindStandIn(aShare({ expiresAt: Date.now() - 1 }).store, "reader", STAND_IN)).toBeNull();
  });

  test("read nothing more once the share ran out", () => {
    const { view, reader } = aShare({ expiresAt: Date.now() - 1 });
    expect(view({ type: "conversation.upserted", conversation }, reader)).toEqual([]);
    expect(view(history([reply(1, "Hi.\n")]), reader)).toEqual([]);
    expect(view(live(reply(2, "Hi.\n")), reader)).toEqual([]);
  });

  test("read nothing more once the owner stops sharing it, while they were reading it", () => {
    const { store, view, reader } = aShare();
    view(history([]), reader);
    expect(view(live(reply(1, "Hi.\n")), reader)).toHaveLength(1);
    store.deleteRoom(SHARE);
    expect(view(live(reply(2, "More.\n")), reader)).toEqual([]);
    expect(view({ type: "conversation.upserted", conversation }, reader)).toEqual([]);
    expect(conversationBehindStandIn(store, "reader", STAND_IN)).toBeNull();
  });

  test("are the only ones who read it", () => {
    const { view, stranger } = aShare();
    expect(view({ type: "conversation.upserted", conversation }, stranger)).toEqual([]);
    expect(view(history([reply(1, "Hi.\n")]), stranger)).toEqual([]);
    expect(view(live(reply(2, "Hi.\n")), stranger)).toEqual([]);
  });
});

describe("a browser reading a share", () => {
  test("is marked among the share's people, and its device kept apart from those that joined; once it stops, neither is", () => {
    const { store } = aShare();
    store.insertPerson({ id: "bea", name: "Bea", color: null });
    store.insertDevice({ id: "beas-browser", name: "Bea", personId: "bea", joinedAt: 1, lastSeenAt: 1 }, "hash");
    store.setRoomPersonRole(SHARE, "bea", "guest");
    store.addBrowserReader(SHARE, "reader-key", "bea", "beas-browser");
    expect(store.findRoom(SHARE)!.people).toEqual([
      { personId: "reader", role: "guest" },
      { personId: "bea", role: "guest", inBrowser: true },
    ]);
    expect([...store.browserReaderDeviceIds()]).toEqual(["beas-browser"]);
    store.removeBrowserReaders(SHARE, "bea");
    expect(store.findRoom(SHARE)!.people.find(({ personId }) => personId === "bea")).toEqual({ personId: "bea", role: "guest" });
    expect(store.browserReaderDeviceIds().size).toBe(0);
  });
});

describe("a share's name for its readers", () => {
  test("is its title, scrubbed of this computer's folders and secrets", () => {
    expect(shareName(`Fix ${WORKSPACE}/app.ts with ${SECRET}`, "Shared page", scrubbing())).toBe("Fix app.ts with •••");
    expect(shareName("🚀", "Shared page", scrubbing())).toBe("🚀");
  });

  test("is the name the owner gave for then, where the title scrubbed says nothing: a folder of this computer alone, or a secret", () => {
    expect([` ${WORKSPACE} `, `${WORKSPACE}/`, SECRET, "  "].map((title) => shareName(title, "Shared page", scrubbing()))).toEqual(["Shared page", "Shared page", "Shared page", "Shared page"]);
  });
});

describe("sharing a conversation", () => {
  const sessions = {} as RoomSessions;
  const notifications = { notify: () => {}, roomTaskHeld: () => {} };
  const roomsOn = (store: Store) => new RoomService(store, new Hub(), sessions, notifications, mkdtempSync(join(tmpdir(), "share-")));

  function letBeaReadInABrowser(store: Store) {
    store.insertPerson({ id: "bea", name: "Bea", color: null });
    store.insertDevice({ id: "beas-browser", name: "Bea", personId: "bea", joinedAt: 1, lastSeenAt: 1 }, "hash");
    store.setRoomPersonRole(SHARE, "bea", "guest");
    store.addBrowserReader(SHARE, "reader-key", "bea", "beas-browser");
  }

  const turnIntoARoom = (rooms: RoomService) =>
    rooms.convertShare(SHARE, { profileIds: [], models: {}, permissions: "ask-everything", roles: { reader: "member", bea: "guest" } }, shareBecomingRoom(SHARE, conversation, [], [], "steps", scrubbing(), false));

  test("reads on as a guest in the room the share became, marked so for everyone in it, and may open the conversation it began as", () => {
    const { store, view, reader } = aShare();
    letBeaReadInABrowser(store);
    turnIntoARoom(roomsOn(store));
    const beas = socketData("page", { deviceId: "beas-browser", personId: "bea", isOwner: false });
    const roomFor = (socket: typeof reader) => view({ type: "room.upserted", room: store.findRoom(SHARE)! }, socket).find((message) => message.type === "room.upserted");
    expect(roomFor(reader)).toMatchObject({ room: { people: [{ personId: "reader", role: "member" }, { personId: "bea", role: "guest", inBrowser: true }] } });
    expect(roomFor(beas)).toMatchObject({ room: { startedFrom: { title: "Fix app.ts" } } });
    expect(store.browserReadersIn(SHARE)).toEqual(["bea"]);
  });

  test("takes one let in to read it in a browser into no other room, nor changes their role in the room it became", () => {
    const { store } = aShare();
    letBeaReadInABrowser(store);
    const rooms = roomsOn(store);
    turnIntoARoom(rooms);
    const elsewhere = rooms.create("Elsewhere", "w1", [], "ask-everything");
    expect([SHARE, elsewhere.id].map((roomId) => refusal(() => rooms.setPersonRole(roomId, "bea", "member")))).toEqual(["room-reader-in-browser", "room-reader-in-browser"]);
    expect(refusal(() => rooms.setPersonRole(elsewhere.id, "reader", "member"))).toBe("admitted");
    expect(peopleReadingInBrowsers(store.listRooms())).toEqual(new Set(["bea"]));
  });

  test("makes a room with no agents that shares it, and sharing it again changes that room", () => {
    const { store } = aShare();
    const own = { ...conversation, id: "c2" };
    store.insertConversation(own);
    const rooms = roomsOn(store);
    const room = rooms.share("c2", " Fix it ", { visibility: "replies", expiresAt: 5 });
    expect(room).toMatchObject({ name: "Fix it", agents: [], membersBringAgents: false, shares: { conversationId: "c2", visibility: "replies", expiresAt: 5 } });
    const again = rooms.share("c2", "Fixed", { visibility: "everything", expiresAt: null });
    expect(again).toMatchObject({ id: room.id, name: "Fixed", shares: { conversationId: "c2", visibility: "everything", expiresAt: null } });
    expect(store.listRooms().filter(({ shares }) => shares?.conversationId === "c2")).toHaveLength(1);
  });

  test("ends for its readers once it becomes a room, which names it nowhere", () => {
    const { store, view, reader, room } = aShare();
    view({ type: "room.upserted", room }, reader);
    roomsOn(store).convertShare(SHARE, { profileIds: [], models: {}, permissions: "ask-everything", roles: {} }, { conversationId: conversation.id, visibility: "steps", throughSeq: 0, text: "", title: "", pages: [], inRoom: false });
    const news = view({ type: "room.upserted", room: store.findRoom(SHARE)! }, reader);
    expect(news).toContainEqual({ type: "conversation.deleted", conversationId: STAND_IN });
    expect(textsIn(news)).not.toContain('"c1"');
    expect(conversationBehindStandIn(store, "reader", STAND_IN)).toBeNull();
    expect(view(live(reply(1, "Hi.\n")), reader)).toEqual([]);
  });

  test("stopped, lets go of the conversation for readers who stay in another room, who hear of it again when it is shared anew", () => {
    const { store, view, reader, room } = aShare();
    view({ type: "room.upserted", room }, reader);
    view(history([]), reader);
    store.deleteRoom(SHARE);
    expect(view({ type: "room.deleted", roomId: SHARE }, reader)).toContainEqual({ type: "conversation.deleted", conversationId: STAND_IN });
    expect(view({ type: "conversation.deleted", conversationId: conversation.id }, reader)).toEqual([]);
    const again = roomsOn(store).share(conversation.id, "Fix app.ts", { visibility: "steps", expiresAt: null });
    store.setRoomPersonRole(again.id, "reader", "guest");
    const news = view({ type: "room.upserted", room: store.findRoom(again.id)! }, reader);
    expect(news.find((message) => message.type === "conversation.upserted")).toMatchObject({ conversation: { id: sharedConversationStandIn(again.id) } });
  });

  test("tells the agents of the room it becomes of the conversation as its readers read it", () => {
    const events = [stored(1, { type: "user-message", text: `Fix ${WORKSPACE}/app.ts` } as ConversationEvent), step(2), reply(3, `Done, the key was ${SECRET}.\n`)];
    const [replies, steps] = (["replies", "steps"] as const).map((visibility) => sharedConversationText(events, visibility, scrubbing()));
    expect(replies).toBe("User: Fix app.ts\n\nAssistant: Done, the key was •••.");
    expect(steps).toContain("(tool: Read .env)");
    expect(steps).not.toContain(WORKSPACE);
  });

  test("tell the agents of the room it becomes of a secret split around a step its readers didn't see masked whole", () => {
    expect(sharedConversationText(secretSplitAroundAStep, "replies", scrubbing())).toBe("Assistant: The key is ••• now.");
  });

  test("read a secret split around a step they didn't see masked whole in the conversation a room began as, its newest part and a part back", () => {
    const { store } = aShare({ visibility: "replies" });
    const nextTurn = [userMessage(6, "And then?"), reply(7, "Done.\n"), turnEnd(8)];
    storedIn(store, [userMessage(1, "Go on."), ...secretSplitAroundAStep, ...nextTurn]);
    roomsOn(store).convertShare(SHARE, { profileIds: [], models: {}, permissions: "ask-everything", roles: {} }, shareBecomingRoom(SHARE, conversation, store.listEvents(conversation.id), [], "replies", scrubbing(), false));
    const asked = (beforeSeq?: number) => startedFromPart(store, scrubbing, "reader", { owners: [], readers: "" }, { type: "room.started-from.load", requestId: "r1", roomId: SHARE, ...(beforeSeq !== undefined && { beforeSeq }) });
    const newest = asked();
    const aPartBack = asked(nextTurn[0]!.seq);
    [newest, aPartBack].forEach((answer) => expect(textsIn([answer])).not.toContain(SECRET.slice(10)));
    expect(textsOfEvents(eventsIn([aPartBack])).map(([, text]) => text)).toEqual(["user-message", "The key is ••• now.\n", "turn-end"]);
  });

  test("ends a part back through the conversation a room began as where a turn starts, so a secret split between a message's chunks stays masked", () => {
    const { store } = aShare({ visibility: "replies" });
    storedIn(store, secretSplitBetweenChunks);
    roomsOn(store).convertShare(SHARE, { profileIds: [], models: {}, permissions: "ask-everything", roles: {} }, shareBecomingRoom(SHARE, conversation, store.listEvents(conversation.id), [], "replies", scrubbing(), false));
    const aPartBefore = (beforeSeq: number) =>
      startedFromPart(store, scrubbing, "reader", { owners: [], readers: "" }, { type: "room.started-from.load", requestId: "r1", roomId: SHARE, beforeSeq });
    expect(textsIn([aPartBefore(3)])).not.toContain(SECRET.slice(0, 10));
    expect(eventsIn([aPartBefore(3)])).toEqual([]);
    expect(textsOfEvents(eventsIn([aPartBefore(5)])).map(([, text]) => text)).toEqual(["user-message", "The key is ••• now.\n", "turn-end"]);
  });

  test("keeps in the conversation a room began as the message the agent wrote before steps still running then, scrubbed whole", () => {
    const { store } = aShare({ visibility: "replies" });
    const stillRunning = acp({ sessionUpdate: "tool_call", toolCallId: "t2", title: "Run tests", status: "in_progress" });
    const events = [{ type: "user-message", text: "Go on." } as ConversationEvent, ...secretSplitAroundAStep.slice(0, 3).map(({ event }) => event), stillRunning];
    events.forEach((event) => store.appendEvent(conversation.id, event));
    roomsOn(store).convertShare(SHARE, { profileIds: [], models: {}, permissions: "ask-everything", roles: {} }, shareBecomingRoom(SHARE, conversation, store.listEvents(conversation.id), [], "replies", scrubbing(), false));
    const frozen = startedFromPart(store, scrubbing, "reader", { owners: [], readers: "" }, { type: "room.started-from.load", requestId: "r1", roomId: SHARE });
    expect(textsIn([frozen])).not.toContain(SECRET.slice(10));
    expect(textsOfEvents(eventsIn([frozen])).map(([, text]) => text)).toEqual(["user-message", "The key is ••• now.\n"]);
  });

  test("lets the people who read it when it became a room read it from there as they did, frozen then, and nobody who joins later", () => {
    const { store, view, reader, stranger, room } = aShare();
    const assets = { owners: ["http://127.0.0.1:4601"], readers: "http://127.0.0.1:5201" };
    const page: CanvasItem = {
      id: "page-1",
      conversationId: conversation.id,
      kind: "show",
      title: `Plan for ${WORKSPACE}`,
      status: "shown",
      createdAt: 1,
      html: `<p>${SECRET}</p><script src="http://127.0.0.1:4601/d3.min.js"></script>`,
    };
    [{ type: "user-message", text: `Fix ${WORKSPACE}/app.ts` } as ConversationEvent, acp({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: `Done, the key was ${SECRET}.\n` } }), { type: "turn-end", stopReason: "end_turn" } as ConversationEvent].forEach(
      (event) => store.appendEvent(conversation.id, event),
    );
    const startedFrom = shareBecomingRoom(SHARE, conversation, store.listEvents(conversation.id), [page], "steps", scrubbing(), false);
    roomsOn(store).convertShare(SHARE, { profileIds: [], models: {}, permissions: "ask-everything", roles: {} }, startedFrom);
    store.appendEvent(conversation.id, { type: "user-message", text: "After the room." } as ConversationEvent);
    store.insertPerson({ id: "later", name: "Lou", color: null });
    store.setRoomPersonRole(SHARE, "later", "member");
    const later = socketData("page", { deviceId: "d3", personId: "later", isOwner: false });

    const roomFor = (socket: typeof reader) => view({ type: "room.upserted", room: store.findRoom(SHARE)! }, socket).find((message) => message.type === "room.upserted");
    expect(roomFor(reader)).toMatchObject({ room: { startedFrom: { title: "Fix app.ts" } } });
    expect(roomFor(later)).not.toHaveProperty("room.startedFrom");
    expect(view({ type: "room.upserted", room }, stranger)).toEqual([]);

    const answer = startedFromPart(store, scrubbing, "reader", assets, { type: "room.started-from.load", requestId: "r1", roomId: SHARE });
    expect(answer).toMatchObject({ type: "room.started-from", requestId: "r1", roomId: SHARE, conversation: { id: STAND_IN, roomId: SHARE, workspaceId: "", title: "Fix app.ts", status: "idle", activity: null } });
    if (answer.type !== "room.started-from") throw new Error("no answer");
    expect(answer.events.map(({ event }) => event.type)).toEqual(["user-message", "acp", "turn-end"]);
    expect(answer.canvas).toEqual([
      { id: "page-1", conversationId: STAND_IN, kind: "show", title: "Plan for .", status: "shown", createdAt: 1, html: '<p>•••</p><script src="http://127.0.0.1:5201/d3.min.js"></script>' },
    ]);
    expect(view(answer, reader)).toEqual([answer]);
    ['"c1"', WORKSPACE, SECRET, "After the room.", "http://127.0.0.1:4601"].forEach((left) => expect(textsIn([answer])).not.toContain(left));
    expect(refusal(() => startedFromPart(store, scrubbing, "later", assets, { type: "room.started-from.load", requestId: "r2", roomId: SHARE }))).toBe("only-the-owner");
  });

  test("shown in the room, lets the owner and everyone in the room read the conversation it began as, people who join later too, frozen as its readers read it, and nobody outside it", () => {
    const { store, view, reader, stranger } = aShare();
    [{ type: "user-message", text: `Fix ${WORKSPACE}/app.ts` } as ConversationEvent, reply(2, `Done, the key was ${SECRET}.\n`).event, { type: "turn-end", stopReason: "end_turn" } as ConversationEvent].forEach((event) =>
      store.appendEvent(conversation.id, event),
    );
    roomsOn(store).convertShare(SHARE, { profileIds: [], models: {}, permissions: "ask-everything", roles: {} }, shareBecomingRoom(SHARE, conversation, store.listEvents(conversation.id), [], "steps", scrubbing(), true));
    store.appendEvent(conversation.id, { type: "user-message", text: "After the room." } as ConversationEvent);
    store.insertPerson({ id: "later", name: "Lou", color: null });
    store.setRoomPersonRole(SHARE, "later", "guest");
    const later = socketData("page", { deviceId: "d3", personId: "later", isOwner: false });

    const roomFor = (socket: typeof reader) => view({ type: "room.upserted", room: store.findRoom(SHARE)! }, socket).find((message) => message.type === "room.upserted");
    [reader, later].forEach((socket) => expect(roomFor(socket)).toMatchObject({ room: { startedFrom: { title: "Fix app.ts", inRoom: true } } }));
    expect(store.findRoom(SHARE)).toMatchObject({ startedFrom: { title: "Fix app.ts", inRoom: true } });
    expect(view({ type: "room.upserted", room: store.findRoom(SHARE)! }, stranger)).toEqual([]);

    const asked = (personId: string) => startedFromPart(store, scrubbing, personId, { owners: [], readers: "" }, { type: "room.started-from.load", requestId: "r1", roomId: SHARE });
    [store.ownerId(), "reader", "later"].forEach((personId) => {
      const answer = asked(personId);
      expect(answer).toMatchObject({ type: "room.started-from", conversation: { id: STAND_IN, title: "Fix app.ts" } });
      expect(textsIn([answer])).toContain("Done, the key was •••.");
      ['"c1"', WORKSPACE, SECRET, "After the room."].forEach((left) => expect(textsIn([answer])).not.toContain(left));
    });
    expect(refusal(() => asked("stranger"))).toBe("only-the-owner");
  });

  test("not shown in the room, offers the conversation it began as only to those who read the share, not to the owner's room", () => {
    const { store, view, reader } = aShare();
    roomsOn(store).convertShare(SHARE, { profileIds: [], models: {}, permissions: "ask-everything", roles: {} }, shareBecomingRoom(SHARE, conversation, [], [], "steps", scrubbing(), false));
    store.insertPerson({ id: "later", name: "Lou", color: null });
    store.setRoomPersonRole(SHARE, "later", "member");
    const later = socketData("page", { deviceId: "d3", personId: "later", isOwner: false });
    const roomFor = (socket: typeof reader) => view({ type: "room.upserted", room: store.findRoom(SHARE)! }, socket).find((message) => message.type === "room.upserted");
    expect(roomFor(reader)).toMatchObject({ room: { startedFrom: { title: "Fix app.ts", inRoom: false } } });
    expect(roomFor(later)).not.toHaveProperty("room.startedFrom");
    expect(store.findRoom(SHARE)).not.toHaveProperty("startedFrom");
    expect(store.startedFromReadBy(SHARE, store.ownerId())).toBeNull();
  });

  test("shown in the room, is gone from the owner's room too once the owner deleted the conversation", () => {
    const { store, view, reader } = aShare();
    roomsOn(store).convertShare(SHARE, { profileIds: [], models: {}, permissions: "ask-everything", roles: {} }, shareBecomingRoom(SHARE, conversation, [], [], "steps", scrubbing(), true));
    store.deleteConversation(conversation.id);
    expect(store.findRoom(SHARE)).not.toHaveProperty("startedFrom");
    expect(view({ type: "room.upserted", room: store.findRoom(SHARE)! }, reader).find((message) => message.type === "room.upserted")).not.toHaveProperty("room.startedFrom");
  });

  test("keeps no title for the conversation a room began as when, scrubbed, it says nothing, as one that was only the owner's folder or a secret", () => {
    const titled = (title: string) => shareBecomingRoom(SHARE, { ...conversation, title }, [], [], "steps", scrubbing(), false).title;
    expect(titled(WORKSPACE)).toBe("");
    expect(titled(`${WORKSPACE}/`)).toBe("");
    expect(titled(` ${SECRET} `)).toBe("");
    expect(titled(`Fix ${WORKSPACE}/app.ts`)).toBe("Fix app.ts");
  });

  test("pages back through the conversation a room began as no further on than where the room began, and leaves out a message being written then", () => {
    const { store } = aShare();
    [{ type: "user-message", text: "First." } as ConversationEvent, { type: "turn-end", stopReason: "end_turn" } as ConversationEvent, { type: "user-message", text: "Second." } as ConversationEvent].forEach((event) =>
      store.appendEvent(conversation.id, event),
    );
    store.appendEvent(conversation.id, acp({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Half a" } }));
    roomsOn(store).convertShare(SHARE, { profileIds: [], models: {}, permissions: "ask-everything", roles: {} }, shareBecomingRoom(SHARE, conversation, store.listEvents(conversation.id), [], "steps", scrubbing(), false));
    store.appendEvent(conversation.id, acp({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: " secret written later.\n" } }));
    store.appendEvent(conversation.id, { type: "user-message", text: "After the room." } as ConversationEvent);
    const asked = (beforeSeq?: number) =>
      startedFromPart(store, scrubbing, "reader", { owners: [], readers: "" }, { type: "room.started-from.load", requestId: "r1", roomId: SHARE, ...(beforeSeq !== undefined && { beforeSeq }) });
    const textsOf = (answer: ServerMessage) => ("events" in answer ? answer.events : []).map(({ event }) => (event.type === "user-message" ? event.text : event.type === "acp" ? JSON.stringify(event.update) : event.type));
    expect(textsOf(asked())).toEqual(["First.", "turn-end", "Second."]);
    expect(asked(3)).toMatchObject({ type: "room.started-from.earlier", beforeSeq: 3, hasEarlier: false });
    expect(textsOf(asked(3))).toEqual(["First.", "turn-end"]);
    expect(textsOf(asked(1_000)).join(" ")).not.toContain("After the room.");
    expect(textsOf(asked(1_000)).join(" ")).not.toContain("written later");
    expect(textsOf(asked(1_000)).join(" ")).not.toContain("Half a");
  });

  test("keeps the conversation a room began as frozen for a reader who reads it live again in a new share", () => {
    const { store, view, reader } = aShare();
    store.appendEvent(conversation.id, { type: "user-message", text: "Before the room." } as ConversationEvent);
    roomsOn(store).convertShare(SHARE, { profileIds: [], models: {}, permissions: "ask-everything", roles: {} }, shareBecomingRoom(SHARE, conversation, store.listEvents(conversation.id), [], "steps", scrubbing(), false));
    const after = store.appendEvent(conversation.id, { type: "user-message", text: "After the room." } as ConversationEvent);
    const again = roomsOn(store).share(conversation.id, "Fix app.ts", { visibility: "steps", expiresAt: null });
    store.setRoomPersonRole(again.id, "reader", "guest");
    view({ type: "room.upserted", room: store.findRoom(again.id)! }, reader);
    expect(view(history(store.listEvents(conversation.id)), reader)).toMatchObject([{ type: "conversation.history", conversationId: sharedConversationStandIn(again.id), events: [{}, { seq: after.seq }] }]);
    const frozen = startedFromPart(store, scrubbing, "reader", { owners: [], readers: "" }, { type: "room.started-from.load", requestId: "r1", roomId: SHARE });
    expect(frozen).toMatchObject({ conversation: { id: STAND_IN } });
    expect(textsIn([frozen])).toContain("Before the room.");
    expect(textsIn([frozen])).not.toContain("After the room.");
  });

  test("no longer offers the conversation a room began as once the owner deleted it, and says it is gone", () => {
    const { store, view, reader } = aShare();
    roomsOn(store).convertShare(SHARE, { profileIds: [], models: {}, permissions: "ask-everything", roles: {} }, shareBecomingRoom(SHARE, conversation, [], [], "steps", scrubbing(), false));
    expect(store.roomsStartedFrom(conversation.id)).toEqual([SHARE]);
    store.deleteConversation(conversation.id);
    expect(view({ type: "room.upserted", room: store.findRoom(SHARE)! }, reader).find((message) => message.type === "room.upserted")).not.toHaveProperty("room.startedFrom");
    expect(refusal(() => startedFromPart(store, scrubbing, "reader", { owners: [], readers: "" }, { type: "room.started-from.load", requestId: "r1", roomId: SHARE }))).toBe("conversation-gone");
  });

  test("is refused for a conversation that works for a room", () => {
    const { store } = aShare();
    store.insertConversation({ ...conversation, id: "c3", roomId: SHARE });
    const refused = (() => {
      try {
        roomsOn(store).share("c3", "Theirs", { visibility: "steps", expiresAt: null });
        return null;
      } catch (error) {
        return error instanceof HostProblemError ? error.problem.code : "unreadable";
      }
    })();
    expect(refused).toBe("room-conversation-not-shared");
  });

  test("keeps the workspace removable, and lists the share as run out once its time passed", () => {
    const { store } = aShare({ expiresAt: 10 });
    expect(() => roomsOn(store).assertNoneWorkIn("w1")).not.toThrow();
    expect(store.sharesExpiredBy(9)).toEqual([]);
    expect(store.sharesExpiredBy(10)).toEqual([SHARE]);
  });
});

describe("the readers of a shared canvas page", () => {
  const OWNERS_CANVAS = "http://127.0.0.1:4601";
  const READERS_CANVAS = "https://site.example/canvas-assets";
  const OWNERS_PROMPT = "owners-own-prompt-words";
  const OWNERS_REPLY = "owners-own-reply-words";
  const OTHER_PAGE = "another-page-never-shared";
  const sharedPage: ShowItem = {
    id: "page-shared",
    conversationId: conversation.id,
    kind: "show",
    title: `Chart of ${WORKSPACE}`,
    status: "shown",
    createdAt: 1,
    html: `<script src="${OWNERS_CANVAS}/d3.min.js"></script><p>Sales, key ${SECRET}</p>`,
  };
  const otherPage: ShowItem = { ...sharedPage, id: "page-other", title: OTHER_PAGE, html: `<p>${OTHER_PAGE}</p>` };
  const question: AskItem = { id: "ask-1", conversationId: conversation.id, kind: "ask", title: "Which?", status: "waiting", createdAt: 1, questions: [] } as unknown as AskItem;
  const sessions = {} as RoomSessions;
  const notifications = { notify: () => {}, roomTaskHeld: () => {} };
  const roomsOn = (store: Store) => new RoomService(store, new Hub(), sessions, notifications, mkdtempSync(join(tmpdir(), "page-share-")));

  function aPageShare({ expiresAt = null }: { expiresAt?: number | null } = {}) {
    const store = new Store(":memory:");
    store.insertWorkspace({ id: "w1", name: "project", path: WORKSPACE, defaultLaunch: { harness: "claude", profileId: null }, createdAt: 1 });
    store.insertPerson({ id: "reader", name: "Rita", color: null });
    store.insertPerson({ id: "stranger", name: "Sam", color: null });
    store.insertConversation(conversation);
    [sharedPage, otherPage, question].forEach((item) => store.saveCanvasItem(item));
    const shared = roomsOn(store).sharePage(sharedPage.id, "Chart", expiresAt);
    store.setRoomPersonRole(shared.id, "reader", "guest");
    const view = personView(store, undefined, undefined, undefined, scrubbing, [OWNERS_CANVAS]);
    const reader = socketData("page", { deviceId: "d1", personId: "reader", isOwner: false }, READERS_CANVAS);
    const stranger = socketData("page", { deviceId: "d2", personId: "stranger", isOwner: false }, READERS_CANVAS);
    const asked = (personId: string) => sharedPagePart(store, scrubbing, personId, { owners: [OWNERS_CANVAS], readers: READERS_CANVAS }, { type: "room.shared-page.load", requestId: "r1", roomId: shared.id });
    return { store, view, reader, stranger, room: store.findRoom(shared.id)!, asked };
  }

  /** Everything the host tells the owner's pages about the conversation, as it goes on. */
  const everythingAbout = (room: Room): ServerMessage[] => [
    { type: "room.upserted", room },
    { type: "conversation.upserted", conversation },
    history([stored(1, { type: "user-message", text: OWNERS_PROMPT } as ConversationEvent), reply(2, `${OWNERS_REPLY}\n`), step(3)], [sharedPage, otherPage, question]),
    live(reply(4, `${OWNERS_REPLY} again.\n`)),
    live(stored(5, { type: "user-message", text: OWNERS_PROMPT } as ConversationEvent)),
    { type: "conversation.earlier", requestId: "r1", conversationId: conversation.id, beforeSeq: 4, events: [reply(2, `${OWNERS_REPLY}\n`)], hasEarlier: false },
    { type: "canvas.upserted", item: sharedPage },
    { type: "canvas.upserted", item: otherPage },
    { type: "canvas.upserted", item: question },
    { type: "conversation.deleted", conversationId: conversation.id },
  ];
  const NEVER_SEEN = ['"c1"', WORKSPACE, SECRET, OWNERS_PROMPT, OWNERS_REPLY, OTHER_PAGE, "app.ts", OWNERS_CANVAS];

  test("hear nothing of its conversation: not its title, its messages, its steps or its other pages, by any message the host sends about it", () => {
    const { view, reader, room } = aPageShare();
    const seen = everythingAbout(room).flatMap((message) => view(message, reader));
    NEVER_SEEN.forEach((left) => expect(textsIn(seen)).not.toContain(left));
    expect(seen.filter(({ type }) => type !== "room.upserted")).toEqual([]);
  });

  test("hear of the room by the page's name, with a stand-in that names nothing in place of its conversation", () => {
    const { view, reader, room } = aPageShare();
    const [news] = view({ type: "room.upserted", room }, reader);
    expect(news).toMatchObject({ type: "room.upserted", room: { name: "Chart", agents: [], sharesPage: { conversationId: sharedConversationStandIn(room.id), itemId: sharedPage.id, expiresAt: null } } });
    expect(news).not.toHaveProperty("room.shares");
  });

  test("get the page alone when they ask, scrubbed, loading its libraries where their own page does", () => {
    const { asked, room } = aPageShare();
    const answer = asked("reader");
    expect(answer).toEqual({
      type: "room.shared-page",
      requestId: "r1",
      roomId: room.id,
      item: { id: sharedPage.id, conversationId: sharedConversationStandIn(room.id), kind: "show", title: "Chart of .", status: "shown", createdAt: 1, html: `<script src="${READERS_CANVAS}/d3.min.js"></script><p>Sales, key •••</p>` },
    });
    NEVER_SEEN.forEach((left) => expect(textsIn([answer])).not.toContain(left));
  });

  test("are the only ones who get it, and get none once it ran out", () => {
    expect(refusal(() => aPageShare().asked("stranger"))).toBe("only-the-owner");
    expect(aPageShare({ expiresAt: Date.now() - 1 }).asked("reader")).toMatchObject({ type: "room.shared-page", item: null });
    const { view, stranger, room } = aPageShare();
    expect(everythingAbout(room).flatMap((message) => view(message, stranger))).toEqual([]);
  });

  test("can't follow, page back through or ask a tool's output of the conversation by the room's stand-in, nor write in the room", () => {
    const { store, room } = aPageShare();
    const standIn = sharedConversationStandIn(room.id);
    const reader = personIn(store, "reader");
    expect(conversationBehindStandIn(store, "reader", standIn)).toBeNull();
    expect(admittedFromPerson({ type: "conversation.subscribe", conversationId: standIn }, reader)).toBeNull();
    const refused = [
      { type: "conversation.load-earlier", requestId: "r1", conversationId: standIn, beforeSeq: 4 },
      { type: "tool-raw-output.get", requestId: "r1", conversationId: standIn, toolCallId: "t1" },
      { type: "room.write", roomId: room.id, text: "hi", tags: [], threadId: null },
      { type: "canvas.item-action", requestId: "r1", itemId: sharedPage.id, action: {} },
    ];
    expect(refused.map((sent) => refusal(() => admittedFromPerson(sent, reader)))).toEqual(refused.map(() => "only-the-owner"));
    expect(admittedFromPerson({ type: "room.shared-page.load", requestId: "r1", roomId: room.id, itemId: otherPage.id }, reader)).toEqual({ type: "room.shared-page.load", requestId: "r1", roomId: room.id });
  });

  test("lose the page with the room once the owner stops sharing it", () => {
    const { store, view, reader, room, asked } = aPageShare();
    store.deleteRoom(room.id);
    expect(view({ type: "room.deleted", roomId: room.id }, reader)).toEqual([]);
    expect(refusal(() => asked("reader"))).toBe("only-the-owner");
  });
});

describe("sharing a canvas page", () => {
  const sessions = {} as RoomSessions;
  const notifications = { notify: () => {}, roomTaskHeld: () => {} };
  const roomsOn = (store: Store) => new RoomService(store, new Hub(), sessions, notifications, mkdtempSync(join(tmpdir(), "page-share-")));
  const page: ShowItem = { id: "page-1", conversationId: conversation.id, kind: "show", title: "Chart", status: "shown", createdAt: 1, html: "<p>Chart</p>" };

  function anOwner() {
    const store = new Store(":memory:");
    store.insertWorkspace({ id: "w1", name: "project", path: WORKSPACE, defaultLaunch: { harness: "claude", profileId: null }, createdAt: 1 });
    store.insertConversation(conversation);
    store.saveCanvasItem(page);
    return store;
  }
  const refusedSharing = (store: Store, itemId: string) => refusal(() => roomsOn(store).sharePage(itemId, "Theirs", null));

  test("makes a room with no agents that shares the page alone, never the conversation, and sharing it again changes until when", () => {
    const store = anOwner();
    const rooms = roomsOn(store);
    const room = rooms.sharePage(page.id, " Chart ", 5);
    expect(room).toMatchObject({ name: "Chart", agents: [], membersBringAgents: false, sharesPage: { conversationId: conversation.id, itemId: page.id, expiresAt: 5 } });
    expect(room).not.toHaveProperty("shares");
    expect(rooms.sharePage(page.id, "Chart", null)).toMatchObject({ id: room.id, sharesPage: { expiresAt: null } });
    expect(store.shareOf(conversation.id)).toBeUndefined();
    expect(store.pageShareOf(page.id)?.id).toBe(room.id);
    expect(store.sharesOf(conversation.id).map(({ id }) => id)).toEqual([room.id]);
  });

  test("stands beside a share of its conversation, each its own room", () => {
    const store = anOwner();
    const pageShare = roomsOn(store).sharePage(page.id, "Chart", null);
    const conversationShare = roomsOn(store).share(conversation.id, "Fix app.ts", { visibility: "steps", expiresAt: null });
    expect(store.shareOf(conversation.id)?.id).toBe(conversationShare.id);
    expect(store.pageShareOf(page.id)?.id).toBe(pageShare.id);
    expect(new Set(store.sharesOf(conversation.id).map(({ id }) => id))).toEqual(new Set([pageShare.id, conversationShare.id]));
  });

  test("is refused for a question, a page of a conversation that works for a room, and a page that is gone", () => {
    const store = anOwner();
    store.saveCanvasItem({ id: "ask-1", conversationId: conversation.id, kind: "ask", title: "Which?", status: "waiting", createdAt: 1, questions: [] } as unknown as AskItem);
    store.insertConversation({ ...conversation, id: "c3", roomId: "some-room" });
    store.saveCanvasItem({ ...page, id: "page-of-room", conversationId: "c3" });
    expect(refusedSharing(store, "ask-1")).toBe("canvas-page-not-shareable");
    expect(refusedSharing(store, "page-of-room")).toBe("room-conversation-not-shared");
    expect(refusedSharing(store, "no-such-page")).toBe("conversation-gone");
  });

  test("never becomes a room its people work in, keeps the workspace removable, and runs out as conversation shares do", () => {
    const store = anOwner();
    const room = roomsOn(store).sharePage(page.id, "Chart", 10);
    expect(refusal(() => roomsOn(store).convertShare(room.id, { profileIds: [], models: {}, permissions: "ask-everything", roles: {} }, { conversationId: conversation.id, visibility: "steps", throughSeq: 0, text: "", title: "", pages: [], inRoom: false }))).toBe("room-not-a-share");
    expect(() => roomsOn(store).assertNoneWorkIn("w1")).not.toThrow();
    expect(store.sharesExpiredBy(9)).toEqual([]);
    expect(store.sharesExpiredBy(10)).toEqual([room.id]);
  });

  test("rewrites the owner's canvas library origin to the reader's on room canvas pages too (live, timeline and watched history)", () => {
    const store = new Store(":memory:");
    const OWNERS_CANVAS = "http://127.0.0.1:4601";
    const READERS_CANVAS = "http://127.0.0.1:5201";
    store.insertWorkspace({ id: "w1", name: "project", path: WORKSPACE, defaultLaunch: { harness: "claude", profileId: null }, createdAt: 1 });
    store.insertPerson({ id: "member", name: "Mia", color: null });
    store.insertConversation({ ...conversation, id: "room-conv", roomId: "r1", profileId: "p1" });
    store.insertRoom({
      id: "r1",
      name: "Garden",
      workspaceId: "w1",
      agents: [{ profileId: "p1", conversationId: "room-conv", answering: null, ...PROFILES_MODEL, variables: {}, wholeHostEnvironment: false }],
      permissions: "ask-everything",
      people: [{ personId: "member", role: "collaborator" }],
      peoplesTasksWait: true,
      claudeSetup: ALL_OF_CLAUDE_SETUP,
      agentsReadGuests: true,
      membersBringAgents: false,
      broughtAgentsFollowPermissions: false,
      sandbox: NO_SANDBOX,
      plugins: [],
      createdAt: 1,
    });
    const view = personView(store, undefined, undefined, undefined, scrubbing, [OWNERS_CANVAS]);
    const member = socketData("page", { deviceId: "d1", personId: "member", isOwner: false }, READERS_CANVAS);
    const show: ShowItem = { id: "s1", conversationId: "room-conv", kind: "show", title: "Chart", status: "shown", createdAt: 1, html: `<script src="${OWNERS_CANVAS}/d3.min.js"></script>` };

    const upserted = view({ type: "canvas.upserted", item: show }, member);
    expect(upserted).toMatchObject([{ type: "canvas.upserted", item: { html: `<script src="${READERS_CANVAS}/d3.min.js"></script>` } }]);

    const timeline = view({ type: "room.timeline", roomId: "r1", messages: [], threads: [], votes: [], canvas: [show], workspaceCalls: [], broughtSteps: [] }, member);
    expect(timeline).toMatchObject([{ type: "room.timeline", canvas: [{ html: `<script src="${READERS_CANVAS}/d3.min.js"></script>` }] }]);

    const watched = view({ type: "conversation.history", conversationId: "room-conv", events: [], canvas: [show], hasEarlier: false }, member);
    expect(watched).toMatchObject([{ type: "conversation.history", canvas: [{ html: `<script src="${READERS_CANVAS}/d3.min.js"></script>` }] }]);
  });

  test("an anonymous secret-link reader reads only its share while open-link is enabled, sees no other readers' names, and loses access when disabled", () => {
    const { store, view } = aShare();
    store.setShareKey(SHARE, { publicKey: "A".repeat(42) + "Q", privateKey: "priv" });
    store.setShareLinkSecret(SHARE, "S".repeat(42) + "Q");
    const linkSocket = socketData("page", { deviceId: null, personId: linkReaderPersonId(SHARE), isOwner: false });

    const seen = view(
      {
        type: "snapshot",
        workspaces: [],
        workspaceGroups: [],
        conversations: [conversation],
        rooms: [store.findRoom(SHARE)!],
        roomApprovals: [],
        roomTasksWaiting: [],
        roomWorkspaceWaiting: [],
        sandboxSetups: [],
        heldChanges: [],
        networkQuestions: [],
        sandboxesHoldingTooMany: [],
        sandboxFolders: [],
        sandboxImageFiles: [],
        roomInvites: [],
        roomJoiners: [],
        broughtAgents: [],
        broughtTasks: [],
        profiles: [],
        promptTemplates: [],
        canvasUse: "as-needed",
        claudeProgram: { configured: "", found: null, version: null, installFolders: "", installCommand: "" },
        scriptProgram: "",
        sandboxEngines: NO_SANDBOX_ENGINES,
        sandboxBaseImage: null,
        editor: { setting: { editor: "first-found" }, found: [], opensIn: null },
        pushRelay: { address: null, tokenSet: false, grantRelay: null, miradorRelay: null },
        gifSearch: DEFAULT_GIF_SEARCH_SETTING,
        avatar: null,
        people: store.listPeople(),
        ownerId: store.ownerId(),
        you: "",
        installedAgents: [],
        canvasAssetsOrigin: "",
        agentsCanvasAssetsOrigin: "",
        machines: [],
        machineStatuses: [],
        hiddenMachines: [],
        hostId: "",
        homeDir: "",
        hostRunId: "run",
        hostCodeChanged: false,
        revokedPlugins: [],
        desktopAppOutdated: false,
        version: "",
        answersPings: true,
        newerVersion: null,
        installedApps: [],
        openApps: [],
        canvasViews: {},
        roomTabs: {},
        conversationPlugins: [],
        pluginLooks: {},
        olderAfter: "off",
        shareLasting: "30-days",
        conversationsShown: "all",
        sideChatAccess: "read-only",
      },
      linkSocket,
    );
    expect(seen).toHaveLength(1);
    const snap = seen[0]!;
    if (snap.type !== "snapshot") throw new Error("expected snapshot");
    expect(snap.rooms.map(({ id }) => id)).toEqual([SHARE]);
    expect(snap.rooms[0]!.people).toEqual([{ personId: linkReaderPersonId(SHARE), role: "guest" }]);
    expect(snap.people.map(({ id }) => id)).toEqual([store.ownerId()]);
    expect(conversationBehindStandIn(store, linkReaderPersonId(SHARE), STAND_IN)).toBe(conversation.id);

    store.setShareLinkSecret(SHARE, null);
    expect(conversationBehindStandIn(store, linkReaderPersonId(SHARE), STAND_IN)).toBeNull();
  });
});
