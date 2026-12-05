import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { addWorkspace, callCanvasTool, chooseFromCanvasMore, chooseInSettings, findOnPageEntryText, openCanvasMore, openSettings, signIn, startConversation, waitForTurnToEnd, workspaceCard } from "./helpers.ts";
import { FakeClaudeApi, fakeClaudeEnvironment } from "./fake-claude-api.ts";
import { TestHost } from "./test-host.ts";

/** Agents are told the public canvas address, but this browser reaches the host locally and draws pages from the local one. */
// The export asks the agent in a message; the spec checks the message, so a scripted Claude answering it is enough.
const api = new FakeClaudeApi();
const host = new TestHost({
  environment: () => ({ ...fakeClaudeEnvironment(api), MIRADOR_PUBLIC_ORIGIN: "https://mirador.example.com", MIRADOR_PUBLIC_CANVAS_ORIGIN: "https://mirador.example.com:8443" }),
});
const localAssetsOrigin = () => `http://127.0.0.1:${host.port + 1}`;
const cdnD3 = /https:\/\/cdn\.jsdelivr\.net\/npm\/d3@\d+\.\d+\.\d+\/dist\/d3\.min\.js/;

test.beforeAll(async () => {
  api.limited = false;
  await api.start();
  await host.start();
});
test.afterAll(async () => {
  await host.stop();
  await host.cleanUp();
  api.stop();
});

const chart = () => ({
  title: "Sales by région",
  html: `<style>h1 { color: rgb(200, 0, 0); }</style><script src="${localAssetsOrigin()}/d3.min.js"></script><h1 id="drawn">waiting</h1>
<script>document.getElementById("drawn").textContent = "Drawn with d3 " + d3.version;</script>`,
});

const canvasPage = (page: Page) => page.locator(".canvas-panel:visible .canvas-frame.show iframe").contentFrame();
const exportStatus = (page: Page) => page.locator(".page-export-status");
const saveForm = (page: Page) => page.locator(".page-save");
const savedFile = join(host.projectDir, "docs", "sales-by-region.html");

async function exportBy(page: Page, action: string) {
  await chooseFromCanvasMore(page, action);
}

async function saveToProject(page: Page) {
  await exportBy(page, "Save to project…");
  await saveForm(page).getByRole("button", { name: "Save" }).click();
}

/** Copies the shown page as an image, counts the pixels in it that are clearly red, green or blue and those that aren't opaque, and tells at which rows its left edge turns red. */
async function copyAsImage(page: Page) {
  await exportBy(page, "Copy as image");
  await expect(exportStatus(page)).toHaveText("Copied as an image", { timeout: 30_000 });
  return page.evaluate(async () => {
    const [item] = await navigator.clipboard.read();
    const bitmap = await createImageBitmap(await item!.getType("image/png"));
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext("2d")!;
    context.drawImage(bitmap, 0, 0);
    const pixels = context.getImageData(0, 0, bitmap.width, bitmap.height).data;
    const pixelsWhereOnly = (channel: number) =>
      pixels.filter((value, index) => index % 4 === channel && value > 150 && [0, 1, 2].every((other) => other === channel || pixels[index - channel + other]! < 60)).length;
    const redAtLeftEdge = Array.from({ length: bitmap.height }, (_, row) => {
      const [red, green, blue] = pixels.subarray(row * bitmap.width * 4);
      return red! > 150 && green! < 60 && blue! < 60;
    });
    return {
      types: item!.types,
      width: bitmap.width,
      height: bitmap.height,
      redPixels: pixelsWhereOnly(0),
      greenPixels: pixelsWhereOnly(1),
      bluePixels: pixelsWhereOnly(2),
      seeThroughPixels: pixels.filter((value, index) => index % 4 === 3 && value < 255).length,
      topLeftPixel: [...pixels.slice(0, 4)],
      rowsTurningRed: [...redAtLeftEdge.keys()].filter((row) => redAtLeftEdge[row] && !redAtLeftEdge[row - 1]),
    };
  });
}

async function chooseLibraries(page: Page, option: string) {
  const settings = await openSettings(page, "Canvas");
  await settings.getByLabel("Libraries").selectOption({ label: option });
  await settings.getByRole("button", { name: "Close" }).click();
}

