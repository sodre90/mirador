import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claimSingleInstance } from "../desktop/src/core/single-instance.ts";
import {
  LINUX_URL_HANDLER_DESKTOP,
  linuxUrlHandlerDesktopEntry,
  linuxUrlHandlerDesktopPath,
  registerUrlScheme,
  SAFE_MIRADOR_URL_PATTERN,
  urlHandlerScriptSource,
  WINDOWS_PROTOCOL_KEY,
  windowsProtocolCommand,
  windowsUrlHandlerVbs,
} from "../desktop/src/core/url-scheme.ts";

const directories: string[] = [];

function scratchDirectory() {
  const directory = mkdtempSync(join(tmpdir(), "mirador-url-scheme-"));
  directories.push(directory);
  return directory;
}

afterEach(() => directories.splice(0).forEach((directory) => rmSync(directory, { recursive: true, force: true })));

/** Under the parallel suite, a process the script starts can take seconds to get to its work. */
async function until(holds: () => boolean, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (!holds() && Date.now() < deadline) await Bun.sleep(25);
}

const PROCESSES_STARTED_MS = 30_000;

describe("registerUrlScheme", () => {
  test("skips macOS, non-installed copies, and custom-port/data-dir instances", () => {
    const dir = scratchDirectory();
    const calls: string[][] = [];
    const base = {
      appName: "Mirador",
      dataHome: join(dir, "share"),
      bunPath: "/app/bin/bun",
      launcherPath: "/app/bin/launcher",
      socketPath: join(dir, "desktop-4600.sock"),
      scriptPath: join(dir, "desktop-open-url.mjs"),
      vbsPath: join(dir, "desktop-open-url.vbs"),
      overrides: {},
      run: (argv: string[]) => {
        calls.push(argv);
        return { exitCode: 0, output: "" };
      },
    };

    expect(registerUrlScheme({ ...base, platform: "darwin" })).toBe(false);
    expect(registerUrlScheme({ ...base, platform: "linux", launcherPath: null })).toBe(false);
    expect(registerUrlScheme({ ...base, platform: "linux", overrides: { MIRADOR_PORT: "4700" } })).toBe(false);
    expect(registerUrlScheme({ ...base, platform: "win32", overrides: { MIRADOR_DATA_DIR: "/tmp/other" } })).toBe(false);
    expect(calls).toEqual([]);
    expect(existsSync(base.scriptPath)).toBe(false);
  });

  test("registers an XDG desktop entry and x-scheme-handler/mirador default on Linux", () => {
    const dir = scratchDirectory();
    const calls: string[][] = [];
    const dataHome = join(dir, "share");
    const scriptPath = join(dir, "desktop-open-url.mjs");
    const registered = registerUrlScheme({
      platform: "linux",
      appName: "Mirador",
      dataHome,
      bunPath: "/home/me/.local/share/com.sodre90.mirador/stable/app/bin/bun",
      launcherPath: "/home/me/.local/share/com.sodre90.mirador/stable/app/bin/launcher",
      socketPath: join(dir, "desktop-4600.sock"),
      scriptPath,
      vbsPath: join(dir, "desktop-open-url.vbs"),
      overrides: {},
      run: (argv) => {
        calls.push(argv);
        return { exitCode: 0, output: "" };
      },
    });

    expect(registered).toBe(true);
    expect(existsSync(scriptPath)).toBe(true);
    const desktopFile = linuxUrlHandlerDesktopPath(dataHome);
    expect(readFileSync(desktopFile, "utf8")).toBe(
      linuxUrlHandlerDesktopEntry({
        appName: "Mirador",
        bunPath: "/home/me/.local/share/com.sodre90.mirador/stable/app/bin/bun",
        scriptPath,
      }),
    );
    expect(readFileSync(desktopFile, "utf8")).toContain("NoDisplay=true");
    expect(readFileSync(desktopFile, "utf8")).toContain("MimeType=x-scheme-handler/mirador;");
    expect(readFileSync(desktopFile, "utf8")).toContain(" %u\n");
    expect(calls).toEqual([["xdg-mime", "default", LINUX_URL_HANDLER_DESKTOP, "x-scheme-handler/mirador"]]);
  });

  test("registers HKCU\\Software\\Classes\\mirador with a hidden VBScript wrapper on Windows", () => {
    const dir = scratchDirectory();
    const calls: string[][] = [];
    const scriptPath = join(dir, "desktop-open-url.mjs");
    const vbsPath = join(dir, "desktop-open-url.vbs");
    const registered = registerUrlScheme({
      platform: "win32",
      appName: "Mirador",
      dataHome: dir,
      bunPath: "C:\\Users\\Alice Smith\\AppData\\Local\\com.sodre90.mirador\\stable\\app\\bin\\bun.exe",
      launcherPath: "C:\\Users\\Alice Smith\\AppData\\Local\\com.sodre90.mirador\\stable\\app\\bin\\launcher.exe",
      socketPath: join(dir, "desktop-4600.sock"),
      scriptPath,
      vbsPath,
      overrides: {},
      run: (argv) => {
        calls.push(argv);
        return { exitCode: 0, output: "" };
      },
    });

    expect(registered).toBe(true);
    expect(existsSync(scriptPath)).toBe(true);
    const vbs = readFileSync(vbsPath, "utf8");
    expect(vbs).toContain(SAFE_MIRADOR_URL_PATTERN);
    expect(vbs).toContain("shell.Run cmd, 0, False");
    expect(vbs).toContain("Alice Smith");
    expect(calls).toHaveLength(3);
    expect(calls[0]).toContain(WINDOWS_PROTOCOL_KEY);
    expect(calls[1]).toContain("URL Protocol");
    expect(calls[2]).toContain(`${WINDOWS_PROTOCOL_KEY}\\shell\\open\\command`);
    expect(calls[2]).toContain(windowsProtocolCommand(vbsPath));
  });

  test("windowsUrlHandlerVbs matches only safe mirador:// URLs and rejects shell metacharacters", () => {
    const re = new RegExp(SAFE_MIRADOR_URL_PATTERN, "i");
    expect(re.test("mirador://room-invite/ROOM-ABCD-EFGH-JKLM?tunnel=abc123_XYZ-9")).toBe(true);
    expect(re.test("mirador://join/ABCD-EFGH-JKLM?tunnel=abc123_XYZ-9")).toBe(true);
    expect(re.test('mirador://join/ABCD" & calc.exe')).toBe(false);
    expect(re.test("mirador://join/ABCD%20foo")).toBe(false);
    expect(re.test("javascript:alert(1)")).toBe(false);

    const vbs = windowsUrlHandlerVbs({ bunPath: "C:\\Program Files\\Mirador\\bun.exe", scriptPath: "C:\\Users\\Me\\open.mjs" });
    expect(vbs).toContain('"C:\\Program Files\\Mirador\\bun.exe"');
  });
});

