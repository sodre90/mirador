import { execFileSync } from "node:child_process";
import { cpSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { addWorkspace, answerCanvasQuestion, callCanvasTool, createProfile, createRoom, openRoomSettings, roomCard, sendMessage, signIn } from "./helpers.ts";
import { TestHost, writeBunProgram } from "./test-host.ts";

const host = new TestHost({ fakePrograms: true });
const promptsFile = join(host.root, "prompts");

test.beforeAll(async ({ browser }) => {
  cpSync(join(import.meta.dirname, "..", "tests", "fixtures", "canvas-plugins", "board"), join(host.dataDir, "plugins", "board"), { recursive: true });
  writeBunProgram(host.fakeProgramsDir, "opencode", join(import.meta.dirname, "fake-acp-agent.ts"), { FAKE_ACP_PROMPTS: promptsFile });
  writeFileSync(promptsFile, "");
  await host.start();
  const page = await browser.newPage();
  try {
    await signIn(page, host);
    await addWorkspace(page, host.projectDir);
    const profiles = await createProfile(page, "Local", "", "", "opencode");
    await profiles.getByRole("button", { name: "Close" }).click();
  } finally {
    await page.close();
  }
});
test.afterAll(async () => {
  await host.stop();
  await host.cleanUp();
});

/** The stub agent offers no model to pick, so this is `startConversation` without that wait. */
async function startConversation(page: Page) {
  const previousUrl = page.url();
  await page.getByRole("button", { name: "+ New conversation" }).click();
  await expect(page).not.toHaveURL(previousUrl);
  return page.url().match(/#\/c\/(.+)$/)![1]!;
}

function handedOverConversationId(answer: string) {
  expect(answer).toMatch(/^Handed over to [0-9a-f-]+\.$/);
  return answer.match(/^Handed over to ([0-9a-f-]+)\.$/)![1]!;
}

test("a conversation shows the working dot while a task it handed over works, and idle again once it stops", async ({ page }) => {
  await signIn(page, host);
  await page.getByLabel("Agent", { exact: true }).selectOption({ label: "Local · opencode" });
  const conversationId = await startConversation(page);
  await sendMessage(page, "Start");
  await expect(page.locator(".chat-header:visible .badge")).toHaveText("idle");

  const taskTitle = "STOPPED QUIET Look for the callers";
  handedOverConversationId(await callCanvasTool(host, conversationId, "hand_over", { profile: "Local", task: taskTitle }));

  const callerRow = page.locator(`.sidebar li[data-reorder-id="${conversationId}"]`);
  await expect(callerRow.locator(".dot"), "the caller shows working while its task works").toHaveClass(/status-running/);

  await page.locator(".delegated-tasks:visible li", { hasText: taskTitle }).getByRole("button", { name: "Stop", exact: true }).click();
  await expect(callerRow.locator(".dot"), "the caller is idle again once its task stopped").toHaveClass(/status-idle/);
});

test("deleting a conversation closes the tasks it handed over, instead of leaving them as conversations of their own", async ({ page }) => {
  await signIn(page, host);
  await page.getByLabel("Agent", { exact: true }).selectOption({ label: "Local · opencode" });
  const conversationId = await startConversation(page);
  await sendMessage(page, "Start");
  await expect(page.locator(".chat-header:visible .badge")).toHaveText("idle");

  const taskTitle = "STOPPED QUIET Close with the caller";
  const taskId = handedOverConversationId(await callCanvasTool(host, conversationId, "hand_over", { profile: "Local", task: taskTitle }));
  const callerRow = page.locator(`.sidebar li[data-reorder-id="${conversationId}"]`);
  await callerRow.getByRole("button", { name: "1 delegated" }).click();
  const taskRow = page.locator(`.sidebar li[data-reorder-id="${taskId}"]`);
  await expect(taskRow).toBeVisible();

  const deleteButton = callerRow.getByRole("button", { name: "Delete conversation" });
  await callerRow.hover();
  await deleteButton.click();
  await expect(deleteButton).toHaveText("Delete?");
  await deleteButton.click();

  await expect(callerRow).toHaveCount(0);
  await expect(taskRow, "the handed-over task closes with its caller").toHaveCount(0);
  await expect(page.locator(".sidebar").getByText(taskTitle)).toHaveCount(0);
});

test("a task that waits for you shows under its caller though folded, dismissing it takes back its question, and a dismissed one that asks again comes back", async ({ page }) => {
  await signIn(page, host);
  await page.getByLabel("Agent", { exact: true }).selectOption({ label: "Local · opencode" });
  const conversationId = await startConversation(page);
  await sendMessage(page, "Start");
  await expect(page.locator(".chat-header:visible .badge")).toHaveText("idle");

  const taskTitle = "STOPPED QUIET Check the volumes";
  const taskId = handedOverConversationId(await callCanvasTool(host, conversationId, "hand_over", { profile: "Local", task: taskTitle }));
  const task = page.locator(".delegated-tasks:visible li", { hasText: taskTitle });
  await task.getByRole("button", { name: "Stop", exact: true }).click();
  await expect(task.getByRole("button", { name: "Dismiss" })).toBeVisible();
  // The caller's turn on the plugin's word of the stop ends while the page shows it, so it leaves no mark to count later.
  await expect(page.locator(".timeline-entry:visible .message.user").last()).toContainText("The handed-over task stopped");
  await expect(page.locator(".chat-header:visible .badge")).toHaveText("idle");
  const fold = page.locator(`.sidebar li[data-reorder-id="${conversationId}"]`).getByRole("button", { name: "1 delegated" });
  const taskRow = page.locator(`.sidebar li[data-reorder-id="${taskId}"]`);
  await expect(fold).toHaveAttribute("aria-expanded", "false");
  await expect(taskRow, "a task that doesn't wait for you stays folded away").toHaveCount(0);
  const waitingInTitle = async () => Number((await page.title()).match(/^\((\d+)\) Mirador$/)?.[1] ?? 0);
  const waitingBefore = await waitingInTitle();
  const ask = (question: string) => callCanvasTool(host, taskId, "ask", { question, options: [{ label: "Yes" }, { label: "No" }] });

  const asked = ask("Which volume?");
  await expect(taskRow.locator(".waiting-pill"), "a task that asks shows under its caller though its tasks are folded").toHaveText("Needs you");
  await expect.poll(waitingInTitle).toBe(waitingBefore + 1);

  await task.getByRole("button", { name: "Dismiss" }).click();
  expect(await asked, "dismissing the task takes back its question").toContain("The user withdrew the question.");
  await expect(taskRow).toHaveCount(0);
  await expect.poll(waitingInTitle, { message: "nothing out of sight counts as waiting" }).toBe(waitingBefore);

  const askedAgain = ask("Which cluster?");
  await expect(taskRow.locator(".waiting-pill"), "a dismissed task that asks again comes back under its caller").toHaveText("Needs you");
  await expect.poll(waitingInTitle).toBe(waitingBefore + 1);
  await taskRow.click();
  await answerCanvasQuestion(page, "Yes");
  expect(await askedAgain).toBe("The user chose: Yes");
  await expect(taskRow, "answered, the dismissed task leaves the sidebar again").toHaveCount(0);
  await expect.poll(waitingInTitle).toBe(waitingBefore);
});

test("a task delegated by a room's agent folds under the room instead of showing in its workspace", async ({ page }) => {
  await signIn(page, host);
  await createRoom(page, "Workshop", ["Local"]);

  const composer = page.getByRole("textbox", { name: "Write in Workshop, @ tags an agent…" });
  await composer.fill("@Lo");
  await page.getByRole("listbox", { name: "Agents and people of the room" }).getByRole("option", { name: "@Local" }).click();
  await composer.pressSequentially(" SAY Ready");
  await composer.press("Enter");
  await expect(page.locator(".room-timeline .room-entry .message")).toContainText(["Ready"]);

  const dialog = await openRoomSettings(page, "Workshop");
  await dialog.getByRole("tab", { name: "Plugins" }).click();
  await dialog.getByRole("switch", { name: "Use Board in this room" }).click();
  await dialog.getByRole("button", { name: "Change" }).click();
  await expect(dialog.getByRole("switch", { name: "Use Board in this room" })).toBeChecked();
  await dialog.getByRole("button", { name: "Close" }).click();

  const roomConversationId = execFileSync("bun", [join(import.meta.dirname, "room-agent-conversations.ts"), join(host.dataDir, "state.sqlite"), "Workshop"], { encoding: "utf8" }).trim();
  const taskTitle = "STOPPED QUIET Audit workshop docs";
  const handingOver = callCanvasTool(host, roomConversationId, "hand_over", { profile: "Local", task: taskTitle });
  await page.locator(".room-approvals").getByRole("button", { name: "Allow", exact: true }).click();
  const taskId = handedOverConversationId(await handingOver);

  const card = roomCard(page, "Workshop");
  const toggle = card.getByRole("button", { name: "1 delegated" });
  const roomTaskRow = page.locator(`.rooms li.under-caller[data-reorder-id="${taskId}"]`);

  await expect(toggle).toBeVisible();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(toggle).toHaveAttribute("data-hint", "Conversations this room's agents handed tasks to, such as with delegate. Click to show or hide them under it.");
  await expect(page.locator(`.workspace li[data-reorder-id="${taskId}"]`), "does not appear in the workspace list").toHaveCount(0);
  await expect(roomTaskRow, "stays folded under the room until unfolded").toHaveCount(0);

  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(roomTaskRow).toContainText(taskTitle);

  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(roomTaskRow).toHaveCount(0);

  const asked = callCanvasTool(host, taskId, "ask", { question: "Keep going?", options: [{ label: "Yes" }, { label: "No" }] });
  await expect(roomTaskRow.locator(".waiting-pill"), "shows under the room while waiting for you even when folded").toHaveText("Needs you");
  await roomTaskRow.click();
  await expect(roomTaskRow).toHaveClass(/selected/);
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await answerCanvasQuestion(page, "Yes");
  expect(await asked).toBe("The user chose: Yes");
});
