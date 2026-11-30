import { oneLine, squareBracketsMadeRound } from "./written-text.ts";

/** The GIF search services Mirador rooms can query; both default to unfiltered results, unlike Slack's G-rated filter. */
export const GIF_PROVIDERS = ["klipy", "giphy"] as const;

export type GifProvider = (typeof GIF_PROVIDERS)[number];

export const isGifProvider = (value: unknown): value is GifProvider => GIF_PROVIDERS.includes(value as GifProvider);

/** Content rating cap for GIF search; `"unfiltered"` is the default so rooms are not censored like Slack. */
export const GIF_CONTENT_FILTERS = ["unfiltered", "pg-13", "pg", "g"] as const;

export type GifContentFilter = (typeof GIF_CONTENT_FILTERS)[number];

export const isGifContentFilter = (value: unknown): value is GifContentFilter => GIF_CONTENT_FILTERS.includes(value as GifContentFilter);

/** How the host sends GIF search settings to pages: keys never leave the host, and people other than the owner only learn whether search is ready. */
export interface GifSearchSetting {
  provider: GifProvider;
  filter: GifContentFilter;
  klipyKeySet: boolean;
  giphyKeySet: boolean;
  klipyKeyFromEnv: boolean;
  giphyKeyFromEnv: boolean;
  ready: boolean;
}

export const DEFAULT_GIF_SEARCH_SETTING: GifSearchSetting = {
  provider: "klipy",
  filter: "unfiltered",
  klipyKeySet: false,
  giphyKeySet: false,
  klipyKeyFromEnv: false,
  giphyKeyFromEnv: false,
  ready: false,
};

/** What Settings or the GIF picker sends to change the host's GIF search setup; omitting a key keeps the one saved, and "" clears it. */
export interface GifSearchSettingsRequest {
  provider: GifProvider;
  filter: GifContentFilter;
  klipyKey?: string;
  giphyKey?: string;
}

/** A GIF attached to a room message, stored on the room's host so every viewer loads it from `'self'`. */
export interface RoomGif {
  id: string;
  title: string;
  width?: number;
  height?: number;
}

/** One hit from a GIF search or trending list; `token` is a host-issued handle so the browser never talks to third-party CDNs or names URLs to fetch. */
export interface RoomGifHit {
  token: string;
  title: string;
  width: number;
  height: number;
  previewUrl: string;
}

/** A GIF previously sent in a room the viewer is in, ready to reuse with one click. */
export interface RecentRoomGif {
  roomId: string;
  gif: RoomGif;
  usedAt: number;
}

export const ROOM_GIF_MIME_TYPES = {
  gif: "image/gif",
  webp: "image/webp",
} as const;

export type RoomGifExtension = keyof typeof ROOM_GIF_MIME_TYPES;

export const MAX_ROOM_GIF_TITLE = 200;
const MAX_ROOM_GIF_DIMENSION = 4096;

const ROOM_GIF_ID = /^[0-9a-f-]{36}\.(gif|webp)$/;

export const isRoomGifId = (gifId: string) => ROOM_GIF_ID.test(gifId);

export const roomGifMimeType = (gifId: string) => ROOM_GIF_MIME_TYPES[gifId.split(".").at(-1) as RoomGifExtension];

export const roomGifUrl = (roomId: string, gifId: string) => `/rooms/${roomId}/gifs/${gifId}`;

export const roomGifPreviewUrl = (roomId: string, token: string) => `/rooms/${roomId}/gif-preview/${token}`;

const isGifDimension = (value: unknown) => value === undefined || (Number.isInteger(value) && (value as number) > 0 && (value as number) <= MAX_ROOM_GIF_DIMENSION);

export function isRoomGif(value: unknown): value is RoomGif {
  if (typeof value !== "object" || value === null) return false;
  const { id, title, width, height } = value as Record<string, unknown>;
  return typeof id === "string" && isRoomGifId(id) && typeof title === "string" && title.length <= MAX_ROOM_GIF_TITLE && isGifDimension(width) && isGifDimension(height);
}

/** Short caption for agents, quotes and notifications; brackets inside the title are rounded when read by agents. */
export function roomGifCaption(gif: Pick<RoomGif, "title">, forAgents = false): string {
  const cleaned = oneLine(gif.title).trim();
  if (!cleaned) return "[GIF]";
  return `[GIF: ${forAgents ? squareBracketsMadeRound(cleaned) : cleaned}]`;
}

/** What `/gif` or `/gif <query>` at the start of a room composer asks for; null for any other text. */
export function roomGifCommand(text: string): { query: string } | null {
  const match = /^\s*\/gif(?:\s+(.*))?$/is.exec(text);
  if (!match) return null;
  return { query: (match[1] ?? "").trim() };
}

/** Whether a string looks like a web link pasted into the GIF picker to fetch directly. */
export const isWebLink = (text: string) => /^https?:\/\/\S+$/i.test(text.trim());

/** Where the room's owner gets a free API key for each provider. */
export const GIF_PROVIDER_KEY_URLS: Record<GifProvider, string> = {
  klipy: "https://partner.klipy.com",
  giphy: "https://developers.giphy.com/dashboard/",
};
