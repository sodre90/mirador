import { execFileSync } from "node:child_process";
import { createReadStream, existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { CANVAS_MESSAGE_SOURCE } from "../shared/canvas-document.ts";
import { LANGUAGES, languageNames, languageTags, type Language } from "../shared/i18n/languages.ts";
import { openSettings, untilFramePainted } from "./helpers.ts";
import { de } from "../site/words/de.ts";
import { en, type SiteWords } from "../site/words/en.ts";
import { es } from "../site/words/es.ts";
import { hu } from "../site/words/hu.ts";
import { zh } from "../site/words/zh.ts";

const PAGES_PATH = "/mirador/";
const TRAILER = "WXC6VZq3JaQ";
const INSTALL = "curl -fsSL https://github.com/getmirador/mirador/releases/latest/download/install.sh | sh";
const WINDOWS_INSTALL = "irm https://github.com/getmirador/mirador/releases/latest/download/install.ps1 | iex";
const wordsIn: Record<Language, SiteWords> = { en, hu, es, zh, de };
const TRANSLATED = LANGUAGES.filter((language) => language !== "en");
const folderOf = (language: Language) => (language === "en" ? "" : `${language}/`);
const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".woff2": "font/woff2",
  ".txt": "text/plain",
  ".json": "application/json",
};

let site: string;
let server: Server;
let siteUrl: string;

/** Serves the built site under /mirador/, as GitHub Pages serves a project's site, so a path that only works at the root fails. */
function servedLikeGitHubPages(root: string) {
  return createServer((request, response) => {
    const path = decodeURIComponent(new URL(request.url ?? "/", "http://localhost").pathname);
    const relative = path.startsWith(PAGES_PATH) ? path.slice(PAGES_PATH.length) : null;
    const asked = relative === null ? null : join(root, relative);
    const file = asked && existsSync(asked) && statSync(asked).isDirectory() ? join(asked, "index.html") : asked;
    if (!file || !existsSync(file) || statSync(file).isDirectory()) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, {
      "content-type": CONTENT_TYPES[extname(file)] ?? "application/octet-stream",
      "access-control-allow-origin": "*",
    });
    createReadStream(file).pipe(response);
  });
}

