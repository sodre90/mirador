import { useLayoutEffect, useState, useSyncExternalStore, type RefObject } from "react";
import { tallestMessageBoxIn } from "./layout.ts";

const STORAGE_KEY = "mirador-composer-height";
const RAIL_COMPOSER_HEIGHT_MESSAGE = "mirador:rail-composer-height";
const listeners = new Set<() => void>();

function readStoredHeight() {
  try {
    const saved = Number(localStorage.getItem(STORAGE_KEY));
    return saved > 0 ? saved : null;
  } catch {
    return null;
  }
}

let current = readStoredHeight();

const notify = () => listeners.forEach((listener) => listener());

/** The height the message box was dragged to, in pixels, for every conversation in this browser; null: it fits the text. */
export function setComposerHeight(height: number | null) {
  current = height === null ? null : Math.round(height);
  try {
    if (current === null) localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, String(current));
  } catch {}
  notify();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export const useComposerHeight = () => useSyncExternalStore(subscribe, () => current);

/** The tallest this message box may be where it is now, in its message area and pane. */
export function tallestMessageBoxOf(box: HTMLElement) {
  const area = box.closest<HTMLElement>(".composer-area");
  const pane = area?.parentElement;
  return area && pane ? tallestMessageBoxIn({ pane: pane.clientHeight, beside: leastHeightBeside(area, pane), area: area.offsetHeight, box: box.offsetHeight }) : Infinity;
}

const scrolls = (style: CSSStyleDeclaration) => style.overflowY === "auto" || style.overflowY === "scroll";

const verticalPaddingAndBorder = (style: CSSStyleDeclaration) =>
  [style.paddingTop, style.paddingBottom, style.borderTopWidth, style.borderBottomWidth].reduce((sum, value) => sum + (parseFloat(value) || 0), 0);

/** What the rest of the pane takes at least: a timeline that scrolls shrinks to its padding, anything else, as a header, keeps its height. */
function leastHeightBeside(area: HTMLElement, pane: HTMLElement) {
  return [...pane.children]
    .filter((child): child is HTMLElement => child !== area && child instanceof HTMLElement)
    .map((child) => ({ child, style: getComputedStyle(child) }))
    .filter(({ style }) => style.position !== "absolute" && style.position !== "fixed")
    .reduce((sum, { child, style }) => sum + (scrolls(style) ? verticalPaddingAndBorder(style) : child.offsetHeight), 0);
}

/** The dragged height as this box takes it: lower where its pane is too low for it, as under a side chat stacked beneath. */
export function useComposerHeightIn(area: RefObject<HTMLElement | null>, box: RefObject<HTMLElement | null>) {
  const dragged = useComposerHeight();
  const [tallest, setTallest] = useState(Infinity);
  useLayoutEffect(() => {
    const observed = area.current;
    const pane = observed?.parentElement;
    if (dragged === null || !observed || !pane) return;
    const measure = () => box.current && setTallest(tallestMessageBoxOf(box.current));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(pane);
    [...pane.children].forEach((child) => observer.observe(child));
    return () => observer.disconnect();
  }, [dragged, area, box]);
  return dragged === null ? null : Math.min(dragged, tallest);
}

/** Someone else's machine is given the message box height chosen on this computer, which its opaque origin can't store. */
export function giveComposerHeightToMachine(frame: HTMLIFrameElement | null) {
  frame?.contentWindow?.postMessage({ type: RAIL_COMPOSER_HEIGHT_MESSAGE, height: current }, "*");
}

/** A person's page of someone else's machine, shown in their own Mirador, uses the message box height of that one. */
export function takeComposerHeightFromTheRail() {
  if (window.parent === window) return;
  window.addEventListener("message", ({ source, data }: MessageEvent) => {
    const given = (typeof data === "object" && data !== null ? data : {}) as { type?: unknown; height?: unknown };
    if (source !== window.parent || given.type !== RAIL_COMPOSER_HEIGHT_MESSAGE) return;
    if (given.height === null) current = null;
    else if (typeof given.height === "number" && Number.isFinite(given.height) && given.height > 0) current = Math.round(given.height);
    else return;
    notify();
  });
}
