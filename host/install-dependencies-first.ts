import { lstatSync } from "node:fs";
import { dirname, join } from "node:path";

const sourceDir = dirname(import.meta.dir);

if (Bun.main === join(sourceDir, "host", "main.ts") && !borrowsAnotherTreesDependencies()) {
  await import("./stamped-log.ts");
  installWhatBunLockAsksFor();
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
