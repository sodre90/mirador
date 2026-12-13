import { cpSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  addWorkspace,
  addWorkspaceFromSidebar,
  canvasToolNames,
  clickWorkspaceButton,
  createProfile,
  openPluginDetail,
  openPlugins,
  primaryModifier,
  signIn,
  workspaceCard,
} from "./helpers.ts";
import { TestHost, writeBunProgram } from "./test-host.ts";

test.describe.configure({ mode: "serial" });

const host = new TestHost({ fakePrograms: true });
const alphaDir = () => join(host.root, "alpha");
const betaDir = () => join(host.root, "beta");

test.beforeAll(async () => {
  const fixtures = join(import.meta.dirname, "..", "tests", "fixtures");
  cpSync(join(fixtures, "canvas-plugins", "board"), join(host.dataDir, "plugins", "board"), { recursive: true });
  cpSync(join(fixtures, "workspace-tab-plugins", "tally"), join(host.dataDir, "plugins", "tally"), { recursive: true });
  cpSync(join(fixtures, "apps", "counter"), join(host.dataDir, "plugins", "counter"), { recursive: true });
  cpSync(join(fixtures, "statusline-plugins", "meter"), join(host.dataDir, "plugins", "meter"), { recursive: true });
  mkdirSync(alphaDir(), { recursive: true });
  mkdirSync(betaDir(), { recursive: true });
  writeFileSync(join(alphaDir(), "count.counter"), JSON.stringify({ count: 0 }));
  writeFileSync(join(betaDir(), "count.counter"), JSON.stringify({ count: 0 }));
  writeBunProgram(host.fakeProgramsDir, "opencode", join(import.meta.dirname, "fake-acp-agent.ts"), {
    FAKE_ACP_PROMPTS: join(host.root, "prompts"),
  });
  await host.start();
});

test.afterAll(async () => {
  await host.stop();
  await host.cleanUp();
});

const tallyTab = (page: Page) => page.locator(".canvas-panel:visible .workspace-tab-toggle", { hasText: "Tally" });
const conversationIdFromUrl = (page: Page) => new URL(page.url()).hash.slice("#/c/".length);

async function startConversationIn(page: Page, dir: string) {
  const previousUrl = page.url();
  await workspaceCard(page, dir).getByRole("button", { name: "+ New conversation" }).click();
  await expect(page).not.toHaveURL(previousUrl);
  return conversationIdFromUrl(page);
}

async function expectSlashCommand(page: Page, command: string, offered: boolean) {
  const composer = page.locator(".composer:visible textarea");
  await composer.fill(command.slice(0, -1));
  const item = page.getByRole("listbox", { name: "Slash commands" }).locator(".slash-command-name", { hasText: command });
  await (offered ? expect(item).toBeVisible() : expect(item).toHaveCount(0));
  await composer.fill("");
}

async function openWorkspacePluginsFromMenu(page: Page, dir: string, name: string): Promise<Locator> {
  await clickWorkspaceButton(workspaceCard(page, dir), "Plugins…");
  const dialog = page.getByRole("dialog", { name: `Plugins for ${name}` });
  await expect(dialog).toBeVisible();
  return dialog;
}

