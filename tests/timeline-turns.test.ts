import { describe, expect, test } from "bun:test";
import type { TimelineBlock } from "../shared/timeline.ts";
import { turnEnds, turnStarts, turnUnderWayAt } from "../shared/timeline-turns.ts";

const user = (key: string, at: number): TimelineBlock => ({ kind: "user", key, at, text: "do it" });
const agent = (key: string, at: number, startsTurn?: true): TimelineBlock => ({ kind: "agent", key, at, text: "done", ...(startsTurn && { startsTurn }) });
const notice = (key: string, at: number): TimelineBlock => ({ kind: "info", key, at, text: "note" });

describe("a conversation's turns", () => {
  test("each end at their last block, with when they began, the latest too", () => {
    const timeline = [user("u1", 10), agent("a1", 11), notice("n1", 12), user("u2", 20), agent("a2", 21)];
    expect(turnEnds(timeline)).toEqual(new Map([["n1", 10], ["a2", 20]]));
    expect(turnStarts(timeline)).toEqual([10, 20]);
  });

  test("one that so far has only its message ends at it", () => {
    expect(turnEnds([user("u1", 10), agent("a1", 11), user("u2", 20)])).toEqual(new Map([["a1", 10], ["u2", 20]]));
  });

  test("begin with a turn the agent began by itself too, and blocks before the first belong to none", () => {
    const timeline = [notice("n0", 1), user("u1", 10), agent("a1", 11), agent("a2", 30, true), notice("n2", 31)];
    expect(turnEnds(timeline)).toEqual(new Map([["a1", 10], ["n2", 30]]));
    expect(turnStarts(timeline)).toEqual([10, 30]);
  });

  test("begun before the blocks drawn take those before the first that begins among them, and none while it has no block", () => {
    const timeline = [agent("a1", 11), notice("n1", 12), user("u2", 20), agent("a2", 21)];
    expect(turnEnds(timeline, 10)).toEqual(new Map([["n1", 10], ["a2", 20]]));
    expect(turnEnds([], 10)).toEqual(new Map());
  });

  test("are none before anything is sent", () => {
    expect(turnEnds([notice("n0", 1)])).toEqual(new Map());
    expect(turnEnds([])).toEqual(new Map());
  });

  test("under way at a time is the last begun by then, else the first, and none where there are none", () => {
    expect(turnUnderWayAt([10, 20, 30], 25)).toBe(20);
    expect(turnUnderWayAt([10, 20, 30], 30)).toBe(30);
    expect(turnUnderWayAt([10, 20, 30], 5)).toBe(10);
    expect(turnUnderWayAt([], 5)).toBeUndefined();
  });
});
