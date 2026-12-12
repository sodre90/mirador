import { expect, test } from "bun:test";
import type { CanvasWindowSyncMessage } from "../shared/canvas-window.ts";
import { CanvasWindowRequests } from "../desktop/src/core/canvas-window-requests.ts";

function mainWindow(open: boolean) {
  const window = {
    open,
    openings: 0,
    delivered: [] as CanvasWindowSyncMessage[],
  };
  const requests = new CanvasWindowRequests({
    isOpen: () => window.open,
    open: () => {
      window.openings += 1;
      window.open = true;
    },
    deliver: (message) => window.delivered.push(message),
  });
  return { window, requests };
}

const sharePage: CanvasWindowSyncMessage = { kind: "share-page", conversationId: "c-1", itemId: "i-1" };
const startConversation: CanvasWindowSyncMessage = { kind: "start-conversation", workspaceId: "w-1", prompt: "Count" };

test("while the main window is open, what the canvas window says reaches it at once", () => {
  const { window, requests } = mainWindow(true);
  requests.fromCanvasWindow({ kind: "hello" });
  requests.fromCanvasWindow(sharePage);
  expect(window.delivered).toEqual([{ kind: "hello" }, sharePage]);
  expect(window.openings).toBe(0);
});

test("what the canvas window asks of a closed main window opens it, and reaches its page in order once that page is ready", () => {
  const { window, requests } = mainWindow(false);
  requests.fromCanvasWindow(sharePage);
  expect(window.openings).toBe(1);
  requests.fromCanvasWindow(startConversation);
  expect(window.delivered).toEqual([]);

  requests.mainPageReady();
  expect(window.delivered).toEqual([sharePage, startConversation]);
  requests.mainPageReady();
  expect(window.delivered).toEqual([sharePage, startConversation]);
});

test("the canvas window coming, going, docking or replying leaves a closed main window closed, while open-workspace opens it", () => {
  const { window, requests } = mainWindow(false);
  for (const kind of ["hello", "bye", "dock"] as const) requests.fromCanvasWindow({ kind });
  requests.fromCanvasWindow({ kind: "open-workspace-result", requestId: "req-1", ok: true });
  requests.mainPageReady();
  expect(window.openings).toBe(0);
  expect(window.delivered).toEqual([]);

  const openWorkspace: CanvasWindowSyncMessage = { kind: "open-workspace", requestId: "req-2", path: "/tmp/repo" };
  requests.fromCanvasWindow(openWorkspace);
  expect(window.openings).toBe(1);
  requests.mainPageReady();
  expect(window.delivered).toEqual([openWorkspace]);
});
