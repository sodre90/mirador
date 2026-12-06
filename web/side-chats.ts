import { useSyncExternalStore } from "react";
import type { Conversation } from "../shared/model.ts";
import { SIDE_CHAT_COMMAND, quoted, sideChatMayChangeFiles } from "../shared/side-chats.ts";
import type { SlashCommand } from "../shared/slash-commands.ts";
import { connection } from "./connection.ts";
import { hostErrorText } from "./host-error.ts";
import { t } from "./i18n/index.ts";
import type { AppAction, AppState } from "./state.ts";
import { addToComposerFromTab } from "./tab-handoffs.ts";
import { randomId } from "../shared/random-id.ts";

export const sideChatSlashCommand: SlashCommand = { name: SIDE_CHAT_COMMAND, description: "Ask about this conversation in a side chat, without interrupting it", hint: "question" };

/**
 * What the side chat column beside a conversation shows: one of its side chats, or a new one being written, with the
 * text quoted so far. Kept in this browser, as pane layouts are, so a reload finds the column as it was.
 */
export type SideChatShown = { sideChatId: string } | { draft: true; quotes: string[] };

const STORAGE_KEY = "mirador-side-chats-shown";

function stored(): Record<string, SideChatShown> {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}");
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, SideChatShown>) : {};
  } catch {
    return {};
  }
}

let shown = stored();
const listeners = new Set<() => void>();

function save(next: Record<string, SideChatShown>) {
  shown = next;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(shown));
  } catch {}
  listeners.forEach((listener) => listener());
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export const useSideChatsShown = () => useSyncExternalStore(subscribe, () => shown);

/** The last failed side-chat start error per parent conversation, cleared once edited, retried, opened, or closed. */
let startErrors: Record<string, string> = {};
const errorListeners = new Set<() => void>();

function setStartError(conversationId: string, error: string | null) {
  if (error === null) {
    if (!(conversationId in startErrors)) return;
    const { [conversationId]: _cleared, ...rest } = startErrors;
    startErrors = rest;
  } else {
    if (startErrors[conversationId] === error) return;
    startErrors = { ...startErrors, [conversationId]: error };
  }
  errorListeners.forEach((listener) => listener());
}

const subscribeStartErrors = (listener: () => void) => {
  errorListeners.add(listener);
  return () => void errorListeners.delete(listener);
};

export const useSideChatStartError = (conversationId: string): string | null =>
  useSyncExternalStore(subscribeStartErrors, () => startErrors[conversationId] ?? null);

export const clearSideChatStartError = (conversationId: string) => setStartError(conversationId, null);

export const setSideChatStartError = (conversationId: string, error: string) => setStartError(conversationId, error);

export const showSideChat = (conversationId: string, sideChatId: string) => {
  setStartError(conversationId, null);
  save({ ...shown, [conversationId]: { sideChatId } });
};

export function closeSideChat(conversationId: string) {
  setStartError(conversationId, null);
  if (!(conversationId in shown)) return;
  const { [conversationId]: _closed, ...rest } = shown;
  save(rest);
}

/** Opens a new side chat to write beside the conversation, quoting `text` if given; an open one takes the quote instead. */
export function askInSideChat(conversationId: string, text?: string) {
  const current = shown[conversationId];
  if (current && "sideChatId" in current) {
    if (text) addToComposer(current.sideChatId, quoted(text));
    else save({ ...shown, [conversationId]: { draft: true, quotes: [] } });
    return;
  }
  const quotes = current && "draft" in current ? current.quotes : [];
  save({ ...shown, [conversationId]: { draft: true, quotes: text ? [...quotes, text] : quotes } });
}

/** The header button and ⌥B: puts the column away, or opens a new side chat in it, quoting the text selected in the conversation if any. */
export function toggleSideChat(conversationId: string, selectedText?: string) {
  if (selectedText) return askInSideChat(conversationId, selectedText);
  if (conversationId in shown) return closeSideChat(conversationId);
  askInSideChat(conversationId);
}

export const sideChatShownBeside = (conversationId: string): SideChatShown | undefined => shown[conversationId];

