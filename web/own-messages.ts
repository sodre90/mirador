import { useEffect, useRef, type RefObject } from "react";
import { authorOf, writtenByAPerson, type TimelineBlock } from "../shared/timeline.ts";
import type { EarlierHistory } from "./earlier-history.ts";

export type MessageStep = 1 | -1;

/** A message the user wrote, by its place in the timeline; `top` is where it is drawn in the transcript, null while it isn't drawn yet. */
export interface OwnMessagePlace {
  index: number;
  top: number | null;
}

const isOwn = (block: TimelineBlock) => block.kind === "user" && writtenByAPerson(authorOf(block));

/** How far under the transcript's top edge a message stepped to is put, and so the line the reader counts as where they are. */
const READING_LINE = 8;

/**
 * The user's message a step away from the reading line: back to the nearest one above it, drawn or not, forward to the
 * nearest drawn one below it. Null where there is none that way.
 */
export function ownMessageAway(places: OwnMessagePlace[], readingLine: number, step: MessageStep): OwnMessagePlace | null {
  if (step === -1) return places.findLast(({ top }) => top === null || top < readingLine - 1) ?? null;
  return places.find(({ top }) => top !== null && top > readingLine + 1) ?? null;
}

type Listener = (step: MessageStep) => void;
const listeners = new Set<Listener>();

/** Asks the conversation on screen to show the user's previous or next message. */
export const stepThroughOwnMessages = (step: MessageStep) => listeners.forEach((listener) => listener(step));

const drawnEntries = (timeline: HTMLElement) => [...timeline.querySelectorAll<HTMLElement>(":scope > .timeline-entry")];

const topIn = (timeline: HTMLElement, entry: HTMLElement) => entry.getBoundingClientRect().top - timeline.getBoundingClientRect().top + timeline.scrollTop;

const flash = (entry: HTMLElement) => entry.animate([{ background: "var(--accent-soft)" }, { background: "transparent" }], { duration: 1200, easing: "ease-out" });

/**
 * Lets the keyboard step through the user's own messages in the conversation on screen: back past the entries drawn,
 * to those the page holds and then those only the host holds, drawing the rest of the conversation once no message is
 * left above, and forward to the latest once no message is left below.
 */
export function useOwnMessageSteps({
  timeline,
  timelineRef,
  firstLoaded,
  loadFrom,
  earlier,
  rememberPlace,
  jumpToLatest,
  takesSteps,
}: {
  timeline: TimelineBlock[];
  timelineRef: RefObject<HTMLDivElement | null>;
  firstLoaded: number;
  loadFrom: (index: number) => void;
  earlier: EarlierHistory;
  rememberPlace: () => void;
  jumpToLatest: () => void;
  /** A side chat shows beside its conversation, which is the one the keys step through. */
  takesSteps: boolean;
}) {
  const keyToShow = useRef<string | null>(null);
  const lastShownKey = useRef<string | null>(null);
  /** A step pressed at a moment the page could not take it: its entries were still being drawn, or the part holding it was on its way. */
  const pendingStep = useRef<MessageStep | null>(null);

  const show = (element: HTMLElement, entry: HTMLElement, key: string) => {
    element.scrollTop = topIn(element, entry) - READING_LINE;
    lastShownKey.current = key;
    rememberPlace();
    flash(entry);
  };

  const step = (direction: MessageStep) => {
    const element = timelineRef.current;
    if (!takesSteps || !element?.checkVisibility()) return;
    const drawn = drawnEntries(element);
    if (drawn.length !== timeline.length - firstLoaded) {
      pendingStep.current = direction;
      return;
    }
    const readingLine = element.scrollTop + READING_LINE;
    const places = timeline.flatMap((block, index) => {
      if (!isOwn(block)) return [];
      const top = index < firstLoaded ? null : topIn(element, drawn[index - firstLoaded]!);
      // Small scroll-anchor drift across a part load must not re-pick the message already sitting at the reading line.
      if (top !== null && block.key === lastShownKey.current && Math.abs(top - readingLine) < 8) return [];
      return [{ index, top }];
    });
    const target = ownMessageAway(places, readingLine, direction);
    if (target?.top != null) return show(element, drawn[target.index - firstLoaded]!, timeline[target.index]!.key);
    if (target) {
      keyToShow.current = timeline[target.index]!.key;
      return loadFrom(target.index);
    }
    if (direction === 1) return jumpToLatest();
    const partOnItsWay = earlier.load() || earlier.loading;
    if (partOnItsWay) pendingStep.current = direction;
    else loadFrom(0);
  };
  const latestStep = useRef(step);
  latestStep.current = step;

  useEffect(() => {
    const listener: Listener = (direction) => latestStep.current(direction);
    listeners.add(listener);
    return () => void listeners.delete(listener);
  }, []);

  useEffect(() => {
    const element = timelineRef.current;
    if (!element) return;
    if (keyToShow.current !== null) {
      const index = timeline.findIndex(({ key }) => key === keyToShow.current);
      if (index === -1) keyToShow.current = null;
      else if (index >= firstLoaded) {
        const entry = drawnEntries(element)[index - firstLoaded];
        if (entry) {
          const shownKey = keyToShow.current;
          keyToShow.current = null;
          show(element, entry, shownKey);
        }
      }
    }
    if (pendingStep.current !== null) {
      const direction = pendingStep.current;
      pendingStep.current = null;
      step(direction);
    }
  }, [timeline, firstLoaded, earlier.loading]);
}
