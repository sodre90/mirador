import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claimSingleInstance, sendUrlToRunningInstance } from "../desktop/src/core/single-instance.ts";

const directory = mkdtempSync(join(tmpdir(), "mirador-instance-"));
afterAll(() => rmSync(directory, { recursive: true, force: true }));

async function waitUntil(ready: () => boolean, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (!ready() && Date.now() < deadline) await Bun.sleep(10);
}

test("a second launch reaches the first, which opens its window, and the socket is free again once released", async () => {
  const socketPath = join(directory, "desktop-4600.sock");
  let launchedAgain = 0;
  const first = await claimSingleInstance(socketPath, () => launchedAgain++);
  expect(first).not.toBeNull();

  expect(await claimSingleInstance(socketPath, () => {})).toBeNull();
  await waitUntil(() => launchedAgain === 1);
  expect(launchedAgain).toBe(1);

  first!.release();
  const next = await claimSingleInstance(socketPath, () => {});
  expect(next).not.toBeNull();
  next!.release();
});

test("a socket left behind by an app that crashed does not block the next launch", async () => {
  const socketPath = join(directory, "stale.sock");
  await Bun.write(socketPath, "");
  const lock = await claimSingleInstance(socketPath, () => {});
  expect(lock).not.toBeNull();
  lock!.release();
});

test("of two launches at the same moment, exactly one gets the socket and the other one quits", async () => {
  const socketPath = join(directory, "race.sock");
  const claims = await Promise.all([claimSingleInstance(socketPath, () => {}), claimSingleInstance(socketPath, () => {})]);
  const winners = claims.filter((claim) => claim !== null);
  expect(winners).toHaveLength(1);
  expect(await claimSingleInstance(socketPath, () => {})).toBeNull();
  winners[0]!.release();
});

test("sending a URL over the socket delivers it to the running instance without triggering a bare relaunch", async () => {
  const socketPath = join(directory, "open-url.sock");
  let launchedAgain = 0;
  const opened: string[] = [];
  const lock = await claimSingleInstance(
    socketPath,
    () => launchedAgain++,
    (url) => opened.push(url),
  );
  expect(lock).not.toBeNull();

  const invite = "mirador://room-invite/ROOM-ABCD-EFGH-JKLM?tunnel=abc123";
  expect(await sendUrlToRunningInstance(socketPath, invite)).toBe(true);
  await waitUntil(() => opened.length > 0);
  expect(opened).toEqual([invite]);
  expect(launchedAgain).toBe(0);

  lock!.release();
  expect(await sendUrlToRunningInstance(socketPath, invite)).toBe(false);
});
