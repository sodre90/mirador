import { join } from "node:path";
import { expect, test, type FrameLocator, type Page } from "@playwright/test";
import { addWorkspace, createProfile, createRoom, inviteIntoRoom, joinRoom, nameMachine, nameOwnProfile, reachedAtOwnPort, signIn, startConversation } from "./helpers.ts";
import { TestHost, writeBunProgram } from "./test-host.ts";

/** Minimal valid 4x4 GIF89a image for custom room emoji upload. */
const SAMPLE_GIF = Buffer.from([
  0x47, 0x49, 0x46, 0x38, 0x39, 0x61,
  0x04, 0x00, 0x04, 0x00,
  0x80, 0x00, 0x00,
  0xff, 0x00, 0x66, 0xff, 0xff, 0xff,
  0x2c, 0x00, 0x00, 0x00, 0x00, 0x04, 0x00, 0x04, 0x00, 0x00,
  0x02, 0x02, 0x44, 0x01, 0x00,
  0x3b,
]);

const host = new TestHost({
  fakePrograms: true,
  environment: (port) => reachedAtOwnPort(port),
});
const visitors = new TestHost();

test.beforeAll(async () => {
  writeBunProgram(host.fakeProgramsDir, "opencode", join(import.meta.dirname, "fake-acp-agent.ts"));
  await Promise.all([host.start(), visitors.start()]);
});

test.afterAll(async () => {
  await Promise.all([host.stop(), visitors.stop()]);
  await Promise.all([host.cleanUp(), visitors.cleanUp()]);
});

const roomComposer = (page: Page | FrameLocator) => page.getByRole("textbox", { name: "Write in Lounge, @ tags an agent…" });

