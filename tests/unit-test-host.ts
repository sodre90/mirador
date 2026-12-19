import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { freePorts } from "../e2e/free-ports.ts";

const repoRoot = join(import.meta.dirname, "..");
const PORTS_PER_HOST = 4;
const PORT_ATTEMPTS = 3;
const PORT_TAKEN = /EADDRINUSE|Is port \d+ in use/;
const DEFAULT_START_TIMEOUT_MS = 45_000;

/** A process a signal ended has no exit code; on Windows every kill is one, as it ends the process outright. */
const hasEnded = (child: ChildProcess) => child.exitCode !== null || child.signalCode !== null;

/**
 * Isolated environment for a real `bun host/main.ts` started by a unit test: strips inherited `MIRADOR_*` variables,
 * turns off external checks, config files, and sandbox engine probes (which on Linux run `podman info` and `docker info`
 * synchronously at startup), and lets `extra` override any variable case-insensitively (such as Windows' `Path`).
 */
export function unitTestHostEnvironment(
  root: string,
  dataDir: string,
  port: number,
  extra: Record<string, string> = {},
  baseEnvironment: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const overridden = new Set(Object.keys(extra).map((name) => name.toUpperCase()));
  const inherited = Object.fromEntries(
    Object.entries(baseEnvironment).filter(([name]) => !name.startsWith("MIRADOR_") && !overridden.has(name.toUpperCase())),
  );
  return {
    ...inherited,
    CLAUDE_CONFIG_DIR: join(root, "claude-config"),
    MIRADOR_PORT: String(port),
    MIRADOR_DATA_DIR: dataDir,
    MIRADOR_NETWORK: "off",
    MIRADOR_TAILSCALE: join(root, "no-tailscale-on-this-machine"),
    MIRADOR_NOTIFIER_DIR: join(root, "notifier"),
    MIRADOR_TEST_SKIP_USER_SETTINGS: "1",
    MIRADOR_STATUSLINE: "off",
    MIRADOR_NEWER_VERSION_CHECK: "off",
    MIRADOR_PLUGIN_UPDATE_CHECK: "off",
    MIRADOR_SOURCE_WATCH: "off",
    MIRADOR_PLUGIN_CATALOG: "off",
    MIRADOR_AGENT_RELEASES: "off",
    MIRADOR_DEFAULT_PLUGINS: "off",
    MIRADOR_CONFIG_FILE: "off",
    MIRADOR_PUSH_RELAY: "off",
    MIRADOR_P2P: "off",
    MIRADOR_SANDBOX: "off",
    MIRADOR_PUBLIC_ORIGIN: `http://127.0.0.1:${port}`,
    MIRADOR_PUBLIC_CANVAS_ORIGIN: `http://127.0.0.1:${port + 1}`,
    ...extra,
  };
}

function dataFolderFiles(dataDir: string) {
  return existsSync(dataDir) ? readdirSync(dataDir, { recursive: true }).join(", ") || "none" : "no data folder";
}

function sanitizeOutput(output: string) {
  return output
    .split("\n")
    .filter((line) => !line.includes("auth?"))
    .join("\n");
}

async function stopChild(child: ChildProcess) {
  if (hasEnded(child)) return;
  const exited = new Promise((resolve) => child.once("exit", resolve));
  child.kill("SIGTERM");
  await Promise.race([exited, Bun.sleep(8_000)]);
  if (!hasEnded(child)) {
    child.kill("SIGKILL");
    await Promise.race([exited, Bun.sleep(2_000)]);
  }
}

export interface RunningUnitTestHost {
  port: number;
  process: ChildProcess;
  stop: () => Promise<void>;
}

export interface StartUnitTestHostOptions {
  root: string;
  dataDir: string;
  env?: Record<string, string>;
  startTimeoutMs?: number;
  pollEveryMs?: number;
  takePorts?: () => Promise<number>;
  spawnHost?: (environment: NodeJS.ProcessEnv) => ChildProcess;
}

/**
 * Starts a real host in throwaway directories for a unit test, retrying if another parallel test took the chosen ports
 * between probing and binding, and reporting elapsed time, exit state and data folder contents if startup fails.
 */
export async function startUnitTestHost({
  root,
  dataDir,
  env = {},
  startTimeoutMs = DEFAULT_START_TIMEOUT_MS,
  pollEveryMs = 100,
  takePorts = () => freePorts(PORTS_PER_HOST),
  spawnHost = (environment) => spawn("bun", ["host/main.ts"], { cwd: repoRoot, env: environment, stdio: ["ignore", "pipe", "pipe"] }),
}: StartUnitTestHostOptions): Promise<RunningUnitTestHost> {
  for (let attempt = 1; ; attempt++) {
    const port = await takePorts();
    const child = spawnHost(unitTestHostEnvironment(root, dataDir, port, env));
    let output = "";
    let spawnError: Error | null = null;
    const capture = (chunk: Buffer) => void (output += chunk);
    child.once("error", (error) => void (spawnError = error));
    child.stdout?.on("data", capture);
    child.stderr?.on("data", capture);
    const closed = new Promise((resolve) => child.once("close", resolve));
    const startedAt = performance.now();
    const deadline = startedAt + startTimeoutMs;

    while (!output.includes("Mirador is running")) {
      if (spawnError !== null) throw spawnError;
      if (performance.now() > deadline || hasEnded(child)) {
        const elapsedMs = Math.round(performance.now() - startedAt);
        const ended = hasEnded(child);
        const status = ended ? `exited with ${child.exitCode ?? child.signalCode}` : "still running";
        if (ended) {
          await Promise.race([closed, Bun.sleep(5_000)]);
        } else {
          const exited = new Promise((resolve) => child.once("exit", resolve));
          child.kill("SIGKILL");
          await Promise.race([exited, Bun.sleep(5_000)]);
        }
        if (attempt < PORT_ATTEMPTS && PORT_TAKEN.test(output)) break;
        const sanitized = sanitizeOutput(output);
        throw new Error(`The host did not start (${status} after ${elapsedMs}ms; data folder: ${dataFolderFiles(dataDir)}):\n${sanitized}`);
      }
      await Bun.sleep(pollEveryMs);
    }

    if (output.includes("Mirador is running")) {
      return { port, process: child, stop: () => stopChild(child) };
    }
  }
}
