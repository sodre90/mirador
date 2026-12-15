import { useEffect, useMemo, useReducer, useRef, useState, type RefObject } from "react";
import { ignoringCase, matchCount, type MatchOptions } from "../shared/find.ts";
import { placeInEntries, positionInEntries, roomFindHome, roomMessageMatches, steppedInEntries, totalMatchCount, type OrderedFindEntry, type OrderedFindPlace } from "../shared/room-find.ts";
import type { RoomMessage, RoomTimeline } from "../shared/rooms.ts";
import { focusPane } from "./actions.ts";
import { asRendered, clearHighlights, highlight, MAX_HIGHLIGHTED, textNodesOf, unfoldAround, type FindControls } from "./FindBar.tsx";
import { joinedText, rangesOver, scrollToMiddle } from "./text-ranges.ts";

/** Chrome, quotes and thread previews inside a room entry that are excluded so each message is counted once. */
const SKIP_IN_ROOM_ENTRY =
  ".author, .code-copy, .timestamp, .room-quote, .room-shared-origin, .room-react-picker-anchor, .room-reactions, .room-message-editor, .room-tags-line, .room-thread-summary, .room-inline-thread, .room-thread-line, .room-reply-in-thread, .room-vote, .room-thread-share-row, .room-working-row";

export interface ThreadTimelineHandle {
  threadId: string | null;
  element: HTMLDivElement | null;
  rememberPlace: () => void;
}

interface RoomFindEntry extends OrderedFindEntry {
  location: "room" | "thread";
  threadId: string | null;
  elements: Element[];
  useJsonEscapes: boolean;
}

const effectiveOptions = (options: MatchOptions, useJsonEscapes: boolean) => (useJsonEscapes ? asRendered(options) : options);

const countInElement = (element: Element, query: string, options: MatchOptions, useJsonEscapes: boolean) =>
  matchCount(joinedText(textNodesOf(element, SKIP_IN_ROOM_ENTRY)).text, query, effectiveOptions(options, useJsonEscapes));

const countInElements = (elements: readonly Element[], query: string, options: MatchOptions, useJsonEscapes: boolean) =>
  elements.reduce((sum, element) => sum + countInElement(element, query, options, useJsonEscapes), 0);

const rangesInElement = (element: Element, query: string, options: MatchOptions, limit: number, useJsonEscapes: boolean) =>
  rangesOver(textNodesOf(element, SKIP_IN_ROOM_ENTRY), query, effectiveOptions(options, useJsonEscapes), limit);

function rangeAtInElements(elements: readonly Element[], query: string, options: MatchOptions, occurrence: number, useJsonEscapes: boolean): Range | null {
  let remaining = occurrence;
  for (const element of elements) {
    const count = countInElement(element, query, options, useJsonEscapes);
    if (remaining < count) return rangesInElement(element, query, options, remaining + 1, useJsonEscapes)[remaining] ?? null;
    remaining -= count;
  }
  return null;
}

/**
 * The entries of the conversation the room began as, where the room shows it above its messages. They come before
 * every message, whose numbers start at 1, and are keyed from the last one up, so their keys hold as earlier parts load.
 */
function startedFromEntries(roomElement: Element, query: string, options: MatchOptions): RoomFindEntry[] {
  const shown = roomElement.querySelector("[data-started-from-in-room]");
  const elements = shown ? [...shown.querySelectorAll(":scope > .timeline-entry")] : [];
  return elements
    .map((element, index): RoomFindEntry => {
      const placesFromEnd = elements.length - 1 - index;
      return {
        key: `started-from:${placesFromEnd}`,
        order: -1 - placesFromEnd,
        count: countInElement(element, query, options, true),
        location: "room",
        threadId: null,
        elements: [element],
        useJsonEscapes: true,
      };
    })
    .filter(({ count }) => count > 0);
}

function groupedByAttribute(container: Element, selector: string, attribute: string): Map<string, Element[]> {
  const map = new Map<string, Element[]>();
  for (const element of container.querySelectorAll(selector)) {
    const value = element.getAttribute(attribute);
    if (!value) continue;
    const list = map.get(value);
    if (list) list.push(element);
    else map.set(value, [element]);
  }
  return map;
}

/**
 * Finds text anywhere in a room: across main timeline messages and thread messages alike. Stepping to a match in a
 * closed thread opens that thread and scrolls it to the match; folded tool cards inside an open thread unfold as well.
 */
