import { afterEach, beforeEach, expect, test } from "bun:test";
import type { StoredEvent } from "../shared/model.ts";
import type { TimelineBlock } from "../shared/timeline.ts";
import { awaitSpokenReply, forgetSpokenReply, microphoneListening, quietWhileListening, readWhenSpokenTurnEnds, sayAloud, stopReading } from "../web/reply-player.ts";

const realFetch = globalThis.fetch;
const realAudioContext = globalThis.AudioContext;

let resumes: PromiseWithResolvers<void>;
let resumeCalls: number;
let sourcesStarted: number;
let state: AudioContextState;

class SuspendedAudioContext {
  destination = {};
  get state() {
    return state;
  }
  resume() {
    resumeCalls++;
    return resumes.promise;
  }
  decodeAudioData = async () => ({});
  createBufferSource() {
    const source = {
      buffer: null as unknown,
      onended: null as (() => void) | null,
      connect: () => {},
      stop: () => {},
      start: () => {
        sourcesStarted++;
        queueMicrotask(() => source.onended?.());
      },
    };
    return source;
  }
}

beforeEach(() => {
  resumes = Promise.withResolvers<void>();
  resumeCalls = 0;
  sourcesStarted = 0;
  state = "suspended";
  globalThis.AudioContext = SuspendedAudioContext as unknown as typeof AudioContext;
  globalThis.fetch = (async () => new Response(new ArrayBuffer(8))) as unknown as typeof fetch;
});
afterEach(() => {
  state = "closed";
  globalThis.fetch = realFetch;
  globalThis.AudioContext = realAudioContext;
});

const untilResumeIsAwaited = async () => {
  while (resumeCalls < 2) await new Promise((resolve) => setTimeout(resolve, 0));
};

test("a sentence waiting for suspended audio to resume does not play once the reading was stopped", async () => {
  const heardToTheEnd = sayAloud("conversation", "reply", ["First sentence."]);
  await untilResumeIsAwaited();

  stopReading();
  state = "running";
  resumes.resolve();

  expect(await heardToTheEnd).toBe(false);
  expect(sourcesStarted).toBe(0);
});

test("a sentence plays once suspended audio resumes while the reading goes on", async () => {
  const heardToTheEnd = sayAloud("conversation", "other reply", ["First sentence."]);
  await untilResumeIsAwaited();

  state = "running";
  resumes.resolve();

  expect(await heardToTheEnd).toBe(true);
  expect(sourcesStarted).toBe(1);
});

const endedTurnEvents = (afterSeq: number): StoredEvent[] => [
  { seq: afterSeq + 1, at: 1, event: { type: "user-message", text: "Run the tests" } },
  { seq: afterSeq + 2, at: 2, event: { type: "turn-end", stopReason: "end_turn" } },
];

const endedTurnTimeline = (key: string, text: string): TimelineBlock[] => [
  { kind: "user", key: `u-${key}`, text: "Run the tests", at: 1 },
  { kind: "agent", key, text, at: 2 },
];

test("readWhenSpokenTurnEnds skips automatic reading while dictation is starting or listening, and reads later turns once the mic closes", async () => {
  state = "running";
  const fetched: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    fetched.push(url);
    if (url.endsWith("/reply-summary")) return new Response(JSON.stringify({ sentences: ["Tests passed."] }), { headers: { "content-type": "application/json" } });
    return new Response(new ArrayBuffer(8));
  }) as unknown as typeof fetch;

  awaitSpokenReply("c-voice", []);
  const release = quietWhileListening();
  expect(microphoneListening()).toBe(true);

  readWhenSpokenTurnEnds("c-voice", endedTurnEvents(0), endedTurnTimeline("r1", "All tests passed."), "en:alloy");
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(fetched).toEqual([]);
  expect(sourcesStarted).toBe(0);

  // Releasing (even twice) clears listening cleanly without replaying the skipped reply.
  release();
  release();
  expect(microphoneListening()).toBe(false);
  readWhenSpokenTurnEnds("c-voice", endedTurnEvents(0), endedTurnTimeline("r1", "All tests passed."), "en:alloy");
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(fetched).toEqual([]);
  expect(sourcesStarted).toBe(0);

  // A subsequent dictated turn whose mic has closed is read aloud normally.
  awaitSpokenReply("c-voice", endedTurnEvents(0));
  readWhenSpokenTurnEnds("c-voice", [...endedTurnEvents(0), ...endedTurnEvents(2)], endedTurnTimeline("r2", "Build succeeded."), "en:alloy");
  while (sourcesStarted < 1) await new Promise((resolve) => setTimeout(resolve, 0));
  expect(fetched.some((url) => url.endsWith("/reply-summary"))).toBe(true);
  expect(sourcesStarted).toBe(1);
  stopReading();
  forgetSpokenReply("c-voice");
});
