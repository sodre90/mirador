import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { FakeClaudeApi, fakeClaudeEnvironment } from "./fake-claude-api.ts";
import { addWorkspace, createProfile, createRoom, inviteIntoRoom, joinRoom, nameMachine, nameOwnProfile, reachedAtOwnPort, roomCard, signIn } from "./helpers.ts";
import { codexProgram, ScriptedModel, scriptedCodexEnvironment } from "./scripted-model.ts";
import { TestHost } from "./test-host.ts";

test.describe.configure({ mode: "serial" });

const codex = codexProgram();

const api = new FakeClaudeApi();
const model = new ScriptedModel();
const owners = new TestHost({ environment: (port) => ({ ...reachedAtOwnPort(port), ...fakeClaudeEnvironment(api) }) });
const mias = new TestHost();
const MIAS_SECRET = "CODEX-SECRET-ON-MIAS-COMPUTER";

let ann: Page;
let mia: Page;

test.beforeAll(async ({ browser }) => {
  if (!codex) return;
  api.limited = false;
  await Promise.all([api.start(), model.start()]);
  await Promise.all([owners.start(), mias.start()]);
  writeFileSync(join(owners.projectDir, "notes.txt"), "Sow the beets\n");

  ann = await (await browser.newContext()).newPage();
  mia = await (await browser.newContext()).newPage();
});

test.afterAll(async () => {
  if (!codex) return;
  await Promise.all([owners.stop(), mias.stop()]);
  await Promise.all([owners.cleanUp(), mias.cleanUp()]);
  api.stop();
  model.stop();
});

test.skip(!codex, "codex is not installed");

test("Mia brings her Codex agent to work in the room's workspace: it reads and edits there after Ann's OK, and leaks nothing of Mia's setup", async () => {
  test.setTimeout(120_000);
  await signIn(ann, owners);
  await nameOwnProfile(ann, "Ann");
  await addWorkspace(ann, owners.projectDir);
  await nameMachine(ann, "Ann's machine");
  const annProfiles = await createProfile(ann, "Claude", "", "");
  await annProfiles.getByRole("button", { name: "Close" }).click();
  await createRoom(ann, "Garden", ["Claude"]);
  const invite = await inviteIntoRoom(ann, "Garden", { role: "Member" });

  await signIn(mia, mias);
  await nameOwnProfile(mia, "Mia");
  await addWorkspace(mia, mias.projectDir);
  const codexEnv = scriptedCodexEnvironment(model, mias.root);
  const miasCodexHome = join(mias.root, "codex-home");
  mkdirSync(miasCodexHome, { recursive: true });
  writeFileSync(join(miasCodexHome, "AGENTS.md"), `${MIAS_SECRET}\n`);
  const miaProfiles = await createProfile(mia, "Codexer", codexEnv, "", "Codex");
  await miaProfiles.getByRole("button", { name: "Close" }).click();
  await expect(await joinRoom(mia, invite)).toHaveCount(0);

  const joined = roomCard(mia, "Garden").and(mia.locator(".joined-room"));
  await joined.hover();
  await joined.getByRole("button", { name: "More for Garden" }).click();
  await mia.getByRole("menuitem", { name: "Bring an agent…" }).click();
  const dialog = mia.getByRole("dialog", { name: "Bring an agent into Garden" });
  await dialog.getByRole("combobox", { name: /^Agent/ }).selectOption({ label: "Codexer" });
  await dialog.getByRole("combobox", { name: /^Workspace/ }).selectOption({ label: "The room's workspace, on Ann's machine" });
  await dialog.getByLabel("Any time").check();
  await dialog.getByRole("button", { name: "Bring", exact: true }).click();
  await expect(dialog).toHaveCount(0);

  await roomCard(ann, "Garden").click();
  const accessCard = ann.locator("[data-workspace-access-asked]");
  await expect(accessCard).toContainText("Codexer (Mia) asks to work in this room's workspace");
  await accessCard.getByRole("button", { name: "Let it work here" }).click();
  await expect(accessCard).toHaveCount(0);

  const composer = ann.getByRole("textbox", { name: "Write in Garden, @ tags an agent…" });
  const answers = ann.locator(".room-timeline .room-entry").filter({ has: ann.locator(".room-thread-summary", { hasText: "Codexer (Mia)" }) });
  const giveTask = async (line: string) => {
    await composer.fill("@Co");
    await ann.getByRole("listbox", { name: "Agents and people of the room" }).getByRole("option", { name: "@Codexer (Mia)" }).click();
    await composer.fill(`@Codexer (Mia)\n${line}`);
    await composer.press("Enter");
  };

  await giveTask('CALL room_read {"path":"notes.txt"}');
  await expect(answers.last().locator(".room-thread-summary-preview")).toContainText("Sow the beets", { timeout: 60_000 });

  await giveTask('CALL room_edit {"path":"notes.txt","old":"beets","new":"carrots"}');
  const callCard = ann.locator("[data-workspace-call-asked]");
  await expect(callCard).toContainText("notes.txt", { timeout: 60_000 });
  await callCard.getByRole("button", { name: "Allow" }).click();
  await expect(answers.last().locator(".room-thread-summary-preview")).toContainText("Tool result:", { timeout: 60_000 });
  expect(readFileSync(join(owners.projectDir, "notes.txt"), "utf8")).toBe("Sow the carrots\n");

  const offered = model.toolsOfferedWith('CALL room_read {"path":"notes.txt"}');
  expect(offered.some((name) => name.includes("room_read"))).toBe(true);
  for (const forbidden of ["shell", "exec_command", "apply_patch", "view_image", "web_search"]) {
    expect(offered).not.toContain(forbidden);
  }
  expect(model.textsSent().some((sent) => sent.includes(MIAS_SECRET))).toBe(false);
  expect(existsSync(join(mias.dataDir, "brought-agents-config", "codex"))).toBe(true);
});
