import { cpSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { signIn } from "./helpers.ts";
import { TestHost } from "./test-host.ts";

const host = new TestHost();

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  const pluginsDir = join(host.dataDir, "plugins");
  cpSync(join(import.meta.dirname, "..", "tests", "fixtures", "canvas-plugins", "board"), join(pluginsDir, "board"), { recursive: true });

  // Second minimal window plugin so we can test drag-reordering and hide/show customization.
  const scratchDir = join(pluginsDir, "scratch");
  mkdirSync(scratchDir, { recursive: true });
  writeFileSync(
    join(scratchDir, "plugin.json"),
    JSON.stringify({ name: "scratch", title: "Scratchpad", version: "1.0.0", api: 6, canvas: { host: "host.ts", view: "view.js" } }),
  );
  writeFileSync(
    join(scratchDir, "host.ts"),
    `export default { items: {}, tools: {}, window: { state: () => ({ label: "Scratchpad ready" }) } };\n`,
  );
  writeFileSync(
    join(scratchDir, "view.js"),
    `window.mirador.onState((s) => { document.body.innerHTML = '<div id="scratch">' + s.label + '</div>'; });\n`,
  );

  await host.start();
});

test.afterAll(async () => {
  await host.stop();
  await host.cleanUp();
});

const toolFrame = (page: Page) => page.frameLocator(".plugin-tool-pane .canvas-frame.plugin iframe");
const toolsSection = (page: Page) => page.locator("section.tools");

test("Tools section is collapsible, customizable, and opens global plugins inline without any workspace", async ({ page }) => {
  await signIn(page, host);

  await test.step("shows installed global plugins in the sidebar with no workspace open, and opens one inline in the main pane", async () => {
    await expect(toolsSection(page)).toBeVisible();
    await expect(toolsSection(page).locator("li.tool-row")).toHaveCount(2);
    await expect(toolsSection(page).locator("li.tool-row .tool-row-title")).toHaveText(["Board", "Scratchpad"]);

    await toolsSection(page).locator('li.tool-row[data-tool-plugin="board"]').click();
    await expect(page).toHaveURL(/#\/t\/board$/);
    await expect(page.locator(".plugin-tool-pane .tool-pane-heading h2")).toHaveText("Board");
    await expect(toolFrame(page).locator("#place")).toHaveText("Drawn in the window");

    // Actions work inline just like in a pop-out window.
    await toolFrame(page).getByRole("button", { name: "Forget" }).click();
    await expect(toolFrame(page).locator("#reply")).toHaveText("Forgot");

    // Reloading preserves the inline tool route.
    await page.reload();
    await expect(page.locator(".plugin-tool-pane .tool-pane-heading h2")).toHaveText("Board");
    await expect(toolFrame(page).locator("#place")).toHaveText("Drawn in the window");
  });

  await test.step("pop-out button opens the tool in its own standalone window", async () => {
    const popupPromise = page.context().waitForEvent("page");
    await page.locator(".plugin-tool-pane .tool-pane-popout").click();
    const popup = await popupPromise;
    await expect(popup).toHaveTitle("Mirador: board");
    await popup.close();
  });

  await test.step("drag-reordering changes tool order and persists across reload", async () => {
    const first = toolsSection(page).locator('li.tool-row[data-tool-plugin="board"]');
    const second = toolsSection(page).locator('li.tool-row[data-tool-plugin="scratch"]');
    const firstBox = (await first.boundingBox())!;
    const secondBox = (await second.boundingBox())!;

    await page.mouse.move(secondBox.x + secondBox.width / 2, secondBox.y + secondBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(firstBox.x + firstBox.width / 2, firstBox.y + 2, { steps: 8 });
    await page.mouse.up();

    await expect(toolsSection(page).locator("li.tool-row .tool-row-title")).toHaveText(["Scratchpad", "Board"]);
    await page.reload();
    await expect(toolsSection(page).locator("li.tool-row .tool-row-title")).toHaveText(["Scratchpad", "Board"]);
  });

  await test.step("hiding and restoring tools via the row button and Customize tools menu works", async () => {
    const scratchRow = toolsSection(page).locator('li.tool-row[data-tool-plugin="scratch"]');
    await scratchRow.hover();
    await scratchRow.getByRole("button", { name: "Hide Scratchpad" }).click();
    await expect(toolsSection(page).locator("li.tool-row .tool-row-title")).toHaveText(["Board"]);

    // Restore via the Tools section menu.
    await toolsSection(page).getByRole("button", { name: "Customize tools" }).click();
    await page.getByRole("menuitem", { name: "Show all tools" }).click();
    await expect(toolsSection(page).locator("li.tool-row .tool-row-title")).toHaveText(["Scratchpad", "Board"]);
  });

  await test.step("folding and unfolding the Tools section persists across reload", async () => {
    await toolsSection(page).getByRole("button", { name: "Fold Tools" }).click();
    await expect(toolsSection(page)).toHaveClass(/folded/);
    await expect(toolsSection(page).locator("li.tool-row")).toHaveCount(0);

    await page.reload();
    await expect(toolsSection(page)).toHaveClass(/folded/);

    await toolsSection(page).getByRole("button", { name: "Unfold Tools" }).click();
    await expect(toolsSection(page).locator("li.tool-row")).toHaveCount(2);
  });
});
