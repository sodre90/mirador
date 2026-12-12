import { isCanvasWindowDropPoint, isCanvasWindowSyncMessage, type CanvasWindowDropPoint, type CanvasWindowSyncMessage } from "../../../shared/canvas-window.ts";
import {
  DESKTOP_CANVAS_SYNC_EVENT,
  DESKTOP_CANVAS_WINDOW_EVENT,
  DESKTOP_CLOSE_EVENT,
  DESKTOP_MENU_EVENT,
  DESKTOP_NONCE_EVENT,
  DESKTOP_SETTINGS_EVENT,
  DESKTOP_UPDATE_EVENT,
  isDesktopAppearance,
  type DesktopAppearance,
  type DesktopMenu,
  type DesktopMenuItem,
  type DesktopSpellCheck,
  type DesktopUpdate,
} from "../../../shared/desktop-menu.ts";
import { isLanguage, type Language } from "../../../shared/i18n/languages.ts";
import { isPluginName, type ItemWindowRoute } from "../../../shared/item-window.ts";
import { namesThisComputer } from "../../../shared/this-computer.ts";
import { parseSpellCheck } from "./spell-check.ts";
import { webUrl } from "./navigation.ts";
import type { UpdateOffer } from "./self-update.ts";
import { isTrayAction, trayMenu, type TrayAction, type TrayState } from "./tray-menu.ts";

/** The tray's menu, less Open and the conversations waiting for you, which the window it would show is already showing. */
export const windowMenu = (state: TrayState): DesktopMenuItem[] =>
  trayMenu({ ...state, waiting: [] }).filter((item) => item.type === "separator" || item.action !== "open");

export const showMenuScript = (menu: DesktopMenu) =>
  `window.dispatchEvent(new CustomEvent(${JSON.stringify(DESKTOP_MENU_EVENT)}, { detail: ${JSON.stringify(menu)} }))`;

export function desktopUpdate(updatesItself: boolean, offer: UpdateOffer | null): DesktopUpdate {
  if (!updatesItself) return { stage: "manual" };
  if (!offer) return { stage: "idle" };
  if (offer.stage === "blocked") return { stage: "blocked", version: offer.version, blockedBy: offer.blockedBy };
  return { stage: offer.stage, version: offer.version };
}

export const showUpdateScript = (update: DesktopUpdate) =>
  `window.dispatchEvent(new CustomEvent(${JSON.stringify(DESKTOP_UPDATE_EVENT)}, { detail: ${JSON.stringify(update)} }))`;

export const giveNonceScript = (nonce: string) => `window.dispatchEvent(new CustomEvent(${JSON.stringify(DESKTOP_NONCE_EVENT)}, { detail: ${JSON.stringify(nonce)} }))`;

/** Guards scripts injected into a desktop window so the nonce and desktop events never reach a page off `appOrigin`. */
export const onOriginScript = (appOrigin: string, script: string) =>
  `if (window.location.origin === ${JSON.stringify(appOrigin)}) { ${script}; }`;

/** The page's own address for a conversation, which it selects from the hash. */
export const conversationRoute = (conversationId: string) => `#/c/${encodeURIComponent(conversationId)}`;

export const showRouteScript = (route: string) => `window.location.hash = ${JSON.stringify(route)}`;

export const closeWhatHasFocusScript = `window.dispatchEvent(new CustomEvent(${JSON.stringify(DESKTOP_CLOSE_EVENT)}))`;

export const showSettingsScript = `window.dispatchEvent(new CustomEvent(${JSON.stringify(DESKTOP_SETTINGS_EVENT)}))`;

export const canvasWindowStateScript = (open: boolean) =>
  `window.dispatchEvent(new CustomEvent(${JSON.stringify(DESKTOP_CANVAS_WINDOW_EVENT)}, { detail: ${JSON.stringify({ open })} }))`;

export const canvasSyncScript = (message: CanvasWindowSyncMessage) =>
  `window.dispatchEvent(new CustomEvent(${JSON.stringify(DESKTOP_CANVAS_SYNC_EVENT)}, { detail: ${JSON.stringify(message)} }))`;

