import type { ConversationSpend } from "../shared/canvas-plugins.ts";
import { endsTurnWithSpend, type StoredEvent, type TurnUsage } from "../shared/model.ts";
import type { RoomUsage, Spend } from "../shared/room-usage.ts";
import { personIdBehind, type RoomMessage } from "../shared/rooms.ts";

type Cost = NonNullable<Spend["cost"]>;

/** Where an agent's cost comes from: its own reports, $0 for a free/local model, or a plugin's real figures (e.g. LiteLLM). */
export type AgentCostSource = { kind: "agent" } | { kind: "free" } | { kind: "plugin"; spend: ConversationSpend };

/** An agent of the room and the events of its conversation there that tell its turns: the messages it was sent, and what ended each turn. */
export interface AgentInRoom {
  profileId: string;
  events: StoredEvent[];
  costSource?: AgentCostSource;
}

export const EVENTS_OF_TURNS = ["user-message", "turn-end", "error"] as const;

/** How far outside a turn's [startedAt, endedAt] a plugin request's timestamp may still match it (clock skew, gateway log timing). */
const ENTRY_TURN_TOLERANCE_MS = 120_000;

/** One turn an agent of the room took: when it ran, what it took, and the person whose message it goes back to, if any. */
interface RoomTurn {
  profileId: string;
  personId: string | null;
  startedAt: number;
  endedAt: number;
  tokens: TurnUsage | null;
  cost: Cost | null;
}

const NO_TOKENS: TurnUsage = { inputTokens: 0, outputTokens: 0, cachedReadTokens: 0, cachedWriteTokens: 0 };
const NOTHING_SPENT: Spend = { turns: 0, tokens: NO_TOKENS, cost: null };
const ZERO_USD: Cost = { amount: 0, currency: "USD" };

/**
 * A turn's own cost: what the agent said its conversation cost by the turn's end, less what it said by the end of the
 * turn before. One that counts afresh, as an agent started again does, or in another currency, counts from nothing.
 */
function costOfTurn(before: Cost | undefined, soFar: Cost | undefined): Cost | null {
  if (!soFar) return null;
  if (!before || before.currency !== soFar.currency || soFar.amount < before.amount) return soFar;
  return { amount: soFar.amount - before.amount, currency: soFar.currency };
}

/** The person whose message a turn on the room message goes back to: its writer, or for an agent's answer, the writer of the message its chain began with (stopping at a brought agent's bringer). */
function personBehind(roomMessageId: string | undefined, messagesById: Map<string, RoomMessage>): string | null {
  const asked = roomMessageId === undefined ? undefined : messagesById.get(roomMessageId);
  return asked ? personIdBehind(asked, messagesById) : null;
}

const costAdded = (sum: Cost | null, cost: Cost | null): Cost | null => {
  if (!cost) return sum;
  if (!sum) return cost;
  return sum.currency === cost.currency ? { amount: sum.amount + cost.amount, currency: sum.currency } : sum;
};

const distanceToInterval = (at: number, start: number, end: number) => (at < start ? start - at : at > end ? at - end : 0);

/** Matches a billed request timestamp to the turn it ran during, allowing a small tolerance for clock skew. */
function turnForEntry(at: number, turns: RoomTurn[]): RoomTurn | null {
  let best: RoomTurn | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const turn of turns) {
    const start = Math.min(turn.startedAt, turn.endedAt);
    const end = Math.max(turn.startedAt, turn.endedAt);
    const distance = distanceToInterval(at, start, end);
    if (distance <= ENTRY_TURN_TOLERANCE_MS && distance < bestDistance) {
      best = turn;
      bestDistance = distance;
    }
  }
  return best;
}

/**
 * The agent's turns in the period, with costs from `costSource` (agent reports, $0 for free models, or plugin entries/total).
 * Any plugin spend in the period that doesn't align with a finished turn is returned as `extraCost` so agent and room totals stay exact.
 */
