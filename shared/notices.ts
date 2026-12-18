import { englishDuration } from "./duration.ts";
import { jobWaitEndedNotice } from "./job-waits.ts";
import { harnessLabels, type HarnessId, type JobWait, type JobWaitEnd, type PlanUsageAlert, type PlanUsageAlertOutcome } from "./model.ts";
import { whatWasLeft, type Revert } from "./reverts.ts";

/** What a notice in the conversation says, for the page to put in its own language. */
export type NoticeAbout =
  | { kind: "files-put-back"; message: string; revert: Pick<Revert, "submodulesLeft" | "committed"> }
  | { kind: "turn-ended"; stopReason: string }
  | { kind: "turn-recap"; tookMs: number; filesEdited: number }
  | { kind: "signed-in" }
  | { kind: "sign-in-unfinished" }
  | { kind: "sandbox-signed-in" }
  | { kind: "sandbox-sign-in-unfinished" }
  | { kind: "usage-limit-wait-stopped" }
  | { kind: "job-wait-ended"; wait: JobWait; end: JobWaitEnd }
  | { kind: "plan-usage-alert"; alert: PlanUsageAlert; outcome: PlanUsageAlertOutcome; usedPercent: number | null }
  | { kind: "context-cleared" }
  | { kind: "agent-reloaded" }
  | { kind: "profile-changed"; profileName: string | null; agent?: HarnessId; handsOver?: true }
  | { kind: "update-available"; harness: HarnessId; installed: string; latest: string; command: string }
  | { kind: "mode"; modeId: string; modeName?: string };

/** Where the host leaves a mode's display name on the agent's mode update, since the timeline only sees stored events. */
export const MODE_NAME_META_KEY = "mirador/modeName";

function profileChangedNotice(profileName: string | null, agent: HarnessId | undefined, handsOver: boolean) {
  if (!profileName) return "Now using the agent's own setup, without a profile";
  if (!agent) return handsOver ? `Now using the profile “${profileName}”, in a fresh session that gets the conversation so far as text.` : `Now using the profile “${profileName}”`;
  const moved = `Now using ${harnessLabels[agent]}, with the profile “${profileName}”`;
  return handsOver ? `${moved}. It gets the conversation so far as text.` : moved;
}

/** A turn that ended by itself after taking this long leaves a line saying so, for a user who wasn't watching it. */
export const RECAPPED_FROM_MS = 2 * 60 * 1000;

export const turnRecapOf = (endedAt: number, { startedAt, filesEdited = 0 }: { startedAt?: number; filesEdited?: number }): NoticeAbout | null =>
  startedAt !== undefined && endedAt - startedAt >= RECAPPED_FROM_MS ? { kind: "turn-recap", tookMs: endedAt - startedAt, filesEdited } : null;

const englishFilesEdited = (count: number) => (count === 1 ? "1 file edited" : `${count} files edited`);

const englishLimit = (window: PlanUsageAlert["window"]) => (window === "fiveHour" ? "5-hour limit" : "weekly limit");

function planUsageAlertNotice({ alert, outcome, usedPercent }: Extract<NoticeAbout, { kind: "plan-usage-alert" }>) {
  const reached = `The ${englishLimit(alert.window)} reached ${usedPercent ?? alert.percent}%`;
  switch (outcome) {
    case "fired":
      return `${reached}: the agent was told`;
    case "held":
      return `${reached}: the agent hears of it with the next message it gets`;
    case "stopped":
      return `Stopped the alert at ${alert.percent}% of the ${englishLimit(alert.window)}`;
  }
}

/** The notice in English, as searches find it. */
export function englishNoticeText(about: NoticeAbout) {
  switch (about.kind) {
    case "files-put-back":
      return [`Files put back to how they were before the turn of “${about.message}”.`, whatWasLeft(about.revert)].filter(Boolean).join(" ");
    case "turn-ended":
      return `Turn ended: ${about.stopReason.replaceAll("_", " ")}`;
    case "turn-recap":
      return [`Took ${englishDuration(about.tookMs)}`, about.filesEdited > 0 && englishFilesEdited(about.filesEdited)].filter(Boolean).join(" · ");
    case "signed-in":
      return "Signed in. Send your message again.";
    case "sign-in-unfinished":
      return "Signing in did not finish.";
    case "sandbox-signed-in":
      return "Signed in for the sandbox.";
    case "sandbox-sign-in-unfinished":
      return "The sandbox sign-in did not finish.";
    case "usage-limit-wait-stopped":
      return "Stopped waiting for the usage limit to reset";
    case "job-wait-ended":
      return jobWaitEndedNotice(about.wait, about.end);
    case "plan-usage-alert":
      return planUsageAlertNotice(about);
    case "context-cleared":
      return "Context cleared: the agent starts afresh";
    case "agent-reloaded":
      return "Agent reloaded: it picks up its current settings and MCP servers";
    case "update-available":
      return `${harnessLabels[about.harness]} ${about.latest} is out; you have ${about.installed}`;
    case "profile-changed":
      return profileChangedNotice(about.profileName, about.agent, about.handsOver === true);
    case "mode":
      return `Mode: ${about.modeName ?? about.modeId}`;
  }
}
