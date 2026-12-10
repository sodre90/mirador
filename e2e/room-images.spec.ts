import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type FrameLocator, type Locator, type Page } from "@playwright/test";
import { addWorkspace, createProfile, createRoom, inviteIntoRoom, joinRoom, nameMachine, nameOwnProfile, reachedAtOwnPort, roomCard, signIn } from "./helpers.ts";
import { TestHost, writeBunProgram } from "./test-host.ts";

const host = new TestHost({
  fakePrograms: true,
  environment: (port) => reachedAtOwnPort(port),
});
const visitors = new TestHost();

const promptsFile = () => join(host.root, "builder-prompts");
const recordedPrompts = () => readFileSync(promptsFile(), "utf8");

test.beforeAll(async () => {
  writeBunProgram(host.fakeProgramsDir, "opencode", join(import.meta.dirname, "fake-acp-agent.ts"));
  writeFileSync(promptsFile(), "");
  await Promise.all([host.start(), visitors.start()]);
});

test.afterAll(async () => {
  await Promise.all([host.stop(), visitors.stop()]);
  await Promise.all([host.cleanUp(), visitors.cleanUp()]);
});

const roomComposer = (page: Page | FrameLocator) => page.getByRole("textbox", { name: "Write in Studio, @ tags an agent…" });
const roomMessageImages = (page: Page | FrameLocator) => page.locator(".room-timeline .message-images img");

const storedRoomImages = () => {
  const root = join(host.dataDir, "room-images");
  if (!existsSync(root)) return [];
  return readdirSync(root).flatMap((roomId) => readdirSync(join(root, roomId)));
};

async function pastePng(target: Locator, { width = 40, height = 30, color = "#5b9bd6", name = "screenshot.png" } = {}) {
  await target.focus();
  await target.evaluate(
    async (element, { width, height, color, name }) => {
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext("2d")!;
      context.fillStyle = color;
      context.fillRect(0, 0, width, height);
      const blob = await new Promise<Blob>((resolve) => canvas.toBlob((built) => resolve(built!), "image/png"));
      const transfer = new DataTransfer();
      transfer.items.add(new File([blob], name, { type: "image/png" }));
      element.dispatchEvent(new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true }));
    },
    { width, height, color, name },
  );
}

