import { describe, expect, test } from "bun:test";
import { connect } from "node:net";
import { inflateRawSync } from "node:zlib";
import type { SessionUpdate, ToolCallContent } from "@agentclientprotocol/sdk/unstable";
import { Hub, socketData, webSocketCompression, type BrowserSocket } from "../host/hub.ts";
import { imagesOf, lowDataEvent, lowDataEvents, lowDataHistoryMessage, pageEvent, wholeToolOutput } from "../host/low-data.ts";
import { Store } from "../host/store.ts";
import { canvasChangedSince, eventImagePath, isRawOutputOnHost, newestCanvasChange, rawOutputOnHost, shortenedOutputOf } from "../shared/low-data.ts";
import type { CanvasItem, StoredEvent } from "../shared/model.ts";
import type { ServerMessage } from "../shared/protocol.ts";
import { buildTimeline, type ToolBlock } from "../shared/timeline.ts";
import { lineDiff } from "../web/diff.ts";
import { shellCommandOf } from "../web/shell.ts";

const stored = (seq: number, update: SessionUpdate): StoredEvent => ({ seq, at: seq * 1000, event: { type: "acp", update } });
const screenshot = { type: "image", mimeType: "image/png", data: "iVBORw0KGgo=" } as const;
const text = (value: string): ToolCallContent => ({ type: "content", content: { type: "text", text: value } });
const numberedLines = (count: number) => Array.from({ length: count }, (_, index) => `line ${index + 1}`).join("\n");
const updateOf = ({ event }: StoredEvent) => (event.type === "acp" ? event.update : null) as Extract<SessionUpdate, { sessionUpdate: "tool_call_update" }>;