test.beforeAll(async () => {
  site = mkdtempSync(join(tmpdir(), "mirador-site-"));
  execFileSync("bun", [join(import.meta.dirname, "..", "scripts", "build-site.ts"), site]);
  server = servedLikeGitHubPages(site);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  siteUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}${PAGES_PATH}`;
});

test.afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  rmSync(site, { recursive: true, force: true });
});

/** Opens the site with YouTube cut off, recording every request made to it, and the page's errors. */
async function openSite(page: Page, path = "") {
  const youtubeRequests: string[] = [];
  const problems: string[] = [];
  await page.route(/youtube|ytimg|googlevideo/, (route) => {
    youtubeRequests.push(route.request().url());
    return route.abort();
  });
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("console", (message) => message.type() === "error" && problems.push(message.text()));
  page.on("response", (response) => response.url().startsWith(siteUrl) && !response.ok() && problems.push(`${response.status()} ${response.url()}`));
  await page.goto(siteUrl + path);
  return { youtubeRequests, problems };
}

async function expectEveryPictureLoaded(page: Page) {
  for (const image of await page.locator("img").all()) {
    await image.evaluate((element: HTMLImageElement) => {
      element.loading = "eager";
    });
    await expect.poll(() => image.evaluate((element: HTMLImageElement) => element.complete && element.naturalWidth)).toBeGreaterThan(0);
  }
}

test("the first screen says what Mirador is, with the install line, the way to the Windows one, a download and the GitHub repository", async ({ page }) => {
  await openSite(page);
  await expect(page).toHaveTitle("Mirador: a canvas for your coding agent");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("See what your coding agent means.");
  const hero = page.locator(".hero");
  await expect(hero.locator(".command code")).toHaveText(INSTALL);
  await expect(hero.getByText("brew install --cask getmirador/tap/mirador")).toBeVisible();
  await hero.getByRole("link", { name: "Windows" }).click();
  await expect(page.locator("#install .command code").filter({ hasText: WINDOWS_INSTALL })).toBeInViewport();
  await expect(hero.getByRole("link", { name: "Download" })).toHaveAttribute("href", "https://github.com/getmirador/mirador/releases/latest");
  await expect(hero.getByRole("link", { name: "Star on GitHub" })).toHaveAttribute("href", "https://github.com/getmirador/mirador");
  await expect(page.locator('meta[property="og:image"]')).toHaveAttribute("content", "https://getmirador.app/og.jpg");
});

test("Copy puts each command on the clipboard as it is shown", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await openSite(page);
  const commands = page.locator(".command");
  await expect(commands).toHaveCount(4);
  for (const command of await commands.all()) {
    const copy = command.getByRole("button", { name: "Copy" });
    await copy.click();
    await expect(command.getByRole("button", { name: "Copied" })).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(await command.locator("code").textContent());
  }
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("brew install --cask getmirador/tap/mirador");
});

test("the trailer loads nothing from YouTube until it is clicked, then plays in place", async ({ page }) => {
  const { youtubeRequests } = await openSite(page);
  const trailer = page.getByRole("link", { name: /The trailer/ });
  await trailer.scrollIntoViewIfNeeded();
  await expect(trailer).toHaveAttribute("href", `https://youtu.be/${TRAILER}`);
  expect(youtubeRequests).toEqual([]);

  await trailer.click();
  const player = page.locator(".trailer iframe");
  await expect(player).toHaveAttribute("src", `https://www.youtube-nocookie.com/embed/${TRAILER}?autoplay=1&rel=0`);
  await expect(page).toHaveURL(siteUrl);
});

test("every picture and the font load from the site's own folder, without errors", async ({ page }) => {
  const { problems } = await openSite(page);
  const images = page.locator("img");
  expect(await images.count()).toBeGreaterThan(8);
  for (const image of await images.all()) {
    await image.evaluate((element: HTMLImageElement) => {
      element.loading = "eager";
    });
    await expect.poll(() => image.evaluate((element: HTMLImageElement) => element.complete && element.naturalWidth)).toBeGreaterThan(0);
  }
  expect(await page.evaluate(async () => (await document.fonts.load('700 20px "Inter"')).length)).toBe(1);
  for (const anchor of ["#features", "#install", "#faq"]) await expect(page.locator(anchor)).toHaveCount(1);
  expect(problems).toEqual([]);
});

test("on a phone the page fits the screen without sideways scrolling, and the questions open", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 760 });
  await openSite(page);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  const question = page.locator("details", { hasText: "Does my code leave my computer?" });
  await question.locator("summary").click();
  await expect(question.getByText("There is no telemetry.")).toBeVisible();
});

test("the footer leads to the privacy policy, which loads without errors and leads back home", async ({ page }) => {
  const { problems } = await openSite(page);
  await page.locator("footer").getByRole("link", { name: "Privacy" }).click();
  await expect(page).toHaveURL(`${siteUrl}privacy.html`);
  await expect(page).toHaveTitle("Privacy policy · Mirador");
  await expect(page.getByRole("heading", { level: 2, name: "Mirador for Android" })).toBeVisible();
  await expect(page.getByText("The microphone is used only while you hold the send button to dictate.", { exact: false })).toBeVisible();
  await page.setViewportSize({ width: 375, height: 760 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  await page.locator(".brand").click();
  await expect(page).toHaveURL(siteUrl);
  expect(problems).toEqual([]);
});

test("on a slow machine the playground's code review opens with nothing in the console, as its view no longer reaches for focus the browser refuses it", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "only Chromium slows its CPU on request");
  const { problems } = await openSite(page, "try/");
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 8 });
  await page.locator(".sidebar").getByText(en.try.scenarios.review.title).click();
  const reviewIframe = page.locator(".canvas-panel:visible iframe").first();
  await expect(reviewIframe.contentFrame().locator(".verdict")).toContainText("Request changes", { timeout: 30_000 });
  await untilFramePainted(page, reviewIframe);
  expect(problems).toEqual([]);
});

