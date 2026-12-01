import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  detectRoomGif,
  extractGifFromHtml,
  isPrivateOrReservedIp,
  parseGiphyResults,
  parseKlipyResults,
  RoomGifService,
  RoomGifStore,
} from "../host/room-gifs.ts";
import { admittedFromPerson } from "../host/person-admission.ts";
import { personView } from "../host/person-view.ts";
import { RoomService } from "../host/rooms.ts";
import { Store } from "../host/store.ts";
import { Hub } from "../host/hub.ts";
import { DEFAULT_GIF_SEARCH_SETTING, isRoomGif, roomGifCaption, roomGifCommand } from "../shared/room-gifs.ts";
import { DEFAULT_PERMISSION_PRESET } from "../shared/room-permissions.ts";
import { framedMessage, roomHistory, type RoomMessage } from "../shared/rooms.ts";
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
});
