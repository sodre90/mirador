import { expect, test } from "bun:test";
import { SelfUpdate, type PublishedBuild, type SelfUpdatePorts, type UpdateOffer, type Verdict } from "../desktop/src/core/self-update.ts";

const RUNNING = "0.5.0";
const RELEASE_060 = { kind: "release", version: "0.6.0", url: "https://github.com/getmirador/mirador/releases/tag/v0.6.0" } as const;

class World {
  published: PublishedBuild | null = { version: "0.6.0", hash: "hash060" };
  blockedBy: string | null = null;
  verdict: Verdict | Error = { kind: "trusted" };
  downloadFails = false;
  lookupFails = false;
  skipped = new Set<string>();
  lookups = 0;
  events: string[] = [];
  offers: (UpdateOffer | null)[] = [];
  notes: string[] = [];

  selfUpdate(retryUncheckedAfterMs?: number) {
    const world = this;
    const ports: SelfUpdatePorts = {
      currentVersion: RUNNING,
      published: async () => {
        world.lookups += 1;
        if (world.lookupFails) throw new Error("offline");
        return world.published;
      },
      blockedBy: () => world.blockedBy,
      async download({ hash }) {
        world.events.push(`download ${hash}`);
        if (world.downloadFails) throw new Error("offline");
      },
      verify: async ({ hash }) => {
        world.events.push(`check ${hash}`);
        if (world.verdict instanceof Error) throw world.verdict;
        return world.verdict;
      },
      discard: (hash) => world.events.push(`discard ${hash}`),
      skipped: { has: (hash) => world.skipped.has(hash), add: (hash) => void world.skipped.add(hash) },
      install: async () => void world.events.push("install"),
      note: (message) => void world.notes.push(message),
    };
    return new SelfUpdate(ports, (offer) => world.offers.push(offer), retryUncheckedAfterMs);
  }
}

test("a newer release is downloaded, checked and then offered, and says so while it downloads", async () => {
  const world = new World();
  const selfUpdate = world.selfUpdate();

  await selfUpdate.look();

  expect(world.events).toEqual(["download hash060", "check hash060"]);
  expect(world.offers).toEqual([
    { version: "0.6.0", hash: "hash060", stage: "downloading" },
    { version: "0.6.0", hash: "hash060", stage: "ready" },
  ]);
  expect(selfUpdate.offer).toEqual({ version: "0.6.0", hash: "hash060", stage: "ready" });
});

test("a check that cannot reach the latest release keeps the update it downloaded, ready to restart into", async () => {
  const world = new World();
  const selfUpdate = world.selfUpdate();
  await selfUpdate.look();

  world.lookupFails = true;
  await selfUpdate.look();

  expect(selfUpdate.offer).toEqual({ version: "0.6.0", hash: "hash060", stage: "ready" });
  expect(world.offers.at(-1)).toEqual({ version: "0.6.0", hash: "hash060", stage: "ready" });
  expect(world.events).toEqual(["download hash060", "check hash060"]);
});

test("only a newer version is offered: the latest release may be older, or this version built again", async () => {
  for (const version of ["0.4.9", RUNNING]) {
    const world = new World();
    world.published = { version, hash: "other" };
    const selfUpdate = world.selfUpdate();

    await selfUpdate.look();

    expect(world.events).toEqual([]);
    expect(selfUpdate.offer).toBeNull();
  }
});

test("a download whose signature fails is deleted, never fetched again, told as one the app cannot install, and logged with why", async () => {
  const world = new World();
  world.verdict = { kind: "refused", why: "it is signed by team OTHER, not P8NM5HKXRJ" };
  const selfUpdate = world.selfUpdate();

  await selfUpdate.look();
  await selfUpdate.look();

  expect(world.events).toEqual(["download hash060", "check hash060", "discard hash060"]);
  expect(world.skipped.has("hash060")).toBe(true);
  expect(selfUpdate.offer).toEqual({ version: "0.6.0", hash: "hash060", stage: "blocked", blockedBy: "Mirador could not install it" });
  expect(world.notes).toEqual(["Mirador refused the update to 0.6.0 (hash060): it is signed by team OTHER, not P8NM5HKXRJ"]);
});

