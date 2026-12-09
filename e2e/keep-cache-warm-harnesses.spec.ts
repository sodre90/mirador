import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { KEEP_WARM_PROMPT } from "../host/prompt-cache-keep-alive.ts";
import { addWorkspace, createProfile, openProfiles, openProfileTab, sendMessage, signIn, signInWithWorkspace, startConversation, waitForTurnToEnd } from "./helpers.ts";
import { TestHost, writeBunProgram } from "./test-host.ts";

const KEEP_WARM_EVERY_MS = 1_500;
const KEEP_WARM_FOR_MS = 6_000;
const host = new TestHost({
  fakePrograms: true,
  environment: { MIRADOR_KEEP_WARM_EVERY_MS: String(KEEP_WARM_EVERY_MS), MIRADOR_KEEP_WARM_FOR_MS: String(KEEP_WARM_FOR_MS) },
});

const logPath = () => join(host.root, "agy-prompts.jsonl");
const missPath = () => join(host.root, "agy-cache-miss");
const prompts = (): { sessionId: string; text: string }[] =>
  existsSync(logPath())
    ? readFileSync(logPath(), "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line))
    : [];
const keepAlivesSent = () => prompts().filter(({ text }) => text === KEEP_WARM_PROMPT).length;
const row = (page: Page, conversationId: string) => page.locator(`.workspace li[data-reorder-id="${conversationId}"]`);

test.beforeAll(async () => {
  writeBunProgram(host.fakeProgramsDir, "agy", join(import.meta.dirname, "fake-warm-antigravity.ts"));
  await host.start();
});
test.afterAll(async () => {
  await host.stop();
  await host.cleanUp();
});

test("a non-Claude profile (Antigravity) keeps its prompt cache warm with hidden pings, shows kept warm on the status line, compacts when done, and stops on a cache miss", async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page, host);
  await addWorkspace(page, host.projectDir);

  const env = `AGY_PATH=${join(host.fakeProgramsDir, "agy")}\nFAKE_AGY_LOG=${logPath()}\nFAKE_AGY_MISS_FILE=${missPath()}`;

  await test.step("the Antigravity profile offers and saves Keep the prompt cache warm", async () => {
    const profiles = await createProfile(page, "Warm Antigravity", env, "", "Antigravity");
    await openProfileTab(profiles, "Defaults");
    const checkbox = profiles.getByLabel("Profile keeps the prompt cache warm");
    await expect(checkbox).not.toBeChecked();
    await checkbox.check();
    await profiles.getByRole("button", { name: "Save" }).click();
    await expect(profiles.locator(".saved")).toHaveText("Saved");
    await profiles.getByRole("button", { name: "Close" }).click();

    const reopened = await openProfiles(page);
    await reopened.locator(".profile-list li", { hasText: "Warm Antigravity" }).click();
    await openProfileTab(reopened, "Defaults");
    await expect(reopened.getByLabel("Profile keeps the prompt cache warm")).toBeChecked();
    await reopened.getByRole("button", { name: "Close" }).click();
  });

  await page.getByRole("navigation").getByLabel("Agent", { exact: true }).selectOption({ label: "Warm Antigravity · Antigravity" });
  const warm = await startConversation(page);

  await test.step("hidden keep-alives run, show kept warm beside conversation cache stats instead of a Claude countdown, and compact the long conversation at the end", async () => {
    await sendMessage(page, "hello antigravity");
    await waitForTurnToEnd(page);
    await startConversation(page);

    await expect.poll(keepAlivesSent, { timeout: 15_000 }).toBeGreaterThanOrEqual(2);
    await row(page, warm).click();

    await expect(page.locator(".timeline:visible .message.user")).toHaveText(["hello antigravity"]);
    await expect(page.locator(".timeline:visible .message.agent")).toHaveText(["Answered: hello antigravity"]);
    await expect(page.locator(".timeline:visible")).not.toContainText(KEEP_WARM_PROMPT);

    const statusline = page.locator(".statusline:visible");
    const armed = statusline.locator(".chip.prompt-cache.cache-stats.kept-warm.armed");
    await expect(armed).toHaveText(/^Cache 0% · \dm ago · \d+×$/);
    await expect(armed).toHaveAttribute("data-hint", /Next in \dm\./);

    await expect(page.locator(".timeline:visible")).toContainText("Compacted conversation.", { timeout: KEEP_WARM_FOR_MS + 15_000 });
    await expect(statusline.locator(".chip.prompt-cache.cache-stats.kept-warm.stopped")).toHaveText(/^Cache 0% · \dm ago · \d+×$/);
    await expect(statusline.locator(".chip.prompt-cache.cache-stats.kept-warm.stopped")).toHaveAttribute(
      "data-hint",
      /Compacted the conversation once keeping it warm ended\./,
    );
    const sentAtCompact = keepAlivesSent();
    await page.waitForTimeout(2 * KEEP_WARM_EVERY_MS);
    expect(keepAlivesSent()).toBe(sentAtCompact);
  });

  await test.step("a keep-alive that reports a cache miss stops further pings and explains why", async () => {
    writeFileSync(missPath(), "miss");
    const before = keepAlivesSent();
    await sendMessage(page, "second turn");
    await waitForTurnToEnd(page);
    await expect.poll(keepAlivesSent, { timeout: 10_000 }).toBe(before + 1);
    const stopped = page.locator(".statusline:visible .chip.prompt-cache.cache-stats.kept-warm.stopped");
    await expect(stopped).toHaveText(/^Cache 0% · \dm ago · 1×$/);
    await expect(stopped).toHaveAttribute("data-hint", /Stopped because the last keep-alive missed the cache\./);
    await page.waitForTimeout(2 * KEEP_WARM_EVERY_MS);
    expect(keepAlivesSent()).toBe(before + 1);
    rmSync(missPath(), { force: true });
  });
});

test("an Antigravity conversation's statusline shows the whole-conversation cache hit rate and ticks up the age since the last request", async ({ page }) => {
  await page.clock.install();
  await signInWithWorkspace(page, host);

  const agyHome = join(host.root, "agy-cache-home");
  const env = `AGY_PATH=${join(host.fakeProgramsDir, "agy")}\nFAKE_AGY_LOG=${logPath()}\nFAKE_AGY_WRITE_TRANSCRIPT=1\nHOME=${agyHome}`;
  const profiles = await createProfile(page, "Cache Stats Antigravity", env, "", "Antigravity");
  await profiles.getByRole("button", { name: "Close" }).click();

  await page.getByRole("navigation").getByLabel("Agent", { exact: true }).selectOption({ label: "Cache Stats Antigravity · Antigravity" });
  await startConversation(page);

  const statusline = page.locator(".statusline:visible");
  const cache = statusline.locator(".chip.prompt-cache.cache-stats");
  await expect(cache, "nothing before the first model request").toHaveCount(0);

  await sendMessage(page, "cold turn");
  await waitForTurnToEnd(page);
  await expect(cache).toHaveText(/^Cache 0% · 0m ago$/);

  await sendMessage(page, "cached turn");
  await waitForTurnToEnd(page);
  await expect(cache).toHaveText(/^Cache 78% · 0m ago$/);
  await expect(cache).toHaveAttribute("data-hint", /78% \(78k of 100k input tokens read from cache\).*no fixed expiry time/);

  await page.clock.fastForward("00:12:00");
  await expect(cache).toHaveText("Cache 78% · 12m ago");

  await page.clock.fastForward("01:05:00");
  await expect(cache).toHaveText("Cache 78% · 1h 17m ago");
});
