import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ModelRequest } from "../host/claude-requests.ts";
import { loadConfig } from "../host/config.ts";
import { ConversationService } from "../host/conversations.ts";
import { Hub } from "../host/hub.ts";
import { KEEP_WARM_EVERY_MS, keepAlivesWorth, overheadOf, PromptCacheKeepAlive, type KeepAliveClock, type KeepAliveHost } from "../host/prompt-cache-keep-alive.ts";
import { Store } from "../host/store.ts";
import { SystemNotifications } from "../host/system-notifications.ts";
import type { TerminalActivity } from "../shared/model.ts";

const scratch = mkdtempSync(join(tmpdir(), "prompt-cache-keep-alive-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const K = 1_000;
const MINUTE = 60_000;
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

class ManualClock implements KeepAliveClock {
  time = 0;
  private timers: { at: number; run: () => void }[] = [];
  now = () => this.time;
  after = (ms: number, run: () => void) => {
    const timer = { at: this.time + ms, run };
    this.timers.push(timer);
    return () => {
      this.timers = this.timers.filter((other) => other !== timer);
    };
  };

  async runUntil(time: number) {
    for (;;) {
      const next = this.timers.filter(({ at }) => at <= time).sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      this.timers = this.timers.filter((timer) => timer !== next);
      this.time = next.at;
      next.run();
      for (let turn = 0; turn < 5; turn++) await settled();
    }
    this.time = time;
  }
}

const request = (startedAt: number, { model = "claude-opus-5-5", read = 0, fiveMinutes = 0, oneHour = 0, keptWarm = false } = {}): ModelRequest => ({
  startedAt,
  model,
  inputTokens: 10,
  cachedReadTokens: read,
  cachedWriteTokens: { fiveMinutes, oneHour },
  outputTokens: 100,
  keptWarm,
});

function keptWarmBy(requests: ModelRequest[], { idle = true, compactsFrom = Infinity, cacheGone = false, recordedKeepAlives = Infinity } = {}) {
  const clock = new ManualClock();
  const sent: number[] = [];
  const compacted: number[] = [];
  const host: KeepAliveHost = {
    recentRequestsOf: async () => [...requests],
    mayKeepWarm: () => idle,
    sendKeepAlive: async () => {
      sent.push(clock.now());
      if (sent.length > recordedKeepAlives) return true;
      const before = requests.at(-1)!;
      const read = cacheGone ? 0 : before.cachedReadTokens + before.cachedWriteTokens.fiveMinutes;
      requests.push(request(clock.now(), { model: before.model, read, fiveMinutes: 50, keptWarm: true }));
      return true;
    },
    compactsAt: (_, context) => context >= compactsFrom,
    compact: async () => void compacted.push(clock.now()),
    keptWarmChanged: () => {},
  };
  return { keepAlive: new PromptCacheKeepAlive(host, KEEP_WARM_EVERY_MS, 60 * MINUTE, clock), clock, sent, compacted, requests };
}

const slots = (count: number) => Array.from({ length: count }, (_, index) => (index + 1) * KEEP_WARM_EVERY_MS);

describe("keeping the prompt cache warm", () => {
  test("sends a keep-alive shortly before the five-minute cache expires and after each one, then compacts a long conversation after an hour", async () => {
    const { keepAlive, clock, sent, compacted } = keptWarmBy([request(0, { read: 250 * K, fiveMinutes: 2 * K })], { compactsFrom: 200 * K });
    await keepAlive.armAfterTurn("c");
    await clock.runUntil(2 * 60 * MINUTE);
    expect(sent).toEqual(slots(12));
    expect(compacted).toEqual([13 * KEEP_WARM_EVERY_MS]);
    expect(keepAlive.keptWarm("c")).toEqual({ lastAt: 12 * KEEP_WARM_EVERY_MS, count: 12 });
  });

  test("stops once more keep-alives would cost more than writing the cache again, and leaves a short conversation uncompacted", async () => {
    const { keepAlive, clock, sent, compacted, requests } = keptWarmBy([request(0, { model: "claude-haiku-4-5", read: 9 * K, fiveMinutes: 1 * K })], { compactsFrom: 200 * K });
    await keepAlive.armAfterTurn("c");
    await clock.runUntil(2 * 60 * MINUTE);
    const measuredOverhead = overheadOf(requests.at(-1)!);
    expect(keepAlivesWorth(10 * K, "claude-haiku-4-5", measuredOverhead)).toBe(7);
    expect(sent).toEqual(slots(7));
    expect(compacted).toEqual([]);
  });

  test("leaves alone a conversation on the one-hour cache, or one that is busy or no longer kept warm by its profile", async () => {
    for (const { requests, idle } of [
      { requests: [request(0, { read: 100 * K, oneHour: 1 * K }), request(MINUTE, { read: 101 * K })], idle: true },
      { requests: [request(0, { read: 100 * K, fiveMinutes: 1 * K })], idle: false },
    ]) {
      const { keepAlive, clock, sent } = keptWarmBy(requests, { idle });
      await keepAlive.armAfterTurn("c");
      await clock.runUntil(60 * MINUTE);
      expect(sent).toEqual([]);
      expect(keepAlive.keptWarm("c")).toBeNull();
    }
  });

  test("goes from the latest request, so one Claude Code made meanwhile puts the next keep-alive off", async () => {
    const { keepAlive, clock, sent, requests } = keptWarmBy([request(0, { read: 100 * K, fiveMinutes: 1 * K })]);
    await keepAlive.armAfterTurn("c");
    await clock.runUntil(3 * MINUTE);
    requests.push(request(3 * MINUTE, { read: 101 * K, fiveMinutes: 1 * K }));
    await clock.runUntil(10 * MINUTE);
    expect(sent).toEqual([3 * MINUTE + KEEP_WARM_EVERY_MS]);
  });

  test("stops at a turn's start, after a keep-alive the model didn't answer, as at a usage limit, and after one that found the cache gone already", async () => {
    const disarmed = keptWarmBy([request(0, { read: 100 * K, fiveMinutes: 1 * K })]);
    await disarmed.keepAlive.armAfterTurn("c");
    await disarmed.clock.runUntil(KEEP_WARM_EVERY_MS);
    disarmed.keepAlive.disarm("c");
    await disarmed.clock.runUntil(60 * MINUTE);
    expect(disarmed.sent).toEqual(slots(1));
    expect(disarmed.keepAlive.keptWarm("c")).toBeNull();

    const unrecorded = keptWarmBy([request(0, { read: 100 * K, fiveMinutes: 1 * K })], { recordedKeepAlives: 1 });
    await unrecorded.keepAlive.armAfterTurn("c");
    await unrecorded.clock.runUntil(60 * MINUTE);
    expect(unrecorded.sent).toEqual(slots(2));

    const gone = keptWarmBy([request(0, { read: 100 * K, fiveMinutes: 1 * K })], { cacheGone: true });
    await gone.keepAlive.armAfterTurn("c");
    await gone.clock.runUntil(60 * MINUTE);
    expect(gone.sent).toEqual(slots(1));
    expect(gone.keepAlive.keptWarm("c")).toEqual({ lastAt: KEEP_WARM_EVERY_MS, count: 1 });
  });
});

describe("ConversationService keep-alive eligibility", () => {
  function serviceWithWarmProfile() {
    const store = new Store(":memory:");
    const project = join(scratch, `project-${crypto.randomUUID()}`);
    mkdirSync(project);
    store.saveProfile({
      id: "p1",
      name: "Warm Claude",
      harness: "claude",
      environment: "",
      prelaunch: "",
      model: null,
      mode: null,
      effort: null,
      bypassPermissions: false,
      askMode: "wait",
      color: null,
      pluginsOff: [],
      keepCacheWarm: true,
      createdAt: 1,
    });
    store.insertWorkspace({ id: "w1", name: "proj", path: project, defaultLaunch: { harness: "claude", profileId: "p1" }, createdAt: 1 });
    const config = loadConfig({ MIRADOR_DATA_DIR: join(scratch, `data-${crypto.randomUUID()}`) });
    const conversations = new ConversationService(store, new Hub(), config, {} as never, {} as never, {} as never, new SystemNotifications(store, new Hub()));
    const internals = conversations as unknown as {
      runtime(conversationId: string): object;
      keepsCacheWarm(conversationId: string): boolean;
      mayKeepCacheWarmNow(conversationId: string): boolean;
      terminalActivity: Map<string, TerminalActivity>;
      terminalWork: { seen(id: string, activity: TerminalActivity | null): boolean; caughtUp(id: string): void };
      catchingUpWithTerminal: Set<string>;
    };
    const openSession = (conversationId: string) => {
      Object.assign(internals.runtime(conversationId), { harness: {}, sessionId: Promise.resolve("ses_1") });
    };
    return { store, conversations, internals, openSession };
  }

  test("excludes conversations started by a plugin's tool from keeping the prompt cache warm", () => {
    const { store, conversations, internals, openSession } = serviceWithWarmProfile();
    const caller = conversations.create("w1", { harness: "claude", profileId: "p1" });
    const delegated = conversations.create("w1", { harness: "claude", profileId: "p1" });
    store.recordStartedBy(delegated.id, { conversationId: caller.id, plugin: "fanout" });
    openSession(caller.id);
    openSession(delegated.id);

    expect(internals.keepsCacheWarm(caller.id)).toBe(true);
    expect(internals.mayKeepCacheWarmNow(caller.id)).toBe(true);
    expect(internals.keepsCacheWarm(delegated.id)).toBe(false);
    expect(internals.mayKeepCacheWarmNow(delegated.id)).toBe(false);
  });

  test("skips keep-alives while a session is open in a terminal or catching up from terminal turns", () => {
    const { conversations, internals, openSession } = serviceWithWarmProfile();
    const conversation = conversations.create("w1", { harness: "claude", profileId: "p1" });
    openSession(conversation.id);

    expect(internals.mayKeepCacheWarmNow(conversation.id)).toBe(true);

    internals.terminalActivity.set(conversation.id, "idle");
    expect(internals.mayKeepCacheWarmNow(conversation.id)).toBe(false);

    internals.terminalActivity.set(conversation.id, "working");
    internals.terminalWork.seen(conversation.id, "working");
    expect(internals.mayKeepCacheWarmNow(conversation.id)).toBe(false);

    internals.terminalActivity.delete(conversation.id);
    expect(internals.mayKeepCacheWarmNow(conversation.id)).toBe(false);

    internals.terminalWork.caughtUp(conversation.id);
    internals.catchingUpWithTerminal.add(conversation.id);
    expect(internals.mayKeepCacheWarmNow(conversation.id)).toBe(false);

    internals.catchingUpWithTerminal.delete(conversation.id);
    expect(internals.mayKeepCacheWarmNow(conversation.id)).toBe(true);
  });
});
