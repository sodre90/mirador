import type { ChosenModel } from "../shared/config-options.ts";
import type { KeptWarm, KeptWarmStopReason, PromptCache, PromptCacheStats } from "../shared/model.ts";
import { cacheLifetimeLabel, compactTokenCount, timeSince, timeUntil } from "./usage.ts";

/** Pane width at or below which the chat header hides its model summary, so the statusline shows the model instead. */
export const STATUSLINE_NARROW_PX = 440;

/** Pane width below which a statusline holding both telemetry and session context unfolds into two structured rows. */
export const STATUSLINE_TWO_ROW_PX = 540;

/**
 * Splits a plugin chip like `"Today $25.79"` or `"Budget 85%"` into a muted label and a prominent trailing figure,
 * leaving plain text or icon chips intact. Rendering `${label} ${value}` preserves the exact text content.
 */
const CHIP_LABEL_VALUE = /^(\S.*?\S|\S) ([£$€¥₹₪₩฿₫₴₦₱]?[+-]?\d[\d.,/]*(?:[%kKmMbB×x]| [A-Z]{3})?)$/;

export function splitChipText(text: string): { label: string; value: string } | null {
  const match = CHIP_LABEL_VALUE.exec(text);
  return match ? { label: match[1]!, value: match[2]! } : null;
}

/** Shows the model in the statusline only when it carries pricing info (Copilot) or when the chat header is too narrow to show it. */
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
      return {
        text: cold ? copy.cacheCold : copy.cacheLeft(timeUntil(cache.expiresAt, now)),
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
    meta: warm!.meta,
    hint: `${base!.hint}\n\n${warm!.hint}`,
    warmState: warm!.state,
    cold: base!.cold,
    hasStats: base!.hasStats,
    warmingActive: warm!.active,
  };
}
