import type { PlanQuotaSample, PlanQuotaWindowKind } from "./canvas-plugins.ts";
import type { HarnessId, PlanAlertDelivery, PlanAlertFiring, PlanAlertWhenIdle, PlanUsageAlert, PlanWindowName, QuotaWindow } from "./model.ts";

export const PLAN_WINDOWS: readonly PlanWindowName[] = ["fiveHour", "sevenDay"];
export const PLAN_ALERT_DELIVERIES: readonly PlanAlertDelivery[] = ["next-step", "after-turn", "interrupt"];
export const PLAN_ALERT_WHEN_IDLE: readonly PlanAlertWhenIdle[] = ["wake", "next-message"];

/** Only these agents report their plan's usage limits with each change, so only their conversations can arm an alert. */
export const reportsPlanLimitsLive = (harness: HarnessId) => harness === "claude" || harness === "codex";

/** As plan_usage shows it: Claude reports a fraction, and 0.57 × 100 is 56.99999999999999, which must count as 57. */
export const reportedPercent = (usedPercent: number) => Math.round(usedPercent * 10) / 10;

export const sampleWindowOf = (window: PlanWindowName): PlanQuotaWindowKind => (window === "fiveHour" ? "five-hour" : "seven-day");

export type PlanUsageAlertRequest =
  | { kind: "arm"; window: PlanWindowName; percent: number; deliver: PlanAlertDelivery; whenIdle: PlanAlertWhenIdle; message: string | null }
  | { kind: "cancel"; window: PlanWindowName };

const oneOf = <T extends string>(allowed: readonly T[], value: unknown): value is T => typeof value === "string" && (allowed as readonly string[]).includes(value);

const quoted = (values: readonly string[]) => values.map((value) => `"${value}"`).join(", ");

/** What a plan_usage_alert call or `mirador when-usage` asks for, or what is wrong with it. */
export function readPlanUsageAlertRequest(body: unknown): PlanUsageAlertRequest | string {
  const { window = "fiveHour", percent, deliver = "next-step", whenIdle = "next-message", message = null, cancel = false } = (body ?? {}) as Record<string, unknown>;
  if (!oneOf(PLAN_WINDOWS, window)) return `The window is one of ${quoted(PLAN_WINDOWS)}.`;
  if (typeof cancel !== "boolean") return "cancel must be true or false.";
  if (cancel) return { kind: "cancel", window };
  if (typeof percent !== "number" || !Number.isFinite(percent) || percent < 1 || percent > 100) return "Give the percent to hear at, a number from 1 to 100 (without a % sign).";
  if (!oneOf(PLAN_ALERT_DELIVERIES, deliver)) return `deliver is one of ${quoted(PLAN_ALERT_DELIVERIES)}.`;
  if (!oneOf(PLAN_ALERT_WHEN_IDLE, whenIdle)) return `whenIdle is one of ${quoted(PLAN_ALERT_WHEN_IDLE)}.`;
  if (message !== null && typeof message !== "string") return "The message must be text.";
  return { kind: "arm", window, percent, deliver, whenIdle, message: message?.trim() || null };
}

const windowWords = (window: PlanWindowName) => (window === "fiveHour" ? "five-hour limit" : "weekly limit");

const MINUTE = 60_000;

function duration(ms: number) {
  const minutes = Math.max(1, Math.round(ms / MINUTE));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
}

const startsOver = (resetsAt: number | null, now: number) =>
  resetsAt === null ? "" : ` It starts over at ${new Date(resetsAt).toISOString()}, in ${duration(resetsAt - now)}.`;

const deliveryWords: Record<PlanAlertDelivery, string> = {
  "next-step": "at your next step, while you work",
  "after-turn": "once your turn ends, if you are working then",
  interrupt: "by stopping your turn, if you are working then",
};

const whenIdleWords: Record<PlanAlertWhenIdle, string> = {
  wake: "if you are idle then, it starts a turn for you",
  "next-message": "if you are idle then, it goes with the next message you get",
};

/**
 * The tool's or command's answer once the alert is armed. `notReportedLately`: the profile has no samples kept, so it may
 * have no plan limits at all, as with an API key or a model server.
 */
