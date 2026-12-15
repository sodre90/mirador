import { useEffect, useState } from "react";

export interface SidebarTool {
  plugin: string;
  title: string;
}

const FOLDED_KEY = "mirador.tools.folded";
const ORDER_KEY = "mirador.tools.order";
const HIDDEN_KEY = "mirador.tools.hidden";

const listeners = new Set<() => void>();
const notify = () => listeners.forEach((listener) => listener());

function readJsonArray(key: string): string[] {
  try {
    const raw = localStorage.getItem(key);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

function writeJsonArray(key: string, values: string[]) {
  try {
    localStorage.setItem(key, JSON.stringify(values));
  } catch {
    // Storage unavailable in private browsing or locked-down contexts.
  }
  notify();
}

export function isToolsFolded(): boolean {
  try {
    return localStorage.getItem(FOLDED_KEY) === "1";
  } catch {
    return false;
  }
}

export function setToolsFolded(folded: boolean) {
  try {
    localStorage.setItem(FOLDED_KEY, folded ? "1" : "0");
  } catch {
    // Ignore storage errors.
  }
  notify();
}

export const readToolOrder = () => readJsonArray(ORDER_KEY);
export const readHiddenTools = () => readJsonArray(HIDDEN_KEY);

/** Orders installed global plugin tools: saved order first, then any newly installed plugins alphabetically by title. */
export function orderedTools(pluginWindows: Record<string, string>, savedOrder: readonly string[]): SidebarTool[] {
  const rank = new Map(savedOrder.map((plugin, index) => [plugin, index]));
  return Object.entries(pluginWindows)
    .map(([plugin, title]) => ({ plugin, title }))
    .sort((a, b) => {
      const ra = rank.get(a.plugin);
      const rb = rank.get(b.plugin);
      if (ra !== undefined && rb !== undefined) return ra - rb;
      if (ra !== undefined) return -1;
      if (rb !== undefined) return 1;
      return a.title.localeCompare(b.title, undefined, { sensitivity: "base" });
    });
}

/**
 * The tools whose panes stay loaded, in the order first shown: those still in Tools, and the one shown now.
 * `kept` itself when nothing changed, so that a caller holding it in state can tell.
 */
export function keptTools(kept: readonly string[], shownTool: string | null, inTools: (plugin: string) => boolean): readonly string[] {
  const stillKept = kept.filter((plugin) => plugin === shownTool || inTools(plugin));
  const next = shownTool === null || stillKept.includes(shownTool) ? stillKept : [...stillKept, shownTool];
  const unchanged = next.length === kept.length && next.every((plugin, index) => plugin === kept[index]);
  return unchanged ? kept : next;
}

/** Moves `plugin` right before `beforePlugin` (or to the end when `beforePlugin` is null). */
export function reorderedToolIds(currentIds: readonly string[], plugin: string, beforePlugin: string | null): string[] {
  if (!currentIds.includes(plugin)) return [...currentIds];
  if (beforePlugin === plugin) return [...currentIds];
  const without = currentIds.filter((id) => id !== plugin);
  if (beforePlugin === null) return [...without, plugin];
  const targetIndex = without.indexOf(beforePlugin);
  if (targetIndex === -1) return [...without, plugin];
  return [...without.slice(0, targetIndex), plugin, ...without.slice(targetIndex)];
}

export function moveTool(currentIds: readonly string[], plugin: string, beforePlugin: string | null) {
  const next = reorderedToolIds(currentIds, plugin, beforePlugin);
  if (next.join("\0") === currentIds.join("\0")) return;
  writeJsonArray(ORDER_KEY, next);
}

export function setToolHidden(plugin: string, hidden: boolean) {
  const current = new Set(readHiddenTools());
  if (hidden) current.add(plugin);
  else current.delete(plugin);
  writeJsonArray(HIDDEN_KEY, [...current]);
}

export function showAllTools() {
  writeJsonArray(HIDDEN_KEY, []);
}

export function useToolsPrefs() {
  const [, setVersion] = useState(0);
  useEffect(() => {
    const bump = () => setVersion((v) => v + 1);
    listeners.add(bump);
    const onStorage = (event: StorageEvent) => {
      if (event.key === FOLDED_KEY || event.key === ORDER_KEY || event.key === HIDDEN_KEY) bump();
    };
    window.addEventListener("storage", onStorage);
    return () => {
      listeners.delete(bump);
      window.removeEventListener("storage", onStorage);
    };
  }, []);
  return {
    folded: isToolsFolded(),
    order: readToolOrder(),
    hidden: new Set(readHiddenTools()),
  };
}
