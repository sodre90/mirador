import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { chosenModel } from "../shared/config-options.ts";
import { withPrice } from "./model-names.ts";
import type { StatuslineChip } from "../shared/canvas-plugins.ts";
import type {
  ContextUsage,
  Conversation,
  KeptWarm,
  PlanQuotas,
  PluginContextHint,
  PluginStatuslineChips,
  Profile,
  PromptCache,
  PromptCacheStats,
  QuotaWindow,
  StatuslineRender,
} from "../shared/model.ts";
import { COMPACT_COMMAND } from "../shared/slash-commands.ts";
import { placedAbove, useClosing } from "./BarMenu.tsx";
import { parseAnsi, plainTextOf, type AnsiRun } from "./ansi.ts";
import { connection } from "./connection.ts";
import { hints } from "./hints.ts";
import { usePluginsOff } from "./plugin-settings.ts";
import { describedText } from "./host-error.ts";
import { openPluginWindow, useCanOpenItemWindows } from "./item-window.ts";
import { t, formatNumber } from "./i18n/index.ts";
import { readableOn } from "./readable-color.ts";
import { ProfileDot } from "./ProfileDot.tsx";
import {
  hasPromptCachePill,
  mobileQuotaWindows,
  primaryPluginSummary,
  promptCachePill,
  showsBranchOnMobileBar,
  showsModelInStatusline,
  splitChipText,
  STATUSLINE_MOBILE_VIEWPORT_PX,
  usesTwoRowStatusline,
  type PromptCacheCopy,
  type PromptCachePillModel,
} from "./statusline-format.ts";
import { drawsShapesOnly, statuslineLooks, type StatuslineLook } from "./terminal-look.ts";
import { terminalFontList, useTerminalSettings } from "./terminal-settings.ts";
import { useShownTheme } from "./theme.ts";
import {
  compactTokenCount,
  contextHint,
  contextLevel,
  formatCost,
  formatCredits,
  QUOTA_NAMES,
  quotaLabels,
  quotaPercentLabel,
  quotaShare,
  timeUntil,
  usedPercentLabel,
  usedShare,
  type QuotaName,
} from "./usage.ts";
import { randomId } from "../shared/random-id.ts";

const TERMINAL_FONT_SIZE = 12;
const TERMINAL_PADDING_X = 8;
const words = t.shell.statusline;

const REQUEST_DELAY_MS = 300;
const REFRESH_MS = 30_000;
const PREFERENCE_KEY = "mirador-statusline";

const cacheCopy: PromptCacheCopy = {
  cacheLeft: words.cacheLeft,
  cacheCold: words.cacheCold,
  cacheStats: words.cacheStats,
  warmingIn: words.warmingIn,
  warmingNow: words.warmingNow,
  warmingShort: words.warmingShort,
  keptWarmActive: words.keptWarmActive,
  keptWarmStopped: words.keptWarmStopped,
  hintCache: hints.promptCache,
  hintCacheCold: hints.promptCacheCold,
  hintCacheStats: hints.promptCacheStats,
  hintWarmingArmed: hints.promptCacheWarmingArmed,
  hintWarmingNow: hints.promptCacheWarmingNow,
  hintKeptWarmActive: hints.promptCacheKeptWarmActive,
  hintKeptWarmStopped: hints.promptCacheKeptWarmStopped,
};

/** Shown again at once when the user comes back to a conversation, while a fresh render is made. */
const lastRenders = new Map<string, StatuslineRender>();

function BranchIcon() {
  return (
    <svg className="statusline-branch-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
      <circle cx="4.5" cy="3.5" r="1.8" />
      <circle cx="11.5" cy="5.5" r="1.8" />
      <circle cx="4.5" cy="12.5" r="1.8" />
      <path d="M4.5 5.3v5.4M11.5 7.3c0 2.4-2.3 3-7 3.2" />
    </svg>
  );
}

function joinWithDividers(items: { key: string; node: ReactNode }[]) {
  return items.map(({ key, node }, index) => (
    <Fragment key={key}>
      {index > 0 && <span className="statusline-divider" aria-hidden="true" />}
      {node}
    </Fragment>
  ));
}

