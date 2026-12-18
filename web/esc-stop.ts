import { storedChoice } from "./stored-choice.ts";
import { t } from "./i18n/index.ts";

/** Whether Esc in the message box stops the running turn at once, on a second press, or not at all. */
export type EscStops = "now" | "twice" | "never";

export const escStopsLabels: Record<EscStops, string> = t.labels.escStops;

/** How long the first Esc stays armed for the second. */
export const ESC_AGAIN_MS = 2_000;

/** What an Esc does to a running turn: stop it, wait for a second one, or nothing. A held key repeats, and never counts as the second press. */
export function escapeAction(mode: EscStops, armedUntil: number, now: number, repeat: boolean): "stop" | "arm" | "ignore" {
  if (mode === "never") return "ignore";
  if (mode === "now") return "stop";
  return now < armedUntil && !repeat ? "stop" : "arm";
}

const escStops = storedChoice<EscStops>("mirador-esc-stops", ["now", "twice", "never"], "twice");

export const setEscStops = escStops.set;
export const useEscStops = escStops.use;
