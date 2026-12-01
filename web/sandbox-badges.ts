import type { HeldChange, SandboxFolders, SandboxSetup } from "../shared/sandbox.ts";
import type { SandboxPage, WorkspaceSandboxPage } from "./i18n/en/shell.ts";
import type { ImageFileOfSandbox } from "./SandboxImageFile.tsx";

export interface SandboxPageBadge {
  tone: "warn" | "danger";
  count?: number;
  label: string;
}

export interface SandboxBadgeWords {
  heldChanges: (count: number) => string;
  setupFailed: string;
  warning: string;
  imageWaiting: string;
  imageInvalid: string;
  foldersWaiting: string;
  foldersIssue: (count: number) => string;
}

export interface SandboxPendingBanner {
  page: SandboxPage;
  tone: "warn" | "danger";
  text: string;
}

export interface SandboxBadgeInput {
  setup: SandboxSetup;
  heldChanges?: readonly HeldChange[];
  hasProfileWarning?: boolean;
  hasBlockers?: boolean;
  needsSharedKernelApproval?: boolean;
  inWorktrees?: number;
  imageFile: ImageFileOfSandbox | null;
  sandboxFolders: SandboxFolders;
}

/** Per-tab badges for actionable sandbox state so pending items stay visible from any page. */
export function sandboxPageBadges(
  { setup, heldChanges = [], hasProfileWarning = false, hasBlockers = false, needsSharedKernelApproval = false, inWorktrees = 0, imageFile, sandboxFolders }: SandboxBadgeInput,
  words: SandboxBadgeWords,
): Partial<Record<SandboxPage, SandboxPageBadge>> {
  const badges: Partial<Record<SandboxPage, SandboxPageBadge>> = {};

  const heldCount = heldChanges.length;
  const setupFailed = setup.stage === "failed";
  const hasDanger = setupFailed || hasBlockers || needsSharedKernelApproval;
  const hasWarning = hasProfileWarning || hasBlockers || needsSharedKernelApproval || inWorktrees > 0;
  if (heldCount > 0 || setupFailed || hasWarning) {
    const label = [
      heldCount > 0 ? words.heldChanges(heldCount) : null,
      setupFailed ? words.setupFailed : null,
      hasWarning ? words.warning : null,
    ]
      .filter((part): part is string => part !== null)
      .join(" ");
    badges.general = {
      tone: hasDanger ? "danger" : "warn",
      count: heldCount > 0 ? heldCount : undefined,
      label,
    };
  }

  if (imageFile && "problem" in imageFile.file.read) {
    badges.image = { tone: "danger", label: words.imageInvalid };
  } else if (imageFile?.waiting) {
    badges.image = { tone: "warn", label: words.imageWaiting };
  }

  const problemFolders = sandboxFolders.folders.filter(({ state }) => state.kind === "missing" || state.kind === "refused");
  const hasRefused = problemFolders.some(({ state }) => state.kind === "refused");
  if (problemFolders.length > 0 || sandboxFolders.waiting) {
    const label = [
      problemFolders.length > 0 ? words.foldersIssue(problemFolders.length) : null,
      sandboxFolders.waiting ? words.foldersWaiting : null,
    ]
      .filter((part): part is string => part !== null)
      .join(" ");
    badges.folders = {
      tone: hasRefused ? "danger" : "warn",
      count: problemFolders.length > 0 ? problemFolders.length : undefined,
      label,
    };
  }

  return badges;
}

const BANNER_PAGES: readonly SandboxPage[] = ["image", "folders"];

/** Actionable items sitting on another page, pinned above the tabs with a link to jump straight there. */
export function sandboxPendingBanners(badges: Partial<Record<SandboxPage, SandboxPageBadge>>, currentPage: WorkspaceSandboxPage): SandboxPendingBanner[] {
  const banners: SandboxPendingBanner[] = [];
  for (const page of BANNER_PAGES) {
    if (page === currentPage) continue;
    const badge = badges[page];
    if (badge) banners.push({ page, tone: badge.tone, text: badge.label });
  }
  return banners;
}
