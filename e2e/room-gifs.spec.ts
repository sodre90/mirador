import { createServer, type Server } from "node:http";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type FrameLocator, type Page } from "@playwright/test";
import { addWorkspace, createProfile, createRoom, inviteIntoRoom, joinRoom, nameMachine, nameOwnProfile, reachedAtOwnPort, signIn } from "./helpers.ts";
import { TestHost, writeBunProgram } from "./test-host.ts";

/** Minimal valid 4x4 GIF89a image. */
const SAMPLE_GIF = Buffer.from([
  0x47, 0x49, 0x46, 0x38, 0x39, 0x61,
  0x04, 0x00, 0x04, 0x00,
  0x80, 0x00, 0x00,
  0xff, 0x00, 0x66, 0xff, 0xff, 0xff,
  0x2c, 0x00, 0x00, 0x00, 0x00, 0x04, 0x00, 0x04, 0x00, 0x00,
  0x02, 0x02, 0x44, 0x01, 0x00,
  0x3b,
]);

let gifServer: Server;
let gifOrigin = "";
const gifRequests: string[] = [];

const host = new TestHost({
  fakePrograms: true,
  environment: (port) => ({
    ...reachedAtOwnPort(port),
    MIRADOR_KLIPY_URL: gifOrigin,
    MIRADOR_GIPHY_URL: gifOrigin,
  }),
});
const visitors = new TestHost();

const promptsFile = () => join(host.root, "builder-prompts");
const recordedPrompts = () => readFileSync(promptsFile(), "utf8");

test.beforeAll(async () => {
  gifServer = createServer((req, res) => {
    const url = new URL(req.url ?? "/", gifOrigin || "http://127.0.0.1");
    gifRequests.push(`${url.pathname}${url.search}`);
    if (url.pathname === "/v2/featured" || url.pathname === "/v2/search") {
      const q = url.searchParams.get("q") ?? "trending";
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          results: [
            {
              content_description: `KLIPY ${q} party`,
              media_formats: {
                tinygif: { url: `${gifOrigin}/media/klipy-tiny.gif`, dims: [180, 120] },
                gif: { url: `${gifOrigin}/media/klipy-full.gif`, dims: [320, 200], size: SAMPLE_GIF.byteLength },
              },
            },
          ],
        }),
      );
      return;
    }
    if (url.pathname === "/v1/gifs/trending" || url.pathname === "/v1/gifs/search") {
      const q = url.searchParams.get("q") ?? "trending";
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          data: [
            {
              title: `GIPHY ${q} reaction`,
              images: {
                fixed_width: { url: `${gifOrigin}/media/giphy-tiny.gif`, width: "200", height: "140" },
                original: { url: `${gifOrigin}/media/giphy-full.gif`, width: "400", height: "280", size: String(SAMPLE_GIF.byteLength) },
              },
            },
          ],
          pagination: { count: 1, offset: 0, total_count: 1 },
        }),
      );
      return;
    }
    if (url.pathname.startsWith("/media/") && url.pathname.endsWith(".gif")) {
      res.writeHead(200, { "Content-Type": "image/gif" });
      res.end(SAMPLE_GIF);
      return;
    }
    if (url.pathname === "/share/parrot") {
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end(`<html><head><meta property="og:title" content="Party Parrot"><meta property="og:image" content="${gifOrigin}/media/parrot.gif"></head></html>`);
      return;
    }
    res.writeHead(404);
    res.end("not found");
  });
  await new Promise<void>((resolve) => gifServer.listen(0, "127.0.0.1", resolve));
  const address = gifServer.address();
  if (!address || typeof address === "string") throw new Error("fake GIF server failed to bind");
  gifOrigin = `http://127.0.0.1:${address.port}`;

  writeBunProgram(host.fakeProgramsDir, "opencode", join(import.meta.dirname, "fake-acp-agent.ts"));
  writeFileSync(promptsFile(), "");
  await Promise.all([host.start(), visitors.start()]);
});

test.afterAll(async () => {
  await Promise.all([host.stop(), visitors.stop()]);
  await Promise.all([host.cleanUp(), visitors.cleanUp()]);
  await new Promise<void>((resolve) => gifServer.close(() => resolve()));
});

const roomComposer = (page: Page | FrameLocator) => page.getByRole("textbox", { name: "Write in Lounge, @ tags an agent…" });
const roomGifs = (page: Page | FrameLocator) => page.locator(".room-timeline .room-gif img");

