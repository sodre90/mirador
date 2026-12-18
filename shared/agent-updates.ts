import type { HarnessId } from "./model.ts";

/** The agents whose own program Mirador can tell the version of and run the updater of; Copilot's, Vibe's and DeepSeek Harness's updaters are not wired up. */
export type UpdatableHarness = Exclude<HarnessId, "copilot" | "vibe" | "deepseek">;

export const updatableHarnesses: UpdatableHarness[] = ["claude", "codex", "opencode", "pi", "antigravity"];

export const isUpdatableHarness = (harness: HarnessId): harness is UpdatableHarness => (updatableHarnesses as HarnessId[]).includes(harness);

/** Agents named once each, in the order Mirador lists them: a list of agents whose update notices are off, as the host keeps it. */
export const agentsListedOnce = (harnesses: unknown): UpdatableHarness[] =>
  Array.isArray(harnesses) ? updatableHarnesses.filter((harness) => harnesses.includes(harness)) : [];

export const isAgentList = (value: unknown): value is UpdatableHarness[] =>
  Array.isArray(value) && value.every((harness) => typeof harness === "string" && (updatableHarnesses as string[]).includes(harness));

/** An agent program the profiles run, as Settings › Agents lists it: one row however many profiles run it. */
export interface AgentProgram {
  harness: UpdatableHarness;
  program: string;
  version: string | null;
  /** The newer release its own updater would install; null when there is none or it can't be told. */
  newer: string | null;
  /** A profile that runs it, whose environment its updater runs with. */
  profileId: string;
}

/** An agent updater currently running in a standalone terminal from Settings › Host, so a reopened panel can follow it. */
export interface RunningAgentUpdate {
  harness: UpdatableHarness;
  program: string;
  profileId: string;
  terminalId: string;
}
