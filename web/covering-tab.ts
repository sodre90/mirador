/** A tab that covers the canvas until it is closed; an app's is named after the app. */
export type AppTab = `app:${string}`;
/** A plugin's tab in the workspace, named after the plugin. */
export type PluginTab = `tab:${string}`;
export type CoveringTab = "changes" | "checklist" | "file" | AppTab | PluginTab | null;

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

/** The tab that shows: only while what sits behind it is still there, which may have closed or gone since it was opened. */
export const tabInFront = (tab: CoveringTab, there: TabsThere): CoveringTab => (tab && tabStillThere(tab, there) ? tab : null);

/**
 * The tab in front once the questions or edits that took the canvas are settled: one the user opened meanwhile stays,
 * or else the one in front before the first prompt came, if it's still there.
 */
export const tabAfterQuestions = (current: CoveringTab, beforeQuestions: CoveringTab, there: TabsThere): CoveringTab =>
  current ?? tabInFront(beforeQuestions, there);
