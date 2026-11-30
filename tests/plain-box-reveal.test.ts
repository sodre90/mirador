import { describe, expect, test } from "bun:test";
import { revealPlainBoxText } from "../web/plain-box-reveal.ts";

function fakeTextarea(value: string, scrollHeight: number) {
  const selections: Array<[number, number]> = [];
  let readsOfScrollHeight = 0;
  let scrollTop = 0;
  const box = {
    value,
    get scrollHeight() {
      readsOfScrollHeight += 1;
      return scrollHeight;
    },
    get scrollTop() {
      return scrollTop;
    },
    set scrollTop(next: number) {
      scrollTop = next;
    },
    setSelectionRange(start: number, end: number) {
      selections.push([start, end]);
    },
  };
  return { box, selections, get readsOfScrollHeight() { return readsOfScrollHeight; } };
}

describe("revealPlainBoxText", () => {
  test("cycles the caret from start to end and scrolls to the bottom when focused with recalled text", () => {
    const fake = fakeTextarea("first line\nsecond line", 140);
    revealPlainBoxText(fake.box, true);
    expect(fake.selections).toEqual([
      [0, 0],
      [22, 22],
    ]);
    expect(fake.readsOfScrollHeight).toBe(1);
    expect(fake.box.scrollTop).toBe(140);
  });

  test("sets the caret once when the box is empty", () => {
    const { box, selections } = fakeTextarea("", 48);
    revealPlainBoxText(box, true);
    expect(selections).toEqual([[0, 0]]);
    expect(box.scrollTop).toBe(48);
  });

  test("leaves selection untouched when unfocused while still syncing layout and scroll", () => {
    const { box, selections } = fakeTextarea("first line\nsecond line", 120);
    revealPlainBoxText(box, false);
    expect(selections).toEqual([]);
    expect(box.scrollTop).toBe(120);
  });
});
