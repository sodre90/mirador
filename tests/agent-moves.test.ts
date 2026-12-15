import { describe, expect, test } from "bun:test";
import { eventsToHandOver, handoverBrief, hasBegunSinceCleared, isHandoverBrief, staysOnItsAgent, withoutHandoverBrief } from "../shared/agent-moves.ts";
import { sessionHasRecord } from "../shared/conversation-begun.ts";
import { forkPointThrough } from "../shared/forks.ts";
import type { ConversationEvent, StoredEvent } from "../shared/model.ts";
import { englishNoticeText } from "../shared/notices.ts";
import { rewindPointBefore, whyNoRewindTo } from "../shared/reverts.ts";
import { conversationAsText } from "../shared/side-chats.ts";
import { buildTimeline } from "../shared/timeline.ts";

const userMessage = (text: string): ConversationEvent => ({ type: "user-message", text });
const said = (text: string, messageId = text): ConversationEvent => ({ type: "acp", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text }, messageId } });
const turnEnd: ConversationEvent = { type: "turn-end", stopReason: "end_turn" };
const movedToClaude: ConversationEvent = { type: "profile-changed", profileName: "Work", agent: "claude", handsOver: true, from: { profileId: "p1", profileName: "Gemini", harness: "antigravity" } };
const movedToAnotherFolder: ConversationEvent = { type: "profile-changed", profileName: "Claude B", freshSession: true, handsOver: true, from: { profileId: "p2", profileName: "Claude A", harness: "claude" } };
const resumeFailed: ConversationEvent = { type: "error", message: "Could not resume the previous agent session (Session not found); starting a fresh one.", problem: { code: "could-not-resume", cause: "Session not found" }, handsOver: true };
const stored = (...events: ConversationEvent[]): StoredEvent[] => events.map((event, index) => ({ seq: index + 1, at: (index + 1) * 10, event }));

const onAntigravity = [userMessage("plan the parser"), said("Here is the plan."), turnEnd];

