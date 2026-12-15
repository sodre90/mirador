import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import type { Subprocess } from "bun";
import { HostProblemError, type HostProblem } from "../../shared/host-problems.ts";
import { OLDEST_CLAUDE_CODE, type ClaudeProgram } from "../../shared/model.ts";
import { currentPath } from "../current-path.ts";
import { expandHome } from "../paths.ts";
import { killProcessTree } from "../windows-processes.ts";

/** Where Claude Code's installers put it (native, Homebrew, npm), for hosts started without a login shell's PATH. */
const claudeInstallDirectories = (platform = process.platform) =>
  platform === "win32" ? [join(homedir(), ".local", "bin")] : [join(homedir(), ".local", "bin"), "/opt/homebrew/bin", "/usr/local/bin"];

/** Where the host looks for claude after PATH, and how Claude Code is installed there, as the host's platform has it. */
export const claudeInstall = (platform = process.platform): Pick<ClaudeProgram, "installFolders" | "installCommand"> =>
  platform === "win32"
    ? { installFolders: "%USERPROFILE%\\.local\\bin", installCommand: "irm https://claude.ai/install.ps1 | iex" }
    : { installFolders: "~/.local/bin, /opt/homebrew/bin or /usr/local/bin", installCommand: "curl -fsSL https://claude.ai/install.sh | bash" };

/** The script extensions the Claude Agent SDK runs through Bun or Node instead of spawning directly as a native binary. */
const SDK_SCRIPT_EXTENSIONS = /\.(?:js|mjs|ts|tsx|jsx)$/;

export const isClaudeScript = (program: string) => SDK_SCRIPT_EXTENSIONS.test(program);

export const isWindowsBatchFile = (program: string, platform = process.platform) => platform === "win32" && /\.(cmd|bat)$/i.test(program);

/** How Mirador itself runs Claude Code (version checks, sign-in, panels): a .js script runs on this Bun, a native binary directly. */
export const claudeCommand = (program: string, ...args: string[]) => (isClaudeScript(program) ? [process.execPath, program, ...args] : [program, ...args]);

const MAX_SHIM_BYTES = 64 * 1024;

const SHIM_BOILERPLATE = [
  /^@?echo\s+off$/i,
  /^@?(?:setlocal|endlocal)$/i,
  /^@?goto\s+\S+$/i,
  /^:[A-Za-z0-9_.-]+$/,
  /^@?call\s+:[A-Za-z0-9_.-]+$/i,
  /^@?exit\s+\/b(?:\s+%\S+%)?$/i,
  /^@?set\s+"?(?:dp0|_prog|PATHEXT)=/i,
  /^@?if\s+exist\s+"?%(?:~dp0|dp0%)[\\/]?node\.exe"?\s*\($/i,
  /^\)?\s*else\s*\($/i,
  /^\)$/,
];

const SHIM_RUNNER =
  /^(?:@?endLocal\s*&\s*goto\s+#_undefined_#\s+2>NUL\s*\|\|\s*title\s+%COMSPEC%\s*&\s*)?@?(?:"(?:%_prog%|%(?:~dp0|dp0%)[\\/]?node\.exe|[^"\r\n]*?(?:node|bun)(?:\.exe)?)"|node|bun)\s+(?:"%(?:dp0%|~dp0)([\\/]?[^"\r\n]+\.(?:js|mjs|ts|tsx|jsx))"|%(?:dp0%|~dp0)([\\/]?\S+\.(?:js|mjs|ts|tsx|jsx)))\s+%\*$/i;

/**
 * Unwraps an npm/yarn/pnpm/bun Windows .cmd shim (like `npm i -g @anthropic-ai/claude-code`'s claude.cmd) to the JS
 * entrypoint it runs, which the Claude Agent SDK can launch on Bun/Node; returns null for any other .cmd or .bat file.
 */
export function scriptInWindowsShim(shimPath: string): string | null {
  const stat = statSync(shimPath, { throwIfNoEntry: false });
  if (!stat?.isFile() || stat.size > MAX_SHIM_BYTES) return null;
  let content: string;
  try {
    content = readFileSync(shimPath, "utf8");
  } catch {
    return null;
  }
  let target: string | null = null;
  for (const raw of content.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || /^rem(?:\s|$)/i.test(line) || line.startsWith("::")) continue;
    const match = SHIM_RUNNER.exec(line);
    if (match) {
      const relative = (match[1] ?? match[2]!).replace(/^[\\/]+/, "").replaceAll("\\", "/");
      if (target !== null && target !== relative) return null;
      target = relative;
      continue;
    }
    if (!SHIM_BOILERPLATE.some((pattern) => pattern.test(line))) return null;
  }
  if (!target) return null;
  const resolved = resolve(dirname(shimPath), target);
  return statSync(resolved, { throwIfNoEntry: false })?.isFile() ? resolved : null;
}

export function claudeProgramMissing(configured: string, platform = process.platform, unsupportedBatchFile?: string): HostProblem {
  if (unsupportedBatchFile) return { code: "claude-program-batch-file", program: unsupportedBatchFile };
  if (configured) return { code: "claude-program-missing", program: configured };
  return { code: "claude-not-installed", ...claudeInstall(platform) };
}

