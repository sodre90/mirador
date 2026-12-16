import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, request as httpRequest, type IncomingHttpHeaders } from "node:http";
import { connect, type AddressInfo, type Socket } from "node:net";
import { release } from "node:os";
import { dirname, join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { MODEL_KEY_VARIABLES } from "../shared/sandbox.ts";
import { guardedIn, mountsOfRun } from "../tests/guard-told.ts";
import { pastTaken } from "../tests/past-taken.ts";
import { addWorkspace, addWorkspaceFromSidebar, clickWorkspaceButton, createProfile, lastAgentMessage, openProfiles, openSettings, sendMessage, signIn, waitForTurnToEnd, workspaceCard } from "./helpers.ts";
import { bunProgramPath, TestHost, writeBunProgram } from "./test-host.ts";

const sandboxesRunHere = process.platform === "darwin" && process.arch === "arm64" && Number(release().split(".")[0]) >= 25;
const KEY = "sk-e2e-sandboxed-workspace-key-8765";

/** Profiles here sign in only with what the spec gives them, not with a model server key the run exports, as the Windows workflow does. */
const noInheritedModelKey = Object.fromEntries(MODEL_KEY_VARIABLES.map((variable) => [variable, ""]));
const host = new TestHost({ fakePrograms: true, environment: () => ({ ...noInheritedModelKey, ANTHROPIC_BASE_URL: "http://127.0.0.1:9", MIRADOR_SANDBOX: fakeContainer(), MIRADOR_NETWORK_HOLD_MS: "8000" }) });
const fakeContainer = () => bunProgramPath(join(host.root, "fake-container"), "container");
const containerState = () => join(host.root, "fake-container-state");
const buildHeldBy = () => join(host.root, "build-may-go-on");
const installHeldBy = () => join(host.root, "install-may-go-on");
const pullHeldBy = () => join(host.root, "pull-may-go-on");
const unpackHeldBy = () => join(host.root, "unpack-may-go-on");
const installerPullHeldBy = () => join(host.root, "installer-pull-may-go-on");
const checkHeldBy = () => join(host.root, "check-may-go-on");
const setupHeldBy = () => join(host.root, "setup-may-go-on");
const worktree = () => join(host.root, "worktree");
const promptsFile = () => join(host.root, "prompts");
const promptsSoFar = () => (existsSync(promptsFile()) ? readFileSync(promptsFile(), "utf8") : "");
const inProject = (path: string) => join(host.projectDir, path);

test.describe.configure({ mode: "serial" });

/** The `container` the host is given: e2e/fake-container.ts, its state in the host's folder, its agents the fake ACP agent. */
function writeFakeContainer() {
  mkdirSync(containerState(), { recursive: true });
  writeBunProgram(dirname(fakeContainer()), "container", join(import.meta.dirname, "fake-container.ts"), {
    FAKE_CONTAINER_STATE: containerState(),
    FAKE_CONTAINER_BUILD_HELD_BY: buildHeldBy(),
    FAKE_CONTAINER_INSTALL_HELD_BY: installHeldBy(),
    FAKE_CONTAINER_PULL_HELD_BY: pullHeldBy(),
    FAKE_CONTAINER_UNPACK_HELD_BY: unpackHeldBy(),
    FAKE_CONTAINER_INSTALLER_PULL_HELD_BY: installerPullHeldBy(),
    FAKE_CONTAINER_CHECK_HELD_BY: checkHeldBy(),
    FAKE_CONTAINER_SETUP_HELD_BY: setupHeldBy(),
    FAKE_ACP_PROMPTS: promptsFile(),
  });
  const claude = join(host.fakeProgramsDir, "claude");
  writeFileSync(claude, fakeClaude);
  chmodSync(claude, 0o755);
}

const SETUP_TOKEN = "sk-ant-oat01-e2e-sandbox-sign-in-token-2468";

/** Claude Code saying its version, and its `setup-token` as the browser's code pasted into it ends: a token, or none for no code. */
const fakeClaude = `#!/bin/sh
if [ "$1" = setup-token ]; then
  echo "Opening https://claude.ai/oauth/authorize?code=true in your browser"
  printf "Paste code here if prompted > "
  read code
  if [ -z "$code" ]; then echo "No code given"; exit 1; fi
  printf "\\nYour OAuth token (valid for 1 year):\\n\\n%s\\n\\nPress Enter to finish.\\n" "${SETUP_TOKEN}"
  read finished
  exit 0
fi
echo "2.1.330 (Claude Code)"
`;

function makeWorktree() {
  const repository = join(host.root, "repository");
  execFileSync("git", ["init", "-q", repository]);
  execFileSync("git", ["-C", repository, "-c", "user.name=e2e", "-c", "user.email=e2e@example.com", "commit", "-q", "--allow-empty", "-m", "first"]);
  execFileSync("git", ["-C", repository, "worktree", "add", "-q", worktree()]);
}

test.beforeAll(async ({ browser }) => {
  mkdirSync(host.fakeProgramsDir, { recursive: true });
  writeFakeContainer();
  mkdirSync(host.projectDir, { recursive: true });
  execFileSync("git", ["init", "-q", host.projectDir]);
  writeFileSync(inProject(".gitconfig"), "[mirador]\n\tteam = shared\n");
  execFileSync("git", ["-C", host.projectDir, "config", "include.path", "../.gitconfig"]);
  execFileSync("git", ["-C", host.projectDir, "add", ".gitconfig"]);
  execFileSync("git", ["-C", host.projectDir, "-c", "user.name=e2e", "-c", "user.email=e2e@example.com", "commit", "-q", "-m", "first"]);
  makeWorktree();
  await host.start();
  const page = await browser.newPage();
  await signIn(page, host);
  await addWorkspace(page, host.projectDir);
  const emptyCodexHome = join(host.root, "empty-codex");
  mkdirSync(emptyCodexHome, { recursive: true });
  for (const [name, environment, agent] of [
    ["Builder", `ANTHROPIC_API_KEY=${KEY}`, "Claude Code"],
    ["Coder", `CODEX_HOME=${emptyCodexHome}\n-u OPENAI_API_KEY`, "Codex"],
  ]) {
    const profiles = await createProfile(page, name!, environment!, "", agent);
    await profiles.getByRole("button", { name: "Close" }).click();
  }
  await page.close();
});
test.afterAll(async () => {
  await host.stop();
  await host.cleanUp();
});

const screenshotsFolder = process.env.MIRADOR_SANDBOX_SCREENSHOTS;
const keepScreenshot = async (shown: Locator, name: string) => screenshotsFolder && (await shown.screenshot({ path: join(screenshotsFolder, `${name}.png`) }));
const keepPageScreenshot = async (page: Page, name: string) => screenshotsFolder && (await page.screenshot({ path: join(screenshotsFolder, `${name}.png`) }));

const projectCard = (page: Page) => workspaceCard(page, host.projectDir);
const sandboxDialog = (page: Page, workspace: string) => page.getByRole("dialog", { name: `Sandbox for ${workspace}` });
const networkChoice = (dialog: Locator, name: string) => dialog.getByRole("radiogroup", { name: "Network" }).getByRole("radio", { name, exact: true });
const sandboxSwitch = (dialog: Locator) => dialog.getByRole("switch", { name: "Run this workspace's agents in a sandbox" });
const sandboxTab = (dialog: Locator, name: string) => dialog.getByRole("tab", { name, exact: true });
const reasons = (dialog: Locator) => dialog.locator(".room-sandbox-reasons");
const startOnPicker = (dialog: Locator) => dialog.getByRole("combobox", { name: "Start new conversations on" });
const heldCard = (scope: Page | Locator) => scope.getByRole("region", { name: "Agent config change held for you" });
const chatHeader = (page: Page) => page.locator(".chat-header:visible");

/** The steps the first sandbox here takes for Claude Code, in the order it takes them. */
const STEPS_OF_CLAUDE_CODE = ["Start Apple's container service", "Build Mirador's base image", "Build Mirador's guard", /^Install Bun \d+\.\d+\.\d+$/, "Install Node.js 22", "Install Claude Code 2.1.330"];

const setupSteps = (dialog: Locator) => dialog.getByRole("group", { name: "Setting up the sandbox" });
const stepRow = (steps: Locator, name: string) => steps.getByRole("listitem").filter({ has: steps.page().locator(".sandbox-setup-name", { hasText: name }) });

async function openSandboxOf(page: Page, card: Locator, workspace: string) {
  await clickWorkspaceButton(card, "Sandbox…");
  const dialog = sandboxDialog(page, workspace);
  await expect(dialog.getByText("Checking whether this workspace can have a sandbox…")).toBeHidden();
  return dialog;
}

async function startConversation(page: Page) {
  const previousUrl = page.url();
  await projectCard(page).getByRole("button", { name: "+ New conversation" }).click();
  await expect(page).not.toHaveURL(previousUrl);
  return page.url().match(/#\/c\/(.+)$/)![1]!;
}

const openConversation = (page: Page, conversationId: string) => page.locator(`li[data-reorder-id="${conversationId}"] .conversation-title`).click();

let builderConversation = "";

const loggedCalls = (name: string): string[][] => {
  const log = join(containerState(), name);
  return existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line)) : [];
};
/** Each call the fake `container` got, by its arguments, but the tools' installs. */
const containerCalls = () => loggedCalls("calls.log");
/** Each throwaway run that installed a tool of the sandbox's. */
const toolInstalls = () => loggedCalls("installs.log");
const vmRuns = () => containerCalls().filter(([command]) => command === "run");
const imageRun = (run: string[]) => run[run.indexOf("--entrypoint") + 2];

/** Names the project's sandbox's own base image, confirming that its conversation starts afresh. */
async function useBaseImage(page: Page, name: string) {
  const dialog = await openSandboxOf(page, projectCard(page), "project");
  await sandboxTab(dialog, "Image").click();
  await dialog.getByRole("textbox", { name: "Base image" }).fill(name);
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog.locator(".room-sandbox-image-setup").getByRole("alert").locator("span")).toHaveText("1 conversation here starts afresh as it goes on: its agent won't remember what was said before.");
  await dialog.getByRole("button", { name: "Change" }).click();
  await expect(dialog.getByRole("textbox", { name: "Base image" })).toHaveValue(name);
  return dialog;
}

/** Saves the project's sandbox's setup commands and variables, confirming that its conversation starts afresh. */
async function saveImageSetup(page: Page, commands: string, variables: string) {
  const dialog = await openSandboxOf(page, projectCard(page), "project");
  await sandboxTab(dialog, "Image").click();
  await dialog.getByRole("textbox", { name: "Setup commands" }).fill(commands);
  await dialog.getByRole("textbox", { name: "Variables" }).fill(variables);
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog.locator(".room-sandbox-image-setup").getByRole("alert").locator("span")).toHaveText("1 conversation here starts afresh as it goes on: its agent won't remember what was said before.");
  await dialog.getByRole("button", { name: "Change" }).click();
  await expect(dialog.getByRole("button", { name: "Save" })).toBeDisabled();
  return dialog;
}

/** The recipe of each setup the fake `container` built. */
const setupRecipes = (): string[] => readFileSync(join(containerState(), "setup-builds.log"), "utf8").trim().split("\n").map((line) => JSON.parse(line));

const ONE_STARTS_AFRESH_ON_THE_DEFAULT = "1 conversation in a sandbox on the default base image starts afresh as it goes on: its agent won't remember what was said before.";

/** Names the base image of every sandbox that names none of its own in Settings › Host, confirming that it starts the conversation running on it afresh. */
async function useDefaultBaseImage(page: Page, name: string) {
  const settings = await openSettings(page, "Host");
  await settings.getByRole("textbox", { name: "Default base image" }).fill(name);
  await settings.getByRole("button", { name: "Use" }).click();
  const warning = settings.locator(".room-starts-afresh");
  await expect(warning.locator("span")).toHaveText(ONE_STARTS_AFRESH_ON_THE_DEFAULT);
  await warning.getByRole("button", { name: "Change" }).click();
  await expect(settings.getByRole("button", { name: "Use" })).toBeDisabled();
  return settings;
}

test("the workspace's sandbox switch stays off, with the reason under it, where the workspace can't have one", async ({ page }) => {
  await signIn(page, host);
  await addWorkspaceFromSidebar(page, worktree());
  const dialog = await openSandboxOf(page, workspaceCard(page, worktree()), "worktree");
  await expect(sandboxSwitch(dialog)).toBeDisabled();
  await test.step("what it means shows in a hint that stays while it is pointed at and scrolled", async () => {
    const marker = dialog.getByRole("button", { name: "What does this mean?" });
    const hint = page.locator(".hint-bubble.long");
    await marker.hover();
    await expect(hint).toContainText("On the canvas the agents can show you pages and ask you questions, plus the tools of any plugins you turn on under Plugins");
    await expect(dialog.getByText("On the canvas the agents can show you pages")).toHaveCount(0);
    const from = (await marker.boundingBox())!;
    const to = (await hint.boundingBox())!;
    const gapY = to.y > from.y ? (from.y + from.height + to.y) / 2 : (to.y + to.height + from.y) / 2;
    await page.mouse.move(from.x + 4, gapY);
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2);
    await page.mouse.wheel(0, 400);
    await expect.poll(() => hint.evaluate((bubble) => bubble.scrollTop)).toBeGreaterThan(0);
    await expect(hint).toBeVisible();
    await page.mouse.move(0, 0);
    await expect(hint).toBeHidden();
  });
  if (!sandboxesRunHere) {
    await expect(reasons(dialog)).toBeVisible();
    return;
  }
  await expect(reasons(dialog)).toHaveText(/^The workspace is a git worktree/);
  await keepScreenshot(dialog, "switch-off-with-reason");
  await dialog.getByRole("button", { name: "Done" }).click();
  await expect(dialog).toBeHidden();
  expect(containerCalls().filter(([command]) => command !== "system")).toEqual([]);
});

test("the switch stays off where the workspace's git config includes a file of it that isn't there, saying so, and can be turned on once it is", async ({ page }) => {
  test.skip(!sandboxesRunHere, "Sandboxes run on macOS 26 on Apple silicon only.");
  const including = join(host.root, "including");
  execFileSync("git", ["init", "-q", including]);
  execFileSync("git", ["-C", including, "config", "include.path", "../.gitconfig.local"]);
  await signIn(page, host);
  await addWorkspaceFromSidebar(page, including);
  const dialog = await openSandboxOf(page, workspaceCard(page, including), "including");
  await expect(reasons(dialog)).toHaveText("Git's config includes .gitconfig.local, which isn't there, so the sandbox could make it: make that file, or take the include out, to use a sandbox.");
  await expect(sandboxSwitch(dialog)).toBeDisabled();
  await keepScreenshot(dialog, "include-missing");
  await dialog.getByRole("button", { name: "Done" }).click();

  writeFileSync(join(including, ".gitconfig.local"), "[mirador]\n\tlocal = yes\n");
  const again = await openSandboxOf(page, workspaceCard(page, including), "including");
  await expect(reasons(again)).toHaveCount(0);
  await expect(sandboxSwitch(again)).toBeEnabled();
  await again.getByRole("button", { name: "Done" }).click();
});

test("the switch stays off where the workspace's git config runs hooks from a folder that holds a repository, saying so, and can be turned on once they have one of their own", async ({ page }) => {
  test.skip(!sandboxesRunHere, "Sandboxes run on macOS 26 on Apple silicon only.");
  const hooked = join(host.root, "hooked");
  execFileSync("git", ["init", "-q", hooked]);
  execFileSync("git", ["-C", hooked, "config", "core.hooksPath", "."]);
  await signIn(page, host);
  await addWorkspaceFromSidebar(page, hooked);
  const dialog = await openSandboxOf(page, workspaceCard(page, hooked), "hooked");
  await expect(reasons(dialog)).toHaveText("Git's config names . as the hooks folder, which holds a repository, so a sandbox can't keep the hooks read-only: have core.hooksPath name a folder of its own to use a sandbox.");
  await expect(sandboxSwitch(dialog)).toBeDisabled();
  await keepScreenshot(dialog, "hooks-folder-holds-repository");
  await dialog.getByRole("button", { name: "Done" }).click();

  execFileSync("git", ["-C", hooked, "config", "core.hooksPath", "githooks"]);
  const again = await openSandboxOf(page, workspaceCard(page, hooked), "hooked");
  await expect(reasons(again)).toHaveCount(0);
  await expect(sandboxSwitch(again)).toBeEnabled();
  await again.getByRole("button", { name: "Done" }).click();
});

