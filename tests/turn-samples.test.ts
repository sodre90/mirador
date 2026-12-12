import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { conversationUsageDetailOf, usageHistoryOf, usageOverviewOf, type ModelRequestsOf } from "../host/turn-samples.ts";
import type { ModelRequestSample } from "../shared/canvas-plugins.ts";
import type { ConversationEvent } from "../shared/model.ts";
import { storeWithConversation } from "./canvas-plugin-host.ts";

const usage = { inputTokens: 12, outputTokens: 340, cachedReadTokens: 90_000, cachedWriteTokens: 2_000 };

/** c1 and c2 on profile p1, c3 on none. */
function storeWithThreeConversations() {
  const store = storeWithConversation();
  const c1 = store.findConversation("c1")!;
  store.updateConversation({ ...c1, profileId: "p1" });
  store.insertConversation({ ...c1, id: "c2", profileId: "p1" });
  store.insertConversation({ ...c1, id: "c3", profileId: null });
  return store;
}

function appendAt(store: ReturnType<typeof storeWithConversation>, conversationId: string, at: number, event: ConversationEvent) {
  setSystemTime(new Date(at));
  store.appendEvent(conversationId, event);
}

afterEach(() => setSystemTime());

const noRequests: ModelRequestsOf = async () => [];

describe("a conversation's turns, as a plugin reads them", () => {
  test("are its turn ends and the errors that ended turns, with what Mirador saw of each", () => {
    const store = storeWithThreeConversations();
    appendAt(store, "c1", 1_000, { type: "user-message", text: "go" });
    appendAt(store, "c1", 9_000, {
      type: "turn-end",
      stopReason: "end_turn",
      usage,
      model: "opus",
      startedAt: 1_100,
      toolCalls: 3,
      context: { used: 92_352, size: 200_000 },
      costSoFar: { amount: 0.42, currency: "USD" },
    });
    appendAt(store, "c1", 10_000, { type: "error", message: "beside the turn" });
    appendAt(store, "c1", 20_000, { type: "error", message: "limit", usageLimit: { resetsAt: null }, endsTurn: true, startedAt: 12_000, toolCalls: 0 });
    appendAt(store, "c1", 30_000, { type: "turn-end", stopReason: "cancelled" });

    expect(usageHistoryOf(store, "c1", noRequests).turns()).toEqual([
      {
        conversationId: "c1",
        startedAt: 1_100,
        endedAt: 9_000,
        model: "opus",
        tokens: usage,
        toolCalls: 3,
        context: { used: 92_352, size: 200_000 },
        costSoFar: { amount: 0.42, currency: "USD" },
        conversationKind: "normal",
        endedBy: "end_turn",
      },
      {
        conversationId: "c1",
        startedAt: 12_000,
        endedAt: 20_000,
        model: null,
        tokens: null,
        toolCalls: 0,
        context: null,
        costSoFar: null,
        conversationKind: "normal",
        endedBy: "error",
      },
      {
        conversationId: "c1",
        startedAt: null,
        endedAt: 30_000,
        model: null,
        tokens: null,
        toolCalls: null,
        context: null,
        costSoFar: null,
        conversationKind: "normal",
        endedBy: "cancelled",
      },
    ]);
  });

  test("since a time, are the turns that ended then or later", () => {
    const store = storeWithThreeConversations();
    for (const at of [1_000, 2_000, 3_000]) appendAt(store, "c1", at, { type: "turn-end", stopReason: "end_turn" });
    expect(usageHistoryOf(store, "c1", noRequests).turns(2_000).map(({ endedAt }) => endedAt)).toEqual([2_000, 3_000]);
  });

  test("of its profile, are every conversation's on that profile, oldest first", () => {
    const store = storeWithThreeConversations();
    appendAt(store, "c2", 1_000, { type: "turn-end", stopReason: "end_turn" });
    appendAt(store, "c1", 2_000, { type: "turn-end", stopReason: "end_turn" });
    appendAt(store, "c3", 3_000, { type: "turn-end", stopReason: "end_turn" });
    appendAt(store, "c2", 4_000, { type: "turn-end", stopReason: "end_turn" });
    const history = usageHistoryOf(store, "c1", noRequests);
    expect(history.profileTurns(0).map(({ conversationId, endedAt }) => [conversationId, endedAt])).toEqual([
      ["c2", 1_000],
      ["c1", 2_000],
      ["c2", 4_000],
    ]);
    expect(history.profileTurns(2_000).map(({ endedAt }) => endedAt)).toEqual([2_000, 4_000]);
    expect(usageHistoryOf(store, "c3", noRequests).profileTurns(0).map(({ conversationId }) => conversationId)).toEqual(["c3"]);
    expect(usageHistoryOf(store, "deleted", noRequests).profileTurns(0)).toEqual([]);
  });
});

