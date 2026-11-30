import { expect, test } from "@playwright/test";
import { addWorkspace, createProfile, lastAgentMessage, sendMessage, signIn, startConversation, waitForTurnToEnd } from "./helpers.ts";
import { ScriptedModel, antigravityProgram, scriptedAntigravityEnvironment } from "./scripted-model.ts";
import { TestHost } from "./test-host.ts";

const host = new TestHost();
const model = new ScriptedModel();
const PROFILE = "scripted Antigravity";

test.skip(antigravityProgram() === null, "Antigravity e2e runs only where the Antigravity CLI, agy, is installed");

test.beforeAll(async () => {
  await model.start();
  await host.start();
});
test.afterAll(async () => {
  await host.stop();
  await host.cleanUp();
  model.stop();
});

test("an Antigravity subagent shows as a running subagent card whose tool calls fold inside it", async ({ page }) => {
  await signIn(page, host);
  await addWorkspace(page, host.projectDir);
  const dialog = await createProfile(page, PROFILE, scriptedAntigravityEnvironment(model, host.root), "", "Antigravity");
  await dialog.getByRole("button", { name: "Close" }).click();
  await page.getByLabel("Agent", { exact: true }).selectOption({ label: `${PROFILE} · Antigravity` });
  await startConversation(page);

  const card = page.locator(".timeline:visible .tool.subagent");
  const chip = page.locator(".chat-header:visible .subagents-running");
  const dock = page.getByRole("status", { name: "Subagents at work" });
  const permission = page.locator(".permission.pending");

  await sendMessage(page, "DELEGATE RUN echo from-antigravity-subagent");

  await expect(card).toHaveCount(1, { timeout: 60_000 });
  await expect(card).toHaveClass(/subagent-running/);
  await expect(card.locator(".subagent-task")).toHaveText("Scripted subagent");
  await expect(card.locator(".subagent-facts")).toContainText("research");
  await expect(card.locator(".subagent-facts")).toContainText("in the background");
  await expect(chip).toHaveText("◐ 1 subagent running");
  await expect(dock.locator(".subagent-task")).toHaveText("Scripted subagent");

  // Wait for the subagent's shell command permission; its card must live inside the subagent, not top-level.
  await expect(permission).toBeVisible({ timeout: 60_000 });
  await expect(page.locator(".timeline:visible > .timeline-entry > .shell")).toHaveCount(0);
  await permission.locator("button.option-allow_once").click();

  await waitForTurnToEnd(page);
  await expect(lastAgentMessage(page)).toContainText("from-antigravity-subagent", { timeout: 60_000 });
  await expect(card).toHaveClass(/subagent-done/);
  await expect(chip).toHaveCount(0);
  await expect(page.locator(".timeline:visible > .timeline-entry > .shell")).toHaveCount(0);

  await card.locator(":scope > summary").click();
  const nestedShell = card.locator(".subagent-work .shell");
  await expect(nestedShell).toHaveCount(1);
  await expect(nestedShell.locator(".shell-description")).toHaveText("Scripted call");
  await expect(nestedShell).toContainText("echo from-antigravity-subagent");
  await expect(nestedShell).toContainText("from-antigravity-subagent");

  await page.reload();
  await expect(card).toHaveCount(1, { timeout: 30_000 });
  await expect(card).toHaveClass(/subagent-done/);
  await expect(page.locator(".timeline:visible > .timeline-entry > .shell")).toHaveCount(0);
});
