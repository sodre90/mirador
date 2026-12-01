import { useEffect, useRef, type Dispatch } from "react";
import type { Workspace } from "../shared/model.ts";
import { startConversationIn } from "./actions.ts";
import { connection, type ConnectionStatus } from "./connection.ts";
import type { AppAction, PluginTabState } from "./state.ts";
import { onConversationToStart } from "./tab-handoffs.ts";
import type { WorkspacePluginTab } from "./WorkspaceTabView.tsx";

/** The shown workspace's plugin tabs follow their host code: now, after each reconnect, and on every change. */
export function useWorkspaceTabsSubscribed(status: ConnectionStatus, workspaceId: string | undefined, pluginsWithTabs: number) {
  useEffect(() => {
    if (status === "open" && workspaceId && pluginsWithTabs > 0) connection.send({ type: "plugin-tab.subscribe", workspaceId });
  }, [status, workspaceId, pluginsWithTabs]);
}

/** The shown room's enabled plugin tabs follow their host code: now, after each reconnect, and whenever plugins are enabled. */
export function useRoomTabsSubscribed(status: ConnectionStatus, roomId: string | undefined, enabledRoomTabs: number, mayView = true) {
  useEffect(() => {
    if (status === "open" && roomId && enabledRoomTabs > 0 && mayView) connection.send({ type: "room-tab.subscribe", roomId });
  }, [status, roomId, enabledRoomTabs, mayView]);
}

/** The plugins' tabs a room gets: only those enabled in the room whose host code said to show. */
export const tabsOfRoom = (
  titles: Record<string, string>,
  roomPlugins: readonly string[],
  states: Record<string, PluginTabState> | undefined,
): WorkspacePluginTab[] =>
  Object.entries(titles).flatMap(([plugin, title]) => {
    if (!roomPlugins.includes(plugin)) return [];
    const tab = states?.[plugin];
    return tab?.shown ? [{ plugin, title, state: tab.state, problem: tab.problem }] : [];
  });

/** A plugin's tab starts a conversation in its workspace, which then shows, as one the user started would. */
export function useConversationsStartedFromTabs(workspaces: Workspace[], dispatch: Dispatch<AppAction>) {
  const latest = useRef(workspaces);
  latest.current = workspaces;
  useEffect(
    () =>
      onConversationToStart(({ workspaceId, prompt }) => {
        const workspace = latest.current.find(({ id }) => id === workspaceId);
        if (!workspace || workspace.defaultLaunch.profileId === null) return false;
        startConversationIn(workspace, dispatch, prompt);
        return true;
      }),
    [dispatch],
  );
}
