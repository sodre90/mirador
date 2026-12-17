import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { addWorkspace, createProfile, sendMessage, signIn, waitForTurnToEnd } from "./helpers.ts";
import { bunProgramPath, TestHost, writeBunProgram } from "./test-host.ts";

const host = new TestHost({ fakePrograms: true, environment: () => ({ AGY_PATH: bunProgramPath(host.fakeProgramsDir, "agy") }) });
const commandDone = join(host.root, "command-done");
const laterCommandDone = join(host.root, "later-command-done");
const commandTitle = `wait for ${commandDone}`;
const containing = (text: string) => new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));

test.beforeAll(async () => {
  writeBunProgram(host.fakeProgramsDir, "agy", join(import.meta.dirname, "fake-acp-agent.ts"), { FAKE_ACP_PROMPTS: join(host.root, "prompts") });
  await host.start();
});
test.afterAll(async () => {
  await host.stop();
  await host.cleanUp();
});

test("Stop asks again and names the command it ends when the agent can't take messages into its turn", async ({ page }) => {
  await signIn(page, host);
  await addWorkspace(page, host.projectDir);
  const profiles = await createProfile(page, "busy", "", "", "Antigravity");
  await profiles.getByRole("button", { name: "Close" }).click();
  await page.getByLabel("Agent", { exact: true }).selectOption({ label: "busy · Antigravity" });
  await page.getByRole("button", { name: "+ New conversation" }).click();

  await sendMessage(page, `TOOL UNTIL ${commandDone}`);
  await expect(page.locator(".timeline:visible .tool-in_progress")).toBeVisible();
  const stop = page.locator(".composer:visible .stop");
  const messageBox = page.locator(".composer:visible textarea");
  const status = page.locator(".chat-header:visible .badge");

  await test.step("a click asks again, naming the command, and stops nothing yet", async () => {
    await expect(stop).toHaveText("Stop");
    await expect(stop).toHaveAttribute("data-hint", containing(`which also ends the command it runs:\n${commandTitle}`));
    await expect(stop).toHaveAttribute("data-shortcut");
    await stop.click();
    await expect(stop).toHaveText("Stop and end its command?");
    await expect(stop).toHaveAttribute("data-hint", containing(`stop the agent and end the command it runs:\n${commandTitle}`));
    await expect(stop, "Esc no longer stops while it asks, so its key is not shown").not.toHaveAttribute("data-shortcut");
    await expect(status).toHaveText("running");
  });

  await test.step("Esc on the question keeps the agent running", async () => {
    await page.keyboard.press("Escape");
    await expect(stop).toHaveText("Stop");
    await expect(status).toHaveText("running");
  });

  await test.step("Esc in the message box asks too, and Enter then stops the agent and gives the message box its focus back", async () => {
    await messageBox.focus();
    await page.keyboard.press("Escape");
    await expect(stop).toHaveText("Stop and end its command?");
    await expect(stop).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(stop).toHaveText("Stopping…");
    await expect(messageBox).toBeFocused();
  });

  writeFileSync(commandDone, "");
  await waitForTurnToEnd(page);

  await test.step("a later command doesn't find Stop asking already, taking what you type", async () => {
    await sendMessage(page, `TOOL UNTIL ${laterCommandDone}`);
    await expect(stop).toHaveAttribute("data-hint", containing(`wait for ${laterCommandDone}`));
    const typed = "typing on while the agent works";
    await page.keyboard.type(typed, { delay: 20 });
    await expect(messageBox).toHaveValue(typed);
    await expect(stop).toHaveText("Stop");
    await messageBox.fill("");
  });

  await test.step("a command that ends while Stop asks gives the message box its focus back", async () => {
    await page.keyboard.press("Escape");
    await expect(stop).toBeFocused();
    writeFileSync(laterCommandDone, "");
    await waitForTurnToEnd(page);
    await expect(messageBox).toBeFocused();
  });

  await test.step("without a command running, Stop stops at once", async () => {
    await sendMessage(page, "WEDGE");
    await expect(status).toHaveText("running");
    await expect(stop).toHaveText("Stop");
    await stop.click();
    await expect(stop).toHaveText("Stopping…");
  });
});