test("people paste and drop images in rooms and threads, agents receive them, and invited people see and paste images too", async ({ page, browser }) => {
  await signIn(page, host);
  await nameOwnProfile(page, "Ann");
  await nameMachine(page, "Ann's machine");
  await addWorkspace(page, host.projectDir);
  const profiles = await createProfile(page, "Builder", `OPENCODE_FAKE_ACP_PROMPTS=${promptsFile()}`, "", "opencode");
  await profiles.getByRole("button", { name: "Close" }).click();
  await createRoom(page, "Studio", ["Builder"]);

  await test.step("pasting a PNG attaches [Image #1] with a thumbnail preview, and removing it deletes the file from disk", async () => {
    const composer = roomComposer(page);
    await pastePng(composer);
    await expect(page.locator(".room-composer .pasted-images .thumbnail")).toHaveCount(1);
    await expect(composer).toContainText("[Image #1]");
    expect(storedRoomImages()).toHaveLength(1);

    // Clicking the thumbnail opens the full-size preview dialog.
    await page.getByRole("button", { name: "Show image #1" }).click();
    const preview = page.getByRole("dialog", { name: "Image" });
    await expect(preview).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(preview).toHaveCount(0);

    // Removing the chip clears the placeholder and discards the image from the host.
    await page.getByRole("button", { name: "Remove image #1" }).click();
    await expect(page.locator(".room-composer .pasted-images")).toHaveCount(0);
    await expect.poll(() => storedRoomImages()).toHaveLength(0);
  });

  await test.step("sending a pasted image shows it in the room, survives reload, and delivers the image block to tagged agents", async () => {
    const composer = roomComposer(page);
    await pastePng(composer, { color: "#d65b5b" });
    await expect(page.locator(".room-composer .pasted-images .thumbnail")).toHaveCount(1);
    await composer.pressSequentially("Here is the layout");
    await composer.press("Enter");

    await expect(roomMessageImages(page)).toHaveCount(1);
    await expect
      .poll(() => roomMessageImages(page).first().evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0))
      .toBe(true);

    // Now paste a second image and tag @Builder; Builder should receive BOTH unseen images (the earlier one + this one).
    await composer.pressSequentially("@Bu");
    await page.getByRole("listbox", { name: "Agents and people of the room" }).getByRole("option", { name: "@Builder" }).click();
    await pastePng(composer, { color: "#5bd68a" });
    await expect(page.locator(".room-composer .pasted-images .thumbnail")).toHaveCount(1);
    await composer.pressSequentially("SAY Saw both images");
    await composer.press("Enter");

    const answer = page.locator(".room-timeline .room-entry").filter({ has: page.locator(".room-thread-summary", { hasText: "Saw both images" }) });
    await expect(answer).toBeVisible();
    await expect(roomMessageImages(page)).toHaveCount(2);

    const prompt = recordedPrompts();
    expect(prompt.match(/\[image:image\/png:\d+\]/g)).toHaveLength(2);

    // Paste an image inside the agent's thread as well (the thread already shows its root message's image).
    await answer.getByRole("button", { name: "Open thread" }).click();
    const thread = page.getByRole("complementary", { name: "Thread of Builder" });
    await expect(thread.locator(".message-images img")).toHaveCount(1);
    const threadComposer = thread.getByRole("textbox");
    await pastePng(threadComposer, { color: "#9b5bd6" });
    await expect(thread.locator(".pasted-images .thumbnail")).toHaveCount(1);
    await thread.locator(".room-thread-tag-chip", { hasText: "@Builder" }).click();
    await threadComposer.pressSequentially("SAY Saw thread image");
    await threadComposer.press("Enter");
    await expect(thread.locator(".message-images img")).toHaveCount(2);
    await expect(thread.locator(".message.agent", { hasText: "Saw thread image" })).toBeVisible();
    await expect(thread.locator(".room-thread-turn", { hasText: "Saw thread image" }).locator(".message-images img")).toHaveCount(1);

    await page.reload();
    await expect(page.getByRole("heading", { name: "# Studio" })).toBeVisible();
    await expect(roomMessageImages(page)).toHaveCount(2);
    await expect
      .poll(() => roomMessageImages(page).first().evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0))
      .toBe(true);
  });

  await test.step("an invited person in another Mirador sees room images and can paste an image back", async () => {
    const invite = await inviteIntoRoom(page, "Studio", { role: "Member" });
    const visitor = await browser.newPage();
    try {
      await signIn(visitor, visitors);
      await nameOwnProfile(visitor, "Dora");
      await addWorkspace(visitor, visitors.projectDir);
      const join = await joinRoom(visitor, invite);
      await expect(join).toHaveCount(0);

      const frame = visitor.frameLocator('iframe[title="Ann\'s machine"]');
      await expect(frame.getByRole("heading", { name: "# Studio" })).toBeVisible();
      await expect(roomMessageImages(frame)).toHaveCount(2);
      await expect
        .poll(() => roomMessageImages(frame).first().evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0))
        .toBe(true);

      const visitorComposer = roomComposer(frame);
      await pastePng(visitorComposer, { color: "#e6a23c", name: "from-dora.png" });
      await expect(frame.locator(".room-composer .pasted-images .thumbnail")).toHaveCount(1);
      await visitorComposer.pressSequentially("Dora's screenshot");
      await visitorComposer.press("Enter");

      await expect(roomMessageImages(frame)).toHaveCount(3);
      await expect(roomMessageImages(page)).toHaveCount(3);
      await expect
        .poll(() => roomMessageImages(page).nth(2).evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0))
        .toBe(true);
    } finally {
      await visitor.close();
    }
  });

  await test.step("pasting a PNG in formatted message box mode and dropping an image file both attach and send", async () => {
    await page.evaluate(() => localStorage.setItem("mirador-message-box", "formatted"));
    await page.reload();
    await expect(page.getByRole("heading", { name: "# Studio" })).toBeVisible();

    const formattedComposer = roomComposer(page);
    await pastePng(formattedComposer, { color: "#409eff", name: "formatted.png" });
    await expect(page.locator(".room-composer .pasted-images .thumbnail")).toHaveCount(1);
    await expect(formattedComposer).toContainText("[Image #1]");
    await formattedComposer.press("Enter");
    await expect(roomMessageImages(page)).toHaveCount(4);

    // Drag and drop a PNG onto the composer.
    await page.locator(".room-composer .composer").evaluate(async (element) => {
      const canvas = document.createElement("canvas");
      canvas.width = 24;
      canvas.height = 24;
      canvas.getContext("2d")!.fillRect(0, 0, 24, 24);
      const blob = await new Promise<Blob>((resolve) => canvas.toBlob((built) => resolve(built!), "image/png"));
      const transfer = new DataTransfer();
      transfer.items.add(new File([blob], "dropped.png", { type: "image/png" }));
      element.dispatchEvent(new DragEvent("drop", { dataTransfer: transfer, bubbles: true, cancelable: true }));
    });
    await expect(page.locator(".room-composer .pasted-images .thumbnail")).toHaveCount(1);
    await page.locator(".room-composer button.primary").click();
    await expect(roomMessageImages(page)).toHaveCount(5);
  });

  await test.step("what was written, tagged and pasted in the room's message box waits there while you are in another room, then goes out whole", async () => {
    await page.evaluate(() => localStorage.removeItem("mirador-message-box"));
    await page.reload();
    await expect(page.getByRole("heading", { name: "# Studio" })).toBeVisible();
    const composer = roomComposer(page);
    const thumbnails = page.locator(".room-composer .pasted-images .thumbnail");
    await composer.pressSequentially("@Bu");
    await page.getByRole("listbox", { name: "Agents and people of the room" }).getByRole("option", { name: "@Builder" }).click();
    await pastePng(composer, { color: "#5bd6d6" });
    await expect(thumbnails).toHaveCount(1);
    await composer.pressSequentially("SAY Kept while away");

    await createRoom(page, "Lobby", ["Builder"]);
    await expect(page.getByRole("textbox", { name: "Write in Lobby, @ tags an agent…" })).toHaveValue("");
    await roomCard(page, "Studio").click();
    await expect(page.getByRole("heading", { name: "# Studio" })).toBeVisible();
    await expect(composer).toHaveValue(/^@Builder \[Image #1\] *SAY Kept while away$/);
    await expect(thumbnails).toHaveCount(1);

    await composer.press("Enter");
    await expect(page.locator(".room-timeline .room-thread-summary", { hasText: "Kept while away" })).toBeVisible();
    await expect(roomMessageImages(page)).toHaveCount(6);

    await roomCard(page, "Lobby").click();
    await expect(page.getByRole("heading", { name: "# Lobby" })).toBeVisible();
    await roomCard(page, "Studio").click();
    await expect(page.getByRole("heading", { name: "# Studio" })).toBeVisible();
    await expect(composer).toHaveValue("");
    await expect(thumbnails).toHaveCount(0);
  });

  await test.step("an image still uploading as you leave the room joins the message box it waits in, also when you come back before it is up", async () => {
    const composer = roomComposer(page);
    const thumbnails = page.locator(".room-composer .pasted-images .thumbnail");
    const uploadingChips = page.locator(".room-composer .pasted-images .uploading");
    const sendButton = page.locator(".room-composer button.primary");
    const uploads = await holdRoomImageUploads(page);
    const goTo = async (room: string) => {
      await roomCard(page, room).click();
      await expect(page.getByRole("heading", { name: `# ${room}` })).toBeVisible();
    };

    await pastePng(composer, { color: "#d6c25b" });
    await expect(uploadingChips).toHaveCount(1);
    await goTo("Lobby");
    await uploads.letOneThrough();
    await goTo("Studio");
    await expect(thumbnails).toHaveCount(1);
    await expect(composer).toHaveValue(/^\[Image #1\] *$/);

    // Coming back mid-upload shows the uploading chip, holds Send, and gives a new paste the next number.
    await pastePng(composer, { color: "#5bd6a0" });
    await expect(composer).toHaveValue(/\[Image #2\]/);
    await goTo("Lobby");
    await goTo("Studio");
    await expect(thumbnails).toHaveCount(1);
    await expect(uploadingChips).toHaveCount(1);
    await expect(uploadingChips.first()).toContainText("[Image #2]");
    await expect(sendButton).toBeDisabled();

    await pastePng(composer, { color: "#6a5bd6" });
    await expect(composer).toHaveValue(/\[Image #3\]/);
    await expect(uploadingChips).toHaveCount(2);

    await uploads.letOneThrough();
    await uploads.letOneThrough();
    await expect(uploadingChips).toHaveCount(0);
    await expect(thumbnails).toHaveCount(3);
    await expect(sendButton).toBeEnabled();

    await composer.press("Enter");
    await expect(roomMessageImages(page)).toHaveCount(9);
    await expect(composer).toHaveValue("");

    // Emptying the draft after reopening mid-upload discards the late image when its upload finishes.
    const beforeDiscard = storedRoomImages();
    await pastePng(composer, { color: "#d65b9c" });
    await expect(uploadingChips).toHaveCount(1);
    await goTo("Lobby");
    await goTo("Studio");
    await expect(uploadingChips).toHaveCount(1);
    await composer.fill("");
    await uploads.letOneThrough();
    await expect(uploadingChips).toHaveCount(0);
    await expect(thumbnails).toHaveCount(0);
    await expect.poll(storedRoomImages).toEqual(beforeDiscard);

    // A late upload error that arrives while away removes the placeholder and surfaces when returning.
    await pastePng(composer, { color: "#d68c5b" });
    await expect(composer).toHaveValue(/^\[Image #1\] *$/);
    await goTo("Lobby");
    await uploads.failOne(500, "upload broke");
    await goTo("Studio");
    await expect(composer).toHaveValue("");
    await expect(page.locator(".room-composer .composer-problem")).toContainText("upload broke");

    await page.unroute(ROOM_IMAGE_UPLOADS);
  });
});

const ROOM_IMAGE_UPLOADS = "**/rooms/*/images";

/** Holds each room image upload back until let through or failed, as a room reached peer to peer can be slow to take one. */
async function holdRoomImageUploads(page: Page) {
  const held: ((action: "continue" | { status: number; body: string }) => void)[] = [];
  await page.route(ROOM_IMAGE_UPLOADS, async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    const action = await new Promise<"continue" | { status: number; body: string }>((resolve) => held.push(resolve));
    if (action === "continue") return route.fallback();
    await route.fulfill({ status: action.status, contentType: "text/plain", body: action.body });
  });
  return {
    async letOneThrough() {
      await expect.poll(() => held.length).toBeGreaterThanOrEqual(1);
      const uploaded = page.waitForResponse((response) => response.request().method() === "POST" && /\/rooms\/[^/]+\/images$/.test(new URL(response.url()).pathname));
      held.shift()!("continue");
      await uploaded;
    },
    async failOne(status: number, body: string) {
      await expect.poll(() => held.length).toBeGreaterThanOrEqual(1);
      const failed = page.waitForResponse((response) => response.request().method() === "POST" && /\/rooms\/[^/]+\/images$/.test(new URL(response.url()).pathname));
      held.shift()!({ status, body });
      await failed;
    },
  };
}
