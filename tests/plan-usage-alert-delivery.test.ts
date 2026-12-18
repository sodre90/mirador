import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ContentBlock, SessionNotification } from "@agentclientprotocol/sdk/unstable";
import { loadConfig } from "../host/config.ts";
import { agentProcessKey, ConversationService } from "../host/conversations.ts";
import { Hub } from "../host/hub.ts";
import { Store } from "../host/store.ts";
import { SystemNotifications } from "../host/system-notifications.ts";
import type { HarnessId } from "../shared/model.ts";
import type { PlanUsageAlertRequest } from "../shared/plan-usage-alerts.ts";

const scratch = mkdtempSync(join(tmpdir(), "plan-usage-alert-delivery-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const ALERT_TITLE = "Plan usage alert from Mirador";
const RESETS_AT_SECONDS = Math.floor(Date.now() / 1000) + 2 * 3600;

const textOf = (blocks: ContentBlock[]) => blocks.map((block) => (block.type === "text" ? block.text : "")).join("\n");

type ArmRequest = Extract<PlanUsageAlertRequest, { kind: "arm" }>;
const arm = (overrides: Partial<ArmRequest> = {}): ArmRequest => ({ kind: "arm", window: "fiveHour", percent: 80, deliver: "next-step", whenIdle: "next-message", message: null, ...overrides });

/** What Claude Code reports about the five-hour window in a usage_update's `_meta`: a share of 0 to 1, and epoch seconds. */
const reading = (utilization: number, resetsAt = RESETS_AT_SECONDS) => ({ "_claude/rateLimit": { unifiedWindows: { five_hour: { utilization, resetsAt } } } });

/**
 * Two conversations on one profile, each with its own session of one fake agent: `watcher` arms alerts, and `other`
 * is where the plan's readings arrive. The agent records what each prompt and steer received; a prompt holds its turn open
 * until `endTurn`, so a conversation runs while the test says it does.
 */
function hostWith(harness: HarnessId = "claude") {
  const store = new Store(":memory:");
  const project = join(scratch, `project-${crypto.randomUUID()}`);
  mkdirSync(project);
  store.saveProfile({ id: "p1", name: "p", harness, environment: "", prelaunch: "", model: null, mode: null, effort: null, bypassPermissions: false, askMode: "wait", color: null, pluginsOff: [], createdAt: 1 });
  store.insertWorkspace({ id: "w1", name: "p", path: project, defaultLaunch: { harness, profileId: "p1" }, createdAt: 1 });
  type Internals = {
    agentProcesses: Map<string, unknown>;
    sessions: { bind(conversationId: string, sessionId: string): void };
    runtime(conversationId: string): { running: boolean };
    handleSessionUpdate(notification: SessionNotification): void;
  };
  const newService = () => new ConversationService(store, new Hub(), loadConfig({ MIRADOR_DATA_DIR: join(scratch, `data-${crypto.randomUUID()}`) }), {} as never, {} as never, {} as never, new SystemNotifications(store, new Hub()));
  let conversations = newService();
  let internals = conversations as unknown as Internals;
  let promptThrows = false;
  const prompts: string[] = [];
  const steers: string[] = [];
  const cancelled: string[] = [];
  let turnEnd = Promise.withResolvers<{ stopReason: string }>();
  let holdTurns = false;
  const agent = {
    prompt: (_sessionId: string, blocks: ContentBlock[]) => {
      if (promptThrows) throw new Error("The agent isn't there.");
      prompts.push(textOf(blocks));
      return answerPrompt();
    },
    stopsSubagentsWhenSteered: () => false,
    canSteer: async () => true,
    steer: async (_sessionId: string, blocks: ContentBlock[]) => {
      steers.push(textOf(blocks));
      return "injected";
    },
    cancel: async (sessionId: string) => {
      cancelled.push(sessionId);
      turnEnd.resolve({ stopReason: "cancelled" });
      turnEnd = Promise.withResolvers();
    },
  };
  async function answerPrompt() {
    return holdTurns ? turnEnd.promise : { stopReason: "end_turn" };
  }
  const open = (title: string) => {
    const conversation = conversations.create("w1", { harness, profileId: "p1" });
    const sessionId = `ses_${title}`;
    store.updateConversation({ ...store.findConversation(conversation.id)!, acpSessionId: sessionId });
    internals.agentProcesses.set(agentProcessKey({ id: "p1", harness }, conversation, false), agent);
    internals.sessions.bind(conversation.id, sessionId);
    Object.assign(internals.runtime(conversation.id), { sessionId: Promise.resolve(sessionId), harness: agent });
    return { id: conversation.id, sessionId };
  };
  const watcher = open("watcher");
  const other = open("other");
  return {
    get conversations() {
      return conversations;
    },
    store,
    watcher: watcher.id,
    /** The agent's own tool call opens on the watcher, which keeps queued messages out of its turn. */
    toolCall: (status: "pending" | "completed") =>
      internals.handleSessionUpdate({
        sessionId: watcher.sessionId,
        update: status === "pending" ? { sessionUpdate: "tool_call", toolCallId: "toolu_main", title: "Bash", kind: "execute", status } : { sessionUpdate: "tool_call_update", toolCallId: "toolu_main", status },
      }),
    /** Keeps the watcher's next turn from reaching the agent until the session is opened. */
    sessionOpensLater: () => {
      const opened = Promise.withResolvers<string>();
      Object.assign(internals.runtime(watcher.id), { sessionId: opened.promise });
      return () => opened.resolve(watcher.sessionId);
    },
    promptsFail: (fails: boolean) => {
      promptThrows = fails;
    },
    /** The host starts again on the same store: a new service, its agent still there, with no reading yet. */
    restart: () => {
      conversations = newService();
      internals = conversations as unknown as Internals;
      const conversation = store.findConversation(watcher.id)!;
      internals.agentProcesses.set(agentProcessKey({ id: "p1", harness }, conversation, false), agent);
      internals.sessions.bind(watcher.id, watcher.sessionId);
      Object.assign(internals.runtime(watcher.id), { sessionId: Promise.resolve(watcher.sessionId), harness: agent });
      return conversations;
    },
    prompts,
    steers,
    cancelled,
    running: (id: string) => internals.runtime(id).running,
    holdTurns: () => {
      holdTurns = true;
    },
    endTurn: () => {
      turnEnd.resolve({ stopReason: "end_turn" });
      turnEnd = Promise.withResolvers();
    },
    /** The plan's reading arrives on the other conversation of the profile. */
    readingArrives: (utilization: number, resetsAt?: number) =>
      internals.handleSessionUpdate({ sessionId: other.sessionId, update: { sessionUpdate: "usage_update", used: 1, size: 2, _meta: reading(utilization, resetsAt) } as SessionNotification["update"] }),
    events: (id: string) => store.listEvents(id).map(({ event }) => event),
  };
}

async function until(condition: () => boolean, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("timed out waiting");
    await Bun.sleep(5);
  }
}

describe("arming", () => {
  test("a harness that reports no plan limits refuses it, and nothing is armed", () => {
    const host = hostWith("opencode");
    const { reply, refused } = host.conversations.planUsageAlertRequest(host.watcher, arm());
    expect(refused).toBe(true);
    expect(reply).toContain("opencode");
    expect(host.conversations.get(host.watcher).planUsageAlerts).toEqual([]);
  });

  test("a reading already at or over the percent refuses it", () => {
    const host = hostWith();
    host.readingArrives(0.85);
    const { reply, refused } = host.conversations.planUsageAlertRequest(host.watcher, arm({ percent: 80 }));
    expect(refused).toBe(true);
    expect(reply).toContain("already at 85%");
    expect(host.conversations.get(host.watcher).planUsageAlerts).toEqual([]);
  });

  test("below the percent it is armed, says so with the reading, and shows on the conversation", () => {
    const host = hostWith();
    host.readingArrives(0.55);
    const { reply, refused } = host.conversations.planUsageAlertRequest(host.watcher, arm({ percent: 80, deliver: "after-turn", whenIdle: "wake" }));
    expect(refused).toBe(false);
    expect(reply).toContain("Armed");
    expect(reply).toContain("now 55%");
    const [alert, ...more] = host.conversations.get(host.watcher).planUsageAlerts;
    expect(more).toEqual([]);
    expect(alert).toMatchObject({ window: "fiveHour", percent: 80, deliver: "after-turn", whenIdle: "wake", held: null });
  });

  test("on a profile that never reported plan limits it is armed, saying it may never fire", () => {
    const host = hostWith();
    const { reply, refused } = host.conversations.planUsageAlertRequest(host.watcher, arm());
    expect(refused).toBe(false);
    expect(reply).toContain("no reading yet");
    expect(reply).toContain("hasn't reported plan limits in the last week");
    expect(reply).not.toContain("next request");
    expect(reply).toContain("may never fire");
    expect(host.conversations.get(host.watcher).planUsageAlerts).toHaveLength(1);
  });

  test("with no reading since the host started, a profile that reported before is armed without that warning", () => {
    const host = hostWith();
    host.store.recordPlanQuota("p1", { fiveHour: { usedPercent: 20, resetsAt: null }, sevenDay: null }, Date.now() - 3 * 86_400_000);
    const { reply, refused } = host.conversations.planUsageAlertRequest(host.watcher, arm());
    expect(refused).toBe(false);
    expect(reply).toContain("no reading yet");
    expect(reply).not.toContain("reported plan limits");
  });

  test("with no profile, another harness's reading neither refuses it nor is quoted", () => {
    const host = hostWith();
    const noProfile = host.conversations.create("w1", { harness: "claude", profileId: "p1" });
    host.store.updateConversation({ ...host.store.findConversation(noProfile.id)!, profileId: null });
    const codexReading = { fiveHour: { usedPercent: 85, resetsAt: null }, sevenDay: null };
    (host.conversations as unknown as { planQuotas: { record(profileId: null, quotas: unknown, at: number): void } }).planQuotas.record(null, codexReading, Date.now());
    host.store.recordPlanQuota(null, codexReading, Date.now());
    const { reply, refused } = host.conversations.planUsageAlertRequest(noProfile.id, arm({ percent: 80 }));
    expect(refused).toBe(false);
    expect(reply).toContain("no reading yet");
    expect(reply).not.toContain("85");
    expect(reply).not.toContain("reported plan limits");
  });

  test("cancel removes the armed alert, and says when there was none", () => {
    const host = hostWith();
    host.conversations.planUsageAlertRequest(host.watcher, arm());
    expect(host.conversations.planUsageAlertRequest(host.watcher, { kind: "cancel", window: "fiveHour" }).reply).toContain("Cancelled the alert at 80%");
    expect(host.conversations.get(host.watcher).planUsageAlerts).toEqual([]);
    expect(host.conversations.planUsageAlertRequest(host.watcher, { kind: "cancel", window: "fiveHour" }).reply).toContain("No alert was armed");
  });
});

describe("a reading at the percent", () => {
  test("below it tells nobody", async () => {
    const host = hostWith();
    host.conversations.planUsageAlertRequest(host.watcher, arm({ whenIdle: "wake" }));
    host.readingArrives(0.7);
    await Bun.sleep(50);
    expect(host.prompts).toEqual([]);
    expect(host.conversations.get(host.watcher).planUsageAlerts).toHaveLength(1);
  });

  test("wakes an idle conversation set to wake with a turn that carries the warning, once", async () => {
    const host = hostWith();
    host.conversations.planUsageAlertRequest(host.watcher, arm({ whenIdle: "wake" }));
    host.readingArrives(0.82);
    await until(() => host.prompts.length === 1);
    expect(host.prompts[0]).toContain(ALERT_TITLE);
    expect(host.prompts[0]).toContain("82%");
    expect(host.prompts[0]).toContain("Wrap up");
    expect(host.conversations.get(host.watcher).planUsageAlerts).toEqual([]);
    expect(host.events(host.watcher)).toContainEqual(expect.objectContaining({ type: "plan-usage-alert", outcome: "fired", usedPercent: 82 }));
    host.readingArrives(0.9);
    await Bun.sleep(50);
    expect(host.prompts).toHaveLength(1);
  });

  test("goes to the conversation that armed it and not to the one the reading came on", async () => {
    const host = hostWith();
    host.conversations.planUsageAlertRequest(host.watcher, arm({ whenIdle: "wake", message: "Save and stop." }));
    host.readingArrives(0.82);
    await until(() => host.prompts.length === 1);
    expect(host.events(host.watcher).some((event) => event.type === "plan-usage-alert")).toBe(true);
    expect(host.prompts[0]).toEndWith("Save and stop.");
  });

  test("holds for an idle conversation set to next-message: no turn starts, it shows as held, the next prompt carries the warning, then it is gone", async () => {
    const host = hostWith();
    host.conversations.planUsageAlertRequest(host.watcher, arm({ whenIdle: "next-message" }));
    host.readingArrives(0.82);
    await Bun.sleep(50);
    expect(host.prompts).toEqual([]);
    const [held] = host.conversations.get(host.watcher).planUsageAlerts;
    expect(held?.held).toMatchObject({ usedPercent: 82 });
    expect(host.events(host.watcher)).toContainEqual(expect.objectContaining({ type: "plan-usage-alert", outcome: "held" }));

    await host.conversations.send(host.watcher, "Carry on with the build");
    expect(host.prompts).toHaveLength(1);
    expect(host.prompts[0]).toContain(ALERT_TITLE);
    expect(host.prompts[0]).toContain("Carry on with the build");
    expect(host.prompts[0]!.indexOf(ALERT_TITLE)).toBeLessThan(host.prompts[0]!.indexOf("Carry on with the build"));
    expect(host.conversations.get(host.watcher).planUsageAlerts).toEqual([]);

    await host.conversations.send(host.watcher, "And again");
    expect(host.prompts[1]).not.toContain(ALERT_TITLE);
  });
});

describe("a reading while the conversation works", () => {
  async function working(deliver: ArmRequest["deliver"]) {
    const host = hostWith();
    host.holdTurns();
    host.conversations.planUsageAlertRequest(host.watcher, arm({ deliver }));
    const turn = host.conversations.send(host.watcher, "Fix the build");
    await until(() => host.running(host.watcher) && host.prompts.length === 1);
    return { host, turn };
  }

  test("next-step steers the warning into the running turn", async () => {
    const { host, turn } = await working("next-step");
    host.readingArrives(0.82);
    await until(() => host.steers.length === 1);
    expect(host.steers[0]).toContain(ALERT_TITLE);
    expect(host.prompts).toHaveLength(1);
    expect(host.conversations.get(host.watcher).planUsageAlerts).toEqual([]);
    expect(host.events(host.watcher)).toContainEqual(expect.objectContaining({ type: "plan-usage-alert", outcome: "fired" }));
    host.endTurn();
    await turn;
  });

  test("after-turn waits in the queue until the turn ends, then goes out as the next prompt", async () => {
    const { host, turn } = await working("after-turn");
    host.readingArrives(0.82);
    await until(() => host.conversations.get(host.watcher).queuedMessages.length === 1);
    expect(host.conversations.get(host.watcher).queuedMessages[0]?.text).toContain(ALERT_TITLE);
    await Bun.sleep(50);
    expect(host.steers).toEqual([]);
    expect(host.prompts).toHaveLength(1);
    host.endTurn();
    await turn;
    await until(() => host.prompts.length === 2);
    expect(host.prompts[1]).toContain(ALERT_TITLE);
    expect(host.cancelled).toEqual([]);
    host.endTurn();
  });

  test("interrupt cancels the turn, and the warning goes out as the next prompt", async () => {
    const { host, turn } = await working("interrupt");
    host.readingArrives(0.82);
    await until(() => host.cancelled.length === 1);
    await turn;
    await until(() => host.prompts.length === 2);
    expect(host.prompts[1]).toContain(ALERT_TITLE);
    expect(host.steers).toEqual([]);
    host.endTurn();
  });
});

describe("an interrupt", () => {
  test("while the user's message waits behind a tool call of the agent's own, cancels the turn and sends the warning before that message", async () => {
    const host = hostWith();
    host.holdTurns();
    host.conversations.planUsageAlertRequest(host.watcher, arm({ deliver: "interrupt" }));
    const turn = host.conversations.send(host.watcher, "Fix the build");
    await until(() => host.running(host.watcher) && host.prompts.length === 1);
    host.toolCall("pending");
    await host.conversations.send(host.watcher, "and the docs");
    expect(host.conversations.get(host.watcher).queuedMessages.map(({ text }) => text)).toEqual(["and the docs"]);

    host.readingArrives(0.82);
    await until(() => host.cancelled.length === 1);
    await turn;
    await until(() => host.prompts.length === 2);
    expect(host.prompts[1]).toContain(ALERT_TITLE);
    expect(host.prompts[1]).not.toContain("and the docs");
    host.endTurn();
    await until(() => host.prompts.length === 3);
    expect(host.prompts[2]).toContain("and the docs");
    expect(host.steers).toEqual([]);
    host.endTurn();
  });

  test("before the turn's prompt has gone out, cancels nothing and the warning joins the turn", async () => {
    const host = hostWith();
    host.holdTurns();
    host.conversations.planUsageAlertRequest(host.watcher, arm({ deliver: "interrupt" }));
    const openSession = host.sessionOpensLater();
    const turn = host.conversations.send(host.watcher, "Fix the build");
    await until(() => host.running(host.watcher));
    expect(host.prompts).toEqual([]);

    host.readingArrives(0.82);
    await until(() => host.steers.length === 1 || host.conversations.get(host.watcher).queuedMessages.length === 1);
    await Bun.sleep(50);
    expect(host.cancelled).toEqual([]);
    const heard = host.steers[0] ?? host.conversations.get(host.watcher).queuedMessages[0]?.text;
    expect(heard).toContain(ALERT_TITLE);

    openSession();
    await until(() => host.prompts.length >= 1);
    expect(host.cancelled).toEqual([]);
    host.endTurn();
    await Promise.race([turn, Bun.sleep(1000)]);
    host.endTurn();
  });
});

describe("a held warning", () => {
  test("survives a prompt that fails before the agent took it, and the next prompt that goes out carries it", async () => {
    const host = hostWith();
    host.conversations.planUsageAlertRequest(host.watcher, arm({ whenIdle: "next-message" }));
    host.readingArrives(0.82);
    await Bun.sleep(50);
    expect(host.conversations.get(host.watcher).planUsageAlerts[0]?.held).not.toBeNull();

    host.promptsFail(true);
    await host.conversations.send(host.watcher, "First try");
    expect(host.prompts).toEqual([]);
    expect(host.conversations.get(host.watcher).planUsageAlerts[0]?.held).toMatchObject({ usedPercent: 82 });

    host.promptsFail(false);
    await host.conversations.send(host.watcher, "Second try");
    expect(host.prompts).toHaveLength(1);
    expect(host.prompts[0]).toContain(ALERT_TITLE);
    expect(host.conversations.get(host.watcher).planUsageAlerts).toEqual([]);
  });

  test("delivered after a restart with no reading yet says what it reached, not that the window started over", async () => {
    const host = hostWith();
    host.conversations.planUsageAlertRequest(host.watcher, arm({ whenIdle: "next-message" }));
    host.readingArrives(0.82);
    await Bun.sleep(50);

    const restarted = host.restart();
    expect(restarted.get(host.watcher).planUsageAlerts[0]?.held).toMatchObject({ usedPercent: 82 });
    await restarted.send(host.watcher, "Carry on");
    expect(host.prompts).toHaveLength(1);
    expect(host.prompts[0]).toContain("reached 82%");
    expect(host.prompts[0]).not.toContain("started over since");
    expect(restarted.get(host.watcher).planUsageAlerts).toEqual([]);
  });
});

test("stopping an alert removes it and appends a plan-usage-alert event with outcome stopped", () => {
  const host = hostWith();
  host.conversations.planUsageAlertRequest(host.watcher, arm());
  const [alert] = host.conversations.get(host.watcher).planUsageAlerts;
  host.conversations.stopPlanUsageAlert(host.watcher, alert!.id);
  expect(host.conversations.get(host.watcher).planUsageAlerts).toEqual([]);
  expect(host.events(host.watcher)).toContainEqual(expect.objectContaining({ type: "plan-usage-alert", outcome: "stopped", usedPercent: null, alert: expect.objectContaining({ id: alert!.id }) }));
});

test("stopping an alert that isn't there appends nothing", () => {
  const host = hostWith();
  host.conversations.stopPlanUsageAlert(host.watcher, "nope");
  expect(host.events(host.watcher).some((event) => event.type === "plan-usage-alert")).toBe(false);
});
