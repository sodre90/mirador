import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import type { SessionUpdate } from "@agentclientprotocol/sdk/unstable";
import { canvasCallsIn, rebuildCanvas, restoreCanvas } from "../host/canvas/canvas-calls.ts";
import { answerAsToolResult, CanvasService, pastAnswerOf } from "../host/canvas/service.ts";
import type { ConversationService } from "../host/conversations.ts";
import type { Hub } from "../host/hub.ts";
import type { SystemNotifications } from "../host/system-notifications.ts";
import type { AskItem, CanvasItem, ConversationEvent, PickedSeveral, StoredEvent } from "../shared/model.ts";
import { pickedOnOneLine, questionsOf } from "../shared/ask.ts";
import { canvasPluginHost } from "./canvas-plugin-host.ts";

const FIXTURES = join(import.meta.dir, "fixtures", "canvas-plugins");

const stored = (events: ConversationEvent[]): StoredEvent[] => events.map((event, index) => ({ seq: index + 1, at: index + 1, event }));
const acp = (update: SessionUpdate): ConversationEvent => ({ type: "acp", update });
const userSays = (text: string) => acp({ sessionUpdate: "user_message_chunk", content: { type: "text", text } });

/** A tool call as claude-agent-acp replays it: named first, its input in an update, then its result. */
function claudeCall(id: string, tool: string, input: Record<string, unknown>, result: string, status: "completed" | "failed" = "completed"): ConversationEvent[] {
  return [
    acp({ sessionUpdate: "tool_call", toolCallId: id, title: tool, kind: "other", status: "pending", _meta: { claudeCode: { toolName: tool } } }),
    acp({ sessionUpdate: "tool_call_update", toolCallId: id, rawInput: input }),
    acp({ sessionUpdate: "tool_call_update", toolCallId: id, status, content: [{ type: "content", content: { type: "text", text: result } }] }),
  ];
}

/** A canvas MCP call as codex-acp sends it: a command whose raw input names the server and tool beside the arguments. */
function codexCanvasCall(id: string, tool: string, input: Record<string, unknown>, result: string): ConversationEvent[] {
  return [
    acp({ sessionUpdate: "tool_call", toolCallId: id, title: `mcp.canvas.${tool}`, kind: "execute", status: "pending", rawInput: { server: "canvas", tool, arguments: input }, _meta: { is_mcp_tool_call: true } }),
    acp({ sessionUpdate: "tool_call_update", toolCallId: id, status: "completed", content: [{ type: "content", content: { type: "text", text: result } }] }),
  ];
}

const codexUseToolCall = (id: string, input: Record<string, unknown>, result: string) => codexCanvasCall(id, "use_tool", input, result);

function vibeCanvasCall(id: string, tool: string, input: Record<string, unknown>, result: string): ConversationEvent[] {
  const route = `mcp_canvas.${tool}`;
  return [
    acp({ sessionUpdate: "tool_call", toolCallId: id, title: route, kind: "other", status: "pending", rawInput: input, _meta: { tool_name: route, effect_kind: "tool" } }),
    acp({ sessionUpdate: "tool_call_update", toolCallId: id, status: "completed", content: [{ type: "content", content: { type: "text", text: result } }] }),
  ];
}

const single: AskItem = {
  id: "a",
  conversationId: "c1",
  kind: "ask",
  title: "Which?",
  question: "Which?",
  options: [{ label: "One" }, { label: "Two" }],
  status: "cancelled",
  createdAt: 1,
};
const several: AskItem = {
  ...single,
  question: "First?",
  questions: [
    { question: "First?", options: [{ label: "A" }, { label: "B" }] },
    { question: "Second?", options: [{ label: "C" }, { label: "D" }] },
  ],
};

