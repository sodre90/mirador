import { useEffect, useState, useSyncExternalStore } from "react";
import {
  DEFAULT_SIDEBAR_WIDTH,
  FACTORY_DEFAULT,
  isLayoutDefault,
  isPaneLayout,
  layoutFrom,
  sidebarWidthWithinLimits,
  type LayoutDefault,
  type PaneLayout,
} from "./layout.ts";

const LAYOUTS_KEY = "mirador-conversation-layouts";
/** Where layouts were kept per workspace, before each conversation had its own. */
const WORKSPACE_LAYOUTS_KEY = "mirador-layouts";
const DEFAULT_KEY = "mirador-default-layout";
const SIDEBAR_WIDTH_KEY = "mirador-sidebar-width";
const SETTINGS_SIZE_KEY = "mirador-settings-size";
const PROFILES_SIZE_KEY = "mirador-profiles-size";
const PLUGINS_SIZE_KEY = "mirador-plugins-size";
const SIDEBAR_HIDDEN_KEY = "mirador-sidebar-hidden";
const SIDE_CHAT_SIZE_KEY = "mirador-side-chat-size";
const BROUGHT_WORK_WIDTH_KEY = "mirador-brought-work-width";

function readJson(key: string): unknown {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "null");
  } catch {
    return null;
  }
}

function writeJson(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {}
}

function storedLayouts(): Record<string, PaneLayout> {
  const stored = readJson(LAYOUTS_KEY);
  if (typeof stored !== "object" || stored === null) return {};
  return Object.fromEntries(Object.entries(stored).filter((entry): entry is [string, PaneLayout] => isPaneLayout(entry[1])));
}

function storedDefault(): LayoutDefault {
  const stored = readJson(DEFAULT_KEY);
  return isLayoutDefault(stored) ? stored : FACTORY_DEFAULT;
}

function forget(key: string) {
  try {
    localStorage.removeItem(key);
  } catch {}
}

/**
 * Each conversation's arrangement, sizes, hidden panes and fullscreen pane, kept per browser. A conversation never
 * changed, a new one included, follows the default.
 */
export function useConversationLayouts() {
  const [layouts, setLayouts] = useState(storedLayouts);
  const [layoutDefault, setLayoutDefault] = useState(storedDefault);
  useEffect(() => writeJson(LAYOUTS_KEY, layouts), [layouts]);
  useEffect(() => writeJson(DEFAULT_KEY, layoutDefault), [layoutDefault]);
  useEffect(() => forget(WORKSPACE_LAYOUTS_KEY), []);

  const layoutOf = (conversationId: string | null) => (conversationId && layouts[conversationId]) || layoutFrom(layoutDefault);

  const change = (conversationId: string | null, update: (layout: PaneLayout) => PaneLayout) => {
    if (!conversationId) return;
    setLayouts((current) => ({ ...current, [conversationId]: update(current[conversationId] ?? layoutFrom(layoutDefault)) }));
  };

  const reset = (conversationId: string) =>
    setLayouts((current) => Object.fromEntries(Object.entries(current).filter(([id]) => id !== conversationId)));

  const forgetAllBut = (conversationIds: string[]) =>
    setLayouts((current) => {
      const kept = Object.entries(current).filter(([id]) => conversationIds.includes(id));
      return kept.length === Object.keys(current).length ? current : Object.fromEntries(kept);
    });

  return { layoutOf, change, reset, forgetAllBut, layoutDefault, setLayoutDefault };
}

function storedSidebarWidth() {
  const stored = readJson(SIDEBAR_WIDTH_KEY);
  return typeof stored === "number" ? sidebarWidthWithinLimits(stored) : DEFAULT_SIDEBAR_WIDTH;
}

/** The sidebar's width in pixels, the same for every workspace and kept per browser. */
export function useSidebarWidth() {
  const [width, setWidth] = useState(storedSidebarWidth);
  useEffect(() => writeJson(SIDEBAR_WIDTH_KEY, width), [width]);
  return [width, (next: number) => setWidth(sidebarWidthWithinLimits(next))] as const;
}

