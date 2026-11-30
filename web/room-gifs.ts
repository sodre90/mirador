import {
  roomGifUrl,
  type GifContentFilter,
  type GifProvider,
  type RecentRoomGif,
  type RoomGif,
  type RoomGifHit,
} from "../shared/room-gifs.ts";
import { besideThePage } from "./connection.ts";
import { refusalText } from "./host-error.ts";

export interface GifSearchResponse {
  hits: RoomGifHit[];
  nextCursor: string | null;
  provider: GifProvider;
  filter: GifContentFilter;
}

export const roomGifAddress = (roomId: string, gifId: string) => besideThePage(roomGifUrl(roomId, gifId)).toString();

export const roomGifPreviewAddress = (previewUrl: string) => besideThePage(previewUrl).toString();

/** GIF files dragged or pasted into a room composer; non-GIF files are left alone. */
export const gifFilesIn = (transfer: DataTransfer | null) =>
  [...(transfer?.files ?? [])].filter((file) => file.type === "image/gif" || file.name.toLowerCase().endsWith(".gif"));

const titleFromFile = (file: File) => file.name.replace(/\.(gif|webp)$/i, "").replace(/[-_]+/g, " ").trim();

export async function uploadRoomGif(roomId: string, file: File): Promise<RoomGif> {
  const title = titleFromFile(file);
  const response = await fetch(besideThePage(`rooms/${roomId}/gifs`), {
    method: "POST",
    headers: {
      "Content-Type": file.type || "image/gif",
      ...(title && { "X-Gif-Title": encodeURIComponent(title) }),
    },
    body: file,
  });
  if (!response.ok) throw new Error(await refusalText(response, String(response.status)));
  return ((await response.json()) as { gif: RoomGif }).gif;
}

export async function searchRoomGifs(roomId: string, query: string, cursor?: string, signal?: AbortSignal): Promise<GifSearchResponse> {
  const params = new URLSearchParams();
  if (query.trim()) params.set("q", query.trim());
  if (cursor) params.set("cursor", cursor);
  const search = params.toString();
  const response = await fetch(besideThePage(`rooms/${roomId}/gif-search${search ? `?${search}` : ""}`), { signal });
  if (!response.ok) throw new Error(await refusalText(response, String(response.status)));
  return (await response.json()) as GifSearchResponse;
}

export async function pickSearchGif(roomId: string, token: string): Promise<RoomGif> {
  const response = await fetch(besideThePage(`rooms/${roomId}/gifs/from-search`), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token }),
  });
  if (!response.ok) throw new Error(await refusalText(response, String(response.status)));
  return ((await response.json()) as { gif: RoomGif }).gif;
}

export async function fetchRoomGifFromUrl(roomId: string, url: string): Promise<RoomGif> {
  const response = await fetch(besideThePage(`rooms/${roomId}/gifs/from-url`), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url }),
  });
  if (!response.ok) throw new Error(await refusalText(response, String(response.status)));
  return ((await response.json()) as { gif: RoomGif }).gif;
}

export async function listRecentRoomGifs(roomId: string, query = "", signal?: AbortSignal): Promise<RecentRoomGif[]> {
  const search = query.trim() ? `?q=${encodeURIComponent(query.trim())}` : "";
  const response = await fetch(besideThePage(`rooms/${roomId}/gifs/recent${search}`), { signal });
  if (!response.ok) throw new Error(await refusalText(response, String(response.status)));
  return ((await response.json()) as { gifs: RecentRoomGif[] }).gifs;
}

export async function reuseRoomGif(roomId: string, recent: RecentRoomGif): Promise<RoomGif> {
  const response = await fetch(besideThePage(`rooms/${roomId}/gifs/reuse`), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      fromRoomId: recent.roomId,
      gifId: recent.gif.id,
      title: recent.gif.title,
      width: recent.gif.width,
      height: recent.gif.height,
    }),
  });
  if (!response.ok) throw new Error(await refusalText(response, String(response.status)));
  return ((await response.json()) as { gif: RoomGif }).gif;
}
