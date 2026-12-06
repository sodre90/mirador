import { describe, expect, test } from "bun:test";
import type { AskItem, CanvasItem, ConversationEvent, ShowItem } from "../shared/model.ts";
import type { ShareVisibility } from "../shared/shares.ts";
import { canvasItemWithAssetsAt, scrubbed, sharedCanvasItemSeen, sharedConversationText, sharedEventSeen, SharedStream, type Scrubbing } from "../host/shared-view.ts";
import { COALESCED_KEY } from "../shared/timeline.ts";

const HOME = "/Users/owner";
const WORKSPACE = "/Users/owner/prj/shop";
const PROFILE_SECRET = "hunter2-owners-proxy-pass";
const TOOL_CALL_ID = "toolu_01ABCdefGHIjklMNOpqrSTUvwx";
const IMAGE = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk";

const scrubbing: Scrubbing = {
  secrets: [PROFILE_SECRET, "true"],
  places: [
    { path: HOME, shownAs: "~" },
    { path: WORKSPACE, shownAs: "" },
  ],
};

const seenAt = (visibility: ShareVisibility, event: ConversationEvent) => sharedEventSeen({ seq: 7, at: 1, event }, visibility, scrubbing)?.event ?? null;

const acp = (update: Extract<ConversationEvent, { type: "acp" }>["update"]): ConversationEvent => ({ type: "acp", update });

const reply = (text: string) => acp({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } });

const BASH_CALL = acp({
  sessionUpdate: "tool_call",
  toolCallId: TOOL_CALL_ID,
  title: `curl -H "Authorization: Bearer abc.def" ${WORKSPACE}/api`,
  kind: "execute",
  status: "completed",
  rawInput: { command: `cat ${HOME}/.netrc` },
  rawOutput: { output: "machine api login owner password s3cret" },
  content: [{ type: "content", content: { type: "text", text: `wrote ${WORKSPACE}/host/main.ts with API_KEY=sk-live-123` } }],
  locations: [{ path: `${WORKSPACE}/host/main.ts`, line: 3 }],
  _meta: { claudeCode: { toolName: "Bash", toolResponse: { stdout: "the whole output" } } },
});

describe("text a shared conversation's readers read", () => {
  test("has the profiles' environment values masked, but not values as short as any word", () => {
    expect(scrubbed(`proxy password is ${PROFILE_SECRET}, verbose is true`, scrubbing)).toBe("proxy password is •••, verbose is true");
  });

  test("masks a longer known secret whole even when a shorter secret is part of it", () => {
    const nested: Scrubbing = { secrets: ["sharedkey", "sharedkey-extra-part"], places: [] };
    expect(scrubbed("token is sharedkey-extra-part and sharedkey", nested)).toBe("token is ••• and •••");
  });

  test("names the workspace's files relative to it, and the home folder as ~", () => {
    expect(scrubbed(`edited ${WORKSPACE}/host/main.ts and ${HOME}/.zshrc in ${WORKSPACE}`, scrubbing)).toBe("edited host/main.ts and ~/.zshrc in .");
  });

  test("shortens Windows paths written with either slash and URL-encoded folder names", () => {
    const win: Scrubbing = {
      secrets: [],
      places: [
        { path: "C:\\Users\\owner", shownAs: "~" },
        { path: "C:\\Users\\owner\\My Project", shownAs: "" },
      ],
    };
    expect(scrubbed("C:\\Users\\owner\\My Project\\src\\a.ts C:/Users/owner/My Project/src/b.ts C:/Users/owner/.env", win)).toBe("src\\a.ts src/b.ts ~/.env");
    const spaced: Scrubbing = { secrets: [], places: [{ path: "/Users/owner/My Project", shownAs: "" }] };
    expect(scrubbed("file:///Users/owner/My%20Project/app.ts", spaced)).toBe("file://app.ts");
  });

  test("leaves a folder alone whose name only starts with the workspace's", () => {
    expect(scrubbed(`${WORKSPACE}-old/notes.md`, scrubbing)).toBe("~/prj/shop-old/notes.md");
  });

  test("has bearer tokens, values named like secrets and long random strings masked", () => {
    expect(scrubbed("Authorization: Bearer eyJhbGciOi.abc", scrubbing)).toBe("Authorization: Bearer •••");
    expect(scrubbed("open http://127.0.0.1:4600/auth?token=f00dbabe", scrubbing)).toBe("open http://127.0.0.1:4600/auth?token=•••");
    expect(scrubbed("push ghp_1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c to origin", scrubbing)).toBe("push ••• to origin");
  });

  test("keeps an image it carries in itself whole", () => {
    expect(scrubbed(`<img src="data:image/png;base64,${IMAGE}"> key=${IMAGE}`, scrubbing)).toBe(`<img src="data:image/png;base64,${IMAGE}"> key=•••`);
  });

  test("masks any other data it carries, which may be a file's text", () => {
    expect(scrubbed(`<a href="data:text/plain;base64,${IMAGE}">.env</a>`, scrubbing)).toBe(`<a href="data:text/plain;base64,•••">.env</a>`);
  });
});

