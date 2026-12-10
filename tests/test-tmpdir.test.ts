import { expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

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
      const run = Bun.spawnSync([process.execPath, "test", ...extraArgs, scratchTestDir], {
        cwd: repoRoot,
        env: { ...process.env, TMPDIR: outerTemp, TEMP: outerTemp, TMP: outerTemp },
        stdout: "pipe",
        stderr: "pipe",
      });
      expect(run.exitCode, run.stderr.toString()).toBe(0);
      expect(readdirSync(outerTemp), `left in TMPDIR with args ${JSON.stringify(extraArgs)}`).toEqual([]);
    }
  } finally {
    makeWritable(outerTemp);
    rmSync(outerTemp, { recursive: true, force: true });
    rmSync(scratchTestDir, { recursive: true, force: true });
  }
});
