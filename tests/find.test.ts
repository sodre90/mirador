import { describe, expect, test } from "bun:test";
import type { SessionUpdate } from "@agentclientprotocol/sdk/unstable";
import type { ConversationEvent, StoredEvent } from "../shared/model.ts";
import { isValidQuery, matchCount, matchOffsets, occurrencesIn, textsOf } from "../shared/find.ts";
import { rawOutputOnHost } from "../shared/low-data.ts";
import { snippetAround } from "../host/search.ts";
import { buildTimeline } from "../shared/timeline.ts";

function stored(events: ConversationEvent[]): StoredEvent[] {
  return events.map((event, index) => ({ seq: index + 1, at: (index + 1) * 1000, event }));
}

const acp = (update: SessionUpdate): ConversationEvent => ({ type: "acp", update });

describe("matchOffsets", () => {
  test("finds every occurrence, ignoring case", () => {
    expect(matchOffsets("Needle, needle, NEEDLE", "needle")).toEqual([
      [0, 6],
      [8, 14],
      [16, 22],
    ]);
  });

  test("takes the query literally", () => {
    expect(matchOffsets("a.b axb (c)", "a.b")).toEqual([[0, 3]]);
    expect(matchOffsets("a.b axb (c)", "(c)")).toEqual([[8, 11]]);
  });

  test("finds nothing for an empty query", () => {
    expect(matchOffsets("anything", "")).toEqual([]);
  });

  test("finds only what is written the same way when matching case", () => {
    expect(matchOffsets("Needle, needle, NEEDLE", "needle", { caseSensitive: true })).toEqual([[8, 14]]);
  });
});

describe("matchCount", () => {
  test("counts what matchOffsets finds, also a letter that occurs a million times", () => {
    expect(matchCount("Needle, needle, NEEDLE", "needle")).toBe(3);
    expect(matchCount("a.b axb (c)", "a.b")).toBe(1);
    expect(matchCount("anything", "")).toBe(0);
    expect(matchCount("e".repeat(1_000_000), "E")).toBe(1_000_000);
    expect(matchCount("Needle, needle, NEEDLE", "NEEDLE", { caseSensitive: true })).toBe(1);
  });
});

describe("a review's find options", () => {
  const code = "const needle = needles[needle_id] ?? Needle;";
  const all = { caseSensitive: false, wholeWord: false, regex: false };

  test("whole word leaves out a match inside a longer word, where letters, digits and _ make up words", () => {
    expect(matchOffsets(code, "needle", { ...all, wholeWord: true })).toEqual([
      [6, 12],
      [37, 43],
    ]);
    expect(matchCount(code, "needle", { ...all, wholeWord: true, caseSensitive: true })).toBe(1);
  });

  test("a regular expression is taken as one, also with whole word", () => {
    expect(matchOffsets(code, "needles?\\[", { ...all, regex: true })).toEqual([[15, 23]]);
    expect(matchCount(code, "needles?", { ...all, regex: true, wholeWord: true })).toBe(3);
    expect(matchCount("a.b axb", "a.b", { ...all, regex: true })).toBe(2);
  });

  test("a regular expression that does not compile finds nothing, and says so", () => {
    expect(isValidQuery("needle(", { ...all, regex: true })).toBe(false);
    expect(isValidQuery("needle(", all)).toBe(true);
    expect(matchOffsets(code, "needle(", { ...all, regex: true })).toEqual([]);
    expect(matchCount(code, "needle(", { ...all, regex: true })).toBe(0);
  });

  test("an empty match, as of ^ or x*, is none, and counting it does not go on for ever", () => {
    expect(matchOffsets(code, "^", { ...all, regex: true })).toEqual([]);
    expect(matchCount(code, "^", { ...all, regex: true })).toBe(0);
    expect(matchCount(code, "x*", { ...all, regex: true })).toBe(0);
    expect(matchCount(code, "e*", { ...all, regex: true })).toBe(matchOffsets(code, "e*", { ...all, regex: true }).length);
  });
});

