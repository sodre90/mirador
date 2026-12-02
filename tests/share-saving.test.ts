import { describe, expect, test } from "bun:test";
import { invitedInto, shareExpiresAfterSaving } from "../shared/shares.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = 1_000_000;

describe("saving a share", () => {
  test("keeps when it stops, until stopped too, while the owner picks no new lasting", () => {
    expect([shareExpiresAfterSaving(null, { expiresAt: null }, "7-days", NOW), shareExpiresAfterSaving(null, { expiresAt: 42 }, "7-days", NOW)]).toEqual([null, 42]);
  });

  test("lasts from now as the owner picks, or a new share as Settings say", () => {
    expect([shareExpiresAfterSaving("until-stopped", { expiresAt: 42 }, "7-days", NOW), shareExpiresAfterSaving(null, undefined, "7-days", NOW)]).toEqual([null, NOW + 7 * DAY_MS]);
  });
});

describe("an invite", () => {
  const asked = { role: "approver" as const, letsIn: "after-ok" as const };

  test("into a share lets its people in at once, only to read it", () => {
    expect(invitedInto({ shares: { conversationId: "c1", visibility: "steps", expiresAt: null } }, asked)).toEqual({ role: "guest", letsIn: "at-once" });
  });

  test("into an ordinary room lets them in as asked", () => {
    expect([invitedInto({}, asked), invitedInto(undefined, asked)]).toEqual([asked, asked]);
  });
});