export function useRoomFind({
  timeline,
  roomTimelineRef,
  rememberRoomPlace,
  openThreadId,
  openThread,
  threadTimelineHandle,
  threadTimelineVersion,
  threadConversationsRevision,
  startedFromRevision,
  endingOf,
}: {
  timeline: RoomTimeline | null;
  roomTimelineRef: RefObject<HTMLDivElement | null>;
  rememberRoomPlace: () => void;
  openThreadId: string | null;
  openThread: (threadId: string) => void;
  threadTimelineHandle: RefObject<ThreadTimelineHandle>;
  threadTimelineVersion: number;
  threadConversationsRevision: string;
  /** Changes as the conversation the room shows above its messages loads, and as its earlier parts do. */
  startedFromRevision: string;
  endingOf: (message: RoomMessage) => string | null;
}): FindControls & { matches: ((text: string) => boolean) | null; open: () => void } {
  const [query, setQuery] = useState<string | null>(null);
  const [options, setOptions] = useState(ignoringCase);
  const [tally, setTally] = useState({ position: 0, total: 0 });
  const [placeChanges, showPlace] = useReducer((count: number) => count + 1, 0);
  const place = useRef<OrderedFindPlace | null>(null);
  const placeShown = useRef<{ key: string; occurrence: number; firstElement: Element } | null>(null);
  const wantsToShowPlace = useRef(false);
  const withMatches = useRef<RoomFindEntry[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);
  const openThreadRef = useRef(openThread);
  openThreadRef.current = openThread;
  const rememberRoomPlaceRef = useRef(rememberRoomPlace);
  rememberRoomPlaceRef.current = rememberRoomPlace;
  const endingOfRef = useRef(endingOf);
  endingOfRef.current = endingOf;

  useEffect(() => {
    const roomElement = roomTimelineRef.current;
    if (!query || !timeline || !roomElement) {
      withMatches.current = [];
      setTally((shown) => (shown.position === 0 && shown.total === 0 ? shown : { position: 0, total: 0 }));
      return;
    }
    const threadHandle = threadTimelineHandle.current;
    const threadElement = threadHandle.threadId === openThreadId ? threadHandle.element : null;

    const roomEntries = new Map<string, Element>();
    for (const element of roomElement.querySelectorAll(".timeline-entry[data-room-message]")) {
      const id = element.getAttribute("data-room-message");
      if (id) roomEntries.set(id, element);
    }
    const threadAnswers = threadElement ? groupedByAttribute(threadElement, ".timeline-entry[data-room-answer]", "data-room-answer") : new Map<string, Element[]>();
    const threadEntries = new Map<string, Element>();
    if (threadElement) {
      for (const element of threadElement.querySelectorAll(".timeline-entry[data-room-message]")) {
        const id = element.getAttribute("data-room-message");
        if (id) threadEntries.set(id, element);
      }
    }
    const pendingTurns = threadElement ? groupedByAttribute(threadElement, ".timeline-entry[data-room-pending-turn]", "data-room-pending-turn") : new Map<string, Element[]>();

    const entries: RoomFindEntry[] = startedFromEntries(roomElement, query, options);
    const seqByMessageId = new Map<string, number>();
    for (const message of timeline.messages) {
      seqByMessageId.set(message.id, message.seq);
      const home = roomFindHome(message);
      if (home.location === "room") {
        const element = roomEntries.get(message.id);
        const elements = element ? [element] : [];
        const count = element ? countInElements(elements, query, options, false) : roomMessageMatches(message, query, options, endingOfRef.current(message));
        if (count > 0) entries.push({ key: message.id, order: message.seq, count, location: "room", threadId: null, elements, useJsonEscapes: false });
        if (threadElement && message.threadId !== null && openThreadId === message.threadId) {
          const workElements = (threadAnswers.get(message.id) ?? []).filter((each) => each.querySelector(".message.agent") === null);
          const workCount = countInElements(workElements, query, options, true);
          if (workCount > 0) {
            entries.push({ key: `work:${message.id}`, order: message.seq - 0.1, count: workCount, location: "thread", threadId: message.threadId, elements: workElements, useJsonEscapes: true });
          }
        }
      } else if (threadElement && openThreadId === home.threadId) {
        const answerElements = threadAnswers.get(message.id);
        if (answerElements && answerElements.length > 0) {
          const count = countInElements(answerElements, query, options, true);
          if (count > 0) entries.push({ key: message.id, order: message.seq, count, location: "thread", threadId: home.threadId, elements: answerElements, useJsonEscapes: true });
        } else {
          const element = threadEntries.get(message.id);
          const elements = element ? [element] : [];
          const count = element ? countInElements(elements, query, options, false) : roomMessageMatches(message, query, options, endingOfRef.current(message));
          if (count > 0) entries.push({ key: message.id, order: message.seq, count, location: "thread", threadId: home.threadId, elements, useJsonEscapes: false });
        }
      } else {
        const count = roomMessageMatches(message, query, options, endingOfRef.current(message));
        if (count > 0) entries.push({ key: message.id, order: message.seq, count, location: "thread", threadId: home.threadId, elements: [], useJsonEscapes: false });
      }
    }
    if (openThreadId !== null && pendingTurns.size > 0) {
      let pendingOffset = 0;
      for (const [turnKey, elements] of pendingTurns) {
        const triggerId = turnKey.split(":")[0] ?? "";
        const triggerSeq = seqByMessageId.get(triggerId) ?? timeline.messages.at(-1)?.seq ?? 0;
        const count = countInElements(elements, query, options, true);
        if (count > 0) {
          entries.push({
            key: `pending:${turnKey}`,
            order: triggerSeq + 0.5 + pendingOffset * 0.001,
            count,
            location: "thread",
            threadId: openThreadId,
            elements,
            useJsonEscapes: true,
          });
        }
        pendingOffset++;
      }
    }
    if (entries.length > 1) entries.sort((first, second) => first.order - second.order);

    withMatches.current = entries;
    const current = placeInEntries(entries, place.current);
    const total = totalMatchCount(entries);
    const position = current ? positionInEntries(entries, current) : 0;
    setTally((shown) => (shown.position === position && shown.total === total ? shown : { position, total }));
    if (!current) {
      clearHighlights();
      return;
    }
    place.current = current;
    const holder = entries.find(({ key }) => key === current.key)!;
    if (holder.location === "thread" && holder.threadId && holder.threadId !== openThreadId && wantsToShowPlace.current) {
      openThreadRef.current(holder.threadId);
      return;
    }

    const currentRange = holder.elements.length > 0 ? rangeAtInElements(holder.elements, query, options, current.occurrence, holder.useJsonEscapes) : null;
    if (currentRange) {
      const shown = placeShown.current;
      const firstElement = holder.elements[0]!;
      if (!shown || shown.key !== current.key || shown.occurrence !== current.occurrence || shown.firstElement !== firstElement) {
        placeShown.current = { key: current.key, occurrence: current.occurrence, firstElement };
        unfoldAround(currentRange);
        const scroller = holder.location === "thread" ? threadElement : roomElement;
        if (scroller) {
          scrollToMiddle(scroller, currentRange.getBoundingClientRect());
          if (holder.location === "thread") threadHandle.rememberPlace();
          else rememberRoomPlaceRef.current();
        }
      }
      wantsToShowPlace.current = false;
    }

    const visibleIn = (container: HTMLElement | null, location: "room" | "thread", limit: number) => {
      if (!container || limit <= 0) return [];
      const view = container.getBoundingClientRect();
      const ranges: Range[] = [];
      for (const entry of entries) {
        if (entry.location !== location || entry.elements.length === 0) continue;
        for (const element of entry.elements) {
          const box = element.getBoundingClientRect();
          if (box.bottom <= view.top || box.top >= view.bottom) continue;
          const remaining = limit - ranges.length;
          if (remaining <= 0) return ranges;
          ranges.push(...rangesInElement(element, query, options, remaining, entry.useJsonEscapes));
        }
      }
      return ranges;
    };
    const highlightVisible = () => {
      const roomRanges = visibleIn(roomElement, "room", MAX_HIGHLIGHTED);
      const threadRanges = visibleIn(threadElement, "thread", MAX_HIGHLIGHTED - roomRanges.length);
      highlight([...roomRanges, ...threadRanges], currentRange);
    };
    highlightVisible();
    let frame = 0;
    const highlightOnScroll = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(highlightVisible);
    };
    roomElement.addEventListener("scroll", highlightOnScroll, { passive: true });
    threadElement?.addEventListener("scroll", highlightOnScroll, { passive: true });
    return () => {
      roomElement.removeEventListener("scroll", highlightOnScroll);
      threadElement?.removeEventListener("scroll", highlightOnScroll);
      cancelAnimationFrame(frame);
      clearHighlights();
    };
  }, [query, options, timeline, openThreadId, threadTimelineVersion, threadConversationsRevision, startedFromRevision, placeChanges]);

  const searchAgain = () => {
    place.current = null;
    placeShown.current = null;
    wantsToShowPlace.current = true;
  };
  const search = (text: string) => {
    searchAgain();
    setQuery(text);
  };
  const toggleCase = () => {
    searchAgain();
    setOptions(({ caseSensitive }) => ({ caseSensitive: !caseSensitive }));
  };
  const matches = useMemo(() => (query ? (text: string) => matchCount(text, query, options) > 0 : null), [query, options]);
  const step = (direction: 1 | -1) => {
    const entries = withMatches.current;
    const current = placeInEntries(entries, place.current);
    if (!current) return;
    place.current = steppedInEntries(entries, current, direction);
    wantsToShowPlace.current = true;
    showPlace();
  };
  const open = () => {
    const openQuery = inputRef.current;
    if (openQuery) {
      openQuery.focus();
      openQuery.select();
    } else setQuery("");
  };
  const close = () => {
    place.current = null;
    placeShown.current = null;
    wantsToShowPlace.current = false;
    setQuery(null);
    setOptions(ignoringCase);
    focusPane("chat");
  };
  return { query, options, tally, search, toggleCase, matches, step, open, close, inputRef };
}
