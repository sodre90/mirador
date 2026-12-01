import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { HostProblemError } from "../shared/host-problems.ts";
import { isRoomId } from "../shared/machines.ts";
import { isRoomEmojiId, MAX_ROOM_EMOJI_BYTES, roomEmojiMimeType, type RoomEmojiExtension } from "../shared/room-emojis.ts";

const ascii = (bytes: Uint8Array, from: number, to: number) => String.fromCharCode(...bytes.subarray(from, to));

/** Detects PNG, JPEG, GIF, or WebP from magic bytes; returns null for any other data. */
export function detectRoomEmojiExtension(bytes: Uint8Array): RoomEmojiExtension | null {
  if (bytes.byteLength < 12) return null;
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "png";
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "jpg";
  }
  const gif = ascii(bytes, 0, 6);
  if (gif === "GIF87a" || gif === "GIF89a") {
    return "gif";
  }
  if (ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 12) === "WEBP") {
    return "webp";
  }
  return null;
}

/** Custom room emoji images stored on the room host under `<dataDir>/room-emojis/<roomId>/` so every viewer loads them from `'self'`. */
export class RoomEmojiStore {
  constructor(private readonly directory: string) {}

  async save(roomId: string, bytes: Uint8Array): Promise<string> {
    if (bytes.byteLength > MAX_ROOM_EMOJI_BYTES) {
      throw new HostProblemError({ code: "room-emoji-at-most", kilobytes: MAX_ROOM_EMOJI_BYTES / 1024 });
    }
    const extension = detectRoomEmojiExtension(bytes);
    if (!extension) throw new HostProblemError({ code: "room-emoji-unsupported" });
    const id = `${crypto.randomUUID()}.${extension}`;
    const dir = this.folder(roomId);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    await Bun.write(join(dir, id), bytes);
    return id;
  }

  existsSync(roomId: string, emojiId: string): boolean {
    if (!isRoomId(roomId) || !isRoomEmojiId(emojiId)) return false;
    return existsSync(join(this.directory, roomId, emojiId));
  }

  file(roomId: string, emojiId: string) {
    if (!isRoomId(roomId) || !isRoomEmojiId(emojiId)) throw new HostProblemError({ code: "room-emoji-missing" });
    return Bun.file(join(this.directory, roomId, emojiId), { type: roomEmojiMimeType(emojiId) });
  }

  deleteFile(roomId: string, emojiId: string) {
    if (isRoomId(roomId) && isRoomEmojiId(emojiId)) rmSync(join(this.directory, roomId, emojiId), { force: true });
  }

  deleteRoom(roomId: string) {
    if (isRoomId(roomId)) rmSync(join(this.directory, roomId), { recursive: true, force: true });
  }

  private folder(roomId: string) {
    if (!isRoomId(roomId)) throw new HostProblemError({ code: "room-gone" });
    return join(this.directory, roomId);
  }
}
