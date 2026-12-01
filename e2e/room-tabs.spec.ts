import { cpSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { addWorkspace, createProfile, createRoom, openRoomSettings, signIn } from "./helpers.ts";
import { TestHost, writeBunProgram } from "./test-host.ts";

test.describe.configure({ mode: "serial" });

const host = new TestHost({ fakePrograms: true });

test.beforeAll(async () => {
  cpSync(join(import.meta.dirname, "..", "tests", "fixtures", "room-tab-plugins", "pulse"), join(host.dataDir, "plugins", "pulse"), { recursive: true });
  writeBunProgram(host.fakeProgramsDir, "opencode", join(import.meta.dirname, "fake-acp-agent.ts"));
  await host.start();
});

test.afterAll(async () => {
  await host.stop();
  await host.cleanUp();
});

const pulseTabButton = (page: Page) => page.locator(".canvas-panel:visible button.workspace-tab-toggle", { hasText: "Pulse" });
const pulseFrame = (page: Page) => page.frameLocator(".canvas-panel:visible .canvas-frame.room-tab iframe");

async function letIntoLaunch(page: Page, person: string, role: "Approver" | "Member" | "Guest") {
  const dialog = await openRoomSettings(page, "Launch", "People");
  await dialog.getByRole("combobox", { name: "Add someone you let in before" }).selectOption({ label: person });
  await dialog.getByLabel(`Role of ${person}`).selectOption({ label: role });
  await expect(dialog.getByLabel(`Role of ${person}`)).toHaveValue(role.toLowerCase());
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(dialog).toBeHidden();
}

async function openLaunchAs(browser: Browser, cookie: ReturnType<TestHost["admitPerson"]>["cookie"]) {
  const context = await browser.newContext();
  await context.addCookies([cookie]);
  const page = await context.newPage();
  await page.goto(host.origin);
  await page.locator(".sidebar .rooms .room-card-name", { hasText: "Launch" }).click();
  await expect(page.getByRole("heading", { name: "# Launch" })).toBeVisible();
  return { context, page };
}

test("room plugin tab posts with badge, tracks roomAnswer, jumps to message, and enforces owner/approver vs member vs guest roles", async ({ page, browser }) => {
  const ava = host.admitPerson("Ava");
  const mia = host.admitPerson("Mia");
  const gus = host.admitPerson("Gus");

  await signIn(page, host);
  const profiles = await createProfile(page, "Builder", `OPENCODE_FAKE_ACP_PROMPTS=${join(host.root, "Builder-prompts")}`, "", "opencode");
  await profiles.getByRole("button", { name: "Close" }).click();
  await addWorkspace(page, host.projectDir, "Builder · opencode");
  await createRoom(page, "Launch", ["Builder"]);

  await letIntoLaunch(page, "Ava", "Approver");
  await letIntoLaunch(page, "Mia", "Member");
  await letIntoLaunch(page, "Gus", "Guest");

  await test.step("owner enables Pulse in Room Settings -> Plugins and sees its tab", async () => {
    const settings = await openRoomSettings(page, "Launch", "Plugins");
    await settings.getByRole("switch", { name: "Use Pulse in this room" }).click();
    await expect(settings.getByRole("switch", { name: "Use Pulse in this room" })).toBeChecked();
    await settings.getByRole("button", { name: "Close" }).click();

    await expect(pulseTabButton(page)).toBeVisible();
    await pulseTabButton(page).click();
    await expect(pulseFrame(page).locator("#mode")).toHaveText("editable");
    await expect(pulseFrame(page).locator("#agents")).toHaveText("Builder");
  });

  await test.step("posting from the room tab tags Builder, shows the plugin badge, completes via roomAnswer, and jumps to the message", async () => {
    await pulseFrame(page).locator("#post-agent").click();

    const pluginEntry = page.locator(".room-timeline .room-entry").filter({ hasText: "Pulse check complete" });
    await expect(pluginEntry).toBeVisible();
    await expect(pluginEntry.locator(".author .room-role-label")).toHaveText("Pulse");

    // Agent replies and roomAnswer transitions the run to finished
    await expect(pulseFrame(page).locator("#runs li").first()).toContainText("finished: @Builder SAY Pulse check complete", { timeout: 20_000 });

    // Clicking the run jumps to and highlights the message in the room timeline
    await pulseFrame(page).locator("#runs button.jump-run").first().click();
    await expect(pluginEntry).toHaveClass(/highlighted/);
  });

  const asAva = await openLaunchAs(browser, ava.cookie);
  const asMia = await openLaunchAs(browser, mia.cookie);
  const asGus = await openLaunchAs(browser, gus.cookie);

  try {
    await test.step("approver can view and act on the room tab", async () => {
      await expect(pulseTabButton(asAva.page)).toBeVisible();
      await pulseTabButton(asAva.page).click();
      await expect(pulseFrame(asAva.page).locator("#mode")).toHaveText("editable");
      await expect(pulseFrame(asAva.page).locator("#runs li")).toHaveCount(1);

      await pulseFrame(asAva.page).locator("#post-agent").click();
      await expect(pulseFrame(asAva.page).locator("#runs li")).toHaveCount(2);
      await expect(pulseFrame(asAva.page).locator("#runs li").first()).toContainText("finished: @Builder SAY Pulse check complete", { timeout: 20_000 });
    });

    await test.step("member views the room tab read-only and can jump to runs", async () => {
      await expect(pulseTabButton(asMia.page)).toBeVisible();
      await pulseTabButton(asMia.page).click();
      await expect(pulseFrame(asMia.page).locator("#mode")).toHaveText("read-only");
      await expect(pulseFrame(asMia.page).locator("#post-agent")).toHaveCount(0);
      await expect(pulseFrame(asMia.page).locator("#runs li")).toHaveCount(2);

      await pulseFrame(asMia.page).locator("#runs button.jump-run").first().click();
      await expect(asMia.page.locator(".room-timeline .room-entry.highlighted")).toHaveCount(1);
    });

    await test.step("guest does not see the room tab at all", async () => {
      await expect(pulseTabButton(asGus.page)).toHaveCount(0);
    });
  } finally {
    await asAva.context.close();
    await asMia.context.close();
    await asGus.context.close();
  }
});
