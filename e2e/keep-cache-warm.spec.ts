import { expect, test, type Page } from "@playwright/test";
import { KEEP_WARM_PROMPT } from "../host/prompt-cache-keep-alive.ts";
import { FakeClaudeApi, subscriptionEnvironment } from "./fake-claude-api.ts";
import { addWorkspace, conversationSettings, createProfile, openCanvasHistory, openProfiles, openProfileTab, sendMessage, signIn, startConversation, waitForTurnToEnd } from "./helpers.ts";
import { TestHost } from "./test-host.ts";

const KEEP_WARM_EVERY_MS = 3_000;
const KEEP_WARM_FOR_MS = 30_000;
const host = new TestHost({ environment: { MIRADOR_KEEP_WARM_EVERY_MS: String(KEEP_WARM_EVERY_MS), MIRADOR_KEEP_WARM_FOR_MS: String(KEEP_WARM_FOR_MS) } });
const api = new FakeClaudeApi();

test.beforeAll(async () => {
  api.limited = false;
  api.cacheWritten = "ephemeral_5m_input_tokens";
  api.cacheRead = 100_000;
  await api.start();
  await host.start();
});
test.afterAll(async () => {
  await host.stop();
  await host.cleanUp();
  api.stop();
});

const keepAlivesSent = () => api.answered.filter((typed) => typed === KEEP_WARM_PROMPT).length;
const row = (page: Page, conversationId: string) => page.locator(`.workspace li[data-reorder-id="${conversationId}"]`);

async function chooseProfile(page: Page, profile: string) {
  await page.getByRole("navigation").getByLabel("Agent", { exact: true }).selectOption({ label: `${profile} · Claude Code` });
}

