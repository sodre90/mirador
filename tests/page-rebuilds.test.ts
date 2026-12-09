import { describe, expect, test } from "bun:test";
import { PageRebuilds } from "../host/page-rebuilds.ts";

const SETTLE_MS = 30;

function rebuildsWith(hostRunsOlderCode: () => boolean) {
  let rebuilt = 0;
  const rebuilds = new PageRebuilds({ rebuild: () => rebuilt++, hostRunsOlderCode }, SETTLE_MS);
  return { rebuilds, rebuilt: () => rebuilt };
}

describe("PageRebuilds", () => {
  test("a run of edits, as a pull writes its files one by one, builds the page once, after the last of them", async () => {
    const { rebuilds, rebuilt } = rebuildsWith(() => false);
    rebuilds.edited("web/CodeText.tsx");
    await Bun.sleep(SETTLE_MS / 2);
    rebuilds.edited("web/code-navigation.ts");
    await Bun.sleep(SETTLE_MS / 2);
    expect(rebuilt()).toBe(0);
    await Bun.sleep(SETTLE_MS * 2);
    expect(rebuilt()).toBe(1);
  });

  test("once the host's own code changed in the same run, the page the running host goes with stays", async () => {
    let hostRunsOlderCode = false;
    const { rebuilds, rebuilt } = rebuildsWith(() => hostRunsOlderCode);
    rebuilds.edited("web/Changes.tsx");
    hostRunsOlderCode = true;
    await Bun.sleep(SETTLE_MS * 2);
    expect(rebuilt()).toBe(0);
    rebuilds.edited("web/App.tsx");
    await Bun.sleep(SETTLE_MS * 2);
    expect(rebuilt()).toBe(0);
  });

  test("a stopped host builds no page", async () => {
    const { rebuilds, rebuilt } = rebuildsWith(() => false);
    rebuilds.edited("web/App.tsx");
    rebuilds.stop();
    await Bun.sleep(SETTLE_MS * 2);
    expect(rebuilt()).toBe(0);
  });
});
