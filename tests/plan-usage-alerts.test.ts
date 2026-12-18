import { describe, expect, test } from "bun:test";
import { PlanUsageAlerts, type PlanReadingSource } from "../host/plan-usage-alerts.ts";
import { Store } from "../host/store.ts";
import type { Conversation, HarnessId, PlanAlertFiring, PlanQuotas, PlanUsageAlert } from "../shared/model.ts";
import type { PlanUsageAlertRequest } from "../shared/plan-usage-alerts.ts";

type Arm = Extract<PlanUsageAlertRequest, { kind: "arm" }>;

const arm = (percent: number, overrides: Partial<Arm> = {}): Arm => ({ kind: "arm", window: "fiveHour", percent, deliver: "next-step", whenIdle: "next-message", message: null, ...overrides });

const quotas = (fiveHour: number | null, sevenDay: number | null = null): PlanQuotas => ({
  fiveHour: fiveHour === null ? null : { usedPercent: fiveHour, resetsAt: 5000 },
  sevenDay: sevenDay === null ? null : { usedPercent: sevenDay, resetsAt: 9000 },
});

function setup() {
  const store = new Store(":memory:");
  store.insertWorkspace({ id: "w1", name: "project", path: "/tmp/project", defaultLaunch: { harness: "claude", profileId: null }, createdAt: 1 });
  const conversation = (id: string): Conversation => ({
    id,
    workspaceId: "w1",
    harness: "claude",
    profileId: null,
    title: id,
    titleSetByUser: false,
    acpSessionId: null,
    askMode: "wait",
    bypassPermissions: false,
    status: "idle",
    statusDetail: null,
    openInTerminal: null,
    contextUsage: null,
    queuedMessages: [],
    usageLimit: null,
    jobWaits: [],
    planUsageAlerts: [],
    asyncTasks: [],
    waitingFor: null,
    pendingRequest: null,
    lastWords: null,
    activity: null,
    configOptions: [],
    position: 0,
    createdAt: 1,
    updatedAt: 1,
  });
  ["c1", "c2"].forEach((id) => store.insertConversation(conversation(id)));
  const profiles = new Map<string, string | null>([
    ["c1", "p1"],
    ["c2", "p1"],
  ]);
  const harnesses = new Map<string, HarnessId>();
  const sourceOf = (id: string): PlanReadingSource | undefined => (profiles.has(id) ? { profileId: profiles.get(id) ?? null, harness: harnesses.get(id) ?? "claude" } : undefined);
  const changed: string[] = [];
  const fired: { conversationId: string; alert: PlanUsageAlert; firing: PlanAlertFiring }[] = [];
  const events = {
    changed: (conversationId: string) => changed.push(conversationId),
    fired: (conversationId: string, alert: PlanUsageAlert, firing: PlanAlertFiring) => fired.push({ conversationId, alert, firing }),
  };
  const alertsOn = (target: Store) => new PlanUsageAlerts(target, events, sourceOf);
  const alerts = alertsOn(store);
  alerts.startAll();
  return { store, alerts, alertsOn, profiles, harnesses, sourceOf, changed, fired };
}

const claudeOn = (profileId: string | null): PlanReadingSource => ({ profileId, harness: "claude" });

