import type { Conversation } from "../shared/model.ts";
import type { Room } from "../shared/rooms.ts";
import type { SandboxConnection } from "../shared/sandbox-network.ts";
import type { SandboxOwner } from "../shared/sandbox.ts";

/** Where a connection asked to go, with its port where that isn't the usual one: 443 for a tunnel, 80 for an http:// request. */
export function placeText({ host, port, method }: Pick<SandboxConnection, "host" | "port" | "method">) {
  if (port === (method === "CONNECT" ? 443 : 80)) return host;
  return host.includes(":") ? `[${host}]:${port}` : `${host}:${port}`;
}

/** Whose request a connection was, by name: a conversation's, or an agent's brought into the room; null where it is no longer there to name. */
export type AskerOf = (asked: Pick<SandboxConnection, "conversationId" | "broughtAgent">) => string | null;

/** Whose request each connection of a room's sandbox was: the room agent's whose conversation asked, or the brought agent's. */
export const roomAskerOf =
  ({ agents }: Pick<Room, "agents">, agentName: (profileId: string) => string): AskerOf =>
  ({ conversationId, broughtAgent }) => {
    if (broughtAgent !== null) return agents.find(({ profileId, brought }) => profileId === broughtAgent && brought)?.brought?.name ?? null;
    const agent = conversationId === null ? undefined : agents.find((each) => each.conversationId === conversationId);
    return agent ? agentName(agent.profileId) : null;
  };

/** Whose request each connection of a workspace's sandbox was: the conversation's that asked, by its title. */
export const workspaceAskerOf =
  (conversations: Pick<Conversation, "id" | "title">[]): AskerOf =>
  ({ conversationId }) =>
    conversations.find(({ id }) => id === conversationId)?.title ?? null;

/** Whether connections the host just wrote are of the sandbox, or of the one of its conversations. */
export const writtenOf = ({ owner, conversationIds }: { owner: SandboxOwner; conversationIds: string[] }, { kind, id }: SandboxOwner, conversationId: string | null) =>
  owner.kind === kind && owner.id === id && (conversationId === null || conversationIds.includes(conversationId));