describe("lowDataEvent", () => {
  const read = stored(7, {
    sessionUpdate: "tool_call_update",
    toolCallId: "t1",
    status: "completed",
    content: [{ type: "content", content: screenshot }],
    rawOutput: [{ type: "image", source: { type: "base64", data: screenshot.data, media_type: "image/png" } }],
    _meta: { claudeCode: { toolName: "Read", toolResponse: { type: "image", file: { base64: screenshot.data } } } },
  });

  test("a screenshot a tool returned becomes a link to it on the host, and the copies of it go", () => {
    const lowData = updateOf(lowDataEvent("c1", read));
    expect(lowData.content).toEqual([{ type: "content", content: { type: "image", mimeType: "image/png", data: "", uri: "/conversations/c1/events/7/images/0" } }]);
    expect(lowData.rawOutput).toBeUndefined();
    expect(lowData._meta).toEqual({ claudeCode: { toolName: "Read" } });
    expect(JSON.stringify(lowData)).not.toContain(screenshot.data);
  });

  test("the link numbers the event's images as the host finds them to serve", () => {
    const twoImages = stored(3, { sessionUpdate: "tool_call_update", toolCallId: "t1", content: [text("two shots"), { type: "content", content: screenshot }, { type: "content", content: { ...screenshot, data: "R0lGOD==" } }] });
    const links = updateOf(lowDataEvent("c1", twoImages)).content!.flatMap((item) => (item.type === "content" && item.content.type === "image" ? [item.content.uri] : []));
    expect(links).toEqual([eventImagePath("c1", 3, 0), eventImagePath("c1", 3, 1)]);
    expect(imagesOf(twoImages).map(({ data }) => data)).toEqual([screenshot.data, "R0lGOD=="]);
  });

  test("long tool output keeps its first lines, marked with the event that holds all of it, and short output stays whole", () => {
    const bash = stored(12, { sessionUpdate: "tool_call_update", toolCallId: "t2", content: [text("List files"), text("```console\n" + numberedLines(500) + "\n```")] });
    const content = updateOf(lowDataEvent("c1", bash)).content!;
    expect(content[0]).toEqual(text("List files"));
    expect(shortenedOutputOf(content)).toEqual({ seq: 12 });
    expect(JSON.stringify(content).length).toBeLessThan(2_500);
    expect(shortenedOutputOf(updateOf(lowDataEvent("c1", stored(13, { sessionUpdate: "tool_call_update", toolCallId: "t3", content: [text(numberedLines(5))] }))).content!)).toBeNull();
  });

  test("a shortened command's output still reads as its first lines, without the fence around them", () => {
    const events = [
      stored(1, { sessionUpdate: "tool_call", toolCallId: "t2", title: "ls", kind: "execute", rawInput: { command: "ls", description: "List files" }, _meta: { claudeCode: { toolName: "Bash" } } }),
      stored(2, { sessionUpdate: "tool_call_update", toolCallId: "t2", status: "completed", content: [text("List files"), text("```console\n" + numberedLines(500) + "\n```")] }),
    ];
    const block = buildTimeline(events.map((event) => lowDataEvent("c1", event)))[0] as ToolBlock;
    expect(shellCommandOf(block).output).toBe(numberedLines(19));
  });

  test("the timeline still knows a subagent's tool, its parent and that it went to the background, and opencode's exit code stays", () => {
    const agent = stored(4, {
      sessionUpdate: "tool_call_update",
      toolCallId: "t4",
      status: "completed",
      _meta: { claudeCode: { toolName: "Agent", parentToolUseId: "t0", toolResponse: { isAsync: true, agentId: "a1", prompt: "a long brief" } } },
    });
    expect(updateOf(lowDataEvent("c1", agent))._meta).toEqual({ claudeCode: { toolName: "Agent", parentToolUseId: "t0", toolResponse: { isAsync: true } } });
    const opencode = stored(5, { sessionUpdate: "tool_call_update", toolCallId: "t5", rawOutput: { output: numberedLines(500), metadata: { exit: 2, output: "…" } } });
    expect(updateOf(lowDataEvent("c1", opencode)).rawOutput).toEqual({ metadata: { exit: 2 } });
  });

  test("the whole output of a shortened event comes back in full, with its images still links", () => {
    const long = "```console\n" + numberedLines(500) + "\n```";
    const event = stored(9, { sessionUpdate: "tool_call_update", toolCallId: "t6", content: [text(long), { type: "content", content: screenshot }] });
    expect(wholeToolOutput("c1", event)).toEqual([text(long), { type: "content", content: { type: "image", mimeType: "image/png", data: "", uri: "/conversations/c1/events/9/images/0" } }]);
  });

  test("events other than the agent's updates are left as they are", () => {
    const message: StoredEvent = { seq: 1, at: 1, event: { type: "user-message", text: "hi", imageIds: ["x.png"] } };
    expect(lowDataEvent("c1", message)).toBe(message);
  });

  test("an edit diff trims unchanged prefix and suffix lines while keeping three lines of context around the edit", () => {
    const lines = Array.from({ length: 100 }, (_, i) => `line ${i + 1}`);
    const after = [...lines.slice(0, 50), "line 51 edited", ...lines.slice(51)];
    const edit = stored(14, {
      sessionUpdate: "tool_call_update",
      toolCallId: "t7",
      status: "completed",
      content: [{ type: "diff", path: "big.ts", oldText: lines.join("\n"), newText: after.join("\n") }],
    });
    const diff = updateOf(lowDataEvent("c1", edit)).content![0] as Extract<ToolCallContent, { type: "diff" }>;
    expect(diff.oldText!.split("\n")).toEqual(["line 48", "line 49", "line 50", "line 51", "line 52", "line 53", "line 54"]);
    expect(diff.newText.split("\n")).toEqual(["line 48", "line 49", "line 50", "line 51 edited", "line 52", "line 53", "line 54"]);
    expect(lineDiff(diff.oldText, diff.newText).filter(({ kind }) => kind !== "same")).toEqual([
      { kind: "removed", text: "line 51" },
      { kind: "added", text: "line 51 edited" },
    ]);
  });

  test("an edit diff whose old and new text are identical keeps only the leading context lines as non-empty text", () => {
    const same = numberedLines(50);
    const edit = stored(15, {
      sessionUpdate: "tool_call_update",
      toolCallId: "t8",
      status: "completed",
      content: [{ type: "diff", path: "same.ts", oldText: same, newText: same }],
    });
    const diff = updateOf(lowDataEvent("c1", edit)).content![0] as Extract<ToolCallContent, { type: "diff" }>;
    expect(diff.oldText).toBe(numberedLines(3));
    expect(diff.newText).toBe(numberedLines(3));
    expect(lineDiff(diff.oldText, diff.newText).every(({ kind }) => kind === "same")).toBe(true);
  });

  test("lowDataEvents drops identical rawInput repeated on later updates of the same tool call, keeping the timeline identical", () => {
    const input = { command: "bun run test", description: "Run tests" };
    const events = [
      stored(1, { sessionUpdate: "tool_call", toolCallId: "t1", title: "Run tests", kind: "execute", status: "in_progress", rawInput: input }),
      stored(2, { sessionUpdate: "tool_call_update", toolCallId: "t1", status: "pending", rawInput: input }),
      stored(3, { sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed", rawInput: input, content: [text("ok")] }),
      stored(4, { sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed", rawInput: { ...input, changed: true } }),
    ];
    const reduced = lowDataEvents("c1", events);
    expect(updateOf(reduced[0]!).rawInput).toEqual(input);
    expect(updateOf(reduced[1]!).rawInput).toBeUndefined();
    expect(updateOf(reduced[2]!).rawInput).toBeUndefined();
    expect(updateOf(reduced[3]!).rawInput).toEqual({ ...input, changed: true });
    expect(buildTimeline(reduced)).toEqual(buildTimeline(events.map((e) => lowDataEvent("c1", e))));
  });
});

describe("lowDataHistoryMessage", () => {
  const openStore = () => {
    const store = new Store(":memory:");
    store.insertWorkspace({ id: "w1", name: "project", path: "/tmp/ws", defaultLaunch: { harness: "claude", profileId: null }, createdAt: 1 });
    store.insertConversation({
      id: "c1",
      workspaceId: "w1",
      harness: "claude",
      profileId: null,
      title: "Chat",
      titleSetByUser: false,
      acpSessionId: null,
      askMode: "wait",
      bypassPermissions: false,
      status: "idle",
      statusDetail: null,
      openInTerminal: null,
      contextUsage: null,
      queuedMessages: [],
      usageLimit: null,
      jobWaits: [],
      planUsageAlerts: [],
      asyncTasks: [],
      waitingFor: null,
      pendingRequest: null,
      lastWords: null,
      activity: null,
      configOptions: [],
      createdAt: 1,
      updatedAt: 1,
    });
    return { store, cid: "c1" };
  };

  test("a mid-turn reconnect coalesces missed chunks within the current turn and preserves repeat detection from prior chunks", () => {
    const { store, cid } = openStore();
    store.appendEvent(cid, { type: "user-message", text: "go" });
    store.appendEvent(cid, { type: "acp", update: { sessionUpdate: "agent_message_chunk", messageId: "m1", content: { type: "text", text: "Hel" } } });
    const afterSeq = store.appendEvent(cid, { type: "acp", update: { sessionUpdate: "agent_message_chunk", messageId: "m1", content: { type: "text", text: "lo" } } }).seq;
    for (const part of [" ", "wo", "rl", "d", "!"]) {
      store.appendEvent(cid, { type: "acp", update: { sessionUpdate: "agent_message_chunk", messageId: "m1", content: { type: "text", text: part } } });
    }
    store.appendEvent(cid, { type: "acp", update: { sessionUpdate: "agent_message_chunk", messageId: "m1", content: { type: "text", text: "Hello world!" } } });

    const prior = store.listEventsBetween(cid, 0, afterSeq + 1);
    const history = lowDataHistoryMessage(store, cid, [], { latestTurns: 5, afterSeq });
    expect(history.continuesAfter).toBe(afterSeq);
    // Five missed chunks coalesce into one event, plus the full-message repeat left unmerged for buildTimeline to drop.
    expect(history.events).toHaveLength(2);
    expect(buildTimeline([...prior, ...history.events])).toEqual(buildTimeline(store.listEventsFrom(cid, 0)));
  });

  test("a reconnect older than latestTurns sends only the latest turns afresh instead of every missed turn", () => {
    const { store, cid } = openStore();
    const turnSeqs: number[] = [];
    for (let turn = 1; turn <= 6; turn++) {
      turnSeqs.push(store.appendEvent(cid, { type: "user-message", text: `turn ${turn}` }).seq);
      store.appendEvent(cid, { type: "acp", update: { sessionUpdate: "agent_message_chunk", messageId: `m${turn}`, content: { type: "text", text: `reply ${turn}` } } });
    }
    const canvas: CanvasItem[] = [{ id: "p1", conversationId: cid, kind: "show", title: "Page", status: "shown", createdAt: 1, updatedAt: 10 }];

    // Reconnecting from turn 1 when 6 turns exist and latestTurns is 2 resets to the latest 2 turns (5 and 6).
    const stale = lowDataHistoryMessage(store, cid, canvas, { latestTurns: 2, afterSeq: turnSeqs[0], canvasChangedAfter: 999 });
    expect(stale.continuesAfter).toBeUndefined();
    expect(stale.hasEarlier).toBe(true);
    expect(stale.canvas).toEqual(canvas);
    expect(stale.events[0]!.seq).toBe(turnSeqs[4]);

    // Reconnecting from turn 5 (within the latest 2 turns) continues incrementally.
    const recent = lowDataHistoryMessage(store, cid, canvas, { latestTurns: 2, afterSeq: turnSeqs[4], canvasChangedAfter: 999 });
    expect(recent.continuesAfter).toBe(turnSeqs[4]);
    expect(recent.canvas).toEqual([]);
    expect(recent.events[0]!.seq).toBe(turnSeqs[4]! + 1);
  });
});

describe("pageEvent", () => {
  test("a page gets a tool's output once: its raw output and Claude Code's record of it stay on the host, with the exit code and the background mark sent along", () => {
    const bash = stored(3, {
      sessionUpdate: "tool_call_update",
      toolCallId: "t3",
      status: "completed",
      content: [text("total 0")],
      rawOutput: { output: "total 0", metadata: { exit: 1 } },
      _meta: { claudeCode: { toolName: "Bash", toolResponse: { stdout: "total 0", isAsync: true } } },
    });
    const update = updateOf(pageEvent(bash));
    expect(update.content).toEqual([text("total 0")]);
    expect(update.rawOutput).toEqual(rawOutputOnHost(1));
    expect(isRawOutputOnHost(update.rawOutput)).toBe(true);
    expect(update._meta).toEqual({ claudeCode: { toolName: "Bash", toolResponse: { isAsync: true } } });
    expect(JSON.stringify(update).match(/total 0/g)).toHaveLength(1);
  });

  test("a tool that reported no raw output, or an empty one, still has none, and other events stay as they are", () => {
    const without = stored(4, { sessionUpdate: "tool_call", toolCallId: "t4", title: "Read" });
    expect(updateOf(pageEvent(without))).toEqual(updateOf(without));
    expect(updateOf(pageEvent(stored(5, { sessionUpdate: "tool_call_update", toolCallId: "t4", rawOutput: null }))).rawOutput).toBeNull();
    expect(isRawOutputOnHost({ output: "x" })).toBe(false);
    const message: StoredEvent = { seq: 6, at: 6, event: { type: "user-message", text: "hi" } };
    expect(pageEvent(message)).toBe(message);
  });
});

describe("canvas changes", () => {
  const item = (id: string, updatedAt?: number): CanvasItem => ({ id, conversationId: "c1", kind: "show", title: id, status: "shown", createdAt: 1, updatedAt });
  const items = [item("before the change tracking"), item("seen", 10), item("same millisecond", 20), item("later", 30)];

  test("a reconnecting phone gets the items changed since the newest change it holds, again those of that same millisecond", () => {
    expect(canvasChangedSince(items, 20).map(({ id }) => id)).toEqual(["same millisecond", "later"]);
  });

  test("the newest change is the latest stamp among the items, and none when no item carries one", () => {
    expect(newestCanvasChange(items)).toBe(30);
    expect(newestCanvasChange([item("before the change tracking")])).toBeUndefined();
  });
});

describe("Hub.publishEvent", () => {
  function connect(hub: Hub, deviceId: string | null, subscription: "whole" | "low data") {
    const sent: { payload: string; compressed: boolean }[] = [];
    const socket = { data: socketData("page", { deviceId, personId: "owner", isOwner: true }), send: (payload: string, compressed: boolean) => sent.push({ payload, compressed }) } as unknown as BrowserSocket;
    socket.data.subscriptions.add("c1");
    if (subscription === "low data") socket.data.lowDataSubscriptions.add("c1");
    hub.add(socket);
    return sent;
  }

  test("a phone following in low data gets the event's low-data form, compressed; this machine's page gets its page form, uncompressed", () => {
    const hub = new Hub();
    const page = connect(hub, null, "whole");
    const phone = connect(hub, "phone", "low data");
    const event = stored(2, { sessionUpdate: "tool_call_update", toolCallId: "t1", content: [{ type: "content", content: screenshot }], rawOutput: { output: "shot" } });
    hub.publishEvent("c1", event);
    expect(page.map(({ compressed }) => compressed)).toEqual([false]);
    expect(JSON.parse(page[0]!.payload).event).toEqual(pageEvent(event));
    expect(phone.map(({ compressed }) => compressed)).toEqual([true]);
    expect(JSON.parse(phone[0]!.payload).event).toEqual(lowDataEvent("c1", event));
  });
});

describe("deflated messages", () => {
  function connect(readsDeflatedMessages: boolean) {
    const sent: { text: string; binary: boolean; compressed: boolean }[] = [];
    const socket = {
      data: socketData("page", { deviceId: "phone", personId: "owner", isOwner: true }, "", undefined, readsDeflatedMessages),
      send: (text: string, compressed: boolean) => sent.push({ text, binary: false, compressed }),
      sendBinary: (data: Buffer, compressed: boolean) => sent.push({ text: inflateRawSync(data).toString(), binary: true, compressed }),
    } as unknown as BrowserSocket;
    return { socket, sent };
  }
  const longHistory: ServerMessage = { type: "conversation.history", conversationId: "c1", events: [stored(1, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "é".repeat(20_000) } })], canvas: [] };
  const short: ServerMessage = { type: "conversation.deleted", conversationId: "c1" };

  test("a phone that reads them gets long messages deflated in binary frames, left alone by the socket's own compression, and short ones as text", () => {
    const { socket, sent } = connect(true);
    new Hub().send(socket, longHistory);
    new Hub().send(socket, short);
    expect(sent.map(({ binary, compressed }) => ({ binary, compressed }))).toEqual([
      { binary: true, compressed: false },
      { binary: false, compressed: true },
    ]);
    expect(sent.map(({ text }) => JSON.parse(text))).toEqual([longHistory, short]);
  });

  test("a client that didn't say it reads them gets long messages as text", () => {
    const { socket, sent } = connect(false);
    new Hub().send(socket, longHistory);
    expect(sent.map(({ binary }) => binary)).toEqual([false]);
  });
});

describe("webSocketCompression", () => {
  async function firstFrameSent(message: string) {
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (request, server) => (server.upgrade(request) ? undefined : new Response(null, { status: 400 })),
      websocket: { perMessageDeflate: webSocketCompression, open: (socket) => void socket.send(message, true), message() {} },
    });
    try {
      const received = await new Promise<Buffer>((resolve, reject) => {
        let bytes = Buffer.alloc(0);
        const client = connect(server.port!, "127.0.0.1", () =>
          client.write(
            "GET / HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n" +
              "Sec-WebSocket-Version: 13\r\nSec-WebSocket-Extensions: permessage-deflate\r\n\r\n",
          ),
        );
        client.on("error", reject);
        client.on("data", (chunk: Buffer) => {
          bytes = Buffer.concat([bytes, chunk]);
          const frameStart = bytes.indexOf("\r\n\r\n") + 4;
          if (frameStart >= 4 && bytes.length > frameStart + 2 && bytes.length >= frameStart + 2 + (bytes[frameStart + 1]! & 0x7f)) {
            client.destroy();
            resolve(bytes.subarray(frameStart));
          }
        });
      });
      return { compressed: (received[0]! & 0x40) !== 0, payload: received.subarray(2, 2 + (received[1]! & 0x7f)) };
    } finally {
      server.stop(true);
    }
  }

  test("a compressed message leaves its deflate stream open, as Android's OkHttp needs to read it", async () => {
    const message = JSON.stringify({ type: "small" });
    const { compressed, payload } = await firstFrameSent(message);
    expect(compressed).toBe(true);
    const finalBlock = (payload[0]! & 1) === 1;
    expect(finalBlock).toBe(false);
    expect(inflateRawSync(Buffer.concat([payload, Buffer.from([0, 0, 0xff, 0xff])]), { finishFlush: 2 }).toString()).toBe(message);
  });
});
