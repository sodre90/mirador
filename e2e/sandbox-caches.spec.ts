import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { release } from "node:os";
import { dirname, join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { MODEL_KEY_VARIABLES } from "../shared/sandbox.ts";
import { mountsOfRun } from "../tests/guard-told.ts";
import { addWorkspace, clickWorkspaceButton, createProfile, signIn, workspaceCard } from "./helpers.ts";
import { bunProgramPath, TestHost, writeBunProgram } from "./test-host.ts";

const sandboxesRunHere = process.platform === "darwin" && process.arch === "arm64" && Number(release().split(".")[0]) >= 25;
const noInheritedModelKey = Object.fromEntries(MODEL_KEY_VARIABLES.map((variable) => [variable, ""]));
const host = new TestHost({ fakePrograms: true, environment: () => ({ ...noInheritedModelKey, ANTHROPIC_BASE_URL: "http://127.0.0.1:9", MIRADOR_SANDBOX: fakeContainer() }) });
const fakeContainer = () => bunProgramPath(join(host.root, "fake-container"), "container");
const containerState = () => join(host.root, "fake-container-state");
/** The first sandbox here is set up before its VM starts: its image built and its tools installed, each a run of the fake `container`. */
const SANDBOX_SET_UP_WITHIN_MS = 60_000;
const DOWNLOADED_BYTES = 5_000_000;

test.describe.configure({ mode: "serial" });

test.beforeAll(async ({ browser }) => {
  mkdirSync(containerState(), { recursive: true });
  writeBunProgram(dirname(fakeContainer()), "container", join(import.meta.dirname, "fake-container.ts"), { FAKE_CONTAINER_STATE: containerState() });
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
  const profiles = await createProfile(page, "Builder", "ANTHROPIC_API_KEY=sk-e2e-sandbox-caches-key-4321", "", "Claude Code");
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
const sandboxDialog = (page: Page) => page.getByRole("dialog", { name: "Sandbox for project" });
const caches = (dialog: Locator) => dialog.getByRole("region", { name: "Download caches" });
const keepSwitch = (dialog: Locator) => caches(dialog).getByRole("switch", { name: "Keep download caches" });
const keptSize = (dialog: Locator) => caches(dialog).locator(".sandbox-caches-size");
const clearButton = (dialog: Locator) => caches(dialog).getByRole("button", { name: "Clear" });

/** Each call the fake `container` got, by its arguments. */
const containerCalls = (): string[][] =>
  readFileSync(join(containerState(), "calls.log"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
const vmStarts = () => containerCalls().filter(([command, ...rest]) => command === "run" && rest.includes("--detach"));
const keptFolderMountedBy = (run: string[]) => mountsOfRun(run).find(({ source }) => source.endsWith("/caches"));
const linksHome = ([command, ...rest]: string[]) => command === "exec" && rest.some((argument) => argument.endsWith("/link-kept-caches.ts"));
const startsShell = ([command, flag]: string[]) => command === "exec" && flag === "-it";
const linksOfHome = () => containerCalls().filter(linksHome);

async function openSandbox(page: Page) {
  await clickWorkspaceButton(projectCard(page), "Sandbox…");
  const dialog = sandboxDialog(page);
  await expect(dialog.getByText("Checking whether this workspace can have a sandbox…")).toBeHidden();
  return dialog;
}

async function closeSandbox(dialog: Locator) {
  await dialog.getByRole("button", { name: "Done" }).click();
  await expect(dialog).toBeHidden();
}

async function shellInSandbox(page: Page, said: string) {
  await page.locator(".terminal-pane .terminal-splits.shown .xterm").click();
  await page.keyboard.type(`echo ${said}-$((6*7))`);
  await page.keyboard.press("Enter");
  await expect(screen(page)).toContainText(`${said}-42`, { timeout: SANDBOX_SET_UP_WITHIN_MS });
}

/** What a package manager in the VM would leave in its kept folder. */
const download = (keptFolder: string) => writeFileSync(join(keptFolder, "npm", "left-pad.tgz"), Buffer.alloc(DOWNLOADED_BYTES, 1));

test("a workspace's sandbox keeps its download caches between its VM's starts, shows the room they take, clears them, and keeps none once that is turned off", async ({ page }) => {
  test.skip(!sandboxesRunHere, "Sandboxes run on macOS 26 on Apple silicon only.");
  test.setTimeout(120_000);
  await signIn(page, host);
  const card = projectCard(page);
  await card.getByLabel("Agent", { exact: true }).selectOption({ label: "Builder · Claude Code" });
  let keptFolder = "";

  await test.step("turned on, the sandbox keeps its download caches unless the owner says otherwise", async () => {
    const dialog = await openSandbox(page);
    await dialog.getByRole("switch", { name: "Run this workspace's agents in a sandbox" }).check();
    await dialog.getByRole("tab", { name: "Folders", exact: true }).click();
    await expect(keepSwitch(dialog)).toBeChecked();
    await expect(keptSize(dialog)).toHaveText("0 MB kept");
    await closeSandbox(dialog);
  });

  await test.step("its VM mounts the folder kept for them, and its agents' home links to it before anything runs there", async () => {
    await card.getByRole("button", { name: "+ New conversation" }).click();
    await page.getByRole("button", { name: "Show terminal" }).click();
    await expect(tabs(page)).toHaveText(["bash"]);
    await shellInSandbox(page, "first");
    const [start] = vmStarts();
    keptFolder = keptFolderMountedBy(start!)!.source;
    expect(keptFolderMountedBy(start!)).toEqual({ source: keptFolder, target: keptFolder, readOnly: false });
    expect(readdirSync(keptFolder).sort()).toEqual(["bun-install-cache", "cache", "gradle-caches", "gradle-wrapper-dists", "maven-repository", "npm"]);
    const [link] = linksOfHome();
    expect(link!.slice(-2)).toEqual(["/tmp/mirador-home", keptFolder]);
    const calls = containerCalls();
    expect(calls.findIndex(linksHome)).toBeLessThan(calls.findIndex(startsShell));
  });

  await test.step("the settings show the room what was downloaded takes, and clear it while the VM runs on", async () => {
    download(keptFolder);
    const dialog = await openSandbox(page);
    await dialog.getByRole("tab", { name: "Folders", exact: true }).click();
    await expect(keptSize(dialog)).toHaveText("5 MB kept");
    await clearButton(dialog).click();
    await expect(keptSize(dialog)).toHaveText("0 MB kept");
    expect(readdirSync(join(keptFolder, "npm"))).toEqual([]);
    expect(vmStarts()).toHaveLength(1);
    await closeSandbox(dialog);
  });

  await test.step("turned off, what was kept is deleted, and the sandbox's next VM, here after the host started again, starts without the folder", async () => {
    download(keptFolder);
    const dialog = await openSandbox(page);
    await dialog.getByRole("tab", { name: "Folders", exact: true }).click();
    await keepSwitch(dialog).uncheck();
    await expect(keepSwitch(dialog)).not.toBeChecked();
    await expect(keptSize(dialog)).toHaveCount(0);
    await expect(clearButton(dialog)).toHaveCount(0);
    await expect.poll(() => readdirSync(join(keptFolder, "npm"))).toEqual([]);
    await closeSandbox(dialog);

    await host.restart();
    await page.reload();
    await expect(tabs(page)).toHaveText(["bash"]);
    await shellInSandbox(page, "second");
    expect(vmStarts()).toHaveLength(2);
    expect(keptFolderMountedBy(vmStarts()[1]!)).toBeUndefined();
    expect(existsSync(keptFolder)).toBe(false);
    expect(linksOfHome()).toHaveLength(1);
    const again = await openSandbox(page);
    await again.getByRole("tab", { name: "Folders", exact: true }).click();
    await expect(keepSwitch(again)).not.toBeChecked();
  });
});
