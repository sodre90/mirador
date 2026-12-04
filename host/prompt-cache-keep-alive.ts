import type { KeptWarm, KeptWarmStopReason, TurnUsage } from "../shared/model.ts";
import type { ModelRequest } from "./claude-requests.ts";

/** What Mirador sends the agent to keep the prompt cache warm while the user is away. */
export const KEEP_WARM_PROMPT = "Mirador is keeping the prompt cache warm while the user is away. Reply with just: ok. Use no tools.";

const MINUTE_MS = 60_000;
/** A keep-alive goes this long after the request before it, inside the five minutes the cache lives from a request's start. */
export const KEEP_WARM_EVERY_MS = 4 * MINUTE_MS + 40_000;
/** How long after the user's last request the cache is kept warm at most; a long conversation is compacted then. */
export const KEEP_WARM_FOR_MS = 60 * MINUTE_MS;
/**
 * How long a canvas question waits inside a tool call on a profile that keeps the prompt cache warm: just short of
 * the first keep-alive so the agent can end its turn while the cache is still warm and keep-alives can take over.
 */
export const keepWarmAskWaitMs = (everyMs = KEEP_WARM_EVERY_MS) => Math.round(everyMs * 0.85);
/** A request found due this little ahead goes now rather than wait for so short a timer. */
const DUE_WITHIN_MS = 1_000;

const FIVE_MINUTE_WRITE = 1.25;
/** Providers with implicit caching (no cache-write surcharge) charge uncached input at 1x when the cache expires. */
const UNCACHED_REWRITE = 1;
const OUTPUT = 5;
/** About what a keep-alive costs beside re-reading the cache, in uncached input tokens, until one has been measured. */
const FIRST_GUESS_OVERHEAD = 2_000;
const CACHE_READ = 0.1;
/** Models whose cache reads cost less than a tenth of an uncached input token, as Anthropic prices them. */
const CHEAPER_CACHE_READS: { named: RegExp; cacheRead: number }[] = [
  { named: /(?:fable|mythos)-5-[12]\b/, cacheRead: 0.025 },
  { named: /(?:opus|sonnet)-5-5\b/, cacheRead: 0.05 },
];

/** The variable that sets how much context Claude Code's own idle compaction starts at. */
export const IDLE_COMPACT_MIN_TOKENS = "CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS";
const IDLE_COMPACTION_FROM_TOKENS = 200_000;
const IDLE_COMPACTION_FROM_TOKENS_AT_LEAST = 100_000;

/** How much context a conversation is compacted at once kept warm no longer, as Claude Code's own idle compaction reads its setting. */
export const idleCompactionFrom = (setting: string | undefined) => Math.max(IDLE_COMPACTION_FROM_TOKENS_AT_LEAST, Number(setting) || IDLE_COMPACTION_FROM_TOKENS);

export const cacheReadRatioOf = (model: string) => CHEAPER_CACHE_READS.find(({ named }) => named.test(model))?.cacheRead ?? CACHE_READ;

const writtenOf = ({ cachedWriteTokens }: ModelRequest) => cachedWriteTokens.fiveMinutes + cachedWriteTokens.oneHour;
/** What of a request the cache holds once it is answered. */
export const cachedAfter = (request: ModelRequest) => request.cachedReadTokens + writtenOf(request);
export const contextOf = (request: ModelRequest) => request.inputTokens + cachedAfter(request);

/** The cache lives as long as the last request that wrote some asked: a request that wrote none tells nothing of it. */
const onFiveMinuteCache = (requests: ModelRequest[]) => requests.findLast((request) => writtenOf(request) > 0)?.cachedWriteTokens.oneHour === 0;

/** What a keep-alive cost beside re-reading the cache: its message, written to the cache, and its answer. */
export const overheadOf = (keepAlive: ModelRequest) => keepAlive.inputTokens + writtenOf(keepAlive) * FIVE_MINUTE_WRITE + keepAlive.outputTokens * OUTPUT;

/** Same overhead as `overheadOf`, from the ACP usage of a single-request keep-alive turn. */
export const usageOverheadOf = (usage: TurnUsage) => usage.inputTokens + usage.cachedWriteTokens * FIVE_MINUTE_WRITE + usage.outputTokens * OUTPUT;

/** As many keep-alives as cost less, together, than rewriting or re-reading what the cache holds again. */
export function keepAlivesWorth(cached: number, model: string, overhead: number, writeRatio = FIVE_MINUTE_WRITE) {
  const cacheRead = cacheReadRatioOf(model);
  return Math.max(0, Math.floor((cached * (writeRatio - cacheRead)) / (cached * cacheRead + overhead)));
}

