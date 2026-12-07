import { expect, test, type Page } from "@playwright/test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { addWorkspace, chooseInSettings, createProfile, openSettings, primaryModifier, sendMessage, signIn } from "./helpers.ts";
import { TestHost, writeBunProgram } from "./test-host.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const host = new TestHost({ fakePrograms: true });
const agentLog = () => join(host.root, "agent.log");
const agentLogLines = () => (existsSync(agentLog()) ? readFileSync(agentLog(), "utf8").split("\n").filter(Boolean) : []);

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  // An opencode that closes and resumes sessions, logging each, so putting a conversation away can free its session.
  writeBunProgram(host.fakeProgramsDir, "opencode", join(import.meta.dirname, "fake-acp-agent.ts"), {
    FAKE_ACP_PROMPTS: join(host.root, "prompts"),
    FAKE_ACP_RESUMES: "1",
    FAKE_ACP_LOG: agentLog(),
  });
  await host.start();
});
test.afterAll(async () => {
  await host.stop();
  await host.cleanUp();
});

async function startFakeConversation(page: Page) {
  const previousUrl = page.url();
  await page.getByRole("button", { name: "+ New conversation" }).click();
  await expect(page).not.toHaveURL(previousUrl);
  await expect(page.locator(".chat-header:visible .badge")).toHaveText("idle", { timeout: 30_000 });
  return page.url().match(/#\/c\/(.+)$/)![1]!;
}

async function typeInComposer(page: Page, text: string) {
  const composer = page.locator(".composer:visible textarea");
  await composer.fill(text);
  return composer;
}

test("a conversation can be put away or kept with a reminder, and comes back at its time", async ({ page }) => {
  await signIn(page, host);
  await addWorkspace(page, host.projectDir);
  const profiles = await createProfile(page, "fake turns", "", "", "opencode");
  await profiles.getByRole("button", { name: "Close" }).click();
  await page.getByLabel("Agent", { exact: true }).selectOption({ label: "fake turns · opencode" });
  const first = await startFakeConversation(page);
  const second = await startFakeConversation(page);
  const third = await startFakeConversation(page);
  const listed = page.locator(".workspace > ul > li");
  const row = (conversationId: string) => page.locator(`.workspace > ul > li[data-reorder-id="${conversationId}"]`);
  const laterGroup = page.locator(".later-group");
  const picker = page.getByRole("dialog", { name: "Remind me about this conversation" });
  const toast = page.locator(".reminder-toast");
  const banner = page.locator(".reminder-banner:visible");
  const calendar = picker.getByRole("group", { name: "Date and time" });
  const dayName = (date: Date) => new Intl.DateTimeFormat("en-US", { dateStyle: "full" }).format(date);
  const modifier = await primaryModifier(page);
  let agentLogLinesBeforePuttingFirstAway = 0;

  await test.step("⌘⇧L then Enter puts the open conversation away until tomorrow morning, and the toast takes it back", async () => {
    await page.keyboard.press(`${modifier}+Shift+KeyL`);
    await expect(picker).toBeVisible();
    await expect(picker.getByRole("option", { name: /Tomorrow morning/ })).toHaveAttribute("aria-selected", "true");
    await expect(picker.getByRole("radio", { name: "Put away" })).toHaveAttribute("aria-checked", "true");
    await page.keyboard.press("Enter");
    await expect(picker).toHaveCount(0);
    await expect(toast).toContainText(/Put away until (tomorrow|today) 0?9:00/);
    await expect(row(third)).toHaveCount(0);
    await expect(laterGroup.getByRole("button", { name: "Later · 1" })).toBeVisible();
    await expect(page).not.toHaveURL(new RegExp(`#/c/${third}$`));
    await toast.getByRole("button", { name: "Undo" }).click();
    await expect(row(third)).toBeVisible();
    await expect(laterGroup).toHaveCount(0);
    await expect(page).toHaveURL(new RegExp(`#/c/${third}$`));
  });

  await test.step("a reminder kept in the list shows as a chip and a banner with its note, until removed", async () => {
    await page.locator(".chat-header:visible .remind-conversation").click();
    await picker.getByLabel("When").fill("in 2 hours check CI");
    await expect(picker.locator(".reminder-preview")).toContainText("→");
    await picker.getByRole("radio", { name: "Keep in list" }).click();
    await picker.getByRole("button", { name: "Set reminder" }).click();
    await expect(toast).toContainText("Reminder set for");
    await expect(row(third).locator(".reminder-chip")).toContainText("⏰");
    await expect(banner).toContainText("Reminder for");
    await expect(banner).toContainText("“check CI”");
    await banner.getByRole("button", { name: "Remove reminder" }).click();
    await expect(row(third).locator(".reminder-chip")).toHaveCount(0);
    await expect(banner).toHaveCount(0);
  });

  await test.step("a day and time picked on the calendar set the reminder, taking over the typed one, and the picker grows with the text size", async () => {
    const openCalendarFromTheKeyboard = async () => {
      await page.locator(".chat-header:visible .remind-conversation").click();
      const options = await picker.getByRole("option").count();
      for (let press = 0; press < options; press++) await page.keyboard.press("ArrowDown");
      await expect(picker.getByRole("option", { name: "Pick a date and time…" })).toHaveAttribute("aria-selected", "true");
      await page.keyboard.press("Enter");
      await expect(calendar.getByRole("button", { pressed: true })).toBeFocused();
    };
    const dayFontSize = () => calendar.getByRole("button", { pressed: true }).evaluate((day) => parseFloat(getComputedStyle(day).fontSize));

    await openCalendarFromTheKeyboard();
    const fontSizeAtFullSize = await dayFontSize();
    const widthAtFullSize = (await picker.boundingBox())!.width;
    await page.keyboard.press("Escape");
    await chooseInSettings(page, "Text size", "200%");
    await page.locator(".chat-header:visible .remind-conversation").click();
    await picker.getByLabel("When").fill("3h check CI");
    await picker.getByRole("option", { name: "Pick a date and time…" }).click();
    await expect(picker.getByLabel("When")).toHaveValue("");
    await expect(picker.getByLabel("Note to self (optional)")).toHaveValue("check CI");
    await expect(calendar.getByRole("button", { pressed: true })).toBeFocused();
    expect(await dayFontSize()).toBeCloseTo(fontSizeAtFullSize * 2, 0);
    expect((await picker.boundingBox())!.width).toBeGreaterThan(widthAtFullSize * 1.8);

    const now = new Date();
    const fifteenth = new Date(now.getFullYear(), now.getMonth() + 1, 15);
    const sixteenth = new Date(now.getFullYear(), now.getMonth() + 1, 16);
    const previousMonth = calendar.getByRole("button", { name: "Previous month" });
    // Three hours from now is next month late on a month's last day.
    if (await previousMonth.isEnabled()) await previousMonth.click();
    await expect(previousMonth).toBeDisabled();

    const today = calendar.getByRole("button", { name: dayName(now) });
    await today.click();
    await today.press("ArrowLeft");
    await expect(today).toHaveAttribute("aria-pressed", "true");
    await calendar.getByLabel("Time").fill("00:00");
    await expect(calendar.getByLabel("Time")).toBeFocused();
    await expect(picker.locator(".reminder-preview")).toHaveText("That time has passed. Pick a later one.");
    await expect(picker.getByRole("button", { name: "Set reminder" })).toBeDisabled();

    await calendar.getByRole("button", { name: "Next month" }).press("Enter");
    await expect(calendar).toContainText(new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric" }).format(fifteenth));
    await calendar.getByRole("button", { name: dayName(fifteenth) }).click();
    await calendar.getByRole("button", { pressed: true }).press("ArrowRight");
    await expect(calendar.getByRole("button", { pressed: true })).toHaveAccessibleName(dayName(sixteenth));
    await expect(calendar.getByRole("button", { pressed: true })).toBeFocused();
    await picker.getByRole("radio", { name: "Keep in list" }).click();
    await calendar.getByLabel("Time").fill("16:45");
    await calendar.getByLabel("Time").press("Enter");
    await expect(picker).toHaveCount(0);
    await expect(banner).toContainText(sixteenth.toLocaleDateString("en-US", { weekday: "short", day: "numeric", month: "short" }));
    await expect(banner).toContainText(/16:45|4:45/);
    await expect(banner).toContainText("“check CI”");
    await banner.getByRole("button", { name: "Remove reminder" }).click();
    await expect(banner).toHaveCount(0);
    await chooseInSettings(page, "Text size", "100%");
  });

  await test.step("/later with a time puts the conversation away from the message box, and it stays away after a reload", async () => {
    await row(first).click();
    await sendMessage(page, "first steps");
    await expect(page.locator(".chat-header:visible .badge")).toHaveText("idle");
    await typeInComposer(page, "/later 0.1m pick up the e2e");
    await expect(page.locator(".reminder-command-preview:visible")).toContainText("Put away →");
    agentLogLinesBeforePuttingFirstAway = agentLogLines().length;
    await page.locator(".composer:visible textarea").press("Enter");
    await expect(row(first)).toHaveCount(0);
    await laterGroup.getByRole("button", { name: "Later · 1" }).click();
    await expect(laterGroup.locator("li")).toHaveCount(1);
  });

  await test.step("at its time it comes back at the top, marked unread, with the note in a banner until dismissed", async () => {
    await expect(listed.first()).toHaveAttribute("data-reorder-id", first, { timeout: 20_000 });
    await expect(laterGroup).toHaveCount(0);
    await expect(row(first).locator(".waiting-pill")).toHaveText("Unread");
    await row(first).click();
    await expect(banner).toContainText("You asked to come back to this at");
    await expect(banner).toContainText("“pick up the e2e”");
    await banner.getByRole("button", { name: "Dismiss" }).click();
    await expect(banner).toHaveCount(0);
  });

  await test.step("its agent session was let go of while it waited, and the next message picks the same session up again", async () => {
    const closedOnceAway = agentLogLines()
      .slice(agentLogLinesBeforePuttingFirstAway)
      .find((line) => line.startsWith("agent closed "))
      ?.split(" ")
      .at(-1);
    expect(closedOnceAway, agentLogLines().join("\n")).toBeTruthy();
    await sendMessage(page, "picking it up");
    await expect.poll(agentLogLines).toContain(`agent resumed ${closedOnceAway}`);
    await expect(page.locator(".timeline:visible .message.user")).toHaveCount(2);
  });

  await test.step("/later without a time opens the picker with what was typed, and the reminder goes once you write again", async () => {
    await row(second).click();
    await typeInComposer(page, "/remind soon");
    await page.locator(".composer:visible textarea").press("Enter");
    await expect(picker).toBeVisible();
    await expect(picker.getByLabel("When")).toHaveValue("soon");
    await expect(picker.locator(".reminder-preview")).toContainText("isn't a time ahead");
    await expect(picker.getByRole("radio", { name: "Keep in list" })).toHaveAttribute("aria-checked", "true");
    await picker.getByLabel("When").fill("3h");
    await page.keyboard.press("Enter");
    await expect(row(second).locator(".reminder-chip")).toBeVisible();
    await sendMessage(page, "back to work");
    await expect(row(second).locator(".reminder-chip")).toHaveCount(0);
  });

  await test.step("the palette lists pending reminders and sets one for the open conversation", async () => {
    await row(third).click();
    await page.keyboard.press(`${modifier}+KeyK`);
    const palette = page.getByLabel("Search conversations and actions");
    await palette.fill("remind me");
    await palette.press("Enter");
    await expect(picker.getByRole("radio", { name: "Keep in list" })).toHaveAttribute("aria-checked", "true");
    await picker.getByRole("radio", { name: "Put away" }).click();
    await picker.getByRole("option", { name: /Next week/ }).click();
    await expect(row(third)).toHaveCount(0);
    await page.keyboard.press(`${modifier}+KeyK`);
    await palette.fill("reminder:");
    await expect(page.getByRole("option", { name: /Reminder: New conversation/ })).toBeVisible();
    await page.keyboard.press("Escape");
  });

  await test.step("Settings move what morning means", async () => {
    const settings = await openSettings(page, "Conversations");
    await settings.getByLabel("Morning starts at").fill("07:30");
    await settings.getByRole("button", { name: "Close" }).click();
    await row(first).click();
    await page.keyboard.press(`${modifier}+Shift+KeyL`);
    await expect(picker.getByRole("option", { name: /Tomorrow morning/ })).toContainText(/0?7:30/);
    await page.keyboard.press("Escape");
    await expect(picker).toHaveCount(0);
  });

  await test.step("a reminder whose time went by before it came back opens the calendar on today, ready for the arrow keys", async () => {
    await page.locator(".chat-header:visible .remind-conversation").click();
    await picker.getByRole("radio", { name: "Keep in list" }).click();
    await picker.getByRole("option", { name: /Tomorrow morning/ }).click();
    await expect(banner).toContainText("Reminder for");
    const twoDaysOn = new Date(Date.now() + 2 * DAY_MS);
    await page.clock.setFixedTime(twoDaysOn);
    await page.locator(".chat-header:visible .remind-conversation").click();
    await picker.getByRole("option", { name: "Pick a date and time…" }).click();
    await expect(picker.locator(".reminder-preview")).toHaveText("That time has passed. Pick a later one.");
    await expect(calendar.getByRole("button", { name: dayName(twoDaysOn) })).toBeFocused();
    await page.keyboard.press("ArrowRight");
    const dayAfter = new Date(twoDaysOn.getFullYear(), twoDaysOn.getMonth(), twoDaysOn.getDate() + 1);
    await expect(calendar.getByRole("button", { pressed: true })).toHaveAccessibleName(dayName(dayAfter));
    await expect(calendar.getByRole("button", { pressed: true })).toBeFocused();
  });
});