test("emojis work in regular chat and rooms via picker, :shortcode: autocomplete, live reactions, and custom room emojis", async ({ page, browser }) => {
  await signIn(page, host);
  await nameOwnProfile(page, "Ann");
  await nameMachine(page, "Ann's machine");
  await addWorkspace(page, host.projectDir);
  const profiles = await createProfile(page, "Builder", "", "", "opencode");
  await profiles.getByRole("button", { name: "Close" }).click();

  await test.step("regular chat supports the emoji picker and :shortcode: autocomplete", async () => {
    await startConversation(page, { withModels: false });
    const chatBox = page.locator(".composer:visible textarea").first();
    await expect(chatBox).toBeVisible();

    // Open emoji picker, search for rocket, pick it
    await page.getByRole("button", { name: "Insert emoji" }).click();
    const picker = page.getByRole("dialog", { name: "Emoji picker" });
    await expect(picker).toBeVisible();
    await picker.getByRole("searchbox", { name: "Search emojis" }).fill("rocket");
    await picker.getByRole("button", { name: ":rocket:" }).click();
    await expect(picker).toBeHidden();
    await expect(chatBox).toHaveValue("🚀");

    // Type :thu and accept :thumbsup: from shortcode autocomplete
    await chatBox.pressSequentially(" :thu");
    const menu = page.getByRole("listbox", { name: "Emoji suggestions" });
    await expect(menu).toBeVisible();
    await expect(menu.getByRole("option", { name: /thumbsup/ })).toBeVisible();
    await chatBox.press("Enter");
    await expect(menu).toBeHidden();
    await expect(chatBox).toHaveValue("🚀 👍 ");
  });

  await test.step("rooms support emoji picker, :shortcode: autocomplete, and live synced reactions", async () => {
    await createRoom(page, "Lounge", ["Builder"]);
    const composer = roomComposer(page);

    // Picker + shortcode autocomplete in room composer
    await page.getByRole("button", { name: "Insert emoji" }).click();
    const picker = page.getByRole("dialog", { name: "Emoji picker" });
    await picker.getByRole("searchbox", { name: "Search emojis" }).fill("tada");
    await picker.getByRole("button", { name: ":tada:" }).click();
    await expect(picker).toBeHidden();

    await composer.pressSequentially(" Ship it :roc");
    const menu = page.getByRole("listbox", { name: "Emoji suggestions" });
    await expect(menu).toBeVisible();
    await composer.press("Enter");
    await expect(menu).toBeHidden();
    await composer.press("Enter");

    const entry = page.locator(".room-timeline .room-entry").filter({ hasText: "Ship it" });
    await expect(entry).toBeVisible();
    await expect(entry).toContainText("🎉");
    await expect(entry).toContainText("🚀");

    // React to the message via quick-react bar
    await entry.hover();
    await entry.getByRole("button", { name: "Add reaction" }).click();
    const reactPicker = entry.getByRole("dialog", { name: "Emoji picker" });
    await expect(reactPicker).toBeVisible();
    await reactPicker.locator(".emoji-quick-bar").getByRole("button", { name: "🎉" }).click();
    await expect(reactPicker).toBeHidden();

    const tadaPill = entry.locator('.room-reaction[data-reaction-emoji="🎉"]');
    await expect(tadaPill).toBeVisible();
    await expect(tadaPill).toHaveAttribute("aria-pressed", "true");
    await expect(tadaPill.locator(".room-reaction-count")).toHaveText("1");
  });

  await test.step("custom room emojis upload, render inline and in reactions, and sync live to joined members", async () => {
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

      const ownerEntry = page.locator(".room-timeline .room-entry").filter({ hasText: "Ship it" });
      const visitorEntry = frame.locator(".room-timeline .room-entry").filter({ hasText: "Ship it" });

      // Dora sees Ann's 🎉 reaction and toggles hers on -> count becomes 2 on both pages
      const visitorTada = visitorEntry.locator('.room-reaction[data-reaction-emoji="🎉"]');
      await expect(visitorTada.locator(".room-reaction-count")).toHaveText("1");
      await visitorTada.click();
      await expect(visitorTada.locator(".room-reaction-count")).toHaveText("2");
      await expect(ownerEntry.locator('.room-reaction[data-reaction-emoji="🎉"] .room-reaction-count')).toHaveText("2");

      // Ann toggles her 🎉 off -> count returns to 1 on both pages
      await ownerEntry.locator('.room-reaction[data-reaction-emoji="🎉"]').click();
      await expect(ownerEntry.locator('.room-reaction[data-reaction-emoji="🎉"] .room-reaction-count')).toHaveText("1");
      await expect(visitorTada.locator(".room-reaction-count")).toHaveText("1");

      // Owner uploads a custom room emoji from the picker
      await page.getByRole("button", { name: "Insert emoji" }).click();
      const picker = page.getByRole("dialog", { name: "Emoji picker" });
      await picker.getByRole("button", { name: "+ Room emojis" }).click();
      await picker.locator('input[type="file"]').setInputFiles({
        name: "Party Parrot.gif",
        mimeType: "image/gif",
        buffer: SAMPLE_GIF,
      });
      await expect(picker.getByRole("textbox", { name: "Shortcode name" })).toHaveValue("party_parrot");
      await picker.getByRole("button", { name: "Upload" }).click();
      await expect(picker.getByRole("button", { name: ":party_parrot:" })).toBeVisible();
      await page.keyboard.press("Escape");

      // Owner uses :party_parrot: via shortcode autocomplete and sends a message
      const composer = roomComposer(page);
      await composer.focus();
      await composer.pressSequentially("Yay :party_");
      const menu = page.getByRole("listbox", { name: "Emoji suggestions" });
      await expect(menu.getByRole("option", { name: ":party_parrot:" })).toBeVisible();
      await composer.press("Enter");
      await composer.press("Enter");

      // Both Ann and Dora see the inline custom emoji image rendered and loaded
      const ownerCustomImg = page.locator('.room-timeline img.inline-custom-emoji[alt=":party_parrot:"]');
      const visitorCustomImg = frame.locator('.room-timeline img.inline-custom-emoji[alt=":party_parrot:"]');
      await expect(ownerCustomImg).toBeVisible();
      await expect(visitorCustomImg).toBeVisible();
      await expect
        .poll(() => visitorCustomImg.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0))
        .toBe(true);

      // Dora reacts to that message with the custom room emoji
      const visitorYay = frame.locator(".room-timeline .room-entry").filter({ hasText: "Yay" });
      await visitorYay.hover();
      await visitorYay.getByRole("button", { name: "Add reaction" }).click();
      const visitorReactPicker = visitorYay.getByRole("dialog", { name: "Emoji picker" });
      await visitorReactPicker.getByRole("button", { name: ":party_parrot:" }).click();

      const ownerCustomPill = page.locator('.room-reaction[data-reaction-emoji=":party_parrot:"]');
      await expect(ownerCustomPill).toBeVisible();
      await expect(ownerCustomPill.locator("img.room-reaction-custom")).toBeVisible();
      await expect(ownerCustomPill.locator(".room-reaction-count")).toHaveText("1");
    } finally {
      await visitor.close();
    }
  });
});
