import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { SessionUpdate } from "@agentclientprotocol/sdk/unstable";
import { buildTimeline } from "../shared/timeline.ts";

const retryNoticesModule = "pi-acp/dist/retry-notices.js";
type RetryEvent = { attempt?: unknown; maxAttempts?: unknown; delayMs?: unknown; errorMessage?: unknown };
type CompactionEvent = { reason?: unknown; aborted?: unknown; errorMessage?: unknown };
type Notice = { sessionUpdate: string; severity: string; title: string; description?: string };
const { retryNotice, gaveUpNotice, compactionStartNotice, compactionEndNotice } = (await import(retryNoticesModule)) as {
  retryNotice: (event: RetryEvent) => Notice;
  gaveUpNotice: (event: RetryEvent) => Notice;
  compactionStartNotice: (event?: CompactionEvent) => Notice;
  compactionEndNotice: (event?: CompactionEvent) => Notice;
};

const RATE_LIMITED = 'gateway API error (429): {"message":"Rate limit exceeded for team. Limit type: tokens.","type":"throttling_error"}';

test("each pi retry is a warning notice that says which attempt, how long it waits and why the request failed", () => {
  expect(retryNotice({ attempt: 1, maxAttempts: 3, delayMs: 15_000, errorMessage: RATE_LIMITED })).toEqual({
    sessionUpdate: "notice",
    severity: "warning",
    title: "Retrying (attempt 1/3, waiting 15s)",
    description: RATE_LIMITED,
  });
});

test("a wait under a second still says a second, and a retry pi describes oddly still reads as a retry", () => {
  expect(retryNotice({ attempt: 2, maxAttempts: 3, delayMs: 200 }).title).toBe("Retrying (attempt 2/3, waiting 1s)");
  expect(retryNotice({ attempt: 2, maxAttempts: 3, delayMs: 0 }).title).toBe("Retrying (attempt 2/3, waiting 0s)");
  expect(retryNotice({})).toEqual({ sessionUpdate: "notice", severity: "warning", title: "Retrying" });
});

test("when pi stops retrying, the notice says how many retries it made", () => {
  expect(gaveUpNotice({ attempt: 3 }).title).toBe("Gave up after 3 retries");
  expect(gaveUpNotice({ attempt: 1 }).title).toBe("Gave up after 1 retry");
  expect(gaveUpNotice({}).title).toBe("Gave up retrying");
});

test("pi compaction start and end events become standalone ACP notices, not reply text", () => {
  expect(compactionStartNotice({})).toEqual({ sessionUpdate: "notice", severity: "info", title: "Compacting context…" });
  expect(compactionStartNotice({ reason: "overflow" })).toEqual({ sessionUpdate: "notice", severity: "info", title: "Context limit reached; compacting…" });
  expect(compactionEndNotice({})).toEqual({ sessionUpdate: "notice", severity: "info", title: "Context compacted" });
  expect(compactionEndNotice({ aborted: true })).toEqual({ sessionUpdate: "notice", severity: "warning", title: "Compaction cancelled" });
  expect(compactionEndNotice({ errorMessage: "Summarizer timed out" })).toEqual({
    sessionUpdate: "notice",
    severity: "warning",
    title: "Compaction failed",
    description: "Summarizer timed out",
  });

  const timeline = buildTimeline([
    { seq: 1, at: 1000, event: { type: "acp", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Before." } } } },
    { seq: 2, at: 2000, event: { type: "acp", update: compactionStartNotice({ reason: "threshold" }) as unknown as SessionUpdate } },
    { seq: 3, at: 3000, event: { type: "acp", update: compactionEndNotice({}) as unknown as SessionUpdate } },
    { seq: 4, at: 4000, event: { type: "acp", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "After." } } } },
  ]);
  expect(timeline).toEqual([
    { kind: "agent", key: "1", at: 1000, text: "Before." },
    { kind: "agent-notice", key: "2", at: 2000, severity: "info", title: "Compacting context…" },
    { kind: "agent-notice", key: "3", at: 3000, severity: "info", title: "Context compacted" },
    { kind: "agent", key: "4", at: 4000, text: "After." },
  ]);

  const indexSource = readFileSync(join(import.meta.dir, "..", "node_modules", "pi-acp", "dist", "index.js"), "utf8");
  expect(indexSource).toContain("this.emit(compactionStartNotice(ev))");
  expect(indexSource).toContain("this.emit(compactionEndNotice(ev))");
});
