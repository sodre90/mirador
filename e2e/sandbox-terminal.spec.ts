import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { release } from "node:os";
import { dirname, join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { MODEL_KEY_VARIABLES } from "../shared/sandbox.ts";
import { addWorkspace, clickWorkspaceButton, createProfile, signIn, workspaceCard } from "./helpers.ts";
import { shellTabName } from "./terminal-shell.ts";
import { bunProgramPath, TestHost, writeBunProgram } from "./test-host.ts";

const sandboxesRunHere = process.platform === "darwin" && process.arch === "arm64" && Number(release().split(".")[0]) >= 25;
const noInheritedModelKey = Object.fromEntries(MODEL_KEY_VARIABLES.map((variable) => [variable, ""]));
const host = new TestHost({ fakePrograms: true, environment: () => ({ ...noInheritedModelKey, ANTHROPIC_BASE_URL: "http://127.0.0.1:9", MIRADOR_SANDBOX: fakeContainer() }) });
const fakeContainer = () => bunProgramPath(join(host.root, "fake-container"), "container");
const containerState = () => join(host.root, "fake-container-state");
const startFailsBy = () => join(host.root, "no-vm-starts");
const HOME_IN_VM = "/tmp/mirador-home";
/** The first sandbox here is set up before its VM starts: its image built and its tools installed, each a run of the fake `container`. */
const SANDBOX_SET_UP_WITHIN_MS = 60_000;

test.describe.configure({ mode: "serial" });

test.beforeAll(async ({ browser }) => {
  mkdirSync(containerState(), { recursive: true });
  writeBunProgram(dirname(fakeContainer()), "container", join(import.meta.dirname, "fake-container.ts"), { FAKE_CONTAINER_STATE: containerState(), FAKE_CONTAINER_START_FAILS_BY: startFailsBy() });
  mkdirSync(host.fakeProgramsDir, { recursive: true });
  const claude = join(host.fakeProgramsDir, "claude");
  writeFileSync(claude, '#!/bin/sh\necho "2.1.330 (Claude Code)"\n');
  chmodSync(claude, 0o755);
  mkdirSync(host.projectDir, { recursive: true });
  execFileSync("git", ["init", "-q", host.projectDir]);
  await host.start();
  const page = await browser.newPage();
  await signIn(page, host);
  await addWorkspace(page, host.projectDir);
  const profiles = await createProfile(page, "Builder", "ANTHROPIC_API_KEY=sk-e2e-sandbox-terminal-key-4321", "", "Claude Code");
  await profiles.getByRole("button", { name: "Close" }).click();
  await page.close();
});
test.afterAll(async () => {
  await host.stop();
  await host.cleanUp();
});

const projectCard = (page: Page) => workspaceCard(page, host.projectDir);
const tabs = (page: Page) => page.getByRole("tab");
const screen = (page: Page) => page.locator(".terminal-pane .terminal-splits.shown .xterm-rows");
const headerMark = (page: Page) => page.locator(".chat-header:visible .conversation-sandbox .sandboxed-mark");

/** Each `exec -it` the fake `container` got: a shell started on a terminal of a VM. */
const shellsStartedInVm = (): string[][] => {
  const log = join(containerState(), "calls.log");
  const calls: string[][] = existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line)) : [];
  return calls.filter(([command, flag]) => command === "exec" && flag === "-it");
};

async function runInTerminal(page: Page, command: string) {
  await page.locator(".terminal-pane .terminal-splits.shown .xterm").click();
  await page.keyboard.type(command);
  await page.keyboard.press("Enter");
}

/** Says the home of the shell that runs it, the VM's or this computer's, worked out so the line typed never shows it. */
const sayHome = (label: string) => `echo ${label}-$((6*7))-$HOME`;

async function turnSandboxOn(page: Page, card: Locator) {
  await clickWorkspaceButton(card, "Sandbox…");
  const dialog = page.getByRole("dialog", { name: "Sandbox for project" });
  await expect(dialog.getByText("Checking whether this workspace can have a sandbox…")).toBeHidden();
  await dialog.getByRole("switch", { name: "Run this workspace's agents in a sandbox" }).check();
  await dialog.getByRole("button", { name: "Done" }).click();
}

async function startConversation(page: Page) {
  const previousUrl = page.url();
  await projectCard(page).getByRole("button", { name: "+ New conversation" }).click();
  await expect(page).not.toHaveURL(previousUrl);
}

