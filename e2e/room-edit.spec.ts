import { expect, test, type FrameLocator, type Page } from "@playwright/test";
import { addWorkspace, createRoom, inviteIntoRoom, joinRoom, nameMachine, nameOwnProfile, reachedAtOwnPort, signIn } from "./helpers.ts";
import { TestHost } from "./test-host.ts";

const host = new TestHost({
  environment: (port) => reachedAtOwnPort(port),
});
const visitors = new TestHost();

test.beforeAll(async () => {
  await Promise.all([host.start(), visitors.start()]);
});

test.afterAll(async () => {
  await Promise.all([host.stop(), visitors.stop()]);
  await Promise.all([host.cleanUp(), visitors.cleanUp()]);
});

const roomComposer = (page: Page | FrameLocator) => page.getByRole("textbox", { name: "Write in Lounge, @ tags an agent…" });

test("pressing Up Arrow in an empty room or thread composer edits your last message in place and syncs to everyone", async ({ page, browser }) => {
  await signIn(page, host);
  await nameOwnProfile(page, "Ann");
  await nameMachine(page, "Ann's machine");
  await addWorkspace(page, host.projectDir);
  await createRoom(page, "Lounge", []);

  await test.step("Up Arrow in an empty room composer opens the inline editor on your last message, Escape cancels, and Enter saves", async () => {
    const composer = roomComposer(page);
    await composer.fill("First room note");
    await composer.press("Enter");
    await composer.fill("Secnod room note");
    await composer.press("Enter");

    const entries = page.locator(".room-timeline .room-entry");
    await expect(entries).toHaveCount(2);

    // Non-empty composer: Up Arrow must not enter edit mode.
    await composer.fill("Still typing");
    await composer.press("ArrowUp");
    await expect(page.locator(".room-message-editor")).toHaveCount(0);

    // Clear composer and press Up Arrow -> opens inline editor on the second message.
    await composer.fill("");
    await composer.press("ArrowUp");
    const editor = entries.nth(1).locator(".room-edit-input");
    await expect(editor).toBeVisible();
    await expect(editor).toBeFocused();
    await expect(editor).toHaveValue("Secnod room note");

    // Escape cancels without modifying text or adding (edited), and returns focus to the composer.
    await editor.fill("Discarded change");
    await editor.press("Escape");
    await expect(page.locator(".room-message-editor")).toHaveCount(0);
    await expect(entries.nth(1)).toContainText("Secnod room note");
    await expect(entries.nth(1).locator(".room-message-edited")).toHaveCount(0);
    await expect(composer).toBeFocused();

    // Up Arrow again, fix typo, and press Enter to save.
    await composer.press("ArrowUp");
    await expect(editor).toBeVisible();
    await editor.fill("Second room note");
    await editor.press("Enter");
    await expect(page.locator(".room-message-editor")).toHaveCount(0);
    await expect(entries.nth(1)).toContainText("Second room note");
    await expect(entries.nth(1).locator(".room-message-edited")).toHaveText("(edited)");
    await expect(composer).toBeFocused();

    // Clicking Edit on an earlier message edits that specific message via the Save button.
    await entries.nth(0).hover();
    await entries.nth(0).getByRole("button", { name: "Edit message" }).click();
    const firstEditor = entries.nth(0).locator(".room-edit-input");
    await expect(firstEditor).toBeVisible();
    await firstEditor.fill("First room note (updated)");
    await entries.nth(0).getByRole("button", { name: "Save" }).click();
    await expect(entries.nth(0)).toContainText("First room note (updated)");
    await expect(entries.nth(0).locator(".room-message-edited")).toHaveText("(edited)");

    // Survives page reload.
    await page.reload();
    await expect(page.getByRole("heading", { name: "# Lounge" })).toBeVisible();
    await expect(entries.nth(0)).toContainText("First room note (updated)");
    await expect(entries.nth(0).locator(".room-message-edited")).toHaveText("(edited)");
    await expect(entries.nth(1)).toContainText("Second room note");
    await expect(entries.nth(1).locator(".room-message-edited")).toHaveText("(edited)");
  });

  await test.step("Up Arrow in an empty thread composer edits your latest thread reply and Escape keeps the thread open", async () => {
    const entries = page.locator(".room-timeline .room-entry");
    await entries.nth(1).hover();
    await entries.nth(1).getByRole("button", { name: "Reply in thread" }).click();
    const thread = page.getByRole("complementary", { name: "Thread" });
    await expect(thread).toBeVisible();

    const threadComposer = thread.getByRole("textbox", { name: "Reply in thread, @ tags an agent…" });
    await threadComposer.fill("Thraed reply");
    await threadComposer.press("Enter");
    await expect(thread.locator(".room-entry")).toHaveCount(2);

    // Up Arrow in empty thread composer edits the thread reply.
    await threadComposer.press("ArrowUp");
    const threadEditor = thread.locator(".room-entry").nth(1).locator(".room-edit-input");
    await expect(threadEditor).toBeVisible();
    await expect(threadEditor).toBeFocused();
    await expect(threadEditor).toHaveValue("Thraed reply");

    // Escape cancels editing without closing the thread panel.
    await threadEditor.press("Escape");
    await expect(thread).toBeVisible();
    await expect(thread.locator(".room-message-editor")).toHaveCount(0);
    await expect(threadComposer).toBeFocused();

    // Edit and save with Enter.
    await threadComposer.press("ArrowUp");
    await threadEditor.fill("Thread reply fixed");
    await threadEditor.press("Enter");
    await expect(thread.locator(".room-entry").nth(1)).toContainText("Thread reply fixed");
    await expect(thread.locator(".room-entry").nth(1).locator(".room-message-edited")).toHaveText("(edited)");
    await thread.getByRole("button", { name: "Close thread" }).click();
    await expect(thread).toHaveCount(0);
  });

  await test.step("edits sync live between people in the room, and Up Arrow skips other people's messages", async () => {
    const invite = await inviteIntoRoom(page, "Lounge", { role: "Member" });
    const visitor = await browser.newPage();
    try {
      await signIn(visitor, visitors);
      await nameOwnProfile(visitor, "Dora");
      await addWorkspace(visitor, visitors.projectDir);
      const join = await joinRoom(visitor, invite);
      await expect(join).toHaveCount(0);

      const frame = visitor.frameLocator('iframe[title="Ann\'s machine"]');
      await expect(frame.getByRole("heading", { name: "# Lounge" })).toBeVisible();
      await expect(frame.locator(".room-timeline .room-entry").nth(1)).toContainText("Second room note");
      // Dora cannot edit Ann's messages.
      await expect(frame.locator(".room-timeline .room-entry").nth(1).getByRole("button", { name: "Edit message" })).toHaveCount(0);

      // Dora sends a message and edits it via Up Arrow.
      const doraComposer = roomComposer(frame);
      await doraComposer.fill("Hi from Droa");
      await doraComposer.press("Enter");
      await expect(page.locator(".room-timeline .room-entry")).toHaveCount(3);
      await expect(page.locator(".room-timeline .room-entry").nth(2)).toContainText("Hi from Droa");

      await doraComposer.press("ArrowUp");
      const doraEditor = frame.locator(".room-timeline .room-entry").nth(2).locator(".room-edit-input");
      await expect(doraEditor).toBeVisible();
      await doraEditor.fill("Hi from Dora");
      await doraEditor.press("Enter");

      // Ann sees Dora's edit live.
      await expect(page.locator(".room-timeline .room-entry").nth(2)).toContainText("Hi from Dora");
      await expect(page.locator(".room-timeline .room-entry").nth(2).locator(".room-message-edited")).toHaveText("(edited)");

      // Ann presses Up Arrow in her empty composer: it skips Dora's message (#3) and edits Ann's last message (#2).
      const annComposer = roomComposer(page);
      await annComposer.focus();
      await annComposer.press("ArrowUp");
      const annEditor = page.locator(".room-timeline .room-entry").nth(1).locator(".room-edit-input");
      await expect(annEditor).toBeVisible();
      await expect(annEditor).toHaveValue("Second room note");
      await annEditor.fill("Second room note — synced live");
      await annEditor.press("Enter");

      // Dora sees Ann's edit live.
      await expect(frame.locator(".room-timeline .room-entry").nth(1)).toContainText("Second room note — synced live");
      await expect(frame.locator(".room-timeline .room-entry").nth(1).locator(".room-message-edited")).toHaveText("(edited)");
    } finally {
      await visitor.close();
    }
  });

  await test.step("Up Arrow also works when the formatted message box is enabled", async () => {
    await page.evaluate(() => localStorage.setItem("mirador-message-box", "formatted"));
    await page.reload();
    await expect(page.getByRole("heading", { name: "# Lounge" })).toBeVisible();

    const formatted = page.locator('.room-composer [contenteditable="true"]');
    await expect(formatted).toBeVisible();
    await formatted.click();
    await page.keyboard.press("ArrowUp");
    const annEditor = page.locator(".room-timeline .room-entry").nth(1).locator(".room-edit-input");
    await expect(annEditor).toBeVisible();
    await annEditor.fill("Edited from formatted box");
    await annEditor.press("Enter");
    await expect(page.locator(".room-timeline .room-entry").nth(1)).toContainText("Edited from formatted box");
  });
});
