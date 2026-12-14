import { cpSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { FakeClaudeApi, fakeClaudeEnvironment } from "./fake-claude-api.ts";
import { addWorkspace, createProfile, lastAgentMessage, sendMessage, signIn, startConversation, waitForTurnToEnd } from "./helpers.ts";
import { TestHost } from "./test-host.ts";

const api = new FakeClaudeApi();
const host = new TestHost({ environment: () => fakeClaudeEnvironment(api) });
const boardFolder = join(host.dataDir, "plugins", "board");

/** The test board plugin, giving a line of summary so that it loads on request. */
function installBoardLoadingOnRequest() {
  cpSync(join(import.meta.dirname, "..", "tests", "fixtures", "canvas-plugins", "board"), boardFolder, { recursive: true });
  renameSync(join(boardFolder, "host.ts"), join(boardFolder, "board-host.ts"));
  writeFileSync(
    join(boardFolder, "host.ts"),
    `import board from "./board-host.ts";
export default { ...board, guidance: { ...board.guidance, summary: "cards on the canvas that the user can press; when the user asks for a card." } };
`,
  );
}

test.beforeAll(async () => {
  installBoardLoadingOnRequest();
  api.limited = false;
  await api.start();
  await host.start();
});
test.afterAll(async () => {
  await host.stop();
  await host.cleanUp();
  api.stop();
});

const pageView = (page: Page) => page.frameLocator(".canvas-panel:visible .canvas-body > .canvas-frame.plugin iframe");

test.describe.configure({ mode: "serial" });

const ASK_FOR_A_CARD = [
  'CALL mcp__canvas__plugin_load {"plugin":"board"}',
  'CALL mcp__canvas__use_tool {"tool":"show_card","input":{"title":"Greeting","text":"Hello board"}}',
  "THEN DONE",
].join("\n");

const askForACard = async (page: Page) => {
  await sendMessage(page, ASK_FOR_A_CARD);
  await waitForTurnToEnd(page, 60_000);
  await expect(pageView(page).locator("#title")).toHaveText("Greeting");
  await expect(pageView(page).locator("#text")).toHaveText("Hello board (pressed 0 times)");
  await expect(lastAgentMessage(page)).toContainText("DONE");
};

test("with the test model, Claude Code loads a plugin that loads on request, then runs its tool through use_tool in the same turn", async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page, host);
  await addWorkspace(page, host.projectDir);
  await startConversation(page);
  await askForACard(page);
  expect(api.callResults[0]).toContain("Board is loaded.");
  expect(api.callResults[0]).toContain("Shown as");
});

test("with Claude Code's tool search on, the plugin's tools stay out of the tool list and run through use_tool", async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page, host);
  const profiles = await createProfile(page, "Tool search", "ENABLE_TOOL_SEARCH=true");
  await profiles.getByRole("button", { name: "Close" }).click();
  await page.getByLabel("Agent", { exact: true }).selectOption({ label: "Tool search · Claude Code" });
  await startConversation(page);
  await askForACard(page);
  const offered = [...api.tools].find(([typed]) => typed.includes("CALL mcp__canvas__plugin_load"))?.[1] ?? [];
  expect(offered).toEqual(expect.arrayContaining(["mcp__canvas__plugin_load", "mcp__canvas__use_tool"]));
  expect(offered).not.toContain("mcp__canvas__show_card");
  await expect(page.locator(".tool-title", { hasText: "Board · show_card" }).first()).toBeAttached();
});
