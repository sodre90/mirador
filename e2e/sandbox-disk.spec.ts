import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { release } from "node:os";
import { dirname, join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { addWorkspace, clickWorkspaceButton, createProfile, lastAgentMessage, openSettings, sendMessage, signIn, waitForTurnToEnd, workspaceCard } from "./helpers.ts";
import { bunProgramPath, TestHost, writeBunProgram } from "./test-host.ts";

const sandboxesRunHere = process.platform === "darwin" && process.arch === "arm64" && Number(release().split(".")[0]) >= 25;

const host = new TestHost({
  fakePrograms: true,
  environment: () => ({ ANTHROPIC_BASE_URL: "http://127.0.0.1:9", MIRADOR_SANDBOX: fakeContainer(), MIRADOR_ROOM_AGENT_IDLE_MS: "1000" }),
});
const fakeContainer = () => bunProgramPath(join(host.root, "fake-container"), "container");
const containerState = () => join(host.root, "fake-container-state");
const promptsFile = () => join(host.root, "prompts");
const promptsSoFar = () => (existsSync(promptsFile()) ? readFileSync(promptsFile(), "utf8") : "");

const NODE_IMAGE = "docker.io/library/node:22-bookworm-slim";
const BUSY_RUNNING = "Nothing can be removed while a sandbox runs. Sandboxes stop a little while after their agents finish.";

test.describe.configure({ mode: "serial" });

test.beforeAll(async ({ browser }) => {
  mkdirSync(host.fakeProgramsDir, { recursive: true });
  mkdirSync(containerState(), { recursive: true });
  writeBunProgram(dirname(fakeContainer()), "container", join(import.meta.dirname, "fake-container.ts"), { FAKE_CONTAINER_STATE: containerState(), FAKE_ACP_PROMPTS: promptsFile() });
  const claude = join(host.fakeProgramsDir, "claude");
  writeFileSync(claude, `#!/bin/sh\necho "2.1.330 (Claude Code)"\n`);
  chmodSync(claude, 0o755);
  mkdirSync(host.projectDir, { recursive: true });
  execFileSync("git", ["init", "-q", host.projectDir]);
  await host.start();
  const page = await browser.newPage();
  await signIn(page, host);
  await addWorkspace(page, host.projectDir);
  const profiles = await createProfile(page, "Builder", "ANTHROPIC_API_KEY=sk-e2e-sandbox-disk-key-8765", "", "Claude Code");
  await profiles.getByRole("button", { name: "Close" }).click();
  await page.close();
});
test.afterAll(async () => {
  await host.stop();
  await host.cleanUp();
});

const projectCard = (page: Page) => workspaceCard(page, host.projectDir);

const loggedCalls = (name: string): string[][] => {
  const log = join(containerState(), name);
  return existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line)) : [];
};
const pullsOf = (image: string) => loggedCalls("calls.log").filter((call) => call[0] === "image" && call[1] === "pull" && call.at(-1) === image);
const claudeCodeInstalls = () => loggedCalls("installs.log").filter((run) => run.some((argument) => argument.includes("@anthropic-ai/claude-code@")));

async function keptForSandboxes(page: Page) {
  const settings = await openSettings(page, "Agents");
  const section = settings.locator(".sandbox-disk-settings");
  await expect(section.locator(".sandbox-disk-looking")).toHaveCount(0);
  return { settings, section };
}

const keptRow = (section: Locator, name: string) => section.locator("li.sandbox-kept").filter({ has: section.page().locator(".sandbox-kept-name").getByText(name, { exact: true }) });

async function expectUsedBy(section: Locator, name: string, usedBy: string) {
  await expect(keptRow(section, name).locator(".sandbox-kept-used")).toHaveText(usedBy);
}