/** A keep-alive that read much less than the request before it left cached found the cache gone already, so keeping it warm failed. */
export const foundCacheGone = (keepAlive: ModelRequest, before: ModelRequest) => keepAlive.cachedReadTokens < cachedAfter(before) / 2;

/** Same check from a keep-alive's ACP usage: if less than half of its input (or what the previous ping left cached) came from the cache, it missed. */
export function foundUsageCacheGone(usage: TurnUsage, expectedCached = 0) {
  const totalInput = usage.inputTokens + usage.cachedReadTokens + usage.cachedWriteTokens;
  return totalInput === 0 || usage.cachedReadTokens < Math.max(totalInput, expectedCached) / 2;
}

/** What a non-Claude turn knows when it ends, for scheduling keep-alives without a per-request transcript. */
export interface TurnToKeepWarm {
  /** When the turn's last model request started (or when the turn ended, where unknown). */
  lastRequestAt: number;
  /** The model that answered the turn, for cache-read pricing; empty where unknown. */
  model: string;
  /** The conversation's context size after the turn; null where unknown. */
  contextTokens: number | null;
  /** Whether the agent reported ACP token usage for the turn; false falls back to the one-hour cap until a ping reports usage. */
  reportsUsage: boolean;
  /** Whether the turn wrote explicit cache tokens (1.25x write surcharge); false uses 1x uncached rewrite cost. */
  wroteCache: boolean;
}

export interface KeepAliveReply {
  answered: boolean;
  /** The keep-alive turn's ACP token usage, where the agent reported it. */
  usage?: TurnUsage | null;
}

export interface KeepAliveHost {
  /** The conversation's model requests of the last hours, oldest first, as Claude Code's transcript tells them; null for harnesses without one. */
  recentRequestsOf(conversationId: string): Promise<ModelRequest[] | null>;
  /** The conversation's current context size from ACP usage_update; null where unknown. */
  contextTokensOf?(conversationId: string): number | null;
  /** The conversation sits idle on a live session, and its profile keeps the cache warm. */
  mayKeepWarm(conversationId: string): boolean;
  /** Sends a keep-alive outside any turn, and settles once it is answered. */
  sendKeepAlive(conversationId: string): Promise<KeepAliveReply>;
  /** Whether a conversation with this much context is compacted once it is kept warm no longer. */
  compactsAt(conversationId: string, contextTokens: number): boolean;
  compact(conversationId: string): Promise<void>;
  keptWarmChanged(conversationId: string): void;
}

export interface KeepAliveClock {
  now(): number;
  /** Runs `run` after `ms`; returns what cancels it. */
  after(ms: number, run: () => void): () => void;
}

const realClock: KeepAliveClock = {
  now: Date.now,
  after: (ms, run) => {
    const timer = setTimeout(run, ms);
    timer.unref?.();
    return () => clearTimeout(timer);
  },
};

/** The time since the user's last turn, while the conversation's cache is kept warm, and what was sent so far. */
interface IdleStretch {
  mode: "transcript" | "acp";
  /** `"pending"` while checking eligibility or when no keep-alive is worth sending; otherwise the state shown in the statusline. */
  state: "pending" | KeptWarm["state"];
  /** When the user's last request started; the stretch lasts `keepWarmFor` from it at most. */
  since: number;
  /** What that request left in the cache, and on which model, which the keep-alives are worth keeping warm. */
  cached: number;
  /** What the previous ACP keep-alive left cached, to spot a mid-stretch cache eviction. */
  lastCached: number;
  model: string;
  writeRatio: number;
  most: number;
  count: number;
  lastAt: number | null;
  nextAt: number | null;
  stoppedReason?: KeptWarmStopReason;
  cancelTimer: () => void;
}

/**
 * Keeps a conversation's five-minute prompt cache warm while its user is away: after each turn that ended,
 * a keep-alive goes shortly before the cache would expire, and again after each one, for as long as their cost stays
 * below writing or re-reading the cache again, and an hour at most. In the slot after the last one a long conversation
 * is compacted, while its cache is still warm. A turn starting disarms it.
 */
export class PromptCacheKeepAlive {
  private readonly stretches = new Map<string, IdleStretch>();

  constructor(
    private readonly host: KeepAliveHost,
    private readonly every = KEEP_WARM_EVERY_MS,
    private readonly keepWarmFor = KEEP_WARM_FOR_MS,
    private readonly clock: KeepAliveClock = realClock,
  ) {}

