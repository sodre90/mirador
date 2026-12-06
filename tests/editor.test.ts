import { expect, test } from "bun:test";
import { commandWords, editorCommand, editorState, foundEditors, ideaLauncherMissing, remoteEditorAction, type FindProgram } from "../host/editor.ts";
import { systemOpenUrlCommand } from "../host/system-open.ts";
import { isValidSshHost, normalizeMachineEditor, parseSshHost, remoteOpensIn } from "../shared/editors.ts";
import { englishProblem } from "../shared/host-problems.ts";

const installed =
  (...programs: string[]): FindProgram =>
  (name) =>
    programs.includes(name) ? `/bin/${name}` : null;

test("without IDEA's launcher, the host says how IDEA sets one up on the host's platform", () => {
  expect(englishProblem(ideaLauncherMissing("darwin"))).toContain("In IDEA, choose Tools › Create Command Line Launcher…");
  expect(englishProblem(ideaLauncherMissing("win32"))).toContain(`Tick Add "bin" folder to the PATH in IDEA's installer, or install IDEA with the Toolbox App, then try again.`);
  expect(englishProblem(ideaLauncherMissing("win32"))).not.toContain("Create Command Line Launcher");
});

test("each editor Mirador knows gets the file and the line its own way", () => {
  const find = installed("idea", "code", "cursor", "zed", "subl");
  expect(editorCommand({ editor: "idea" }, "/w/a.ts", 7, find)).toEqual(["/bin/idea", "--line", "7", "/w/a.ts"]);
  expect(editorCommand({ editor: "code" }, "/w/a.ts", 7, find)).toEqual(["/bin/code", "--goto", "/w/a.ts:7"]);
  expect(editorCommand({ editor: "cursor" }, "/w/a.ts", 7, find)).toEqual(["/bin/cursor", "--goto", "/w/a.ts:7"]);
  expect(editorCommand({ editor: "zed" }, "/w/a.ts", 7, find)).toEqual(["/bin/zed", "/w/a.ts:7"]);
  expect(editorCommand({ editor: "subl" }, "/w/a.ts", 7, find)).toEqual(["/bin/subl", "/w/a.ts:7"]);
});

test("the first editor found is IDEA when it is there, and the next one in order when it is not", () => {
  expect(editorCommand({ editor: "first-found" }, "/w/a.ts", 2, installed("subl", "idea"))[0]).toBe("/bin/idea");
  expect(editorCommand({ editor: "first-found" }, "/w/a.ts", 2, installed("subl", "zed"))[0]).toBe("/bin/zed");
  expect(foundEditors(installed("subl", "code"))).toEqual(["code", "subl"]);
});

test("with no editor found, or the one Settings name missing, the error says what to do", () => {
  expect(() => editorCommand({ editor: "first-found" }, "/w/a.ts", 2, installed())).toThrow("Mirador found no editor on the host");
  expect(() => editorCommand({ editor: "code" }, "/w/a.ts", 2, installed("idea"))).toThrow("VS Code's command-line launcher (code) was not found on the host's PATH");
  expect(() => editorCommand({ editor: "custom", command: "emacsclient +{line} {file}" }, "/w/a.ts", 2, installed())).toThrow("Mirador cannot find emacsclient");
});

test("a command of the owner's gets {file} and {line} filled in, each path one word, with no shell", () => {
  const find = installed("nvim", "emacsclient");
  expect(editorCommand({ editor: "custom", command: "nvim +{line} {file}" }, "/w/my file.ts", 12, find)).toEqual(["/bin/nvim", "+12", "/w/my file.ts"]);
  expect(editorCommand({ editor: "custom", command: "emacsclient -n" }, "/w/a.ts; rm -rf ~", 3, find)).toEqual(["/bin/emacsclient", "-n", "/w/a.ts; rm -rf ~"]);
});

test("a program's path with spaces in it can be quoted", () => {
  expect(commandWords(`"/Applications/Sublime Text.app/Contents/SharedSupport/bin/subl" {file}:{line}`)).toEqual(["/Applications/Sublime Text.app/Contents/SharedSupport/bin/subl", "{file}:{line}"]);
  expect(commandWords(`'my editor' --wait`)).toEqual(["my editor", "--wait"]);
});

test("buttons name the editor they open in, or none when the first one found is wanted and none is", () => {
  expect(editorState({ editor: "first-found" }, installed("cursor")).opensIn).toBe("Cursor");
  expect(editorState({ editor: "first-found" }, installed()).opensIn).toBeNull();
  expect(editorState({ editor: "zed" }, installed()).opensIn).toBe("Zed");
  expect(editorState({ editor: "custom", command: "/usr/local/bin/nvim.exe +{line} {file}" }, installed()).opensIn).toBe("nvim");
});