test("a check that could not finish skips nothing, offers nothing, logs why, and the next look fetches and checks it again", async () => {
  for (const failure of [{ kind: "unchecked", why: "tar could not list its files: stdout maxBuffer length exceeded" } as const, new Error("ENOSPC: no space left on device")]) {
    const world = new World();
    world.verdict = failure;
    const selfUpdate = world.selfUpdate();

    await selfUpdate.look();

    expect(world.events).toEqual(["download hash060", "check hash060", "discard hash060"]);
    expect(world.skipped.size).toBe(0);
    expect(selfUpdate.offer).toBeNull();
    expect(world.notes).toEqual([`Mirador could not check the update to 0.6.0 (hash060), and checks it again at the next look: ${failure instanceof Error ? failure.message : failure.why}`]);

    world.verdict = { kind: "trusted" };
    await selfUpdate.look();

    expect(world.events.slice(3)).toEqual(["download hash060", "check hash060"]);
    expect(selfUpdate.offer).toEqual({ version: "0.6.0", hash: "hash060", stage: "ready" });
  }
});

test("a check that could not finish right before installing keeps the ready offer, explains why, and installs once the check succeeds", async () => {
  const world = new World();
  const selfUpdate = world.selfUpdate();
  await selfUpdate.look();

  world.verdict = { kind: "unchecked", why: "codesign timed out" };
  expect(await selfUpdate.install()).toEqual({ kind: "unchecked", why: "codesign timed out" });

  expect(world.events).toEqual(["download hash060", "check hash060", "check hash060"]);
  expect(world.skipped.size).toBe(0);
  expect(selfUpdate.offer).toEqual({ version: "0.6.0", hash: "hash060", stage: "ready" });
  expect(world.notes).toEqual(["Mirador could not check the update to 0.6.0 (hash060) before installing: codesign timed out"]);

  world.verdict = { kind: "trusted" };
  expect(await selfUpdate.install()).toEqual({ kind: "installed" });
  expect(world.events).toEqual(["download hash060", "check hash060", "check hash060", "check hash060", "install"]);
});

test("after a check could not finish right before installing, the next look fetches and checks the download afresh", async () => {
  const world = new World();
  const selfUpdate = world.selfUpdate();
  await selfUpdate.look();

  world.verdict = { kind: "unchecked", why: "the download is gone" };
  await selfUpdate.install();

  world.verdict = { kind: "trusted" };
  await selfUpdate.look();

  expect(world.events).toEqual(["download hash060", "check hash060", "check hash060", "discard hash060", "download hash060", "check hash060"]);
  expect(selfUpdate.offer).toEqual({ version: "0.6.0", hash: "hash060", stage: "ready" });
});

test("repeated unchecked verdicts stop fast retries after the backoff cap so a persistent failure cannot download forever", async () => {
  const world = new World();
  world.verdict = { kind: "unchecked", why: "disk full" };
  const selfUpdate = world.selfUpdate(5);
  selfUpdate.start();
  try {
    const firstLookAndEveryRetry = 1 + 3;
    const deadline = Date.now() + 10_000;
    while (world.lookups < firstLookAndEveryRetry && Date.now() < deadline) await Bun.sleep(5);
    expect(world.lookups).toBe(firstLookAndEveryRetry);
    await Bun.sleep(100);
    expect(world.lookups).toBe(firstLookAndEveryRetry);
  } finally {
    selfUpdate.stop();
  }
}, 15_000);

test("install serializes with concurrent looks so a background look cannot discard the prepared update mid-install", async () => {
  const world = new World();
  let releaseVerify!: () => void;
  let verifyCount = 0;
  const selfUpdate = new SelfUpdate(
    {
      currentVersion: "0.5.0",
      published: async () => world.published,
      blockedBy: () => null,
      download: async ({ hash }) => void world.events.push(`download ${hash}`),
      verify: async ({ hash }) => {
        world.events.push(`check ${hash}`);
        verifyCount += 1;
        if (verifyCount === 2) await new Promise<void>((resolve) => (releaseVerify = resolve));
        return { kind: "trusted" };
      },
      discard: (hash) => void world.events.push(`discard ${hash}`),
      skipped: world.skipped,
      install: async () => void world.events.push("install"),
      note: (message) => world.notes.push(message),
    },
    (offer) => world.offers.push(offer),
  );
  await selfUpdate.look();

  const installing = selfUpdate.install();
  const concurrentLook = selfUpdate.look();
  await Bun.sleep(10);
  expect(world.events).toEqual(["download hash060", "check hash060", "check hash060"]);

  releaseVerify();
  expect(await installing).toEqual({ kind: "installed" });
  await concurrentLook;
  expect(world.events).toEqual(["download hash060", "check hash060", "check hash060", "install"]);
});

