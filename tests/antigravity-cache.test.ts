import { afterAll, describe, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { StoredEvent } from "../shared/model.ts";
import {
  AntigravityCacheReader,
  antigravityCacheStatsFromTranscript,
  antigravityTranscriptPath,
  cacheStatsFromTurnEvents,
} from "../host/antigravity-cache.ts";

const scratch = mkdtempSync(join(tmpdir(), "antigravity-cache-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const plannerLine = (created_at: string, input_tokens: number, cache_read_tokens: number) =>
  JSON.stringify({ type: "PLANNER_RESPONSE", status: "DONE", created_at, input_tokens, cache_read_tokens, output_tokens: 100 });

describe("antigravityCacheStatsFromTranscript", () => {
  test("computes whole-conversation hit rate and last request time across planner responses", () => {
    const transcript = [
      JSON.stringify({ type: "USER_INPUT", created_at: "2026-12-01T09:00:00Z" }),
      plannerLine("2026-12-01T09:00:01Z", 20_000, 0),
      JSON.stringify({ type: "GENERIC", created_at: "2026-12-01T09:00:05Z" }),
      plannerLine("2026-12-01T09:00:10Z", 2_000, 20_000),
      plannerLine("2026-12-01T09:05:30Z", 3_000, 55_000),
    ].join("\n");

    expect(antigravityCacheStatsFromTranscript(transcript)).toEqual({
      hitPercent: 75,
      lastRequestAt: Date.parse("2026-12-01T09:05:30Z"),
      cachedReadTokens: 75_000,
      totalInputTokens: 100_000,
    });
  });

  test("ignores non-planner records, malformed lines, and zero-token errors", () => {
    const transcript = [
      "{not json",
      JSON.stringify({ type: "USER_INPUT", created_at: "2026-12-01T09:10:00Z" }),
      JSON.stringify({ type: "PLANNER_RESPONSE", status: "ERROR", created_at: "2026-12-01T09:15:00Z", input_tokens: 0, cache_read_tokens: 0 }),
      plannerLine("2026-12-01T09:02:00Z", 10_000, 90_000),
    ].join("\n");

    expect(antigravityCacheStatsFromTranscript(transcript)).toEqual({
      hitPercent: 90,
      lastRequestAt: Date.parse("2026-12-01T09:02:00Z"),
      cachedReadTokens: 90_000,
      totalInputTokens: 100_000,
    });
  });

  test("returns null when there are no model requests with tokens or valid timestamps", () => {
    expect(antigravityCacheStatsFromTranscript("")).toBeNull();
    expect(antigravityCacheStatsFromTranscript(JSON.stringify({ type: "USER_INPUT", created_at: "2026-12-01T09:00:00Z" }))).toBeNull();
    expect(antigravityCacheStatsFromTranscript(plannerLine("not-a-date", 10_000, 0))).toBeNull();
  });

  test("advances lastRequestAt to keptWarm.lastAt when a keep-alive ping is newer, and ignores armed state before the first ping", () => {
    const transcript = plannerLine("2026-12-01T09:00:00Z", 10_000, 90_000);
    const pingAt = Date.parse("2026-12-01T09:04:40Z");
    expect(antigravityCacheStatsFromTranscript(transcript, { state: "armed", count: 0, lastAt: null, nextAt: pingAt })).toEqual({
      hitPercent: 90,
      lastRequestAt: Date.parse("2026-12-01T09:00:00Z"),
      cachedReadTokens: 90_000,
      totalInputTokens: 100_000,
    });
    expect(antigravityCacheStatsFromTranscript(transcript, { state: "armed", count: 1, lastAt: pingAt, nextAt: pingAt + 280_000 })).toEqual({
      hitPercent: 90,
      lastRequestAt: pingAt,
      cachedReadTokens: 90_000,
      totalInputTokens: 100_000,
    });
  });
});

describe("AntigravityCacheReader", () => {
  test("reads appended lines incrementally, waits for unfinished lines, and resets if the transcript shrinks", async () => {
    const appDataDir = join(scratch, "incremental");
    const sessionId = "session-1";
    const path = antigravityTranscriptPath(appDataDir, sessionId)!;
    const reader = new AntigravityCacheReader();

    expect(await reader.statsOf(appDataDir, sessionId)).toBeNull();

    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${plannerLine("2026-12-01T10:00:00Z", 50_000, 0)}\n`);
    expect(await reader.statsOf(appDataDir, sessionId)).toEqual({
      hitPercent: 0,
      lastRequestAt: Date.parse("2026-12-01T10:00:00Z"),
      cachedReadTokens: 0,
      totalInputTokens: 50_000,
    });

    const secondLine = `${plannerLine("2026-12-01T10:02:00Z", 0, 50_000)}\n`;
    const cut = Math.floor(secondLine.length / 2);
    appendFileSync(path, secondLine.slice(0, cut));
    expect(await reader.statsOf(appDataDir, sessionId)).toEqual({
      hitPercent: 0,
      lastRequestAt: Date.parse("2026-12-01T10:00:00Z"),
      cachedReadTokens: 0,
      totalInputTokens: 50_000,
    });

    appendFileSync(path, secondLine.slice(cut));
    expect(await reader.statsOf(appDataDir, sessionId)).toEqual({
      hitPercent: 50,
      lastRequestAt: Date.parse("2026-12-01T10:02:00Z"),
      cachedReadTokens: 50_000,
      totalInputTokens: 100_000,
    });

    // Rewritten shorter file starts fresh.
    writeFileSync(path, `${plannerLine("2026-12-01T10:10:00Z", 1_000, 9_000)}\n`);
    expect(await reader.statsOf(appDataDir, sessionId)).toEqual({
      hitPercent: 90,
      lastRequestAt: Date.parse("2026-12-01T10:10:00Z"),
      cachedReadTokens: 9_000,
      totalInputTokens: 10_000,
    });
  });

  test("rejects session IDs with path traversal", () => {
    expect(antigravityTranscriptPath(scratch, "../escape")).toBeNull();
    expect(antigravityTranscriptPath(scratch, "a/b")).toBeNull();
    expect(antigravityTranscriptPath(scratch, "")).toBeNull();
  });
});

describe("cacheStatsFromTurnEvents", () => {
  const turnEnd = (seq: number, at: number, inputTokens: number, cachedReadTokens: number, cachedWriteTokens = 0): StoredEvent => ({
    seq,
    at,
    event: { type: "turn-end", stopReason: "end_turn", usage: { inputTokens, outputTokens: 50, cachedReadTokens, cachedWriteTokens } },
  });

  test("sums usage across turns and resets on context-cleared or profile-changed", () => {
    const events: StoredEvent[] = [
      turnEnd(1, 1_000, 100_000, 0),
      { seq: 2, at: 2_000, event: { type: "context-cleared" } },
      turnEnd(3, 3_000, 20_000, 0),
      turnEnd(4, 4_000, 2_000, 78_000),
    ];
    expect(cacheStatsFromTurnEvents(events)).toEqual({
      hitPercent: 78,
      lastRequestAt: 4_000,
      cachedReadTokens: 78_000,
      totalInputTokens: 100_000,
    });

    const switched: StoredEvent[] = [...events, { seq: 5, at: 5_000, event: { type: "profile-changed", profileName: "Work", agent: "antigravity" } }];
    expect(cacheStatsFromTurnEvents(switched)).toBeNull();
  });

  test("uses keptWarm.lastAt when a keep-alive ran after the last turn", () => {
    expect(cacheStatsFromTurnEvents([turnEnd(1, 1_000, 10_000, 90_000)], { state: "armed", count: 2, lastAt: 5_000, nextAt: 10_000 })).toEqual({
      hitPercent: 90,
      lastRequestAt: 5_000,
      cachedReadTokens: 90_000,
      totalInputTokens: 100_000,
    });
  });
});