test("a sandboxed conversation's terminal runs a shell in its sandbox, says why where the sandbox can't start, comes back there after a restart, and closes once the conversation moves out", async ({ page }) => {
  test.skip(!sandboxesRunHere, "Sandboxes run on macOS 26 on Apple silicon only.");
  test.setTimeout(120_000);
  await signIn(page, host);
  const card = projectCard(page);
  await card.getByLabel("Agent", { exact: true }).selectOption({ label: "Builder · Claude Code" });
  await turnSandboxOn(page, card);
  await startConversation(page);
  await expect(headerMark(page)).toHaveText("Sandboxed");

  await test.step("where the sandbox can't start, the terminal says why and runs no shell of this computer", async () => {
    writeFileSync(startFailsBy(), "");
    await page.getByRole("button", { name: "Show terminal" }).click();
    await expect(tabs(page)).toHaveText(["bash"]);
    await expect(screen(page)).toContainText("No shell could start in the sandbox", { timeout: SANDBOX_SET_UP_WITHIN_MS });
    await expect(screen(page)).toContainText("no memory left for it");
    await runInTerminal(page, sayHome("unsandboxed"));
    await page.waitForTimeout(500);
    await expect(screen(page)).not.toContainText("unsandboxed-42");
    expect(shellsStartedInVm()).toEqual([]);
    await tabs(page).first().click({ button: "middle" });
    await expect(tabs(page)).toHaveCount(0);
    rmSync(startFailsBy());
  });

  await test.step("once it can, a new terminal's shell runs in the VM, in the project folder, as the agents do", async () => {
    await page.getByRole("button", { name: "New terminal tab" }).click();
    await expect(tabs(page)).toHaveText(["bash"]);
    await runInTerminal(page, sayHome("first"));
    await expect(screen(page)).toContainText(`first-42-${HOME_IN_VM}`);
    await expect(screen(page)).not.toContainText("Starting the sandbox…");
    const [shell] = shellsStartedInVm();
    expect(shell![shell!.indexOf("-w") + 1]).toBe(realpathSync(host.projectDir));
    expect(shell!.slice(shell!.indexOf("--") + 1)).toEqual(["/bin/bash"]);
  });

  await test.step("a middle-click names the command that runs in the VM and keeps the tab, then closes it once asked again", async () => {
    await page.getByRole("button", { name: "New terminal tab" }).click();
    await expect(tabs(page)).toHaveText(["bash", "bash 2"]);
    await runInTerminal(page, "echo busy-$((6*7)); sleep 300");
    await expect(screen(page)).toContainText("busy-42");
    await tabs(page).nth(1).click({ button: "middle" });
    const closeTab = page.locator(".terminal-tab.active .close-tab");
    await expect(closeTab).toHaveAttribute("data-hint", /^sleep runs in this tab/);
    await expect(tabs(page)).toHaveCount(2);
    await tabs(page).nth(1).click({ button: "middle" });
    await expect(tabs(page)).toHaveText(["bash"]);
  });

  await test.step("after the host restarts, the tab comes back with a new shell in the VM, under what the old one showed", async () => {
    await host.restart();
    await page.reload();
    await expect(tabs(page)).toHaveText(["bash"]);
    await expect(screen(page)).toContainText(`first-42-${HOME_IN_VM}`);
    await runInTerminal(page, sayHome("again"));
    await expect(screen(page)).toContainText(`again-42-${HOME_IN_VM}`);
    expect(shellsStartedInVm()).toHaveLength(3);
  });

  await test.step("moved out of the sandbox, confirmed where its agent had a session to forget, the conversation's shell there closes, and its next one runs on this computer", async () => {
    await headerMark(page).click();
    await page.getByRole("menu", { name: "Where this conversation's agent runs" }).getByRole("menuitemcheckbox", { name: "Run in the sandbox" }).click();
    const movedOut = headerMark(page).filter({ hasText: "On this computer" });
    const moveItOut = page.getByRole("alertdialog", { name: "Where this conversation's agent runs" }).getByRole("button", { name: "Move it out" });
    await expect(moveItOut.or(movedOut)).toBeVisible();
    if (await moveItOut.isVisible()) await moveItOut.click();
    await expect(movedOut).toBeVisible();
    await expect(tabs(page)).toHaveCount(0);

    await page.getByRole("button", { name: "Start a shell" }).click();
    await expect(tabs(page)).toHaveText([shellTabName]);
    await runInTerminal(page, sayHome("here"));
    await expect(screen(page)).toContainText("here-42-");
    await expect(screen(page)).not.toContainText(`here-42-${HOME_IN_VM}`);
    expect(shellsStartedInVm()).toHaveLength(3);
  });
});
