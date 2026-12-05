import {
  CANVAS_WINDOW_NAME,
  canvasSyncMessageFor,
  canvasWindowOwnerIn,
  canvasWindowRouteOwnedBy,
  isCanvasWindowSyncMessage,
  type CanvasWindowDropPoint,
  type CanvasWindowSyncMessage,
  type OwnedCanvasWindowSyncMessage,
} from "../shared/canvas-window.ts";
import {
  DESKTOP_CANVAS_SYNC_EVENT,
  DESKTOP_CANVAS_WINDOW_EVENT,
  DESKTOP_NONCE_EVENT,
} from "../shared/desktop-menu.ts";
import { desktopNonce, inDesktopApp, sendToDesktopApp } from "./desktop-bridge.ts";

const CANVAS_WINDOW_WIDTH = 960;
const CANVAS_WINDOW_HEIGHT = 820;
const CANVAS_WINDOW_FEATURES = `popup,width=${CANVAS_WINDOW_WIDTH},height=${CANVAS_WINDOW_HEIGHT}`;
const CHANNEL_NAME = "mirador-canvas-window";
const TAB_ID_KEY = "mirador-tab-id";
const ownerOfThisCanvasWindow = canvasWindowOwnerIn(location.hash);
let tabId: string | null = null;

/** crypto.randomUUID is only there in a secure context, which a phone's plain http isn't. */
const newTabId = () => Array.from(crypto.getRandomValues(new Uint32Array(4)), (part) => part.toString(36)).join("");

/** The tab's own id, kept through its reloads so that the canvas window it opened stays its own. */
function thisTabId(): string {
  if (tabId) return tabId;
  try {
    tabId = sessionStorage.getItem(TAB_ID_KEY);
  } catch {}
  tabId ??= newTabId();
  try {
    sessionStorage.setItem(TAB_ID_KEY, tabId);
  } catch {}
  return tabId;
}

/** In a browser's canvas window, the tab that opened it; in a tab, the tab itself. */
const canvasWindowOwner = () => ownerOfThisCanvasWindow ?? thisTabId();

function popupFeatures(at?: CanvasWindowDropPoint) {
  if (!at) return CANVAS_WINDOW_FEATURES;
  const left = Math.round(at.screenX - CANVAS_WINDOW_WIDTH / 2);
  const top = Math.round(at.screenY - 20);
  return `popup,left=${left},top=${top},width=${CANVAS_WINDOW_WIDTH},height=${CANVAS_WINDOW_HEIGHT}`;
}

let browserChannel: BroadcastChannel | null = null;
let openedPopup: Window | null = null;
let desktopCanvasOpen = false;
const desktopStateListeners = new Set<(open: boolean) => void>();
let pendingDesktopSync: CanvasWindowSyncMessage[] = [];
let desktopListenersAttached = false;
const desktopSyncListeners = new Set<(message: CanvasWindowSyncMessage) => void>();
/** What the desktop app relayed before anything on the page listened, such as what the canvas window asked of a main window it opened for that. */
let desktopSyncUnheard: CanvasWindowSyncMessage[] = [];

function hearDesktopSync(event: Event) {
  const message = (event as CustomEvent<unknown>).detail;
  if (!isCanvasWindowSyncMessage(message)) return;
  if (desktopSyncListeners.size === 0) desktopSyncUnheard.push(message);
  else desktopSyncListeners.forEach((listener) => listener(message));
}

function getBrowserChannel(): BroadcastChannel | null {
  if (typeof BroadcastChannel === "undefined") return null;
  if (!browserChannel) browserChannel = new BroadcastChannel(CHANNEL_NAME);
  return browserChannel;
}

function flushPendingDesktopSync(nonce: string) {
  if (pendingDesktopSync.length === 0) return;
  const queued = pendingDesktopSync;
  pendingDesktopSync = [];
  for (const message of queued) sendToDesktopApp({ type: "desktop-canvas-sync", nonce, message });
}