test("a page the agent showed can be copied as an image or HTML, downloaded, and saved into the project, with its libraries from a CDN or inside it", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await signIn(page, host);
  await addWorkspace(page, host.projectDir);
  const conversationId = await startConversation(page);
  await callCanvasTool(host, conversationId, "show", chart());
  await expect(canvasPage(page).locator("#drawn")).toHaveText(/^Drawn with d3 \d/);

  await test.step("Copy HTML puts a page of its own on the clipboard, loading D3 from the CDN", async () => {
    await exportBy(page, "Copy HTML");
    await expect(exportStatus(page)).toHaveText("Copied the HTML");
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    expect(copied).toMatch(/^<!doctype html>/);
    expect(copied).toContain("<title>Sales by région</title>");
    expect(copied).toMatch(cdnD3);
    expect(copied).not.toContain(localAssetsOrigin());
  });

  await test.step("Copy as image puts a PNG of the page, in its own colours, on the clipboard", async () => {
    const image = await copyAsImage(page);
    expect(image.types).toContain("image/png");
    expect(image.width).toBeGreaterThan(100);
    expect(image.height).toBeGreaterThan(20);
    expect(image.redPixels, "the page's own red title is drawn").toBeGreaterThan(200);
  });

  await test.step("Download saves the same page, named after its title", async () => {
    const downloading = page.waitForEvent("download");
    await exportBy(page, "Download");
    const download = await downloading;
    expect(download.suggestedFilename()).toBe("sales-by-region.html");
    expect(readFileSync(await download.path(), "utf8")).toMatch(cdnD3);
    await expect(exportStatus(page)).toHaveText("Downloaded");
  });

  await test.step("Save to project writes it into the project at the path offered", async () => {
    await exportBy(page, "Save to project…");
    await expect(saveForm(page).getByLabel("Save in the project as")).toHaveValue("docs/sales-by-region.html");
    await saveForm(page).getByRole("button", { name: "Save" }).click();
    await expect(exportStatus(page)).toHaveText("Saved to docs/sales-by-region.html");
    expect(readFileSync(savedFile, "utf8")).toMatch(cdnD3);
  });

  await test.step("a path outside the project is refused, and the form stays for another", async () => {
    await exportBy(page, "Save to project…");
    await saveForm(page).getByLabel("Save in the project as").fill("../outside.html");
    await saveForm(page).getByRole("button", { name: "Save" }).click();
    await expect(saveForm(page).getByRole("alert")).toHaveText('"../outside.html" is not a file inside the project folder.');
    expect(existsSync(join(host.projectDir, "..", "outside.html"))).toBe(false);
    await page.keyboard.press("Escape");
    await expect(saveForm(page)).toHaveCount(0);
  });

  await test.step("in Hungarian, the host's refusal shows in Hungarian", async () => {
    const viewport = page.viewportSize()!;
    await page.setViewportSize({ width: 1920, height: viewport.height });
    await page.evaluate(() => localStorage.setItem("mirador-language", "hu"));
    await page.reload();
    await page.locator(".canvas-header:visible .canvas-more .bar-menu-toggle").click();
    await page.getByRole("menuitem", { name: "Mentés a projektbe…" }).click();
    await saveForm(page).getByLabel("Mentés a projektbe ezen a néven").fill("../outside.html");
    await saveForm(page).getByRole("button", { name: "Mentés", exact: true }).click();
    await expect(saveForm(page).getByRole("alert")).toHaveText("Ez nem a projektmappán belüli fájl: „../outside.html”.");
    await page.keyboard.press("Escape");
    await page.evaluate(() => localStorage.removeItem("mirador-language"));
    await page.setViewportSize(viewport);
    await page.reload();
  });

  await test.step("with libraries inside the file, saving over the earlier file asks first, then puts D3 in it", async () => {
    await chooseLibraries(page, "Inside the file: works offline, but Mermaid adds about 3 MB");
    await saveToProject(page);
    await expect(saveForm(page).getByRole("alert")).toHaveText("docs/sales-by-region.html is already there. Replace it?");
    expect(readFileSync(savedFile, "utf8")).toMatch(cdnD3);
    await saveForm(page).getByRole("button", { name: "Replace" }).click();
    await expect(exportStatus(page)).toHaveText("Saved to docs/sales-by-region.html");
    const saved = readFileSync(savedFile, "utf8");
    expect(saved).toContain("https://d3js.org");
    expect(saved).not.toMatch(/<script[^>]*src=[^>]*d3\.min\.js/);
  });

  await test.step("Save image to project draws the page and writes it into the project as a PNG", async () => {
    await exportBy(page, "Save image to project…");
    await expect(saveForm(page).getByLabel("Save in the project as")).toHaveValue("docs/sales-by-region.png");
    await saveForm(page).getByRole("button", { name: "Save" }).click();
    await expect(exportStatus(page)).toHaveText("Saved to docs/sales-by-region.png");
    expect(readFileSync(join(host.projectDir, "docs", "sales-by-region.png")).subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  });

  await test.step("inside the desktop app, whose downloads land unannounced in ~/Downloads, Export offers no Download", async () => {
    await page.addInitScript(() => {
      window.__electrobunSendToHost = () => {};
    });
    await page.reload();
    await expect((await openCanvasMore(page)).getByRole("menuitem")).toHaveText([
      await findOnPageEntryText(page),
      "Copy as image",
      "Copy HTML",
      "Ask agent for Markdown",
      "Ask agent to save Markdown file",
      "Save to project…",
      "Save image to project…",
      "Share page…",
      "Clear the canvas",
    ]);
    await page.keyboard.press("Escape");
  });

  await test.step("only a shown page offers Export: not the Changes tab over it", async () => {
    await page.locator(".canvas-header:visible .changes-toggle").click();
    await expect((await openCanvasMore(page)).getByRole("menuitem")).toHaveText(["Clear the canvas"]);
    await page.keyboard.press("Escape");
  });
});

