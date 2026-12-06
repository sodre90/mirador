import { afterEach, describe, expect, test } from "bun:test";
import {
  MAX_BATCH_COMMENTS,
  MAX_MARKED_HTML,
  MAX_MARKED_PATH,
  MAX_MARKED_TEXT,
  batchedMarkPrompt,
  pageMarkFrom,
  pageMarkLabel,
  pageMarkPrompt,
  waitingMarksOf,
  type MarkComment,
  type PageMark,
} from "../shared/page-marks.ts";
import {
  addPageMarkComment,
  clearAllPageMarkBatches,
  discardPageMarkBatch,
  editPageMarkComment,
  isPageMarkBatchSending,
  pageMarkBatchOf,
  removePageMarkComment,
  setPageMarkBatchOverall,
  setPageMarkBatchSending,
} from "../web/page-mark-batches.ts";

const comment = (mark: PageMark, words: string): MarkComment => ({ id: words, mark, words });

const png = "data:image/png;base64,iVBORw0KGgo=";
const cell = { path: "main > table > tr:nth-of-type(2) > td.pro", html: '<td class="pro">Split conversation panes</td>' };

describe("pageMarkPrompt", () => {
  test("for selected text, names the page, quotes the text and shows the element it is in, then the user's words", () => {
    const mark: PageMark = { kind: "text", text: "Split conversation\npanes", element: cell };
    expect(pageMarkPrompt("Workspace layout options", mark, "  Why is this better than tabs?\n", "ask")).toBe(
      [
        'About this text on the canvas page "Workspace layout options":',
        "",
        "> Split conversation",
        "> panes",
        "",
        "It is in `main > table > tr:nth-of-type(2) > td.pro`:",
        "",
        "```html",
        '<td class="pro">Split conversation panes</td>',
        "```",
        "",
        "Why is this better than tabs?",
      ].join("\n"),
    );
  });

  test("for an element, names the page and where the element sits, and shows its HTML", () => {
    const mark: PageMark = { kind: "element", element: { path: "section#totals > button.primary", html: "<button class=\"primary\">Save</button>" } };
    expect(pageMarkPrompt("Settings mockup", mark, "Make it green", "ask")).toBe(
      [
        'About this element on the canvas page "Settings mockup", at `section#totals > button.primary`:',
        "",
        "```html",
        '<button class="primary">Save</button>',
        "```",
        "",
        "Make it green",
      ].join("\n"),
    );
  });

  test("for an area, names the page and the element that holds the box, and says the picture shows it", () => {
    const mark: PageMark = { kind: "area", element: { path: "div#chart > svg", html: '<svg width="300">…</svg>' }, image: png };
    expect(pageMarkPrompt("Sales", mark, "Why does it dip here?", "ask")).toBe(
      [
        'About the area of the canvas page "Sales" in the attached picture. It is in `div#chart > svg`:',
        "",
        "```html",
        '<svg width="300">…</svg>',
        "```",
        "",
        "Why does it dip here?",
      ].join("\n"),
    );
  });

  test("Change asks the agent to show the page again under the same title", () => {
    const mark: PageMark = { kind: "element", element: cell };
    expect(pageMarkPrompt("Plan", mark, "Bold this", "change")).toEndWith(
      "Bold this\n\nShow the page again with this changed, under the same title, and leave the rest of it as it is.",
    );
  });

  test("HTML with backticks in it cannot close its fence", () => {
    const mark: PageMark = { kind: "element", element: { path: "pre", html: "<pre>```js\nx\n```</pre>" } };
    expect(pageMarkPrompt("Code", mark, "?", "ask")).toContain("````html\n<pre>```js\nx\n```</pre>\n````");
  });
});

