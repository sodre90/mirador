import { formatDurationWith, type DurationWords } from "../shared/duration.ts";
import { RECAPPED_FROM_MS } from "../shared/notices.ts";
import type { RoomAlert } from "../shared/room-reading.ts";
import { notificationBody, permissionToolText, type NotificationAbout, type NotificationReason, type RoomAsk, type SystemNotification } from "../shared/system-notifications.ts";
import { oneLine } from "../shared/written-text.ts";
import type { desktop } from "./i18n/en/desktop.ts";
import { errorText, type ProblemWords } from "./problem-text.ts";

/** The words of a language a notification needs, from the page's dictionaries or the desktop app's. */
export interface NotificationWords {
  desktop: Pick<typeof desktop, "untitled" | "notifications">;
  chat: { duration: DurationWords };
  problems: ProblemWords;
}

function roomAskText(ask: RoomAsk, words: NotificationWords["desktop"]["notifications"]) {
  if (ask.kind === "network") return words.toReach(ask.place);
  if (ask.kind === "workspace") return words.roomWorkspaceFor(ask.agent);
  const base = ask.role ? words.taskOf(ask.by, words.authorRoles[ask.role]) : words.taskFrom(ask.by);
  const text = ask.text ? oneLine(ask.text) : "";
  return text ? `${base} — ${text}` : base;
}

function finishedText(
  { reply, tookMs, filesEdited }: Extract<NotificationReason, { kind: "finished" }>,
  words: NotificationWords["desktop"]["notifications"],
  durationWords: DurationWords,
) {
  const duration = tookMs !== undefined && tookMs >= RECAPPED_FROM_MS ? formatDurationWith(tookMs, durationWords) : null;
  const files = filesEdited !== undefined && filesEdited > 0 ? words.filesEdited(filesEdited) : null;
  const snippet = reply ? oneLine(reply) : "";
  if (!duration && !files && !snippet) return words.finished;
  const head = [duration ? words.finishedAfter(duration) : words.finishedShort, files].filter(Boolean).join(" · ");
  return snippet ? words.finishedWithReply(head, snippet) : head;
}

function reasonText(reason: NotificationReason, { desktop: { notifications: words }, chat: { duration }, problems }: NotificationWords) {
  switch (reason.kind) {
    case "question":
      return words.asks(reason.question);
    case "permission":
      return words.wantsPermission(reason.ask ? roomAskText(reason.ask, words) : permissionToolText(reason.tool, reason.detail, words.aTool));
    case "finished":
      return finishedText(reason, words, duration);
    case "error":
      return words.stoppedWithError(errorText(reason, problems));
    case "job-ended":
      return reason.message;
    case "reminder":
      return reason.note ? words.reminderWithNote(reason.note) : words.reminder;
  }
}

function roomAlertText(alert: RoomAlert, { desktop: { notifications: words } }: NotificationWords) {
  switch (alert.about) {
    case "mention":
      return words.tagged(alert.by, alert.text);
    case "confirm":
      return words.waitsToConfirm(alert.question);
    case "approve":
      return words.waitsToApprove(alert.what);
    case "knock":
      return alert.by ? words.waitsToBeLetIn(alert.by) : words.someoneWaitsToBeLetIn;
  }
}

function translated(notification: SystemNotification, about: NotificationAbout, words: NotificationWords): Pick<SystemNotification, "title" | "body"> {
  if (about.kind === "join-request") {
    const { name, fromAddress, tailscaleUser } = about.request;
    return { title: words.desktop.notifications.joinRequest(name), body: words.desktop.notifications.joinRequestBody(fromAddress, tailscaleUser) };
  }
  if (about.kind === "room") return { title: notification.title, body: notificationBody(roomAlertText(about.alert, words)) };
  return { title: about.untitled ? words.desktop.untitled : notification.title, body: notificationBody(reasonText(about.reason, words)) };
}

/** The notification in the language of these words; one from a host that doesn't say what it is about stays in English. */
export const inLanguage = (notification: SystemNotification, words: NotificationWords): SystemNotification =>
  notification.about ? { ...notification, ...translated(notification, notification.about, words) } : notification;
