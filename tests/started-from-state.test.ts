import { expect, test } from "bun:test";
import type { Conversation, StoredEvent } from "../shared/model.ts";
import type { ServerMessage } from "../shared/protocol.ts";
import { initialState, reducer, type AppState } from "../web/state.ts";
import { snapshotMessage } from "./snapshot-message.ts";

const ROOM = "room-1";
const STAND_IN = `${ROOM}/shared`;
const said = (seq: number, text: string): StoredEvent => ({ seq, at: seq, event: { type: "user-message", text } });
const frozen = { id: STAND_IN, title: "Fix app.ts" } as Conversation;

const received = (state: AppState, message: ServerMessage) => reducer(state, { type: "server", message });
const inRoom = (roomId: string) => reducer(reducer(initialState, { type: "server", message: snapshotMessage() }), { type: "select-room", roomId });
const newest = (roomId = ROOM): ServerMessage => ({ type: "room.started-from", requestId: "r1", roomId, conversation: { ...frozen, id: `${roomId}/shared` }, events: [said(5, "Later."), said(6, "Last.")], canvas: [], hasEarlier: true });
const textsOf = (state: AppState) => state.startedFrom?.opened.events.map(({ event }) => (event.type === "user-message" ? event.text : event.type));

test("the conversation a room began as opens from the room shown, and pages back from where it starts", () => {
  let state = received(inRoom(ROOM), newest());
  expect(state.startedFrom).toMatchObject({ roomId: ROOM, conversation: { id: STAND_IN }, opened: { conversationId: STAND_IN, loaded: true, hasEarlier: true } });
  state = received(state, { type: "room.started-from.earlier", requestId: "r2", roomId: ROOM, beforeSeq: 4, events: [said(1, "Lost.")], hasEarlier: false });
  expect(textsOf(state)).toEqual(["Later.", "Last."]);
  state = received(state, { type: "room.started-from.earlier", requestId: "r3", roomId: ROOM, beforeSeq: 5, events: [said(2, "First.")], hasEarlier: false });
  expect(textsOf(state)).toEqual(["First.", "Later.", "Last."]);
  expect(state.startedFrom?.opened.hasEarlier).toBe(false);
});

test("the conversation another room began as does not open in the room shown, and leaving the room lets it go", () => {
  expect(received(inRoom(ROOM), newest("room-2")).startedFrom).toBeNull();
  const opened = received(inRoom(ROOM), newest());
  expect(reducer(opened, { type: "select-room", roomId: "room-2" }).startedFrom).toBeNull();
});