describe("batchedMarkPrompt", () => {
  const text: PageMark = { kind: "text", text: "Split conversation\npanes", element: cell };
  const element: PageMark = { kind: "element", element: { path: "button#save", html: '<button id="save">Save</button>' } };

  test("names the page once, numbers each comment with its own anchor, and puts the comment after it", () => {
    expect(batchedMarkPrompt("Workspace layout options", [comment(text, "  Why is this better than tabs?\n"), comment(element, "Make it green")], "", "ask").text).toBe(
      [
        'Comments on the canvas page "Workspace layout options":',
        "",
        "1. About this text:",
        "",
        "> Split conversation",
        "> panes",
        "",
        "It is in `main > table > tr:nth-of-type(2) > td.pro`:",
        "",
        "```html",
        '<td class="pro">Split conversation panes</td>',
        "```",
        "",
        "The user's comment: Why is this better than tabs?",
        "",
        "2. About this element, at `button#save`:",
        "",
        "```html",
        '<button id="save">Save</button>',
        "```",
        "",
        "The user's comment: Make it green",
      ].join("\n"),
    );
  });

  test("numbers the marked areas so each comment knows which picture is its own, and returns them in that order", () => {
    const first: PageMark = { kind: "area", element: { path: "canvas#scene", html: "<canvas></canvas>" }, image: png };
    const second: PageMark = { kind: "area", element: { path: "div#chart", html: "<div></div>" }, image: `${png}AA` };
    const batched = batchedMarkPrompt("Sales", [comment(first, "Why does it dip here?"), comment(text, "And this row?"), comment(second, "And this bar?")], "", "ask");
    expect(batched.text).toContain("1. About the area in picture 1, in `canvas#scene`:");
    expect(batched.text).toContain("3. About the area in picture 2, in `div#chart`:");
    expect(batched.imageMarks).toEqual([first, second]);
  });

  test("the note meant for all the comments comes last, and not at all when there is none", () => {
    expect(batchedMarkPrompt("Plan", [comment(element, "Bold this")], "  Keep the colours as they are.  ", "ask").text).toEndWith(
      "The user's comment: Bold this\n\nTheir note on all the comments: Keep the colours as they are.",
    );
    expect(batchedMarkPrompt("Plan", [comment(element, "Bold this")], "   ", "ask").text).toEndWith("The user's comment: Bold this");
  });

  test("Change asks for the page again once for the whole batch, not once per comment", () => {
    const changed = batchedMarkPrompt("Plan", [comment(element, "Bold this"), comment(text, "And centre that")], "", "change").text;
    expect(changed.match(/Show the page again/g)).toHaveLength(1);
    expect(changed).toEndWith("Show the page again with all of this changed, under the same title, and leave the rest of it as it is.");
  });
});

describe("pageMarkFrom", () => {
  test("takes a text mark or an element mark as the page posted it", () => {
    expect(pageMarkFrom({ kind: "text", text: "  panes ", element: cell })).toEqual({ kind: "text", text: "panes", element: cell });
    expect(pageMarkFrom({ kind: "element", element: cell, extra: 1 })).toEqual({ kind: "element", element: cell });
    expect(pageMarkFrom({ kind: "area", element: cell, image: png })).toEqual({ kind: "area", element: cell, image: png });
  });

  test("refuses what is not a mark", () => {
    expect(pageMarkFrom(null)).toBeNull();
    expect(pageMarkFrom({ kind: "text", text: "   ", element: cell })).toBeNull();
    expect(pageMarkFrom({ kind: "text", text: "x" })).toBeNull();
    expect(pageMarkFrom({ kind: "element", element: { path: "", html: "<b>" } })).toBeNull();
    expect(pageMarkFrom({ kind: "area", element: cell })).toBeNull();
    expect(pageMarkFrom({ kind: "area", element: cell, image: "data:image/svg+xml;base64,PHN2Zz4=" })).toBeNull();
    expect(pageMarkFrom({ kind: "area", element: cell, image: "javascript:alert(1)" })).toBeNull();
  });

  test("keeps where the mark was on the page, and leaves out a box that can't be where it was", () => {
    const box = { left: 12, top: 340.5, width: 120, height: 0 };
    expect(pageMarkFrom({ kind: "element", element: cell, box })).toEqual({ kind: "element", element: cell, box });
    expect(pageMarkFrom({ kind: "text", text: "panes", element: cell, box: { ...box, left: -4, extra: 1 } })).toEqual({ kind: "text", text: "panes", element: cell, box: { ...box, left: -4 } });
    expect(pageMarkFrom({ kind: "area", element: cell, image: png, box })).toEqual({ kind: "area", element: cell, image: png, box });
    for (const wrong of [{ ...box, width: -1 }, { ...box, top: Number.NaN }, { ...box, left: Infinity }, { ...box, height: 2_000_000 }, { ...box, top: "340" }, { left: 1, top: 2 }, "12,340", null]) {
      expect(pageMarkFrom({ kind: "element", element: cell, box: wrong })).toEqual({ kind: "element", element: cell });
    }
  });

  test("cuts text, HTML and the element's path longer than a message should carry", () => {
    const mark = pageMarkFrom({ kind: "text", text: "a".repeat(MAX_MARKED_TEXT + 50), element: { path: "p > ".repeat(100), html: "b".repeat(MAX_MARKED_HTML + 50) } });
    expect(mark?.kind === "text" && mark.text.length).toBe(MAX_MARKED_TEXT);
    expect(mark?.element.html.length).toBe(MAX_MARKED_HTML);
    expect(mark?.element.path.length).toBe(MAX_MARKED_PATH);
  });
});

