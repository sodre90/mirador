import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { addWorkspace, allowNotifications, clickNotification, copiedInvite, createProfile, joinRoom, nameMachine, nameOwnProfile, notificationsShown, openCanvasMore, reachedAtOwnPort, sendMessage, signIn, startConversation, waitForTurnToEnd } from "./helpers.ts";
import { TestHost, writeBunProgram } from "./test-host.ts";

/** The owner's machine, whose page is shared, reached at its own port as its public address, by Miradors and browsers alike. */
const owners = new TestHost({ fakePrograms: true, environment: reachedAtOwnPort });
/** The Mirador of a person who reads the page. */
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

/** What only the owner's conversation holds: its messages, and a page it doesn't share. */
const OWNERS_OWN = ["Words only the conversation holds.", "A later reply only the conversation holds.", "A page that stays the owner's own.", "Other notes"];

/** Asks the fake agent for the page shared here: a headline, and d3 from `canvasOrigin`, as agents are told to load it. */
const chartPage = (canvasOrigin: string) =>
  `CANVAS show ${JSON.stringify({
    title: "Chart",
    html: `<h1 id="headline">Sales are up</h1><p id="chart">no d3</p><script src="${canvasOrigin}/d3.min.js"></script><script>document.getElementById("chart").textContent = "d3 " + d3.version</script>`,
  })}`;

const pageShareDialog = (page: Page) => page.getByRole("dialog", { name: "Share this page" });
const pageSharedBadge = (page: Page) => page.locator(".canvas-panel:visible .canvas-shared-badge");

async function openPageShare(page: Page) {
  await (await openCanvasMore(page)).getByRole("menuitem", { name: "Share page…" }).click();
  return pageShareDialog(page);
}

/** Names the reader in the browser, asks to read, and gives the number the page shows. */
async function askToRead(reader: Page, name: string) {
  await reader.getByLabel("Your name").fill(name);
  await reader.getByRole("button", { name: "Ask to read" }).click();
  const shown = reader.getByRole("status", { name: "Waiting to be let in" }).locator(".join-number");
  await expect(shown).toHaveText(/^\d{3} \d{3}$/);
  return (await shown.textContent())!;
}