test("a Claude Code profile can keep the prompt cache warm while the user is away, unseen in the conversation, and compact it after a while", async ({ page }) => {
  test.setTimeout(300_000);
  await signIn(page, host);
  await addWorkspace(page, host.projectDir);

  await test.step("a profile left as it was keeps Claude Code on its one-hour cache and sends no keep-alive", async () => {
    const profiles = await createProfile(page, "usual", subscriptionEnvironment(api));
    await openProfileTab(profiles, "Defaults");
    await expect(profiles.getByLabel("Profile keeps the prompt cache warm")).not.toBeChecked();
    await profiles.getByRole("button", { name: "Close" }).click();
    await chooseProfile(page, "usual");
    await startConversation(page);
    await sendMessage(page, "hello usual");
    await waitForTurnToEnd(page);
    await page.waitForTimeout(3 * KEEP_WARM_EVERY_MS);
    expect(keepAlivesSent()).toBe(0);
    expect(api.oneHourCacheAsked).toContain("hello usual");
  });

  await test.step("the profile keeps the setting", async () => {
    const profiles = await createProfile(page, "warm", `${subscriptionEnvironment(api)}\nCLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS=100000`);
    await openProfileTab(profiles, "Defaults");
    await profiles.getByLabel("Profile keeps the prompt cache warm").check();
    await profiles.getByRole("button", { name: "Save" }).click();
    await expect(profiles.locator(".saved")).toHaveText("Saved");
    await profiles.getByRole("button", { name: "Close" }).click();
    const reopened = await openProfiles(page);
    await reopened.locator(".profile-list li", { hasText: "warm" }).click();
    await openProfileTab(reopened, "Defaults");
    await expect(reopened.getByLabel("Profile keeps the prompt cache warm")).toBeChecked();
    await reopened.getByRole("button", { name: "Close" }).click();
  });

  await chooseProfile(page, "warm");
  const warm = await startConversation(page);

  await test.step("while the user is away, keep-alives on the five-minute cache leave the finished turn unseen and show nothing", async () => {
    api.hold();
    await sendMessage(page, "hello warm");
    await startConversation(page);
    api.answerHeld();
    await expect(row(page, warm).locator(".waiting-pill")).toHaveText("Done");
    await expect.poll(keepAlivesSent, { timeout: 30_000 }).toBeGreaterThanOrEqual(2);
    await expect(row(page, warm).locator(".waiting-pill")).toHaveText("Done");
    expect(api.oneHourCacheAsked).not.toContain("hello warm");
    expect(api.oneHourCacheAsked).not.toContain(KEEP_WARM_PROMPT);

    await row(page, warm).click();
    await expect(page.locator(".timeline:visible .message.user")).toHaveText(["hello warm"]);
    await expect(page.locator(".timeline:visible .message.agent")).toHaveCount(1);
    await expect(page.locator(".timeline:visible")).not.toContainText(KEEP_WARM_PROMPT);
  });

  await test.step("the status line merges the prompt cache countdown and active warming count into one pill, with the next ping in the tooltip", async () => {
    const keptWarm = page.locator(".statusline:visible .chip.prompt-cache.kept-warm.armed");
    await expect(keptWarm).toHaveText(/^Cache \dm · \d+×$/);
    await expect(keptWarm).toHaveAttribute(
      "data-hint",
      /Mirador kept the prompt cache warm while you were away, with \d+ short messages the conversation doesn't show.*Next in \dm\./,
    );
  });

  await test.step("a message sent while a keep-alive is being answered shows warming… and waits for it, then goes", async () => {
    api.hold();
    await expect.poll(() => api.held, { timeout: 30_000 }).toContain(KEEP_WARM_PROMPT);
    await expect(page.locator(".statusline:visible .chip.prompt-cache.kept-warm.pinging")).toHaveText(/^Cache \dm · warming…$/);
    await sendMessage(page, "back again");
    await expect(page.locator(".queue:visible .queued-text")).toHaveText(["back again"]);
    api.answerHeld();
    await waitForTurnToEnd(page);
    await expect(page.locator(".timeline:visible .message.user")).toHaveText(["hello warm", "back again"]);
    await expect(page.locator(".timeline:visible .message.agent")).toHaveCount(2);
    const armed = page.locator(".statusline:visible .chip.prompt-cache.kept-warm.armed");
    await expect(armed).toHaveText(/^Cache \dm$/);
    await expect(armed.locator(".kept-warm-dot")).toBeVisible();
    await expect(armed).toHaveAttribute("data-hint", /First keep-alive in \dm\./);
  });

  await test.step("after keeping the cache warm for as long as it may, Mirador compacts the long conversation, shows stopped state, and sends no keep-alive after", async () => {
    await expect(page.locator(".timeline:visible")).toContainText("Compact conversation", { timeout: KEEP_WARM_FOR_MS + 60_000 });
    const stopped = page.locator(".statusline:visible .chip.prompt-cache.kept-warm.stopped");
    await expect(stopped).toHaveText(/^Cache \dm · \d+×$/);
    await expect(stopped).toHaveAttribute("data-hint", /Compacted the conversation once keeping it warm ended\./);
    const sentByThen = keepAlivesSent();
    await page.waitForTimeout(3 * KEEP_WARM_EVERY_MS);
    expect(keepAlivesSent()).toBe(sentByThen);
    await expect(page.locator(".timeline:visible .message.user")).toHaveText(["hello warm", "back again"]);
  });

  await test.step("a pending ask in wait mode releases before the cache expires so keep-alives run while the question stays open", async () => {
    await chooseProfile(page, "warm");
    await startConversation(page);
    const beforeAsk = keepAlivesSent();
    await sendMessage(page, 'CALL mcp__canvas__ask {"question":"Pick one","options":[{"label":"Alpha"},{"label":"Beta"}]}');
    const question = page.locator(".canvas-panel:visible .ask");
    await expect(question.getByRole("heading", { name: "Pick one" })).toBeVisible({ timeout: 30_000 });
    await waitForTurnToEnd(page);
    await expect(question.getByRole("heading", { name: "Pick one" })).toBeVisible();
    await expect.poll(keepAlivesSent, { timeout: 30_000 }).toBeGreaterThanOrEqual(beforeAsk + 1);
    await expect(page.locator(".statusline:visible .chip.prompt-cache.kept-warm.armed")).toHaveText(/^Cache \dm · \d+×$/);
    await question.getByRole("radio", { name: "Alpha", exact: true }).check();
    await question.getByRole("button", { name: "Submit" }).click();
    await waitForTurnToEnd(page);
    await expect(page.locator(".timeline:visible .message.user").last()).toContainText("Alpha");
  });

  await test.step("changing model or effort while idle disarms keep-alive, while changing mode keeps it armed", async () => {
    await expect(page.locator(".statusline:visible .chip.kept-warm.armed")).toBeVisible();

    const pickOther = async (select: ReturnType<Page["getByLabel"]>) => {
      const current = await select.inputValue();
      const other = await select
        .locator("option")
        .evaluateAll((options, value) => options.map((option) => (option as HTMLOptionElement).value).find((candidate) => candidate !== value), current);
      expect(other).toBeTruthy();
      await select.selectOption(other!);
    };

    const settings = await conversationSettings(page);
    await pickOther(settings.getByLabel("Mode", { exact: true }));
    await expect(page.locator(".statusline:visible .chip.kept-warm.armed")).toBeVisible();

    await pickOther(settings.getByLabel("Effort", { exact: true }));
    await expect(page.locator(".statusline:visible .chip.kept-warm")).toHaveCount(0);
    const afterEffort = keepAlivesSent();
    await page.waitForTimeout(2 * KEEP_WARM_EVERY_MS);
    expect(keepAlivesSent()).toBe(afterEffort);

    await sendMessage(page, "after effort change");
    await waitForTurnToEnd(page);
    await expect(page.locator(".statusline:visible .chip.kept-warm.armed")).toBeVisible();

    const reopened = await conversationSettings(page);
    await pickOther(reopened.getByLabel("Model", { exact: true }));
    await expect(page.locator(".statusline:visible .chip.kept-warm")).toHaveCount(0);
    const afterModel = keepAlivesSent();
    await page.waitForTimeout(2 * KEEP_WARM_EVERY_MS);
    expect(keepAlivesSent()).toBe(afterModel);
  });

  await test.step("a message that joins the turn once its ask stops waiting takes the question back, so it needs you no more", async () => {
    await chooseProfile(page, "warm");
    const asking = await startConversation(page);
    const pill = row(page, asking).locator(".waiting-pill");
    await sendMessage(page, 'CALL mcp__canvas__ask {"question":"Which branch?","options":[{"label":"Main"},{"label":"Release"}]}');
    const question = page.locator(".canvas-panel:visible .ask");
    await expect(question.getByRole("heading", { name: "Which branch?" })).toBeVisible({ timeout: 30_000 });
    // Holds the reply to the ask's result, so the turn runs on with the joined message in it.
    api.hold();
    await expect(pill).toHaveText("Needs you");
    const composer = page.locator(".composer:visible textarea");
    await composer.fill("Use the main branch.");
    await composer.press("Enter");
    await expect(page.locator(".timeline:visible .message.user").last()).toContainText("Use the main branch.", { timeout: 30_000 });
    await expect(page.locator(".chat-header:visible .badge")).toHaveText("running");
    await expect(pill).toHaveCount(0);
    await expect(question).toHaveCount(0);
    api.answerHeld();
    await waitForTurnToEnd(page);
    await expect(pill).toHaveCount(0);
    const history = await openCanvasHistory(page);
    await expect(history.locator(".history-entry", { hasText: "Which branch?" })).toContainText("withdrawn");
  });
});
