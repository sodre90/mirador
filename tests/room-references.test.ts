import { describe, expect, test } from "bun:test";
import {
  buildRoomReferenceIndex,
  canonicalThreadSeq,
  resolveRoomReference,
  roomReferenceAt,
  searchRoomReferences,
  textAroundReferences,
  threadContextOfTimeline,
  threadForSeq,
  withReferenceAtCaret,
  withRoomReference,
  type RoomReferenceSuggestion,
} from "../shared/room-references.ts";
import { catchUpPrompt, framedMessage, roomHistory, type AuthorOf, type RoomMessage, type RoomThread, type RoomTimeline } from "../shared/rooms.ts";

const AT = Date.UTC(2026, 11, 1, 15, 0);

const msg = (seq: number, text: string, extras: Partial<RoomMessage> = {}): RoomMessage => ({
  id: `m${seq}`,
  roomId: "r1",
  seq,
  at: AT + seq * 60_000,
  author: { personId: "u1" },
  text,
  tags: [],
  threadId: null,
  ...extras,
});

const agentMsg = (seq: number, text: string, profileId: string, threadId: string, answers: string): RoomMessage =>
  msg(seq, text, { author: { profileId }, threadId, answers });

const thread = (id: string, messageId: string, profileId: string | null): RoomThread => ({
  id,
  roomId: "r1",
  messageId,
  profileId,
});

describe("textAroundReferences", () => {
  const existing = new Set([1, 12, 118, 160]);
  const threaded = new Set([12, 160]);
  const hasMessage = (seq: number) => existing.has(seq);
  const hasThread = (seq: number) => threaded.has(seq);

  test("splits #seq and thread #seq references while handling punctuation and Hungarian suffixes", () => {
    expect(textAroundReferences("Odaraktam a #118-ra, és nézd meg a thread #160-at is!", hasMessage, hasThread)).toEqual([
      { text: "Odaraktam a " },
      { text: "#118", reference: { kind: "message", seq: 118, text: "#118" } },
      { text: "-ra, és nézd meg a " },
      { text: "thread #160", reference: { kind: "thread", seq: 160, text: "thread #160" } },
      { text: "-at is!" },
    ]);

    expect(textAroundReferences("what is #118?! (#12) Thread#160", hasMessage, hasThread)).toEqual([
      { text: "what is " },
      { text: "#118", reference: { kind: "message", seq: 118, text: "#118" } },
      { text: "?! (" },
      { text: "#12", reference: { kind: "message", seq: 12, text: "#12" } },
      { text: ") " },
      { text: "Thread#160", reference: { kind: "thread", seq: 160, text: "Thread#160" } },
    ]);
  });

  test("ignores unknown numbers, zero, word-internal hashes, markdown double hashes, and URL fragments", () => {
    expect(textAroundReferences("foo#118 ##118 /#118 #0 #999 #118a rethread #160", hasMessage, hasThread)).toEqual([
      { text: "foo#118 ##118 /#118 #0 #999 #118a rethread #160" },
    ]);
  });

  test("falls back from thread #seq to a plain #seq message link when the message has no thread", () => {
    expect(textAroundReferences("see thread #118 please", hasMessage, hasThread)).toEqual([
      { text: "see thread " },
      { text: "#118", reference: { kind: "message", seq: 118, text: "#118" } },
      { text: " please" },
    ]);
  });
});

