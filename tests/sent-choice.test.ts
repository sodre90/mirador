import { expect, test } from "bun:test";
import { nextPendingChange, shownChoice } from "../web/sent-choice.ts";

test("a control shows the choice sent while the host still keeps the value it was sent over, and the host's own once that changes", () => {
  expect(shownChoice(null, "ask-everything")).toBe("ask-everything");
  const sent = { value: "work-freely", over: "ask-everything" };
  expect(shownChoice(sent, "ask-everything")).toBe("work-freely");
  expect(shownChoice(sent, "work-freely")).toBe("work-freely");
  expect(shownChoice(sent, "read-only")).toBe("read-only");
});

test("a choice sent over no value yet stands in for it, and a null the host sends later is the host's own", () => {
  expect(shownChoice({ value: "opus", over: null }, null)).toBe("opus");
  expect(shownChoice<string | null>({ value: "opus", over: "haiku" }, null)).toBeNull();
});

test("an object choice stays shown when an unrelated host update sends a fresh copy of the unchanged value", () => {
  const sent = { value: { on: true, network: "none" }, over: { on: false, network: "none" } };
  expect(shownChoice(sent, { on: false, network: "none" })).toEqual({ on: true, network: "none" });
  expect(shownChoice(sent, { on: true, network: "none" })).toEqual({ on: true, network: "none" });
  expect(shownChoice(sent, { on: false, network: "full" })).toEqual({ on: false, network: "full" });
});

test("a pending confirmation updates while choices differ from saved and clears once they match saved again", () => {
  expect(nextPendingChange([], ["board"], false)).toEqual({ value: ["board"], narrows: false });
  expect(nextPendingChange([], ["board", "counter"], false)).toEqual({ value: ["board", "counter"], narrows: false });
  expect(nextPendingChange([], [], false)).toBeNull();
  expect(nextPendingChange(["board"], ["counter"], true)).toEqual({ value: ["counter"], narrows: true });
  expect(nextPendingChange(["board"], ["board"], false)).toBeNull();
});
