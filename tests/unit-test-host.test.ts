import { afterEach, describe, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { removeOnceFree } from "./remove-once-free.ts";
import { startUnitTestHost, unitTestHostEnvironment } from "./unit-test-host.ts";

const folders: string[] = [];

function scratchFolder() {
  const folder = mkdtempSync(join(tmpdir(), "mirador-unit-host-"));
  folders.push(folder);
  return folder;
}

afterEach(async () => {
  for (const folder of folders.splice(0)) await removeOnceFree(folder);
});

describe("unit test host", () => {
  test("turns off sandbox probes and config files, strips inherited MIRADOR_ vars, and replaces Path case-insensitively", () => {
    const environment = unitTestHostEnvironment(
      "/tmp/root",
      "/tmp/root/data",
      25000,
      { PATH: "/fake:/usr/bin", MIRADOR_MCP_TOKEN: "secret" },
      { Path: "/windows/system32", MIRADOR_SANDBOX: "podman", MIRADOR_CONFIG_FILE: "/etc/mirador.json", KEEP_ME: "yes" },
    );
    expect(environment.MIRADOR_SANDBOX).toBe("off");
    expect(environment.MIRADOR_CONFIG_FILE).toBe("off");
    expect(environment.MIRADOR_DEFAULT_PLUGINS).toBe("off");
    expect(environment.MIRADOR_MCP_TOKEN).toBe("secret");
    expect(environment.MIRADOR_PUBLIC_ORIGIN).toBe("http://127.0.0.1:25000");
    expect(environment.MIRADOR_PUBLIC_CANVAS_ORIGIN).toBe("http://127.0.0.1:25001");
    expect(environment.KEEP_ME).toBe("yes");
    expect(environment.PATH).toBe("/fake:/usr/bin");
    expect("Path" in environment).toBe(false);
  });

  test("retries with fresh ports when an earlier start hits EADDRINUSE", async () => {
    const root = scratchFolder();
    const dataDir = join(root, "data");
    const ports = [24100, 24200];
    let tries = 0;

    const running = await startUnitTestHost({
      root,
      dataDir,
      pollEveryMs: 10,
      takePorts: async () => ports.shift()!,
      spawnHost: (environment) => {
        tries += 1;
        const script =
          tries === 1
            ? 'console.error("Failed to start server. Is port 24100 in use?"); process.exitCode = 1;'
            : 'console.log("Mirador is running at http://127.0.0.1:" + process.env.MIRADOR_PORT); await Bun.sleep(60_000);';
        return spawn(process.execPath, ["-e", script], { env: environment, stdio: ["ignore", "pipe", "pipe"] });
      },
    });
    try {
      expect(tries).toBe(2);
      expect(running.port).toBe(24200);
    } finally {
      await running.stop();
    }
  });

  test("reports elapsed time, exit state and data folder files, and strips auth links when startup fails", async () => {
    const root = scratchFolder();
    const dataDir = join(root, "data");
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(join(dataDir, "browser-token"), "token");

    const failure = await startUnitTestHost({
      root,
      dataDir,
      startTimeoutMs: 5_000,
      pollEveryMs: 10,
      takePorts: async () => 24300,
      spawnHost: (environment) =>
        spawn(
          process.execPath,
          ["-e", 'process.stdout.write("http://127.0.0.1:24300/auth?token=supersecret\\n"); process.stderr.write("boom\\n"); process.exitCode = 2;'],
          { env: environment, stdio: ["ignore", "pipe", "pipe"] },
        ),
    }).catch((error: unknown) => error as Error);

    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toMatch(/The host did not start \(exited with 2 after \d+ms; data folder: browser-token\):\nboom/);
    expect((failure as Error).message).not.toContain("supersecret");
  });

  test("kills a hung host and reports it was still running when startup times out", async () => {
    const root = scratchFolder();
    const dataDir = join(root, "data");
    let spawnedChild: ReturnType<typeof spawn> | undefined;

    await expect(
      startUnitTestHost({
        root,
        dataDir,
        startTimeoutMs: 150,
        pollEveryMs: 10,
        takePorts: async () => 24400,
        spawnHost: (environment) => {
          spawnedChild = spawn(process.execPath, ["-e", "await Bun.sleep(60_000);"], { env: environment, stdio: ["ignore", "pipe", "pipe"] });
          return spawnedChild;
        },
      }),
    ).rejects.toThrow(/The host did not start \(still running after \d+ms; data folder: no data folder\):/);

    expect(spawnedChild!.exitCode !== null || spawnedChild!.signalCode !== null).toBe(true);
  });
});