export function dropQuote(conversationId: string, index: number) {
  const current = shown[conversationId];
  if (!current || !("draft" in current)) return;
  save({ ...shown, [conversationId]: { draft: true, quotes: current.quotes.filter((_, at) => at !== index) } });
}

/** The side chat's first message: the quotes, then the question. */
export const firstMessage = (quotes: string[], question: string) => [...quotes.map(quoted), question.trim()].filter(Boolean).join("\n\n");

export const SIDE_CHAT_START_TIMEOUT_MS = 15_000;

/**
 * Asks the host for the side chat, and shows it beside the conversation once it is there.
 * Rejects with a user-facing error if the host refuses, disconnects, or does not answer in time,
 * always cleaning up its message, status and timer handles.
 */
export function startSideChat(
  conversationId: string,
  text: string,
  { timeoutMs = SIDE_CHAT_START_TIMEOUT_MS, onStarted }: { timeoutMs?: number; onStarted?: () => void } = {},
): Promise<string> {
  const requestId = randomId();
  setStartError(conversationId, null);
  return new Promise<string>((resolve, reject) => {
    let settled = false;
    const cleanUp = () => {
      settled = true;
      clearTimeout(timer);
      unsubscribeMessage();
      unsubscribeStatus();
    };
    const fail = (message: string) => {
      if (settled) return;
      cleanUp();
      reject(new Error(message));
    };
    const unsubscribeMessage = connection.onMessage((message) => {
      if (settled) return;
      if (message.type === "conversation.side-chat.started" && message.requestId === requestId) {
        cleanUp();
        onStarted?.();
        showSideChat(conversationId, message.sideChatId);
        resolve(message.sideChatId);
      } else if (message.type === "conversation.side-chat.failed" && message.requestId === requestId) {
        fail(hostErrorText(message));
      }
    });
    const unsubscribeStatus = connection.onStatus((status) => {
      if (status !== "open") fail(t.sideChat.notConnected);
    });
    const timer = setTimeout(() => fail(t.sideChat.startTimedOut), timeoutMs);
    if (!connection.send({ type: "conversation.side-chat.start", requestId, conversationId, text })) {
      fail(t.sideChat.notConnected);
    }
  });
}

/** Whatever selects a side chat, from the sidebar to a notification, shows it beside its conversation instead. */
export function selectingBeside(action: AppAction, conversations: Conversation[]): AppAction {
  if (action.type !== "select" || action.conversationId === null) return action;
  const parentId = conversations.find(({ id }) => id === action.conversationId)?.sideChatOf;
  if (!parentId) return action;
  showSideChat(parentId, action.conversationId);
  return { ...action, conversationId: parentId };
}

/** The conversation a side chat is beside, or the conversation itself. */
export const sideChatParentOf = (conversation: Pick<Conversation, "id" | "sideChatOf">) => conversation.sideChatOf ?? conversation.id;

/** Whether a side chat the owner opens beside the conversation now may change files, as the host decides it: this page is the owner's. */
export const newSideChatMayChangeFiles = ({ workspaces, sideChatAccess }: Pick<AppState, "workspaces" | "sideChatAccess">, parent: Conversation) =>
  sideChatMayChangeFiles({ parent, openedByOwner: true, workspaceChoice: workspaces.find(({ id }) => id === parent.workspaceId)?.sideChatAccess ?? null, setting: sideChatAccess });

/** Into the open composer of that conversation; false when none took it. */
export function addToComposer(conversationId: string, text: string) {
  try {
    addToComposerFromTab(conversationId, text);
    return true;
  } catch {
    return false;
  }
}

/** Forgets the columns of conversations that no longer exist, so they don't pile up in the browser's storage. */
export function forgetSideChatsOfDeleted(conversations: Pick<Conversation, "id">[]) {
  const existing = new Set(conversations.map(({ id }) => id));
  const kept = Object.fromEntries(
    Object.entries(shown).filter(([conversationId, side]) => existing.has(conversationId) && (!("sideChatId" in side) || existing.has(side.sideChatId))),
  );
  if (Object.keys(kept).length < Object.keys(shown).length) save(kept);
}