describe("a shared conversation's events, by how much of the agent's work its readers see", () => {
  const visibilities: ShareVisibility[] = ["replies", "steps", "everything"];

  test.each(visibilities)("at %s: prompts and replies, scrubbed", (visibility) => {
    expect(seenAt(visibility, { type: "user-message", text: `look at ${WORKSPACE}/README.md`, authorId: "person-1" })).toEqual({
      type: "user-message",
      text: "look at README.md",
      authorId: "person-1",
    });
    expect(seenAt(visibility, reply(`set API_KEY=sk-live-123 in ${HOME}/.env`))).toEqual(reply("set API_KEY=••• in ~/.env"));
  });

  test.each(visibilities)("at %s: never a request for permission, which readers can't answer", (visibility) => {
    expect(seenAt(visibility, { type: "permission", permissionId: "p1", toolCall: { toolCallId: TOOL_CALL_ID, title: "rm -rf build" }, options: [] })).toBeNull();
    expect(seenAt(visibility, { type: "permission-resolved", permissionId: "p1", optionId: "allow" })).toBeNull();
  });

  test.each(visibilities)("at %s: never what a person reading a room agent's work doesn't see, as the owner's ! commands", (visibility) => {
    expect(seenAt(visibility, { type: "user-command", commandId: "c1", command: "env" } as ConversationEvent)).toBeNull();
  });

  test("at replies: no steps, plans or thoughts", () => {
    expect(seenAt("replies", BASH_CALL)).toBeNull();
    expect(seenAt("replies", acp({ sessionUpdate: "plan", entries: [{ content: "Edit main.ts", priority: "medium", status: "pending" }] }))).toBeNull();
    expect(seenAt("replies", acp({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "the key is in .env" } }))).toBeNull();
  });

  test("at steps: each step by its title alone, scrubbed, with the tool's name and nothing it was given or gave back", () => {
    expect(seenAt("steps", BASH_CALL)).toEqual(
      acp({
        sessionUpdate: "tool_call",
        toolCallId: TOOL_CALL_ID,
        title: 'curl -H "Authorization: Bearer •••" api',
        kind: "execute",
        status: "completed",
        _meta: { claudeCode: { toolName: "Bash" } },
      }),
    );
    expect(seenAt("steps", acp({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "hmm" } }))).toBeNull();
  });

  test("at everything: the steps' contents too, scrubbed, but never their raw output or the agent's notes on them", () => {
    expect(seenAt("everything", BASH_CALL)).toEqual(
      acp({
        sessionUpdate: "tool_call",
        toolCallId: TOOL_CALL_ID,
        title: 'curl -H "Authorization: Bearer •••" api',
        kind: "execute",
        status: "completed",
        rawInput: { command: "cat ~/.netrc" },
        content: [{ type: "content", content: { type: "text", text: "wrote host/main.ts with API_KEY=•••" } }],
        locations: [{ path: "host/main.ts", line: 3 }],
        _meta: { claudeCode: { toolName: "Bash" } },
      }),
    );
  });

  test("at everything: every string a tool was given is scrubbed, whatever its name", () => {
    const call = acp({ sessionUpdate: "tool_call", toolCallId: TOOL_CALL_ID, title: "run", rawInput: { code: "API_KEY=sk-live-123", apiKeyId: "AKIAabcdefghij0123456789", type: `${HOME}/x` } });
    expect(seenAt("everything", call)).toEqual(
      acp({ sessionUpdate: "tool_call", toolCallId: TOOL_CALL_ID, title: "run", rawInput: { code: "API_KEY=•••", apiKeyId: "•••", type: "~/x" } }),
    );
  });

  test("a whole file embedded in a message only at everything, scrubbed; a link to one at every level", () => {
    const embedded = acp({ sessionUpdate: "agent_message_chunk", content: { type: "resource", resource: { uri: `file://${WORKSPACE}/.env`, text: "API_KEY=sk-live-123" } } });
    const linked = acp({ sessionUpdate: "agent_message_chunk", content: { type: "resource_link", uri: `file://${WORKSPACE}/.env`, name: ".env" } });
    expect(seenAt("replies", embedded)).toBeNull();
    expect(seenAt("steps", embedded)).toBeNull();
    expect(seenAt("everything", embedded)).toEqual(acp({ sessionUpdate: "agent_message_chunk", content: { type: "resource", resource: { uri: "file://.env", text: "API_KEY=•••" } } }));
    expect(seenAt("replies", linked)).toEqual(acp({ sessionUpdate: "agent_message_chunk", content: { type: "resource_link", uri: "file://.env", name: ".env" } }));
  });

  test("keeps what of the agent's notes lays the timeline out, and nothing a tool gave back", () => {
    const informational = acp({
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: "Compacting" },
      _meta: { claudeCode: { kind: "informational", toolResponse: { stdout: "secret" } }, [COALESCED_KEY]: { chunks: 3, firstSeq: 5, firstAt: 1 }, other: "x" },
    });
    expect(seenAt("replies", informational)).toEqual(
      acp({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Compacting" }, _meta: { claudeCode: { kind: "informational" }, [COALESCED_KEY]: { chunks: 3, firstSeq: 5, firstAt: 1 } } }),
    );
  });

  test("at everything: an image a reply carries stays whole", () => {
    const image = acp({ sessionUpdate: "agent_message_chunk", content: { type: "image", data: IMAGE, mimeType: "image/png" } });
    expect(seenAt("everything", image)).toEqual(image);
  });
});