  /** Starts keeping the cache warm from the turn's last request on. Settles once the first keep-alive is scheduled, or found not worth it. */
  async armAfterTurn(conversationId: string, turn?: TurnToKeepWarm) {
    this.disarm(conversationId);
    const stretch: IdleStretch = {
      mode: "transcript",
      state: "pending",
      since: this.clock.now(),
      cached: 0,
      lastCached: 0,
      model: "",
      writeRatio: FIVE_MINUTE_WRITE,
      most: 0,
      count: 0,
      lastAt: null,
      nextAt: null,
      cancelTimer: () => {},
    };
    this.stretches.set(conversationId, stretch);
    const requests = await this.host.recentRequestsOf(conversationId);
    if (!this.isCurrent(conversationId, stretch)) return;
    if (requests !== null) {
      const last = requests.at(-1);
      if (!last || !onFiveMinuteCache(requests) || !this.host.mayKeepWarm(conversationId)) {
        this.stretches.delete(conversationId);
        return;
      }
      Object.assign(stretch, {
        mode: "transcript" as const,
        since: last.startedAt,
        cached: cachedAfter(last),
        model: last.model,
        writeRatio: FIVE_MINUTE_WRITE,
        most: keepAlivesWorth(cachedAfter(last), last.model, FIRST_GUESS_OVERHEAD),
      });
      this.scheduleNext(conversationId, stretch, last.startedAt + this.every);
      return;
    }
    if (!turn || !this.host.mayKeepWarm(conversationId)) {
      this.stretches.delete(conversationId);
      return;
    }
    const writeRatio = turn.wroteCache ? FIVE_MINUTE_WRITE : UNCACHED_REWRITE;
    const cached = turn.contextTokens ?? 0;
    const most = turn.reportsUsage && cached > 0 ? keepAlivesWorth(cached, turn.model, FIRST_GUESS_OVERHEAD, writeRatio) : Infinity;
    Object.assign(stretch, { mode: "acp" as const, since: turn.lastRequestAt, cached, lastCached: 0, model: turn.model, writeRatio, most });
    this.scheduleNext(conversationId, stretch, turn.lastRequestAt + this.every);
  }

  disarm(conversationId: string) {
    this.stretches.get(conversationId)?.cancelTimer();
    this.stretches.delete(conversationId);
  }

  keptWarm(conversationId: string): KeptWarm | null {
    const stretch = this.stretches.get(conversationId);
    if (!stretch || stretch.state === "pending") return null;
    return {
      state: stretch.state,
      count: stretch.count,
      lastAt: stretch.lastAt,
      nextAt: stretch.nextAt,
      ...(stretch.stoppedReason && { stoppedReason: stretch.stoppedReason }),
    };
  }

  private async lastRequestOf(conversationId: string) {
    return (await this.host.recentRequestsOf(conversationId))?.at(-1) ?? null;
  }

  private isCurrent(conversationId: string, stretch: IdleStretch) {
    return this.stretches.get(conversationId) === stretch;
  }

  private scheduleAt(conversationId: string, stretch: IdleStretch, at: number) {
    stretch.cancelTimer = this.clock.after(Math.max(0, at - this.clock.now()), () => {
      const fire = stretch.mode === "transcript" ? this.fireTranscript(conversationId, stretch) : this.fireAcp(conversationId, stretch);
      fire.catch((error: unknown) => console.error(`keeping the prompt cache of conversation ${conversationId} warm failed:`, error));
    });
  }

  private scheduleNext(conversationId: string, stretch: IdleStretch, at: number) {
    const sendsAnother = stretch.count < stretch.most && at - stretch.since < this.keepWarmFor;
    if (sendsAnother) {
      stretch.state = "armed";
      stretch.nextAt = at;
      stretch.stoppedReason = undefined;
      this.scheduleAt(conversationId, stretch, at);
      this.host.keptWarmChanged(conversationId);
      return;
    }
    this.scheduleAt(conversationId, stretch, at);
    if (stretch.count > 0) this.stopStretch(conversationId, stretch, stretch.count >= stretch.most ? "cost-cap" : "time-cap");
  }

