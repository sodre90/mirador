import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { addWorkspace, callCanvasTool, choiceFromTheProfile, chooseForThisConversation, chooseFromTheProfile, conversationPluginSettings, conversationSettings, createProfile, openPluginRow, openProfileTab, sendMessage, signIn, startConversation, waitForTurnToEnd } from "./helpers.ts";
import { TestHost, writeBunProgram } from "./test-host.ts";

const host = new TestHost({ fakePrograms: true });
const promptsFile = join(host.root, "prompts");
const agentSaw = () => readFileSync(promptsFile, "utf8");

function writeRolesPlugin(folder: string) {
  mkdirSync(folder, { recursive: true });
  writeFileSync(
    join(folder, "plugin.json"),
    JSON.stringify(
      {
        name: "roles",
        title: "Roles",
        version: "1.0.0",
        api: 31,
        tellsCaller: true,
        canvas: { host: "host.ts", view: "view.js" },
        profileSettingGroups: [
          { id: "scout", label: "Scout", layout: "inline", hint: "Cheap exploration." },
          { id: "advisor", label: "Advisor", layout: "inline", hint: "Second opinion." },
        ],
        profileSettings: [
          { id: "scout-profile", legacyId: "old-scout", group: "scout", label: "Profile", choices: "all-profiles", default: "" },
          { id: "scout-model", group: "scout", label: "Model", choices: { modelsOf: "scout-profile" }, default: "" },
          { id: "scout-effort", group: "scout", label: "Effort", choices: { effortsOf: "scout-profile", modelOf: "scout-model" }, default: "" },
          { id: "advisor-profile", group: "advisor", label: "Profile", choices: "all-profiles", default: "" },
          { id: "advisor-model", group: "advisor", label: "Model", choices: { modelsOf: "advisor-profile" }, default: "" },
          { id: "advisor-effort", group: "advisor", label: "Effort", choices: { effortsOf: "advisor-profile", modelOf: "advisor-model" }, default: "" },
        ],
      },
      null,
      2,
    ),
  );
  writeFileSync(join(folder, "view.js"), "export {};\n");
  writeFileSync(
    join(folder, "host.ts"),
    `export default {
  items: {},
  tools: {
    run_role: {
      description: "Start a conversation for a role",
      input: { type: "object", properties: { role: { type: "string" }, task: { type: "string" } }, required: ["role", "task"] },
      async run({ role, task }, context) {
        const profile = context.profileSetting(role + "-profile");
        if (!profile) throw new Error("No profile for " + role);
        const model = context.profileSetting(role + "-model") ?? undefined;
        const effort = context.profileSetting(role + "-effort") ?? undefined;
        const started = await context.startConversation({ profile, prompt: task, ...(model && { model }), ...(effort && { effort }) });
        return "Started " + started.id + " on " + started.profile;
      },
    },
  },
  async replied(started, reply, context) {
    await context.prompt("Role reply from " + started.profile + ": " + (reply.text ?? "empty"));
  },
};
`,
  );
}

test.beforeAll(async () => {
  writeRolesPlugin(join(host.dataDir, "plugins", "roles"));
  writeBunProgram(host.fakeProgramsDir, "opencode", join(import.meta.dirname, "fake-acp-agent.ts"), {
    FAKE_ACP_PROMPTS: promptsFile,
    FAKE_ACP_MODES: "1",
    FAKE_ACP_MODELS: "1",
  });
  writeFileSync(promptsFile, "");
  await host.start();
});
test.afterAll(async () => {
  await host.stop();
  await host.cleanUp();
});

