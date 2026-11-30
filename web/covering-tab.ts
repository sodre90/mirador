import type { ShownFile } from "../shared/shown-file.ts";

/** A tab that covers the canvas until it is closed; an app's is named after the app. */
export type AppTab = `app:${string}`;
/** A plugin's tab in the workspace, named after the plugin. */
export type PluginTab = `tab:${string}`;
export type CoveringTab = "changes" | "checklist" | "file" | AppTab | PluginTab | null;

/** The tab that shows: a file's only while there is one, which may have gone since the canvas was left on it. */
export const tabInFront = (tab: CoveringTab, shownFile: ShownFile | undefined): CoveringTab => (tab === "file" && !shownFile ? null : tab);
