import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BroughtAgents } from "../host/brought-agents.ts";
import { Hub } from "../host/hub.ts";
import { detectImageExtension, ImageStore } from "../host/images.ts";
import { admittedFromPerson } from "../host/person-admission.ts";
import { RoomImageStore } from "../host/room-images.ts";
import { RoomService } from "../host/rooms.ts";
import { Store } from "../host/store.ts";
import { DEFAULT_PERMISSION_PRESET } from "../shared/room-permissions.ts";
import type { Conversation, Launch, Profile } from "../shared/model.ts";
import { catchUpImageIds, framedMessage, roomMessageTextOrGif, type RoomMessage } from "../shared/rooms.ts";

const makeProfile = (id: string, name: string): Profile => ({
  id,
  name,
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

const makeConversation = (roomId: string | undefined, workspaceId: string, { harness, profileId }: Launch, title: string): Omit<Conversation, "position"> => ({
  id: crypto.randomUUID(),
  workspaceId,
  harness,
  profileId,
  title,
  titleSetByUser: true,
  acpSessionId: null,
  askMode: "next-message",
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
  ...(roomId && { roomId }),
  createdAt: 1,
  updatedAt: 1,
});

/** Minimal valid 1x1 PNG. */
const SAMPLE_PNG = Uint8Array.from(
  Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"),
);

/** Minimal JPEG header (12+ bytes). */
const SAMPLE_JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);

const dirs: string[] = [];
const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), "mirador-room-images-"));
  dirs.push(dir);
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
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe("room image store and helpers", () => {
  test("detects PNG and JPEG magic bytes and rejects non-images", () => {
    expect(detectImageExtension(SAMPLE_PNG)).toBe("png");
    expect(detectImageExtension(SAMPLE_JPEG)).toBe("jpg");
    expect(detectImageExtension(Buffer.from("<svg><script>alert(1)</script></svg>"))).toBeNull();
    expect(detectImageExtension(Buffer.from("plain text"))).toBeNull();
  });

  test("saves, serves, cleans unused, and deletes room images on disk", async () => {
    const dir = tempDir();
    const roomImages = new RoomImageStore(join(dir, "room-images"));
    const roomId = crypto.randomUUID();

    const keptId = await roomImages.save(roomId, "image/png", SAMPLE_PNG);
    const oldUnusedId = await roomImages.save(roomId, "image/jpeg", SAMPLE_JPEG);
    const freshUnusedId = await roomImages.save(roomId, "image/png", SAMPLE_PNG);

    expect(keptId.endsWith(".png")).toBe(true);
    expect(oldUnusedId.endsWith(".jpg")).toBe(true);
    expect(roomImages.existsSync(roomId, keptId)).toBe(true);
    await expect(roomImages.save(roomId, "image/png", Buffer.from("<html>not png</html>"))).rejects.toMatchObject({
      problem: { code: "image-type-unsupported" },
    });

    const oldTime = new Date(Date.now() - 48 * 60 * 60_000);
    utimesSync(roomImages.path(roomId, oldUnusedId)!, oldTime, oldTime);
    await roomImages.deleteUnused(() => new Set([keptId]), Date.now() - 24 * 60 * 60_000);

    expect(roomImages.existsSync(roomId, keptId)).toBe(true);
    expect(roomImages.existsSync(roomId, oldUnusedId)).toBe(false);
    expect(roomImages.existsSync(roomId, freshUnusedId)).toBe(true);

    roomImages.deleteRoom(roomId);
    expect(roomImages.existsSync(roomId, keptId)).toBe(false);
  });

  test("frames image-only messages with placeholders and caps catch-up image ids to the newest", () => {
    const msg: RoomMessage = {
      id: "m1",
      roomId: "r1",
      seq: 1,
      at: Date.UTC(2026, 10, 30, 12, 0),
      author: { personId: "p1" },
      text: "",
      tags: [],
      threadId: null,
      imageIds: ["00000000-0000-0000-0000-000000000001.png", "00000000-0000-0000-0000-000000000002.png"],
    };
    expect(roomMessageTextOrGif(msg)).toBe("[Image #1] [Image #2]");
    expect(framedMessage(msg, () => ({ role: "owner", name: "Ann" }))).toBe("#1 [owner] Ann, 2026-11-30 12:00 UTC:\n> [Image #1] [Image #2]");

    const many = Array.from({ length: 25 }, (_, i) => ({
      imageIds: [`00000000-0000-0000-0000-${String(i + 1).padStart(12, "0")}.png`],
    }));
    const collected = catchUpImageIds(many);
    expect(collected).toHaveLength(20);
    expect(collected[0]).toBe("00000000-0000-0000-0000-000000000006.png");
    expect(collected.at(-1)).toBe("00000000-0000-0000-0000-000000000025.png");
  });

  test("RoomService persists images, copies unseen catch-up images to tagged agents, discards only unused images, and cleans up on delete", async () => {
    const dir = tempDir();
    const store = storeIn(dir);
    const hub = new Hub();
    const roomImages = new RoomImageStore(join(dir, "room-images"));
    const conversationImages = new ImageStore(join(dir, "images"));
    const workspace = store.insertWorkspace({ id: crypto.randomUUID(), name: "repo", path: dir, defaultLaunch: { harness: "opencode", profileId: "p1" }, createdAt: Date.now() });
    const profile = makeProfile("p1", "Builder");
    store.saveProfile(profile);
    const sent: { conversationId: string; text: string; imageIds: string[] }[] = [];
    const rooms = new RoomService(
      store,
      hub,
      {
        startInRoom(roomId, workspaceId, launch, title) {
          return store.insertConversation(makeConversation(roomId, workspaceId, launch, title));
        },
        async send(conversationId, text, imageIds) {
          sent.push({ conversationId, text, imageIds });
        },
        deleteWithAllItHolds() {},
        waitingPermissions: () => [],
        answerPermission() {},
        async followRoomPreset() {},
        async followRoomAgentModel() {},
        takeQueuedRoomPrompts: () => [],
        startAfreshInRoom() {},
      },
      { notify() {}, roomTaskHeld() {} },
      dir,
    );
    rooms.withImages(roomImages, conversationImages);

    const ownerId = store.ownerId();
    const room = rooms.create("Design", workspace.id, [profile.id], DEFAULT_PERMISSION_PRESET);
    const firstId = await roomImages.save(room.id, "image/png", SAMPLE_PNG);
    const secondId = await roomImages.save(room.id, "image/png", SAMPLE_PNG);
    const unusedId = await roomImages.save(room.id, "image/png", SAMPLE_PNG);

    // Reject missing image id.
    expect(() =>
      rooms.write(room.id, ownerId, "[Image #1]", [], null, undefined, undefined, ["00000000-0000-0000-0000-000000000099.png"]),
    ).toThrow();

    // First message carries an image without tagging any agent.
    const m1 = rooms.write(room.id, ownerId, "Screenshot [Image #1]", [], null, undefined, undefined, [firstId]);
    expect(m1.imageIds).toEqual([firstId]);
    expect(store.findRoomMessage(m1.id)?.imageIds).toEqual([firstId]);

    // Second message carries another image and tags the agent -> agent gets BOTH unseen images copied into its conversation!
    rooms.write(room.id, ownerId, "@Builder compare with [Image #1]", [profile.id], null, undefined, undefined, [secondId]);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.imageIds).toEqual([firstId, secondId]);
    expect(await conversationImages.file(sent[0]!.conversationId, firstId).exists()).toBe(true);
    expect(await conversationImages.file(sent[0]!.conversationId, secondId).exists()).toBe(true);

    // Discarding a used image leaves it intact, while an unused image is deleted.
    rooms.discardImages(room.id, ownerId, [firstId, unusedId]);
    expect(roomImages.existsSync(room.id, firstId)).toBe(true);
    expect(roomImages.existsSync(room.id, unusedId)).toBe(false);

    // Deleting the room deletes its images directory.
    rooms.delete(room.id);
    expect(existsSync(join(dir, "room-images", room.id))).toBe(false);
  });

  test("person admission validates room.write imageIds and room.images.discard", () => {
    const roomId = crypto.randomUUID();
    const validId = `${crypto.randomUUID()}.png`;
    const person = { roleIn: (id: string) => (id === roomId ? ("member" as const) : null), conversationBehind: () => null };

    expect(() =>
      admittedFromPerson({ type: "room.write", roomId, text: "[Image #1]", tags: [], threadId: null, imageIds: [validId] }, person),
    ).not.toThrow();
    expect(() =>
      admittedFromPerson({ type: "room.write", roomId, text: "[Image #1]", tags: [], threadId: null, imageIds: ["../escape.png"] }, person),
    ).toThrow();
    expect(() =>
      admittedFromPerson({ type: "room.images.discard", roomId, imageIds: [validId] }, person),
    ).not.toThrow();
    expect(() =>
      admittedFromPerson({ type: "room.images.discard", roomId: crypto.randomUUID(), imageIds: [validId] }, person),
    ).toThrow();
  });

  test("BroughtAgents downloads room images from the remote host and passes them to the brought conversation", async () => {
    const dir = tempDir();
    const store = storeIn(dir);
    const conversationImages = new ImageStore(join(dir, "images"));
    const workspace = store.insertWorkspace({ id: crypto.randomUUID(), name: "repo", path: dir, defaultLaunch: { harness: "opencode", profileId: "p1" }, createdAt: Date.now() });
    const profile = makeProfile("p1", "Helper");
    store.saveProfile(profile);
    const machineId = crypto.randomUUID();
    const roomId = crypto.randomUUID();
    const agentId = crypto.randomUUID();
    const remoteImageId = `${crypto.randomUUID()}.png`;
    store.insertMachine({ id: machineId, name: "Ann's machine", origin: "https://ann.example", createdAt: Date.now() });
    store.insertBroughtAgentHere({
      id: crypto.randomUUID(),
      machineId,
      roomId,
      agentId,
      profileId: profile.id,
      workspaceId: workspace.id,
      othersTasks: "any-time",
      conversationId: null,
    });

    const sent: { conversationId: string; imageIds: string[] }[] = [];
    let resolved!: () => void;
    const done = new Promise<void>((resolve) => (resolved = resolve));
    const broughtAgents = new BroughtAgents(
      store,
      { broadcast() {} },
      { send: () => true },
      {
        createBroughtIntoRoom(workspaceId, launch, title) {
          return store.insertConversation(makeConversation(undefined, workspaceId, launch, title));
        },
        async send(conversationId, _text, imageIds) {
          sent.push({ conversationId, imageIds });
          resolved();
        },
        async cancel() {},
        heldTasksChanged() {},
        dropQueuedBroughtTasks() {},
        broughtTasksInHand: () => [],
      },
      { notify() {} },
      join(dir, "brought"),
    );

    const fetchedPaths: string[] = [];
    broughtAgents.readsRoomImagesWith(async (_machineId, path) => {
      fetchedPaths.push(path);
      return new Response(SAMPLE_PNG, { headers: { "Content-Type": "image/png" } });
    }, conversationImages);

    broughtAgents.heard(machineId, {
      type: "room.brought-task",
      personId: "p1",
      roomId,
      agentId,
      taskId: crypto.randomUUID(),
      text: "Check [Image #1]",
      imageIds: [remoteImageId],
      byName: "Ann",
      byRole: "owner",
      fromYou: false,
    });

    await done;
    expect(fetchedPaths).toEqual([`/rooms/${roomId}/images/${remoteImageId}`]);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.imageIds).toHaveLength(1);
    expect(await conversationImages.file(sent[0]!.conversationId, sent[0]!.imageIds[0]!).exists()).toBe(true);
  });
});