  private stopStretch(conversationId: string, stretch: IdleStretch, reason?: KeptWarmStopReason) {
    if (stretch.count === 0) {
      const wasShown = stretch.state !== "pending";
      this.stretches.delete(conversationId);
      if (wasShown) this.host.keptWarmChanged(conversationId);
      return;
    }
    if (stretch.state === "stopped" && stretch.nextAt === null && stretch.stoppedReason === reason) return;
    stretch.state = "stopped";
    stretch.nextAt = null;
    stretch.stoppedReason = reason;
    this.host.keptWarmChanged(conversationId);
  }

  private async fireTranscript(conversationId: string, stretch: IdleStretch) {
    const last = await this.lastRequestOf(conversationId);
    if (!this.isCurrent(conversationId, stretch)) return;
    if (!last) return this.stopStretch(conversationId, stretch);
    const dueAt = last.startedAt + this.every;
    if (dueAt > this.clock.now() + DUE_WITHIN_MS) return this.scheduleNext(conversationId, stretch, dueAt);
    if (!this.host.mayKeepWarm(conversationId)) return this.stopStretch(conversationId, stretch);
    if (stretch.count >= stretch.most || this.clock.now() - stretch.since >= this.keepWarmFor) {
      if (this.host.compactsAt(conversationId, contextOf(last))) {
        await this.host.compact(conversationId);
        if (this.isCurrent(conversationId, stretch)) this.stopStretch(conversationId, stretch, "compacted");
      } else {
        this.stopStretch(conversationId, stretch, stretch.count >= stretch.most ? "cost-cap" : "time-cap");
      }
      return;
    }
    stretch.state = "pinging";
    stretch.nextAt = null;
    this.host.keptWarmChanged(conversationId);
    const sentAt = this.clock.now();
    const { answered } = await this.host.sendKeepAlive(conversationId);
    if (!this.isCurrent(conversationId, stretch)) return;
    if (!answered) return this.stopStretch(conversationId, stretch, "unanswered");
    stretch.count += 1;
    stretch.lastAt = sentAt;
    const keepAlive = await this.lastRequestOf(conversationId);
    if (!this.isCurrent(conversationId, stretch)) return;
    const answeredByTheModel = keepAlive?.keptWarm === true && keepAlive.startedAt > last.startedAt;
    if (!answeredByTheModel) return this.stopStretch(conversationId, stretch, "unanswered");
    if (foundCacheGone(keepAlive, last)) return this.stopStretch(conversationId, stretch, "cache-missed");
    stretch.most = keepAlivesWorth(stretch.cached, stretch.model, overheadOf(keepAlive));
    this.scheduleNext(conversationId, stretch, keepAlive.startedAt + this.every);
  }

  private async fireAcp(conversationId: string, stretch: IdleStretch) {
    if (!this.isCurrent(conversationId, stretch)) return;
    if (!this.host.mayKeepWarm(conversationId)) return this.stopStretch(conversationId, stretch);
    if (stretch.count >= stretch.most || this.clock.now() - stretch.since >= this.keepWarmFor) {
      const context = this.host.contextTokensOf?.(conversationId) ?? stretch.cached;
      if (this.host.compactsAt(conversationId, context)) {
        await this.host.compact(conversationId);
        if (this.isCurrent(conversationId, stretch)) this.stopStretch(conversationId, stretch, "compacted");
      } else {
        this.stopStretch(conversationId, stretch, stretch.count >= stretch.most ? "cost-cap" : "time-cap");
      }
      return;
    }
    stretch.state = "pinging";
    stretch.nextAt = null;
    this.host.keptWarmChanged(conversationId);
    const sentAt = this.clock.now();
    const { answered, usage } = await this.host.sendKeepAlive(conversationId);
    if (!this.isCurrent(conversationId, stretch)) return;
    if (!answered) return this.stopStretch(conversationId, stretch, "unanswered");
    stretch.count += 1;
    stretch.lastAt = sentAt;
    if (usage) {
      if (foundUsageCacheGone(usage, stretch.lastCached)) return this.stopStretch(conversationId, stretch, "cache-missed");
      const totalInput = usage.inputTokens + usage.cachedReadTokens + usage.cachedWriteTokens;
      stretch.lastCached = usage.cachedWriteTokens > 0 ? usage.cachedReadTokens + usage.cachedWriteTokens : totalInput;
      if (usage.cachedWriteTokens > 0) stretch.writeRatio = FIVE_MINUTE_WRITE;
      if (stretch.cached === 0) stretch.cached = usage.cachedReadTokens;
      stretch.most = keepAlivesWorth(stretch.cached, stretch.model, usageOverheadOf(usage), stretch.writeRatio);
    }
    this.scheduleNext(conversationId, stretch, sentAt + this.every);
  }
}
