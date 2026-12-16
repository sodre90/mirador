import { chmodSync, copyFileSync, existsSync, rmSync, symlinkSync } from "node:fs";

/**
 * Links an agent's sign-in file into its isolated folder rather than copying it: a refresh token works once, so a copy
 * that refreshed would leave the user's own agent signed out. Codex and pi write the file through the link. Copied
 * where no link can be made.
 */
export function linkSignIn(source: string, destination: string) {
  rmSync(destination, { force: true });
  if (!existsSync(source)) return;
  try {
    symlinkSync(source, destination);
  } catch {
    copyFileSync(source, destination);
    if (process.platform !== "win32") chmodSync(destination, 0o600);
  }
}
