import { rm } from "node:fs/promises";

/** What Windows answers while a terminating process or scanner still holds a folder or a file inside it. */
const HELD_CODES = new Set(["EBUSY", "EPERM", "ENOTEMPTY", "EACCES"]);

/** Windows keeps a folder busy for a moment after the last process in it ended, and Bun's rm takes no maxRetries. */
export async function removeOnceFree(
  folder: string,
  remove: (path: string) => Promise<void> = (path) => rm(path, { recursive: true, force: true }),
  retryForMs = 5_000,
  retryEveryMs = 100,
) {
  const giveUpAt = Date.now() + retryForMs;
  while (true) {
    try {
      return await remove(folder);
    } catch (error) {
      if (!HELD_CODES.has((error as NodeJS.ErrnoException).code ?? "") || Date.now() >= giveUpAt) throw error;
      await Bun.sleep(retryEveryMs);
    }
  }
}
