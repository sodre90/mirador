import { useEffect, useRef, type Dispatch } from "react";
import type { Conversation, Profile, Workspace } from "../shared/model.ts";
import { startConversationIn } from "./actions.ts";
import { connection, type ConnectionStatus } from "./connection.ts";
import type { AppAction, PluginTabState } from "./state.ts";
import { onConversationToStart, onWorkspaceToOpen } from "./tab-handoffs.ts";
import { setGroupFolded, setWorkspaceFolded } from "./workspace-groups.ts";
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

/** Most recently active top-level conversation in `workspaceId`. */
export function latestConversationIn(conversations: Conversation[], workspaceId: string): Conversation | undefined {
  return conversations
    .filter((c) => c.workspaceId === workspaceId && !c.roomId && !c.startedBy && !c.sideChatOf && !c.broughtIntoRoom)
    .sort((a, b) => Math.max(b.lastMessageAt ?? 0, b.lastReplyAt ?? 0, b.updatedAt, b.createdAt) - Math.max(a.lastMessageAt ?? 0, a.lastReplyAt ?? 0, a.updatedAt, a.createdAt))[0];
}

/** Creates (or returns an existing) workspace for `path` on the host. */
export async function ensureWorkspaceAtPath(path: string, profileId: string | null): Promise<Workspace> {
  const { workspace, problem } = await connection.sendAndAwait(
    (requestId) => ({ type: "workspace.create", requestId, path, profileId }),
    (message, requestId) => (message.type === "workspace.created" && message.requestId === requestId ? message : undefined),
  );
  if (problem !== null || !workspace) throw new Error(problem ?? "Could not open workspace.");
  return workspace;
}

/** Opens (adding if new) a folder as a Mirador workspace and jumps to its latest conversation or starts a fresh one. */
export async function openWorkspaceInApp(
  path: string,
  { workspaces, conversations, profiles, currentWorkspaceId }: { workspaces: Workspace[]; conversations: Conversation[]; profiles: Profile[]; currentWorkspaceId: string | null },
  dispatch: Dispatch<AppAction>,
) {
  const current = currentWorkspaceId ? workspaces.find(({ id }) => id === currentWorkspaceId) : undefined;
  const defaultProfileId = current?.defaultLaunch.profileId ?? profiles[0]?.id ?? null;
  const workspace = await ensureWorkspaceAtPath(path, defaultProfileId);
  setWorkspaceFolded(workspace.id, false);
  if (workspace.groupId) setGroupFolded(workspace.groupId, false);
  const existing = latestConversationIn(conversations, workspace.id);
  if (existing) {
    dispatch({ type: "select", conversationId: existing.id });
    return;
  }
  startConversationIn(workspace, dispatch);
}

/** A plugin's view opens a folder as a Mirador workspace, adding it if needed and switching to it. */
export function useWorkspacesOpenedFromPlugins(
  workspaces: Workspace[],
  conversations: Conversation[],
  profiles: Profile[],
  currentWorkspaceId: string | null,
  dispatch: Dispatch<AppAction>,
) {
  const latest = useRef({ workspaces, conversations, profiles, currentWorkspaceId });
  latest.current = { workspaces, conversations, profiles, currentWorkspaceId };
  useEffect(
    () => onWorkspaceToOpen(({ path }) => openWorkspaceInApp(path, latest.current, dispatch)),
    [dispatch],
  );
}
