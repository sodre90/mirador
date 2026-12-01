import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, rename, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { FileAlreadyThere, SaveRefused } from "../canvas/save-to-project.ts";
import { homePath } from "./home-path.ts";

const expandHomeWith = (path: string, home: string) => {
  if (path === "~") return home;
  if (path.startsWith("~/") || path.startsWith("~\\")) return join(home, path.slice(2));
  return path;
};

/** Writes exported settings atomically to a chosen file on this machine, readable only by this user and never following symlinks. */
export async function saveExportedSettings(
  path: string,
  text: string,
  { replace = false, home = homedir() } = {},
): Promise<string> {
  const name = path.trim();
  if (name === "") throw new SaveRefused({ code: "save-needs-name" });
  const target = resolve(home, expandHomeWith(name, home));
  const shown = homePath(target, home);
  const existing = await lstat(target).catch(() => undefined);
  if (existing?.isDirectory()) throw new SaveRefused({ code: "export-path-is-folder", name: shown });
  if (existing?.isSymbolicLink()) throw new SaveRefused({ code: "save-path-part-is-file", name: shown });
  if (existing && !replace) throw new FileAlreadyThere({ code: "save-already-there", path: shown });

  const folder = dirname(target);
  await mkdir(folder, { recursive: true }).catch(() => {
    throw new SaveRefused({ code: "save-path-part-is-file", name: shown });
  });
  const temporary = join(folder, `.mirador-export-${randomBytes(6).toString("hex")}.tmp`);
  const handle = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), 0o600);
  try {
    await handle.writeFile(text, "utf8");
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => {});
    throw error;
  } finally {
    await handle.close();
  }
  try {
    await rename(temporary, target);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => {});
    throw error;
  }
  return shown;
}
