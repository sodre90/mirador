import { describe, expect, test } from "bun:test";
import { workspaceSandbox, type HeldChange, type SandboxFolders, type SandboxSetup } from "../shared/sandbox.ts";
import { rooms } from "../web/i18n/en/rooms.ts";
import type { ImageFileOfSandbox } from "../web/SandboxImageFile.tsx";
import { sandboxPageBadges, sandboxPendingBanners } from "../web/sandbox-badges.ts";

const words = rooms.sandbox.badges;
const owner = workspaceSandbox("ws-1");
const readySetup: SandboxSetup = { stage: "ready" };
const emptyFolders: SandboxFolders = { owner, folders: [], waiting: false, running: true };
const emptyImage = { baseImage: null, setup: [], env: {} };

const fakeHeld = (id: string): HeldChange => ({
  id,
  owner,
  kind: "add",
  path: ".mcp.json",
  folder: null,
  agents: ["p1"],
  conversationIds: ["c1"],
  at: 1,
});

describe("sandboxPageBadges", () => {
  test("returns no badges when everything is clean", () => {
    const badges = sandboxPageBadges({ setup: readySetup, imageFile: null, sandboxFolders: emptyFolders }, words);
    expect(badges).toEqual({});
    expect(sandboxPendingBanners(badges, "general")).toEqual([]);
  });

  test("marks General with held change count, danger tone on setup failure, and warn tone on profile/worktree warnings", () => {
    const heldOnly = sandboxPageBadges(
      { setup: readySetup, heldChanges: [fakeHeld("h1"), fakeHeld("h2")], imageFile: null, sandboxFolders: emptyFolders },
      words,
    );
    expect(heldOnly.general).toEqual({
      tone: "warn",
      count: 2,
      label: "2 held config changes waiting for you.",
    });

    const failedAndHeld = sandboxPageBadges(
      { setup: { stage: "failed", problem: "boom" }, heldChanges: [fakeHeld("h1")], imageFile: null, sandboxFolders: emptyFolders },
      words,
    );
    expect(failedAndHeld.general).toEqual({
      tone: "danger",
      count: 1,
      label: "1 held config change waiting for you. Setting up the sandbox failed.",
    });

    const worktreeOnly = sandboxPageBadges(
      { setup: readySetup, inWorktrees: 1, imageFile: null, sandboxFolders: emptyFolders },
      words,
    );
    expect(worktreeOnly.general).toEqual({
      tone: "warn",
      count: undefined,
      label: "Needs your attention.",
    });

    const blockers = sandboxPageBadges(
      { setup: readySetup, hasBlockers: true, imageFile: null, sandboxFolders: emptyFolders },
      words,
    );
    expect(blockers.general).toEqual({
      tone: "danger",
      count: undefined,
      label: "Needs your attention.",
    });

    const sharedKernel = sandboxPageBadges(
      { setup: readySetup, needsSharedKernelApproval: true, imageFile: null, sandboxFolders: emptyFolders },
      words,
    );
    expect(sharedKernel.general).toEqual({
      tone: "danger",
      count: undefined,
      label: "Needs your attention.",
    });
  });

  test("marks Image as warn when mirador-sandbox.json waits to build and danger when invalid", () => {
    const waitingFile: ImageFileOfSandbox = {
      file: { workspaceId: "ws-1", path: "/p/mirador-sandbox.json", read: { image: { ...emptyImage, setup: ["echo hi"] } }, approved: null, kept: null },
      running: emptyImage,
      waiting: { ...emptyImage, setup: ["echo hi"] },
      buildStartsAfresh: 1,
    };
    const waitingBadges = sandboxPageBadges({ setup: readySetup, imageFile: waitingFile, sandboxFolders: emptyFolders }, words);
    expect(waitingBadges.image).toEqual({ tone: "warn", label: words.imageWaiting });
    expect(sandboxPendingBanners(waitingBadges, "general")).toEqual([{ page: "image", tone: "warn", text: words.imageWaiting }]);
    expect(sandboxPendingBanners(waitingBadges, "image")).toEqual([]);

    const invalidFile: ImageFileOfSandbox = {
      file: { workspaceId: "ws-1", path: "/p/mirador-sandbox.json", read: { problem: { kind: "not-json" } }, approved: null, kept: null },
      running: emptyImage,
      waiting: null,
      buildStartsAfresh: 0,
    };
    const invalidBadges = sandboxPageBadges({ setup: readySetup, imageFile: invalidFile, sandboxFolders: emptyFolders }, words);
    expect(invalidBadges.image).toEqual({ tone: "danger", label: words.imageInvalid });
  });

  test("marks Folders for waiting changes, missing folders, and refused folders", () => {
    const waitingFolders: SandboxFolders = { owner, folders: [], waiting: true, running: true };
    const waitingBadges = sandboxPageBadges({ setup: readySetup, imageFile: null, sandboxFolders: waitingFolders }, words);
    expect(waitingBadges.folders).toEqual({ tone: "warn", count: undefined, label: words.foldersWaiting });
    expect(sandboxPendingBanners(waitingBadges, "general")).toEqual([{ page: "folders", tone: "warn", text: words.foldersWaiting }]);
    expect(sandboxPendingBanners(waitingBadges, "folders")).toEqual([]);

    const refusedFolders: SandboxFolders = {
      owner,
      waiting: false,
      running: true,
      folders: [
        { path: "/a", writable: false, addedAt: 1, state: { kind: "missing" } },
        { path: "/b", writable: true, addedAt: 2, state: { kind: "refused", refusal: { kind: "not-a-folder" } } },
      ],
    };
    const refusedBadges = sandboxPageBadges({ setup: readySetup, imageFile: null, sandboxFolders: refusedFolders }, words);
    expect(refusedBadges.folders).toEqual({ tone: "danger", count: 2, label: "2 folders are missing or left out." });
  });
});
