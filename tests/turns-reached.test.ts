import { describe, expect, test } from "bun:test";
import { turnsReached, type SandboxConnection } from "../shared/sandbox-network.ts";

const connection = (id: number, startedAt: number, fields: Partial<SandboxConnection> = {}): SandboxConnection => ({
  id, conversationId: "c1", broughtAgent: null, startedAt, endedAt: startedAt + 1, method: "CONNECT", host: "a.test", port: 443, path: null,
  address: "192.0.2.1", refused: null, placeToList: null, sent: 1, received: 2, ...fields,
});

describe("what each turn reached", () => {
  test("counts and sums one place's connections in a turn, and the open ones", () => {
    const reached = turnsReached([connection(1, 10), connection(2, 20), connection(3, 30, { endedAt: null })], [5]);
    expect(reached).toEqual([
      { turnStart: 5, places: [{ host: "a.test", port: 443, method: "CONNECT", refused: null, placeToList: null, count: 3, open: 1, sent: 3, received: 6, lastAt: 30 }] },
    ]);
  });

  test("a connection belongs to the last turn that started by then, and none before the first", () => {
    const reached = turnsReached([connection(1, 1), connection(2, 10), connection(3, 25)], [20, 5]);
    expect(reached).toEqual([
      { turnStart: 5, places: [{ host: "a.test", port: 443, method: "CONNECT", refused: null, placeToList: null, count: 1, open: 0, sent: 1, received: 2, lastAt: 10 }] },
      { turnStart: 20, places: [{ host: "a.test", port: 443, method: "CONNECT", refused: null, placeToList: null, count: 1, open: 0, sent: 1, received: 2, lastAt: 25 }] },
    ]);
  });

  test("the same place refused and let through are two groups, refused first, then by count", () => {
    const reached = turnsReached(
      [
        connection(1, 10),
        connection(2, 11),
        connection(3, 12, { host: "b.test" }),
        connection(4, 13, { host: "b.test" }),
        connection(5, 14, { host: "b.test" }),
        connection(6, 15, { host: "c.test", refused: "closed", placeToList: "c.test", address: null }),
      ],
      [5],
    );
    expect(reached.map(({ places }) => places.map(({ host }) => host))).toEqual([["c.test", "b.test", "a.test"]]);
  });

  test("a GET and a POST to one http place are one group, a tunnel to it another", () => {
    const reached = turnsReached(
      [connection(1, 10, { method: "GET", port: 80 }), connection(2, 20, { method: "POST", port: 80 }), connection(3, 30, { method: "CONNECT", port: 80 })],
      [5],
    );
    expect(reached.map(({ places }) => places.map(({ method, count }) => [method, count]))).toEqual([[["POST", 2], ["CONNECT", 1]]]);
  });

  test("leaves the turn starts it is given as they were", () => {
    const starts = [20, 5];
    turnsReached([connection(1, 10)], starts);
    expect(starts).toEqual([20, 5]);
  });

  test("no connections are no turn", () => {
    expect(turnsReached([], [5])).toEqual([]);
  });
});
