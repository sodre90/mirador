import { describe, expect, test } from "bun:test";
import type { ChosenModel } from "../shared/config-options.ts";
import type { KeptWarm, PlanQuotas, PluginStatuslineChips, PromptCache, PromptCacheStats } from "../shared/model.ts";
import {
  hasPromptCachePill,
  mobileQuotaWindows,
  primaryPluginSummary,
  promptCachePill,
  showsBranchOnMobileBar,
  showsModelInStatusline,
  splitChipText,
  STATUSLINE_NARROW_PX,
  STATUSLINE_TWO_ROW_PX,
  usesTwoRowStatusline,
  type PromptCacheCopy,
} from "../web/statusline-format.ts";

const MINUTE = 60_000;
const NOW = 1_700_000_000_000;

const copy: PromptCacheCopy = {
  cacheLeft: (time) => `Cache ${time}`,
  cacheCold: "Cache cold",
  cacheStats: (percent, ago) => `Cache ${percent} · ${ago} ago`,
  warmingIn: (time) => `Warming in ${time}`,
  warmingNow: "Warming…",
  warmingShort: "warming…",
  keptWarmActive: (count) => `Kept warm · ${count}×`,
  keptWarmStopped: (count, ago) => `Kept warm ${ago} ago · ${count}×`,
  hintCache: (lifetime) => `Cache lasts ${lifetime}.`,
  hintCacheCold: "Cache ran out.",
  hintCacheStats: (percent, cached, total, ago) => `Hit rate ${percent} (${cached}/${total}), ${ago} ago.`,
  hintWarmingArmed: (next) => `First keep-alive in ${next}.`,
  hintWarmingNow: (count) => `Warming now (${count} sent).`,
  hintKeptWarmActive: (count, ago, next) => `Kept warm ${count}x, last ${ago} ago. Next in ${next}.`,
  hintKeptWarmStopped: (count, ago, reason) => `Stopped after ${count}x (${ago} ago${reason ? `: ${reason}` : ""}).`,
};

describe("splitChipText", () => {
  test("splits label and trailing currency, percentage, ratio, or unit figures", () => {
    expect(splitChipText("Today $25.79")).toEqual({ label: "Today", value: "$25.79" });
    expect(splitChipText("Week $58.59")).toEqual({ label: "Week", value: "$58.59" });
    expect(splitChipText("Month $294")).toEqual({ label: "Month", value: "$294" });
    expect(splitChipText("Session $8.97")).toEqual({ label: "Session", value: "$8.97" });
    expect(splitChipText("Month €294.50")).toEqual({ label: "Month", value: "€294.50" });
    expect(splitChipText("Budget 85%")).toEqual({ label: "Budget", value: "85%" });
    expect(splitChipText("Used 12/50")).toEqual({ label: "Used", value: "12/50" });
    expect(splitChipText("Tokens 1.4M")).toEqual({ label: "Tokens", value: "1.4M" });
    expect(splitChipText("Spend 12.50 USD")).toEqual({ label: "Spend", value: "12.50 USD" });
  });

  test("leaves icons, bare numbers, and plain-text chips unsplit", () => {
    expect(splitChipText("⏱")).toBeNull();
    expect(splitChipText("Total basic")).toBeNull();
    expect(splitChipText("$8.97")).toBeNull();
    expect(splitChipText("3 cards")).toBeNull();
  });
});

describe("showsModelInStatusline", () => {
  const plain: ChosenModel = { id: "opus", name: "claude-opus[1m]", price: null };
  const priced: ChosenModel = { id: "opus", name: "Claude Opus", price: { category: "high", multiplier: "15x" } };

  test("hides plain models while the header has room, and shows them when narrow or priced", () => {
    expect(showsModelInStatusline(null, 300)).toBe(false);
    expect(showsModelInStatusline(plain, null)).toBe(false);
    expect(showsModelInStatusline(plain, STATUSLINE_NARROW_PX + 1)).toBe(false);
    expect(showsModelInStatusline(plain, STATUSLINE_NARROW_PX)).toBe(true);
    expect(showsModelInStatusline(priced, 1200)).toBe(true);
  });
});

