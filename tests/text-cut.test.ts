import { expect, test } from "bun:test";
import { cutWithEllipsis, firstGraphemes, lastGraphemes } from "../shared/text-cut.ts";

const FLAG_HU = "🇭🇺";
const FAMILY = "👨‍👩‍👧";
const E_ACUTE = "é";

test("cutting with an ellipsis keeps the given graphemes and leaves a surrogate-pair emoji whole", () => {
  expect(cutWithEllipsis(`${"a".repeat(58)}😀b`, 59)).toBe(`${"a".repeat(58)}😀…`);
});

test("cutting with an ellipsis never splits a flag", () => {
  expect(cutWithEllipsis(`aa${FLAG_HU}x`, 3)).toBe(`aa${FLAG_HU}…`);
});

test("cutting with an ellipsis never splits a family emoji", () => {
  expect(cutWithEllipsis(`${FAMILY}yz`, 1)).toBe(`${FAMILY}…`);
});

test("cutting with an ellipsis keeps a letter with its combining accent", () => {
  expect(cutWithEllipsis(`ab${E_ACUTE}c`, 3)).toBe(`ab${E_ACUTE}…`);
});

test("a threshold above the keep count cuts only when the text is longer than the threshold", () => {
  expect(cutWithEllipsis("abcd", 2, 4)).toBe("abcd");
  expect(cutWithEllipsis("abcde", 2, 4)).toBe("ab…");
});

test("text no longer than the keep count is unchanged, with no ellipsis", () => {
  expect(cutWithEllipsis("short", 10)).toBe("short");
  expect(cutWithEllipsis("abc", 3)).toBe("abc");
  expect(cutWithEllipsis("", 3)).toBe("");
});

test("taking the first graphemes adds no ellipsis and never splits a flag or an accent", () => {
  expect(firstGraphemes(`${FLAG_HU}${FLAG_HU}`, 1)).toBe(FLAG_HU);
  expect(firstGraphemes(`${E_ACUTE}x`, 1)).toBe(E_ACUTE);
  expect(firstGraphemes("short", 10)).toBe("short");
});

const wholeTextGraphemes = (text: string) => Array.from(new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text), ({ segment }) => segment);

const cutFromWholeText = (text: string, keep: number, cutWhenLongerThan = keep) => {
  const graphemes = wholeTextGraphemes(text);
  return graphemes.length > cutWhenLongerThan ? `${graphemes.slice(0, keep).join("")}…` : text;
};

const textsAroundTheWindowsEdge = [
  `${"a".repeat(443)}😀${"b".repeat(50)}`,
  `${"a".repeat(442)}${FLAG_HU}${"b".repeat(50)}`,
  `${"a".repeat(441)}${FAMILY}${"b".repeat(50)}`,
  `${"a".repeat(443)}${E_ACUTE}${"b".repeat(50)}`,
  FAMILY.repeat(200),
  `${FLAG_HU.repeat(120)}x`,
  `${"é".repeat(300)}`,
  "word ".repeat(4000),
];

test("a long text cuts as segmenting it whole would, also where a grapheme crosses the end of the segmented window", () => {
  for (const text of textsAroundTheWindowsEdge) {
    expect(cutWithEllipsis(text, 110)).toBe(cutFromWholeText(text, 110));
    expect(cutWithEllipsis(text, 80, 120)).toBe(cutFromWholeText(text, 80, 120));
    expect(firstGraphemes(text, 110)).toBe(wholeTextGraphemes(text).slice(0, 110).join(""));
  }
});

test("a family emoji whose last person crosses the end of the segmented window stays whole", () => {
  const accentedFiveTimes = `a${"́".repeat(4)}`;
  for (let flags = 0; flags <= 16; flags++) {
    for (let count = 1; count <= 14; count++) {
      const text = `${FLAG_HU.repeat(flags)}${accentedFiveTimes}${FAMILY}${"z".repeat(40)}`;
      expect(firstGraphemes(text, count)).toBe(wholeTextGraphemes(text).slice(0, count).join(""));
      expect(cutWithEllipsis(text, count)).toBe(cutFromWholeText(text, count));
    }
  }
});

test("a text of long graphemes only just over the threshold is cut, and one just under it is not", () => {
  expect(cutWithEllipsis(FAMILY.repeat(4), 3)).toBe(`${FAMILY.repeat(3)}…`);
  expect(cutWithEllipsis(FAMILY.repeat(3), 3)).toBe(FAMILY.repeat(3));
});

test("taking the last graphemes never splits a flag or an accent", () => {
  expect(lastGraphemes(`x${FLAG_HU}${FLAG_HU}`, 1)).toBe(FLAG_HU);
  expect(lastGraphemes(`x${E_ACUTE}`, 1)).toBe(E_ACUTE);
  expect(lastGraphemes("short", 10)).toBe("short");
});
