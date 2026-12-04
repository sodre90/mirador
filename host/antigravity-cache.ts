import { join } from "node:path";
import type { KeptWarm, PromptCacheStats, StoredEvent } from "../shared/model.ts";
import { bytesOfRegularFileFrom } from "./capped-file.ts";
import { rememberNewest } from "./subagent-usage.ts";

const CHUNK_BYTES = 4 * 1024 * 1024;
const READ_MOST_BYTES = 32 * 1024 * 1024;
const MAX_TRACKED_TRANSCRIPTS = 500;
const NEWLINE = 0x0a;

interface AccumulatedCache {
  inputTokens: number;
  cachedReadTokens: number;
  lastRequestAt: number | null;
}

interface ReadTranscript extends AccumulatedCache {
  path: string;
  /** Byte offset just past the last whole line consumed. */
  offset: number;
}

const positiveTokens = (count: unknown) => (typeof count === "number" && Number.isFinite(count) && count > 0 ? count : 0);

const parsed = (line: string): any => {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
};

export function antigravityTranscriptPath(appDataDir: string, sessionId: string): string | null {
  if (!sessionId || sessionId === "." || sessionId === ".." || /[/\\]/.test(sessionId)) return null;
  return join(appDataDir, "brain", sessionId, ".system_generated", "logs", "transcript.jsonl");
}

function takeAntigravityLines(state: AccumulatedCache, lines: string[]) {
  for (const line of lines) {
    if (!line.trim()) continue;
    const record = parsed(line);
    if (!record || typeof record !== "object" || record.type !== "PLANNER_RESPONSE") continue;
    const input = positiveTokens(record.input_tokens);
    const cached = positiveTokens(record.cache_read_tokens);
    if (input + cached <= 0) continue;
    state.inputTokens += input;
    state.cachedReadTokens += cached;
    const createdAt = typeof record.created_at === "string" ? Date.parse(record.created_at) : Number.NaN;
    if (Number.isFinite(createdAt)) state.lastRequestAt = Math.max(state.lastRequestAt ?? 0, createdAt);
  }
}

function toPromptCacheStats(
  uncachedInputTokens: number,
  cachedReadTokens: number,
  lastRequestAt: number | null,
  keptWarm: KeptWarm | null = null,
): PromptCacheStats | null {
  const totalInputTokens = uncachedInputTokens + cachedReadTokens;
  if (totalInputTokens <= 0 || lastRequestAt === null) return null;
  const effectiveLastAt = keptWarm?.lastAt ? Math.max(lastRequestAt, keptWarm.lastAt) : lastRequestAt;
  return {
    hitPercent: Math.round((cachedReadTokens / totalInputTokens) * 100),
    lastRequestAt: effectiveLastAt,
    cachedReadTokens,
    totalInputTokens,
  };
}

/** Conversation-wide cache hit rate and last request timestamp from an Antigravity `transcript.jsonl`. */
export function antigravityCacheStatsFromTranscript(transcript: string, keptWarm: KeptWarm | null = null): PromptCacheStats | null {
  const state: AccumulatedCache = { inputTokens: 0, cachedReadTokens: 0, lastRequestAt: null };
  takeAntigravityLines(state, transcript.split("\n"));
  return toPromptCacheStats(state.inputTokens, state.cachedReadTokens, state.lastRequestAt, keptWarm);
}

/**
 * Fallback cache stats from Mirador's stored turn-end usage events since the last context clear or profile switch,
 * used when Antigravity's local `transcript.jsonl` is unavailable (e.g. fake ACP agents or remote sessions).
 */
export function cacheStatsFromTurnEvents(events: readonly StoredEvent[], keptWarm: KeptWarm | null = null): PromptCacheStats | null {
  let uncached = 0;
  let cached = 0;
  let lastRequestAt: number | null = null;
  for (const { at, event } of events) {
    if (event.type === "context-cleared" || event.type === "profile-changed") {
      uncached = 0;
      cached = 0;
      lastRequestAt = null;
      continue;
    }
    if (event.type !== "turn-end" || !event.usage) continue;
    const input = positiveTokens(event.usage.inputTokens);
    const read = positiveTokens(event.usage.cachedReadTokens);
    const written = positiveTokens(event.usage.cachedWriteTokens);
    if (input + read + written <= 0) continue;
    uncached += input + written;
    cached += read;
    lastRequestAt = Math.max(lastRequestAt ?? 0, at);
  }
  return toPromptCacheStats(uncached, cached, lastRequestAt, keptWarm);
}

/**
 * Incrementally reads Antigravity sessions' `transcript.jsonl` files to report whole-conversation prompt cache hit
 * rate and time since the last model request without re-parsing unchanged bytes on every statusline refresh.
 */
export class AntigravityCacheReader {
  private readonly transcripts = new Map<string, Promise<ReadTranscript | null>>();
  private readonly capacity: number;

  constructor({ capacity = MAX_TRACKED_TRANSCRIPTS } = {}) {
    this.capacity = capacity;
  }

  async statsOf(appDataDir: string, sessionId: string, keptWarm: KeptWarm | null = null): Promise<PromptCacheStats | null> {
    const path = antigravityTranscriptPath(appDataDir, sessionId);
    if (!path) return null;
    const reading = (this.transcripts.get(path) ?? Promise.resolve(null)).then((known) => this.readOn(known, path)).catch(() => null);
    rememberNewest(this.transcripts, path, reading, this.capacity);
    const transcript = await reading;
    return transcript ? toPromptCacheStats(transcript.inputTokens, transcript.cachedReadTokens, transcript.lastRequestAt, keptWarm) : null;
  }

  private async readOn(known: ReadTranscript | null, path: string): Promise<ReadTranscript | null> {
    let state: ReadTranscript = known ?? { path, offset: 0, inputTokens: 0, cachedReadTokens: 0, lastRequestAt: null };
    let totalRead = 0;
    while (totalRead < READ_MOST_BYTES) {
      const read = await bytesOfRegularFileFrom(path, state.offset, Math.min(CHUNK_BYTES, READ_MOST_BYTES - totalRead));
      if (!read) return null;
      if (read.size < state.offset) {
        state = { path, offset: 0, inputTokens: 0, cachedReadTokens: 0, lastRequestAt: null };
        continue;
      }
      if (read.bytes.length === 0) break;
      totalRead += read.bytes.length;
      const lastBreak = read.bytes.lastIndexOf(NEWLINE);
      if (lastBreak >= 0) {
        const whole = read.bytes.subarray(0, lastBreak + 1);
        takeAntigravityLines(state, whole.toString("utf8").split("\n"));
        state.offset += whole.length;
        if (state.offset >= read.size) break;
      } else {
        const tail = read.bytes.toString("utf8");
        if (parsed(tail) !== null) {
          takeAntigravityLines(state, [tail]);
          state.offset += read.bytes.length;
        }
        break;
      }
    }
    return state;
  }
}
