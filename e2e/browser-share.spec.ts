import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { addWorkspace, canvasPageLoadingLibrariesFrom, createProfile, createRoom, nameOwnProfile, openCanvasMore, openRoomSettings, openSettings, reachedAtOwnPort, sendMessage, signIn, startConversation, waitForTurnToEnd } from "./helpers.ts";
import { TestHost, writeBunProgram } from "./test-host.ts";

/** The owner's machine, reached at its own port as its public address, where browsers read its shares. */
const owners = new TestHost({ fakePrograms: true, environment: reachedAtOwnPort });
/** A machine with no public address, whose shares no browser can reach. */
const unreachable = new TestHost({ fakePrograms: true });

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  for (const host of [owners, unreachable]) {
    writeBunProgram(host.fakeProgramsDir, "opencode", join(import.meta.dirname, "fake-acp-agent.ts"));
    writeFileSync(join(host.root, "builder-prompts"), "");
  }
  await Promise.all([owners.start(), unreachable.start()]);
});
test.afterAll(async () => {
  await Promise.all([owners.stop(), unreachable.stop()]);
  await Promise.all([owners.cleanUp(), unreachable.cleanUp()]);
});

const sharedBadge = (page: Page) => page.locator(".chat-header:visible .shared-badge");
const shareDialog = (page: Page) => page.getByRole("dialog", { name: "Share this conversation" });
const browserLinkIn = (dialog: Locator) => dialog.getByRole("tabpanel", { name: "In a browser" });

/** The owner's conversation with an agent, which has said `text`. */
async function conversationSaying(page: Page, host: TestHost, text: string) {
  await signIn(page, host);
  await nameOwnProfile(page, "Ann");
  const profiles = await createProfile(page, "Builder", `OPENCODE_FAKE_ACP_PROMPTS=${join(host.root, "builder-prompts")}`, "", "opencode");
  await profiles.getByRole("button", { name: "Close" }).click();
  await addWorkspace(page, host.projectDir, "Builder · opencode");
  await startConversation(page, { withModels: false });
  await sendMessage(page, `SAY ${text}`);
  await waitForTurnToEnd(page);
}

/** Shares the conversation from its sidebar menu until the owner stops it, which leaves its dialog open on the ways to send it. */
async function startSharing(page: Page, title: string) {
  await page.locator(".sidebar .conversation-title", { hasText: title }).click({ button: "right" });
  await page.getByRole("menu").getByRole("menuitem", { name: "Share conversation…" }).click();
  await shareDialog(page).getByLabel("Readable for").selectOption({ label: "Until you stop sharing" });
  await shareDialog(page).getByRole("button", { name: "Share & copy link" }).click();
}

/** Names the reader in the browser, asks to read, and gives the number the page shows. */
async function askToRead(reader: Page, name: string) {
  await reader.getByLabel("Your name").fill(name);
  await reader.getByRole("button", { name: "Ask to read" }).click();
  const shown = reader.getByRole("status", { name: "Waiting to be let in" }).locator(".join-number");
  await expect(shown).toHaveText(/^\d{3} \d{3}$/);
  return (await shown.textContent())!;
}

const anotherNumber = (number: string) => number.replace(/\d$/, (digit) => String((Number(digit) + 1) % 10));