describe("a shared conversation's pages and questions", () => {
  const page: CanvasItem = {
    id: "item-0123456789abcdef0123456789",
    conversationId: "conversation-1",
    kind: "show",
    title: `Plan for ${WORKSPACE}`,
    status: "shown",
    createdAt: 1,
    html: `<script>const rows = [{ key: "a", value: 3 }]; fetch("/x", { headers: { Authorization: "Bearer eyJhbGciOi.abc" } })</script><img src="data:image/png;base64,${IMAGE}">`,
    errorsForAgent: [`ReferenceError at ${WORKSPACE}/x.js`],
  };

  test("are scrubbed, their script's properties kept, and what only the agent hears of left out", () => {
    expect(sharedCanvasItemSeen(page, scrubbing)).toEqual({
      id: page.id,
      conversationId: "conversation-1",
      kind: "show",
      title: "Plan for .",
      status: "shown",
      createdAt: 1,
      html: `<script>const rows = [{ key: "a", value: 3 }]; fetch("/x", { headers: { Authorization: "Bearer •••" } })</script><img src="data:image/png;base64,${IMAGE}">`,
    } as CanvasItem);
  });

  test("never include a plugin's items, as a review's diff", () => {
    const review: CanvasItem = { id: "r1", conversationId: "conversation-1", kind: "plugin", plugin: "review", type: "review", icon: "", placement: "page", title: "Review", status: "shown", createdAt: 1, data: {} };
    expect(sharedCanvasItemSeen(review, scrubbing)).toBeNull();
  });
});

