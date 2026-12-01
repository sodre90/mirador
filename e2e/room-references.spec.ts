import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { addWorkspace, createProfile, createRoom, nameOwnProfile, signIn } from "./helpers.ts";
import { TestHost, writeBunProgram } from "./test-host.ts";

const host = new TestHost({ fakePrograms: true });
const promptsFile = () => join(host.root, "builder-prompts");
const recordedPrompts = () => readFileSync(promptsFile(), "utf8");

test.beforeAll(async () => {
  writeBunProgram(host.fakeProgramsDir, "opencode", join(import.meta.dirname, "fake-acp-agent.ts"));
  writeFileSync(promptsFile(), "");
  await host.start();
});

test.afterAll(async () => {
  await host.stop();
  await host.cleanUp();
});

const roomComposer = (page: Page) => page.getByRole("textbox", { name: "Write in Workshop, @ tags an agent…" });

test("humans and agents link messages and threads with #seq, # picker, click-to-insert, clickable quotes, and thread context", async ({ page }) => {
  await signIn(page, host);
  await nameOwnProfile(page, "Ann");
  await addWorkspace(page, host.projectDir);
  const profiles = await createProfile(page, "Builder", `OPENCODE_FAKE_ACP_PROMPTS=${promptsFile()}`, "", "opencode");
  await profiles.getByRole("button", { name: "Close" }).click();
  await createRoom(page, "Workshop", ["Builder"]);

  const composer = roomComposer(page);

  await test.step("messages display #seq badges and clicking one inserts #seq into the room composer", async () => {
    await composer.fill("Emoji feature announcement");
    await composer.press("Enter");
    const first = page.locator('.room-timeline .room-entry[data-room-seq="1"]');
    await expect(first).toContainText("Emoji feature announcement");
    await expect(first.locator('button.room-message-seq[data-room-seq-button="1"]')).toHaveText("#1");

    await first.locator('button.room-message-seq[data-room-seq-button="1"]').click();
    await expect(composer).toHaveValue("#1 ");
    await composer.fill("");
  });

  await test.step("agent receives link guidance and replies with clickable #1 reference", async () => {
    await composer.fill("@Bu");
    await page.getByRole("listbox", { name: "Agents and people of the room" }).getByRole("option", { name: "@Builder" }).click();
    await composer.pressSequentially("SAY Reacted to #1-ra and kept `#1` and #999 plain");
    await composer.press("Enter");
    const promptEntry = page.locator('.room-timeline .room-entry[data-room-seq="2"]');
    await expect(promptEntry.locator(".room-thread-summary")).toContainText("Reacted to #1-ra");
    await promptEntry.locator(".room-thread-summary-main").click();
    const threadAside = page.locator("aside.room-thread");
    const answer = threadAside.locator(".message.agent").first();
    await expect(answer).toContainText("Reacted to #1-ra");

    const refButton = answer.locator('button.room-ref-link[data-room-ref-kind="message"][data-room-ref-seq="1"]');
    await expect(refButton).toHaveText("#1");
    await expect(answer.locator('button.room-ref-link[data-room-ref-seq="999"]')).toHaveCount(0);
    await expect(answer.locator("code", { hasText: "#1" })).toBeVisible();

    await refButton.click();
    await expect(page.locator('.room-timeline .room-entry[data-room-seq="1"]')).toHaveClass(/highlighted/);
    await threadAside.getByRole("button", { name: "Close thread" }).click();

    expect(recordedPrompts()).toContain("write #12 to link a message, or thread #12 to link directly to its thread");
  });

  await test.step("composer # picker filters messages and threads and inserts thread #2; clicking thread #2 opens the thread", async () => {
    await composer.fill("Check ");
    await composer.pressSequentially("#2");
    const menu = page.locator("#room-references");
    await expect(menu).toBeVisible();
    await expect(menu).toContainText("#2");
    await expect(menu).toContainText("thread #2");

    await menu.getByRole("option", { name: /thread #2/i }).click();
    await expect(composer).toHaveValue("Check thread #2 ");
    await composer.press("Enter");

    const humanRefMsg = page.locator('.room-timeline .room-entry[data-room-seq="4"]');
    const threadLink = humanRefMsg.locator('button.room-ref-link.room-ref-thread[data-room-ref-seq="2"]');
    await expect(threadLink).toHaveText("thread #2");

    await threadLink.click();
    const threadAside = page.locator("aside.room-thread");
    await expect(threadAside).toBeVisible();
    await expect(threadAside.locator('button.room-thread-ref-button[data-thread-ref-seq="2"]')).toHaveText("#2");

    await threadAside.locator('button.room-thread-ref-button[data-thread-ref-seq="2"]').click();
    await expect(composer).toHaveValue("thread #2 ");
    await composer.fill("");
  });

  await test.step("follow-up in thread gets thread framing for the agent, and clicking its #seq from the room re-opens the thread", async () => {
    const threadAside = page.locator("aside.room-thread");
    await threadAside.locator(".room-thread-tag-chip", { hasText: "@Builder" }).click();
    const threadComposer = threadAside.getByRole("textbox", { name: "Reply in thread — tag @Builder to ask it…" });
    await threadComposer.pressSequentially("SAY Replied inside thread #2 after #1");
    await threadComposer.press("Enter");

    const followUpTurn = threadAside.locator(".room-thread-turn", { hasText: "Replied inside thread #2 after #1" });
    await expect(followUpTurn.locator(".message.agent")).toContainText("Replied inside thread #2 after #1");
    await followUpTurn.locator(".room-thread-share-row").getByRole("button", { name: "Share to room" }).click();

    const followUpAnswer = page.locator('.room-timeline .room-entry[data-room-seq="6"]');
    await expect(followUpAnswer).toContainText("Replied inside thread #2 after #1");

    // Quote on #6 references follow-up #5 (which isn't directly above #6 in the main room timeline); clicking it opens the thread.
    const quoteBtn = followUpAnswer.locator("button.room-quote-link");
    await expect(quoteBtn).toContainText("#5");

    await threadAside.getByRole("button", { name: "Close thread" }).click();
    await expect(threadAside).toBeHidden();

    // Clicking the quote jumps into the thread to #5.
    await quoteBtn.click();
    await expect(threadAside).toBeVisible();
    await expect(threadAside.locator('.room-entry[data-room-seq="5"]')).toHaveClass(/highlighted/);

    // Close thread and jump to #5 via a human #5 reference in the main room.
    await threadAside.getByRole("button", { name: "Close thread" }).click();
    await expect(threadAside).toBeHidden();

    await composer.fill("Look at #5 please");
    await composer.press("Enter");
    const jumpMsg = page.locator('.room-timeline .room-entry[data-room-seq="7"]');
    await jumpMsg.locator('button.room-ref-link[data-room-ref-seq="5"]').click();
    await expect(threadAside).toBeVisible();
    await expect(threadAside.locator('.room-entry[data-room-seq="5"]')).toHaveClass(/highlighted/);

    // Agent prompt for the follow-up included thread framing context.
    expect(recordedPrompts()).toContain("#5 [owner] Ann,");
    expect(recordedPrompts()).toContain("(in thread #2):");
  });

  await test.step("scrolling away after jumping into a thread does not jump back on room updates or reopen", async () => {
    const threadAside = page.locator("aside.room-thread");
    const threadTimeline = threadAside.locator(".timeline");
    const threadComposer = threadAside.getByRole("textbox", { name: "Reply in thread — tag @Builder to ask it…" });
    const distanceFromBottom = () => threadTimeline.evaluate((element) => element.scrollHeight - element.scrollTop - element.clientHeight);

    const filler = Array.from({ length: 14 }, (_, index) => `Thread filler line ${index + 1} to ensure vertical overflow`).join("\n");
    for (let i = 1; i <= 3; i++) {
      await threadComposer.fill(`Block ${i}\n${filler}`);
      await threadComposer.press("Enter");
      await expect(threadTimeline).toContainText(`Block ${i}`);
    }
    await expect.poll(() => threadTimeline.evaluate((element) => element.scrollHeight - element.clientHeight)).toBeGreaterThan(300);

    // Jump to #2 (the top of thread #2) from the main room and wait for the smooth scroll to finish.
    const threadLink = page.locator('.room-timeline .room-entry[data-room-seq="4"] button.room-ref-link.room-ref-thread[data-room-ref-seq="2"]');
    await threadLink.click();
    await expect.poll(async () => {
      return threadTimeline.evaluate((element) => {
        const target = element.querySelector('[data-room-seq="2"]');
        if (!target) return false;
        const containerRect = element.getBoundingClientRect();
        const targetRect = target.getBoundingClientRect();
        return targetRect.top >= containerRect.top - 2 && targetRect.bottom <= containerRect.bottom + 2;
      });
    }).toBe(true);
    await threadTimeline.evaluate(
      (element) =>
        new Promise<void>((resolve) => {
          let last = element.scrollTop;
          let quiet = 0;
          const check = () => {
            if (Math.abs(element.scrollTop - last) < 1) {
              if (++quiet >= 3) return resolve();
            } else {
              last = element.scrollTop;
              quiet = 0;
            }
            requestAnimationFrame(check);
          };
          requestAnimationFrame(check);
        }),
    );
    expect(await distanceFromBottom()).toBeGreaterThan(150);

    // Scroll back to the bottom, then trigger Room re-renders via new room messages.
    await threadTimeline.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await expect.poll(distanceFromBottom).toBeLessThan(2);

    await composer.fill("Room activity while reading the bottom of the thread");
    await composer.press("Enter");
    await expect(page.locator(".room-timeline")).toContainText("Room activity while reading the bottom of the thread");

    // Wait a moment for any stray requestAnimationFrame / smooth scroll to fire; scroll must stay at the bottom.
    await page.waitForTimeout(300);
    expect(await distanceFromBottom()).toBeLessThan(2);

    // Closing and reopening the thread normally should open at the bottom, not replay the previous jump.
    await threadAside.getByRole("button", { name: "Close thread" }).click();
    await expect(threadAside).toBeHidden();
    await page.locator('.room-timeline .room-entry[data-room-seq="2"] .room-thread-summary-main').click();
    await expect(threadAside).toBeVisible();
    await page.waitForTimeout(300);
    expect(await distanceFromBottom()).toBeLessThan(2);
  });
});
