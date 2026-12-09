import { describe, expect, test } from "bun:test";
import {
  placeInEntries,
  positionInEntries,
  roomFindHome,
  roomMessageMatches,
  steppedInEntries,
  totalMatchCount,
  type OrderedFindEntry,
} from "../shared/room-find.ts";

describe("roomFindHome", () => {
  test("places top-level and shared-in-room messages in the room timeline, and unshared replies in their thread", () => {
    expect(roomFindHome({ threadId: null })).toEqual({ location: "room" });
    expect(roomFindHome({ threadId: "t1" })).toEqual({ location: "thread", threadId: "t1" });
    expect(roomFindHome({ threadId: "t1", sharedInRoom: false })).toEqual({ location: "thread", threadId: "t1" });
    expect(roomFindHome({ threadId: "t1", sharedInRoom: true })).toEqual({ location: "room" });
  });
});

describe("roomMessageMatches", () => {
  test("counts matches in message text and optional ending text, respecting case sensitivity", () => {
    expect(roomMessageMatches({ text: "Needle and needle" }, "needle")).toBe(2);
    expect(roomMessageMatches({ text: "Needle and needle" }, "needle", { caseSensitive: true })).toBe(1);
    expect(roomMessageMatches({ text: "" }, "stopped", { caseSensitive: false }, "Stopped")).toBe(1);
    expect(roomMessageMatches({ text: "Stopped here" }, "stopped", { caseSensitive: false }, "Stopped")).toBe(2);
    expect(roomMessageMatches({ text: "" }, "needle")).toBe(0);
    expect(roomMessageMatches({ text: "needle" }, "")).toBe(0);
  });
});

describe("ordered find entries", () => {
  const entries: OrderedFindEntry[] = [
    { key: "m1", order: 1, count: 1 },
    { key: "m3", order: 3, count: 2 },
    { key: "pending:m3:builder", order: 3.5, count: 1 },
    { key: "m5", order: 5, count: 1 },
  ];

  test("starts at the newest match and tallies total and 1-based positions", () => {
    expect(totalMatchCount(entries)).toBe(5);
    const newest = placeInEntries(entries, null)!;
    expect(newest).toEqual({ key: "m5", order: 5, occurrence: 0 });
    expect(positionInEntries(entries, newest)).toBe(5);
    expect(placeInEntries([], null)).toBeNull();
  });

  test("steps older and newer across occurrences, entries and fractional pending turns, wrapping at ends", () => {
    const start = placeInEntries(entries, null)!;
    const step1 = steppedInEntries(entries, start, -1);
    expect(step1).toEqual({ key: "pending:m3:builder", order: 3.5, occurrence: 0 });
    expect(positionInEntries(entries, step1)).toBe(4);

    const step2 = steppedInEntries(entries, step1, -1);
    expect(step2).toEqual({ key: "m3", order: 3, occurrence: 1 });
    expect(positionInEntries(entries, step2)).toBe(3);

    const step3 = steppedInEntries(entries, step2, -1);
    expect(step3).toEqual({ key: "m3", order: 3, occurrence: 0 });
    expect(positionInEntries(entries, step3)).toBe(2);

    const step4 = steppedInEntries(entries, step3, -1);
    expect(step4).toEqual({ key: "m1", order: 1, occurrence: 0 });
    expect(positionInEntries(entries, step4)).toBe(1);

    const wrappedOldest = steppedInEntries(entries, step4, -1);
    expect(wrappedOldest).toEqual({ key: "m5", order: 5, occurrence: 0 });

    const wrappedNewest = steppedInEntries(entries, wrappedOldest, 1);
    expect(wrappedNewest).toEqual({ key: "m1", order: 1, occurrence: 0 });
  });

  test("clamps occurrence when an entry's match count shrinks and falls back to an earlier entry when removed", () => {
    const shrunk: OrderedFindEntry[] = [
      { key: "m1", order: 1, count: 1 },
      { key: "m3", order: 3, count: 1 },
    ];
    expect(placeInEntries(shrunk, { key: "m3", order: 3, occurrence: 1 })).toEqual({ key: "m3", order: 3, occurrence: 0 });

    const withoutM3: OrderedFindEntry[] = [
      { key: "m1", order: 1, count: 1 },
      { key: "m5", order: 5, count: 1 },
    ];
    expect(placeInEntries(withoutM3, { key: "m3", order: 3, occurrence: 0 })).toEqual({ key: "m1", order: 1, occurrence: 0 });
    expect(placeInEntries([{ key: "m5", order: 5, count: 2 }], { key: "m3", order: 3, occurrence: 0 })).toEqual({ key: "m5", order: 5, occurrence: 0 });
  });
});
