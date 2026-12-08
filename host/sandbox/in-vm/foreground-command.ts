// Says what runs in the foreground of a shell's terminal inside a sandbox's VM, where this computer sees only the
// process that carries the terminal: the command's name, or nothing while the shell waits at its prompt. Run as the
// agents' user, who may read their own processes alone. usage: bun foreground-command.ts <mark>
import { readFileSync } from "node:fs";
import { processesOfRun } from "./end-run.ts";

interface ProcessOnTerminal {
  pid: number;
  parent: number;
  group: number;
  foregroundGroup: number;
}

/** A process as its stat tells it, read after its name, which may hold spaces and brackets of its own; null for one gone. */
function onTerminal(proc: string, pid: number): ProcessOnTerminal | null {
  try {
    const stat = readFileSync(`${proc}/${pid}/stat`, "utf8");
    const [, parent, group, , , foregroundGroup] = stat
      .slice(stat.lastIndexOf(")") + 2)
      .split(" ")
      .map(Number);
    return { pid, parent: parent!, group: group!, foregroundGroup: foregroundGroup! };
  } catch {
    return null;
  }
}

function nameOf(proc: string, pid: number) {
  try {
    return readFileSync(`${proc}/${pid}/comm`, "utf8").trim() || null;
  } catch {
    return null;
  }
}

/**
 * What runs in the foreground of the terminal of the shell this mark names, the one of its processes that none of them
 * started; null while the shell itself waits there, as its terminal's foreground process group is then its own.
 */
export function foregroundCommandOf(mark: string, proc = "/proc"): string | null {
  const running = processesOfRun(mark, proc).flatMap((pid) => onTerminal(proc, pid) ?? []);
  const ofRun = new Set(running.map(({ pid }) => pid));
  const shell = running.find(({ parent }) => !ofRun.has(parent));
  if (!shell || shell.foregroundGroup <= 0 || shell.foregroundGroup === shell.group) return null;
  return nameOf(proc, shell.foregroundGroup) ?? "a command";
}

if (import.meta.main) {
  const [mark] = process.argv.slice(2);
  if (!mark) {
    process.stderr.write("usage: bun foreground-command.ts <mark>\n");
    process.exit(2);
  }
  process.stdout.write(foregroundCommandOf(mark) ?? "");
}