describe("room reference resolution and canonical thread numbers", () => {
  const timeline: RoomTimeline = {
    messages: [
      msg(1, "hello"),
      msg(2, "@Claude @Pi check this", { tags: ["claude", "pi"] }),
      agentMsg(3, "Claude checked", "claude", "t-claude", "m2"),
      agentMsg(4, "Pi checked", "pi", "t-pi", "m2"),
      msg(5, "follow-up for Claude", { threadId: "t-claude" }),
      msg(6, "human reply on #1", { threadId: "t-human" }),
    ],
    threads: [
      thread("t-claude", "m2", "claude"),
      thread("t-pi", "m2", "pi"),
      thread("t-human", "m1", null),
    ],
  };
  const index = buildRoomReferenceIndex(timeline);

  test("assigns the root seq to the first thread on a message and disambiguates additional threads by their first message", () => {
    expect(canonicalThreadSeq(timeline.threads[0]!, timeline.messages, timeline.threads)).toBe(2);
    expect(canonicalThreadSeq(timeline.threads[1]!, timeline.messages, timeline.threads)).toBe(4);
    expect(canonicalThreadSeq(timeline.threads[2]!, timeline.messages, timeline.threads)).toBe(1);
    expect(index.canonicalSeqByThreadId.get("t-claude")).toBe(2);
    expect(index.canonicalSeqByThreadId.get("t-pi")).toBe(4);
    expect(index.canonicalSeqByThreadId.get("t-human")).toBe(1);
  });

  test("resolves thread #seq to the exact thread for both roots and in-thread messages", () => {
    expect(threadForSeq(1, index)?.id).toBe("t-human");
    expect(threadForSeq(2, index)?.id).toBe("t-claude");
    expect(threadForSeq(3, index)?.id).toBe("t-claude");
    expect(threadForSeq(4, index)?.id).toBe("t-pi");
    expect(threadForSeq(5, index)?.id).toBe("t-claude");
    expect(threadForSeq(6, index)?.id).toBe("t-human");
    expect(threadForSeq(99, index)).toBeUndefined();
  });

  test("resolves message references including thread context for follow-ups", () => {
    const resolvedFollowUp = resolveRoomReference({ kind: "message", seq: 5 }, index);
    expect(resolvedFollowUp?.kind).toBe("message");
    expect(resolvedFollowUp?.message.id).toBe("m5");
    expect(resolvedFollowUp?.thread?.id).toBe("t-claude");

    const resolvedPiThread = resolveRoomReference({ kind: "thread", seq: 4 }, index);
    expect(resolvedPiThread?.kind).toBe("thread");
    expect(resolvedPiThread?.thread?.id).toBe("t-pi");
    expect(resolvedPiThread?.message.id).toBe("m4");
  });

  test("excludes room system events from #seq references", () => {
    const withEvents: RoomTimeline = {
      messages: [
        msg(1, "", { workspaceEvent: { agentId: "pi", agentName: "Pi (Mia)", decision: "allowed" } }),
        msg(2, "hello"),
        msg(3, "", { agentEvent: { event: "removed", agentId: "claude", agentName: "Claude", harness: "claude" } }),
      ],
      threads: [],
    };
    const eventIndex = buildRoomReferenceIndex(withEvents);

    expect(eventIndex.messagesBySeq.has(1)).toBe(false);
    expect(eventIndex.messagesBySeq.has(2)).toBe(true);
    expect(eventIndex.messagesBySeq.has(3)).toBe(false);
    expect(resolveRoomReference({ kind: "message", seq: 1 }, eventIndex)).toBeNull();
    expect(resolveRoomReference({ kind: "message", seq: 3 }, eventIndex)).toBeNull();
    expect(textAroundReferences("See #1, #2, and #3", (seq) => eventIndex.messagesBySeq.has(seq))).toEqual([
      { text: "See #1, " },
      { text: "#2", reference: { kind: "message", seq: 2, text: "#2" } },
      { text: ", and #3" },
    ]);
  });

  test("frames thread context in catch-ups and room_history and teaches agents the link syntax on introduction", () => {
    const authorOf: AuthorOf = (m) => ("profileId" in m.author ? { role: "agent", name: m.author.profileId } : { role: "owner", name: "Ann" });
    const ctxOf = threadContextOfTimeline(timeline);

    expect(framedMessage(timeline.messages[0]!, authorOf, undefined, ctxOf)).toBe("#1 [owner] Ann, 2026-12-01 15:01 UTC:\n> hello");
    expect(framedMessage(timeline.messages[2]!, authorOf, undefined, ctxOf)).toBe("#3 [agent] claude, 2026-12-01 15:03 UTC (in thread #2):\n> Claude checked");
    expect(framedMessage(timeline.messages[3]!, authorOf, undefined, ctxOf)).toBe("#4 [agent] pi, 2026-12-01 15:04 UTC (in thread #4, replying to #2):\n> Pi checked");
    expect(framedMessage(timeline.messages[4]!, authorOf, undefined, ctxOf)).toBe("#5 [owner] Ann, 2026-12-01 15:05 UTC (in thread #2):\n> follow-up for Claude");

    const replyToFollowUp = agentMsg(7, "Got it", "claude", "t-claude", "m5");
    const extended: RoomTimeline = { messages: [...timeline.messages, replyToFollowUp], threads: timeline.threads };
    expect(framedMessage(replyToFollowUp, authorOf, undefined, threadContextOfTimeline(extended))).toBe(
      "#7 [agent] claude, 2026-12-01 15:07 UTC (in thread #2, replying to #5):\n> Got it",
    );

    const prompt = catchUpPrompt({
      roomName: "Workshop",
      unseen: extended.messages,
      authorOf,
      threadContextOf: threadContextOfTimeline(extended),
      introducedAs: "Claude",
      otherAgents: ["Pi"],
    });
    expect(prompt).toContain("write #12 to link a message, or thread #12 to link directly to its thread");
    expect(prompt).toContain("#5 [owner] Ann, 2026-12-01 15:05 UTC (in thread #2):");

    const history = roomHistory(extended.messages, { limit: 5 }, authorOf, undefined, threadContextOfTimeline(extended));
    expect(history).toContain("#7 [agent] claude, 2026-12-01 15:07 UTC (in thread #2, replying to #5):");
  });
});

