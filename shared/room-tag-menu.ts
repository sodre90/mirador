import type { TaggablePerson } from "./room-mentions.ts";

/** One agent offered by a room's @ tag menu, with enough ownership info to group and filter it. */
export interface TagMenuAgent<Agent> {
  agent: Agent;
  /** The full text inserted after @ (e.g. "Builder" or "Builder (Mia)"). */
  name: string;
  /** The agent's own name without any " (Bringer)" suffix. */
  baseName: string;
  /** The room owner's id (for room agents) or the bringer's id (for brought agents), if known. */
  ownerId: string | null;
  /** The owner's or bringer's display name, if set (used for group labels and filtering). */
  ownerName: string | null;
  /** Whether a member brought this agent from their own Mirador rather than it belonging to the room. */
  isBrought: boolean;
  /** Whether the viewer owns or brought this agent. */
  isYours: boolean;
}

export type TagMenuEntry<Agent> = { agent: TagMenuAgent<Agent> } | { person: TaggablePerson };

export type TagMenuGroupKind =
  | { kind: "your-agents" }
  | { kind: "room-agents"; ownerName: string | null }
  | { kind: "person-agents"; ownerId: string; ownerName: string }
  | { kind: "people" };

export interface TagMenuGroup<Agent> {
  key: string;
  group: TagMenuGroupKind;
  items: TagMenuEntry<Agent>[];
}

/**
 * How well a candidate matches a lowercase query; smaller ranks first, null means no match.
 * 0: name (or agent's base name) starts with query
 * 1: name (or agent's base name) contains query
 * 2: owner name starts with query
 * 3: owner name or full tag name (including bringer) contains query
 */
function matchRank<Agent>(entry: TagMenuEntry<Agent>, lowerQuery: string): number | null {
  if (lowerQuery === "") return 0;
  if ("person" in entry) {
    const name = entry.person.name.toLowerCase();
    if (name.startsWith(lowerQuery)) return 0;
    if (name.includes(lowerQuery)) return 1;
    return null;
  }
  const base = entry.agent.baseName.toLowerCase();
  if (base.startsWith(lowerQuery)) return 0;
  if (base.includes(lowerQuery)) return 1;
  const owner = entry.agent.ownerName?.toLowerCase() ?? "";
  if (owner && owner.startsWith(lowerQuery)) return 2;
  if ((owner && owner.includes(lowerQuery)) || entry.agent.name.toLowerCase().includes(lowerQuery)) return 3;
  return null;
}

/**
 * Groups and filters the room's agents and people for the @ tag menu:
 * - agents are grouped by owner (your agents first, then the room owner's, then other members' alphabetically),
 *   followed by people;
 * - a non-empty query matches name prefixes, name substrings, and owner names, ranking closer matches first.
 */
export function roomTagMenuGroups<Agent>(agents: readonly TagMenuAgent<Agent>[], people: readonly TaggablePerson[], query: string): TagMenuGroup<Agent>[] {
  const lowerQuery = query.toLowerCase();
  const yourAgents: { entry: TagMenuEntry<Agent>; rank: number }[] = [];
  const roomAgents: { entry: TagMenuEntry<Agent>; rank: number }[] = [];
  let roomOwnerName: string | null = null;
  const byBringer = new Map<string, { ownerId: string; ownerName: string; items: { entry: TagMenuEntry<Agent>; rank: number }[] }>();

  for (const agent of agents) {
    if (!agent.isBrought && !agent.isYours && agent.ownerName && roomOwnerName === null) roomOwnerName = agent.ownerName;
    const entry: TagMenuEntry<Agent> = { agent };
    const rank = matchRank(entry, lowerQuery);
    if (rank === null) continue;
    if (agent.isYours) {
      yourAgents.push({ entry, rank });
    } else if (!agent.isBrought) {
      roomAgents.push({ entry, rank });
    } else {
      const ownerId = agent.ownerId ?? agent.ownerName ?? "";
      const ownerName = agent.ownerName ?? "";
      const bucket = byBringer.get(ownerId) ?? { ownerId, ownerName, items: [] };
      bucket.items.push({ entry, rank });
      byBringer.set(ownerId, bucket);
    }
  }

  const matchedPeople: { entry: TagMenuEntry<Agent>; rank: number }[] = [];
  for (const person of people) {
    const entry: TagMenuEntry<Agent> = { person };
    const rank = matchRank(entry, lowerQuery);
    if (rank !== null) matchedPeople.push({ entry, rank });
  }

  const rankedGroups: { key: string; group: TagMenuGroupKind; bestRank: number; order: number; items: TagMenuEntry<Agent>[] }[] = [];
  const pushGroup = (key: string, group: TagMenuGroupKind, order: number, items: { entry: TagMenuEntry<Agent>; rank: number }[]) => {
    if (items.length === 0) return;
    const sorted = items.toSorted((a, b) => a.rank - b.rank);
    rankedGroups.push({ key, group, bestRank: sorted[0]!.rank, order, items: sorted.map(({ entry }) => entry) });
  };

  pushGroup("your-agents", { kind: "your-agents" }, 0, yourAgents);
  pushGroup("room-agents", { kind: "room-agents", ownerName: roomOwnerName }, 1, roomAgents);
  const bringers = [...byBringer.values()].toSorted((a, b) => a.ownerName.localeCompare(b.ownerName, undefined, { sensitivity: "base" }));
  bringers.forEach((bucket, index) => {
    pushGroup(`person:${bucket.ownerId}`, { kind: "person-agents", ownerId: bucket.ownerId, ownerName: bucket.ownerName }, 2 + index * 0.0001, bucket.items);
  });
  pushGroup("people", { kind: "people" }, 3, matchedPeople);

  return rankedGroups
    .toSorted((a, b) => (a.bestRank !== b.bestRank ? a.bestRank - b.bestRank : a.order - b.order))
    .map(({ key, group, items }) => ({ key, group, items }));
}
