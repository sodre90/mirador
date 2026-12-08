import { cpSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { addWorkspace, callCanvasTool, createProfile, sendMessage, signIn, untilFramePainted } from "./helpers.ts";
import { TestHost, writeBunProgram } from "./test-host.ts";

const host = new TestHost({ fakePrograms: true });
const profileName = "app-together";

test.beforeAll(async () => {
  writeBunProgram(host.fakeProgramsDir, "opencode", join(import.meta.dirname, "fake-acp-agent.ts"), { FAKE_ACP_PROMPTS: join(host.root, "prompts") });
  cpSync(join(import.meta.dirname, "..", "tests", "fixtures", "apps", "counter"), join(host.dataDir, "plugins", "counter"), { recursive: true });
  writeFileSync(join(host.root, "prompts"), "");
  await host.start();
});
test.afterAll(async () => {
  await host.stop();
  await host.cleanUp();
});

const viewFrame = (page: Page) => page.locator(".canvas-panel:visible .canvas-frame.app iframe");
const view = (page: Page) => viewFrame(page).contentFrame();

let workspaceAdded = false;

/** A conversation of the project with the stub agent, whose turn has ended, so the canvas tools answer for it. */
async function startConversation(page: Page) {
  await signIn(page, host);
  if (!workspaceAdded) {
    await addWorkspace(page, host.projectDir);
    const profiles = await createProfile(page, profileName, "", "", "opencode");
    await profiles.getByRole("button", { name: "Close" }).click();
    workspaceAdded = true;
  }
  await page.getByLabel("Agent", { exact: true }).selectOption({ label: `${profileName} · opencode` });
  const previousUrl = page.url();
  await page.getByRole("button", { name: "+ New conversation" }).click();
  await expect(page).not.toHaveURL(previousUrl);
  await sendMessage(page, "Start");
  await expect(page.locator(".chat-header:visible .badge")).toHaveText("idle", { timeout: 60_000 });
  return page.url().match(/#\/c\/(.+)$/)![1]!;
}

test("the app's view lists the documents opened before in the workspace, and opens one of them again", async ({ page }) => {
  const conversation = await startConversation(page);
  const openedBefore = view(page).getByRole("list", { name: "Opened before" }).getByRole("button");

  await callCanvasTool(host, conversation, "app_open", { app: "counter", file: "first.json" });
  await expect(view(page).locator("#document-file")).toHaveText("first.json");
  await expect(openedBefore).toHaveCount(0);
  await callCanvasTool(host, conversation, "apply", { op: { op: "add", by: 5 } });

  await callCanvasTool(host, conversation, "app_open", { app: "counter", file: "second.json" });
  await callCanvasTool(host, conversation, "app_open", { app: "counter", file: "third.json" });
  await expect(view(page).locator("#document-file")).toHaveText("third.json");
  await expect(openedBefore).toHaveText(["Open second.json again", "Open first.json again"]);

  await untilFramePainted(page, viewFrame(page));
  await openedBefore.filter({ hasText: "first.json" }).click();
  await expect(view(page).locator("#document-file")).toHaveText("first.json");
  await expect(view(page).locator("#count")).toHaveText("5");
  await expect(openedBefore).toHaveText(["Open third.json again", "Open second.json again"]);

  rmSync(join(host.projectDir, "second.json"));
  await callCanvasTool(host, conversation, "apply", { op: { op: "add", by: 1 } });
  await expect(view(page).locator("#count")).toHaveText("6");
  await expect(openedBefore).toHaveText(["Open third.json again"]);
});

test("the agent is pointed to an app's guide as it opens the app, and reads it with plugin_guide", async ({ page }) => {
  const conversation = await startConversation(page);
  const opened = await callCanvasTool(host, conversation, "app_open", { app: "counter", file: "guided.json" });
  expect(opened).toContain('read plugin_guide({ plugin: "counter" }) once before you change the document.');

  await sendMessage(page, `CANVAS plugin_guide ${JSON.stringify({ plugin: "counter" })}`);
  const reply = page.locator(".message.agent").last();
  await expect(reply).toContainText("Working in Counter", { timeout: 60_000 });
  await expect(reply).toContainText("adds to the count");

  expect(await callCanvasTool(host, conversation, "plugin_guide", { plugin: "kanban" })).toBe("No plugin called kanban has a guide in this conversation; those that do: counter.");
});
