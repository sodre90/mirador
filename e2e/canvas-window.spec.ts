import { cpSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { CANVAS_WINDOW_RELOAD_GRACE_MILLISECONDS, isCanvasWindowRoute } from "../shared/canvas-window.ts";
import { DESKTOP_CANVAS_SYNC_EVENT, DESKTOP_CANVAS_WINDOW_EVENT, type DesktopMenuMessage } from "../shared/desktop-menu.ts";
import { addWorkspace, callCanvasTool, createProfile, openCanvasMore, primaryModifier, sendMessage, signIn, untilFramePainted } from "./helpers.ts";
import { TestHost, writeBunProgram } from "./test-host.ts";

const host = new TestHost({ fakePrograms: true });
const promptsFile = join(host.root, "prompts");
const profileName = "canvas-win";

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  cpSync(join(import.meta.dirname, "..", "tests", "fixtures", "workspace-tab-plugins", "tally"), join(host.dataDir, "plugins", "tally"), { recursive: true });
  writeBunProgram(host.fakeProgramsDir, "opencode", join(import.meta.dirname, "fake-acp-agent.ts"), { FAKE_ACP_PROMPTS: promptsFile });
  writeFileSync(promptsFile, "");
  await host.start();
});
test.afterAll(async () => {
  await host.stop();
  await host.cleanUp();
});

const dockedShowView = (page: Page) => page.frameLocator(".canvas-panel:visible .canvas-body > .canvas-frame.show iframe");
const windowShowView = (page: Page) => page.frameLocator(".canvas-window .canvas-panel:visible .canvas-body > .canvas-frame.show iframe");
const tallyTabFrame = (page: Page) => page.locator(".canvas-panel:visible .canvas-frame.workspace-tab iframe");
const tallyTab = (page: Page) => page.frameLocator(".canvas-panel:visible .canvas-frame.workspace-tab iframe");
const tallyTabToggle = (page: Page) => page.locator(".canvas-panel:visible .workspace-tab-toggle", { hasText: "Tally" });
const opensAsCanvasWindow = (page: Page) => page.url().startsWith(`${host.origin}/`) && isCanvasWindowRoute(new URL(page.url()).hash);

async function chooseInPalette(page: Page, entry: string) {
  await page.keyboard.press(`${await primaryModifier(page)}+KeyK`);
  const palette = page.getByLabel("Search conversations and actions");
  await palette.fill(entry);
  await palette.press("Enter");
}