describe("usesTwoRowStatusline", () => {
  test("uses two rows for plugin chips, plan quotas, or narrow panes with both sections, and collapses otherwise", () => {
    expect(usesTwoRowStatusline({ hasTelemetry: true, hasSpend: true, hasMeta: true, hasPluginChips: true, hasQuotas: false, containerWidth: 900 })).toBe(true);
    expect(usesTwoRowStatusline({ hasTelemetry: true, hasSpend: false, hasMeta: true, hasPluginChips: false, hasQuotas: true, containerWidth: 900 })).toBe(true);
    expect(usesTwoRowStatusline({ hasTelemetry: true, hasSpend: false, hasMeta: true, hasPluginChips: false, hasQuotas: false, containerWidth: STATUSLINE_TWO_ROW_PX - 1 })).toBe(true);
    expect(usesTwoRowStatusline({ hasTelemetry: true, hasSpend: true, hasMeta: true, hasPluginChips: false, hasQuotas: false, containerWidth: STATUSLINE_TWO_ROW_PX })).toBe(false);
    expect(usesTwoRowStatusline({ hasTelemetry: false, hasSpend: false, hasMeta: true, hasPluginChips: false, hasQuotas: false, containerWidth: 320 })).toBe(false);
    expect(usesTwoRowStatusline({ hasTelemetry: true, hasSpend: true, hasMeta: false, hasPluginChips: true, hasQuotas: true, containerWidth: 320 })).toBe(false);
  });
});

describe("promptCachePill", () => {
  const freshCache: PromptCache = { expiresAt: NOW + 2 * MINUTE, lifetimeMs: 5 * MINUTE };
  const coldCache: PromptCache = { expiresAt: NOW - MINUTE, lifetimeMs: 5 * MINUTE };
  const stats: PromptCacheStats = { hitPercent: 78, lastRequestAt: NOW - 12 * MINUTE, cachedReadTokens: 78_000, totalInputTokens: 100_000 };

  test("returns null when there is no cache, stats, or displayable keep-alive state", () => {
    const emptyStopped: KeptWarm = { state: "stopped", count: 0, lastAt: null, nextAt: null };
    expect(hasPromptCachePill(null, null, null)).toBe(false);
    expect(hasPromptCachePill(null, null, emptyStopped)).toBe(false);
    expect(promptCachePill(null, null, emptyStopped, NOW, copy)).toBeNull();
  });

  test("merges fresh cache TTL and active keep-alive count into one pill, keeping the next timer in the tooltip", () => {
    const armed: KeptWarm = { state: "armed", count: 1, lastAt: NOW - MINUTE, nextAt: NOW + MINUTE };
    expect(promptCachePill(freshCache, null, armed, NOW, copy)).toEqual({
      primary: "Cache 2m",
      compact: "2m",
      meta: "1×",
      hint: "Cache lasts 5m.\n\nKept warm 1x, last 1m ago. Next in 1m.",
      warmState: "armed",
      cold: false,
      hasStats: false,
      warmingActive: true,
    });
  });

  test("shows an armed dot without a redundant count before the first ping", () => {
    const firstArmed: KeptWarm = { state: "armed", count: 0, lastAt: null, nextAt: NOW + 3 * MINUTE };
    expect(promptCachePill(freshCache, null, firstArmed, NOW, copy)).toEqual({
      primary: "Cache 2m",
      compact: "2m",
      meta: null,
      hint: "Cache lasts 5m.\n\nFirst keep-alive in 3m.",
      warmState: "armed",
      cold: false,
      hasStats: false,
      warmingActive: true,
    });
  });

  test("merges pinging and stopped states with both TTL caches and Antigravity hit-rate stats", () => {
    const pinging: KeptWarm = { state: "pinging", count: 2, lastAt: NOW - 2 * MINUTE, nextAt: null };
    expect(promptCachePill(freshCache, null, pinging, NOW, copy)).toMatchObject({
      primary: "Cache 2m",
      compact: "2m",
      meta: "warming…",
      warmState: "pinging",
      warmingActive: true,
    });

    const stopped: KeptWarm = { state: "stopped", count: 3, lastAt: NOW - 5 * MINUTE, nextAt: null, stoppedReason: "compacted" };
    expect(promptCachePill(coldCache, null, stopped, NOW, copy)).toEqual({
      primary: "Cache cold",
      compact: "Cache cold",
      meta: "3×",
      hint: "Cache ran out.\n\nStopped after 3x (5m ago: compacted).",
      warmState: "stopped",
      cold: true,
      hasStats: false,
      warmingActive: false,
    });

    expect(promptCachePill(null, stats, stopped, NOW, copy)).toEqual({
      primary: "Cache 78% · 12m ago",
      compact: "78%",
      meta: "3×",
      hint: "Hit rate 78% (78k/100k), 12m ago.\n\nStopped after 3x (5m ago: compacted).",
      warmState: "stopped",
      cold: false,
      hasStats: true,
      warmingActive: false,
    });

    expect(promptCachePill(null, stats, null, NOW, copy)).toMatchObject({
      primary: "Cache 78% · 12m ago",
      compact: "Cache 78%",
    });
  });

  test("renders standalone keep-alive wording when the harness provides neither TTL nor cache stats", () => {
    const armedFirst: KeptWarm = { state: "armed", count: 0, lastAt: null, nextAt: NOW + 4 * MINUTE };
    expect(promptCachePill(null, null, armedFirst, NOW, copy)).toMatchObject({
      primary: "Warming in 4m",
      compact: "Warming in 4m",
      meta: null,
      warmState: "armed",
      warmingActive: true,
    });

    const armedRepeat: KeptWarm = { state: "armed", count: 2, lastAt: NOW - MINUTE, nextAt: NOW + 3 * MINUTE };
    expect(promptCachePill(null, null, armedRepeat, NOW, copy)).toMatchObject({
      primary: "Kept warm · 2×",
      compact: "Kept warm · 2×",
      meta: null,
      hint: "Kept warm 2x, last 1m ago. Next in 3m.",
      warmState: "armed",
      warmingActive: true,
    });
  });
});

