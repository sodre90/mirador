import { reportedPercent, type PlanUsageAlertRequest } from "../shared/plan-usage-alerts.ts";
import type { HarnessId, PlanAlertFiring, PlanQuotas, PlanUsageAlert, PlanWindowName } from "../shared/model.ts";
import type { Store } from "./store.ts";

export interface PlanUsageAlertEvents {
  /** The conversation's alerts changed: one was armed, replaced, cancelled, stopped, fired, held or taken. */
  changed(conversationId: string): void;
  /** An armed alert's window reading is at or over its percent; the alert is already removed. */
  fired(conversationId: string, alert: PlanUsageAlert, firing: PlanAlertFiring): void;
}

/** Where a conversation's readings come from: its profile, and its harness, since conversations with no profile share the null one. */
export interface PlanReadingSource {
  profileId: string | null;
  harness: HarnessId;
}

interface Kept {
  conversationId: string;
  alert: PlanUsageAlert;
}

/** Alerts agents armed on their plan's usage limits, kept until a reading reaches their percent; stored, so they survive a host restart. */
export class PlanUsageAlerts {
  private readonly kept = new Map<string, Kept>();

  constructor(
    private readonly store: Store,
    private readonly events: PlanUsageAlertEvents,
    private readonly sourceOf: (conversationId: string) => PlanReadingSource | undefined,
  ) {}

  startAll() {
    this.kept.clear();
    this.store.listPlanUsageAlerts().forEach(({ conversationId, alert }) => this.kept.set(alert.id, { conversationId, alert }));
  }

  /** Replaces the conversation's armed alert for the same window; one held for the next message stays. */
  arm(conversationId: string, { window, percent, deliver, whenIdle, message }: Extract<PlanUsageAlertRequest, { kind: "arm" }>, now: number): PlanUsageAlert {
    this.armedIn(conversationId, window).forEach(({ alert }) => this.remove(alert.id));
    const alert: PlanUsageAlert = { id: crypto.randomUUID(), window, percent, deliver, whenIdle, message, since: now, held: null };
    this.keep(conversationId, alert);
    this.events.changed(conversationId);
    return alert;
  }

  cancel(conversationId: string, window: PlanWindowName): PlanUsageAlert | undefined {
    const [cancelled] = this.armedIn(conversationId, window);
    if (!cancelled) return undefined;
    this.remove(cancelled.alert.id);
    this.events.changed(conversationId);
    return cancelled.alert;
  }

  /** The alert it stopped, armed or held. */
  stop(conversationId: string, alertId: string): PlanUsageAlert | undefined {
    const stopped = this.kept.get(alertId);
    if (stopped?.conversationId !== conversationId) return undefined;
    this.remove(alertId);
    this.events.changed(conversationId);
    return stopped.alert;
  }

  in(conversationId: string): PlanUsageAlert[] {
    return this.of(conversationId).map(({ alert }) => alert);
  }

  /** The source is looked up now, not when the alert was armed: a conversation can change its profile. */
  readingsArrived({ profileId, harness }: PlanReadingSource, quotas: PlanQuotas, at: number) {
    const reached: { conversationId: string; alert: PlanUsageAlert; firing: PlanAlertFiring }[] = [];
    for (const { conversationId, alert } of this.kept.values()) {
      const window = quotas[alert.window];
      const source = this.sourceOf(conversationId);
      if (alert.held || !window || (window.resetsAt !== null && window.resetsAt <= at) || source?.profileId !== profileId || source.harness !== harness) continue;
      const usedPercent = reportedPercent(window.usedPercent);
      if (usedPercent >= alert.percent) reached.push({ conversationId, alert, firing: { usedPercent, resetsAt: window.resetsAt, at } });
    }
    for (const { conversationId, alert, firing } of reached) {
      this.remove(alert.id);
      this.events.changed(conversationId);
      this.events.fired(conversationId, alert, firing);
    }
  }

  /** The alert fired while the agent could not be told; it goes with the conversation's next message. */
  hold(conversationId: string, alert: PlanUsageAlert, firing: PlanAlertFiring) {
    this.keep(conversationId, { ...alert, held: firing });
    this.events.changed(conversationId);
  }

  heldIn(conversationId: string): PlanUsageAlert[] {
    return this.in(conversationId).filter((alert) => alert.held);
  }

  /** Called once the prompt carrying these held warnings went out, so a prompt that failed before keeps them. */
  delivered(conversationId: string, alerts: PlanUsageAlert[]) {
    const gone = alerts.filter((alert) => this.kept.get(alert.id)?.conversationId === conversationId);
    gone.forEach((alert) => this.remove(alert.id));
    if (gone.length > 0) this.events.changed(conversationId);
  }

  /** The conversation is gone or retired from its room. */
  forget(conversationId: string) {
    this.of(conversationId).forEach(({ alert }) => this.remove(alert.id));
  }

  private of(conversationId: string) {
    return [...this.kept.values()].filter((kept) => kept.conversationId === conversationId).sort((a, b) => a.alert.since - b.alert.since);
  }

  private armedIn(conversationId: string, window: PlanWindowName) {
    return this.of(conversationId).filter(({ alert }) => alert.window === window && !alert.held);
  }

  private keep(conversationId: string, alert: PlanUsageAlert) {
    this.kept.set(alert.id, { conversationId, alert });
    this.store.savePlanUsageAlert(conversationId, alert);
  }

  private remove(alertId: string) {
    this.kept.delete(alertId);
    this.store.deletePlanUsageAlert(alertId);
  }
}
