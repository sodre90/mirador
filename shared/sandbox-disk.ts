import type { SandboxOwner, SandboxTool } from "./sandbox.ts";

/**
 * Something Mirador keeps on this computer for sandboxes, which the owner may remove, as it comes back the next time a
 * sandbox needs it: Mirador's base image, of this recipe or an older one; an image an owner's setup built, and whose; an
 * image Mirador pulled that wasn't here, an owner's base image or an installer's; or a tool, by its folder.
 */
export type SandboxKept =
  | { kind: "base-image"; name: string; current: boolean }
  | { kind: "setup-image"; name: string; owner: SandboxOwner | null }
  | { kind: "pulled-image"; name: string }
  | { kind: "tool"; folder: string; tool: SandboxTool | null };

/** What uses something kept: the rooms' and workspaces' sandboxes that run on it, the profiles whose agents run from it, every sandbox, or the installs of tools. */
export interface KeptUse {
  sandboxes: SandboxOwner[];
  profileIds: string[];
  everySandbox: boolean;
  toolInstalls: boolean;
}

/** Something kept, the room it takes on disk, only its download's where the runtime keeps the rest out of reach, and what uses it. */
export interface KeptOnDisk {
  kept: SandboxKept;
  bytes: number;
  downloadSize: boolean;
  usedBy: KeptUse;
}

/** Why nothing kept may be removed now: a sandbox runs, or one is being set up. */
export type KeptBusy = "running" | "setting-up";

/** What Mirador keeps for sandboxes on this computer, and why none of it may be removed now, where none may. */
export interface SandboxDisk {
  onDisk: KeptOnDisk[];
  busy: KeptBusy | null;
}

/** What tells something kept apart from every other: an image by its name, a tool by its folder. */
export const keyOfKept = (kept: SandboxKept) => (kept.kind === "tool" ? `tool:${kept.folder}` : `image:${kept.name}`);

/** Whether two things kept are one. */
export const sameKept = (one: SandboxKept, other: SandboxKept) => keyOfKept(one) === keyOfKept(other);

/** Whether a message names something kept as the host lists it: an image, by its name, or a tool, by its folder. */
export function isSandboxKept(value: unknown): value is SandboxKept {
  if (typeof value !== "object" || value === null) return false;
  const { kind, name, folder } = value as { kind?: unknown; name?: unknown; folder?: unknown };
  if (kind === "tool") return typeof folder === "string";
  return (kind === "base-image" || kind === "setup-image" || kind === "pulled-image") && typeof name === "string";
}