/** How full the context is, with the plugins' advice on it in its hint; a hint that offers to compact makes it open that advice with Compact now. */
export function ContextMeter({ conversationId, usage, advice }: { conversationId: string; usage: ContextUsage; advice: PluginContextHint[] }) {
  const share = usedShare(usage);
  const opener = useRef<HTMLButtonElement>(null);
  const popover = useRef<HTMLDivElement>(null);
  const [placement, setPlacement] = useState<CSSProperties | null>(null);
  useClosing(placement !== null, [opener, popover], () => setPlacement(null));
  const className = `usage-meter context-meter level-${contextLevel(share)}`;
  const hint = contextHint(usage, advice.map(({ text }) => text));
  const label = words.context(usedPercentLabel(usage));
  const figures = (
    <>
      <span className="usage-bar" aria-hidden="true">
        <span style={{ width: `${share * 100}%` }} />
      </span>
      <span className="usage-text">
        <span className="usage-percent">{usedPercentLabel(usage)}</span>{" "}
        <span className="usage-tokens">
          {compactTokenCount(usage.used)} / {compactTokenCount(usage.size)}
        </span>
      </span>
    </>
  );
  if (!advice.some(({ action }) => action === "compact")) {
    return (
      <span className={className} data-hint={hint} aria-label={label}>
        {figures}
      </span>
    );
  }
  const compactNow = () => {
    connection.send({ type: "conversation.prompt", conversationId, text: `/${COMPACT_COMMAND}`, imageIds: [], afterTurn: true });
    setPlacement(null);
  };
  return (
    <>
      <button
        ref={opener}
        type="button"
        className={className}
        data-hint={hint}
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={placement !== null}
        onClick={() => setPlacement(placement || !opener.current ? null : placedAbove(opener.current))}
      >
        {figures}
      </button>
      {placement && (
        <div ref={popover} className="context-advice" role="dialog" aria-label={words.contextAdvice} style={placement}>
          {advice.map(({ plugin, title, text }) => (
            <p key={plugin}>
              <strong>{title}</strong> {text}
            </p>
          ))}
          <button type="button" data-hint={hints.compactNow} onClick={compactNow}>
            {words.compactNow}
          </button>
        </div>
      )}
    </>
  );
}

function QuotaMeter({ name, window }: { name: QuotaName; window: QuotaWindow }) {
  const share = quotaShare(window);
  const percent = quotaPercentLabel(window);
  const resetsIn = window.resetsAt === null ? null : timeUntil(window.resetsAt, Date.now());
  return (
    <span
      className={`usage-meter quota-meter level-${contextLevel(share)}`}
      data-hint={hints.quota(words.quotaLimitNames[name], percent, resetsIn)}
      aria-label={words.quota(words.quotaLimitNames[name], percent, resetsIn)}
    >
      <span className="usage-bar" aria-hidden="true">
        <span style={{ width: `${share * 100}%` }} />
      </span>
      <span className="quota-text">
        <span className="quota-window">{quotaLabels[name]}</span>{" "}
        <span className="usage-percent">{percent}</span>
        {resetsIn !== null && <span className="usage-detail">{` · ${resetsIn}`}</span>}
      </span>
    </span>
  );
}

const CACHE_CLOCK_MS = 10_000;

function useCachePill(cache: PromptCache | null, stats: PromptCacheStats | null, keptWarm: KeptWarm | null): PromptCachePillModel | null {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    setNow(Date.now());
    const clock = setInterval(() => setNow(Date.now()), CACHE_CLOCK_MS);
    return () => clearInterval(clock);
  }, [cache?.expiresAt, stats?.lastRequestAt, keptWarm?.lastAt, keptWarm?.nextAt, keptWarm?.state, keptWarm?.count]);
  return promptCachePill(cache, stats, keptWarm, now, cacheCopy);
}

/** Prompt cache TTL (or hit rate and age) merged with Mirador's keep-alive status in one pill, ticking between host readings. */
function PromptCacheChip({
  cache,
  stats,
  keptWarm,
  compact = false,
}: {
  cache: PromptCache | null;
  stats: PromptCacheStats | null;
  keptWarm: KeptWarm | null;
  compact?: boolean;
}) {
  const pill = useCachePill(cache, stats, keptWarm);
  if (!pill) return null;
  const className = ["chip", "prompt-cache", pill.hasStats && "cache-stats", pill.cold && "cold", pill.warmState && `kept-warm ${pill.warmState}`]
    .filter(Boolean)
    .join(" ");
  return (
    <span className={className} data-hint={pill.hint}>
      {pill.warmingActive && <span className="kept-warm-dot" aria-hidden="true" />}
      <span className="prompt-cache-text">
        {compact ? pill.compact : pill.primary}
        {pill.meta && <span className="cache-meta">{` · ${pill.meta}`}</span>}
      </span>
    </span>
  );
}

const knownWindows = (quotas: PlanQuotas | null) =>
  QUOTA_NAMES.flatMap((name) => {
    const window = quotas?.[name];
    return window ? [{ name, window }] : [];
  });

function usePrefersCommand() {
  const [prefersCommand, setPrefersCommand] = useState(() => {
    try {
      return localStorage.getItem(PREFERENCE_KEY) !== "built-in";
    } catch {
      return true;
    }
  });
  const choose = (next: boolean) => {
    setPrefersCommand(next);
    try {
      localStorage.setItem(PREFERENCE_KEY, next ? "command" : "built-in");
    } catch {}
  };
  return [prefersCommand, choose] as const;
}

function terminalCellWidth(fontFamily: string) {
  const context = document.createElement("canvas").getContext("2d");
  if (!context) return 7.2;
  context.font = `${TERMINAL_FONT_SIZE}px ${fontFamily}`;
  return context.measureText("M".repeat(100)).width / 100;
}

