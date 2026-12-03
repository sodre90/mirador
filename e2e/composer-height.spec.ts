import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { FakeClaudeApi, subscriptionEnvironment } from "./fake-claude-api.ts";
import { addWorkspace, createProfile, createRoom, openSettings, signIn, signInWithWorkspace, startConversation } from "./helpers.ts";
import { TestHost, writeBunProgram } from "./test-host.ts";

const host = new TestHost({ fakePrograms: true });
const api = new FakeClaudeApi();
const PROFILE = "fake subscription";
const ROOM_AGENT = "room-agent";

test.beforeAll(async () => {
  api.limited = false;
  await api.start();
  const promptsFile = join(host.root, "prompts");
  writeBunProgram(host.fakeProgramsDir, "opencode", join(import.meta.dirname, "fake-acp-agent.ts"), { FAKE_ACP_PROMPTS: promptsFile });
  writeFileSync(promptsFile, "");
  await host.start();
});
test.afterAll(async () => {
  await host.stop();
  await host.cleanUp();
  api.stop();
});

const messageBox = (page: Page) => page.locator(".composer:visible textarea");
const heightOf = (locator: Locator) => locator.evaluate((element) => element.getBoundingClientRect().height);
const paneHeight = (page: Page) => page.locator(".composer-area:visible").first().evaluate((element) => element.parentElement!.clientHeight);

async function dragGripUp(page: Page, grip: Locator, by: number) {
  const box = (await grip.boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y - by, { steps: 5 });
  await page.mouse.up();
}

const expectNear = (actual: number, expected: number) => expect(Math.abs(actual - expected)).toBeLessThan(3);

test("the message box is dragged taller or smaller by its top edge, still grows with longer text, keeps its height in every conversation and after a reload, and fits its text again on double-click", async ({ page }) => {
  await signIn(page, host);
  await addWorkspace(page, host.projectDir);
  const profiles = await createProfile(page, PROFILE, subscriptionEnvironment(api));
  await profiles.getByRole("button", { name: "Close" }).click();
  await page.getByLabel("Agent", { exact: true }).selectOption({ label: `${PROFILE} · Claude Code` });
  await startConversation(page);
  const grip = page.getByRole("separator", { name: "Message box height" });
  const fitted = await heightOf(messageBox(page));

  await dragGripUp(page, grip, 80);
  expectNear(await heightOf(messageBox(page)), fitted + 80);
  await dragGripUp(page, grip, -30);
  const dragged = await heightOf(messageBox(page));
  expectNear(dragged, fitted + 50);

  await messageBox(page).fill(Array.from({ length: 30 }, (_, line) => `line ${line}`).join("\n"));
  expect(await heightOf(messageBox(page))).toBeGreaterThan(dragged + 50);
  await messageBox(page).fill("");
  expectNear(await heightOf(messageBox(page)), dragged);

  await page.reload();
  await expect(messageBox(page)).toBeVisible();
  expectNear(await heightOf(messageBox(page)), dragged);
  await startConversation(page);
  expectNear(await heightOf(messageBox(page)), dragged);

  await dragGripUp(page, grip, 2000);
  expectNear(await heightOf(page.locator(".composer-area:visible")), (await paneHeight(page)) * 0.7);

  await grip.dblclick();
  expectNear(await heightOf(messageBox(page)), fitted);
});

