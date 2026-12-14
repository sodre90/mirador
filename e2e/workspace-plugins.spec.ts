import { cpSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  addWorkspace,
  addWorkspaceFromSidebar,
  callCanvasTool,
  canvasToolNames,
  clickWorkspaceButton,
  createProfile,
  openPluginDetail,
  openPlugins,
  openProfiles,
  openProfileTab,
  primaryModifier,
  signIn,
  workspaceCard,
} from "./helpers.ts";
import { TestHost, writeBunProgram } from "./test-host.ts";

test.describe.configure({ mode: "serial" });

const host = new TestHost({ fakePrograms: true });
const alphaDir = () => join(host.root, "alpha");
const betaDir = () => join(host.root, "beta");

function installScopePlugins() {
  // API 36 workspace-only plugin that defaults to chosen workspaces only (like Stage).
  const preview = join(host.dataDir, "plugins", "preview");
  mkdirSync(preview, { recursive: true });
  writeFileSync(
    join(preview, "plugin.json"),
    JSON.stringify({
      name: "preview",
      title: "Preview",
      version: "1.0.0",
      api: 36,
      scope: "workspace",
      defaultWorkspaces: "chosen",
      tagline: "Live preview browser for web workspaces.",
      canvas: { host: "host.ts", view: "view.js" },
    }),
  );
  writeFileSync(join(preview, "view.js"), 'export default function(root) { root.textContent = "Preview tab"; }');
  writeFileSync(
    join(preview, "host.ts"),
    `export default {
      items: {},
      tools: { preview_snap: { description: "Snap", input: { type: "object", properties: {} }, run: () => "snapped" } },
      workspaceTab: { state: () => ({ ok: true }) },
    };\n`,
  );

  // API 36 profile-only plugin with a tool (like Delegate/Advisor).
  const advisor = join(host.dataDir, "plugins", "advisor");
  mkdirSync(advisor, { recursive: true });
  writeFileSync(
    join(advisor, "plugin.json"),
    JSON.stringify({
      name: "advisor",
      title: "Advisor",
      version: "1.0.0",
      api: 36,
      scope: "profile",
      canvas: { host: "host.ts", view: "view.js" },
    }),
  );
  writeFileSync(join(advisor, "view.js"), "export default function() {}");
  writeFileSync(
    join(advisor, "host.ts"),
    `export default {
      items: {},
      tools: { ask_advisor: { description: "Advise", input: { type: "object", properties: {} }, run: () => "advised" } },
    };\n`,
  );
}

