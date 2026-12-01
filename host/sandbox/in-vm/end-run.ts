// Ends an agent's run inside a sandbox's VM, where no signal sent to its process on this computer reaches it: every
// process whose environment carries the run's mark, the agent's tools too, each halted before any is killed. Run as the
// agents' user, who may read and signal their own processes alone. usage: bun end-run.ts <mark>
import { readdirSync, readFileSync } from "node:fs";

/** The variable of an agent's environment that marks it, and all it starts, as of one run. */
export const AGENT_RUN_VARIABLE = "MIRADOR_AGENT_RUN";

/** How often the VM's processes are looked through: one started before its parent was halted is found the next time. */
const MOST_LOOKS = 30;
const BETWEEN_LOOKS_MS = 100;

const isProcessId = (name: string) => /^\d+$/.test(name);

/** A process's environment as it started, empty for one gone, ended or another user's. */
function environmentOf(proc: string, pid: string) {
  try {
    return readFileSync(`${proc}/${pid}/environ`, "utf8").split("\0");
  } catch {
    return [];
  }
}

/** The processes of the run this mark names, but the one asking. */
export function processesOfRun(mark: string, proc = "/proc"): number[] {
  const marked = `${AGENT_RUN_VARIABLE}=${mark}`;
  return readdirSync(proc)
    .filter(isProcessId)
    .filter((pid) => environmentOf(proc, pid).includes(marked))
    .map(Number)
    .filter((pid) => pid !== process.pid);
}

const signalled = (signal: NodeJS.Signals) => (pid: number) => {
  try {
    process.kill(pid, signal);
  } catch {}
};

/** Whether the run ended: none of its processes is left once they are all killed, however many each started meanwhile. */
export async function endRun(mark: string): Promise<boolean> {
  for (let look = 0; look < MOST_LOOKS; look++) {
    const running = processesOfRun(mark);
    if (running.length === 0) return true;
    running.forEach(signalled("SIGSTOP"));
    running.forEach(signalled("SIGKILL"));
    await Bun.sleep(BETWEEN_LOOKS_MS);
  }
  return processesOfRun(mark).length === 0;
}

if (import.meta.main) {
  const [mark] = process.argv.slice(2);
  if (!mark) {
    process.stderr.write("usage: bun end-run.ts <mark>\n");
    process.exit(2);
  }
  process.exit((await endRun(mark)) ? 0 : 1);
}