describe("PlanUsageAlerts", () => {
  test("arming keeps one armed alert per window and conversation, and tells the conversation", () => {
    const { alerts, changed, store } = setup();
    const first = alerts.arm("c1", arm(80), 10);
    const second = alerts.arm("c1", arm(90), 20);
    const weekly = alerts.arm("c1", arm(50, { window: "sevenDay" }), 30);
    alerts.arm("c2", arm(70), 40);
    expect(first.id).not.toBe(second.id);
    expect(alerts.in("c1")).toEqual([second, weekly]);
    expect(alerts.in("c2")).toHaveLength(1);
    expect(store.listPlanUsageAlerts().filter(({ conversationId }) => conversationId === "c1").map(({ alert }) => alert.id)).toEqual([second.id, weekly.id]);
    expect(changed).toEqual(["c1", "c1", "c1", "c2"]);
  });

  test("an armed alert starts with nothing held", () => {
    const { alerts } = setup();
    expect(alerts.arm("c1", arm(80, { message: "wrap up" }), 1)).toMatchObject({ percent: 80, message: "wrap up", held: null, since: 1 });
  });

  test("cancel removes the armed alert of that window only", () => {
    const { alerts, changed } = setup();
    const five = alerts.arm("c1", arm(80), 1);
    const week = alerts.arm("c1", arm(50, { window: "sevenDay" }), 2);
    changed.length = 0;
    expect(alerts.cancel("c1", "fiveHour")).toEqual(five);
    expect(alerts.in("c1")).toEqual([week]);
    expect(changed).toEqual(["c1"]);
    expect(alerts.cancel("c1", "fiveHour")).toBeUndefined();
    expect(alerts.cancel("c2", "sevenDay")).toBeUndefined();
    expect(changed).toEqual(["c1"]);
  });

  test("stop removes an armed or held alert, but only of its own conversation", () => {
    const { alerts, store } = setup();
    const armed = alerts.arm("c1", arm(80), 1);
    expect(alerts.stop("c2", armed.id)).toBeUndefined();
    expect(alerts.in("c1")).toEqual([armed]);
    expect(alerts.stop("c1", armed.id)).toEqual(armed);
    expect(alerts.in("c1")).toEqual([]);
    expect(store.listPlanUsageAlerts()).toEqual([]);
    const held = alerts.arm("c1", arm(60), 2);
    alerts.hold("c1", held, { usedPercent: 61, resetsAt: 5000, at: 3 });
    expect(alerts.stop("c1", held.id)?.held).not.toBeNull();
    expect(alerts.in("c1")).toEqual([]);
  });

  test("a reading at or over the percent fires the alert once and removes it", () => {
    const { alerts, fired, store } = setup();
    const alert = alerts.arm("c1", arm(80), 1);
    alerts.readingsArrived(claudeOn("p1"), quotas(79.9), 100);
    expect(fired).toEqual([]);
    alerts.readingsArrived(claudeOn("p1"), quotas(80), 200);
    expect(fired).toEqual([{ conversationId: "c1", alert, firing: { usedPercent: 80, resetsAt: 5000, at: 200 } }]);
    expect(alerts.in("c1")).toEqual([]);
    expect(store.listPlanUsageAlerts()).toEqual([]);
    alerts.readingsArrived(claudeOn("p1"), quotas(95), 300);
    expect(fired).toHaveLength(1);
  });

  test("a reading that only rounds to the percent fires: 56.99999999999999 counts as 57", () => {
    const { alerts, fired } = setup();
    alerts.arm("c1", arm(57), 1);
    alerts.readingsArrived(claudeOn("p1"), quotas(56.99999999999999), 100);
    expect(fired).toHaveLength(1);
    expect(fired[0]!.firing.usedPercent).toBe(57);
  });

  test("the alert is gone from the conversation by the time it fires", () => {
    const { store, sourceOf } = setup();
    const seen: PlanUsageAlert[][] = [];
    const alerts: PlanUsageAlerts = new PlanUsageAlerts(store, { changed: () => {}, fired: (conversationId) => seen.push(alerts.in(conversationId)) }, sourceOf);
    alerts.startAll();
    alerts.arm("c1", arm(10), 1);
    alerts.readingsArrived(claudeOn("p1"), quotas(50), 2);
    expect(seen).toEqual([[]]);
  });

  test("only the window of the alert counts, and a missing window does not fire", () => {
    const { alerts, fired } = setup();
    alerts.arm("c1", arm(50, { window: "sevenDay" }), 1);
    alerts.readingsArrived(claudeOn("p1"), quotas(99, null), 100);
    expect(fired).toEqual([]);
    alerts.readingsArrived(claudeOn("p1"), quotas(null, 49), 101);
    expect(fired).toEqual([]);
    alerts.readingsArrived(claudeOn("p1"), quotas(null, 50), 102);
    expect(fired).toHaveLength(1);
  });

  test("a stale reading whose window already reset does not fire the alert", () => {
    const { alerts, fired } = setup();
    alerts.arm("c1", arm(80), 1);
    alerts.readingsArrived(claudeOn("p1"), quotas(95), 5000);
    alerts.readingsArrived(claudeOn("p1"), quotas(95), 6000);
    expect(fired).toEqual([]);
    alerts.readingsArrived(claudeOn("p1"), { fiveHour: { usedPercent: 85, resetsAt: null }, sevenDay: null }, 6001);
    expect(fired).toHaveLength(1);
  });

  test("another profile's reading does not fire it, and the null profile is a profile of its own", () => {
    const { alerts, fired, profiles } = setup();
    alerts.arm("c1", arm(10), 1);
    alerts.readingsArrived(claudeOn("p2"), quotas(99), 100);
    alerts.readingsArrived(claudeOn(null), quotas(99), 101);
    expect(fired).toEqual([]);
    profiles.set("c1", null);
    alerts.readingsArrived(claudeOn(null), quotas(99), 102);
    expect(fired).toHaveLength(1);
  });

  test("with no profile, another harness's reading does not fire it", () => {
    const { alerts, fired, profiles, harnesses } = setup();
    profiles.set("c1", null);
    alerts.arm("c1", arm(80), 1);
    alerts.readingsArrived({ profileId: null, harness: "codex" }, quotas(85), 100);
    expect(fired).toEqual([]);
    harnesses.set("c1", "codex");
    alerts.readingsArrived({ profileId: null, harness: "codex" }, quotas(85), 101);
    expect(fired).toHaveLength(1);
  });

  test("the profile is read when the reading arrives, so a conversation that changed profile follows it", () => {
    const { alerts, fired, profiles } = setup();
    alerts.arm("c1", arm(10), 1);
    profiles.set("c1", "p2");
    alerts.readingsArrived(claudeOn("p1"), quotas(99), 100);
    expect(fired).toEqual([]);
    alerts.readingsArrived(claudeOn("p2"), quotas(99), 101);
    expect(fired).toHaveLength(1);
  });

  test("a conversation that no longer exists is skipped", () => {
    const { alerts, fired, profiles } = setup();
    alerts.arm("c1", arm(10), 1);
    profiles.delete("c1");
    alerts.readingsArrived(claudeOn("p1"), quotas(99), 100);
    expect(fired).toEqual([]);
  });

  test("one reading fires the alerts of several conversations and windows", () => {
    const { alerts, fired } = setup();
    alerts.arm("c1", arm(10), 1);
    alerts.arm("c1", arm(20, { window: "sevenDay" }), 2);
    alerts.arm("c2", arm(30), 3);
    alerts.arm("c2", arm(95, { window: "sevenDay" }), 4);
    alerts.readingsArrived(claudeOn("p1"), quotas(50, 25), 100);
    expect(fired.map(({ conversationId, alert }) => `${conversationId}:${alert.window}:${alert.percent}`)).toEqual(["c1:fiveHour:10", "c1:sevenDay:20", "c2:fiveHour:30"]);
    expect(alerts.in("c2").map(({ percent }) => percent)).toEqual([95]);
    expect(alerts.in("c1")).toEqual([]);
  });

  test("holding keeps the alert with its firing, heldIn shows it without removing, and delivered removes it", () => {
    const { alerts, store, changed } = setup();
    const alert = alerts.arm("c1", arm(80), 1);
    const firing = { usedPercent: 82, resetsAt: 5000, at: 9 };
    changed.length = 0;
    alerts.hold("c1", alert, firing);
    expect(alerts.in("c1")).toEqual([{ ...alert, held: firing }]);
    expect(store.listPlanUsageAlerts()).toEqual([{ conversationId: "c1", alert: { ...alert, held: firing } }]);
    expect(changed).toEqual(["c1"]);
    expect(alerts.heldIn("c2")).toEqual([]);
    expect(alerts.heldIn("c1")).toEqual([{ ...alert, held: firing }]);
    expect(alerts.heldIn("c1")).toEqual([{ ...alert, held: firing }]);
    expect(store.listPlanUsageAlerts()).toHaveLength(1);
    expect(changed).toEqual(["c1"]);
    alerts.delivered("c1", alerts.heldIn("c1"));
    expect(alerts.in("c1")).toEqual([]);
    expect(store.listPlanUsageAlerts()).toEqual([]);
    expect(changed).toEqual(["c1", "c1"]);
    alerts.delivered("c1", [{ ...alert, held: firing }]);
    expect(changed).toEqual(["c1", "c1"]);
  });

  test("delivered ignores the alert ids of another conversation", () => {
    const { alerts, store, changed } = setup();
    const alert = alerts.arm("c1", arm(80), 1);
    alerts.hold("c1", alert, { usedPercent: 82, resetsAt: 5000, at: 9 });
    changed.length = 0;
    alerts.delivered("c2", alerts.heldIn("c1"));
    expect(alerts.heldIn("c1")).toHaveLength(1);
    expect(store.listPlanUsageAlerts()).toHaveLength(1);
    expect(changed).toEqual([]);
  });

  test("delivered leaves armed alerts, and a held alert neither fires again nor is replaced by arming", () => {
    const { alerts, fired } = setup();
    const old = alerts.arm("c1", arm(80), 1);
    alerts.hold("c1", old, { usedPercent: 81, resetsAt: 5000, at: 2 });
    const fresh = alerts.arm("c1", arm(90), 3);
    expect(alerts.in("c1").map(({ id }) => id)).toEqual([old.id, fresh.id]);
    alerts.readingsArrived(claudeOn("p1"), quotas(85), 4);
    expect(fired).toEqual([]);
    expect(alerts.heldIn("c1").map(({ id }) => id)).toEqual([old.id]);
    alerts.delivered("c1", alerts.heldIn("c1"));
    expect(alerts.in("c1")).toEqual([fresh]);
  });

  test("a new instance on the same store restores armed and held alerts, oldest first", () => {
    const { alerts, alertsOn, store } = setup();
    const armed = alerts.arm("c1", arm(80), 2);
    const held = alerts.arm("c1", arm(50, { window: "sevenDay", message: "now" }), 1);
    const firing = { usedPercent: 51, resetsAt: 9000, at: 3 };
    alerts.hold("c1", held, firing);
    const restarted = alertsOn(store);
    expect(restarted.in("c1")).toEqual([]);
    restarted.startAll();
    expect(restarted.in("c1")).toEqual([{ ...held, held: firing }, armed]);
  });

  test("forget drops the conversation's alerts from memory and the store", () => {
    const { alerts, alertsOn, store } = setup();
    alerts.arm("c1", arm(80), 1);
    alerts.arm("c2", arm(80), 2);
    alerts.forget("c1");
    expect(alerts.in("c1")).toEqual([]);
    expect(alerts.in("c2")).toHaveLength(1);
    expect(store.listPlanUsageAlerts().map(({ conversationId }) => conversationId)).toEqual(["c2"]);
    const restarted = alertsOn(store);
    restarted.startAll();
    expect(restarted.in("c1")).toEqual([]);
  });

  test("deleting the conversation deletes its stored alerts", () => {
    const { alerts, store } = setup();
    alerts.arm("c1", arm(80), 1);
    alerts.arm("c2", arm(80), 2);
    store.deleteConversation("c1");
    expect(store.listPlanUsageAlerts().map(({ conversationId }) => conversationId)).toEqual(["c2"]);
  });
});
