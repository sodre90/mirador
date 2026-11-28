import type { SandboxSetting } from "../shared/sandbox.ts";
import { imageInEffect } from "../shared/sandbox-file.ts";
import { workingThere } from "./RoomAgentSetup.tsx";
import type { AppState } from "./state.ts";

export type SandboxesState = Pick<AppState, "workspaces" | "rooms" | "conversations" | "roomConversations" | "sandboxImageFiles">;

/** Whether a change runs a sandbox on another image, by its own setting and the workspace it is of. */
type RunsOnAnother = (own: SandboxSetting, workspaceId: string) => boolean;

/**
 * The conversations with an agent's session in the sandboxes that are on and that a change runs on another image: a
 * workspace's own, and a room's agents at work, which start afresh as they go on. Brought agents' VMs are their bringers'.
 */
export function conversationsStartingAfresh(state: SandboxesState, runsOnAnother: RunsOnAnother) {
  const changed = (own: SandboxSetting, workspaceId: string) => own.on && runsOnAnother(own, workspaceId);
  const workspaces = new Set(state.workspaces.filter(({ id, sandbox }) => changed(sandbox, id)).map(({ id }) => id));
  const inWorkspaces = state.conversations.filter(
    ({ workspaceId, roomId, outsideSandbox, acpSessionId }) => workspaces.has(workspaceId) && roomId === undefined && !outsideSandbox && acpSessionId !== null,
  );
  const inRooms = state.rooms
    .filter(({ workspaceId, sandbox }) => changed(sandbox, workspaceId))
    .flatMap(({ agents }) => agents.filter((agent) => !agent.brought && workingThere(agent, state.roomConversations)));
  return inWorkspaces.length + inRooms.length;
}

const fileOf = (state: SandboxesState, workspaceId: string) => state.sandboxImageFiles.find((file) => file.workspaceId === workspaceId);

/** The conversations a new default base image in Settings starts afresh: those of the sandboxes whose image names none of its own. */
export const startingAfreshOnDefaultBaseImage = (state: SandboxesState) =>
  conversationsStartingAfresh(state, (own, workspaceId) => imageInEffect(own, fileOf(state, workspaceId)).baseImage === null);