describe("canvasCallsIn", () => {
  test("keeps completed canvas calls with their input, result and the user's next message, and leaves out failed and other calls", () => {
    const events = stored([
      userSays("Draw it"),
      ...claudeCall("t1", "mcp__canvas__show", { title: "Plan", html: "<p>x</p>" }, "Shown to the user as canvas item 1."),
      ...claudeCall("t2", "Bash", { command: "ls" }, "a b"),
      ...claudeCall("t3", "mcp__canvas__show", { title: "Broken", html: "" }, "Invalid", "failed"),
      ...claudeCall("t4", "canvas_ask", { question: "Which?", options: [] }, "The question is now showing in the user's browser."),
      userSays("My answer to your question "),
      userSays('"Which?": Two'),
    ]);
    expect(canvasCallsIn(events)).toEqual([
      { tool: "show", input: { title: "Plan", html: "<p>x</p>" }, result: "Shown to the user as canvas item 1.", nextUserMessage: 'My answer to your question "Which?": Two', userMessagesBefore: 1 },
      { tool: "ask", input: { question: "Which?", options: [] }, result: "The question is now showing in the user's browser.", nextUserMessage: 'My answer to your question "Which?": Two', userMessagesBefore: 1 },
    ]);
  });

  test("a use_tool call becomes the call of the tool it ran; a describe-only call, which ran nothing, is left out", () => {
    const events = stored([
      userSays("Track it"),
      ...claudeCall("t1", "mcp__canvas__use_tool", { tool: "track_steps" }, "Input schema:\n{}"),
      ...claudeCall("t2", "mcp__canvas__use_tool", { tool: "track_steps", input: { title: "Steps", steps: ["a"] } }, "Tracking 1 steps."),
      ...claudeCall("t3", "canvas_use_tool", { tool: "finish_step", input: {} }, "1 done."),
      ...claudeCall("t4", "mcp__canvas__use_tool", { input: { title: "No tool named" } }, "Invalid", "failed"),
      ...codexUseToolCall("t5", { tool: "track_steps", input: { title: "From Codex", steps: ["b"] } }, "Tracking 1 steps."),
      ...codexUseToolCall("t6", { tool: "track_steps" }, "Input schema:\n{}"),
    ]);
    expect(canvasCallsIn(events)).toEqual([
      { tool: "track_steps", input: { title: "Steps", steps: ["a"] }, result: "Tracking 1 steps.", nextUserMessage: null, userMessagesBefore: 1 },
      { tool: "finish_step", input: {}, result: "1 done.", nextUserMessage: null, userMessagesBefore: 1 },
      { tool: "track_steps", input: { title: "From Codex", steps: ["b"] }, result: "Tracking 1 steps.", nextUserMessage: null, userMessagesBefore: 1 },
    ]);
  });

  test("reads Vibe's mcp_canvas.<tool> calls and their direct input", () => {
    const events = stored([
      userSays("Show and track it"),
      ...vibeCanvasCall("t1", "show", { title: "Vibe plan", html: "<p>hi</p>" }, "Shown."),
      ...vibeCanvasCall("t2", "use_tool", { tool: "track_steps", input: { title: "Steps", steps: ["a"] } }, "Tracking 1 steps."),
    ]);
    expect(canvasCallsIn(events)).toEqual([
      { tool: "show", input: { title: "Vibe plan", html: "<p>hi</p>" }, result: "Shown.", nextUserMessage: null, userMessagesBefore: 1 },
      { tool: "track_steps", input: { title: "Steps", steps: ["a"] }, result: "Tracking 1 steps.", nextUserMessage: null, userMessagesBefore: 1 },
    ]);
  });

  test("unwraps Codex's { server, tool, arguments } rawInput for native canvas and plugin calls", () => {
    const events = stored([
      userSays("Show and track it"),
      ...codexCanvasCall("t1", "show", { title: "Codex plan", html: "<p>hi</p>" }, "Shown."),
      ...codexCanvasCall("t2", "track_steps", { title: "Steps", steps: ["a", "b"] }, "Tracking 2 steps."),
      ...codexCanvasCall("t3", "finish_step", {}, "1 done."),
    ]);
    expect(canvasCallsIn(events)).toEqual([
      { tool: "show", input: { title: "Codex plan", html: "<p>hi</p>" }, result: "Shown.", nextUserMessage: null, userMessagesBefore: 1 },
      { tool: "track_steps", input: { title: "Steps", steps: ["a", "b"] }, result: "Tracking 2 steps.", nextUserMessage: null, userMessagesBefore: 1 },
      { tool: "finish_step", input: {}, result: "1 done.", nextUserMessage: null, userMessagesBefore: 1 },
    ]);
  });
});

