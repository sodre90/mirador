import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { addWorkspace, createProfile, sendMessage, signIn, waitForTurnToEnd } from "./helpers.ts";
import { TestHost, writeBunProgram } from "./test-host.ts";

const host = new TestHost({ fakePrograms: true });
const promptsFile = () => join(host.root, "prompts");
const CANVAS_GUIDANCE = "[resource:mirador://canvas-guidance]";

test.beforeAll(async () => {
  writeBunProgram(host.fakeProgramsDir, "vibe-acp", join(import.meta.dirname, "fake-acp-agent.ts"), { FAKE_ACP_PROMPTS: promptsFile() });
  await host.start();
});

test.afterAll(async () => {
  await host.stop();
  await host.cleanUp();
});

test("a Mistral Vibe profile runs a conversation", async ({ page }) => {
  await signIn(page, host);
  await addWorkspace(page, host.projectDir);
  const profiles = await createProfile(page, "vibe", "", "", "Mistral Vibe");
  await profiles.getByRole("button", { name: "Close" }).click();
  await page.getByLabel("Agent", { exact: true }).selectOption({ label: "vibe · Mistral Vibe" });
  await page.getByRole("button", { name: "+ New conversation" }).click();

  await sendMessage(page, "SAY hello from Vibe");
  await waitForTurnToEnd(page);

  await expect(page.locator(".timeline:visible .message.agent")).toContainText("hello from Vibe");
  await expect(page.locator(".agent-vibe:visible").first()).toBeVisible();

  await sendMessage(page, "SAY again");
  await waitForTurnToEnd(page);
  await expect(page.locator(".timeline:visible .message.agent").last()).toContainText("again");
  const prompts = readFileSync(promptsFile(), "utf8");
  expect(prompts.split(CANVAS_GUIDANCE)).toHaveLength(2);
  expect(prompts.indexOf(CANVAS_GUIDANCE)).toBeLessThan(prompts.indexOf("SAY again"));
  await expect(page.locator(".timeline:visible")).not.toContainText("Canvas server instructions");
});