test("someone without Mirador reads a shared conversation live in a browser, at the owner's address, once the owner types the number it shows, until the share stops", async ({ page, browser }) => {
  await conversationSaying(page, owners, "Hello, browser.");

  const link = await test.step("right after sharing, the share dialog gives a link for browsers at the owner's address, and the same once opened again", async () => {
    await startSharing(page, "SAY Hello, browser.");
    const shown = browserLinkIn(shareDialog(page)).locator("code");
    await expect(shown).toHaveText(new RegExp(`^${owners.origin.replace(/[.]/g, "\\.")}/share/#k=[A-Za-z0-9_-]{43}$`));
    const text = (await shown.textContent())!;
    await shareDialog(page).getByRole("button", { name: "Close" }).click();
    await sharedBadge(page).click();
    await expect(browserLinkIn(shareDialog(page)).locator("code")).toHaveText(text);
    await shareDialog(page).getByRole("button", { name: "Close" }).click();
    return text;
  });

  const readersBrowser = await browser.newContext();
  const reader = await readersBrowser.newPage();
  const prompt = page.getByRole("alertdialog", { name: "Bea asks to read in a browser" });
  const shared = reader.locator(".shared-conversation");

  await test.step("the owner types another number than the browser shows, which turns it away", async () => {
    await reader.goto(link);
    await expect(reader.getByRole("heading", { name: "Read what's shared with you" })).toBeVisible();
    await expect(reader.locator('meta[name="robots"]')).toHaveAttribute("content", "noindex, nofollow, noarchive");
    const gateGaps = await reader.locator(".share-reader-gate form").evaluate((form) => {
      const label = form.querySelector("label")!;
      const input = form.querySelector("input")!;
      const button = form.querySelector("button")!;
      const textRange = document.createRange();
      textRange.selectNodeContents(label.firstChild!);
      return {
        labelToInput: input.getBoundingClientRect().left - textRange.getBoundingClientRect().right,
        inputToButton: button.getBoundingClientRect().left - input.getBoundingClientRect().right,
      };
    });
    expect(gateGaps.labelToInput).toBeGreaterThanOrEqual(6);
    expect(gateGaps.inputToButton).toBeGreaterThanOrEqual(6);
    const number = await askToRead(reader, "Bea");
    await expect(prompt).toContainText("From 127.0.0.1");
    await prompt.getByLabel("Number").fill(anotherNumber(number));
    await prompt.getByRole("button", { name: "Let in" }).click();
    await expect(reader.getByRole("alert")).toHaveText("You weren't let in. Ask the person who shared it, and try again.");
    await expect(prompt).toHaveCount(0);
  });

  await test.step("asked again, the owner types the number it shows, and the browser reads the conversation, read only, across the whole window with no sidebar", async () => {
    await reader.getByRole("button", { name: "Try again" }).click();
    const number = await askToRead(reader, "Bea");
    await prompt.getByLabel("Number").fill(number);
    await prompt.getByRole("button", { name: "Let in" }).click();
    await expect(prompt).toHaveCount(0);
    await expect(shared.locator(".message.agent")).toHaveText(["Hello, browser."]);
    await expect(shared.getByText("Read only")).toBeVisible();
    await expect(reader.locator(".sidebar")).toHaveCount(0);
    await expect(reader.locator(".toggle-sidebar")).toHaveCount(0);
    await expect(shared.locator("textarea, [contenteditable]")).toHaveCount(0);
    await expect(shared).not.toContainText(owners.projectDir);
  });

  await test.step("the owner sees the browser's reader among the readers, and the browser follows the next turn as it comes", async () => {
    await expect(sharedBadge(page)).toHaveText("Shared · 1 reader");
    await sendMessage(page, "SAY Second reply.");
    await expect(shared.locator(".message.agent").last()).toHaveText("Second reply.");
  });

  await test.step("the owner sees the browser's reader reads in a browser: not among the devices that joined, and reading on in a room the share would become", async () => {
    await sharedBadge(page).click();
    await expect(shareDialog(page).getByRole("region", { name: "Readers" }).getByRole("listitem")).toHaveText([/^B\s*Bea\s*in a browser/]);
    await shareDialog(page).getByRole("button", { name: "Turn into a room…" }).click();
    const convert = page.getByRole("dialog", { name: "Turn into a room" });
    await expect(convert.getByText("Those reading in a browser read on in the room, read only: Bea. No new browser can ask to read it.")).toBeVisible();
    await expect(convert.getByRole("combobox", { name: /Bea/ })).toHaveCount(0);
    await convert.getByRole("button", { name: "Cancel" }).click();
    const settings = await openSettings(page, "Devices");
    await expect(settings.getByRole("list", { name: "Devices" })).not.toContainText("Bea");
    await settings.getByRole("button", { name: "Close" }).click();
  });

  await test.step("loaded again, the browser reads at once: it keeps its key", async () => {
    await reader.reload();
    await expect(shared.locator(".message.agent")).toHaveText(["Hello, browser.", "Second reply."]);
    await expect(prompt).toHaveCount(0);
  });

  await test.step("another tab of the browser opens a link to another share, and this tab, loaded again, still reads its own", async () => {
    const otherTab = await readersBrowser.newPage();
    await otherTab.goto(`${owners.origin}/share/#k=${"A".repeat(43)}`);
    await expect(otherTab.getByRole("alert")).toHaveText("This isn't shared any more, or the link is wrong.");
    await otherTab.close();
    await reader.reload();
    await expect(shared.locator(".message.agent")).toHaveText(["Hello, browser.", "Second reply."]);
  });

  const ended = "You can't read this any more: it isn't shared now, or the person who shared it stopped you reading it.";

  await test.step("the owner stops the browser's reader reading it: the browser reads no more, and loaded again it has to ask anew", async () => {
    await sharedBadge(page).click();
    await shareDialog(page).getByRole("region", { name: "Readers" }).getByRole("button", { name: "Stop Bea reading it" }).click();
    await expect(shareDialog(page).getByText("0 readers")).toBeVisible();
    await shareDialog(page).getByRole("button", { name: "Close" }).click();
    await expect(reader.getByRole("alert")).toHaveText(ended);
    await expect(shared).toHaveCount(0);
    await reader.reload();
    await expect(reader.getByLabel("Your name")).toBeVisible();
    await expect(shared).toHaveCount(0);
  });

  await test.step("let in again, giving the owner's name this time, it reads once more by a name of its own", async () => {
    const number = await askToRead(reader, "Ann");
    const asAnn = page.getByRole("alertdialog", { name: "Ann 2 asks to read in a browser" });
    await asAnn.getByLabel("Number").fill(number);
    await asAnn.getByRole("button", { name: "Let in" }).click();
    await expect(shared.locator(".message.agent")).toHaveText(["Hello, browser.", "Second reply."]);
    await sharedBadge(page).click();
    await expect(shareDialog(page).getByRole("region", { name: "Readers" }).getByRole("listitem")).toHaveText([/^A\s*Ann 2\s*in a browser/]);
    await shareDialog(page).getByRole("button", { name: "Close" }).click();
  });

  await test.step("a canvas page loading d3 and three from this machine's canvas server draws in the browser too", async () => {
    await sendMessage(page, canvasPageLoadingLibrariesFrom(`http://127.0.0.1:${owners.port + 1}`));
    await expect(reader.frameLocator(".canvas-panel:visible .canvas-frame.show iframe").locator("#chart")).toHaveText(/^d3 \d/);
    await expect(reader.frameLocator(".canvas-panel:visible .canvas-frame.show iframe").locator("#scene")).toHaveText(/^three \d+/);
  });

  await test.step("the owner stops sharing it, and the browser reads it no more", async () => {
    await sharedBadge(page).click();
    await shareDialog(page).getByRole("button", { name: "Stop sharing" }).click();
    await shareDialog(page).locator(".share-stop-confirm").click();
    await expect(shareDialog(page)).toBeHidden();
    await expect(reader.getByRole("alert")).toHaveText(ended);
    await expect(shared).toHaveCount(0);
    await reader.reload();
    await expect(reader.getByRole("alert")).toHaveText("This isn't shared any more, or the link is wrong.");
  });
  await readersBrowser.close();
});

