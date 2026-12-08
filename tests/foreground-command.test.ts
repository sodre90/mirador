import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AGENT_RUN_VARIABLE } from "../host/sandbox/in-vm/end-run.ts";
import { foregroundCommandOf } from "../host/sandbox/in-vm/foreground-command.ts";

const scratch = mkdtempSync(join(tmpdir(), "foreground-command-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

interface FakeProcess {
  pid: number;
  name: string;
  parent: number;
  group: number;
  foregroundGroup: number;
  mark?: string;
}

/** A /proc of these processes, each with its name, its stat as Linux writes it and the environment it started with. */
function procOf(processes: FakeProcess[]) {
  const proc = mkdtempSync(join(scratch, "proc-"));
  processes.forEach(({ pid, name, parent, group, foregroundGroup, mark }) => {
    mkdirSync(join(proc, String(pid)));
    writeFileSync(join(proc, String(pid), "stat"), `${pid} (${name}) S ${parent} ${group} 100 34816 ${foregroundGroup} 4194304 0 0\n`);
    writeFileSync(join(proc, String(pid), "comm"), `${name}\n`);
    writeFileSync(join(proc, String(pid), "environ"), ["PATH=/usr/bin", ...(mark ? [`${AGENT_RUN_VARIABLE}=${mark}`] : [])].join("\0"));
  });
  mkdirSync(join(proc, "self"));
  return proc;
}

const shell = (foregroundGroup: number): FakeProcess => ({ pid: 100, name: "bash", parent: 1, group: 100, foregroundGroup, mark: "shell-1" });

test("a shell waiting at its prompt, its own group in its terminal's foreground, runs nothing", () => {
  expect(foregroundCommandOf("shell-1", procOf([shell(100)]))).toBeNull();
});

test("a command the shell runs in the foreground is named, though its name holds spaces and brackets, and what it started is not", () => {
  const proc = procOf([
    shell(120),
    { pid: 120, name: "gradle (daemon) 9", parent: 100, group: 120, foregroundGroup: 120, mark: "shell-1" },
    { pid: 121, name: "java", parent: 120, group: 120, foregroundGroup: 120, mark: "shell-1" },
  ]);
  expect(foregroundCommandOf("shell-1", proc)).toBe("gradle (daemon) 9");
});

test("a command in the background leaves the shell at its prompt, and another shell's command is none of this one's", () => {
  const proc = procOf([
    shell(100),
    { pid: 130, name: "sleep", parent: 100, group: 130, foregroundGroup: 100, mark: "shell-1" },
    { pid: 200, name: "bash", parent: 1, group: 200, foregroundGroup: 210, mark: "shell-2" },
    { pid: 210, name: "vim", parent: 200, group: 210, foregroundGroup: 210, mark: "shell-2" },
  ]);
  expect(foregroundCommandOf("shell-1", proc)).toBeNull();
  expect(foregroundCommandOf("shell-2", proc)).toBe("vim");
});

test("a foreground group whose first process has gone is still a command, and a shell that has gone runs nothing", () => {
  const proc = procOf([shell(140), { pid: 141, name: "grep", parent: 100, group: 140, foregroundGroup: 140, mark: "shell-1" }]);
  expect(foregroundCommandOf("shell-1", proc)).toBe("a command");
  expect(foregroundCommandOf("no-such-shell", proc)).toBeNull();
});