describe("pastAnswerOf", () => {
  test("reads back the answer a tool result gave, for one question and for several", () => {
    expect(pastAnswerOf(single, answerAsToolResult({ label: "Two", note: "because" }), null)).toEqual({ label: "Two", note: "because", deliveredAs: "tool-result" });
    const answers = [
      { question: "First?", label: "B" },
      { question: "Second?", label: "C", note: "sure" },
    ];
    expect(pastAnswerOf(several, answerAsToolResult({ label: "B · C", answers, note: "all" }), null)).toEqual({
      label: "B · C",
      note: "all",
      answers,
      deliveredAs: "tool-result",
    });
  });

  test("reads back an answer that came as the user's next message", () => {
    expect(pastAnswerOf(single, "The question is now showing in the user's browser.", 'My answer to your question "Which?": One\nNote: fine')).toEqual({
      label: "One",
      note: "fine",
      deliveredAs: "next-message",
    });
    expect(pastAnswerOf(several, "Showing.", 'My answers to your questions:\n1. "First?": A\n2. "Second?": D\n   Note: why not')).toEqual({
      label: "A · D",
      answers: [
        { question: "First?", label: "A" },
        { question: "Second?", label: "D", note: "why not" },
      ],
      deliveredAs: "next-message",
    });
  });

  test("reads back the answer to a plugin install question without what came of the install, which the message tells first", () => {
    const install: AskItem = { ...single, question: "Install the Media plugin?" };
    const message = 'Mirador installed the Media plugin.\n\nMy answer to your question "Install the Media plugin?": Install';
    expect(pastAnswerOf(install, "Showing.", message)).toEqual({ label: "Install", deliveredAs: "next-message" });
  });

  test("reads a label or note that spans lines back whole from a tool result", () => {
    expect(pastAnswerOf(single, answerAsToolResult({ label: "Two\nor three", note: "first line\nsecond line\n\nfourth line" }), null)).toEqual({
      label: "Two\nor three",
      note: "first line\nsecond line\n\nfourth line",
      deliveredAs: "tool-result",
    });
    const answers = [
      { question: "First?", label: "B\nand more", note: "why\nbecause" },
      { question: "Second?", label: "C" },
    ];
    expect(pastAnswerOf(several, answerAsToolResult({ label: "B · C", answers, note: "all\nof them" }), null)).toEqual({
      label: "B\nand more · C",
      note: "all\nof them",
      answers,
      deliveredAs: "tool-result",
    });
  });

  test("reads a label or note that spans lines back whole from the user's next message", () => {
    const given = { label: "One\nor two", note: "fine\nreally" };
    expect(pastAnswerOf(single, "Showing.", `My answer to your question "Which?": ${given.label}\nNote: ${given.note}`)).toEqual({ ...given, deliveredAs: "next-message" });
    const message = 'My answers to your questions:\n1. "First?": A\nand more\n   Note: why\nbecause\n2. "Second?": D\nNote on all the answers: all\nof them';
    expect(pastAnswerOf(several, "Showing.", message)).toEqual({
      label: "A\nand more · D",
      note: "all\nof them",
      answers: [
        { question: "First?", label: "A\nand more", note: "why\nbecause" },
        { question: "Second?", label: "D" },
      ],
      deliveredAs: "next-message",
    });
  });

  describe("to a question that takes several", () => {
    const labels = ["Cache", "Cache; with a TTL", 'Say "no"', "Two\nlines"];
    const fixes: AskItem = { ...single, question: "Which fixes?", options: labels.map((label) => ({ label })), allowOther: true, multiple: true };
    const alsoSize: AskItem = {
      ...single,
      question: "Which fixes?",
      questions: [
        { question: "Which fixes?", options: fixes.options!, allowOther: true, multiple: true },
        { question: "Size?", options: [{ label: "S" }, { label: '"L"' }] },
      ],
    };

    test.each<PickedSeveral>([
      { options: ["Cache; with a TTL"] },
      { options: labels },
      { options: ["Cache"], own: 'Say "no"; but\nIn their own words: later' },
      { options: [], own: "Cache" },
    ])("reads its parts back from a tool result, whatever the labels and words hold: %j", (picked) => {
      const label = pickedOnOneLine(picked);
      expect(pastAnswerOf(fixes, answerAsToolResult({ label, picked, note: "soon" }), null)).toEqual({ label, picked, note: "soon", deliveredAs: "tool-result" });
      const answers = [
        { question: "Which fixes?", label, picked, note: "soon" },
        { question: "Size?", label: '"L"' },
      ];
      expect(pastAnswerOf(alsoSize, answerAsToolResult({ label: "", answers }), null)).toEqual({ label: `${label} · "L"`, answers, deliveredAs: "tool-result" });
    });

    test("reads its parts back from the user's next message", () => {
      const picked = { options: ["Cache", 'Say "no"'], own: "or\nneither" };
      const label = pickedOnOneLine(picked);
      expect(pastAnswerOf(fixes, "Showing.", 'My answer to your question "Which fixes?": "Cache", "Say \\"no\\""\nIn my own words: or\nneither\nNote: soon')).toEqual({ label, picked, note: "soon", deliveredAs: "next-message" });
      expect(pastAnswerOf(alsoSize, "Showing.", 'My answers to your questions:\n1. "Which fixes?": "Cache", "Say \\"no\\""\n   In my own words: or\nneither\n2. "Size?": S')).toEqual({
        label: `${label} · S`,
        answers: [
          { question: "Which fixes?", label, picked },
          { question: "Size?", label: "S" },
        ],
        deliveredAs: "next-message",
      });
    });
  });

  test("finds no answer when neither holds one for every question", () => {
    expect(pastAnswerOf(single, "The question is now showing in the user's browser.", "Never mind, do something else")).toBeNull();
    expect(pastAnswerOf(several, "The user answered 2 questions:\n1. First?\n   The user chose: A", null)).toBeNull();
  });
});

