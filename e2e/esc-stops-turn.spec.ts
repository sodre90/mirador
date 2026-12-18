import { expect, test, type Page } from "@playwright/test";
import { FakeClaudeApi, subscriptionEnvironment } from "./fake-claude-api.ts";
import { addWorkspace, createProfile, openSettings, sendMessage, signIn, startConversation, waitForTurnToEnd } from "./helpers.ts";
import { TestHost } from "./test-host.ts";

const host = new TestHost();
const api = new FakeClaudeApi();
const PROFILE = "escaped";

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  api.limited = false;
  await api.start();
  await host.start();
});
test.afterAll(async () => {
  await host.stop();
  await host.cleanUp();
  api.stop();
});

const composer = (page: Page) => page.locator(".composer:visible textarea");
const stopButton = (page: Page) => page.locator(".composer:visible .stop");
const cancelled = (page: Page) => page.locator(".timeline:visible").getByText("Turn ended: cancelled");

async function startWorkingTurn(page: Page, task: string) {
  api.hold();
  await sendMessage(page, task);
  await expect(stopButton(page)).toBeVisible();
  await expect.poll(() => api.held.some((entry) => entry.includes(task)), { timeout: 60_000 }).toBe(true);
}

async function chooseWhatEscDoes(page: Page, choice: "Right away" | "On a second press" | "Never") {
  const settings = await openSettings(page, "Conversations");
  await settings.getByLabel("Esc stops the turn").selectOption({ label: choice });
  await settings.getByRole("button", { name: "Close" }).click();
}

test("Esc stops the turn on a second press, by default", async ({ page }) => {
  test.setTimeout(300_000);
  await signIn(page, host);
  await addWorkspace(page, host.projectDir);
  const profiles = await createProfile(page, PROFILE, subscriptionEnvironment(api));
  await profiles.getByRole("button", { name: "Close" }).click();
  await page.getByLabel("Agent", { exact: true }).selectOption({ label: `${PROFILE} · Claude Code` });
  await startConversation(page);

  await startWorkingTurn(page, "First task");
  await expect(stopButton(page)).toHaveAttribute("data-shortcut", "Esc Esc");
  await expect(composer(page)).toHaveAttribute("placeholder", /Esc twice stops it$/);
  await test.step("an Esc that ends an input method's composition is left to it, so two of them stop nothing", async () => {
    await composer(page).dispatchEvent("keydown", { key: "Escape", isComposing: true, bubbles: true, cancelable: true });
    await composer(page).dispatchEvent("keydown", { key: "Escape", isComposing: true, bubbles: true, cancelable: true });
    await expect(stopButton(page)).toHaveText("Stop");
    await expect(cancelled(page)).toHaveCount(0);
  });
  await test.step("a single Esc asks for another and stops nothing", async () => {
    await composer(page).press("Escape");
    await expect(stopButton(page)).toHaveText("Press Esc again to stop");
    await expect(stopButton(page)).toHaveClass(/stop-armed/);
    await expect(composer(page)).toBeFocused();
    await expect(cancelled(page)).toHaveCount(0);
  });
  await test.step("the ask goes away by itself", async () => {
    await expect(stopButton(page)).toHaveText("Stop", { timeout: 10_000 });
    await expect(cancelled(page)).toHaveCount(0);
  });
  await test.step("a second Esc within the time stops the turn", async () => {
    await composer(page).press("Escape");
    await composer(page).press("Escape");
    await expect(cancelled(page)).toBeVisible();
  });
  api.answerHeld();
  await waitForTurnToEnd(page);

  await test.step("the Stop button stops at once", async () => {
    await startWorkingTurn(page, "Second task");
    await stopButton(page).click();
    await expect(cancelled(page)).toHaveCount(2);
    api.answerHeld();
    await waitForTurnToEnd(page);
  });

  await test.step("Right away stops on one Esc", async () => {
    await chooseWhatEscDoes(page, "Right away");
    await startWorkingTurn(page, "Third task");
    await expect(stopButton(page)).toHaveAttribute("data-shortcut", "Esc");
    await composer(page).press("Escape");
    await expect(cancelled(page)).toHaveCount(3);
    api.answerHeld();
    await waitForTurnToEnd(page);
  });

  await test.step("Never leaves Esc alone and does not show it on Stop", async () => {
    await chooseWhatEscDoes(page, "Never");
    await startWorkingTurn(page, "Fourth task");
    await expect(stopButton(page)).not.toHaveAttribute("data-shortcut");
    await expect(composer(page)).toHaveAttribute("placeholder", /Enter sends your message after its turn$/);
    await composer(page).press("Escape");
    await composer(page).press("Escape");
    await expect(stopButton(page)).toHaveText("Stop");
    await expect(cancelled(page)).toHaveCount(3);
    await stopButton(page).click();
    await expect(cancelled(page)).toHaveCount(4);
    api.answerHeld();
    await waitForTurnToEnd(page);
  });
});
