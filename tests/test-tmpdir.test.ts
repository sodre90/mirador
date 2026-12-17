import { expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { LAST_SWEEP, RUN_LIST } from "./test-tmpdir.ts";

const repoRoot = join(import.meta.dir, "..");

const leakingSpec = (name: string) => `
import { test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const topLevel = mkdtempSync(join(tmpdir(), "leaked-top-${name}-"));
writeFileSync(join(topLevel, "top.txt"), "hi");

test("leaves temp folders including a read-only one behind", () => {
  const plain = mkdtempSync(join(tmpdir(), "leaked-plain-${name}-"));
  writeFileSync(join(plain, "data.txt"), "hello");
  const locked = mkdtempSync(join(tmpdir(), "leaked-locked-${name}-"));
  mkdirSync(join(locked, "nested"));
  writeFileSync(join(locked, "nested", "secret.txt"), "stay");
  chmodSync(join(locked, "nested"), 0o500);
  chmodSync(locked, 0o500);
});
`;

/** Writes into its run's folder once the run has removed it, as a program a test started can. */
const lateWriter = `
const { existsSync, mkdirSync } = require("node:fs");
const { join } = require("node:path");
const runFolder = process.env.TMPDIR;
const giveUpAt = Date.now() + 10_000;
const writeOnceRemoved = () =>
  existsSync(runFolder) && Date.now() < giveUpAt ? setTimeout(writeOnceRemoved, 50) : mkdirSync(join(runFolder, "late", "inside"), { recursive: true });
writeOnceRemoved();
`;

const lateWritingSpec = (lateWriterPath: string) => `
import { test } from "bun:test";
import { spawn } from "node:child_process";

test("starts a program that writes into the run's folder after the run removed it", () => {
  spawn(process.execPath, [${JSON.stringify(lateWriterPath)}], { env: process.env, stdio: "ignore", detached: true }).unref();
});
`;

const passingSpec = `
import { test } from "bun:test";

test("passes", () => {});
`;

/** What runs left in a temp folder besides the list of their own folders. */
const leftIn = (temp: string) => readdirSync(temp).filter((name) => name !== RUN_LIST);

const bunTestIn = (temp: string, ...args: string[]) =>
  Bun.spawnSync([process.execPath, "test", ...args], {
    cwd: repoRoot,
    env: { ...process.env, TMPDIR: temp, TEMP: temp, TMP: temp },
    stdout: "pipe",
    stderr: "pipe",
  });

function makeWritable(folder: string) {
  try {
    chmodSync(folder, 0o700);
  } catch {}
  try {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      if (entry.isDirectory()) makeWritable(join(folder, entry.name));
    }
  } catch {}
}

test("bun test removes every temp folder its tests left behind in TMPDIR, both sequentially and in parallel", () => {
  const outerTemp = mkdtempSync(join(tmpdir(), "outer-temp-"));
  const scratchTestDir = mkdtempSync(join(tmpdir(), "leaking-specs-"));
  try {
    writeFileSync(join(scratchTestDir, "a.test.ts"), leakingSpec("a"));
    writeFileSync(join(scratchTestDir, "b.test.ts"), leakingSpec("b"));

    for (const extraArgs of [[], ["--parallel"]]) {
      const run = bunTestIn(outerTemp, ...extraArgs, scratchTestDir);
      expect(run.exitCode, run.stderr.toString()).toBe(0);
      expect(leftIn(outerTemp), `left in TMPDIR with args ${JSON.stringify(extraArgs)}`).toEqual([]);
    }
  } finally {
    makeWritable(outerTemp);
    rmSync(outerTemp, { recursive: true, force: true });
    rmSync(scratchTestDir, { recursive: true, force: true });
  }
});

test("a run's folder that a program it started wrote into after the run ended goes as a later run starts", async () => {
  const outerTemp = mkdtempSync(join(tmpdir(), "outer-temp-"));
  const scratchTestDir = mkdtempSync(join(tmpdir(), "late-writing-specs-"));
  try {
    const lateWriterPath = join(scratchTestDir, "late-writer.js");
    writeFileSync(lateWriterPath, lateWriter);
    writeFileSync(join(scratchTestDir, "late.test.ts"), lateWritingSpec(lateWriterPath));
    writeFileSync(join(scratchTestDir, "passing.test.ts"), passingSpec);

    const lateWriting = bunTestIn(outerTemp, join(scratchTestDir, "late.test.ts"));
    expect(lateWriting.exitCode, lateWriting.stderr.toString()).toBe(0);
    const writtenLate = async () => {
      for (const giveUpAt = Date.now() + 10_000; Date.now() < giveUpAt; await Bun.sleep(100)) {
        if (leftIn(outerTemp).some((runFolder) => existsSync(join(outerTemp, runFolder, "late", "inside")))) return true;
      }
      return false;
    };
    expect(await writtenLate()).toBe(true);

    const aMinuteAgo = new Date(Date.now() - 60_000);
    utimesSync(join(outerTemp, RUN_LIST, LAST_SWEEP), aMinuteAgo, aMinuteAgo);
    const next = bunTestIn(outerTemp, join(scratchTestDir, "passing.test.ts"));
    expect(next.exitCode, next.stderr.toString()).toBe(0);
    expect(leftIn(outerTemp)).toEqual([]);
  } finally {
    makeWritable(outerTemp);
    rmSync(outerTemp, { recursive: true, force: true });
    rmSync(scratchTestDir, { recursive: true, force: true });
  }
}, 30_000);

test("a run that starts keeps the folders of runs still going or still being listed, removes those of ended runs, and forgets runs long over", () => {
  const outerTemp = mkdtempSync(join(tmpdir(), "outer-temp-"));
  const scratchTestDir = mkdtempSync(join(tmpdir(), "sweep-specs-"));
  try {
    writeFileSync(join(scratchTestDir, "passing.test.ts"), passingSpec);
    const runList = join(outerTemp, RUN_LIST);
    mkdirSync(runList);
    const listedRun = (owner: string) => {
      const folder = mkdtempSync(join(outerTemp, "t-"));
      const entry = join(runList, basename(folder));
      writeFileSync(entry, owner);
      return { folder, entry };
    };
    const endedProcess = Bun.spawnSync([process.execPath, "-e", ""]).pid;
    const going = listedRun(`${process.pid}\n`);
    const beingListed = listedRun(String(endedProcess));
    const killed = listedRun(`${endedProcess}\n`);
    const longOver = listedRun("ended");
    const elevenMinutesAgo = new Date(Date.now() - 11 * 60_000);
    utimesSync(longOver.entry, elevenMinutesAgo, elevenMinutesAgo);

    const run = bunTestIn(outerTemp, join(scratchTestDir, "passing.test.ts"));
    expect(run.exitCode, run.stderr.toString()).toBe(0);

    expect(existsSync(going.folder)).toBe(true);
    expect(readFileSync(going.entry, "utf8")).toBe(`${process.pid}\n`);
    expect(existsSync(beingListed.folder)).toBe(true);
    expect(existsSync(killed.folder)).toBe(false);
    expect(readFileSync(killed.entry, "utf8")).toBe("ended");
    expect(existsSync(longOver.entry)).toBe(false);
  } finally {
    makeWritable(outerTemp);
    rmSync(outerTemp, { recursive: true, force: true });
    rmSync(scratchTestDir, { recursive: true, force: true });
  }
}, 30_000);
