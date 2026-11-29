import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { release } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { addWorkspace, clickWorkspaceButton, createProfile, sendMessage, signIn, waitForTurnToEnd, workspaceCard } from "./helpers.ts";
import { modelServerStatus } from "./model-server.ts";
import { TestHost } from "./test-host.ts";

/**
 * A workspace's sandbox with setup commands and variables, on Apple's real `container`, opted into with
 * MIRADOR_SANDBOX_VM_E2E=1 on macOS 26 on Apple silicon: a setup that asks apt-get for a package no one has fails with
 * what apt-get said, and one that installs jq and a tool of the team's, with variables, runs a real Claude Code turn
 * whose Bash finds them. The setup images the test built are removed after it.
 */
const containerProgram = ["/usr/local/bin/container", "/opt/homebrew/bin/container"].find((path) => existsSync(path));
const sandboxesRunHere = process.platform === "darwin" && process.arch === "arm64" && Number(release().split(".")[0]) >= 25;
const optedIn = process.env.MIRADOR_SANDBOX_VM_E2E === "1";

const host = new TestHost({ environment: () => ({ MIRADOR_SANDBOX: containerProgram ?? "off" }) });
const container = (...args: string[]) => execFileSync(containerProgram!, args, { encoding: "utf8", timeout: 60_000 });
const setupImagesHere = () => (JSON.parse(container("image", "list", "--format", "json")) as { reference: string }[]).map(({ reference }) => reference).filter((name) => name.includes("mirador-sandbox-setup:"));

const TEAM_TOOL = ["mkdir -p /opt/team/bin", "printf '#!/bin/sh\\necho team tool ran\\n' > /opt/team/bin/team-tool", "chmod 755 /opt/team/bin/team-tool"];
const SETUP = ["apt-get update", "apt-get install -y --no-install-recommends jq", ...TEAM_TOOL].join("\n");
const VARIABLES = "GREETING=hello from the setup\nPATH=/opt/team/bin:$PATH";

test.describe.configure({ mode: "serial" });
test.skip(!optedIn || !containerProgram || !sandboxesRunHere, "Set MIRADOR_SANDBOX_VM_E2E=1 on macOS 26 on Apple silicon with Apple's container installed.");

let setupImagesBefore: string[] = [];

test.beforeAll(async () => {
  mkdirSync(host.projectDir, { recursive: true });
  writeFileSync(join(host.projectDir, "README.md"), "A workspace whose sandbox has a setup.\n");
  execFileSync("git", ["init", "-q", host.projectDir]);
  setupImagesBefore = setupImagesHere();
  await host.start();
});
test.afterAll(async () => {
  await host.stop();
  if (optedIn && containerProgram && sandboxesRunHere) {
    const built = setupImagesHere().filter((image) => !setupImagesBefore.includes(image));
    if (built.length > 0) container("image", "delete", ...built);
  }
  await host.cleanUp();
});

async function saveImageSetup(page: Page, commands: string, variables: string) {
  const dialog = page.getByRole("dialog", { name: "Sandbox for project" });
  await dialog.getByRole("tab", { name: "Image", exact: true }).click();
  await dialog.getByRole("textbox", { name: "Setup commands" }).fill(commands);
  await dialog.getByRole("textbox", { name: "Variables" }).fill(variables);
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog.getByRole("button", { name: "Save" })).toBeDisabled();
  return dialog;
}

test("a workspace's sandbox with setup commands: a missing package fails its build with what apt-get said, and what a setup installs and sets reaches Claude Code's Bash", async ({ page }) => {
  test.setTimeout(40 * 60_000);
  await signIn(page, host);
  await addWorkspace(page, host.projectDir);
  const builder = await createProfile(page, "Builder", "");
  await builder.getByRole("button", { name: "Close" }).click();
  const card = workspaceCard(page, host.projectDir);
  await card.getByLabel("Agent", { exact: true }).selectOption({ label: "Builder · Claude Code" });

  await clickWorkspaceButton(card, "Sandbox…");
  const dialog = page.getByRole("dialog", { name: "Sandbox for project" });
  await expect(dialog.getByText("Checking whether this workspace can have a sandbox…")).toBeHidden();
  await dialog.getByRole("switch", { name: "Run this workspace's agents in a sandbox" }).check();
  await expect(dialog.locator(".room-sandbox-setup")).toHaveText("Set up on this Mac.", { timeout: 30 * 60_000 });

  await test.step("a package apt-get can't find fails the build, saying what apt-get said", async () => {
    await saveImageSetup(page, "apt-get update\napt-get install -y no-such-package-mirador", "");
    await expect(dialog.locator(".sandbox-setup-problem")).toContainText("E: Unable to locate package no-such-package-mirador", { timeout: 10 * 60_000 });
  });

  await test.step("jq, a tool of the team's and the variables reach Claude Code's Bash in the VM", async () => {
    await saveImageSetup(page, SETUP, VARIABLES);
    await expect(dialog.locator(".room-sandbox-setup")).toHaveText("Set up on this Mac.", { timeout: 15 * 60_000 });
    await dialog.getByRole("button", { name: "Done" }).click();

    await expect.poll(modelServerStatus, { message: "the model server answers", timeout: 180_000, intervals: [5_000] }).toBe(200);
    const previousUrl = page.url();
    await card.getByRole("button", { name: "+ New conversation" }).click();
    await expect(page).not.toHaveURL(previousUrl);
    await sendMessage(page, 'Use your Bash tool to run `{ jq --version; echo "$GREETING"; team-tool; } > setup-check.txt`. Reply with what the file holds.');
    await waitForTurnToEnd(page, 10 * 60_000);
    const checked = join(host.projectDir, "setup-check.txt");
    await expect.poll(() => existsSync(checked) && readFileSync(checked, "utf8")).toMatch(/^jq-1\.\d+\nhello from the setup\nteam tool ran\n$/);
  });
});
