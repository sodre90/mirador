import { expect, test, type Locator, type Page } from "@playwright/test";
import { MIRADOR_VERSION } from "../shared/version.ts";
import { openSettings, signIn } from "./helpers.ts";
import { TestHost } from "./test-host.ts";

const host = new TestHost();

test.beforeAll(() => host.start());
test.afterAll(async () => {
  await host.stop();
  await host.cleanUp();
});

test("Settings shows one page at a time, chosen from the list on the left by click or with Up and Down", async ({ page }) => {
  await signIn(page, host);
  const settings = await openSettings(page);
  const pages = settings.getByRole("tablist", { name: "Settings pages" });
  const tab = (name: string) => pages.getByRole("tab", { name });

  await expect(pages.getByRole("tab")).toHaveText(["Appearance", "Conversations", "Transcript", "Templates", "Files and links", "Host", "Voice", "Terminal", "Canvas", "Layout", "Devices", "Notifications", "Export and import", "About"]);
  await expect(tab("Appearance")).toHaveAttribute("aria-selected", "true");
  await expect(settings.getByRole("radiogroup", { name: "Theme" })).toBeVisible();

  await tab("Devices").click();
  await expect(settings.getByRole("button", { name: "Invite a device" })).toBeVisible();
  await expect(settings.getByRole("radiogroup", { name: "Theme" })).toHaveCount(0);

  await page.keyboard.press("ArrowDown");
  await expect(tab("Notifications")).toBeFocused();
  await expect(tab("Notifications")).toHaveAttribute("aria-selected", "true");
  await expect(settings.getByRole("heading", { name: "Notifications" })).toBeVisible();
  await page.keyboard.press("ArrowDown");
  await expect(tab("Export and import")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(tab("About")).toBeFocused();
  await expect(settings.getByText(`Mirador ${MIRADOR_VERSION}`)).toBeVisible();
  await page.keyboard.press("ArrowDown");
  await expect(tab("Appearance")).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowUp");
  await expect(tab("Devices")).toBeFocused();
  await expect(settings.getByRole("button", { name: "Invite a device" })).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(settings).toHaveCount(0);
  await openSettings(page, "Layout");
  await expect(settings.getByRole("heading", { name: "Default layout" })).toBeVisible();
});

test("each kind of setting has its page, and a badge beside a heading says where its settings are kept", async ({ page }) => {
  await signIn(page, host);
  const settings = await openSettings(page);
  const tab = (name: string) => settings.getByRole("tab", { name, exact: true });
  const heading = (name: string) => settings.getByRole("heading", { name });
  const scopeOf = (name: string) => heading(name).locator(".settings-scope");

  await expect(scopeOf("Appearance")).toHaveText("This browser");
  await expect(settings.getByRole("radiogroup", { name: "Shell commands" })).toHaveCount(0);
  await expect(settings.getByLabel("Show timestamps")).toHaveCount(0);
  await expect(settings.getByText("Remembered in this browser.")).toHaveCount(0);

  await tab("Transcript").click();
  await expect(scopeOf("Transcript")).toHaveText("This browser");
  await expect(settings.getByRole("radiogroup", { name: "Shell commands" })).toBeVisible();
  await expect(settings.getByRole("radiogroup", { name: "Shell colours" })).toBeVisible();
  await expect(settings.getByLabel("Show timestamps")).toBeVisible();

  await tab("Conversations").click();
  await expect(heading("Message box")).toBeVisible();
  await expect(heading("Long lists")).toBeVisible();
  await expect(heading("Prompt templates")).toHaveCount(0);
  await expect(heading("Editor")).toHaveCount(0);
  await expect(heading("File links")).toHaveCount(0);
  await expect(heading("Images from other sites")).toHaveCount(0);

  await tab("Templates").click();
  await expect(heading("Prompt templates")).toBeVisible();
  await expect(settings.getByRole("list", { name: "Prompt templates" })).toBeVisible();

  await tab("Files and links").click();
  await expect(settings.getByRole("tabpanel").getByRole("heading")).toHaveText(["File links Host", "Editor Host", "Images from other sites This browser"]);
  await expect(scopeOf("File links")).toHaveText("Host");
  await expect(scopeOf("Editor")).toHaveText("Host");
  await expect(scopeOf("Images from other sites")).toHaveText("This browser");
  await expect(scopeOf("File links")).toHaveAttribute("data-hint", "Kept by the host for every browser and device.");
  await expect(scopeOf("Images from other sites")).toHaveAttribute("data-hint", "Remembered in this browser.");
  await expect(settings.getByText(/Kept by the host for every browser|Remembered in this browser/)).toHaveCount(0);

  await tab("Host").click();
  await expect(heading("Claude Code")).toBeVisible();
  await expect(heading("Sleep")).toBeVisible();
  await expect(settings.getByLabel("Keep the computer awake")).toBeVisible();
});

test("the terminal's finer settings are folded under Advanced, which a search that finds one opens", async ({ page }) => {
  await signIn(page, host);
  const settings = await openSettings(page, "Terminal");
  const advanced = settings.locator("details.settings-advanced");

  await expect(settings.getByRole("heading", { name: "Terminal" }).locator(".settings-scope")).toHaveText("This browser");
  for (const shown of ["Colour preset", "Font size", "Copy on select"]) await expect(settings.getByLabel(shown)).toBeVisible();
  for (const folded of ["Line height", "Letter spacing", "Cursor style", "Cursor blink", "Bold weight", "Scrollback"]) await expect(settings.getByLabel(folded)).toBeHidden();

  await advanced.locator("summary").click();
  for (const unfolded of ["Line height", "Letter spacing", "Cursor style", "Cursor blink", "Bold weight", "Scrollback"]) await expect(settings.getByLabel(unfolded)).toBeVisible();
  await advanced.locator("summary").click();
  await expect(settings.getByLabel("Scrollback")).toBeHidden();

  await settings.getByRole("searchbox", { name: "Search settings" }).fill("scrollback");
  const found = settings.getByRole("region", { name: "Settings found" });
  await expect(found.getByLabel("Scrollback")).toBeVisible();
  await expect(found.getByLabel("Line height")).toBeHidden();
});

test("searching Settings shows what it finds on every page under its headings, and Esc or a page clears the search", async ({ page }) => {
  await signIn(page, host);
  const settings = await openSettings(page);
  const search = settings.getByRole("searchbox", { name: "Search settings" });
  const found = settings.getByRole("region", { name: "Settings found" });
  const heading = (name: string) => found.getByRole("heading", { name, exact: true });
  const pageName = (name: string) => found.locator(".settings-search-page-name", { hasText: name });

  await search.pressSequentially("side chat");
  await expect(search).toBeFocused();
  await expect(search).toHaveValue("side chat");
  await expect(pageName("Conversations")).toBeVisible();
  await expect(heading("Side chats")).toBeVisible();
  await expect(found.getByRole("combobox", { name: "New side chats" })).toBeVisible();
  await expect(pageName("Appearance")).toBeHidden();
  await expect(found.getByRole("radiogroup", { name: "Theme" })).toBeHidden();
  await expect(settings.getByRole("tab", { selected: true })).toHaveCount(0);

  await search.fill("long lists");
  await expect(heading("Long lists")).toBeVisible();
  await expect(found.getByRole("combobox", { name: "Conversations per workspace" })).toBeVisible();

  await search.fill("THEME");
  await expect(pageName("Appearance")).toBeVisible();
  await expect(found.getByRole("radiogroup", { name: "Theme" })).toBeVisible();
  await expect(found.getByRole("heading", { name: "Appearance" })).toHaveCount(1);
  await expect(found.getByRole("radiogroup", { name: "Text size", exact: true })).toBeHidden();
  await expect(heading("Side chats")).toBeHidden();

  await search.fill("export");
  await expect(pageName("Export and import")).toBeVisible();
  await expect(heading("Export")).toBeVisible();
  await expect(found.getByRole("button", { name: "Export settings" })).toBeVisible();

  await search.fill("import");
  await expect(heading("Import")).toBeVisible();
  await expect(found.getByLabel("Settings file")).toBeVisible();

  await search.fill("config file");
  await expect(pageName("Export and import")).toBeVisible();
  await expect(heading("Config file")).toBeVisible();
  await expect(heading("Export")).toBeHidden();
  await expect(heading("Import")).toBeHidden();

  await search.fill("update");
  await expect(pageName("About")).toBeVisible();
  await expect(found.getByRole("button", { name: "Check for updates" })).toBeVisible();

  await search.fill("zqxwv");
  await expect(found.getByText("No setting matches that.")).toBeVisible();
  await expect(found.getByRole("heading")).toHaveCount(0);

  await search.press("Escape");
  await expect(search).toHaveValue("");
  await expect(found).toHaveCount(0);
  await expect(settings.getByRole("tab", { name: "Appearance" })).toHaveAttribute("aria-selected", "true");
  await expect(settings.getByRole("radiogroup", { name: "Text size", exact: true })).toBeVisible();
  await search.press("Escape");
  await expect(settings).toHaveCount(0);

  await openSettings(page);
  await search.fill("side chat");
  await settings.getByRole("tab", { name: "Devices" }).click();
  await expect(search).toHaveValue("");
  await expect(settings.getByRole("button", { name: "Invite a device" })).toBeVisible();
});

test("on a narrow window the search of Settings stays within it, and what it finds fits its width", async ({ page }) => {
  await signIn(page, host);
  await page.setViewportSize({ width: 560, height: 760 });
  const settings = await openSettings(page);
  const search = settings.getByRole("searchbox", { name: "Search settings" });
  await search.fill("side chat");
  await expect(settings.getByRole("combobox", { name: "New side chats" })).toBeVisible();

  const searchBox = (await search.boundingBox())!;
  const closeBox = (await settings.getByRole("button", { name: "Close" }).boundingBox())!;
  const dialogBox = (await settings.boundingBox())!;
  expect(searchBox.width).toBeGreaterThan(80);
  expect(searchBox.x).toBeGreaterThanOrEqual(dialogBox.x);
  expect(searchBox.x + searchBox.width).toBeLessThanOrEqual(closeBox.x);
  const found = settings.getByRole("region", { name: "Settings found" });
  expect(await found.evaluate((area) => area.scrollWidth - area.clientWidth)).toBeLessThanOrEqual(0);
});

test("a chosen option in the left column keeps its whole ring, not cut by the edge of the page", async ({ page }) => {
  await signIn(page, host);
  const settings = await openSettings(page);
  const light = settings.getByRole("radiogroup", { name: "Theme" }).getByRole("radio", { name: "Light" });
  await light.click();
  await expect(light).toHaveClass(/chosen/);
  const ringWidth = await light.evaluate((option) => Number.parseFloat(getComputedStyle(option).boxShadow.match(/(\d+(?:\.\d+)?)px\s*$/)?.[1] ?? "0"));
  const roomOnTheLeft = await light.evaluate((option) => option.getBoundingClientRect().left - option.closest(".settings-page")!.getBoundingClientRect().left);
  expect(ringWidth).toBeGreaterThan(0);
  expect(roomOnTheLeft).toBeGreaterThanOrEqual(ringWidth);
});

test("Settings is resized by dragging its corner, and opens at that size again", async ({ page }) => {
  await signIn(page, host);
  const settings = await openSettings(page);
  const before = (await settings.boundingBox())!;

  await page.mouse.move(before.x + before.width - 3, before.y + before.height - 3);
  await page.mouse.down();
  await page.mouse.move(before.x + before.width + 150, before.y + before.height + 100, { steps: 5 });
  await page.mouse.up();
  const dragged = (await settings.boundingBox())!;
  expect(dragged.width).toBeGreaterThan(before.width + 50);
  expect(dragged.height).toBeGreaterThan(before.height + 30);

  await settings.getByRole("button", { name: "Close" }).click();
  await page.reload();
  const reopened = (await (await openSettings(page)).boundingBox())!;
  expect(Math.round(reopened.width)).toBe(Math.round(dragged.width));
  expect(Math.round(reopened.height)).toBe(Math.round(dragged.height));
});

test("Settings stays within a window too small for it, and its pages scroll", async ({ page }) => {
  await signIn(page, host);
  await page.setViewportSize({ width: 900, height: 420 });
  const settings = await openSettings(page);
  await expectWithinWindow(settings, page);

  await page.evaluate(() => localStorage.setItem("mirador-settings-size", JSON.stringify({ width: 3000, height: 3000 })));
  await page.reload();
  await expectWithinWindow(await openSettings(page), page);
});

async function expectWithinWindow(settings: Locator, page: Page) {
  const box = (await settings.boundingBox())!;
  const window = page.viewportSize()!;
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(window.height);
  expect(box.x + box.width).toBeLessThanOrEqual(window.width);

  const pageArea = settings.locator(".settings-page");
  await pageArea.hover();
  await page.mouse.wheel(0, 600);
  await expect.poll(() => pageArea.evaluate((area) => area.scrollTop)).toBeGreaterThan(0);
}