test("grouped profile settings support all-profiles, effort choices, progressive disclosure, and a docked plugin side panel in conversation settings", async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 850 });
  await signIn(page, host);
  await addWorkspace(page, host.projectDir);

  await (await createProfile(page, "AdvisorBot", "", "", "opencode")).getByRole("button", { name: "Close" }).click();
  const main = await createProfile(page, "Main", "", "", "opencode");
  await openProfileTab(main, "Plugins");
  const rolesRow = await openPluginRow(main, "Roles");

  await test.step("unconfigured groups show only Profile until a profile is chosen, and all-profiles includes this profile", async () => {
    const scoutGroup = rolesRow.locator('.plugin-setting-group[data-group="scout"]');
    const advisorGroup = rolesRow.locator('.plugin-setting-group[data-group="advisor"]');
    await expect(scoutGroup.getByLabel("Profile Scout · Profile")).toBeVisible();
    await expect(scoutGroup.getByLabel("Profile Scout · Model")).toHaveCount(0);
    await expect(scoutGroup.getByLabel("Profile Scout · Effort")).toHaveCount(0);
    await expect(advisorGroup.getByLabel("Profile Advisor · Model")).toHaveCount(0);

    const profileOptions = scoutGroup.getByLabel("Profile Scout · Profile").locator("option");
    await expect(profileOptions.first()).toHaveText("None");
    await expect(profileOptions.filter({ hasText: /^AdvisorBot$/ })).toHaveCount(1);
    await expect(profileOptions.filter({ hasText: /^Main \(this profile\)$/ })).toHaveCount(1);
    await scoutGroup.getByLabel("Profile Scout · Profile").selectOption({ label: "Main (this profile)" });
    await expect(scoutGroup.getByLabel("Profile Scout · Model").locator("option")).toHaveText(["Agent's default", "Default (recommended)", "Opus", "Haiku"]);
    await expect(scoutGroup.getByLabel("Profile Scout · Effort").locator("option")).toHaveText(["Agent's default", "Low", "High"]);
    await scoutGroup.getByLabel("Profile Scout · Model").selectOption({ label: "Opus" });
    await scoutGroup.getByLabel("Profile Scout · Effort").selectOption({ label: "High" });

    await advisorGroup.getByLabel("Profile Advisor · Profile").selectOption({ label: "AdvisorBot" });
    await main.getByRole("button", { name: "Save" }).click();
    await expect(main.locator(".saved")).toHaveText("Saved");
    await expect(rolesRow.locator(".plugin-summary")).toHaveText("Scout: Main (opus · high) · Advisor: AdvisorBot");
    await main.getByRole("button", { name: "Close" }).click();
  });

  await page.getByLabel("Agent", { exact: true }).selectOption({ label: "Main · opencode" });
  const callerId = await startConversation(page);

  await test.step("a role configured with this profile runs on the chosen model and effort", async () => {
    expect(await callCanvasTool(host, callerId, "run_role", { role: "scout", task: "CHOICES" })).toMatch(/^Started [0-9a-f-]+ on Main$/);
    await expect.poll(agentSaw).toContain("Role reply from Main: On model opus, mode default, effort high.");
  });

  await test.step("conversation settings separate plugins into a docked side panel with override count and Reset to profile", async () => {
    const settings = await conversationSettings(page);
    await expect(settings.getByLabel("Scout · Profile", { exact: true })).toHaveCount(0);
    const rolesPluginRow = settings.locator('.conversation-plugin-row[data-plugin="roles"]');
    await expect(rolesPluginRow.locator(".conversation-plugin-summary")).toHaveText("Scout: Main (opus · high) · Advisor: AdvisorBot");

    const panel = await conversationPluginSettings(page, "Roles");
    await expect(choiceFromTheProfile(panel.getByLabel("Scout · Profile", { exact: true }))).toHaveText("Main (this profile)");
    await expect(choiceFromTheProfile(panel.getByLabel("Scout · Model", { exact: true }))).toHaveText("Opus");
    await expect(choiceFromTheProfile(panel.getByLabel("Scout · Effort", { exact: true }))).toHaveText("High");
    const effortPill = panel.locator(".config", { has: page.getByLabel("Scout · Effort", { exact: true }) });
    await expect(effortPill.locator(".config-value"), "a pill shows the value alone").toHaveText("High");
    await expect(panel.locator(".conversation-plugin-follows")).toHaveText("Follows Main");

    await chooseForThisConversation(panel.getByLabel("Scout · Effort", { exact: true }), "Low");
    await expect(rolesPluginRow.locator(".conversation-plugin-override-badge")).toHaveText("1 overridden");
    await expect(effortPill).toHaveClass(/overridden/);
    await expect(effortPill.locator(".config-value")).toHaveText("Low");
    await expect(effortPill.getByRole("button", { name: "Scout · Effort: back to the profile's High" })).toBeVisible();
    await expect(panel.locator(".conversation-plugin-follows")).toHaveText("Follows Main · 1 overridden");
    await expect(panel.getByRole("button", { name: "Reset to profile" })).toBeVisible();

    await sendMessage(page, "SAY Check note");
    await waitForTurnToEnd(page);
    expect(agentSaw()).toContain("Scout · Effort for this conversation is now low: the user chose it, in place of what your instructions say of it.");

    const panelAfter = await conversationPluginSettings(page, "Roles");
    await panelAfter.getByRole("button", { name: "Reset to profile" }).click();
    await expect(rolesPluginRow.locator(".conversation-plugin-override-badge")).toHaveCount(0);
    await expect(choiceFromTheProfile(panelAfter.getByLabel("Scout · Effort", { exact: true }))).toHaveText("High");
    await expect(panelAfter.getByRole("button", { name: "Scout · Effort: back to the profile's High" })).toHaveCount(0);
    await expect(effortPill).not.toHaveClass(/overridden/);
    await expect(effortPill.locator(".config-value")).toHaveText("High");
    await expect(panelAfter.locator(".conversation-plugin-follows")).toHaveText("Follows Main");

    await chooseForThisConversation(panelAfter.getByLabel("Scout · Effort", { exact: true }), "Low");
    await expect(effortPill).toHaveClass(/overridden/);
    await chooseFromTheProfile(panelAfter.getByLabel("Scout · Effort", { exact: true }));
    await expect(effortPill, "From the profile in the menu follows the profile again, as × does").not.toHaveClass(/overridden/);
    await expect(rolesPluginRow.locator(".conversation-plugin-override-badge")).toHaveCount(0);

    await panelAfter.getByRole("button", { name: "Close plugin settings" }).click();
    await expect(panelAfter).toHaveCount(0);
    await page.keyboard.press("Escape");
  });

  await test.step("narrow viewports drill into the plugin panel with a Back button", async () => {
    await page.setViewportSize({ width: 640, height: 800 });
    const settings = await conversationSettings(page);
    const panel = await conversationPluginSettings(page, "Roles");
    await expect(settings.locator(".conversation-settings-main")).toBeHidden();
    const back = panel.getByRole("button", { name: /Back to settings/ });
    await expect(back).toBeVisible();
    await back.click();
    await expect(settings.locator(".conversation-settings-main")).toBeVisible();
  });
});
