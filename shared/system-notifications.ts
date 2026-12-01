import { englishDuration } from "./duration.ts";
import type { HostProblem } from "./host-problems.ts";
import { replyOf } from "./last-words.ts";
import { isUntitled, type Conversation, type JoinRequest, type StoredEvent } from "./model.ts";
import { RECAPPED_FROM_MS } from "./notices.ts";
import type { RoomAlert } from "./room-reading.ts";
import type { RoomAuthorRole } from "./rooms.ts";
import { cutWithEllipsis } from "./text-cut.ts";
import { oneLine, shownAsWritten } from "./written-text.ts";

/** What a request for permission asks, where it isn't a tool: a task in a room, a brought agent's call into its workspace, or a place a sandbox's connection waits to reach. */
export type RoomAsk =
  | { kind: "task"; by: string; role?: RoomAuthorRole; text?: string }
  | { kind: "workspace"; agent: string }
  | { kind: "network"; place: string };

/** Why a conversation needs you: everything that makes it your move. */
export type NotificationReason =
  | { kind: "question"; question: string }
  | { kind: "permission"; tool?: string | null; detail?: string; ask?: RoomAsk }
  | { kind: "finished"; reply?: string; tookMs?: number; filesEdited?: number }
  | { kind: "error"; message: string; problem?: HostProblem }
  /** A job the agent left running ended, and its message is for you rather than the agent. */
  | { kind: "job-ended"; message: string }
  /** The time came that the user asked to come back to it at. */
  | { kind: "reminder"; note?: string };

/** What a notification says, for a page or the desktop app to put in its own language; title and body say it in English. */
export type NotificationAbout =
  | { kind: "conversation"; reason: NotificationReason; untitled?: true }
  | { kind: "join-request"; request: Pick<JoinRequest, "name" | "fromAddress" | "tailscaleUser"> }
  | { kind: "room"; alert: RoomAlert };

/** What a notification is about, so a device can let through only the kinds its owner wants; "plugin" is one a plugin sends of its own. */
export type NotificationKind = NotificationReason["kind"] | "join-request" | "plugin";

export interface SystemNotification {
  /** Set on the ones phones may also get as pushes; a phone answers notification.shown with it. */
  id?: string;
  kind: NotificationKind;
  /** Set when another machine sent it on through this host; the conversation is that machine's. */
  machineId?: string;
  /** None when it is about this machine itself, e.g. a device asking to join it. */
  conversationId?: string;
  /** The room it calls you to, of this machine or, with `machineId`, of that one. */
  roomId?: string;
  title: string;
  workspace: string;
  body: string;
  about?: NotificationAbout;
}

