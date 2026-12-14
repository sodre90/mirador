import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type FrameLocator, type Page } from "@playwright/test";
import {
  addWorkspace,
  createProfile,
  createRoom,
  currentMatch,
  inviteIntoRoom,
  joinRoom,
  nameMachine,
  nameOwnProfile,
  primaryModifier,
  reachedAtOwnPort,
  roomCard,
  signIn,
  untilFramePainted,
} from "./helpers.ts";
import { TestHost, writeBunProgram } from "./test-host.ts";

const owners = new TestHost({ fakePrograms: true, environment: reachedAtOwnPort });
const visitors = new TestHost();
const builderPrompts = () => join(owners.root, "builder-prompts");

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  writeBunProgram(owners.fakeProgramsDir, "opencode", join(import.meta.dirname, "fake-acp-agent.ts"));
  writeFileSync(builderPrompts(), "");
  await Promise.all([owners.start(), visitors.start()]);
});
test.afterAll(async () => {
  await Promise.all([owners.stop(), visitors.stop()]);
  await Promise.all([owners.cleanUp(), visitors.cleanUp()]);
});

const roomComposer = (scope: Page | FrameLocator, roomName: string) => scope.getByRole("textbox", { name: `Write in ${roomName}, @ tags an agent…` });
const roomEntries = (scope: Page | FrameLocator) => scope.locator(".room-timeline .room-entry");
const builderThread = (page: Page) => page.getByRole("complementary", { name: "Thread of Builder" });
const humanThread = (page: Page) => page.getByRole("complementary", { name: "Thread" });

async function writeInRoom(scope: Page | FrameLocator, roomName: string, text: string) {
  await roomComposer(scope, roomName).fill(text);
  await roomComposer(scope, roomName).press("Enter");
}

async function tagBuilder(page: Page, roomName: string, rest: string) {
  await roomComposer(page, roomName).fill("@Bu");
  await page.getByRole("listbox", { name: "Agents and people of the room" }).getByRole("option", { name: "@Builder" }).click();
  await roomComposer(page, roomName).pressSequentially(rest);
  await roomComposer(page, roomName).press("Enter");
}