async function startConversation(page: Page, firstMessage: string) {
  const previousUrl = page.url();
  await page.getByRole("button", { name: "+ New conversation" }).click();
  await expect(page).not.toHaveURL(previousUrl);
  const conversationId = page.url().match(/#\/c\/(.+)$/)![1]!;
  await sendMessage(page, firstMessage);
  await expect(page.locator(".chat-header:visible .badge")).toHaveText("idle", { timeout: 60_000 });
  return conversationId;
}

let firstConversationId = "";
let secondConversationId = "";

test("moving the canvas to its own window hides the docked pane, follows conversation switches, stays live, and docks back", async ({ page }) => {
  await signIn(page, host);
  await addWorkspace(page, host.projectDir);
  const profiles = await createProfile(page, profileName, "", "", "opencode");
  await profiles.getByRole("button", { name: "Close" }).click();
  await page.getByLabel("Agent", { exact: true }).selectOption({ label: `${profileName} · opencode` });

  firstConversationId = await startConversation(page, "Alpha conversation");
  await callCanvasTool(host, firstConversationId, "show", { title: "Alpha diagram", html: "<h1 id='page'>Alpha view</h1>" });
  await expect(dockedShowView(page).locator("#page")).toHaveText("Alpha view");

  secondConversationId = await startConversation(page, "Beta conversation");
  await callCanvasTool(host, secondConversationId, "show", { title: "Beta diagram", html: "<h1 id='page'>Beta view</h1>" });
  await expect(dockedShowView(page).locator("#page")).toHaveText("Beta view");

  // Switch back to Alpha before popping out.
  await page.goto(`${host.origin}/#/c/${firstConversationId}`);
  await expect(dockedShowView(page).locator("#page")).toHaveText("Alpha view");

  const opened = page.context().waitForEvent("page");
  await page.locator(".canvas-panel:visible .canvas-popout").click();
  const canvasWindow = await opened;
  await canvasWindow.waitForLoadState();

  await test.step("the canvas window shows only the canvas for the active conversation, and the main window hides its docked canvas", async () => {
    await expect.poll(() => opensAsCanvasWindow(canvasWindow)).toBe(true);
    await expect(windowShowView(canvasWindow).locator("#page")).toHaveText("Alpha view");
    await expect(canvasWindow).toHaveTitle(/^Mirador: Canvas — /);
    await expect(canvasWindow.locator(".chat-column, .sidebar")).toHaveCount(0);
    await expect(page.locator('[data-pane="canvas"]')).toHaveCount(0);
  });

  await test.step("switching conversations in Mirador updates the separate canvas window automatically", async () => {
    await page.goto(`${host.origin}/#/c/${secondConversationId}`);
    await expect(windowShowView(canvasWindow).locator("#page")).toHaveText("Beta view");
    await expect(page.locator('[data-pane="canvas"]')).toHaveCount(0);

    // Switching back to Alpha works cleanly too.
    await page.goto(`${host.origin}/#/c/${firstConversationId}`);
    await expect(windowShowView(canvasWindow).locator("#page")).toHaveText("Alpha view");
  });

  await test.step("new pages and questions arrive live in the separate window without unhiding the docked pane", async () => {
    await page.goto(`${host.origin}/#/c/${secondConversationId}`);
    await expect(windowShowView(canvasWindow).locator("#page")).toHaveText("Beta view");

    const askPromise = callCanvasTool(host, secondConversationId, "ask", {
      question: "Pick one option",
      options: [{ label: "Ship it" }, { label: "Wait" }],
    });
    await expect(canvasWindow.locator(".canvas-panel:visible")).toContainText("Pick one option");
    await expect(canvasWindow.frameLocator(".canvas-panel:visible .ask iframe").locator("#page")).toHaveText("Beta view");
    await expect(page.locator('[data-pane="canvas"]')).toHaveCount(0);

    const shipIt = canvasWindow.locator(".canvas-panel:visible .ask").getByRole("radio", { name: "Ship it", exact: true });
    await expect(async () => {
      await shipIt.check();
      await expect(shipIt).toBeChecked();
    }).toPass();
    await canvasWindow.locator(".canvas-panel:visible .ask").getByRole("button", { name: "Submit" }).click();
    expect(await askPromise).toContain("Ship it");

    await callCanvasTool(host, secondConversationId, "show", { title: "Beta shipped", html: "<h1 id='page'>Beta shipped</h1>" });
    await expect(windowShowView(canvasWindow).locator("#page")).toHaveText("Beta shipped");
    await expect(page.locator('[data-pane="canvas"]')).toHaveCount(0);
  });

  await test.step("clicking Move back in the canvas window closes it and restores the docked canvas", async () => {
    const closed = canvasWindow.waitForEvent("close");
    await canvasWindow.locator(".canvas-panel:visible .canvas-dock").click();
    await closed;
    await expect(page.locator('[data-pane="canvas"]')).toBeVisible();
    await expect(dockedShowView(page).locator("#page")).toHaveText("Beta shipped");
  });
});

test("closing the canvas window or toggling canvas from the main window docks it back, and palette actions switch state", async ({ page }) => {
  await signIn(page, host);
  await page.goto(`${host.origin}/#/c/${firstConversationId}`);
  await expect(dockedShowView(page).locator("#page")).toHaveText("Alpha view");

  const opened = page.context().waitForEvent("page");
  await chooseInPalette(page, "Move canvas to its own window");
  const canvasWindow = await opened;
  await expect(windowShowView(canvasWindow).locator("#page")).toHaveText("Alpha view");
  await expect(page.locator('[data-pane="canvas"]')).toHaveCount(0);

  await test.step("closing the canvas window directly docks the canvas back", async () => {
    await canvasWindow.close();
    await expect(page.locator('[data-pane="canvas"]')).toBeVisible();
    await expect(dockedShowView(page).locator("#page")).toHaveText("Alpha view");
  });

  await test.step("popping out again and clicking the Canvas toggle in Mirador docks it back and closes the window", async () => {
    const reopened = page.context().waitForEvent("page");
    await page.locator(".canvas-panel:visible .canvas-popout").click();
    const secondWindow = await reopened;
    await expect(windowShowView(secondWindow).locator("#page")).toHaveText("Alpha view");
    await expect(page.locator('[data-pane="canvas"]')).toHaveCount(0);

    const closed = secondWindow.waitForEvent("close");
    await page.locator(".chat-header:visible .toggle-canvas").click();
    await closed;
    await expect(page.locator('[data-pane="canvas"]')).toBeVisible();
  });
});

test("only the tab that moved the canvas to its own window drives it and acts on it, while another tab keeps its docked canvas", async ({ page }) => {
  await signIn(page, host);
  await page.goto(`${host.origin}/#/c/${firstConversationId}`);
  await expect(dockedShowView(page).locator("#page")).toHaveText("Alpha view");
  const opened = page.context().waitForEvent("page");
  await page.locator(".canvas-panel:visible .canvas-popout").click();
  const canvasWindow = await opened;
  await expect(windowShowView(canvasWindow).locator("#page")).toHaveText("Alpha view");

  const otherTab = await page.context().newPage();
  await otherTab.goto(`${host.origin}/#/c/${secondConversationId}`);
  await expect(dockedShowView(otherTab).locator("#page")).toHaveText("Beta shipped");

  await test.step("the canvas window follows the tab that owns it, and the other tab keeps its canvas docked", async () => {
    await page.goto(`${host.origin}/#/c/${secondConversationId}`);
    await expect(windowShowView(canvasWindow).locator("#page")).toHaveText("Beta shipped");
    await page.goto(`${host.origin}/#/c/${firstConversationId}`);
    await expect(windowShowView(canvasWindow).locator("#page")).toHaveText("Alpha view");
    await expect(otherTab.locator('[data-pane="canvas"]')).toBeVisible();
    await expect(dockedShowView(otherTab).locator("#page")).toHaveText("Beta shipped");
    await expect(page.locator('[data-pane="canvas"]')).toHaveCount(0);
  });

  await test.step("what the canvas window asks for happens in the tab that owns it only", async () => {
    await (await openCanvasMore(canvasWindow)).getByRole("menuitem", { name: "Share page…" }).click();
    await expect(page.getByRole("dialog", { name: "Share this page" })).toBeVisible();
    await expect(otherTab.getByRole("dialog", { name: "Share this page" })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(windowShowView(canvasWindow).locator("#page")).toHaveText("Alpha view");
  });

  await otherTab.close();
  await canvasWindow.close();
  await expect(page.locator('[data-pane="canvas"]')).toBeVisible();
});

test("a plugin's tab in the canvas window opens a conversation and adds to its composer in the tab that owns the window, which stays a canvas window when it reloads", async ({ page }) => {
  await signIn(page, host);
  await page.goto(`${host.origin}/#/c/${secondConversationId}`);
  await expect(dockedShowView(page).locator("#page")).toHaveText("Beta shipped");
  const opened = page.context().waitForEvent("page");
  await page.locator(".canvas-panel:visible .canvas-popout").click();
  const canvasWindow = await opened;
  await expect(windowShowView(canvasWindow).locator("#page")).toHaveText("Beta shipped");

  const openTallyTab = async () => {
    await tallyTabToggle(canvasWindow).click();
    await expect(tallyTab(canvasWindow).locator("#place")).toHaveText("Drawn in the tab");
    await untilFramePainted(canvasWindow, tallyTabFrame(canvasWindow));
  };

  await test.step("opening a conversation from the tab shows it in the tab that owns the window, which the window follows", async () => {
    await openTallyTab();
    await tallyTab(canvasWindow).getByLabel("Conversation").fill(firstConversationId);
    await tallyTab(canvasWindow).getByRole("button", { name: "Open the conversation" }).click();
    await expect(page).toHaveURL(new RegExp(`#/c/${firstConversationId}$`));
    await expect(windowShowView(canvasWindow).locator("#page")).toHaveText("Alpha view");
    expect(opensAsCanvasWindow(canvasWindow)).toBe(true);
  });

  await test.step("words the tab adds go to the composer of the tab that owns the window", async () => {
    await openTallyTab();
    await tallyTab(canvasWindow).getByRole("button", { name: "Add to the composer" }).click();
    await expect(tallyTab(canvasWindow).locator("#handed")).toHaveText("Added");
    await expect(page.locator(".composer:visible textarea")).toHaveValue("Tally adds this");
    await page.locator(".composer:visible textarea").fill("");
  });

  await test.step("reloaded, the canvas window is still only the canvas", async () => {
    await canvasWindow.reload();
    await expect(canvasWindow.locator(".canvas-window")).toBeVisible();
    await expect(canvasWindow.locator(".chat-column, .sidebar")).toHaveCount(0);
    await expect(windowShowView(canvasWindow).locator("#page")).toHaveText("Alpha view");
  });

  await test.step("when the owning tab closes, add-to-composer fails cleanly and asking to share opens a new main window that adopts the canvas", async () => {
    await openTallyTab();
    const adoptedPromise = page.context().waitForEvent("page");
    await page.close();
    await tallyTab(canvasWindow).getByRole("button", { name: "Add to the composer" }).click();
    await expect(tallyTab(canvasWindow).locator("#handed")).toContainText("composer isn't open");
    await tallyTabToggle(canvasWindow).click();
    await expect(windowShowView(canvasWindow).locator("#page")).toHaveText("Alpha view");
    await (await openCanvasMore(canvasWindow)).getByRole("menuitem", { name: "Share page…" }).click();
    const adoptedMain = await adoptedPromise;
    await expect(adoptedMain.getByRole("dialog", { name: "Share this page" })).toBeVisible();
    await adoptedMain.keyboard.press("Escape");
    await expect(adoptedMain.locator('[data-pane="canvas"]')).toHaveCount(0);
    await canvasWindow.close();
    await expect(adoptedMain.locator('[data-pane="canvas"]')).toBeVisible();
    await adoptedMain.close();
  });
});

test("a duplicated tab with copied sessionStorage picks its own id and never owns the original tab's canvas window", async ({ page }) => {
  await signIn(page, host);
  await page.goto(`${host.origin}/#/c/${firstConversationId}`);
  await expect(dockedShowView(page).locator("#page")).toHaveText("Alpha view");
  const opened = page.context().waitForEvent("page");
  await page.locator(".canvas-panel:visible .canvas-popout").click();
  const canvasWindow = await opened;
  await expect(windowShowView(canvasWindow).locator("#page")).toHaveText("Alpha view");

  const originalTabId = await page.evaluate(() => sessionStorage.getItem("mirador-tab-id"));
  expect(originalTabId).toBeTruthy();

  const dupTab = await page.context().newPage();
  await dupTab.addInitScript((copiedId: string) => {
    if (!sessionStorage.getItem("mirador-tab-id")) sessionStorage.setItem("mirador-tab-id", copiedId);
  }, originalTabId!);
  await dupTab.goto(`${host.origin}/#/c/${secondConversationId}`);
  await expect(dockedShowView(dupTab).locator("#page")).toHaveText("Beta shipped");

  const dupTabId = await dupTab.evaluate(() => sessionStorage.getItem("mirador-tab-id"));
  expect(dupTabId).toBeTruthy();
  expect(dupTabId).not.toBe(originalTabId);

  // Canvas window still follows the original tab, and its requests reach only the original tab.
  await expect(windowShowView(canvasWindow).locator("#page")).toHaveText("Alpha view");
  await (await openCanvasMore(canvasWindow)).getByRole("menuitem", { name: "Share page…" }).click();
  await expect(page.getByRole("dialog", { name: "Share this page" })).toBeVisible();
  await expect(dupTab.getByRole("dialog", { name: "Share this page" })).toHaveCount(0);
  await page.keyboard.press("Escape");

  await dupTab.close();
  await canvasWindow.close();
  await expect(page.locator('[data-pane="canvas"]')).toBeVisible();
});

const canvasHiddenInLayoutOf = (page: Page, conversationId: string) =>
  page.evaluate((id) => JSON.parse(localStorage.getItem("mirador-conversation-layouts") ?? "{}")[id]?.hidden?.canvas === true, conversationId);

test("a reload of the canvas window never docks the canvas, and docking leaves a canvas the conversation hides hidden", async ({ page }) => {
  await signIn(page, host);
  await page.goto(`${host.origin}/#/c/${secondConversationId}`);
  await expect(dockedShowView(page).locator("#page")).toHaveText("Beta shipped");
  await page.locator(".chat-header:visible .toggle-canvas").click();
  await expect(page.locator('[data-pane="canvas"]:visible')).toHaveCount(0);
  expect(await canvasHiddenInLayoutOf(page, secondConversationId)).toBe(true);

  await page.goto(`${host.origin}/#/c/${firstConversationId}`);
  await expect(dockedShowView(page).locator("#page")).toHaveText("Alpha view");
  const opened = page.context().waitForEvent("page");
  await page.locator(".canvas-panel:visible .canvas-popout").click();
  const canvasWindow = await opened;
  await expect(windowShowView(canvasWindow).locator("#page")).toHaveText("Alpha view");

  await test.step("while the canvas window reloads, the main window never shows the docked canvas", async () => {
    await page.evaluate(() => {
      const seen = { dockedCanvas: false };
      Object.assign(window, { seen });
      const lookForDockedCanvas = () => {
        if (document.querySelector('[data-pane="canvas"]')?.checkVisibility()) seen.dockedCanvas = true;
      };
      new MutationObserver(lookForDockedCanvas).observe(document.body, { childList: true, subtree: true, attributes: true });
    });
    await canvasWindow.reload();
    await expect(windowShowView(canvasWindow).locator("#page")).toHaveText("Alpha view");
    await page.waitForTimeout(CANVAS_WINDOW_RELOAD_GRACE_MILLISECONDS + 500);
    expect(await page.evaluate(() => (window as unknown as { seen: { dockedCanvas: boolean } }).seen.dockedCanvas)).toBe(false);
    await expect(page.locator('[data-pane="canvas"]')).toHaveCount(0);
  });

  await test.step("closed while a conversation that hides its canvas shows, the canvas docks hidden there and shown elsewhere", async () => {
    await page.goto(`${host.origin}/#/c/${secondConversationId}`);
    await expect(windowShowView(canvasWindow).locator("#page")).toHaveText("Beta shipped");
    await canvasWindow.close();
    await page.waitForTimeout(CANVAS_WINDOW_RELOAD_GRACE_MILLISECONDS + 500);
    expect(await canvasHiddenInLayoutOf(page, secondConversationId)).toBe(true);
    await expect(page.locator('[data-pane="canvas"]:visible')).toHaveCount(0);
    await page.goto(`${host.origin}/#/c/${firstConversationId}`);
    await expect(dockedShowView(page).locator("#page")).toHaveText("Alpha view");
  });

  await test.step("moved back from the main window's palette while that conversation shows, the canvas docks hidden there too", async () => {
    const reopened = page.context().waitForEvent("page");
    await page.locator(".canvas-panel:visible .canvas-popout").click();
    const secondWindow = await reopened;
    await page.goto(`${host.origin}/#/c/${secondConversationId}`);
    await expect(windowShowView(secondWindow).locator("#page")).toHaveText("Beta shipped");
    const closed = secondWindow.waitForEvent("close");
    await chooseInPalette(page, "Move canvas back to main window");
    await closed;
    expect(await canvasHiddenInLayoutOf(page, secondConversationId)).toBe(true);
    await expect(page.locator('[data-pane="canvas"]:visible')).toHaveCount(0);
    await page.goto(`${host.origin}/#/c/${firstConversationId}`);
    await expect(dockedShowView(page).locator("#page")).toHaveText("Alpha view");
  });
});

/** Stands in for the desktop app's bridge: hands over the nonce and keeps what the page sent it. */
async function asInDesktopApp(page: Page) {
  await page.addInitScript(() => {
    const sent: DesktopMenuMessage[] = [];
    Object.assign(window, { sentToDesktopApp: sent });
    window.__electrobunSendToHost = (message) => {
      sent.push(message);
      if (message.type === "desktop-nonce-request") setTimeout(() => window.dispatchEvent(new CustomEvent("mirador:desktop-nonce", { detail: "nonce-1" })));
    };
  });
  return (type: DesktopMenuMessage["type"]) =>
    page.evaluate((type) => (window as unknown as { sentToDesktopApp: DesktopMenuMessage[] }).sentToDesktopApp.filter((message) => message.type === type), type);
}

test("inside the desktop app, the app opens, syncs, titles, and closes the separate canvas window", async ({ page }) => {
  const sentByMain = await asInDesktopApp(page);
  await signIn(page, host);
  await page.goto(`${host.origin}/#/c/${firstConversationId}`);
  await expect(dockedShowView(page).locator("#page")).toHaveText("Alpha view");

  const pagesBefore = page.context().pages().length;
  await page.locator(".canvas-panel:visible .canvas-popout").click();
  await expect.poll(() => sentByMain("desktop-open-canvas-window")).toEqual([{ type: "desktop-open-canvas-window", nonce: "nonce-1" }]);
  expect(page.context().pages()).toHaveLength(pagesBefore);

  // Desktop app reports the canvas window opened -> main window hides docked pane and sends active target.
  await page.evaluate(
    (eventName) => window.dispatchEvent(new CustomEvent(eventName, { detail: { open: true } })),
    DESKTOP_CANVAS_WINDOW_EVENT,
  );
  await expect(page.locator('[data-pane="canvas"]')).toHaveCount(0);
  await expect.poll(() => sentByMain("desktop-canvas-sync")).toContainEqual({
    type: "desktop-canvas-sync",
    nonce: "nonce-1",
    message: { kind: "active", target: { conversationId: firstConversationId, sideChatId: null, roomId: null } },
  });

  // Open the standalone canvas window page as the desktop app would.
  const canvasWindow = await page.context().newPage();
  const sentByCanvas = await asInDesktopApp(canvasWindow);
  await canvasWindow.goto(`${host.origin}/#/canvas`);
  await expect.poll(() => sentByCanvas("desktop-canvas-sync")).toContainEqual({
    type: "desktop-canvas-sync",
    nonce: "nonce-1",
    message: { kind: "hello" },
  });

  // Relay active conversation to canvas window.
  await canvasWindow.evaluate(
    ({ eventName, conversationId }) =>
      window.dispatchEvent(new CustomEvent(eventName, { detail: { kind: "active", target: { conversationId, sideChatId: null, roomId: null } } })),
    { eventName: DESKTOP_CANVAS_SYNC_EVENT, conversationId: firstConversationId },
  );
  await expect(windowShowView(canvasWindow).locator("#page")).toHaveText("Alpha view");
  await expect.poll(() => sentByCanvas("desktop-window-title")).toContainEqual({
    type: "desktop-window-title",
    nonce: "nonce-1",
    title: expect.stringMatching(/^Mirador: Canvas — /),
  });

  // Clicking Move back tells the desktop app to close the canvas window.
  await canvasWindow.locator(".canvas-panel:visible .canvas-dock").click();
  await expect.poll(() => sentByCanvas("desktop-close-canvas-window")).toEqual([{ type: "desktop-close-canvas-window", nonce: "nonce-1" }]);
  await canvasWindow.close();

  // Desktop app notifies main window that the canvas window closed -> docked pane returns.
  await page.evaluate(
    (eventName) => window.dispatchEvent(new CustomEvent(eventName, { detail: { open: false } })),
    DESKTOP_CANVAS_WINDOW_EVENT,
  );
  await expect(page.locator('[data-pane="canvas"]')).toBeVisible();

  await test.step("popping out again within 2 s of closing the desktop canvas window never briefly docks from an old bye timer", async () => {
    await page.evaluate(
      ({ stateEvent, syncEvent }) => {
        window.dispatchEvent(new CustomEvent(stateEvent, { detail: { open: true } }));
        window.dispatchEvent(new CustomEvent(syncEvent, { detail: { kind: "bye" } }));
        window.dispatchEvent(new CustomEvent(stateEvent, { detail: { open: false } }));
        window.dispatchEvent(new CustomEvent(stateEvent, { detail: { open: true } }));
      },
      { stateEvent: DESKTOP_CANVAS_WINDOW_EVENT, syncEvent: DESKTOP_CANVAS_SYNC_EVENT },
    );
    await expect(page.locator('[data-pane="canvas"]')).toHaveCount(0);
    await page.waitForTimeout(CANVAS_WINDOW_RELOAD_GRACE_MILLISECONDS + 300);
    await expect(page.locator('[data-pane="canvas"]')).toHaveCount(0);
    await page.evaluate(
      (eventName) => window.dispatchEvent(new CustomEvent(eventName, { detail: { open: false } })),
      DESKTOP_CANVAS_WINDOW_EVENT,
    );
    await expect(page.locator('[data-pane="canvas"]')).toBeVisible();
  });

  await test.step("add-to-composer from desktop canvas window reports failure when the main window has no open composer, and success when it does", async () => {
    await page.evaluate(
      ({ syncEvent }) =>
        window.dispatchEvent(new CustomEvent(syncEvent, { detail: { kind: "add-to-composer", requestId: "req-missing", conversationId: "not-open-conversation", text: "Hello" } })),
      { syncEvent: DESKTOP_CANVAS_SYNC_EVENT },
    );
    await expect.poll(() => sentByMain("desktop-canvas-sync")).toContainEqual({
      type: "desktop-canvas-sync",
      nonce: "nonce-1",
      message: { kind: "add-to-composer-result", requestId: "req-missing", ok: false, error: "The conversation's composer isn't open." },
    });
    await page.evaluate(
      ({ syncEvent, conversationId }) =>
        window.dispatchEvent(new CustomEvent(syncEvent, { detail: { kind: "add-to-composer", requestId: "req-open", conversationId, text: "From canvas" } })),
      { syncEvent: DESKTOP_CANVAS_SYNC_EVENT, conversationId: firstConversationId },
    );
    await expect.poll(() => sentByMain("desktop-canvas-sync")).toContainEqual({
      type: "desktop-canvas-sync",
      nonce: "nonce-1",
      message: { kind: "add-to-composer-result", requestId: "req-open", ok: true },
    });
    await expect(page.locator(".composer:visible textarea")).toHaveValue("From canvas");
    await page.locator(".composer:visible textarea").fill("");
  });

  await test.step("dragging the canvas grip outside the window in the desktop app sends the drop coordinates", async () => {
    const grip = page.locator(".canvas-panel:visible .pane-grip");
    const box = (await grip.boundingBox())!;
    const outsideX = page.viewportSize()!.width + 120;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(outsideX, 160, { steps: 5 });
    await expect(page.locator(".pane-tear-off-cue")).toHaveText("Release to move canvas to its own window");
    await page.mouse.up();
    await expect.poll(() => sentByMain("desktop-open-canvas-window")).toContainEqual({
      type: "desktop-open-canvas-window",
      nonce: "nonce-1",
      at: { screenX: expect.any(Number), screenY: expect.any(Number) },
    });
  });
});

test("inside the desktop app, what the canvas window asked while the main window was closed happens once the reopened main window's page is ready", async ({ page }) => {
  await signIn(page, host);
  await page.goto(`${host.origin}/#/c/${firstConversationId}`);
  await expect(dockedShowView(page).locator("#page")).toHaveText("Alpha view");
  const itemId = (await page.locator(".canvas-panel:visible .canvas-body > .canvas-frame.show iframe").getAttribute("title"))!;

  const reopened = await page.context().newPage();
  await reopened.addInitScript(
    ({ stateEvent, syncEvent, asked }) => {
      window.__electrobunSendToHost = (message) => {
        if (message.type !== "desktop-nonce-request") return;
        setTimeout(() => {
          window.dispatchEvent(new CustomEvent("mirador:desktop-nonce", { detail: "nonce-1" }));
          window.dispatchEvent(new CustomEvent(stateEvent, { detail: { open: true } }));
          window.dispatchEvent(new CustomEvent(syncEvent, { detail: asked }));
        });
      };
    },
    { stateEvent: DESKTOP_CANVAS_WINDOW_EVENT, syncEvent: DESKTOP_CANVAS_SYNC_EVENT, asked: { kind: "share-page", conversationId: firstConversationId, itemId } },
  );
  await reopened.goto(`${host.origin}/#/c/${firstConversationId}`);
  await expect(reopened.getByRole("dialog", { name: "Share this page" })).toBeVisible();
  await reopened.close();
});

test("dragging the canvas grip outside the window shows a tear-off cue and pops the canvas out on release", async ({ page }) => {
  await signIn(page, host);
  await page.goto(`${host.origin}/#/c/${firstConversationId}`);
  await expect(dockedShowView(page).locator("#page")).toHaveText("Alpha view");

  const grip = page.locator(".canvas-panel:visible .pane-grip");
  const box = (await grip.boundingBox())!;
  const startX = box.x + box.width / 2;
  const startY = box.y + box.height / 2;
  const outsideX = page.viewportSize()!.width + 80;

  await test.step("dragging back inside clears the cue and leaves the canvas docked", async () => {
    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await page.mouse.move(outsideX, 200, { steps: 5 });
    await expect(page.locator(".pane-tear-off-cue")).toHaveText("Release to move canvas to its own window");
    await page.mouse.move(startX, startY, { steps: 5 });
    await expect(page.locator(".pane-tear-off-cue")).toHaveCount(0);
    await page.mouse.up();
    await expect(page.locator('[data-pane="canvas"]')).toBeVisible();
  });

  await test.step("releasing outside the window opens the separate canvas window and hides the docked pane", async () => {
    const opened = page.context().waitForEvent("page");
    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await page.mouse.move(outsideX, 200, { steps: 5 });
    await expect(page.locator(".pane-tear-off-cue")).toBeVisible();
    await page.mouse.up();

    const canvasWindow = await opened;
    await expect.poll(() => opensAsCanvasWindow(canvasWindow)).toBe(true);
    await expect(windowShowView(canvasWindow).locator("#page")).toHaveText("Alpha view");
    await expect(page.locator('[data-pane="canvas"]')).toHaveCount(0);
    await canvasWindow.close();
    await expect(page.locator('[data-pane="canvas"]')).toBeVisible();
  });
});

test("a page that isn't a secure context, as over a phone's plain http, still loads and opens conversations, and so does a canvas window there", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.context().addInitScript(() => Object.defineProperty(Crypto.prototype, "randomUUID", { value: undefined }));
  await signIn(page, host);
  await expect(page.getByText("No conversation selected")).toBeVisible();
  await page.goto(`${host.origin}/#/c/${firstConversationId}`);
  await expect(dockedShowView(page).locator("#page")).toHaveText("Alpha view");
  const canvasWindow = await page.context().newPage();
  canvasWindow.on("pageerror", (error) => pageErrors.push(error.message));
  await canvasWindow.goto(`${host.origin}/#/canvas`);
  await expect(canvasWindow.locator(".canvas-window .empty-state")).toHaveText("Select a conversation in Mirador to see its canvas here.");
  await canvasWindow.close();
  expect(pageErrors).toEqual([]);
});

test("a canvas kept hidden doesn't draw again while another conversation streams", async ({ page }) => {
  await signIn(page, host);
  await page.goto(`${host.origin}/#/c/${firstConversationId}`);
  await expect(dockedShowView(page).locator("#page")).toHaveText("Alpha view");
  await page.goto(`${host.origin}/#/c/${secondConversationId}`);
  await expect(dockedShowView(page).locator("#page")).toHaveText("Beta shipped");

  /** React gives an element's props a new object each time the component around it draws again. */
  const hiddenKeptCanvasesDrawnAgain = () =>
    page.evaluate(() => {
      const hiddenKeptCanvases = [...document.querySelectorAll<HTMLElement>(".kept-canvas")].filter((canvas) => canvas.style.display === "none");
      const reactPropsOf = (element: HTMLElement) => {
        const key = Object.keys(element).find((name) => name.startsWith("__reactProps$"))!;
        return (element as unknown as Record<string, unknown>)[key];
      };
      const marked = window as unknown as { propsWhenMarked?: Map<HTMLElement, unknown> };
      marked.propsWhenMarked ??= new Map(hiddenKeptCanvases.map((canvas) => [canvas, reactPropsOf(canvas)]));
      const drawnAgain = [...marked.propsWhenMarked].filter(([canvas, props]) => reactPropsOf(canvas) !== props).length;
      return { hidden: hiddenKeptCanvases.length, drawnAgain };
    });
  expect(await hiddenKeptCanvasesDrawnAgain()).toEqual({ hidden: 1, drawnAgain: 0 });

  await sendMessage(page, "Beta streams on");
  await expect(page.locator(".timeline:visible .message.user", { hasText: "Beta streams on" })).toBeVisible();
  await expect(page.locator(".chat-header:visible .badge")).toHaveText("idle", { timeout: 60_000 });
  expect(await hiddenKeptCanvasesDrawnAgain()).toEqual({ hidden: 1, drawnAgain: 0 });
});