test("Settings lists what sandboxes keep on this computer with its size and what uses it, removes nothing while a VM runs, and what is removed comes back as a sandbox needs it", async ({ page }) => {
  test.skip(!sandboxesRunHere, "Sandboxes run on macOS 26 on Apple silicon only.");
  await signIn(page, host);
  const card = projectCard(page);
  await card.getByLabel("Agent", { exact: true }).selectOption({ label: "Builder · Claude Code" });
  await clickWorkspaceButton(card, "Sandbox…");
  const sandbox = page.getByRole("dialog", { name: "Sandbox for project" });
  await expect(sandbox.getByText("Checking whether this workspace can have a sandbox…")).toBeHidden();
  await sandbox.getByRole("switch", { name: "Run this workspace's agents in a sandbox" }).check();
  await sandbox.getByRole("button", { name: "Done" }).click();
  await expect(sandbox).toBeHidden();

  const previousUrl = page.url();
  await card.getByRole("button", { name: "+ New conversation" }).click();
  await expect(page).not.toHaveURL(previousUrl);
  const turnMayEnd = join(host.root, "turn-may-end");
  await sendMessage(page, `WRITE ${JSON.stringify([{ waitFor: turnMayEnd }])}`);
  await expect.poll(promptsSoFar, { timeout: 60_000 }).toContain(turnMayEnd);

  await test.step("while the VM runs, each thing is listed with its size and what uses it, and none can be removed", async () => {
    const { settings, section } = await keptForSandboxes(page);
    await expect(section.getByRole("heading", { name: "Kept for sandboxes" })).toBeVisible();
    await expect(section.locator(".sandbox-disk-busy")).toHaveText(BUSY_RUNNING);
    await expectUsedBy(section, "Mirador's base image", "Used by project");
    await expect(keptRow(section, "Mirador's base image").locator(".sandbox-kept-size")).toHaveText("50 MB download, more on disk");
    await expectUsedBy(section, "node:22-bookworm-slim", "Used by installs of the agents' programs");
    await expectUsedBy(section, "alpine:3.22", "Used by installs of the agents' programs");
    await expectUsedBy(section, "mirador-guard", "Used by every sandbox");
    await expectUsedBy(section, "Node.js 22", "Used by every sandbox");
    await expectUsedBy(section, "Claude Code 2.1.330", "Used by Builder and Claude Code");
    await expect(section.getByRole("button", { name: "Remove Claude Code 2.1.330" })).toBeDisabled();
    await expect(section.getByRole("button", { name: "Remove node:22-bookworm-slim" })).toBeDisabled();
    await settings.getByRole("button", { name: "Close" }).click();
  });

  writeFileSync(turnMayEnd, "");
  await waitForTurnToEnd(page);

  await test.step("once the VM has stopped, removing an image deletes it and a tool's folder goes", async () => {
    const { settings, section } = await keptForSandboxes(page);
    const removeNode = section.getByRole("button", { name: "Remove node:22-bookworm-slim" });
    await expect(async () => {
      await section.getByRole("button", { name: "Look again" }).click();
      await expect(removeNode).toBeEnabled({ timeout: 1_000 });
    }).toPass({ timeout: 30_000 });
    await expect(section.locator(".sandbox-disk-busy")).toHaveCount(0);
    await removeNode.click();
    await expect(keptRow(section, "node:22-bookworm-slim")).toHaveCount(0);
    expect(loggedCalls("calls.log")).toContainEqual(["image", "delete", NODE_IMAGE]);
    await section.getByRole("button", { name: "Remove Claude Code 2.1.330" }).click();
    await expect(keptRow(section, "Claude Code 2.1.330")).toHaveCount(0);
    await expect(keptRow(section, "Mirador's base image")).toHaveCount(1);
    await settings.getByRole("button", { name: "Close" }).click();
  });

  await test.step("the next turn pulls the image and installs the tool again, and both are listed once more", async () => {
    const pullsBefore = pullsOf(NODE_IMAGE).length;
    const installsBefore = claudeCodeInstalls().length;
    await sendMessage(page, "SAY Back again.");
    await waitForTurnToEnd(page);
    await expect(lastAgentMessage(page)).toHaveText("Back again.");
    expect(pullsOf(NODE_IMAGE)).toHaveLength(pullsBefore + 1);
    expect(claudeCodeInstalls()).toHaveLength(installsBefore + 1);
    const { section } = await keptForSandboxes(page);
    await expectUsedBy(section, "node:22-bookworm-slim", "Used by installs of the agents' programs");
    await expectUsedBy(section, "Claude Code 2.1.330", "Used by Builder and Claude Code");
  });
});
