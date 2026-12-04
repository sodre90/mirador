import { mkdirSync, realpathSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { FakeGateway, gatewayEnvironment } from "./fake-gateway.ts";
import { addWorkspace, clickWorkspaceButton, conversationSettings, createProfile, signIn } from "./helpers.ts";
import { TestHost, writeBunProgram } from "./test-host.ts";

const host = new TestHost({ fakePrograms: true });
const gateway = new FakeGateway();
const sessionsFile = () => join(host.root, "agy-sessions.json");
const alphaConfigDir = () => join(host.root, "claude-alpha");
const betaConfigDir = () => join(host.root, "claude-beta");

let alphaSessionId = "";
let betaSessionId = "";

function writeClaudeSession(configDir: string, cwd: string, title: string, said: string, when: Date) {
  const sessionId = crypto.randomUUID();
  const dir = join(configDir, "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"));
  const record = (type: "user" | "assistant", text: string, uuid: string) =>
    JSON.stringify({
      parentUuid: null,
      isSidechain: false,
      userType: "external",
      cwd,
      sessionId,
      version: "2.0.0",
      entrypoint: "cli",
      type,
      timestamp: when.toISOString(),
      uuid,
      ...(type === "user" ? { origin: { kind: "human" }, promptId: uuid } : {}),
      message: { role: type, content: [{ type: "text", text }] },
    });
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${sessionId}.jsonl`);
  writeFileSync(path, [record("user", title, "u1"), record("assistant", `Ran ${title}.`, "a1"), record("user", said, "u2"), record("assistant", `Noted: ${said}`, "a2")].join("\n") + "\n");
  utimesSync(path, when, when);
  return sessionId;
}

test.beforeAll(async () => {
  await gateway.start();
  writeBunProgram(host.fakeProgramsDir, "agy", join(import.meta.dirname, "fake-antigravity-sessions.ts"));
  await host.start();

  const projectDir = realpathSync.native(host.projectDir);
  const now = Date.now();
  alphaSessionId = writeClaudeSession(alphaConfigDir(), host.projectDirInTerminal, "Alpha work", "Check the quokka migration notes.", new Date(now - 180_000));
  betaSessionId = writeClaudeSession(betaConfigDir(), host.projectDirInTerminal, "Beta rollout", "Beta marker: 90210", new Date(now - 60_000));
  writeFileSync(
    sessionsFile(),
    JSON.stringify([
      {
        sessionId: "agy-session-01",
        cwd: projectDir,
        title: "Quokka layout polish",
        updatedAt: new Date(now - 120_000).toISOString(),
      },
    ]),
  );
});

test.afterAll(async () => {
  await host.stop();
  await host.cleanUp();
  gateway.stop();
});

test("Continue a session lets you switch profiles or browse and search across all profiles without changing the workspace's default", async ({ page }) => {
  await signIn(page, host);
  await addWorkspace(page, host.projectDir);

  let profiles = await createProfile(page, "Claude Alpha", `${gatewayEnvironment(gateway)}\nCLAUDE_CONFIG_DIR=${alphaConfigDir()}`);
  await profiles.getByRole("button", { name: "Close" }).click();
  profiles = await createProfile(page, "Claude Beta", `${gatewayEnvironment(gateway)}\nCLAUDE_CONFIG_DIR=${betaConfigDir()}`);
  await profiles.getByRole("button", { name: "Close" }).click();
  profiles = await createProfile(page, "Listed Antigravity", `AGY_PATH=${join(host.fakeProgramsDir, "agy")}\nFAKE_AGY_SESSIONS=${sessionsFile()}`, "", "Antigravity");
  await profiles.getByRole("button", { name: "Close" }).click();

  await page.getByLabel("Agent", { exact: true }).selectOption({ label: "Listed Antigravity · Antigravity" });

  await clickWorkspaceButton(page.locator(".workspace"), "Continue a session…");
  const dialog = page.getByRole("dialog", { name: "Continue a session" });
  const profilePicker = dialog.getByLabel("Profile", { exact: true });

  // Starts on the workspace's default profile (Antigravity), showing only its sessions.
  await expect(dialog.locator(".session-list li")).toHaveCount(1, { timeout: 30_000 });
  await expect(dialog.locator(".session-list li").first()).toContainText("Quokka layout polish");
  await expect(dialog.getByLabel("Search sessions by what was said in them")).toHaveCount(0);

  // Switching to another profile in the dialog lists only that profile's sessions without moving the workspace's default.
  await profilePicker.selectOption({ label: "Claude Beta · Claude Code" });
  await expect(dialog.locator(".session-list li")).toHaveCount(1, { timeout: 30_000 });
  await expect(dialog.locator(".session-list li").first()).toContainText("Beta rollout");
  await expect(dialog.locator(".session-list li", { hasText: "Alpha work" })).toHaveCount(0);
  await expect(page.getByLabel("Agent", { exact: true }).locator("option:checked")).toHaveText("Listed Antigravity · Antigravity");

  // Choosing "All profiles" merges sessions across every distinct store newest first and labels each row.
  await profilePicker.selectOption({ label: "All profiles" });
  const rows = dialog.locator(".session-list li");
  await expect(rows).toHaveCount(3, { timeout: 30_000 });
  await expect(rows.nth(0)).toContainText("Beta rollout");
  await expect(rows.nth(0).locator(".session-profile")).toHaveText("Claude Beta · Claude Code");
  await expect(rows.nth(1)).toContainText("Quokka layout polish");
  await expect(rows.nth(1).locator(".session-profile")).toHaveText("Listed Antigravity · Antigravity");
  await expect(rows.nth(2)).toContainText("Alpha work");
  await expect(rows.nth(2).locator(".session-profile")).toHaveText("Claude Alpha · Claude Code");

  // Searching across "All profiles" finds both Claude transcripts and Antigravity titles.
  const search = dialog.getByLabel("Search sessions by what was said in them");
  await search.fill("quokka");
  await expect(rows).toHaveCount(2, { timeout: 30_000 });
  await expect(rows.nth(0)).toContainText("Quokka layout polish");
  await expect(rows.nth(1)).toContainText("Alpha work");
  await expect(rows.nth(1).locator(".session-match")).toContainText("quokka migration notes");

  // Clearing the search returns to the merged list and continuing a session launches it on its own profile.
  await search.fill("");
  const betaRow = dialog.locator(".session-list li", { hasText: betaSessionId.slice(0, 8) });
  await expect(betaRow).toBeVisible({ timeout: 30_000 });
  await betaRow.getByRole("button", { name: "Continue" }).click();

  await expect(page.locator(".chat-header h2")).toContainText("Beta rollout");
  await expect(page.locator(".timeline")).toContainText("Beta marker: 90210", { timeout: 30_000 });
  await expect((await conversationSettings(page)).getByLabel("Profile", { exact: true }).locator("option:checked")).toHaveText("Claude Beta");
  await expect(page.getByLabel("Agent", { exact: true }).locator("option:checked")).toHaveText("Listed Antigravity · Antigravity");

  // Suppress unused variable lint if needed; alphaSessionId verified indirectly through its row.
  expect(alphaSessionId).toBeTruthy();
});
