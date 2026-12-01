import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { execArgument } from "./autostart.ts";
import { type SyncCommandRunner } from "./run-key.ts";
import { systemProgram } from "./scheduled-task.ts";

export const MIRADOR_URL_SCHEME = "mirador";
export const LINUX_URL_HANDLER_DESKTOP = "mirador-url-handler.desktop";
export const WINDOWS_PROTOCOL_KEY = `HKCU\\Software\\Classes\\${MIRADOR_URL_SCHEME}`;
/** Strict allowlist for incoming mirador:// URLs so shell/script wrappers never see quotes, spaces or metacharacters. */
export const SAFE_MIRADOR_URL_PATTERN = "^mirador:///?[A-Za-z0-9/_?=-]+$";

const runCommandSync: SyncCommandRunner = (argv) => {
  const { exitCode, stdout, stderr } = Bun.spawnSync(argv, { stdin: "ignore", stdout: "pipe", stderr: "pipe", windowsHide: true });
  return { exitCode, output: `${stdout}${stderr}`.trim() };
};

/**
 * Standalone Bun script invoked by the Linux .desktop handler and the Windows registry handler.
 * Electrobun's launcher drops CLI arguments, so this script forwards a valid mirador:// URL directly
 * to the running app's socket, or starts the launcher with MIRADOR_OPEN_URL in its environment.
 */
export function urlHandlerScriptSource({ socketPath, launcherPath }: { socketPath: string; launcherPath: string }) {
  return [
    'import { spawn } from "node:child_process";',
    "",
    `const SOCKET_PATH = ${JSON.stringify(socketPath)};`,
    `const LAUNCHER_PATH = ${JSON.stringify(launcherPath)};`,
    `const SAFE_URL = new RegExp(${JSON.stringify(SAFE_MIRADOR_URL_PATTERN)}, "i");`,
    'const url = process.argv[2]?.trim() ?? "";',
    "if (!SAFE_URL.test(url)) process.exit(0);",
    "",
    "try {",
    "  const socket = await Bun.connect({ unix: SOCKET_PATH, socket: { data() {} } });",
    '  socket.write(`${url}\\n`);',
    "  socket.end();",
    "  process.exit(0);",
    "} catch {}",
    "",
    "const child = spawn(LAUNCHER_PATH, [], {",
    "  detached: true,",
    '  stdio: "ignore",',
    "  env: { ...process.env, MIRADOR_OPEN_URL: url },",
    "});",
    "child.unref();",
    "",
  ].join("\n");
}

const vbsString = (text: string) => {
  if (/[\0\r\n]/.test(text)) throw new Error("URL handler path cannot contain line breaks or null bytes.");
  return `"${text.replaceAll('"', '""')}"`;
};

/**
 * Invisible Windows Script Host wrapper (run by wscript.exe //B //Nologo) that checks the URL
 * against SAFE_MIRADOR_URL_PATTERN before launching Bun hidden, avoiding both console flash and argument injection.
 */
export function windowsUrlHandlerVbs({ bunPath, scriptPath }: { bunPath: string; scriptPath: string }) {
  return [
    "If WScript.Arguments.Count < 1 Then WScript.Quit 0",
    "Dim url, re, shell, cmd",
    "url = WScript.Arguments(0)",
    'Set re = CreateObject("VBScript.RegExp")',
    "re.IgnoreCase = True",
    `re.Pattern = ${vbsString(SAFE_MIRADOR_URL_PATTERN)}`,
    "If Not re.Test(url) Then WScript.Quit 0",
    'Set shell = CreateObject("WScript.Shell")',
    `cmd = """" & ${vbsString(bunPath)} & """ """ & ${vbsString(scriptPath)} & """ """ & url & """"`,
    "shell.Run cmd, 0, False",
    "",
  ].join("\r\n");
}

export function linuxUrlHandlerDesktopPath(dataHome: string) {
  return join(dataHome, "applications", LINUX_URL_HANDLER_DESKTOP);
}

/** XDG desktop entry that binds x-scheme-handler/mirador to Bun running urlHandlerScript without cluttering the app menu. */
export function linuxUrlHandlerDesktopEntry({ appName, bunPath, scriptPath }: { appName: string; bunPath: string; scriptPath: string }) {
  return [
    "[Desktop Entry]",
    "Type=Application",
    `Name=${appName}`,
    `Exec=${execArgument(bunPath)} ${execArgument(scriptPath)} %u`,
    "NoDisplay=true",
    "Terminal=false",
    `MimeType=x-scheme-handler/${MIRADOR_URL_SCHEME};`,
    "",
  ].join("\n");
}

export function windowsProtocolCommand(vbsPath: string, systemRoot = process.env.SystemRoot ?? "C:\\Windows") {
  if (/["\0\r\n]/.test(vbsPath)) throw new Error(`Windows URL handler path cannot contain quotes or control characters: ${vbsPath}`);
  return `"${systemProgram("wscript.exe", systemRoot)}" //B //Nologo "${vbsPath}" "%1"`;
}

export interface UrlSchemeRegistration {
  platform: NodeJS.Platform;
  appName: string;
  dataHome: string;
  bunPath: string;
  launcherPath: string | null;
  socketPath: string;
  scriptPath: string;
  vbsPath: string;
  overrides: Record<string, string>;
  run?: SyncCommandRunner;
}

/**
 * Registers mirador:// for the current user on Linux (XDG desktop entry + xdg-mime) and Windows (HKCU registry).
 * macOS registers mirador:// in Contents/Info.plist via Electrobun's urlSchemes config instead.
 * Skipped for non-installed copies and custom-port/data-dir instances so dev or test runs never hijack the user's handler.
 */
export function registerUrlScheme(options: UrlSchemeRegistration): boolean {
  const { platform, appName, dataHome, bunPath, launcherPath, socketPath, scriptPath, vbsPath, overrides, run = runCommandSync } = options;
  if (platform === "darwin" || launcherPath === null || Object.keys(overrides).length > 0) return false;

  mkdirSync(dirname(scriptPath), { recursive: true });
  writeFileSync(scriptPath, urlHandlerScriptSource({ socketPath, launcherPath }));

  if (platform === "linux") {
    const desktopPath = linuxUrlHandlerDesktopPath(dataHome);
    mkdirSync(dirname(desktopPath), { recursive: true });
    writeFileSync(desktopPath, linuxUrlHandlerDesktopEntry({ appName, bunPath, scriptPath }));
    run(["xdg-mime", "default", LINUX_URL_HANDLER_DESKTOP, `x-scheme-handler/${MIRADOR_URL_SCHEME}`]);
    return true;
  }

  if (platform === "win32") {
    mkdirSync(dirname(vbsPath), { recursive: true });
    writeFileSync(vbsPath, windowsUrlHandlerVbs({ bunPath, scriptPath }));
    const reg = systemProgram("reg.exe");
    const add = (...arguments_: string[]) => {
      const { exitCode, output } = run([reg, "add", ...arguments_, "/f"]);
      if (exitCode !== 0) throw new Error(`Could not register ${MIRADOR_URL_SCHEME}:// protocol: ${output || `reg exited with ${exitCode}`}`);
    };
    add(WINDOWS_PROTOCOL_KEY, "/ve", "/t", "REG_SZ", "/d", `URL:${appName} Protocol`);
    add(WINDOWS_PROTOCOL_KEY, "/v", "URL Protocol", "/t", "REG_SZ", "/d", "");
    add(`${WINDOWS_PROTOCOL_KEY}\\shell\\open\\command`, "/ve", "/t", "REG_SZ", "/d", windowsProtocolCommand(vbsPath));
    return true;
  }

  return false;
}