/** What Settings shows of the Claude Code the host runs. */
export const claudeProgramReport = (configured: string, found: string | null, version: string | null, unsupportedBatchFile?: string): ClaudeProgram => ({
  configured,
  found,
  version,
  ...(unsupportedBatchFile && { unsupportedBatchFile }),
  ...(isTooOldClaudeCode(version) && { tooOld: true }),
  ...claudeInstall(),
});

const existingClaudeScript = (path: string) => (isClaudeScript(path) && statSync(path, { throwIfNoEntry: false })?.isFile() ? path : null);

export interface ResolvedClaudeProgram {
  program: string | null;
  /** Set when a Windows .cmd or .bat was found that is not a pure JS shim, so the Claude Agent SDK cannot spawn it. */
  unsupportedBatchFile?: string;
}

/**
 * Resolves the Claude Code this computer has: the program set in Settings, else claude on PATH or in an installer's
 * directory. On Windows, an npm-style .cmd shim unwraps to its .js entrypoint; any other .cmd/.bat is reported so
 * Settings and errors can explain why Windows cannot run it as Claude Code.
 */
export function resolveClaudeProgram(configured: string, path = currentPath(), platform = process.platform): ResolvedClaudeProgram {
  let candidate: string | null;
  if (configured) {
    const expanded = expandHome(configured);
    candidate = Bun.which(expanded) ?? existingClaudeScript(expanded);
  } else {
    candidate = Bun.which("claude", { PATH: path }) ?? Bun.which("claude", { PATH: claudeInstallDirectories(platform).join(delimiter) });
  }
  if (!candidate) return { program: null };
  if (isWindowsBatchFile(candidate, platform)) {
    const script = scriptInWindowsShim(candidate);
    return script ? { program: script } : { program: null, unsupportedBatchFile: candidate };
  }
  return { program: candidate };
}

/** The Claude Code this computer has: the program set in Settings, else the claude on PATH or in an installer's directory. */
export function findClaudeProgram(configured: string, path = currentPath(), platform = process.platform): string | null {
  return resolveClaudeProgram(configured, path, platform).program;
}

/** A broken install can hang on --version, e.g. one stuck on a terminal; its version stays unknown rather than holding up Settings. */
const VERSION_TIMEOUT_MS = 10_000;

/** Ends a stuck run with everything it started: on Windows claude is often a claude.cmd, whose cmd.exe runs the real program; elsewhere the run leads its own process group. */
const endStuckRun = (run: Subprocess) => {
  if (process.platform === "win32") return void killProcessTree(run.pid);
  try {
    process.kill(-run.pid, "SIGKILL");
  } catch {}
};

export async function versionOf(program: string, timeout = VERSION_TIMEOUT_MS): Promise<string | null> {
  try {
    const run = Bun.spawn(claudeCommand(program, "--version"), {
      stdout: "pipe",
      stderr: "ignore",
      stdin: "ignore",
      // A wrapper script that runs claude without exec leaves it running when the wrapper alone is killed; detached on Windows would open a console window.
      detached: process.platform !== "win32",
    });
    const givingUp = setTimeout(() => endStuckRun(run), timeout);
    if ((await run.exited.finally(() => clearTimeout(givingUp))) !== 0) return null;
    return (await new Response(run.stdout).text()).trim().split("\n")[0]!;
  } catch {
    return null;
  }
}

/** `2.1.330 (Claude Code)` as Claude Code says its version, or `1.6.0` as pi does; null for anything else. */
export const versionSaidIn = (said: string | null) => /^\s*(\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)\b/.exec(said ?? "")?.[1] ?? null;

/** Whether Claude Code, as its --version says, is older than Mirador can start; one whose version can't be told is not. */
export function isTooOldClaudeCode(said: string | null): boolean {
  const version = versionSaidIn(said);
  return version !== null && Bun.semver.order(version, OLDEST_CLAUDE_CODE) < 0;
}

/** Keeps a Claude Code too old for Mirador from starting, where each session would end with what its Agent SDK says about options of its own. */
export async function refuseTooOldClaudeCode({ CLAUDE_CODE_EXECUTABLE: program }: Record<string, string>) {
  if (!program) return;
  const said = await versionOf(program);
  if (isTooOldClaudeCode(said)) throw new HostProblemError({ code: "claude-program-too-old", program, version: versionSaidIn(said)!, oldest: OLDEST_CLAUDE_CODE });
}

export function claudeProgramLookUps(report: (program: ClaudeProgram) => void, versionTimeout = VERSION_TIMEOUT_MS) {
  let latest = 0;
  return async (configured: string) => {
    const lookUp = ++latest;
    const { program: found, unsupportedBatchFile } = resolveClaudeProgram(configured);
    report(claudeProgramReport(configured, found, null, unsupportedBatchFile));
    if (!found) return;
    const version = await versionOf(found, versionTimeout);
    if (lookUp === latest) report(claudeProgramReport(configured, found, version));
  };
}