async function startConversationInProject(page: Page) {
  await signIn(page, host);
  const addProject = page.getByRole("button", { name: "+ Add a project directory" });
  await expect(addProject.or(workspaceCard(page, host.projectDir))).toBeVisible();
  if (await addProject.isVisible()) await addWorkspace(page, host.projectDir);
  return startConversation(page);
}

/** Shows a page that has an element with the id `drawn`, and gives the size of the panel it shows in. */
async function showInPanel(page: Page, conversationId: string, title: string, html: string) {
  await callCanvasTool(host, conversationId, "show", { title, html });
  await expect(page.locator(".canvas-panel:visible .canvas-header")).toContainText(title);
  await expect(canvasPage(page).locator("#drawn")).toBeVisible();
  return page.locator(".canvas-panel:visible .canvas-frame.show iframe").evaluate((frame: HTMLIFrameElement) => ({ width: frame.clientWidth, height: frame.clientHeight }));
}

test("Copy as image draws shapes a page reuses with <use> in the page's own styles, and in the colour each <use> passes on", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const conversationId = await startConversationInProject(page);
  await callCanvasTool(host, conversationId, "show", {
    title: "Reused shapes",
    html: `<style>.tile { fill: rgb(0, 160, 0); }</style>
<svg width="0" height="0" style="position: absolute"><defs>
  <g id="tile"><rect class="tile" width="200" height="100"/></g>
  <symbol id="square" viewBox="0 0 10 10"><rect width="10" height="10"/></symbol>
</defs></svg>
<svg id="drawn" width="340" height="100"><use href="#tile"/><use href="#square" x="240" width="100" height="100" fill="rgb(0, 0, 200)"/></svg>`,
  });
  await expect(canvasPage(page).locator("#drawn")).toBeVisible();

  const image = await copyAsImage(page);
  expect(image.greenPixels, "the tile in its class's green, not black").toBeGreaterThan(10_000);
  expect(image.bluePixels, "the square in the blue its <use> gives it").toBeGreaterThan(5_000);
});

test("Copy as image draws a three.js scene as it shows, though WebGL keeps a frame's drawing only until it is on screen", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const conversationId = await startConversationInProject(page);
  await callCanvasTool(host, conversationId, "show", {
    title: "A scene",
    html: `<canvas id="scene" width="300" height="150"></canvas>
<script type="module">
  import * as THREE from "three";
  const renderer = new THREE.WebGLRenderer({ canvas: document.getElementById("scene") });
  renderer.setClearColor(0x00ff00);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera();
  renderer.setAnimationLoop(() => renderer.render(scene, camera));
  document.getElementById("scene").dataset.drawing = "yes";
</script>`,
  });
  await expect(canvasPage(page).locator("#scene")).toHaveAttribute("data-drawing", "yes");

  const image = await copyAsImage(page);
  expect(image.greenPixels, "the scene's green, not a blank canvas").toBeGreaterThan(30_000);
});