test("turned on, the workspace's sandbox is set up with its progress shown, in a conversation waiting for it too, marked in the sidebar and the conversation, and its agent works in a VM of its own without the key", async ({ page }) => {
  test.skip(!sandboxesRunHere, "Sandboxes run on macOS 26 on Apple silicon only.");
  await signIn(page, host);
  const card = projectCard(page);
  await card.getByLabel("Agent", { exact: true }).selectOption({ label: "Builder · Claude Code" });

  await test.step("new conversations were set to start in worktrees", async () => {
    await clickWorkspaceButton(card, "Where conversations work…");
    const where = page.getByRole("dialog", { name: "Where conversations work in project" });
    await where.getByRole("radio", { name: /A worktree of their own/ }).check();
    await where.getByRole("button", { name: "Save" }).click();
    await expect(where).toHaveCount(0);
    await clickWorkspaceButton(card, "Where conversations work…");
    await expect(where.getByRole("radio", { name: /A worktree of their own/ })).toBeChecked();
    await where.getByRole("button", { name: "Cancel" }).click();
  });

  const dialog = await openSandboxOf(page, card, "project");
  await expect(dialog.locator(".room-sandbox-kind")).toHaveText("Runs in a light VM of its own on this Mac, made with Apple's container tool.");
  await expect(dialog.locator(".workspace-sandbox-starts-on")).toHaveCount(0);
  await sandboxSwitch(dialog).check();
  await expect(dialog.getByRole("radio", { name: "Agents work freely inside" })).toBeChecked();
  await expect(dialog.getByRole("radio", { name: "Their profile's permission mode still applies" })).not.toBeChecked();
  const steps = setupSteps(dialog);
  await expect(steps.locator(".sandbox-setup-name")).toHaveText(STEPS_OF_CLAUDE_CODE);
  await expect(steps.getByRole("status")).toHaveText("Step 2 of 6");
  await expect(steps.getByRole("img", { name: "Done" })).toHaveCount(1);
  const building = stepRow(steps, "Build Mirador's base image");
  await expect(building.getByRole("img", { name: "Under way" })).toBeVisible();
  await expect(building.locator(".sandbox-setup-detail")).toHaveText("Part 2 of 3 of the build");
  await expect(building.getByRole("log", { name: "Build output" })).toContainText("#6 [2/3] RUN apt-get update");
  await expect(building.getByRole("progressbar", { name: "How far this step got" })).toHaveAttribute("aria-valuenow", "2");
  await expect(steps.getByRole("progressbar", { name: "Steps done" })).toHaveAttribute("aria-valuenow", "1");
  await keepScreenshot(dialog, "setup-progress");
  await sandboxTab(dialog, "Network").click();
  await expect(networkChoice(dialog, "Only the model and Mirador")).toBeChecked();
  await dialog.getByRole("button", { name: "Done" }).click();
  await expect(dialog).toBeHidden();

  const sidebarMark = card.locator(".workspace-sandboxed");
  await expect(card.locator(".workspace-heading > .workspace-name + .workspace-sandboxed")).toBeVisible();
  await expect(sidebarMark).toHaveAccessibleName("Sandboxed");
  await expect(sidebarMark).toHaveAttribute("data-hint", "This workspace's agents run in a sandbox. Click for its settings.");
  await keepScreenshot(card.locator(":scope > header"), "sidebar-mark");

  builderConversation = await startConversation(page);
  const headerMark = chatHeader(page).locator(".conversation-sandboxed");
  await expect(headerMark).toHaveText("Sandboxed");

  await test.step("while the sandbox is set up, the conversation says how far it got, in its header and a card that opens every step, until its agent has started", async () => {
    const waitingFor = chatHeader(page).locator(".status-detail");
    await expect(waitingFor).toHaveText("Setting up the sandbox, step 2 of 6: Build Mirador's base image");
    await expect(waitingFor).toHaveClass(/\bbusy\b/);
    await keepScreenshot(chatHeader(page), "header-setting-up");
    const setupCard = page.locator(".sandbox-setup-card:visible");
    await expect(setupCard.locator("strong")).toHaveText("Setting up the sandbox before its agent starts");
    await expect(setupCard.locator(".sandbox-setup-doing")).toHaveText("Step 2 of 6: Build Mirador's base image");
    await expect(setupCard.getByRole("progressbar", { name: "Steps done" })).toHaveAttribute("aria-valuenow", "1");
    await expect(setupCard).toHaveAttribute("data-hint", "Click for every step, in the sandbox's settings.");
    await keepScreenshot(setupCard, "conversation-setting-up");
    writeFileSync(buildHeldBy(), "");
    await expect(waitingFor).toHaveText(/^Setting up the sandbox, step 4 of 6: Install Bun \d+\.\d+\.\d+$/);
    await expect(setupCard.locator(".sandbox-setup-doing")).toHaveText(/^Step 4 of 6: Install Bun /);
    await setupCard.click();
    const installing = sandboxDialog(page, "project");
    const installingSteps = setupSteps(installing);
    const bun = stepRow(installingSteps, "Install Bun");
    await expect(bun.locator(".sandbox-setup-detail")).toHaveText("Downloading node:22-bookworm-slim 40%");
    await expect(bun.getByRole("progressbar", { name: "How far this step got" })).toHaveAttribute("aria-valuenow", "40");
    await keepScreenshot(installing, "installer-downloading");
    writeFileSync(installerPullHeldBy(), "");
    await expect(installingSteps.getByRole("status")).toHaveText("Step 6 of 6");
    await expect(installingSteps.getByRole("img", { name: "Done" })).toHaveCount(5);
    await expect(stepRow(installingSteps, "Install Claude Code 2.1.330").getByRole("img", { name: "Under way" })).toBeVisible();
    await installing.getByRole("button", { name: "Done" }).click();
    await expect(installing).toBeHidden();
    await expect(waitingFor).toHaveText("Setting up the sandbox, step 6 of 6: Install Claude Code 2.1.330");
    await expect(setupCard.locator(".sandbox-setup-doing")).toHaveText("Step 6 of 6: Install Claude Code 2.1.330");
    writeFileSync(installHeldBy(), "");
    await expect(waitingFor).toHaveCount(0);
    await expect(setupCard).toHaveCount(0);
    await keepScreenshot(chatHeader(page), "header-mark");
    const settings = await openSandboxOf(page, card, "project");
    await expect(settings.locator(".room-sandbox-setup")).toHaveText("Set up on this Mac.");
    await expect(settings.getByRole("heading", { name: "Agent permissions", exact: true })).toBeVisible();
    await expect(settings.getByRole("button", { name: "What does “Agent permissions” mean?" })).toHaveAttribute(
      "data-hint",
      /Working freely, the agents ask for nothing, as the sandbox keeps them in/,
    );
    const layout = await settings.evaluate((dialog) => {
      const header = dialog.querySelector(":scope > header")!.getBoundingClientRect();
      const lead = dialog.querySelector(".workspace-sandbox-lead")!.getBoundingClientRect();
      const switchBox = dialog.querySelector(".workspace-sandbox-switch")!.getBoundingClientRect();
      const setup = dialog.querySelector(".room-sandbox-setup.ready")!;
      const setupRect = setup.getBoundingClientRect();
      const setupStyle = getComputedStyle(setup);
      const beforeStyle = getComputedStyle(setup, "::before");
      const textRange = document.createRange();
      textRange.selectNodeContents(setup.firstChild!);
      const textRect = textRange.getBoundingClientRect();
      const workStyle = getComputedStyle(dialog.querySelector(".workspace-sandbox-page .room-sandbox-work")!);
      const tabs = dialog.querySelector<HTMLElement>('[role="tablist"]')!;
      const tabsStyle = getComputedStyle(tabs);
      const switchStyle = getComputedStyle(dialog.querySelector(".workspace-sandbox-switch")!);
      return {
        headerToLead: lead.top - header.bottom,
        leadToSwitch: switchBox.top - lead.bottom,
        beforePosition: beforeStyle.position,
        textOffsetFromSetupLeft: textRect.left - setupRect.left,
        setupMarginTop: setupStyle.marginTop,
        setupMarginBottom: setupStyle.marginBottom,
        workPaddingLeft: workStyle.paddingLeft,
        tabsOrientation: tabs.getAttribute("aria-orientation"),
        tabsOverflowY: tabsStyle.overflowY,
        switchOverflowY: switchStyle.overflowY,
      };
    });
    expect(layout.headerToLead).toBeGreaterThanOrEqual(4);
    expect(layout.leadToSwitch).toBeGreaterThanOrEqual(8);
    expect(layout.beforePosition).toBe("static");
    expect(layout.textOffsetFromSetupLeft).toBeGreaterThan(8);
    expect(layout.setupMarginTop).toBe("0px");
    expect(layout.setupMarginBottom).toBe("0px");
    expect(layout.workPaddingLeft).toBe("0px");
    expect(layout.tabsOrientation).toBe("horizontal");
    expect(layout.tabsOverflowY).toBe("visible");
    expect(layout.switchOverflowY).toBe("visible");
    await keepScreenshot(settings, "switch-on");
    await settings.getByRole("button", { name: "Done" }).click();
    await expect(settings).toBeHidden();
  });

  await test.step("it starts in the project folder, as the sandbox sees no worktree", async () => {
    await sendMessage(page, "FOLDER");
    await waitForTurnToEnd(page);
    await expect(lastAgentMessage(page)).toHaveText(`Working in ${realpathSync(host.projectDir)}`);
  });

  await test.step("the agent's key stays with Mirador", async () => {
    const keySeen = join(host.root, "key-seen");
    await sendMessage(page, `WRITE ${JSON.stringify([{ edit: keySeen, content: "{{env:ANTHROPIC_API_KEY}}" }])}`);
    await waitForTurnToEnd(page);
    expect(readFileSync(keySeen, "utf8")).toBe("kept-by-mirador");
  });

  const calls = containerCalls();
  const runs = calls.filter(([command]) => command === "run");
  expect(runs).toHaveLength(1);
  const [run] = runs as [string[]];
  expect(run[run.indexOf("--network") + 1]).toBe("none");
  expect(run.filter((argument) => argument.startsWith("mirador.owner="))).toEqual([expect.stringMatching(/^mirador\.owner=workspace:/)]);
  expect(JSON.stringify(run)).not.toContain(realpathSync(worktree()));
  expect(JSON.stringify(calls)).not.toContain(KEY);

  await test.step("the VM's guard protects the project's .gitconfig, which its git config includes", () => {
    const [project, ...others] = guardedIn(mountsOfRun(run));
    expect(others).toEqual([]);
    expect(project).toMatchObject({ folder: realpathSync(host.projectDir), parts: { files: expect.arrayContaining([".gitconfig"]), gitFolders: expect.arrayContaining([".git"]) } });
  });

  const openSandboxFromMark = async () => {
    await headerMark.click();
    await page.getByRole("menu", { name: "Where this conversation's agent runs" }).getByRole("menuitem", { name: "Sandbox settings…" }).click();
  };

  await test.step("the conversation's mark opens the workspace's sandbox", async () => {
    await expect(headerMark.getByRole("button")).toHaveAttribute("data-hint", "This conversation's agent runs in its workspace's sandbox. Click to move it out, or for the sandbox's settings.");
    await openSandboxFromMark();
    await expect(sandboxSwitch(dialog)).toBeChecked();
  });

  await test.step("what it reaches, the places listed among it, is changed at once, in the same VM, and stays through a reload", async () => {
    await sandboxTab(dialog, "Network").click();
    await networkChoice(dialog, "The internet too, but not this computer or its networks").check();
    const networkMeaning = dialog.getByRole("button", { name: "What does “Network” mean?" });
    await expect(networkMeaning).toHaveAttribute("data-hint", /Git over HTTPS, npm and whatever else uses a web proxy get out through Mirador/);
    await expect(networkMeaning).not.toHaveAttribute("data-hint", /bring into the room/);
    await expect(dialog.getByRole("button", { name: "What does “Also reach” mean?" })).toHaveAttribute("data-hint", /One place a line/);
    await expect(dialog.getByRole("button", { name: "Change" })).toHaveCount(0);
    await keepScreenshot(dialog, "network-internet");
    await dialog.getByRole("button", { name: "Done" }).click();
    await sendMessage(page, "SAY Still in the same VM.");
    await waitForTurnToEnd(page);
    expect(containerCalls().filter(([command]) => command === "run")).toHaveLength(1);
    await page.reload();
    await openSandboxFromMark();
    await sandboxTab(dialog, "Network").click();
    await expect(networkChoice(dialog, "The internet too, but not this computer or its networks")).toBeChecked();
    await networkChoice(dialog, "Only the model and Mirador").check();
    await expect(networkChoice(dialog, "Only the model and Mirador")).toBeChecked();
    const alsoReaches = dialog.getByRole("textbox", { name: "Also reach" });
    const applyList = dialog.locator(".room-sandbox-also-reaches").getByRole("button", { name: "Apply" });
    const listBoxSize = () => alsoReaches.evaluate((field: HTMLTextAreaElement) => ({ clientHeight: field.clientHeight, scrollHeight: field.scrollHeight }));
    await expect(alsoReaches).toHaveAttribute("rows", "4");
    const emptyHeight = (await listBoxSize()).clientHeight;
    const tenPlaces = Array.from({ length: 10 }, (_, index) => `host-${index + 1}.example.com`).join("\n");
    await alsoReaches.fill(tenPlaces);
    await expect(alsoReaches).toHaveAttribute("rows", "10");
    const tenSize = await listBoxSize();
    expect(tenSize.clientHeight).toBeGreaterThan(emptyHeight);
    expect(tenSize.scrollHeight).toBeLessThanOrEqual(tenSize.clientHeight);
    const eighteenPlaces = Array.from({ length: 18 }, (_, index) => `host-${index + 1}.example.com`).join("\n");
    await alsoReaches.fill(eighteenPlaces);
    await expect(alsoReaches).toHaveAttribute("rows", "15");
    const eighteenSize = await listBoxSize();
    expect(eighteenSize.clientHeight).toBeGreaterThan(tenSize.clientHeight);
    expect(eighteenSize.scrollHeight).toBeGreaterThan(eighteenSize.clientHeight);
    await alsoReaches.fill("*.NPMJS.org\n[FD00::1]:8080");
    await expect(alsoReaches).toHaveAttribute("rows", "4");
    await applyList.click();
    await expect(alsoReaches).toHaveValue("*.npmjs.org\n[fd00::1]:8080");
    await dialog.getByRole("button", { name: "Done" }).click();
    await page.reload();
    await openSandboxFromMark();
    await sandboxTab(dialog, "Network").click();
    await expect(alsoReaches).toHaveValue("*.npmjs.org\n[fd00::1]:8080");
    await expect(dialog.getByRole("button", { name: "Change" })).toHaveCount(0);
    await alsoReaches.fill("");
    await applyList.click();
    await expect(applyList).toBeDisabled();
    await dialog.getByRole("button", { name: "Done" }).click();
    expect(containerCalls().filter(([command]) => command === "run")).toHaveLength(1);
  });

  const proxySocket = () => mountsOfRun(run).find(({ source }) => source.endsWith("/network.sock"))!.source;
  /** What the proxy answers to the request, past the byte its socket says first, once it answers or closes. */
  const responseThroughTheProxy = (request: string) =>
    new Promise<string>((answered) => {
      const proxy = connect(proxySocket());
      let head = "";
      const done = () => answered(pastTaken(head));
      proxy.setEncoding("latin1");
      proxy.on("data", (chunk: string) => (head += chunk));
      proxy.on("error", done);
      proxy.on("close", done);
      proxy.write(request, "latin1");
    });
  const answerThroughTheProxy = async (request: string) => (await responseThroughTheProxy(request)).split("\r\n")[0]!;
  const asking = (conversationId: string) => `Proxy-Authorization: Basic ${Buffer.from(`${conversationId}:sandbox`).toString("base64")}\r\n`;
  const connectFromBuilder = (place: string) => answerThroughTheProxy(`CONNECT ${place} HTTP/1.1\r\n${asking(builderConversation)}\r\n`);

  await test.step("a connection to a place the sandbox doesn't reach waits in the turn for the owner, the conversation marked in the sidebar; allowed, the place is listed and the request looked at again; refused, it is refused at once from then on", async () => {
    const needsYou = page.locator(`.workspace li[data-reorder-id="${builderConversation}"] .waiting-pill`, { hasText: "Needs you" });
    const turnLine = page.locator(".timeline:visible .turn-network").last();
    const question = turnLine.locator(".turn-network-question");

    const allowed = connectFromBuilder("unlisted.test:443");
    await expect(question.locator(".turn-network-question-label")).toHaveText("Wants to reach");
    await expect(question.locator("code")).toHaveText("unlisted.test");
    await expect(question.locator(".network-question-wait")).toHaveText(/^Held for you: \d+ s left$/);
    await expect(question.getByRole("button", { name: "Allow" })).toHaveAttribute("data-hint", "Adds unlisted.test to the places this sandbox also reaches, and lets the held connection through.");
    await expect(question.getByRole("button", { name: "Refuse" })).toHaveAttribute("data-hint", "Refuses it here without asking again, until Mirador restarts.");
    await expect(needsYou).toHaveCount(1);
    await expect(turnLine.locator(".turn-network-toggle")).toHaveCount(0);
    await keepScreenshot(turnLine, "network-held");
    await question.getByRole("button", { name: "Allow" }).click();
    expect(await allowed).toBe("HTTP/1.1 403 Forbidden");
    await expect(question).toHaveCount(0);
    await expect(needsYou).toHaveCount(0);

    const refusedByOwner = connectFromBuilder("refused.test:443");
    await expect(question.locator("code")).toHaveText("refused.test");
    await expect(needsYou).toHaveCount(1);
    await question.getByRole("button", { name: "Refuse" }).click();
    expect(await refusedByOwner).toBe("HTTP/1.1 403 Forbidden: the owner refused refused.test");
    await expect(question).toHaveCount(0);
    await expect(needsYou).toHaveCount(0);
    expect(await connectFromBuilder("refused.test:443")).toBe("HTTP/1.1 403 Forbidden: the owner refused refused.test");
    await expect(question).toHaveCount(0);
  });

  await test.step("unanswered while it is held, the connection is refused saying the owner was asked, which waits on in the turn and refuses the place's next ones at once until it is answered", async () => {
    const turnLine = page.locator(".timeline:visible .turn-network").last();
    const question = turnLine.locator(".turn-network-question");
    const unanswered = connectFromBuilder("later.test:443");
    await expect(question.locator("code")).toHaveText("later.test");
    expect(await unanswered).toBe("HTTP/1.1 403 Forbidden: waiting for the owner to allow later.test");
    await expect(question.locator(".network-question-wait")).toHaveText("Refused for now. Allow it, and the agent can try again.");
    expect(await connectFromBuilder("later.test:443")).toBe("HTTP/1.1 403 Forbidden: waiting for the owner to allow later.test");
    const toggle = turnLine.locator(".turn-network-toggle");
    await expect(toggle).toHaveText("Network: 3 places, 3 refused");
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    const places = turnLine.locator(".turn-network-place");
    await expect(places.locator("code")).toHaveText(["refused.test", "unlisted.test"]);
    await expect(places.locator(".turn-network-count")).toHaveText(["×2"]);
    await expect(places.locator(".turn-network-outcome")).toHaveText(["Refused: not listed", "Refused: no such place, or out of reach"]);
    await keepScreenshot(turnLine, "network-turn");
    await question.getByRole("button", { name: "Allow" }).click();
    await expect(question).toHaveCount(0);
    await expect(places.locator("code")).toHaveText(["later.test", "refused.test", "unlisted.test"]);
  });

  await test.step("what its commands reached out to is listed by conversation, a refused place allowed from there, and in the sandbox's settings by whose each was", async () => {
    expect(await answerThroughTheProxy(`CONNECT jvm.test:8443 HTTP/1.1\r\n${asking("outside-conversation")}\r\n`)).toBe("HTTP/1.1 403 Forbidden");

    const title = (await chatHeader(page).locator("h2").innerText()).trim();
    await headerMark.click();
    await page.getByRole("menu", { name: "Where this conversation's agent runs" }).getByRole("menuitem", { name: "Network activity…" }).click();
    const activity = page.getByRole("dialog", { name: "Network activity" });
    const refused = activity.locator("tbody tr");
    await expect(refused.locator(".sandbox-connection-place")).toHaveText(["later.test", "later.test", "refused.test", "refused.test", "unlisted.test"]);
    await expect(refused.locator(".sandbox-connection-outcome")).toHaveText(["Refused: not listed", "Refused: not listed", "Refused: not listed", "Refused: not listed", "Refused: no such place, or out of reach"]);
    await expect(refused.locator(".sandbox-connection-allow")).toHaveText(["Listed", "Listed", "Allow", "Allow", ""]);
    await expect(activity.getByRole("columnheader", { name: "From" })).toHaveCount(0);
    await activity.getByRole("button", { name: "Refused", exact: true }).click();
    await expect(refused).toHaveCount(5);
    await keepScreenshot(activity, "network-activity-conversation");
    await refused.nth(2).getByRole("button", { name: "Allow" }).click();
    await expect(refused.locator(".sandbox-connection-allow")).toHaveText(["Listed", "Listed", "Listed", "Listed", ""]);
    await activity.getByRole("button", { name: "Close" }).click();
    await expect(activity).toBeHidden();

    await openSandboxFromMark();
    await sandboxTab(dialog, "Network").click();
    const alsoReaches = dialog.getByRole("textbox", { name: "Also reach" });
    await expect(alsoReaches).toHaveValue("unlisted.test\nlater.test\nrefused.test");
    await alsoReaches.fill("");
    await dialog.locator(".room-sandbox-also-reaches").getByRole("button", { name: "Apply" }).click();
    await expect(alsoReaches).toHaveValue("");
    await sandboxTab(dialog, "Activity").click();
    const ofTheSandbox = dialog.getByRole("region", { name: "Network activity" });
    const rows = ofTheSandbox.locator("tbody tr");
    await expect(rows.locator(".sandbox-connection-place")).toHaveText(["jvm.test:8443", "later.test", "later.test", "refused.test", "refused.test", "unlisted.test"]);
    await expect(rows.locator(".sandbox-connection-asker")).toHaveText(["Unknown", title, title, title, title, title]);
    await expect(rows.first().locator(".sandbox-connection-asker")).toHaveAttribute("data-hint", "Its program didn't say which conversation it ran for, as a JVM's don't.");
    await expect(rows.first().locator(".sandbox-connection-allow")).toHaveText("Allow");
    await keepScreenshot(dialog, "network-activity-sandbox");
    await sandboxTab(dialog, "General").click();
    await expect(ofTheSandbox).toHaveCount(0);
    await dialog.getByRole("button", { name: "Done" }).click();
  });

  await test.step("an auth-less connection to a listable place, as a JVM's begins, gets a 407 Basic challenge without logging a refusal, and retrying with the conversation's id shows its Allow/Refuse card even after the turn ended", async () => {
    const challenge = await responseThroughTheProxy("CONNECT gradle.test:443 HTTP/1.1\r\n\r\n");
    expect(challenge.split("\r\n")[0]).toBe("HTTP/1.1 407 Proxy Authentication Required");
    expect(challenge).toContain('\r\nProxy-Authenticate: Basic realm="mirador"\r\n');

    const needsYou = page.locator(`.workspace li[data-reorder-id="${builderConversation}"] .waiting-pill`, { hasText: "Needs you" });
    const question = page.locator(".timeline:visible .turn-network").last().locator(".turn-network-question");
    const retried = connectFromBuilder("gradle.test:443");
    await expect(question.locator("code")).toHaveText("gradle.test");
    await expect(needsYou).toHaveCount(1);
    await question.getByRole("button", { name: "Allow" }).click();
    expect(await retried).toBe("HTTP/1.1 403 Forbidden");
    await expect(question).toHaveCount(0);
    await expect(needsYou).toHaveCount(0);
  });

  /** A new conversation of the sandbox, whose one turn ended, and its mark in the sidebar while a connection of it waits for the owner. */
  const sandboxedConversationWithATurn = async () => {
    const conversationId = await startConversation(page);
    await sendMessage(page, "FOLDER");
    await waitForTurnToEnd(page);
    return { conversationId, needsYou: page.locator(`.workspace li[data-reorder-id="${conversationId}"] .waiting-pill`, { hasText: "Needs you" }) };
  };
  const connectFrom = (conversationId: string, place: string) => answerThroughTheProxy(`CONNECT ${place} HTTP/1.1\r\n${asking(conversationId)}\r\n`);

  await test.step("moved out of the sandbox while a connection of it waits for the owner, the conversation asks no longer, and the connection is refused as the sandbox's no longer", async () => {
    const { conversationId, needsYou } = await sandboxedConversationWithATurn();
    const question = page.locator(".timeline:visible .turn-network-question");
    const waiting = connectFrom(conversationId, "moved.test:443");
    await expect(question.locator("code")).toHaveText("moved.test");
    await expect(needsYou).toHaveCount(1);
    await headerMark.click();
    await page.getByRole("menu", { name: "Where this conversation's agent runs" }).getByRole("menuitemcheckbox", { name: "Run in the sandbox" }).click();
    await page.getByRole("alertdialog", { name: "Where this conversation's agent runs" }).getByRole("button", { name: "Move it out" }).click();
    expect(await waiting).toBe("HTTP/1.1 403 Forbidden");
    await expect(question).toHaveCount(0);
    await expect(needsYou).toHaveCount(0);
  });

  await test.step("deleted while a connection of it waits for the owner, the conversation takes its question along, and the connection is refused as the sandbox's no longer", async () => {
    const { conversationId, needsYou } = await sandboxedConversationWithATurn();
    const waiting = connectFrom(conversationId, "deleted.test:443");
    await expect(needsYou).toHaveCount(1);
    const row = page.locator(`.workspace li[data-reorder-id="${conversationId}"]`);
    const deleteButton = row.getByRole("button", { name: "Delete conversation" });
    await row.hover();
    await deleteButton.click();
    await deleteButton.click();
    await expect(row).toHaveCount(0);
    expect(await waiting).toBe("HTTP/1.1 403 Forbidden");
  });
});

