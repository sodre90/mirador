import type { ShownFile, ShownFileView } from "./shown-file.ts";

/** The route the separate canvas window opens at. */
export const CANVAS_WINDOW_ROUTE = "#/canvas";

const OWNED_ROUTE_PREFIX = `${CANVAS_WINDOW_ROUTE}?owner=`;

/** A browser's canvas window carries the id of the tab that opened it, its owner: only that tab drives it and hears from it. */
export const canvasWindowRouteOwnedBy = (owner: string) => `${OWNED_ROUTE_PREFIX}${encodeURIComponent(owner)}`;

export function canvasWindowOwnerIn(hash: string): string | null {
  if (!hash.startsWith(OWNED_ROUTE_PREFIX)) return null;
  try {
    return decodeURIComponent(hash.slice(OWNED_ROUTE_PREFIX.length)) || null;
  } catch {
    return null;
  }
}

export const isCanvasWindowRoute = (hash: string) => hash === CANVAS_WINDOW_ROUTE || canvasWindowOwnerIn(hash) !== null;

/** How long the main window waits, after its canvas window said bye, for a hello from the page that reloaded there before it docks the canvas. */
export const CANVAS_WINDOW_RELOAD_GRACE_MILLISECONDS = 2_000;

/** Browser popups find the existing canvas window by this name instead of opening a second one. */
export const CANVAS_WINDOW_NAME = "mirador-canvas";

/** Window name prefix used when an orphaned browser canvas window opens a fresh main tab to adopt its owner id. */
const ADOPT_CANVAS_WINDOW_PREFIX = "mirador-adopt-canvas:";

export const adoptCanvasWindowName = (owner: string) => `${ADOPT_CANVAS_WINDOW_PREFIX}${owner}`;

export function adoptedCanvasOwnerIn(windowName: string): string | null {
  if (!windowName.startsWith(ADOPT_CANVAS_WINDOW_PREFIX)) return null;
  return windowName.slice(ADOPT_CANVAS_WINDOW_PREFIX.length) || null;
}

/** Window managers match the canvas window by its fixed prefix, so it stays English whatever Mirador's language. */
export const canvasWindowTitle = (subject?: string | null) => {
  const trimmed = subject?.trim();
  return trimmed ? `Mirador: Canvas — ${trimmed}` : "Mirador: Canvas";
};

/** Screen coordinates (logical CSS pixels) where the user dropped the canvas pane to tear it off. */
export interface CanvasWindowDropPoint {
  screenX: number;
  screenY: number;
}

export function isCanvasWindowDropPoint(value: unknown): value is CanvasWindowDropPoint {
  if (typeof value !== "object" || value === null) return false;
  const point = value as Record<string, unknown>;
  return typeof point.screenX === "number" && Number.isFinite(point.screenX) && typeof point.screenY === "number" && Number.isFinite(point.screenY);
}

/** What the main window is currently showing, which the separate canvas window follows. */
export interface ActiveCanvasTarget {
  conversationId: string | null;
  sideChatId: string | null;
  roomId: string | null;
}

export const sameActiveCanvasTarget = (a: ActiveCanvasTarget, b: ActiveCanvasTarget) =>
  a.conversationId === b.conversationId && a.sideChatId === b.sideChatId && a.roomId === b.roomId;

/** Messages exchanged between the main window and the separate canvas window. */
export type CanvasWindowSyncMessage =
  | { kind: "hello" }
  | { kind: "bye" }
  | { kind: "owner-bye" }
  | { kind: "ping" }
  | { kind: "active"; target: ActiveCanvasTarget }
  | { kind: "dock" }
  | { kind: "open-room-item"; roomId: string; itemId: string }
  | { kind: "show-in-room"; roomId: string; itemId: string }
  | { kind: "open-room-message"; roomId: string; messageId: string }
  | { kind: "show-file"; canvasId: string; file: ShownFile }
  | { kind: "share-page"; conversationId: string; itemId: string }
  | { kind: "start-conversation"; workspaceId: string; prompt: string }
  | { kind: "open-conversation"; conversationId: string }
  | { kind: "open-workspace"; requestId: string; path: string }
  | { kind: "open-workspace-result"; requestId: string; ok: boolean; error?: string }
  | { kind: "add-to-composer"; requestId: string; conversationId: string; text: string }
  | { kind: "add-to-composer-result"; requestId: string; ok: boolean; error?: string };

const isId = (value: unknown): value is string => typeof value === "string" && value.length > 0;
const isNullableId = (value: unknown): value is string | null => value === null || isId(value);

