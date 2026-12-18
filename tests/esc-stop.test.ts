import { describe, expect, test } from "bun:test";
import { escapeAction } from "../web/esc-stop.ts";

const now = 10_000;

describe("what Esc does to a running turn", () => {
  test("right away stops on the first press", () => {
    expect(escapeAction("now", 0, now, false)).toBe("stop");
    expect(escapeAction("now", 0, now, true)).toBe("stop");
  });
  test("twice: the first press arms", () => {
    expect(escapeAction("twice", 0, now, false)).toBe("arm");
  });
  test("twice: a second press while armed stops", () => {
    expect(escapeAction("twice", now + 500, now, false)).toBe("stop");
  });
  test("twice: a press after the window ran out arms again", () => {
    expect(escapeAction("twice", now - 1, now, false)).toBe("arm");
    expect(escapeAction("twice", now, now, false)).toBe("arm");
  });
  test("twice: a held key never stops", () => {
    expect(escapeAction("twice", now + 500, now, true)).toBe("arm");
  });
  test("never ignores every press", () => {
    expect(escapeAction("never", 0, now, false)).toBe("ignore");
    expect(escapeAction("never", now + 500, now, false)).toBe("ignore");
    expect(escapeAction("never", now + 500, now, true)).toBe("ignore");
  });
});