test("a check that could not finish schedules another look sooner while running", async () => {
  const world = new World();
  world.verdict = { kind: "unchecked", why: "tar failed" };
  const selfUpdate = world.selfUpdate(30);
  selfUpdate.start();
  try {
    const waitUntil = async (condition: () => boolean) => {
      const deadline = Date.now() + 2_000;
      while (!condition()) {
        if (Date.now() > deadline) throw new Error("timed out waiting for retry");
        await Bun.sleep(5);
      }
    };
    await waitUntil(() => world.notes.length > 0);
    expect(selfUpdate.offer).toBeNull();

    world.verdict = { kind: "trusted" };
    await waitUntil(() => selfUpdate.offer?.stage === "ready");
    expect(selfUpdate.offer).toEqual({ version: "0.6.0", hash: "hash060", stage: "ready" });
  } finally {
    selfUpdate.stop();
  }
});

test("where the app cannot replace itself, it says why and downloads nothing", async () => {
  const world = new World();
  world.blockedBy = "move Mirador to Applications to update it";
  const selfUpdate = world.selfUpdate();

  await selfUpdate.look();

  expect(world.events).toEqual([]);
  expect(selfUpdate.offer).toEqual({ version: "0.6.0", hash: "hash060", stage: "blocked", blockedBy: "move Mirador to Applications to update it" });
  await selfUpdate.install();
  expect(world.events).toEqual([]);
});

test("once moved where it can replace itself, the next look downloads it", async () => {
  const world = new World();
  world.blockedBy = "move Mirador to Applications to update it";
  const selfUpdate = world.selfUpdate();
  await selfUpdate.look();

  world.blockedBy = null;
  await selfUpdate.look();

  expect(world.events).toEqual(["download hash060", "check hash060"]);
  expect(selfUpdate.offer?.stage).toBe("ready");
});

test("an update already offered is not downloaded again at the next look", async () => {
  const world = new World();
  const selfUpdate = world.selfUpdate();
  await selfUpdate.look();
  await selfUpdate.look();

  expect(world.events).toEqual(["download hash060", "check hash060"]);
  expect(world.offers).toHaveLength(2);
});

test("a failed download offers nothing, no longer says it downloads, logs why, and the next look tries again", async () => {
  const world = new World();
  world.downloadFails = true;
  const selfUpdate = world.selfUpdate();
  await selfUpdate.look();
  expect(world.offers).toEqual([{ version: "0.6.0", hash: "hash060", stage: "downloading" }, null]);
  expect(world.notes).toEqual(["Mirador could not download the update to 0.6.0: offline"]);

  world.downloadFails = false;
  await selfUpdate.look();
  expect(selfUpdate.offer?.version).toBe("0.6.0");
});

test("a build that failed to install is deleted, told as one the app cannot install, and skipped from then on", async () => {
  const world = new World();
  const selfUpdate = world.selfUpdate();
  await selfUpdate.look();

  selfUpdate.failedToInstall("hash060");
  await selfUpdate.look();

  expect(world.events).toEqual(["download hash060", "check hash060", "discard hash060"]);
  expect(selfUpdate.offer).toEqual({ version: "0.6.0", hash: "hash060", stage: "blocked", blockedBy: "Mirador could not install it" });
  await selfUpdate.install();
  expect(world.events.at(-1)).toBe("discard hash060");
});

test("installing restarts into the offered update, and only when there is one", async () => {
  const world = new World();
  world.published = null;
  const selfUpdate = world.selfUpdate();
  await selfUpdate.look();
  await selfUpdate.install();
  expect(world.events).toEqual([]);

  world.published = { version: "0.6.0", hash: "hash060" };
  await selfUpdate.look();
  await selfUpdate.install();
  expect(world.events.at(-1)).toBe("install");
});

test("a newer release the host found makes the app look, unless it is what the app has or is getting already", async () => {
  const world = new World();
  const selfUpdate = world.selfUpdate();

  await selfUpdate.lookFor(null);
  await selfUpdate.lookFor({ kind: "checkout", commits: 2, upstream: "origin/main", upstreamCommit: "abc" });
  expect(world.lookups).toBe(0);

  await selfUpdate.lookFor(RELEASE_060);
  expect(world.events).toEqual(["download hash060", "check hash060"]);
  expect(selfUpdate.offer?.stage).toBe("ready");

  await selfUpdate.lookFor(RELEASE_060);
  expect(world.lookups).toBe(1);
});

test("a release the app found but cannot install is not looked for again each time the host tells it", async () => {
  const world = new World();
  world.blockedBy = "move Mirador to Applications to update it";
  const selfUpdate = world.selfUpdate();
  await selfUpdate.look();

  await selfUpdate.lookFor(RELEASE_060);

  expect(world.lookups).toBe(1);
});