/** How many terminal columns fit the element, one short so that rounding in the terminal never wraps the last glyph. */
function useColumns(element: RefObject<HTMLElement | null>, fontFamily: string) {
  const [columns, setColumns] = useState<number | null>(null);
  useEffect(() => {
    const target = element.current;
    if (!target) return;
    const measure = () => setColumns(Math.max(1, Math.floor((target.clientWidth - 2 * TERMINAL_PADDING_X) / terminalCellWidth(fontFamily)) - 1));
    measure();
    void document.fonts.load(`${TERMINAL_FONT_SIZE}px ${fontFamily}`, "M").then(measure, () => {});
    const observer = new ResizeObserver(measure);
    observer.observe(target);
    return () => observer.disconnect();
  }, [fontFamily]);
  return columns;
}

/** Measures the statusline strip's width without CSS container containment, which would trap fixed popovers inside it. */
function useElementWidth(element: RefObject<HTMLElement | null>) {
  const [width, setWidth] = useState<number | null>(null);
  useLayoutEffect(() => {
    const target = element.current;
    if (!target) return;
    const measure = () => setWidth(target.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(target);
    return () => observer.disconnect();
  }, []);
  return width;
}

function useIsMobileViewport() {
  const query = `(max-width: ${STATUSLINE_MOBILE_VIEWPORT_PX}px)`;
  const [mobile, setMobile] = useState(() => (typeof window !== "undefined" ? window.matchMedia(query).matches : false));
  useEffect(() => {
    const media = window.matchMedia(query);
    setMobile(media.matches);
    const update = (event: MediaQueryListEvent) => setMobile(event.matches);
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, [query]);
  return mobile;
}

/** Asks the host again whenever the conversation or the plugins its profile has on change, and now and then for clocks and quotas the command may show. */
function useStatuslineRender(conversation: Conversation, pluginsOff: string[], columns: number | null, runCommand: boolean) {
  const [render, setRender] = useState(() => lastRenders.get(conversation.id) ?? null);
  useEffect(() => setRender(lastRenders.get(conversation.id) ?? null), [conversation.id]);
  useEffect(() => {
    if (!columns) return;
    let latestRequest: string | null = null;
    const request = () => {
      latestRequest = randomId();
      connection.send({ type: "statusline.render", requestId: latestRequest, conversationId: conversation.id, columns, runCommand });
    };
    const stopListening = connection.onMessage((message) => {
      if (message.type !== "statusline.rendered" || message.requestId !== latestRequest) return;
      lastRenders.set(conversation.id, message.statusline);
      setRender(message.statusline);
    });
    const delayed = setTimeout(request, REQUEST_DELAY_MS);
    const refresh = setInterval(request, REFRESH_MS);
    return () => {
      clearTimeout(delayed);
      clearInterval(refresh);
      stopListening();
    };
  }, [conversation, pluginsOff, columns, runCommand]);
  return render;
}

function cssOf({ text, style }: AnsiRun, look: StatuslineLook): CSSProperties {
  const { foreground, background, bold, dim, italic, underline, inverse, strikethrough } = style;
  const drawnOnTheStrip = foreground && !background && !drawsShapesOnly(text);
  const [color, backgroundColor] = inverse
    ? [background ?? "var(--terminal-background)", foreground ?? "var(--terminal-foreground)"]
    : [drawnOnTheStrip ? readableOn(foreground, look.background, look.minimumContrast) : foreground, background];
  return {
    color: dim ? `color-mix(in srgb, ${color ?? "var(--terminal-foreground)"} 60%, transparent)` : color,
    backgroundColor,
    fontWeight: bold ? 700 : undefined,
    fontStyle: italic ? "italic" : undefined,
    textDecoration: [underline && "underline", strikethrough && "line-through"].filter(Boolean).join(" ") || undefined,
  };
}

/** The command's output drawn as a terminal would, in the app's theme. */
function TerminalText({ text, fontFamily }: { text: string; fontFamily: string }) {
  const lines = useMemo(() => parseAnsi(text), [text]);
  const look = statuslineLooks[useShownTheme()];
  const terminalColors = { "--terminal-background": look.background, "--terminal-foreground": look.foreground } as CSSProperties;
  return (
    <div
      className="statusline-terminal"
      role="img"
      aria-label={plainTextOf(lines).trim()}
      style={{ fontFamily, fontSize: TERMINAL_FONT_SIZE, paddingInline: TERMINAL_PADDING_X, ...terminalColors }}
    >
      {lines.map((runs, lineIndex) => (
        <div key={lineIndex} className="statusline-line">
          {runs.map((run, runIndex) => (
            <span key={runIndex} style={cssOf(run, look)}>
              {run.text}
            </span>
          ))}
        </div>
      ))}
    </div>
  );
}

/** A chip that opens the plugin's window first hands the window what to show, as an action of its own. */
function openFromChip(plugin: string, opens: NonNullable<StatuslineChip["opensWindow"]>) {
  if (opens !== true) connection.send({ type: "plugin-window.action", requestId: randomId(), plugin, action: opens.action });
  openPluginWindow(plugin);
}

function PluginChipContent({ text }: { text: string }) {
  const parts = splitChipText(text);
  if (!parts) return text;
  return (
    <>
      <span className="plugin-chip-label">{parts.label}</span>{" "}
      <span className="plugin-chip-value">{parts.value}</span>
    </>
  );
}

function PluginChip({ plugin, chip, opensWindow }: { plugin: string; chip: StatuslineChip; opensWindow: boolean }) {
  const canOpenWindows = useCanOpenItemWindows();
  const className = ["plugin-chip", chip.level && `level-${chip.level}`, chip.stale && "stale"].filter(Boolean).join(" ");
  const opens = opensWindow && canOpenWindows ? chip.opensWindow : undefined;
  return opens ? (
    <button type="button" className={className} data-hint={chip.hint} onClick={() => openFromChip(plugin, opens)}>
      <PluginChipContent text={chip.text} />
    </button>
  ) : (
    <span className={className} data-hint={chip.hint}>
      <PluginChipContent text={chip.text} />
    </span>
  );
}

/** Each plugin's chips, drawn together as one segmented strip. */
function PluginChips({ groups }: { groups: PluginStatuslineChips[] }) {
  return groups
    .filter(({ chips }) => chips.length > 0)
    .map(({ plugin, title, chips, hasWindow }) => (
      <span key={plugin} className="plugin-chips" role="group" aria-label={title}>
        {chips.map((chip, index) => (
          <PluginChip key={index} plugin={plugin} chip={chip} opensWindow={hasWindow} />
        ))}
      </span>
    ));
}

const showsCost = (groups: PluginStatuslineChips[]) => groups.some(({ chips }) => chips.some(({ cost }) => cost));

function MobileStatuslineSheet({
  conversationId,
  model,
  profile,
  gitBranch,
  quotas,
  account,
  meterUsage,
  usage,
  hideAgentCost,
  cachePill,
  pluginChips,
  contextHints,
  onClose,
}: {
  conversationId: string;
  model: ReturnType<typeof chosenModel>;
  profile: Profile | undefined;
  gitBranch: string | null;
  quotas: PlanQuotas | null;
  account: string | null;
  meterUsage: ContextUsage | null;
  usage: ContextUsage | null;
  hideAgentCost: boolean;
  cachePill: PromptCachePillModel | null;
  pluginChips: PluginStatuslineChips[];
  contextHints: PluginContextHint[];
  onClose: () => void;
}) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  const canOpenWindows = useCanOpenItemWindows();
  const hasContext = Boolean(meterUsage && meterUsage.size > 0);
  const quotaList = knownWindows(quotas);
  const nonEmptyPlugins = pluginChips.filter(({ chips }) => chips.length > 0);
  const showAgentCost = Boolean(usage?.cost && !hideAgentCost && !showsCost(pluginChips));
  const showCredits = usage?.credits !== undefined;
  const hasSpend = nonEmptyPlugins.length > 0 || showAgentCost || showCredits;
  const hasSession = Boolean(gitBranch || model || profile || account);
  const offersCompact = contextHints.some(({ action }) => action === "compact");
  const compactNow = () => {
    connection.send({ type: "conversation.prompt", conversationId, text: `/${COMPACT_COMMAND}`, imageIds: [], afterTurn: true });
    onClose();
  };

  return (
    <div
      className="statusline-sheet-backdrop"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="statusline-sheet" role="dialog" aria-modal="true" aria-label={contextHints.length > 0 ? words.contextAdvice : words.details}>
        <div className="statusline-sheet-grabber" aria-hidden="true" />
        <div className="statusline-sheet-header">
          <h3>{words.details}</h3>
          <button type="button" className="icon statusline-sheet-close" aria-label={t.shell.close} onClick={onClose}>
            ✕
          </button>
        </div>
        <div className="statusline-sheet-body">
          {contextHints.length > 0 && (
            <section className="statusline-sheet-section statusline-sheet-advice">
              <h4>{words.contextAdvice}</h4>
              {contextHints.map(({ plugin, title, text }) => (
                <p key={plugin}>
                  <strong>{title}</strong> {text}
                </p>
              ))}
              {offersCompact && (
                <button type="button" className="primary statusline-sheet-compact" onClick={compactNow}>
                  {words.compactNow}
                </button>
              )}
            </section>
          )}
          {hasContext && meterUsage && (
            <section className="statusline-sheet-section">
              <h4>{words.sectionContext}</h4>
              <div className={`usage-meter context-meter level-${contextLevel(usedShare(meterUsage))}`}>
                <span className="usage-bar" aria-hidden="true">
                  <span style={{ width: `${usedShare(meterUsage) * 100}%` }} />
                </span>
                <span className="usage-text">
                  <span className="usage-percent">{usedPercentLabel(meterUsage)}</span>{" "}
                  <span className="usage-tokens">
                    {compactTokenCount(meterUsage.used)} / {compactTokenCount(meterUsage.size)}
                  </span>
                </span>
              </div>
              <p className="statusline-sheet-note">
                {words.contextInUse(formatNumber(meterUsage.used), formatNumber(meterUsage.size), usedPercentLabel(meterUsage))}
              </p>
            </section>
          )}
          {cachePill && (
            <section className="statusline-sheet-section">
              <h4>{words.sectionCache}</h4>
              <div className="statusline-sheet-pill-row">
                <span
                  className={[
                    "chip",
                    "prompt-cache",
                    cachePill.hasStats && "cache-stats",
                    cachePill.cold && "cold",
                    cachePill.warmState && `kept-warm ${cachePill.warmState}`,
                  ]
                    .filter(Boolean)
                    .join(" ")}
                >
                  {cachePill.warmingActive && <span className="kept-warm-dot" aria-hidden="true" />}
                  <span className="prompt-cache-text">
                    {cachePill.primary}
                    {cachePill.meta && <span className="cache-meta">{` · ${cachePill.meta}`}</span>}
                  </span>
                </span>
              </div>
              {cachePill.hint.split("\n\n").map((paragraph, index) => (
                <p key={index} className="statusline-sheet-note">
                  {paragraph}
                </p>
              ))}
            </section>
          )}
          {quotaList.length > 0 && (
            <section className="statusline-sheet-section">
              <h4>{words.sectionQuotas}</h4>
              <div className="statusline-sheet-list">
                {quotaList.map(({ name, window }) => {
                  const share = quotaShare(window);
                  const percent = quotaPercentLabel(window);
                  const resetsIn = window.resetsAt === null ? null : timeUntil(window.resetsAt, Date.now());
                  return (
                    <div key={name} className="statusline-sheet-kv">
                      <span className="statusline-sheet-k">{words.quotaLimitNames[name]}</span>
                      <span className={`usage-meter quota-meter level-${contextLevel(share)}`}>
                        <span className="usage-bar" aria-hidden="true">
                          <span style={{ width: `${share * 100}%` }} />
                        </span>
                        <span className="quota-text">
                          <span className="usage-percent">{percent}</span>
                          {resetsIn !== null && <span className="usage-detail">{` · ${resetsIn}`}</span>}
                        </span>
                      </span>
                    </div>
                  );
                })}
              </div>
            </section>
          )}
          {hasSpend && (
            <section className="statusline-sheet-section">
              <h4>{words.sectionSpend}</h4>
              {nonEmptyPlugins.map(({ plugin, title, chips, hasWindow }) => (
                <div key={plugin} className="statusline-sheet-plugin" role="group" aria-label={title}>
                  <div className="statusline-sheet-grid">
                    {chips.map((chip, index) => {
                      const parts = splitChipText(chip.text);
                      const cellClass = ["statusline-sheet-cell", "plugin-chip", chip.level && `level-${chip.level}`, chip.stale && "stale"]
                        .filter(Boolean)
                        .join(" ");
                      const body = parts ? (
                        <>
                          <span className="statusline-sheet-cell-label plugin-chip-label">{parts.label}</span>{" "}
                          <span className="statusline-sheet-cell-value plugin-chip-value">{parts.value}</span>
                        </>
                      ) : (
                        <span className="statusline-sheet-cell-value">{chip.text}</span>
                      );
                      const opens = hasWindow && canOpenWindows ? chip.opensWindow : undefined;
                      return opens ? (
                        <button
                          key={index}
                          type="button"
                          className={cellClass}
                          data-hint={chip.hint}
                          onClick={() => {
                            openFromChip(plugin, opens);
                            onClose();
                          }}
                        >
                          {body}
                        </button>
                      ) : (
                        <span key={index} className={cellClass} data-hint={chip.hint}>
                          {body}
                        </span>
                      );
                    })}
                  </div>
                </div>
              ))}
              {showAgentCost && usage?.cost && (
                <div className="statusline-sheet-kv">
                  <span className="statusline-sheet-k">{words.costLabel}</span>
                  <span className="statusline-sheet-v">{formatCost(usage.cost)}</span>
                </div>
              )}
              {showCredits && usage?.credits !== undefined && (
                <div className="statusline-sheet-kv">
                  <span className="statusline-sheet-k">{words.creditsLabel}</span>
                  <span className="statusline-sheet-v">{formatCredits(usage.credits)}</span>
                </div>
              )}
            </section>
          )}
          {hasSession && (
            <section className="statusline-sheet-section">
              <h4>{words.sectionSession}</h4>
              <div className="statusline-sheet-list">
                {gitBranch && (
                  <div className="statusline-sheet-kv">
                    <span className="statusline-sheet-k">{words.branchLabel}</span>
                    <span className="statusline-sheet-v statusline-sheet-branch">
                      <BranchIcon />
                      <span>{gitBranch}</span>
                    </span>
                  </div>
                )}
                {model && (
                  <div className="statusline-sheet-kv">
                    <span className="statusline-sheet-k">{words.modelLabel}</span>
                    <span className="statusline-sheet-v model-chip">{withPrice(model.name, model.price)}</span>
                  </div>
                )}
                {profile && (
                  <div className="statusline-sheet-kv">
                    <span className="statusline-sheet-k">{words.profileLabel}</span>
                    <span className="statusline-sheet-v profile-chip">
                      <ProfileDot profile={profile} />
                      <span>{profile.name}</span>
                    </span>
                  </div>
                )}
                {account && (
                  <div className="statusline-sheet-kv">
                    <span className="statusline-sheet-k">{words.accountLabel}</span>
                    <span className="statusline-sheet-v account-chip">{account}</span>
                  </div>
                )}
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}

function MobileStatusline({
  conversation,
  profiles,
  gitBranch,
  quotas,
  account,
  promptCache,
  promptCacheStats,
  keptWarm,
  pluginChips,
  contextHints,
}: {
  conversation: Conversation;
  profiles: Profile[];
  gitBranch: string | null;
  quotas: PlanQuotas | null;
  account: string | null;
  promptCache: PromptCache | null;
  promptCacheStats: PromptCacheStats | null;
  keptWarm: KeptWarm | null;
  pluginChips: PluginStatuslineChips[];
  contextHints: PluginContextHint[];
}) {
  const [sheetOpen, setSheetOpen] = useState(false);
  const model = chosenModel(conversation.configOptions);
  const profile = profiles.find(({ id }) => id === conversation.profileId);
  const usage = conversation.contextUsage;
  const hideAgentCost = profile?.freeModel === true;
  const meterUsage = usage && hideAgentCost ? { ...usage, cost: null } : usage;
  const cachePill = useCachePill(promptCache, promptCacheStats, keptWarm);

  const hasContext = Boolean(meterUsage && meterUsage.size > 0);
  const hasCache = cachePill !== null;
  const pluginSummary = primaryPluginSummary(pluginChips);
  const showAgentCost = Boolean(usage?.cost && !hideAgentCost && !showsCost(pluginChips));
  const showCredits = usage?.credits !== undefined;
  const quotaItems = mobileQuotaWindows(quotas);
  const showBranch = Boolean(gitBranch && showsBranchOnMobileBar({ hasCache, hasPluginChips: pluginSummary !== null, hasQuotas: quotaItems.length > 0 }));
  const hasAdvice = contextHints.length > 0;

  return (
    <>
      <button
        type="button"
        className="statusline-chips statusline-mobile-bar"
        aria-label={words.showDetails}
        aria-haspopup="dialog"
        aria-expanded={sheetOpen}
        onClick={() => setSheetOpen(true)}
      >
        <span className="statusline-mobile-left">
          {profile?.color && <ProfileDot profile={profile} />}
          {hasContext && meterUsage && (
            <span
              className={`usage-meter context-meter level-${contextLevel(usedShare(meterUsage))}${hasAdvice ? " has-advice" : ""}`}
              aria-label={words.context(usedPercentLabel(meterUsage))}
            >
              <span className="usage-bar" aria-hidden="true">
                <span style={{ width: `${usedShare(meterUsage) * 100}%` }} />
              </span>
              <span className="usage-percent">{usedPercentLabel(meterUsage)}</span>
            </span>
          )}
          {cachePill && (
            <span
              className={[
                "chip",
                "prompt-cache",
                cachePill.hasStats && "cache-stats",
                cachePill.cold && "cold",
                cachePill.warmState && `kept-warm ${cachePill.warmState}`,
              ]
                .filter(Boolean)
                .join(" ")}
            >
              {cachePill.warmingActive && <span className="kept-warm-dot" aria-hidden="true" />}
              <span className="prompt-cache-text">
                {cachePill.compact}
                {cachePill.meta && <span className="cache-meta">{` · ${cachePill.meta}`}</span>}
              </span>
            </span>
          )}
          {showBranch && gitBranch && (
            <span className="chip branch-chip">
              <BranchIcon />
              <span className="branch-name">{gitBranch}</span>
            </span>
          )}
          {!hasContext && !hasCache && !showBranch && profile && <span className="chip profile-chip">{profile.name}</span>}
        </span>
        <span className="statusline-mobile-right">
          {quotaItems.map(({ name, window, level }) => {
            const percent = quotaPercentLabel(window);
            return (
              <span key={name} className={`usage-meter quota-meter level-${level}`} aria-label={words.quota(words.quotaLimitNames[name], percent, null)}>
                <span className="quota-text">
                  <span className="quota-window">{quotaLabels[name]}</span>{" "}
                  <span className="usage-percent">{percent}</span>
                </span>
              </span>
            );
          })}
          {pluginSummary ? (
            <span className={["statusline-mobile-spend", pluginSummary.chip.level && `level-${pluginSummary.chip.level}`, pluginSummary.chip.stale && "stale"].filter(Boolean).join(" ")}>
              <span className="statusline-mobile-spend-main">{pluginSummary.shortText}</span>
              {pluginSummary.extraCount > 0 && <span className="statusline-mobile-extra">{`+${pluginSummary.extraCount}`}</span>}
            </span>
          ) : showAgentCost && usage?.cost ? (
            <span className="chip cost-chip">{formatCost(usage.cost)}</span>
          ) : showCredits && usage?.credits !== undefined ? (
            <span className="chip credits-chip">{formatCredits(usage.credits)}</span>
          ) : !hasContext && !hasCache && showBranch && profile ? (
            <span className="chip profile-chip">{profile.name}</span>
          ) : null}
          <span className="statusline-mobile-chevron" aria-hidden="true">
            ›
          </span>
        </span>
      </button>
      {sheetOpen && (
        <MobileStatuslineSheet
          conversationId={conversation.id}
          model={model}
          profile={profile}
          gitBranch={gitBranch}
          quotas={quotas}
          account={account}
          meterUsage={meterUsage}
          usage={usage}
          hideAgentCost={hideAgentCost}
          cachePill={cachePill}
          pluginChips={pluginChips}
          contextHints={contextHints}
          onClose={() => setSheetOpen(false)}
        />
      )}
    </>
  );
}

function BuiltInStatusline({
  conversation,
  profiles,
  gitBranch,
  quotas,
  account,
  promptCache,
  promptCacheStats,
  keptWarm,
  pluginChips,
  contextHints,
  containerWidth,
  commandSwitch,
}: {
  conversation: Conversation;
  profiles: Profile[];
  gitBranch: string | null;
  quotas: PlanQuotas | null;
  account: string | null;
  promptCache: PromptCache | null;
  promptCacheStats: PromptCacheStats | null;
  keptWarm: KeptWarm | null;
  pluginChips: PluginStatuslineChips[];
  contextHints: PluginContextHint[];
  containerWidth: number | null;
  commandSwitch: ReactNode;
}) {
  const model = chosenModel(conversation.configOptions);
  const profile = profiles.find(({ id }) => id === conversation.profileId);
  const usage = conversation.contextUsage;
  const hideAgentCost = profile?.freeModel === true;
  const meterUsage = usage && hideAgentCost ? { ...usage, cost: null } : usage;

  const hasContext = Boolean(meterUsage && meterUsage.size > 0);
  const hasCache = hasPromptCachePill(promptCache, promptCacheStats, keptWarm);
  const quotaList = knownWindows(quotas);
  const hasTelemetry = hasContext || hasCache || quotaList.length > 0;

  const hasPluginChips = pluginChips.some(({ chips }) => chips.length > 0);
  const showAgentCost = Boolean(usage?.cost && !hideAgentCost && !showsCost(pluginChips));
  const showCredits = usage?.credits !== undefined;
  const hasSpend = hasPluginChips || showAgentCost || showCredits;

  const showModel = showsModelInStatusline(model, containerWidth);
  const identityItems = [
    ...(showModel && model
      ? [
          {
            key: "model",
            node: (
              <span className="chip model-chip" data-hint={hints.model}>
                {withPrice(model.name, model.price)}
              </span>
            ),
          },
        ]
      : []),
    ...(profile
      ? [
          {
            key: "profile",
            node: (
              <span className="chip profile-chip" data-hint={hints.profileChip}>
                <ProfileDot profile={profile} />
                {profile.name}
              </span>
            ),
          },
        ]
      : []),
    ...(account
      ? [
          {
            key: "account",
            node: (
              <span className="chip account-chip" data-hint={hints.accountChip}>
                {account}
              </span>
            ),
          },
        ]
      : []),
  ];
  const hasIdentity = identityItems.length > 0;
  const hasMeta = Boolean(gitBranch || hasIdentity);
  const closingItems = commandSwitch ? [...identityItems, { key: "command-switch", node: commandSwitch }] : identityItems;
  const hasClosingItems = closingItems.length > 0;

  const twoRows = usesTwoRowStatusline({
    hasTelemetry,
    hasSpend,
    hasMeta,
    hasPluginChips,
    hasQuotas: quotaList.length > 0,
    containerWidth,
  });

  const telemetry = (
    <>
      {hasContext && meterUsage && <ContextMeter conversationId={conversation.id} usage={meterUsage} advice={contextHints} />}
      {hasCache && <PromptCacheChip cache={promptCache} stats={promptCacheStats} keptWarm={keptWarm} />}
      {quotaList.map(({ name, window }) => (
        <QuotaMeter key={name} name={name} window={window} />
      ))}
    </>
  );

  const spend = (
    <>
      <PluginChips groups={pluginChips} />
      {showAgentCost && usage?.cost && (
        <span className="chip cost-chip" data-hint={hints.cost}>
          {formatCost(usage.cost)}
        </span>
      )}
      {showCredits && usage?.credits !== undefined && (
        <span className="chip credits-chip" data-hint={hints.credits}>
          {formatCredits(usage.credits)}
        </span>
      )}
    </>
  );

  const branchChip = gitBranch && (
    <span className="chip branch-chip" data-hint={`${gitBranch}\n\n${hints.gitBranch}`}>
      <BranchIcon />
      <span className="branch-name">{gitBranch}</span>
    </span>
  );

  if (twoRows) {
    return (
      <div className="statusline-chips statusline-two-rows">
        <div className="statusline-row statusline-row-telemetry">
          {hasTelemetry && <div className="statusline-group statusline-telemetry">{telemetry}</div>}
          {hasSpend && <div className="statusline-group statusline-spend">{spend}</div>}
        </div>
        <div className="statusline-row statusline-row-meta">
          {branchChip}
          {hasClosingItems && <div className="statusline-group statusline-identity">{joinWithDividers(closingItems)}</div>}
        </div>
      </div>
    );
  }

  return (
    <div className="statusline-chips statusline-single-row">
      <div className="statusline-row statusline-row-single">
        {(gitBranch || hasTelemetry) && (
          <div className="statusline-group statusline-single-left">
            {branchChip}
            {gitBranch && hasTelemetry && <span className="statusline-divider" aria-hidden="true" />}
            {telemetry}
          </div>
        )}
        {(hasSpend || hasClosingItems) && (
          <div className="statusline-group statusline-single-right">
            {spend}
            {hasSpend && hasClosingItems && <span className="statusline-divider" aria-hidden="true" />}
            {joinWithDividers(closingItems)}
          </div>
        )}
      </div>
    </div>
  );
}

export function Statusline({
  conversation,
  profiles,
  sandboxAllowed = null,
  workspacePlugins = null,
}: {
  conversation: Conversation;
  profiles: Profile[];
  sandboxAllowed?: readonly string[] | null;
  workspacePlugins?: Record<string, boolean> | null;
}) {
  const [prefersCommand, setPrefersCommand] = usePrefersCommand();
  const { fontFamily } = useTerminalSettings();
  const terminalFont = terminalFontList(fontFamily);
  const strip = useRef<HTMLElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const containerWidth = useElementWidth(strip);
  const isMobileViewport = useIsMobileViewport();
  const columns = useColumns(content, terminalFont);
  const pluginsOff = usePluginsOff(profiles, conversation.profileId, sandboxAllowed, workspacePlugins);
  const render = useStatuslineRender(conversation, pluginsOff, columns, prefersCommand);
  const commandOutput = prefersCommand ? (render?.output ?? null) : null;
  const pluginChips = render?.pluginChips ?? [];
  const contextHints = render?.contextHints ?? [];
  const promptCache = render?.promptCache ?? null;
  const promptCacheStats = render?.promptCacheStats ?? null;
  const keptWarm = render?.keptWarm ?? null;
  const usage = conversation.contextUsage;
  const advisedUsage = contextHints.length > 0 && usage && usage.size > 0 ? usage : null;
  const hasCache = hasPromptCachePill(promptCache, promptCacheStats, keptWarm);
  const showsBuiltInBar = commandOutput === null && !isMobileViewport;
  const commandFailed = prefersCommand && render?.error && (
    <span className="statusline-error" role="img" aria-label={words.commandFailed} data-hint={describedText(render.error, render.errorAbout)}>
      ⚠
    </span>
  );
  const sourceToggle = render?.command && (
    <button
      type="button"
      className="link statusline-source"
      data-hint={prefersCommand ? hints.statuslineCommand(render.command) : hints.statuslineBuiltIn(render.command)}
      onClick={() => setPrefersCommand(!prefersCommand)}
    >
      {prefersCommand ? words.builtIn : words.yours}
    </button>
  );
  const commandSwitch = (commandFailed || sourceToggle) && (
    <span className="statusline-switch">
      {commandFailed}
      {sourceToggle}
    </span>
  );

  return (
    <section className="statusline" aria-label={words.label} ref={strip}>
      <div className="statusline-content" ref={content}>
        {commandOutput !== null ? (
          <TerminalText text={commandOutput} fontFamily={terminalFont} />
        ) : isMobileViewport ? (
          <MobileStatusline
            conversation={conversation}
            profiles={profiles}
            gitBranch={render?.gitBranch ?? null}
            quotas={render?.quotas ?? null}
            account={render?.account ?? null}
            promptCache={promptCache}
            promptCacheStats={promptCacheStats}
            keptWarm={keptWarm}
            pluginChips={pluginChips}
            contextHints={contextHints}
          />
        ) : (
          <BuiltInStatusline
            conversation={conversation}
            profiles={profiles}
            gitBranch={render?.gitBranch ?? null}
            quotas={render?.quotas ?? null}
            account={render?.account ?? null}
            promptCache={promptCache}
            promptCacheStats={promptCacheStats}
            keptWarm={keptWarm}
            pluginChips={pluginChips}
            contextHints={contextHints}
            containerWidth={containerWidth}
            commandSwitch={commandSwitch}
          />
        )}
      </div>
      {commandOutput !== null && (pluginChips.length > 0 || advisedUsage || hasCache) && (
        <div className="statusline-plugins">
          {advisedUsage && <ContextMeter conversationId={conversation.id} usage={advisedUsage} advice={contextHints} />}
          {hasCache && <PromptCacheChip cache={promptCache} stats={promptCacheStats} keptWarm={keptWarm} />}
          <PluginChips groups={pluginChips} />
        </div>
      )}
      {!showsBuiltInBar && commandSwitch}
    </section>
  );
}
