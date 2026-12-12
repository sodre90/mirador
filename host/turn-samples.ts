import type { ToolCallUpdate } from "@agentclientprotocol/sdk/unstable";
import type {
  ConversationKind,
  ConversationSpend,
  ConversationSubagentSummary,
  ConversationToolBloat,
  ConversationTurnDetail,
  ConversationUsageDetail,
  CurrentPlanLimits,
  ModelRequestSample,
  OverviewTurnSample,
  PlanQuotaSample,
  TurnSample,
  UsageConversationSummary,
  UsageHistory,
  UsageOverview,
  UsageProfileOverview,
} from "../shared/canvas-plugins.ts";
import { endsTurnWithSpend, type Profile, type StoredEvent, type TurnUsage } from "../shared/model.ts";
import type { SubagentUsage } from "../shared/subagent-usage.ts";
import { antigravitySessionOfCall } from "../shared/timeline.ts";
import { toolNameOf } from "../shared/tool-title.ts";
import { inLimitedParallel } from "./limited-parallel.ts";
import { masked } from "./secret-masking.ts";
import type { Store, StoredTurnEnd } from "./store.ts";

/** A stored turn end, or an error that ended a turn, as a plugin reads the turn; null for any other event. */
export function turnSampleOf(conversationId: string, { at, event }: StoredEvent, conversationKind?: ConversationKind): TurnSample | null {
  if (!endsTurnWithSpend(event)) return null;
  return {
    conversationId,
    startedAt: event.startedAt ?? null,
    endedAt: at,
    model: event.model ?? null,
    tokens: event.usage ?? null,
    toolCalls: event.toolCalls ?? null,
    context: event.context ?? null,
    costSoFar: event.costSoFar ?? null,
    ...(conversationKind && { conversationKind }),
    endedBy: event.type === "error" ? "error" : event.stopReason,
  };
}

const samplesOf = (ends: StoredTurnEnd[]) => ends.flatMap((end) => turnSampleOf(end.conversationId, end, end.conversationKind) ?? []);

export type ModelRequestsOf = (conversationId: string, since: number) => Promise<ModelRequestSample[]>;

export interface UsageHistoryExtras {
  currentPlanLimitsOf?: (profileId: string | null, now: number) => CurrentPlanLimits[];
  subagentUsageOf?: (conversationId: string, toolCallIds: string[]) => Promise<Record<string, SubagentUsage>>;
  conversationSpendOf?: (conversationId: string) => Promise<ConversationSpend | null>;
  canCompactOf?: (conversationId: string) => boolean;
}

/** A transcript's first reading takes up to 32 MB, so a profile's many are read a few at a time. */
const TRANSCRIPTS_READ_AT_ONCE = 6;
const TOP_TOOLS_PER_TURN = 10;
const PROMPT_PREVIEW_CHARS = 140;

const emptyTokens = (): TurnUsage => ({ inputTokens: 0, outputTokens: 0, cachedReadTokens: 0, cachedWriteTokens: 0 });
const emptySubagents = (): ConversationSubagentSummary => ({ count: 0, inputTokens: 0, outputTokens: 0, cachedReadTokens: 0, cachedWriteTokens: 0 });

/** Merges persisted quota samples with live in-memory readings when the live reading is newer. */
export function mergedPlanLimitSamples(stored: PlanQuotaSample[], live: CurrentPlanLimits[], since: number): PlanQuotaSample[] {
  const result = [...stored];
  const latestByKey = new Map<string, PlanQuotaSample>();
  for (const sample of stored) {
    latestByKey.set(`${sample.window}\n${sample.group ?? ""}`, sample);
  }
  const maybeAdd = (window: PlanQuotaSample["window"], group: string | undefined, reading: CurrentPlanLimits["fiveHour"]) => {
    if (!reading || reading.reportedAt < since) return;
    const key = `${window}\n${group ?? ""}`;
    const latest = latestByKey.get(key);
    if (latest && latest.at >= reading.reportedAt) return;
    if (latest && Math.abs(latest.usedPercent - reading.usedPercent) < 0.01 && latest.resetsAt === reading.resetsAt) return;
    result.push({
      window,
      ...(group ? { group } : {}),
      usedPercent: reading.usedPercent,
      resetsAt: reading.resetsAt,
      at: reading.reportedAt,
    });
  };
  for (const limits of live) {
    maybeAdd("five-hour", limits.group, limits.fiveHour);
    maybeAdd("seven-day", limits.group, limits.sevenDay);
  }
  return result.toSorted((a, b) => a.at - b.at);
}