describe("a conversation's model requests, as a plugin reads them", () => {
  const request = (conversationId: string, startedAt: number): ModelRequestSample => ({
    conversationId,
    startedAt,
    model: "claude-opus-5-5",
    inputTokens: 1,
    cachedReadTokens: 0,
    cachedWriteTokens: { fiveMinutes: 0, oneHour: 0 },
    outputTokens: 1,
    keptWarm: false,
  });
  const requestsAt: Record<string, number[]> = { c1: [1_500, 5_000], c2: [500, 3_500], c3: [2_500] };
  const asked: [string, number][] = [];
  const readRequests: ModelRequestsOf = async (conversationId, since) => {
    asked.push([conversationId, since]);
    return (requestsAt[conversationId] ?? []).filter((startedAt) => startedAt >= since).map((startedAt) => request(conversationId, startedAt));
  };

  test("are its own, from the time asked or from its start", async () => {
    const history = usageHistoryOf(storeWithThreeConversations(), "c1", readRequests);
    expect((await history.requests()).map(({ startedAt }) => startedAt)).toEqual([1_500, 5_000]);
    expect((await history.requests(2_000)).map(({ startedAt }) => startedAt)).toEqual([5_000]);
  });

  test("of its profile, are those of the profile's conversations with a turn since then, oldest first", async () => {
    const store = storeWithThreeConversations();
    appendAt(store, "c2", 1_000, { type: "turn-end", stopReason: "end_turn" });
    appendAt(store, "c1", 2_000, { type: "turn-end", stopReason: "end_turn" });
    appendAt(store, "c3", 3_000, { type: "turn-end", stopReason: "end_turn" });
    appendAt(store, "c2", 4_000, { type: "turn-end", stopReason: "end_turn" });
    asked.length = 0;
    const requests = await usageHistoryOf(store, "c1", readRequests).profileRequests(0);
    expect(requests.map(({ conversationId, startedAt }) => [conversationId, startedAt])).toEqual([
      ["c2", 500],
      ["c1", 1_500],
      ["c2", 3_500],
      ["c1", 5_000],
    ]);
    expect(asked.toSorted()).toEqual([
      ["c1", 0],
      ["c2", 0],
    ]);
    expect(await usageHistoryOf(store, "deleted", readRequests).profileRequests(0)).toEqual([]);
  });
});

