import { describe, expect, test } from "bun:test";
import { admittedFromPerson, type PersonInRooms } from "../host/person-admission.ts";
import { HostProblemError } from "../shared/host-problems.ts";
import { PERSON_MESSAGE_TYPES } from "../shared/person-messages.ts";
import { sharedConversationStandIn } from "../shared/shares.ts";

const SHARE = "share-room";
const ROOM = "team-room";
const SHARED = sharedConversationStandIn(SHARE);
const ITEM_IN_SHARE = "item-in-share";

/** A person who reads a shared conversation, and is a member of an ordinary room of the same owner too. */
const reader: PersonInRooms = {
  roleIn: (roomId) => ({ [SHARE]: "guest" as const, [ROOM]: "member" as const })[roomId] ?? null,
  conversationBehind: (standIn) => (standIn === SHARED ? "owners-conversation" : null),
  roomOfCanvasItem: (itemId) => (itemId === ITEM_IN_SHARE ? SHARE : null),
  readsOnlyIn: (roomId) => roomId === SHARE,
};

function refusal(send: () => unknown) {
  try {
    send();
    return "admitted";
  } catch (error) {
    return error instanceof HostProblemError ? error.problem.code : "unreadable";
  }
}

const FOLLOWING_AND_LEAVING = ["room.subscribe", "room.unsubscribe", "room.mute", "room.leave", "presence", "conversation.subscribe", "conversation.unsubscribe", "conversation.load-earlier", "room.started-from.load", "room.shared-page.load"];

describe("a person who reads a shared conversation", () => {
  test.each(PERSON_MESSAGE_TYPES.filter((type) => !FOLLOWING_AND_LEAVING.includes(type)))("is refused %s about the share, whatever names it", (type) => {
    const aimedAtTheShare = { type, requestId: "r1", roomId: SHARE, workspaceId: SHARE, itemId: ITEM_IN_SHARE, conversationId: SHARED, toolCallId: "t1", text: "hi", tags: [], threadId: null };
    expect(refusal(() => admittedFromPerson(aimedAtTheShare, reader))).toBe("only-the-owner");
  });

  test("is refused a tool's raw output, which a person reading a room agent's work may ask for", () => {
    expect(refusal(() => admittedFromPerson({ type: "tool-raw-output.get", requestId: "r1", conversationId: SHARED, toolCallId: "t1" }, reader))).toBe("only-the-owner");
  });

  test("is refused a tool's raw output from the share, and its pages, when the message names another room too", () => {
    const naming = (roomId: string) => [
      { type: "tool-raw-output.get", requestId: "r1", roomId, conversationId: SHARED, toolCallId: "t1" },
      { type: "canvas.item-action", requestId: "r1", roomId, itemId: ITEM_IN_SHARE, action: {} },
    ];
    const sent = [...naming(ROOM), ...naming("")];
    expect(sent.map((message) => refusal(() => admittedFromPerson(message, reader)))).toEqual(sent.map(() => "only-the-owner"));
  });

  test("is refused writing, voting, acting on a page and using an app there, by the field each names the share with", () => {
    const aimed = [
      { type: "room.write", roomId: SHARE, text: "hi", tags: [], threadId: null },
      { type: "app.apply", workspaceId: SHARE, app: "notes", documentId: "d1", op: {} },
      { type: "canvas.item-action", requestId: "r1", itemId: ITEM_IN_SHARE, action: {} },
      { type: "room.vote", roomId: SHARE, itemId: "i1", question: 0, option: 0 },
    ];
    expect(aimed.map((sent) => refusal(() => admittedFromPerson(sent, reader)))).toEqual(aimed.map(() => "only-the-owner"));
  });

  test("is refused acting on, dismissing or answering a page of the share even where its room is not known", () => {
    const pagesOfNoRoom: PersonInRooms = { ...reader, roomOfCanvasItem: () => null };
    const sent = [
      { type: "canvas.item-action", requestId: "r1", itemId: "page-1", action: {} },
      { type: "canvas.dismiss", itemId: "page-1" },
      { type: "ask.answer", itemId: "page-1", answers: [] },
    ];
    expect(sent.map((message) => refusal(() => admittedFromPerson(message, pagesOfNoRoom)))).toEqual(sent.map(() => "only-the-owner"));
  });

  test("follows the shared conversation by its stand-in, and pages back through it", () => {
    expect(admittedFromPerson({ type: "conversation.subscribe", conversationId: SHARED }, reader)).toEqual({ type: "conversation.subscribe", conversationId: "owners-conversation" });
    expect(admittedFromPerson({ type: "conversation.load-earlier", requestId: "r1", conversationId: SHARED, beforeSeq: 40 }, reader)).toEqual({
      type: "conversation.load-earlier",
      requestId: "r1",
      conversationId: "owners-conversation",
      beforeSeq: 40,
    });
    expect(admittedFromPerson({ type: "conversation.unsubscribe", conversationId: SHARED }, reader)).toEqual({ type: "conversation.unsubscribe", conversationId: "owners-conversation" });
  });

  test("pages back no further than a page's part at a time, however far back they ask to reach", () => {
    expect(admittedFromPerson({ type: "conversation.load-earlier", requestId: "r1", conversationId: SHARED, beforeSeq: Number.MAX_SAFE_INTEGER, reaching: 0 }, reader)).toEqual({
      type: "conversation.load-earlier",
      requestId: "r1",
      conversationId: "owners-conversation",
      beforeSeq: Number.MAX_SAFE_INTEGER,
    });
    expect(refusal(() => admittedFromPerson({ type: "conversation.load-earlier", requestId: "r1", conversationId: SHARED, beforeSeq: 40, reaching: -1 }, reader))).toBe("unreadable");
  });

  test("comes to the share, says they are looking, mutes it and leaves it", () => {
    const sent = [
      { type: "room.subscribe", roomId: SHARE },
      { type: "room.unsubscribe", roomId: SHARE },
      { type: "presence", conversationId: null, roomId: SHARE, attentive: true, visible: true },
      { type: "room.mute", roomId: SHARE, muted: true },
      { type: "room.leave", roomId: SHARE },
    ];
    expect(sent.map((message) => refusal(() => admittedFromPerson(message, reader)))).toEqual(sent.map(() => "admitted"));
  });

  test("asks for the conversation a room began as only in a room they are in, by the room and how far back alone", () => {
    const asked = { type: "room.started-from.load", requestId: "r1", roomId: ROOM, beforeSeq: 4, conversationId: "owners-conversation" };
    expect(admittedFromPerson(asked, reader)).toEqual({ type: "room.started-from.load", requestId: "r1", roomId: ROOM, beforeSeq: 4 });
    expect(refusal(() => admittedFromPerson({ ...asked, roomId: "elsewhere" }, reader))).toBe("room-gone");
    expect(refusal(() => admittedFromPerson({ ...asked, beforeSeq: -1 }, reader))).toBe("unreadable");
  });

  test("still writes in an ordinary room they are a member of", () => {
    expect(refusal(() => admittedFromPerson({ type: "room.write", roomId: ROOM, text: "hi", tags: [], threadId: null }, reader))).toBe("admitted");
  });
});