/**
 * Listens for the desktop app's canvas-window state and sync messages from page startup so that what arrives before
 * React mounts is never missed, and flushes queued sync messages once the nonce arrives.
 */
export function listenForDesktopCanvasWindow() {
  if (!inDesktopApp() || window.parent !== window || desktopListenersAttached) return;
  desktopListenersAttached = true;
  window.addEventListener(DESKTOP_NONCE_EVENT, (event) => {
    const nonce = (event as CustomEvent<string>).detail;
    if (nonce) flushPendingDesktopSync(nonce);
  });
  window.addEventListener(DESKTOP_CANVAS_WINDOW_EVENT, (event) => {
    const open = (event as CustomEvent<{ open?: unknown }>).detail?.open === true;
    desktopCanvasOpen = open;
    desktopStateListeners.forEach((listener) => listener(open));
  });
  window.addEventListener(DESKTOP_CANVAS_SYNC_EVENT, hearDesktopSync);
}

export const isDesktopCanvasWindowOpen = () => desktopCanvasOpen;

export function onDesktopCanvasWindowState(listener: (open: boolean) => void) {
  desktopStateListeners.add(listener);
  return () => void desktopStateListeners.delete(listener);
}

/** Opens the separate canvas window, or brings the existing one to the front. */
export function openCanvasWindow(at?: CanvasWindowDropPoint): boolean {
  if (inDesktopApp()) {
    const nonce = desktopNonce();
    if (!nonce) return false;
    sendToDesktopApp({ type: "desktop-open-canvas-window", nonce, ...(at && { at }) });
    return true;
  }
  const popup = window.open(`${location.origin}${location.pathname}${canvasWindowRouteOwnedBy(thisTabId())}`, CANVAS_WINDOW_NAME, popupFeatures(at));
  if (popup) {
    openedPopup = popup;
    popup.focus();
  }
  return Boolean(popup);
}

/** Brings an already-open canvas window to the front. */
export function focusCanvasWindow() {
  if (inDesktopApp()) {
    openCanvasWindow();
    return;
  }
  if (openedPopup && !openedPopup.closed) {
    openedPopup.focus();
    return;
  }
  openCanvasWindow();
}

/** Closes the separate canvas window from either window. */
export function closeCanvasWindow(fromMainWindow = false) {
  if (inDesktopApp()) {
    const nonce = desktopNonce();
    if (nonce) sendToDesktopApp({ type: "desktop-close-canvas-window", nonce });
    return;
  }
  if (fromMainWindow) {
    sendCanvasSync({ kind: "dock" });
    if (openedPopup && !openedPopup.closed) openedPopup.close();
    openedPopup = null;
  } else {
    window.close();
  }
}

/** True when this main window opened a browser popup that has since been closed without sending bye. */
export const isOpenedBrowserPopupClosed = () => !inDesktopApp() && openedPopup !== null && openedPopup.closed;

export function clearOpenedBrowserPopup() {
  openedPopup = null;
}

export function sendCanvasSync(message: CanvasWindowSyncMessage) {
  if (inDesktopApp()) {
    const nonce = desktopNonce();
    if (nonce) sendToDesktopApp({ type: "desktop-canvas-sync", nonce, message });
    else pendingDesktopSync.push(message);
    return;
  }
  getBrowserChannel()?.postMessage({ owner: canvasWindowOwner(), message } satisfies OwnedCanvasWindowSyncMessage);
}

export function onCanvasSync(listener: (message: CanvasWindowSyncMessage) => void): () => void {
  if (inDesktopApp()) {
    desktopSyncListeners.add(listener);
    const unheard = desktopSyncUnheard;
    desktopSyncUnheard = [];
    unheard.forEach(listener);
    return () => void desktopSyncListeners.delete(listener);
  }
  const channel = getBrowserChannel();
  if (!channel) return () => {};
  const onMessage = (event: MessageEvent) => {
    const message = canvasSyncMessageFor(canvasWindowOwner(), event.data);
    if (message) listener(message);
  };
  channel.addEventListener("message", onMessage);
  return () => channel.removeEventListener("message", onMessage);
}
