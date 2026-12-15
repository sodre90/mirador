import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Browser, type BrowserContext, type FrameLocator, type Page } from "@playwright/test";
import { MAX_SHOWN_TEXT_BYTES } from "../shared/shown-file.ts";
import { addWorkspace, callCanvasTool, chooseFromCanvasMore, createProfile, openSettings, primaryModifier, sendMessage, signIn, untilFramePainted, untilPagePainted, waitForTurnToEnd } from "./helpers.ts";
import { TestHost, writeBunProgram, writeCompiledBunProgram } from "./test-host.ts";

const host = new TestHost({ fakePrograms: true });
const openedLog = join(host.root, "opened.log");
const outsideFile = join(host.root, "elsewhere", "description.md");
const openedSoFar = () => (existsSync(openedLog) ? readFileSync(openedLog, "utf8") : "");
/** An inline path is a link only with a folder in it. */
const inFiles = (name: string) => `files/${name}`;
const inProject = (name: string) => join(host.projectDir, inFiles(name));

/** What `tailscale serve` adds to each request it passes on to the host. */
const viaTailscale = { "x-forwarded-for": "100.101.5.7", "tailscale-user-login": "someone@github" };

const PNG_2X2 = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEUlEQVR4nGP4z8AARAxg8j8AG/ID/fPnS7EAAAAASUVORK5CYII=", "base64");

/** A real PDF of `pages` pages, each saying which it is in large letters above a green picture. */
function pdfOf(pages: number, { encrypted = false } = {}) {
  const objects: string[] = [];
  const add = (body: string) => objects.push(body);
  const pageIds = Array.from({ length: pages }, (_, index) => 4 + index * 2);
  add("<< /Type /Catalog /Pages 2 0 R >>");
  add(`<< /Type /Pages /Count ${pages} /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] >>`);
  add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  const green = `${"00ff00".repeat(64 * 64)}>`;
  const pictureId = 4 + pages * 2;
  pageIds.forEach((id, index) => {
    const content = `1 0 0 rg 0 0 612 100 re f 0 g BT /F1 48 Tf 72 600 Td (Hello page ${index + 1}) Tj ET q 200 0 0 200 72 300 cm /Im1 Do Q`;
    add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> /XObject << /Im1 ${pictureId} 0 R >> >> /Contents ${id + 1} 0 R >>`);
    add(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
  });
  add(`<< /Type /XObject /Subtype /Image /Width 64 /Height 64 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /ASCIIHexDecode /Length ${green.length} >>\nstream\n${green}\nendstream`);
  if (encrypted) add(`<< /Filter /Standard /V 1 /R 2 /P -44 /O <${"ab".repeat(32)}> /U <${"cd".repeat(32)}> >>`);
  let text = "%PDF-1.4\n";
  const offsets = objects.map((body, index) => {
    const at = text.length;
    text += `${index + 1} 0 obj\n${body}\nendobj\n`;
    return at;
  });
  const xref = text.length;
  const entries = offsets.map((at) => `${String(at).padStart(10, "0")} 00000 n \n`).join("");
  const encryption = encrypted ? ` /Encrypt ${objects.length} 0 R /ID [<${"01".repeat(16)}> <${"01".repeat(16)}>]` : "";
  return `${text}xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${entries}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R${encryption} >>\nstartxref\n${xref}\n%%EOF\n`;
}

/** A real PDF whose CJK text uses a non-embedded CID font (STSong-Light + UniGB-UTF16-H), which needs Adobe CMaps. */
function cjkPdf(words: string) {
  const hex = [...words].map((character) => character.codePointAt(0)!.toString(16).padStart(4, "0").toUpperCase()).join("");
  const content = `0 g BT /F1 48 Tf 72 600 Td <${hex}> Tj ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 6 0 R >>",
    "<< /Type /Font /Subtype /Type0 /BaseFont /STSong-Light /Encoding /UniGB-UTF16-H /DescendantFonts [5 0 R] >>",
    "<< /Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light /CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 2 >> /FontDescriptor 7 0 R /DW 1000 >>",
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    "<< /Type /FontDescriptor /FontName /STSong-Light /Flags 4 /FontBBox [-250 -143 1000 889] /ItalicAngle 0 /Ascent 889 /Descent -143 /CapHeight 737 /StemV 91 >>",
  ];
  let text = "%PDF-1.4\n";
  const offsets = objects.map((body, index) => {
    const at = text.length;
    text += `${index + 1} 0 obj\n${body}\nendobj\n`;
    return at;
  });
  const xref = text.length;
  const entries = offsets.map((at) => `${String(at).padStart(10, "0")} 00000 n \n`).join("");
  return `${text}xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${entries}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
}

const HOSTILE_PAGE = `<h1>A page of the workspace</h1><pre id="result"></pre><script>
  const attempts = { parent: () => parent.document.title, storage: () => localStorage.length, cookie: () => document.cookie };
  const result = Object.entries(attempts).map(([name, attempt]) => { try { attempt(); return name + " reached"; } catch { return name + " refused"; } });
  fetch("http://127.0.0.1:" + PORT + "/mirador-here").then(() => "network reached", () => "network refused").then((network) => {
    document.getElementById("result").textContent = [...result, network].join(", ");
  });
</script>`;

const FILES = ["notes.txt", "app.ts", "README.md", "shot.png", "logo.svg", "page.html", "plan.pdf", "invoice.pdf", "locked.pdf", "broken.pdf", "data.bin", "run.jar", "run.sh", "docs.d"];

function writeFiles() {
  mkdirSync(inProject("docs.d"), { recursive: true });
  mkdirSync(join(host.root, "elsewhere"), { recursive: true });
  writeFileSync(inProject("notes.txt"), "plain <b>words</b>\n");
  writeFileSync(inProject("app.ts"), "export const answer = 42;\n");
  writeFileSync(inProject("README.md"), "# Read me first\n\nSome *emphasis*.\n");
  writeFileSync(inProject("shot.png"), PNG_2X2);
  writeFileSync(inProject("logo.svg"), '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><script>parent.document.title = "reached"</script><rect width="40" height="20" fill="red"/></svg>');
  writeFileSync(inProject("plan.pdf"), pdfOf(30));
  writeFileSync(inProject("invoice.pdf"), cjkPdf("你好世界"));
  writeFileSync(inProject("locked.pdf"), pdfOf(1, { encrypted: true }));
  writeFileSync(inProject("broken.pdf"), "%PDF-1.4\nnothing that is a PDF\n");
  writeFileSync(inProject("data.bin"), new Uint8Array([0, 1, 2, 3, 0, 255]));
  writeFileSync(inProject("run.jar"), "x");
  writeFileSync(inProject("run.sh"), "#!/bin/sh\necho from a script\n");
  chmodSync(inProject("run.sh"), 0o755);
  writeFileSync(outsideFile, "# Outside\n");
}

function fakeAgentAndOpeners() {
  writeBunProgram(host.fakeProgramsDir, "opencode", join(import.meta.dirname, "fake-acp-agent.ts"), { FAKE_ACP_PROMPTS: join(host.root, "prompts") });
  for (const opener of ["open", "xdg-open"]) {
    writeFileSync(join(host.fakeProgramsDir, opener), `#!/bin/sh\necho "${opener} $*" >> '${openedLog}'\n`);
    chmodSync(join(host.fakeProgramsDir, opener), 0o755);
  }
  if (process.platform === "win32") writeCompiledBunProgram(host.fakeProgramsDir, "powershell", join(import.meta.dirname, "fake-powershell-opener.ts"), { MIRADOR_OPENED_LOG: openedLog });
}