describe("what the agent a conversation moved to still has to hear", () => {
  test("the conversation before the move, until that agent takes in a message", () => {
    const events = stored(...onAntigravity, movedToClaude, userMessage("go on"));
    expect(conversationAsText(eventsToHandOver(events)!)).toBe("User: plan the parser\n\nAssistant: Here is the plan.");
  });

  test("also across a move to another profile of the same agent that keeps sessions in another folder", () => {
    const events = stored(...onAntigravity, movedToAnotherFolder, userMessage("go on"));
    expect(conversationAsText(eventsToHandOver(events)!)).toBe("User: plan the parser\n\nAssistant: Here is the plan.");
    expect(eventsToHandOver(stored(...onAntigravity, movedToAnotherFolder, userMessage("go on"), said("On it.")))).toBeNull();
  });

  test("also after a resume that failed and opened a fresh session, since the last /clear", () => {
    const events = stored(...onAntigravity, resumeFailed, userMessage("go on"));
    expect(conversationAsText(eventsToHandOver(events)!)).toBe("User: plan the parser\n\nAssistant: Here is the plan.");
    expect(eventsToHandOver(stored(...onAntigravity, resumeFailed, userMessage("go on"), said("On it.")))).toBeNull();
    expect(eventsToHandOver(stored(...onAntigravity, resumeFailed, { type: "context-cleared" }))).toBeNull();
  });

  test("without the message going out with it, which a resume that failed as that message opened the session comes after", () => {
    const events = stored(...onAntigravity, userMessage("go on"), resumeFailed);
    const goOn = events[onAntigravity.length]!;
    expect(conversationAsText(eventsToHandOver(events, goOn.seq)!)).toBe("User: plan the parser\n\nAssistant: Here is the plan.");
    expect(eventsToHandOver(stored({ type: "context-cleared" }, userMessage("go on"), resumeFailed), 2)).toBeNull();
  });

  test("with a message that never reached the agent before the one going out", () => {
    const failedToStart: ConversationEvent = { type: "error", message: "Not signed in", endsTurn: true };
    const events = stored(...onAntigravity, userMessage("go on"), resumeFailed, failedToStart, userMessage("go on, please"));
    expect(conversationAsText(eventsToHandOver(events, events.at(-1)!.seq)!)).toBe("User: plan the parser\n\nAssistant: Here is the plan.\n\nUser: go on");
  });

  test("nothing once that agent answered, worked, or failed after the message reached it", () => {
    const tookIn: ConversationEvent[] = [
      said("On it."),
      turnEnd,
      { type: "acp", update: { sessionUpdate: "tool_call", toolCallId: "t1", title: "Read parser.ts" } },
      { type: "error", message: "Overloaded", continuable: true, endsTurn: true },
    ];
    tookIn.forEach((event) => expect(eventsToHandOver(stored(...onAntigravity, movedToClaude, userMessage("go on"), event))).toBeNull());
  });

  test("still owed when the first message after the move never reached the agent", () => {
    const failedToStart: ConversationEvent = { type: "error", message: "Not signed in", endsTurn: true };
    expect(eventsToHandOver(stored(...onAntigravity, movedToClaude, userMessage("go on"), failedToStart))).toHaveLength(onAntigravity.length);
  });

  test("nothing for a move before the conversation began, nor for a profile change on the same agent", () => {
    expect(eventsToHandOver(stored({ type: "profile-changed", profileName: "Work", agent: "claude" }, userMessage("hello")))).toBeNull();
    expect(eventsToHandOver(stored(...onAntigravity, { type: "profile-changed", profileName: "Other" }))).toBeNull();
    expect(eventsToHandOver(stored(...onAntigravity, { type: "profile-changed", profileName: "Other", freshSession: true }))).toBeNull();
  });

  test("only what came after the last /clear, and nothing at all once the context was cleared after the move", () => {
    const sinceCleared = stored(userMessage("old task"), said("old answer"), turnEnd, { type: "context-cleared" }, ...onAntigravity, movedToClaude);
    expect(conversationAsText(eventsToHandOver(sinceCleared)!)).toBe("User: plan the parser\n\nAssistant: Here is the plan.");
    expect(eventsToHandOver(stored(...onAntigravity, movedToClaude, { type: "context-cleared" }))).toBeNull();
  });

  test("a second move before the agent heard anything hands over everything before it", () => {
    const movedOnToCodex: ConversationEvent = { type: "profile-changed", profileName: "Codex", agent: "codex", handsOver: true };
    expect(conversationAsText(eventsToHandOver(stored(...onAntigravity, movedToClaude, movedOnToCodex))!)).toBe("User: plan the parser\n\nAssistant: Here is the plan.");
  });
});

test("only a conversation with something since its last /clear has anything to hand over", () => {
  expect(hasBegunSinceCleared(stored(...onAntigravity))).toBe(true);
  expect(hasBegunSinceCleared(stored(...onAntigravity, { type: "context-cleared" }))).toBe(false);
  expect(hasBegunSinceCleared(stored(...onAntigravity, { type: "context-cleared" }, userMessage("start over")))).toBe(true);
});

