import { homedir } from "node:os";
import { basename, delimiter, extname, join } from "node:path";
import { currentPath } from "./current-path.ts";
import { launchUrlWithSystemDefault } from "./system-open.ts";
import { HostProblemError, type HostProblem } from "../shared/host-problems.ts";
import { isValidSshHost, knownEditorIds, knownEditorNames, parseSshHost, type EditorSetting, type EditorState, type KnownEditorId, type MachineEditorSetting } from "../shared/editors.ts";

interface KnownEditor {
  launcher: string;
  /** Where the launcher goes when its installer leaves PATH alone, as the host's own PATH may not have it. */
  installDirectories: string[];
  argumentsFor(file: string, line: number): string[];
}

const SHARED_INSTALL_DIRECTORIES = ["/opt/homebrew/bin", "/usr/local/bin", join(homedir(), ".local", "bin")];

const atLine = (file: string, line: number) => [`${file}:${line}`];

const knownEditors: Record<KnownEditorId, KnownEditor> = {
  idea: {
    launcher: "idea",
    installDirectories: [join(homedir(), "Library", "Application Support", "JetBrains", "Toolbox", "scripts"), join(homedir(), ".local", "share", "JetBrains", "Toolbox", "scripts")],
    argumentsFor: (file, line) => ["--line", String(line), file],
  },
  code: {
    launcher: "code",
    installDirectories: ["/Applications/Visual Studio Code.app/Contents/Resources/app/bin"],
    argumentsFor: (file, line) => ["--goto", ...atLine(file, line)],
  },
  cursor: {
    launcher: "cursor",
    installDirectories: ["/Applications/Cursor.app/Contents/Resources/app/bin"],
    argumentsFor: (file, line) => ["--goto", ...atLine(file, line)],
  },
  zed: { launcher: "zed", installDirectories: [], argumentsFor: atLine },
  subl: { launcher: "subl", installDirectories: ["/Applications/Sublime Text.app/Contents/SharedSupport/bin"], argumentsFor: atLine },
};

/** Where a program is: on the host's PATH, or else in one of the directories its installer uses. */
export type FindProgram = (name: string, installDirectories: string[]) => string | null;

const onPathOrInstalled: FindProgram = (name, installDirectories) =>
  Bun.which(name, { PATH: currentPath() }) ?? Bun.which(name, { PATH: [...SHARED_INSTALL_DIRECTORIES, ...installDirectories].join(delimiter) });

const launcherOf = (editor: KnownEditorId, find: FindProgram) => find(knownEditors[editor].launcher, knownEditors[editor].installDirectories);

export const foundEditors = (find: FindProgram = onPathOrInstalled) => knownEditorIds.filter((editor) => launcherOf(editor, find) !== null);

/** How IDEA itself sets up its launcher on the host's platform. */
export const ideaLauncherMissing = (platform = process.platform): HostProblem => ({ code: platform === "win32" ? "idea-launcher-missing-windows" : "idea-launcher-missing" });

const launcherMissing = (editor: KnownEditorId): HostProblem =>
  editor === "idea" ? ideaLauncherMissing() : { code: "editor-launcher-missing", editor: knownEditorNames[editor], launcher: knownEditors[editor].launcher };