test("Cmd+F finds text in a room across main messages, agent and human threads, room canvas pages, and invited rooms", async ({ page, browser }) => {
  await signIn(page, owners);
  await nameOwnProfile(page, "Ann");
  await nameMachine(page, "Ann's machine");
  await addWorkspace(page, owners.projectDir);
  const profiles = await createProfile(page, "Builder", `OPENCODE_FAKE_ACP_PROMPTS=${builderPrompts()}`, "", "opencode");
  await profiles.getByRole("button", { name: "Close" }).click();
  await createRoom(page, "Launch", ["Builder"]);

  await writeInRoom(page, "Launch", "Where is the Needle?");
  await expect(roomEntries(page)).toHaveCount(1);

  await test.step("seed human thread, agent thread with follow-up, and newer room message", async () => {
    await roomEntries(page).first().hover();
    await roomEntries(page).first().getByRole("button", { name: "Reply in thread" }).click();
    const humanComposer = humanThread(page).getByRole("textbox", { name: /Reply in thread/ });
    await humanComposer.fill("Human thread needle");
    await humanComposer.press("Enter");
    await expect(humanThread(page)).toContainText("Human thread needle");
    await humanThread(page).getByRole("button", { name: "Close thread" }).click();
    await expect(humanThread(page)).toHaveCount(0);

    await tagBuilder(page, "Launch", "SAY Found the **needle** and another needle");
    const promptEntry = roomEntries(page).filter({ hasText: "@Builder SAY" });
    await expect(promptEntry.locator(".room-thread-summary")).toContainText("Found the **needle**");

    await promptEntry.locator(".room-thread-summary-main").click();
    await expect(builderThread(page).locator(".message.agent")).toHaveText(["Found the needle and another needle"]);
    const followUp = builderThread(page).getByRole("textbox", { name: "Reply in thread — tag @Builder to ask it…" });
    await followUp.fill("Follow-up needle note");
    await followUp.press("Enter");
    await expect(builderThread(page)).toContainText("Follow-up needle note");
    await builderThread(page).getByRole("button", { name: "Close thread" }).click();
    await expect(builderThread(page)).toHaveCount(0);

    await writeInRoom(page, "Launch", "Last needle in the room");
    await expect(roomEntries(page)).toHaveCount(3);
  });

  const mod = await primaryModifier(page);
  const bar = page.getByRole("search");
  const input = bar.getByLabel("Find in this room");
  const tally = bar.locator(".find-tally");

  await test.step("Cmd+F opens the room find bar and counts matches across the main timeline and closed threads without double-counting summaries", async () => {
    await page.keyboard.press(`${mod}+KeyF`);
    await expect(input).toBeFocused();
    await input.fill("needle");
    // 1: "Where is the Needle?" (room)
    // 2: "Human thread needle" (human thread)
    // 3, 4: "@Builder SAY Found the **needle** and another needle" (room)
    // 5, 6: "Found the needle and another needle" (agent thread)
    // 7: "Follow-up needle note" (agent thread)
    // 8: "Last needle in the room" (room)
    await expect(tally).toHaveText("8 of 8");
    expect(await currentMatch(page)).toMatchObject({ text: "needle", entry: expect.stringContaining("Last needle in the room"), inView: true });
  });

  await test.step("Enter steps older, opening the agent thread and human thread as needed, and wraps around", async () => {
    await input.press("Enter");
    await expect(builderThread(page)).toBeVisible();
    await expect(tally).toHaveText("7 of 8");
    expect(await currentMatch(page)).toMatchObject({ text: "needle", entry: expect.stringContaining("Follow-up needle note"), inView: true });

    await input.press("Enter");
    await expect(tally).toHaveText("6 of 8");
    expect(await currentMatch(page)).toMatchObject({ text: "needle", entry: expect.stringContaining("Found the needle and another needle"), inView: true });

    await input.press("Enter");
    await expect(tally).toHaveText("5 of 8");

    await input.press("Enter");
    await expect(tally).toHaveText("4 of 8");
    await input.press("Enter");
    await expect(tally).toHaveText("3 of 8");

    await input.press("Enter");
    await expect(humanThread(page)).toBeVisible();
    await expect(tally).toHaveText("2 of 8");
    expect(await currentMatch(page)).toMatchObject({ text: "needle", entry: expect.stringContaining("Human thread needle"), inView: true });

    await input.press("Enter");
    await expect(tally).toHaveText("1 of 8");
    expect(await currentMatch(page)).toMatchObject({ text: "Needle", entry: expect.stringContaining("Where is the Needle?"), inView: true });

    await input.press("Enter");
    await expect(tally).toHaveText("8 of 8");
    await input.press("Shift+Enter");
    await expect(tally).toHaveText("1 of 8");
  });

  await test.step("closing a thread manually while Find is open does not immediately reopen it, until stepping again", async () => {
    await input.press("Shift+Enter");
    await expect(humanThread(page)).toBeVisible();
    await expect(tally).toHaveText("2 of 8");
    await humanThread(page).getByRole("button", { name: "Close thread" }).click();
    await expect(humanThread(page)).toHaveCount(0);
    await expect(bar).toBeVisible();
    await input.focus();
    await input.press("Shift+Enter");
    await expect(tally).toHaveText("3 of 8");
  });

  await test.step("Match case filters room and thread matches, and Cmd+F again selects the query", async () => {
    const matchCase = bar.getByRole("button", { name: "Match case" });
    await matchCase.click();
    await expect(matchCase).toHaveAttribute("aria-pressed", "true");
    await expect(tally).toHaveText("7 of 7");

    await input.fill("Needle");
    await expect(tally).toHaveText("1 of 1");
    expect(await currentMatch(page)).toMatchObject({ text: "Needle", entry: expect.stringContaining("Where is the Needle?"), inView: true });

    await page.keyboard.press(`${mod}+KeyF`);
    expect(await input.evaluate((field: HTMLInputElement) => field.value.slice(field.selectionStart ?? 0, field.selectionEnd ?? 0))).toBe("Needle");

    await matchCase.click();
    await input.fill("no such match anywhere");
    await expect(tally).toHaveText("No matches");
  });

  await test.step("Esc closes the bar, clears highlights, and focuses the room composer; header Find button reopens it", async () => {
    await input.press("Escape");
    await expect(bar).toHaveCount(0);
    expect(await currentMatch(page)).toBeNull();
    await expect(roomComposer(page, "Launch")).toBeFocused();

    await page.locator(".room-header").getByRole("button", { name: "Find" }).click();
    await expect(input).toBeFocused();
    await expect(input).toHaveValue("");
    await input.press("Escape");
    await expect(bar).toHaveCount(0);
  });

  await test.step("sharing a thread reply into the room counts it once rather than twice, and open-thread tool titles are found too", async () => {
    await page.locator(".room-header").getByRole("button", { name: "Find" }).click();
    await input.fill("needle");
    await expect(tally).toHaveText("8 of 8");
    await input.press("Enter");
    await expect(builderThread(page)).toBeVisible();
    await builderThread(page).locator(".room-thread-share-row").getByRole("button", { name: "Share to room" }).click();
    await expect(roomEntries(page).filter({ hasText: "Shared from thread" }).filter({ hasText: "Found the needle and another needle" })).toBeVisible();
    await expect(tally).toHaveText("7 of 8");
    await input.focus();
    await input.press("Enter");
    await expect(tally).toHaveText("6 of 8");
    expect(await currentMatch(page)).toMatchObject({ text: "needle", entry: expect.stringContaining("Found the needle and another needle"), inView: true });

    await input.fill("Read the room");
    await expect(tally).toHaveText("1 of 1");
    expect(await currentMatch(page)).toMatchObject({ text: "Read the room", inView: true });

    await input.press("Escape");
    await expect(bar).toHaveCount(0);
    await builderThread(page).getByRole("button", { name: "Close thread" }).click();
  });

  await test.step("Cmd+F on a room's canvas page finds on the page rather than the room", async () => {
    await tagBuilder(page, "Launch", 'CANVAS show {"title":"Lighthouse","html":"<h1>Lighthouse log</h1><p>Harbour keeper watches the lamp.</p>"}');
    const canvasFrame = page.locator(".canvas-panel:visible .canvas-frame.show iframe");
    const canvasPage = canvasFrame.contentFrame();
    await expect(canvasPage.locator("h1")).toHaveText("Lighthouse log");
    await untilFramePainted(page, canvasFrame);

    await canvasPage.locator("h1").click();
    await page.keyboard.press(`${mod}+KeyF`);
    const pageFindBar = page.locator(".canvas-panel:visible .page-find");
    await expect(pageFindBar).toBeVisible();
    await expect(page.locator(".find-bar:visible")).toHaveCount(0);
    await pageFindBar.locator("input").fill("keeper");
    await expect(pageFindBar.locator(".find-tally")).toHaveText("1 of 1");
    await pageFindBar.locator("input").press("Escape");
    await expect(pageFindBar).toHaveCount(0);
  });

  await test.step("Cmd+F works on an invited room both when focus is in the outer Mirador window and inside the room frame", async () => {
    const invite = await inviteIntoRoom(page, "Launch");
    const visitor = await browser.newPage();
    try {
      await signIn(visitor, visitors);
      await nameOwnProfile(visitor, "Dora");
      await addWorkspace(visitor, visitors.projectDir);
      const join = await joinRoom(visitor, invite);
      await expect(join).toHaveCount(0);

      const frameElement = visitor.locator(".invited-room .machine-frame.shown");
      const frame = visitor.frameLocator(".invited-room .machine-frame.shown");
      await expect(frame.getByRole("heading", { name: "# Launch" })).toBeVisible();
      await expect(roomEntries(frame)).toHaveCount(5);
      await untilFramePainted(visitor, frameElement);

      // Focus stays in the outer Mirador (clicking the room card in the sidebar)
      await roomCard(visitor, "Launch").click();
      const visitorMod = await primaryModifier(visitor);
      await visitor.keyboard.press(`${visitorMod}+KeyF`);

      const visitorBar = frame.getByRole("search");
      const visitorInput = visitorBar.getByLabel("Find in this room");
      await expect(visitorBar).toBeVisible();
      await expect(visitorInput).toBeFocused();
      await visitorInput.fill("Last needle");
      await expect(visitorBar.locator(".find-tally")).toHaveText("1 of 1");

      // Cmd+F again while focused inside the invited room iframe re-selects the query
      await visitor.keyboard.press(`${visitorMod}+KeyF`);
      expect(await visitorInput.evaluate((field: HTMLInputElement) => field.value.slice(field.selectionStart ?? 0, field.selectionEnd ?? 0))).toBe("Last needle");

      await visitorInput.press("Escape");
      await expect(visitorBar).toHaveCount(0);
    } finally {
      await visitor.close();
    }
  });
});