describe("finding the query also as a tool card's raw input shows it, written as JSON", () => {
  const asInJson = { caseSensitive: false, alsoAsInJson: true };
  const shownInput = JSON.stringify({ question: '"None, pushes off" applies to the gate.\nWhich rule wins?' }, null, 2);
  const textAt = (text: string, [[start, end]]: [number, number][]) => text.slice(start, end);

  test("finds a quote written as \\\", taking in the backslash, where the plain query finds nothing", () => {
    const offsets = matchOffsets(shownInput, '"None, pushes off" applies', asInJson);
    expect(textAt(shownInput, offsets)).toBe('\\"None, pushes off\\" applies');
    expect(matchOffsets(shownInput, '"None, pushes off" applies')).toEqual([]);
  });

  test("finds a backslash written as \\\\", () => {
    const shownPath = JSON.stringify({ file_path: "C:\\Users\\notes.md" });
    expect(textAt(shownPath, matchOffsets(shownPath, "C:\\Users", asInJson))).toBe("C:\\\\Users");
  });

  test("counts each occurrence once, written plainly or as JSON", () => {
    const text = `She said "hi" and wrote ${JSON.stringify('"hi"')}.`;
    expect(matchCount(text, '"hi"', asInJson)).toBe(2);
    expect(matchCount(text, '"HI"', { ...asInJson, caseSensitive: true })).toBe(0);
  });

  test("a query with nothing JSON escapes finds what it finds without the option", () => {
    expect(matchOffsets(shownInput, "rule wins", asInJson)).toEqual(matchOffsets(shownInput, "rule wins"));
    expect(matchOffsets(shownInput, "rule wins", asInJson)).toHaveLength(1);
  });
});

describe("occurrencesIn", () => {
  test("counts what a folded tool card holds: its output, its input and what its subagent did", () => {
    const [card] = buildTimeline(
      stored([
        acp({
          sessionUpdate: "tool_call",
          toolCallId: "toolu_task",
          title: "Task",
          kind: "think",
          status: "completed",
          rawInput: { description: "Find the needle" },
          content: [{ type: "content", content: { type: "text", text: "The needle is in the haystack." } }],
          _meta: { claudeCode: { toolName: "Agent" } },
        }),
        acp({
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "Looking for a needle." },
          _meta: { claudeCode: { parentToolUseId: "toolu_task" } },
        }),
      ]),
    );
    expect(occurrencesIn(card!, "needle")).toBe(3);
  });

  test("counts what a tool call printed to its terminal", () => {
    const [card] = buildTimeline(
      stored([
        acp({ sessionUpdate: "tool_call", toolCallId: "t", title: "ls", kind: "execute", status: "in_progress", rawInput: { command: "ls" } }),
        acp({ sessionUpdate: "tool_call_update", toolCallId: "t", status: "completed", _meta: { terminal_output: { terminal_id: "t", data: "needle.txt" } } }),
      ]),
    );
    expect(occurrencesIn(card!, "needle")).toBe(1);
  });

  test("counts a message by its markdown source", () => {
    const [message] = buildTimeline(stored([acp({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "A **needle** and a needle" } })]));
    expect(occurrencesIn(message!, "needle")).toBe(2);
    expect(occurrencesIn(message!, "A needle", { caseSensitive: true })).toBe(0);
    expect(occurrencesIn(message!, "a needle", { caseSensitive: true })).toBe(1);
  });
});

describe("textsOf", () => {
  test("holds a tool call's keys and values on separate lines, so snippets show no JSON punctuation while keys and booleans are still found", () => {
    const [card] = buildTimeline(
      stored([
        acp({
          sessionUpdate: "tool_call",
          toolCallId: "t",
          title: "Edit",
          kind: "edit",
          status: "completed",
          rawInput: {
            description: "Find where the test presses Enter",
            old_string: "line one\nline two",
            limit: 20,
            replace_all: true,
            nested: { dry_run: false },
          },
        }),
      ]),
    );
    const text = textsOf(card!).join("\n");
    expect(snippetAround(text, matchOffsets(text, "presses Enter")[0]!)).toEqual({ before: "Find where the test ", match: "presses Enter", after: "" });
    expect(matchCount(text, "description")).toBe(1);
    expect(matchCount(text, "old_string")).toBe(1);
    expect(matchCount(text, "replace_all")).toBe(1);
    expect(matchCount(text, "dry_run")).toBe(1);
    expect(matchCount(text, "true")).toBe(1);
    expect(matchCount(text, "false")).toBe(1);
    expect(matchCount(text, "20")).toBe(1);
  });

  test("ignores the placeholder marker when a tool call's raw output stays on the host", () => {
    const [card] = buildTimeline(
      stored([
        acp({
          sessionUpdate: "tool_call",
          toolCallId: "t",
          title: "Bash",
          kind: "execute",
          status: "completed",
          rawInput: { command: "ls" },
          rawOutput: rawOutputOnHost(0),
        }),
      ]),
    );
    const text = textsOf(card!).join("\n");
    expect(matchCount(text, "mirador/raw-output-on-host")).toBe(0);
    expect(matchCount(text, "true")).toBe(0);
  });
});
