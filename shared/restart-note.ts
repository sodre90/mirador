import { describeJob } from "./job-waits.ts";
import type { JobWait } from "./model.ts";

const RESTART_NOTE_TAG = "mirador-restart";

/** A Claude Code background task that was running before a restart and may still be alive on the machine. */
export interface SurvivingAsyncTask {
  description: string;
  taskType: string;
  outputFilePath: string | null;
}

/** What a conversation had running when the host or its agent process restarted, so the next turn does not start duplicates. */
export interface RestartBackgroundContext {
  restarted: "host" | "agent";
  asyncTasks: SurvivingAsyncTask[];
  openCommands: string[];
  ranCommands: boolean;
}

export function hasRestartBackgroundContext(
  context: RestartBackgroundContext,
  jobWaits: Pick<JobWait, "job" | "sshHost" | "message">[] = [],
): boolean {
  return context.asyncTasks.length > 0 || context.openCommands.length > 0 || context.ranCommands || jobWaits.length > 0;
}

/** Merges a newer restart snapshot with an earlier undelivered one so neither loses tasks that may still be running. */
export function mergeRestartBackgroundContext(
  earlier: RestartBackgroundContext | undefined,
  next: RestartBackgroundContext,
): RestartBackgroundContext {
  if (!earlier) return next;
  const seenTasks = new Set(earlier.asyncTasks.map((task) => `${task.taskType}\0${task.description}\0${task.outputFilePath ?? ""}`));
  const asyncTasks = [...earlier.asyncTasks];
  for (const task of next.asyncTasks) {
    const key = `${task.taskType}\0${task.description}\0${task.outputFilePath ?? ""}`;
    if (!seenTasks.has(key)) {
      seenTasks.add(key);
      asyncTasks.push(task);
    }
  }
  const openCommands = [...new Set([...earlier.openCommands, ...next.openCommands])];
  return {
    restarted: next.restarted === "host" || earlier.restarted === "host" ? "host" : "agent",
    asyncTasks,
    openCommands,
    ranCommands: earlier.ranCommands || next.ranCommands,
  };
}

/**
 * Told to the agent ahead of its next message after a host or agent-process restart when commands or background tasks
 * started beforehand may still be running on the machine even though the new agent process no longer tracks them.
 */
export function restartBackgroundNote(
  context: RestartBackgroundContext,
  jobWaits: Pick<JobWait, "job" | "sshHost" | "message">[] = [],
): string | null {
  if (!hasRestartBackgroundContext(context, jobWaits)) return null;
  const { restarted, asyncTasks, openCommands } = context;
  const lines = [
    `<${RESTART_NOTE_TAG}>`,
    restarted === "host"
      ? "Mirador restarted since your previous step, so your session is running in a new agent process."
      : "Your agent process restarted since your previous step, so your session is running in a new agent process.",
    "Background commands, servers, builds, or containers started before the restart are left running and may still be alive even though this new agent process no longer tracks them.",
  ];
  if (openCommands.length > 0) {
    lines.push("Commands that were running when the restart interrupted the turn:");
    for (const title of openCommands) lines.push(`- ${title}`);
  }
  if (asyncTasks.length > 0) {
    lines.push("Background tasks that were running before the restart:");
    for (const task of asyncTasks) {
      const output = task.outputFilePath ? ` (output: ${task.outputFilePath})` : "";
      lines.push(`- ${task.description} [${task.taskType}]${output}`);
    }
  }
  if (jobWaits.length > 0) {
    lines.push("Jobs Mirador is still waiting on for this conversation:");
    for (const wait of jobWaits) {
      lines.push(`- ${describeJob(wait)}${wait.message ? ` — on exit: ${wait.message}` : ""}`);
    }
  }
  lines.push(
    "Before starting a long-running command, server, build, or background task again, check whether the earlier one is already running (for example by checking its process, port, container, or output log) so you do not start a duplicate.",
  );
  lines.push(`</${RESTART_NOTE_TAG}>`);
  return lines.join("\n");
}

export const isRestartNote = (text: string) => text.startsWith(`<${RESTART_NOTE_TAG}>`);

/** Strips a leading restart note when an agent replays its session history as user message chunks. */
export function withoutRestartNote(text: string): string {
  if (!isRestartNote(text)) return text;
  const end = text.indexOf(`</${RESTART_NOTE_TAG}>`);
  return end === -1 ? "" : text.slice(end + `</${RESTART_NOTE_TAG}>`.length).trimStart();
}
