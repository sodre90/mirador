import { accessSync, constants, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";

const vibeInstallDirectories = () => [join(homedir(), ".local", "bin"), "/opt/homebrew/bin", "/usr/local/bin"];

const executableIn = (directory: string): string | null => {
  const names = process.platform === "win32" ? ["vibe-acp.exe", "vibe-acp.cmd", "vibe-acp.bat"] : ["vibe-acp"];
  for (const name of names) {
    const candidate = join(directory, name);
    try {
      if (!statSync(candidate).isFile()) continue;
      if (process.platform !== "win32") accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {}
  }
  return null;
};

/** The Mistral Vibe ACP executable on `path`, else in its installer's directory; null where there is none. */
export const findVibeAcp = (path = ""): string | null =>
  [...path.split(delimiter), ...vibeInstallDirectories()].map((directory) => (directory ? executableIn(directory) : null)).find((program): program is string => program !== null) ?? null;