describe("composer # reference picker helpers", () => {
  test("detects # queries at the caret while ignoring markdown headings and word-internal hashes", () => {
    expect(roomReferenceAt("#", 1)).toEqual({ start: 0, query: "" });
    expect(roomReferenceAt("see #118", 8)).toEqual({ start: 4, query: "118" });
    expect(roomReferenceAt("(#emoji", 7)).toEqual({ start: 1, query: "emoji" });
    expect(roomReferenceAt("## heading", 2)).toBeNull();
    expect(roomReferenceAt("foo#118", 7)).toBeNull();
    expect(roomReferenceAt("# heading", 9)).toBeNull();
  });

  test("replaces #query cleanly and avoids duplicating a preceding 'thread '", () => {
    expect(withRoomReference("check #11", 9, "#118")).toEqual({ text: "check #118 ", caret: 11 });
    expect(withRoomReference("check (#11)", 10, "#118")).toEqual({ text: "check (#118)", caret: 11 });
    expect(withRoomReference("see thread #16", 14, "thread #160")).toEqual({ text: "see thread #160 ", caret: 16 });
  });

  test("inserts clicked references at the caret with clean surrounding spaces", () => {
    expect(withReferenceAtCaret("", 0, "#118")).toEqual({ text: "#118 ", caret: 5 });
    expect(withReferenceAtCaret("check", 5, "#118")).toEqual({ text: "check #118 ", caret: 11 });
    expect(withReferenceAtCaret("check ", 6, "thread #160")).toEqual({ text: "check thread #160 ", caret: 18 });
    expect(withReferenceAtCaret("()", 1, "#118")).toEqual({ text: "(#118)", caret: 5 });
  });

  test("ranks exact seq, threads, authors, and snippets in searchRoomReferences", () => {
    const candidates: RoomReferenceSuggestion[] = [
      { kind: "thread", seq: 160, token: "thread #160", label: "Claude", snippet: "add smileys to chat", threadId: "t1", messageCount: 6 },
      { kind: "message", seq: 161, token: "#161", label: "Claude", snippet: "Igen, két módon is" },
      { kind: "message", seq: 160, token: "#160", label: "sodre90", snippet: "can you add smileys to a chat message?" },
      { kind: "message", seq: 118, token: "#118", label: "sodre90", snippet: "emojikat is tenni :D" },
    ];

    expect(searchRoomReferences("", candidates).map((c) => c.token)).toEqual(["thread #160", "#161", "#160", "#118"]);
    expect(searchRoomReferences("160", candidates).map((c) => c.token)).toEqual(["#160", "thread #160"]);
    expect(searchRoomReferences("thread", candidates).map((c) => c.token)).toEqual(["thread #160"]);
    expect(searchRoomReferences("emojikat", candidates).map((c) => c.token)).toEqual(["#118"]);
  });
});
