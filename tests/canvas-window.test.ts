import { describe, expect, test } from "bun:test";
import {
  CANVAS_WINDOW_NAME,
  CANVAS_WINDOW_ROUTE,
  canvasSyncMessageFor,
  canvasWindowOwnerIn,
  canvasWindowRouteOwnedBy,
  canvasWindowTitle,
  isCanvasWindowDropPoint,
  isCanvasWindowRoute,
  isCanvasWindowSyncMessage,
  sameActiveCanvasTarget,
} from "../shared/canvas-window.ts";
import { isOutsideForTearOff } from "../web/Workspace.tsx";

describe("separate canvas window", () => {
  test("recognizes its own route and rejects other hashes", () => {
    expect(isCanvasWindowRoute(CANVAS_WINDOW_ROUTE)).toBe(true);
    for (const hash of ["", "#/c/c-1", "#/canvas/extra", "#/item/c-1/i-1", "#/plugin/board"]) {
      expect(isCanvasWindowRoute(hash)).toBe(false);
    }
  });

  test("a browser's canvas window carries the tab that owns it in its route, which stays a canvas window route", () => {
    const route = canvasWindowRouteOwnedBy("tab 1/a");
    expect(isCanvasWindowRoute(route)).toBe(true);
    expect(canvasWindowOwnerIn(route)).toBe("tab 1/a");
    expect(canvasWindowOwnerIn(CANVAS_WINDOW_ROUTE)).toBeNull();
    for (const hash of ["", "#/c/c-1", "#/canvas?owner=", "#/canvas/extra?owner=t-1"]) expect(canvasWindowOwnerIn(hash)).toBeNull();
  });

  test("over the channel every tab hears, a tab and its canvas window take only the messages of the canvas window it owns", () => {
    const hello = { kind: "hello" };
    expect(canvasSyncMessageFor("tab-a", { owner: "tab-a", message: hello })).toEqual({ kind: "hello" });
    expect(canvasSyncMessageFor("tab-b", { owner: "tab-a", message: hello })).toBeNull();
    expect(canvasSyncMessageFor("tab-a", hello)).toBeNull();
    expect(canvasSyncMessageFor("tab-a", { owner: "tab-a", message: { kind: "unknown" } })).toBeNull();
    expect(canvasSyncMessageFor("tab-a", null)).toBeNull();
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
      { kind: "open-conversation", conversationId: "c-2" },
      { kind: "add-to-composer", conversationId: "c-1", text: "Look at this" },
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
      { kind: "open-conversation", conversationId: "" },
      { kind: "add-to-composer", conversationId: "c-1" },
      { kind: "show-file", canvasId: "c-1", file: { conversationId: "c-1", name: "a", path: "/a", size: 1, view: { kind: "image" }, grant: "g-1" } },
      { kind: "show-file", canvasId: "c-1", file: { conversationId: "c-1", name: "a", path: "/a", size: 1, view: { kind: "download", because: "other" }, grant: "g-1" } },
    ];
    for (const message of invalid) expect(isCanvasWindowSyncMessage(message)).toBe(false);
  });

  test("validates drop coordinates and requires clearing the viewport edges before tearing off", () => {
    expect(isCanvasWindowDropPoint({ screenX: 1800, screenY: 120 })).toBe(true);
    expect(isCanvasWindowDropPoint({ screenX: -400, screenY: 0 })).toBe(true);
    for (const bad of [null, {}, { screenX: Number.NaN, screenY: 0 }, { screenX: "100", screenY: 20 }, { screenX: Infinity, screenY: 20 }]) {
      expect(isCanvasWindowDropPoint(bad)).toBe(false);
    }

    // Inside and slightly grazing edges stay in-window (so swapping panes near the top bar doesn't tear off accidentally).
    expect(isOutsideForTearOff(500, 300, 1280, 800)).toBe(false);
    expect(isOutsideForTearOff(-10, 200, 1280, 800)).toBe(false);
    expect(isOutsideForTearOff(1290, 200, 1280, 800)).toBe(false);
    expect(isOutsideForTearOff(500, -25, 1280, 800)).toBe(false);
    expect(isOutsideForTearOff(500, 815, 1280, 800)).toBe(false);

    // Clearly past any edge tears off into its own window.
    expect(isOutsideForTearOff(-30, 200, 1280, 800)).toBe(true);
    expect(isOutsideForTearOff(1310, 200, 1280, 800)).toBe(true);
    expect(isOutsideForTearOff(500, -40, 1280, 800)).toBe(true);
    expect(isOutsideForTearOff(500, 830, 1280, 800)).toBe(true);
  });
});
