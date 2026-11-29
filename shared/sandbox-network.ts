import type { SandboxOwner } from "./sandbox.ts";

/**
 * Why a sandbox's web proxy refused a connection: the place isn't among those its owner listed while its network is
 * closed, it is nowhere the sandbox reaches, or it did not answer.
 */
export type ConnectionRefusal = "closed" | "not-for-it" | "not-reached";

/** The refusals a place its owner lists lifts, which they are asked about while its connections wait. */
export type AskableRefusal = Extract<ConnectionRefusal, "closed" | "not-for-it">;

/**
 * A place a sandbox's connection was refused, which its owner is asked to let the sandbox reach: one for each place a
 * conversation of the sandbox asked for, or an agent brought into its room, that all their connections there wait on.
 */
export interface NetworkQuestion {
  id: string;
  owner: SandboxOwner;
  conversationId: string | null;
  broughtAgent: string | null;
  /** The place Allow lists for the sandbox: the name asked for, or an address of the owner's networks it has. */
  place: string;
  /** Where its first connection asked to go. */
  host: string;
  port: number;
  method: string;
  refusal: AskableRefusal;
  askedAt: number;
  /** Until when its connections wait for an answer; after that they are refused at once while it waits on. */
  heldUntil: number;
}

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

/** The connections a turn made to one place with one outcome, as its line lists them. */
export interface PlaceReached {
  host: string;
  port: number;
  /** The method of the latest of them: CONNECT for a tunnel. */
  method: string;
  refused: ConnectionRefusal | null;
  /** The place its owner may list for the sandbox to reach it, of the latest that had one. */
  placeToList: string | null;
  count: number;
  /** How many of them are still open. */
  open: number;
  sent: number;
  received: number;
  /** When the latest of them started. */
  lastAt: number;
}

/** What a turn reached through the sandbox's web proxy, by the time it started. */
export interface TurnNetwork {
  turnStart: number;
  places: PlaceReached[];
}

const newerOf = (a: SandboxConnection, b: SandboxConnection) => a.startedAt > b.startedAt || (a.startedAt === b.startedAt && a.id > b.id);

const placeKey = ({ host, port, method, refused }: SandboxConnection) => JSON.stringify([host, port, method === "CONNECT", refused]);

const placeOf = (reached: SandboxConnection[]): PlaceReached => {
  const latest = reached.reduce((latest, connection) => (newerOf(connection, latest) ? connection : latest));
  const latestListing = reached
    .filter(({ placeToList }) => placeToList !== null)
    .reduce<SandboxConnection | null>((latest, connection) => (latest === null || newerOf(connection, latest) ? connection : latest), null);
  return {
    host: latest.host,
    port: latest.port,
    method: latest.method,
    refused: latest.refused,
    placeToList: latestListing?.placeToList ?? null,
    count: reached.length,
    open: reached.filter(({ refused, endedAt }) => refused === null && endedAt === null).length,
    sent: reached.reduce((sum, { sent }) => sum + sent, 0),
    received: reached.reduce((sum, { received }) => sum + received, 0),
    lastAt: latest.startedAt,
  };
};

const placesOf = (reached: SandboxConnection[]): PlaceReached[] =>
  [...Map.groupBy(reached, placeKey).values()]
    .map(placeOf)
    .sort((a, b) => Number(a.refused === null) - Number(b.refused === null) || b.count - a.count || a.host.localeCompare(b.host) || a.port - b.port);

/** The last of the turns, earliest first, that began by then. */
const turnStartOf = (starts: number[], startedAt: number) => starts.findLast((start) => start <= startedAt);

/** What each turn reached, by when the turns began: each connection is the turn's that began last by the time it started, and none before the first is any's. */
export function turnsReached(connections: SandboxConnection[], turnStarts: number[]): TurnNetwork[] {
  const starts = turnStarts.toSorted((a, b) => a - b);
  const ofTurns = Map.groupBy(
    connections.filter(({ startedAt }) => turnStartOf(starts, startedAt) !== undefined),
    ({ startedAt }) => turnStartOf(starts, startedAt)!,
  );
  return [...ofTurns.entries()].toSorted(([a], [b]) => a - b).map(([turnStart, reached]) => ({ turnStart, places: placesOf(reached) }));
}