/** Whether the sidebar is hidden, for every workspace and kept per browser. */
export function useSidebarHidden() {
  const [hidden, setHidden] = useState(() => readJson(SIDEBAR_HIDDEN_KEY) === true);
  useEffect(() => writeJson(SIDEBAR_HIDDEN_KEY, hidden), [hidden]);
  return [hidden, setHidden] as const;
}

/** The side chat's width beside the conversation and its height under it, in pixels, as last dragged; null: as it starts. */
export interface SideChatSize {
  width: number | null;
  height: number | null;
}

const draggedSize = (value: unknown) => (typeof value === "number" && value > 0 ? value : null);

function storedSideChatSize(): SideChatSize {
  const stored = readJson(SIDE_CHAT_SIZE_KEY) as Record<string, unknown> | null;
  return { width: draggedSize(stored?.width), height: draggedSize(stored?.height) };
}

let sideChatSize = storedSideChatSize();
const sideChatSizeListeners = new Set<() => void>();

const subscribeToSideChatSize = (listener: () => void) => {
  sideChatSizeListeners.add(listener);
  return () => void sideChatSizeListeners.delete(listener);
};

export function setSideChatSize(dragged: Partial<SideChatSize>) {
  sideChatSize = { ...sideChatSize, ...dragged };
  writeJson(SIDE_CHAT_SIZE_KEY, sideChatSize);
  sideChatSizeListeners.forEach((listener) => listener());
}

/** The same beside every conversation and room, kept per browser, so a kept conversation shows the size dragged in another. */
export const useSideChatSize = () => useSyncExternalStore(subscribeToSideChatSize, () => sideChatSize);

let broughtWorkWidth = draggedSize(readJson(BROUGHT_WORK_WIDTH_KEY));
const broughtWorkWidthListeners = new Set<() => void>();

const subscribeToBroughtWorkWidth = (listener: () => void) => {
  broughtWorkWidthListeners.add(listener);
  return () => void broughtWorkWidthListeners.delete(listener);
};

export function setBroughtWorkWidth(width: number | null) {
  broughtWorkWidth = draggedSize(width);
  if (broughtWorkWidth === null) forget(BROUGHT_WORK_WIDTH_KEY);
  else writeJson(BROUGHT_WORK_WIDTH_KEY, broughtWorkWidth);
  broughtWorkWidthListeners.forEach((listener) => listener());
}

/** The brought agent's work drawer width in pixels, as last dragged; null uses the default width. */
export const useBroughtWorkWidth = () => useSyncExternalStore(subscribeToBroughtWorkWidth, () => broughtWorkWidth);

interface DialogSize {
  width: number;
  height: number;
}

const isDialogSize = (value: unknown): value is DialogSize =>
  typeof value === "object" && value !== null && [(value as DialogSize).width, (value as DialogSize).height].every((side) => typeof side === "number" && side > 0);

const sizeOf = (dialog: HTMLElement): DialogSize => ({ width: dialog.offsetWidth, height: dialog.offsetHeight });

/**
 * A ref for a resizable dialog: it opens at the size the user last dragged it to, kept per browser. Only a drag of its
 * corner writes the dialog's style, so a squeeze by a small window isn't kept.
 */
const rememberDialogSize = (key: string) => (dialog: HTMLElement | null) => {
  if (!dialog) return;
  const stored = readJson(key);
  if (isDialogSize(stored)) {
    dialog.style.width = `${stored.width}px`;
    dialog.style.height = `${stored.height}px`;
  }
  const keepDraggedSize = new MutationObserver(() => writeJson(key, sizeOf(dialog)));
  keepDraggedSize.observe(dialog, { attributes: true, attributeFilter: ["style"] });
  return () => keepDraggedSize.disconnect();
};

export const rememberSettingsSize = rememberDialogSize(SETTINGS_SIZE_KEY);
export const rememberProfilesSize = rememberDialogSize(PROFILES_SIZE_KEY);
export const rememberPluginsSize = rememberDialogSize(PLUGINS_SIZE_KEY);
