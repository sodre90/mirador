import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { addWorkspace, copiedInvite, createProfile, joinRoom, nameMachine, nameOwnProfile, openSettings, reachedAtOwnPort, sendMessage, signIn, startConversation, waitForTurnToEnd } from "./helpers.ts";
import { TestHost, writeBunProgram } from "./test-host.ts";

/** The owner's machine, whose conversation is shared, which the reader's Mirador reaches at its address. */
const owners = new TestHost({ fakePrograms: true, environment: reachedAtOwnPort });
/** The reader's own Mirador. */
const readers = new TestHost();

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  writeBunProgram(owners.fakeProgramsDir, "opencode", join(import.meta.dirname, "fake-acp-agent.ts"));
  writeFileSync(join(owners.root, "builder-prompts"), "");
  await Promise.all([owners.start(), readers.start()]);
});
test.afterAll(async () => {
  await Promise.all([owners.stop(), readers.stop()]);
  await Promise.all([owners.cleanUp(), readers.cleanUp()]);
});

const shareButton = (page: Page) => page.locator(".chat-header:visible").getByRole("button", { name: "Share" });

test("the owner shares a conversation with a person, who reads it live from their own Mirador with nothing to write in, until the owner stops them reading it", async ({ page, browser }) => {
  await signIn(page, owners);
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await nameOwnProfile(page, "Ann");
  await nameMachine(page, "Ann's machine");
  const profiles = await createProfile(page, "Builder", `OPENCODE_FAKE_ACP_PROMPTS=${join(owners.root, "builder-prompts")}`, "", "opencode");
  await profiles.getByRole("button", { name: "Close" }).click();
  await addWorkspace(page, owners.projectDir, "Builder · opencode");
  await startConversation(page, { withModels: false });
  await sendMessage(page, "SAY Hello, reader.");
  await waitForTurnToEnd(page);
  await sendMessage(page, "FOLDER");
  await waitForTurnToEnd(page);

  await test.step("Settings say how long a new share lasts", async () => {
    const settings = await openSettings(page, "Conversations");
    await expect(settings.getByLabel("Shares last")).toHaveValue("30-days");
    await settings.getByLabel("Shares last").selectOption({ label: "7 days" });
    await settings.getByRole("button", { name: "Close" }).click();
  });

  const invite = await test.step("the owner shares it from its bar, with replies and step titles, until they stop it rather than for the 7 days Settings say, and invites one reader, with no role to pick or door to keep", async () => {
    await shareButton(page).click();
    const share = page.getByRole("dialog", { name: "Share this conversation" });
    await expect(share.getByRole("radio", { name: "Replies and steps" })).toBeChecked();
    await expect(share.getByLabel("Readable for")).toHaveValue("7-days");
    await share.getByLabel("Readable for").selectOption({ label: "Until you stop sharing" });
    await share.getByRole("button", { name: "Share", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: /^Invite to / });
    await expect(dialog.getByText("They only read the conversation.")).toBeVisible();
    await expect(dialog.getByRole("radio")).toHaveCount(0);
    await expect(dialog.getByText("They come in")).toHaveCount(0);
    const text = await copiedInvite(dialog);
    await dialog.getByRole("button", { name: "Done" }).click();
    return text;
  });

  await test.step("the share is no room in the owner's sidebar, and the bar shows the conversation as shared", async () => {
    await expect(page.locator(".sidebar .rooms .room-card")).toHaveCount(0);
    await expect(shareButton(page)).toHaveAttribute("aria-pressed", "true");
  });

  const reader = await browser.newPage();
  await signIn(reader, readers);
  await nameOwnProfile(reader, "Dora");
  await addWorkspace(reader, readers.projectDir);
  const readersView = reader.frameLocator('iframe[title="Ann\'s machine"]');
  const shared = readersView.locator(".shared-conversation");
  const readersPage = readersView.frameLocator(".canvas-panel:visible .canvas-frame.show iframe").locator("#plan");

  await test.step("the reader joins with the invite and reads the conversation from its start, read only, with the owner's folder hidden", async () => {
    await joinRoom(reader, invite);
    await expect(shared.locator(".message.agent")).toHaveText(["Hello, reader.", "Working in ."]);
    await expect(shared.locator(".message.user").first()).toHaveText("SAY Hello, reader.");
    await expect(shared.locator(".timeline-entry").first()).toContainText("Ann");
    await expect(shared).not.toContainText(owners.projectDir);
    await expect(shared.getByText("Read only")).toBeVisible();
    await expect(shared.locator("textarea, [contenteditable]")).toHaveCount(0);
  });

  await test.step("the owner sees who reads it", async () => {
    await shareButton(page).click();
    const share = page.getByRole("dialog", { name: "Share this conversation" });
    const readersList = share.getByRole("region", { name: "Readers" });
    await expect(readersList.getByRole("listitem").locator("span")).toHaveText(["Dora"]);
    await expect(readersList.getByRole("button", { name: "Stop Dora reading it" })).toBeVisible();
    await share.getByRole("button", { name: "Close" }).click();
  });

  await test.step("the reader follows the owner's next turn as it comes: a step's title, without its folder, and the reply", async () => {
    await sendMessage(page, `WRITE ${JSON.stringify([{ read: "{{folder}}/notes.txt" }])}`);
    await waitForTurnToEnd(page);
    await sendMessage(page, "SAY Second reply.");
    await expect(shared.locator(".message.agent").last()).toHaveText("Second reply.");
    await expect(shared.locator(".tool").filter({ hasText: "notes.txt" })).toHaveCount(1);
    await expect(shared).not.toContainText(owners.projectDir);
  });

  await test.step("the reader sees a page the agent shows as it shows it, without the owner's folder", async () => {
    await sendMessage(page, `CANVAS show ${JSON.stringify({ title: "Plan", html: `<p id="plan">Steps for ${owners.projectDir}/app.ts</p>` })}`);
    await waitForTurnToEnd(page);
    await expect(readersPage).toHaveText("Steps for app.ts");
  });

  await test.step("showing readers less takes back the steps they read, keeps the replies and the page, and keeps the share readable until the owner stops it", async () => {
    await shareButton(page).click();
    const share = page.getByRole("dialog", { name: "Share this conversation" });
    await expect(share.getByText("Readable until you stop sharing.")).toBeVisible();
    await share.getByRole("radio", { name: "Replies", exact: true }).check();
    await share.getByRole("button", { name: "Save" }).click();
    await expect(share.getByRole("button", { name: "Save" })).toBeDisabled();
    await expect(share.getByText("Readable until you stop sharing.")).toBeVisible();
    await share.getByRole("button", { name: "Close" }).click();
    await shareButton(page).click();
    await expect(share.getByRole("radio", { name: "Replies", exact: true })).toBeChecked();
    await expect(share.getByLabel("Readable for")).toHaveValue("until-stopped");
    await expect(share.getByText("Readable until you stop sharing.")).toBeVisible();
    await expect(shared.locator(".tool")).toHaveCount(0);
    await expect(shared.locator(".message.agent").filter({ hasText: "Second reply." })).toHaveCount(1);
    await expect(readersPage).toHaveText("Steps for app.ts");
  });

  await test.step("the owner stops one reader reading it, who reads it no more", async () => {
    const share = page.getByRole("dialog", { name: "Share this conversation" });
    await share.getByRole("region", { name: "Readers" }).getByRole("button", { name: "Stop Dora reading it" }).click();
    await expect(share.getByText("Nobody reads it yet.")).toBeVisible();
    await expect(shared).toHaveCount(0);
  });

  await test.step("the owner stops sharing it", async () => {
    const share = page.getByRole("dialog", { name: "Share this conversation" });
    await share.getByRole("button", { name: "Stop sharing" }).click();
    await share.locator(".share-stop-confirm").click();
    await expect(share).toBeHidden();
    await expect(shareButton(page)).toHaveAttribute("aria-pressed", "false");
  });
});