/** A command line's words, split at spaces outside quotes, so a program's path with a space in it can be quoted. */
export const commandWords = (command: string) => [...command.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map(([, doubleQuoted, singleQuoted, bare]) => doubleQuoted ?? singleQuoted ?? bare!);

const programNameOf = (program: string) => basename(program, extname(program));

/** The words of the owner's command line with {file} and {line} filled in in each, or the file put last when no word names it. */
function customCommand(command: string, file: string, line: number, find: FindProgram) {
  const [program, ...rest] = commandWords(command);
  if (!program) throw new HostProblemError({ code: "no-editor-found" });
  const executable = find(program, []);
  if (!executable) throw new HostProblemError({ code: "editor-command-not-found", program });
  const filledIn = rest.map((word) => word.replaceAll("{file}", file).replaceAll("{line}", String(line)));
  return [executable, ...filledIn, ...(rest.some((word) => word.includes("{file}")) ? [] : [file])];
}

function knownEditorCommand(editor: KnownEditorId, file: string, line: number, find: FindProgram) {
  const executable = launcherOf(editor, find);
  if (!executable) throw new HostProblemError(launcherMissing(editor));
  return [executable, ...knownEditors[editor].argumentsFor(file, line)];
}

function commandFor(setting: EditorSetting, file: string, line: number, find: FindProgram) {
  if (setting.editor === "custom") return customCommand(setting.command, file, line, find);
  if (setting.editor !== "first-found") return knownEditorCommand(setting.editor, file, line, find);
  const [firstFound] = foundEditors(find);
  if (!firstFound) throw new HostProblemError({ code: "no-editor-found" });
  return knownEditorCommand(firstFound, file, line, find);
}

const BATCH_FILE_EXTENSIONS = [".cmd", ".bat"];

/** cmd.exe reads these in a batch file's arguments however they are quoted, so a file's name could run a command. */
const CMD_SPECIAL_CHARACTERS = /[&|<>^%!"\r\n]/;

function assertSafeThroughCmd(command: string[], file: string, platform: NodeJS.Platform) {
  const [program] = command;
  const runsThroughCmd = platform === "win32" && BATCH_FILE_EXTENSIONS.includes(extname(program!).toLowerCase());
  if (runsThroughCmd && command.slice(1).some((word) => CMD_SPECIAL_CHARACTERS.test(word))) {
    throw new HostProblemError({ code: "file-name-unsafe-through-cmd", path: file, program: program! });
  }
}

/** What runs to open the file at the line: the program itself, with no shell to read the file's name, and no cmd.exe to read one that could run a command. */
export function editorCommand(setting: EditorSetting, file: string, line: number, find: FindProgram = onPathOrInstalled, platform: NodeJS.Platform = process.platform): string[] {
  const command = commandFor(setting, file, line, find);
  assertSafeThroughCmd(command, file, platform);
  return command;
}

export interface RemoteEditorTarget {
  project: string;
  file: string;
  line: number;
}

export type RemoteEditorAction = { kind: "command"; command: string[] } | { kind: "url"; url: string };

const MAX_REMOTE_PATH_LENGTH = 4096;
const WINDOWS_ABSOLUTE_PATH = /^([A-Za-z]):[\\/](.*)$/;

/** An absolute path on another machine (POSIX or Windows) with no control characters that could break a command or URL. */
export const isSafeRemotePath = (path: string) =>
  typeof path === "string" && path.length > 0 && path.length <= MAX_REMOTE_PATH_LENGTH && !/[\0\r\n]/.test(path) && (path.startsWith("/") || WINDOWS_ABSOLUTE_PATH.test(path));

function sshRemoteUrlPath(file: string) {
  const windows = file.match(WINDOWS_ABSOLUTE_PATH);
  if (windows) {
    const [, drive, rest] = windows;
    return `/${drive}:/${rest!.replaceAll("\\", "/").split("/").map(encodeURIComponent).join("/")}`;
  }
  return file.split("/").map(encodeURIComponent).join("/");
}

function jetbrainsGatewayUrl(sshHost: string, project: string) {
  const parsed = parseSshHost(sshHost);
  if (!parsed) throw new HostProblemError({ code: "invalid-ssh-host", value: sshHost });
  const host = parsed.host.startsWith("[") && parsed.host.endsWith("]") ? parsed.host.slice(1, -1) : parsed.host;
  const parameters = new URLSearchParams({ h: host });
  if (parsed.user) parameters.set("u", parsed.user);
  if (parsed.port !== undefined) parameters.set("p", String(parsed.port));
  parameters.set("projectHint", project);
  parameters.set("launchIde", "true");
  return `jetbrains://gateway/ssh/environment?${parameters.toString()}`;
}

function remoteCustomCommand(command: string, sshHost: string, target: RemoteEditorTarget, find: FindProgram) {
  const [program, ...rest] = commandWords(command);
  if (!program) throw new HostProblemError({ code: "no-editor-found" });
  if (rest.some((word) => word.includes("{ssh}")) && !isValidSshHost(sshHost)) {
    throw new HostProblemError({ code: "invalid-ssh-host", value: sshHost });
  }
  const executable = find(program, []);
  if (!executable) throw new HostProblemError({ code: "editor-command-not-found", program });
  const filledIn = rest.map((word) =>
    word.replaceAll("{ssh}", sshHost).replaceAll("{project}", target.project).replaceAll("{file}", target.file).replaceAll("{line}", String(target.line)),
  );
  const mentionsTarget = rest.some((word) => word.includes("{file}") || word.includes("{project}"));
  return [executable, ...filledIn, ...(mentionsTarget ? [] : [target.file])];
}

/** What runs on this computer to open a file on another machine, using that machine's SSH host or custom command. */
export function remoteEditorAction(
  setting: EditorSetting,
  machineEditor: MachineEditorSetting,
  target: RemoteEditorTarget,
  find: FindProgram = onPathOrInstalled,
  platform: NodeJS.Platform = process.platform,
): RemoteEditorAction {
  if (!isSafeRemotePath(target.project) || !isSafeRemotePath(target.file) || !Number.isInteger(target.line) || target.line < 1) {
    throw new HostProblemError({ code: "remote-editor-path-invalid" });
  }
  const sshHost = machineEditor.sshHost.trim();
  const overrideCommand = machineEditor.command?.trim() ?? "";
  if (sshHost !== "" && !isValidSshHost(sshHost)) throw new HostProblemError({ code: "invalid-ssh-host", value: sshHost });
  if (overrideCommand) {
    const command = remoteCustomCommand(overrideCommand, sshHost, target, find);
    assertSafeThroughCmd(command, target.file, platform);
    return { kind: "command", command };
  }
  if (!isValidSshHost(sshHost)) throw new HostProblemError({ code: "invalid-ssh-host", value: sshHost });
  if (setting.editor === "custom") {
    if (!setting.command.includes("{ssh}")) {
      throw new HostProblemError({ code: "editor-cannot-open-remote", editor: programNameOf(commandWords(setting.command)[0] ?? "") || "custom" });
    }
    const command = remoteCustomCommand(setting.command, sshHost, target, find);
    assertSafeThroughCmd(command, target.file, platform);
    return { kind: "command", command };
  }
  const editor: KnownEditorId =
    setting.editor === "first-found"
      ? (() => {
          const [firstFound] = foundEditors(find);
          if (!firstFound) throw new HostProblemError({ code: "no-editor-found" });
          return firstFound;
        })()
      : setting.editor;
  if (editor === "idea") return { kind: "url", url: jetbrainsGatewayUrl(sshHost, target.project) };
  if (editor === "subl") throw new HostProblemError({ code: "editor-cannot-open-remote", editor: knownEditorNames.subl });
  const executable = launcherOf(editor, find);
  if (!executable) throw new HostProblemError(launcherMissing(editor));
  const command =
    editor === "zed"
      ? [executable, `ssh://${sshHost}${sshRemoteUrlPath(target.file)}`]
      : [executable, "--remote", `ssh-remote+${sshHost}`, "--goto", ...atLine(target.file, target.line)];
  assertSafeThroughCmd(command, target.file, platform);
  return { kind: "command", command };
}

export function editorState(setting: EditorSetting, find: FindProgram = onPathOrInstalled): EditorState {
  const found = foundEditors(find);
  const opensIn =
    setting.editor === "custom"
      ? programNameOf(commandWords(setting.command)[0] ?? "") || null
      : setting.editor === "first-found"
        ? (found[0] && knownEditorNames[found[0]]) ?? null
        : knownEditorNames[setting.editor];
  return { setting, found, opensIn };
}

/** Opens an absolute path at a line in the editor Settings name; the caller decides which files a page may open. */
export function launchEditor(setting: EditorSetting, file: string, line: number) {
  Bun.spawn(editorCommand(setting, file, line), { stdin: "ignore", stdout: "ignore", stderr: "ignore" }).unref();
}

/** Opens a file on another machine in this computer's editor over SSH or with that machine's custom command. */
export function launchRemoteEditor(setting: EditorSetting, machineEditor: MachineEditorSetting, target: RemoteEditorTarget) {
  const action = remoteEditorAction(setting, machineEditor, target);
  if (action.kind === "url") return launchUrlWithSystemDefault(action.url);
  Bun.spawn(action.command, { stdin: "ignore", stdout: "ignore", stderr: "ignore" }).unref();
}
