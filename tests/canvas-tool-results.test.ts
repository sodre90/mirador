import { describe, expect, test } from "bun:test";
import { describeAsk, describeRender } from "../host/canvas/mcp.ts";

const spills = { width: 1320, lines: ['span.pill "Riskier on Mobile" reaches 47px past the right edge of div.card', 'span.pill "Strong Alt" reaches 23px past the right edge of div.card'] };

describe("describeRender", () => {
  test("a page without errors or spills rendered as it should", () => {
    expect(describeRender("i1", { errors: [] })).toBe("Shown to the user as canvas item i1; it rendered without script errors.");
    expect(describeRender("i1", { errors: [], spills: { width: 1320, lines: [] } })).toBe("Shown to the user as canvas item i1; it rendered without script errors.");
  });

  test("spills are told at the width the page was laid out, as something to fix if it looks wrong", () => {
    expect(describeRender("i1", { errors: [], spills })).toBe(
      `Shown to the user as canvas item i1; it rendered without script errors, but laid out 1320px wide, some of its content reaches past the edge of the box it sits in:
- span.pill "Riskier on Mobile" reaches 47px past the right edge of div.card
- span.pill "Strong Alt" reaches 23px past the right edge of div.card
If that looks wrong, fix it and show the page again.`,
    );
  });

  test("spills come after the errors of a page that has both", () => {
    expect(describeRender("i1", { errors: ["ReferenceError: draw is not defined"], spills: { width: 800, lines: [spills.lines[0]!] } })).toBe(
      `Shown to the user as canvas item i1, but the page reported errors:
- ReferenceError: draw is not defined
Laid out 800px wide, some of its content reaches past the edge of the box it sits in too:
- span.pill "Riskier on Mobile" reaches 47px past the right edge of div.card`,
    );
  });
});

describe("describeAsk", () => {
  const onRed = ['option "Red": span.pill "Riskier on Mobile" reaches 47px past the right edge of div.card'];

  test("a question whose pages spill still has the agent end its turn, keeping the spills in mind", () => {
    expect(describeAsk([], onRed)).toBe(
      `The question is now showing in the user's browser. Their answer will arrive as their next message. End your turn now without assuming an answer.

Some content on the question's pages reaches past the edge of the box it sits in; keep that in mind for the pages you show next:
- option "Red": span.pill "Riskier on Mobile" reaches 47px past the right edge of div.card`,
    );
  });

  test("a question whose pages are broken has its spills fixed with its errors", () => {
    expect(describeAsk(["option \"Red\": Mermaid: Parse error on line 3"], onRed)).toEndWith(
      `it will arrive as their next message.

Some content on the question's pages reaches past the edge of the box it sits in; fix that too if you ask again:
- option "Red": span.pill "Riskier on Mobile" reaches 47px past the right edge of div.card`,
    );
  });

  test("without spills, a question says what it always has", () => {
    expect(describeAsk([], [])).toBe("The question is now showing in the user's browser. Their answer will arrive as their next message. End your turn now without assuming an answer.");
  });
});
