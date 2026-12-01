import { existsSync, mkdirSync, rmSync } from "node:fs";
import { readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { HostProblemError } from "../shared/host-problems.ts";
import { isImageId, mimeTypeOf } from "../shared/images.ts";
import { isRoomId } from "../shared/machines.ts";
import { detectImageExtension, MAX_IMAGE_BYTES } from "./images.ts";

/** Pasted and dropped images in rooms, kept on the room host under `<dataDir>/room-images/<roomId>/` so every viewer loads them from `'self'`. */
export class RoomImageStore {
  constructor(private readonly directory: string) {}

  async save(roomId: string, mimeType: string, bytes: Uint8Array): Promise<string> {
    if (bytes.byteLength > MAX_IMAGE_BYTES) {
      throw new HostProblemError({ code: "image-at-most", megabytes: MAX_IMAGE_BYTES / 1024 / 1024 });
    }
    const extension = detectImageExtension(bytes);
    if (!extension) throw new HostProblemError({ code: "image-type-unsupported", type: mimeType || "unknown" });
    const imageId = `${crypto.randomUUID()}.${extension}`;
    const dir = this.folder(roomId);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    await Bun.write(join(dir, imageId), bytes);
    return imageId;
  }

  existsSync(roomId: string, imageId: string): boolean {
    if (!isRoomId(roomId) || !isImageId(imageId)) return false;
    return existsSync(join(this.directory, roomId, imageId));
  }

  path(roomId: string, imageId: string): string | null {
    if (!this.existsSync(roomId, imageId)) return null;
    return join(this.directory, roomId, imageId);
  }

  file(roomId: string, imageId: string) {
    if (!isRoomId(roomId) || !isImageId(imageId)) throw new HostProblemError({ code: "image-missing" });
    return Bun.file(join(this.directory, roomId, imageId), { type: mimeTypeOf(imageId) });
  }

  delete(roomId: string, imageId: string) {
    if (isRoomId(roomId) && isImageId(imageId)) rmSync(join(this.directory, roomId, imageId), { force: true });
  }

  deleteRoom(roomId: string) {
    if (isRoomId(roomId)) rmSync(join(this.directory, roomId), { recursive: true, force: true });
  }

  /** Deletes uploaded room images no message uses that were last changed before `changedBefore`. */
  async deleteUnused(usedIn: (roomId: string) => Set<string>, changedBefore: number) {
    const folders = await readdir(this.directory, { withFileTypes: true }).catch(() => []);
    for (const { name: roomId } of folders.filter((entry) => entry.isDirectory() && isRoomId(entry.name))) {
      const used = usedIn(roomId);
      const stored = await readdir(join(this.directory, roomId)).catch(() => []);
      for (const imageId of stored.filter((id) => isImageId(id) && !used.has(id))) {
        const filePath = join(this.directory, roomId, imageId);
        const info = await stat(filePath).catch(() => null);
        if (info && info.mtimeMs < changedBefore) await rm(filePath, { force: true });
      }
    }
  }

  private folder(roomId: string) {
    if (!isRoomId(roomId)) throw new HostProblemError({ code: "room-gone" });
    return join(this.directory, roomId);
  }
}
