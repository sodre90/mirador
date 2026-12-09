import type { StatuslineChip } from "../shared/canvas-plugins.ts";
import type { ChosenModel } from "../shared/config-options.ts";
import type { KeptWarm, KeptWarmStopReason, PlanQuotas, PluginStatuslineChips, PromptCache, PromptCacheStats, QuotaWindow } from "../shared/model.ts";
import { cacheLifetimeLabel, compactTokenCount, contextLevel, QUOTA_NAMES, quotaShare, timeSince, timeUntil, type ContextLevel, type QuotaName } from "./usage.ts";

/** Pane width at or below which the chat header hides its model summary, so the statusline shows the model instead. */
export const STATUSLINE_NARROW_PX = 440;

/** Pane width below which a desktop statusline holding both telemetry and session context unfolds into two structured rows. */
export const STATUSLINE_TWO_ROW_PX = 540;

/** Viewport width at or below which web Mirador switches to the phone 1-line summary bar + tap-to-inspect bottom sheet. */
export const STATUSLINE_MOBILE_VIEWPORT_PX = 640;

/**
 * Splits a plugin chip like `"Today $25.79"` or `"Budget 85%"` into a muted label and a prominent trailing figure,
 * leaving plain text or icon chips intact. Rendering `${label} ${value}` preserves the exact text content.
 */
const CHIP_LABEL_VALUE = /^(\S.*?\S|\S) ([£$€¥₹₪₩฿₫₴₦₱]?[+-]?\d[\d.,/]*(?:[%kKmMbB×x]| [A-Z]{3})?)$/;

export function splitChipText(text: string): { label: string; value: string } | null {
  const match = CHIP_LABEL_VALUE.exec(text);
  return match ? { label: match[1]!, value: match[2]! } : null;
}

/** Shows the model in the desktop statusline only when it carries pricing info (Copilot) or when the chat header is too narrow to show it. */
export const showsModelInStatusline = (model: ChosenModel | null, containerWidth: number | null) =>
  model !== null && (model.price !== null || (containerWidth !== null && containerWidth <= STATUSLINE_NARROW_PX));

/**
 * Uses the two-row structured bar whenever there are plugin chips or plan quotas, or when the pane is narrow and holds
 * both telemetry and session metadata; collapses to one row for lighter conversations.
 */
export function usesTwoRowStatusline({
  hasTelemetry,
  hasSpend,
  hasMeta,
  hasPluginChips,
  hasQuotas,
  containerWidth,
}: {
  hasTelemetry: boolean;
  hasSpend: boolean;
  hasMeta: boolean;
  hasPluginChips: boolean;
  hasQuotas: boolean;
  containerWidth: number | null;
}): boolean {
  if (!hasMeta || (!hasTelemetry && !hasSpend)) return false;
  if (hasPluginChips || hasQuotas) return true;
  return containerWidth !== null && containerWidth < STATUSLINE_TWO_ROW_PX;
}

export interface PrimaryPluginSummary {
  plugin: string;
  chip: StatuslineChip;
  /** Compact text for the 1-line phone bar: prefers just the trailing figure (e.g. "$8.97") for a multi-chip cost summary. */
  shortText: string;
  extraCount: number;
  totalCount: number;
}

/** Picks the single most urgent or representative plugin chip for a 1-line phone bar: danger → warn → cost → last chip. */
export function primaryPluginSummary(groups: PluginStatuslineChips[]): PrimaryPluginSummary | null {
  const all = groups.flatMap(({ plugin, chips }) => chips.map((chip) => ({ plugin, chip })));
  if (all.length === 0) return null;
  const picked =
    all.find(({ chip }) => chip.level === "danger") ??
    all.find(({ chip }) => chip.level === "warn") ??
    all.find(({ chip }) => chip.cost !== undefined) ??
    all.at(-1)!;
  const extraCount = all.length - 1;
  const split = picked.chip.cost !== undefined && extraCount > 0 ? splitChipText(picked.chip.text) : null;
  return {
    plugin: picked.plugin,
    chip: picked.chip,
    shortText: split ? split.value : picked.chip.text,
    extraCount,
    totalCount: all.length,
  };
}

export interface FeaturedQuota {
  name: QuotaName;
  window: QuotaWindow;
  level: ContextLevel;
  urgent: boolean;
}

/**
 * Picks the quota window to surface on a 1-line phone bar: the most used high/full window first; otherwise the most
 * used window only when the bar has room (neither plugin spend nor prompt cache is occupying it).
 */
export function featuredMobileQuota(quotas: PlanQuotas | null, barHasOtherTelemetry: boolean): FeaturedQuota | null {
  const entries = QUOTA_NAMES.flatMap((name) => {
    const window = quotas?.[name];
    return window ? [{ name, window, share: quotaShare(window), level: contextLevel(quotaShare(window)) }] : [];
  });
  if (entries.length === 0) return null;
  entries.sort((a, b) => b.share - a.share);
  const top = entries[0]!;
  const urgent = top.level !== "ok";
  if (!urgent && barHasOtherTelemetry) return null;
  return { name: top.name, window: top.window, level: top.level, urgent };
}

/** Shows the truncated branch on the 1-line phone bar when the bar isn't already packed with cache, plugin chips, or urgent quotas. */
export const showsBranchOnMobileBar = ({
  hasCache,
  hasPluginChips,
  hasUrgentQuota,
}: {
  hasCache: boolean;
  hasPluginChips: boolean;
  hasUrgentQuota: boolean;
}) => !hasCache && !hasPluginChips && !hasUrgentQuota;