test("Copy as image leaves out the blank around a page's column, but keeps a scene whole and a page whose colour reaches its sides", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const conversationId = await startConversationInProject(page);
  const show = (title: string, html: string) => showInPanel(page, conversationId, title, html);
  const columnWithBlock = "main { width: 200px; margin: 60px auto; } #drawn { height: 100px; background: rgb(0, 160, 0); }";

  await test.step("a centred column is cut to itself and an even margin, however wide and tall its panel is", async () => {
    const panel = await show("A column", `<style>${columnWithBlock}</style><main><div id="drawn"></div></main>`);
    expect(panel.width).toBeGreaterThan(400);
    expect(panel.height).toBeGreaterThan(400);
    const image = await copyAsImage(page);
    expect(image).toMatchObject({ width: 200 + 2 * 24, height: 100 + 2 * 24, greenPixels: 200 * 100 });
  });

  await test.step("a column on the page's own background is cut the same", async () => {
    await show("A column on grey", `<style>html { background: rgb(240, 240, 240); } ${columnWithBlock}</style><main><div id="drawn"></div></main>`);
    expect(await copyAsImage(page)).toMatchObject({ width: 200 + 2 * 24, height: 100 + 2 * 24, greenPixels: 200 * 100 });
  });

  await test.step("a scene keeps the empty space around what it draws", async () => {
    const panel = await show(
      "A scene of its own size",
      `<style>body { margin: 0; overflow: hidden; } #drawn { display: block; }</style><canvas id="drawn"></canvas>
<script>
  const canvas = document.getElementById("drawn");
  canvas.width = innerWidth;
  canvas.height = innerHeight;
  const context = canvas.getContext("2d");
  context.fillRect(0, 0, innerWidth, innerHeight);
  context.fillStyle = "rgb(0, 160, 0)";
  context.fillRect(innerWidth / 2, innerHeight / 2, 50, 50);
</script>`,
    );
    expect(await copyAsImage(page)).toMatchObject(panel);
  });

  await test.step("a header across the page keeps its width", async () => {
    const panel = await show("A header", `<style>body { margin: 0; } header { height: 80px; background: rgb(0, 0, 200); } ${columnWithBlock}</style><header></header><main><div id="drawn"></div></main>`);
    expect(await copyAsImage(page)).toMatchObject(panel);
  });
});

test("Copy as image draws the page's background as the panel shows it, up to the top edge and never see-through", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const conversationId = await startConversationInProject(page);
  const showOnBackground = (title: string, rootStyle: string) =>
    showInPanel(page, conversationId, title, `<style>html { ${rootStyle} } body { margin: 40px 0; }</style><div id="drawn" style="height: 100px"></div>`);

  await test.step("a gradient starts at the top edge, above the body's margin", async () => {
    const panel = await showOnBackground("A gradient", "min-height: 100%; background: linear-gradient(rgb(200, 0, 0) 20px, rgb(0, 0, 200) 20px);");
    expect(await copyAsImage(page)).toMatchObject({ ...panel, seeThroughPixels: 0, redPixels: panel.width * 20, bluePixels: panel.width * (panel.height - 20) });
  });

  await test.step("a tint is painted once, over the panel's colour", async () => {
    await showOnBackground("A tint", "background: rgba(255, 0, 0, 0.2);");
    expect(await copyAsImage(page)).toMatchObject({ seeThroughPixels: 0, topLeftPixel: [255, 204, 204, 255] });
  });

  await test.step("a page with no background of its own is on the panel's colour, in either theme", async () => {
    await showOnBackground("No background", "background: none;");
    expect(await copyAsImage(page)).toMatchObject({ seeThroughPixels: 0, topLeftPixel: [255, 255, 255, 255] });
    await chooseInSettings(page, "Theme", "Dark");
    await expect.poll(() => canvasPage(page).locator("html").evaluate((root) => getComputedStyle(root).colorScheme)).toBe("dark");
    expect(await copyAsImage(page)).toMatchObject({ seeThroughPixels: 0, topLeftPixel: [17, 17, 17, 255] });
  });
});

