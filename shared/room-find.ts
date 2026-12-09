import { ignoringCase, matchCount, type MatchOptions } from "./find.ts";
import { shownInRoom, type RoomMessage } from "./rooms.ts";

/** One searchable entry (a message or an agent's active turn) in chronological order. */
export interface OrderedFindEntry {
  key: string;
  order: number;
  count: number;
}

/** A single match by its entry's key, chronological order and zero-based occurrence within that entry. */
export interface OrderedFindPlace {
  key: string;
  order: number;
  occurrence: number;
}

/** Where a room message is shown for find: in the main timeline when shown there, otherwise inside its thread. */
export type RoomFindHome = { location: "room" } | { location: "thread"; threadId: string };

export const roomFindHome = (message: Pick<RoomMessage, "threadId" | "sharedInRoom">): RoomFindHome =>
  shownInRoom(message) || message.threadId === null ? { location: "room" } : { location: "thread", threadId: message.threadId };

/** How often an unrendered room message (in a closed thread) matches the query. */
export function roomMessageMatches(message: Pick<RoomMessage, "text">, query: string, options = ignoringCase, ending?: string | null): number {
  const source = ending ? (message.text ? `${message.text}\n${ending}` : ending) : message.text;
  return source ? matchCount(source, query, options) : 0;
}

const lastIn = ({ key, order, count }: OrderedFindEntry): OrderedFindPlace => ({ key, order, occurrence: count - 1 });

/**
 * The match at the wanted place, else the one before it when the entry rendered fewer matches or disappeared, else the
 * first; with no place wanted, the newest.
 */
export function placeInEntries(entries: readonly OrderedFindEntry[], wanted: OrderedFindPlace | null): OrderedFindPlace | null {
  if (entries.length === 0) return null;
  if (!wanted) return lastIn(entries.at(-1)!);
  const holder = entries.find(({ key }) => key === wanted.key);
  if (holder) return wanted.occurrence < holder.count ? { ...wanted, order: holder.order } : lastIn(holder);
  const before = entries.findLast(({ order }) => order < wanted.order);
  return before ? lastIn(before) : { key: entries[0]!.key, order: entries[0]!.order, occurrence: 0 };
}

export const totalMatchCount = (entries: readonly OrderedFindEntry[]) => entries.reduce((sum, { count }) => sum + count, 0);

export function positionInEntries(entries: readonly OrderedFindEntry[], place: OrderedFindPlace): number {
  const index = entries.findIndex(({ key }) => key === place.key);
  if (index === -1) return 0;
  return entries.slice(0, index).reduce((before, { count }) => before + count, 0) + place.occurrence + 1;
}

export function steppedInEntries(entries: readonly OrderedFindEntry[], place: OrderedFindPlace, direction: 1 | -1): OrderedFindPlace {
  const index = entries.findIndex(({ key }) => key === place.key);
  const occurrence = place.occurrence + direction;
  if (occurrence >= 0 && occurrence < entries[index]!.count) return { ...place, occurrence };
  const next = entries[(index + direction + entries.length) % entries.length]!;
  return direction === 1 ? { key: next.key, order: next.order, occurrence: 0 } : lastIn(next);
}