export function usageHistoryOf(store: Store, conversationId: string, modelRequestsOf: ModelRequestsOf, extras: UsageHistoryExtras = {}): UsageHistory {
  const profileTurnEnds = (since: number) => {
    const conversation = store.findConversation(conversationId);
    return conversation ? store.listTurnEnds({ profileId: conversation.profileId }, since) : [];
  };
  return {
    turns: (since = 0) => samplesOf(store.listTurnEnds({ conversationId }, since)),
    profileTurns: (since) => samplesOf(profileTurnEnds(since)),
    requests: (since = 0) => modelRequestsOf(conversationId, since),
    profileRequests: async (since) => {
      const conversationIds = new Set(profileTurnEnds(since).map((end) => end.conversationId));
      const requests = await inLimitedParallel([...conversationIds], TRANSCRIPTS_READ_AT_ONCE, (id) => modelRequestsOf(id, since));
      return requests.flat().toSorted((a, b) => a.startedAt - b.startedAt);
    },
    planLimits: (since) => {
      const conversation = store.findConversation(conversationId);
      if (!conversation) return [];
      const stored = store.listPlanQuotaSamples(conversation.profileId, since);
      const live = extras.currentPlanLimitsOf?.(conversation.profileId, Date.now()) ?? [];
      return mergedPlanLimitSamples(stored, live, since);
    },
    conversationDetail: () => conversationUsageDetailOf(store, conversationId, modelRequestsOf, extras),
    profileInfo: () => {
      const conversation = store.findConversation(conversationId);
      if (!conversation) return null;
      const profile = conversation.profileId ? store.findProfile(conversation.profileId) : undefined;
      return {
        id: conversation.profileId,
        name: profile?.name ?? null,
        agent: conversation.harness,
        keepCacheWarm: profile?.keepCacheWarm === true,
        freeModel: profile?.freeModel === true,
      };
    },
  };
}

export async function profileRequestsOf(store: Store, profileId: string | null, since: number, modelRequestsOf: ModelRequestsOf): Promise<ModelRequestSample[]> {
  const conversationIds = new Set(store.listTurnEnds({ profileId }, since).map((end) => end.conversationId));
  const requests = await inLimitedParallel([...conversationIds], TRANSCRIPTS_READ_AT_ONCE, (id) => modelRequestsOf(id, since));
  return requests.flat().toSorted((a, b) => a.startedAt - b.startedAt);
}

const parentToolUseIdOf = (update: ToolCallUpdate) => {
  const id = (update._meta as { claudeCode?: { parentToolUseId?: unknown } } | undefined)?.claudeCode?.parentToolUseId;
  return typeof id === "string" ? id : undefined;
};

const isSubagentLauncher = (tool: string, update: ToolCallUpdate) =>
  tool === "Agent" ||
  tool === "Task" ||
  Boolean((update._meta as { claudeCode?: { subagentTaskStatus?: unknown } } | undefined)?.claudeCode?.subagentTaskStatus);

function outputCharsOf(update: ToolCallUpdate): number {
  let chars = 0;
  for (const block of update.content ?? []) {
    if (block.type === "content" && block.content.type === "text") chars += block.content.text.length;
    else if (block.type === "diff") chars += (block.oldText?.length ?? 0) + block.newText.length;
  }
  if (chars === 0 && update.rawOutput !== undefined && update.rawOutput !== null) {
    if (typeof update.rawOutput === "string") chars = update.rawOutput.length;
    else {
      try {
        chars = JSON.stringify(update.rawOutput).length;
      } catch {
        chars = 0;
      }
    }
  }
  return chars;
}

const previewOf = (text: string): string | null => {
  const cleaned = masked(text).replace(/\s+/g, " ").trim();
  if (!cleaned) return null;
  return cleaned.length <= PROMPT_PREVIEW_CHARS ? cleaned : `${cleaned.slice(0, PROMPT_PREVIEW_CHARS - 1)}…`;
};

interface OpenCall {
  tool: string;
  kind: string;
  startedAt: number;
  endedAt: number | null;
  failed: boolean;
  outputChars: number;
}

