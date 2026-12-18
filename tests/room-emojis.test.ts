import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hub } from "../host/hub.ts";
import { detectRoomEmojiExtension, RoomEmojiStore } from "../host/room-emojis.ts";
import { RoomService } from "../host/rooms.ts";
import { Store } from "../host/store.ts";
import { MAX_REACTIONS_PER_MESSAGE_EMOJIS } from "../shared/emojis.ts";
import { HostProblemError } from "../shared/host-problems.ts";
import { ALL_OF_CLAUDE_SETUP } from "../shared/room-agent-setup.ts";
import { MAX_ROOM_EMOJI_BYTES } from "../shared/room-emojis.ts";
import { DEFAULT_PERMISSION_PRESET } from "../shared/room-permissions.ts";
import { askedInBroughtTask, broughtTaskPrompt, framedMessage, ROOM_REACT_TOOL, type RoomMessage } from "../shared/rooms.ts";
import { NO_SANDBOX } from "../shared/sandbox.ts";

const SAMPLE_PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
const SAMPLE_JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
const SAMPLE_GIF = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x04, 0x00, 0x04, 0x00, 0x80, 0x00]);
const SAMPLE_WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x10, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50]);

const tempDirs: string[] = [];
const makeTempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), "mirador-room-emojis-"));
  tempDirs.push(dir);
  return dir;
};

const stores: Store[] = [];
const storeIn = (dir: string) => {
  const store = new Store(join(dir, "state.sqlite"));
  stores.push(store);
  return store;
};

