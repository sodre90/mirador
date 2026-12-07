import { describe, expect, test } from "bun:test";
import { firstDayOfWeek, localDateKey, monthDays } from "../web/month-days.ts";

describe("month days", () => {
  test("a month's page is six weeks from the week holding its 1st, on the locale's first weekday", () => {
    const mondays = monthDays(2026, 11, 1);
    expect(mondays).toHaveLength(42);
    expect(localDateKey(mondays[0]!)).toBe("2026-11-30");
    expect(localDateKey(mondays[1]!)).toBe("2026-12-01");
    expect(localDateKey(mondays[41]!)).toBe("2027-01-10");

    const sundays = monthDays(2026, 11, 7);
    expect(localDateKey(sundays[0]!)).toBe("2026-11-29");
    expect(sundays[0]!.getDay()).toBe(0);
  });

  test("a month starting on the week's first day leads with it", () => {
    expect(localDateKey(monthDays(2027, 1, 1)[0]!)).toBe("2027-02-01");
    expect(localDateKey(monthDays(2026, 10, 7)[0]!)).toBe("2026-11-01");
  });

  test("weeks start on Sunday in the US and Monday in Hungary", () => {
    expect(firstDayOfWeek("en-US")).toBe(7);
    expect(firstDayOfWeek("hu-HU")).toBe(1);
  });
});