test.describe.configure({ mode: "serial" });

let phone: BrowserContext;
let conversationId = "";

test.beforeAll(async ({ browser }) => {
  writeFiles();
  fakeAgentAndOpeners();
  cpSync(join(import.meta.dirname, "..", "tests", "fixtures", "canvas-plugins", "board"), join(host.dataDir, "plugins", "board"), { recursive: true });
  await host.start();
  writeFileSync(inProject("page.html"), HOSTILE_PAGE.replace("PORT", String(host.port)));
  const page = await browser.newPage();
  await signIn(page, host);
  await addWorkspace(page, host.projectDir);
  const profiles = await createProfile(page, "open-files", "", "", "opencode");
  await profiles.getByRole("button", { name: "Close" }).click();
  await page.getByLabel("Agent", { exact: true }).selectOption({ label: "open-files · opencode" });
  await page.getByRole("button", { name: "+ New conversation" }).click();
  await sendMessage(page, `SAY Look at ${[...FILES.map(inFiles), outsideFile].map((path) => `\`${path}\``).join(", ")}.`);
  await waitForTurnToEnd(page);
  await sendMessage(page, `WRITE ${JSON.stringify([{ edit: join(host.projectDir, "written.txt"), content: "by the agent\n" }])}`);
  await waitForTurnToEnd(page);
  conversationId = page.url().match(/#\/c\/(.+)$/)![1]!;
  phone = await joinAsPhone(browser, page);
  await page.close();
});
test.afterAll(async () => {
  await phone?.close();
  await host.stop();
  await host.cleanUp();
});

/** The phone joins as through Tailscale. Its pages then go without those headers, which the canvas assets' own origin would refuse in a browser's requests. */
async function joinAsPhone(browser: Browser, page: Page) {
  const settings = await openSettings(page, "Devices");
  await settings.getByRole("button", { name: "Invite a device" }).click();
  const code = (await settings.locator(".invite-code").textContent())!;
  const context = await browser.newContext({ extraHTTPHeaders: viaTailscale });
  const phonePage = await context.newPage();
  await phonePage.goto(host.origin);
  await phonePage.getByLabel("Name this device").fill("Phone");
  await phonePage.getByLabel("Invite code").fill(code);
  await phonePage.getByRole("button", { name: "Join", exact: true }).click();
  await expect(phonePage.getByRole("button", { name: "Settings…" })).toBeVisible();
  const joined = await context.storageState();
  await context.close();
  return browser.newContext({ storageState: joined });
}

async function openConversation(context: BrowserContext, prepare: (page: Page) => Promise<unknown> = async () => {}) {
  const page = await context.newPage();
  await prepare(page);
  await page.goto(`${host.origin}/#/c/${conversationId}`);
  await expect(link(page, "notes.txt")).toBeVisible();
  return page;
}

async function hideSidebar(page: Page) {
  if (await page.locator(".sidebar").isVisible()) await page.locator("button.toggle-sidebar").first().click();
  await expect(page.locator(".sidebar")).toHaveCount(0);
}

/** The types of what the page makes blob: URLs of. */
const notingBlobUrls = (page: Page) =>
  page.addInitScript(() => {
    const typesOfBlobUrls: string[] = [];
    Object.assign(window, { typesOfBlobUrls });
    const make = URL.createObjectURL.bind(URL);
    URL.createObjectURL = (made) => {
      if (made instanceof Blob) typesOfBlobUrls.push(made.type);
      return make(made);
    };
  });

