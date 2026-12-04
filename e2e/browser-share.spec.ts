import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { addWorkspace, canvasPageLoadingLibrariesFrom, createProfile, nameOwnProfile, openSettings, reachedAtOwnPort, sendMessage, signIn, startConversation, waitForTurnToEnd } from "./helpers.ts";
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
const browserLinkIn = (dialog: Locator) => dialog.getByRole("region", { name: "Link for browsers" });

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

const inviteDialog = (page: Page) => page.getByRole("dialog", { name: /^Invite to / });

/** Shares the conversation from its sidebar menu until the owner stops it, which leaves the owner in the invite step. */
async function startSharing(page: Page, title: string) {
  await page.locator(".sidebar .conversation-title", { hasText: title }).click({ button: "right" });
  await page.getByRole("menu").getByRole("menuitem", { name: "Share conversation…" }).click();
  await shareDialog(page).getByLabel("Readable for").selectOption({ label: "Until you stop sharing" });
  await shareDialog(page).getByRole("button", { name: "Share", exact: true }).click();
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

  const link = await test.step("right after sharing, the invite step gives a link for browsers at the owner's address, as the share dialog does after", async () => {
    await startSharing(page, "SAY Hello, browser.");
    const shown = browserLinkIn(inviteDialog(page)).locator("code");
    await expect(shown).toHaveText(new RegExp(`^${owners.origin.replace(/[.]/g, "\\.")}/share/#k=[A-Za-z0-9_-]{43}$`));
    const text = (await shown.textContent())!;
    await inviteDialog(page).getByRole("button", { name: "Cancel" }).click();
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
    const number = await askToRead(reader, "Bea");
    await expect(prompt).toContainText("From 127.0.0.1");
    await prompt.getByLabel("Number").fill(anotherNumber(number));
    await prompt.getByRole("button", { name: "Let in" }).click();
    await expect(reader.getByRole("alert")).toHaveText("You weren't let in. Ask the person who shared it, and try again.");
    await expect(prompt).toHaveCount(0);
  });

  await test.step("asked again, the owner types the number it shows, and the browser reads the conversation, read only", async () => {
    await reader.getByRole("button", { name: "Try again" }).click();
    const number = await askToRead(reader, "Bea");
    await prompt.getByLabel("Number").fill(number);
    await prompt.getByRole("button", { name: "Let in" }).click();
    await expect(prompt).toHaveCount(0);
    await expect(shared.locator(".message.agent")).toHaveText(["Hello, browser."]);
    await expect(shared.getByText("Read only")).toBeVisible();
    await expect(shared.locator("textarea, [contenteditable]")).toHaveCount(0);
    await expect(shared).not.toContainText(owners.projectDir);
  });

  await test.step("the owner sees the browser's reader among the readers, and the browser follows the next turn as it comes", async () => {
    await expect(sharedBadge(page)).toHaveText("Shared · 1 reader");
    await sendMessage(page, "SAY Second reply.");
    await expect(shared.locator(".message.agent").last()).toHaveText("Second reply.");
  });

  await test.step("the owner sees the browser's reader reads in a browser: not among the devices that joined, and left out of a room the share would become", async () => {
    await sharedBadge(page).click();
    await expect(shareDialog(page).getByRole("region", { name: "Readers" }).getByRole("listitem")).toHaveText([/^Bea\s*in a browser/]);
    await shareDialog(page).getByRole("button", { name: "Turn into a room…" }).click();
    const convert = page.getByRole("dialog", { name: "Turn into a room" });
    await expect(convert.getByText("Those reading in a browser stop reading, since a room is for people with Mirador: Bea.")).toBeVisible();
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

  const ended = "You can't read this any more: it isn't shared now, or the person who shared it stopped you reading it.";

  await test.step("the owner stops the browser's reader reading it: the browser reads no more, and loaded again it has to ask anew", async () => {
    await sharedBadge(page).click();
    await shareDialog(page).getByRole("region", { name: "Readers" }).getByRole("button", { name: "Stop Bea reading it" }).click();
    await expect(shareDialog(page).getByText("Nobody reads it yet.")).toBeVisible();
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
    await expect(shareDialog(page).getByRole("region", { name: "Readers" }).getByRole("listitem")).toHaveText([/^Ann 2\s*in a browser/]);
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

test("a Mirador with no address on the network says browsers can't reach its share, and where to give it one", async ({ page }) => {
  await conversationSaying(page, unreachable, "Hello, nobody.");
  const noAddress = "Browsers read a share at this Mirador's address on the network, and it has none yet.";
  await startSharing(page, "SAY Hello, nobody.");
  const browsers = browserLinkIn(inviteDialog(page));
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