function isActiveCanvasTarget(value: unknown): value is ActiveCanvasTarget {
  if (typeof value !== "object" || value === null) return false;
  const target = value as Record<string, unknown>;
  return isNullableId(target.conversationId) && isNullableId(target.sideChatId) && isNullableId(target.roomId);
}

function isShownFileView(value: unknown): value is ShownFileView {
  if (typeof value !== "object" || value === null) return false;
  const view = value as Record<string, unknown>;
  if (view.kind === "text" || view.kind === "markdown" || view.kind === "html" || view.kind === "pdf") return true;
  if (view.kind === "image") return typeof view.mimeType === "string";
  if (view.kind === "download") return view.because === "program" || view.because === "too-large" || view.because === "no-view";
  return false;
}

function isShownFile(value: unknown): value is ShownFile {
  if (typeof value !== "object" || value === null) return false;
  const file = value as Record<string, unknown>;
  return (
    isId(file.conversationId) &&
    typeof file.name === "string" &&
    typeof file.path === "string" &&
    typeof file.size === "number" &&
    Number.isFinite(file.size) &&
    isShownFileView(file.view) &&
    isId(file.grant)
  );
}

export function isCanvasWindowSyncMessage(value: unknown): value is CanvasWindowSyncMessage {
  if (typeof value !== "object" || value === null) return false;
  const message = value as Record<string, unknown>;
  switch (message.kind) {
    case "hello":
    case "bye":
    case "owner-bye":
    case "ping":
    case "dock":
      return true;
    case "active":
      return isActiveCanvasTarget(message.target);
    case "open-room-item":
    case "show-in-room":
      return isId(message.roomId) && isId(message.itemId);
    case "open-room-message":
      return isId(message.roomId) && isId(message.messageId);
    case "show-file":
      return isId(message.canvasId) && isShownFile(message.file);
    case "share-page":
      return isId(message.conversationId) && isId(message.itemId);
    case "start-conversation":
      return isId(message.workspaceId) && typeof message.prompt === "string";
    case "open-conversation":
      return isId(message.conversationId);
    case "open-workspace":
      return isId(message.requestId) && isId(message.path);
    case "open-workspace-result":
      return isId(message.requestId) && typeof message.ok === "boolean" && (message.error === undefined || typeof message.error === "string");
    case "add-to-composer":
      return isId(message.requestId) && isId(message.conversationId) && typeof message.text === "string";
    case "add-to-composer-result":
      return isId(message.requestId) && typeof message.ok === "boolean" && (message.error === undefined || typeof message.error === "string");
    default:
      return false;
  }
}

/** The channel of a browser reaches every Mirador tab: each message there names the tab that owns the canvas window. */
export interface OwnedCanvasWindowSyncMessage {
  owner: string;
  message: CanvasWindowSyncMessage;
}

/** The message, when it was sent about the canvas window `owner` owns; null for another tab's or a malformed one. */
export function canvasSyncMessageFor(owner: string, data: unknown): CanvasWindowSyncMessage | null {
  if (typeof data !== "object" || data === null) return null;
  const owned = data as Record<string, unknown>;
  return owned.owner === owner && isCanvasWindowSyncMessage(owned.message) ? owned.message : null;
}

/**
 * Browser Duplicate Tab copies `sessionStorage`, giving the new tab the original tab's id. Tabs coordinate over the
 * broadcast channel so the duplicate detects the live original and switches to a fresh id of its own.
 */
export type TabOwnershipMessage =
  | { tabClaim: "who-owns"; owner: string; instanceId: string; startedAt: number }
  | { tabClaim: "i-own"; owner: string; instanceId: string; startedAt: number };

export function isTabOwnershipMessage(data: unknown): data is TabOwnershipMessage {
  if (typeof data !== "object" || data === null) return false;
  const candidate = data as Record<string, unknown>;
  return (
    (candidate.tabClaim === "who-owns" || candidate.tabClaim === "i-own") &&
    isId(candidate.owner) &&
    isId(candidate.instanceId) &&
    typeof candidate.startedAt === "number" &&
    Number.isFinite(candidate.startedAt)
  );
}

/** True when `mine` is the newer (or tie-broken) duplicate and should give up the shared tab id to `other`. */
export function shouldYieldTabOwnership(
  mine: { instanceId: string; startedAt: number },
  other: { instanceId: string; startedAt: number },
): boolean {
  if (mine.instanceId === other.instanceId) return false;
  if (other.startedAt !== mine.startedAt) return other.startedAt < mine.startedAt;
  return other.instanceId < mine.instanceId;
}
