import { afterAll } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

/**
 * Gives every `bun test` process a short temp folder of its own and removes it once its tests end, so unit tests and
 * the child processes they spawn never leave `mkdtemp` folders behind in `$TMPDIR`.
 */
const systemTemp = tmpdir();
const runRoot = mkdtempSync(join(systemTemp, "t-"));
process.env.TMPDIR = runRoot;
if (process.platform === "win32") {
  process.env.TEMP = runRoot;
  process.env.TMP = runRoot;
}

/**
 * A program a test started can write into the run's folder after the run removed it, as a real codex app-server does
 * for half a minute after its agent stopped. So each run's folder is listed here under the process it belongs to, and
 * a run that starts removes the folders of runs that ended, again and again until their late writes are long over. A
 * parallel run starts a process for each file, so only one start in a while goes through the list.
 */
export const RUN_LIST = "mirador-test-runs";
export const LAST_SWEEP = ".last-sweep";
const runList = join(systemTemp, RUN_LIST);
const runEntry = join(runList, basename(runRoot));
const lastSweep = join(runList, LAST_SWEEP);
const RUN_FOLDER_NAME = /^t-[A-Za-z0-9]{6}$/;
const ENDED = "ended";
const LATE_WRITES_OVER_AFTER_MS = 10 * 60_000;
const SWEEP_EVERY_MS = 30_000;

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

function removeFolder(folder: string) {
  try {
    rmSync(folder, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  } catch {
    makeWritable(folder);
    try {
      rmSync(folder, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    } catch {}
  }
}

const isRunning = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
};

/** An entry still being written lacks the newline its process id ends with, and counts as a run under way. */
const hasEnded = (owner: string) => owner === ENDED || (/^\d+\n$/.test(owner) && !isRunning(Number(owner)));

const sweptLately = () => {
  try {
    return Date.now() - statSync(lastSweep).mtimeMs < SWEEP_EVERY_MS;
  } catch {
    return false;
  }
};

function removeFoldersOfEndedRuns() {
  writeFileSync(lastSweep, String(Date.now()));
  for (const name of readdirSync(runList)) {
    const entry = join(runList, name);
    if (entry === runEntry || !RUN_FOLDER_NAME.test(name)) continue;
    try {
      const owner = readFileSync(entry, "utf8");
      if (!hasEnded(owner)) continue;
      removeFolder(join(systemTemp, name));
      if (owner !== ENDED) writeFileSync(entry, ENDED);
      else if (Date.now() - statSync(entry).mtimeMs > LATE_WRITES_OVER_AFTER_MS) rmSync(entry, { force: true });
    } catch {}
  }
}

/** Folders left behind are no reason for a test to fail, so a list this run can't keep is no reason either. */
function listThisRun() {
  try {
    mkdirSync(runList, { recursive: true });
    writeFileSync(runEntry, `${process.pid}\n`);
    if (!sweptLately()) removeFoldersOfEndedRuns();
  } catch {}
}

listThisRun();

let removed = false;
function removeRunRoot() {
  if (removed) return;
  removed = true;
  removeFolder(runRoot);
  try {
    writeFileSync(runEntry, ENDED);
  } catch {}
}

afterAll(removeRunRoot);
process.on("exit", removeRunRoot);