const ROOM_COMPOSER = /^Write in .*, @ tags an agent…$/;

test("a browser let in reads on in the room the share becomes, read only and listed so, until the owner takes it out; no new browser gets in", async ({ page, browser }) => {
  await signIn(page, owners);
  await startConversation(page, { withModels: false });
  await sendMessage(page, "SAY Hello, room.");
  await waitForTurnToEnd(page);
  await startSharing(page, "SAY Hello, room.");
  const link = (await browserLinkIn(shareDialog(page)).locator("code").textContent())!;
  await shareDialog(page).getByRole("button", { name: "Close" }).click();
  const readersBrowser = await browser.newContext();
  const reader = await readersBrowser.newPage();
  await reader.goto(link);
  const number = await askToRead(reader, "Cleo");
  const prompt = page.getByRole("alertdialog", { name: "Cleo asks to read in a browser" });
  await prompt.getByLabel("Number").fill(number);
  await prompt.getByRole("button", { name: "Let in" }).click();
  await expect(reader.locator(".shared-conversation .message.agent")).toHaveText(["Hello, room."]);
  const roomTimeline = reader.locator(".room-timeline");

  await test.step("no other room of the owner's offers to add the browser's reader, who reads only what they were let in to", async () => {
    await createRoom(page, "Elsewhere", []);
    const settings = await openRoomSettings(page, "Elsewhere", "People");
    await expect(settings.getByRole("list", { name: "People" })).toBeVisible();
    await expect(settings.locator(".room-add-person option", { hasText: "Cleo" })).toHaveCount(0);
    await settings.getByRole("button", { name: "Close" }).click();
    await page.locator(".sidebar .conversation-title", { hasText: "SAY Hello, room." }).click();
  });

  await test.step("the owner turns the share into a room, and the browser reads on in it, read only, with nothing to write, react or reply with", async () => {
    await sharedBadge(page).click();
    await shareDialog(page).getByRole("button", { name: "Turn into a room…" }).click();
    const convert = page.getByRole("dialog", { name: "Turn into a room" });
    await expect(convert.getByText("Those reading in a browser read on in the room, read only: Cleo. No new browser can ask to read it.")).toBeVisible();
    await convert.getByRole("button", { name: "Turn into a room", exact: true }).click();
    await page.getByRole("textbox", { name: ROOM_COMPOSER }).fill("Welcome to the room.");
    await page.getByRole("textbox", { name: ROOM_COMPOSER }).press("Enter");
    await expect(roomTimeline).toContainText("Welcome to the room.");
    await expect(reader.locator(".room-reads-only")).toHaveText("Read only");
    await expect(reader.locator("textarea, [contenteditable]")).toHaveCount(0);
    await expect(reader.locator(".room-react-button, .room-reaction-add, .room-reply-in-thread, .room-mute")).toHaveCount(0);
  });

  await test.step("the browser reads the conversation the room began as above the room's messages, as it read it, and opens it whole from its title", async () => {
    const startedFrom = reader.locator("[data-started-from-in-room]");
    await expect(startedFrom.locator(".room-started-from-title")).toHaveText("Started from SAY Hello, room.");
    await expect(startedFrom.locator(".message.agent")).toHaveText(["Hello, room."]);
    await expect(reader.locator(".room-started-from")).toHaveCount(0);
    await startedFrom.getByRole("button", { name: "SAY Hello, room." }).click();
    await expect(reader.locator("[data-started-from] .message.agent")).toHaveText(["Hello, room."]);
    await reader.getByRole("button", { name: "Back to the room" }).click();
    await expect(roomTimeline).toContainText("Welcome to the room.");
  });

  await test.step("the room lists the browser's reader as reading in a browser, whose role the owner can't change", async () => {
    await page.locator(".room-header:visible .room-here-count").click();
    const listed = page.getByRole("dialog", { name: "People in the room" }).getByRole("list", { name: "People" }).getByRole("listitem").filter({ hasText: "Cleo" });
    await expect(listed).toContainText("in a browser");
    await expect(listed.getByRole("combobox")).toHaveCount(0);
  });

  await test.step("loaded again, the browser reads the room at once", async () => {
    await reader.reload();
    await expect(roomTimeline).toContainText("Welcome to the room.");
  });

  await test.step("a browser new to the link is turned away, and the owner is asked nothing", async () => {
    const newcomersBrowser = await browser.newContext();
    const newcomer = await newcomersBrowser.newPage();
    await newcomer.goto(link);
    await expect(newcomer.getByRole("alert")).toHaveText("This isn't shared any more, or the link is wrong.");
    await expect(newcomer.getByLabel("Your name")).toHaveCount(0);
    await expect(page.getByRole("alertdialog", { name: /asks to read in a browser/ })).toHaveCount(0);
    await newcomersBrowser.close();
  });

  await test.step("the owner takes the browser's reader out of the room, and it reads the room no more", async () => {
    const people = page.getByRole("dialog", { name: "People in the room" });
    await people.getByRole("button", { name: "Remove Cleo" }).click();
    await people.getByRole("button", { name: "Confirm: Remove Cleo" }).click();
    await expect(roomTimeline).toHaveCount(0);
    await reader.reload();
    await expect(reader.getByRole("alert")).toHaveText("This isn't shared any more, or the link is wrong.");
  });
  await readersBrowser.close();
});