const link = (page: Page, name: string) => page.locator(".message.agent .markdown").getByRole("button", { name: name === outsideFile ? name : inFiles(name), exact: true });
const shownFile = (page: Page) => page.locator(".canvas-panel:visible .shown-file:visible");
const fileTab = (page: Page, name: string) => page.locator(".canvas-panel:visible .canvas-header").getByRole("button", { name, exact: true });

async function follow(page: Page, name: string) {
  await link(page, name).click();
  await expect(shownFile(page).locator(".shown-file-name")).toHaveText(name);
}

async function downloaded(page: Page) {
  const download = page.waitForEvent("download");
  await shownFile(page).getByRole("link", { name: "Download" }).click();
  const file = await download;
  return { name: file.suggestedFilename(), content: readFileSync(await file.path()) };
}

interface PdfWork {
  asked: number[];
  letGo: number[];
}

/** From now on, notes each page the PDF's document is asked for, and each whose memory pdf.js lets go of. */
const notingPdfWork = (pdf: FrameLocator) =>
  pdf.locator("#pages").evaluate(async (_box, bytes) => {
    const libraryUrl = [...document.scripts].flatMap(({ textContent }) => textContent?.match(/"(http[^"]+pdf\.min\.mjs)"/)?.[1] ?? [])[0]!;
    const { getDocument } = await import(libraryUrl);
    const other = await getDocument({ data: new TextEncoder().encode(bytes), useWorkerFetch: false }).promise;
    const documents = Object.getPrototypeOf(other);
    const pages = Object.getPrototypeOf(await other.getPage(1));
    const work: PdfWork = { asked: [], letGo: [] };
    Object.assign(window, { pdfWork: work });
    const { getPage } = documents;
    const { cleanup } = pages;
    documents.getPage = function (number: number) {
      work.asked.push(number);
      return getPage.call(this, number);
    };
    pages.cleanup = function () {
      const cleanedUp = cleanup.call(this);
      if (cleanedUp) work.letGo.push(this.pageNumber);
      return cleanedUp;
    };
  }, pdfOf(1));

const pdfWork = (pdf: FrameLocator) => pdf.locator("#pages").evaluate(() => (window as unknown as { pdfWork: PdfWork }).pdfWork);
const pagesAskedFor = async (pdf: FrameLocator) => [...new Set((await pdfWork(pdf)).asked)].sort((a, b) => a - b);
const forgetPdfWork = (pdf: FrameLocator) =>
  pdf.locator("#pages").evaluate(() => {
    const { pdfWork } = window as unknown as { pdfWork: PdfWork };
    pdfWork.asked = [];
    pdfWork.letGo = [];
  });

test("a file opened on an empty canvas leaves Changes in reach, also in the folded bar", async () => {
  const page = await openConversation(phone);
  const changes = page.locator(".canvas-panel:visible .changes");
  const changesToggle = page.locator(".canvas-panel:visible .changes-toggle");
  await expect(changes).toBeVisible();
  await expect(changesToggle, "the empty canvas shows them already").toBeDisabled();

  await follow(page, "notes.txt");
  await changesToggle.click();
  await expect(changes).toBeVisible();
  await expect(shownFile(page)).toHaveCount(0);
  await expect(changesToggle).toBeDisabled();

  await hideSidebar(page);
  await page.setViewportSize({ width: 390, height: 780 });
  await follow(page, "notes.txt");
  await expect(changesToggle).toBeHidden();
  await chooseFromCanvasMore(page, "Changes");
  await expect(changes).toBeVisible();
  await expect(shownFile(page)).toHaveCount(0);
  await chooseFromCanvasMore(page, "notes.txt");
  await shownFile(page).getByRole("button", { name: "Close" }).click();
  await expect(page.locator('.pane[data-pane="canvas"]'), "a phone's full screen goes with the file").not.toHaveClass(/fullscreen/);
  await page.close();
});

test("on another computer, a file link shows text, Markdown and images on the canvas, and opens nothing on the host", async () => {
  const page = await openConversation(phone, notingBlobUrls);
  const title = await page.title();

  await test.step("text as text, with its name, its size and a download", async () => {
    await follow(page, "notes.txt");
    await expect(shownFile(page).locator("pre")).toHaveText("plain <b>words</b>\n");
    await expect(shownFile(page).locator(".shown-file-size")).toHaveText("19 bytes");
    expect(await downloaded(page)).toEqual({ name: "notes.txt", content: readFileSync(inProject("notes.txt")) });
  });

  await test.step("another link takes its place, in colour for code", async () => {
    await follow(page, "app.ts");
    await expect(shownFile(page)).toHaveCount(1);
    await expect(shownFile(page).locator("pre .token.keyword").first()).toHaveText("export");
  });

  await test.step("the same link again shows the file as it is now", async () => {
    writeFileSync(inProject("app.ts"), "export const answer = 43;\n");
    await link(page, "app.ts").click();
    await expect(shownFile(page).locator("pre")).toHaveText("export const answer = 43;\n");
  });

  await test.step("Markdown as a page, and a script as text", async () => {
    await follow(page, "README.md");
    await expect(shownFile(page).getByRole("heading", { name: "Read me first" })).toBeVisible();
    await follow(page, "run.sh");
    await expect(shownFile(page).locator("pre")).toContainText("echo from a script");
  });

  await test.step("images, an SVG's script not run", async () => {
    for (const [name, width] of [["shot.png", 2], ["logo.svg", 40]] as const) {
      await follow(page, name);
      const image = shownFile(page).getByRole("img", { name });
      await expect.poll(() => image.evaluate((element) => (element as HTMLImageElement).naturalWidth)).toBe(width);
      expect(await image.getAttribute("src")).toMatch(name.endsWith(".svg") ? /^data:image\/svg\+xml;base64,/ : /^blob:/);
    }
    const typesOfBlobUrls = await page.evaluate(() => (window as unknown as { typesOfBlobUrls: string[] }).typesOfBlobUrls);
    expect(typesOfBlobUrls, "a document at a blob: URL would be of the app's origin, which an SVG's script must not reach").toEqual(["image/png"]);
    expect(await page.title()).toBe(title);
  });

  await test.step("a tool card's link too", async () => {
    const card = page.locator("details.tool").filter({ has: page.locator(".locations button") });
    await card.locator("summary").click();
    await card.locator(".locations button").click();
    await expect(shownFile(page).locator("pre")).toHaveText("by the agent\n");
  });

  await test.step("a plugin view's link too", async () => {
    await callCanvasTool(host, conversationId, "show_card", { title: "Files", text: "Open one" });
    await expect(fileTab(page, "written.txt")).toHaveAttribute("aria-pressed", "false");
    mkdirSync(join(host.projectDir, "src"), { recursive: true });
    writeFileSync(join(host.projectDir, "src", "app.ts"), "from the plugin\n");
    const pluginFrame = page.locator(".canvas-panel:visible .canvas-frame.plugin iframe");
    await expect(pluginFrame.contentFrame().locator("#title")).toHaveText("Files");
    await untilFramePainted(page, pluginFrame);
    await pluginFrame.contentFrame().getByRole("button", { name: "Open src/app.ts" }).click();
    await expect(shownFile(page).locator("pre")).toHaveText("from the plugin\n");
  });

  expect(openedSoFar()).toBe("");
  await page.close();
});

