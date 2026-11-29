import { expect, test } from "bun:test";
import { en } from "../web/i18n/en/index.ts";
import { sandboxReachText } from "../web/sandbox-reach-text.ts";

test("approvers are told what commands in the room's sandbox reach: its network, the places its owner listed besides, or those places alone while it is closed", () => {
  expect(sandboxReachText({ sandboxNetwork: null, sandboxAlsoReaches: false })).toBe("");
  expect(sandboxReachText({ sandboxNetwork: "closed", sandboxAlsoReaches: false })).toBe("Commands in the room's sandbox reach no network.");
  expect(sandboxReachText({ sandboxNetwork: "closed", sandboxAlsoReaches: true })).toBe("Commands in the room's sandbox reach only places the room's owner listed.");
  expect(sandboxReachText({ sandboxNetwork: "internet", sandboxAlsoReaches: true })).toBe(`${en.rooms.sandboxReaches.internet} They also reach places the room's owner listed.`);
  expect(sandboxReachText({ sandboxNetwork: "everything", sandboxAlsoReaches: false })).toBe(en.rooms.sandboxReaches.everything);
});