function agentTurnsInPeriod(
  { profileId, events, costSource = { kind: "agent" } }: AgentInRoom,
  messagesById: Map<string, RoomMessage>,
  since: number | null,
): { turns: RoomTurn[]; extraCost: Cost | null } {
  const allTurns: RoomTurn[] = [];
  let answering: string | undefined;
  let askedAt: number | undefined;
  let costSoFarBefore: Cost | undefined;
  for (const { at, event } of events) {
    if (event.type === "user-message") {
      answering = event.roomMessageId ?? answering;
      askedAt = at;
    }
    if (!endsTurnWithSpend(event)) continue;
    const cost = costSource.kind === "free" ? ZERO_USD : costSource.kind === "plugin" ? null : costOfTurn(costSoFarBefore, event.costSoFar);
    allTurns.push({
      profileId,
      personId: personBehind(answering, messagesById),
      startedAt: event.startedAt ?? askedAt ?? at,
      endedAt: at,
      tokens: event.usage ?? null,
      cost,
    });
    costSoFarBefore = event.costSoFar ?? costSoFarBefore;
    askedAt = undefined;
  }
  const turns = allTurns.filter(({ endedAt }) => since === null || endedAt >= since);
  if (costSource.kind !== "plugin") return { turns, extraCost: null };

  let extraCost: Cost | null = null;
  const { entries, total } = costSource.spend;
  if (entries !== undefined) {
    for (const entry of entries) {
      if (since !== null && entry.at < since) continue;
      const entryCost: Cost = { amount: entry.amount, currency: entry.currency };
      const turn = turnForEntry(entry.at, turns);
      if (turn) turn.cost = costAdded(turn.cost, entryCost);
      else extraCost = costAdded(extraCost, entryCost);
    }
  } else if (total !== undefined && (since === null || turns.length === allTurns.length)) {
    const people = new Set(turns.map(({ personId }) => personId).filter((id): id is string => id !== null));
    if (people.size === 1 && turns.length > 0 && turns.every(({ personId }) => personId !== null)) {
      turns[0]!.cost = costAdded(turns[0]!.cost, total);
    } else {
      extraCost = total;
    }
  }
  return { turns, extraCost };
}

const tokensAdded = (sum: TurnUsage, tokens: TurnUsage | null): TurnUsage => ({
  inputTokens: sum.inputTokens + (tokens?.inputTokens ?? 0),
  outputTokens: sum.outputTokens + (tokens?.outputTokens ?? 0),
  cachedReadTokens: sum.cachedReadTokens + (tokens?.cachedReadTokens ?? 0),
  cachedWriteTokens: sum.cachedWriteTokens + (tokens?.cachedWriteTokens ?? 0),
});

const spendOf = (turns: RoomTurn[], extraCost: Cost | null = null): Spend => {
  const base = turns.reduce(
    (spend, { tokens, cost }) => ({ turns: spend.turns + 1, tokens: tokensAdded(spend.tokens, tokens), cost: costAdded(spend.cost, cost) }),
    NOTHING_SPENT,
  );
  return extraCost ? { ...base, cost: costAdded(base.cost, extraCost) } : base;
};

const allTokens = ({ tokens }: Spend) => tokens.inputTokens + tokens.outputTokens + tokens.cachedReadTokens + tokens.cachedWriteTokens;

/**
 * What the room's agents took for the turns they ended since `since`: in all, by agent in the room's order, and by the
 * person behind each turn, the one who took most first. Turns no person's message is behind count in the first two alone.
 */
export function roomUsage(roomId: string, since: number | null, agents: AgentInRoom[], messages: RoomMessage[]): RoomUsage {
  const messagesById = new Map(messages.map((message) => [message.id, message]));
  const perAgent = agents.map((agent) => ({ profileId: agent.profileId, ...agentTurnsInPeriod(agent, messagesById, since) }));
  const turns = perAgent.flatMap((each) => each.turns);
  const extraCost = perAgent.reduce<Cost | null>((sum, each) => costAdded(sum, each.extraCost), null);
  const byPerson = Map.groupBy(
    turns.filter(({ personId }) => personId !== null),
    ({ personId }) => personId!,
  );
  return {
    roomId,
    since,
    total: spendOf(turns, extraCost),
    agents: perAgent.map(({ profileId, turns: theirs, extraCost: extra }) => ({ profileId, spend: spendOf(theirs, extra) })),
    people: [...byPerson].map(([personId, theirs]) => ({ personId, spend: spendOf(theirs) })).toSorted((a, b) => allTokens(b.spend) - allTokens(a.spend)),
  };
}
