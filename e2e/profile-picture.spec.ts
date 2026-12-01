import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { addWorkspace, createProfile, createRoom, openRoomSettings, openSettings, reloadFromRestartedHost, roomCard, signIn, startConversation } from "./helpers.ts";
import { TestHost, writeBunProgram } from "./test-host.ts";

const host = new TestHost({ fakePrograms: true });

test.describe.configure({ mode: "serial" });

test.beforeAll(() => {
  writeBunProgram(host.fakeProgramsDir, "pi", join(import.meta.dirname, "fake-acp-agent.ts"));
  return host.start();
});
test.afterAll(async () => {
  await host.stop();
  await host.cleanUp();
});

/** A red 40×30 PNG, the kind of file a user picks: uneven, so the square crop has something to do. */
const PICTURE = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAACgAAAAeCAYAAABe3VzdAAAARklEQVR4nO3SMREAQAgDQeTgXwWueAffhmKL9Jmbreney6v0AQcVTBtjUMG0MQYVTBtjUMG0MQYVTBtjUMG0MQYVnAPOfnupucxYpsXHxQAAAABJRU5ErkJggg==",
  "base64",
);

const userPicture = (page: Page) => page.locator(".timeline:visible .avatar.user");

test("a picture set in Settings shows next to your messages on every page and reload, and comes off again", async ({ page }) => {
  await signIn(page, host);
  await addWorkspace(page, host.projectDir);
  const conversationId = await startConversation(page);

  const settings = await openSettings(page);
  await expect(settings.getByRole("heading", { name: "Profile picture" })).toBeVisible();
  await settings.getByLabel("Profile picture").setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("not a picture") });
  await expect(settings.getByRole("alert")).toHaveText("Pick an image file.");
  await expect(settings.locator(".profile-picture-preview")).toHaveCount(0);
  await settings.getByLabel("Profile picture").setInputFiles({ name: "me.png", mimeType: "image/png", buffer: PICTURE });
  await expect(settings.getByRole("alert")).toHaveCount(0);
  await expect(settings.locator(".profile-picture-preview")).toBeVisible();

  await host.stop();
  execFileSync("bun", [
    join(import.meta.dirname, "seed-events.ts"),
    join(host.dataDir, "state.sqlite"),
    conversationId,
    JSON.stringify([{ type: "user-message", text: "hello from the seeded turn" }]),
  ]);
  await host.start();
  await reloadFromRestartedHost(page);

  const picture = userPicture(page).locator("img");
  await expect(picture).toBeVisible();
  await expect(picture).toHaveJSProperty("naturalWidth", 128);
  await expect(picture).toHaveCSS("border-radius", "7px");
  await expect(userPicture(page).locator("svg")).toHaveCount(0);

  await page.reload();
  await expect(picture).toBeVisible();

  const reopened = await openSettings(page);
  await expect(reopened.locator(".profile-picture-preview")).toBeVisible();
  await reopened.getByRole("button", { name: "Remove" }).click();
  await expect(reopened.locator(".profile-picture-preview")).toHaveCount(0);
  await reopened.getByRole("button", { name: "Close" }).click();

  await expect(userPicture(page).locator("svg")).toBeVisible();
  await expect(userPicture(page).locator("img")).toHaveCount(0);
});

