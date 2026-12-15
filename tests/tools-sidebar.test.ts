import { describe, expect, test } from "bun:test";
import { initialStateFor, reducer } from "../web/state.ts";
import { keptTools, orderedTools, reorderedToolIds } from "../web/tools-sidebar.ts";

describe("tools sidebar ordering", () => {
  test("puts saved order first and appends newly installed tools alphabetically by title", () => {
    const windows = { usage: "Usage", commander: "Commander", board: "Board" };
    expect(orderedTools(windows, [])).toEqual([
      { plugin: "board", title: "Board" },
      { plugin: "commander", title: "Commander" },
      { plugin: "usage", title: "Usage" },
    ]);
    expect(orderedTools(windows, ["usage", "missing-plugin"])).toEqual([
      { plugin: "usage", title: "Usage" },
      { plugin: "board", title: "Board" },
      { plugin: "commander", title: "Commander" },
    ]);
  });

  test("reorderedToolIds moves a tool before another or to the end", () => {
    expect(reorderedToolIds(["a", "b", "c"], "c", "a")).toEqual(["c", "a", "b"]);
    expect(reorderedToolIds(["a", "b", "c"], "a", null)).toEqual(["b", "c", "a"]);
    expect(reorderedToolIds(["a", "b", "c"], "b", "b")).toEqual(["a", "b", "c"]);
    expect(reorderedToolIds(["a", "b"], "unknown", "a")).toEqual(["a", "b"]);
  });
});

describe("kept tool panes", () => {
  const inTools = (...plugins: string[]) => (plugin: string) => plugins.includes(plugin);

  test("keeps each tool shown, in the order first shown, while another is shown or none is", () => {
    const shownBoard = keptTools([], "board", inTools("board", "commander"));
    const shownCommander = keptTools(shownBoard, "commander", inTools("board", "commander"));
    expect(shownCommander).toEqual(["board", "commander"]);
    expect(keptTools(shownCommander, "board", inTools("board", "commander"))).toEqual(["board", "commander"]);
    expect(keptTools(shownCommander, null, inTools("board", "commander"))).toEqual(["board", "commander"]);
  });

  test("lets go of a tool taken out of Tools or uninstalled, unless it is the one shown", () => {
    expect(keptTools(["board", "commander"], null, inTools("commander"))).toEqual(["commander"]);
    expect(keptTools(["board", "commander"], "board", inTools("commander"))).toEqual(["board", "commander"]);
    expect(keptTools([], "board", inTools())).toEqual(["board"]);
  });

  test("hands back the same list when nothing changed", () => {
    const kept = ["board", "commander"];
    expect(keptTools(kept, "commander", inTools("board", "commander"))).toBe(kept);
    expect(keptTools(kept, null, inTools("board", "commander"))).toBe(kept);
  });
});

describe("selectedToolPlugin state", () => {
  test("select-tool sets selectedToolPlugin and clears conversation/room selection", () => {
    const withConv = initialStateFor("conv-1");
    const withTool = reducer(withConv, { type: "select-tool", plugin: "commander" });
    expect(withTool.selectedToolPlugin).toBe("commander");
    expect(withTool.selectedConversationId).toBeNull();
    expect(withTool.selectedRoomId).toBeNull();

    const backToConv = reducer(withTool, { type: "select", conversationId: "conv-1" });
    expect(backToConv.selectedToolPlugin).toBeNull();
    expect(backToConv.selectedConversationId).toBe("conv-1");

    const toRoom = reducer(withTool, { type: "select-room", roomId: "room-1" });
    expect(toRoom.selectedToolPlugin).toBeNull();
    expect(toRoom.selectedRoomId).toBe("room-1");
  });

  test("initialStateFor opens on a tool plugin from the URL hash", () => {
    const state = initialStateFor(null, null, null, false, "commander");
    expect(state.selectedToolPlugin).toBe("commander");
    expect(state.selectedConversationId).toBeNull();
    expect(state.selectedRoomId).toBeNull();
  });
});