test("an HTML file shows in the sealed frame, where its script reaches neither the app nor the network, and what it was refused lists nothing under it", async () => {
  const page = await openConversation(phone);
  const refusalReported = page.evaluate(() => new Promise<void>((resolve) => addEventListener("message", ({ data }) => data?.kind === "error" && resolve())));
  await follow(page, "page.html");
  const frame = shownFile(page).locator("iframe");
  await expect(frame).toHaveAttribute("sandbox", "allow-scripts");
  await expect(frame.contentFrame().locator("#result")).toHaveText("parent refused, storage refused, cookie refused, network refused");
  await refusalReported;
  await page.evaluate(() => new Promise((painted) => requestAnimationFrame(() => requestAnimationFrame(painted))));
  await expect(shownFile(page).locator(".frame-errors")).toHaveCount(0);
  await page.close();
});

test("a PDF shows its pages as they come into view, fits the width, zooms, and says why when it cannot show", async () => {
  const page = await openConversation(phone);
  const problems: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error" || (message.type() === "warning" && message.text().includes("translateFont"))) problems.push(message.text());
  });
  await follow(page, "plan.pdf");
  const pdf = shownFile(page).locator("iframe").contentFrame();
  const pages = pdf.locator(".page");

  await test.step("its pages draw lazily, with their text to select", async () => {
    await expect(pages).toHaveCount(30);
    await expect(pages.first().locator(".textLayer")).toHaveText("Hello page 1");
    const [red, black] = await pages.first().locator("canvas").evaluate((element) => {
      const canvas = element as HTMLCanvasElement;
      const { data } = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height);
      let [redPixels, blackPixels] = [0, 0];
      for (let at = 0; at < data.length; at += 4) {
        if (data[at]! > 200 && data[at + 1]! < 60) redPixels += 1;
        if (data[at]! < 60 && data[at + 1]! < 60 && data[at + 3]! > 200) blackPixels += 1;
      }
      return [redPixels, blackPixels];
    });
    expect(red).toBeGreaterThan(1000);
    expect(black, "the font that comes with no PDF of this kind is drawn with one of the system's").toBeGreaterThan(200);
    await expect(pages.nth(29).locator("canvas")).toHaveCount(0);
    await expect(pdf.locator("#count")).toHaveText("Page 1 of 30");
  });

  await test.step("it fits the width, and zooms", async () => {
    const widths = () => pdf.locator("#pages").evaluate((box) => [box.querySelector(".page")!.getBoundingClientRect().width, box.clientWidth] as const);
    const [fitted, room] = await widths();
    expect(fitted).toBeGreaterThan(room - 40);
    expect(fitted).toBeLessThanOrEqual(room);
    await pdf.getByRole("button", { name: "Zoom in" }).click();
    await expect(pdf.locator("#level")).toHaveText("125%");
    expect((await widths())[0]).toBeCloseTo(fitted * 1.25, 0);
    await pdf.getByRole("button", { name: "Fit the width" }).click();
    await expect(pdf.locator("#level")).toHaveText("100%");
    await expect(pages.first().locator(".textLayer")).toHaveText("Hello page 1");
  });

  await test.step("scrolling draws the pages there and lets go of those left", async () => {
    await pages.nth(29).scrollIntoViewIfNeeded();
    await expect(pages.nth(29).locator(".textLayer")).toHaveText("Hello page 30");
    await expect(pages.first().locator("canvas")).toHaveCount(0);
    await expect(pdf.locator("#count")).toHaveText(/Page (29|30) of 30/);
  });

  await test.step("its link again shows it as it is now", async () => {
    writeFileSync(inProject("plan.pdf"), pdfOf(2));
    await link(page, "plan.pdf").click();
    await expect(pages).toHaveCount(2);
    await expect(pages.first().locator(".textLayer")).toHaveText("Hello page 1");
    writeFileSync(inProject("plan.pdf"), pdfOf(30));
  });

  await test.step("one with a non-embedded CJK font keeps its text", async () => {
    await follow(page, "invoice.pdf");
    await expect(pages.first().locator(".textLayer")).toHaveText("你好世界");
  });

  expect(problems).toEqual([]);

  await test.step("one with a password, or that is none, says so and can be downloaded", async () => {
    await follow(page, "locked.pdf");
    await expect(shownFile(page).locator("iframe").contentFrame().locator("#note")).toHaveText("This PDF is protected with a password, so it cannot be shown here. You can download it.");
    await follow(page, "broken.pdf");
    await expect(shownFile(page).locator("iframe").contentFrame().locator("#note")).toHaveText("The PDF could not be shown. You can download it.");
    expect((await downloaded(page)).name).toBe("broken.pdf");
  });
  await page.close();
});