describe("a shared conversation streaming to a reader", () => {
  const chunk = (seq: number, text: string, sessionUpdate: "user_message_chunk" | "agent_message_chunk" | "agent_thought_chunk" = "agent_message_chunk") => ({
    seq,
    at: seq,
    event: acp({ sessionUpdate, content: { type: "text", text } }),
  });
  const turnEnd = (seq: number) => ({ seq, at: seq, event: { type: "turn-end", stopReason: "end_turn" } as ConversationEvent });
  const textOf = (event: ConversationEvent) => {
    if (event.type !== "acp" || (event.update.sessionUpdate !== "user_message_chunk" && event.update.sessionUpdate !== "agent_message_chunk" && event.update.sessionUpdate !== "agent_thought_chunk")) return event.type;
    return event.update.content.type === "text" ? event.update.content.text : event.update.content.type;
  };
  const textsOf = (events: { seq: number; event: ConversationEvent }[]) => events.map(({ seq, event }) => [seq, textOf(event)]);
  const stream = (visibility: ShareVisibility = "everything") => new SharedStream(visibility, () => scrubbing);

  test("masks a secret split between chunks, each too short to look like one", () => {
    const reader = stream();
    const got = [chunk(1, "set API_K"), chunk(2, "EY=sk-live-1"), chunk(3, "23abc and go\n"), turnEnd(4)].flatMap((event) => reader.next(event));
    expect(textsOf(got).map(([, text]) => text).join("")).toBe("set API_KEY=••• and go\nturn-end");
  });

  test("masks a known secret split between chunks", () => {
    const reader = stream();
    const got = [chunk(1, "pass is hunter2-own"), chunk(2, "ers-proxy-pass"), turnEnd(3)].flatMap((event) => reader.next(event));
    expect(textsOf(got)).toEqual([
      [2, "pass is •••"],
      [3, "turn-end"],
    ]);
  });

  test("lets a message out a whole line at a time, under numbers that keep rising", () => {
    const reader = stream();
    expect(textsOf(reader.next(chunk(1, "first li")))).toEqual([]);
    expect(textsOf(reader.next(chunk(2, "ne\nsecond")))).toEqual([[1, "first line\n"]]);
    expect(textsOf(reader.next(chunk(3, " line\nthi")))).toEqual([[2, "second line\n"]]);
    expect(textsOf(reader.next(turnEnd(4)))).toEqual([
      [3, "thi"],
      [4, "turn-end"],
    ]);
  });

  test("lets a chunk that ends a line out at once", () => {
    expect(textsOf(stream().next(chunk(1, "done\n")))).toEqual([[1, "done\n"]]);
  });

  test("lets a message out when the next one is of another kind", () => {
    const reader = stream();
    reader.next(chunk(1, "thinking", "agent_thought_chunk"));
    expect(textsOf(reader.next(chunk(2, "answer\n")))).toEqual([
      [1, "thinking"],
      [2, "answer\n"],
    ]);
  });

  test("lets a long line out to its last space, so it isn't held for ever", () => {
    const reader = stream();
    expect(reader.next(chunk(1, "word ".repeat(300)))).toEqual([]);
    expect(textsOf(reader.next(chunk(2, `${"word ".repeat(200)}tail`)))).toEqual([[1, "word ".repeat(500)]]);
    expect(textsOf(reader.next(turnEnd(3)))).toEqual([
      [2, "tail"],
      [3, "turn-end"],
    ]);
  });

  test("holds back the message still being written at the end of the history, and lets it out with its next words", () => {
    const reader = stream();
    const history = reader.history([{ seq: 1, at: 1, event: { type: "user-message", text: "hi" } }, chunk(5, "my API_K")]);
    expect(textsOf(history)).toEqual([[1, "user-message"]]);
    expect(textsOf(reader.next(chunk(6, "EY=sk-live-123 ok\n")))).toEqual([[5, "my API_KEY=••• ok\n"]]);
  });

  test("never streams what its visibility hides", () => {
    const reader = stream("replies");
    expect(reader.next(chunk(1, "secret plan\n", "agent_thought_chunk"))).toEqual([]);
    expect(textsOf(reader.next(chunk(2, "hello\n")))).toEqual([[2, "hello\n"]]);
  });

  test("holds a message's unfinished line across what the reader doesn't see, and masks a secret split around it", () => {
    const reader = stream("replies");
    const unseenStep = { seq: 2, at: 2, event: acp({ sessionUpdate: "tool_call_update", toolCallId: TOOL_CALL_ID, status: "completed" }) };
    const hiddenThought = chunk(3, "hmm", "agent_thought_chunk");
    const got = [chunk(1, "key sk-live-0123456789abcdef"), unseenStep, hiddenThought, chunk(4, "ABCDEF0123456789 done\n")].flatMap((event) => reader.next(event));
    expect(textsOf(got)).toEqual([[1, "key ••• done\n"]]);
  });

  const chunkOf = (seq: number, text: string, from: { messageId?: string; parentToolUseId?: string }) => ({
    seq,
    at: seq,
    event: acp({ sessionUpdate: "agent_message_chunk", content: { type: "text", text }, messageId: from.messageId, ...(from.parentToolUseId && { _meta: { claudeCode: { parentToolUseId: from.parentToolUseId } } }) }),
  });
  const messagesOf = (events: { seq: number; event: ConversationEvent }[]) =>
    events.map(({ seq, event }) => {
      if (event.type !== "acp" || event.update.sessionUpdate !== "agent_message_chunk") return [seq, event.type];
      const { messageId, _meta } = event.update;
      return [seq, textOf(event), messageId ?? null, (_meta?.claudeCode as { parentToolUseId?: string } | undefined)?.parentToolUseId ?? null];
    });

  test("masks a secret split around a step it doesn't show in a history whose parts the host joined already", () => {
    const joinedPart = (seq: number, text: string) => ({
      seq,
      at: seq,
      event: acp({ sessionUpdate: "agent_message_chunk", messageId: "m1", content: { type: "text", text }, _meta: { [COALESCED_KEY]: { chunks: 2, firstSeq: seq - 1, firstAt: seq - 1 } } }),
    });
    const unseenStep = { seq: 3, at: 3, event: acp({ sessionUpdate: "tool_call", toolCallId: TOOL_CALL_ID, title: "Read", status: "completed" }) };
    const history = stream("replies").history([joinedPart(2, "key sk-live-0123456789abcdef"), unseenStep, joinedPart(5, "ABCDEF0123456789 done\n"), turnEnd(6)]);
    expect(textsOf(history)).toEqual([
      [5, "key ••• done\n"],
      [6, "turn-end"],
    ]);
  });

  test("holds a message whose last part the history ends on before steps it doesn't show, and lets it out whole with its next words", () => {
    const reader = stream("replies");
    const unseenStep = { seq: 2, at: 2, event: acp({ sessionUpdate: "tool_call", toolCallId: TOOL_CALL_ID, title: "Read", status: "in_progress" }) };
    expect(reader.history([chunk(1, "key sk-live-0123456789abcdef"), unseenStep])).toEqual([]);
    expect(textsOf(reader.next(chunk(3, "ABCDEF0123456789 done\n")))).toEqual([[1, "key ••• done\n"]]);
  });

  test("joins the words of one message only, each going out under its own message", () => {
    const reader = stream();
    const got = [chunkOf(1, "first", { messageId: "m1" }), chunkOf(2, " second\n", { messageId: "m2" })].flatMap((event) => reader.next(event));
    expect(messagesOf(got)).toEqual([
      [1, "first", "m1", null],
      [2, " second\n", "m2", null],
    ]);
  });

  test("keeps a subagent's words apart from those of the agent that started it", () => {
    const reader = stream();
    const got = [chunkOf(1, "main says", {}), chunkOf(2, " sub says\n", { parentToolUseId: "toolu_task" })].flatMap((event) => reader.next(event));
    expect(messagesOf(got)).toEqual([
      [1, "main says", null, null],
      [2, " sub says\n", null, "toolu_task"],
    ]);
  });

  test("joins adjacent user_message_chunk events in shared history as the live view does and masks secrets split across them", () => {
    const first = chunk(1, "use sk-live-0123456789abcdef", "user_message_chunk");
    const second = chunk(2, "ABCDEF0123456789 please\n", "user_message_chunk");

    const fromHistory = stream("replies").history([first, second, turnEnd(3)]);
    expect(textsOf(fromHistory)).toEqual([
      [2, "use ••• please\n"],
      [3, "turn-end"],
    ]);

    const live = stream("replies");
    const fromLive = [first, second, turnEnd(3)].flatMap((event) => live.next(event));
    expect(textsOf(fromLive)).toEqual([
      [1, "use ••• please\n"],
      [3, "turn-end"],
    ]);

    expect(sharedConversationText([first, second, turnEnd(3)], "replies", scrubbing)).toContain("use ••• please");
    expect(sharedConversationText([first, second, turnEnd(3)], "replies", scrubbing)).not.toContain("sk-live-");
  });

  test("joins the message the history ended on, its chunks joined, with its next words as they stream", () => {
    const reader = stream();
    const joined = { ...chunkOf(5, "my API_K", { messageId: "m1" }), event: acp({ sessionUpdate: "agent_message_chunk", messageId: "m1", content: { type: "text", text: "my API_K" }, _meta: { [COALESCED_KEY]: { chunks: 3, firstSeq: 3, firstAt: 3 } } }) };
    expect(reader.history([joined])).toEqual([]);
    expect(messagesOf(reader.next(chunkOf(6, "EY=sk-live-123 ok\n", { messageId: "m1" })))).toEqual([[5, "my API_KEY=••• ok\n", "m1", null]]);
  });
});