describe("rebuildCanvas", () => {
  async function setUp() {
    const { store, plugins, items, prompts } = await canvasPluginHost(FIXTURES);
    const hub = { publishToConversation: () => {}, isShown: () => false } as unknown as Hub;
    const conversations = { questionsChanged: () => {} } as unknown as ConversationService;
    const canvas = new CanvasService(store, hub, conversations, { notify: () => {} } as unknown as SystemNotifications, ["http://127.0.0.1:4601"]);
    return { store, canvas, plugins, items, prompts };
  }

  test("every question the agent asked reads back with Something else, whatever allowOther it passed, and so does each of several", async () => {
    const { store, canvas, plugins } = await setUp();
    const events = stored([
      userSays("Go"),
      ...claudeCall("t1", "mcp__canvas__ask", { question: "Which?", options: [{ label: "One" }] }, "Showing."),
      ...claudeCall("t2", "mcp__canvas__ask", { question: "Left?", options: [{ label: "Yes" }, { label: "No" }], allowOther: false }, "Showing."),
      ...claudeCall("t3", "mcp__canvas__ask", { questions: [{ question: "A?", options: [{ label: "X" }, { label: "Y" }], allowOther: false }, { question: "B?", options: [{ label: "P" }, { label: "Q" }] }] }, "Showing."),
    ]);

    await rebuildCanvas("c1", events, canvas, plugins);

    expect(store.listCanvasItems("c1").map((item) => (item.kind === "ask" ? questionsOf(item).map(({ allowOther }) => allowOther) : item.kind))).toEqual([[true], [true], [true, true]]);
  });

  test("puts back pages, answered questions with the pages shown before them, and the items plugin calls made, pages in order", async () => {
    const { store, canvas, plugins, prompts } = await setUp();
    const events = stored([
      userSays("Go"),
      ...claudeCall("t1", "mcp__canvas__show", { title: "Plan", html: "<p>plan</p>" }, "Shown."),
      ...claudeCall("t2", "mcp__canvas__ask", { question: "Which?", options: [{ label: "One" }, { label: "Two" }] }, answerAsToolResult({ label: "One" })),
      ...claudeCall("t3", "mcp__canvas__track_steps", { title: "Steps", steps: ["a", "b"] }, "Tracking 2 steps."),
      ...claudeCall("t4", "mcp__canvas__finish_step", {}, "1 done."),
      ...claudeCall("t5", "mcp__canvas__hand_over", { profile: "other", task: "help" }, "Handed over to x."),
      ...claudeCall("t6", "mcp__canvas__ask", { question: "Left open?", options: [{ label: "Yes" }, { label: "No" }] }, "Showing."),
    ]);

    await rebuildCanvas("c1", events, canvas, plugins);

    const items = store.listCanvasItems("c1");
    const [page, question, unanswered, ...rest] = items.filter(({ kind }) => kind !== "plugin");
    const [steps, ...otherPluginItems] = items.filter(({ kind }) => kind === "plugin");
    expect([...rest, ...otherPluginItems]).toEqual([]);
    expect(page).toMatchObject({ kind: "show", title: "Plan", html: "<p>plan</p>", status: "shown" });
    expect(question).toMatchObject({ kind: "ask", question: "Which?", status: "answered", answer: { label: "One", deliveredAs: "tool-result" }, shownBefore: [page!.id] });
    expect(steps).toMatchObject({ kind: "plugin", plugin: "board", title: "Steps", data: { steps: ["a", "b"], done: 1 } });
    expect(unanswered).toMatchObject({ kind: "ask", question: "Left open?", status: "cancelled" });
    expect(unanswered).not.toHaveProperty("shownBefore");
    expect(prompts).toEqual([]);
  });

  test("a question that takes several comes back as one, with what was ticked", async () => {
    const { store, canvas, plugins } = await setUp();
    const options = [{ label: "Red" }, { label: "Blue" }, { label: "Green" }];
    const picked = { options: ["Red", "Green"] };
    const events = stored(claudeCall("t1", "mcp__canvas__ask", { question: "Which apply?", options, multiple: true }, answerAsToolResult({ label: "Red; Green", picked })));

    await rebuildCanvas("c1", events, canvas, plugins);

    expect(store.listCanvasItems("c1")).toMatchObject([{ kind: "ask", multiple: true, status: "answered", answer: { label: "Red; Green", picked, deliveredAs: "tool-result" } }]);
  });

  test("leaves out the calls of plugin tools that don't say they are rebuilt from their input", async () => {
    const { store, canvas, plugins } = await setUp();
    await rebuildCanvas("c1", stored(claudeCall("t1", "mcp__canvas__show_card", { title: "Hello", text: "First" }, "Shown.")), canvas, plugins);
    expect(store.listCanvasItems("c1")).toEqual([]);
  });

  test("rebuilds the items a use_tool call made, and leaves its describe-only calls alone", async () => {
    const { store, canvas, plugins } = await setUp();
    const events = stored([
      ...claudeCall("t1", "mcp__canvas__use_tool", { tool: "track_steps" }, "Input schema:\n{}"),
      ...claudeCall("t2", "mcp__canvas__use_tool", { tool: "track_steps", input: { title: "Steps", steps: ["a", "b"] } }, "Tracking 2 steps."),
      ...claudeCall("t3", "mcp__canvas__use_tool", { tool: "finish_step", input: {} }, "1 done."),
    ]);
    await rebuildCanvas("c1", events, canvas, plugins);
    expect(store.listCanvasItems("c1")).toMatchObject([{ kind: "plugin", plugin: "board", title: "Steps", data: { steps: ["a", "b"], done: 1 } }]);
  });
  test("rebuilds native canvas pages and plugin items from Codex MCP calls", async () => {
    const { store, canvas, plugins } = await setUp();
    const events = stored([
      ...codexCanvasCall("t1", "show", { title: "Codex plan", html: "<p>hi</p>" }, "Shown."),
      ...codexCanvasCall("t2", "track_steps", { title: "Codex steps", steps: ["first", "second"] }, "Tracking 2 steps."),
      ...codexCanvasCall("t3", "finish_step", {}, "1 done."),
    ]);
    await rebuildCanvas("c1", events, canvas, plugins);
    expect(store.listCanvasItems("c1")).toMatchObject([
      { kind: "show", title: "Codex plan", html: "<p>hi</p>", status: "shown" },
      { kind: "plugin", plugin: "board", title: "Codex steps", data: { steps: ["first", "second"], done: 1 } },
    ]);
  });
});

