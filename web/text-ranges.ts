import { matchOffsets, type MatchOptions } from "../shared/find.ts";

/** Text nodes read as one string, so a match may span the elements that markdown and code highlighting split it into. */
export function joinedText(nodes: Text[]) {
  let length = 0;
  const pieces = nodes.map((node) => {
    const start = length;
    length += node.data.length;
    return { node, start };
  });
  return { pieces, text: pieces.map(({ node }) => node.data).join("") };
}

/** A range over each of the first `limit` matches of the query in the text nodes, read as one string. */
export function rangesOver(nodes: Text[], query: string, options: MatchOptions, limit = Infinity): Range[] {
  const { pieces, text } = joinedText(nodes);
  const at = (offset: number, holds: (start: number) => boolean) => {
    const piece = pieces.findLast(({ start }) => holds(start))!;
    return [piece.node, offset - piece.start] as const;
  };
  return matchOffsets(text, query, options)
    .slice(0, limit)
    .map(([start, end]) => {
      const range = document.createRange();
      range.setStart(...at(start, (pieceStart) => pieceStart <= start));
      range.setEnd(...at(end, (pieceStart) => pieceStart < end));
      return range;
    });
}

const canHighlight = typeof CSS !== "undefined" && "highlights" in CSS;

/**
 * Marks the ranges with the named highlight, in place of what it marked before; no ranges takes it away.
 * The old highlight is emptied before it goes: until WebKit bug 321567 (2026-08) CSS.highlights.set repainted nothing
 * when it replaced a registered highlight, nor before bug 306396 (2026-01) did deleting one, so the desktop app's WebKit
 * kept showing earlier marks. Highlight.clear repaints in every version, as does a highlight registered under a free name.
 * Refilling the old highlight with add instead would take quadratic time there.
 */
export function markRanges(name: string, ranges: Range[]) {
  if (!canHighlight) return;
  CSS.highlights.get(name)?.clear();
  CSS.highlights.delete(name);
  if (ranges.length > 0) CSS.highlights.set(name, new Highlight(...ranges));
}

/** Scrolls the scroller itself, never the panes around it as scrollIntoView would, so the box sits in its middle. */
export function scrollToMiddle(scroller: HTMLElement, box: { top: number; height: number }) {
  scroller.scrollTop += box.top - scroller.getBoundingClientRect().top - (scroller.clientHeight - box.height) / 2;
}