/** Detailed turn, tool-output, subagent and real-spend breakdown for one conversation. */
export async function conversationUsageDetailOf(
  store: Store,
  conversationId: string,
  modelRequestsOf: ModelRequestsOf,
  extras: UsageHistoryExtras = {},
): Promise<ConversationUsageDetail | null> {
  const meta = store.listConversationOverviewMeta([conversationId])[0];
  if (!meta) return null;
  const profile = meta.profileId ? store.findProfile(meta.profileId) : undefined;

  const hostEvents = store.listEventsOfTypes(conversationId, ["user-message", "turn-end", "error"]);
  const toolEvents = store.toolCallEventsFrom(conversationId, 0);
  const timeline = [...hostEvents, ...toolEvents].toSorted((a, b) => a.seq - b.seq);

  const turns: ConversationTurnDetail[] = [];
  let promptPreview: string | null = null;
  const calls = new Map<string, OpenCall>();
  let turnCalls: OpenCall[] = [];
  const subagentToolCallIds = new Set<string>();

  for (const entry of timeline) {
    const { at, event } = entry;
    if (event.type === "user-message") {
      if (!event.fromMirador && !event.fromScript && promptPreview === null && event.text) {
        promptPreview = previewOf(event.text);
      }
      continue;
    }
    if (event.type === "acp" && event.update.sessionUpdate === "tool_call") {
      const update = event.update;
      const tool = toolNameOf(update);
      if (isSubagentLauncher(tool, update)) subagentToolCallIds.add(update.toolCallId);
      const bySubagent = parentToolUseIdOf(update) !== undefined || antigravitySessionOfCall(update.toolCallId) !== null;
      if (bySubagent) continue;
      const openCall: OpenCall = {
        tool,
        kind: update.kind ?? "other",
        startedAt: at,
        endedAt: null,
        failed: update.status === "failed",
        outputChars: outputCharsOf(update),
      };
      calls.set(update.toolCallId, openCall);
      turnCalls.push(openCall);
      continue;
    }
    if (event.type === "acp" && event.update.sessionUpdate === "tool_call_update") {
      const update = event.update;
      if (isSubagentLauncher(toolNameOf(update), update)) subagentToolCallIds.add(update.toolCallId);
      const openCall = calls.get(update.toolCallId);
      if (!openCall) continue;
      const chars = outputCharsOf(update);
      if (chars > openCall.outputChars) openCall.outputChars = chars;
      if (update.status === "completed" || update.status === "failed") {
        openCall.endedAt = at;
        if (update.status === "failed") openCall.failed = true;
      }
      continue;
    }
    if (endsTurnWithSpend(event)) {
      const sample = turnSampleOf(conversationId, entry, meta.kind);
      if (sample) {
        const byTool = new Map<string, ConversationToolBloat>();
        for (const call of turnCalls) {
          const existing = byTool.get(call.tool) ?? { tool: call.tool, kind: call.kind, calls: 0, failed: 0, outputChars: 0, durationMs: 0 };
          existing.calls += 1;
          if (call.failed) existing.failed += 1;
          existing.outputChars += call.outputChars;
          existing.durationMs += Math.max(0, (call.endedAt ?? at) - call.startedAt);
          byTool.set(call.tool, existing);
        }
        const topTools = [...byTool.values()]
          .toSorted((a, b) => b.outputChars - a.outputChars || b.calls - a.calls)
          .slice(0, TOP_TOOLS_PER_TURN);
        turns.push({ ...sample, promptPreview, topTools });
      }
      promptPreview = null;
      turnCalls = [];
    }
  }

  const [requests, subagentMap, realSpend] = await Promise.all([
    modelRequestsOf(conversationId, 0).catch(() => [] as ModelRequestSample[]),
    subagentToolCallIds.size > 0 && extras.subagentUsageOf
      ? extras.subagentUsageOf(conversationId, [...subagentToolCallIds]).catch(() => ({}) as Record<string, SubagentUsage>)
      : Promise.resolve({} as Record<string, SubagentUsage>),
    extras.conversationSpendOf ? extras.conversationSpendOf(conversationId).catch(() => null) : Promise.resolve(null),
  ]);

  const subagents = emptySubagents();
  for (const usage of Object.values(subagentMap)) {
    subagents.count += 1;
    subagents.inputTokens += usage.inputTokens;
    subagents.outputTokens += usage.outputTokens;
    subagents.cachedReadTokens += usage.cacheReadTokens;
    subagents.cachedWriteTokens += usage.cacheWriteTokens;
  }

  return {
    conversationId: meta.id,
    title: meta.title,
    workspaceId: meta.workspaceId,
    workspaceName: meta.workspaceName,
    agent: meta.harness,
    profileId: meta.profileId,
    profileName: meta.profileName,
    kind: meta.kind,
    createdAt: meta.createdAt,
    keepCacheWarm: profile?.keepCacheWarm === true,
    freeModel: profile?.freeModel === true,
    canCompact: extras.canCompactOf?.(conversationId) ?? false,
    turns,
    subagents,
    requests,
    realSpend,
  };
}

