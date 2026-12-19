import { useSyncExternalStore } from "react";
import { DESKTOP_NONCE_EVENT, DESKTOP_UPDATE_EVENT, type DesktopMenuMessage, type DesktopUpdate } from "../shared/desktop-menu.ts";
import { language } from "./language.ts";

declare global {
  interface Window {
    __electrobunSendToHost?: (message: DesktopMenuMessage) => void;
  }
}

const RAIL_DESKTOP_APP_MESSAGE = "mirador:rail-desktop-app";
const RAIL_DESKTOP_APP_REQUEST = "mirador:rail-desktop-app-request";

let shownInDesktopAppRail = false;
const desktopAppListeners = new Set<() => void>();

/** Electrobun gives the desktop app's top window its bridge to the app; rail frames hear from that window that they are inside it. */
export const inDesktopApp = () => (typeof window !== "undefined" && typeof window.__electrobunSendToHost === "function") || shownInDesktopAppRail;

function subscribeToDesktopApp(listener: () => void) {
  desktopAppListeners.add(listener);
  return () => void desktopAppListeners.delete(listener);
}

/** Reactive form of `inDesktopApp()` for UI that renders before a rail frame hears back from the outer desktop window. */
export const useInDesktopApp = () => useSyncExternalStore(subscribeToDesktopApp, inDesktopApp);

function markInDesktopAppRail() {
  if (shownInDesktopAppRail) return;
  shownInDesktopAppRail = true;
  desktopAppListeners.forEach((listener) => listener());
}

export const isRailDesktopAppMessage = (data: unknown): boolean =>
  typeof data === "object" && data !== null && (data as { type?: unknown }).type === RAIL_DESKTOP_APP_MESSAGE;

export const isRailDesktopAppRequest = (data: unknown): boolean =>
  typeof data === "object" && data !== null && (data as { type?: unknown }).type === RAIL_DESKTOP_APP_REQUEST;

/** Tells a machine's rail frame that it runs inside the desktop app, where Electrobun injects its bridge into the top window alone. */
export function giveDesktopAppToMachine(frame: HTMLIFrameElement | null) {
  if (!inDesktopApp() || window.parent !== window) return;
  frame?.contentWindow?.postMessage({ type: RAIL_DESKTOP_APP_MESSAGE }, "*");
}

/**
 * In the desktop app's top window, answers own-machine rail frames asking whether they run inside it.
 * In a rail frame, asks the outer window right away (before `load`) and listens for its reply.
 */
export function takeDesktopAppFromTheRail() {
  if (typeof window === "undefined") return () => {};
  if (window.parent === window) {
    if (!inDesktopApp()) return () => {};
    const answer = ({ source, data }: MessageEvent) => {
      if (!isRailDesktopAppRequest(data)) return;
      const frame = [...document.querySelectorAll<HTMLIFrameElement>("iframe.machine-frame:not([data-someone-elses])")].find((one) => one.contentWindow === source);
      if (frame) giveDesktopAppToMachine(frame);
    };
    window.addEventListener("message", answer);
    return () => window.removeEventListener("message", answer);
  }
  const hear = ({ source, data }: MessageEvent) => {
    if (source === window.parent && isRailDesktopAppMessage(data)) markInDesktopAppRail();
  };
  window.addEventListener("message", hear);
  window.parent.postMessage({ type: RAIL_DESKTOP_APP_REQUEST }, "*");
  return () => {
    window.removeEventListener("message", hear);
    shownInDesktopAppRail = false;
  };
}

export const sendToDesktopApp = (message: DesktopMenuMessage) => window.__electrobunSendToHost?.(message);

let nonce: string | null = null;
let desktopUpdate: DesktopUpdate | null = null;
const desktopUpdateListeners = new Set<() => void>();
const IN_A_BROWSER_TAB: DesktopUpdate = { stage: "manual" };

function takeDesktopUpdate(event: Event) {
  desktopUpdate = (event as CustomEvent<DesktopUpdate>).detail;
  desktopUpdateListeners.forEach((listener) => listener());
}

/**
 * The app hands the nonce that makes it act to its window's own page only, never to a frame; an app built before that
 * hands none. With the nonce it tells the page how far it is with updating itself.
 */
export function askDesktopAppForNonce() {
  if (!inDesktopApp() || window.parent !== window) return;
  window.addEventListener(DESKTOP_NONCE_EVENT, (event) => (nonce = (event as CustomEvent<string>).detail));
  window.addEventListener(DESKTOP_UPDATE_EVENT, takeDesktopUpdate);
  sendToDesktopApp({ type: "desktop-nonce-request" });
}

export const desktopNonce = () => nonce;

/** The app draws its tray, menus and dialogs in Mirador's language; choosing another reloads the page, which tells it again. */
export function giveLanguageToDesktopApp() {
  if (!inDesktopApp() || window.parent !== window) return;
  const give = (nonce: string | null) => nonce && sendToDesktopApp({ type: "desktop-language", nonce, language });
  window.addEventListener(DESKTOP_NONCE_EVENT, (event) => give((event as CustomEvent<string>).detail));
  give(desktopNonce());
}

function askDesktopAppTo(action: "install-update" | "check-for-update") {
  const currentNonce = desktopNonce();
  if (currentNonce) sendToDesktopApp({ type: "desktop-action", nonce: currentNonce, action });
}

export const restartToUpdate = () => askDesktopAppTo("install-update");

export const checkForUpdate = () => askDesktopAppTo("check-for-update");

function subscribeToDesktopUpdate(listener: () => void) {
  desktopUpdateListeners.add(listener);
  return () => void desktopUpdateListeners.delete(listener);
}

/** How far the desktop app is with updating itself; null until it has said. Browser tabs and rail frames leave updating to the user. */
export const useDesktopUpdate = () =>
  useSyncExternalStore(subscribeToDesktopUpdate, () => (inDesktopApp() && window.parent === window ? desktopUpdate : IN_A_BROWSER_TAB));