export interface PromptCacheCopy {
  cacheLeft: (time: string) => string;
  cacheCold: string;
  cacheStats: (percent: string, ago: string) => string;
  warmingIn: (time: string) => string;
  warmingNow: string;
  warmingShort: string;
  keptWarmActive: (count: number) => string;
  keptWarmStopped: (count: number, ago: string) => string;
  hintCache: (lifetime: string) => string;
  hintCacheCold: string;
  hintCacheStats: (percent: string, cached: string, total: string, ago: string) => string;
  hintWarmingArmed: (next: string) => string;
  hintWarmingNow: (count: number) => string;
  hintKeptWarmActive: (count: number, ago: string, next: string) => string;
  hintKeptWarmStopped: (count: number, ago: string, reason?: KeptWarmStopReason) => string;
}

export interface PromptCachePillModel {
  primary: string;
  /** Shorter primary text for the 1-line phone bar when paired with a warm dot or count (e.g. "2m" instead of "Cache 2m"). */
  compact: string;
  meta: string | null;
  hint: string;
  warmState: KeptWarm["state"] | null;
  cold: boolean;
  hasStats: boolean;
  warmingActive: boolean;
}

function warmPartOf(keptWarm: KeptWarm, now: number, copy: PromptCacheCopy) {
  if (keptWarm.state === "pinging") {
    return {
      state: "pinging" as const,
      active: true,
      standalone: copy.warmingNow,
      meta: copy.warmingShort,
      hint: copy.hintWarmingNow(keptWarm.count),
    };
  }
  if (keptWarm.state === "armed" && keptWarm.nextAt !== null) {
    const next = timeUntil(keptWarm.nextAt, now);
    if (keptWarm.count === 0) {
      return {
        state: "armed" as const,
        active: true,
        standalone: copy.warmingIn(next),
        meta: null,
        hint: copy.hintWarmingArmed(next),
      };
    }
    const ago = timeSince(keptWarm.lastAt ?? now, now);
    return {
      state: "armed" as const,
      active: true,
      standalone: copy.keptWarmActive(keptWarm.count),
      meta: `${keptWarm.count}×`,
      hint: copy.hintKeptWarmActive(keptWarm.count, ago, next),
    };
  }
  if (keptWarm.count > 0 && keptWarm.lastAt !== null) {
    const ago = timeSince(keptWarm.lastAt, now);
    return {
      state: "stopped" as const,
      active: false,
      standalone: copy.keptWarmStopped(keptWarm.count, ago),
      meta: `${keptWarm.count}×`,
      hint: copy.hintKeptWarmStopped(keptWarm.count, ago, keptWarm.stoppedReason),
    };
  }
  return null;
}

/** True when a prompt cache pill has something to display (TTL, hit-rate stats, or active/historical keep-alive). */
export const hasPromptCachePill = (cache: PromptCache | null, stats: PromptCacheStats | null, keptWarm: KeptWarm | null) =>
  cache !== null ||
  stats !== null ||
  (keptWarm !== null &&
    (keptWarm.state === "pinging" || (keptWarm.state === "armed" && keptWarm.nextAt !== null) || (keptWarm.count > 0 && keptWarm.lastAt !== null)));

/** Merges prompt cache TTL / hit-rate stats and Mirador's keep-alive status into a single pill, keeping next-ping timing in the tooltip. */
export function promptCachePill(
  cache: PromptCache | null,
  stats: PromptCacheStats | null,
  keptWarm: KeptWarm | null,
  now: number,
  copy: PromptCacheCopy,
): PromptCachePillModel | null {
  const warm = keptWarm ? warmPartOf(keptWarm, now, copy) : null;
  const base = (() => {
    if (cache !== null) {
      const cold = cache.expiresAt <= now;
      const left = cold ? null : timeUntil(cache.expiresAt, now);
      return {
        text: cold ? copy.cacheCold : copy.cacheLeft(left!),
        compactWithWarm: cold ? copy.cacheCold : left!,
        compactAlone: cold ? copy.cacheCold : copy.cacheLeft(left!),
        hint: cold ? copy.hintCacheCold : copy.hintCache(cacheLifetimeLabel(cache.lifetimeMs)),
        cold,
        hasStats: false,
      };
    }
    if (stats !== null) {
      const ago = timeSince(stats.lastRequestAt, now);
      const percent = `${stats.hitPercent}%`;
      return {
        text: copy.cacheStats(percent, ago),
        compactWithWarm: percent,
        compactAlone: copy.cacheLeft(percent),
        hint: copy.hintCacheStats(percent, compactTokenCount(stats.cachedReadTokens), compactTokenCount(stats.totalInputTokens), ago),
        cold: false,
        hasStats: true,
      };
    }
    return null;
  })();

  if (!base && !warm) return null;
  if (base && !warm) {
    return {
      primary: base.text,
      compact: base.compactAlone,
      meta: null,
      hint: base.hint,
      warmState: null,
      cold: base.cold,
      hasStats: base.hasStats,
      warmingActive: false,
    };
  }
  if (!base && warm) {
    return {
      primary: warm.standalone,
      compact: warm.standalone,
      meta: null,
      hint: warm.hint,
      warmState: warm.state,
      cold: false,
      hasStats: false,
      warmingActive: warm.active,
    };
  }
  return {
    primary: base!.text,
    compact: base!.compactWithWarm,
    meta: warm!.meta,
    hint: `${base!.hint}\n\n${warm!.hint}`,
    warmState: warm!.state,
    cold: base!.cold,
    hasStats: base!.hasStats,
    warmingActive: warm!.active,
  };
}
