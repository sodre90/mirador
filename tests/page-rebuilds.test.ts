import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";
import { PageRebuilds } from "../host/page-rebuilds.ts";

const SETTLE_MS = 1_000;

function rebuildsWith(hostRunsOlderCode: () => boolean) {
  let rebuilt = 0;
  const rebuilds = new PageRebuilds({ rebuild: () => rebuilt++, hostRunsOlderCode }, SETTLE_MS);
  return { rebuilds, rebuilt: () => rebuilt };
}

describe("PageRebuilds", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  test("a run of edits, as a pull writes its files one by one, builds the page once, after the last of them", () => {
    const { rebuilds, rebuilt } = rebuildsWith(() => false);
    rebuilds.edited("web/CodeText.tsx");
    jest.advanceTimersByTime(SETTLE_MS / 2);
    rebuilds.edited("web/code-navigation.ts");
    jest.advanceTimersByTime(SETTLE_MS - 1);
    expect(rebuilt()).toBe(0);
    jest.advanceTimersByTime(1);
    expect(rebuilt()).toBe(1);
  });

  test("once the host's own code changed in the same run, the page the running host goes with stays", () => {
    let hostRunsOlderCode = false;
    const { rebuilds, rebuilt } = rebuildsWith(() => hostRunsOlderCode);
    rebuilds.edited("web/Changes.tsx");
    hostRunsOlderCode = true;
    jest.advanceTimersByTime(SETTLE_MS);
    expect(rebuilt()).toBe(0);
    rebuilds.edited("web/App.tsx");
    jest.advanceTimersByTime(SETTLE_MS);
    expect(rebuilt()).toBe(0);
  });

  test("a stopped host builds no page, even if a late watch event arrives afterwards", () => {
    const { rebuilds, rebuilt } = rebuildsWith(() => false);
    rebuilds.edited("web/App.tsx");
    rebuilds.stop();
    rebuilds.edited("web/Changes.tsx");
    jest.advanceTimersByTime(SETTLE_MS * 2);
    expect(rebuilt()).toBe(0);
  });
});