describe("urlHandlerScriptSource end-to-end", () => {
  test.skipIf(process.platform === "win32")("forwards a mirador:// URL over the running socket, and falls back to launching with MIRADOR_OPEN_URL when stopped", async () => {
    const dir = scratchDirectory();
    const socketPath = join(dir, "desktop-4600.sock");
    const scriptPath = join(dir, "desktop-open-url.mjs");
    const capturedPath = join(dir, "launched-url.txt");
    const fakeLauncher = join(dir, "fake-launcher.sh");
    writeFileSync(fakeLauncher, `#!/bin/sh\nprintf '%s' "$MIRADOR_OPEN_URL" > ${JSON.stringify(capturedPath)}\n`, { mode: 0o755 });
    writeFileSync(scriptPath, urlHandlerScriptSource({ socketPath, launcherPath: fakeLauncher }));

    const received: string[] = [];
    const lock = await claimSingleInstance(socketPath, () => {}, (url) => received.push(url));
    expect(lock).not.toBeNull();

    const runScript = async (arg: string) => await Bun.spawn([process.execPath, scriptPath, arg], { stdout: "ignore", stderr: "ignore" }).exited;

    const invite = "mirador://room-invite/ROOM-ABCD-EFGH-JKLM?tunnel=abc123_XYZ";
    expect(await runScript(invite)).toBe(0);
    await until(() => received.length > 0);
    expect(received).toEqual([invite]);
    expect(existsSync(capturedPath)).toBe(false);

    // Unsafe URLs are ignored completely.
    expect(await runScript('mirador://join/X" && rm -rf /')).toBe(0);
    await Bun.sleep(50);
    expect(received).toEqual([invite]);

    // When Mirador is not running, the script starts the launcher with MIRADOR_OPEN_URL.
    lock!.release();
    expect(await runScript(invite)).toBe(0);
    await until(() => existsSync(capturedPath) && readFileSync(capturedPath, "utf8") !== "");
    expect(readFileSync(capturedPath, "utf8")).toBe(invite);
  }, PROCESSES_STARTED_MS);
});
