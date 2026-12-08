import { mkdir, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { diskUsageOf } from "./disk-usage.ts";
import { KEPT_CACHES } from "./in-vm/link-kept-caches.ts";

/**
 * What a sandbox's package managers downloaded, kept in a folder of Mirador's data between its VM's starts. The agents
 * write all of it, links to anywhere on this computer too, so nothing here goes through a name inside the folder: it is
 * measured and emptied from its top, and a folder kept for one package manager is only ever made, never opened.
 */
const alreadyThere = () => {};

/** The folder with one folder inside for each package manager, for the VM to mount. */
export async function madeKeptCaches(folder: string) {
  await mkdir(folder, { recursive: true, mode: 0o700 });
  await Promise.all(KEPT_CACHES.map(({ kept }) => mkdir(join(folder, kept), { mode: 0o700 }).catch(alreadyThere)));
}

/** The room the kept downloads take on disk, in bytes; none where nothing is kept. */
export const keptCachesSize = async (folder: string) => (await diskUsageOf([folder])).get(folder) ?? 0;

/** Deletes what was downloaded and leaves the folders a running VM links to, empty. */
export async function emptyKeptCaches(folder: string) {
  const kept = await readdir(folder).catch(() => null);
  if (kept === null) return;
  await Promise.all(kept.map((name) => rm(join(folder, name), { recursive: true, force: true }).catch(() => {})));
  await madeKeptCaches(folder);
}

export const removeKeptCaches = (folder: string) => rm(folder, { recursive: true, force: true }).catch(() => {});
