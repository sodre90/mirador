import { MAX_BATCH_COMMENTS, type MarkComment, type PageMark } from "../shared/page-marks.ts";
import { randomId } from "../shared/random-id.ts";

/** The comments collected on one canvas page, waiting to go to its agent as a single message, with their overall note. */
export interface PageMarkBatch {
  pageId: string;
  pageTitle: string;
  conversationId: string;
  comments: MarkComment[];
  overall: string;
}

export interface PageForBatch {
  id: string;
  title: string;
  conversationId: string;
}

let batches: ReadonlyMap<string, PageMarkBatch> = new Map();
let sendingPages: ReadonlySet<string> = new Set();
const batchListeners = new Set<() => void>();
const sendingListeners = new Set<() => void>();

const notify = (listeners: Set<() => void>) => {
  for (const listener of listeners) listener();
};

export const pageMarkBatchesSnapshot = (): ReadonlyMap<string, PageMarkBatch> => batches;

export const subscribePageMarkBatches = (listener: () => void) => {
  batchListeners.add(listener);
  return () => {
    batchListeners.delete(listener);
  };
};

export const sendingPageMarkBatchesSnapshot = (): ReadonlySet<string> => sendingPages;

export const subscribePageMarkBatchSending = (listener: () => void) => {
  sendingListeners.add(listener);
  return () => {
    sendingListeners.delete(listener);
  };
};

export const pageMarkBatchOf = (pageId: string | undefined): PageMarkBatch | undefined => (pageId === undefined ? undefined : batches.get(pageId));

export const isPageMarkBatchSending = (pageId: string): boolean => sendingPages.has(pageId);

export function setPageMarkBatchSending(pageId: string, sending: boolean): void {
  if (sendingPages.has(pageId) === sending) return;
  const next = new Set(sendingPages);
  if (sending) next.add(pageId);
  else next.delete(pageId);
  sendingPages = next;
  notify(sendingListeners);
}

/** Adds one comment to a page's batch, keeping every other page's batch untouched; returns null when the batch is full. */
export function addPageMarkComment(page: PageForBatch, mark: PageMark, words: string, id = randomId()): PageMarkBatch | null {
  const existing = batches.get(page.id);
  if (existing && existing.comments.length >= MAX_BATCH_COMMENTS) return null;
  const added: MarkComment = { id, mark, words };
  const updated: PageMarkBatch = existing
    ? { ...existing, comments: [...existing.comments, added] }
    : { pageId: page.id, pageTitle: page.title, conversationId: page.conversationId, comments: [added], overall: "" };
  const next = new Map(batches);
  next.set(page.id, updated);
  batches = next;
  notify(batchListeners);
  return updated;
}

export function editPageMarkComment(pageId: string, commentId: string, words: string): void {
  const existing = batches.get(pageId);
  if (!existing) return;
  const next = new Map(batches);
  next.set(pageId, {
    ...existing,
    comments: existing.comments.map((comment) => (comment.id === commentId ? { ...comment, words } : comment)),
  });
  batches = next;
  notify(batchListeners);
}

/** Removes one comment from a page's batch, dropping the batch when none are left; returns whether the batch is now empty. */
export function removePageMarkComment(pageId: string, commentId: string): boolean {
  const existing = batches.get(pageId);
  if (!existing) return true;
  const kept = existing.comments.filter((comment) => comment.id !== commentId);
  const next = new Map(batches);
  if (kept.length > 0) next.set(pageId, { ...existing, comments: kept });
  else next.delete(pageId);
  batches = next;
  notify(batchListeners);
  return kept.length === 0;
}

export function setPageMarkBatchOverall(pageId: string, overall: string): void {
  const existing = batches.get(pageId);
  if (!existing || existing.overall === overall) return;
  const next = new Map(batches);
  next.set(pageId, { ...existing, overall });
  batches = next;
  notify(batchListeners);
}

export function discardPageMarkBatch(pageId: string): void {
  if (!batches.has(pageId)) return;
  const next = new Map(batches);
  next.delete(pageId);
  batches = next;
  notify(batchListeners);
}

export function clearAllPageMarkBatches(): void {
  if (batches.size > 0) {
    batches = new Map();
    notify(batchListeners);
  }
  if (sendingPages.size > 0) {
    sendingPages = new Set();
    notify(sendingListeners);
  }
}
