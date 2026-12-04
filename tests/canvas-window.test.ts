import { describe, expect, test } from "bun:test";
import {
  CANVAS_WINDOW_NAME,
  CANVAS_WINDOW_ROUTE,
  canvasWindowTitle,
  isCanvasWindowRoute,
  isCanvasWindowSyncMessage,
  sameActiveCanvasTarget,
} from "../shared/canvas-window.ts";

describe("separate canvas window", () => {
  test("recognizes its own route and rejects other hashes", () => {
    expect(isCanvasWindowRoute(CANVAS_WINDOW_ROUTE)).toBe(true);
    for (const hash of ["", "#/c/c-1", "#/canvas/extra", "#/item/c-1/i-1", "#/plugin/board"]) {
      expect(isCanvasWindowRoute(hash)).toBe(false);
    }
  });

  test("keeps a fixed window name and title prefix for window managers", () => {
    expect(CANVAS_WINDOW_NAME).toBe("mirador-canvas");
    expect(canvasWindowTitle()).toBe("Mirador: Canvas");
    expect(canvasWindowTitle("   ")).toBe("Mirador: Canvas");
    expect(canvasWindowTitle("API refactor")).toBe("Mirador: Canvas — API refactor");
    expect(canvasWindowTitle("# design")).toBe("Mirador: Canvas — # design");
  });

  test("compares active canvas targets field by field", () => {
    const a = { conversationId: "c-1", sideChatId: null, roomId: null };
    expect(sameActiveCanvasTarget(a, { conversationId: "c-1", sideChatId: null, roomId: null })).toBe(true);
    expect(sameActiveCanvasTarget(a, { conversationId: "c-2", sideChatId: null, roomId: null })).toBe(false);
    expect(sameActiveCanvasTarget(a, { conversationId: "c-1", sideChatId: "s-1", roomId: null })).toBe(false);
    expect(sameActiveCanvasTarget(a, { conversationId: null, sideChatId: null, roomId: "r-1" })).toBe(false);
  });

  test("validates every canvas sync message and rejects malformed payloads", () => {
    const valid = [
      { kind: "hello" },
      { kind: "bye" },
      { kind: "ping" },
      { kind: "dock" },
      { kind: "active", target: { conversationId: "c-1", sideChatId: "s-1", roomId: null } },
      { kind: "active", target: { conversationId: null, sideChatId: null, roomId: "r-1" } },
      { kind: "open-room-item", roomId: "r-1", itemId: "i-1" },
      { kind: "show-in-room", roomId: "r-1", itemId: "i-1" },
      { kind: "open-room-message", roomId: "r-1", messageId: "m-1" },
      { kind: "share-page", conversationId: "c-1", itemId: "i-1" },
      { kind: "start-conversation", workspaceId: "w-1", prompt: "Fix the bug" },
      {
        kind: "show-file",
        canvasId: "c-1",
        file: { conversationId: "c-1", name: "notes.md", path: "/repo/notes.md", size: 42, view: { kind: "markdown" }, grant: "g-1" },
      },
      {
        kind: "show-file",
        canvasId: "c-1",
        file: { conversationId: "c-1", name: "pic.png", path: "/repo/pic.png", size: 100, view: { kind: "image", mimeType: "image/png" }, grant: "g-2" },
      },
      {
        kind: "show-file",
        canvasId: "c-1",
        file: { conversationId: "c-1", name: "app.bin", path: "/repo/app.bin", size: 100, view: { kind: "download", because: "program" }, grant: "g-3" },
      },
    ];
    for (const message of valid) expect(isCanvasWindowSyncMessage(message)).toBe(true);

    const invalid = [
      null,
      "hello",
      { kind: "unknown" },
      { kind: "active", target: null },
      { kind: "active", target: { conversationId: "", sideChatId: null, roomId: null } },
      { kind: "active", target: { conversationId: 7, sideChatId: null, roomId: null } },
      { kind: "open-room-item", roomId: "", itemId: "i-1" },
      { kind: "share-page", conversationId: "c-1" },
      { kind: "start-conversation", workspaceId: "w-1", prompt: 42 },
      { kind: "show-file", canvasId: "c-1", file: { conversationId: "c-1", name: "a", path: "/a", size: 1, view: { kind: "image" }, grant: "g-1" } },
      { kind: "show-file", canvasId: "c-1", file: { conversationId: "c-1", name: "a", path: "/a", size: 1, view: { kind: "download", because: "other" }, grant: "g-1" } },
    ];
    for (const message of invalid) expect(isCanvasWindowSyncMessage(message)).toBe(false);
  });
});