test("a room's message box and its thread's can be dragged taller or smaller in both plain and formatted modes, sharing height and resetting on double-click", async ({ page }) => {
  await signInWithWorkspace(page, host);
  const profiles = await createProfile(page, ROOM_AGENT, "", "", "opencode");
  await profiles.getByRole("button", { name: "Close" }).click();
  await createRoom(page, "Workshop", [ROOM_AGENT]);

  const roomPane = page.locator(".main-chat:visible");
  const roomBox = roomPane.getByRole("textbox", { name: "Write in Workshop, @ tags an agent…" });
  const roomGrip = roomPane.getByRole("separator", { name: "Message box height" });

  await roomBox.click();
  await page.keyboard.type("@room");
  await expect(page.getByRole("listbox", { name: "Agents and people of the room" }).getByRole("option", { name: `@${ROOM_AGENT}` })).toBeVisible();
  await page.keyboard.press("Enter");
  await page.keyboard.type("SAY Ready");
  await page.keyboard.press("Enter");
  const entry = page.locator(".room-timeline:visible .room-entry").last();
  await expect(entry.locator(".room-thread-summary")).toContainText("Ready");
  await entry.locator(".room-thread-summary-main").click();

  const thread = page.getByRole("complementary", { name: `Thread of ${ROOM_AGENT}` });
  const threadBox = thread.getByRole("textbox", { name: `Reply in thread — tag @${ROOM_AGENT} to ask it…` });
  const threadGrip = thread.getByRole("separator", { name: "Message box height" });

  await test.step("plain text boxes in the room and its thread resize together and grow with longer text", async () => {
    const fittedRoom = await heightOf(roomBox);
    const fittedThread = await heightOf(threadBox);

    await dragGripUp(page, roomGrip, 80);
    const draggedRoom = await heightOf(roomBox);
    expectNear(draggedRoom, fittedRoom + 80);
    expectNear(await heightOf(threadBox), draggedRoom);

    await roomBox.fill(Array.from({ length: 30 }, (_, line) => `line ${line}`).join("\n"));
    expect(await heightOf(roomBox)).toBeGreaterThan(draggedRoom + 50);
    await roomBox.fill("");
    expectNear(await heightOf(roomBox), draggedRoom);

    await dragGripUp(page, threadGrip, -30);
    const smaller = await heightOf(threadBox);
    expectNear(smaller, draggedRoom - 30);
    expectNear(await heightOf(roomBox), smaller);

    await threadGrip.dblclick();
    expectNear(await heightOf(roomBox), fittedRoom);
    expectNear(await heightOf(threadBox), fittedThread);
  });

  await test.step("formatted boxes in the room and its thread resize together, grow with lines, and reset on double-click", async () => {
    const settings = await openSettings(page, "Conversations");
    await settings.getByLabel("Box").selectOption({ label: "Formats as you type" });
    await settings.getByRole("button", { name: "Close" }).click();

    await expect(roomPane.locator(".formatted-box")).toBeVisible();
    await expect(thread.locator(".formatted-box")).toBeVisible();
    const fittedRoom = await heightOf(roomBox);

    await dragGripUp(page, roomGrip, 70);
    const dragged = await heightOf(roomBox);
    expectNear(dragged, fittedRoom + 70);
    expectNear(await heightOf(threadBox), dragged);

    await roomBox.click();
    for (let line = 1; line <= 10; line++) {
      await page.keyboard.type(`line ${line}`);
      if (line < 10) await page.keyboard.press("Shift+Enter");
    }
    expect(await heightOf(roomBox)).toBeGreaterThan(dragged + 50);
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.press("Backspace");
    expectNear(await heightOf(roomBox), dragged);

    await dragGripUp(page, threadGrip, 40);
    expectNear(await heightOf(threadBox), dragged + 40);
    expectNear(await heightOf(roomBox), dragged + 40);

    await roomGrip.dblclick();
    expectNear(await heightOf(roomBox), fittedRoom);
    expectNear(await heightOf(threadBox), fittedRoom);
  });

  await test.step("with the thread stacked under the room in a narrow pane, each message area stays within its own pane and leaves room above it, however tall it was dragged", async () => {
    await dragGripUp(page, roomGrip, 2000);
    await page.setViewportSize({ width: 960, height: 1000 });
    await expect(page.locator(".conversation-with-side.stacked:visible")).toBeVisible();
    await expectMessageAreaLeavesRoomIn(roomPane);
    await expectMessageAreaLeavesRoomIn(thread);

    await dragGripUp(page, roomGrip, 2000);
    await expectMessageAreaLeavesRoomIn(roomPane);
    await expectMessageAreaLeavesRoomIn(thread);

    await roomGrip.dblclick();
    await page.setViewportSize({ width: 1600, height: 1000 });
  });
});

async function expectMessageAreaLeavesRoomIn(pane: Locator) {
  const paneBox = (await pane.boundingBox())!;
  const areaBox = (await pane.locator(".composer-area").boundingBox())!;
  expect(areaBox.y + areaBox.height, "the message area ends inside its pane").toBeLessThanOrEqual(paneBox.y + paneBox.height + 1);
  expect(areaBox.height, "the pane keeps 30% for what is above the message area").toBeLessThanOrEqual(paneBox.height * 0.7 + 2);
}
