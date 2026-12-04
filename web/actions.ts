import type { Dispatch } from "react";
import { sessionHasRecord } from "../shared/conversation-begun.ts";
import type { Conversation, ConversationPlace, StoredEvent, Workspace } from "../shared/model.ts";
import { connection } from "./connection.ts";
import { askToFindOnPage } from "./PageFind.tsx";
import type { AppAction } from "./state.ts";

/**
 * Without a profile yet, the main pane offers to set one up instead, as it does with no conversation open. Without
 * `startsIn`, the conversation works where the workspace starts its conversations.
 */
export function startConversationIn(workspace: Workspace, dispatch: Dispatch<AppAction>, prompt?: string, startsIn?: ConversationPlace) {
  if (workspace.defaultLaunch.profileId === null) return dispatch({ type: "select", conversationId: null });
  dispatch({ type: "awaiting-conversation", workspaceId: workspace.id });
  connection.send({ type: "conversation.create", workspaceId: workspace.id, ...(prompt && { prompt }), ...(startsIn && { startsIn }) });
}

/** The agent has a session to copy once it has worked on a message there, as the conversation's loaded history shows. */
export const canFork = (conversation: Conversation, history: { loaded: boolean; events: StoredEvent[] }) =>
  conversation.acpSessionId !== null && history.loaded && sessionHasRecord(history.events);

/** Into a new conversation: the whole of this one, or its history through the turn begun with the message at `throughTurnSeq`. */
export function forkConversation(conversation: Conversation, dispatch: Dispatch<AppAction>, throughTurnSeq?: number) {
  dispatch({ type: "awaiting-conversation", workspaceId: conversation.workspaceId });
  connection.send({ type: "conversation.fork", conversationId: conversation.id, ...(throughTurnSeq !== undefined && { throughTurnSeq }) });
}

/** Who reads the conversation and how much they see, or sharing it with people the owner invites. */
export const openShareDialog = (conversationId: string, dispatch: Dispatch<AppAction>) => dispatch({ type: "open-overlay", overlay: { kind: "share", conversationId } });

/** Who reads the page and until when, or sharing it with people the owner invites. */
export const openPageShareDialog = (conversationId: string, itemId: string, dispatch: Dispatch<AppAction>) => dispatch({ type: "open-overlay", overlay: { kind: "share-page", conversationId, itemId } });

/** Hidden conversations kept in the page have the same elements as the one on screen. */
const onScreen = <T extends Element>(selector: string) => [...document.querySelectorAll<T>(selector)].find((element) => element.checkVisibility());

export function findInOpenConversation() {
  onScreen<HTMLButtonElement>(".chat-header .find-trigger")?.click();
}

/** The canvas panel showing a page or a question, which its find bar finds in. */
const canvasPanelShowingPage = () => onScreen<HTMLElement>(".canvas-panel[data-findable]");

export function findInCanvasPage() {
  const panel = canvasPanelShowingPage();
  if (panel) askToFindOnPage(panel);
}

/** Whether focus sits in the canvas panel that shows a page or a question, where ⌘F finds there rather than in the conversation. */
export const canvasPageHasFocus = () => Boolean(canvasPanelShowingPage()?.contains(document.activeElement));

/** Whether focus is on the canvas showing a page, or in a page that zooms with the canvas's text size; plugin views, apps and tabs size their text with the app's. */
export const canvasTextHasFocus = () => canvasPageHasFocus() || Boolean(document.activeElement?.closest("[data-follows-text-size]"));

export function startRenamingOpenConversation() {
  onScreen<HTMLElement>('.chat-header [data-rename-trigger="click"]')?.click();
}

/**
 * The canvas takes focus on the control the user most likely wants: an answer button, else the page itself, else the
 * bar's tab for what is in front, else the bar's ⋯ button, as when the bar has folded its tabs into it.
 */
const CANVAS_FOCUS_ORDER = [
  ".canvas-body .choose",
  ".canvas-body iframe",
  '.canvas-header :is(.page-tab, .changes-toggle, .checklist-toggle, .app-toggle)[aria-pressed="true"]:not(:disabled)',
  ".canvas-header .canvas-more .bar-menu-toggle",
];

export function focusPane(pane: "chat" | "canvas") {
  if (pane === "chat") return onScreen<HTMLElement>(".composer textarea, .composer .formatted-box")?.focus();
  const panel = onScreen(".canvas-panel");
  if (!panel) return;
  const target = CANVAS_FOCUS_ORDER.flatMap((selector) => [...panel.querySelectorAll<HTMLElement>(selector)]).find((element) => element.checkVisibility());
  target?.focus();
}