test("per-workspace plugin switches and global chosen-workspaces-only defaults control tabs, tools, and slash commands live and persist across reload", async ({ page }) => {
  await signIn(page, host);
  await addWorkspace(page, alphaDir());
  const profiles = await createProfile(page, "worker", "", "", "opencode");
  await profiles.getByRole("button", { name: "Close" }).click();
  await workspaceCard(page, alphaDir()).getByLabel("Agent", { exact: true }).selectOption({ label: "worker · opencode" });
  await addWorkspaceFromSidebar(page, betaDir(), "worker · opencode");
  const alphaConv = await startConversationIn(page, alphaDir());
  const betaConv = await startConversationIn(page, betaDir());

  await test.step("by default every workspace plugin is active in both workspaces and observer-only Meter is omitted from workspace switches", async () => {
    await expect(tallyTab(page)).toBeVisible();
    await page.goto(`${host.origin}/#/c/${alphaConv}`);
    await expect(tallyTab(page)).toBeVisible();
    await expectSlashCommand(page, "/board:show_card", true);
    expect(await canvasToolNames(host, alphaConv)).toEqual(expect.arrayContaining(["show_card", "app_open"]));

    const dialog = await openWorkspacePluginsFromMenu(page, alphaDir(), "alpha");
    await expect(dialog.locator(".plugin-row-title")).toHaveText(["Board", "Counter", "Tally"]);
    await expect(dialog.getByText("3 of 3 on")).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Reset to defaults" })).toHaveCount(0);

    // Turning Tally and Board off in alpha hides them live in alpha without affecting beta.
    await dialog.getByRole("switch", { name: "Use Tally in alpha" }).uncheck();
    await dialog.getByRole("switch", { name: "Use Board in alpha" }).uncheck();
    await expect(dialog.getByText("1 of 3 on")).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Reset to defaults" })).toBeVisible();
    await dialog.getByRole("button", { name: "Close" }).first().click();
    await expect(dialog).toBeHidden();
  });

  await test.step("alpha loses Tally's workspace tab, Board's slash command, and Board's MCP tools while beta keeps them", async () => {
    await expect(tallyTab(page)).toHaveCount(0);
    await expectSlashCommand(page, "/board:show_card", false);
    await expect.poll(() => canvasToolNames(host, alphaConv)).not.toContain("show_card");

    await page.goto(`${host.origin}/#/c/${betaConv}`);
    await expect(tallyTab(page)).toBeVisible();
    await expectSlashCommand(page, "/board:show_card", true);
    expect(await canvasToolNames(host, betaConv)).toContain("show_card");
  });

  await test.step("Reset to defaults in alpha restores Tally and Board live", async () => {
    await page.goto(`${host.origin}/#/c/${alphaConv}`);
    await expect(tallyTab(page)).toHaveCount(0);
    const dialog = await openWorkspacePluginsFromMenu(page, alphaDir(), "alpha");
    await dialog.getByRole("button", { name: "Reset to defaults" }).click();
    await expect(dialog.getByText("3 of 3 on")).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Reset to defaults" })).toHaveCount(0);
    await dialog.getByRole("button", { name: "Close" }).first().click();

    await expect(tallyTab(page)).toBeVisible();
    await expectSlashCommand(page, "/board:show_card", true);
  });

  await test.step("Plugins… detail lets a plugin default to Chosen workspaces only and toggle workspaces there, while hiding Workspaces for observer-only Meter", async () => {
    const pluginsDialog = await openPlugins(page);
    await openPluginDetail(pluginsDialog, "Meter");
    await expect(pluginsDialog.locator("[data-plugin-workspaces]")).toHaveCount(0);
    await pluginsDialog.getByRole("button", { name: "← All plugins" }).click();

    await openPluginDetail(pluginsDialog, "Tally");
    const section = pluginsDialog.locator('[data-plugin-workspaces="tally"]');
    await expect(section).toBeVisible();
    await section.getByRole("button", { name: "Workspaces" }).click();

    await section.getByLabel("Default").selectOption("chosen");
    await expect(section.locator(".plugin-profiles-toggle .plugin-summary")).toHaveText("Chosen workspaces only (0 of 2)");
    await section.getByRole("switch", { name: "Use Tally in beta" }).check();
    await expect(section.locator(".plugin-profiles-toggle .plugin-summary")).toHaveText("Chosen workspaces only (1 of 2)");
    await pluginsDialog.getByRole("button", { name: "Close" }).click();
    await expect(pluginsDialog).toBeHidden();
  });

  await test.step("chosen-workspaces-only applies live and survives a page reload, and command palette opens Plugins for beta…", async () => {
    // Still viewing alpha: Tally is now hidden.
    await expect(tallyTab(page)).toHaveCount(0);

    // Switch to beta: Tally is visible.
    await page.goto(`${host.origin}/#/c/${betaConv}`);
    await expect(tallyTab(page)).toBeVisible();

    // Reload: persists across reload in both workspaces.
    await page.reload();
    await expect(tallyTab(page)).toBeVisible();
    await page.goto(`${host.origin}/#/c/${alphaConv}`);
    await expect(tallyTab(page)).toHaveCount(0);

    // Command palette opens Plugins for beta… showing Chosen only badge and checked switch.
    await page.keyboard.press(`${await primaryModifier(page)}+KeyK`);
    const palette = page.getByRole("dialog", { name: "Palette" });
    await palette.getByLabel("Search conversations and actions").fill("Plugins for beta");
    await palette.getByRole("option", { name: "Plugins for beta…" }).click();
    const betaDialog = page.getByRole("dialog", { name: "Plugins for beta" });
    await expect(betaDialog).toBeVisible();
    const tallyRow = betaDialog.locator('[data-workspace-plugin="tally"]');
    await expect(tallyRow.getByText("Chosen only")).toBeVisible();
    await expect(tallyRow.getByRole("switch", { name: "Use Tally in beta" })).toBeChecked();
    await betaDialog.getByRole("button", { name: "Close" }).first().click();
  });
});
