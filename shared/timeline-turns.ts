import type { TimelineBlock } from "./timeline.ts";

/** A message or command sent to the agent, or a turn it began by itself, as when a job it waited for ended. */
const startsTurn = (block: TimelineBlock) =>
  block.kind === "user" || block.kind === "command" || ((block.kind === "agent" || block.kind === "thought" || block.kind === "info") && block.startsTurn === true);

/** When each turn began, earliest first. */
export const turnStarts = (timeline: TimelineBlock[]) => timeline.filter(startsTurn).map(({ at }) => at);

/**
 * Each turn's last block, by its key, with when the turn began: where what the turn did as a whole is shown. A turn that
 * so far has only its message ends at it; blocks before the first turn belong to none, or to the turn begun before them
 * where one is given, as in a room's thread, which draws the message that began it above them.
 */
export function turnEnds(timeline: TimelineBlock[], begunBefore?: number): Map<string, number> {
  const ends = new Map<string, number>();
  let turn: { start: number; lastKey: string | null } | null = begunBefore === undefined ? null : { start: begunBefore, lastKey: null };
  const endTurn = () => turn?.lastKey != null && ends.set(turn.lastKey, turn.start);
  for (const block of timeline) {
    if (startsTurn(block)) {
      endTurn();
      turn = { start: block.at, lastKey: block.key };
    } else if (turn) turn.lastKey = block.key;
  }
  endTurn();
  return ends;
}

/** The turn, by when it began, that was under way at the time: the last of those, earliest first, that began by then, else the first. */
export const turnUnderWayAt = (starts: number[], at: number) => starts.findLast((start) => start <= at) ?? starts[0];