describe("plan quota samples", () => {
  test("records on change at most once a minute, records resets immediately, merges live readings, and prunes after 8 days", () => {
    const store = storeWithThreeConversations();
    const MINUTE = 60_000;
    const DAY = 24 * 60 * MINUTE;
    const t0 = 10 * DAY;

    store.recordPlanQuota("p1", { fiveHour: { usedPercent: 20, resetsAt: t0 + 5 * 60 * MINUTE }, sevenDay: null }, t0);
    // Same value -> ignored
    store.recordPlanQuota("p1", { fiveHour: { usedPercent: 20, resetsAt: t0 + 5 * 60 * MINUTE }, sevenDay: null }, t0 + 2 * MINUTE);
    // Changed within 1 minute -> throttled
    store.recordPlanQuota("p1", { fiveHour: { usedPercent: 25, resetsAt: t0 + 5 * 60 * MINUTE }, sevenDay: null }, t0 + 30_000);
    // Changed after 1 minute -> recorded
    store.recordPlanQuota("p1", { fiveHour: { usedPercent: 32, resetsAt: t0 + 5 * 60 * MINUTE }, sevenDay: null }, t0 + 2 * MINUTE);
    // Window reset -> recorded immediately even within 1 minute
    store.recordPlanQuota("p1", { fiveHour: { usedPercent: 1, resetsAt: t0 + 10 * 60 * MINUTE }, sevenDay: null }, t0 + 2 * MINUTE + 10_000);

    expect(store.listPlanQuotaSamples("p1", 0)).toEqual([
      { window: "five-hour", usedPercent: 20, resetsAt: t0 + 5 * 60 * MINUTE, at: t0 },
      { window: "five-hour", usedPercent: 32, resetsAt: t0 + 5 * 60 * MINUTE, at: t0 + 2 * MINUTE },
      { window: "five-hour", usedPercent: 1, resetsAt: t0 + 10 * 60 * MINUTE, at: t0 + 2 * MINUTE + 10_000 },
    ]);

    // Live reading newer than stored is merged in planLimits()
    const history = usageHistoryOf(store, "c1", noRequests, {
      currentPlanLimitsOf: () => [
        { fiveHour: { usedPercent: 8, resetsAt: t0 + 10 * 60 * MINUTE, reportedAt: t0 + 5 * MINUTE }, sevenDay: null },
      ],
    });
    expect(history.planLimits(0).at(-1)).toEqual({
      window: "five-hour",
      usedPercent: 8,
      resetsAt: t0 + 10 * 60 * MINUTE,
      at: t0 + 5 * MINUTE,
    });

    // Pruning after 8 days
    const t9 = t0 + 9 * DAY;
    store.recordPlanQuota("p1", { fiveHour: { usedPercent: 15, resetsAt: t9 + 5 * 60 * MINUTE }, sevenDay: null }, t9);
    expect(store.listPlanQuotaSamples("p1", 0).map(({ at }) => at)).toEqual([t9]);
  });

  test("records Antigravity model groups separately", () => {
    const store = storeWithThreeConversations();
    store.recordPlanQuotaGroups(
      "p1",
      [
        { name: "Gemini", models: ["gemini-4-neon"], quotas: { fiveHour: { usedPercent: 10, resetsAt: 50_000 }, sevenDay: null } },
        { name: "Claude", models: ["claude-opus"], quotas: { fiveHour: { usedPercent: 40, resetsAt: 60_000 }, sevenDay: null } },
      ],
      10_000,
    );
    expect(store.listPlanQuotaSamples("p1", 0)).toEqual([
      { window: "five-hour", group: "Claude", usedPercent: 40, resetsAt: 60_000, at: 10_000 },
      { window: "five-hour", group: "Gemini", usedPercent: 10, resetsAt: 50_000, at: 10_000 },
    ]);
  });
});

