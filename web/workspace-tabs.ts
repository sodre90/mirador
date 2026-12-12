import { useEffect, useRef, type Dispatch } from "react";
import type { Conversation, Profile, Workspace, WorkspaceGroup } from "../shared/model.ts";
import { randomId } from "../shared/random-id.ts";
import { startConversationIn } from "./actions.ts";
import { connection, type ConnectionStatus } from "./connection.ts";
import type { AppAction, PluginTabState } from "./state.ts";
import { onConversationToStart, onWorkspaceToOpen } from "./tab-handoffs.ts";
import { setGroupFolded, setWorkspaceFolded } from "./workspace-groups.ts";
import type { WorkspacePluginTab } from "./WorkspaceTabView.tsx";

const PLUGIN_WORKSPACE_CHANNEL = "mirador-plugin-open-workspace";
const PLUGIN_WORKSPACE_HANDOFF_TIMEOUT_MS = 1_500;

interface PluginWorkspaceChannelRequest {
  kind: "open-workspace";
  requestId: string;
  path: string;
}

interface PluginWorkspaceChannelReply {
  kind: "open-workspace-result";
  requestId: string;
  ok: boolean;
  error?: string;
}

export interface WorkspaceOpenState {
  workspaces: Workspace[];
  workspaceGroups: WorkspaceGroup[];
  conversations: Conversation[];
  profiles: Profile[];
  currentWorkspaceId: string | null;
}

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
    .filter((c) => c.workspaceId === workspaceId && !c.roomId && !c.startedBy && !c.sideChatOf && !c.broughtIntoRoom && !c.pluginFold)
    .sort((a, b) => Math.max(b.lastMessageAt ?? 0, b.lastReplyAt ?? 0, b.updatedAt, b.createdAt) - Math.max(a.lastMessageAt ?? 0, a.lastReplyAt ?? 0, a.updatedAt, a.createdAt))[0];
}

/** Ensures an existing folder on disk is registered as a workspace on the host without creating missing directories. */
export async function ensureWorkspaceAtPath(path: string, profileId: string | null): Promise<Workspace> {
  const { workspace, problem } = await connection.sendAndAwait(
    (requestId) => ({ type: "workspace.create", requestId, path, profileId, existingOnly: true }),
    (message, requestId) => (message.type === "workspace.created" && message.requestId === requestId ? message : undefined),
  );
  if (problem !== null || !workspace) throw new Error(problem ?? "Could not open workspace.");
  return workspace;
}

/** Unfolds `workspace` and every enclosing group up to the root so it is visible in the sidebar. */
export function unfoldWorkspaceAndAncestors(workspace: Pick<Workspace, "id" | "groupId">, workspaceGroups: readonly WorkspaceGroup[]) {
  setWorkspaceFolded(workspace.id, false);
  const byId = new Map(workspaceGroups.map((group) => [group.id, group]));
  const seen = new Set<string>();
  let groupId = workspace.groupId;
  while (groupId && !seen.has(groupId)) {
    seen.add(groupId);
    setGroupFolded(groupId, false);
    groupId = byId.get(groupId)?.parentId ?? null;
  }
}

/** Opens (adding if new) an existing folder as a Mirador workspace and jumps to its latest conversation or starts a fresh one. */
export async function openWorkspaceInApp(
  path: string,
  readCurrent: () => WorkspaceOpenState,
  dispatch: Dispatch<AppAction>,
  { ensureWorkspace = ensureWorkspaceAtPath, leaveRemoteMachine }: { ensureWorkspace?: typeof ensureWorkspaceAtPath; leaveRemoteMachine?: () => void } = {},
) {
  const before = readCurrent();
  const current = before.currentWorkspaceId ? before.workspaces.find(({ id }) => id === before.currentWorkspaceId) : undefined;
  const defaultProfileId = current?.defaultLaunch.profileId ?? before.profiles[0]?.id ?? null;
  const workspace = await ensureWorkspace(path, defaultProfileId);
  if (workspace.forBroughtAgents) throw new Error("That folder is reserved for Mirador rooms.");
  const after = readCurrent();
  unfoldWorkspaceAndAncestors(workspace, after.workspaceGroups);
  leaveRemoteMachine?.();
  const existing = latestConversationIn(after.conversations, workspace.id);
  if (existing) {
    dispatch({ type: "select", conversationId: existing.id });
    return;
  }
  startConversationIn(workspace, dispatch);
}

/** Asks an open main browser tab on this origin to open `path`; resolves to `null` if no main tab answers. */
export function requestMainTabToOpenWorkspace(path: string, timeoutMs = PLUGIN_WORKSPACE_HANDOFF_TIMEOUT_MS): Promise<{ ok: boolean; error?: string } | null> {
  if (typeof BroadcastChannel === "undefined") return Promise.resolve(null);
  const channel = new BroadcastChannel(PLUGIN_WORKSPACE_CHANNEL);
  const requestId = randomId();
  return new Promise((resolve) => {
    const finish = (result: { ok: boolean; error?: string } | null) => {
      window.clearTimeout(timer);
      channel.close();
      resolve(result);
    };
    const timer = window.setTimeout(() => finish(null), timeoutMs);
    channel.addEventListener("message", (event: MessageEvent) => {
      const data = event.data as Partial<PluginWorkspaceChannelReply> | null;
      if (data?.kind === "open-workspace-result" && data.requestId === requestId && typeof data.ok === "boolean") {
        finish({ ok: data.ok, ...(typeof data.error === "string" ? { error: data.error } : {}) });
      }
    });
    channel.postMessage({ kind: "open-workspace", requestId, path } satisfies PluginWorkspaceChannelRequest);
  });
}

/** A plugin's view (inline or in a standalone browser plugin window) opens an existing folder as a Mirador workspace. */
export function useWorkspacesOpenedFromPlugins(
  readCurrent: () => WorkspaceOpenState,
  dispatch: Dispatch<AppAction>,
  leaveRemoteMachine: () => void,
) {
  const latest = useRef({ readCurrent, leaveRemoteMachine });
  latest.current = { readCurrent, leaveRemoteMachine };
  useEffect(() => {
    const open = (path: string) => openWorkspaceInApp(path, latest.current.readCurrent, dispatch, { leaveRemoteMachine: latest.current.leaveRemoteMachine });
    const stopLocal = onWorkspaceToOpen(({ path }) => open(path));
    if (typeof BroadcastChannel === "undefined") return stopLocal;
    const channel = new BroadcastChannel(PLUGIN_WORKSPACE_CHANNEL);
    const onMessage = (event: MessageEvent) => {
      const data = event.data as Partial<PluginWorkspaceChannelRequest> | null;
      if (data?.kind !== "open-workspace" || typeof data.requestId !== "string" || typeof data.path !== "string") return;
      const { requestId, path } = data;
      void open(path).then(
        () => channel.postMessage({ kind: "open-workspace-result", requestId, ok: true } satisfies PluginWorkspaceChannelReply),
        (error) =>
          channel.postMessage({
            kind: "open-workspace-result",
            requestId,
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          } satisfies PluginWorkspaceChannelReply),
      );
    };
    channel.addEventListener("message", onMessage);
    return () => {
      stopLocal();
      channel.removeEventListener("message", onMessage);
      channel.close();
    };
  }, [dispatch]);
}
