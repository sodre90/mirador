import { describe, expect, test } from "bun:test";
import type { PlanQuotaSample } from "../shared/canvas-plugins.ts";
import type { PlanUsageAlert } from "../shared/model.ts";
import {
  alreadyOverReply,
  armedReply,
  cancelledReply,
  msToLimitAtPace,
  planUsageAlertMessage,
  readPlanUsageAlertRequest,
  reportedPercent,
} from "../shared/plan-usage-alerts.ts";

const MINUTE = 60_000;
const NOW = Date.parse("2026-12-18T12:00:00Z");
const RESETS_AT = NOW + 2 * 60 * MINUTE;

const alert = (overrides: Partial<PlanUsageAlert> = {}): PlanUsageAlert => ({
  id: "a1",
  window: "fiveHour",
  percent: 80,
  deliver: "next-step",
  whenIdle: "next-message",
  message: null,
  since: NOW - MINUTE,
  held: null,
  ...overrides,
});

describe("readPlanUsageAlertRequest", () => {
  test("an arming request with only a percent gets the five-hour window, next-step delivery and next-message when idle", () => {
    expect(readPlanUsageAlertRequest({ percent: 80 })).toEqual({ kind: "arm", window: "fiveHour", percent: 80, deliver: "next-step", whenIdle: "next-message", message: null });
  });

  test("every field given is kept, and the message is trimmed", () => {
    expect(readPlanUsageAlertRequest({ window: "sevenDay", percent: 95, deliver: "interrupt", whenIdle: "wake", message: "  Save now  " })).toEqual({
      kind: "arm",
      window: "sevenDay",
      percent: 95,
      deliver: "interrupt",
      whenIdle: "wake",
      message: "Save now",
    });
  });

  test("a blank message is no message", () => {
    expect(readPlanUsageAlertRequest({ percent: 80, message: "   " })).toMatchObject({ kind: "arm", message: null });
  });

  test("cancel needs no percent, and names the window", () => {
    expect(readPlanUsageAlertRequest({ cancel: true })).toEqual({ kind: "cancel", window: "fiveHour" });
    expect(readPlanUsageAlertRequest({ cancel: true, window: "sevenDay" })).toEqual({ kind: "cancel", window: "sevenDay" });
  });

  test("a window, delivery or idle choice that isn't offered is told what is", () => {
    expect(readPlanUsageAlertRequest({ percent: 80, window: "monthly" })).toContain("window");
    expect(readPlanUsageAlertRequest({ percent: 80, deliver: "now" })).toContain("deliver");
    expect(readPlanUsageAlertRequest({ percent: 80, whenIdle: "later" })).toContain("whenIdle");
  });

  test("a percent that is missing, outside 1 to 100, text or not a number is refused", () => {
    for (const percent of [undefined, 0, 101, "80", Number.NaN, Infinity]) {
      expect(typeof readPlanUsageAlertRequest({ percent }), `percent ${String(percent)}`).toBe("string");
    }
  });

  test("100 and 1 are the edges that are allowed", () => {
    expect(readPlanUsageAlertRequest({ percent: 100 })).toMatchObject({ kind: "arm", percent: 100 });
    expect(readPlanUsageAlertRequest({ percent: 1 })).toMatchObject({ kind: "arm", percent: 1 });
  });

  test("a message that isn't text and a cancel that isn't true or false are refused", () => {
    expect(typeof readPlanUsageAlertRequest({ percent: 80, message: 5 })).toBe("string");
    expect(typeof readPlanUsageAlertRequest({ cancel: "yes" })).toBe("string");
  });
});

test("0.57 reported as a share counts as 57%, not 56.99999999999999", () => {
  expect(0.57 * 100).not.toBe(57);
  expect(reportedPercent(0.57 * 100)).toBe(57);
  expect(reportedPercent(81.26)).toBe(81.3);
});

describe("replies", () => {
  const current = { usedPercent: 55, resetsAt: RESETS_AT };

  test("armed with a reading names the percent now, the starts-over time, the delivery and the idle behaviour", () => {
    const reply = armedReply(alert({ percent: 80, deliver: "after-turn", whenIdle: "wake" }), current, NOW);
    expect(reply).toContain("reaches 80%");
    expect(reply).toContain("now 55%");
    expect(reply).toContain("starts over at");
    expect(reply).toContain("once your turn ends");
    expect(reply).toContain("starts a turn for you");
  });

  test("armed on a profile that hasn't reported limits lately says it may never fire, and to check plan_usage", () => {
    const reply = armedReply(alert({}), null, NOW, true);
    expect(reply).toContain("hasn't reported plan limits in the last week");
    expect(reply).toContain("API key or going through a model server");
    expect(reply).toContain("check plan_usage yourself");
    expect(armedReply(alert({}), null, NOW)).not.toContain("reported plan limits");
  });

  test("armed without a reading says none came yet, and names no starts-over time", () => {
    const reply = armedReply(alert({ deliver: "interrupt", whenIdle: "next-message" }), null, NOW);
    expect(reply).toContain("no reading yet");
    expect(reply).not.toContain("starts over at");
    expect(reply).toContain("stopping your turn");
    expect(reply).toContain("goes with the next message");
  });

  test("already over names the reading and the percent asked", () => {
    const reply = alreadyOverReply("sevenDay", 50, { usedPercent: 62, resetsAt: Date.now() + 60 * MINUTE });
    expect(reply).toContain("weekly limit");
    expect(reply).toContain("62%");
    expect(reply).toContain("50%");
    expect(reply).toContain("nothing was armed");
  });

  test("cancelled names the percent of the alert removed, or that none was armed", () => {
    expect(cancelledReply("fiveHour", alert({ percent: 70 }))).toBe("Cancelled the alert at 70% of your five-hour limit.");
    expect(cancelledReply("sevenDay", undefined)).toBe("No alert was armed for your weekly limit.");
  });
});