test("a shared page's libraries at any of the owner's canvas origins load from the reader's, in the page and in every answer's HTML", () => {
  const owners = ["https://ann.example:4602", "http://127.0.0.1:4601"];
  const show = { id: "s", conversationId: "c", kind: "show", title: "Chart at http://127.0.0.1:4601", html: '<script src="http://127.0.0.1:4601/d3.min.js"></script>', createdAt: 1 } as ShowItem;
  expect(canvasItemWithAssetsAt(show, owners, "https://mirador.example/canvas-assets")).toEqual({ ...show, html: '<script src="https://mirador.example/canvas-assets/d3.min.js"></script>' });
  const ask = { id: "a", conversationId: "c", kind: "ask", question: "Which?", html: "<img src=https://ann.example:4602/media/x>", options: [{ label: "One", html: '<script src="http://127.0.0.1:4601/mermaid.min.js"></script>' }], createdAt: 1 } as AskItem;
  expect(canvasItemWithAssetsAt(ask, owners, "https://reader.example:4601")).toEqual({
    ...ask,
    html: "<img src=https://reader.example:4601/media/x>",
    options: [{ label: "One", html: '<script src="https://reader.example:4601/mermaid.min.js"></script>' }],
  });
  expect(canvasItemWithAssetsAt(show, owners, "")).toEqual(show);
});