test("the owner shares one canvas page, which a person reads in their own Mirador and someone else in a browser across the whole window, with nothing else of the conversation, until the owner stops sharing it", async ({ page, browser }) => {
  await signIn(page, owners);
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await nameOwnProfile(page, "Ann");
  await nameMachine(page, "Ann's machine");
  const profiles = await createProfile(page, "Builder", `OPENCODE_FAKE_ACP_PROMPTS=${join(owners.root, "builder-prompts")}`, "", "opencode");
  await profiles.getByRole("button", { name: "Close" }).click();
  await addWorkspace(page, owners.projectDir, "Builder · opencode");
  await startConversation(page, { withModels: false });
  await sendMessage(page, `SAY ${OWNERS_OWN[0]}`);
  await waitForTurnToEnd(page);
  await sendMessage(page, `CANVAS show ${JSON.stringify({ title: OWNERS_OWN[3], html: `<p>${OWNERS_OWN[2]}</p>` })}`);
  await waitForTurnToEnd(page);
  await sendMessage(page, chartPage(`http://127.0.0.1:${owners.port + 1}`));
  await waitForTurnToEnd(page);

  const invite = await test.step("the owner shares the page the canvas shows from its menu, choosing only how long, copies its link right away, and invites a person from the With Mirador tab", async () => {
    const dialog = await openPageShare(page);
    await expect(dialog.getByRole("radio")).toHaveCount(0);
    await dialog.getByLabel("Readable for").selectOption({ label: "Until you stop sharing" });
    await dialog.getByRole("button", { name: "Share & copy link" }).click();
    const inBrowser = dialog.getByRole("tabpanel", { name: "In a browser" });
    await expect(inBrowser.locator("code")).toHaveText(/\/share\/#k=[A-Za-z0-9_-]{43}$/);
    const browserLink = (await inBrowser.locator("code").textContent())!;
    await expect(inBrowser.getByRole("button", { name: "Copied" })).toBeVisible();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(browserLink);
    await dialog.getByRole("tab", { name: /^With Mirador/ }).click();
    await expect(dialog.getByRole("tabpanel", { name: /^With Mirador/ })).toBeVisible();
    const text = await copiedInvite(dialog);
    await dialog.getByRole("button", { name: "Close" }).click();
    return text;
  });

  await test.step("the share is no room in the owner's sidebar, and doesn't share the conversation: the canvas marks the page alone as shared", async () => {
    await expect(page.locator(".sidebar .rooms .room-card")).toHaveCount(0);
    await expect(page.locator(".chat-header:visible .shared-badge")).toHaveCount(0);
    await expect(pageSharedBadge(page)).toHaveText("Shared");
    await page.locator(".canvas-panel:visible").getByRole("button", { name: "Older" }).click();
    await expect(pageSharedBadge(page)).toHaveCount(0);
    await page.locator(".canvas-panel:visible").getByRole("button", { name: "Newer" }).click();
    await expect(pageSharedBadge(page)).toHaveText("Shared");
  });

  const dora = await browser.newPage();
  await signIn(dora, readers);
  await nameOwnProfile(dora, "Dora");
  await addWorkspace(dora, readers.projectDir);
  const dorasView = dora.frameLocator('iframe[title="Ann\'s machine"]');
  const dorasPage = dorasView.locator(".shared-page");

  await test.step("the person joins with the invite and reads the page alone in their own Mirador, listed as shared with them and marked as a shared page rather than a room", async () => {
    await joinRoom(dora, invite);
    await expect(dora.locator(".invited-room-bar .invited-room-whose")).toHaveText("Ann's shared page, on Ann's machine");
    await expect(dora.locator(".sidebar .rooms .rooms-invited-heading")).toHaveText(["Shared with you"]);
    await expect(dora.locator(".sidebar .rooms").getByRole("list", { name: "Shared with you" }).locator("li.joined-room .room-card-subline")).toHaveText("Shared page · Ann · Ann's machine");
    await expect(dorasPage.getByRole("heading", { name: "Chart" })).toBeVisible();
    await expect(dorasPage.locator(".chat-header .badge")).toHaveText(["Shared page", "Read only"]);
    await expect(dorasPage.locator(".chat-header .layout-toggle")).toHaveCount(0);
    await expect(dorasView.frameLocator(".shared-page .canvas-frame.show iframe").locator("#headline")).toHaveText("Sales are up");
    await expect(dorasView.locator(".message")).toHaveCount(0);
    await expect(dorasView.locator('[data-pane="canvas"]')).toHaveCount(0);
    await dora.locator(".invited-room-bar").getByRole("button", { name: "More for Chart" }).click();
    await expect(dora.getByRole("menu", { name: "More for Chart" }).getByRole("menuitem")).toHaveText(["Leave room"]);
    await dora.keyboard.press("Escape");
  });

  const link = await test.step("the owner sees who reads it, from the canvas's mark too, gets a link for browsers, and has no room to turn it into", async () => {
    await expect(pageSharedBadge(page)).toHaveText("Shared · 1 reader");
    await pageSharedBadge(page).click();
    const dialog = pageShareDialog(page);
    await expect(dialog.getByRole("region", { name: "Readers" }).getByRole("listitem")).toHaveText([/^D\s*Dora\s*in Mirador/]);
    await expect(dialog.getByRole("button", { name: "Turn into a room…" })).toHaveCount(0);
    const shown = dialog.getByRole("tabpanel", { name: "In a browser" }).locator("code");
    await expect(shown).toHaveText(/\/share\/#k=[A-Za-z0-9_-]{43}$/);
    const text = (await shown.textContent())!;
    await dialog.getByRole("button", { name: "Close" }).click();
    return text;
  });

  const beasBrowser = await browser.newContext();
  const bea = await beasBrowser.newPage();
  const received: string[] = [];
  bea.on("websocket", (socket) => socket.on("framereceived", ({ payload }) => received.push(String(payload))));
  const prompt = page.getByRole("alertdialog", { name: "Bea asks to read in a browser" });
  const beasPage = bea.frameLocator(".shared-page .canvas-frame.show iframe");

  await test.step("someone without Mirador reads it in a browser once the owner types the number it shows, d3 and all", async () => {
    await bea.goto(link);
    await expect(bea.getByRole("heading", { name: "Read what's shared with you" })).toBeVisible();
    const number = await askToRead(bea, "Bea");
    await prompt.getByLabel("Number").fill(number);
    await prompt.getByRole("button", { name: "Let in" }).click();
    await expect(bea.locator(".shared-page").getByRole("heading", { name: "Chart" })).toBeVisible();
    await expect(beasPage.locator("#headline")).toHaveText("Sales are up");
    await expect(beasPage.locator("#chart")).toHaveText(/^d3 \d/);
    await expect(bea.locator('[data-pane="canvas"]')).toHaveCount(0);
  });

  await test.step("the conversation goes on, and nothing of it, nor its other page, reaches the browser, loaded again or not", async () => {
    await sendMessage(page, `SAY ${OWNERS_OWN[1]}`);
    await waitForTurnToEnd(page);
    await bea.reload();
    await expect(beasPage.locator("#headline")).toHaveText("Sales are up");
    const frames = received.join("\n");
    expect(frames).toContain('"room.shared-page"');
    [...OWNERS_OWN, owners.projectDir].forEach((ownersOwn) => expect(frames).not.toContain(ownersOwn));
    await expect(dorasView.locator("body")).not.toContainText(OWNERS_OWN[1]);
  });

  await test.step("the owner stops sharing the page: the browser hears so at once, and the person's Mirador shows it no more", async () => {
    const dialog = await openPageShare(page);
    await dialog.getByRole("button", { name: "Stop sharing" }).click();
    await dialog.locator(".share-stop-confirm").click();
    await expect(dialog).toBeHidden();
    await expect(bea.getByRole("alert")).toHaveText("You can't read this any more: it isn't shared now, or the person who shared it stopped you reading it.");
    await expect(bea.locator(".shared-page")).toHaveCount(0);
    await expect(dorasPage).toHaveCount(0);
    await expect(pageSharedBadge(page)).toHaveCount(0);
  });
  await beasBrowser.close();
});

test("a page or a conversation titled with nothing but this computer's folder is shared by a name in the owner's language, which readers see", async ({ page, browser }) => {
  await signIn(page, owners);
  await page.locator(".sidebar .conversation-title", { hasText: `SAY ${OWNERS_OWN[0]}` }).click();
  await sendMessage(page, `CANVAS show ${JSON.stringify({ title: `${owners.projectDir}/`, html: "<p>About the folder</p>" })}`);
  await waitForTurnToEnd(page);

  const pageLink = await test.step("the page is shared as a shared page", async () => {
    const dialog = await openPageShare(page);
    await dialog.getByRole("button", { name: "Share & copy link" }).click();
    const text = (await dialog.getByRole("tabpanel", { name: "In a browser" }).locator("code").textContent())!;
    await dialog.getByRole("button", { name: "Close" }).click();
    return text;
  });

  const link = await test.step("the conversation, renamed to the folder alone, is shared as a shared conversation", async () => {
    await page.locator(".chat-header:visible .conversation-name").click();
    await page.getByLabel("Conversation name").fill(owners.projectDir);
    await page.getByLabel("Conversation name").press("Enter");
    await page.locator(".sidebar .conversation-title", { hasText: owners.projectDir }).click({ button: "right" });
    await page.getByRole("menu").getByRole("menuitem", { name: "Share conversation…" }).click();
    const sharing = page.getByRole("dialog", { name: "Share this conversation" });
    await sharing.getByRole("button", { name: "Share & copy link" }).click();
    const text = (await sharing.getByRole("tabpanel", { name: "In a browser" }).locator("code").textContent())!;
    await sharing.getByRole("button", { name: "Close" }).click();
    return text;
  });

  await test.step("readers see each by that name, not by what the folder leaves", async () => {
    const readIn = async (sharedLink: string, name: string) => {
      const readersBrowser = await browser.newContext();
      const reader = await readersBrowser.newPage();
      await reader.goto(sharedLink);
      const number = await askToRead(reader, name);
      const prompt = page.getByRole("alertdialog", { name: `${name} asks to read in a browser` });
      await prompt.getByLabel("Number").fill(number);
      await prompt.getByRole("button", { name: "Let in" }).click();
      return { reader, readersBrowser };
    };
    const conversationReader = await readIn(link, "Cleo");
    await expect(conversationReader.reader.locator(".shared-conversation .conversation-name")).toHaveText("Shared conversation");
    await conversationReader.readersBrowser.close();
    const pageReader = await readIn(pageLink, "Finn");
    await expect(pageReader.reader.locator(".shared-page .conversation-name")).toHaveText("Shared page");
    await pageReader.readersBrowser.close();
  });
});

test("a page share invite asking the owner's OK marks the canvas badge while a reader waits and opens the page share dialog from the knock notification", async ({ page, browser }) => {
  await allowNotifications(page);
  await signIn(page, owners);
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);

  await startConversation(page, { withModels: false });
  await sendMessage(page, `CANVAS show ${JSON.stringify({ title: "Door chart", html: "<h1 id='door'>Behind the door</h1>" })}`);
  await waitForTurnToEnd(page);

  const invite = await test.step("the owner shares the page with a multi-seat invite that asks their OK first", async () => {
    const dialog = await openPageShare(page);
    await dialog.getByRole("button", { name: "Share & copy link" }).click();
    await dialog.getByRole("tab", { name: /^With Mirador/ }).click();
    await dialog.getByRole("button", { name: "Options" }).click();
    await dialog.getByLabel("How many people").selectOption({ label: "Up to 5" });
    await expect(dialog.getByLabel("They come in")).toHaveValue("after-ok");
    const text = await copiedInvite(dialog);
    await dialog.getByRole("button", { name: "Close" }).click();
    return text;
  });

  await startConversation(page, { withModels: false });
  await sendMessage(page, "SAY Another conversation.");
  await waitForTurnToEnd(page);

  const dora = await browser.newPage();
  await signIn(dora, readers);
  const dorasView = dora.frameLocator('iframe[title="Ann\'s machine"]');

  const join = await joinRoom(dora, invite);
  await expect(join).toHaveCount(0);
  await expect(dora.locator(".sidebar .rooms li.room-knock .room-card-name")).toHaveText("Waiting for Ann to let you in");

  const knockBody = "project · Someone waits for you to let them in, giving the name “Dora”";
  await expect.poll(async () => (await notificationsShown(page)).map(({ body }) => body)).toContain(knockBody);
  await clickNotification(page, knockBody);

  const dialog = pageShareDialog(page);
  await expect(dialog).toBeVisible();
  await expect(pageSharedBadge(page)).toHaveText("Shared · 1 waiting");
  await expect(pageSharedBadge(page)).toHaveClass(/has-waiting/);
  const waiting = dialog.getByRole("region", { name: "Waiting to join" });
  await expect(waiting.locator(".room-joiner-name")).toHaveText(["Dora"]);
  await expect(waiting.locator(".room-joiner-role")).toHaveCount(0);

  await waiting.getByRole("button", { name: "Let Dora in" }).click();
  await expect(waiting).toHaveCount(0);
  await expect(pageSharedBadge(page)).toHaveText("Shared · 1 reader");
  await expect(pageSharedBadge(page)).not.toHaveClass(/has-waiting/);
  await dialog.getByRole("button", { name: "Close" }).click();

  await expect(dorasView.locator(".shared-page").getByRole("heading", { name: "Door chart" })).toBeVisible();
  await expect(dorasView.frameLocator(".shared-page .canvas-frame.show iframe").locator("#door")).toHaveText("Behind the door");
  await dora.close();
});