export function armedReply(alert: PlanUsageAlert, current: QuotaWindow | null, now: number, notReportedLately = false) {
  const reading = current ? `now ${reportedPercent(current.usedPercent)}%` : "no reading yet";
  const mayNeverFire = notReportedLately
    ? " This profile hasn't reported plan limits in the last week. An agent signed in with an API key or going through a model server has none, so this alert may never fire: don't count on it, and check plan_usage yourself."
    : "";
  return `Armed: when your ${windowWords(alert.window)} reaches ${alert.percent}% (${reading}), Mirador tells you ${deliveryWords[alert.deliver]}; ${whenIdleWords[alert.whenIdle]}.${current ? startsOver(current.resetsAt, now) : ""}${mayNeverFire} It fires once, also after the window starts over; arm it again after it fires if you want another. Only this conversation hears it. Arming the same window again replaces it, and cancel: true removes it.`;
}

/** Refused rather than armed: the agent should hear at once, not at its next step. */
export const alreadyOverReply = (window: PlanWindowName, percent: number, current: QuotaWindow) =>
  `Your ${windowWords(window)} is already at ${reportedPercent(current.usedPercent)}%, at or over ${percent}%, so nothing was armed.${startsOver(current.resetsAt, Date.now())} Wrap up now, or arm a higher percent.`;

export const reportsNoLimitsReply = (harness: HarnessId) =>
  `This conversation's agent (${harness}) doesn't report its plan's usage limits as it works, so an alert could never fire. Only Claude Code and Codex conversations can arm one.`;

export const cancelledReply = (window: PlanWindowName, cancelled: PlanUsageAlert | undefined) =>
  cancelled ? `Cancelled the alert at ${cancelled.percent}% of your ${windowWords(window)}.` : `No alert was armed for your ${windowWords(window)}.`;

const STANDARD_INSTRUCTION =
  "Wrap up: finish or save what you are doing, and leave the work where it can be picked up, so it doesn't stop half-way when the limit is reached.";

/**
 * What the agent is told. A warning held for the next message is written as it goes out, which may be after the window
 * started over: it then says so rather than a percent that no longer holds. Without a reading since a host restart, the
 * firing's own reset time tells.
 */
export function planUsageAlertMessage(alert: PlanUsageAlert, fired: PlanAlertFiring, current: QuotaWindow | null, now: number, msToLimit: number | null) {
  const asked = `you asked to hear at ${alert.percent}%`;
  const startedOver = current ? current.resetsAt !== fired.resetsAt : fired.resetsAt !== null && now >= fired.resetsAt;
  const reading = current && !startedOver
    ? `your ${windowWords(alert.window)} is at ${reportedPercent(current.usedPercent)}% (${asked}).${startsOver(current.resetsAt, now)}${msToLimit === null ? "" : ` At the current pace it runs out in about ${duration(msToLimit)}.`}`
    : startedOver
      ? `your ${windowWords(alert.window)} reached ${reportedPercent(fired.usedPercent)}% (${asked}), but it has started over since.`
      : `your ${windowWords(alert.window)} reached ${reportedPercent(fired.usedPercent)}% (${asked}).${startsOver(fired.resetsAt, now)}`;
  return `Plan usage alert from Mirador: ${reading} This alert is now gone; arm it again with plan_usage_alert if you want another.\n\n${alert.message ?? STANDARD_INSTRUCTION}`;
}

/** The five-hour window moves within minutes; the weekly one over hours. */
const PACE_LOOKBACK = { fiveHour: 60 * MINUTE, sevenDay: 24 * 60 * MINUTE } as const;

/** The samples msToLimitAtPace may look at, for either window. */
export const PLAN_PACE_LOOKBACK_MS = PACE_LOOKBACK.sevenDay;
const PACE_MIN_SPAN = { fiveHour: 10 * MINUTE, sevenDay: 60 * MINUTE } as const;

/**
 * How long until the window is used up at the pace of its recent samples, or null without enough of them in the window's
 * current cycle: a straight line from the oldest recent sample to the latest reading.
 */
export function msToLimitAtPace(window: PlanWindowName, samples: PlanQuotaSample[], current: QuotaWindow, now: number): number | null {
  const kind = sampleWindowOf(window);
  const recent = samples.filter((sample) => sample.window === kind && !sample.group && sample.resetsAt === current.resetsAt && sample.at >= now - PACE_LOOKBACK[window] && sample.at < now);
  const first = recent[0];
  if (!first) return null;
  const span = now - first.at;
  const rise = current.usedPercent - first.usedPercent;
  if (span < PACE_MIN_SPAN[window] || rise <= 0) return null;
  return (Math.max(0, 100 - current.usedPercent) / rise) * span;
}