/** Cross-profile usage overview for a plugin's own window, skipping profiles where the plugin is disabled. */
export function usageOverviewOf(
  store: Store,
  since: number,
  isProfileAllowed: (profile: Profile) => boolean = () => true,
  currentPlanLimitsOf?: (profileId: string | null, now: number) => CurrentPlanLimits[],
): UsageOverview {
  const now = Date.now();
  const allProfiles = store.listProfiles();
  const enabledProfiles = allProfiles.filter(isProfileAllowed);
  const enabledById = new Map(enabledProfiles.map((profile) => [profile.id, profile]));
  const storedQuotaByProfile = store.listAllPlanQuotaSamples(since);

  const allRawEnds = store.listAllTurnEnds(since);
  const costStateByConversation = new Map<
    string,
    { lastProfileId: string | null; lastCost: { amount: number; currency: string } | null; hadUnpricedTurn: boolean }
  >();
  const turns: OverviewTurnSample[] = [];
  const turnHarnesses: (string | undefined)[] = [];
  const conversationIds = new Set<string>();
  const activeNoProfileHarnesses = new Set<string>();

  for (const end of allRawEnds) {
    const sample = turnSampleOf(end.conversationId, end, end.conversationKind);
    if (!sample) continue;

    let costState = costStateByConversation.get(end.conversationId);
    if (!costState) {
      const priorCost = since > 0 ? store.lastCostBefore(end.conversationId, since) : null;
      const hadPriorUnpriced = priorCost === null && since > 0 && store.hasTurnBefore(end.conversationId, since);
      costState = { lastProfileId: end.profileId, lastCost: priorCost, hadUnpricedTurn: hadPriorUnpriced };
      costStateByConversation.set(end.conversationId, costState);
    } else if (end.profileId !== costState.lastProfileId) {
      costState.lastProfileId = end.profileId;
      costState.lastCost = null;
      costState.hadUnpricedTurn = false;
    }

    let costDelta: { amount: number; currency: string } | null = null;
    if (sample.costSoFar) {
      if (!costState.lastCost && costState.hadUnpricedTurn) {
        costState.lastCost = sample.costSoFar;
      } else {
        const delta =
          !costState.lastCost || costState.lastCost.currency !== sample.costSoFar.currency || sample.costSoFar.amount < costState.lastCost.amount
            ? sample.costSoFar.amount
            : sample.costSoFar.amount - costState.lastCost.amount;
        costState.lastCost = sample.costSoFar;
        costDelta = { amount: delta, currency: sample.costSoFar.currency };
      }
    } else if (sample.tokens !== null || (sample.toolCalls ?? 0) > 0) {
      costState.hadUnpricedTurn = true;
    }

    if (end.profileId !== null && !enabledById.has(end.profileId)) continue;
    turns.push({ ...sample, profileId: end.profileId, workspaceId: end.workspaceId, costDelta });
    turnHarnesses.push(end.harness);
    conversationIds.add(end.conversationId);
  }

  const metas = conversationIds.size > 0 ? store.listConversationOverviewMeta([...conversationIds]) : [];
  const metaById = new Map(metas.map((meta) => [meta.id, meta]));

  const conversationsById = new Map<string, UsageConversationSummary>();
  for (let index = 0; index < turns.length; index++) {
    const turn = turns[index]!;
    const meta = metaById.get(turn.conversationId);
    if (!meta) continue;
    const turnHarness = turnHarnesses[index];
    if (turn.profileId === null) activeNoProfileHarnesses.add(turnHarness ?? (meta.profileId === null ? meta.harness : "claude"));
    const currentAllowed = meta.profileId === null || enabledById.has(meta.profileId);
    const attributedProfileId = currentAllowed ? meta.profileId : turn.profileId;
    const profile = attributedProfileId ? enabledById.get(attributedProfileId) : undefined;
    let summary = conversationsById.get(turn.conversationId);
    if (!summary) {
      summary = {
        id: meta.id,
        title: meta.title,
        workspaceId: meta.workspaceId,
        workspaceName: meta.workspaceName,
        profileId: attributedProfileId,
        profileName: currentAllowed ? meta.profileName : (profile?.name ?? null),
        agent: currentAllowed ? meta.harness : (profile?.harness ?? turnHarness ?? meta.harness),
        kind: meta.kind,
        lastActivityAt: turn.endedAt,
        turns: 0,
        toolCalls: 0,
        context: meta.contextUsage ? { used: meta.contextUsage.used, size: meta.contextUsage.size } : null,
        tokens: emptyTokens(),
        reportedCost: null,
        keepCacheWarm: profile?.keepCacheWarm === true,
        freeModel: profile?.freeModel === true,
      };
      conversationsById.set(turn.conversationId, summary);
    } else if (!currentAllowed) {
      summary.profileId = attributedProfileId;
      summary.profileName = profile?.name ?? null;
      summary.agent = profile?.harness ?? turnHarness ?? summary.agent;
      summary.keepCacheWarm = profile?.keepCacheWarm === true;
      summary.freeModel = profile?.freeModel === true;
    }
    summary.turns += 1;
    summary.toolCalls += turn.toolCalls ?? 0;
    if (turn.endedAt > summary.lastActivityAt) summary.lastActivityAt = turn.endedAt;
    if (turn.context) summary.context = turn.context;
    if (turn.tokens) {
      summary.tokens.inputTokens += turn.tokens.inputTokens;
      summary.tokens.outputTokens += turn.tokens.outputTokens;
      summary.tokens.cachedReadTokens += turn.tokens.cachedReadTokens;
      summary.tokens.cachedWriteTokens += turn.tokens.cachedWriteTokens;
    }
    if (turn.costDelta) {
      if (summary.reportedCost && summary.reportedCost.currency === turn.costDelta.currency) {
        summary.reportedCost = { amount: summary.reportedCost.amount + turn.costDelta.amount, currency: summary.reportedCost.currency };
      } else if (!summary.reportedCost) {
        summary.reportedCost = { amount: turn.costDelta.amount, currency: turn.costDelta.currency };
      }
    }
  }

  const profiles: UsageProfileOverview[] = enabledProfiles.map((profile) => {
    const live = currentPlanLimitsOf?.(profile.id, now) ?? [];
    const samples = mergedPlanLimitSamples(storedQuotaByProfile.get(profile.id) ?? [], live, since);
    return {
      id: profile.id,
      name: profile.name,
      agent: profile.harness,
      keepCacheWarm: profile.keepCacheWarm === true,
      freeModel: profile.freeModel === true,
      currentPlanLimits: live,
      planLimitSamples: samples,
    };
  });

  if (activeNoProfileHarnesses.size > 0 || (storedQuotaByProfile.get(null)?.length ?? 0) > 0) {
    const live = currentPlanLimitsOf?.(null, now) ?? [];
    const samples = mergedPlanLimitSamples(storedQuotaByProfile.get(null) ?? [], live, since);
    profiles.push({
      id: null,
      name: "Default",
      agent: [...activeNoProfileHarnesses][0] ?? "claude",
      keepCacheWarm: false,
      freeModel: false,
      currentPlanLimits: live,
      planLimitSamples: samples,
    });
  }

  const conversations = [...conversationsById.values()].toSorted((a, b) => b.lastActivityAt - a.lastActivityAt);

  const referencedWorkspaceIds = new Set(conversations.map(({ workspaceId }) => workspaceId));
  const workspaces = store
    .listWorkspaces()
    .filter(({ id, forBroughtAgents }) => !forBroughtAgents || referencedWorkspaceIds.has(id))
    .map(({ id, name }) => ({ id, name }));

  return { since, profiles, workspaces, conversations, turns };
}
