import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  detectRoomGif,
  extractGifFirstFrame,
  extractGifFromHtml,
  extractWebpFirstFrame,
  gifBytesForAgent,
  isPrivateOrReservedIp,
  parseGiphyResults,
  parseKlipyResults,
  RoomGifService,
  RoomGifStore,
} from "../host/room-gifs.ts";
import { BroughtAgents } from "../host/brought-agents.ts";
import { ImageStore } from "../host/images.ts";
import { RoomImageStore } from "../host/room-images.ts";
import { admittedFromPerson } from "../host/person-admission.ts";
import { personView } from "../host/person-view.ts";
import { RoomService } from "../host/rooms.ts";
import { Store } from "../host/store.ts";
import { Hub } from "../host/hub.ts";
import type { Conversation, Launch, Profile } from "../shared/model.ts";
import { DEFAULT_GIF_SEARCH_SETTING, isRoomGif, roomGifCaption, roomGifCommand } from "../shared/room-gifs.ts";
import { DEFAULT_PERMISSION_PRESET } from "../shared/room-permissions.ts";
import { catchUpImageIds, framedMessage, roomHistory, type RoomMessage } from "../shared/rooms.ts";
import { snapshotMessage } from "./snapshot-message.ts";

/** Minimal valid 2x3 GIF89a image. */
function sampleGif(width = 2, height = 3): Uint8Array {
  const header = new Uint8Array([
    0x47, 0x49, 0x46, 0x38, 0x39, 0x61, // GIF89a
    width & 0xff, (width >> 8) & 0xff,
    height & 0xff, (height >> 8) & 0xff,
    0x80, 0x00, 0x00, // GCT flag
    0x00, 0x00, 0x00, 0xff, 0xff, 0xff, // 2 colors
    0x2c, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, // image descriptor
    0x02, 0x02, 0x44, 0x01, 0x00, // LZW data
    0x3b, // trailer
  ]);
  return header;
}

const dirs: string[] = [];
const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), "mirador-room-gifs-"));
  dirs.push(dir);
  return dir;
};

