/**
 * Why a sandbox's web proxy refused a connection: the place isn't among those its owner listed while its network is
 * closed, it is nowhere the sandbox reaches, or it did not answer.
 */
export type ConnectionRefusal = "closed" | "not-for-it" | "not-reached";

/** A connection a sandbox's web proxy refused or let through, as its owner is shown it. */
export interface SandboxConnection {
  id: number;
  /** The conversation whose commands asked for it; null where none said, as a JVM's don't. */
  conversationId: string | null;
  /** The agent someone brought into the room whose calls asked for it; null for the sandbox's own agents. */
  broughtAgent: string | null;
  startedAt: number;
  /** When it ended: as it started for one refused, and null while one let through is open. */
  endedAt: number | null;
  /** CONNECT for a tunnel, else the method of the http:// request. */
  method: string;
  host: string;
  port: number;
  /** The path of an http:// request, without its query; null for a tunnel. */
  path: string | null;
  /** The address it went to; null for one refused. */
  address: string | null;
  refused: ConnectionRefusal | null;
  /** The place its owner may list for the sandbox to reach it, where listing one would. */
  placeToList: string | null;
  /** How many bytes went from the sandbox and to it, once it ended. */
  sent: number;
  received: number;
}
