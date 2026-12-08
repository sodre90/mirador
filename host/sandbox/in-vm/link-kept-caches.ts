// Links the places of the agent user's home where package managers keep what they downloaded to the folder kept for
// them between the VM's starts, before any agent runs. The home itself stays the VM's own, so no dotfile outlives it.
// Run as the agents' user. usage: bun link-kept-caches.ts <home> <kept folder>
import { mkdirSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";

/** Where each package manager keeps its downloads in a home, and the name of the folder kept for it. */
export const KEPT_CACHES = [
  { inHome: ".gradle/caches", kept: "gradle-caches" },
  { inHome: ".gradle/wrapper/dists", kept: "gradle-wrapper-dists" },
  { inHome: ".m2/repository", kept: "maven-repository" },
  { inHome: ".npm", kept: "npm" },
  { inHome: ".bun/install/cache", kept: "bun-install-cache" },
  { inHome: ".cache", kept: "cache" },
] as const;

export function linkKeptCaches(home: string, keptFolder: string) {
  mkdirSync(home, { recursive: true, mode: 0o700 });
  KEPT_CACHES.forEach(({ inHome, kept }) => {
    mkdirSync(dirname(join(home, inHome)), { recursive: true });
    symlinkSync(join(keptFolder, kept), join(home, inHome));
  });
}

if (import.meta.main) {
  const [home, keptFolder] = process.argv.slice(2);
  if (!home?.startsWith("/") || !keptFolder?.startsWith("/")) {
    process.stderr.write("usage: bun link-kept-caches.ts <home> <kept folder>\n");
    process.exit(2);
  }
  linkKeptCaches(home, keptFolder);
}
