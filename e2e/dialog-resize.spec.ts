import { expect, test, type Locator, type Page } from "@playwright/test";
import { openPlugins, openProfiles, openSettings, signIn } from "./helpers.ts";
import { TestHost } from "./test-host.ts";

const host = new TestHost();

test.beforeAll(() => host.start());
test.afterAll(async () => {
  await host.stop();
  await host.cleanUp();
});

const dialogs: { name: string; open: (page: Page) => Promise<Locator>; sizeKey: string }[] = [
  { name: "Settings", open: (page) => openSettings(page), sizeKey: "mirador-settings-size" },
  { name: "Profiles", open: openProfiles, sizeKey: "mirador-profiles-size" },
  { name: "Plugins", open: openPlugins, sizeKey: "mirador-plugins-size" },
];

const roundedSize = (box: { width: number; height: number }) => ({ width: Math.round(box.width), height: Math.round(box.height) });

for (const { name, open, sizeKey } of dialogs) {
  test(`${name} is resized by dragging its corner, and opens at that size again after Escape closes it`, async ({ page }) => {
    await signIn(page, host);
    const dialog = await open(page);
    const before = (await dialog.boundingBox())!;

    await page.mouse.move(before.x + before.width - 3, before.y + before.height - 3);
    await page.mouse.down();
    await page.mouse.move(before.x + before.width + 80, before.y + before.height + 30, { steps: 5 });
    await page.mouse.up();
    const dragged = (await dialog.boundingBox())!;
    expect(dragged.width).toBeGreaterThan(before.width + 40);
    expect(dragged.height).toBeGreaterThan(before.height + 10);

    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await page.reload();
    expect(roundedSize((await (await open(page)).boundingBox())!)).toEqual(roundedSize(dragged));
  });

  test(`${name} squeezed by a small window and then clicked still opens at its own size in a big window`, async ({ page }) => {
    await signIn(page, host);
    const bigWindow = page.viewportSize()!;
    const dialog = await open(page);
    const before = (await dialog.boundingBox())!;

    await page.setViewportSize({ width: 700, height: 450 });
    await expect.poll(async () => (await dialog.boundingBox())!.width).toBeLessThan(before.width);
    await dialog.getByRole("heading", { name, exact: true }).click();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();

    await page.setViewportSize(bigWindow);
    await page.reload();
    expect(roundedSize((await (await open(page)).boundingBox())!)).toEqual(roundedSize(before));
  });

  test(`${name} opens within the window when its kept size is larger`, async ({ page }) => {
    await signIn(page, host);
    await page.evaluate((key) => localStorage.setItem(key, JSON.stringify({ width: 3000, height: 3000 })), sizeKey);
    await page.reload();
    const box = (await (await open(page)).boundingBox())!;
    const window = page.viewportSize()!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(window.width);
    expect(box.y + box.height).toBeLessThanOrEqual(window.height);
  });
}
