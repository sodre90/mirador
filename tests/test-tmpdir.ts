import { afterAll } from "bun:test";
import { chmodSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Gives every `bun test` process a short temp folder of its own and removes it once its tests end, so unit tests and
 * the child processes they spawn never leave `mkdtemp` folders behind in `$TMPDIR`.
 */
const runRoot = mkdtempSync(join(tmpdir(), "t-"));
process.env.TMPDIR = runRoot;
if (process.platform === "win32") {
  process.env.TEMP = runRoot;
  process.env.TMP = runRoot;
}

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

let removed = false;
function removeRunRoot() {
  if (removed) return;
  removed = true;
  try {
    rmSync(runRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  } catch {
    makeWritable(runRoot);
    try {
      rmSync(runRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    } catch {}
  }
}

afterAll(removeRunRoot);
process.on("exit", removeRunRoot);