/** Where the window shows the tray's menu (Linux) the page runs any of its actions; elsewhere only those of its update banner. */
export const pageMayRun = (action: TrayAction, menuInWindow: boolean) => menuInWindow || action === "install-update" || action === "check-for-update";

const isId = (value: unknown): value is string => typeof value === "string" && value.length > 0;

export type PageRequest =
  | { type: "menu" }
  | { type: "nonce" }
  | { type: "action"; action: TrayAction }
  | { type: "open-link"; url: string }
  | { type: "close-window" }
  | { type: "appearance"; appearance: DesktopAppearance }
  | { type: "language"; language: Language }
  | { type: "spell-check"; spellCheck: DesktopSpellCheck }
  | { type: "open-item-window"; route: ItemWindowRoute; title: string }
  | { type: "open-plugin-window"; plugin: string }
  | { type: "open-canvas-window"; at?: CanvasWindowDropPoint }
  | { type: "close-canvas-window" }
  | { type: "canvas-sync"; message: CanvasWindowSyncMessage }
  | { type: "open-workspace"; path: string }
  | { type: "window-title"; title: string };

/**
 * Any frame in the window can post to the app, the agents' canvas pages and other machines' pages included, and the app
 * can't tell which did; only the page the app handed the nonce to can make it act, or show it the menu, and the frames,
 * from other origins, never see the nonce. Anyone may ask for the nonce, which the app hands to its window's page alone.
 * A link someone else's machine asked for never opens an address of this computer, where its relay serves its pages.
 */
export function pageRequest(detail: unknown, nonce: string): PageRequest | null {
  if (typeof detail !== "object" || detail === null) return null;
  const message = detail as Record<string, unknown>;
  if (message.type === "desktop-nonce-request") return { type: "nonce" };
  if (message.nonce !== nonce) return null;
  if (message.type === "desktop-menu-request") return { type: "menu" };
  if (message.type === "desktop-action" && isTrayAction(message.action)) return { type: "action", action: message.action };
  if (message.type === "desktop-close-window") return { type: "close-window" };
  if (message.type === "desktop-appearance" && isDesktopAppearance(message.appearance)) return { type: "appearance", appearance: message.appearance };
  if (message.type === "desktop-language" && isLanguage(message.language)) return { type: "language", language: message.language };
  if (message.type === "desktop-spell-check" && typeof message.enabled === "boolean" && Array.isArray(message.languages)) {
    return { type: "spell-check", spellCheck: parseSpellCheck(message, { enabled: true, languages: [] }) };
  }
  if (message.type === "desktop-open-item-window" && isId(message.conversationId) && isId(message.itemId) && typeof message.title === "string") {
    return { type: "open-item-window", route: { conversationId: message.conversationId, itemId: message.itemId }, title: message.title };
  }
  if (message.type === "desktop-open-plugin-window" && isPluginName(message.plugin)) return { type: "open-plugin-window", plugin: message.plugin };
  if (message.type === "desktop-open-canvas-window") {
    return isCanvasWindowDropPoint(message.at) ? { type: "open-canvas-window", at: { screenX: message.at.screenX, screenY: message.at.screenY } } : { type: "open-canvas-window" };
  }
  if (message.type === "desktop-close-canvas-window") return { type: "close-canvas-window" };
  if (message.type === "desktop-canvas-sync" && isCanvasWindowSyncMessage(message.message)) return { type: "canvas-sync", message: message.message };
  if (message.type === "desktop-open-workspace" && isId(message.path)) return { type: "open-workspace", path: message.path };
  if (message.type === "desktop-window-title" && typeof message.title === "string") return { type: "window-title", title: message.title };
  const url = message.type === "desktop-open-link" ? webUrl(message.url) : null;
  const leadsHereFromAfar = url !== null && message.askedBySomeoneElsesMachine === true && namesThisComputer(new URL(url).hostname);
  return url && !leadsHereFromAfar ? { type: "open-link", url } : null;
}
