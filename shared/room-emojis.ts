/** A custom image emoji uploaded by a room's owner and served from the room's host (`'self'`). */
export interface RoomCustomEmoji {
  id: string;
  /** Shortcode name without colons, e.g. `"partyparrot"` (referenced as `:partyparrot:`). */
  name: string;
  createdBy?: string;
  createdAt: number;
}

export const ROOM_EMOJI_MIME_TYPES = {
  png: "image/png",
  jpg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
} as const;

export type RoomEmojiExtension = keyof typeof ROOM_EMOJI_MIME_TYPES;

export const MAX_ROOM_EMOJI_BYTES = 512 * 1024;
export const MAX_ROOM_CUSTOM_EMOJIS = 100;
export const MAX_ROOM_EMOJI_NAME_LENGTH = 32;

const ROOM_EMOJI_ID = /^[0-9a-f-]{36}\.(png|jpg|gif|webp)$/;
const ROOM_EMOJI_NAME = /^[a-z0-9][a-z0-9_-]{0,31}$/;

export const isRoomEmojiId = (emojiId: string) => ROOM_EMOJI_ID.test(emojiId);

export const isRoomEmojiName = (name: string) => ROOM_EMOJI_NAME.test(name);

/** Turns a filename or typed label into a valid custom emoji shortcode name, or "" when nothing remains. */
export function cleanRoomEmojiName(raw: string): string {
  const withoutExtension = raw.replace(/\.[a-z0-9]{1,5}$/i, "");
  const cleaned = withoutExtension
    .trim()
    .toLowerCase()
    .replace(/^:+|:+$/g, "")
    .replace(/[\s.]+/g, "_")
    .replace(/[^a-z0-9_-]/g, "")
    .replace(/^[^a-z0-9]+/, "")
    .slice(0, MAX_ROOM_EMOJI_NAME_LENGTH);
  return isRoomEmojiName(cleaned) ? cleaned : "";
}

export const roomEmojiMimeType = (emojiId: string) => ROOM_EMOJI_MIME_TYPES[emojiId.split(".").at(-1) as RoomEmojiExtension];

export const roomEmojiUrl = (roomId: string, emojiId: string) => `/rooms/${roomId}/emojis/${emojiId}`;

export const customEmojiToken = (name: string) => `:${name}:`;

export function isRoomCustomEmoji(value: unknown): value is RoomCustomEmoji {
  if (typeof value !== "object" || value === null) return false;
  const { id, name, createdBy, createdAt } = value as Record<string, unknown>;
  return (
    typeof id === "string" &&
    isRoomEmojiId(id) &&
    typeof name === "string" &&
    isRoomEmojiName(name) &&
    (createdBy === undefined || typeof createdBy === "string") &&
    typeof createdAt === "number" &&
    Number.isFinite(createdAt)
  );
}