test("a PDF that loads behind another tab draws only the pages near the view once shown, and after each hiding and resizing since", async () => {
  const page = await openConversation(phone);
  let letThrough = () => {};
  const hidden = new Promise<void>((resolve) => (letThrough = resolve));
  await page.route("**/conversations/*/files/*", async (route) => {
    await hidden;
    await route.continue();
  });
  const pdf = page.locator(".canvas-panel:visible .shown-file iframe").contentFrame();
  const pages = pdf.locator(".page");
  const toggleFile = () => fileTab(page, "plan.pdf").click();
  const mostNearTheView = 10;

  await follow(page, "plan.pdf");
  await toggleFile();
  await expect(shownFile(page)).toHaveCount(0);
  letThrough();
  await expect(pages).toHaveCount(30);
  await notingPdfWork(pdf);
  await toggleFile();
  await expect(pages.first().locator(".textLayer")).toHaveText("Hello page 1");
  const askedFor = await pagesAskedFor(pdf);
  expect(askedFor).toEqual(Array.from({ length: askedFor.length }, (_, index) => index + 1));
  expect(askedFor.length).toBeLessThanOrEqual(mostNearTheView);
  await expect(pages.nth(29).locator("canvas")).toHaveCount(0);

  await test.step("shown again in a window of another width", async () => {
    await pages.nth(14).scrollIntoViewIfNeeded();
    await expect(pages.nth(14).locator(".textLayer")).toHaveText("Hello page 15");
    await toggleFile();
    await expect(shownFile(page)).toHaveCount(0);
    await forgetPdfWork(pdf);
    await page.setViewportSize({ width: 1000, height: 720 });
    await toggleFile();
    await expect.poll(() => pages.locator(".textLayer").count()).toBeGreaterThan(0);
    expect((await pagesAskedFor(pdf)).length).toBeLessThanOrEqual(mostNearTheView);
  });

  await test.step("resized while it shows, drawn anew for the width", async () => {
    await pages.nth(14).scrollIntoViewIfNeeded();
    await expect(pages.nth(14).locator(".textLayer")).toHaveText("Hello page 15");
    await forgetPdfWork(pdf);
    await page.setViewportSize({ width: 1500, height: 720 });
    await expect.poll(async () => (await pagesAskedFor(pdf)).length).toBeGreaterThan(0);
    await expect.poll(() => pages.locator("canvas").evaluateAll((canvases) => canvases.filter((canvas) => Math.abs((canvas as HTMLCanvasElement).width - canvas.getBoundingClientRect().width) <= 1).length)).toBeGreaterThan(0);
    expect((await pagesAskedFor(pdf)).length).toBeLessThanOrEqual(mostNearTheView);
  });
  await page.close();
});

test("a PDF's page left behind frees what it took, and draws whole again, also when it was left while it drew", async () => {
  const page = await openConversation(phone);
  const problems: string[] = [];
  page.on("console", (message) => message.type() === "error" && problems.push(message.text()));
  await follow(page, "plan.pdf");
  const pdf = shownFile(page).locator("iframe").contentFrame();
  const pages = pdf.locator(".page");
  const showsPicture = (index: number) =>
    pages.nth(index).locator("canvas").evaluate((element) => {
      const canvas = element as HTMLCanvasElement;
      const [red, green, blue] = canvas.getContext("2d")!.getImageData(Math.round(canvas.width * (172 / 612)), Math.round(canvas.height * (392 / 792)), 1, 1).data;
      return red! < 60 && green! > 200 && blue! < 60;
    });
  await expect(pages.first().locator(".textLayer")).toHaveText("Hello page 1");
  expect(await showsPicture(0)).toBe(true);
  await notingPdfWork(pdf);
  await pages.nth(29).scrollIntoViewIfNeeded();
  await expect(pages.nth(29).locator(".textLayer")).toHaveText("Hello page 30");
  await expect.poll(async () => (await pdfWork(pdf)).letGo).toContain(1);

  await pdf.locator("#pages").evaluate(async (box) => {
    for (let flick = 0; flick < 40; flick += 1) {
      box.scrollTop = flick % 2 ? box.scrollHeight : 0;
      await new Promise((resolve) => setTimeout(resolve, (flick % 8) * 5));
    }
    box.scrollTop = 0;
  });
  await expect(pages.first().locator(".textLayer")).toHaveText("Hello page 1");
  expect(await showsPicture(0)).toBe(true);
  await expect(pages.locator("p")).toHaveCount(0);
  expect(problems).toEqual([]);
  await page.close();
});

test("a text file that grew too large after its link was followed is only a download", async () => {
  const page = await openConversation(phone);
  await page.route("**/conversations/*/files/*", async (route) => {
    writeFileSync(inProject("notes.txt"), "x".repeat(MAX_SHOWN_TEXT_BYTES + 1));
    await route.continue();
  });
  await follow(page, "notes.txt");
  await expect(shownFile(page)).toContainText("This file is too large to show here. You can download it.");
  await expect(shownFile(page).locator("pre")).toHaveCount(0);
  writeFileSync(inProject("notes.txt"), "plain <b>words</b>\n");
  await page.close();
});

