import { describe, expect, test } from "bun:test";
import type { Conversation } from "../shared/model.ts";
import type { ShownFile } from "../shared/shown-file.ts";
import { tabInFront } from "../web/covering-tab.ts";
import { initialState, reducer, type AppState } from "../web/state.ts";
import { snapshotMessage } from "./snapshot-message.ts";

const file = (conversationId: string, grant: string): ShownFile => ({ conversationId, name: "a.ts", path: "/work/a.ts", size: 3, view: { kind: "text" }, grant });
const shown = (state: AppState, conversationId: string, grant: string) => reducer(state, { type: "server", message: { type: "files.shown", file: file(conversationId, grant) } });
const connected = reducer(initialState, { type: "server", message: snapshotMessage() });

test("each conversation keeps the file its links showed last, until it is closed", () => {
  let state = shown(connected, "a", "one");
  state = shown(state, "b", "two");
  state = shown(state, "a", "three");
  expect(Object.entries(state.shownFiles).map(([id, { grant }]) => [id, grant])).toEqual([
    ["a", "three"],
    ["b", "two"],
  ]);
  state = reducer(state, { type: "close-shown-file", canvasId: "a" });
  expect(Object.keys(state.shownFiles)).toEqual(["b"]);
});

test("the same file shown again comes in front again", () => {
  const first = shown(connected, "a", "one");
  const again = shown(first, "a", "two");
  expect(first.fileJustShown).toEqual({ canvasId: "a" });
  expect(again.fileJustShown).toEqual({ canvasId: "a" });
  expect(again.fileJustShown).not.toBe(first.fileJustShown);
});

test("a deleted conversation's file goes with it", () => {
  const state = reducer(shown(connected, "a", "one"), { type: "server", message: { type: "conversation.deleted", conversationId: "a" } });
  expect(state.shownFiles).toEqual({});
});

test("a deleted room's file goes with it", () => {
  const roomShowingFile: AppState = { ...connected, shownFiles: { r1: file("a", "one"), b: file("b", "two") } };
  const state = reducer(roomShowingFile, { type: "server", message: { type: "room.deleted", roomId: "r1" } });
  expect(Object.keys(state.shownFiles)).toEqual(["b"]);
});

describe("a file a room agent's link leads to", () => {
  const inRoom: AppState = { ...connected, roomConversations: [{ id: "a", roomId: "r1" } as Conversation] };

  test("shows on the room's canvas, also once the user has gone elsewhere before it came", () => {
    for (const selectedRoomId of ["r1", "r2", null]) {
      const state = shown({ ...inRoom, selectedRoomId }, "a", "one");
      expect(Object.keys(state.shownFiles)).toEqual(["r1"]);
      expect(state.fileJustShown).toEqual({ canvasId: "r1" });
    }
  });

  test("goes with its conversation, and only with that one", () => {
    const deleted = (conversationId: string) => reducer(shown(inRoom, "a", "one"), { type: "server", message: { type: "conversation.deleted", conversationId } });
    expect(Object.keys(deleted("b").shownFiles)).toEqual(["r1"]);
    expect(deleted("a").shownFiles).toEqual({});
  });
});

test("a canvas left on a file that is gone meanwhile shows what is under it", () => {
  const withFile = { apps: [], pluginTabs: [], checklist: false, file: true };
  const withoutFile = { apps: [], pluginTabs: [], checklist: false, file: false };
  expect(tabInFront("file", withoutFile)).toBeNull();
  expect(tabInFront("file", withFile)).toBe("file");
  expect(tabInFront("changes", withoutFile)).toBe("changes");
  expect(tabInFront(null, withFile)).toBeNull();
});