describe("the brief", () => {
  const brief = handoverBrief("User: plan the parser");
  const usersWordsIn = (...chunks: string[]) =>
    buildTimeline(stored(...chunks.map((text): ConversationEvent => ({ type: "acp", update: { sessionUpdate: "user_message_chunk", content: { type: "text", text } } })))).flatMap(
      (block) => (block.kind === "user" ? [block.text] : []),
    );

  test("holds the conversation", () => {
    expect(brief).toContain("<conversation>\nUser: plan the parser\n</conversation>");
  });

  test("names another coding agent on a move to one, another session on a folder change, and a session that could not be reopened otherwise", () => {
    expect(brief).toContain("from another session");
    expect(handoverBrief("User: hi", "another-agent")).toContain("from another coding agent");
    expect(handoverBrief("User: hi", "session-lost")).toContain("previous session could not be reopened");
  });

  test("is told apart from the user's words by how it begins, as pi's session name cut from it still is", () => {
    const piSessionName = Array.from(brief.replace(/\s+/gu, " ")).slice(0, 80).join("");
    expect(isHandoverBrief(piSessionName)).toBe(true);
    expect(isHandoverBrief("plan the parser")).toBe(false);
  });

  test("comes off the user's words of a message, and leaves any other message as it is", () => {
    expect(withoutHandoverBrief(`${brief}\n\ngo on`)).toBe("go on");
    expect(withoutHandoverBrief(brief)).toBe("");
    expect(withoutHandoverBrief("plan the parser")).toBe("plan the parser");
  });

  test("a replay of it, in a chunk of its own or with the user's words, is not shown as the user's", () => {
    expect(usersWordsIn(brief, "go on")).toEqual(["go on"]);
    expect(usersWordsIn(`${brief}\ngo on`)).toEqual(["go on"]);
  });
});

test("the notice of a move that hands over says so", () => {
  expect(englishNoticeText({ kind: "profile-changed", profileName: "Work", agent: "claude", handsOver: true })).toBe(
    "Now using Claude Code, with the profile “Work”. It gets the conversation so far as text.",
  );
  expect(englishNoticeText({ kind: "profile-changed", profileName: "Work", agent: "claude" })).toBe("Now using Claude Code, with the profile “Work”");
  expect(englishNoticeText({ kind: "profile-changed", profileName: "Other", handsOver: true })).toBe(
    "Now using the profile “Other”, in a fresh session that gets the conversation so far as text.",
  );
  expect(englishNoticeText({ kind: "profile-changed", profileName: "Other" })).toBe("Now using the profile “Other”");
});

test("side chats and conversations that work for a room stay on their agent", () => {
  expect(staysOnItsAgent({})).toBe(false);
  expect(staysOnItsAgent({ sideChatOf: "c1" })).toBe(true);
  expect(staysOnItsAgent({ roomId: "r1" })).toBe(true);
  expect(staysOnItsAgent({ broughtIntoRoom: true })).toBe(true);
  expect(staysOnItsAgent({ worksInRoomsWorkspace: true })).toBe(true);
});

describe("going back in a conversation that moved to another agent", () => {
  const twoTurnsOnAntigravity = [...onAntigravity, userMessage("write it"), said("Written."), turnEnd];
  const events = stored(...twoTurnsOnAntigravity, movedToClaude, userMessage("first on claude"), said("claude one"), turnEnd, userMessage("second on claude"), said("claude two"), turnEnd);
  const [firstOnAntigravity, , , secondOnAntigravity, , , , firstOnClaude, , , secondOnClaude] = events;

  test("a later turn from before the move can't be gone back to, and none can be forked through", () => {
    expect(whyNoRewindTo("claude", events, secondOnAntigravity!.seq)).toEqual({ code: "agent-moved-since" });
    expect(forkPointThrough("claude", events, secondOnAntigravity!.seq)).toEqual({ code: "agent-moved-since" });
    expect(forkPointThrough("claude", events, firstOnAntigravity!.seq)).toEqual({ code: "agent-moved-since" });
  });

  test("the turn the conversation began with goes back to a fresh session of the agent it runs on now", () => {
    expect(whyNoRewindTo("claude", events, firstOnAntigravity!.seq)).toBeUndefined();
    expect(rewindPointBefore(events, firstOnAntigravity!.seq)).toBeNull();
  });

  test("the first turn after it goes back to a fresh session, which hears the conversation before the move again", () => {
    expect(rewindPointBefore(events, firstOnClaude!.seq)).toBeNull();
    expect(whyNoRewindTo("claude", events, firstOnClaude!.seq)).toBeUndefined();
    expect(eventsToHandOver(events.filter(({ seq }) => seq < firstOnClaude!.seq))).toHaveLength(twoTurnsOnAntigravity.length);
  });

  test("later turns go back to the new agent's own marks", () => {
    expect(rewindPointBefore(events, secondOnClaude!.seq)).toBe("claude one");
    expect(forkPointThrough("claude", events, firstOnClaude!.seq)).toEqual({ messageId: "claude one", canvasBefore: secondOnClaude!.at });
  });

  test("the fresh session has nothing to resume or copy until the new agent worked in it", () => {
    expect(sessionHasRecord(stored(...onAntigravity, movedToClaude))).toBe(false);
    expect(sessionHasRecord(events)).toBe(true);
  });
});

