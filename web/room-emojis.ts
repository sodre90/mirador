import { isSkinTone, type SkinTone } from "../shared/emojis.ts";
import { roomEmojiUrl, type RoomCustomEmoji } from "../shared/room-emojis.ts";
import { besideThePage } from "./connection.ts";
import { refusalText } from "./host-error.ts";

const RECENT_EMOJIS_KEY = "mirador:recent-emojis";
const SKIN_TONE_KEY = "mirador:emoji-skin-tone";
const MAX_RECENT_EMOJIS = 24;

export const roomEmojiAddress = (roomId: string, emojiId: string) => besideThePage(roomEmojiUrl(roomId, emojiId)).toString();

export function readRecentEmojis(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_EMOJIS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === "string" && item.length > 0).slice(0, MAX_RECENT_EMOJIS);
  } catch {
    return [];
  }
}

export function rememberRecentEmoji(emoji: string): string[] {
  const next = [emoji, ...readRecentEmojis().filter((item) => item !== emoji)].slice(0, MAX_RECENT_EMOJIS);
  try {
    localStorage.setItem(RECENT_EMOJIS_KEY, JSON.stringify(next));
  } catch {
    // Storage may be unavailable in restricted contexts.
  }
  return next;
}

export function readEmojiSkinTone(): SkinTone {
  try {
    const stored = localStorage.getItem(SKIN_TONE_KEY);
    return isSkinTone(stored) ? stored : "";
  } catch {
    return "";
  }
}

export function saveEmojiSkinTone(tone: SkinTone) {
  try {
    localStorage.setItem(SKIN_TONE_KEY, tone);
  } catch {
    // Storage may be unavailable in restricted contexts.
  }
}

export async function uploadRoomCustomEmoji(roomId: string, name: string, file: File): Promise<RoomCustomEmoji> {
  const response = await fetch(besideThePage(`rooms/${roomId}/emojis`), {
    method: "POST",
    headers: {
      "Content-Type": file.type || "image/png",
      "X-Emoji-Name": encodeURIComponent(name),
    },
    body: file,
  });
  if (!response.ok) throw new Error(await refusalText(response, String(response.status)));
  return ((await response.json()) as { emoji: RoomCustomEmoji }).emoji;
}

export async function deleteRoomCustomEmoji(roomId: string, emojiId: string): Promise<void> {
  const response = await fetch(besideThePage(`rooms/${roomId}/emojis/${emojiId}`), { method: "DELETE" });
  if (!response.ok) throw new Error(await refusalText(response, String(response.status)));
}
