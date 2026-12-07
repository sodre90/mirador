import { execFileSync } from "node:child_process";
import { chmodSync, cpSync, mkdirSync, writeFileSync } from "node:fs";
import { release } from "node:os";
import { dirname, join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { MODEL_KEY_VARIABLES } from "../shared/sandbox.ts";
import { addWorkspace, callCanvasTool, clickWorkspaceButton, createProfile, lastAgentMessage, sendMessage, signIn, waitForTurnToEnd, workspaceCard } from "./helpers.ts";
import { bunProgramPath, TestHost, writeBunProgram } from "./test-host.ts";

const sandboxesRunHere = process.platform === "darwin" && process.arch === "arm64" && Number(release().split(".")[0]) >= 25;
const KEY = "sk-e2e-sandbox-plugins-key-1357";
const noInheritedModelKey = Object.fromEntries(MODEL_KEY_VARIABLES.map((variable) => [variable, ""]));

const host = new TestHost({
  fakePrograms: true,
  environment: () => ({ ...noInheritedModelKey, ANTHROPIC_BASE_URL: "http://127.0.0.1:9", MIRADOR_SANDBOX: fakeContainer() }),
});
const fakeContainer = () => bunProgramPath(join(host.root, "fake-container"), "container");
const containerState = () => join(host.root, "fake-container-state");
const promptsFile = () => join(host.root, "prompts");
const boardFolder = () => join(host.dataDir, "plugins", "board");
const counterFolder = () => join(host.dataDir, "plugins", "counter");

test.describe.configure({ mode: "serial" });

function writeFakeContainer() {
  mkdirSync(containerState(), { recursive: true });
  writeBunProgram(dirname(fakeContainer()), "container", join(import.meta.dirname, "fake-container.ts"), {
    FAKE_CONTAINER_STATE: containerState(),
    FAKE_ACP_PROMPTS: promptsFile(),
  });
  const claude = join(host.fakeProgramsDir, "claude");
  writeFileSync(claude, `#!/bin/sh\necho "2.1.330 (Claude Code)"\n`);
  chmodSync(claude, 0o755);
}

test.beforeAll(async () => {
  mkdirSync(host.fakeProgramsDir, { recursive: true });
  writeFakeContainer();
  cpSync(join(import.meta.dirname, "..", "tests", "fixtures", "canvas-plugins", "board"), boardFolder(), { recursive: true });
  cpSync(join(import.meta.dirname, "..", "tests", "fixtures", "apps", "counter"), counterFolder(), { recursive: true });
  mkdirSync(host.projectDir, { recursive: true });
  execFileSync("git", ["init", "-q", host.projectDir]);
  writeFileSync(join(host.projectDir, "count.counter"), JSON.stringify({ count: 2 }));
  execFileSync("git", ["-C", host.projectDir, "add", "count.counter"]);
  execFileSync("git", ["-C", host.projectDir, "-c", "user.name=e2e", "-c", "user.email=e2e@example.com", "commit", "-q", "-m", "first"]);
  await host.start();
});

test.afterAll(async () => {
  await host.stop();
  await host.cleanUp();
});

const projectCard = (page: Page) => workspaceCard(page, host.projectDir);
const sandboxDialog = (page: Page) => page.getByRole("dialog", { name: "Sandbox for project" });
const sandboxSwitch = (dialog: Locator) => dialog.getByRole("switch", { name: "Run this workspace's agents in a sandbox" });
const sandboxTab = (dialog: Locator, name: string) => dialog.getByRole("tab", { name, exact: true });
const pageView = (page: Page) => page.frameLocator(".canvas-panel:visible .canvas-body > .canvas-frame.plugin iframe");
const appView = (page: Page) => page.frameLocator(".canvas-panel:visible .app-view .canvas-frame.app iframe");

async function openSandbox(page: Page) {
  const card = projectCard(page);
  const mark = card.locator(".workspace-sandboxed");
  if ((await mark.count()) > 0) await mark.click();
  else await clickWorkspaceButton(card, "Sandbox…");
  const dialog = sandboxDialog(page);
  await expect(dialog.getByText("Checking whether this workspace can have a sandbox…")).toBeHidden();
  return dialog;
}

async function startConversation(page: Page) {
  const previousUrl = page.url();
  await projectCard(page).getByRole("button", { name: "+ New conversation" }).click();
  await expect(page).not.toHaveURL(previousUrl);
  return page.url().match(/#\/c\/(.+)$/)![1]!;
}

async function listTools(conversationId: string): Promise<string[]> {
  const response = await fetch(`${host.origin}/mcp/${conversationId}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${host.canvasTokenOf(conversationId)}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2025-11-25",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
  });
  const body = await response.text();
  const payload = body.split("\n").find((line) => line.startsWith("data: "))?.slice("data: ".length) ?? body;
  return (JSON.parse(payload).result.tools as { name: string }[]).map(({ name }) => name).sort();
}

test("owner opts canvas and app plugins into a workspace sandbox, uses them on the canvas, and turns them off again", async ({ page }) => {
  test.skip(!sandboxesRunHere, "Sandboxes run on macOS 26 on Apple silicon only.");
  await signIn(page, host);
  await addWorkspace(page, host.projectDir);
  const profiles = await createProfile(page, "Builder", `ANTHROPIC_API_KEY=${KEY}`, "", "Claude Code");
  await profiles.getByRole("button", { name: "Close" }).click();
  await projectCard(page).getByLabel("Agent", { exact: true }).selectOption({ label: "Builder · Claude Code" });

  await test.step("turn the workspace sandbox on", async () => {
    const dialog = await openSandbox(page);
    await sandboxSwitch(dialog).check();
    await expect(sandboxTab(dialog, "Plugins")).toBeVisible();
    await dialog.getByRole("button", { name: "Done" }).click();
    await expect(dialog).toBeHidden();
  });

  const conversationId = await startConversation(page);
  await expect(page.locator(".chat-header:visible .conversation-sandboxed")).toHaveText("Sandboxed");

  await test.step("before opting in, the sandboxed conversation has only show and ask", async () => {
    await sendMessage(page, "SAY Sandboxed ready");
    await waitForTurnToEnd(page);
    await expect(lastAgentMessage(page)).toContainText("Sandboxed ready");
    expect(await listTools(conversationId)).toEqual(["ask", "show"]);
  });

  await test.step("owner turns on Board and Counter under Sandbox › Plugins", async () => {
    const dialog = await openSandbox(page);
    await sandboxTab(dialog, "Plugins").click();

    const boardSwitch = dialog.getByRole("switch", { name: "Use Board in this sandbox" });
    const counterSwitch = dialog.getByRole("switch", { name: "Use Counter in this sandbox" });
    await expect(boardSwitch).not.toBeChecked();
    await expect(counterSwitch).not.toBeChecked();

    await boardSwitch.click();
    await expect(boardSwitch).toBeChecked();
    await expect(counterSwitch).toBeEnabled();

    await boardSwitch.click();
    await expect(boardSwitch).not.toBeChecked();
    await expect(dialog.locator(".room-starts-afresh")).toHaveCount(0);
    await expect(dialog.getByRole("button", { name: "Done" })).toBeEnabled();

    await boardSwitch.click();
    await counterSwitch.click();
    await expect(boardSwitch).toBeChecked();
    await expect(counterSwitch).toBeChecked();
    await expect(dialog.getByRole("button", { name: "Done" })).toBeDisabled();

    await sandboxTab(dialog, "General").click();
    await expect(dialog.locator(".workspace-sandbox-switch .room-starts-afresh")).toBeVisible();
    await sandboxTab(dialog, "Plugins").click();
    await expect(dialog.locator(".workspace-sandbox-page .room-starts-afresh")).toBeVisible();

    await dialog.getByRole("button", { name: "Change" }).click();
    await expect(boardSwitch).toBeChecked();
    await expect(counterSwitch).toBeChecked();

    await dialog.getByRole("button", { name: "Done" }).click();
    await expect(dialog).toBeHidden();
  });

  await test.step("opted-in canvas and app plugin tools appear and render on the canvas, while host tools stay hidden", async () => {
    await expect.poll(() => listTools(conversationId)).toEqual(expect.arrayContaining(["show_card", "app_open"]));
    const tools = await listTools(conversationId);
    expect(tools).not.toContain("when_done");
    expect(tools).not.toContain("plugin_install");

    expect(await callCanvasTool(host, conversationId, "show_card", { title: "PR Review", text: "Opted-in card" })).toMatch(/^Shown as /);
    await expect(pageView(page).locator("#title")).toHaveText("PR Review");
    await expect(pageView(page).locator("#text")).toHaveText("Opted-in card (pressed 0 times)");

    expect(await callCanvasTool(host, conversationId, "app_open", { app: "counter", file: "count.counter" })).toContain("Counter is open on count.counter");
    await expect(appView(page).locator("#count")).toHaveText("2");
  });

  await test.step("turning Board off removes its tools while keeping Counter enabled", async () => {
    const dialog = await openSandbox(page);
    await sandboxTab(dialog, "Plugins").click();
    const boardSwitch = dialog.getByRole("switch", { name: "Use Board in this sandbox" });
    await boardSwitch.click();
    await dialog.getByRole("button", { name: "Change" }).click();
    await expect(boardSwitch).not.toBeChecked();
    await dialog.getByRole("button", { name: "Done" }).click();
    await expect(dialog).toBeHidden();

    await expect.poll(() => listTools(conversationId)).not.toContain("show_card");
    expect(await listTools(conversationId)).toContain("app_open");
  });
});
