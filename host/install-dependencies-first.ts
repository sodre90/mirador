import { lstatSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";

const sourceDir = dirname(import.meta.dir);
const hostMain = join(sourceDir, "host", "main.ts");

if (isTheHost(Bun.main) && !borrowsAnotherTreesDependencies()) {
  await import("./stamped-log.ts");
  installWhatBunLockAsksFor();
}

/**
 * Windows names a folder by its long name or its 8.3 short one (RUNNER~1), and Bun.main and import.meta.dir can differ in
 * which. A program compiled in this tree carries this preload, and its Bun.main, in Bun's own file system, has no real path.
 */
function isTheHost(main: string) {
  if (main === hostMain) return true;
  try {
    return realpathSync.native(main) === realpathSync.native(hostMain);
  } catch {
    return false;
  }
}

function borrowsAnotherTreesDependencies() {
  return lstatSync(join(sourceDir, "node_modules"), { throwIfNoEntry: false })?.isSymbolicLink() ?? false;
}

function installWhatBunLockAsksFor() {
  const install = Bun.spawnSync([process.execPath, "install", "--frozen-lockfile"], { cwd: sourceDir, stdout: "pipe", stderr: "pipe" });
  const report = install.stdout.toString().trim();
  if (install.exitCode !== 0) console.error(`bun install --frozen-lockfile failed, so packages bun.lock asks for may be missing:\n${install.stderr.toString().trim()}\n${report}`);
  else if (!report.includes("(no changes)")) console.log(`Installed what bun.lock asks for:\n${report}`);
}