test("a PDF is drawn at the resolution of a sharper screen", async ({ browser }) => {
  const sharp = await browser.newContext({ deviceScaleFactor: 2, storageState: await phone.storageState() });
  // Chromium's emulated scale doesn't reach a sandboxed frame, which runs in a process of its own and says 1 there.
  await sharp.addInitScript(() => Object.defineProperty(window, "devicePixelRatio", { get: () => 2 }));
  const page = await openConversation(sharp);
  await follow(page, "plan.pdf");
  const canvas = shownFile(page).locator("iframe").contentFrame().locator(".page canvas").first();
  await expect(canvas).toBeVisible();
  expect(await canvas.evaluate((element) => (element as HTMLCanvasElement).width / element.getBoundingClientRect().width)).toBeCloseTo(2, 1);
  await sharp.close();
});

test("other files and programs are only downloads, and a folder is not shown", async () => {
  const page = await openConversation(phone);
  const openedBefore = openedSoFar();
  await follow(page, "data.bin");
  await expect(shownFile(page)).toContainText("Mirador cannot show this kind of file. You can download it.");
  expect(await downloaded(page)).toEqual({ name: "data.bin", content: readFileSync(inProject("data.bin")) });
  await follow(page, "run.jar");
  await expect(shownFile(page)).toContainText("This file is a program, so Mirador does not open it. You can download it.");
  expect((await downloaded(page)).name).toBe("run.jar");

  await link(page, "docs.d").click();
  await expect(page.locator(".notices .notice", { hasText: "files/docs.d is a folder or a special file, so Mirador cannot show it." })).toBeVisible();
  await expect(shownFile(page).locator(".shown-file-name")).toHaveText("run.jar");
  expect(openedSoFar()).toBe(openedBefore);
  await page.close();
});

test("a file outside the workspace asks first, then shows on the canvas", async () => {
  const page = await openConversation(phone);
  const openedBefore = openedSoFar();
  await link(page, outsideFile).click();
  const prompt = page.getByRole("alertdialog", { name: "Open a file outside this workspace?" });
  await expect(prompt).toContainText(realpathSync.native(outsideFile));
  await expect(shownFile(page)).toHaveCount(0);
  await prompt.getByRole("button", { name: "Cancel" }).click();
  await expect(shownFile(page)).toHaveCount(0);
  await link(page, outsideFile).click();
  await prompt.getByRole("button", { name: "Open" }).click();
  await expect(shownFile(page).getByRole("heading", { name: "Outside" })).toBeVisible();
  expect(openedSoFar()).toBe(openedBefore);
  await page.close();
});

test("the file's tab comes to a hidden canvas, gives way to what the agent shows, leaves a waiting question to answer and is back once it is answered, and closes", async () => {
  const page = await openConversation(phone);
  const panel = page.locator(".canvas-panel:visible");
  await panel.getByRole("button", { name: "Hide", exact: true }).click();
  await expect(panel).toHaveCount(0);
  await follow(page, "notes.txt");
  await expect(fileTab(page, "notes.txt")).toHaveAttribute("aria-pressed", "true");

  const answer = callCanvasTool(host, conversationId, "ask", { question: "Which layout?", options: [{ label: "Wide" }, { label: "Narrow" }] });
  await expect(panel.getByRole("heading", { name: "Which layout?" })).toBeVisible();
  await expect(shownFile(page)).toHaveCount(0);
  await fileTab(page, "notes.txt").click();
  await expect(shownFile(page).locator("pre")).toContainText("plain");
  await follow(page, "app.ts");
  await panel.locator(".page-tab").click();
  await expect(shownFile(page)).toHaveCount(0);
  await panel.getByRole("radio", { name: "Wide" }).check();
  await panel.locator(".ask-submit button.primary").click();
  expect(await answer).toContain("Wide");

  await expect(fileTab(page, "app.ts"), "the file's tab, in front when the question came, is back").toHaveAttribute("aria-pressed", "true");
  await shownFile(page).getByRole("button", { name: "Close" }).click();
  await expect(shownFile(page)).toHaveCount(0);
  await expect(fileTab(page, "app.ts")).toHaveCount(0);

  await test.step("on a phone's width too", async () => {
    await hideSidebar(page);
    await page.setViewportSize({ width: 390, height: 780 });
    await link(page, "notes.txt").click();
    await expect(page.locator('.pane[data-pane="canvas"]')).toHaveClass(/fullscreen/);
    await expect(shownFile(page).getByRole("link", { name: "Download" })).toBeInViewport();
    await shownFile(page).getByRole("button", { name: "Close" }).click();
    await expect(page.locator('.pane[data-pane="canvas"]')).not.toHaveClass(/fullscreen/);
    await expect(link(page, "notes.txt")).toBeInViewport();
  });
  await page.close();
});