test.beforeAll(async () => {
  const fixtures = join(import.meta.dirname, "..", "tests", "fixtures");
  cpSync(join(fixtures, "canvas-plugins", "board"), join(host.dataDir, "plugins", "board"), { recursive: true });
  cpSync(join(fixtures, "workspace-tab-plugins", "tally"), join(host.dataDir, "plugins", "tally"), { recursive: true });
  cpSync(join(fixtures, "apps", "counter"), join(host.dataDir, "plugins", "counter"), { recursive: true });
  cpSync(join(fixtures, "statusline-plugins", "meter"), join(host.dataDir, "plugins", "meter"), { recursive: true });
  installScopePlugins();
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

const workspaceTab = (page: Page, title: string) => page.locator(".canvas-panel:visible .workspace-tab-toggle", { hasText: title });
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

test("plugin scope (workspace / profile / both) and manifest defaultWorkspaces control UI placement, tabs, tools, and slash commands live", async ({ page }) => {
  await signIn(page, host);
  await addWorkspace(page, alphaDir());
  const profiles = await createProfile(page, "worker", "", "", "opencode");
  await openProfileTab(profiles, "Plugins");

  await test.step("Profiles › Plugins shows profile and both plugins, omitting workspace-only plugins (Tally, Preview, Counter)", async () => {
    await expect(profiles.locator(".plugin-row-title")).toHaveText(["Board", "Meter", "Advisor"]);
    await profiles.getByRole("button", { name: "Close" }).click();
  });

  await workspaceCard(page, alphaDir()).getByLabel("Agent", { exact: true }).selectOption({ label: "worker · opencode" });
  await addWorkspaceFromSidebar(page, betaDir(), "worker · opencode");
  const alphaConv = await startConversationIn(page, alphaDir());
  const betaConv = await startConversationIn(page, betaDir());

  await test.step("defaultWorkspaces: 'chosen' starts Preview off everywhere while other workspace plugins start on, and profile-only plugins are omitted from workspace switches", async () => {
    await expect(workspaceTab(page, "Tally")).toBeVisible();
    await expect(workspaceTab(page, "Preview")).toHaveCount(0);
    await page.goto(`${host.origin}/#/c/${alphaConv}`);
    await expect(workspaceTab(page, "Tally")).toBeVisible();
    await expect(workspaceTab(page, "Preview")).toHaveCount(0);
    await expectSlashCommand(page, "/board:show_card", true);
    expect(await canvasToolNames(host, alphaConv)).toEqual(expect.arrayContaining(["show_card", "app_open", "ask_advisor"]));
    expect(await canvasToolNames(host, alphaConv)).not.toContain("preview_snap");

    const dialog = await openWorkspacePluginsFromMenu(page, alphaDir(), "alpha");
    await expect(dialog.locator(".plugin-row-title")).toHaveText(["Board", "Counter", "Preview", "Tally"]);
    await expect(dialog.getByText("3 of 4 on")).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Reset to defaults" })).toHaveCount(0);
    await expect(dialog.locator('[data-workspace-plugin="preview"]').getByText("Chosen only")).toBeVisible();
    await expect(dialog.getByRole("switch", { name: "Use Preview in alpha" })).not.toBeChecked();

    // Turning Preview ON and Tally + Board OFF in alpha updates alpha live without affecting beta.
    await dialog.getByRole("switch", { name: "Use Preview in alpha" }).check();
    await dialog.getByRole("switch", { name: "Use Tally in alpha" }).uncheck();
    await dialog.getByRole("switch", { name: "Use Board in alpha" }).uncheck();
    await expect(dialog.getByText("2 of 4 on")).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Reset to defaults" })).toBeVisible();
    await dialog.getByRole("button", { name: "Close" }).first().click();
    await expect(dialog).toBeHidden();
  });

  await test.step("alpha reflects Preview on and Tally/Board off while beta stays untouched", async () => {
    await expect(workspaceTab(page, "Preview")).toBeVisible();
    await expect(workspaceTab(page, "Tally")).toHaveCount(0);
    await expectSlashCommand(page, "/board:show_card", false);
    await expect.poll(() => canvasToolNames(host, alphaConv)).toContain("preview_snap");
    await expect.poll(() => canvasToolNames(host, alphaConv)).not.toContain("show_card");

    await page.goto(`${host.origin}/#/c/${betaConv}`);
    await expect(workspaceTab(page, "Tally")).toBeVisible();
    await expect(workspaceTab(page, "Preview")).toHaveCount(0);
    await expectSlashCommand(page, "/board:show_card", true);
    expect(await canvasToolNames(host, betaConv)).toContain("show_card");
    expect(await canvasToolNames(host, betaConv)).not.toContain("preview_snap");
  });

  await test.step("Reset to defaults in alpha restores manifest defaults (Preview off, Tally & Board on)", async () => {
    await page.goto(`${host.origin}/#/c/${alphaConv}`);
    const dialog = await openWorkspacePluginsFromMenu(page, alphaDir(), "alpha");
    await dialog.getByRole("button", { name: "Reset to defaults" }).click();
    await expect(dialog.getByText("3 of 4 on")).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Reset to defaults" })).toHaveCount(0);
    await dialog.getByRole("button", { name: "Close" }).first().click();

    await expect(workspaceTab(page, "Tally")).toBeVisible();
    await expect(workspaceTab(page, "Preview")).toHaveCount(0);
    await expectSlashCommand(page, "/board:show_card", true);
  });

  await test.step("agent can recommend enabling Preview via plugin_enable on canvas (respecting explicit offs) and enable it live without restart", async () => {
    const ask = page.locator(".ask:visible");
    expect(await canvasToolNames(host, alphaConv)).toContain("plugin_enable");

    // Explicitly turned-off plugins are refused without opening a question.
    const alphaDialog = await openWorkspacePluginsFromMenu(page, alphaDir(), "alpha");
    await alphaDialog.getByRole("switch", { name: "Use Board in alpha" }).uncheck();
    await alphaDialog.getByRole("button", { name: "Close" }).first().click();
    expect(await callCanvasTool(host, alphaConv, "plugin_enable", { name: "board", reason: "Want board" })).toContain("board isn't available to enable in alpha");
    await expect(ask).toHaveCount(0);

    // Calling plugin_enable on chosen-only Preview shows the canvas approval card; Not now keeps it off.
    expect(await callCanvasTool(host, alphaConv, "plugin_enable", { name: "preview", reason: "Check the live mobile layout." })).toContain("End your turn now.");
    await expect(ask).toContainText("Enable Preview for alpha?");
    await expect(ask.frameLocator("iframe").first().getByText("Check the live mobile layout.")).toBeVisible();
    await ask.getByRole("radio", { name: /^Not now/ }).check();
    await ask.getByRole("button", { name: "Submit" }).click();
    await expect(page.locator(".message.user:visible").last()).toContainText("Preview stays off in alpha.");
    await expect(workspaceTab(page, "Preview")).toHaveCount(0);

    // Approving Enable for alpha turns Preview on live (tab + tool) and leaves beta untouched.
    await callCanvasTool(host, alphaConv, "plugin_enable", { name: "preview", reason: "Check the live mobile layout." });
    await ask.getByRole("radio", { name: /^Enable for alpha/ }).check();
    await ask.getByRole("button", { name: "Submit" }).click();
    await expect(page.locator(".message.user:visible").last()).toContainText("Preview is now enabled in alpha (live, no restart needed).");
    await expect(page.locator(".message.user:visible").last()).toContainText("preview_snap");
    await expect(workspaceTab(page, "Preview")).toBeVisible();
    await expect.poll(() => canvasToolNames(host, alphaConv)).toContain("preview_snap");
    await expect.poll(() => canvasToolNames(host, alphaConv)).not.toContain("plugin_enable");
    expect(await canvasToolNames(host, betaConv)).not.toContain("preview_snap");

    // Reset alpha back to defaults before testing global override in Plugins….
    const resetDialog = await openWorkspacePluginsFromMenu(page, alphaDir(), "alpha");
    await resetDialog.getByRole("button", { name: "Reset to defaults" }).click();
    await resetDialog.getByRole("button", { name: "Close" }).first().click();
    await expect(workspaceTab(page, "Preview")).toHaveCount(0);
  });

  await test.step("Plugins… detail respects scope (Profiles vs Workspaces) and lets user override manifest defaultWorkspaces", async () => {
    const pluginsDialog = await openPlugins(page);

    // Profile-only plugins (Advisor, Meter) show Profiles and NO Workspaces section.
    await openPluginDetail(pluginsDialog, "Advisor");
    await expect(pluginsDialog.locator(".plugin-profiles:not(.plugin-workspaces)")).toBeVisible();
    await expect(pluginsDialog.locator("[data-plugin-workspaces]")).toHaveCount(0);
    await pluginsDialog.getByRole("button", { name: "← All plugins" }).click();

    // Workspace-only plugin (Preview) shows Workspaces (starting at Chosen workspaces only) and NO Profiles section.
    await openPluginDetail(pluginsDialog, "Preview");
    await expect(pluginsDialog.locator(".plugin-profiles:not(.plugin-workspaces)")).toHaveCount(0);
    const previewSection = pluginsDialog.locator('[data-plugin-workspaces="preview"]');
    await expect(previewSection).toBeVisible();
    await previewSection.getByRole("button", { name: "Workspaces" }).click();
    await expect(previewSection.getByLabel("Default")).toHaveValue("chosen");
    // Override manifest default from "chosen" to "every" — persists even after reload!
    await previewSection.getByLabel("Default").selectOption("every");
    await expect(previewSection.locator(".plugin-profiles-toggle .plugin-summary")).toHaveText("Every workspace (2)");
    await pluginsDialog.getByRole("button", { name: "← All plugins" }).click();

    // Switch Tally (inferred workspace-only) to Chosen workspaces only and enable only beta.
    await openPluginDetail(pluginsDialog, "Tally");
    await expect(pluginsDialog.locator(".plugin-profiles:not(.plugin-workspaces)")).toHaveCount(0);
    const tallySection = pluginsDialog.locator('[data-plugin-workspaces="tally"]');
    await tallySection.getByRole("button", { name: "Workspaces" }).click();
    await tallySection.getByLabel("Default").selectOption("chosen");
    await expect(tallySection.locator(".plugin-profiles-toggle .plugin-summary")).toHaveText("Chosen workspaces only (0 of 2)");
    await tallySection.getByRole("switch", { name: "Use Tally in beta" }).check();
    await expect(tallySection.locator(".plugin-profiles-toggle .plugin-summary")).toHaveText("Chosen workspaces only (1 of 2)");
    await pluginsDialog.getByRole("button", { name: "Close" }).click();
    await expect(pluginsDialog).toBeHidden();
  });

  await test.step("overrides apply live, survive reload, and command palette opens Plugins for beta…", async () => {
    // Still viewing alpha: Preview is now ON (overridden to every), Tally is OFF.
    await expect(workspaceTab(page, "Preview")).toBeVisible();
    await expect(workspaceTab(page, "Tally")).toHaveCount(0);

    // Switch to beta: both Preview and Tally are ON.
    await page.goto(`${host.origin}/#/c/${betaConv}`);
    await expect(workspaceTab(page, "Preview")).toBeVisible();
    await expect(workspaceTab(page, "Tally")).toBeVisible();

    // Reload: persists across reload in both workspaces.
    await page.reload();
    await expect(workspaceTab(page, "Preview")).toBeVisible();
    await expect(workspaceTab(page, "Tally")).toBeVisible();
    await page.goto(`${host.origin}/#/c/${alphaConv}`);
    await expect(workspaceTab(page, "Preview")).toBeVisible();
    await expect(workspaceTab(page, "Tally")).toHaveCount(0);

    // Command palette opens Plugins for beta… showing Tally with Chosen only badge and checked switch.
    await page.keyboard.press(`${await primaryModifier(page)}+KeyK`);
    const palette = page.getByRole("dialog", { name: "Palette" });
    await palette.getByLabel("Search conversations and actions").fill("Plugins for beta");
    await palette.getByRole("option", { name: "Plugins for beta…" }).click();
    const betaDialog = page.getByRole("dialog", { name: "Plugins for beta" });
    await expect(betaDialog).toBeVisible();
    const tallyRow = betaDialog.locator('[data-workspace-plugin="tally"]');
    await expect(tallyRow.getByText("Chosen only")).toBeVisible();
    await expect(tallyRow.getByRole("switch", { name: "Use Tally in beta" })).toBeChecked();
    await expect(betaDialog.locator('[data-workspace-plugin="preview"]').getByRole("switch", { name: "Use Preview in beta" })).toBeChecked();
    await betaDialog.getByRole("button", { name: "Close" }).first().click();

    // Confirm Profiles › Plugins still omits Tally and Preview on reopen.
    const profilesAgain = await openProfiles(page);
    await openProfileTab(profilesAgain, "Plugins");
    await expect(profilesAgain.locator(".plugin-row-title")).toHaveText(["Board", "Meter", "Advisor"]);
    await profilesAgain.getByRole("button", { name: "Close" }).click();
  });
});
