import {
  adoptCanvasWindowName,
  adoptedCanvasOwnerIn,
  CANVAS_WINDOW_NAME,
  canvasSyncMessageFor,
  canvasWindowOwnerIn,
  canvasWindowRouteOwnedBy,
  isCanvasWindowSyncMessage,
  isTabOwnershipMessage,
  shouldYieldTabOwnership,
  type CanvasWindowDropPoint,
  type CanvasWindowSyncMessage,
  type OwnedCanvasWindowSyncMessage,
  type TabOwnershipMessage,
} from "../shared/canvas-window.ts";
import {
  DESKTOP_CANVAS_SYNC_EVENT,
  DESKTOP_CANVAS_WINDOW_EVENT,
  DESKTOP_NONCE_EVENT,
} from "../shared/desktop-menu.ts";
import { desktopNonce, inDesktopApp, sendToDesktopApp } from "./desktop-bridge.ts";
import { randomId } from "../shared/random-id.ts";

const CANVAS_WINDOW_WIDTH = 960;
const CANVAS_WINDOW_HEIGHT = 820;
const CANVAS_WINDOW_FEATURES = `popup,width=${CANVAS_WINDOW_WIDTH},height=${CANVAS_WINDOW_HEIGHT}`;
const CHANNEL_NAME = "mirador-canvas-window";
const TAB_ID_KEY = "mirador-tab-id";
const TAB_CLAIM_WAIT_MS = 60;
const ownerOfThisCanvasWindow = canvasWindowOwnerIn(location.hash);
const hadBrowserOpener = !inDesktopApp() && ownerOfThisCanvasWindow !== null && window.opener !== null;
const tabInstanceId = randomId();
const tabStartedAt = Date.now();
let tabId: string | null = null;
let tabClaimAttached = false;
let tabIdSettled: Promise<void> = Promise.resolve();
let resolveTabIdSettled: (() => void) | null = null;
const tabOwnershipLostListeners = new Set<() => void>();

function saveTabId(next: string) {
  tabId = next;
  try {
    sessionStorage.setItem(TAB_ID_KEY, next);
  } catch {}
}

function settleTabId() {
  const done = resolveTabIdSettled;
  resolveTabIdSettled = null;
  done?.();
}

function yieldTabOwnership() {
  saveTabId(randomId());
  settleTabId();
  tabOwnershipLostListeners.forEach((listener) => listener());
}

function attachTabClaimListener(channel: BroadcastChannel) {
  if (tabClaimAttached || ownerOfThisCanvasWindow !== null || inDesktopApp()) return;
  tabClaimAttached = true;
  channel.addEventListener("message", (event: MessageEvent) => {
    if (!isTabOwnershipMessage(event.data)) return;
    const incoming = event.data;
    if (incoming.instanceId === tabInstanceId || incoming.owner !== tabId) return;
    const mine = { instanceId: tabInstanceId, startedAt: tabStartedAt };
    const other = { instanceId: incoming.instanceId, startedAt: incoming.startedAt };
    if (shouldYieldTabOwnership(mine, other)) {
      yieldTabOwnership();
      return;
    }
    if (incoming.tabClaim === "who-owns") {
      channel.postMessage({
        tabClaim: "i-own",
        owner: tabId,
        instanceId: tabInstanceId,
        startedAt: tabStartedAt,
      } satisfies TabOwnershipMessage);
    }
  });
}

/**
 * The tab's own id, kept through reloads so its canvas window stays its own. A duplicated browser tab inherits the
 * original tab's `sessionStorage`, so it probes live tabs over BroadcastChannel and switches to a fresh id when the
 * original is still open. A main tab opened by an orphaned canvas window adopts that window's owner id via `window.name`.
 */
function thisTabId(): string {
  if (tabId) return tabId;
  const adopted = adoptedCanvasOwnerIn(window.name);
  if (adopted) {
    window.name = "";
    saveTabId(adopted);
    getBrowserChannel();
    return adopted;
  }
  let stored: string | null = null;
  try {
    stored = sessionStorage.getItem(TAB_ID_KEY);
  } catch {}
  if (stored) {
    tabId = stored;
    const channel = getBrowserChannel();
    if (channel && ownerOfThisCanvasWindow === null && !inDesktopApp()) {
      tabIdSettled = new Promise<void>((resolve) => {
        resolveTabIdSettled = resolve;
        window.setTimeout(settleTabId, TAB_CLAIM_WAIT_MS);
      });
      channel.postMessage({
        tabClaim: "who-owns",
        owner: stored,
        instanceId: tabInstanceId,
        startedAt: tabStartedAt,
      } satisfies TabOwnershipMessage);
    }
    return stored;
  }
  const fresh = randomId();
  saveTabId(fresh);
  getBrowserChannel();
  return fresh;
}

/** In a browser's canvas window, the tab that opened it; in a tab, the tab itself. */
const canvasWindowOwner = () => ownerOfThisCanvasWindow ?? thisTabId();

let browserChannel: BroadcastChannel | null = null;
let openedPopup: Window | null = null;
let openedMainWindow: Window | null = null;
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
  if (!browserChannel) {
    browserChannel = new BroadcastChannel(CHANNEL_NAME);
    attachTabClaimListener(browserChannel);
  }
  return browserChannel;
}

if (ownerOfThisCanvasWindow === null && !inDesktopApp()) thisTabId();

function popupFeatures(at?: CanvasWindowDropPoint) {
  if (!at) return CANVAS_WINDOW_FEATURES;
  const left = Math.round(at.screenX - CANVAS_WINDOW_WIDTH / 2);
  const top = Math.round(at.screenY - 20);
  return `popup,left=${left},top=${top},width=${CANVAS_WINDOW_WIDTH},height=${CANVAS_WINDOW_HEIGHT}`;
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

/** True when this browser canvas window was opened by a main tab whose window has now closed. */
export const isBrowserCanvasOpenerClosed = () => !inDesktopApp() && hadBrowserOpener && (window.opener === null || window.opener.closed);

/** True when this browser canvas window has an explicit owning tab in its route hash. */
export const hasBrowserCanvasOwner = () => inDesktopApp() || ownerOfThisCanvasWindow !== null;

/** Opens a fresh main Mirador tab that adopts this browser canvas window's owner id. */
export function openMainWindowForCanvas(route: string): boolean {
  if (inDesktopApp()) return false;
  if (openedMainWindow && !openedMainWindow.closed) {
    openedMainWindow.focus();
    return true;
  }
  const opened = window.open(`${location.origin}${location.pathname}${route}`, adoptCanvasWindowName(canvasWindowOwner()));
  if (opened) {
    openedMainWindow = opened;
    opened.focus();
  }
  return Boolean(opened);
}

/** Pings any canvas window owned by this tab once duplicated-tab ownership probing has settled. */
export function pingCanvasWindow(): () => void {
  let cancelled = false;
  void tabIdSettled.then(() => {
    if (!cancelled) sendCanvasSync({ kind: "ping" });
  });
  return () => {
    cancelled = true;
  };
}

export function onTabOwnershipLost(listener: () => void): () => void {
  tabOwnershipLostListeners.add(listener);
  return () => void tabOwnershipLostListeners.delete(listener);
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
