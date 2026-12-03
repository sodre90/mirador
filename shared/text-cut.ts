const graphemer = new Intl.Segmenter(undefined, { granularity: "grapheme" });

const graphemesOf = (text: string) => Array.from(graphemer.segment(text), ({ segment }) => segment);

/** Most text spends one UTF-16 unit on a grapheme; the window grows by this much when its graphemes run longer. */
const WINDOW_GROWTH = 4;

/**
 * A window that ends inside an emoji after a joiner splits it off as a grapheme of its own, cutting the one before it
 * short; graphemes are whole only up to the last two the window holds.
 */
const GRAPHEMES_THE_WINDOWS_END_MAY_CUT = 2;

/**
 * The first `count` graphemes, segmenting only a window at the start of the text: Hermes' Intl.Segmenter polyfill
 * copies the rest of the text at every grapheme, so segmenting a long message whole takes seconds on a phone.
 */
function leadingGraphemes(text: string, count: number): string[] {
  const enough = count + GRAPHEMES_THE_WINDOWS_END_MAY_CUT;
  for (let window = enough * WINDOW_GROWTH; ; window *= WINDOW_GROWTH) {
    const start = text.slice(0, window);
    const graphemes: string[] = [];
    for (const { segment } of graphemer.segment(start)) {
      graphemes.push(segment);
      if (graphemes.length === enough) break;
    }
    const wholeText = start.length === text.length;
    if (wholeText || graphemes.length === enough) return graphemes.slice(0, count);
  }
}

export const firstGraphemes = (text: string, count: number) => leadingGraphemes(text, count).join("");

export const cutWithEllipsis = (text: string, keep: number, cutWhenLongerThan = keep) => {
  if (text.length <= cutWhenLongerThan) return text;
  const leading = leadingGraphemes(text, Math.max(keep, cutWhenLongerThan + 1));
  return leading.length > cutWhenLongerThan ? `${leading.slice(0, keep).join("")}…` : text;
};

export const lastGraphemes = (text: string, count: number) => graphemesOf(text).slice(-count).join("");
