import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { addWorkspace, allowNotifications, clickNotification, copiedInvite, createProfile, currentMatch, inviteIntoRoom, joinRoom, nameMachine, nameOwnProfile, notificationsShown, openSettings, primaryModifier, reachedAtOwnPort, sendMessage, signIn, startConversation, waitForTurnToEnd } from "./helpers.ts";
import { TestHost, writeBunProgram } from "./test-host.ts";

/** The owner's machine, whose conversation is shared, which the reader's Mirador reaches at its address. */
const owners = new TestHost({ fakePrograms: true, environment: reachedAtOwnPort });
/** The reader's own Mirador. */
const readers = new TestHost();
/** The Mirador of a second reader, who joins once the owner shares the conversation again. */
const secondReaders = new TestHost();
/** The Mirador of a third reader, in no other room, who waits at a share's door when it becomes a room. */
const waiters = new TestHost();

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  writeBunProgram(owners.fakeProgramsDir, "opencode", join(import.meta.dirname, "fake-acp-agent.ts"));
  writeFileSync(join(owners.root, "builder-prompts"), "");
  await Promise.all([owners.start(), readers.start(), secondReaders.start(), waiters.start()]);
});
test.afterAll(async () => {
  await Promise.all([owners.stop(), readers.stop(), secondReaders.stop(), waiters.stop()]);
  await Promise.all([owners.cleanUp(), readers.cleanUp(), secondReaders.cleanUp(), waiters.cleanUp()]);
});

const ROOM_COMPOSER = /^Write in .*, @ tags an agent…$/;

/** Shares the conversation from its right-click menu in the sidebar. */
async function shareFromItsMenu(page: Page) {
  await page.locator(".sidebar .conversation-title", { hasText: "SAY Hello, reader." }).click({ button: "right" });
  await page.getByRole("menu").getByRole("menuitem", { name: "Share conversation…" }).click();
}

/** What the conversation's header shows while it is shared, which opens the share dialog. */
const sharedBadge = (page: Page) => page.locator(".chat-header:visible .shared-badge");

/** How long a share lasts now, as its dialog's "Readable for" starts at. */
const lastsNow = (dialog: Locator) => dialog.getByLabel("Readable for").locator("option:checked");

/** The day `days` from now, as the share dialog writes it, which a share lasting so many days from now ends on. */
const dayOn = (days: number) => new Intl.DateTimeFormat("en-US", { dateStyle: "medium" }).format(Date.now() + days * 24 * 60 * 60 * 1000);

