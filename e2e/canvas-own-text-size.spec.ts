import { cpSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { addWorkspace, answerCanvasQuestion, callCanvasTool, chooseInSettings, createProfile, openSettings, primaryModifier, sendMessage, signIn, walkthroughView } from "./helpers.ts";
import { TestHost, writeBunProgram } from "./test-host.ts";

const host = new TestHost({ fakePrograms: true });
const profileName = "canvas-own-text-size";

test.describe.configure({ mode: "serial" });
test.beforeAll(async () => {
  const promptsFile = join(host.root, "prompts");
  writeBunProgram(host.fakeProgramsDir, "opencode", join(import.meta.dirname, "fake-acp-agent.ts"), { FAKE_ACP_PROMPTS: promptsFile });
  writeFileSync(promptsFile, "");
  cpSync(join(import.meta.dirname, "..", "tests", "fixtures", "canvas-plugins", "board"), join(host.dataDir, "plugins", "board"), { recursive: true });
  await host.start();
});
test.afterAll(async () => {
  await host.stop();
  await host.cleanUp();
});

const plan = {
  title: "Own text size plan",
  html: `<style>p { font-size: 13px; line-height: 20px; margin: 0; }</style><p id="line">Text the agent sized in pixels</p>`,
};

const shownFrame = (page: Page) => page.locator(".canvas-panel:visible .canvas-frame.show iframe");
const shownPage = (page: Page) => shownFrame(page).contentFrame();
const appScale = (page: Page) => page.evaluate(() => document.documentElement.style.getPropertyValue("--font-scale"));
const storedCanvasScale = (page: Page) => page.evaluate(() => localStorage.getItem("mirador-canvas-scale"));
/** The page's line is 20px tall at 100%, so its height reads the zoom the canvas shows it at. */
const canvasZoom = (page: Page) => shownPage(page).locator("#line").evaluate((node) => node.getBoundingClientRect().height / 20);

let setUp = false;

async function showPlan(page: Page) {
  const conversationId = await startConversation(page);
  await callCanvasTool(host, conversationId, "show", plan);
  await expect(shownPage(page).locator("#line")).toBeVisible();
  await expect.poll(() => canvasZoom(page)).toBeCloseTo(1, 1);
  return conversationId;
}

async function startConversation(page: Page) {
  await page.setViewportSize({ width: 1400, height: 900 });
  await signIn(page, host);
  if (!setUp) {
    await addWorkspace(page, host.projectDir);
    const profiles = await createProfile(page, profileName, "", "", "opencode");
    await profiles.getByRole("button", { name: "Close" }).click();
    setUp = true;
  }
  await page.getByLabel("Agent", { exact: true }).selectOption({ label: `${profileName} · opencode` });
  const previousUrl = page.url();
  await page.getByRole("button", { name: "+ New conversation" }).click();
  await expect(page).not.toHaveURL(previousUrl);
  const conversationId = page.url().match(/#\/c\/(.+)$/)![1]!;
  await sendMessage(page, "SAY ready");
  await expect(page.locator(".chat-header:visible .badge")).toHaveText("idle", { timeout: 60_000 });
  return conversationId;
}

test("zoom keys pressed in a shown page size the canvas alone, and 0 gives it the app's size back", async ({ page }) => {
  await showPlan(page);
  const primary = await primaryModifier(page);

  await test.step("Ctrl/Cmd and + in the page zooms the page and leaves the app's text size", async () => {
    await shownPage(page).locator("#line").click();
    await page.keyboard.press(`${primary}+Equal`);
    await expect.poll(() => canvasZoom(page)).toBeCloseTo(1.4, 1);
    expect(await appScale(page)).toBe("1");
    expect(await storedCanvasScale(page)).toBe("140");
  });

  await test.step("and − steps it back down from where the canvas is", async () => {
    await page.keyboard.press(`${primary}+Minus`);
    await expect.poll(() => canvasZoom(page)).toBeCloseTo(1, 1);
    expect(await appScale(page)).toBe("1");
    // Back on the app's size it follows the app again.
    expect(await storedCanvasScale(page)).toBe("app");
  });

  await test.step("0 in the page returns a canvas with a size of its own to following the app's size, and leaves the app's alone", async () => {
    await page.keyboard.press(`${primary}+Equal`);
    await expect.poll(() => canvasZoom(page)).toBeCloseTo(1.4, 1);
    await chooseInSettings(page, "Text size", "70%");
    await shownPage(page).locator("#line").click();
    await page.keyboard.press(`${primary}+Digit0`);
    await expect.poll(() => storedCanvasScale(page)).toBe("app");
    expect(await appScale(page)).toBe("0.7");
    await expect.poll(() => canvasZoom(page)).toBeCloseTo(0.7, 1);
    await chooseInSettings(page, "Text size", "140%");
    await expect.poll(() => canvasZoom(page)).toBeCloseTo(1.4, 1);
    await chooseInSettings(page, "Text size", "100%");
    await expect.poll(() => canvasZoom(page)).toBeCloseTo(1, 1);
  });

  await test.step("0 in a page that follows the app resets the app's text size to 100%", async () => {
    await chooseInSettings(page, "Text size", "140%");
    await expect.poll(() => canvasZoom(page)).toBeCloseTo(1.4, 1);
    await shownPage(page).locator("#line").click();
    await page.keyboard.press(`${primary}+Digit0`);
    await expect.poll(() => appScale(page)).toBe("1");
    expect(await storedCanvasScale(page)).toBe("app");
    await expect.poll(() => canvasZoom(page)).toBeCloseTo(1, 1);
  });
});

test("a whole question, its own words and the agent's page in it alike, is sized with the canvas's text size", async ({ page }) => {
  const conversationId = await startConversation(page);
  const primary = await primaryModifier(page);
  const ask = page.locator(".ask:visible");
  const questionTextPx = () => ask.locator("h3").evaluate((node) => parseFloat(getComputedStyle(node).fontSize));
  /** The context line is 20px tall at 100%, so its height reads the zoom its frame shows it at. */
  const contextZoom = () => ask.locator(".canvas-frame.ask-context iframe").contentFrame().locator("#line").evaluate((node) => node.getBoundingClientRect().height / 20);

  await test.step("with the canvas at 140% and the app at 100%, the question's title grows with the page in it", async () => {
    await chooseInSettings(page, "Canvas text size", "140%");
    void callCanvasTool(host, conversationId, "ask", { question: "Which size?", html: plan.html, options: [{ label: "Big" }, { label: "Small" }] }).catch(() => {});
    await expect(ask.getByRole("radio", { name: "Big", exact: true })).toBeVisible();
    await expect.poll(contextZoom).toBeCloseTo(1.4, 1);
    expect(await questionTextPx()).toBeCloseTo(15 * 1.4, 1);
    expect(await appScale(page)).toBe("1");
  });

  await test.step("Ctrl/Cmd and − on a focused answer steps the canvas's text size, title and page together", async () => {
    await ask.getByRole("radio", { name: "Big", exact: true }).focus();
    await page.keyboard.press(`${primary}+Minus`);
    await expect.poll(() => storedCanvasScale(page)).toBe("app");
    await expect.poll(contextZoom).toBeCloseTo(1, 1);
    expect(await questionTextPx()).toBeCloseTo(15, 1);
    await page.keyboard.press(`${primary}+Minus`);
    await expect.poll(() => storedCanvasScale(page)).toBe("70");
    await expect.poll(contextZoom).toBeCloseTo(0.7, 1);
    expect(await questionTextPx()).toBeCloseTo(15 * 0.7, 1);
    expect(await appScale(page)).toBe("1");
  });

  await answerCanvasQuestion(page, "Small");
  await chooseInSettings(page, "Canvas text size", "Same as text size");
});

test("zoom keys in the canvas's own window step the canvas text size when a page or question has focus, and sync with the main window", async ({ page }) => {
  const conversationId = await showPlan(page);
  const primary = await primaryModifier(page);

  const opened = page.context().waitForEvent("page");
  await page.locator(".canvas-panel:visible .canvas-popout").click();
  const canvasWindow = await opened;
  await canvasWindow.waitForLoadState();
  const windowShownPage = canvasWindow.locator(".canvas-window .canvas-panel:visible .canvas-frame.show iframe").contentFrame();
  const windowCanvasZoom = () => windowShownPage.locator("#line").evaluate((node) => node.getBoundingClientRect().height / 20);
  await expect(windowShownPage.locator("#line")).toBeVisible();
  await expect.poll(windowCanvasZoom).toBeCloseTo(1, 1);

  try {
    await test.step("setting Text size and Canvas text size in the main window updates the already-open canvas window", async () => {
      await chooseInSettings(page, "Text size", "140%");
      await expect.poll(() => appScale(canvasWindow)).toBe("1.4");
      await expect.poll(windowCanvasZoom).toBeCloseTo(1.4, 1);
      await chooseInSettings(page, "Text size", "100%");
      await expect.poll(() => appScale(canvasWindow)).toBe("1");
      await expect.poll(windowCanvasZoom).toBeCloseTo(1, 1);

      await chooseInSettings(page, "Canvas text size", "140%");
      await expect.poll(windowCanvasZoom).toBeCloseTo(1.4, 1);
      expect(await appScale(canvasWindow)).toBe("1");
    });

    await test.step("Ctrl/Cmd and +/−/0 in the canvas window's page step and reset the canvas text size without resizing chrome", async () => {
      await windowShownPage.locator("#line").click();
      await canvasWindow.keyboard.press(`${primary}+Equal`);
      await expect.poll(windowCanvasZoom).toBeCloseTo(2, 1);
      expect(await storedCanvasScale(canvasWindow)).toBe("200");
      expect(await appScale(canvasWindow)).toBe("1");
      expect(await appScale(page)).toBe("1");

      await canvasWindow.keyboard.press(`${primary}+Minus`);
      await expect.poll(windowCanvasZoom).toBeCloseTo(1.4, 1);
      expect(await storedCanvasScale(canvasWindow)).toBe("140");

      await canvasWindow.keyboard.press(`${primary}+Digit0`);
      await expect.poll(() => storedCanvasScale(canvasWindow)).toBe("app");
      await expect.poll(windowCanvasZoom).toBeCloseTo(1, 1);
      expect(await appScale(canvasWindow)).toBe("1");
    });

    await test.step("Ctrl/Cmd and + on a focused question in the canvas window steps the canvas text size", async () => {
      void callCanvasTool(host, conversationId, "ask", { question: "Window size?", html: plan.html, options: [{ label: "Yes" }, { label: "No" }] }).catch(() => {});
      const ask = canvasWindow.locator(".ask:visible");
      const questionTextPx = () => ask.locator("h3").evaluate((node) => parseFloat(getComputedStyle(node).fontSize));
      const contextZoom = () => ask.locator(".canvas-frame.ask-context iframe").last().contentFrame().locator("#line").evaluate((node) => node.getBoundingClientRect().height / 20);
      await expect(ask.getByRole("radio", { name: "Yes", exact: true })).toBeVisible();
      await ask.getByRole("radio", { name: "Yes", exact: true }).focus();
      await canvasWindow.keyboard.press(`${primary}+Equal`);
      await expect.poll(() => storedCanvasScale(canvasWindow)).toBe("140");
      await expect.poll(contextZoom).toBeCloseTo(1.4, 1);
      expect(await questionTextPx()).toBeCloseTo(15 * 1.4, 1);
      expect(await appScale(canvasWindow)).toBe("1");

      await answerCanvasQuestion(canvasWindow, "Yes");
      await chooseInSettings(page, "Canvas text size", "Same as text size");
    });

    await test.step("Ctrl/Cmd and +/0 on the canvas window's chrome steps the app text size in both windows", async () => {
      await canvasWindow.locator(".canvas-panel:visible .canvas-dock").focus();
      await canvasWindow.keyboard.press(`${primary}+Equal`);
      await expect.poll(() => appScale(canvasWindow)).toBe("1.4");
      await expect.poll(() => appScale(page)).toBe("1.4");
      expect(await storedCanvasScale(canvasWindow)).toBe("app");

      await canvasWindow.keyboard.press(`${primary}+Digit0`);
      await expect.poll(() => appScale(canvasWindow)).toBe("1");
      await expect.poll(() => appScale(page)).toBe("1");
    });
  } finally {
    await canvasWindow.close();
  }
});

test("a plugin's view is sized with the app's text size, not the canvas's", async ({ page }) => {
  const conversationId = await startConversation(page);
  const primary = await primaryModifier(page);

  await test.step("Ctrl/Cmd and + in a plugin's view steps the app's text size", async () => {
    await callCanvasTool(host, conversationId, "show_card", { title: "Hello", text: "First" });
    await expect(walkthroughView(page).locator("#title")).toHaveText("Hello");
    await walkthroughView(page).getByRole("button", { name: "Press" }).focus();
    await page.keyboard.press(`${primary}+Equal`);
    await expect.poll(() => appScale(page)).toBe("1.4");
    expect([null, "app"]).toContain(await storedCanvasScale(page));
  });
});

test("the Canvas text size choices list Same as text size first, then the sizes in order", async ({ page }) => {
  await showPlan(page);
  const settings = await openSettings(page, "Appearance");
  const options = settings.getByRole("radiogroup", { name: "Canvas text size", exact: true }).getByRole("radio");
  await expect(options).toHaveText(["Same as text size", "50%", "70%", "100%", "140%", "200%"].map((label) => new RegExp(`${label}$`)));
});

test("Canvas text size in Settings sets the page apart from the app's text size until Same as text size is chosen", async ({ page }) => {
  await showPlan(page);

  await test.step("140% zooms the page while the app stays at 100%", async () => {
    await chooseInSettings(page, "Canvas text size", "140%");
    await expect.poll(() => canvasZoom(page)).toBeCloseTo(1.4, 1);
    expect(await appScale(page)).toBe("1");
  });

  await test.step("changing the app's text size leaves the canvas at 140%", async () => {
    await chooseInSettings(page, "Text size", "200%");
    expect(await appScale(page)).toBe("2");
    await expect.poll(() => canvasZoom(page)).toBeCloseTo(1.4, 1);
    await chooseInSettings(page, "Text size", "70%");
    expect(await appScale(page)).toBe("0.7");
    await expect.poll(() => canvasZoom(page)).toBeCloseTo(1.4, 1);
  });

  await test.step("Same as text size makes it follow the app again", async () => {
    await chooseInSettings(page, "Canvas text size", "Same as text size");
    await expect.poll(() => canvasZoom(page)).toBeCloseTo(0.7, 1);
    await chooseInSettings(page, "Text size", "100%");
    await expect.poll(() => canvasZoom(page)).toBeCloseTo(1, 1);
  });

  await test.step("the choice is kept after a reload", async () => {
    await chooseInSettings(page, "Canvas text size", "50%");
    await page.reload();
    await expect(shownPage(page).locator("#line")).toBeVisible();
    await expect.poll(() => canvasZoom(page)).toBeCloseTo(0.5, 1);
    const settings = await openSettings(page, "Appearance");
    await expect(settings.getByRole("radiogroup", { name: "Canvas text size" }).getByRole("radio", { name: "50%" })).toBeChecked();
  });
});
