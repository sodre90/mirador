import { realpathSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { expect, test } from "@playwright/test";
import { addWorkspace, clickWorkspaceButton, createProfile, signIn } from "./helpers.ts";
import { TestHost, writeBunProgram } from "./test-host.ts";

const host = new TestHost({ fakePrograms: true });
const sessionsFile = () => join(host.root, "agy-sessions.json");

test.beforeAll(async () => {
  writeBunProgram(host.fakeProgramsDir, "agy", join(import.meta.dirname, "fake-antigravity-sessions.ts"));
  await host.start();
});
test.afterAll(async () => {
  await host.stop();
  await host.cleanUp();
});

test("Continue a session shows Antigravity's newest worktree sessions first even when older project-folder sessions come first in session/list", async ({ page }) => {
  await signIn(page, host);
  await addWorkspace(page, host.projectDir);
  const workspaceId = await page.locator("section.workspace").first().getAttribute("data-reorder-id");
  expect(workspaceId).toBeTruthy();

  const projectDir = realpathSync.native(host.projectDir);
  const folderName = `${basename(host.projectDir).replace(/[^\p{L}\p{N}._-]+/gu, "-")}-${workspaceId!.slice(0, 8)}`;
  const worktreesDir = join(realpathSync.native(host.dataDir), "worktrees", folderName);

  const now = Date.now();
  const oldFolderSessions = Array.from({ length: 30 }, (_, i) => ({
    sessionId: `old-folder-${String(i).padStart(2, "0")}`,
    cwd: projectDir,
    title: `Old project session ${i}`,
    updatedAt: new Date(now - (15 + i) * 86_400_000).toISOString(),
  }));
  const sessions = [
    ...oldFolderSessions,
    {
      sessionId: "other-project-01",
      cwd: join(host.root, "another-project"),
      title: "Other project session",
      updatedAt: new Date(now - 1_000).toISOString(),
    },
    {
      sessionId: "recent-wt-01",
      cwd: join(worktreesDir, "1111aaaa"),
      title: "Recent worktree conversation",
      updatedAt: new Date(now - 60_000).toISOString(),
    },
    {
      sessionId: "recent-wt-02",
      cwd: join(worktreesDir, "2222bbbb"),
      title: "Earlier today worktree",
      updatedAt: new Date(now - 120_000).toISOString(),
    },
  ];
  writeFileSync(sessionsFile(), JSON.stringify(sessions));

  const env = `AGY_PATH=${join(host.fakeProgramsDir, "agy")}\nFAKE_AGY_SESSIONS=${sessionsFile()}`;
  const profiles = await createProfile(page, "Listed Antigravity", env, "", "Antigravity");
  await profiles.getByRole("button", { name: "Close" }).click();
  await page.getByLabel("Agent", { exact: true }).selectOption({ label: "Listed Antigravity · Antigravity" });

  await clickWorkspaceButton(page.locator(".workspace"), "Continue a session…");
  const dialog = page.getByRole("dialog", { name: "Continue a session" });
  const rows = dialog.locator(".session-list li");
  await expect(rows).toHaveCount(30, { timeout: 30_000 });
  await expect(rows.nth(0)).toContainText("Recent worktree conversation");
  await expect(rows.nth(0).locator(".session-worktree")).toBeVisible();
  await expect(rows.nth(1)).toContainText("Earlier today worktree");
  await expect(rows.nth(2)).toContainText("Old project session 0");
  await expect(dialog.locator(".session-list li", { hasText: "Old project session 29" })).toHaveCount(0);
  await expect(dialog.locator(".session-list li", { hasText: "Other project session" })).toHaveCount(0);
});
