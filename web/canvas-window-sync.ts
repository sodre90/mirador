import {
  CANVAS_WINDOW_NAME,
  CANVAS_WINDOW_ROUTE,
  isCanvasWindowSyncMessage,
  type CanvasWindowDropPoint,
  type CanvasWindowSyncMessage,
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
 * Listens for the desktop app's canvas-window state from page startup so a startup reopen event that arrives
 * before React mounts is never missed, and flushes queued sync messages once the nonce arrives.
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
  const popup = window.open(`${location.origin}${location.pathname}${CANVAS_WINDOW_ROUTE}`, CANVAS_WINDOW_NAME, popupFeatures(at));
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
  getBrowserChannel()?.postMessage(message);
}

export function onCanvasSync(listener: (message: CanvasWindowSyncMessage) => void): () => void {
  if (inDesktopApp()) {
    const onEvent = (event: Event) => {
      const detail = (event as CustomEvent<unknown>).detail;
      if (isCanvasWindowSyncMessage(detail)) listener(detail);
    };
    window.addEventListener(DESKTOP_CANVAS_SYNC_EVENT, onEvent);
    return () => window.removeEventListener(DESKTOP_CANVAS_SYNC_EVENT, onEvent);
  }
  const channel = getBrowserChannel();
  if (!channel) return () => {};
  const onMessage = (event: MessageEvent) => {
    if (isCanvasWindowSyncMessage(event.data)) listener(event.data);
  };
  channel.addEventListener("message", onMessage);
  return () => channel.removeEventListener("message", onMessage);
}