describe("conversation detail and cross-profile overview", () => {
  test("conversationUsageDetailOf aggregates tool bloat, masked prompts, subagents and real spend", async () => {
    const store = storeWithThreeConversations();
    store.saveProfile({
      id: "p1",
      name: "Work",
      harness: "claude",
      environment: "",
      prelaunch: "",
      createdAt: 1,
      mode: null,
      model: null,
      effort: null,
      bypassPermissions: false,
      askMode: "wait",
      color: null,
      keepCacheWarm: true,
      freeModel: false,
      idleCompaction: true,
      pluginsOff: [],
    });

    appendAt(store, "c1", 1_000, { type: "user-message", text: "Check why tests fail with sk-ant-secret12345678901234567890" });
    appendAt(store, "c1", 1_100, {
      type: "acp",
      update: { sessionUpdate: "tool_call", toolCallId: "t1", title: "Read", kind: "read", _meta: { claudeCode: { toolName: "Read" } } },
    });
    appendAt(store, "c1", 1_500, {
      type: "acp",
      update: {
        sessionUpdate: "tool_call_update",
        toolCallId: "t1",
        status: "completed",
        content: [{ type: "content", content: { type: "text", text: "x".repeat(5_000) } }],
      },
    });
    appendAt(store, "c1", 1_600, {
      type: "acp",
      update: { sessionUpdate: "tool_call", toolCallId: "t2", title: "Agent", kind: "other", _meta: { claudeCode: { toolName: "Agent" } } },
    });
    appendAt(store, "c1", 1_700, {
      type: "acp",
      update: {
        sessionUpdate: "tool_call",
        toolCallId: "t-child",
        title: "Read",
        kind: "read",
        _meta: { claudeCode: { toolName: "Read", parentToolUseId: "t2" } },
      },
    });
    appendAt(store, "c1", 2_000, {
      type: "turn-end",
      stopReason: "end_turn",
      usage,
      model: "claude-opus-5-5",
      startedAt: 1_000,
      toolCalls: 2,
      context: { used: 120_000, size: 1_000_000 },
      costSoFar: { amount: 0.5, currency: "USD" },
    });

    const detail = await conversationUsageDetailOf(store, "c1", noRequests, {
      subagentUsageOf: async (_id, ids) => {
        expect(ids).toEqual(["t2"]);
        return { t2: { model: "claude-haiku", inputTokens: 100, outputTokens: 200, cacheReadTokens: 3_000, cacheWriteTokens: 400 } };
      },
      conversationSpendOf: async () => ({ total: { amount: 0.45, currency: "USD" } }),
      canCompactOf: () => true,
    });

    expect(detail).not.toBeNull();
    expect(detail!.keepCacheWarm).toBe(true);
    expect(detail!.canCompact).toBe(true);
    expect(detail!.realSpend).toEqual({ total: { amount: 0.45, currency: "USD" } });
    expect(detail!.subagents).toEqual({ count: 1, inputTokens: 100, outputTokens: 200, cachedReadTokens: 3_000, cachedWriteTokens: 400 });
    expect(detail!.turns).toHaveLength(1);
    expect(detail!.turns[0]!.promptPreview).not.toContain("sk-ant-secret");
    expect(detail!.turns[0]!.topTools[0]).toEqual({ tool: "Read", kind: "read", calls: 1, failed: 0, outputChars: 5_000, durationMs: 400 });
  });

  test("usageOverviewOf respects disabled profiles and computes exact period cost deltas", () => {
    const store = storeWithThreeConversations();
    store.saveProfile({
      id: "p1",
      name: "Enabled",
      harness: "claude",
      environment: "",
      prelaunch: "",
      createdAt: 1,
      mode: null,
      model: null,
      effort: null,
      bypassPermissions: false,
      askMode: "wait",
      color: null,
      keepCacheWarm: true,
      freeModel: false,
      idleCompaction: true,
      pluginsOff: [],
    });
    store.saveProfile({
      id: "p2",
      name: "Disabled",
      harness: "pi",
      environment: "",
      prelaunch: "",
      createdAt: 2,
      mode: null,
      model: null,
      effort: null,
      bypassPermissions: false,
      askMode: "wait",
      color: null,
      keepCacheWarm: false,
      freeModel: true,
      idleCompaction: true,
      pluginsOff: ["usage"],
    });
    const c2 = store.findConversation("c2")!;
    store.updateConversation({ ...c2, profileId: "p2" });

    // Prior turn before window with costSoFar = $10.00
    appendAt(store, "c1", 500, { type: "turn-end", stopReason: "end_turn", usage, costSoFar: { amount: 10, currency: "USD" } });
    // In-window turn with costSoFar = $10.75 -> delta should be $0.75, not $10.75
    appendAt(store, "c1", 2_000, { type: "turn-end", stopReason: "end_turn", usage, costSoFar: { amount: 10.75, currency: "USD" } });
    // Turn on disabled profile p2
    appendAt(store, "c2", 2_500, { type: "turn-end", stopReason: "end_turn", usage, costSoFar: { amount: 5, currency: "USD" } });

    const overview = usageOverviewOf(store, 1_000, (profile) => !profile.pluginsOff.includes("usage"));
    expect(overview.profiles.map(({ name }) => name)).toEqual(["Enabled"]);
    expect(overview.conversations.map(({ id }) => id)).toEqual(["c1"]);
    expect(overview.conversations[0]!.reportedCost).toEqual({ amount: 0.75, currency: "USD" });
    expect(overview.turns[0]!.costDelta).toEqual({ amount: 0.75, currency: "USD" });
  });

  test("replays profile-changed events so turns and cost deltas stay on the profile that ran them", () => {
    const store = storeWithThreeConversations();
    store.saveProfile({
      id: "p1",
      name: "Claude Personal",
      harness: "claude",
      environment: "",
      prelaunch: "",
      createdAt: 1,
      mode: null,
      model: null,
      effort: null,
      bypassPermissions: false,
      askMode: "wait",
      color: null,
      keepCacheWarm: false,
      freeModel: false,
      idleCompaction: true,
      pluginsOff: [],
    });
    store.saveProfile({
      id: "p2",
      name: "Antigravity",
      harness: "antigravity",
      environment: "",
      prelaunch: "",
      createdAt: 2,
      mode: null,
      model: null,
      effort: null,
      bypassPermissions: false,
      askMode: "wait",
      color: null,
      keepCacheWarm: false,
      freeModel: false,
      idleCompaction: true,
      pluginsOff: [],
    });

    // c1 runs two turns on p1 (Claude Personal), then switches to p2 (Antigravity)
    appendAt(store, "c1", 1_500, { type: "turn-end", stopReason: "end_turn", model: "claude-opus-5-5", usage, costSoFar: { amount: 4.5, currency: "USD" } });
    appendAt(store, "c1", 2_000, { type: "turn-end", stopReason: "end_turn", model: "claude-opus-5-5", usage, costSoFar: { amount: 6.0, currency: "USD" } });
    appendAt(store, "c1", 2_500, {
      type: "profile-changed",
      profileName: "Antigravity",
      agent: "antigravity",
      handsOver: true,
      from: { profileId: "p1", profileName: "Claude Personal", harness: "claude" },
    });
    const c1 = store.findConversation("c1")!;
    store.updateConversation({ ...c1, profileId: "p2", harness: "antigravity" });
    appendAt(store, "c1", 3_000, { type: "turn-end", stopReason: "end_turn", model: "gemini-4-neon", usage });

    const overview = usageOverviewOf(store, 1_000);
    expect(overview.turns.map(({ profileId, model, costDelta }) => ({ profileId, model, costDelta }))).toEqual([
      { profileId: "p1", model: "claude-opus-5-5", costDelta: { amount: 4.5, currency: "USD" } },
      { profileId: "p1", model: "claude-opus-5-5", costDelta: { amount: 1.5, currency: "USD" } },
      { profileId: "p2", model: "gemini-4-neon", costDelta: null },
    ]);

    // profileTurns also respects historical attribution
    expect(usageHistoryOf(store, "c2", noRequests).profileTurns(1_000).map(({ endedAt }) => endedAt)).toEqual([1_500, 2_000]);
    expect(usageHistoryOf(store, "c1", noRequests).profileTurns(1_000).map(({ endedAt }) => endedAt)).toEqual([3_000]);
  });

  test("guards against cumulative costSoFar spikes when earlier turns lacked costSoFar", () => {
    const store = storeWithThreeConversations();
    // Prior turn before window had no costSoFar (recorded before Mirador tracked costSoFar)
    appendAt(store, "c3", 500, { type: "turn-end", stopReason: "end_turn", model: "claude-opus-5-5", usage });
    // First in-window turn reports cumulative session cost $83.60 -> cannot book all $83.60 to this turn
    appendAt(store, "c3", 2_000, { type: "turn-end", stopReason: "end_turn", model: "claude-opus-5-5", usage, costSoFar: { amount: 83.6, currency: "USD" } });
    // Next turn reports $83.64 -> exact delta $0.04
    appendAt(store, "c3", 3_000, { type: "turn-end", stopReason: "end_turn", model: "claude-opus-5-5", usage, costSoFar: { amount: 83.64, currency: "USD" } });

    const overview = usageOverviewOf(store, 1_000);
    expect(overview.turns[0]!.costDelta).toBeNull();
    expect(overview.turns[1]!.costDelta?.amount).toBeCloseTo(0.04, 6);
    expect(overview.conversations[0]!.reportedCost?.amount).toBeCloseTo(0.04, 6);
  });

  test("includes brought-agent workspace names when referenced by conversations in the overview", () => {
    const store = storeWithThreeConversations();
    store.insertWorkspace({ id: "w-brought", name: "radiance · home-server", path: "/tmp/brought", createdAt: 1, defaultLaunch: { harness: "claude", profileId: null }, forBroughtAgents: true });
    store.insertWorkspace({ id: "w-unused", name: "unused-brought", path: "/tmp/unused", createdAt: 2, defaultLaunch: { harness: "claude", profileId: null }, forBroughtAgents: true });
    const c3 = store.findConversation("c3")!;
    store.insertConversation({ ...c3, id: "c-brought", workspaceId: "w-brought" });
    appendAt(store, "c-brought", 2_000, { type: "turn-end", stopReason: "end_turn", usage });

    const overview = usageOverviewOf(store, 1_000);
    const names = overview.workspaces.map(({ name }) => name);
    expect(names).toContain("radiance · home-server");
    expect(names).not.toContain("unused-brought");
  });

  test("ignores legacy profile-changed events without from so disabled profiles never leak into Default", () => {
    const store = storeWithThreeConversations();
    store.saveProfile({
      id: "p1",
      name: "Hidden",
      harness: "claude",
      environment: "",
      prelaunch: "",
      createdAt: 1,
      mode: null,
      model: null,
      effort: null,
      bypassPermissions: false,
      askMode: "wait",
      color: null,
      keepCacheWarm: false,
      freeModel: false,
      idleCompaction: true,
      pluginsOff: ["usage"],
    });
    appendAt(store, "c1", 1_500, { type: "turn-end", stopReason: "end_turn", usage, costSoFar: { amount: 2, currency: "USD" } });
    // Legacy event recorded before `from` existed.
    appendAt(store, "c1", 2_000, { type: "profile-changed", profileName: "Hidden", agent: "claude" });
    appendAt(store, "c1", 2_500, { type: "turn-end", stopReason: "end_turn", usage, costSoFar: { amount: 3, currency: "USD" } });

    const overview = usageOverviewOf(store, 1_000, (profile) => !profile.pluginsOff.includes("usage"));
    expect(overview.profiles).toEqual([]);
    expect(overview.turns).toEqual([]);
    expect(overview.conversations).toEqual([]);
  });

  test("keeps historical enabled-profile turns without leaking a later disabled profile, and keeps first priced turn after switching from an unpriced harness", () => {
    const store = storeWithThreeConversations();
    store.saveProfile({
      id: "p1",
      name: "Allowed",
      harness: "claude",
      environment: "",
      prelaunch: "",
      createdAt: 1,
      mode: null,
      model: null,
      effort: null,
      bypassPermissions: false,
      askMode: "wait",
      color: null,
      keepCacheWarm: true,
      freeModel: false,
      idleCompaction: true,
      pluginsOff: [],
    });
    store.saveProfile({
      id: "p2",
      name: "Blocked",
      harness: "antigravity",
      environment: "",
      prelaunch: "",
      createdAt: 2,
      mode: null,
      model: null,
      effort: null,
      bypassPermissions: false,
      askMode: "wait",
      color: null,
      keepCacheWarm: false,
      freeModel: false,
      idleCompaction: true,
      pluginsOff: ["usage"],
    });

    // c1 starts on unpriced p2 (Blocked), switches to priced p1 (Allowed), then switches back to p2 (Blocked).
    appendAt(store, "c1", 1_500, { type: "turn-end", stopReason: "end_turn", model: "gemini-4-neon", usage });
    appendAt(store, "c1", 1_750, {
      type: "profile-changed",
      profileName: "Allowed",
      agent: "claude",
      handsOver: true,
      from: { profileId: "p2", profileName: "Blocked", harness: "antigravity" },
    });
    appendAt(store, "c1", 2_000, { type: "turn-end", stopReason: "end_turn", model: "claude-opus-5-5", usage, costSoFar: { amount: 1.25, currency: "USD" } });
    appendAt(store, "c1", 2_500, {
      type: "profile-changed",
      profileName: "Blocked",
      agent: "antigravity",
      handsOver: true,
      from: { profileId: "p1", profileName: "Allowed", harness: "claude" },
    });
    const c1 = store.findConversation("c1")!;
    store.updateConversation({ ...c1, profileId: "p2", harness: "antigravity" });
    appendAt(store, "c1", 3_000, { type: "turn-end", stopReason: "end_turn", model: "gemini-4-neon", usage });

    const overview = usageOverviewOf(store, 1_000, (profile) => !profile.pluginsOff.includes("usage"));
    expect(overview.turns).toHaveLength(1);
    expect(overview.turns[0]!.profileId).toBe("p1");
    expect(overview.turns[0]!.costDelta).toEqual({ amount: 1.25, currency: "USD" });
    expect(overview.conversations).toHaveLength(1);
    expect(overview.conversations[0]!.profileId).toBe("p1");
    expect(overview.conversations[0]!.profileName).toBe("Allowed");
    expect(overview.conversations[0]!.agent).toBe("claude");
    expect(overview.conversations[0]!.keepCacheWarm).toBe(true);
  });
});