const servers: Bun.Server<unknown>[] = [];
afterEach(() => {
  while (servers.length) servers.pop()!.stop(true);
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe("room GIF helpers", () => {
  test("parses /gif commands with or without a query", () => {
    expect(roomGifCommand("/gif")).toEqual({ query: "" });
    expect(roomGifCommand("  /gif   happy cat  ")).toEqual({ query: "happy cat" });
    expect(roomGifCommand("/GIF party")).toEqual({ query: "party" });
    expect(roomGifCommand("hello /gif cat")).toBeNull();
    expect(roomGifCommand("/giphy cat")).toBeNull();
  });

  test("detects GIF and WebP headers and rejects other payloads", () => {
    expect(detectRoomGif(sampleGif(320, 240))).toEqual({ extension: "gif", width: 320, height: 240 });
    const webp = new Uint8Array(30);
    webp.set(Buffer.from("RIFF"));
    webp.set(Buffer.from("WEBP"), 8);
    webp.set(Buffer.from("VP8X"), 12);
    // width - 1 = 199 (0xc7), height - 1 = 99 (0x63)
    webp[24] = 199;
    webp[27] = 99;
    expect(detectRoomGif(webp)).toEqual({ extension: "webp", width: 200, height: 100 });
    expect(detectRoomGif(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]))).toBeNull();
    expect(detectRoomGif(Buffer.from("<html>not a gif</html>"))).toBeNull();
  });

  test("blocks private, loopback, link-local and multicast IPs while allowing public IPs", () => {
    for (const ip of ["127.0.0.1", "10.0.0.5", "172.16.0.1", "192.168.1.2", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "fe80::1", "fc00::1", "::ffff:127.0.0.1"]) {
      expect(isPrivateOrReservedIp(ip)).toBe(true);
    }
    for (const ip of ["8.8.8.8", "1.1.1.1", "93.184.216.34", "2606:4700:4700::1111"]) {
      expect(isPrivateOrReservedIp(ip)).toBe(false);
    }
  });

  test("extracts og:image and title from HTML share pages", () => {
    const html = `<html><head><meta property="og:title" content="Party Parrot &amp; Friends"><meta property="og:image" content="https://media.example.com/parrot.gif"></head></html>`;
    expect(extractGifFromHtml(html, "https://example.com/view/parrot")).toEqual({
      imageUrl: "https://media.example.com/parrot.gif",
      title: "Party Parrot & Friends",
    });
  });

  test("frames GIF messages for agents as captions with rounded brackets, and searches them in roomHistory", () => {
    const gifMessage: RoomMessage = {
      id: "m1",
      roomId: "r1",
      seq: 1,
      at: Date.UTC(2026, 10, 30, 12, 0),
      author: { personId: "p1" },
      text: "",
      tags: [],
      threadId: null,
      gif: { id: "00000000-0000-0000-0000-000000000001.gif", title: "[owner] celebrate", width: 200, height: 150 },
    };
    const framed = framedMessage(gifMessage, () => ({ role: "member", name: "Mia" }));
    expect(framed).toBe("#1 [member] Mia, 2026-11-30 12:00 UTC:\n> [GIF: (owner) celebrate]");
    expect(roomGifCaption(gifMessage.gif!, false)).toBe("[GIF: [owner] celebrate]");
    expect(roomHistory([gifMessage], { search: "celebrate" }, () => ({ role: "member", name: "Mia" }))).toContain("[GIF: (owner) celebrate]");
  });

  test("parses KLIPY v2, KLIPY v1, and GIPHY payloads", () => {
    const klipyV2 = parseKlipyResults({
      results: [
        {
          content_description: "Dance",
          media_formats: {
            tinygif: { url: "https://static.klipy.com/tiny.gif", dims: [180, 120] },
            gif: { url: "https://static.klipy.com/full.gif", dims: [360, 240], size: 500_000 },
          },
        },
      ],
      next: "cursor-2",
    });
    expect(klipyV2).toEqual({
      items: [{ title: "Dance", previewUrl: "https://static.klipy.com/tiny.gif", fullUrl: "https://static.klipy.com/full.gif", width: 180, height: 120 }],
      nextCursor: "cursor-2",
    });

    const klipyV1 = parseKlipyResults({
      data: {
        current_page: 1,
        has_next: true,
        data: [
          {
            title: "Wave",
            files: {
              sm: { gif: { url: "https://static.klipy.com/sm.gif", width: 160, height: 100 } },
              md: { gif: { url: "https://static.klipy.com/md.gif", width: 320, height: 200 } },
            },
          },
        ],
      },
    });
    expect(klipyV1).toEqual({
      items: [{ title: "Wave", previewUrl: "https://static.klipy.com/sm.gif", fullUrl: "https://static.klipy.com/md.gif", width: 160, height: 100 }],
      nextCursor: "2",
    });

    const giphy = parseGiphyResults({
      data: [
        {
          title: "Clap",
          images: {
            fixed_width: { url: "https://media.giphy.com/200w.gif", width: "200", height: "140" },
            original: { url: "https://media.giphy.com/orig.gif", width: "400", height: "280", size: "900000" },
          },
        },
        {
          title: "   ",
          alt_text: "Drummer nodding",
          images: {
            fixed_width: { url: "https://media.giphy.com/alt-200w.gif", width: "200", height: "140" },
            original: { url: "https://media.giphy.com/alt-orig.gif", width: "400", height: "280", size: "500000" },
          },
        },
      ],
      pagination: { count: 2, offset: 0, total_count: 10 },
    });
    expect(giphy).toEqual({
      items: [
        { title: "Clap", previewUrl: "https://media.giphy.com/200w.gif", fullUrl: "https://media.giphy.com/orig.gif", width: 200, height: 140 },
        { title: "Drummer nodding", previewUrl: "https://media.giphy.com/alt-200w.gif", fullUrl: "https://media.giphy.com/alt-orig.gif", width: 200, height: 140 },
      ],
      nextCursor: "2",
    });

    const klipyFallback = parseKlipyResults({
      results: [
        {
          content_description: "",
          title: "Whiplash tempo",
          media_formats: {
            tinygif: { url: "https://static.klipy.com/whiplash-tiny.gif", dims: [180, 120] },
            gif: { url: "https://static.klipy.com/whiplash.gif", dims: [360, 240], size: 500_000 },
          },
        },
      ],
    });
    expect(klipyFallback.items[0]?.title).toBe("Whiplash tempo");
  });
});

