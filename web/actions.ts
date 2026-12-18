import type { Dispatch } from "react";
import { sessionHasRecord } from "../shared/conversation-begun.ts";
import type { ForkChoices } from "../shared/forks.ts";
import { harnessForks, type Conversation, type ConversationPlace, type Launch, type StoredEvent, type Workspace } from "../shared/model.ts";
import { connection } from "./connection.ts";
import { tellTheMachineToFind } from "./machine-place.ts";
import { askToFindOnPage } from "./PageFind.tsx";
import type { AppAction } from "./state.ts";
import { checkWorkspaceSandboxFresh } from "./workspace-sandbox-check.ts";

/** Starts a new conversation in `workspaceId` on the host, either on its default profile or on an explicit `launch`. */
export function createConversationIn(
  workspaceId: string,
  dispatch: Dispatch<AppAction>,
  { launch, prompt, startsIn }: { launch?: Launch; prompt?: string; startsIn?: ConversationPlace } = {},
) {
  dispatch({ type: "awaiting-conversation", workspaceId });
  connection.send({
    type: "conversation.create",
    workspaceId,
    ...(launch && { launch }),
    ...(prompt && { prompt }),
    ...(startsIn && { startsIn }),
  });
}

const checkingSandboxStart = new Set<string>();

/**
 * Without a profile yet, the main pane offers to set one up instead, as it does with no conversation open. When the
 * workspace's sandbox is on, asks the host whether its default profile can run there first so `+` warns and offers
 * sandbox sign-in or another profile instead of starting a conversation that fails at once. Without `startsIn`, the
 * conversation works where the workspace starts its conversations.
 */
export function startConversationIn(workspace: Workspace, dispatch: Dispatch<AppAction>, prompt?: string, startsIn?: ConversationPlace) {
  if (workspace.defaultLaunch.profileId === null) return dispatch({ type: "select", conversationId: null });
  if (!workspace.sandbox.on) return createConversationIn(workspace.id, dispatch, { prompt, startsIn });
  if (checkingSandboxStart.has(workspace.id)) return;
  checkingSandboxStart.add(workspace.id);
  void checkWorkspaceSandboxFresh(workspace.id)
    .then(
      (check) => {
        if (check.startsOn !== null) {
          dispatch({
            type: "open-overlay",
            overlay: { kind: "sandbox-start-blocked", workspaceId: workspace.id, check, ...(prompt && { prompt }), ...(startsIn && { startsIn }) },
          });
          return;
        }
        createConversationIn(workspace.id, dispatch, { prompt, startsIn });
      },
      () => {},
    )
    .finally(() => {
      checkingSandboxStart.delete(workspace.id);
    });
}

/** The agent has a session to copy once it has worked on a message there, as the conversation's loaded history shows. */
export const canFork = (conversation: Conversation, history: { loaded: boolean; events: StoredEvent[] }) =>
  harnessForks[conversation.harness] && conversation.acpSessionId !== null && history.loaded && sessionHasRecord(history.events);

/** Asks how to fork the conversation, whole or through the turn begun with the message at `throughTurnSeq`. */
export const askHowToFork = (conversation: Conversation, dispatch: Dispatch<AppAction>, throughTurnSeq?: number) =>
  dispatch({ type: "open-overlay", overlay: { kind: "fork", conversationId: conversation.id, ...(throughTurnSeq !== undefined && { throughTurnSeq }) } });

/** Into a new conversation, as the user chose: the whole of this one, or its history through the turn begun with the message at `throughTurnSeq`. */
export function forkConversation(conversation: Conversation, dispatch: Dispatch<AppAction>, throughTurnSeq: number | undefined, choices: ForkChoices) {
  dispatch({ type: "awaiting-conversation", workspaceId: conversation.workspaceId });
  connection.send({ type: "conversation.fork", conversationId: conversation.id, ...(throughTurnSeq !== undefined && { throughTurnSeq }), ...choices });
}

/** Who reads the conversation and how much they see, or sharing it with people the owner invites. */
export const openShareDialog = (conversationId: string, dispatch: Dispatch<AppAction>) => dispatch({ type: "open-overlay", overlay: { kind: "share", conversationId } });

