import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Locator } from "@playwright/test";
import {
  addWorkspace,
  createProfile,
  createRoom,
  nameOwnProfile,
  openProfileTab,
  openRoomSettings,
  sendMessage,
  signIn,
  startConversation,
  waitForTurnToEnd,
} from "./helpers.ts";
import { TestHost, writeBunProgram } from "./test-host.ts";

const host = new TestHost({ fakePrograms: true });

function installGatewaySpendPlugin(dir: string) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "plugin.json"),
    JSON.stringify({
      name: "gateway-spend",
      title: "Gateway spend",
      version: "0.1.0",
      api: 27,
      canvas: { host: "host.ts", view: "view.js" },
      profileSettings: [
        { id: "enabled", label: "Uses a spend gateway", kind: "toggle", default: "off", switchesPlugin: true },
      ],
    }),
  );
  writeFileSync(join(dir, "view.js"), "export {};\n");
  writeFileSync(
    join(dir, "host.ts"),
    `export default {
  items: {},
  tools: {},
  activity(event, context) {
    if (event.kind !== "turn-ended" || context.profileSetting("enabled") !== "on") return;
    const seen = context.storage.get("seen") || {};
    seen[event.conversationId] = [...(seen[event.conversationId] || []), event.at];
    context.storage.set("seen", seen);
  },
  async conversationSpend(context, since) {
    if (context.profileSetting("enabled") !== "on") return null;
    const seen = context.storage.get("seen") || {};
    const times = seen[context.conversationId] || [];
    if (times.length === 0) return null;
    const entries = times
      .filter((at) => since === null || at >= since)
      .map((at) => ({ at, amount: 1.45, currency: "USD" }));
    return { entries };
  },
};
`,
  );
}

test.beforeAll(async () => {
  installGatewaySpendPlugin(join(host.dataDir, "plugins", "gateway-spend"));
  writeBunProgram(host.fakeProgramsDir, "opencode", join(import.meta.dirname, "fake-acp-agent.ts"), { FAKE_ACP_PROMPTS: join(host.root, "prompts") });
  await host.start();
});

test.afterAll(async () => {
  await host.stop();
  await host.cleanUp();
});

const tableRows = (table: Locator) => table.locator("tbody tr, tfoot tr").evaluateAll((all) => all.map((row) => [...row.children].map((cell) => cell.textContent)));

test("a free/local profile hides synthetic cost and counts as $0.00, while a spend plugin supplies real room costs without room plugin opt-in", async ({ page }) => {
  await signIn(page, host);
  await nameOwnProfile(page, "Ann");

  const localEditor = await createProfile(page, "Local", "", "", "opencode");
  await openProfileTab(localEditor, "Defaults");
  await localEditor.getByLabel("Profile runs a free or local model").check();
  await localEditor.getByRole("button", { name: "Save" }).click();
  await expect(localEditor.getByRole("button", { name: "Save" })).toBeDisabled();
  await localEditor.getByRole("button", { name: "Close" }).click();

  const meteredEditor = await createProfile(page, "Metered", "", "", "opencode");
  await openProfileTab(meteredEditor, "Plugins");
  await meteredEditor.getByRole("group", { name: "Gateway spend", exact: true }).getByRole("switch", { name: "Use Gateway spend in this profile" }).check();
  await meteredEditor.getByRole("button", { name: "Save" }).click();
  await expect(meteredEditor.getByRole("button", { name: "Save" })).toBeDisabled();
  await meteredEditor.getByRole("button", { name: "Close" }).click();

  await addWorkspace(page, host.projectDir, "Local · opencode");

  await test.step("the statusline hides the agent's fake cost estimate for a free/local profile", async () => {
    await startConversation(page, { withModels: false });
    await sendMessage(page, "TOKENS 200 50 0.67 SAY Free chat reply");
    await waitForTurnToEnd(page);
    const statusline = page.getByRole("region", { name: "Statusline" });
    await expect(statusline).toContainText("Local");
    await expect(statusline).not.toContainText("$0.67");
  });

  await test.step("room usage counts the free profile as $0.00 and reads real spend from the plugin for the metered agent", async () => {
    await createRoom(page, "Workshop", ["Local", "Metered"]);
    const composer = page.getByRole("textbox", { name: "Write in Workshop, @ tags an agent…" });
    const agentsMenu = page.getByRole("listbox", { name: "Agents and people of the room" });

    await composer.fill("@Lo");
    await agentsMenu.getByRole("option", { name: "@Local" }).click();
    await composer.pressSequentially("TOKENS 500 50 0.67 SAY Free room reply");
    await composer.press("Enter");
    await expect(page.locator(".room-timeline .room-entry").last().locator(".room-thread-summary")).toContainText("Free room reply");

    await composer.fill("@Me");
    await agentsMenu.getByRole("option", { name: "@Metered" }).click();
    await composer.pressSequentially("TOKENS 800 100 SAY Metered room reply");
    await composer.press("Enter");
    await expect(page.locator(".room-timeline .room-entry").last().locator(".room-thread-summary")).toContainText("Metered room reply");

    const dialog = await openRoomSettings(page, "Workshop", "Usage");
    const byAgent = dialog.getByRole("table", { name: "By agent" });
    const byPerson = dialog.getByRole("table", { name: "By person who asked" });
    await expect(byAgent).toBeVisible();
    expect(await tableRows(byAgent)).toEqual([
      ["Local", "1", "500", "50", "0", "$0.00"],
      ["Metered", "1", "800", "100", "0", "$1.45"],
      ["All agents", "2", "1.3k", "150", "0", "$1.45"],
    ]);
    expect(await tableRows(byPerson)).toEqual([
      ["Ann", "2", "1.3k", "150", "0", "$1.45"],
    ]);
  });
});