describe("planUsageAlertMessage", () => {
  const firing = { usedPercent: 82, resetsAt: RESETS_AT, at: NOW - 5 * MINUTE };

  test("a reading of the same cycle shows the percent and when the window starts over", () => {
    const text = planUsageAlertMessage(alert(), firing, { usedPercent: 83, resetsAt: RESETS_AT }, NOW, null);
    expect(text).toStartWith("Plan usage alert from Mirador:");
    expect(text).toContain("is at 83%");
    expect(text).toContain("you asked to hear at 80%");
    expect(text).toContain("It starts over at");
    expect(text).not.toContain("runs out in about");
  });

  test("a pace says in about how long the limit runs out", () => {
    const text = planUsageAlertMessage(alert(), firing, { usedPercent: 83, resetsAt: RESETS_AT }, NOW, 90 * MINUTE);
    expect(text).toContain("runs out in about 1 h 30 min");
  });

  test("a reading of another cycle says the window started over since, with the percent it reached", () => {
    const text = planUsageAlertMessage(alert(), firing, { usedPercent: 3, resetsAt: RESETS_AT + 300 * MINUTE }, NOW, 90 * MINUTE);
    expect(text).toContain("reached 82%");
    expect(text).toContain("started over since");
    expect(text).not.toContain("runs out in about");
  });

  test("no reading, with the window's end still ahead, says what it reached and when it starts over, not that it started over", () => {
    const text = planUsageAlertMessage(alert(), firing, null, NOW, null);
    expect(text).toContain("reached 82%");
    expect(text).toContain("It starts over at");
    expect(text).not.toContain("started over since");
  });

  test("no reading, with the window's end past, says it started over since", () => {
    expect(planUsageAlertMessage(alert(), { ...firing, resetsAt: NOW - MINUTE }, null, NOW, null)).toContain("started over since");
  });

  test("the agent's own message comes last, else the standard wrap-up line", () => {
    const own = planUsageAlertMessage(alert({ message: "Commit and stop." }), firing, null, NOW, null);
    expect(own.endsWith("\n\nCommit and stop.")).toBe(true);
    expect(own).not.toContain("Wrap up");
    const standard = planUsageAlertMessage(alert(), firing, null, NOW, null);
    expect(standard).toContain("\n\nWrap up: finish or save what you are doing");
  });

  test("the weekly alert speaks of the weekly limit", () => {
    expect(planUsageAlertMessage(alert({ window: "sevenDay" }), firing, null, NOW, null)).toContain("weekly limit");
  });
});

describe("msToLimitAtPace", () => {
  const current = { usedPercent: 80, resetsAt: RESETS_AT };
  const sample = (overrides: Partial<PlanQuotaSample> = {}): PlanQuotaSample => ({ window: "five-hour", usedPercent: 70, resetsAt: RESETS_AT, at: NOW - 30 * MINUTE, ...overrides });

  test("10 points in 30 minutes, from 70% to 80%, leaves 20 more points: about an hour", () => {
    expect(msToLimitAtPace("fiveHour", [sample()], current, NOW)).toBeCloseTo(60 * MINUTE, -3);
  });

  test("the oldest recent sample sets the pace", () => {
    const samples = [sample({ at: NOW - 40 * MINUTE, usedPercent: 40 }), sample({ at: NOW - 20 * MINUTE, usedPercent: 70 })];
    expect(msToLimitAtPace("fiveHour", samples, current, NOW)).toBeCloseTo(((100 - 80) / 40) * 40 * MINUTE, -3);
  });

  test("none without samples", () => {
    expect(msToLimitAtPace("fiveHour", [], current, NOW)).toBeNull();
  });

  test("none when the samples span too short a time", () => {
    expect(msToLimitAtPace("fiveHour", [sample({ at: NOW - 5 * MINUTE })], current, NOW)).toBeNull();
  });

  test("none when the usage did not rise", () => {
    expect(msToLimitAtPace("fiveHour", [sample({ usedPercent: 80 })], current, NOW)).toBeNull();
    expect(msToLimitAtPace("fiveHour", [sample({ usedPercent: 90 })], current, NOW)).toBeNull();
  });

  test("samples of the other window, of a model group, of another cycle or before the lookback are ignored", () => {
    const ignored = [
      sample({ window: "seven-day" }),
      sample({ group: "Gemini" }),
      sample({ resetsAt: RESETS_AT - 300 * MINUTE }),
      sample({ at: NOW - 90 * MINUTE }),
    ];
    expect(msToLimitAtPace("fiveHour", ignored, current, NOW)).toBeNull();
    expect(msToLimitAtPace("fiveHour", [...ignored, sample()], current, NOW)).toBeCloseTo(60 * MINUTE, -3);
  });

  test("the weekly window needs an hour of span and looks back a day", () => {
    const weekly = { usedPercent: 30, resetsAt: RESETS_AT };
    expect(msToLimitAtPace("sevenDay", [sample({ window: "seven-day", usedPercent: 20, at: NOW - 30 * MINUTE })], weekly, NOW)).toBeNull();
    expect(msToLimitAtPace("sevenDay", [sample({ window: "seven-day", usedPercent: 20, at: NOW - 10 * 60 * MINUTE })], weekly, NOW)).toBeCloseTo(70 * 60 * MINUTE, -3);
  });
});