afterEach(() => {
  stores.splice(0).forEach((store) => store.close());
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

describe("RoomEmojiStore", () => {
  test("detects PNG, JPEG, GIF, and WebP and rejects non-images or oversized payloads", async () => {
    expect(detectRoomEmojiExtension(SAMPLE_PNG)).toBe("png");
    expect(detectRoomEmojiExtension(SAMPLE_JPEG)).toBe("jpg");
    expect(detectRoomEmojiExtension(SAMPLE_GIF)).toBe("gif");
    expect(detectRoomEmojiExtension(SAMPLE_WEBP)).toBe("webp");
    expect(detectRoomEmojiExtension(new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'/>"))).toBeNull();

    const dir = makeTempDir();
    const store = new RoomEmojiStore(dir);
    const roomId = "11111111-1111-4111-8111-111111111111";

    const id = await store.save(roomId, SAMPLE_PNG);
    expect(id.endsWith(".png")).toBe(true);
    expect(store.existsSync(roomId, id)).toBe(true);
    expect(await store.file(roomId, id).exists()).toBe(true);

    store.deleteFile(roomId, id);
    expect(store.existsSync(roomId, id)).toBe(false);

    await expect(store.save(roomId, new Uint8Array(MAX_ROOM_EMOJI_BYTES + 1))).rejects.toBeInstanceOf(HostProblemError);
    await expect(store.save(roomId, new TextEncoder().encode("plain text bytes here"))).rejects.toBeInstanceOf(HostProblemError);
  });
});

describe("room reactions and custom emojis in store and RoomService", () => {
  function setupRoom() {
    const dir = makeTempDir();
    const store = storeIn(dir);
    const hub = new Hub();
    const emojiStore = new RoomEmojiStore(join(dir, "room-emojis"));
    const ownerId = store.ownerId();
    store.setPersonProfile(ownerId, { name: "Ann", color: null });
    store.insertWorkspace({ id: "w1", name: "App", path: dir, defaultLaunch: { harness: "opencode", profileId: "p1" }, createdAt: 1 });
    store.saveProfile({
      id: "p1",
      name: "Builder",
      harness: "opencode",
      environment: "",
      prelaunch: "",
      model: null,
      mode: null,
      effort: null,
      bypassPermissions: false,
      askMode: "wait",
      color: null,
      pluginsOff: [],
      createdAt: 1,
    });
    store.insertPerson({ id: "mia", name: "Mia", color: null });
    const mia = { id: "mia" };

    const sent: unknown[] = [];
    const fakeHub = Object.assign(hub, {
      publishToRoom: (_roomId: string, msg: unknown) => sent.push(msg),
      broadcast: (msg: unknown) => sent.push(msg),
    });

    const sessions = {
      startInRoom: () => {
        throw new Error("unused");
      },
      send: async () => {},
      deleteWithAllItHolds: () => {},
      waitingPermissions: () => [],
      answerPermission: () => {},
      followRoomPreset: async () => {},
      followRoomAgentModel: async () => {},
      takeQueuedRoomPrompts: () => [],
      startAfreshInRoom: () => {},
    };
    const notifications = { notify: () => {}, roomTaskHeld: () => {} };
    const rooms = new RoomService(store, fakeHub, sessions, notifications, dir);
    rooms.withEmojis(emojiStore);

    const roomId = "22222222-2222-4222-8222-222222222222";
    store.insertRoom({
      id: roomId,
      name: "Lounge",
      workspaceId: "w1",
      agents: [{ profileId: "p1", conversationId: "c1", answering: null, model: null, effort: null, variables: {}, wholeHostEnvironment: false }],
      permissions: DEFAULT_PERMISSION_PRESET,
      people: [{ personId: mia.id, role: "member" }],
      peoplesTasksWait: false,
      claudeSetup: ALL_OF_CLAUDE_SETUP,
      agentsReadGuests: true,
      membersBringAgents: false,
      broughtAgentsFollowPermissions: false,
      sandbox: NO_SANDBOX,
      plugins: [],
      createdAt: 1,
    });
    store.insertConversation({
      id: "c1",
      workspaceId: "w1",
      harness: "opencode",
      profileId: "p1",
      title: "Lounge: Builder",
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
      roomId,
      createdAt: 1,
      updatedAt: 1,
    });
    const message = store.appendRoomMessage({
      id: "m1",
      roomId,
      at: 1000,
      author: { personId: ownerId },
      text: "Tests are green!",
      tags: [],
      threadId: null,
    });
    store.setRoomSeenThrough(roomId, "p1", message.seq);
    return { store, emojiStore, rooms, roomId, ownerId, mia, message, sent };
  }

  test("toggles human reactions, supports custom room emojis, enforces caps, and broadcasts updates", async () => {
    const { store, emojiStore, rooms, roomId, ownerId, mia, message, sent } = setupRoom();

    const customId = await emojiStore.save(roomId, SAMPLE_GIF);
    store.addRoomCustomEmoji(roomId, { id: customId, name: "party_parrot", createdBy: ownerId, createdAt: 10 });
    expect(store.findRoom(roomId)?.customEmojis).toHaveLength(1);

    rooms.react(roomId, ownerId, message.id, "🚀");
    rooms.react(roomId, mia.id, message.id, "🚀");
    rooms.react(roomId, mia.id, message.id, ":party_parrot:");

    let loaded = store.findRoomMessage(message.id)!;
    expect(loaded.reactions?.map((r) => [r.emoji, r.author])).toEqual([
      ["🚀", { personId: ownerId }],
      ["🚀", { personId: mia.id }],
      [":party_parrot:", { personId: mia.id }],
    ]);

    // Toggle off
    rooms.react(roomId, ownerId, message.id, "🚀");
    loaded = store.findRoomMessage(message.id)!;
    expect(loaded.reactions?.map((r) => [r.emoji, r.author])).toEqual([
      ["🚀", { personId: mia.id }],
      [":party_parrot:", { personId: mia.id }],
    ]);

    // Broadcasted room.reaction.changed
    expect(sent.some((m: any) => m.type === "room.reaction.changed" && m.messageId === message.id)).toBe(true);

    // Invalid reaction is rejected
    expect(() => rooms.react(roomId, ownerId, message.id, "not-an-emoji")).toThrow(HostProblemError);
    expect(() => rooms.react(roomId, ownerId, message.id, ":unknown_custom:")).toThrow(HostProblemError);

    // Enforce distinct emoji limit
    const extraEmojis = ["😀", "😂", "❤️", "🔥", "🎉", "👀", "👏", "🙌", "💯", "✨", "⭐", "🌟", "💡", "🛠️", "📦", "🎯", "🏆", "☕"];
    for (const glyph of extraEmojis) rooms.react(roomId, ownerId, message.id, glyph);
    expect(new Set(store.findRoomMessage(message.id)!.reactions!.map((r) => r.emoji)).size).toBe(MAX_REACTIONS_PER_MESSAGE_EMOJIS);
    expect(() => rooms.react(roomId, ownerId, message.id, "🍕")).toThrow(HostProblemError);
  });

  test("lets room agents react via room_react, resolve shortcodes, remove reactions, and see reactions in history", async () => {
    const { store, rooms, roomId, ownerId, message } = setupRoom();

    // Agent adds reaction using a shortcode
    expect(rooms.reactAsAgent("c1", message.seq, ":tada:", false)).toEqual({ ok: true, text: "Reacted to #1 with 🎉." });
    expect(rooms.reactAsAgent("c1", message.seq, "🎉", false)).toEqual({ ok: true, text: "You already reacted to #1 with 🎉." });

    // Owner also reacts
    rooms.react(roomId, ownerId, message.id, "👍");

    // Agent reads history and sees both reactions in the header
    const history = rooms.readBack("c1", {});
    expect(history).toContain("[reactions: 🎉 Builder; 👍 Ann]:");
    expect(history).toContain("> Tests are green!");

    // Agent removes its reaction
    expect(rooms.reactAsAgent("c1", message.seq, "🎉", true)).toEqual({ ok: true, text: "Removed 🎉 from #1." });
    expect(rooms.readBack("c1", {})).toContain("[reactions: 👍 Ann]:");

    // Unseen message is refused
    const unseen = store.appendRoomMessage({ id: "m2", roomId, at: 2000, author: { personId: ownerId }, text: "Future", tags: [], threadId: null });
    expect(rooms.reactAsAgent("c1", unseen.seq, "👀", false)).toEqual({ ok: false, text: "No message #2 you were sent exists in the room." });

    // Non-room conversation returns null
    expect(rooms.reactAsAgent("missing", 1, "👍", false)).toBeNull();
  });

  test("framedMessage puts reactions in the header without breaking askedInBroughtTask", () => {
    const msg: RoomMessage = {
      id: "m1",
      roomId: "r1",
      seq: 5,
      at: Date.UTC(2026, 11, 1, 12, 0),
      author: { personId: "owner" },
      text: "@Builder check this\n\nplease",
      tags: ["p1"],
      threadId: null,
      reactions: [{ emoji: "🚀", author: { personId: "mia" }, at: 2000 }],
    };
    const framed = framedMessage(msg, () => ({ role: "owner", name: "Ann" }), () => "Mia");
    expect(framed.split("\n")[0]).toBe("#5 [owner] Ann, 2026-12-01 12:00 UTC [reactions: 🚀 Mia]:");
    const wrapped = broughtTaskPrompt({ roomName: "Lounge", machineName: "Mac", by: { role: "owner", name: "Ann" }, text: framed, inRoomsWorkspace: false });
    expect(askedInBroughtTask(wrapped)).toBe("@Builder check this\n\nplease");
    expect(ROOM_REACT_TOOL).toBe("room_react");
  });
});