describe("waitingMarksOf", () => {
  const box = { left: 10, top: 20, width: 30, height: 40 };
  const marks: PageMark[] = [
    { kind: "text", text: "panes", element: cell, box },
    { kind: "element", element: { path: "button#save", html: "<button>" } },
    { kind: "area", element: cell, image: png, box },
  ];

  test("numbers each waiting comment's mark as the list does, with where it is and no words or pictures", () => {
    expect(waitingMarksOf(marks.map((mark, index) => comment(mark, `comment ${index}`)))).toEqual([
      { number: 1, kind: "text", path: cell.path, box },
      { number: 2, kind: "element", path: "button#save" },
      { number: 3, kind: "area", path: cell.path, box },
    ]);
  });

  test("numbers them again once one is taken out", () => {
    expect(waitingMarksOf([comment(marks[0]!, "kept"), comment(marks[2]!, "also kept")]).map(({ number, kind }) => [number, kind])).toEqual([
      [1, "text"],
      [2, "area"],
    ]);
  });
});

describe("pageMarkLabel", () => {
  test("quotes the start of the text on one line, names the element by its last step, or says an area was marked", () => {
    expect(pageMarkLabel({ kind: "text", text: "Split\nconversation panes", element: cell })).toBe("“Split conversation panes”");
    expect(pageMarkLabel({ kind: "text", text: "x".repeat(80), element: cell })).toBe(`“${"x".repeat(59)}…”`);
    expect(pageMarkLabel({ kind: "element", element: cell })).toBe("the element td.pro");
    expect(pageMarkLabel({ kind: "area", element: cell, image: png })).toBe("the marked area");
  });
});

describe("page mark batches per page", () => {
  afterEach(() => clearAllPageMarkBatches());

  const pageA = { id: "page-a", title: "Layouts", conversationId: "c1" };
  const pageB = { id: "page-b", title: "Pricing", conversationId: "c1" };
  const textMark: PageMark = { kind: "text", text: "Split conversation panes", element: cell };
  const buttonMark: PageMark = { kind: "element", element: { path: "button#save", html: '<button id="save">Save</button>' } };

  test("keeps comments and overall notes independently per page", () => {
    addPageMarkComment(pageA, textMark, "Why splits?", "c-a1");
    addPageMarkComment(pageA, buttonMark, "Make it green", "c-a2");
    setPageMarkBatchOverall(pageA.id, "Keep the layout calm");

    addPageMarkComment(pageB, buttonMark, "Rename Save", "c-b1");
    setPageMarkBatchOverall(pageB.id, "Match the rest");

    expect(pageMarkBatchOf(pageA.id)?.comments.map((c) => c.words)).toEqual(["Why splits?", "Make it green"]);
    expect(pageMarkBatchOf(pageA.id)?.overall).toBe("Keep the layout calm");
    expect(pageMarkBatchOf(pageB.id)?.comments.map((c) => c.words)).toEqual(["Rename Save"]);
    expect(pageMarkBatchOf(pageB.id)?.overall).toBe("Match the rest");
  });

  test("editing, removing, or discarding one page's batch leaves another page's batch intact", () => {
    addPageMarkComment(pageA, textMark, "First draft", "c-a1");
    addPageMarkComment(pageB, buttonMark, "Keep this one", "c-b1");

    editPageMarkComment(pageA.id, "c-a1", "Revised comment");
    expect(pageMarkBatchOf(pageA.id)?.comments[0]?.words).toBe("Revised comment");
    expect(pageMarkBatchOf(pageB.id)?.comments[0]?.words).toBe("Keep this one");

    expect(removePageMarkComment(pageA.id, "c-a1")).toBe(true);
    expect(pageMarkBatchOf(pageA.id)).toBeUndefined();
    expect(pageMarkBatchOf(pageB.id)?.comments).toHaveLength(1);

    addPageMarkComment(pageA, textMark, "Another", "c-a2");
    discardPageMarkBatch(pageB.id);
    expect(pageMarkBatchOf(pageB.id)).toBeUndefined();
    expect(pageMarkBatchOf(pageA.id)?.comments.map((c) => c.words)).toEqual(["Another"]);
  });

  test("caps comments per page without blocking other pages, and tracks sending per page", () => {
    for (let i = 0; i < MAX_BATCH_COMMENTS; i++) {
      expect(addPageMarkComment(pageA, buttonMark, `Note ${i}`, `a-${i}`)).not.toBeNull();
    }
    expect(addPageMarkComment(pageA, buttonMark, "Too many", "a-extra")).toBeNull();
    expect(addPageMarkComment(pageB, buttonMark, "Room on B", "b-1")).not.toBeNull();

    setPageMarkBatchSending(pageA.id, true);
    expect(isPageMarkBatchSending(pageA.id)).toBe(true);
    expect(isPageMarkBatchSending(pageB.id)).toBe(false);
    setPageMarkBatchSending(pageA.id, false);
    expect(isPageMarkBatchSending(pageA.id)).toBe(false);
  });
});
