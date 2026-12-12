import { describe, expect, test } from "bun:test";
import {
  adoptCanvasWindowName,
  adoptedCanvasOwnerIn,
  CANVAS_WINDOW_NAME,
  CANVAS_WINDOW_ROUTE,
  canvasSyncMessageFor,
  canvasWindowOwnerIn,
  canvasWindowRouteOwnedBy,
  canvasWindowTitle,
  isCanvasWindowDropPoint,
  isCanvasWindowRoute,
  isCanvasWindowSyncMessage,
  isTabOwnershipMessage,
  sameActiveCanvasTarget,
  shouldYieldTabOwnership,
} from "../shared/canvas-window.ts";
import { randomId } from "../shared/random-id.ts";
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
      { kind: "owner-bye" },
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
      { kind: "open-workspace", requestId: "req-w1", path: "/tmp/project" },
      { kind: "open-workspace-result", requestId: "req-w1", ok: true },
      { kind: "open-workspace-result", requestId: "req-w1", ok: false, error: "Not a directory" },
      { kind: "add-to-composer", requestId: "req-1", conversationId: "c-1", text: "Look at this" },
      { kind: "add-to-composer-result", requestId: "req-1", ok: true },
      { kind: "add-to-composer-result", requestId: "req-1", ok: false, error: "Not open" },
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
      { kind: "open-workspace", path: "/tmp/project" },
      { kind: "open-workspace", requestId: "", path: "/tmp/project" },
      { kind: "open-workspace", requestId: "req-w1", path: "" },
      { kind: "open-workspace-result", requestId: "req-w1", ok: "yes" },
      { kind: "open-workspace-result", requestId: "req-w1", ok: false, error: 7 },
      { kind: "add-to-composer", conversationId: "c-1", text: "missing requestId" },
      { kind: "add-to-composer", requestId: "", conversationId: "c-1", text: "empty requestId" },
      { kind: "add-to-composer-result", requestId: "req-1", ok: "yes" },
      { kind: "add-to-composer-result", requestId: "req-1", ok: false, error: 7 },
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

  test("encodes adoption window names and coordinates duplicated tab ownership", () => {
    expect(adoptedCanvasOwnerIn(adoptCanvasWindowName("tab-1"))).toBe("tab-1");
    expect(adoptedCanvasOwnerIn("mirador-adopt-canvas:")).toBeNull();
    expect(adoptedCanvasOwnerIn("other-name")).toBeNull();

    expect(isTabOwnershipMessage({ tabClaim: "who-owns", owner: "tab-1", instanceId: "i-2", startedAt: 200 })).toBe(true);
    expect(isTabOwnershipMessage({ tabClaim: "i-own", owner: "tab-1", instanceId: "i-1", startedAt: 100 })).toBe(true);
    expect(isTabOwnershipMessage({ tabClaim: "who-owns", owner: "", instanceId: "i-1", startedAt: 100 })).toBe(false);
    expect(isTabOwnershipMessage({ owner: "tab-1", message: { kind: "hello" } })).toBe(false);

    // Newer duplicate yields to the older original; identical timestamps break ties deterministically.
    expect(shouldYieldTabOwnership({ instanceId: "dup", startedAt: 200 }, { instanceId: "orig", startedAt: 100 })).toBe(true);
    expect(shouldYieldTabOwnership({ instanceId: "orig", startedAt: 100 }, { instanceId: "dup", startedAt: 200 })).toBe(false);
    expect(shouldYieldTabOwnership({ instanceId: "b", startedAt: 100 }, { instanceId: "a", startedAt: 100 })).toBe(true);
    expect(shouldYieldTabOwnership({ instanceId: "a", startedAt: 100 }, { instanceId: "b", startedAt: 100 })).toBe(false);
    expect(shouldYieldTabOwnership({ instanceId: "same", startedAt: 100 }, { instanceId: "same", startedAt: 100 })).toBe(false);
  });

  test("randomId produces a valid UUID v4 even when crypto.randomUUID is unavailable", () => {
    const uuidV4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
    expect(randomId()).toMatch(uuidV4);
    const descriptor = Object.getOwnPropertyDescriptor(Crypto.prototype, "randomUUID") ?? Object.getOwnPropertyDescriptor(crypto, "randomUUID");
    const original = crypto.randomUUID;
    Object.defineProperty(crypto, "randomUUID", { value: undefined, configurable: true });
    try {
      const a = randomId();
      const b = randomId();
      expect(a).toMatch(uuidV4);
      expect(b).toMatch(uuidV4);
      expect(a).not.toBe(b);
    } finally {
      if (descriptor) Object.defineProperty(crypto, "randomUUID", descriptor);
      else Object.defineProperty(crypto, "randomUUID", { value: original, configurable: true });
    }
  });
});