for (const language of TRANSLATED) {
  const words = wordsIn[language];

  test(`${languageNames[language]}: the home page and the privacy policy are in it, load without errors and fit a phone`, async ({ page }) => {
    const { problems } = await openSite(page, folderOf(language));
    await expect(page).toHaveURL(`${siteUrl}${language}/`);
    await expect(page.locator("html")).toHaveAttribute("lang", languageTags[language]);
    await expect(page).toHaveTitle(words.attributes.title);
    await expect(page.locator(".hero .button.primary")).toHaveText(words.hero.download);
    expect(await page.locator("h1").evaluate((heading) => getComputedStyle(heading).hyphens), "headings break between words, never inside one").toBe("manual");
    await expect(page.locator("link[rel=alternate]")).toHaveCount(LANGUAGES.length + 1);
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute("href", `https://getmirador.app/${language}/`);
    await expectEveryPictureLoaded(page);
    expect(await page.evaluate(async () => (await document.fonts.load('700 20px "Inter"')).length)).toBeGreaterThan(0);

    await page.locator("footer").getByRole("link", { name: words.footer.privacy }).click();
    await expect(page).toHaveURL(`${siteUrl}${language}/privacy.html`);
    await expect(page).toHaveTitle(words.attributes.privacyTitle);
    const note = page.locator(".translation-note");
    await expect(note.getByRole("link")).toHaveAttribute("href", "../privacy.html");
    await page.setViewportSize({ width: 375, height: 760 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
    await page.locator(".brand").click();
    await expect(page).toHaveURL(`${siteUrl}${language}/`);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
    expect(problems).toEqual([]);
  });
}

for (const language of LANGUAGES) {
  const { together, diagrams } = wordsIn[language];

  test(`${languageNames[language]}: rooms and sandboxes are shown in diagrams in it, whose words fit where they stand in the site's font`, async ({ page }) => {
    const { problems } = await openSite(page, folderOf(language));
    const section = page.locator("#together");
    await expect(section.getByRole("heading", { level: 2 })).toHaveText(together.title);
    for (const { label } of [diagrams.room, diagrams.sandboxInside, diagrams.sandboxSecurity]) await expect(section.getByRole("img", { name: label, exact: true })).toBeVisible();
    const overflowing = await section.locator("svg.diagram").evaluateAll(async (drawn) => {
      const lines = drawn.flatMap((diagram) => [...diagram.querySelectorAll<SVGTextElement>("text[data-fit]")]);
      const fontOf = (line: SVGTextElement) => `${getComputedStyle(line).fontWeight} ${getComputedStyle(line).fontSize} Inter`;
      await Promise.all(lines.map((line) => document.fonts.load(fontOf(line), line.textContent ?? "")));
      return lines.filter((line) => line.getComputedTextLength() > Number(line.dataset.fit)).map((line) => `${line.textContent}: ${Math.ceil(line.getComputedTextLength())} > ${line.dataset.fit}`);
    });
    expect(overflowing).toEqual([]);
    expect(problems).toEqual([]);
  });
}

test("the language picker leads to the same page in another language, and English picked there stays", async ({ page }) => {
  const { problems } = await openSite(page, "privacy.html");
  await page.locator(".languages summary").click();
  await page.getByRole("link", { name: "Deutsch" }).click();
  await expect(page).toHaveURL(`${siteUrl}de/privacy.html`);
  await expect(page.locator(".languages summary")).toHaveText("Deutsch");

  await page.locator(".brand").click();
  await page.locator(".languages summary").click();
  await page.getByRole("link", { name: "English" }).click();
  await expect(page).toHaveURL(siteUrl);
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  expect(problems).toEqual([]);
});

test.describe("with a German browser", () => {
  test.use({ locale: "de-DE" });

  test("the home page goes to German once, and English picked there stays", async ({ page }) => {
    await openSite(page);
    await expect(page).toHaveURL(`${siteUrl}de/`);
    await expect(page.locator("html")).toHaveAttribute("lang", "de");
    await expect(page).toHaveTitle(de.attributes.title);

    await page.locator(".languages summary").click();
    await page.getByRole("link", { name: "English" }).click();
    await expect(page).toHaveURL(siteUrl);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("See what your coding agent means.");
    await page.goto(siteUrl);
    await expect(page).toHaveURL(siteUrl);
  });

  test("the home page suggests German only once, but a picked language is kept", async ({ page }) => {
    await openSite(page);
    await expect(page).toHaveURL(`${siteUrl}de/`);
    await page.goto(siteUrl);
    await expect(page).toHaveURL(siteUrl);
    await expect(page.locator("html")).toHaveAttribute("lang", "en");

    await page.locator(".languages summary").click();
    await page.getByRole("link", { name: "Español" }).click();
    await expect(page).toHaveURL(`${siteUrl}es/`);
    await page.goto(`${siteUrl}#install`);
    await expect(page).toHaveURL(`${siteUrl}es/#install`);
  });

  test("the privacy policy stays in English when opened by its English address", async ({ page }) => {
    await openSite(page, "privacy.html");
    await expect(page).toHaveURL(`${siteUrl}privacy.html`);
  });
});

test.describe("with a Traditional Chinese browser", () => {
  test.use({ locale: "zh-TW" });

  test("the home page stays in English rather than show Simplified Chinese", async ({ page }) => {
    await openSite(page);
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await expect(page).toHaveURL(siteUrl);
  });
});

const TWO_LINE_HEADLINES: [Language, string[]][] = [
  ["hu", ["Lásd,", "mire gondol az agent."]],
  ["de", ["Sieh,", "was dein Coding-Agent meint."]],
  ["es", ["Mira", "lo que piensa tu agente."]],
  ["zh", ["一眼看懂", "你的编程 Agent 在想什么。"]],
];

for (const [language, expectedLines] of TWO_LINE_HEADLINES) {
  test(`${languageNames[language]}: the headline puts its first words on a line of their own`, async ({ page }) => {
    await openSite(page, folderOf(language));
    const lines = await page.locator("h1").evaluate((heading: HTMLElement) => heading.innerText.split("\n"));
    expect(lines).toEqual(expectedLines);
  });
}

test("the /open/ handoff page turns a room or machine invite fragment into a mirador:// button and copyable link, keeping the language picker's fragment", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const roomHash = "#room-invite/ROOM-ABCD-EFGH-JKLM?tunnel=abc123_XYZ";
  const { problems } = await openSite(page, `open/${roomHash}`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(en.open.roomTitle);
  await expect(page.locator("#open-app")).toHaveAttribute("href", "mirador://room-invite/ROOM-ABCD-EFGH-JKLM?tunnel=abc123_XYZ");
  await page.getByRole("button", { name: en.open.copyLink }).click();
  await expect(page.getByRole("button", { name: en.attributes.copied })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("mirador://room-invite/ROOM-ABCD-EFGH-JKLM?tunnel=abc123_XYZ");

  await page.locator(".languages summary").click();
  await page.getByRole("link", { name: "Deutsch" }).click();
  await expect(page).toHaveURL(`${siteUrl}de/open/${roomHash}`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(de.open.roomTitle);

  await page.setViewportSize({ width: 375, height: 760 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);

  const deviceHash = "#join/ABCD-EFGH-JKLM?tunnel=abc123_XYZ";
  await openSite(page, `open/${deviceHash}`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(en.open.deviceTitle);
  await expect(page.locator("#open-app")).toHaveAttribute("href", "mirador://join/ABCD-EFGH-JKLM?tunnel=abc123_XYZ");

  const unexpected = problems.filter((message) => !/^(?:Failed|Not allowed) to launch 'mirador:\/\//.test(message));
  expect(unexpected).toEqual([]);
});

test("the /open/ page rejects missing or malformed fragments instead of offering a broken mirador:// link", async ({ page }) => {
  for (const path of ["open/", "open/#room-invite/ROOM-ABCD-EFGH-JKLM", "open/#javascript:alert(1)"]) {
    const { problems } = await openSite(page, path);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(en.open.invalidTitle);
    await expect(page.locator("#open-actions")).toBeHidden();
    expect(problems).toEqual([]);
  }
});

test("Universal Links and Android App Links manifests are published under .well-known for /open/", async ({ request }) => {
  const apple = await request.get(`${siteUrl}.well-known/apple-app-site-association`);
  expect(apple.ok()).toBe(true);
  expect(await apple.json()).toEqual({
    applinks: {
      details: [{ appIDs: ["P8NM5HKXRJ.com.sodre90.mirador"], components: [{ "/": "/open" }, { "/": "/open/" }] }],
    },
  });

  const android = await request.get(`${siteUrl}.well-known/assetlinks.json`);
  expect(android.ok()).toBe(true);
  const statements = (await android.json()) as { target: { package_name: string; sha256_cert_fingerprints: string[] } }[];
  expect(statements[0]?.target.package_name).toBe("com.sodre90.mirador");
  expect(statements[0]?.target.sha256_cert_fingerprints.length).toBeGreaterThan(0);
});

/** Frames the website's canvas shell from the page open now, unsandboxed as any site could, and posts it a page: what came of it. */
async function shellPostedAPageFrom(page: Page) {
  return page.evaluate(
    ({ shell, source }) =>
      new Promise<"ran" | "refused" | "no shell">((resolve) => {
        const frame = document.createElement("iframe");
        frame.src = shell;
        let ready = false;
        addEventListener("message", (event) => {
          if (event.source !== frame.contentWindow) return;
          if (event.data?.kind === "shell-ready") {
            ready = true;
            frame.contentWindow!.postMessage({ source, kind: "page", document: "<script>parent.postMessage({ kind: 'ran' }, '*')</script>" }, "*");
          }
          if (event.data?.kind === "ran") resolve("ran");
        });
        setTimeout(() => resolve(ready ? "refused" : "no shell"), 3_000);
        document.body.append(frame);
      }),
    { shell: `${siteUrl}try-assets/canvas-shell.html`, source: CANVAS_MESSAGE_SOURCE },
  );
}

test("the share page asks search engines not to list, follow or keep it", async ({ request }) => {
  const sharePage = await (await request.get(`${siteUrl}share/`)).text();
  expect(sharePage).toContain('<meta name="robots" content="noindex, nofollow, noarchive" />');
});

test("the website's canvas shell runs pages its own pages post, never another site's, which could otherwise run them as the website and read what a share's browser keeps", async ({ page }) => {
  await page.goto(`${siteUrl}privacy.html`);
  expect(await shellPostedAPageFrom(page)).toBe("ran");
  await page.goto(`${siteUrl.replace("127.0.0.1", "localhost")}privacy.html`);
  expect(await shellPostedAPageFrom(page)).toBe("refused");
});

test("the /try/ playground runs the real Mirador UI in the browser: Canvas Ask, Terminal toggle, Delegate, Review, Checklist, and Media plugins", async ({ page }) => {
  const { problems } = await openSite(page);
  await page.locator(".hero").getByRole("link", { name: en.hero.try }).click();
  await expect(page).toHaveURL(new RegExp(`${siteUrl}try/`));
  await expect(page).toHaveTitle(/Mirador/);

  // 1. Canvas Ask: answer the 2-question wizard on the canvas and watch the agent render the chosen layout live.
  const roomsBg = await page.locator(".rooms").evaluate((el) => getComputedStyle(el).backgroundColor);
  const roomsHeaderBg = await page.locator(".rooms > header").evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(roomsHeaderBg).toBe(roomsBg);
  await expect(page.locator(".canvas-panel:visible")).toBeVisible();
  await page.locator(".canvas-panel:visible").getByText(en.try.ask.q1Options.split.label).click();
  await page.locator(".canvas-panel:visible").getByRole("button", { name: "Next", exact: true }).click();
  await page.locator(".canvas-panel:visible").getByText(en.try.ask.q2Options.livePreview.label).click();
  await page.locator(".canvas-panel:visible").getByRole("button", { name: "Next", exact: true }).click();
  await page.locator(".canvas-panel:visible").getByRole("button", { name: "Submit", exact: true }).click();
  await expect(page.getByText(en.try.ask.replyDone, { exact: false })).toBeVisible({ timeout: 10_000 });

  // 2. Plain terminal vs Mirador comparison toggle.
  await page.locator(".demo-bar").getByRole("button", { name: en.try.bar.modeTerminal }).click();
  await expect(page.locator(".demo-terminal-pre .dt-zsh")).toContainText("claude");
  await expect(page.locator(".demo-terminal-pre .dt-row.user")).toContainText(en.try.ask.userPrompt);
  await expect(page.locator(".demo-terminal-pre .dt-row.agent").first()).toContainText(en.try.ask.q1);
  await page.locator(".demo-terminal-wrap").getByRole("button", { name: en.try.terminal.switchBack }).first().click();
  await expect(page.locator(".demo-terminal-wrap")).toBeHidden();

  // 3. Delegate: nested local-model child conversation and live delegation.
  await page.locator(".demo-bar").getByRole("button", { name: en.try.scenarios.delegate.pill }).click();
  await expect(page.getByText(en.try.delegate.agentVerified, { exact: false })).toBeVisible();
  await page.locator(".demo-hint").getByRole("button", { name: en.try.delegate.runAgainPrompt }).click();
  await expect(page.getByRole("region", { name: "Delegated tasks" }).getByText(/Local · Qwen 32B finished in/i)).toBeVisible({ timeout: 10_000 });

  // 4. Code Review plugin (real mirador-review view): selecting from the sidebar syncs the top demo bar pill and renders the real plugin frame.
  await page.locator(".sidebar").getByText(en.try.scenarios.review.title).click();
  await expect(page.locator(".demo-bar .demo-pill.active")).toHaveText(en.try.scenarios.review.pill);
  const reviewIframe = page.locator(".canvas-panel:visible iframe").first();
  const reviewFrame = reviewIframe.contentFrame();
  await expect(reviewFrame.locator(".verdict")).toContainText("Request changes", { timeout: 10_000 });
  await untilFramePainted(page, reviewIframe);
  await reviewFrame.getByRole("tab", { name: /Findings/ }).click();
  await expect(reviewFrame.getByRole("toolbar", { name: "Filter and triage findings" })).toBeVisible();
  await expect(reviewFrame.locator(".finding").first().getByRole("button", { name: "Keep", exact: true })).toHaveAttribute("aria-pressed", "true");
  await reviewFrame.getByRole("button", { name: "Post 2 findings to the pull request" }).click();
  await expect(reviewFrame.locator(".posted-note")).toContainText("2 findings are on your pending review");

  // 5. Checklist, Edit approval diff on canvas, and /btw side chat.
  await page.locator(".demo-bar").getByRole("button", { name: en.try.scenarios.checklist.pill }).click();
  await expect(page.locator(".canvas-panel:visible").getByRole("button", { name: "Allow", exact: true })).toBeVisible();
  await page.evaluate(() => new Promise((painted) => requestAnimationFrame(() => requestAnimationFrame(painted))));
  await page.locator(".canvas-panel:visible").getByRole("button", { name: "Allow", exact: true }).click();
  await expect(page.getByText("All 14 checkout tests pass.", { exact: false })).toBeVisible({ timeout: 10_000 });
  const checklistToggle = page.locator(".checklist-toggle:visible");
  await expect(checklistToggle).toHaveText("Checklist 4/5");
  await checklistToggle.click();
  const checklistIframe = page.locator(".checklist:visible .canvas-frame.plugin iframe");
  const checklistView = checklistIframe.contentFrame();
  await expect(checklistView.getByRole("region", { name: "Your checks" })).toContainText("1/2", { timeout: 10_000 });
  await untilFramePainted(page, checklistIframe);
  const webhookCheck = checklistView.getByRole("checkbox", { name: "Confirm staging webhook secret is rotated" });
  await webhookCheck.click();
  await expect(webhookCheck, "ticked once the host sends the item back").toBeChecked();
  await expect(checklistToggle).toHaveText("Checklist 5/5");
  await expect(page.getByText(`${en.try.checklist.userTickAck} Confirm staging webhook secret is rotated`)).toBeVisible({ timeout: 10_000 });
  await page.locator(".demo-hint").getByRole("button", { name: /\/btw/ }).click();
  await expect(page.getByText("Read-only side chat", { exact: false })).toBeVisible({ timeout: 10_000 });

  // 6. Media plugin (harbour.mp4 with filmstrip timeline, marks & Render) + To-do + NeoManuscript.
  await page.locator(".demo-bar").getByRole("button", { name: en.try.scenarios.plugins.pill }).click();
  const mediaIframe = page.locator(".canvas-panel:visible iframe").first();
  const mediaFrame = mediaIframe.contentFrame();
  await expect(mediaFrame.getByText("harbour.mp4", { exact: false })).toBeVisible({ timeout: 10_000 });
  await untilFramePainted(page, mediaIframe);
  await mediaFrame.locator("#apply-cut").click();
  await expect(mediaFrame.locator("#apply-cut")).toHaveText("✓ Rendered");
  await expect(page.getByText("harbour.edited.mp4", { exact: false })).toBeVisible({ timeout: 10_000 });

  // 7. Settings › Host lists the demo's agents at their versions, and Update says the demo has none to update.
  const settings = await openSettings(page, "Host");
  const claudeCode = settings.locator(".agent-program", { hasText: "/usr/local/bin/claude" });
  await expect(claudeCode.locator(".agent-program-version")).toHaveText("Claude Code 2.1.0");
  await expect(claudeCode.locator(".agent-program-newer")).toHaveText("2.1.3 is out");
  await claudeCode.getByRole("button", { name: "Update" }).click();
  await expect(settings.getByText(en.try.agentUpdateUnavailable)).toBeVisible();
  const claudeCodeNotices = claudeCode.getByRole("checkbox", { name: "Tell me when a newer version is out" });
  await claudeCodeNotices.click();
  await expect(claudeCodeNotices, "unticked once the host sends the list back").not.toBeChecked();
  await page.keyboard.press("Escape");
  await expect(settings).toBeHidden();

  // Verify the real Mirador layout fills tall viewports without collapsing to intrinsic height.
  await page.setViewportSize({ width: 1440, height: 1100 });
  const layoutBox = await page.locator(".demo-stage .layout").boundingBox();
  expect(layoutBox?.height ?? 0).toBeGreaterThan(980);

  expect(problems).toEqual([]);
});

for (const language of TRANSLATED) {
  const words = wordsIn[language];

  test(`${languageNames[language]}: the /try/ playground boots the Mirador UI in it without errors`, async ({ page }) => {
    const { problems } = await openSite(page, `${language}/try/`);
    await expect(page.locator("html")).toHaveAttribute("lang", languageTags[language]);
    await expect(page).toHaveTitle(/Mirador/);
    await expect(page.locator(".demo-bar").getByRole("button", { name: words.try.bar.modeTerminal })).toBeVisible();
    await expect(page.locator(".canvas-panel:visible").getByText(words.try.ask.q1Options.split.label)).toBeVisible({ timeout: 10_000 });
    expect(problems).toEqual([]);
  });
}
