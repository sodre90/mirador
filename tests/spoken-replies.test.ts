import { describe, expect, test } from "bun:test";
import type { ConversationEvent, StoredEvent } from "../shared/model.ts";
import type { TimelineBlock } from "../shared/timeline.ts";
import { lastReply, spokenTurn } from "../shared/spoken-replies.ts";
import { endSpokenConversation, followSpokenConversation, lendMicrophone, spokenConversationIn } from "../web/spoken-conversation.ts";
import { quietWhileListening } from "../web/reply-player.ts";

const stored = (...events: ConversationEvent[]): StoredEvent[] => events.map((event, index) => ({ seq: index + 1, at: index, event }));
const asked: ConversationEvent = { type: "user-message", text: "Run the e2e tests." };
const ended: ConversationEvent = { type: "turn-end", stopReason: "end_turn" };
const answered: ConversationEvent = { type: "acp", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "All passed." } } };

describe("reading the reply to a dictated message", () => {
  test("waits for the turn the message started, which ends after it, and tells a turn stopped or failed apart", () => {
    const before = stored({ type: "user-message", text: "Earlier." }, answered, ended);
    expect(spokenTurn(before, 3), "the turn before the message ended before it was sent").toBe("going-on");
    expect(spokenTurn([...before, ...stored(ended).map((event) => ({ ...event, seq: 4 }))], 3), "a turn ending without the message is still the one before").toBe("going-on");
    const turn = (...events: ConversationEvent[]) => stored(...before.map(({ event }) => event), asked, answered, ...events);
    expect(spokenTurn(turn(), 3)).toBe("going-on");
    expect(spokenTurn(turn(ended), 3)).toBe("ended");
    expect(spokenTurn(turn(ended, { type: "context-cleared" }), 3), "events after the end don't hide it").toBe("ended");
    expect(spokenTurn(turn({ type: "turn-end", stopReason: "cancelled" }), 3)).toBe("stopped");
    expect(spokenTurn(turn({ type: "error", message: "Overloaded." }), 3)).toBe("stopped");
  });

  test("reads the turn's last reply, and none when the agent wrote nothing after the user's last message", () => {
    const block = (kind: "user" | "agent" | "thought", key: string): TimelineBlock => ({ kind, key, at: 0, text: key });
    expect(lastReply([block("user", "u1"), block("agent", "a1"), block("thought", "t1"), block("agent", "a2"), block("thought", "t2")])?.key).toBe("a2");
    expect(lastReply([block("user", "u1"), block("agent", "a1"), block("user", "u2"), block("thought", "t1")])).toBeNull();
    expect(lastReply([])).toBeNull();
  });
});

describe("keeping a spoken conversation going", () => {
  test("only the first composer that can listen again does, and one gone hears nothing", async () => {
    const heard: string[] = [];
    const microphone = (name: string, free: boolean) => ({ listen: () => (heard.push(name), free), stop: () => {}, send: () => {} });
    const busy = lendMicrophone("c1", microphone("busy", false));
    const free = lendMicrophone("c1", microphone("free", true));
    const later = lendMicrophone("c1", microphone("later", true));
    spokenConversationIn("c1").tap();
    await Bun.sleep(0);
    expect(heard).toEqual(["busy", "free"]);
    free();
    spokenConversationIn("c1").end();
    spokenConversationIn("c1").tap();
    await Bun.sleep(0);
    expect(heard.slice(2)).toEqual(["busy", "later"]);
    busy();
    later();
  });

  test("skips automatic reading in a spoken conversation if a microphone is already listening", async () => {
    const realFetch = globalThis.fetch;
    const fetched: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      fetched.push(String(input));
      return new Response(JSON.stringify({ sentences: ["Should not play."] }), { headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch;
    const release = quietWhileListening();
    try {
      spokenConversationIn("c-mic").sentFromTheMessageBox([]);
      followSpokenConversation(
        "c-mic",
        {
          events: stored(asked, answered, ended),
          timeline: [
            { kind: "user", key: "u1", at: 0, text: "Run the e2e tests." },
            { kind: "agent", key: "a1", at: 1, text: "All passed." },
          ],
          canvas: [],
          awaitingApproval: false,
        },
        "en:alloy",
      );
      await Bun.sleep(10);
      expect(fetched).toEqual([]);
      expect(spokenConversationIn("c-mic").phase).toBe("idle");
    } finally {
      release();
      endSpokenConversation("c-mic");
      globalThis.fetch = realFetch;
    }
  });
});