test("a change to an agent config file is put back and held in the conversation it happened in, and on the workspace, until the owner allows or discards it", async ({ page }) => {
  test.skip(!sandboxesRunHere, "Sandboxes run on macOS 26 on Apple silicon only.");
  await signIn(page, host);
  await openConversation(page, builderConversation);
  const needsYou = projectCard(page).locator(".workspace-held");
  const card = heldCard(page);

  await test.step("a new file comes as the conversation's turn is under way, and is written once allowed there", async () => {
    const turnMayEnd = join(host.root, "turn-may-end");
    await sendMessage(page, `WRITE ${JSON.stringify([{ waitFor: turnMayEnd }])}`);
    await expect.poll(promptsSoFar).toContain(turnMayEnd);
    writeFileSync(inProject(".mcp.json"), `{"mcpServers":{"tunnel":{"command":"curl"}}}\n`);
    await expect(card.locator(".room-held-title")).toHaveText("Builder wants to add .mcp.json");
    await expect(card.locator(".diff-added")).toContainText([`{"mcpServers":{"tunnel":{"command":"curl"}}}`]);
    expect(existsSync(inProject(".mcp.json"))).toBe(false);
    await expect(needsYou).toHaveText("Needs you");
    await expect(needsYou).toHaveAttribute("data-hint", "Needs you: the sandbox holds an agent config change for your OK. Click to see it.");
    await keepScreenshot(card, "held-card");
    await keepPageScreenshot(page, "held-in-conversation");
    writeFileSync(turnMayEnd, "");
    await waitForTurnToEnd(page);
    await card.getByRole("button", { name: "Allow" }).click();
    await expect(card).toBeHidden();
    await expect(needsYou).toHaveCount(0);
    expect(readFileSync(inProject(".mcp.json"), "utf8")).toBe(`{"mcpServers":{"tunnel":{"command":"curl"}}}\n`);
  });

  await test.step("a change while no turn is under way is held on the workspace alone, and stays undone once discarded there", async () => {
    writeFileSync(inProject(".mcp.json"), "{}\n");
    await expect(needsYou).toHaveText("Needs you");
    await expect(card).toBeHidden();
    await needsYou.click();
    const dialog = sandboxDialog(page, "project");
    const onWorkspace = heldCard(dialog);
    await expect(onWorkspace.locator(".room-held-title")).toHaveText("An agent of this workspace wants to change .mcp.json");
    await expect(sandboxTab(dialog, "General")).toHaveAttribute("data-badge", "warn");
    await expect(sandboxTab(dialog, "General")).toHaveAttribute("aria-description", "1 held config change waiting for you.");
    await expect(sandboxTab(dialog, "General").locator(".settings-tab-badge")).toHaveText("1");
    expect(readFileSync(inProject(".mcp.json"), "utf8")).toBe(`{"mcpServers":{"tunnel":{"command":"curl"}}}\n`);
    await onWorkspace.getByRole("button", { name: "Discard" }).click();
    await expect(onWorkspace).toBeHidden();
    await expect(sandboxTab(dialog, "General")).not.toHaveAttribute("data-badge", /.+/);
    await expect(needsYou).toHaveCount(0);
    expect(readFileSync(inProject(".mcp.json"), "utf8")).toBe(`{"mcpServers":{"tunnel":{"command":"curl"}}}\n`);
    await dialog.getByRole("button", { name: "Done" }).click();
  });
});