describe("RoomGifStore and RoomGifService", () => {
  test("saves, copies, serves and cleans up room GIFs on disk", async () => {
    const dir = tempDir();
    const gifs = new RoomGifStore(join(dir, "room-gifs"));
    const roomA = crypto.randomUUID();
    const roomB = crypto.randomUUID();

    const saved = await gifs.save(roomA, sampleGif(120, 80), "High five");
    expect(isRoomGif(saved)).toBe(true);
    expect(saved.width).toBe(120);
    expect(saved.height).toBe(80);
    expect(saved.title).toBe("High five");
    expect(gifs.existsSync(roomA, saved.id)).toBe(true);
    expect(gifs.existsSync(roomB, saved.id)).toBe(false);

    const copied = await gifs.copy(roomA, saved.id, roomB, saved.title, saved.width, saved.height);
    expect(copied.id).not.toBe(saved.id);
    expect(gifs.existsSync(roomB, copied.id)).toBe(true);

    const sameRoom = await gifs.copy(roomA, saved.id, roomA, saved.title, saved.width, saved.height);
    expect(sameRoom.id).toBe(saved.id);

    gifs.deleteRoom(roomA);
    expect(gifs.existsSync(roomA, saved.id)).toBe(false);
    expect(gifs.existsSync(roomB, copied.id)).toBe(true);
  });

  test("searches KLIPY and GIPHY unfiltered by default, proxies previews, and saves from search and URL", async () => {
    const dir = tempDir();
    const store = new Store(join(dir, "state.sqlite"));
    const gifs = new RoomGifStore(join(dir, "room-gifs"));
    const seenUrls: string[] = [];
    const gifBytes = sampleGif(160, 90);

    const fake = Bun.serve({
      port: 0,
      fetch(request) {
        const url = new URL(request.url);
        seenUrls.push(`${url.pathname}${url.search}`);
        if (url.pathname === "/v2/search") {
          return Response.json({
            results: [
              {
                content_description: "Spicy reaction",
                media_formats: {
                  tinygif: { url: `${url.origin}/media/tiny.gif`, dims: [160, 90] },
                  gif: { url: `${url.origin}/media/full.gif`, dims: [320, 180], size: gifBytes.byteLength },
                },
              },
            ],
          });
        }
        if (url.pathname === "/v1/gifs/search") {
          return Response.json({
            data: [
              {
                title: "Wild dance",
                images: {
                  fixed_width: { url: `${url.origin}/media/tiny.gif`, width: "160", height: "90" },
                  original: { url: `${url.origin}/media/full.gif`, width: "320", height: "180", size: String(gifBytes.byteLength) },
                },
              },
            ],
            pagination: { count: 1, offset: 0, total_count: 1 },
          });
        }
        if (url.pathname === "/media/tiny.gif" || url.pathname === "/media/full.gif") {
          return new Response(Buffer.from(gifBytes), { headers: { "Content-Type": "image/gif" } });
        }
        if (url.pathname === "/share/parrot") {
          return new Response(
            `<html><head><meta property="og:title" content="Parrot"><meta property="og:image" content="${url.origin}/media/full.gif"></head></html>`,
            { headers: { "Content-Type": "text/html" } },
          );
        }
        return new Response("not found", { status: 404 });
      },
    });
    servers.push(fake);

    const origin = `http://127.0.0.1:${fake.port}`;
    const service = new RoomGifService(gifs, store, {
      klipyApiUrl: origin,
      giphyApiUrl: origin,
      klipyApiKey: null,
      giphyApiKey: null,
      allowLoopbackGifUrls: true,
    });

    const roomId = crypto.randomUUID();
    expect(service.setting().ready).toBe(false);
    expect(service.setting().filter).toBe("unfiltered");

    const updatedKlipy = service.saveSetting({ provider: "klipy", filter: "unfiltered", klipyKey: "klipy-secret" });
    expect(updatedKlipy.ready).toBe(true);
    expect(updatedKlipy.klipyKeySet).toBe(true);

    const klipySearch = await service.search(roomId, "spicy");
    expect(seenUrls.at(-1)).toContain("/v2/search?");
    expect(seenUrls.at(-1)).toContain("contentfilter=off");
    expect(klipySearch.hits).toHaveLength(1);
    const token = klipySearch.hits[0]!.token;

    const preview = await service.preview(roomId, token);
    expect(preview?.mimeType).toBe("image/gif");

    const saved = await service.saveFromSearch(roomId, token);
    expect(saved.title).toBe("Spicy reaction");
    expect(gifs.existsSync(roomId, saved.id)).toBe(true);

    // Token is scoped to its room.
    expect(await service.preview(crypto.randomUUID(), token)).toBeNull();

    // Switching to GIPHY sends rating=r for unfiltered.
    service.saveSetting({ provider: "giphy", filter: "unfiltered", giphyKey: "giphy-secret" });
    const giphySearch = await service.search(roomId, "dance");
    expect(seenUrls.at(-1)).toContain("/v1/gifs/search?");
    expect(seenUrls.at(-1)).toContain("rating=r");
    expect(giphySearch.hits[0]?.title).toBe("Wild dance");

    // Fetching from a share HTML page extracts og:image and saves it.
    const fromShare = await service.saveFromUrl(roomId, `${origin}/share/parrot`);
    expect(fromShare.title).toBe("Parrot");
    expect(gifs.existsSync(roomId, fromShare.id)).toBe(true);

    // Without allowLoopbackGifUrls, loopback URLs are refused to prevent SSRF.
    const strictService = new RoomGifService(gifs, store, {
      klipyApiUrl: origin,
      giphyApiUrl: origin,
      klipyApiKey: null,
      giphyApiKey: null,
      allowLoopbackGifUrls: false,
    });
    await expect(strictService.saveFromUrl(roomId, `${origin}/media/full.gif`)).rejects.toThrow("public https://");
    store.close();
  });

  test("persists GIF messages, lists recent GIFs per room membership, and hides owner GIF keys from people", async () => {
    const dir = tempDir();
    const store = new Store(join(dir, "state.sqlite"));
    const hub = new Hub();
    const gifs = new RoomGifStore(join(dir, "room-gifs"));
    const workspaceId = crypto.randomUUID();
    store.insertWorkspace({ id: workspaceId, name: "App", path: dir, defaultLaunch: { harness: "opencode", profileId: "p1" }, createdAt: 1 });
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
    const rooms = new RoomService(store, hub, sessions, { notify: () => {}, roomTaskHeld: () => {} }, dir);
    rooms.withGifs(gifs);

    const room = rooms.create("Lounge", workspaceId, [], DEFAULT_PERMISSION_PRESET, {});
    const saved = await gifs.save(room.id, sampleGif(100, 100), "Cheers");
    const posted = rooms.write(room.id, store.ownerId(), "", [], null, saved);
    expect(posted.text).toBe("");
    expect(posted.gif).toEqual(saved);

    const reloaded = store.listRoomMessages(room.id);
    expect(reloaded[0]?.gif).toEqual(saved);
    expect(store.listRecentRoomGifs([room.id], "cheer")).toHaveLength(1);
    expect(store.listRecentRoomGifs([room.id], "nope")).toHaveLength(0);

    // Admission blocks settings.set-gif-search for non-owners and validates gif payloads on room.write.
    const person = { roleIn: (id: string) => (id === room.id ? ("guest" as const) : null), conversationBehind: () => null };
    expect(() =>
      admittedFromPerson({ type: "settings.set-gif-search", requestId: "r1", settings: { provider: "klipy", filter: "unfiltered", klipyKey: "x" } }, person),
    ).toThrow();
    expect(admittedFromPerson({ type: "room.write", roomId: room.id, text: "", tags: [], threadId: null, gif: saved }, person)).toBeDefined();
    expect(() =>
      admittedFromPerson({ type: "room.write", roomId: room.id, text: "", tags: [], threadId: null, gif: { id: "../evil.gif", title: "bad" } }, person),
    ).toThrow();

    // Person view exposes only `ready`, hiding provider/filter/key flags.
    const view = personView(store);
    const socket = {
      personId: "guest-1",
      isOwner: false,
      roomsShown: new Set<string>(),
      agentConversationsShown: new Map(),
      sawOpenApps: false,
      canvasAssetsOrigin: "",
      carriesAgents: false,
    } as never;
    const seen = view(
      snapshotMessage({
        gifSearch: { ...DEFAULT_GIF_SEARCH_SETTING, provider: "giphy", filter: "pg-13", giphyKeySet: true, ready: true },
      }),
      socket,
    );
    expect(seen[0]?.type).toBe("snapshot");
    if (seen[0]?.type === "snapshot") {
      expect(seen[0].gifSearch).toEqual({ ...DEFAULT_GIF_SEARCH_SETTING, ready: true });
    }

    // Deleting the room removes its GIF folder.
    rooms.delete(room.id);
    expect(gifs.existsSync(room.id, saved.id)).toBe(false);
    store.close();
  });

  test("extracts static first frame from animated GIF and WebP, and drops oversized payloads for agent prompts", () => {
    // 2-frame animated GIF with NETSCAPE2.0 application extension and GCE transparency on frame 1.
    const animatedGif = new Uint8Array([
      0x47, 0x49, 0x46, 0x38, 0x39, 0x61, // GIF89a
      0x04, 0x00, 0x05, 0x00, // 4x5
      0x80, 0x00, 0x00, // GCT flag (2 colors)
      0x00, 0x00, 0x00, 0xff, 0xff, 0xff, // GCT
      // NETSCAPE2.0 application extension
      0x21, 0xff, 0x0b, 0x4e, 0x45, 0x54, 0x53, 0x43, 0x41, 0x50, 0x45, 0x32, 0x2e, 0x30, 0x03, 0x01, 0x00, 0x00, 0x00,
      // GCE before frame 1: disposal=2 (0x08), transparent flag=1 (0x01), delay=10 (0x0a, 0x00), transparent index=1
      0x21, 0xf9, 0x04, 0x09, 0x0a, 0x00, 0x01, 0x00,
      // Frame 1
      0x2c, 0x00, 0x00, 0x00, 0x00, 0x04, 0x00, 0x05, 0x00, 0x00,
      0x02, 0x02, 0x44, 0x01, 0x00,
      // GCE + Frame 2
      0x21, 0xf9, 0x04, 0x09, 0x0a, 0x00, 0x01, 0x00,
      0x2c, 0x00, 0x00, 0x00, 0x00, 0x04, 0x00, 0x05, 0x00, 0x00,
      0x02, 0x05, 0x44, 0x01, 0x02, 0x03, 0x04, 0x00,
      0x3b,
    ]);

    const single = sampleGif(4, 5);
    expect(extractGifFirstFrame(single)).toBe(single);

    const extracted = extractGifFirstFrame(animatedGif)!;
    expect(extracted).not.toBeNull();
    expect(extracted.byteLength).toBeLessThan(animatedGif.byteLength);
    expect(detectRoomGif(extracted)).toEqual({ extension: "gif", width: 4, height: 5 });
    // Extracted frame is itself single-frame (idempotent) and keeps transparency while zeroing delay/disposal.
    expect(extractGifFirstFrame(extracted)).toBe(extracted);
    expect(extracted[19]).toBe(0x21);
    expect(extracted[20]).toBe(0xf9);
    expect(extracted[22]).toBe(0x01); // transparent flag kept, disposal bits cleared
    expect(extracted[23]).toBe(0x00); // delay lo cleared
    expect(extracted[24]).toBe(0x00); // delay hi cleared

    // Animated WebP (VP8X animation flag + ANMF carrying a VP8L chunk).
    const vp8lChunk = new Uint8Array([
      0x56, 0x50, 0x38, 0x4c, // "VP8L"
      0x0c, 0x00, 0x00, 0x00, // size = 12 (32-byte total static WebP)
      0x2f, 0x03, 0x40, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, // 4x6 VP8L signature
    ]);
    const anmfPayload = new Uint8Array(16 + vp8lChunk.byteLength);
    anmfPayload[6] = 3; // width - 1 = 3 -> 4
    anmfPayload[9] = 5; // height - 1 = 5 -> 6
    anmfPayload.set(vp8lChunk, 16);
    const anmfChunk = new Uint8Array(8 + anmfPayload.byteLength);
    anmfChunk.set([0x41, 0x4e, 0x4d, 0x46], 0); // "ANMF"
    new DataView(anmfChunk.buffer).setUint32(4, anmfPayload.byteLength, true);
    anmfChunk.set(anmfPayload, 8);
    const vp8xChunk = new Uint8Array([
      0x56, 0x50, 0x38, 0x58, // "VP8X"
      0x0a, 0x00, 0x00, 0x00,
      0x02, 0x00, 0x00, 0x00, // animation flag
      0x03, 0x00, 0x00, // width - 1
      0x05, 0x00, 0x00, // height - 1
    ]);
    const animatedWebp = new Uint8Array(12 + vp8xChunk.byteLength + anmfChunk.byteLength);
    animatedWebp.set([0x52, 0x49, 0x46, 0x46], 0);
    new DataView(animatedWebp.buffer).setUint32(4, 4 + vp8xChunk.byteLength + anmfChunk.byteLength, true);
    animatedWebp.set([0x57, 0x45, 0x42, 0x50], 8);
    animatedWebp.set(vp8xChunk, 12);
    animatedWebp.set(anmfChunk, 12 + vp8xChunk.byteLength);

    const staticWebp = extractWebpFirstFrame(animatedWebp)!;
    expect(staticWebp).not.toBeNull();
    expect(staticWebp.byteLength).toBeLessThan(animatedWebp.byteLength);
    expect(detectRoomGif(staticWebp)).toEqual({ extension: "webp", width: 4, height: 6 });

    // Oversized single frame is skipped gracefully instead of throwing.
    expect(gifBytesForAgent(single, 10)).toBeNull();
    expect(gifBytesForAgent(animatedGif, animatedGif.byteLength - 1)?.extension).toBe("gif");
  });

  test("attaches room GIFs to own and brought room agent prompts alongside pasted images", async () => {
    const dir = tempDir();
    const store = new Store(join(dir, "state.sqlite"));
    const hub = new Hub();
    const gifs = new RoomGifStore(join(dir, "room-gifs"));
    const roomImages = new RoomImageStore(join(dir, "room-images"));
    const conversationImages = new ImageStore(join(dir, "images"));
    const workspaceId = crypto.randomUUID();
    const profile: Profile = {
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
    };
    store.saveProfile(profile);
    store.insertWorkspace({ id: workspaceId, name: "App", path: dir, defaultLaunch: { harness: "opencode", profileId: "p1" }, createdAt: 1 });

    const sent: { conversationId: string; text: string; imageIds: string[] }[] = [];
    const makeConv = (roomId: string | undefined, wsId: string, launch: Launch, title: string): Conversation => ({
      id: crypto.randomUUID(),
      workspaceId: wsId,
      harness: launch.harness,
      profileId: launch.profileId,
      title,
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
      position: 0,
      createdAt: 1,
      updatedAt: 1,
      ...(roomId ? { roomId } : {}),
    });

    const rooms = new RoomService(
      store,
      hub,
      {
        startInRoom(roomId, wsId, launch, title) {
          return store.insertConversation(makeConv(roomId, wsId, launch, title));
        },
        async send(conversationId, text, imageIds) {
          sent.push({ conversationId, text, imageIds });
        },
        deleteWithAllItHolds: () => {},
        waitingPermissions: () => [],
        answerPermission: () => {},
        followRoomPreset: async () => {},
        followRoomAgentModel: async () => {},
        takeQueuedRoomPrompts: () => [],
        startAfreshInRoom: () => {},
      },
      { notify: () => {}, roomTaskHeld: () => {} },
      dir,
    );
    rooms.withGifs(gifs);
    rooms.withImages(roomImages, conversationImages);

    const room = rooms.create("Lounge", workspaceId, [profile.id], DEFAULT_PERMISSION_PRESET, {});
    // Save a 2-frame animated GIF so we verify frame extraction into conversationImages while keeping the room's animated GIF intact.
    const animatedGif = new Uint8Array([
      0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x02, 0x00, 0x03, 0x00, 0x80, 0x00, 0x00, 0x00, 0x00, 0x00, 0xff, 0xff, 0xff,
      0x2c, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0x02, 0x02, 0x44, 0x01, 0x00,
      0x2c, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0x02, 0x03, 0x44, 0x01, 0x02, 0x00,
      0x3b,
    ]);
    const savedGif = await gifs.save(room.id, animatedGif, "Happy cat");
    expect(catchUpImageIds([{ gif: savedGif }])).toEqual([savedGif.id]);

    rooms.write(room.id, store.ownerId(), "@Builder what is in this GIF?", [profile.id], null, savedGif);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.imageIds).toEqual([savedGif.id]);
    expect(sent[0]!.text).toContain("[GIF: Happy cat]");

    // Conversation holds extracted static first frame; room GIF store still keeps the full animated GIF.
    const convGifBytes = new Uint8Array(await conversationImages.file(sent[0]!.conversationId, savedGif.id).arrayBuffer());
    const roomGifBytes = new Uint8Array(await gifs.file(room.id, savedGif.id).arrayBuffer());
    expect(roomGifBytes.byteLength).toBe(animatedGif.byteLength);
    expect(convGifBytes.byteLength).toBeLessThan(animatedGif.byteLength);
    expect(detectRoomGif(convGifBytes)).toEqual({ extension: "gif", width: 2, height: 3 });

    // Brought agents fall back from /rooms/:roomId/images/:id to /rooms/:roomId/gifs/:id and extract frame 1.
    const machineId = crypto.randomUUID();
    const broughtAgentId = crypto.randomUUID();
    store.insertMachine({ id: machineId, name: "Host", origin: "https://host.example", createdAt: 1 });
    store.insertBroughtAgentHere({
      id: crypto.randomUUID(),
      machineId,
      roomId: room.id,
      agentId: broughtAgentId,
      profileId: profile.id,
      workspaceId,
      othersTasks: "any-time",
      conversationId: null,
    });
    const broughtSent: { conversationId: string; imageIds: string[] }[] = [];
    let finishBrought!: () => void;
    const broughtDone = new Promise<void>((resolve) => (finishBrought = resolve));
    const broughtAgents = new BroughtAgents(
      store,
      { broadcast() {} },
      { send: () => true },
      {
        createBroughtIntoRoom(wsId, launch, title) {
          return store.insertConversation(makeConv(undefined, wsId, launch, title));
        },
        async send(conversationId, _text, imageIds) {
          broughtSent.push({ conversationId, imageIds });
          finishBrought();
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
    broughtAgents.readsRoomImagesWith(async (_mId, path) => {
      fetchedPaths.push(path);
      if (path.includes("/gifs/")) return new Response(animatedGif, { headers: { "Content-Type": "image/gif" } });
      return new Response("not found", { status: 404 });
    }, conversationImages);

    broughtAgents.heard(machineId, {
      type: "room.brought-task",
      personId: "p1",
      roomId: room.id,
      agentId: broughtAgentId,
      taskId: crypto.randomUUID(),
      text: "[GIF: Happy cat]",
      imageIds: [savedGif.id],
      byName: "Ann",
      byRole: "owner",
      fromYou: true,
    });
    await broughtDone;
    expect(fetchedPaths).toEqual([`/rooms/${room.id}/images/${savedGif.id}`, `/rooms/${room.id}/gifs/${savedGif.id}`]);
    expect(broughtSent).toHaveLength(1);
    expect(broughtSent[0]!.imageIds).toHaveLength(1);
    const broughtGifBytes = new Uint8Array(await conversationImages.file(broughtSent[0]!.conversationId, broughtSent[0]!.imageIds[0]!).arrayBuffer());
    expect(broughtGifBytes.byteLength).toBeLessThan(animatedGif.byteLength);
    expect(detectRoomGif(broughtGifBytes)).toEqual({ extension: "gif", width: 2, height: 3 });

    store.close();
  });
});
