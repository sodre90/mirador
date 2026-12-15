import { join } from "node:path";
import { roomSandbox, SANDBOX_FILE, workspaceSandbox, type SandboxOwner, type SandboxSetting } from "../shared/sandbox.ts";
import { imageInEffect, sameImage, type SandboxFileAnswer, type SandboxFileRead, type SandboxImage, type SandboxImageFile } from "../shared/sandbox-file.ts";
import type { Hub } from "./hub.ts";
import { workspaceSandboxActive } from "./sandbox/sandboxes.ts";
import type { Store } from "./store.ts";

type ImageFileStore = Pick<Store, "findWorkspace" | "findRoom" | "listWorkspaces" | "listRooms" | "hasSandboxedConversationInWorkspace" | "sandboxFileAnswersOf" | "setSandboxFileAnswers">;

/**
 * The mirador-sandbox.json of each workspace with a sandbox, its own or a room's, which describes the image they run on
 * in the place of their own settings, once the owner had it built: as last looked at, at the moments that look again,
 * so a sandbox's image is never half the file's and half its own. A new image the file describes waits for the owner's
 * answer, the image they last had built running meanwhile.
 */
export class SandboxImageFiles {
  private readonly files = new Map<string, SandboxImageFile>();
  private readonly lookedAt = new Set<string>();

  constructor(
    private readonly store: ImageFileStore,
    private readonly hub: Pick<Hub, "broadcast">,
    private readonly read: (folder: string) => SandboxFileRead | null,
    /** What a sandbox that is on runs on changed: it starts afresh on it. */
    private readonly imageChanged: (owner: SandboxOwner) => void,
  ) {}

  /** The image the owner's sandbox runs on, by its workspace's file as last looked at; the file is looked at first, where it never was. */
  imageOf(owner: SandboxOwner): SandboxImage | null {
    const setting = owner.kind === "room" ? this.store.findRoom(owner.id)?.sandbox : this.store.findWorkspace(owner.id)?.sandbox;
    const workspaceId = this.workspaceIdOf(owner);
    if (!setting || workspaceId === undefined) return null;
    if (!this.lookedAt.has(workspaceId)) this.lookAt(workspaceId);
    return imageInEffect(setting, this.files.get(workspaceId));
  }

  all(): SandboxImageFile[] {
    return [...this.files.values()];
  }

  /** As the host starts: the file of every workspace with an active sandbox, its own or a room's. */
  lookAtEvery() {
    const withSandbox = [
      ...this.store.listWorkspaces().flatMap(({ id }) => (workspaceSandboxActive(this.store, id) ? [id] : [])),
      ...this.store.listRooms().flatMap(({ workspaceId, sandbox }) => (sandbox.on ? [workspaceId] : [])),
    ];
    new Set(withSandbox).forEach((workspaceId) => this.lookAt(workspaceId));
  }

  lookAtFileOf(owner: SandboxOwner) {
    const workspaceId = this.workspaceIdOf(owner);
    if (workspaceId !== undefined) this.lookAt(workspaceId);
  }

  /**
   * Looks at the workspace's file again: the pages hear what changed, and where the image one of its sandboxes or its
   * rooms' runs on did, as the file came or went while the owner had one of its images built, that one starts afresh.
   */
  lookAt(workspaceId: string) {
    const workspace = this.store.findWorkspace(workspaceId);
    const read = workspace ? this.read(workspace.path) : null;
    const now = workspace && read ? { workspaceId, path: join(workspace.path, SANDBOX_FILE), read, ...this.store.sandboxFileAnswersOf(workspaceId) } : null;
    this.settle(workspaceId, now);
  }

  /**
   * The owner has the image the file describes built for the workspace's sandboxes and its rooms', those that ran on
   * another starting afresh on it, or keeps the one they run on over it; an answer to an image the file no longer
   * describes changes nothing.
   */
  answer(workspaceId: string, image: SandboxImage, answer: SandboxFileAnswer) {
    this.lookAt(workspaceId);
    const file = this.files.get(workspaceId);
    if (!file || !("image" in file.read) || !sameImage(file.read.image, image)) return;
    const answers = answer === "build" ? { approved: file.read.image, kept: null } : { approved: file.approved, kept: file.read.image };
    this.store.setSandboxFileAnswers(workspaceId, answers);
    this.settle(workspaceId, { ...file, ...answers });
  }

  workspaceGone(workspaceId: string) {
    this.lookedAt.delete(workspaceId);
    if (this.files.delete(workspaceId)) this.hub.broadcast({ type: "sandbox.image-file", workspaceId, file: null });
  }

  /** The file as it is now: the first look at it starts nothing afresh, as nothing ran on what it was before. */
  private settle(workspaceId: string, now: SandboxImageFile | null) {
    const before = this.files.get(workspaceId);
    const lookedAtBefore = this.lookedAt.has(workspaceId);
    this.lookedAt.add(workspaceId);
    if (Bun.deepEquals(before ?? null, now)) return;
    const runOnAnother = (setting: SandboxSetting) => !sameImage(imageInEffect(setting, before), imageInEffect(setting, now ?? undefined));
    const changed = lookedAtBefore ? this.sandboxesOn(workspaceId).filter(({ setting }) => runOnAnother(setting)) : [];
    if (now) this.files.set(workspaceId, now);
    else this.files.delete(workspaceId);
    this.hub.broadcast({ type: "sandbox.image-file", workspaceId, file: now });
    changed.forEach(({ owner }) => this.imageChanged(owner));
  }

  /** The workspace's sandbox and its rooms', those that are active. */
  private sandboxesOn(workspaceId: string): { owner: SandboxOwner; setting: SandboxSetting }[] {
    const workspace = this.store.findWorkspace(workspaceId);
    const rooms = this.store.listRooms().filter((room) => room.workspaceId === workspaceId);
    return [
      ...(workspace && workspaceSandboxActive(this.store, workspaceId) ? [{ owner: workspaceSandbox(workspaceId), setting: workspace.sandbox }] : []),
      ...rooms.filter(({ sandbox }) => sandbox.on).map(({ id, sandbox }) => ({ owner: roomSandbox(id), setting: sandbox })),
    ];
  }

  private workspaceIdOf(owner: SandboxOwner) {
    return owner.kind === "room" ? this.store.findRoom(owner.id)?.workspaceId : owner.id;
  }
}
