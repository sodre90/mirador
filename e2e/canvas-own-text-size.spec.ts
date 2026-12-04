import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { addWorkspace, callCanvasTool, chooseInSettings, createProfile, openSettings, primaryModifier, sendMessage, signIn } from "./helpers.ts";
import { TestHost, writeBunProgram } from "./test-host.ts";

const host = new TestHost({ fakePrograms: true });
const profileName = "canvas-own-text-size";

test.describe.configure({ mode: "serial" });
test.beforeAll(async () => {
  const promptsFile = join(host.root, "prompts");
  writeBunProgram(host.fakeProgramsDir, "opencode", join(import.meta.dirname, "fake-acp-agent.ts"), { FAKE_ACP_PROMPTS: promptsFile });
  writeFileSync(promptsFile, "");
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
  await callCanvasTool(host, conversationId, "show", plan);
  await expect(shownPage(page).locator("#line")).toBeVisible();
  await expect.poll(() => canvasZoom(page)).toBeCloseTo(1, 1);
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

  await test.step("0 in the page returns the canvas to following the app's size", async () => {
    await page.keyboard.press(`${primary}+Equal`);
    await expect.poll(() => canvasZoom(page)).toBeCloseTo(1.4, 1);
    await page.keyboard.press(`${primary}+Digit0`);
    await expect.poll(() => storedCanvasScale(page)).toBe("app");
    expect(await appScale(page)).toBe("1");
    await expect.poll(() => canvasZoom(page)).toBeCloseTo(1, 1);
    await chooseInSettings(page, "Text size", "140%");
    await expect.poll(() => canvasZoom(page)).toBeCloseTo(1.4, 1);
    await chooseInSettings(page, "Text size", "100%");
    await expect.poll(() => canvasZoom(page)).toBeCloseTo(1, 1);
  });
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
