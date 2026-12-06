import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hub } from "../host/hub.ts";
import { admittedFromPerson } from "../host/person-admission.ts";
import { RoomGifStore } from "../host/room-gifs.ts";
import { RoomService } from "../host/rooms.ts";
import { Store } from "../host/store.ts";
import type { ServerMessage } from "../shared/protocol.ts";
import { DEFAULT_PERMISSION_PRESET } from "../shared/room-permissions.ts";
import { editableBy, framedMessage, ROOM_MESSAGE_MOST_CHARACTERS, roomHistory, type RoomMessage } from "../shared/rooms.ts";

const SAMPLE_GIF = new Uint8Array([
  0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x04, 0x00, 0x04, 0x00, 0x80, 0x00, 0x00, 0xff, 0x00, 0x66, 0xff, 0xff, 0xff, 0x2c, 0x00, 0x00, 0x00, 0x00, 0x04, 0x00, 0x04, 0x00, 0x00, 0x02, 0x02, 0x44,
  0x01, 0x00, 0x3b,
]);

const dirs: string[] = [];
const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), "mirador-room-edit-"));
  dirs.push(dir);
  return dir;
};

const stores: Store[] = [];
const storeAt = (dbPath: string) => {
  const store = new Store(dbPath);
  stores.push(store);
  return store;
};