test("Copy as image sizes a background on the page's root as the panel does, on a short page and at any text size", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const conversationId = await startConversationInProject(page);
  const showOnBackground = (title: string, rootStyle: string, drawnHeight: number) =>
    showInPanel(page, conversationId, title, `<style>html { ${rootStyle} } body { margin: 40px 0; }</style><div id="drawn" style="height: ${drawnHeight}px"></div>`);
  const rowsEvery = (tileHeight: number, panelHeight: number) => [...Array(panelHeight).keys()].filter((row) => row % tileHeight === 0);
  const stripe = "background: linear-gradient(rgb(200, 0, 0) 20px, rgb(0, 0, 200) 20px);";

  await test.step("a gradient on a page shorter than its panel repeats below the page", async () => {
    const panel = await showOnBackground("A short page", stripe, 100);
    const rowsTurningRed = rowsEvery(40 + 100 + 40, panel.height);
    expect(rowsTurningRed.length).toBeGreaterThan(2);
    expect(await copyAsImage(page)).toMatchObject({ ...panel, rowsTurningRed });
  });

  await test.step("a gradient that doesn't repeat leaves the page's own colour below it", async () => {
    const panel = await showOnBackground("A band", "background: linear-gradient(rgb(200, 0, 0), rgb(200, 0, 0)) no-repeat rgb(0, 160, 0);", 100);
    expect(await copyAsImage(page)).toMatchObject({ ...panel, redPixels: panel.width * 180, greenPixels: panel.width * (panel.height - 180) });
  });

  await test.step("a gradient on a page wider than its panel covers the whole width", async () => {
    await showInPanel(page, conversationId, "A wide page", `<style>html { min-height: 100%; ${stripe} } body { margin: 0; }</style><div id="drawn" style="width: 1500px; height: 10px"></div>`);
    const image = await copyAsImage(page);
    expect(image).toMatchObject({ width: 1500, redPixels: 1500 * 20, bluePixels: 1500 * (image.height - 20) });
  });

  await test.step("a gradient on a root narrower than its panel covers the whole width", async () => {
    const panel = await showOnBackground("A narrow root", `max-width: 300px; min-height: 100%; ${stripe}`, 100);
    expect(await copyAsImage(page)).toMatchObject({ ...panel, seeThroughPixels: 0, redPixels: panel.width * 20, bluePixels: panel.width * (panel.height - 20) });
  });

  await chooseInSettings(page, "Text size", "140%");

  await test.step("at a larger text size, a short page's gradient repeats where it does in the panel", async () => {
    const tileHeight = 164;
    const panel = await showOnBackground("A short page, larger", stripe, tileHeight / 1.4 - 80);
    expect(await copyAsImage(page)).toMatchObject({ ...panel, rowsTurningRed: rowsEvery(tileHeight, panel.height) });
  });

  await test.step("at a larger text size, gradients down and across the page still end at its edges", async () => {
    const halves = "linear-gradient(rgb(200, 0, 0) 50%, transparent 50%), linear-gradient(90deg, rgb(0, 160, 0) 50%, rgb(0, 0, 200) 50%)";
    const panel = await showOnBackground("Halves", `min-height: 100%; background: ${halves};`, 100);
    const image = await copyAsImage(page);
    expect(image).toMatchObject(panel);
    const share = (pixels: number) => pixels / (image.width * image.height);
    expect(share(image.redPixels)).toBeCloseTo(0.5, 2);
    expect(share(image.greenPixels)).toBeCloseTo(0.25, 2);
    expect(share(image.bluePixels)).toBeCloseTo(0.25, 2);
  });
});

test("Export asks the agent for the page as Markdown, in the chat or also as a file in the project, with the page's HTML in the request", async ({ page }) => {
  const conversationId = await startConversationInProject(page);
  await callCanvasTool(host, conversationId, "show", {
    title: "Release plan",
    html: "<h1>Release plan</h1><table><tr><th>Month</th><th>Goal</th></tr><tr><td>May</td><td>Beta</td></tr></table>",
  });
  await expect(canvasPage(page).locator("h1")).toHaveText("Release plan");
  const request = page.locator(".timeline:visible .message.user").last();

  await test.step("for the chat: the request goes to the page's conversation as the user's message, asking for no file", async () => {
    await exportBy(page, "Ask agent for Markdown");
    await expect(exportStatus(page)).toHaveText("Asked the agent. The Markdown comes in the chat.");
    await expect(request).toContainText('Write the canvas page "Release plan" as Markdown');
    await expect(request).toContainText("write no file");
    await expect(request).toContainText("<td>May</td><td>Beta</td>");
    await waitForTurnToEnd(page);
  });

  await test.step("as a file: the request names the path beside where Save to project offers the HTML, and asks before replacing a file there", async () => {
    await exportBy(page, "Ask agent to save Markdown file");
    await expect(exportStatus(page)).toHaveText("Asked the agent. The Markdown comes in the chat and in docs/release-plan.md.");
    await expect(request).toContainText("Save it as docs/release-plan.md in the project, but if a file is there already, ask me before replacing it.");
    await expect(request).toContainText("Reply with the same Markdown in one code block");
    await expect(request).toContainText("<td>May</td><td>Beta</td>");
  });
});
