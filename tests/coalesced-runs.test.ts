import { expect, test } from "bun:test";
import { CoalescedRuns } from "../host/coalesced-runs.ts";

/** Work whose runs each wait to be finished by hand, answering with their number in the order they started. */
function heldWork() {
  const finishers: (() => void)[] = [];
  let started = 0;
  const work = () => {
    const run = ++started;
    return new Promise<number>((resolve) => finishers.push(() => resolve(run)));
  };
  const finishNext = async () => {
    finishers.shift()!();
    await Bun.sleep(0);
  };
  return { work, finishNext, startedRuns: () => started };
}

test("calls made while a run is at work share one more run, started once it ends", async () => {
  const runs = new CoalescedRuns<number>();
  const { work, finishNext, startedRuns } = heldWork();
  const first = runs.run("c1 turn", work);
  const second = runs.run("c1 turn", work);
  const third = runs.run("c1 turn", work);
  expect(startedRuns()).toBe(1);

  await finishNext();
  expect(await first).toBe(1);
  expect(startedRuns()).toBe(2);
  await finishNext();
  expect(await second).toBe(2);
  expect(await third).toBe(2);
  expect(startedRuns()).toBe(2);
});

test("a call after the runs ended starts a run of its own", async () => {
  const runs = new CoalescedRuns<number>();
  const { work, finishNext, startedRuns } = heldWork();
  const first = runs.run("c1 turn", work);
  await finishNext();
  await first;
  const later = runs.run("c1 turn", work);
  expect(startedRuns()).toBe(2);
  await finishNext();
  expect(await later).toBe(2);
});

test("keys run apart", async () => {
  const runs = new CoalescedRuns<number>();
  const { work, startedRuns } = heldWork();
  runs.run("c1 turn", work);
  runs.run("c1 session", work);
  runs.run("c2 turn", work);
  expect(startedRuns()).toBe(3);
});

test("a run that fails fails only its own callers, and the queued run still goes", async () => {
  const runs = new CoalescedRuns<string>();
  let calls = 0;
  const work = async () => {
    calls++;
    await Bun.sleep(1);
    if (calls === 1) throw new Error("git failed");
    return "listed";
  };
  const failing = runs.run("c1 turn", work);
  const queued = runs.run("c1 turn", work);
  await expect(failing).rejects.toThrow("git failed");
  expect(await queued).toBe("listed");
  expect(calls).toBe(2);
});

test("a run that never ends holds calls back only for the longest wait, then they share a run of their own", async () => {
  const runs = new CoalescedRuns<string>(20);
  let started = 0;
  let finishSecond = () => {};
  const work = () => {
    const run = ++started;
    if (run === 1) return new Promise<string>(() => {});
    if (run === 2) return new Promise<string>((resolve) => (finishSecond = () => resolve("second")));
    return Promise.resolve("third");
  };
  runs.run("c1 turn", work);
  const waiting = runs.run("c1 turn", work);
  expect(started).toBe(1);
  await Bun.sleep(40);
  expect(started).toBe(2);

  const meanwhile = runs.run("c1 turn", work);
  expect(started).toBe(2);
  finishSecond();
  expect(await waiting).toBe("second");
  expect(await meanwhile).toBe("third");
});