describe("going back in a conversation that moved to another profile of its agent in another session folder", () => {
  const events = stored(
    userMessage("first"), said("msg_1"), turnEnd,
    userMessage("second"), said("msg_2"), turnEnd,
    movedToAnotherFolder,
    userMessage("third"), said("msg_3"), turnEnd,
    userMessage("fourth"), said("msg_4"), turnEnd,
  );
  const [first, , , second, , , , third, , , fourth] = events;

  test("a turn from before the move can't be gone back to nor forked through, as the fresh session never had it", () => {
    expect(whyNoRewindTo("claude", events, second!.seq)).toEqual({ code: "profile-moved-since" });
    expect(forkPointThrough("claude", events, second!.seq)).toEqual({ code: "profile-moved-since" });
    expect(forkPointThrough("claude", events, first!.seq)).toEqual({ code: "profile-moved-since" });
  });

  test("the turn the conversation began with goes back to a fresh session of the same agent", () => {
    expect(whyNoRewindTo("claude", events, first!.seq)).toBeUndefined();
    expect(rewindPointBefore(events, first!.seq)).toBeNull();
  });

  test("the first turn after the move goes back to a fresh session, which hears the conversation before the move again, and later ones to the marks made since", () => {
    expect(whyNoRewindTo("claude", events, third!.seq)).toBeUndefined();
    expect(rewindPointBefore(events, third!.seq)).toBeNull();
    expect(eventsToHandOver(events.filter(({ seq }) => seq < third!.seq))).toHaveLength(6);
    expect(whyNoRewindTo("claude", events, fourth!.seq)).toBeUndefined();
    expect(rewindPointBefore(events, fourth!.seq)).toBe("msg_3");
  });
});

describe("going back in a conversation whose session could not be resumed", () => {
  const events = stored(
    userMessage("first"), said("msg_1"), turnEnd,
    userMessage("second"), said("msg_2"), turnEnd,
    resumeFailed,
    userMessage("third"), said("msg_3"), turnEnd,
    userMessage("fourth"), said("msg_4"), turnEnd,
  );
  const [first, , , second, , , , third, , , fourth] = events;

  test("a turn from before the failed resume can't be gone back to nor forked through, as the fresh session never had it", () => {
    expect(whyNoRewindTo("claude", events, second!.seq)).toEqual({ code: "session-lost-since" });
    expect(forkPointThrough("claude", events, second!.seq)).toEqual({ code: "session-lost-since" });
    expect(forkPointThrough("claude", events, first!.seq)).toEqual({ code: "session-lost-since" });
  });

  test("the turn the conversation began with goes back to a fresh session", () => {
    expect(whyNoRewindTo("claude", events, first!.seq)).toBeUndefined();
    expect(rewindPointBefore(events, first!.seq)).toBeNull();
  });

  test("the first turn after the failed resume goes back to a fresh session, which hears the conversation before it again, and later ones to the marks made since", () => {
    expect(whyNoRewindTo("claude", events, third!.seq)).toBeUndefined();
    expect(rewindPointBefore(events, third!.seq)).toBeNull();
    expect(eventsToHandOver(events.filter(({ seq }) => seq < third!.seq))).toHaveLength(6);
    expect(whyNoRewindTo("claude", events, fourth!.seq)).toBeUndefined();
    expect(rewindPointBefore(events, fourth!.seq)).toBe("msg_3");
  });
});
