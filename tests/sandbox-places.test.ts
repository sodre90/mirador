import { describe, expect, test } from "bun:test";
import {
  ALSO_REACHES_MOST,
  alsoReachesIn,
  alsoReachesTextIn,
  isAddressListed,
  isNameListed,
  placeAllowedIn,
  placesAllowedOf,
  placeText,
} from "../shared/sandbox-places.ts";

const kept = (line: string) => {
  const place = placeAllowedIn(line);
  return place && placeText(place);
};

describe("a place a sandbox's owner lists", () => {
  test("is a name, every name under one, an address or a range of them, on any port or one, kept as written plainly", () => {
    const table: [string, string][] = [
      ["github.com", "github.com"],
      ["  GitHub.COM.  ", "github.com"],
      ["*.npmjs.org", "*.npmjs.org"],
      ["nas.lan:5432", "nas.lan:5432"],
      ["*.corp.example:443", "*.corp.example:443"],
      ["under_score.test", "under_score.test"],
      ["bücher.de", "xn--bcher-kva.de"],
      ["localhost-ish.dev", "localhost-ish.dev"],
      ["192.168.1.10", "192.168.1.10"],
      ["192.168.1.10:8080", "192.168.1.10:8080"],
      ["10.1.2.3/8", "10.0.0.0/8"],
      ["10.0.0.0/8:443", "10.0.0.0/8:443"],
      ["0.0.0.0/0", "0.0.0.0/0"],
      ["FD00:0:0::1", "fd00::1"],
      ["[fd00::1]:8080", "[fd00::1]:8080"],
      ["[fd00::1]", "fd00::1"],
      ["2a00:1450::/32", "2a00:1450::/32"],
      ["[2a00:1450::/32]:443", "[2a00:1450::/32]:443"],
      ["::ffff:1.2.3.4", "::ffff:102:304"],
    ];
    table.forEach(([line, text]) => expect([line, kept(line)]).toEqual([line, text]));
  });

  test("is nothing where the line names no place, or names one another way", () => {
    for (const line of [
      "",
      "   ",
      "https://github.com",
      "github.com/path",
      "user@github.com",
      "github.com:",
      "github.com:0",
      "github.com:65536",
      "github.com:4x",
      "a b.test",
      "*",
      "*.",
      "**.test",
      "a.*.test",
      "-a.test",
      "a-.test",
      "1.2.3",
      "256.1.1.1",
      "01.2.3.4",
      "1.2.3.4/33",
      "1.2.3.4/x",
      "1.2.3.4/8/8",
      "fd00::1/129",
      "fe80::1%en0",
      "[fd00::1",
      "fd00::1]:80",
      `${"a".repeat(64)}.test`,
      `${"a.".repeat(150)}test`,
    ])
      expect([line, placeAllowedIn(line)]).toEqual([line, null]);
  });
});

describe("the places a sandbox's owner writes, one a line", () => {
  test("are those named, once each, with the lines that name none, one never reached, or one past the most told", () => {
    const text = ["github.com", "", "nope nope", "github.com.", "127.0.0.1", "localhost:3000", "*.localhost", "::1", "fe80::1", "169.254.169.254", "2001:db8::1", "::ffff:7f00:1", "10.0.0.0/8"].join("\n");
    expect(alsoReachesTextIn(text)).toEqual({
      alsoReaches: ["github.com", "10.0.0.0/8"],
      problems: [
        { line: 3, written: "nope nope", problem: "not-a-place" },
        ...[5, 6, 7, 8, 9, 10, 11, 12].map((line) => ({ line, written: text.split("\n")[line - 1]!, problem: "never-reached" as const })),
      ],
    });
  });

  test("keep no more than the most, and tell the lines past it", () => {
    const lines = Array.from({ length: ALSO_REACHES_MOST + 2 }, (_, at) => `host${at}.test`);
    const { alsoReaches, problems } = alsoReachesTextIn(lines.join("\n"));
    expect(alsoReaches).toEqual(lines.slice(0, ALSO_REACHES_MOST));
    expect(problems.map(({ line, problem }) => [line, problem])).toEqual([
      [ALSO_REACHES_MOST + 1, "past-the-most"],
      [ALSO_REACHES_MOST + 2, "past-the-most"],
    ]);
  });

  test("as stored or sent are kept as written plainly, without what names nothing or a place never reached", () => {
    expect(alsoReachesIn(["GitHub.com", "github.com", 7, "127.0.0.1", "nope nope", "[fd00::1]:80", null])).toEqual(["github.com", "[fd00::1]:80"]);
    expect(alsoReachesIn("github.com")).toEqual([]);
    expect(alsoReachesIn(undefined)).toEqual([]);
    expect(alsoReachesIn(Array.from({ length: ALSO_REACHES_MOST + 5 }, (_, at) => `h${at}.test`))).toHaveLength(ALSO_REACHES_MOST);
  });
});

describe("whether a place asked for is listed", () => {
  const places = placesAllowedOf(["github.com", "*.npmjs.org", "nas.lan:5432", "192.168.1.0/24:8080", "fd00::/8", "1.2.3.4"]);

  test("goes by the name and port asked for, a name under one listed but not that one itself", () => {
    const table: [string, number, boolean][] = [
      ["github.com", 443, true],
      ["GITHUB.com.", 22, true],
      ["api.github.com", 443, false],
      ["registry.npmjs.org", 443, true],
      ["a.b.npmjs.org", 80, true],
      ["npmjs.org", 443, false],
      ["evilnpmjs.org", 443, false],
      ["nas.lan", 5432, true],
      ["nas.lan", 80, false],
      ["1.2.3.4", 443, false],
    ];
    table.forEach(([name, port, listed]) => expect([name, port, isNameListed(places, name, port)]).toEqual([name, port, listed]));
  });

  test("goes by the address and port, in any way an address is written", () => {
    const table: [string, number, boolean][] = [
      ["192.168.1.77", 8080, true],
      ["192.168.1.77", 80, false],
      ["192.168.2.1", 8080, false],
      ["fd00::1", 1, true],
      ["FD12:3456::0001", 443, true],
      ["fe80::1", 443, false],
      ["1.2.3.4", 1, true],
      ["::ffff:1.2.3.4", 443, false],
      ["github.com", 443, false],
    ];
    table.forEach(([address, port, listed]) => expect([address, port, isAddressListed(places, address, port)]).toEqual([address, port, listed]));
  });
});
