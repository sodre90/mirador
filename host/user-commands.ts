import type { Subprocess } from "bun";
import type { CommandStream, ConversationEvent } from "../shared/model.ts";
import { loginShell } from "./acp/environment.ts";
import { commandLine, commandShell } from "./command-shell.ts";
import { createProcessJob, killProcessTree, type WindowsProcessJob } from "./windows-processes.ts";

const OUTPUT_BATCH_MS = 200;
const MAX_KEPT_CHARACTERS = 1_000_000;
const SHUTDOWN_WAIT_MS = 2_000;

type Recorder = (event: ConversationEvent) => void;

/** Collects a command's output into a few events rather than one per read, and stops keeping it past a limit. */
class OutputBatcher {
  private pending: { stream: CommandStream; text: string } | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private kept = 0;

  constructor(
    private readonly commandId: string,
    private readonly record: Recorder,
  ) {}

  add(stream: CommandStream, text: string) {
    if (!text || this.kept >= MAX_KEPT_CHARACTERS) return;
    const room = MAX_KEPT_CHARACTERS - this.kept;
    const kept = text.length > room ? `${text.slice(0, room)}\n… output past ${MAX_KEPT_CHARACTERS.toLocaleString("en")} characters was not kept\n` : text;
    this.kept += text.length;
    if (this.pending && this.pending.stream !== stream) this.flush();
    this.pending = { stream, text: (this.pending?.text ?? "") + kept };
    this.timer ??= setTimeout(() => this.flush(), OUTPUT_BATCH_MS);
  }

  flush() {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (this.pending) this.record({ type: "user-command-output", commandId: this.commandId, ...this.pending });
    this.pending = null;
  }
}

/**
 * The command runs in a process group of its own, so stopping it also stops whatever the shell started. Windows has no
 * process groups, so there the Job Object is terminated first and the process tree walk catches any stragglers.
 */
function stopProcessGroup(child: Subprocess, job: WindowsProcessJob | null) {
  if (process.platform === "win32") {
    job?.terminate();
    void killProcessTree(child.pid);
    return;
  }
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {
    child.kill("SIGTERM");
  }
}

async function readInto(reader: ReadableStreamDefaultReader<Uint8Array>, onText: (text: string) => void) {
  const decoder = new TextDecoder();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      onText(decoder.decode(value, { stream: true }));
    }
    onText(decoder.decode());
  } catch {
    // Stopping a command cancels its readers so an orphan holding a pipe open cannot hang the end event.
  }
}

interface RunningCommand {
  child: Subprocess;
  stop: () => void;
}

/** Runs `!` commands from the message box with the user's login shell, without input, recording them as conversation events. */
export class UserCommandRunner {
  private readonly running = new Map<string, RunningCommand>();
  private readonly stopped = new Set<string>();

  isRunning(commandId: string) {
    return this.running.has(commandId);
  }

  async run(command: string, directory: string, environment: Record<string, string>, record: Recorder, authorId?: string) {
    const commandId = crypto.randomUUID();
    record({ type: "user-command", commandId, command, ...(authorId && { authorId }) });
    const output = new OutputBatcher(commandId, record);
    let exitCode: number | null = null;
    let job: WindowsProcessJob | null = null;
    let finished = false;
    const addOutput = (stream: CommandStream, text: string) => {
      if (!finished) output.add(stream, text);
    };
    try {
      const child = Bun.spawn(commandLine(commandShell(loginShell, environment), command, { login: true }), {
        cwd: directory,
        env: environment,
        detached: true,
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      });
      job = process.platform === "win32" ? createProcessJob(child.pid) : null;
      const stdoutReader = child.stdout.getReader();
      const stderrReader = child.stderr.getReader();
      let markStopped!: () => void;
      const stopped = new Promise<void>((resolve) => (markStopped = resolve));
      this.running.set(commandId, {
        child,
        stop: () => {
          this.stopped.add(commandId);
          stopProcessGroup(child, job);
          void stdoutReader.cancel().catch(() => {});
          void stderrReader.cancel().catch(() => {});
          markStopped();
        },
      });
      const reading = Promise.all([
        readInto(stdoutReader, (text) => addOutput("stdout", text)),
        readInto(stderrReader, (text) => addOutput("stderr", text)),
        child.exited,
      ]);
      await Promise.race([reading, stopped]);
      exitCode = child.signalCode || this.stopped.has(commandId) ? null : child.exitCode;
    } catch (error) {
      addOutput("stderr", `${error instanceof Error ? error.message : String(error)}\n`);
    } finally {
      finished = true;
      this.running.delete(commandId);
      this.stopped.delete(commandId);
      job?.close();
      output.flush();
      record({ type: "user-command-ended", commandId, exitCode });
    }
  }

  stop(commandId: string) {
    this.running.get(commandId)?.stop();
  }

  /** Waits for the commands to exit, as the terminals' shutdown does for its shells. */
  async shutdown() {
    const exits = [...this.running.values()].map(({ child }) => child.exited);
    [...this.running.keys()].forEach((commandId) => this.stop(commandId));
    await Promise.race([Promise.all(exits), Bun.sleep(SHUTDOWN_WAIT_MS)]);
  }
}