/** Who reads the page and until when, or sharing it with people the owner invites. */
export const openPageShareDialog = (conversationId: string, itemId: string, dispatch: Dispatch<AppAction>) => dispatch({ type: "open-overlay", overlay: { kind: "share-page", conversationId, itemId } });

/** Hidden conversations, covered workspaces and hidden machine frames stay in the DOM with display: none or visibility: hidden. */
const isOnScreen = (element: Element) => element.checkVisibility({ visibilityProperty: true }) && getComputedStyle(element).visibility !== "hidden";

const onScreen = <T extends Element>(selector: string) => [...document.querySelectorAll<T>(selector)].find(isOnScreen);

export function findInOpenConversation() {
  const trigger = onScreen<HTMLButtonElement>(".brought-work .find-trigger") ?? onScreen<HTMLButtonElement>(".chat-header .find-trigger");
  if (trigger) return trigger.click();
  const frame = onScreen<HTMLIFrameElement>("iframe.machine-frame.shown");
  if (frame) tellTheMachineToFind(frame);
}

/** The canvas panel or shared page showing a page or a question, which its find bar finds in. */
const canvasPanelShowingPage = () => onScreen<HTMLElement>("[data-findable]");

export function findInCanvasPage() {
  const panel = canvasPanelShowingPage();
  if (panel) askToFindOnPage(panel);
}

/** Whether focus sits in the canvas panel that shows a page or a question, where ⌘F finds there rather than in the conversation. */
export const canvasPageHasFocus = () => Boolean(canvasPanelShowingPage()?.contains(document.activeElement));

/** Whether focus is in a page that zooms with the canvas's text size; a question's answers, the canvas bar, plugin views, apps and tabs size their text with the app's. */
export const canvasTextHasFocus = () => Boolean(document.activeElement?.closest("[data-follows-text-size]"));

export function startRenamingOpenConversation() {
  onScreen<HTMLElement>('.chat-header [data-rename-trigger="click"]')?.click();
}

/** A waiting question takes focus on the answer already chosen, else the recommended one, else the first, and on its review page on Submit. */
const QUESTION_FOCUS_ORDER = [
  ".ask-options input:checked:not(:disabled)",
  ".ask-other input:checked",
  ".ask-options input[data-recommended]:not(:disabled)",
  ".ask-options input:not(:disabled)",
  '.ask-submit button[type="submit"]',
];

const firstVisible = (scope: ParentNode, selectors: string[]) => selectors.flatMap((selector) => [...scope.querySelectorAll<HTMLElement>(selector)]).find(isOnScreen);

const composerIsEmpty = (box: Element) => (box instanceof HTMLTextAreaElement ? box.value : (box.textContent ?? "")).trim() === "";

/** Focus is free when it is nowhere, on a control of the canvas, or in a message box with nothing typed: a draft, a note being written, a dialog or a terminal keeps it. */
function focusIsFreeForQuestion() {
  const focused = document.activeElement;
  if (!focused || focused === document.body) return true;
  if (focused.closest(".canvas-panel")) return !(focused instanceof HTMLTextAreaElement);
  return focused.closest(".composer") !== null && composerIsEmpty(focused);
}

export function focusQuestionAnswer(form: HTMLFormElement) {
  if (focusIsFreeForQuestion()) firstVisible(form, QUESTION_FOCUS_ORDER)?.focus({ preventScroll: true });
}

/**
 * The canvas takes focus on the control the user most likely wants: a waiting question's answer, else the page itself,
 * else the bar's tab for what is in front, else the bar's ⋯ button, as when the bar has folded its tabs into it.
 */
const CANVAS_FOCUS_ORDER = [
  ...QUESTION_FOCUS_ORDER.map((selector) => `.canvas-body .ask ${selector}`),
  ".canvas-body iframe",
  '.canvas-header :is(.page-tab, .changes-toggle, .checklist-toggle, .app-toggle)[aria-pressed="true"]:not(:disabled)',
  ".canvas-header .canvas-more .bar-menu-toggle",
];

export function focusPane(pane: "chat" | "canvas") {
  if (pane === "chat") return onScreen<HTMLElement>(".composer textarea, .composer .formatted-box")?.focus();
  const panel = onScreen(".canvas-panel");
  if (!panel) return;
  firstVisible(panel, CANVAS_FOCUS_ORDER)?.focus();
}