test("a Mirador with no address on the network says browsers can't reach its share, and where to give it one", async ({ page }) => {
  await conversationSaying(page, unreachable, "Hello, nobody.");
  const noAddress = "Browsers read a share at this Mirador's address on the network, and it has none yet.";
  await startSharing(page, "SAY Hello, nobody.");
  const browsers = browserLinkIn(shareDialog(page));
  await expect(browsers.getByRole("alert")).toContainText(noAddress);
  await browsers.getByRole("button", { name: "Choose another way…" }).click();
  const settings = page.getByRole("dialog", { name: "Settings" });
  await expect(settings.getByRole("tab", { name: "Devices" })).toHaveAttribute("aria-selected", "true");
  await settings.getByRole("button", { name: "Close" }).click();
  await sharedBadge(page).click();
  await expect(browserLinkIn(shareDialog(page)).getByRole("alert")).toContainText(noAddress);
  await browserLinkIn(shareDialog(page)).getByRole("button", { name: "Choose another way…" }).click();
  await expect(settings.getByRole("tab", { name: "Devices" })).toHaveAttribute("aria-selected", "true");
});

test("turning on 'Anyone with the link' puts a secret in the link so browsers read immediately without a name or number, until rotated or turned off", async ({ page, browser }) => {
  await signIn(page, owners);
  await startConversation(page, { withModels: false });
  await sendMessage(page, "SAY Hello, open link.");
  await waitForTurnToEnd(page);
  await sendMessage(page, `CANVAS show ${JSON.stringify({ title: "Open chart", html: "<h1 id='open-chart'>Open to link holders</h1>" })}`);
  await waitForTurnToEnd(page);

  const firstLink = await test.step("defaults to asking the owner's OK; switching to Anyone with the link adds a secret to the URL fragment", async () => {
    await startSharing(page, "SAY Hello, open link.");
    const browsers = browserLinkIn(shareDialog(page));
    await expect(browsers.getByLabel("Access")).toHaveValue("paired");
    await expect(browsers.locator("code")).toHaveText(new RegExp(`^${owners.origin.replace(/[.]/g, "\\.")}/share/#k=[A-Za-z0-9_-]{43}$`));
    await browsers.getByLabel("Access").selectOption("open-link");
    await expect(browsers.locator("code")).toHaveText(new RegExp(`^${owners.origin.replace(/[.]/g, "\\.")}/share/#k=[A-Za-z0-9_-]{43}&s=[A-Za-z0-9_-]{43}$`));
    const text = (await browsers.locator("code").textContent())!;
    await shareDialog(page).getByRole("button", { name: "Close" }).click();
    return text;
  });

  const firstContext = await browser.newContext();
  const firstReader = await firstContext.newPage();
  const shared = firstReader.locator(".shared-conversation");

  await test.step("a browser opens the secret link and reads immediately with no name prompt or 6-digit number, even after reload, without showing in Readers", async () => {
    await firstReader.goto(firstLink);
    await expect(shared.locator(".message.agent").first()).toHaveText("Hello, open link.");
    await expect(firstReader.getByLabel("Your name")).toHaveCount(0);
    await expect(page.getByRole("alertdialog", { name: /asks to read in a browser/ })).toHaveCount(0);
    await firstReader.reload();
    await expect(shared.locator(".message.agent").first()).toHaveText("Hello, open link.");
    await sharedBadge(page).click();
    await expect(shareDialog(page).getByText("0 readers")).toBeVisible();
  });

  const rotatedLink = await test.step("rotating the link immediately disconnects browsers on the old secret, while the new link opens immediately", async () => {
    const browsers = browserLinkIn(shareDialog(page));
    await browsers.getByRole("button", { name: "Reset link" }).click();
    await expect(browsers.locator("code")).not.toHaveText(firstLink);
    const nextLink = (await browsers.locator("code").textContent())!;
    await expect(firstReader.getByRole("alert")).toHaveText("You can't read this any more: it isn't shared now, or the person who shared it stopped you reading it.");
    await expect(shared).toHaveCount(0);
    return nextLink;
  });

  const secondContext = await browser.newContext();
  const secondReader = await secondContext.newPage();
  await secondReader.goto(rotatedLink);
  await expect(secondReader.locator(".shared-conversation .message.agent").first()).toHaveText("Hello, open link.");

  await test.step("switching back to After your OK drops the secret and disconnects link readers immediately", async () => {
    const browsers = browserLinkIn(shareDialog(page));
    await browsers.getByLabel("Access").selectOption("paired");
    await expect(browsers.locator("code")).toHaveText(new RegExp(`^${owners.origin.replace(/[.]/g, "\\.")}/share/#k=[A-Za-z0-9_-]{43}$`));
    await expect(secondReader.getByRole("alert")).toHaveText("You can't read this any more: it isn't shared now, or the person who shared it stopped you reading it.");
    await shareDialog(page).getByRole("button", { name: "Close" }).click();
  });

  await Promise.all([firstContext.close(), secondContext.close()]);

  await test.step("canvas page shares also support Anyone with the link", async () => {
    await (await openCanvasMore(page)).getByRole("menuitem", { name: "Share page…" }).click();
    const sharing = page.getByRole("dialog", { name: "Share this page" });
    await sharing.getByRole("button", { name: "Share & copy link" }).click();
    const browsers = browserLinkIn(sharing);
    await expect(browsers.getByLabel("Access")).toHaveValue("paired");
    await browsers.getByLabel("Access").selectOption("open-link");
    await expect(browsers.locator("code")).toHaveText(new RegExp(`^${owners.origin.replace(/[.]/g, "\\.")}/share/#k=[A-Za-z0-9_-]{43}&s=[A-Za-z0-9_-]{43}$`));
    const pageLink = (await browsers.locator("code").textContent())!;
    await sharing.getByRole("button", { name: "Close" }).click();

    const pageContext = await browser.newContext();
    const pageReader = await pageContext.newPage();
    await pageReader.goto(pageLink);
    await expect(pageReader.frameLocator(".shared-page .canvas-frame.show iframe").locator("#open-chart")).toHaveText("Open to link holders");
    await expect(pageReader.getByLabel("Your name")).toHaveCount(0);
    await pageContext.close();
  });
});
