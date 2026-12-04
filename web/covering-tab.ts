import type { ShownFile } from "../shared/shown-file.ts";

/** A tab that covers the canvas until it is closed; an app's is named after the app. */
export type AppTab = `app:${string}`;
/** A plugin's tab in the workspace, named after the plugin. */
export type PluginTab = `tab:${string}`;
export type CoveringTab = "changes" | "checklist" | "file" | AppTab | PluginTab | null;

/** The tab that shows: a file's only while there is one, which may have gone since the canvas was left on it. */
export const tabInFront = (tab: CoveringTab, shownFile: ShownFile | undefined): CoveringTab => (tab === "file" && !shownFile ? null : tab);

/** What the canvas still has behind each kind of tab. */
export interface TabsThere {
  apps: readonly string[];
  pluginTabs: readonly string[];
  checklist: boolean;
  file: boolean;
}

/** Whether a tab still has something to show: its app may have closed, its plugin's tab, checklist or file gone. */
function tabStillThere(tab: Exclude<CoveringTab, null>, there: TabsThere): boolean {
  if (tab === "changes") return true;
  if (tab === "checklist") return there.checklist;
  if (tab === "file") return there.file;
  if (tab.startsWith("app:")) return there.apps.includes(tab.slice("app:".length));
  return there.pluginTabs.includes(tab.slice("tab:".length));
}

/**
 * The tab in front once the questions that took the canvas are settled: one the user opened meanwhile stays, or else the
 * one in front before the first question came, if it's still there.
 */
export const tabAfterQuestions = (current: CoveringTab, beforeQuestions: CoveringTab, there: TabsThere): CoveringTab =>
  current ?? (beforeQuestions && tabStillThere(beforeQuestions, there) ? beforeQuestions : null);