test("on Windows, a launcher that runs through cmd.exe doesn't get a file name cmd.exe could take for a command", () => {
  const batchLaunchers: FindProgram = (name) => (name === "code" ? "C:\\VS Code\\bin\\code.cmd" : name === "subl" ? "C:\\Sublime\\subl.exe" : null);
  expect(() => editorCommand({ editor: "code" }, "C:\\w\\a&calc.ts", 1, batchLaunchers, "win32")).toThrow("runs through cmd.exe");
  expect(() => editorCommand({ editor: "code" }, "C:\\w\\100%.ts", 1, batchLaunchers, "win32")).toThrow("runs through cmd.exe");
  expect(editorCommand({ editor: "code" }, "C:\\w\\my file (1).ts", 1, batchLaunchers, "win32")).toEqual(["C:\\VS Code\\bin\\code.cmd", "--goto", "C:\\w\\my file (1).ts:1"]);
  expect(editorCommand({ editor: "subl" }, "C:\\w\\a&b.ts", 1, batchLaunchers, "win32")).toEqual(["C:\\Sublime\\subl.exe", "C:\\w\\a&b.ts:1"]);
  expect(editorCommand({ editor: "code" }, "/w/a&b.ts", 1, batchLaunchers, "darwin")[2]).toBe("/w/a&b.ts:1");
});

test("SSH host validation accepts aliases, user@host, ports and bracketed IPv6, and rejects flags or shell characters", () => {
  expect(parseSshHost("devbox")).toEqual({ host: "devbox" });
  expect(parseSshHost("a")).toEqual({ host: "a" });
  expect(parseSshHost("alice@devbox")).toEqual({ user: "alice", host: "devbox" });
  expect(parseSshHost("alice.smith@10.0.0.5:2222")).toEqual({ user: "alice.smith", host: "10.0.0.5", port: 2222 });
  expect(parseSshHost("[::1]")).toEqual({ host: "[::1]" });
  expect(parseSshHost("alice@[fd7a:115c::1]:2222")).toEqual({ user: "alice", host: "[fd7a:115c::1]", port: 2222 });
  for (const bad of ["", "-oProxyCommand=id", "alice@-host", "host/path", "host name", "a@b@c", "host:0", "host:70000", "host:abc", "host;rm", "host?x"]) {
    expect(isValidSshHost(bad), bad).toBe(false);
  }
});

test("machine editor normalization and remote button labels follow the machine setting", () => {
  expect(normalizeMachineEditor({ sshHost: "  ", command: "  " })).toBeNull();
  expect(normalizeMachineEditor({ sshHost: " devbox ", command: "" })).toEqual({ sshHost: "devbox" });
  expect(normalizeMachineEditor({ sshHost: "", command: " /usr/local/bin/my-ed {file} " })).toEqual({ sshHost: "", command: "/usr/local/bin/my-ed {file}" });
  expect(remoteOpensIn("VS Code", null)).toBeNull();
  expect(remoteOpensIn("VS Code", { sshHost: "devbox" })).toBe("VS Code");
  expect(remoteOpensIn(null, { sshHost: "", command: "/opt/bin/remote-edit.sh {file}" })).toBe("remote-edit");
});

test("remoteEditorAction builds SSH commands for VS Code, Cursor and Zed, Gateway URLs for IDEA, and refuses Sublime", () => {
  const find = installed("idea", "code", "cursor", "zed", "subl");
  const target = { project: "/srv/app", file: "/srv/app/src/a.ts", line: 42 };
  expect(remoteEditorAction({ editor: "code" }, { sshHost: "alice@devbox" }, target, find)).toEqual({
    kind: "command",
    command: ["/bin/code", "--remote", "ssh-remote+alice@devbox", "--goto", "/srv/app/src/a.ts:42"],
  });
  expect(remoteEditorAction({ editor: "cursor" }, { sshHost: "devbox:2222" }, target, find)).toEqual({
    kind: "command",
    command: ["/bin/cursor", "--remote", "ssh-remote+devbox:2222", "--goto", "/srv/app/src/a.ts:42"],
  });
  expect(remoteEditorAction({ editor: "zed" }, { sshHost: "alice@devbox" }, { project: "/srv/app", file: "/srv/app/my file #1.ts", line: 7 }, find)).toEqual({
    kind: "command",
    command: ["/bin/zed", "ssh://alice@devbox/srv/app/my%20file%20%231.ts"],
  });
  expect(remoteEditorAction({ editor: "zed" }, { sshHost: "winbox" }, { project: "C:\\prj", file: "C:\\prj\\my file.ts", line: 3 }, find)).toEqual({
    kind: "command",
    command: ["/bin/zed", "ssh://winbox/C:/prj/my%20file.ts"],
  });
  expect(remoteEditorAction({ editor: "idea" }, { sshHost: "alice@devbox:2222" }, target, find)).toEqual({
    kind: "url",
    url: "jetbrains://gateway/ssh/environment?h=devbox&u=alice&p=2222&projectHint=%2Fsrv%2Fapp&launchIde=true",
  });
  expect(remoteEditorAction({ editor: "first-found" }, { sshHost: "devbox" }, target, installed("code", "subl"))).toEqual({
    kind: "command",
    command: ["/bin/code", "--remote", "ssh-remote+devbox", "--goto", "/srv/app/src/a.ts:42"],
  });
  expect(() => remoteEditorAction({ editor: "subl" }, { sshHost: "devbox" }, target, find)).toThrow("Sublime Text cannot open files on another machine over SSH");
});