test("people send GIFs in rooms via paste/upload/link, inline unfiltered KLIPY/GIPHY search, /gif, recent tab, and threads while agents receive captions and images", async ({ page, browser }) => {
  await signIn(page, host);
  await nameOwnProfile(page, "Ann");
  await nameMachine(page, "Ann's machine");
  await addWorkspace(page, host.projectDir);
  const profiles = await createProfile(page, "Builder", `OPENCODE_FAKE_ACP_PROMPTS=${promptsFile()}`, "", "opencode");
  await profiles.getByRole("button", { name: "Close" }).click();
  await createRoom(page, "Lounge", ["Builder"]);

  await test.step("pasting a GIF file stages it with a preview and sends with a caption without any API key", async () => {
    const composer = roomComposer(page);
    await composer.focus();
    await page.evaluate((bytes) => {
      const target = document.querySelector(".room-composer .composer")!;
      const file = new File([new Uint8Array(bytes)], "happy-cat.gif", { type: "image/gif" });
      const transfer = new DataTransfer();
      transfer.items.add(file);
      const event = new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true });
      target.dispatchEvent(event);
    }, [...SAMPLE_GIF]);

    await expect(page.locator(".room-gif-staged img")).toBeVisible();
    await composer.fill("Look at this");
    await composer.press("Enter");

    await expect(roomGifs(page)).toHaveCount(1);
    await expect(roomGifs(page).first()).toHaveAttribute("alt", "happy cat");
    // Served from the room's own origin ('self'), never a third-party domain.
    const src = await roomGifs(page).first().getAttribute("src");
    expect(src).toContain("/rooms/");
    expect(src).toContain("/gifs/");
    await expect(page.locator(".room-timeline .room-entry").first().locator(".notice-line")).toHaveCount(0);
  });

  await test.step("pasting a share link into the GIF picker fetches and sends the GIF without an API key", async () => {
    await page.getByRole("button", { name: "Add a GIF" }).click();
    const picker = page.getByRole("dialog", { name: "Choose a GIF" });
    await expect(picker).toBeVisible();
    await picker.getByRole("searchbox").fill(`${gifOrigin}/share/parrot`);
    await picker.getByRole("button", { name: "Send GIF from link" }).click();

    await expect(picker).toBeHidden();
    await expect(roomGifs(page)).toHaveCount(2);
    await expect(roomGifs(page).nth(1)).toHaveAttribute("alt", "Party Parrot");
  });

  await test.step("inline KLIPY setup enables unfiltered search, and /gif opens the picker pre-filled", async () => {
    await page.getByRole("button", { name: "Add a GIF" }).click();
    const picker = page.getByRole("dialog", { name: "Choose a GIF" });
    await picker.getByPlaceholder("KLIPY API key").fill("my-klipy-key");
    await picker.getByRole("button", { name: "Save" }).click();

    // Trending loads immediately with contentfilter=off (unfiltered).
    await expect(picker.locator(".room-gif-tile img")).toHaveCount(1);
    expect(gifRequests.some((req) => req.includes("/v2/featured?") && req.includes("contentfilter=off"))).toBe(true);
    await page.keyboard.press("Escape");
    await expect(picker).toBeHidden();

    // Typing /gif celebrate opens the picker pre-filled with "celebrate".
    await roomComposer(page).fill("/gif celebrate");
    await roomComposer(page).press("Enter");
    await expect(picker).toBeVisible();
    await expect(picker.getByRole("searchbox")).toHaveValue("celebrate");
    await expect(picker.getByRole("button", { name: "KLIPY celebrate party" })).toBeVisible();
    expect(gifRequests.some((req) => req.includes("/v2/search?") && req.includes("q=celebrate") && req.includes("contentfilter=off"))).toBe(true);

    await picker.getByRole("button", { name: "KLIPY celebrate party" }).click();
    await expect(picker).toBeHidden();
    await expect(roomGifs(page)).toHaveCount(3);
    await expect(roomGifs(page).nth(2)).toHaveAttribute("alt", "KLIPY celebrate party");
  });

  await test.step("switching to GIPHY in Settings searches with rating=r (unfiltered)", async () => {
    await page.getByRole("button", { name: "Add a GIF" }).click();
    const picker = page.getByRole("dialog", { name: "Choose a GIF" });
    await picker.getByRole("button", { name: "Settings" }).click();

    const settings = page.getByRole("dialog", { name: "Settings" });
    await expect(settings).toBeVisible();
    await settings.locator(".gif-provider-choice").selectOption("giphy");
    await settings.locator(".gif-api-key").fill("my-giphy-key");
    await settings.locator(".gif-search-save").click();
    await expect(settings.locator(".gif-api-key")).toHaveValue("");
    await settings.getByRole("button", { name: "Close" }).click();

    await roomComposer(page).fill("/gif spicy");
    await roomComposer(page).press("Enter");
    const reopened = page.getByRole("dialog", { name: "Choose a GIF" });
    await expect(reopened.getByRole("button", { name: "GIPHY spicy reaction" })).toBeVisible();
    expect(gifRequests.some((req) => req.includes("/v1/gifs/search?") && req.includes("q=spicy") && req.includes("rating=r"))).toBe(true);
    await reopened.getByRole("button", { name: "GIPHY spicy reaction" }).click();
    await expect(roomGifs(page)).toHaveCount(4);
  });

  await test.step("recent tab reuses previously sent GIFs with one click", async () => {
    await page.getByRole("button", { name: "Add a GIF" }).click();
    const picker = page.getByRole("dialog", { name: "Choose a GIF" });
    await picker.getByRole("tab", { name: "Recent" }).click();
    await expect(picker.getByRole("button", { name: "Party Parrot" })).toBeVisible();
    await picker.getByRole("button", { name: "Party Parrot" }).click();
    await expect(roomGifs(page)).toHaveCount(5);
  });

  await test.step("agents receive [GIF: ...] captions and GIF images in catch-up and thread follow-ups, and GIFs survive reload", async () => {
    await roomComposer(page).fill("@Bu");
    await page.getByRole("listbox", { name: "Agents and people of the room" }).getByRole("option", { name: "@Builder" }).click();
    await roomComposer(page).pressSequentially("SAY Got your GIFs");
    await roomComposer(page).press("Enter");

    const answer = page.locator(".room-timeline .room-entry").filter({ has: page.locator(".room-thread-summary", { hasText: "Got your GIFs" }) });
    await expect(answer).toBeVisible();
    const prompt = recordedPrompts();
    expect(prompt).toContain("[GIF: happy cat]");
    expect(prompt).toContain("[GIF: Party Parrot]");
    expect(prompt).toContain("[GIF: KLIPY celebrate party]");
    expect(prompt).toContain("[GIF: GIPHY spicy reaction]");
    const gifBlocksBeforeThread = prompt.match(/\[image:image\/gif:\d+\]/g) ?? [];
    expect(gifBlocksBeforeThread).toHaveLength(4);

    // Send a GIF directly in the agent's thread, then tag @Builder so it sees the thread GIF too.
    await answer.getByRole("button", { name: "Open thread" }).click();
    const thread = page.getByRole("complementary", { name: "Thread of Builder" });
    await thread.getByRole("button", { name: "Add a GIF" }).click();
    const threadPicker = thread.getByRole("dialog", { name: "Choose a GIF" });
    await threadPicker.getByRole("tab", { name: "Recent" }).click();
    await threadPicker.getByRole("button", { name: "Party Parrot" }).click();
    await expect(thread.locator(".room-gif img")).toHaveCount(1);

    const threadComposer = thread.getByRole("textbox", { name: "Reply in thread — tag @Builder to ask it…" });
    await threadComposer.fill("@Bu");
    await thread.getByRole("listbox", { name: "Agents and people of the room" }).getByRole("option", { name: "@Builder" }).click();
    await threadComposer.pressSequentially("SAY Saw thread GIF");
    await threadComposer.press("Enter");
    await expect(thread.getByText("Saw thread GIF", { exact: true })).toBeVisible();
    expect(recordedPrompts().match(/\[image:image\/gif:\d+\]/g) ?? []).toHaveLength(5);

    await page.reload();
    await expect(page.getByRole("heading", { name: "# Lounge" })).toBeVisible();
    await expect(roomGifs(page)).toHaveCount(5);
    const loaded = await roomGifs(page).first().evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0);
    expect(loaded).toBe(true);
  });

  await test.step("an invited person in their own Mirador sees the room's GIFs loaded and can search and send GIFs back", async () => {
    const invite = await inviteIntoRoom(page, "Lounge", { role: "Approver" });
    const visitor = await browser.newPage();
    try {
      await signIn(visitor, visitors);
      await nameOwnProfile(visitor, "Dora");
      await addWorkspace(visitor, visitors.projectDir);
      const join = await joinRoom(visitor, invite);
      await expect(join).toHaveCount(0);

      const frame = visitor.frameLocator('iframe[title="Ann\'s machine"]');
      await expect(frame.getByRole("heading", { name: "# Lounge" })).toBeVisible();
      await expect(roomGifs(frame)).toHaveCount(5);
      await expect
        .poll(() => roomGifs(frame).first().evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0))
        .toBe(true);

      await frame.getByRole("button", { name: "Add a GIF" }).click();
      const picker = frame.getByRole("dialog", { name: "Choose a GIF" });
      await expect(picker.locator(".room-gif-tile img").first()).toBeVisible();
      await expect
        .poll(() => picker.locator(".room-gif-tile img").first().evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0))
        .toBe(true);
      await picker.getByRole("button", { name: "GIPHY trending reaction" }).click();
      await expect(picker).toBeHidden();
      await expect(roomGifs(frame)).toHaveCount(6);
      await expect(roomGifs(page)).toHaveCount(6);
      await expect
        .poll(() => roomGifs(page).nth(5).evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0))
        .toBe(true);
    } finally {
      await visitor.close();
    }
  });
});