test("a question already waiting stays in reach of a file opened over it, and closing the file lands on it", async () => {
  const page = await openConversation(phone);
  const panel = page.locator(".canvas-panel:visible");
  const question = panel.getByRole("heading", { name: "Which colour?" });
  const wayBack = panel.getByRole("button", { name: "1 question waiting" });
  const answer = callCanvasTool(host, conversationId, "ask", { question: "Which colour?", options: [{ label: "Red" }, { label: "Blue" }] });
  await expect(question).toBeVisible();
  await expect(wayBack, "the question itself is in front").toHaveCount(0);

  await follow(page, "notes.txt");
  await expect(question).toHaveCount(0);
  await wayBack.click();
  await expect(question).toBeVisible();
  await expect(shownFile(page)).toHaveCount(0);

  await test.step("also after looking at an older page of the canvas", async () => {
    await panel.getByRole("button", { name: "Older" }).click();
    await expect(question).toHaveCount(0);
    await follow(page, "app.ts");
    await expect(wayBack).toBeVisible();
    await shownFile(page).getByRole("button", { name: "Close" }).click();
    await expect(question).toBeVisible();
  });

  await test.step("at a phone's width", async () => {
    const size = page.viewportSize()!;
    await hideSidebar(page);
    await page.setViewportSize({ width: 390, height: 780 });
    await follow(page, "notes.txt");
    await expect(wayBack).toBeInViewport({ ratio: 1 });
    await wayBack.click();
    await expect(question).toBeInViewport();
    await page.setViewportSize(size);
  });

  await panel.getByRole("radio", { name: "Red" }).check();
  await panel.locator(".ask-submit button.primary").click();
  expect(await answer).toContain("Red");
  await fileTab(page, "notes.txt").click();
  await expect(shownFile(page)).toBeVisible();
  await expect(panel.getByRole("button", { name: /question.? waiting/ })).toHaveCount(0);
  await shownFile(page).getByRole("button", { name: "Close" }).click();
  await expect(page.locator('.pane[data-pane="canvas"]'), "a phone's full screen goes with the file").not.toHaveClass(/fullscreen/);
  await page.close();
});

test("a side chat's link shows its file on the side chat's canvas, and the conversation's own on the conversation's", async () => {
  const page = await openConversation(phone);
  const canvasSwitch = page.locator(".canvas-switch:visible");
  await follow(page, "app.ts");
  const composer = page.locator(".main-chat:visible .composer textarea");
  await composer.fill(`/btw What is in \`${inFiles("notes.txt")}\`?`);
  await composer.press("Enter");
  await page.locator(".side-chat:visible button.file-link").first().click();
  await expect(shownFile(page).locator(".shown-file-name")).toHaveText("notes.txt");
  await expect(canvasSwitch.getByRole("button", { name: "Side chat" })).toHaveAttribute("aria-pressed", "true");
  await page.locator(".main-chat:visible .message.agent .markdown").getByRole("button", { name: inFiles("README.md"), exact: true }).click();
  await expect(shownFile(page).locator(".shown-file-name")).toHaveText("README.md");
  await canvasSwitch.getByRole("button", { name: "Side chat" }).click();
  await shownFile(page).getByRole("button", { name: "Close" }).click();
  await expect(canvasSwitch).toHaveCount(0);
  await expect(shownFile(page).locator(".shown-file-name")).toHaveText("README.md");
  await page.close();
});

test("a plugin item in a window of its own shows the file its view opens there, and is back once it is closed", async () => {
  const page = await openConversation(phone);
  await callCanvasTool(host, conversationId, "show_card", { title: "Windowed", text: "Open one" });
  const panelFrame = page.locator(".canvas-panel:visible .canvas-body > .canvas-frame.plugin iframe");
  await expect(panelFrame.contentFrame().locator("#title")).toHaveText("Windowed");
  await untilFramePainted(page, panelFrame);
  const opened = page.context().waitForEvent("page");
  await chooseFromCanvasMore(page, "Open in its own window");
  const itemWindow = await opened;
  const itemFrame = itemWindow.locator(".item-window .canvas-frame.plugin iframe");
  const openButton = itemFrame.contentFrame().getByRole("button", { name: "Open src/app.ts" });
  await expect(openButton).toBeVisible();
  await untilFramePainted(itemWindow, itemFrame);
  await openButton.click();
  await expect(itemWindow.locator(".shown-file pre")).toHaveText("from the plugin\n");
  await expect(openButton).toBeHidden();
  await untilPagePainted(itemWindow);
  await itemWindow.locator(".shown-file").getByRole("button", { name: "Close" }).click();
  await expect(openButton).toBeVisible();
  await expect(itemWindow.locator(".shown-file")).toHaveCount(0);
  await itemWindow.close();

  await test.step("a checklist's scrollbar goes while a file covers it", async () => {
    await callCanvasTool(host, conversationId, "track_steps", { title: "Release", steps: ["Build"] });
    const checklistFrame = page.locator(".checklist:visible .canvas-frame.plugin iframe");
    await expect(checklistFrame.contentFrame().locator("#text")).toHaveText("0 of 1 steps done");
    await untilFramePainted(page, checklistFrame);
    const openedSteps = page.context().waitForEvent("page");
    await chooseFromCanvasMore(page, "Open in its own window");
    const stepsWindow = await openedSteps;
    const body = stepsWindow.locator(".canvas-body");
    await expect(body.locator(".checklist")).toBeVisible();
    await expect(body).toHaveCSS("overflow-y", "scroll");
    const stepsFrame = stepsWindow.locator(".item-window .canvas-frame.plugin iframe");
    const stepsOpenButton = stepsFrame.contentFrame().getByRole("button", { name: "Open src/app.ts" });
    await expect(stepsOpenButton).toBeVisible();
    await untilFramePainted(stepsWindow, stepsFrame);
    await stepsOpenButton.click();
    await expect(stepsWindow.locator(".shown-file pre")).toHaveText("from the plugin\n");
    await expect(body).toHaveCSS("overflow-y", "auto");
    await untilPagePainted(stepsWindow);
    await stepsWindow.locator(".shown-file").getByRole("button", { name: "Close" }).click();
    await expect(body).toHaveCSS("overflow-y", "scroll");
    await stepsWindow.close();
    await page.getByRole("button", { name: "Dismiss the checklist" }).click();
  });
  await page.close();
});