test("the owner shares a conversation with a person, who reads it live from their own Mirador with nothing to write in, until the owner stops them reading it or turns it into a room they write in", async ({ page, browser }) => {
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

  const invite = await test.step("the owner shares it from its menu in the sidebar, with replies and step titles, until they stop it rather than for the 7 days Settings say, and invites one reader from the same dialog, with no role to pick", async () => {
    await expect(sharedBadge(page)).toHaveCount(0);
    await shareFromItsMenu(page);
    const share = page.getByRole("dialog", { name: "Share this conversation" });
    await expect(share.getByRole("radio", { name: "Replies and steps" })).toBeChecked();
    await expect(share.getByLabel("Readable for")).toHaveValue("7-days");
    await share.getByLabel("Readable for").selectOption({ label: "Until you stop sharing" });
    await share.getByRole("button", { name: "Share & copy link" }).click();
    await expect(share.getByRole("button", { name: "Share & copy link" })).toHaveCount(0);
    await expect(share.getByRole("tabpanel", { name: "In a browser" })).toBeVisible();
    await expect(share.getByRole("tabpanel", { name: "In a browser" }).getByRole("button", { name: "Copied" })).toBeVisible();
    await share.getByRole("tab", { name: /^With Mirador/ }).click();
    const withMirador = share.getByRole("tabpanel", { name: /^With Mirador/ });
    await expect(withMirador.getByRole("radio")).toHaveCount(0);
    await expect(withMirador.locator(".share-mirador-summary > span")).toHaveText("1 person · At once · 1 day");
    await withMirador.getByRole("button", { name: "Options" }).click();
    await expect(withMirador.getByLabel("They come in")).toHaveValue("at-once");
    const text = await copiedInvite(share);
    await share.getByRole("button", { name: "Close" }).click();
    return text;
  });

  await test.step("the share is no room in the owner's sidebar, and the conversation's header says it is shared, with nobody reading it yet", async () => {
    await expect(page.locator(".sidebar .rooms .room-card")).toHaveCount(0);
    await expect(sharedBadge(page)).toHaveText("Shared");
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
    await expect(sharedBadge(page)).toHaveText("Shared · 1 reader");
    await sharedBadge(page).click();
    const share = page.getByRole("dialog", { name: "Share this conversation" });
    const readersList = share.getByRole("region", { name: "Readers" });
    await expect(readersList.getByRole("listitem").locator(".share-reader-name")).toHaveText(["Dora"]);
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

  await test.step("a question waiting on the owner shows read only without room voting or owner-only errors", async () => {
    await sendMessage(page, `CANVAS ask ${JSON.stringify({ question: "Ship today?", options: [{ label: "Yes", html: "<p>Ship now</p>" }, { label: "Wait" }] })}`);
    const readerAsk = readersView.locator(".canvas-panel:visible .ask");
    await expect(readerAsk.getByText("Ship today?")).toBeVisible();
    await expect(readerAsk.locator(".ask-answer-in-room")).toHaveText("Waiting for an answer.");
    await expect(readerAsk.getByRole("button", { name: "Show in room" })).toHaveCount(0);
    await expect(readersView.locator(".notices .notice")).toHaveCount(0);
    const ownerAsk = page.locator(".canvas-panel:visible .ask");
    await ownerAsk.getByRole("radio", { name: "Yes" }).check();
    await ownerAsk.getByRole("button", { name: "Submit" }).click();
    await waitForTurnToEnd(page);
    await expect(readerAsk.locator(".ask-answer-in-room")).toHaveCount(0);
    await expect(readersView.locator(".notices .notice")).toHaveCount(0);
  });

  await test.step("the reader sees a page the agent shows as it shows it, without the owner's folder, drawing with d3 and three", async () => {
    const canvasOrigin = `http://127.0.0.1:${owners.port + 1}`;
    const html = [
      `<p id="plan">Steps for ${owners.projectDir}/app.ts</p>`,
      `<p id="d3">no d3</p><p id="three">no three</p>`,
      `<script src="${canvasOrigin}/d3.min.js"></script>`,
      `<script>document.getElementById("d3").textContent = "d3 " + d3.version;</script>`,
      `<script type="module">import * as THREE from "three"; document.getElementById("three").textContent = "three " + THREE.REVISION;</script>`,
    ].join("");
    await sendMessage(page, `CANVAS show ${JSON.stringify({ title: "Plan", html })}`);
    await waitForTurnToEnd(page);
    await expect(readersPage).toHaveText("Steps for app.ts");
    const frame = readersView.frameLocator(".canvas-panel:visible .canvas-frame.show iframe");
    await expect(frame.locator("#d3")).toHaveText(/^d3 \d/);
    await expect(frame.locator("#three")).toHaveText(/^three \d/);
  });

  await test.step("showing readers less takes back the steps they read, keeps the replies and the page, and keeps the share readable until the owner stops it", async () => {
    await sharedBadge(page).click();
    const share = page.getByRole("dialog", { name: "Share this conversation" });
    await expect(lastsNow(share)).toHaveText("Until you stop sharing");
    await expect(share.getByLabel("Readable for").getByRole("option", { name: "Until you stop sharing" })).toHaveCount(1);
    await share.getByRole("radio", { name: "Replies", exact: true }).check();
    await expect(share.getByRole("button", { name: "Save" })).toHaveCount(0);
    await expect(shared.locator(".tool")).toHaveCount(0);
    await expect(lastsNow(share)).toHaveText("Until you stop sharing");
    await share.getByRole("button", { name: "Close" }).click();
    await sharedBadge(page).click();
    await expect(share.getByRole("radio", { name: "Replies", exact: true })).toBeChecked();
    await expect(lastsNow(share)).toHaveText("Until you stop sharing");
    await expect(shared.locator(".tool")).toHaveCount(0);
    await expect(shared.locator(".message.agent").filter({ hasText: "Second reply." })).toHaveCount(1);
    await expect(readersPage).toHaveText("Steps for app.ts");
  });

  await test.step("the owner stops one reader reading it, who reads it no more", async () => {
    const share = page.getByRole("dialog", { name: "Share this conversation" });
    await share.getByRole("region", { name: "Readers" }).getByRole("button", { name: "Stop Dora reading it" }).click();
    await expect(share.getByText("0 readers")).toBeVisible();
    await expect(shared).toHaveCount(0);
    await expect(sharedBadge(page)).toHaveText("Shared");
  });

  await test.step("the owner stops sharing it", async () => {
    const share = page.getByRole("dialog", { name: "Share this conversation" });
    await share.getByRole("button", { name: "Stop sharing" }).click();
    await share.locator(".share-stop-confirm").click();
    await expect(share).toBeHidden();
    await expect(sharedBadge(page)).toHaveCount(0);
  });

  const eve = await browser.newPage();
  const evesView = eve.frameLocator('iframe[title="Ann\'s machine"]');

  await test.step("the owner shares it again from the palette, its replies alone, with another reader", async () => {
    await page.keyboard.press("Control+KeyK");
    await page.getByLabel("Search conversations and actions").fill("share conversation");
    await page.getByRole("option").filter({ has: page.locator(".entry-label", { hasText: /^Share conversation…$/ }) }).click();
    const share = page.getByRole("dialog", { name: "Share this conversation" });
    await share.getByRole("radio", { name: "Replies", exact: true }).check();
    await share.getByRole("button", { name: "Share & copy link" }).click();
    const again = await copiedInvite(share);
    await share.getByRole("button", { name: "Close" }).click();
    await signIn(eve, secondReaders);
    await nameOwnProfile(eve, "Eve");
    await addWorkspace(eve, secondReaders.projectDir);
    await joinRoom(eve, again);
    await expect(evesView.locator(".shared-conversation .message.agent").first()).toHaveText("Hello, reader.");
  });

  await test.step("the share runs out in the 7 days Settings say, which its dialog starts at; the owner makes it last 30 days from now, then renews it for 7", async () => {
    await sharedBadge(page).click();
    const share = page.getByRole("dialog", { name: "Share this conversation" });
    await expect(lastsNow(share)).toHaveText(`Until ${dayOn(7)}`);
    await share.getByLabel("Readable for").selectOption({ label: "30 days" });
    await expect(lastsNow(share)).toHaveText(`Until ${dayOn(30)}`);
    await share.getByLabel("Readable for").selectOption({ label: "7 days" });
    await expect(lastsNow(share)).toHaveText(`Until ${dayOn(7)}`);
    await share.getByRole("button", { name: "Close" }).click();
  });

  await test.step("the reader the owner stopped, signed out of the owner's machine with it, comes back with a new invite under Join a room, and reads it again", async () => {
    await sharedBadge(page).click();
    const share = page.getByRole("dialog", { name: "Share this conversation" });
    const comingBack = await copiedInvite(share);
    await share.getByRole("button", { name: "Close" }).click();
    await joinRoom(reader, comingBack);
    await expect(shared.locator(".message.agent").first()).toHaveText("Hello, reader.");
  });

  await test.step("the owner sees a waiting share invite in the share dialog and can withdraw it without stopping the share", async () => {
    await sharedBadge(page).click();
    const share = page.getByRole("dialog", { name: "Share this conversation" });
    const withdrawn = await copiedInvite(share);
    await share.getByRole("button", { name: "Close" }).click();
    await sharedBadge(page).click();
    await share.getByRole("tab", { name: /^With Mirador/ }).click();
    const waiting = share.getByRole("list", { name: "Waiting invites" });
    await expect(waiting.getByRole("listitem")).toHaveCount(1);
    await expect(waiting).toContainText("1 person");
    await waiting.getByRole("button", { name: /Withdraw/ }).click();
    await expect(waiting).toHaveCount(0);
    await share.getByRole("button", { name: "Close" }).click();
    const join = await joinRoom(reader, withdrawn);
    await expect(join.locator(".join-room-problem")).toHaveText("This invite code is wrong, used or expired. Ask for a new one.");
    await reader.keyboard.press("Escape");
    await expect(join).toBeHidden();
  });

  const unused = await test.step("the owner invites one more reader, who has not come when the share becomes a room", async () => {
    await sharedBadge(page).click();
    const share = page.getByRole("dialog", { name: "Share this conversation" });
    const text = await copiedInvite(share);
    await share.getByRole("button", { name: "Close" }).click();
    return text;
  });

  await test.step("the owner turns the share into a room with the conversation's agent, where the reader writes as a collaborator, and keeps the conversation out of the room's chat", async () => {
    await sharedBadge(page).click();
    await page.getByRole("dialog", { name: "Share this conversation" }).getByRole("button", { name: "Turn into a room…" }).click();
    const convert = page.getByRole("dialog", { name: "Turn into a room" });
    await expect(convert.locator(".room-agent-chip-name")).toHaveText(["Builder"]);
    await convert.getByLabel("Role of Eve").selectOption({ label: "Collaborator" });
    await convert.getByRole("switch", { name: "Show the conversation in the room" }).uncheck();
    await expect(convert.getByText("The room's chat starts empty. Only the people reading it now can open it from the room.")).toBeVisible();
    await convert.getByRole("button", { name: "Turn into a room", exact: true }).click();
    await expect(page.locator("[data-started-from-in-room]")).toHaveCount(0);
    await expect(page.locator(".sidebar .rooms .room-card")).toHaveCount(1);
    await expect(evesView.locator(".shared-conversation")).toHaveCount(0);
    await evesView.getByRole("textbox", { name: ROOM_COMPOSER }).fill("Thanks for sharing.");
    await evesView.getByRole("textbox", { name: ROOM_COMPOSER }).press("Enter");
    await expect(page.locator(".room-timeline")).toContainText("Thanks for sharing.");
  });

  await test.step("the invite into the share that nobody used lets nobody into the room it became", async () => {
    const join = await joinRoom(reader, unused);
    await expect(join.locator(".join-room-problem")).toHaveText("This invite code is wrong, used or expired. Ask for a new one.");
    await reader.keyboard.press("Escape");
    await expect(join).toBeHidden();
  });

  await test.step("the room's agent starts afresh, told of the conversation as its readers read it: its replies, without the owner's folder", async () => {
    const composer = page.getByRole("textbox", { name: ROOM_COMPOSER });
    await composer.fill("@Bu");
    await page.getByRole("listbox", { name: "Agents and people of the room" }).getByRole("option", { name: "@Builder" }).click();
    await composer.pressSequentially("SAY Hello from the room.");
    await composer.press("Enter");
    const promptsLogged = () => readFileSync(join(owners.root, "builder-prompts"), "utf8");
    await expect.poll(promptsLogged, { timeout: 30_000 }).toContain("The room began as a conversation");
    await expect(evesView.locator(".room-thread-summary", { hasText: "Hello from the room." })).toHaveCount(1);
    const prompts = promptsLogged();
    const seed = prompts.slice(prompts.indexOf("The room began as a conversation"), prompts.indexOf("New messages in the room, the last one for you:"));
    expect(seed).toContain("> User: SAY Hello, reader.");
    expect(seed).toContain("> Assistant: Working in .");
    expect(seed).toContain("> Assistant: Second reply.");
    expect(seed).not.toContain(owners.projectDir);
    expect(seed).not.toContain("(tool:");
  });

  await test.step("the people who read it open the conversation the room began as from the room, as they read it then, with its page and nothing the owner wrote after; the owner's room offers nothing of it", async () => {
    await page.locator(".sidebar .conversation-title", { hasText: "SAY Hello, reader." }).click();
    await sendMessage(page, "SAY After the room.");
    await waitForTurnToEnd(page);
    await expect(readersView.locator(".room-started-from")).toHaveText("Started from SAY Hello, reader.");
    const startedFrom = evesView.locator(".room-started-from");
    await expect(startedFrom).toHaveText("Started from SAY Hello, reader.");
    await startedFrom.getByRole("button", { name: "SAY Hello, reader." }).click();
    const frozen = evesView.locator("[data-started-from]");
    await expect(frozen.locator(".message.agent").first()).toHaveText("Hello, reader.");
    await expect(frozen.locator(".message.agent").filter({ hasText: "Second reply." })).toHaveCount(1);
    await expect(frozen.locator(".message.agent").filter({ hasText: "After the room." })).toHaveCount(0);
    await expect(frozen).not.toContainText(owners.projectDir);
    await expect(frozen.getByText("Read only")).toBeVisible();
    await expect(frozen.locator("textarea, [contenteditable]")).toHaveCount(0);
    const frozenFrame = evesView.frameLocator(".canvas-panel:visible .canvas-frame.show iframe");
    await expect(frozenFrame.locator("#plan")).toHaveText("Steps for app.ts");
    await expect(frozenFrame.locator("#d3")).toHaveText(/^d3 \d/);
    await expect(frozenFrame.locator("#three")).toHaveText(/^three \d/);
    await frozen.getByRole("button", { name: "Back to the room" }).click();
    await expect(evesView.locator(".room-timeline")).toContainText("Thanks for sharing.");
    await page.locator(".sidebar .rooms .room-card").click();
    await expect(page.locator(".room-timeline")).toContainText("Thanks for sharing.");
    await expect(page.locator(".room-started-from")).toHaveCount(0);
  });

  await test.step("shared again, stopped and shared once more while the reader stays in the room it became, the conversation reaches them each time", async () => {
    const shareWithEve = async () => {
      await shareFromItsMenu(page);
      const share = page.getByRole("dialog", { name: "Share this conversation" });
      await share.getByRole("button", { name: "Share & copy link" }).click();
      const invite = await copiedInvite(share);
      await share.getByRole("button", { name: "Close" }).click();
      await joinRoom(eve, invite);
      await expect(evesView.locator(".shared-conversation .message.agent").first()).toHaveText("Hello, reader.");
    };
    await page.locator(".sidebar .conversation-title", { hasText: "SAY Hello, reader." }).click();
    await shareWithEve();
    await sharedBadge(page).click();
    const share = page.getByRole("dialog", { name: "Share this conversation" });
    await share.getByRole("button", { name: "Stop sharing" }).click();
    await share.locator(".share-stop-confirm").click();
    await expect(share).toBeHidden();
    await shareWithEve();
  });
});

test("the conversation a room began as, titled with nothing but the owner's folder, is one its readers started from by a name in their language, not by what the folder leaves", async ({ page, browser }) => {
  await signIn(page, owners);
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await startConversation(page, { withModels: false });
  await sendMessage(page, "SAY About the folder.");
  await waitForTurnToEnd(page);
  await page.locator(".chat-header:visible .conversation-name").click();
  await page.getByLabel("Conversation name").fill(owners.projectDir);
  await page.getByLabel("Conversation name").press("Enter");
  await page.locator(".sidebar .conversation-title", { hasText: owners.projectDir }).click({ button: "right" });
  await page.getByRole("menu").getByRole("menuitem", { name: "Share conversation…" }).click();
  const sharing = page.getByRole("dialog", { name: "Share this conversation" });
  await sharing.getByRole("button", { name: "Share & copy link" }).click();
  const invite = await copiedInvite(sharing);
  await sharing.getByRole("button", { name: "Close" }).click();

  const reader = await browser.newPage();
  await signIn(reader, readers);
  await joinRoom(reader, invite);
  const readersView = reader.frameLocator('iframe[title="Ann\'s machine"]');
  await expect(readersView.locator(".shared-conversation .message.agent")).toHaveText(["About the folder."]);

  await sharedBadge(page).click();
  await page.getByRole("dialog", { name: "Share this conversation" }).getByRole("button", { name: "Turn into a room…" }).click();
  await page.getByRole("dialog", { name: "Turn into a room" }).getByRole("button", { name: "Turn into a room", exact: true }).click();
  await expect(readersView.locator("[data-started-from-in-room]:visible .room-started-from-title")).toHaveText("Started from Untitled conversation");
  await reader.close();
});

test("shown in the room it becomes, the conversation sits read only above the room's messages for the owner, its reader and a person invited later, as its readers read it", async ({ page, browser }) => {
  await signIn(page, owners);
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await startConversation(page, { withModels: false });
  await sendMessage(page, "SAY Before the room.");
  await waitForTurnToEnd(page);
  await page.locator(".sidebar .conversation-title", { hasText: "SAY Before the room." }).click({ button: "right" });
  await page.getByRole("menu").getByRole("menuitem", { name: "Share conversation…" }).click();
  const sharing = page.getByRole("dialog", { name: "Share this conversation" });
  await sharing.getByRole("button", { name: "Share & copy link" }).click();
  const invite = await copiedInvite(sharing);
  await sharing.getByRole("button", { name: "Close" }).click();

  const reader = await browser.newPage();
  await signIn(reader, readers);
  await joinRoom(reader, invite);
  const readersView = reader.frameLocator('iframe[title="Ann\'s machine"]');
  await expect(readersView.locator(".shared-conversation:visible .message.agent")).toHaveText(["Before the room."]);

  await test.step("the owner turns it into a room with the conversation shown there, as the dialog offers at first", async () => {
    await sharedBadge(page).click();
    await page.getByRole("dialog", { name: "Share this conversation" }).getByRole("button", { name: "Turn into a room…" }).click();
    const convert = page.getByRole("dialog", { name: "Turn into a room" });
    await expect(convert.getByRole("switch", { name: "Show the conversation in the room" })).toBeChecked();
    await expect(convert.getByText("Everyone in the room reads it above the room's messages, as its readers saw it so far, people who join later too. No one can write in it.")).toBeVisible();
    await convert.getByRole("button", { name: "Turn into a room", exact: true }).click();
  });

  await test.step("the owner's room shows the conversation above where the room begins, read only, and what they write after it", async () => {
    const shown = page.locator("[data-started-from-in-room]");
    await expect(shown.locator(".room-started-from-title")).toHaveText("Started from SAY Before the room.");
    await expect(shown.locator(".message.agent")).toHaveText(["Before the room."]);
    await expect(shown.locator(".room-begins-here")).toHaveText("The room begins here");
    await expect(shown.locator("textarea, [contenteditable]")).toHaveCount(0);
    await expect(shown).not.toContainText(owners.projectDir);
    await page.getByRole("textbox", { name: ROOM_COMPOSER }).fill("Now in the room.");
    await page.getByRole("textbox", { name: ROOM_COMPOSER }).press("Enter");
    await expect(page.locator(".room-timeline")).toContainText(/Before the room\.[\s\S]*The room begins here[\s\S]*Now in the room\./);
    await expect(page.locator(".room-started-from")).toHaveCount(0);
  });

  await test.step("the room's find counts the conversation's words too, older than the room's own messages", async () => {
    const bar = page.getByRole("search");
    const input = bar.getByLabel("Find in this room");
    await page.keyboard.press(`${await primaryModifier(page)}+KeyF`);
    await input.fill("the room");
    await expect(bar.locator(".find-tally")).toHaveText("3 of 3");
    expect(await currentMatch(page)).toMatchObject({ entry: expect.stringContaining("Now in the room.") });
    await input.press("Enter");
    await expect(bar.locator(".find-tally")).toHaveText("2 of 3");
    expect(await currentMatch(page)).toMatchObject({ text: "the room", entry: expect.stringContaining("Before the room."), inView: true });
    await input.press("Escape");
    await expect(bar).toHaveCount(0);
  });

  await test.step("the reader reads it there too, and opens it whole from its title", async () => {
    const shown = readersView.locator("[data-started-from-in-room]:visible");
    await expect(shown.locator(".message.agent")).toHaveText(["Before the room."]);
    await expect(readersView.locator(".room-timeline:visible")).toContainText("Now in the room.");
    await expect(readersView.locator(".room-started-from:visible")).toHaveCount(0);
    await shown.getByRole("button", { name: "SAY Before the room." }).click();
    const whole = readersView.locator("[data-started-from]");
    await expect(whole.locator(".message.agent")).toHaveText(["Before the room."]);
    await whole.getByRole("button", { name: "Back to the room" }).click();
    await expect(readersView.locator(".room-timeline:visible")).toContainText("Now in the room.");
  });

  await test.step("a person the owner invites into the room later reads it there as well", async () => {
    const roomInvite = await inviteIntoRoom(page, "SAY Before the room.", { theyComeIn: "At once" });
    const later = await browser.newPage();
    await signIn(later, secondReaders);
    await joinRoom(later, roomInvite);
    const latersView = later.frameLocator('iframe[title="Ann\'s machine"]');
    await expect(latersView.locator("[data-started-from-in-room]:visible .message.agent")).toHaveText(["Before the room."]);
    await expect(latersView.locator(".room-timeline:visible")).toContainText("Now in the room.");
    await later.close();
  });
  await reader.close();
});

test("a multi-seat share invite brings readers to the door, marks the Shared badge, opens the share dialog from the knock notification, and lets go of anyone still waiting when the share becomes a room", async ({ page, browser }) => {
  await allowNotifications(page);
  await signIn(page, owners);
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);

  await startConversation(page, { withModels: false });
  await sendMessage(page, "SAY Door test.");
  await waitForTurnToEnd(page);

  const invite = await test.step("an invite for several readers defaults to asking the owner's OK first", async () => {
    await page.locator(".sidebar .conversation-title", { hasText: "SAY Door test." }).click({ button: "right" });
    await page.getByRole("menu").getByRole("menuitem", { name: "Share conversation…" }).click();
    const sharing = page.getByRole("dialog", { name: "Share this conversation" });
    await sharing.getByRole("button", { name: "Share & copy link" }).click();
    await sharing.getByRole("tab", { name: /^With Mirador/ }).click();
    await sharing.getByRole("button", { name: "Options" }).click();
    await sharing.getByLabel("How many people").selectOption({ label: "Up to 5" });
    await expect(sharing.getByLabel("They come in")).toHaveValue("after-ok");
    await expect(sharing.locator(".share-mirador-summary > span")).toHaveText("Up to 5 · After my OK · 1 day");
    const text = await copiedInvite(sharing);
    await sharing.getByRole("button", { name: "Close" }).click();
    return text;
  });

  await startConversation(page, { withModels: false });
  await sendMessage(page, "SAY Elsewhere.");
  await waitForTurnToEnd(page);

  const dora = await browser.newPage();
  await signIn(dora, readers);
  const dorasView = dora.frameLocator('iframe[title="Ann\'s machine"]');

  await test.step("a reader knocks and waits at the door; clicking the knock notification opens the conversation's share dialog, where the owner lets them in", async () => {
    const join = await joinRoom(dora, invite);
    await expect(join).toHaveCount(0);
    await expect(dora.locator(".sidebar .rooms li.room-knock .room-card-name")).toHaveText("Waiting for Ann to let you in");

    const knockBody = "project · Someone waits for you to let them in, giving the name “Dora”";
    await expect.poll(async () => (await notificationsShown(page)).map(({ body }) => body)).toContain(knockBody);
    await clickNotification(page, knockBody);

    const share = page.getByRole("dialog", { name: "Share this conversation" });
    await expect(share).toBeVisible();
    await expect(sharedBadge(page)).toHaveText("Shared · 1 waiting");
    await expect(sharedBadge(page)).toHaveClass(/has-waiting/);
    const waiting = share.getByRole("region", { name: "Waiting to join" });
    await expect(waiting.locator(".room-joiner-name")).toHaveText(["Dora"]);
    await expect(waiting.locator(".room-joiner-role")).toHaveCount(0);

    await waiting.getByRole("button", { name: "Let Dora in" }).click();
    await expect(waiting).toHaveCount(0);
    await expect(sharedBadge(page)).toHaveText("Shared · 1 reader");
    await expect(sharedBadge(page)).not.toHaveClass(/has-waiting/);
    await share.getByRole("button", { name: "Close" }).click();
    await expect(dorasView.locator(".shared-conversation .message.agent")).toHaveText(["Door test."]);
  });

  const frank = await browser.newPage();
  await signIn(frank, waiters);
  await nameOwnProfile(frank, "Frank");
  await addWorkspace(frank, waiters.projectDir);

  await test.step("turning the share into a room lets go of someone still waiting at its door who is in no other room", async () => {
    const join = await joinRoom(frank, invite);
    await expect(join).toHaveCount(0);
    await expect(frank.locator(".sidebar .rooms li.room-knock .room-card-name")).toHaveText("Waiting for Ann to let you in");
    await expect(sharedBadge(page)).toHaveText("Shared · 1 reader · 1 waiting");
    await expect(sharedBadge(page)).toHaveClass(/has-waiting/);

    await sharedBadge(page).click();
    const share = page.getByRole("dialog", { name: "Share this conversation" });
    await share.getByRole("button", { name: "Turn into a room…" }).click();
    await page.getByRole("dialog", { name: "Turn into a room" }).getByRole("button", { name: "Turn into a room", exact: true }).click();
    await expect(frank.locator(".sidebar .rooms li.room-knock .room-card-name")).toHaveText("Ann turned you away");
  });

  await Promise.all([dora.close(), frank.close()]);
});

/** Where the find bar's current match sits below the top of the timeline it is in. */
const currentMatchTop = (page: Page) =>
  page.evaluate(() => {
    const [range] = [...(CSS.highlights.get("find-current") ?? [])] as Range[];
    if (!range) return null;
    const timeline = range.startContainer.parentElement!.closest(".timeline")!;
    return range.getBoundingClientRect().top - timeline.getBoundingClientRect().top;
  });

/** Where an entry sits below the top of its timeline, and whether it starts inside the timeline's view. */
const placeInTimeline = (entry: Locator) =>
  entry.evaluate((element) => {
    const timeline = element.closest(".timeline")!;
    const top = element.getBoundingClientRect().top - timeline.getBoundingClientRect().top;
    return { top, inView: top >= 0 && top < timeline.clientHeight };
  });

test("a room message the owner found or jumped to stays where it is when the conversation shown above the room's messages comes in after it", async ({ page }) => {
  const shownLines = Array.from({ length: 30 }, (_, line) => `Shown line ${line + 1}.`).join("\n\n");
  const markers = ["alpha", "bravo", "charlie", "delta", "echo", "foxtrot", "golf", "hotel"];
  const composer = page.getByRole("textbox", { name: ROOM_COMPOSER });
  await signIn(page, owners);
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await startConversation(page, { withModels: false });
  await sendMessage(page, "SAY Kept place.");
  await waitForTurnToEnd(page);
  await sendMessage(page, `SAY ${shownLines}`);
  await waitForTurnToEnd(page);
  await page.locator(".sidebar .conversation-title", { hasText: "SAY Kept place." }).click({ button: "right" });
  await page.getByRole("menu").getByRole("menuitem", { name: "Share conversation…" }).click();
  const sharing = page.getByRole("dialog", { name: "Share this conversation" });
  await sharing.getByRole("button", { name: "Share & copy link" }).click();
  await sharing.getByRole("button", { name: "Turn into a room…" }).click();
  await page.getByRole("dialog", { name: "Turn into a room" }).getByRole("button", { name: "Turn into a room", exact: true }).click();
  const shown = page.locator("[data-started-from-in-room]");
  await expect(shown.locator(".message.agent")).toHaveCount(2);
  for (const marker of markers) {
    await composer.fill([`Marker ${marker}.`, "One more line.", "Another line.", "And a last line."].join("\n\n"));
    await composer.press("Enter");
  }
  const alpha = page.locator(".room-timeline > .timeline-entry[data-room-message]", { hasText: "Marker alpha." });
  const alphaSeq = await alpha.getAttribute("data-room-seq");
  await composer.fill(`See #${alphaSeq}.`);
  await composer.press("Enter");
  await expect(page.locator(".room-timeline > .timeline-entry[data-room-message]")).toHaveCount(markers.length + 1);

  let sendStartedFrom = () => {};
  await page.routeWebSocket(/\/ws\?/, (socket) => {
    const host = socket.connectToServer();
    const held: (string | Buffer)[] = [];
    let holding = true;
    host.onMessage((message) => (holding && /"type":"room\.started-from"/.test(String(message)) ? held.push(message) : socket.send(message)));
    sendStartedFrom = () => {
      holding = false;
      held.splice(0).forEach((message) => socket.send(message));
    };
  });
  const reloadWithTheShownConversationHeld = async () => {
    await page.reload();
    await expect(page.locator(".room-timeline > .timeline-entry[data-room-message]")).toHaveCount(markers.length + 1);
    await expect(shown.locator(".notice-line", { hasText: "Loading" })).toBeVisible();
  };

  for (const marker of ["alpha", "delta"]) {
    await test.step(`found while the shown conversation still loads, "Marker ${marker}" stays in view as it comes in`, async () => {
      await reloadWithTheShownConversationHeld();
      const bar = page.getByRole("search");
      await page.keyboard.press(`${await primaryModifier(page)}+KeyF`);
      await bar.getByLabel("Find in this room").fill(`Marker ${marker}`);
      await expect(bar.locator(".find-tally")).toHaveText("1 of 1");
      await expect.poll(() => currentMatch(page)).toMatchObject({ inView: true });
      const before = (await currentMatchTop(page))!;
      sendStartedFrom();
      await expect(shown.locator(".message.agent")).toHaveCount(2);
      await expect.poll(() => currentMatch(page)).toMatchObject({ text: `Marker ${marker}`, inView: true });
      expect(Math.abs((await currentMatchTop(page))! - before)).toBeLessThanOrEqual(2);
    });
  }

  await test.step("jumped to from a reference while the shown conversation still loads, the message stays in view as it comes in", async () => {
    await reloadWithTheShownConversationHeld();
    await page.locator(`.room-timeline button.room-ref-link[data-room-ref-seq="${alphaSeq}"]`).click();
    let lastTop = Number.NaN;
    await expect
      .poll(async () => {
        const { top, inView } = await placeInTimeline(alpha);
        const settled = inView && top === lastTop;
        lastTop = top;
        return settled;
      }, "the jump's scroll comes to rest on the message")
      .toBe(true);
    sendStartedFrom();
    await expect(shown.locator(".message.agent")).toHaveCount(2);
    const after = await placeInTimeline(alpha);
    expect(after.inView).toBe(true);
    expect(Math.abs(after.top - lastTop)).toBeLessThanOrEqual(2);
  });
});
