import { cpSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

/** Brings the app's tab forward where a page that has just loaded shows another. */
async function showApp(page: Page) {
  const appToggle = page.locator(".canvas-header:visible .app-toggle");
  await expect(appToggle).toBeVisible({ timeout: 30_000 });
  if ((await appToggle.getAttribute("aria-pressed")) !== "true") await appToggle.click();
}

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

test("the agent reads what the user has selected in the app from app_state, and a message from the app quotes it", async ({ page }) => {
  const conversation = await startConversation(page);
  const promptsSent = () => readFileSync(join(host.root, "prompts"), "utf8");
  await callCanvasTool(host, conversation, "app_open", { app: "counter", file: "selected.json" });
  await callCanvasTool(host, conversation, "apply", { op: { op: "add", by: 4 } });
  await expect(view(page).locator("#count")).toHaveText("4");
  expect(await callCanvasTool(host, conversation, "app_state", {})).not.toContain("The user has selected");
  const promptsBefore = promptsSent();

  await untilFramePainted(page, viewFrame(page));
  await view(page).getByRole("button", { name: "Select the count" }).click();
  await expect.poll(() => callCanvasTool(host, conversation, "app_state", {})).toContain("The user has selected in the app:\n> the count, which is 4");
  expect(promptsSent(), "selecting sends the agent nothing").toBe(promptsBefore);

  await view(page).getByRole("button", { name: "Ask about the count" }).click();
  await expect(page.locator(".message.user").last()).toContainText("About this selection in selected.json, open in Counter");
  await expect.poll(promptsSent).toContain("About this selection in selected.json, open in Counter (app_state reads it, apply changes it):\n\n> the count, which is 4\n\nIs 4 a good count?");
  await expect(page.locator(".chat-header:visible .badge")).toHaveText("idle", { timeout: 60_000 });

  await view(page).getByRole("button", { name: "Select nothing" }).click();
  await expect.poll(() => callCanvasTool(host, conversation, "app_state", {})).not.toContain("The user has selected");
  await view(page).getByRole("button", { name: "Ask about the count" }).click();
  await expect.poll(promptsSent).toContain("About selected.json, open in Counter (app_state reads it, apply changes it):\n\nIs 4 a good count?");

  await view(page).getByRole("button", { name: "Select the count" }).click();
  await expect.poll(() => callCanvasTool(host, conversation, "app_state", {})).toContain("> the count, which is 4");
  await page.reload();
  await showApp(page);
  await expect(view(page).locator("#count")).toHaveText("4");
  await expect.poll(() => callCanvasTool(host, conversation, "app_state", {}), { message: "a page loaded again has nothing selected" }).not.toContain("The user has selected");
});

test("the view highlights what the agent's latest change touched, and the app's tab says for a while what the agent did", async ({ page }) => {
  const conversation = await startConversation(page);
  const agentChange = page.locator(".app-view:visible .app-agent-change");
  await callCanvasTool(host, conversation, "app_open", { app: "counter", file: "watched.json" });
  await untilFramePainted(page, viewFrame(page));
  await expect(view(page).locator("#count")).toHaveText("0");
  await expect(agentChange).toHaveCount(0);

  await callCanvasTool(host, conversation, "apply", { op: { op: "add", by: 4 } });
  await expect(agentChange).toHaveText("Agent: Added 4; the count is 4.");
  await expect(view(page).locator("#count")).toHaveAttribute("data-agent-changed", "");
  await callCanvasTool(host, conversation, "apply", { op: { op: "add", by: 2 } });
  await expect(agentChange).toHaveText("Agent: Added 2; the count is 6.");

  await view(page).getByRole("button", { name: "Add one" }).click();
  await expect(view(page).locator("#count")).toHaveText("7");
  await expect(agentChange, "the user's own change ends the note").toHaveCount(0);
  await expect(view(page).locator("#count")).not.toHaveAttribute("data-agent-changed");

  await callCanvasTool(host, conversation, "apply", { op: { op: "add", by: 1 } });
  await expect(agentChange).toHaveText("Agent: Added 1; the count is 8.");
  await expect(agentChange, "the note goes by itself").toHaveCount(0, { timeout: 15_000 });
  await expect(view(page).locator("#count"), "the highlight is the view's to keep").toHaveAttribute("data-agent-changed", "");

  await page.reload();
  await showApp(page);
  await expect(view(page).locator("#count")).toHaveText("8");
  await expect(agentChange, "a change made before the page loaded is not news").toHaveCount(0);
});

test("the app's history lists who changed what, an agent's turn as one line, and undoes and redoes the latest", async ({ page }) => {
  const conversation = await startConversation(page);
  const history = page.locator(".app-view:visible .app-history");
  const lines = history.locator("> ol > li");
  await callCanvasTool(host, conversation, "app_open", { app: "counter", file: "undone.json" });
  await untilFramePainted(page, viewFrame(page));
  await expect(history, "a document nobody changed has no history").toHaveCount(0);

  await callCanvasTool(host, conversation, "apply", { op: { op: "add", by: 4 } });
  await callCanvasTool(host, conversation, "apply", { op: { op: "add", by: 2 } });
  await view(page).getByRole("button", { name: "Add one" }).click();
  await expect(view(page).locator("#count")).toHaveText("7");

  await history.getByText("History").click();
  await expect(lines).toHaveText(["YouAdded 1; the count is 7.Undo", /^Agent2 changes/]);
  const changesOfTheTurn = lines.nth(1).locator("ol > li");
  await expect(changesOfTheTurn.first()).toBeHidden();
  await lines.nth(1).getByText("2 changes").click();
  await expect(changesOfTheTurn.first()).toBeVisible();
  await expect(changesOfTheTurn).toHaveText(["Added 4; the count is 4.", "Added 2; the count is 6."]);

  await history.getByRole("button", { name: "Undo" }).click();
  await expect(view(page).locator("#count")).toHaveText("6");
  await expect(lines.first()).toHaveText("YouAdded 1; the count is 7.UndoneRedo");
  await history.getByRole("button", { name: "Undo" }).click();
  await expect(view(page).locator("#count"), "the agent's turn goes at once").toHaveText("0");
  await expect(history.getByRole("button", { name: "Undo" })).toHaveCount(0);
  expect(await callCanvasTool(host, conversation, "app_state", {})).toContain("1. agent: Added 4; the count is 4. (the user undid it)");

  await history.getByRole("button", { name: "Redo" }).click();
  await expect(view(page).locator("#count")).toHaveText("6");
  await history.getByRole("button", { name: "Redo" }).click();
  await expect(view(page).locator("#count")).toHaveText("7");
  await expect(history.getByRole("button", { name: "Redo" })).toHaveCount(0);

  await page.reload();
  await showApp(page);
  await page.locator(".app-view:visible .app-history").getByText("History").click();
  await expect(lines).toHaveCount(2);
});