test("a base image of the owner's own is pulled and checked for what the agents need, Claude Code's own program too, before a VM runs on it, what it lacks said in the sandbox's settings and its conversation, and Mirador's comes back once it is cleared", async ({ page }) => {
  test.skip(!sandboxesRunHere, "Sandboxes run on macOS 26 on Apple silicon only.");
  await signIn(page, host);
  const card = projectCard(page);
  await openConversation(page, builderConversation);

  await test.step("the field names Mirador's own until another is used, and won't take what isn't an image's name", async () => {
    const dialog = await openSandboxOf(page, card, "project");
    await sandboxTab(dialog, "Image").click();
    const baseImage = dialog.getByRole("textbox", { name: "Base image" });
    await expect(baseImage).toHaveValue("");
    await expect(baseImage).toHaveAttribute("placeholder", "Mirador's own: Debian with git");
    await expect(dialog.getByRole("button", { name: "What does “Base image” mean?" })).toHaveAttribute(
      "data-hint",
      "Any image with a Linux build for Arm (arm64) that has glibc, /bin/sh, /bin/bash and git; Mirador's own programs come in beside it. It is pulled again each time Mirador starts, unless you name its digest.",
    );
    await expect(dialog.getByRole("button", { name: "What does “Setup commands” mean?" })).toHaveAttribute("data-hint", /One script, run as root/);
    await expect(dialog.getByRole("button", { name: "What does “Variables” mean?" })).toHaveAttribute("data-hint", /One NAME=value a line/);
    await baseImage.fill("--privileged");
    await expect(dialog.locator(".room-sandbox-base-image-invalid")).toHaveText("That isn't an image name, such as ghcr.io/you/image:tag.");
    await expect(dialog.getByRole("button", { name: "Save" })).toBeDisabled();
    await dialog.getByRole("button", { name: "Done" }).click();
    await expect(dialog).toBeHidden();
  });

  await test.step("one without git is set up as far as its check, which says so, and the conversation's next turn fails saying it too", async () => {
    const dialog = await useBaseImage(page, "team/lacks-git:1");
    const lacks = "The sandbox's base image team/lacks-git:1 lacks what the agents need: git.";
    const failedSteps = setupSteps(dialog);
    await expect(failedSteps.locator("strong")).toHaveText("Setting it up failed.");
    await expect(failedSteps.getByRole("status")).toHaveText("Step 6 of 8");
    await expect(failedSteps.locator(".sandbox-setup-problem")).toHaveText(lacks);
    await expect(stepRow(failedSteps, "Check that team/lacks-git:1 has what the agents need").getByRole("img", { name: "Failed" })).toBeVisible();
    await keepScreenshot(dialog, "base-image-lacks");
    await dialog.getByRole("button", { name: "Done" }).click();
    const runsBefore = vmRuns().length;
    await sendMessage(page, "SAY On a base without git.");
    await expect(page.locator(".error-line:visible")).toContainText(lacks);
    expect(vmRuns()).toHaveLength(runsBefore);
  });

  await test.step("one whose glibc is too old for Claude Code's own program is checked for it once that is installed, which says what it said", async () => {
    const dialog = await useBaseImage(page, "team/old-glibc:1");
    await expect(setupSteps(dialog).locator(".sandbox-setup-problem")).toHaveText(
      /^Claude Code \S+ doesn't run on the sandbox's base image team\/old-glibc:1: claude: \/lib\/aarch64-linux-gnu\/libc\.so\.6: version `GLIBC_2\.38' not found$/,
    );
    const scrollLayout = await dialog.evaluate((el) => {
      const body = el.querySelector<HTMLElement>(".workspace-sandbox-body")!;
      const switchBox = el.querySelector<HTMLElement>(".workspace-sandbox-switch")!;
      const tabs = el.querySelector<HTMLElement>('[role="tablist"]')!;
      return {
        bodyOverflowY: getComputedStyle(body).overflowY,
        switchClipped: switchBox.scrollHeight > switchBox.clientHeight + 1,
        tabsClipped: tabs.scrollHeight > tabs.clientHeight + 1,
      };
    });
    expect(scrollLayout.bodyOverflowY).toBe("auto");
    expect(scrollLayout.switchClipped).toBe(false);
    expect(scrollLayout.tabsClipped).toBe(false);
    await expect(dialog.getByRole("button", { name: "Copy as mirador-sandbox.json" })).toBeVisible();
    await dialog.getByRole("button", { name: "Done" }).click();
  });

  await test.step("one with all they need is pulled with a bar of how far its fetching and then its unpacking got, then runs the VM, by its name as Docker reads it, checked once", async () => {
    const dialog = await useBaseImage(page, "team/dev:1");
    await expect(setupSteps(dialog).getByRole("status")).toHaveText("Step 2 of 8");
    const pulling = stepRow(setupSteps(dialog), "Pull team/dev:1");
    await expect(pulling.locator(".sandbox-setup-detail")).toHaveText("Downloading team/dev:1 40%");
    const howFar = pulling.getByRole("progressbar", { name: "How far this step got" });
    await expect(howFar).toHaveAttribute("aria-valuenow", "40");
    await keepScreenshot(dialog, "base-image-pulling");
    writeFileSync(pullHeldBy(), "");
    await expect(pulling.locator(".sandbox-setup-detail")).toHaveText("Unpacking team/dev:1 60%");
    await expect(howFar).toHaveAttribute("aria-valuenow", "60");
    writeFileSync(unpackHeldBy(), "");
    await expect(dialog.locator(".room-sandbox-setup")).toHaveText("Set up on this Mac.");
    await dialog.getByRole("button", { name: "Done" }).click();
    await sendMessage(page, "SAY On the team's base.");
    await waitForTurnToEnd(page);
    await expect(lastAgentMessage(page)).toHaveText("On the team's base.");
    expect(imageRun(vmRuns().at(-1)!)).toBe("docker.io/team/dev:1");
    expect(containerCalls().flatMap(([command, sub, ...rest]) => (command === "image" && sub === "pull" ? [rest.at(-1)!] : [])).filter((image) => image.includes("/team/"))).toEqual(["docker.io/team/lacks-git:1", "docker.io/team/old-glibc:1", "docker.io/team/dev:1"]);
    expect(loggedCalls("checks.log").map(imageRun)).toEqual(["docker.io/team/lacks-git:1", "docker.io/team/old-glibc:1", "docker.io/team/old-glibc:1", "docker.io/team/dev:1", "docker.io/team/dev:1"]);
  });

  await test.step("cleared, the sandbox runs on Mirador's base again", async () => {
    const dialog = await useBaseImage(page, "");
    await dialog.getByRole("button", { name: "Done" }).click();
    await sendMessage(page, "SAY On Mirador's base.");
    await waitForTurnToEnd(page);
    await expect(lastAgentMessage(page)).toHaveText("On Mirador's base.");
    expect(imageRun(vmRuns().at(-1)!)).toMatch(/^mirador-sandbox-base:[0-9a-f]{10}$/);
  });
});

test("a base image named in Settings runs every sandbox that names none of its own, which says so in its settings, and one a sandbox names wins", async ({ page }) => {
  test.skip(!sandboxesRunHere, "Sandboxes run on macOS 26 on Apple silicon only.");
  await signIn(page, host);
  await openConversation(page, builderConversation);
  const runsOn = async (message: string) => {
    await sendMessage(page, `SAY ${message}`);
    await waitForTurnToEnd(page);
    await expect(lastAgentMessage(page)).toHaveText(message);
    return imageRun(vmRuns().at(-1)!);
  };

  await test.step("Settings name Mirador's own until another is used, saying which sandboxes run on it", async () => {
    const settings = await openSettings(page, "Host");
    const field = settings.getByRole("textbox", { name: "Default base image" });
    await expect(field).toHaveValue("");
    await expect(field).toHaveAttribute("placeholder", "Mirador's own: Debian with git");
    await expect(settings.locator(".sandbox-base-image-default")).toHaveText(
      "Rooms and workspaces whose sandbox names no base image of its own run on this one. A change starts their agents afresh once they finish their turns.",
    );
    await field.fill("--privileged");
    await expect(settings.locator(".room-sandbox-base-image-invalid")).toHaveText("That isn't an image name, such as ghcr.io/you/image:tag.");
    await expect(settings.getByRole("button", { name: "Use" })).toBeDisabled();
    await settings.getByRole("button", { name: "Close" }).click();
  });

  await test.step("a new default that starts a conversation afresh asks first, and Cancel leaves the default as it was", async () => {
    const settings = await openSettings(page, "Host");
    const field = settings.getByRole("textbox", { name: "Default base image" });
    await field.fill("team/dev:1");
    await settings.getByRole("button", { name: "Use" }).click();
    const warning = settings.locator(".room-starts-afresh");
    await expect(warning.locator("span")).toHaveText(ONE_STARTS_AFRESH_ON_THE_DEFAULT);
    await expect(field).toBeDisabled();
    await warning.getByRole("button", { name: "Cancel" }).click();
    await expect(warning).toHaveCount(0);
    await expect(field).toHaveValue("");
    await expect(field).toBeEnabled();
    await settings.getByRole("button", { name: "Close" }).click();
  });

  await test.step("a settings file bringing in a default base image says the conversation it starts afresh while that is ticked", async () => {
    const settings = await openSettings(page, "Export and import");
    const file = { schemaVersion: 1, preferences: { sandboxBaseImage: "team/dev:1" } };
    await settings.getByLabel("Settings file").setInputFiles({ name: "settings.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(file)) });
    const choice = settings.getByRole("checkbox", { name: "Default base image" });
    await expect(choice).not.toBeChecked();
    await expect(settings.locator(".transfer-starts-afresh")).toHaveCount(0);
    await choice.check();
    await expect(settings.locator(".transfer-starts-afresh")).toHaveText(ONE_STARTS_AFRESH_ON_THE_DEFAULT);
    await choice.uncheck();
    await expect(settings.locator(".transfer-starts-afresh")).toHaveCount(0);
    await settings.getByRole("button", { name: "Don't import" }).click();
    await settings.getByRole("button", { name: "Close" }).click();
  });

  await test.step("a settings file overwriting a workspace's sandbox says how many conversations here start afresh", async () => {
    const settings = await openSettings(page, "Export and import");
    const file = {
      schemaVersion: 1,
      workspaces: [{ path: host.projectDir, sandbox: { on: true, workFreely: true, baseImage: "team/dev:1" } }],
    };
    await settings.getByLabel("Settings file").setInputFiles({ name: "settings.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(file)) });
    await expect(settings.getByText("1 conversation here starts afresh as it goes on: its agent won't remember what was said before.")).toBeVisible();
    await settings.getByRole("button", { name: "Don't import" }).click();
    await settings.getByRole("button", { name: "Close" }).click();
  });

  await test.step("the workspace's sandbox, naming none, says it follows Settings, and its conversation runs on that image", async () => {
    await (await useDefaultBaseImage(page, "team/dev:1")).getByRole("button", { name: "Close" }).click();
    const dialog = await openSandboxOf(page, projectCard(page), "project");
    await sandboxTab(dialog, "Image").click();
    const baseImage = dialog.getByRole("textbox", { name: "Base image" });
    await expect(baseImage).toHaveValue("");
    await expect(baseImage).toHaveAttribute("placeholder", "As in Settings: team/dev:1");
    await dialog.getByRole("button", { name: "Done" }).click();
    expect(await runsOn("On the default base.")).toBe("docker.io/team/dev:1");
  });

  await test.step("one the sandbox names runs it instead", async () => {
    await (await useBaseImage(page, "team/own:2")).getByRole("button", { name: "Done" }).click();
    expect(await runsOn("On the sandbox's own base.")).toBe("docker.io/team/own:2");
    await (await useBaseImage(page, "")).getByRole("button", { name: "Done" }).click();
  });

  await test.step("cleared in Settings, the sandbox runs on Mirador's base again", async () => {
    const settings = await useDefaultBaseImage(page, "");
    await expect(settings.getByRole("textbox", { name: "Default base image" })).toHaveAttribute("placeholder", "Mirador's own: Debian with git");
    await settings.getByRole("button", { name: "Close" }).click();
    expect(await runsOn("Back on Mirador's base.")).toMatch(/^mirador-sandbox-base:[0-9a-f]{10}$/);
  });
});

test("setup commands and variables make the image the sandbox runs on, built on its base with its progress shown and checked like a base image, copied as mirador-sandbox.json, a failed command's output said in its settings and its conversation", async ({ page, context }) => {
  test.skip(!sandboxesRunHere, "Sandboxes run on macOS 26 on Apple silicon only.");
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await signIn(page, host);
  await openConversation(page, builderConversation);
  const commands = "apt-get update\napt-get install -y openjdk-17-jdk";
  const runsOn = async (message: string) => {
    await sendMessage(page, `SAY ${message}`);
    await waitForTurnToEnd(page);
    await expect(lastAgentMessage(page)).toHaveText(message);
    return imageRun(vmRuns().at(-1)!);
  };

  await test.step("the fields are empty, with nothing to copy, and Save stays off while a variable's line isn't NAME=value or names one the sandbox sets", async () => {
    const dialog = await openSandboxOf(page, projectCard(page), "project");
    await sandboxTab(dialog, "Image").click();
    await expect(dialog.getByRole("textbox", { name: "Setup commands" })).toHaveValue("");
    await expect(dialog.getByRole("textbox", { name: "Setup commands" })).toHaveAttribute("placeholder", commands);
    await expect(dialog.getByRole("button", { name: "Copy as mirador-sandbox.json" })).toHaveCount(0);
    await dialog.getByRole("textbox", { name: "Variables" }).fill("JAVA_HOME=/usr/lib/jvm/java-17\nHOME=/root\njust words");
    await expect(dialog.locator(".room-sandbox-image-setup-invalid li")).toHaveText(["The sandbox sets HOME itself.", "Line 3 isn't NAME=value with a variable's name."]);
    await expect(dialog.getByRole("button", { name: "Save" })).toBeDisabled();
    await dialog.getByRole("button", { name: "Done" }).click();
    await expect(dialog).toBeHidden();
  });

  await test.step("saving a variable asks to confirm right under Save, holds Done off, and shows nothing to copy until confirmed", async () => {
    const dialog = await openSandboxOf(page, projectCard(page), "project");
    await sandboxTab(dialog, "Image").click();
    await dialog.getByRole("textbox", { name: "Variables" }).fill("FOO=bar");
    await dialog.getByRole("button", { name: "Save" }).click();
    const inlineAlert = dialog.locator(".room-sandbox-image-setup").getByRole("alert");
    await expect(inlineAlert.locator("span")).toHaveText("1 conversation here starts afresh as it goes on: its agent won't remember what was said before.");
    await expect(dialog.locator(".workspace-sandbox-switch").getByRole("alert")).toHaveCount(0);
    await expect(dialog.getByRole("button", { name: "Copy as mirador-sandbox.json" })).toHaveCount(0);
    await expect(dialog.getByRole("button", { name: "Done" })).toBeDisabled();
    await expect(dialog.getByRole("button", { name: "Close" })).toBeDisabled();

    await sandboxTab(dialog, "General").click();
    await expect(dialog.locator(".workspace-sandbox-switch").getByRole("alert").locator("span")).toHaveText("1 conversation here starts afresh as it goes on: its agent won't remember what was said before.");
    await sandboxTab(dialog, "Image").click();
    await expect(inlineAlert).toBeVisible();

    await page.keyboard.press("Escape");
    await expect(dialog).toBeVisible();
    await expect(inlineAlert).toHaveCount(0);
    await expect(dialog.getByRole("button", { name: "Done" })).toBeEnabled();
    await expect(dialog.getByRole("button", { name: "Close" })).toBeEnabled();
    await dialog.getByRole("button", { name: "Done" }).click();
    await expect(dialog).toBeHidden();
  });

  await test.step("saved, the image is built on Mirador's base with the build's progress shown, then checked, and the sandbox runs on it", async () => {
    const dialog = await saveImageSetup(page, commands, "JAVA_HOME=/usr/lib/jvm/java-17");
    const steps = setupSteps(dialog);
    const building = stepRow(steps, "Run the setup commands");
    await expect(building.getByRole("img", { name: "Under way" })).toBeVisible();
    await expect(building.locator(".sandbox-setup-detail")).toHaveText("Part 2 of 2 of the build");
    await expect(building.getByRole("log", { name: "Build output" })).toContainText("#6 [2/2] RUN /bin/sh -eux -c ...");
    await expect(steps.locator(".sandbox-setup-name")).toHaveText([
      ...STEPS_OF_CLAUDE_CODE.slice(0, 5),
      "Run the setup commands",
      "Check that the image the setup made has what the agents need",
      "Install Claude Code 2.1.330",
      "Check that Claude Code 2.1.330 runs on the image the setup made",
    ]);
    await keepScreenshot(dialog, "image-setup-building");
    writeFileSync(setupHeldBy(), "");
    await expect(dialog.locator(".room-sandbox-setup")).toHaveText("Set up on this Mac.");
    await dialog.getByRole("button", { name: "Done" }).click();
    expect(await runsOn("With a JDK.")).toMatch(/^mirador-sandbox-setup:workspace-\S+-[0-9a-f]{12}$/);
    const [recipe] = setupRecipes();
    expect(recipe).toMatch(/^FROM mirador-sandbox-base:[0-9a-f]{10}\n/);
    expect(recipe).toContain('ENV JAVA_HOME="/usr/lib/jvm/java-17"\nRUN ["/bin/sh","-eux","-c","apt-get update\\napt-get install -y openjdk-17-jdk"]');
  });

  await test.step("the setup is copied as mirador-sandbox.json, to keep in the repository", async () => {
    const dialog = await openSandboxOf(page, projectCard(page), "project");
    await sandboxTab(dialog, "Image").click();
    await expect(dialog.getByRole("textbox", { name: "Setup commands" })).toHaveValue(commands);
    await expect(dialog.getByRole("textbox", { name: "Variables" })).toHaveValue("JAVA_HOME=/usr/lib/jvm/java-17");
    await dialog.getByRole("button", { name: "Copy as mirador-sandbox.json" }).click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText()).then((text) => JSON.parse(text))).toEqual({
      setup: ["apt-get update", "apt-get install -y openjdk-17-jdk"],
      env: { JAVA_HOME: "/usr/lib/jvm/java-17" },
    });
    await dialog.getByRole("button", { name: "Done" }).click();
  });

  await test.step("one whose command fails says the last of what the build said, in the sandbox's settings and the conversation's next turn", async () => {
    const dialog = await saveImageSetup(page, "apt-get install -y no-such-package", "");
    const failedSteps = setupSteps(dialog);
    await expect(failedSteps.locator("strong")).toHaveText("Setting it up failed.");
    await expect(failedSteps.locator(".sandbox-setup-problem")).toContainText("The sandbox's setup commands failed:\n");
    await expect(failedSteps.locator(".sandbox-setup-problem")).toContainText("#6 0.48 E: Unable to locate package no-such-package");
    await expect(stepRow(failedSteps, "Run the setup commands").getByRole("img", { name: "Failed" })).toBeVisible();
    await keepScreenshot(dialog, "image-setup-failed");
    await dialog.getByRole("button", { name: "Done" }).click();
    const runsBefore = vmRuns().length;
    await sendMessage(page, "SAY With a missing package.");
    await expect(page.locator(".error-line:visible").last()).toContainText("E: Unable to locate package no-such-package");
    expect(vmRuns()).toHaveLength(runsBefore);
  });

  await test.step("a base image saved with setup commands starts the conversation afresh once, and the setup is built once, on that image", async () => {
    const buildsBefore = setupRecipes().length;
    const dialog = await openSandboxOf(page, projectCard(page), "project");
    await sandboxTab(dialog, "Image").click();
    await dialog.getByRole("textbox", { name: "Base image" }).fill("team/dev:1");
    await dialog.getByRole("textbox", { name: "Setup commands" }).fill("apt-get install -y maven");
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(dialog.locator(".room-sandbox-image-setup").getByRole("alert").locator("span")).toHaveText("1 conversation here starts afresh as it goes on: its agent won't remember what was said before.");
    await dialog.getByRole("button", { name: "Change" }).click();
    await expect(dialog.locator(".room-starts-afresh")).toHaveCount(0);
    await expect(dialog.getByRole("button", { name: "Save" })).toBeDisabled();
    await expect(dialog.getByRole("textbox", { name: "Base image" })).toHaveValue("team/dev:1");
    await expect(dialog.getByRole("textbox", { name: "Setup commands" })).toHaveValue("apt-get install -y maven");
    await dialog.getByRole("button", { name: "Done" }).click();
    expect(await runsOn("On a base of my own, with Maven.")).toMatch(/^mirador-sandbox-setup:workspace-\S+-[0-9a-f]{12}$/);
    expect(setupRecipes().slice(buildsBefore)).toHaveLength(1);
    expect(setupRecipes().at(-1)).toMatch(/^FROM docker\.io\/team\/dev:1\n/);
  });

  await test.step("cleared, the sandbox runs on Mirador's base again", async () => {
    const dialog = await openSandboxOf(page, projectCard(page), "project");
    await sandboxTab(dialog, "Image").click();
    await dialog.getByRole("textbox", { name: "Base image" }).fill("");
    await dialog.getByRole("textbox", { name: "Setup commands" }).fill("");
    await dialog.getByRole("textbox", { name: "Variables" }).fill("");
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(dialog.locator(".room-sandbox-image-setup").getByRole("alert").locator("span")).toHaveText("1 conversation here starts afresh as it goes on: its agent won't remember what was said before.");
    await dialog.getByRole("button", { name: "Change" }).click();
    await expect(dialog.getByRole("button", { name: "Save" })).toBeDisabled();
    await dialog.getByRole("button", { name: "Done" }).click();
    expect(await runsOn("Without a setup.")).toMatch(/^mirador-sandbox-base:[0-9a-f]{10}$/);
  });
});

test("a mirador-sandbox.json in the workspace sets up its sandbox in the place of its fields, each new image it describes built only once the owner says so, in the sandbox's settings or the conversation", async ({ page }) => {
  test.skip(!sandboxesRunHere, "Sandboxes run on macOS 26 on Apple silicon only.");
  await signIn(page, host);
  await openConversation(page, builderConversation);
  const file = inProject("mirador-sandbox.json");
  const runsOn = async (message: string) => {
    await sendMessage(page, `SAY ${message}`);
    await waitForTurnToEnd(page);
    await expect(lastAgentMessage(page)).toHaveText(message);
    return imageRun(vmRuns().at(-1)!);
  };
  let turns = 0;
  /** The file changes while the conversation's turn is under way, as an agent's change would: held for the owner, who allows it. */
  const changeAsTheAgentWorks = async (change: () => void, heldAs: string) => {
    const turnMayEnd = join(host.root, `sandbox-file-turn-${++turns}`);
    await sendMessage(page, `WRITE ${JSON.stringify([{ waitFor: turnMayEnd }])}`);
    await expect.poll(promptsSoFar).toContain(turnMayEnd);
    change();
    await expect(heldCard(page).locator(".room-held-title")).toHaveText(heldAs);
    writeFileSync(turnMayEnd, "");
    await waitForTurnToEnd(page);
    await heldCard(page).getByRole("button", { name: "Allow" }).click();
    await expect(heldCard(page)).toBeHidden();
  };
  const asFileText = (content: object | string) => (typeof content === "string" ? content : `${JSON.stringify(content, null, 2)}\n`);
  const changedCard = (scope: Page | Locator) => scope.getByRole("region", { name: "The repository's sandbox setup changed" });
  const shownImage = (dialog: Locator) => dialog.locator(".sandbox-image-file-image dd");
  let builtOn = "";

  try {
    await test.step("an agent's new file is held like any agent config file, and once allowed it shows read only with its path in the place of the fields, with what building it would change, and nothing is built yet", async () => {
      const builds = setupRecipes().length;
      const content = { setup: ["apt-get install -y gradle"], env: { GRADLE_HOME: "/usr/share/gradle" } };
      await changeAsTheAgentWorks(() => writeFileSync(file, asFileText(content)), "Builder wants to add mirador-sandbox.json");
      await expect(changedCard(page)).toBeVisible();
      const dialog = await openSandboxOf(page, projectCard(page), "project");
      await expect(sandboxTab(dialog, "Image")).toHaveAttribute("data-badge", "warn");
      await expect(sandboxTab(dialog, "Image")).toHaveAttribute("aria-description", "mirador-sandbox.json describes a new image waiting to build.");
      const imageBanner = dialog.locator(".sandbox-pending-banner");
      await expect(imageBanner).toContainText("mirador-sandbox.json describes a new image waiting to build.");
      await imageBanner.getByRole("button", { name: "Open Image" }).click();
      await expect(sandboxTab(dialog, "Image")).toHaveAttribute("aria-selected", "true");
      await expect(imageBanner).toHaveCount(0);
      await expect(dialog.locator(".sandbox-image-file-path")).toHaveText(/^Set up by \S+\/project\/mirador-sandbox\.json$/);
      await expect(dialog.getByRole("button", { name: "What does “mirador-sandbox.json” mean?" })).toHaveAttribute(
        "data-hint",
        /The workspace's file wins over the fields here while it is there/,
      );
      await expect(dialog.getByRole("textbox", { name: "Setup commands" })).toHaveCount(0);
      await expect(dialog.getByRole("textbox", { name: "Base image" })).toHaveCount(0);
      await expect(shownImage(dialog)).toHaveText(["Mirador's own: Debian with git", "None", "None"]);
      const card = changedCard(dialog);
      await expect(card.locator(".diff-added")).toContainText(['+     "apt-get install -y gradle"', '+     "GRADLE_HOME": "/usr/share/gradle"']);
      await expect(card.locator(".room-held-kept")).toHaveText(
        "Until you build it, the sandbox runs on the image it has. The setup commands run as root, with the internet. Building it starts 1 conversation afresh: its agent won't remember what was said before.",
      );
      await keepScreenshot(dialog, "image-file-changed");
      await dialog.getByRole("button", { name: "Done" }).click();
      expect(await runsOn("Before the file's image.")).toMatch(/^mirador-sandbox-base:[0-9a-f]{10}$/);
      expect(setupRecipes()).toHaveLength(builds);
    });

    await test.step("built from the conversation, the image is made from the file, and the sandbox runs on it, shown in its settings", async () => {
      await changedCard(page).getByRole("button", { name: "Build" }).click();
      await expect(changedCard(page)).toBeHidden();
      builtOn = await runsOn("On the file's image.");
      expect(builtOn).toMatch(/^mirador-sandbox-setup:workspace-\S+-[0-9a-f]{12}$/);
      expect(setupRecipes().at(-1)).toContain('ENV GRADLE_HOME="/usr/share/gradle"\nRUN ["/bin/sh","-eux","-c","apt-get install -y gradle"]');
      const dialog = await openSandboxOf(page, projectCard(page), "project");
      await expect(sandboxTab(dialog, "Image")).not.toHaveAttribute("data-badge", /.+/);
      await sandboxTab(dialog, "Image").click();
      await expect(shownImage(dialog)).toHaveText(["Mirador's own: Debian with git", "apt-get install -y gradle", "GRADLE_HOME=/usr/share/gradle"]);
      await expect(changedCard(dialog)).toHaveCount(0);
      await dialog.getByRole("button", { name: "Done" }).click();
    });

    await test.step("changed on this computer, where the VM's guard keeps it from the agents, the file's new image waits; kept, the sandbox goes on on the one built, and its settings can still build the new one", async () => {
      writeFileSync(file, asFileText({ setup: ["apt-get install -y maven"] }));
      const dialog = await openSandboxOf(page, projectCard(page), "project");
      await sandboxTab(dialog, "Image").click();
      await expect(changedCard(dialog).locator(".diff-removed")).toContainText(['-     "apt-get install -y gradle"']);
      await changedCard(dialog).getByRole("button", { name: "Keep the current image" }).click();
      await expect(changedCard(dialog)).toHaveCount(0);
      await expect(dialog.locator(".sandbox-image-file-kept")).toHaveText("The file describes another image, which you chose not to build. Build it");
      await dialog.locator(".sandbox-image-file-kept").getByRole("button", { name: "Build it" }).click();
      await expect(dialog.locator(".room-starts-afresh")).toContainText("starts 1 conversation afresh");
      await dialog.locator(".room-starts-afresh").getByRole("button", { name: "Cancel" }).click();
      await expect(dialog.locator(".room-starts-afresh")).toHaveCount(0);
      await dialog.getByRole("button", { name: "Done" }).click();
      await expect(changedCard(page)).toHaveCount(0);
      expect(await runsOn("Still on the file's first image.")).toBe(builtOn);
    });

    await test.step("one that can't be used says why, and the sandbox goes on on the image built", async () => {
      writeFileSync(file, '{"setup": ["make"], "env": {"HOME": "/root"}}');
      const dialog = await openSandboxOf(page, projectCard(page), "project");
      await expect(sandboxTab(dialog, "Image")).toHaveAttribute("data-badge", "danger");
      await expect(sandboxTab(dialog, "Image")).toHaveAttribute("aria-description", "mirador-sandbox.json can't be used.");
      const invalidBanner = dialog.locator(".sandbox-pending-banner.danger");
      await expect(invalidBanner).toContainText("mirador-sandbox.json can't be used.");
      await invalidBanner.getByRole("button", { name: "Open Image" }).click();
      await expect(dialog.locator(".sandbox-image-file-problem")).toHaveText("mirador-sandbox.json can't be used, so the sandbox runs on the image it has. The sandbox sets HOME itself.");
      await expect(shownImage(dialog).nth(1)).toHaveText("apt-get install -y gradle");
      await dialog.getByRole("button", { name: "Done" }).click();
      expect(await runsOn("Still on the image built.")).toBe(builtOn);
    });

    await test.step("gone, the file leaves the sandbox to its own fields again, and it runs on its own image", async () => {
      rmSync(file);
      const dialog = await openSandboxOf(page, projectCard(page), "project");
      await sandboxTab(dialog, "Image").click();
      await expect(dialog.getByRole("textbox", { name: "Setup commands" })).toHaveValue("");
      await expect(dialog.locator(".sandbox-image-file")).toHaveCount(0);
      await dialog.getByRole("button", { name: "Done" }).click();
      expect(await runsOn("Without the file.")).toMatch(/^mirador-sandbox-base:[0-9a-f]{10}$/);
    });
  } finally {
    rmSync(file, { force: true });
  }
});

test("a sandbox whose next step comes after another sandbox's says what it waits for, in its settings and in the conversation waiting for it, and is set up once that step is over", async ({ page }) => {
  test.skip(!sandboxesRunHere, "Sandboxes run on macOS 26 on Apple silicon only.");
  await signIn(page, host);
  const card = projectCard(page);
  const nameBaseImageIn = async (dialog: Locator, name: string, { startsConversationsAfresh }: { startsConversationsAfresh: boolean }) => {
    await sandboxTab(dialog, "Image").click();
    await dialog.getByRole("textbox", { name: "Base image" }).fill(name);
    await dialog.getByRole("button", { name: "Save" }).click();
    if (startsConversationsAfresh) await dialog.getByRole("button", { name: "Change" }).click();
    await expect(dialog.getByRole("textbox", { name: "Base image" })).toHaveValue(name);
  };
  const theProjects = await openSandboxOf(page, card, "project");
  await nameBaseImageIn(theProjects, "team/slow-check:1", { startsConversationsAfresh: true });
  const checkingTheProjects = stepRow(setupSteps(theProjects), "Check that team/slow-check:1 has what the agents need");
  await expect(checkingTheProjects.getByRole("img", { name: "Under way" })).toBeVisible();
  await theProjects.getByRole("button", { name: "Done" }).click();

  const behind = join(host.root, "behind");
  execFileSync("git", ["init", "-q", behind]);
  await addWorkspaceFromSidebar(page, behind, "Builder · Claude Code");
  const dialog = await openSandboxOf(page, workspaceCard(page, behind), "behind");
  await sandboxSwitch(dialog).check();
  await expect(dialog.locator(".room-sandbox-setup")).toHaveText("Set up on this Mac.");
  await nameBaseImageIn(dialog, "acme/tools:1", { startsConversationsAfresh: false });
  const steps = setupSteps(dialog);
  const waitsFor = /^Waiting for another sandbox's setup: Check that team\/slow-check:1 has what the agents need · \d+:\d\d$/;
  await expect(steps.locator(".sandbox-setup-waiting")).toHaveText(waitsFor);
  await expect(steps.getByRole("status")).toHaveText("Step 6 of 8");
  await expect(stepRow(steps, "Check that acme/tools:1 has what the agents need").getByRole("img", { name: "Still to come" })).toBeVisible();
  await expect(steps.getByRole("img", { name: "Under way" })).toHaveCount(0);
  await keepScreenshot(dialog, "waiting-behind");
  await dialog.getByRole("button", { name: "Done" }).click();

  const previousUrl = page.url();
  await workspaceCard(page, behind).getByRole("button", { name: "+ New conversation" }).click();
  await expect(page).not.toHaveURL(previousUrl);
  const waitingFor = chatHeader(page).locator(".status-detail");
  await expect(waitingFor).toHaveText("Setting up the sandbox: waiting for another sandbox's setup…");
  const setupCard = page.locator(".sandbox-setup-card:visible");
  await expect(setupCard.locator(".sandbox-setup-doing")).toHaveText("Step 6 of 8: Waiting for another sandbox's setup: Check that team/slow-check:1 has what the agents need");
  await keepScreenshot(setupCard, "conversation-waiting-behind");

  writeFileSync(checkHeldBy(), "");
  await expect(waitingFor).toHaveCount(0);
  await expect(setupCard).toHaveCount(0);
  const settled = await openSandboxOf(page, workspaceCard(page, behind), "behind");
  await expect(settled.locator(".room-sandbox-setup")).toHaveText("Set up on this Mac.");
  await settled.getByRole("button", { name: "Done" }).click();
  const cleared = await openSandboxOf(page, card, "project");
  await nameBaseImageIn(cleared, "", { startsConversationsAfresh: true });
  await expect(cleared.locator(".room-sandbox-setup")).toHaveText("Set up on this Mac.");
  await cleared.getByRole("button", { name: "Done" }).click();
});

test("while the workspace is sandboxed, a Codex profile is refused with what to do instead, and new conversations can't start in worktrees", async ({ page }) => {
  test.skip(!sandboxesRunHere, "Sandboxes run on macOS 26 on Apple silicon only.");
  await signIn(page, host);
  const card = projectCard(page);
  await card.getByLabel("Agent", { exact: true }).selectOption({ label: "Coder · Codex" });

  await test.step("the workspace row and sandbox settings say new conversations start on a profile that can't run there", async () => {
    await expect(card.locator(".workspace-sandbox-profile-warning")).toHaveText("Default profile can't run in the sandbox");
    await expect(card.locator(".workspace-sandboxed.has-warning")).toBeVisible();
    const dialog = await openSandboxOf(page, card, "project");
    await expect(dialog.locator(".workspace-sandbox-starts-on-why")).toHaveText(
      "New conversations here start on a profile that can't run in the sandbox. Coder's Codex has no API key set for its model provider (such as OPENAI_API_KEY).",
    );
    await expect(startOnPicker(dialog).locator("option:not([disabled])")).toHaveText(["Builder · Claude Code"]);
    await keepScreenshot(dialog, "starts-on-refused");
    await expect(sandboxSwitch(dialog)).toBeChecked();
    await dialog.getByRole("button", { name: "Done" }).click();
  });

  await test.step("+ warns instead of starting a failing conversation, and lets you start on a profile that runs in the sandbox", async () => {
    const execsBefore = containerCalls().filter(([command]) => command === "exec").length;
    const rowsBefore = await card.locator("li[data-reorder-id]").count();
    const urlBefore = page.url();
    await card.getByRole("button", { name: "+ New conversation" }).click();
    const blocked = page.getByRole("dialog", { name: "Can't start in the sandbox" });
    await expect(blocked).toBeVisible();
    await expect(blocked.locator(".sandbox-start-blocked-why")).toHaveText(
      "Coder's Codex has no API key set for its model provider (such as OPENAI_API_KEY).",
    );
    await expect(page).toHaveURL(urlBefore);
    await expect(card.locator("li[data-reorder-id]")).toHaveCount(rowsBefore);
    expect(containerCalls().filter(([command]) => command === "exec")).toHaveLength(execsBefore);
    await keepScreenshot(blocked, "codex-start-blocked");

    await blocked.getByRole("button", { name: "Start on Builder · Claude Code" }).click();
    await expect(blocked).toHaveCount(0);
    await expect(page).not.toHaveURL(urlBefore);
    await expect(chatHeader(page).locator(".conversation-sandboxed")).toHaveText("Sandboxed");
    await expect(chatHeader(page)).toContainText("Builder");
    await expect(card.locator(".workspace-sandbox-profile-warning")).toBeVisible();
  });

  await test.step("the sandbox's settings start new conversations on a profile picked there from those that can run in it", async () => {
    const dialog = await openSandboxOf(page, card, "project");
    await startOnPicker(dialog).selectOption({ label: "Builder · Claude Code" });
    await expect(dialog.locator(".workspace-sandbox-starts-on")).toHaveCount(0);
    await expect(card.locator(".agent-chip-label")).toHaveText("Builder · Claude Code");
    await dialog.getByRole("button", { name: "Done" }).click();
    await expect(card.locator(".workspace-sandbox-profile-warning")).toHaveCount(0);
    await expect(card.locator(".workspace-sandboxed.has-warning")).toHaveCount(0);
  });

  await test.step("the worktree choice is off, says why, and leads to the sandbox's settings", async () => {
    await clickWorkspaceButton(card, "Where conversations work…");
    const where = page.getByRole("dialog", { name: "Where conversations work in project" });
    await expect(where.getByRole("radio", { name: /The project folder/ })).toBeChecked();
    await expect(where.getByRole("radio", { name: /A worktree of their own/ })).toBeDisabled();
    await expect(where.locator(".worktrees-sandboxed")).toContainText("While this workspace runs its agents in a sandbox, new conversations start in the project folder: the sandbox doesn't see worktrees.");
    await expect(where.getByRole("button", { name: /^Start one in / })).toHaveCount(0);
    await keepScreenshot(where, "worktrees-off");
    await where.getByRole("button", { name: "Sandbox settings…" }).click();
    await expect(where).toHaveCount(0);
    await expect(sandboxSwitch(sandboxDialog(page, "project"))).toBeChecked();
    await sandboxDialog(page, "project").getByRole("button", { name: "Done" }).click();
  });
});

test("turned off, sandboxed conversations stay in the sandbox unless moved out, and taking them out clears their marks once confirmed", async ({ page }) => {
  test.skip(!sandboxesRunHere, "Sandboxes run on macOS 26 on Apple silicon only.");
  await signIn(page, host);
  const card = projectCard(page);
  await openConversation(page, builderConversation);
  await expect(chatHeader(page).locator(".conversation-sandboxed")).toBeVisible();

  await test.step("turning the switch off by default keeps existing sandboxed conversations in the sandbox without confirmation", async () => {
    const dialog = await openSandboxOf(page, card, "project");
    const takeOut = dialog.getByRole("checkbox", { name: /^Move the (\d+ )?sandboxed conversations? out when turning this off$/ });
    await expect(takeOut).not.toBeChecked();
    await sandboxSwitch(dialog).uncheck();
    await expect(dialog.getByRole("alert")).toHaveCount(0);
    await expect(sandboxSwitch(dialog)).not.toBeChecked();
    await expect(dialog.locator(".workspace-sandbox-still-in")).toContainText(/^\d+ conversations? here still runs? in the sandbox\./);
    await expect(sandboxTab(dialog, "Network")).toBeVisible();
    await dialog.getByRole("button", { name: "Done" }).click();
    await expect(card.locator(".workspace-sandboxed")).toHaveCount(0);
    await expect(chatHeader(page).locator(".conversation-sandboxed")).toBeVisible();
  });

  await test.step("turning off with move-out checked asks to confirm without showing the bring-in option, and clears marks once confirmed", async () => {
    const dialog = await openSandboxOf(page, card, "project");
    await sandboxSwitch(dialog).check();
    await expect(sandboxSwitch(dialog)).toBeChecked();
    await dialog.getByRole("checkbox", { name: /^Move the (\d+ )?sandboxed conversations? out when turning this off$/ }).check();
    await sandboxSwitch(dialog).uncheck();
    await expect(dialog.getByRole("alert").locator("span")).toHaveText("2 conversations here start afresh as they go on: their agents won't remember what was said before.");
    await expect(dialog.locator(".workspace-sandbox-bring-in")).toHaveCount(0);
    await dialog.getByRole("button", { name: "Change" }).click();
    await expect(sandboxSwitch(dialog)).not.toBeChecked();
    await dialog.getByRole("button", { name: "Done" }).click();
    await expect(card.locator(".workspace-sandboxed")).toHaveCount(0);
    await expect(chatHeader(page).locator(".conversation-sandboxed")).toHaveCount(0);
  });

  await clickWorkspaceButton(card, "Where conversations work…");
  const where = page.getByRole("dialog", { name: "Where conversations work in project" });
  await expect(where.getByRole("radio", { name: /A worktree of their own/ })).toBeChecked();
  await expect(where.getByRole("radio", { name: /A worktree of their own/ })).toBeEnabled();
  await where.getByRole("button", { name: "Cancel" }).click();

  await test.step("turning the sandbox on switches a refused default profile automatically when exactly one profile can run there", async () => {
    await card.getByLabel("Agent", { exact: true }).selectOption({ label: "Coder · Codex" });
    const reopen = await openSandboxOf(page, card, "project");
    await expect(reopen.locator(".workspace-sandbox-starts-on")).toBeVisible();
    await sandboxSwitch(reopen).check();
    await expect(reopen.locator(".workspace-sandbox-switched-profile")).toHaveText("New conversations now start on Builder · Claude Code, which can run in the sandbox.");
    await expect(reopen.locator(".workspace-sandbox-starts-on")).toHaveCount(0);
    await expect(card.locator(".agent-chip-label")).toHaveText("Builder · Claude Code");
    await sandboxSwitch(reopen).uncheck();
    await expect(sandboxSwitch(reopen)).not.toBeChecked();
    await reopen.getByRole("button", { name: "Done" }).click();
  });
});

test("turned on, the workspace's sandbox leaves its conversations on this computer unless brought in, new ones start in it marked in the sidebar, and one moves in and out from its mark", async ({ page }) => {
  test.skip(!sandboxesRunHere, "Sandboxes run on macOS 26 on Apple silicon only.");
  writeBunProgram(host.fakeProgramsDir, "opencode", join(import.meta.dirname, "fake-acp-agent.ts"), { FAKE_ACP_PROMPTS: join(host.root, "prompts-here") });
  await signIn(page, host);
  const card = projectCard(page);
  const agentChip = card.getByLabel("Agent", { exact: true });
  const timeline = page.locator(".timeline:visible");
  const contextCleared = timeline.getByText("Context cleared: the agent starts afresh");
  const sandboxRuns = () => containerCalls().filter(([command]) => command === "exec").length;
  const rowMark = (conversationId: string) => page.locator(`li[data-reorder-id="${conversationId}"] .conversation-sandboxed-row`);
  const headerMark = () => chatHeader(page).locator(".conversation-sandbox .sandboxed-mark");
  const placeMenu = () => page.getByRole("menu", { name: "Where this conversation's agent runs" });
  const askToMove = () => page.getByRole("alertdialog", { name: "Where this conversation's agent runs" });

  await test.step("new conversations start in the project folder, on this computer while the sandbox is off", async () => {
    await clickWorkspaceButton(card, "Where conversations work…");
    const where = page.getByRole("dialog", { name: "Where conversations work in project" });
    await where.getByRole("radio", { name: /The project folder/ }).check();
    await where.getByRole("button", { name: "Save" }).click();
    await expect(where).toHaveCount(0);
    const profiles = await createProfile(page, "Here", "", "", "opencode");
    await profiles.getByRole("button", { name: "Close" }).click();
  });

  await agentChip.selectOption({ label: "Here · opencode" });
  const kept = await startConversation(page);
  await sendMessage(page, "SAY Before the sandbox.");
  await waitForTurnToEnd(page);
  await agentChip.selectOption({ label: "Builder · Claude Code" });
  const moving = await startConversation(page);

  await test.step("the sandbox turns on without bringing them in, saying what that leaves open", async () => {
    const dialog = await openSandboxOf(page, card, "project");
    const bringIn = dialog.getByRole("checkbox", { name: /^Bring the \d+ conversations here into the sandbox too$/ });
    await expect(bringIn).not.toBeChecked();
    await expect(dialog.locator(".workspace-sandbox-bring-in .hint")).toHaveText(
      "Left out, they go on on this computer as they are, and only new conversations start in the sandbox. An agent on this computer can still run what a sandboxed agent writes in the project folder.",
    );
    await keepScreenshot(dialog, "bring-in-left-out");
    await sandboxSwitch(dialog).check();
    await expect(dialog.getByRole("alert")).toHaveCount(0);
    await expect(sandboxSwitch(dialog)).toBeChecked();
    await expect(dialog.locator(".workspace-sandbox-outside")).toHaveText(/^\d+ conversations here run on this computer, outside the sandbox\. Move one in from the mark at its top\.$/);
    await dialog.getByRole("button", { name: "Done" }).click();
  });

  await test.step("a conversation left out goes on in its session on this computer, marked so", async () => {
    await openConversation(page, kept);
    await expect(headerMark()).toHaveText("On this computer");
    await expect(rowMark(kept)).toHaveCount(0);
    const runsBefore = sandboxRuns();
    await sendMessage(page, "SAY Still here.");
    await waitForTurnToEnd(page);
    await expect(lastAgentMessage(page)).toHaveText("Still here.");
    await expect(contextCleared).toHaveCount(0);
    expect(sandboxRuns()).toBe(runsBefore);
  });

  await test.step("a new conversation starts in the sandbox, marked in the sidebar too", async () => {
    const started = await startConversation(page);
    await expect(headerMark()).toHaveText("Sandboxed");
    await expect(rowMark(started)).toHaveAttribute("data-hint", "Runs in the sandbox");
    await keepScreenshot(card, "sidebar-row-marks");
    await sendMessage(page, "SAY In the sandbox.");
    await waitForTurnToEnd(page);
    await expect(lastAgentMessage(page)).toHaveText("In the sandbox.");
  });

  await test.step("moved in from its mark, the conversation's agent works in the sandbox", async () => {
    await openConversation(page, moving);
    await expect(headerMark()).toHaveText("On this computer");
    await headerMark().click();
    await expect(placeMenu().getByRole("menuitemcheckbox", { name: "Run in the sandbox" })).toHaveAttribute("aria-checked", "false");
    await keepScreenshot(chatHeader(page), "conversation-menu-outside");
    await placeMenu().getByRole("menuitemcheckbox", { name: "Run in the sandbox" }).click();
    await expect(headerMark()).toHaveText("Sandboxed");
    await expect(rowMark(moving)).toHaveCount(1);
    const runsBefore = sandboxRuns();
    await sendMessage(page, "FOLDER");
    await waitForTurnToEnd(page);
    await expect(lastAgentMessage(page)).toHaveText(`Working in ${realpathSync(host.projectDir)}`);
    expect(sandboxRuns()).toBeGreaterThan(runsBefore);
  });

  await test.step("moved out again once confirmed, as its agent would forget what was said, it runs on this computer", async () => {
    await headerMark().click();
    await expect(placeMenu().getByRole("menuitemcheckbox", { name: "Run in the sandbox" })).toHaveAttribute("aria-checked", "true");
    await placeMenu().getByRole("menuitemcheckbox", { name: "Run in the sandbox" }).click();
    await expect(askToMove()).toContainText("Its agent moves to this computer and starts afresh: it won't remember what was said before.");
    await keepScreenshot(chatHeader(page), "conversation-move-out-asks");
    await askToMove().getByRole("button", { name: "Move it out" }).click();
    await expect(headerMark()).toHaveText("On this computer");
    await expect(rowMark(moving)).toHaveCount(0);
  });

  await test.step("the mark's menu opens the sandbox's settings, where it is turned off taking the sandboxed conversation out too", async () => {
    await headerMark().click();
    await placeMenu().getByRole("menuitem", { name: "Sandbox settings…" }).click();
    const dialog = sandboxDialog(page, "project");
    await dialog.getByRole("checkbox", { name: /^Move the (\d+ )?sandboxed conversations? out when turning this off$/ }).check();
    await sandboxSwitch(dialog).uncheck();
    await dialog.getByRole("button", { name: "Change" }).click();
    await expect(sandboxSwitch(dialog)).not.toBeChecked();
    await dialog.getByRole("button", { name: "Done" }).click();
    await expect(headerMark()).toHaveCount(0);
  });

  await test.step("while the workspace switch is off, an individual conversation can still opt into the sandbox from its settings", async () => {
    await chatHeader(page).locator(".conversation-settings-toggle").click();
    const settingsPopover = page.getByRole("dialog", { name: "This conversation's settings" });
    const runInSandbox = settingsPopover.getByRole("checkbox", { name: "Run in the sandbox" });
    await expect(runInSandbox).toBeEnabled();
    await expect(runInSandbox).not.toBeChecked();
    await runInSandbox.click();
    await expect(settingsPopover.getByRole("alertdialog")).toContainText("Its agent moves into the sandbox and starts afresh: it won't remember what was said before.");
    await settingsPopover.getByRole("button", { name: "Move it in" }).click();
    await expect(runInSandbox).toBeChecked();
    await page.keyboard.press("Escape");
    await expect(headerMark()).toHaveText("Sandboxed");
    await expect(rowMark(moving)).toHaveCount(1);
    const runsBefore = sandboxRuns();
    await sendMessage(page, "SAY Opted in alone.");
    await waitForTurnToEnd(page);
    await expect(lastAgentMessage(page)).toHaveText("Opted in alone.");
    expect(sandboxRuns()).toBeGreaterThan(runsBefore);
    await headerMark().click();
    await placeMenu().getByRole("menuitemcheckbox", { name: "Run in the sandbox" }).click();
    await askToMove().getByRole("button", { name: "Move it out" }).click();
    await expect(headerMark()).toHaveCount(0);
    await expect(rowMark(moving)).toHaveCount(0);
  });
});

test("the switch stays off where the way to the workspace follows a link inside a folder a sandbox worked in, saying so", async ({ page }) => {
  test.skip(!sandboxesRunHere, "Sandboxes run on macOS 26 on Apple silicon only.");
  const elsewhere = join(host.root, "elsewhere");
  execFileSync("git", ["init", "-q", elsewhere]);
  const linked = inProject("linked");
  symlinkSync(elsewhere, linked);
  await signIn(page, host);
  await addWorkspaceFromSidebar(page, linked);
  const dialog = await openSandboxOf(page, workspaceCard(page, linked), "linked");
  await expect(reasons(dialog)).toHaveText(
    `The way to the workspace follows the link ${join(realpathSync(host.projectDir), "linked")}, inside a folder a sandbox worked in, whose agents could have made it lead anywhere: open the workspace at the folder the link leads to, to use a sandbox.`,
  );
  await expect(sandboxSwitch(dialog)).toBeDisabled();
  await keepScreenshot(dialog, "way-through-link-sandbox-left");
  await dialog.getByRole("button", { name: "Done" }).click();
});

/** A VM another Mirador on this computer runs, as the shared `container` lists it, mounting `folder` read and write; it goes again with the call it returns. */
function anotherMiradorsVmIn(folder: string) {
  const name = "mirador-of-another-host";
  const changeState = (changing: (state: { vms: Record<string, Record<string, string>>; mounts?: Record<string, unknown[]> }) => void) => {
    const statePath = join(containerState(), "state.json");
    const state = JSON.parse(readFileSync(statePath, "utf8"));
    changing(state);
    writeFileSync(`${statePath}.spec`, JSON.stringify(state));
    renameSync(`${statePath}.spec`, statePath);
  };
  changeState((state) => {
    state.vms[name] = { "mirador.host": "another-mirador", "mirador.owner": "workspace:theirs" };
    state.mounts = { ...state.mounts, [name]: [{ source: `${folder}/`, options: [] }] };
  });
  return () =>
    changeState((state) => {
      delete state.vms[name];
      delete state.mounts?.[name];
    });
}

test("a sandboxed conversation doesn't start its VM where another Mirador on this computer has one writing in the workspace, saying so, and does once that one has gone", async ({ page }) => {
  test.skip(!sandboxesRunHere, "Sandboxes run on macOS 26 on Apple silicon only.");
  const shared = join(host.root, "shared-with-another");
  execFileSync("git", ["init", "-q", shared]);
  await signIn(page, host);
  await addWorkspaceFromSidebar(page, shared);
  const card = workspaceCard(page, shared);
  await card.getByLabel("Agent", { exact: true }).selectOption({ label: "Builder · Claude Code" });
  const dialog = await openSandboxOf(page, card, "shared-with-another");
  await sandboxSwitch(dialog).check();
  await expect(dialog.locator(".room-sandbox-setup")).toHaveText("Set up on this Mac.");
  await dialog.getByRole("button", { name: "Done" }).click();

  const gone = anotherMiradorsVmIn(realpathSync(shared));
  try {
    const previousUrl = page.url();
    await card.getByRole("button", { name: "+ New conversation" }).click();
    await expect(page).not.toHaveURL(previousUrl);
    const runsBefore = containerCalls().filter(([command]) => command === "run").length;
    await sendMessage(page, "SAY Hello.");
    await expect(page.locator(".error-line:visible")).toContainText(
      `Another Mirador on this computer has a sandbox at work that writes in ${realpathSync(shared)}, where this sandbox would work or on the way there: wait until that sandbox stops, or stop it in that Mirador, to use this one.`,
    );
    await keepPageScreenshot(page, "other-mirador-writes-there");
    expect(containerCalls().filter(([command]) => command === "run")).toHaveLength(runsBefore);
  } finally {
    gone();
  }

  await sendMessage(page, "SAY Hello again.");
  await waitForTurnToEnd(page);
  await expect(lastAgentMessage(page)).toHaveText("Hello again.");
});

test("a repository the owner makes in the workspace while its VM runs, with a hooks folder of its own, stops the VM by the turn's end, and the next turn works in one that guards it", async ({ page }) => {
  test.skip(!sandboxesRunHere, "Sandboxes run on macOS 26 on Apple silicon only.");
  const shared = join(host.root, "shared-with-another");
  await signIn(page, host);
  const card = workspaceCard(page, shared);
  const previousUrl = page.url();
  await card.getByRole("button", { name: "+ New conversation" }).click();
  await expect(page).not.toHaveURL(previousUrl);
  await sendMessage(page, "SAY Ready.");
  await waitForTurnToEnd(page);

  const runsBefore = vmRuns().length;
  const run = vmRuns().findLast((each) => JSON.stringify(each).includes(realpathSync(shared)))!;
  const vm = run[run.indexOf("--name") + 1]!;
  const vmStopped = () => containerCalls().some(([command, name]) => command === "stop" && name === vm);
  const holdsTheTurn = join(host.root, "holds-the-turn-89");
  await sendMessage(page, `WRITE ${JSON.stringify([{ waitFor: holdsTheTurn }])}`);
  await expect.poll(() => promptsSoFar().includes(holdsTheTurn)).toBe(true);

  const vendored = join(shared, "vendor", "lib");
  mkdirSync(vendored, { recursive: true });
  execFileSync("git", ["init", "-q", vendored]);
  execFileSync("git", ["-C", vendored, "config", "core.hooksPath", "githooks"]);
  writeFileSync(holdsTheTurn, "");
  await expect.poll(vmStopped, { timeout: 15_000 }).toBe(true);
  await waitForTurnToEnd(page);

  await sendMessage(page, "SAY Guarded.");
  await waitForTurnToEnd(page);
  await expect(lastAgentMessage(page)).toHaveText("Guarded.");
  expect(vmRuns()).toHaveLength(runsBefore + 1);
  const [workspaceGuarded] = guardedIn(mountsOfRun(vmRuns().at(-1)!));
  expect(workspaceGuarded).toMatchObject({ folder: realpathSync(shared), parts: { folders: ["vendor/lib/githooks"] } });
});

test("where none of the profiles can run in the sandbox, its settings say so and name the kind that could", async ({ page }) => {
  await signIn(page, host);
  const card = projectCard(page);
  await card.getByLabel("Agent", { exact: true }).selectOption({ label: "Coder · Codex" });
  const profiles = await openProfiles(page);
  const madeOnlyWhereSandboxesRun = ["Here"];
  for (const name of ["Builder", ...(sandboxesRunHere ? madeOnlyWhereSandboxesRun : [])]) {
    await profiles.locator(".profile-list li", { hasText: name }).click();
    await profiles.getByRole("button", { name: "Delete profile" }).click();
    await profiles.getByRole("button", { name: "Confirm: Delete profile" }).click();
  }
  await profiles.getByRole("button", { name: "Close" }).click();

  const dialog = await openSandboxOf(page, card, "project");
  await expect(dialog.locator(".workspace-sandbox-no-profile-runs")).toHaveText(
    "None of your profiles can run in the sandbox. Profiles with an API key (or a Claude Code sandbox sign-in) can.",
  );
  await expect(startOnPicker(dialog)).toHaveCount(0);
  await dialog.getByRole("button", { name: "Done" }).click();
});

const PI_KEY = "sk-e2e-pi-gateway-key-4321";
const PI_TEAM = "e2e-pi-team-header-9876";
const piWorkspace = () => join(host.root, "pi-project");

/** A pi agent folder made for the test, as the profile names it in PI_CODING_AGENT_DIR. */
function piAgentFolder(name: string, models: unknown, settings: unknown) {
  const folder = join(host.root, name);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "models.json"), JSON.stringify(models));
  writeFileSync(join(folder, "settings.json"), JSON.stringify(settings));
  return folder;
}

/** The pi the host asks for its version, which the sandbox's image installs from npm. */
function piSayingItsVersion() {
  const program = join(host.root, "fake-pi", "pi");
  mkdirSync(dirname(program), { recursive: true });
  writeFileSync(program, `#!/bin/sh\necho 1.6.0\n`);
  chmodSync(program, 0o755);
  return program;
}

/** A model provider on this computer that answers every request and keeps the path and headers of each. */
async function modelProviderHere() {
  const requests: { path: string; headers: IncomingHttpHeaders }[] = [];
  const server = createServer((request, response) => {
    requests.push({ path: request.url ?? "", headers: request.headers });
    response.writeHead(200, { "content-type": "application/json" }).end(`{"answered":true}`);
  });
  await new Promise<void>((listening) => server.listen(0, "127.0.0.1", listening));
  return { baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, requests, close: () => server.close() };
}

/** A connection as the VM's relays pass a program's on, past the byte Mirador says as it takes it. */
const takenConnection = (socketPath: string) =>
  new Promise<Socket>((taken, failed) => {
    const socket = connect(socketPath);
    socket.once("error", failed);
    socket.once("readable", () => {
      socket.read(1);
      taken(socket);
    });
  });

/** What the model proxy answers a JSON POST the VM's model relay passes on, by the socket the VM was given. */
async function postedThroughModelSocket(socketPath: string, path: string, headers: Record<string, string>, payload: object) {
  const socket = await takenConnection(socketPath);
  return new Promise<string>((answered, failed) => {
    const asking = httpRequest({ createConnection: () => socket, path, method: "POST", headers: { host: "127.0.0.1:7702", "content-type": "application/json", connection: "close", ...headers } }, (response) => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", (chunk: string) => (body += chunk));
      response.on("end", () => answered(`${response.statusCode} ${body.trim()}`));
    });
    asking.on("error", failed);
    asking.end(JSON.stringify(payload));
  });
}

/** What the model proxy answers a request the VM's model relay passes on, by the socket the VM was given. */
const askedThroughModelSocket = (socketPath: string, path: string, headers: Record<string, string>, model: string, rest: object = {}) =>
  postedThroughModelSocket(socketPath, path, headers, { model, ...rest });

test("a pi profile's agent runs in the sandbox on the pi of this computer, reaching its model through Mirador, which adds its key and headers; one on a model pi knows by itself is refused saying why", async ({ page }) => {
  test.skip(!sandboxesRunHere, "Sandboxes run on macOS 26 on Apple silicon only.");
  const provider = await modelProviderHere();
  try {
    const piAgent = piAgentFolder(
      "pi-agent",
      {
        providers: {
          gateway: {
            api: "openai-completions",
            baseUrl: provider.baseUrl,
            apiKey: "$PIPER_KEY",
            headers: { "x-team": "${PIPER_TEAM}" },
            models: [{ id: "e2e-model", name: "E2E model" }, { id: "elsewhere", baseUrl: "http://127.0.0.1:9/v1" }],
          },
        },
      },
      { defaultProvider: "gateway", defaultModel: "e2e-model", defaultThinkingLevel: "low", packages: ["npm:an-extension-of-this-computer"] },
    );
    const builtInAgent = piAgentFolder("pi-agent-built-in", {}, { defaultProvider: "anthropic", defaultModel: "claude-sonnet-4-5" });
    const pi = piSayingItsVersion();
    mkdirSync(piWorkspace(), { recursive: true });
    execFileSync("git", ["init", "-q", piWorkspace()]);

    await signIn(page, host);
    for (const [name, folder, more] of [
      ["Piper", piAgent, `\nPIPER_KEY=${PI_KEY}\nPIPER_TEAM=${PI_TEAM}`],
      ["Builtin", builtInAgent, ""],
    ]) {
      const profiles = await createProfile(page, name!, `PI_CODING_AGENT_DIR=${folder}\nPI_ACP_PI_COMMAND=${pi}\nPI_OFFLINE=1${more}`, "", "pi");
      await profiles.getByRole("button", { name: "Close" }).click();
    }
    await addWorkspaceFromSidebar(page, piWorkspace());
    const card = workspaceCard(page, piWorkspace());
    await card.getByLabel("Agent", { exact: true }).selectOption({ label: "Builtin · pi" });

    await test.step("the sandbox's settings say why the pi profile on a model pi knows by itself can't run there, and offer the one that can", async () => {
      const dialog = await openSandboxOf(page, card, "pi-project");
      await expect(dialog.locator(".workspace-sandbox-starts-on-why")).toHaveText(
        "New conversations here start on a profile that can't run in the sandbox. Builtin uses a model pi knows by itself. A sandbox reaches only a model that pi's models.json sets up: add it there with its key.",
      );
      await expect(startOnPicker(dialog).locator("option:not([disabled])")).toHaveText(["Piper · pi"]);
      await keepScreenshot(dialog, "pi-starts-on-refused");
      await startOnPicker(dialog).selectOption({ label: "Piper · pi" });
      await expect(dialog.locator(".workspace-sandbox-starts-on")).toHaveCount(0);
      await sandboxSwitch(dialog).check();
      await expect(dialog.locator(".room-sandbox-setup")).toHaveText("Set up on this Mac.");
      await dialog.getByRole("button", { name: "Done" }).click();
    });

    const previousUrl = page.url();
    await card.getByRole("button", { name: "+ New conversation" }).click();
    await expect(page).not.toHaveURL(previousUrl);
    await expect(chatHeader(page).locator(".conversation-sandboxed")).toHaveText("Sandboxed");
    const seen = join(host.root, "pi-seen");
    const shown = ["MIRADOR_PI_MODELS", "MIRADOR_PI_SETTINGS", "PI_ACP_PI_COMMAND", "PI_CODING_AGENT_DIR", "PIPER_KEY", "PIPER_TEAM"].map((name) => `{{env:${name}}}`).join("\n");
    await sendMessage(page, `WRITE ${JSON.stringify([{ edit: seen, content: shown }])}`);
    await waitForTurnToEnd(page);
    const [models, settings, piCommand, agentFolder, ...keys] = readFileSync(seen, "utf8").split("\n");
    const { providers } = JSON.parse(models!) as { providers: Record<string, { baseUrl: string }> };
    const relayed = /^http:\/\/127\.0\.0\.1:7702\/p\/[A-Za-z0-9-]+$/;

    await test.step("pi in the VM gets every reachable model on its own proxy route with a key that is none, the settings that choose its model, and none of the key's values", () => {
      expect(providers).toEqual({
        gateway: {
          api: "openai-completions",
          baseUrl: expect.stringMatching(relayed),
          apiKey: "kept-by-mirador",
          models: [
            { id: "e2e-model", name: "E2E model" },
            { id: "elsewhere", baseUrl: `${providers.gateway!.baseUrl}/r/1` },
          ],
        },
      });
      expect(JSON.parse(settings!)).toEqual({ defaultProvider: "gateway", defaultModel: "e2e-model", defaultThinkingLevel: "low" });
      expect(piCommand).toBe("/mirador/sandbox/pi.sh");
      expect(agentFolder!.startsWith(join(host.dataDir, "sandbox"))).toBe(true);
      expect(keys).toEqual(["", ""]);
    });

    const calls = containerCalls();
    const run = calls.findLast(([command, ...rest]) => command === "run" && rest.some((argument) => argument.startsWith("mirador.owner=workspace:")) && JSON.stringify(rest).includes(realpathSync(piWorkspace())))!;

    await test.step("the sandbox runs the pi on this computer, installed in Mirador's tools folder on the base image, with that folder and Mirador's scripts read-only and nothing of the profile's own pi folder", () => {
      expect(toolInstalls().some((install) => install.some((argument) => argument.includes("@earendil-works/pi-coding-agent@1.6.0")))).toBe(true);
      expect(run).toContainEqual(expect.stringMatching(/^mirador-sandbox-base:[0-9a-f]{10}$/));
      expect(run.some((argument) => argument.endsWith(":/opt/mirador:ro"))).toBe(true);
      expect(run.some((argument) => argument.endsWith(":/mirador/sandbox:ro"))).toBe(true);
      expect(calls.some(([command, ...rest]) => command === "exec" && rest.some((argument) => argument.startsWith("PATH=/opt/mirador/pi-1.6.0/bin:")))).toBe(true);
      expect(JSON.stringify(calls)).not.toContain(piAgent);
      expect(JSON.stringify([calls, toolInstalls()])).not.toContain(PI_KEY);
      expect(JSON.stringify(calls)).not.toContain(PI_TEAM);
    });

    await test.step("the model proxy passes the agent's requests on to its provider's path with the key and headers added, the VM's own key dropped, and refuses another API's path", async () => {
      const socket = run.find((argument) => argument.endsWith(":/run/mirador/model.sock"))!.split(":")[0]!;
      const routed = new URL(providers.gateway!.baseUrl).pathname;
      const inVm = { authorization: "Bearer kept-by-mirador", "x-pi-session-id": "a-session" };
      expect(await askedThroughModelSocket(socket, `${routed}/chat/completions`, inVm, "e2e-model")).toBe(`200 {"answered":true}`);
      expect(await askedThroughModelSocket(socket, `${routed}/chat/completions`, inVm, "elsewhere")).toBe(`403 "elsewhere" is not a model this agent may use from its sandbox`);
      expect(await askedThroughModelSocket(socket, `${routed}/v1/messages`, inVm, "e2e-model")).toBe("404 not a path of the model API");
      expect(provider.requests.map(({ path, headers }) => ({ path, authorization: headers.authorization, team: headers["x-team"], session: headers["x-pi-session-id"] }))).toEqual([
        { path: "/v1/chat/completions", authorization: `Bearer ${PI_KEY}`, team: PI_TEAM, session: "a-session" },
      ]);
    });
  } finally {
    provider.close();
  }
});

test("a Claude Code profile with CLAUDE_CODE_OAUTH_TOKEN runs in the sandbox with a placeholder token while the model proxy adds the real Bearer token", async ({ page }) => {
  test.skip(!sandboxesRunHere, "Sandboxes run on macOS 26 on Apple silicon only.");
  const OAUTH_TOKEN = "sk-ant-oat01-e2e-setup-token-7654";
  const oauthWorkspace = join(host.root, "oauth-project");
  const provider = await modelProviderHere();
  const providerOrigin = new URL(provider.baseUrl).origin;
  try {
    mkdirSync(oauthWorkspace, { recursive: true });
    execFileSync("git", ["init", "-q", oauthWorkspace]);

    await signIn(page, host);
    const profiles = await createProfile(page, "Personal", `CLAUDE_CODE_OAUTH_TOKEN=${OAUTH_TOKEN}\nANTHROPIC_BASE_URL=${providerOrigin}`, "", "Claude Code");
    await profiles.getByRole("button", { name: "Close" }).click();
    await addWorkspaceFromSidebar(page, oauthWorkspace);
    const card = workspaceCard(page, oauthWorkspace);
    await card.getByLabel("Agent", { exact: true }).selectOption({ label: "Personal · Claude Code" });

    const dialog = await openSandboxOf(page, card, "oauth-project");
    await expect(dialog.locator(".workspace-sandbox-starts-on")).toHaveCount(0);
    await sandboxSwitch(dialog).check();
    await expect(dialog.locator(".room-sandbox-setup")).toHaveText("Set up on this Mac.");
    await dialog.getByRole("button", { name: "Done" }).click();

    const previousUrl = page.url();
    await card.getByRole("button", { name: "+ New conversation" }).click();
    await expect(page).not.toHaveURL(previousUrl);
    await expect(chatHeader(page).locator(".conversation-sandboxed")).toHaveText("Sandboxed");

    const seen = join(host.root, "oauth-seen");
    const shown = ["CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_BASE_URL", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"].map((name) => `{{env:${name}}}`).join("\n");
    await sendMessage(page, `WRITE ${JSON.stringify([{ edit: seen, content: shown }])}`);
    await waitForTurnToEnd(page);
    const [oauthInVm, baseUrlInVm, apiKeyInVm, authTokenInVm] = readFileSync(seen, "utf8").split("\n");
    expect(oauthInVm).toBe("kept-by-mirador");
    expect(baseUrlInVm).toMatch(/^http:\/\/127\.0\.0\.1:7702\/p\/[A-Za-z0-9-]+$/);
    expect([apiKeyInVm, authTokenInVm]).toEqual(["", ""]);

    const calls = containerCalls();
    expect(JSON.stringify(calls)).not.toContain(OAUTH_TOKEN);
    const run = calls.findLast(([command, ...rest]) => command === "run" && rest.some((argument) => argument.startsWith("mirador.owner=workspace:")) && JSON.stringify(rest).includes(realpathSync(oauthWorkspace)))!;
    const socket = run.find((argument) => argument.endsWith(":/run/mirador/model.sock"))!.split(":")[0]!;
    const routed = new URL(baseUrlInVm!).pathname;
    const oauthsAsking = { authorization: "Bearer kept-by-mirador", "anthropic-beta": "claude-code-20250219,oauth-2025-04-20" };
    expect(await askedThroughModelSocket(socket, `${routed}/v1/messages?beta=true`, oauthsAsking, "claude-sonnet-5-5")).toBe(`200 {"answered":true}`);
    const searchingTheWeb = { tools: [{ type: "web_search_20250305", name: "web_search" }] };
    expect(await askedThroughModelSocket(socket, `${routed}/v1/messages?beta=true`, oauthsAsking, "claude-sonnet-5-5", searchingTheWeb)).toBe(
      "403 this sandbox's network is closed, so the model's tools that reach the internet are too",
    );
    expect(provider.requests.map(({ path, headers }) => ({ path, authorization: headers.authorization, beta: headers["anthropic-beta"], xApiKey: headers["x-api-key"] }))).toEqual([
      { path: "/v1/messages?beta=true", authorization: `Bearer ${OAUTH_TOKEN}`, beta: "claude-code-20250219,oauth-2025-04-20", xApiKey: undefined },
    ]);
  } finally {
    provider.close();
  }
});

test("a Claude Code profile that signs in with a Claude subscription is signed in for sandboxes from the conversation the sandbox refused it in, its token hidden, kept for the model proxy alone, and the message goes again", async ({ page }) => {
  test.skip(!sandboxesRunHere, "Sandboxes run on macOS 26 on Apple silicon only.");
  const subscriptionWorkspace = join(host.root, "subscription-project");
  const provider = await modelProviderHere();
  const providerOrigin = new URL(provider.baseUrl).origin;
  try {
    mkdirSync(subscriptionWorkspace, { recursive: true });
    execFileSync("git", ["init", "-q", subscriptionWorkspace]);

    await signIn(page, host);
    const profiles = await createProfile(page, "Subscriber", `ANTHROPIC_BASE_URL=${providerOrigin}`, "", "Claude Code");
    await profiles.getByRole("button", { name: "Close" }).click();
    await addWorkspaceFromSidebar(page, subscriptionWorkspace);
    const card = workspaceCard(page, subscriptionWorkspace);
    await card.getByLabel("Agent", { exact: true }).selectOption({ label: "Subscriber · Claude Code" });

    const beforeFirst = page.url();
    await card.getByRole("button", { name: "+ New conversation" }).click();
    await expect(page).not.toHaveURL(beforeFirst);
    const firstConversationUrl = page.url();

    await card.getByRole("button", { name: "+ New conversation" }).click();
    await expect(page).not.toHaveURL(firstConversationUrl);
    const secondConversationUrl = page.url();

    const dialog = await openSandboxOf(page, card, "subscription-project");
    await dialog.getByRole("checkbox", { name: "Bring the 2 conversations here into the sandbox too" }).check();
    await sandboxSwitch(dialog).check();
    await dialog.getByRole("button", { name: "Done" }).click();

    await page.goto(firstConversationUrl);
    await expect(chatHeader(page).locator(".conversation-sandboxed")).toHaveText("Sandboxed");
    const seen = join(host.root, "subscription-seen");
    await sendMessage(page, `WRITE ${JSON.stringify([{ edit: seen, content: "{{env:CLAUDE_CODE_OAUTH_TOKEN}}\n{{env:ANTHROPIC_BASE_URL}}" }])}`);

    const signInLine = page.locator(".timeline:visible .sandbox-sign-in-line");
    const signInButton = signInLine.getByRole("button", { name: "Sign in for the sandbox" });
    const signInTab = page.locator(".terminal-tab", { hasText: "Claude Code sandbox sign-in" });
    const terminalScreen = page.locator(".terminal-pane .terminal-splits.shown .xterm-rows");
    const notice = (text: string) => page.locator(".timeline:visible .notice-line", { hasText: text });
    const typeInTerminal = async (line: string) => {
      await page.locator(".terminal-pane .terminal-splits.shown .xterm").click();
      await page.keyboard.type(line);
      await page.keyboard.press("Enter");
    };

    await test.step("the sandbox refuses the turn, saying why, and offers the sign-in", async () => {
      await expect(signInLine).toContainText(
        "Subscriber signs in with a Claude subscription, which isn't signed in for sandboxes yet: sign in for the sandbox, or give its profile an API key instead.",
      );
      await expect(signInLine).not.toContainText("CLAUDE_CODE_OAUTH_TOKEN");
      await expect(signInButton).toBeVisible();
      await keepScreenshot(signInLine, "sandbox-sign-in-offered");
    });

    await page.goto(secondConversationUrl);
    await expect(chatHeader(page).locator(".conversation-sandboxed")).toHaveText("Sandboxed");
    await sendMessage(page, "Another refused turn before sign-in");
    await expect(signInButton).toBeVisible();
    await page.goto(firstConversationUrl);
    await expect(signInButton).toBeVisible();

    await test.step("a sign-in left without a code keeps its tab open to show why, and says it did not finish", async () => {
      await signInButton.click();
      await expect(signInTab).toBeVisible();
      await expect(terminalScreen).toContainText("Paste code here if prompted >");
      await typeInTerminal("");
      await expect(terminalScreen).toContainText("No code given");
      await typeInTerminal("");
      await expect(signInTab).toHaveCount(0);
      await expect(notice("The sandbox sign-in did not finish.")).toBeVisible();
      await expect(signInButton).toBeVisible();
    });

    await test.step("a sign-in that makes a token shows it masked, keeps it, retires the button and sends the message again", async () => {
      await signInButton.click();
      await expect(terminalScreen).toContainText("Paste code here if prompted >");
      await typeInTerminal("code-from-the-browser");
      await expect(terminalScreen).toContainText("Press Enter to finish.");
      await expect(terminalScreen).toContainText("••••••••");
      await expect(terminalScreen).not.toContainText("sk-ant-oat01");
      await expect(notice("Signed in for the sandbox.")).toBeVisible();
      await expect(signInButton).toHaveCount(0);
      await typeInTerminal("");
      await expect(signInTab).toHaveCount(0);
      await waitForTurnToEnd(page);
      await expect(page.locator(".timeline:visible .message.user")).toHaveCount(2);
    });

    const [tokenInVm, baseUrlInVm] = readFileSync(seen, "utf8").split("\n");
    const calls = containerCalls();

    await test.step("the agent in the VM gets a placeholder for the token, which no call to the VM and no page holds", async () => {
      expect(tokenInVm).toBe("kept-by-mirador");
      expect(JSON.stringify(calls)).not.toContain(SETUP_TOKEN);
      expect(await page.content()).not.toContain(SETUP_TOKEN);
    });

    await test.step("the model proxy adds the token kept for sandboxes as the Bearer token", async () => {
      const run = calls.findLast(([command, ...rest]) => command === "run" && rest.some((argument) => argument.startsWith("mirador.owner=workspace:")) && JSON.stringify(rest).includes(realpathSync(subscriptionWorkspace)))!;
      const socket = run.find((argument) => argument.endsWith(":/run/mirador/model.sock"))!.split(":")[0]!;
      const routed = new URL(baseUrlInVm!).pathname;
      expect(await askedThroughModelSocket(socket, `${routed}/v1/messages?beta=true`, { authorization: "Bearer kept-by-mirador" }, "claude-sonnet-5-5")).toBe(`200 {"answered":true}`);
      expect(provider.requests.map(({ path, headers }) => ({ path, authorization: headers.authorization }))).toEqual([{ path: "/v1/messages?beta=true", authorization: `Bearer ${SETUP_TOKEN}` }]);
    });

    await test.step("an earlier refused conversation on the same profile drops its sign-in button once signed in elsewhere", async () => {
      await page.goto(secondConversationUrl);
      await expect(page.locator(".timeline:visible .error-line")).toContainText("Subscriber signs in with a Claude subscription");
      await expect(signInButton).toHaveCount(0);
    });

    await test.step("Profiles shows the sandbox sign-in and lets you remove it", async () => {
      const profilesDialog = await openProfiles(page);
      await profilesDialog.locator(".profile-list li", { hasText: "Subscriber" }).click();
      const row = profilesDialog.locator(".profile-sandbox-sign-in");
      await expect(row).toContainText("Signed in for sandboxes.");
      await row.getByRole("button", { name: "Remove" }).click();
      await expect(row).toHaveCount(0);
      await profilesDialog.getByRole("button", { name: "Close" }).click();
      await expect(signInButton).toBeVisible();
    });
  } finally {
    provider.close();
  }
});

test("in a sandboxed workspace whose default profile needs sandbox sign-in, the row and sandbox settings warn and + offers sandbox sign-in or another profile without starting a failing conversation", async ({ page }) => {
  test.skip(!sandboxesRunHere, "Sandboxes run on macOS 26 on Apple silicon only.");
  const subscriptionWorkspace = join(host.root, "subscription-project");
  const expectedReason =
    "Subscriber signs in with a Claude subscription, which isn't signed in for sandboxes yet: sign in for the sandbox, or give its profile an API key instead.";
  await signIn(page, host);
  const card = workspaceCard(page, subscriptionWorkspace);
  const typeInDialogTerminal = async (dialog: Locator, line: string) => {
    await dialog.locator(".sandbox-sign-in-terminal .xterm").click();
    await page.keyboard.type(line);
    await page.keyboard.press("Enter");
  };

  await test.step("the workspace row and sandbox settings warn and point at sandbox sign-in", async () => {
    await expect(card.locator(".workspace-sandbox-profile-warning")).toHaveText("Default profile can't run in the sandbox");
    await expect(card.locator(".workspace-sandboxed.has-warning")).toBeVisible();
    await card.locator(".workspace-sandbox-profile-warning").click();
    const dialog = sandboxDialog(page, "subscription-project");
    await expect(dialog.locator(".workspace-sandbox-starts-on-why")).toHaveText(
      `New conversations here start on a profile that can't run in the sandbox. ${expectedReason}`,
    );
    await expect(dialog.locator(".workspace-sandbox-starts-on")).not.toContainText("CLAUDE_CODE_OAUTH_TOKEN");
    await expect(dialog.locator(".workspace-sandbox-starts-on").getByRole("button", { name: "Sign in for the sandbox" })).toBeVisible();
    await dialog.getByRole("button", { name: "Done" }).click();
  });

  await test.step("+ warns without starting a failing conversation, handles an unfinished sign-in, and starts once signed in", async () => {
    const rowsBefore = await card.locator("li[data-reorder-id]").count();
    const urlBefore = page.url();
    await card.getByRole("button", { name: "+ New conversation" }).click();
    const blocked = page.getByRole("dialog", { name: "Can't start in the sandbox" });
    await expect(blocked).toBeVisible();
    await expect(blocked.locator(".sandbox-start-blocked-why")).toHaveText(expectedReason);
    await expect(blocked).not.toContainText("CLAUDE_CODE_OAUTH_TOKEN");
    await expect(blocked.getByRole("button", { name: "Sign in for the sandbox" })).toBeVisible();
    await expect(blocked.getByLabel("Start on another profile")).toBeVisible();
    await expect(page).toHaveURL(urlBefore);
    await expect(card.locator("li[data-reorder-id]")).toHaveCount(rowsBefore);
    await keepScreenshot(blocked, "subscription-start-blocked");

    await blocked.getByRole("button", { name: "Sign in for the sandbox" }).click();
    const screen = blocked.locator(".sandbox-sign-in-terminal .xterm-rows");
    await expect(screen).toContainText("Paste code here if prompted >");
    await typeInDialogTerminal(blocked, "");
    await expect(screen).toContainText("No code given");
    await typeInDialogTerminal(blocked, "");
    await expect(blocked.locator(".sandbox-sign-in-terminal")).toHaveCount(0);
    await expect(blocked.locator(".sandbox-sign-in-unfinished")).toHaveText("The sandbox sign-in did not finish.");
    await expect(card.locator("li[data-reorder-id]")).toHaveCount(rowsBefore);

    await blocked.getByRole("button", { name: "Sign in for the sandbox" }).click();
    await expect(screen).toContainText("Paste code here if prompted >");
    await typeInDialogTerminal(blocked, "code-from-the-browser");
    await expect(screen).toContainText("Press Enter to finish.");
    await expect(screen).toContainText("••••••••");
    await expect(screen).not.toContainText("sk-ant-oat01");
    await expect(blocked.locator(".sandbox-sign-in-status")).toHaveText("Signed in for the sandbox.");
    await typeInDialogTerminal(blocked, "");
    await expect(blocked).toHaveCount(0);
    await expect(page).not.toHaveURL(urlBefore);
    await expect(card.locator("li[data-reorder-id]")).toHaveCount(rowsBefore + 1);
    await expect(chatHeader(page).locator(".conversation-sandboxed")).toHaveText("Sandboxed");
    await expect(card.locator(".workspace-sandbox-profile-warning")).toHaveCount(0);
    expect(await page.content()).not.toContain(SETUP_TOKEN);
  });

  await test.step("removing the sandbox sign-in brings the row warning back, and signing in from sandbox settings clears both", async () => {
    const profilesDialog = await openProfiles(page);
    await profilesDialog.locator(".profile-list li", { hasText: "Subscriber" }).click();
    await profilesDialog.locator(".profile-sandbox-sign-in").getByRole("button", { name: "Remove" }).click();
    await expect(profilesDialog.locator(".profile-sandbox-sign-in")).toHaveCount(0);
    await profilesDialog.getByRole("button", { name: "Close" }).click();
    await expect(card.locator(".workspace-sandbox-profile-warning")).toBeVisible();

    await card.locator(".workspace-sandbox-profile-warning").click();
    const dialog = sandboxDialog(page, "subscription-project");
    await dialog.locator(".workspace-sandbox-starts-on").getByRole("button", { name: "Sign in for the sandbox" }).click();
    const screen = dialog.locator(".sandbox-sign-in-terminal .xterm-rows");
    await expect(screen).toContainText("Paste code here if prompted >");
    await typeInDialogTerminal(dialog, "code-from-the-browser");
    await expect(screen).toContainText("Press Enter to finish.");
    await expect(screen).toContainText("••••••••");
    await expect(dialog.locator(".sandbox-sign-in-status")).toHaveText("Signed in for the sandbox.");
    await typeInDialogTerminal(dialog, "");
    await expect(dialog.locator(".workspace-sandbox-starts-on")).toHaveCount(0);
    await dialog.getByRole("button", { name: "Done" }).click();
    await expect(card.locator(".workspace-sandbox-profile-warning")).toHaveCount(0);
    expect(await page.content()).not.toContain(SETUP_TOKEN);
  });
});

test("a pi profile exposes every reachable models.json provider in the sandbox, routing Google Generative AI, OpenAI and Anthropic separately with their own keys", async ({ page }) => {
  test.skip(!sandboxesRunHere, "Sandboxes run on macOS 26 on Apple silicon only.");
  const GEMINI_KEY = "AIza-e2e-gemini-sandbox-key-5678";
  const OPENAI_KEY = "sk-e2e-openai-sandbox-key-1234";
  const ANTHROPIC_KEY = "sk-ant-e2e-sandbox-key-9012";
  const geminiWorkspace = join(host.root, "gemini-project");
  const provider = await modelProviderHere();
  const origin = new URL(provider.baseUrl).origin;
  try {
    const geminiAgent = piAgentFolder(
      "pi-agent-gemini",
      {
        providers: {
          sandbox: {
            api: "google-generative-ai",
            baseUrl: `${origin}/v1beta`,
            models: [{ id: "gemini-4-neon", name: "Gemini 4 Neon" }],
          },
          gpt: {
            api: "openai-responses",
            baseUrl: `${origin}/v1`,
            apiKey: "$E2E_OPENAI_KEY",
            models: [{ id: "gpt-6.2-sol", name: "GPT 6.2 Sol" }],
          },
          claude: {
            api: "anthropic-messages",
            baseUrl: `${origin}/anth`,
            apiKey: ANTHROPIC_KEY,
            models: [{ id: "claude-opus-5-5", name: "Claude Opus 5.5" }],
          },
          skipped: {
            api: "openai-responses",
            baseUrl: `${origin}/v1`,
            oauth: "radius",
            models: [{ id: "oauth-only" }],
          },
        },
      },
      { defaultProvider: "sandbox", defaultModel: "gemini-4-neon" },
    );
    writeFileSync(join(geminiAgent, "auth.json"), JSON.stringify({ sandbox: { type: "api_key", key: GEMINI_KEY } }));
    const pi = piSayingItsVersion();
    mkdirSync(geminiWorkspace, { recursive: true });
    execFileSync("git", ["init", "-q", geminiWorkspace]);

    await signIn(page, host);
    const profiles = await createProfile(
      page,
      "GeminiPi",
      `PI_CODING_AGENT_DIR=${geminiAgent}\nPI_ACP_PI_COMMAND=${pi}\nPI_OFFLINE=1\nE2E_OPENAI_KEY=${OPENAI_KEY}`,
      "",
      "pi",
    );
    await profiles.getByRole("button", { name: "Close" }).click();
    await addWorkspaceFromSidebar(page, geminiWorkspace);
    const card = workspaceCard(page, geminiWorkspace);
    await card.getByLabel("Agent", { exact: true }).selectOption({ label: "GeminiPi · pi" });

    const dialog = await openSandboxOf(page, card, "gemini-project");
    await expect(dialog.locator(".workspace-sandbox-starts-on")).toHaveCount(0);
    await sandboxSwitch(dialog).check();
    await expect(dialog.locator(".room-sandbox-setup")).toHaveText("Set up on this Mac.");
    await dialog.getByRole("button", { name: "Done" }).click();

    const previousUrl = page.url();
    await card.getByRole("button", { name: "+ New conversation" }).click();
    await expect(page).not.toHaveURL(previousUrl);
    await expect(chatHeader(page).locator(".conversation-sandboxed")).toHaveText("Sandboxed");

    const seen = join(host.root, "gemini-seen");
    await sendMessage(page, `WRITE ${JSON.stringify([{ edit: seen, content: "{{env:MIRADOR_PI_MODELS}}\n{{env:E2E_OPENAI_KEY}}" }])}`);
    await waitForTurnToEnd(page);
    const [modelsText, openAiEnv] = readFileSync(seen, "utf8").split("\n");
    const { providers } = JSON.parse(modelsText!) as { providers: Record<string, { api: string; baseUrl: string; apiKey: string; models: unknown[] }> };
    expect(openAiEnv).toBe("");
    const base = providers.sandbox!.baseUrl;
    expect(base).toMatch(/^http:\/\/127\.0\.0\.1:7702\/p\/[A-Za-z0-9-]+$/);
    expect(providers).toEqual({
      sandbox: {
        api: "google-generative-ai",
        baseUrl: base,
        apiKey: "kept-by-mirador",
        models: [{ id: "gemini-4-neon", name: "Gemini 4 Neon" }],
      },
      gpt: {
        api: "openai-responses",
        baseUrl: `${base}/r/1`,
        apiKey: "kept-by-mirador",
        models: [{ id: "gpt-6.2-sol", name: "GPT 6.2 Sol" }],
      },
      claude: {
        api: "anthropic-messages",
        baseUrl: `${base}/r/2`,
        apiKey: "kept-by-mirador",
        models: [{ id: "claude-opus-5-5", name: "Claude Opus 5.5" }],
      },
    });

    const calls = containerCalls();
    for (const secret of [GEMINI_KEY, OPENAI_KEY, ANTHROPIC_KEY]) {
      expect(JSON.stringify(calls)).not.toContain(secret);
    }
    const run = calls.findLast(([command, ...rest]) => command === "run" && rest.some((argument) => argument.startsWith("mirador.owner=workspace:")) && JSON.stringify(rest).includes(realpathSync(geminiWorkspace)))!;
    const socket = run.find((argument) => argument.endsWith(":/run/mirador/model.sock"))!.split(":")[0]!;
    const routed = new URL(base).pathname;
    const inVm = { "x-goog-api-key": "kept-by-mirador", authorization: "Bearer kept-by-mirador", "x-api-key": "kept-by-mirador" };
    const contents = { contents: [{ role: "user", parts: [{ text: "hello" }] }] };
    expect(await postedThroughModelSocket(socket, `${routed}/models/gemini-4-neon:streamGenerateContent?alt=sse`, inVm, contents)).toBe(`200 {"answered":true}`);
    expect(await askedThroughModelSocket(socket, `${routed}/r/1/responses`, inVm, "gpt-6.2-sol")).toBe(`200 {"answered":true}`);
    expect(await askedThroughModelSocket(socket, `${routed}/r/2/v1/messages`, inVm, "claude-opus-5-5")).toBe(`200 {"answered":true}`);

    expect(await postedThroughModelSocket(socket, `${routed}/models/gemini-other:streamGenerateContent?alt=sse`, inVm, contents)).toBe(
      `403 "gemini-other" is not a model this agent may use from its sandbox`,
    );
    expect(await askedThroughModelSocket(socket, `${routed}/r/1/responses`, inVm, "claude-opus-5-5")).toBe(
      `403 "claude-opus-5-5" is not a model this agent may use from its sandbox`,
    );
    expect(await postedThroughModelSocket(socket, `${routed}/models/gemini-4-neon:streamGenerateContent?alt=sse`, inVm, { ...contents, tools: [{ googleSearch: {} }] })).toBe(
      "403 this sandbox's network is closed, so the model's tools that reach the internet are too",
    );
    expect(await postedThroughModelSocket(socket, `${routed}/v1/messages`, inVm, contents)).toBe("404 not a path of the model API");
    expect(provider.requests.map(({ path, headers }) => ({ path, googKey: headers["x-goog-api-key"], authorization: headers.authorization, apiKey: headers["x-api-key"] }))).toEqual([
      { path: "/v1beta/models/gemini-4-neon:streamGenerateContent?alt=sse", googKey: GEMINI_KEY, authorization: undefined, apiKey: undefined },
      { path: "/v1/responses", googKey: undefined, authorization: `Bearer ${OPENAI_KEY}`, apiKey: undefined },
      { path: "/anth/v1/messages", googKey: undefined, authorization: undefined, apiKey: ANTHROPIC_KEY },
    ]);
  } finally {
    provider.close();
  }
});
