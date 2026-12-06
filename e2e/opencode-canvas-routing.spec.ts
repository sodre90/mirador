import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { addWorkspace, answerCanvasQuestion, createProfile, createRoom, lastAgentMessage, reloadFromRestartedHost, roomCard, sendMessage, signIn, startConversation, waitForTurnToEnd } from "./helpers.ts";
import { ScriptedModel, scriptedOpencodeEnvironment } from "./scripted-model.ts";
import { TestHost } from "./test-host.ts";

const host = new TestHost();
const model = new ScriptedModel();
const PROFILE = "Scripted";

test.describe.configure({ mode: "serial" });

function installPetPlugin() {
  const folder = join(host.dataDir, "plugins", "pet");
  mkdirSync(folder, { recursive: true });
  writeFileSync(
    join(folder, "plugin.json"),
    JSON.stringify({ name: "pet", title: "Pet", version: "1.0.0", api: 3, canvas: { host: "host.ts", view: "view.js" } }),
  );
  writeFileSync(
    join(folder, "host.ts"),
    `export default {
      items: {},
      guidance: { instructions: "Use pet to pet the cat." },
      tools: {
        pet: {
          description: "Pet the cat",
          input: { type: "object", properties: { name: { type: "string" } } },
          run(input: { name?: string }) { return "Purred for " + (input?.name ?? "cat"); },
        },
      },
    };`,
  );
  writeFileSync(join(folder, "view.js"), `export function mount() {}`);
}

test.beforeAll(async ({ browser }) => {
  installPetPlugin();
  await model.start();
  await host.start();
  const page = await browser.newPage();
  await signIn(page, host);
  await addWorkspace(page, host.projectDir);
  const dialog = await createProfile(page, PROFILE, scriptedOpencodeEnvironment(model, host.root), "", "opencode");
  await dialog.getByRole("button", { name: "Close" }).click();
  await page.close();
});
test.afterAll(async () => {
  await host.stop();
  await host.cleanUp();
  model.stop();
});

const open = (page: Page, conversationId: string) => page.locator(`li[data-reorder-id="${conversationId}"]`).click();
const shownTitle = (page: Page) => page.frameLocator(".canvas-panel:visible .canvas-frame.show iframe").locator("h1");

async function startedConversation(page: Page) {
  await page.getByLabel("Agent", { exact: true }).selectOption({ label: `${PROFILE} · opencode` });
  const conversationId = await startConversation(page);
  await sendMessage(page, "hello");
  await waitForTurnToEnd(page);
  return conversationId;
}

test("each opencode conversation on one agent gets its own canvas calls, and its subagents' too", async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page, host);
  const first = await startedConversation(page);
  const second = await startedConversation(page);

  await open(page, first);
  await sendMessage(page, "SHOW Page of the first");
  await expect(shownTitle(page)).toHaveText("Page of the first", { timeout: 60_000 });
  await waitForTurnToEnd(page);

  await open(page, second);
  await sendMessage(page, "SHOW Page of the second");
  await expect(shownTitle(page)).toHaveText("Page of the second", { timeout: 60_000 });
  await waitForTurnToEnd(page);

  await open(page, first);
  await expect(shownTitle(page)).toHaveText("Page of the first");
  await sendMessage(page, "DELEGATE SHOW Page from a subagent");
  await expect(shownTitle(page)).toHaveText("Page from a subagent", { timeout: 60_000 });
  await waitForTurnToEnd(page);

  const subagent = page.locator(".timeline .tool.subagent");
  await expect(subagent).toHaveCount(1);
  await expect(subagent.locator(".subagent-task")).toHaveText("Scripted subagent");
  await expect(subagent).toHaveClass(/subagent-done/);
  await subagent.locator(":scope > summary").click();
  await expect(subagent.locator(".subagent-work .tool")).toHaveCount(1);
  await expect(subagent.locator(".subagent-work .message.agent")).toHaveCount(1);
  const subagentReply = ((await subagent.locator(".subagent-work .message.agent").textContent()) ?? "").trim();
  await expect(page.locator(".timeline:visible .message.agent:not(.subagent-work .message)").filter({ hasText: subagentReply })).toHaveText(
    /^(?:Tool result: <subagent |Echo: <background-result kind="subagent" )/,
  );
});

const roomComposer = (page: Page, room: string) => page.getByRole("textbox", { name: `Write in ${room}, @ tags an agent…` });

/** The canvas tools offered with the conversation's request that holds `marker`, by their own names. */
const canvasToolsOfferedWith = (marker: string) =>
  model
    .toolsOfferedWith(marker)
    .filter((name) => name.includes("canvas"))
    .map((name) => name.replace(/^.*canvas[_-]/, ""))
    .toSorted();

const openNewRoom = (page: Page, room: string) => createRoom(page, room, [PROFILE]);

/** Tags the agent from the @ menu and puts `line` on a line of its own, the last of the prompt the scripted model reads. */
async function tagInRoom(page: Page, room: string, line: string, answered?: string) {
  await roomComposer(page, room).fill(`@${PROFILE.slice(0, 2)}`);
  await page.getByRole("listbox", { name: "Agents and people of the room" }).getByRole("option", { name: `@${PROFILE}` }).click();
  await roomComposer(page, room).fill(`@${PROFILE}\n${line}`);
  await roomComposer(page, room).press("Enter");
  const summary = page.locator(".room-timeline .room-entry", { hasText: line }).last().locator(".room-thread-summary");
  if (answered) await expect(summary).toContainText(answered, { timeout: 60_000 });
  else await expect(summary).toBeVisible({ timeout: 60_000 });
}