test("remoteEditorAction supports per-machine custom commands, Settings custom commands with {ssh}, and rejects invalid paths or unsafe Windows batch args", () => {
  const find = installed("my-open", "nvim");
  const target = { project: "/srv/app", file: "/srv/app/main.ts", line: 9 };
  expect(remoteEditorAction({ editor: "subl" }, { sshHost: "devbox", command: "my-open --host {ssh} --root {project} {file}:{line}" }, target, find)).toEqual({
    kind: "command",
    command: ["/bin/my-open", "--host", "devbox", "--root", "/srv/app", "/srv/app/main.ts:9"],
  });
  expect(remoteEditorAction({ editor: "first-found" }, { sshHost: "", command: "my-open --line {line}" }, target, find)).toEqual({
    kind: "command",
    command: ["/bin/my-open", "--line", "9", "/srv/app/main.ts"],
  });
  expect(() => remoteEditorAction({ editor: "first-found" }, { sshHost: "", command: "my-open {ssh} {file}" }, target, find)).toThrow("not a valid SSH host");
  expect(remoteEditorAction({ editor: "custom", command: "my-open {ssh} {file} +{line}" }, { sshHost: "devbox" }, target, find)).toEqual({
    kind: "command",
    command: ["/bin/my-open", "devbox", "/srv/app/main.ts", "+9"],
  });
  expect(() => remoteEditorAction({ editor: "custom", command: "nvim +{line} {file}" }, { sshHost: "devbox" }, target, find)).toThrow(
    "nvim cannot open files on another machine over SSH",
  );
  expect(() => remoteEditorAction({ editor: "code" }, { sshHost: "devbox" }, { project: "relative", file: "/srv/a.ts", line: 1 }, installed("code"))).toThrow(
    "not valid to open in an editor",
  );
  expect(() => remoteEditorAction({ editor: "code" }, { sshHost: "devbox" }, { project: "/srv", file: "/srv/a\nb.ts", line: 1 }, installed("code"))).toThrow(
    "not valid to open in an editor",
  );
  expect(() => remoteEditorAction({ editor: "code" }, { sshHost: "devbox" }, { project: "/srv", file: "/srv/a.ts", line: 0 }, installed("code"))).toThrow(
    "not valid to open in an editor",
  );
  const batchCode: FindProgram = (name) => (name === "code" ? "C:\\VS Code\\bin\\code.cmd" : null);
  expect(() => remoteEditorAction({ editor: "code" }, { sshHost: "devbox" }, { project: "/srv", file: "/srv/a&calc.ts", line: 1 }, batchCode, "win32")).toThrow(
    "runs through cmd.exe",
  );
});

test("systemOpenUrlCommand passes URLs safely on every platform", () => {
  expect(systemOpenUrlCommand("jetbrains://gateway/ssh/environment?h=box", "darwin")).toEqual({
    command: ["open", "jetbrains://gateway/ssh/environment?h=box"],
    environment: {},
  });
  expect(systemOpenUrlCommand("jetbrains://gateway/ssh/environment?h=box", "linux")).toEqual({
    command: ["xdg-open", "jetbrains://gateway/ssh/environment?h=box"],
    environment: {},
  });
  expect(systemOpenUrlCommand("jetbrains://gateway/ssh/environment?h=box&u=a", "win32")).toEqual({
    command: ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", "Start-Process $env:MIRADOR_OPEN_URL"],
    environment: { MIRADOR_OPEN_URL: "jetbrains://gateway/ssh/environment?h=box&u=a" },
  });
});