test("everyone in a room sees the owner's and each member's profile picture on their messages", async ({ page, browser }) => {
  const mia = host.admitPerson("Mia");
  await signIn(page, host);
  await createRoom(page, "Pictures", []);
  const roomDialog = await openRoomSettings(page, "Pictures");
  await roomDialog.getByRole("combobox", { name: "Add someone you let in before" }).selectOption({ label: "Mia" });
  await roomDialog.getByRole("button", { name: "Close" }).click();

  const settings = await openSettings(page);
  await settings.getByLabel("Profile picture").setInputFiles({ name: "owner.png", mimeType: "image/png", buffer: PICTURE });
  await expect(settings.locator(".profile-picture-preview")).toBeVisible();
  await settings.getByRole("button", { name: "Close" }).click();

  const ownerComposer = page.getByRole("textbox", { name: "Write in Pictures, @ tags an agent…" });
  await ownerComposer.fill("hello from owner");
  await ownerComposer.press("Enter");

  const miaContext = await browser.newContext();
  await miaContext.addCookies([mia.cookie]);
  const miaPage = await miaContext.newPage();
  await miaPage.goto(host.origin);
  await roomCard(miaPage, "Pictures").click();

  const ownerMessageFor = (p: Page) => p.locator(".room-timeline .room-entry").filter({ hasText: "hello from owner" });
  const miaMessageFor = (p: Page) => p.locator(".room-timeline .room-entry").filter({ hasText: "hello from mia" });

  await expect(ownerMessageFor(page).locator(".avatar.user img")).toBeVisible();
  await expect(ownerMessageFor(miaPage).locator(".avatar.user img")).toBeVisible();

  const miaComposer = miaPage.getByRole("textbox", { name: "Write in Pictures, @ tags an agent…" });
  await miaComposer.fill("hello from mia");
  await miaComposer.press("Enter");
  await expect(miaMessageFor(page).locator(".avatar.user")).toHaveText("MI");
  await expect(miaMessageFor(miaPage).locator(".avatar.user")).toHaveText("MI");

  await miaPage.getByRole("button", { name: "Your profile" }).click();
  const profileModal = miaPage.getByRole("dialog", { name: "Your profile" });
  await profileModal.getByLabel("Profile picture").setInputFiles({ name: "mia.png", mimeType: "image/png", buffer: PICTURE });
  await expect(profileModal.locator(".profile-picture-preview")).toBeVisible();
  await miaPage.keyboard.press("Escape");
  await expect(profileModal).toBeHidden();

  await expect(miaMessageFor(miaPage).locator(".avatar.user img")).toBeVisible();
  await expect(miaMessageFor(page).locator(".avatar.user img")).toBeVisible();

  await miaPage.getByRole("button", { name: "Your profile" }).click();
  await profileModal.getByRole("button", { name: "Remove" }).click();
  await expect(profileModal.locator(".profile-picture-preview")).toHaveCount(0);
  await miaPage.keyboard.press("Escape");
  await expect(profileModal).toBeHidden();

  await expect(miaMessageFor(miaPage).locator(".avatar.user")).toHaveText("MI");
  await expect(miaMessageFor(page).locator(".avatar.user")).toHaveText("MI");
  await miaContext.close();
});

test("agents in a room wear their owner's picture or initials with the harness mark in the corner", async ({ page }) => {
  await signIn(page, host);
  const profiles = await createProfile(page, "Helper", "", "", "pi");
  await profiles.getByRole("button", { name: "Close" }).click();
  await createRoom(page, "AgentAvatars", ["Helper"]);

  // Owner still has their picture set from the previous test: the room agent wears it with the pi badge in the corner.
  const emptyAgent = page.locator(".room-empty-agent").filter({ hasText: "@Helper" });
  await expect(emptyAgent.locator(".room-agent-avatar .room-agent-avatar-base img")).toBeVisible();
  await expect(emptyAgent.locator(".room-agent-avatar .room-agent-avatar-badge.agent-pi")).toHaveText("π");

  // Also shown in the agent card popover.
  await page.locator(".room-agents .room-agent-chip-trigger", { hasText: "Helper" }).click();
  const card = page.getByRole("dialog", { name: "Helper" });
  await expect(card.locator(".room-agent-avatar .room-agent-avatar-base img")).toBeVisible();
  await expect(card.locator(".room-agent-avatar .room-agent-avatar-badge.agent-pi")).toHaveText("π");
  await page.keyboard.press("Escape");

  // Removing the owner's picture and setting a name falls back to the owner's initials + pi corner badge.
  const settings = await openSettings(page);
  await settings.getByLabel("Name", { exact: true }).fill("Olivia");
  await settings.getByLabel("Name", { exact: true }).press("Enter");
  await settings.getByRole("button", { name: "Remove" }).click();
  await settings.getByRole("button", { name: "Close" }).click();

  await expect(emptyAgent.locator(".room-agent-avatar .room-agent-avatar-base img")).toHaveCount(0);
  await expect(emptyAgent.locator(".room-agent-avatar .room-agent-avatar-base")).toHaveText("OL");
  await expect(emptyAgent.locator(".room-agent-avatar .room-agent-avatar-badge.agent-pi")).toHaveText("π");
});
