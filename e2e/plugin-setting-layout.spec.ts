import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Locator } from "@playwright/test";
import { addWorkspace, chooseForThisConversation, conversationPluginSettings, conversationSettings, createProfile, openPluginRow, openProfileTab, signIn, startConversation } from "./helpers.ts";
import { TestHost, writeBunProgram } from "./test-host.ts";

const host = new TestHost({ fakePrograms: true });

function writeCrewPlugin(folder: string) {
  mkdirSync(folder, { recursive: true });
  writeFileSync(
    join(folder, "plugin.json"),
    JSON.stringify(
      {
        name: "crew",
        title: "Crew",
        version: "1.0.0",
        api: 38,
        canvas: { host: "host.ts", view: "view.js" },
        profileSettingGroups: [
          { id: "scout", label: "Scout", layout: "inline", hint: "Reads and searches." },
          { id: "implementer", label: "Implementer", layout: "inline", hint: "Makes changes." },
          { id: "reviewer", label: "Reviewer", layout: "inline", hint: "Reviews diffs." },
          { id: "advisor", label: "Advisor", layout: "inline", hint: "Second opinions." },
        ],
        profileSettings: [
          {
            id: "delegation",
            label: "Delegation",
            display: "segmented",
            choices: [
              { value: "helps", label: "When it helps" },
              { value: "lead", label: "Lead and delegate" },
            ],
            default: "helps",
          },
          { id: "scout-profile", group: "scout", label: "Profile", choices: "all-profiles", default: "" },
          { id: "scout-model", group: "scout", label: "Model", choices: { modelsOf: "scout-profile" }, default: "" },
          {
            id: "scout-takes",
            group: "scout",
            label: "Takes",
            shownWhen: { setting: "delegation", is: "lead" },
            choices: [
              { value: "wide", label: "Wide searches" },
              { value: "any", label: "Any lookup" },
            ],
            default: "wide",
          },
          { id: "implementer-profile", group: "implementer", label: "Profile", choices: "all-profiles", default: "" },
          { id: "reviewer-profile", group: "reviewer", label: "Profile", choices: "all-profiles", default: "" },
          { id: "advisor-profile", group: "advisor", label: "Profile", choices: "all-profiles", default: "" },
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
  tools: { crew_ping: { description: "Ping", input: { type: "object", properties: {} }, run: () => "pong" } },
  describeSettings(setting) {
    const scout = setting("scout-profile");
    const plan = setting("delegation") === "lead" ? "The agent plans the work and hands it out." : "The agent decides when a role helps.";
    return plan + "\\n\\n- **Scout**: " + (scout ? "runs on " + scout : "not set");
  },
};
`,
  );
}

test.beforeAll(async () => {
  writeCrewPlugin(join(host.dataDir, "plugins", "crew"));
  writeBunProgram(host.fakeProgramsDir, "opencode", join(import.meta.dirname, "fake-acp-agent.ts"), { FAKE_ACP_MODES: "1", FAKE_ACP_MODELS: "1" });
  await host.start();
});
test.afterAll(async () => {
  await host.stop();
  await host.cleanUp();
});

const segment = (group: Locator, label: string) => group.locator("label", { hasText: label });

test("a plugin's switch comes first, says what happens, folds a role with no profile, and shows a setting only for the choice that needs it", async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 850 });
  await signIn(page, host);
  await addWorkspace(page, host.projectDir);

  const main = await createProfile(page, "Main", "", "", "opencode");
  await openProfileTab(main, "Plugins");
  const crewRow = await openPluginRow(main, "Crew");
  const scoutGroup = crewRow.locator('.plugin-setting-group[data-group="scout"]');
  const delegation = crewRow.getByRole("radiogroup", { name: "Profile Delegation" });

  await test.step("in Profiles, roles with no profile fold, and the summary says none is configured", async () => {
    await expect(segment(delegation, "When it helps")).toHaveAttribute("data-chosen", "true");
    await expect(scoutGroup).toHaveClass(/folded/);
    await expect(scoutGroup.getByText("Reads and searches.")).toHaveCount(0);
    await expect(scoutGroup.getByLabel("Profile Scout · Model")).toHaveCount(0);
    await expect(crewRow.locator(".plugin-summary")).toHaveText("Delegation: When it helps · None configured");
    const whatHappens = crewRow.getByRole("region", { name: "What happens" });
    await expect(whatHappens).toContainText("The agent decides when a role helps.");
    await expect(whatHappens).toContainText("Scout: not set");
    await expect(crewRow.locator(".plugin-field:has([role=radiogroup]) + .what-happens + .plugin-setting-group"), "What happens sits between the switch and the roles").toBeVisible();
  });

  await test.step("a profile unfolds its role, and Takes shows only under Lead and delegate", async () => {
    await scoutGroup.getByLabel("Profile Scout · Profile").selectOption({ label: "Main (this profile)" });
    await expect(scoutGroup).not.toHaveClass(/folded/);
    await expect(scoutGroup.getByText("Reads and searches.")).toBeVisible();
    await expect(scoutGroup.getByLabel("Profile Scout · Model")).toBeVisible();
    await expect(scoutGroup.getByLabel("Profile Scout · Takes")).toHaveCount(0);
    await expect(crewRow.locator(".plugin-summary")).toHaveText("Delegation: When it helps · Scout");

    await segment(delegation, "Lead and delegate").click();
    await expect(segment(delegation, "Lead and delegate")).toHaveAttribute("data-chosen", "true");
    await expect(scoutGroup.getByLabel("Profile Scout · Takes")).toBeVisible();
    await expect(crewRow.locator(".plugin-summary")).toHaveText("Delegation: Lead and delegate · Scout");
    const whatHappens = crewRow.getByRole("region", { name: "What happens" });
    await expect(whatHappens, "What happens follows the unsaved form").toContainText("The agent plans the work and hands it out.");
    await expect(whatHappens).toContainText("Scout: runs on Main");
    await main.getByRole("button", { name: "Save" }).click();
    await expect(main.locator(".saved")).toHaveText("Saved");
    await main.getByRole("button", { name: "Close" }).click();
  });

  await page.getByLabel("Agent", { exact: true }).selectOption({ label: "Main · opencode" });
  await startConversation(page);

  await test.step("in a conversation, settings keep their declared order and the folded role is one line", async () => {
    const settings = await conversationSettings(page);
    const crewPluginRow = settings.locator('.conversation-plugin-row[data-plugin="crew"]');
    await expect(crewPluginRow.locator(".conversation-plugin-summary")).toHaveText("Delegation: Lead and delegate · Scout");
    const panel = await conversationPluginSettings(page, "Crew");
    const body = panel.locator(".conversation-plugin-panel-body");
    await expect(body.locator(":scope > *").first().getByRole("radiogroup", { name: "Delegation" }), "the switch, declared first, comes before the roles").toBeVisible();
    await expect(panel.locator('.conversation-plugin-group[data-group="advisor"]')).toHaveClass(/folded/);
    await expect(panel.locator('.conversation-plugin-group[data-group="scout"]')).not.toHaveClass(/folded/);
    await expect(panel.getByLabel("Scout · Takes", { exact: true })).toBeVisible();
    await expect(body.locator(":scope > *").nth(1), "What happens comes right after the switch").toHaveClass("what-happens");
    await expect(panel.getByRole("region", { name: "What happens" })).toContainText("The agent plans the work and hands it out.");
  });

  await test.step("the conversation's own switch hides what it doesn't need, and picking the profile's value follows the profile again", async () => {
    const panel = await conversationPluginSettings(page, "Crew");
    const crewPluginRow = (await conversationSettings(page)).locator('.conversation-plugin-row[data-plugin="crew"]');
    const switchGroup = panel.getByRole("radiogroup", { name: "Delegation" });
    const reset = panel.getByRole("button", { name: "Delegation: back to the profile's Lead and delegate" });

    await switchGroup.getByRole("radio", { name: "Lead and delegate" }).focus();
    await page.keyboard.press("ArrowLeft");
    await expect(switchGroup, "arrow keys move along the switch").toHaveClass(/overridden/);
    await expect(segment(switchGroup, "When it helps")).toHaveAttribute("data-chosen", "true");
    await expect(panel.getByLabel("Scout · Takes", { exact: true })).toHaveCount(0);
    await expect(panel.locator(".conversation-plugin-follows")).toHaveText("Follows Main · 1 overridden");
    await expect(crewPluginRow.locator(".conversation-plugin-summary")).toHaveText("Delegation: When it helps · Scout");
    await expect(panel.getByRole("region", { name: "What happens" }), "What happens follows the conversation's own choice").toContainText("The agent decides when a role helps.");
    await expect(reset).toBeVisible();

    await segment(switchGroup, "Lead and delegate").click();
    await expect(switchGroup).not.toHaveClass(/overridden/);
    await expect(reset).toHaveCount(0);
    await expect(panel.locator(".conversation-plugin-follows")).toHaveText("Follows Main");

    await segment(switchGroup, "When it helps").click();
    await reset.click();
    await expect(segment(switchGroup, "Lead and delegate")).toHaveAttribute("data-chosen", "true");
    await expect(panel.getByLabel("Scout · Takes", { exact: true })).toBeVisible();
  });

  await test.step("an override that its switch hides isn't counted, and Reset to profile clears it too", async () => {
    const panel = await conversationPluginSettings(page, "Crew");
    const switchGroup = panel.getByRole("radiogroup", { name: "Delegation" });
    await chooseForThisConversation(panel.getByLabel("Scout · Takes", { exact: true }), "Any lookup");
    await expect(panel.locator(".conversation-plugin-follows")).toHaveText("Follows Main · 1 overridden");
    await segment(switchGroup, "When it helps").click();
    await expect(panel.locator(".conversation-plugin-follows")).toHaveText("Follows Main · 1 overridden");
    const crewPluginRow = (await conversationSettings(page)).locator('.conversation-plugin-row[data-plugin="crew"]');
    await expect(crewPluginRow.locator(".conversation-plugin-override-badge"), "the hidden Takes isn't counted").toHaveText("1 overridden");

    await panel.getByRole("button", { name: "Reset to profile" }).click();
    await expect(panel.locator(".conversation-plugin-follows")).toHaveText("Follows Main");
    const takesPill = panel.locator(".config", { has: page.getByLabel("Scout · Takes", { exact: true }) });
    await expect(takesPill.locator(".config-value")).toHaveText("Wide searches");
    await expect(takesPill).not.toHaveClass(/overridden/);
  });

  await test.step("a summary too long for one line wraps to a second rather than being cut off", async () => {
    const panel = await conversationPluginSettings(page, "Crew");
    const whatHappens = panel.getByRole("region", { name: "What happens" });
    await expect(whatHappens, "What happens follows Reset to profile").toContainText("The agent plans the work and hands it out.");
    for (const role of ["Implementer", "Reviewer", "Advisor"]) await chooseForThisConversation(panel.getByLabel(`${role} · Profile`, { exact: true }), "Main (this profile)");
    const summary = (await conversationSettings(page)).locator('.conversation-plugin-row[data-plugin="crew"] .conversation-plugin-summary');
    await expect(summary).toHaveText("Delegation: Lead and delegate · Scout, Implementer, Reviewer, and Advisor");
    const fits = await summary.evaluate((line) => ({ wrapped: line.clientHeight > 2 * parseFloat(getComputedStyle(line).fontSize), cut: line.scrollHeight > line.clientHeight || line.scrollWidth > line.clientWidth }));
    expect(fits, "the summary takes two lines and none of it is cut").toEqual({ wrapped: true, cut: false });
    await expect(whatHappens, "What happens keeps following the conversation's own choices").toContainText("The agent plans the work and hands it out.");
    await panel.getByRole("button", { name: "Reset to profile" }).click();
    await expect(summary).toHaveText("Delegation: Lead and delegate · Scout");
  });
});