afterEach(() => {
  stores.splice(0).forEach((store) => store.close());
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function setupRoom() {
  const dir = tempDir();
  const dbPath = join(dir, "state.sqlite");
  const store = storeAt(dbPath);
  const published: ServerMessage[] = [];
  const hub = new Hub();
  hub.publishToRoom = (_roomId, message) => {
    published.push(message);
  };
  const workspace = {
    id: "ws-1",
    name: "Repo",
    path: dir,
    defaultLaunch: { harness: "opencode" as const, profileId: null },
    color: null,
    position: 0,
    groupId: null,
    newConversationsIn: "folder" as const,
    worktreeSetup: "",
    sandbox: { on: false, workFreely: false, network: "closed" as const, alsoReaches: [] },
    sandboxPlugins: [],
    sideChatAccess: null,
    createdAt: 1,
  };
  store.insertWorkspace(workspace);
  const ownerId = store.ownerId();
  store.setPersonProfile(ownerId, { name: "Ann", color: null });
  const memberId = "member-1";
  const guestId = "guest-1";
  store.insertPerson({ id: memberId, name: "Ben", color: null });
  store.insertPerson({ id: guestId, name: "Cara", color: null });

  const sessions = {
    startInRoom: () => {
      throw new Error("no agent expected");
    },
    send: async () => {},
    stop: async () => {},
    close: async () => {},
    restartForSetting: async () => {},
    setModel: async () => {},
    setEffort: async () => {},
    waitingPermissions: () => [],
    answerPermission: () => {},
  } as unknown as ConstructorParameters<typeof RoomService>[2];
  const notifications = {
    notify: () => {},
    roomTaskHeld: () => {},
    roomQuestion: () => {},
  } as unknown as ConstructorParameters<typeof RoomService>[3];

  const rooms = new RoomService(store, hub, sessions, notifications, dir);
  const roomGifs = new RoomGifStore(join(dir, "room-gifs"));
  rooms.withGifs(roomGifs);
  const room = rooms.create("Lounge", workspace.id, [], DEFAULT_PERMISSION_PRESET, {});
  rooms.setPersonRole(room.id, memberId, "member");
  rooms.setPersonRole(room.id, guestId, "guest");
  published.length = 0;

  return { dir, dbPath, store, rooms, room, ownerId, memberId, guestId, roomGifs, published };
}

describe("room message editing", () => {
  test("editableBy allows only human messages written by that person", () => {
    const base = { author: { personId: "p1" } as RoomMessage["author"] };
    expect(editableBy(base, "p1")).toBe(true);
    expect(editableBy(base, "p2")).toBe(false);
    expect(editableBy(base, null)).toBe(false);
    expect(editableBy({ author: { profileId: "agent-1" } }, "p1")).toBe(false);
    expect(editableBy({ ...base, workspaceEvent: { agentId: "a", agentName: "A", decision: "allowed" } }, "p1")).toBe(false);
    expect(editableBy({ ...base, agentEvent: { agentId: "a", agentName: "A", event: "removed" } }, "p1")).toBe(false);
    expect(editableBy({ ...base, fromPlugin: "Todo" }, "p1")).toBe(false);
  });

  test("edits own message in place, syncs to the room, recomputes mentions, preserves reactions/attachments, and survives reopen", async () => {
    const { dbPath, store, rooms, room, ownerId, memberId, guestId, roomGifs, published } = setupRoom();

    const original = rooms.write(room.id, ownerId, "Helo world", [], null);
    rooms.react(room.id, memberId, original.id, "👍");
    published.length = 0;

    // Unchanged text is a no-op (no editedAt, no broadcast).
    const unchanged = rooms.editMessage(room.id, ownerId, original.id, "  Helo world  ");
    expect(unchanged?.editedAt).toBeUndefined();
    expect(published).toHaveLength(0);

    // Editing updates text, sets editedAt, updates @mentions, keeps seq/at/reactions, and broadcasts room.message.
    const edited = rooms.editMessage(room.id, ownerId, original.id, "Hello @Ben!");
    expect(edited).toBeDefined();
    expect(edited?.id).toBe(original.id);
    expect(edited?.seq).toBe(original.seq);
    expect(edited?.at).toBe(original.at);
    expect(edited?.text).toBe("Hello @Ben!");
    expect(typeof edited?.editedAt).toBe("number");
    expect(edited?.mentions).toEqual([{ personId: memberId, written: "Ben" }]);
    expect(edited?.reactions?.map((r) => r.emoji)).toEqual(["👍"]);
    expect(published).toEqual([{ type: "room.message", message: edited!, threads: [] }]);

    // Member and guest can edit their own messages (and non-owner control chars are cleaned).
    const memberMsg = rooms.write(room.id, memberId, "Draft", [], null);
    const memberEdited = rooms.editMessage(room.id, memberId, memberMsg.id, "Clean\u0007 text");
    expect(memberEdited?.text).toBe("Clean text");
    expect(memberEdited?.editedAt).toBeDefined();

    const guestMsg = rooms.write(room.id, guestId, "Guest typo", [], null);
    const guestEdited = rooms.editMessage(room.id, guestId, guestMsg.id, "Guest fixed");
    expect(guestEdited?.text).toBe("Guest fixed");

    // GIF message can have its caption cleared to empty string.
    const savedGif = await roomGifs.save(room.id, SAMPLE_GIF, "party");
    const gifMsg = rooms.write(room.id, ownerId, "Look", [], null, { id: savedGif.id, title: "party" });
    const clearedCaption = rooms.editMessage(room.id, ownerId, gifMsg.id, "   ");
    expect(clearedCaption?.text).toBe("");
    expect(clearedCaption?.gif?.id).toBe(savedGif.id);
    expect(clearedCaption?.editedAt).toBeDefined();

    // Stored history persists across reopening SQLite, and framedMessage / roomHistory reflect the edit.
    const reopened = storeAt(dbPath);
    const reloaded = reopened.findRoomMessage(original.id);
    expect(reloaded?.text).toBe("Hello @Ben!");
    expect(reloaded?.editedAt).toBe(edited?.editedAt);
    expect(reloaded?.mentions).toEqual([{ personId: memberId, written: "Ben" }]);

    const framed = framedMessage(reloaded!, () => ({ role: "owner", name: "Ann" }));
    expect(framed).toContain("(edited)");
    expect(framed).toContain("> Hello @Ben!");
    const history = roomHistory([reloaded!], { search: "hello" }, () => ({ role: "owner", name: "Ann" }));
    expect(history).toContain("Hello @Ben!");
  });

  test("rejects editing another person's message, plugin messages, empty text-only edits, and over-limit edits", () => {
    const { rooms, room, ownerId, memberId } = setupRoom();
    const ownerMsg = rooms.write(room.id, ownerId, "Owner text", [], null);
    const memberMsg = rooms.write(room.id, memberId, "Member text", [], null);
    const pluginMsg = rooms.postFromPlugin(room.id, "Checklist", { text: "Plugin notice" });

    expect(() => rooms.editMessage(room.id, memberId, ownerMsg.id, "Hijacked")).toThrow(/own messages/i);
    expect(() => rooms.editMessage(room.id, ownerId, memberMsg.id, "Overwritten")).toThrow(/own messages/i);
    expect(() => rooms.editMessage(room.id, ownerId, pluginMsg.id, "Edited plugin")).toThrow(/own messages/i);
    expect(() => rooms.editMessage(room.id, ownerId, ownerMsg.id, "   ")).toThrow(/Write a message/i);
    expect(() => rooms.editMessage(room.id, ownerId, ownerMsg.id, "a".repeat(ROOM_MESSAGE_MOST_CHARACTERS + 1))).toThrow(/at most/i);

    // Unknown message id is safely ignored.
    expect(rooms.editMessage(room.id, ownerId, "does-not-exist", "Changed")).toBeUndefined();
  });

  test("person admission allows room members and guests to edit, while refusing non-members, read-only readers, and malformed payloads", () => {
    const member = { roleIn: (id: string) => (id === "r1" ? ("member" as const) : null), conversationBehind: () => null };
    const guest = { roleIn: (id: string) => (id === "r1" ? ("guest" as const) : null), conversationBehind: () => null };
    const reader = { roleIn: (id: string) => (id === "r1" ? ("member" as const) : null), conversationBehind: () => null, readsOnlyIn: (id: string) => id === "r1" };

    expect(admittedFromPerson({ type: "room.edit-message", roomId: "r1", messageId: "m1", text: "fixed" }, member)).toEqual({
      type: "room.edit-message",
      roomId: "r1",
      messageId: "m1",
      text: "fixed",
    });
    expect(admittedFromPerson({ type: "room.edit-message", roomId: "r1", messageId: "m1", text: "fixed" }, guest)).toEqual({
      type: "room.edit-message",
      roomId: "r1",
      messageId: "m1",
      text: "fixed",
    });
    expect(() => admittedFromPerson({ type: "room.edit-message", roomId: "r2", messageId: "m1", text: "fixed" }, member)).toThrow();
    expect(() => admittedFromPerson({ type: "room.edit-message", roomId: "r1", messageId: "m1", text: "fixed" }, reader)).toThrow();
    expect(() => admittedFromPerson({ type: "room.edit-message", roomId: "r1", messageId: "", text: "fixed" }, member)).toThrow();
    expect(() => admittedFromPerson({ type: "room.edit-message", roomId: "r1", messageId: "m1", text: 123 }, member)).toThrow();
  });
});