describe("restoreCanvas", () => {
  const page = (id: string, conversationId = "gone"): CanvasItem => ({ id, conversationId, kind: "show", title: id, html: "<p></p>", status: "shown", createdAt: 1 });
  const question = (id: string, shownBefore: string[], status: CanvasItem["status"]): CanvasItem => ({
    id,
    conversationId: "gone",
    kind: "ask",
    title: "Which?",
    question: "Which?",
    options: [{ label: "One" }, { label: "Two" }],
    shownBefore,
    status,
    createdAt: 2,
  });
  const continued = { harness: "claude", sessionId: "s1", mode: "continue" } as const;

  async function setUp() {
    const { store, plugins } = await canvasPluginHost(FIXTURES);
    const hub = { publishToConversation: () => {}, isShown: () => false } as unknown as Hub;
    const canvas = new CanvasService(store, hub, { questionsChanged: () => {} } as unknown as ConversationService, { notify: () => {} } as unknown as SystemNotifications, ["http://127.0.0.1:4601"]);
    return { store, plugins, canvas };
  }

  test("a continued session gets its deleted canvas back as it was, a waiting question closed, the kept canvas is then forgotten, and its history is not read", async () => {
    const { store, plugins, canvas } = await setUp();
    store.saveDeletedCanvas("claude", "s1", [page("p1"), question("q1", ["p1"], "waiting")], 1);
    let historyRead = false;
    const readHistory = () => {
      historyRead = true;
      return stored(claudeCall("t1", "mcp__canvas__show", { title: "From history", html: "x" }, "Shown."));
    };
    await restoreCanvas("c1", continued, readHistory, store, canvas, plugins);
    expect(historyRead).toBe(false);
    expect(store.listCanvasItems("c1")).toMatchObject([
      { id: "p1", conversationId: "c1", kind: "show" },
      { id: "q1", conversationId: "c1", shownBefore: ["p1"], status: "cancelled" },
    ]);
    expect(store.deletedCanvas("claude", "s1")).toBeNull();
  });

  test("a fork gets a copy under new ids, its questions pointing at the copied pages, and the kept canvas stays", async () => {
    const { store, plugins, canvas } = await setUp();
    store.saveDeletedCanvas("claude", "s1", [page("p1"), question("q1", ["p1"], "answered")], 1);
    await restoreCanvas("c1", { ...continued, mode: "fork" }, () => [], store, canvas, plugins);
    const [copiedPage, copiedQuestion] = store.listCanvasItems("c1");
    expect(copiedPage!.id).not.toBe("p1");
    expect(copiedQuestion).toMatchObject({ status: "answered", shownBefore: [copiedPage!.id] });
    expect(store.deletedCanvas("claude", "s1")).toHaveLength(2);
  });

  test("a fork of a conversation still open copies that conversation's canvas", async () => {
    const { store, plugins, canvas } = await setUp();
    store.insertConversation({ ...store.findConversation("c1")!, id: "c2", acpSessionId: "s1" });
    store.saveCanvasItem(page("p1", "c2"));
    await restoreCanvas("c1", { ...continued, mode: "fork" }, () => [], store, canvas, plugins);
    expect(store.listCanvasItems("c1")).toMatchObject([{ kind: "show", title: "p1", conversationId: "c1" }]);
    expect(store.listCanvasItems("c2")).toMatchObject([{ id: "p1" }]);
  });

  test("never copies a live conversation's canvas from another workspace", async () => {
    const { store, plugins, canvas } = await setUp();
    store.insertWorkspace({ id: "w-other", name: "Other", path: "/tmp/other-workspace", defaultLaunch: { harness: "claude", profileId: null }, createdAt: 2 });
    store.insertConversation({ ...store.findConversation("c1")!, id: "c-other", workspaceId: "w-other", acpSessionId: "s1" });
    store.saveCanvasItem(page("other-workspace-page", "c-other"));
    await restoreCanvas("c1", { ...continued, mode: "fork" }, () => [], store, canvas, plugins);
    expect(store.listCanvasItems("c1")).toEqual([]);
  });

  test("a fork through a turn copies only what the canvas showed before the next turn began", async () => {
    const { store, plugins, canvas } = await setUp();
    store.insertConversation({ ...store.findConversation("c1")!, id: "c2", acpSessionId: "s1" });
    store.saveCanvasItem({ ...page("shown in the turn", "c2"), createdAt: 10 });
    store.saveCanvasItem({ ...page("shown in the next turn", "c2"), createdAt: 20 });
    await restoreCanvas("c1", { ...continued, mode: "fork", canvasShownBefore: 20 }, () => [], store, canvas, plugins);
    expect(store.listCanvasItems("c1")).toMatchObject([{ title: "shown in the turn" }]);
  });

  test("without a kept canvas, the canvas is rebuilt from the session's history", async () => {
    const { store, plugins, canvas } = await setUp();
    await restoreCanvas("c1", continued, () => stored(claudeCall("t1", "mcp__canvas__show", { title: "From history", html: "x" }, "Shown.")), store, canvas, plugins);
    expect(store.listCanvasItems("c1")).toMatchObject([{ kind: "show", title: "From history" }]);
  });
});

describe("deleted canvases", () => {
  test("are forgotten once older than Settings keep them, and kept forever when Settings say so", async () => {
    const { store } = await canvasPluginHost(FIXTURES);
    const day = 24 * 60 * 60 * 1000;
    store.saveDeletedCanvas("claude", "old", [], 0);
    store.saveDeletedCanvas("claude", "recent", [], 20 * day);
    store.setKeepDeletedCanvas("forever");
    store.forgetExpiredDeletedCanvases(40 * day);
    expect(store.deletedCanvas("claude", "old")).toEqual([]);
    store.setKeepDeletedCanvas("30-days");
    store.forgetExpiredDeletedCanvases(40 * day);
    expect(store.deletedCanvas("claude", "old")).toBeNull();
    expect(store.deletedCanvas("claude", "recent")).toEqual([]);
    store.setKeepDeletedCanvas("7-days");
    store.forgetExpiredDeletedCanvases(40 * day);
    expect(store.deletedCanvas("claude", "recent")).toBeNull();
  });
});