describe("mobile summary helpers", () => {
  test("primaryPluginSummary prioritizes danger, then warn, then cost, then last chip, shortening multi-chip cost text", () => {
    expect(primaryPluginSummary([])).toBeNull();
    const litellm: PluginStatuslineChips[] = [
      {
        plugin: "litellm",
        title: "LiteLLM",
        hasWindow: true,
        chips: [
          { text: "Today $25.79" },
          { text: "Week $58.59" },
          { text: "Month $294" },
          { text: "Session $8.97", cost: { amount: 8.97, currency: "USD" } },
        ],
      },
    ];
    expect(primaryPluginSummary(litellm)).toMatchObject({
      plugin: "litellm",
      shortText: "$8.97",
      extraCount: 3,
      totalCount: 4,
    });

    const warned: PluginStatuslineChips[] = [
      {
        plugin: "meter",
        title: "Meter",
        hasWindow: false,
        chips: [{ text: "⏱" }, { text: "Total basic", level: "warn" }, { text: "Session $1.25", cost: { amount: 1.25, currency: "USD" } }],
      },
    ];
    expect(primaryPluginSummary(warned)).toMatchObject({ shortText: "Total basic", extraCount: 2 });

    const danger: PluginStatuslineChips[] = [
      {
        plugin: "meter",
        title: "Meter",
        hasWindow: false,
        chips: [{ text: "Warned", level: "warn" }, { text: "Over limit", level: "danger" }],
      },
    ];
    expect(primaryPluginSummary(danger)).toMatchObject({ shortText: "Over limit", extraCount: 1 });

    const single: PluginStatuslineChips[] = [{ plugin: "board", title: "Board", hasWindow: false, chips: [{ text: "3 cards" }] }];
    expect(primaryPluginSummary(single)).toMatchObject({ shortText: "3 cards", extraCount: 0, totalCount: 1 });
  });

  test("mobileQuotaWindows keeps all known plan limits on the one-line bar regardless of level", () => {
    const calm: PlanQuotas = { fiveHour: { usedPercent: 30, resetsAt: null }, sevenDay: { usedPercent: 50, resetsAt: null } };
    const mixed: PlanQuotas = { fiveHour: { usedPercent: 30, resetsAt: null }, sevenDay: { usedPercent: 88, resetsAt: null } };
    expect(mobileQuotaWindows(null)).toEqual([]);
    expect(mobileQuotaWindows(calm).map(({ name, level }) => ({ name, level }))).toEqual([
      { name: "fiveHour", level: "ok" },
      { name: "sevenDay", level: "ok" },
    ]);
    expect(mobileQuotaWindows(mixed).map(({ name, level }) => ({ name, level }))).toEqual([
      { name: "fiveHour", level: "ok" },
      { name: "sevenDay", level: "high" },
    ]);
  });

  test("showsBranchOnMobileBar keeps the branch inline only when the bar is not crowded", () => {
    expect(showsBranchOnMobileBar({ hasCache: false, hasPluginChips: false, hasQuotas: false })).toBe(true);
    expect(showsBranchOnMobileBar({ hasCache: true, hasPluginChips: false, hasQuotas: false })).toBe(false);
    expect(showsBranchOnMobileBar({ hasCache: false, hasPluginChips: true, hasQuotas: false })).toBe(false);
    expect(showsBranchOnMobileBar({ hasCache: false, hasPluginChips: false, hasQuotas: true })).toBe(false);
  });
});
