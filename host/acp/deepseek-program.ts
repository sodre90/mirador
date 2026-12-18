import { spawn, spawnSync } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join, resolve } from "node:path";

/** Where npm and global installers put `dsh`, for hosts started without a login shell's PATH (e.g. by launchd). */
const deepseekInstallDirectories = () => ["/opt/homebrew/bin", "/usr/local/bin", join(homedir(), ".local", "bin")];

const SAFE_WINDOWS_CMD_ARG = /^[A-Za-z0-9._:@/\\-]+$/;

/** Quotes an argument for cmd.exe when spawning a Windows `.cmd`/`.bat` shim so paths with spaces and parentheses stay whole. */
export const quoteForWindowsBatch = (arg: string) =>
  SAFE_WINDOWS_CMD_ARG.test(arg) ? arg : `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/\\+$/, "$&$&")}"`;

const isWindowsBatch = (program: string, platform = process.platform) => platform === "win32" && /\.(cmd|bat)$/i.test(program);

/** Plain node:fs, so the end-to-end specs, which run under Node, can use this file too. */
const executableIn = (directory: string): string | null => {
  const names = process.platform === "win32" ? ["dsh.exe", "dsh.cmd", "dsh.bat"] : ["dsh"];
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

/** The DeepSeek Harness CLI, `dsh`, on `path`, else in an installer's directory; null where there is none. */
export const findDeepseek = (path = ""): string | null =>
  [...path.split(delimiter), ...deepseekInstallDirectories()]
    .map((directory) => (directory ? executableIn(directory) : null))
    .find((program): program is string => program !== null) ?? null;

const expandHome = (rawPath: string, homeDir: string) =>
  rawPath === "~" ? homeDir : rawPath.startsWith("~/") || rawPath.startsWith("~\\") ? join(homeDir, rawPath.slice(2)) : rawPath;

const defaultHomeOf = (environment: Record<string, string | undefined>, platform: NodeJS.Platform) =>
  (platform === "win32" ? environment.USERPROFILE || environment.HOME : environment.HOME || environment.USERPROFILE) || homedir();

/** Where DeepSeek Harness keeps its profiles, credentials and sessions: `$DSH_HOME` when non-blank, else `~/.dsh`. */
export function dshHomeOf(
  environment: Record<string, string | undefined>,
  homeDir?: string,
  platform: NodeJS.Platform = process.platform,
): string {
  const baseHome = homeDir ?? defaultHomeOf(environment, platform);
  const raw = environment.DSH_HOME;
  return raw !== undefined && raw.trim().length > 0 ? resolve(expandHome(raw, baseHome)) : join(baseHome, ".dsh");
}

export interface CommandResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

/** Runs `program` synchronously, quoting arguments when Windows invokes a `.cmd`/`.bat` shim through cmd.exe. */
export function runDeepseekCommandSync(
  program: string,
  args: string[],
  environment: Record<string, string | undefined> = process.env,
  timeoutMs = 10_000,
): CommandResult {
  const result = isWindowsBatch(program)
    ? spawnSync(`"${program}"`, args.map(quoteForWindowsBatch), { env: environment, encoding: "utf8", timeout: timeoutMs, shell: true })
    : spawnSync(program, args, { env: environment, encoding: "utf8", timeout: timeoutMs });
  return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

/** Runs `program` asynchronously, quoting arguments when Windows invokes a `.cmd`/`.bat` shim through cmd.exe. */
export function runDeepseekCommand(
  program: string,
  args: string[],
  environment: Record<string, string | undefined> = process.env,
  timeoutMs = 10_000,
): Promise<CommandResult> {
  return new Promise((resolveResult) => {
    let settled = false;
    const finish = (result: CommandResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolveResult(result);
    };
    const child = isWindowsBatch(program)
      ? spawn(`"${program}"`, args.map(quoteForWindowsBatch), { env: environment, stdio: ["ignore", "pipe", "pipe"], shell: true })
      : spawn(program, args, { env: environment, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr?.on("data", (chunk: string) => {
      stderr += chunk;
    });
    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {}
      finish({ status: null, stdout, stderr });
    }, timeoutMs);
    timer.unref?.();
    child.on("error", () => finish({ status: null, stdout, stderr }));
    child.on("close", (status) => finish({ status, stdout, stderr }));
  });
}

/**
 * Whether `dsh` actually executes on this environment's Node runtime: on Node < 24, `dsh`'s `lib/bin.js`
 * checks `import.meta.main` (which is undefined) and exits 0 with no output.
 */
export function isDeepseekRunnable(program: string, environment: Record<string, string | undefined> = process.env): boolean {
  const { status, stdout } = runDeepseekCommandSync(program, ["--version"], environment, 5_000);
  return status === 0 && stdout.trim().length > 0;
}
