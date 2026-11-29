import { mkdir, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { AGENT_USER, SCRIPTS_IN_VM } from "./agent-environment.ts";
import type { ProtectedParts } from "./guarded-workspace.ts";
import { BUN_IN_VM, GUARD_IN_VM } from "./tools-folder.ts";
import type { Mount, VmPlan, VmRun } from "./vm-launcher.ts";

/** Where Mirador's sockets are mounted in a VM whose relays run in it. */
export const SOCKETS_IN_VM = "/run/mirador";

/** Where each folder agents write in is mounted in the VM, which its first process keeps them out of. */
export const RAW_FOLDERS_IN_VM = "/mirador/raw";

/** Where the guard is told what it guards, in the VM. */
export const MANIFEST_FOLDER_IN_VM = "/mirador/guard";

const MANIFEST = "folders";

/** A folder of this computer agents work in, shown to them at its own path through the guard, which keeps `parts` of it as they are. */
export interface GuardedFolder {
  folder: string;
  parts: ProtectedParts;
}

/** A folder only Mirador's agents write, which the guard keeps nothing of: it shows it to them as theirs, as it does every folder it guards. */
export const unprotected = (folder: string): GuardedFolder => ({ folder, parts: { files: [], folders: [], onTheWay: [], gitFolders: [] } });

const rawFolderInVm = (index: number) => `${RAW_FOLDERS_IN_VM}/${index}`;

/** What the guard is told, as guard/manifest.hpp reads it. */
export function manifestOf(guarded: GuardedFolder[]): string {
  const fields = guarded.flatMap(({ folder, parts }, index) => [
    `R${rawFolderInVm(index)}`,
    `T${folder}`,
    ...parts.files.map((path) => `F${path}`),
    ...parts.folders.map((path) => `D${path}`),
    ...parts.onTheWay.map((path) => `W${path}`),
    ...parts.gitFolders.map((path) => `G${path}`),
  ]);
  return fields.map((field) => `${field}\0`).join("");
}

/** The mounts the guard needs to guard these folders, what it is told of them written into `manifestFolder`, which nothing else may be mounted from. */
export async function guardMounts(guarded: GuardedFolder[], manifestFolder: string): Promise<Mount[]> {
  await mkdir(manifestFolder, { recursive: true, mode: 0o700 });
  await writeFile(join(manifestFolder, MANIFEST), manifestOf(guarded), { mode: 0o600 });
  const raw = guarded.map(({ folder }, index) => ({ source: folder, target: rawFolderInVm(index), readOnly: false }));
  return [...raw, { source: manifestFolder, target: MANIFEST_FOLDER_IN_VM, readOnly: true }];
}

/**
 * The VM's first process: the guard, which opens the sockets in their folder to the agents, runs the command as nobody
 * once the folders are guarded, and ends with it. It reaches the folders as `filesOwner`, whose this computer's files are
 * in the VM, and shows that owner's files to the agents as theirs.
 */
export const behindGuard = (socketsFolder: string, filesOwner: string, command: string[]): Pick<VmRun, "entrypoint" | "args"> => ({
  entrypoint: GUARD_IN_VM,
  args: [`${MANIFEST_FOLDER_IN_VM}/${MANIFEST}`, AGENT_USER, filesOwner, socketsFolder, "--", ...command],
});

/**
 * The first process of a VM whose agents its starter starts: the guard, which runs the command as the agents' user once
 * the folders are guarded, and ends with it.
 */
export const startingAgentsBehindGuard = (filesOwner: string, command: string[]): Pick<VmRun, "entrypoint" | "args"> => ({
  entrypoint: GUARD_IN_VM,
  args: ["for-agents", `${MANIFEST_FOLDER_IN_VM}/${MANIFEST}`, AGENT_USER, filesOwner, "--", ...command],
});

/** A plan run with its relays in the VM: Mirador's sockets mounted in SOCKETS_IN_VM, and relays.mjs the guard's command. */
export function runWithRelaysInVm({ relays, mounts, ...plan }: VmPlan, filesOwner: string): VmRun {
  const inVm = (socket: string) => `${SOCKETS_IN_VM}/${basename(socket)}`;
  return {
    ...plan,
    mounts: [...mounts, ...relays.map(({ socket }) => ({ source: socket, target: inVm(socket), readOnly: false }))],
    ...behindGuard(SOCKETS_IN_VM, filesOwner, [BUN_IN_VM, `${SCRIPTS_IN_VM}/relays.mjs`, ...relays.map(({ port, socket }) => `${port}=${inVm(socket)}`)]),
  };
}