test("an HTML file in a plugin item's own window zooms with the canvas's text size, stepped and reset by the zoom keys pressed in it", async () => {
  writeFileSync(inProject("sized.html"), `<p id="line" style="font-size: 13px; line-height: 20px; margin: 0">Sized with the canvas</p>`);
  const page = await openConversation(phone);
  await callCanvasTool(host, conversationId, "show_card", { title: "Sized", text: "Open a page" });
  await expect(page.locator(".canvas-panel:visible .page-tab")).toContainText("Sized");
  const opened = page.context().waitForEvent("page");
  await chooseFromCanvasMore(page, "Open in its own window");
  const itemWindow = await opened;
  const pluginView = itemWindow.frameLocator(".item-window .canvas-frame.plugin iframe");
  await expect(pluginView.locator("#title")).toHaveText("Sized");
  await pluginView.locator("body").evaluate((_, path) => (window as unknown as { mirador: { openFile: (path: string) => void } }).mirador.openFile(path), inFiles("sized.html"));
  const line = itemWindow.locator(".item-window .shown-file iframe").contentFrame().locator("#line");
  await expect(line).toBeVisible();
  const lineZoom = () => line.evaluate((node) => node.getBoundingClientRect().height / 20);
  const appScale = () => itemWindow.evaluate(() => document.documentElement.style.getPropertyValue("--font-scale"));
  await expect.poll(lineZoom).toBeCloseTo(1, 1);
  const primary = await primaryModifier(itemWindow);

  await line.click();
  await itemWindow.keyboard.press(`${primary}+Equal`);
  await expect.poll(lineZoom).toBeCloseTo(1.4, 1);
  expect(await appScale()).toBe("1");

  await itemWindow.keyboard.press(`${primary}+Digit0`);
  await expect.poll(lineZoom).toBeCloseTo(1, 1);
  expect(await appScale()).toBe("1");
  await itemWindow.close();
  await page.close();
});

test("a file's bytes reach only the owner's pages, through their grant, and only ever as a download", async () => {
  const page = await openConversation(phone);
  await follow(page, "page.html");
  const address = new URL((await shownFile(page).getByRole("link", { name: "Download" }).getAttribute("href"))!, host.origin).href;
  const cookieOf = (cookies: { name: string; value: string }[]) => cookies.map(({ name, value }) => `${name}=${value}`).join("; ");
  const owners = cookieOf(await phone.cookies(host.origin));
  const { cookie: guests } = host.admitPerson("Gus");
  const get = (url: string, headers: Record<string, string>) => fetch(url, { headers, redirect: "manual" });

  const served = await get(address, { Cookie: owners });
  expect(served.status).toBe(200);
  expect(await served.text()).toContain("A page of the workspace");
  expect(Object.fromEntries(served.headers)).toMatchObject({
    "cache-control": "private, no-store",
    "content-disposition": `attachment; filename="page.html"; filename*=UTF-8''page.html`,
    "content-security-policy": "sandbox; default-src 'none'",
    "content-type": "application/octet-stream",
    "x-content-type-options": "nosniff",
  });
  expect((await get(address, {})).status).toBe(401);
  expect((await get(address, { Cookie: `${guests.name}=${guests.value}` })).status).toBe(403);
  expect((await get(address, { Cookie: owners, "Sec-Fetch-Site": "cross-site" })).status).toBe(403);
  expect((await get(address.replace(/[^/]+$/, "guessed"), { Cookie: owners })).status).toBe(404);
  expect((await get(address.replace(conversationId, crypto.randomUUID()), { Cookie: owners })).status).toBe(404);

  await page.close();
});

test.describe(() => {
  test.skip(process.platform === "win32", "a file there cannot be renamed over while it is read");
  test("a file swapped for a link after it was shown is not served", async () => {
    const page = await openConversation(phone);
    writeFileSync(inProject("notes.txt"), "plain\n");
    await follow(page, "notes.txt");
    const address = new URL((await shownFile(page).getByRole("link", { name: "Download" }).getAttribute("href"))!, host.origin).href;
    const cookie = (await phone.cookies(host.origin)).map(({ name, value }) => `${name}=${value}`).join("; ");
    rmSync(inProject("notes.txt"));
    symlinkSync(outsideFile, inProject("notes.txt"));
    expect((await fetch(address, { headers: { Cookie: cookie } })).status).toBe(404);
    rmSync(inProject("notes.txt"));
    writeFileSync(inProject("notes.txt"), "plain <b>words</b>\n");
    await page.close();
  });
});

test("on the host's own computer a link opens the file with its program, and shows it instead when the message that asks says the page's address is elsewhere", async ({ page, browser }) => {
  await signIn(page, host);
  await page.goto(`${host.origin}/#/c/${conversationId}`);
  const before = openedSoFar();
  await link(page, "notes.txt").click();
  await expect.poll(() => openedSoFar().slice(before.length)).toContain(realpathSync.native(inProject("notes.txt")));
  await expect(page.locator(".shown-file")).toHaveCount(0);

  const proxied = await browser.newContext({ storageState: await page.context().storageState() });
  const proxiedPage = await proxied.newPage();
  await proxiedPage.routeWebSocket(/\/ws/, (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((message) => server.send(typeof message === "string" && message.includes('"files.open"') ? JSON.stringify({ ...JSON.parse(message), addressedElsewhere: true }) : message));
  });
  await proxiedPage.goto(`${host.origin}/#/c/${conversationId}`);
  const opened = openedSoFar();
  await follow(proxiedPage, "notes.txt");
  await expect(shownFile(proxiedPage).locator("pre")).toContainText("plain");
  expect(openedSoFar()).toBe(opened);
  await proxied.close();
});