const ROOM_TOOLS = ["ask", "room_canvas", "room_history", "room_react", "room_tag", "show"];

async function expectRoomKeepsItsTools(page: Page, room: string) {
  const marker = `tools of ${room}`;
  await tagInRoom(page, room, marker);
  expect(canvasToolsOfferedWith(marker)).toEqual(ROOM_TOOLS);
  await tagInRoom(page, room, `SHOW Page of ${room}`, "Tool result: ");
  await expect(shownTitle(page)).toHaveText(`Page of ${room}`);
}

async function expectOwnersConversationKeepsItsTools(page: Page, conversationId: string, name: string) {
  await open(page, conversationId);
  const marker = `tools of ${name}`;
  await sendMessage(page, marker);
  await waitForTurnToEnd(page);
  const offered = canvasToolsOfferedWith(marker);
  expect(offered).toEqual(expect.arrayContaining(["ask", "show", "title_conversation", "usage_stats", "when_done"]));
  expect(offered).not.toContain("room_history");
  expect(offered).not.toContain("room_tag");
  await sendMessage(page, `CALL title_conversation {"title":"Titled ${name}"}`);
  await waitForTurnToEnd(page);
  await expect(page.locator(`li[data-reorder-id="${conversationId}"]`)).toContainText(`Titled ${name}`);
  await sendMessage(page, `SHOW Page of ${name}`);
  await expect(shownTitle(page)).toHaveText(`Page of ${name}`, { timeout: 60_000 });
  await waitForTurnToEnd(page);
}

test("an owner's conversation and a room's on one opencode profile and folder each keep exactly their own canvas tools, whichever started first", async ({ page }) => {
  test.setTimeout(360_000);
  await signIn(page, host);

  await test.step("the owner's conversation first, then the room's", async () => {
    const owners = await startedConversation(page);
    await openNewRoom(page, "Lobby");
    await tagInRoom(page, "Lobby", "hello from the lobby");
    await expectRoomKeepsItsTools(page, "Lobby");
    await expectOwnersConversationKeepsItsTools(page, owners, "the owner's first conversation");
  });

  await test.step("the room's conversation first, then the owner's", async () => {
    await openNewRoom(page, "Annex");
    await tagInRoom(page, "Annex", "hello from the annex");
    const owners = await startedConversation(page);
    await expectOwnersConversationKeepsItsTools(page, owners, "the owner's second conversation");
    await roomCard(page, "Annex").click();
    await expect(page.getByRole("heading", { name: "# Annex" })).toBeVisible();
    await expectRoomKeepsItsTools(page, "Annex");
  });
});

test("an opencode conversation keeps its canvas and plugin tools across a host restart and after deleting a sibling conversation", async ({ page }) => {
  test.setTimeout(240_000);
  await signIn(page, host);
  const kept = await startedConversation(page);

  await test.step("the plugin tool and ask work in a fresh opencode session", async () => {
    await sendMessage(page, 'CALL pet {"name":"Mittens"}');
    await waitForTurnToEnd(page);
    await expect(lastAgentMessage(page)).toContainText("Tool result: Purred for Mittens");

    await sendMessage(page, "ASK Treat before restart");
    await expect(page.locator(".ask")).toBeVisible({ timeout: 60_000 });
    await answerCanvasQuestion(page, "Blue");
    await waitForTurnToEnd(page);
    await expect(lastAgentMessage(page)).toContainText("Blue");
  });

  await test.step("after a host restart, the resumed conversation still calls canvas plugin tools and ask", async () => {
    await host.restart();
    await reloadFromRestartedHost(page);
    await open(page, kept);

    await sendMessage(page, 'CALL pet {"name":"Luna"}');
    await waitForTurnToEnd(page);
    await expect(lastAgentMessage(page)).toContainText("Tool result: Purred for Luna");
    expect(canvasToolsOfferedWith('CALL pet {"name":"Luna"}')).toContain("pet");

    await sendMessage(page, "ASK Treat after restart");
    await expect(page.locator(".ask")).toBeVisible({ timeout: 60_000 });
    await answerCanvasQuestion(page, "Blue");
    await waitForTurnToEnd(page);
    await expect(lastAgentMessage(page)).toContainText("Blue");
  });

  await test.step("deleting a sibling conversation on the same opencode profile and folder leaves the kept conversation's canvas tools working", async () => {
    const sibling = await startedConversation(page);
    await open(page, sibling);
    const deleteButton = page.locator(`li[data-reorder-id="${sibling}"]`).getByRole("button", { name: "Delete conversation" });
    await deleteButton.click();
    await deleteButton.click();
    await expect(page.locator(`li[data-reorder-id="${sibling}"]`)).toHaveCount(0);

    await open(page, kept);
    await sendMessage(page, 'CALL pet {"name":"AfterDelete"}');
    await waitForTurnToEnd(page);
    await expect(lastAgentMessage(page)).toContainText("Tool result: Purred for AfterDelete");
    await sendMessage(page, "SHOW Still works after sibling delete");
    await expect(shownTitle(page)).toHaveText("Still works after sibling delete", { timeout: 60_000 });
    await waitForTurnToEnd(page);
  });
});
