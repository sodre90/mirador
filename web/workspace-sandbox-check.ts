import { useEffect, useRef, useState } from "react";
import type { Profile, Workspace } from "../shared/model.ts";
import type { RoomAgent } from "../shared/rooms.ts";
import type { SandboxBlocker, WorkspaceSandboxCheck } from "../shared/sandbox.ts";
import { connection } from "./connection.ts";

interface CachedCheck {
  key: string | null;
  check: WorkspaceSandboxCheck;
}

const cached = new Map<string, CachedCheck>();
const inFlightByKey = new Map<string, Promise<WorkspaceSandboxCheck>>();
const freshInFlight = new Map<string, Promise<WorkspaceSandboxCheck>>();
const listeners = new Set<() => void>();

let connectionGeneration = 0;

connection.onStatus((status) => {
  if (status !== "open") return;
  connectionGeneration += 1;
  cached.clear();
  notify();
});

function notify() {
  for (const listener of listeners) listener();
}

/**
 * What the host's check of the workspace hangs on: its folder, sandbox switch, default profile, and every profile
 * (including name and sandbox sign-in), any of which may change what can start there.
 */
export function workspaceSandboxCheckKey(workspace: Workspace, profiles: Profile[]) {
  return JSON.stringify([
    connectionGeneration,
    workspace.path,
    workspace.sandbox.on,
    workspace.defaultLaunch.profileId,
    profiles.map(({ id, name, harness, environment, sandboxSignedIn }) => [id, name, harness, environment, sandboxSignedIn === true]),
  ]);
}

/** A Claude subscription profile without a sandbox sign-in, which the sandbox sign-in unblocks. */
export const isSubscriptionSandboxBlocker = (blocker: SandboxBlocker | null | undefined): boolean =>
  blocker?.kind === "agent-signs-in-elsewhere" && blocker.how === "subscription";

/** The room's own Claude Code profile a subscription blocker names, by its name, which a sandbox sign-in would let into the room's sandbox. */
export function roomProfileToSignIn(blocker: SandboxBlocker, room: { agents: Pick<RoomAgent, "profileId" | "brought">[] }, profiles: Profile[]): string | null {
  if (blocker.kind !== "agent-signs-in-elsewhere" || blocker.how !== "subscription") return null;
  const own = room.agents.filter(({ brought }) => !brought).map(({ profileId }) => profiles.find(({ id }) => id === profileId));
  return own.find((profile) => profile?.harness === "claude" && profile.name === blocker.agent)?.id ?? null;
}

function askHostForSandboxCheck(workspaceId: string): Promise<WorkspaceSandboxCheck> {
  return connection.sendAndAwait(
    (requestId) => ({ type: "workspace.check-sandbox", requestId, workspaceId }),
    (message, requestId) =>
      message.type === "workspace.sandbox-checked" && message.requestId === requestId
        ? { availability: message.availability, blockers: message.blockers, startsOn: message.startsOn, profilesThatRun: message.profilesThatRun }
        : undefined,
  );
}

/**
 * Asks the host fresh for the workspace's sandbox check (used before `+` starts a conversation and when opening sandbox
 * settings) and updates the shared cache so the sidebar row, settings dialog, and `+` all agree.
 */
export function checkWorkspaceSandboxFresh(workspaceId: string, key: string | null = null): Promise<WorkspaceSandboxCheck> {
  const existing = freshInFlight.get(workspaceId);
  if (existing) return existing;
  const pending = askHostForSandboxCheck(workspaceId)
    .then((check) => {
      cached.set(workspaceId, { key: key ?? cached.get(workspaceId)?.key ?? null, check });
      notify();
      return check;
    })
    .finally(() => {
      freshInFlight.delete(workspaceId);
    });
  freshInFlight.set(workspaceId, pending);
  return pending;
}

function checkWorkspaceSandboxForKey(workspaceId: string, key: string): Promise<WorkspaceSandboxCheck> {
  const inflightKey = `${workspaceId}\0${key}`;
  const existing = inFlightByKey.get(inflightKey);
  if (existing) return existing;
  const pending = askHostForSandboxCheck(workspaceId)
    .then((check) => {
      cached.set(workspaceId, { key, check });
      notify();
      return check;
    })
    .finally(() => {
      inFlightByKey.delete(inflightKey);
    });
  inFlightByKey.set(inflightKey, pending);
  return pending;
}

/**
 * The host's sandbox check for `workspace`, asked again whenever the workspace's folder, sandbox switch, default
 * profile or any profile changes (or when the host reconnects). Shared across the sidebar row, sandbox settings and `+`.
 */
export function useWorkspaceSandboxCheck(
  workspace: Workspace,
  profiles: Profile[],
  { enabled = true, freshOnMount = false }: { enabled?: boolean; freshOnMount?: boolean } = {},
): WorkspaceSandboxCheck | null {
  const [, setVersion] = useState(0);
  const [connected, setConnected] = useState(() => connection.status === "open");

  useEffect(() => {
    const onChange = () => setVersion((count) => count + 1);
    listeners.add(onChange);
    const stopStatus = connection.onStatus((status) => setConnected(status === "open"));
    return () => {
      listeners.delete(onChange);
      stopStatus();
    };
  }, []);

  const key = enabled ? workspaceSandboxCheckKey(workspace, profiles) : null;
  const refreshedFor = useRef<string | null>(null);

  useEffect(() => {
    if (!enabled || !connected || key === null) return;
    if (freshOnMount && refreshedFor.current !== workspace.id) {
      refreshedFor.current = workspace.id;
      void checkWorkspaceSandboxFresh(workspace.id, key).catch(() => {});
      return;
    }
    if (cached.get(workspace.id)?.key === key) return;
    void checkWorkspaceSandboxForKey(workspace.id, key).catch(() => {});
  }, [workspace.id, enabled, connected, freshOnMount, key]);

  if (!enabled) return null;
  return cached.get(workspace.id)?.check ?? null;
}