const BODY_LENGTH = 200;
const DETAIL_BOUNDARY = /[\s:/\\"'`([{\],.;-]/;

/** Whether a permission's title already names the detail as a whole token or path segment, so repeating it would clutter the notification. */
export function titleIncludesDetail(title: string, detail: string) {
  const normalizedTitle = oneLine(title).toLowerCase();
  const normalizedDetail = oneLine(detail).toLowerCase();
  if (!normalizedDetail) return true;
  if (normalizedTitle === normalizedDetail) return true;
  for (let from = 0; ; ) {
    const index = normalizedTitle.indexOf(normalizedDetail, from);
    if (index === -1) return false;
    const before = index === 0 ? "" : normalizedTitle[index - 1]!;
    const after = index + normalizedDetail.length === normalizedTitle.length ? "" : normalizedTitle[index + normalizedDetail.length]!;
    if ((before === "" || DETAIL_BOUNDARY.test(before)) && (after === "" || DETAIL_BOUNDARY.test(after))) return true;
    from = index + 1;
  }
}

/** Tool name plus its command or path detail when the title doesn't already carry it. */
export function permissionToolText(tool: string | null | undefined, detail: string | undefined, fallbackTool: string) {
  const name = tool && oneLine(tool) ? tool : fallbackTool;
  const extra = detail ? oneLine(detail) : "";
  return extra && !(tool && titleIncludesDetail(tool, extra)) ? `${name} — ${extra}` : name;
}

function roomAskText(ask: RoomAsk) {
  if (ask.kind === "network") return `to reach ${ask.place}`;
  if (ask.kind === "workspace") return `the room's workspace, for ${ask.agent}`;
  const base = ask.role ? `a task of ${ask.by}, ${ask.role}` : `a task from ${ask.by}`;
  const text = ask.text ? oneLine(ask.text) : "";
  return text ? `${base} — ${text}` : base;
}

function finishedText({ reply, tookMs, filesEdited }: Extract<NotificationReason, { kind: "finished" }>) {
  const duration = tookMs !== undefined && tookMs >= RECAPPED_FROM_MS ? englishDuration(tookMs) : null;
  const files = filesEdited !== undefined && filesEdited > 0 ? (filesEdited === 1 ? "1 file edited" : `${filesEdited} files edited`) : null;
  const snippet = reply ? oneLine(reply) : "";
  if (!duration && !files && !snippet) return "Finished, waiting for you";
  const head = [duration ? `Finished after ${duration}` : "Finished", files].filter(Boolean).join(" · ");
  return snippet ? `${head}: ${snippet}` : head;
}

function reasonText(reason: NotificationReason) {
  switch (reason.kind) {
    case "question":
      return `Asks: ${reason.question}`;
    case "permission":
      return `Wants permission: ${reason.ask ? roomAskText(reason.ask) : permissionToolText(reason.tool, reason.detail, "a tool")}`;
    case "finished":
      return finishedText(reason);
    case "error":
      return `Stopped with an error: ${reason.message}`;
    case "job-ended":
      return reason.message;
    case "reminder":
      return reason.note ? `Back to it: ${reason.note}` : "You asked to come back to this now";
  }
}

/** On one line, and short enough for a notification to show it whole. */
export const notificationBody = (text: string) => cutWithEllipsis(oneLine(text), BODY_LENGTH - 1, BODY_LENGTH);

/** Room task text as a permission notification carries it: visible characters only, on one line, short enough for the notification. */
export const roomTaskNotificationText = (text: string) => notificationBody(shownAsWritten(text)) || undefined;

/** Details a finished turn's notification carries: what the agent said, how long a longer turn worked, and how many files it edited. */
export function finishedReasonOf(turn: StoredEvent[]): Extract<NotificationReason, { kind: "finished" }> {
  const rawReply = replyOf(turn).text;
  const reply = rawReply ? notificationBody(rawReply) : undefined;
  const turnEnd = turn.findLast(({ event }) => event.type === "turn-end");
  const tookMs =
    turnEnd?.event.type === "turn-end" && turnEnd.event.startedAt !== undefined && turnEnd.at - turnEnd.event.startedAt >= RECAPPED_FROM_MS
      ? turnEnd.at - turnEnd.event.startedAt
      : undefined;
  const filesEdited =
    turnEnd?.event.type === "turn-end" && turnEnd.event.filesEdited !== undefined && turnEnd.event.filesEdited > 0
      ? turnEnd.event.filesEdited
      : undefined;
  return {
    kind: "finished",
    ...(reply && { reply }),
    ...(tookMs !== undefined && { tookMs }),
    ...(filesEdited !== undefined && { filesEdited }),
  };
}

export const systemNotification = (
  conversation: Pick<Conversation, "id" | "title" | "titleSetByUser">,
  workspace: string,
  reason: NotificationReason,
): SystemNotification => ({
  kind: reason.kind,
  conversationId: conversation.id,
  title: conversation.title,
  workspace,
  body: notificationBody(reasonText(reason)),
  about: { kind: "conversation", reason, ...(isUntitled(conversation) && { untitled: true as const }) },
});

/** Something in a room waits for you with no agent's conversation of yours to tell of it: the room's name as the title, and what for. */
export const roomWaitingNotification = (roomId: string, roomName: string, place: string, reason: NotificationReason): SystemNotification => ({
  kind: reason.kind,
  roomId,
  title: roomName,
  workspace: place,
  body: notificationBody(reasonText(reason)),
  about: { kind: "conversation", reason },
});

export type TurnOutcome = { stopReason: string } | { error: string; problem?: HostProblem };

/**
 * A turn you cancelled, one whose queued message goes out right away, or one that finished to wait for a job whose end
 * resumes the agent, is not your move.
 */
export function turnEndReason(
  outcome: TurnOutcome,
  { messagesQueued = false, resumedByAJob = false, holdsQueue = false } = {},
): Extract<NotificationReason, { kind: "finished" | "error" }> | null {
  if (messagesQueued && !holdsQueue) return null;
  if ("error" in outcome) return { kind: "error", message: outcome.error, ...(outcome.problem && { problem: outcome.problem }) };
  return outcome.stopReason === "cancelled" || resumedByAJob ? null : { kind: "finished" };
}

/** On this machine's own screen, so whoever sits there can let the device in, typing the number it shows. */
export const joinRequestNotification = ({ name, fromAddress, tailscaleUser }: JoinRequest): SystemNotification => ({
  kind: "join-request",
  title: `${name} asks to join Mirador`,
  workspace: "",
  body: `From ${fromAddress}${tailscaleUser ? `, signed in to Tailscale as ${tailscaleUser}` : ""}. Open Mirador to approve it by typing the number it shows. Approving makes it one of your own devices, with full control of Mirador; let anyone else in with a room invite.`,
  about: { kind: "join-request", request: { name, fromAddress, tailscaleUser } },
});

function roomAlertText(alert: RoomAlert) {
  switch (alert.about) {
    case "mention":
      return `${alert.by} tagged you: ${alert.text}`;
    case "confirm":
      return `Waits for you to confirm the answer: ${alert.question}`;
    case "approve":
      return `Waits for your approval: ${alert.what}`;
    case "knock":
      return alert.by ? `Someone waits for you to let them in, giving the name “${alert.by}”` : "Someone waits for you to let them in";
  }
}

/** A room calls you: its name as the title, and what for; phones take it as they take an agent's question, which also waits for you. */
export const roomNotification = (roomId: string, roomName: string, place: string, alert: RoomAlert): SystemNotification => ({
  kind: "question",
  roomId,
  title: roomName,
  workspace: place,
  body: notificationBody(roomAlertText(alert)),
  about: { kind: "room", alert },
});

const TITLE_LENGTH = 120;

/** What a plugin tells the user, in its own words: the title and body it wrote, and the workspace it's about. */
export const pluginNotification = (workspace: string, { title, body }: { title: string; body: string }): SystemNotification => ({
  kind: "plugin",
  title: cutWithEllipsis(oneLine(title), TITLE_LENGTH - 1, TITLE_LENGTH),
  workspace,
  body: notificationBody(body),
});

/** Where a notification has no subtitle line (browsers, Linux), the workspace leads the body. */
export const bodyWithWorkspace = ({ workspace, body }: SystemNotification) => (workspace ? `${workspace} · ${body}` : body);
