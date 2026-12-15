import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { release } from "node:os";
import { dirname, join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { guardedIn, mountsOfRun } from "../tests/guard-told.ts";
import { pastTaken } from "../tests/past-taken.ts";
import { addWorkspace, addWorkspaceFromSidebar, clickWorkspaceButton, createProfile, createRoom, lastAgentMessage, openRoomAgent, openRoomSettings, roomCard, sendMessage, signIn, waitForTurnToEnd, workspaceCard } from "./helpers.ts";
import { bunProgramPath, TestHost, writeBunProgram } from "./test-host.ts";

const sandboxesRunHere = process.platform === "darwin" && process.arch === "arm64" && Number(release().split(".")[0]) >= 25;
const KEY = "sk-e2e-sandboxed-profile-key-4321";

const host = new TestHost({ fakePrograms: true, environment: () => ({ ANTHROPIC_BASE_URL: "http://127.0.0.1:9", MIRADOR_SANDBOX: fakeContainer() }) });
const fakeContainer = () => bunProgramPath(join(host.root, "fake-container"), "container");
const containerState = () => join(host.root, "fake-container-state");
const buildHeldBy = () => join(host.root, "build-may-go-on");
const worktree = () => join(host.root, "worktree");
const promptsFile = () => join(host.root, "prompts");
const promptsSoFar = () => (existsSync(promptsFile()) ? readFileSync(promptsFile(), "utf8") : "");

test.describe.configure({ mode: "serial" });

/** The `container` the host is given: e2e/fake-container.ts, its state in the host's folder, its agents the fake ACP agent. */
function writeFakeContainer() {
  mkdirSync(containerState(), { recursive: true });
  writeBunProgram(dirname(fakeContainer()), "container", join(import.meta.dirname, "fake-container.ts"), {
    FAKE_CONTAINER_STATE: containerState(),
    FAKE_CONTAINER_BUILD_HELD_BY: buildHeldBy(),
    FAKE_ACP_PROMPTS: promptsFile(),
  });
  const claude = join(host.fakeProgramsDir, "claude");
  writeFileSync(claude, fakeClaude);
  chmodSync(claude, 0o755);
}

const SETUP_TOKEN = "sk-ant-oat01-e2e-room-sandbox-sign-in-token-1357";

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
  writeBunProgram(host.fakeProgramsDir, "opencode", join(import.meta.dirname, "fake-acp-agent.ts"), { FAKE_ACP_PROMPTS: join(host.root, "stub-prompts") });
  mkdirSync(host.projectDir, { recursive: true });
  writeFileSync(join(host.projectDir, "CLAUDE.md"), "Be careful.\n");
  execFileSync("git", ["init", "-q", host.projectDir]);
  makeWorktree();
  await host.start();
  const page = await browser.newPage();
  await signIn(page, host);
  await addWorkspace(page, host.projectDir);
  const emptyOpencode = join(host.root, "empty-opencode");
  mkdirSync(emptyOpencode, { recursive: true });
  for (const [name, environment, agent] of [
    ["Builder", `ANTHROPIC_API_KEY=${KEY}`, "Claude Code"],
    ["Subscriber", "", "Claude Code"],
    [
      "Stub",
      `XDG_CONFIG_HOME=${emptyOpencode}\nXDG_DATA_HOME=${emptyOpencode}\n-u OPENAI_API_KEY\n-u ANTHROPIC_API_KEY\n-u GEMINI_API_KEY\n-u GOOGLE_GENERATIVE_AI_API_KEY\n-u OPENROUTER_API_KEY\n-u GROQ_API_KEY\n-u MISTRAL_API_KEY\n-u DEEPSEEK_API_KEY\n-u XAI_API_KEY\n-u CEREBRAS_API_KEY`,
      "opencode",
    ],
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

const roomComposer = (page: Page, room: string) => page.getByRole("textbox", { name: `Write in ${room}, @ tags an agent…` });
const answerSaying = (page: Page, text: string | RegExp) => page.locator(".room-timeline .room-entry .room-thread-summary", { hasText: text });
const sandboxSwitch = (dialog: Locator) => dialog.getByRole("switch", { name: "Run the agents in a sandbox" });
const reasons = (dialog: Locator) => dialog.locator(".room-sandbox-reasons");
const textStart = (shown: Locator) =>
  shown.evaluate((element) => {
    const text = document.createRange();
    text.selectNodeContents(element);
    return text.getBoundingClientRect().left;
  });
const roomTab = (dialog: Locator, name: string) => dialog.getByRole("tablist", { name: "Room settings" }).getByRole("tab", { name, exact: true });
const sandboxSubTab = (dialog: Locator, name: string) => dialog.getByRole("tablist", { name: "Sandbox" }).getByRole("tab", { name, exact: true });
const network = (dialog: Locator) => dialog.getByRole("radiogroup", { name: "Network" });
const networkChoice = (dialog: Locator, name: string) => network(dialog).getByRole("radio", { name, exact: true });
const PRESETS_ASIDE = "Agents in the sandbox work freely there, whatever is chosen here.";
const REACHED_UNSANDBOXED = "Without a sandbox, agents can also change git hooks and agent config files unasked, some of which run outside the room; a sandbox keeps them from it.";
const presets = (dialog: Locator) => dialog.getByRole("radiogroup", { name: "What the agents may do without asking" });
const heldCard = (page: Page) => page.getByRole("region", { name: "Agent config change held for you" });

async function tag(page: Page, room: string, agent: string, rest: string) {
  await roomComposer(page, room).fill(`@${agent.slice(0, 2)}`);
  await page.getByRole("listbox", { name: "Agents and people of the room" }).getByRole("option", { name: `@${agent}` }).click();
  await roomComposer(page, room).fill(`@${agent} ${rest}`);
  await roomComposer(page, room).press("Enter");
}

/** Each call the fake `container` got, by its arguments. */
const containerCalls = (): string[][] =>
  readFileSync(join(containerState(), "calls.log"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));

const containerStateNow = () => JSON.parse(readFileSync(join(containerState(), "state.json"), "utf8")) as { builderRunning: boolean; images: string[]; vms: Record<string, unknown> };

test("the sandbox switch stays off, with the reason under it, where the computer, an agent or the workspace can't have one", async ({ page }) => {
  await signIn(page, host);
  if (!sandboxesRunHere) {
    await createRoom(page, "Anywhere", ["Builder"]);
    const dialog = await openRoomSettings(page, "Anywhere", "Sandbox");
    await expect(reasons(dialog)).toBeVisible();
    await expect(sandboxSwitch(dialog)).toBeDisabled();
    return;
  }
  await test.step("an agent with no sandbox model key", async () => {
    await createRoom(page, "Mixed", ["Builder", "Stub"]);
    const dialog = await openRoomSettings(page, "Mixed", "Sandbox");
    await expect(reasons(dialog)).toHaveText("Stub's opencode names no model or provider with an API key, so Mirador can't tell which model to reach for it.");
    await expect(sandboxSwitch(dialog)).toBeDisabled();
    await dialog.getByRole("button", { name: "Close" }).click();
  });
  await test.step("a Claude agent that signs in with a subscription, until it signs in for the sandbox from the room's settings", async () => {
    await createRoom(page, "Subscribed", ["Subscriber"]);
    const dialog = await openRoomSettings(page, "Subscribed", "Sandbox");
    await expect(reasons(dialog)).toHaveText(/^Subscriber signs in with a Claude subscription/);
    await expect(sandboxSwitch(dialog)).toBeDisabled();
    await expect(sandboxSwitch(dialog)).toHaveAccessibleDescription(
      "Subscriber signs in with a Claude subscription, which isn't signed in for sandboxes yet: sign in for the sandbox, or give its profile an API key instead.",
    );
    await keepScreenshot(dialog, "switch-off-with-reason");
    const signInButton = reasons(dialog).getByRole("button", { name: "Sign in for the sandbox" });
    const screen = dialog.locator(".sandbox-sign-in-terminal .xterm-rows");
    const typeInTerminal = async (line: string) => {
      await dialog.locator(".sandbox-sign-in-terminal .xterm").click();
      await page.keyboard.type(line);
      await page.keyboard.press("Enter");
    };

    await signInButton.click();
    await expect(signInButton).toHaveCount(0);
    await expect(screen).toContainText("Paste code here if prompted >");
    await typeInTerminal("");
    await expect(screen).toContainText("No code given");
    await typeInTerminal("");
    await expect(dialog.locator(".sandbox-sign-in-terminal")).toHaveCount(0);
    await expect(dialog.locator(".sandbox-sign-in-unfinished")).toHaveText("The sandbox sign-in did not finish.");
    await expect(sandboxSwitch(dialog)).toBeDisabled();

    await signInButton.click();
    await expect(dialog.locator(".sandbox-sign-in-unfinished")).toHaveCount(0);
    await expect(screen).toContainText("Paste code here if prompted >");
    await typeInTerminal("code-from-the-browser");
    await expect(screen).toContainText("Press Enter to finish.");
    await expect(screen).not.toContainText("sk-ant-oat01");
    await expect(dialog.locator(".sandbox-sign-in-status")).toHaveText("Signed in for the sandbox.");
    await typeInTerminal("");
    await expect(dialog.locator(".sandbox-sign-in-terminal")).toHaveCount(0);
    await expect(reasons(dialog)).toHaveCount(0);
    await expect(sandboxSwitch(dialog)).toBeEnabled();
    expect(await page.content()).not.toContain(SETUP_TOKEN);
    await dialog.getByRole("button", { name: "Close" }).click();
  });
  await test.step("a workspace that is a git worktree", async () => {
    await addWorkspaceFromSidebar(page, worktree());
    await createRoom(page, "Branched", ["Builder"], { workspace: "worktree" });
    const dialog = await openRoomSettings(page, "Branched", "Sandbox");
    await expect(reasons(dialog)).toHaveText(/^The workspace is a git worktree/);
    await expect(sandboxSwitch(dialog)).toBeDisabled();
    await dialog.getByRole("button", { name: "Close" }).click();
  });
  expect(containerCalls().filter(([command]) => command !== "system")).toEqual([]);
});

test("turned on, the sandbox is set up on this Mac with its progress shown, in the room's line too while its agent waits for it, and the agent works in its VM as the agent user, without the key", async ({ page }) => {
  test.skip(!sandboxesRunHere, "Sandboxes run on macOS 26 on Apple silicon only.");
  await signIn(page, host);
  await createRoom(page, "Sandboxed", ["Builder"], { workspace: "project" });
  const dialog = await openRoomSettings(page, "Sandboxed", "Permissions");
  await expect(dialog.getByText(REACHED_UNSANDBOXED)).toBeVisible();
  await roomTab(dialog, "Sandbox").click();
  await expect(dialog.getByText("Checking whether this room can have a sandbox…")).toBeHidden();
  await expect(dialog.locator(".room-sandbox-kind")).toHaveText("Runs in a light VM of its own on this Mac, made with Apple's container tool.");
  await sandboxSwitch(dialog).check();

  await expect(dialog.getByRole("radio", { name: "Agents work freely inside" })).toBeChecked();
  await sandboxSubTab(dialog, "Network").click();
  await expect(networkChoice(dialog, "Only the model and Mirador")).toBeChecked();
  await roomTab(dialog, "Permissions").click();
  await expect(dialog.getByText(REACHED_UNSANDBOXED)).toBeHidden();
  await expect(presets(dialog)).toHaveAccessibleDescription(PRESETS_ASIDE);
  await expect(dialog.getByText(PRESETS_ASIDE)).toBeVisible();
  await dialog.locator(".room-presets-aside").getByRole("button", { name: "Sandbox", exact: true }).click();
  await expect(roomTab(dialog, "Sandbox")).toHaveAttribute("aria-selected", "true");
  const steps = dialog.getByRole("group", { name: "Setting up the sandbox" });
  await expect(steps.getByRole("status")).toHaveText("Step 2 of 6");
  const building = steps.getByRole("listitem").filter({ hasText: "Build Mirador's base image" });
  await expect(building.locator(".sandbox-setup-detail")).toHaveText("Part 2 of 3 of the build");
  await expect(building.getByRole("progressbar", { name: "How far this step got" })).toHaveAttribute("aria-valuenow", "2");
  await keepScreenshot(dialog, "setup-progress");
  await dialog.getByRole("button", { name: "Close" }).click();

  await test.step("while the image builds, the room's line says its agent waits for the sandbox's setup and how far it got, until it works", async () => {
    const turnMayEnd = join(host.root, "set-up-turn-may-end");
    await tag(page, "Sandboxed", "Builder", `WAIT ${turnMayEnd} SAY Set up.`);
    const workLine = page.locator(".room-active-dock .room-thread-line > span");
    await expect(workLine).toHaveText("Builder waits for the room's sandbox to be set up, step 2 of 6: Build Mirador's base image");
    writeFileSync(buildHeldBy(), "");
    await expect(workLine).toHaveText("Builder is working…");
    await expect.poll(promptsSoFar).toContain(turnMayEnd);
    writeFileSync(turnMayEnd, "");
    await expect(answerSaying(page, "Set up.")).toBeVisible();
  });

  await openRoomSettings(page, "Sandboxed", "Sandbox");
  const setup = dialog.locator(".room-sandbox-setup");
  await expect(setup).toHaveText("Set up on this Mac.");
  const optionsStart = (await dialog.getByRole("radio", { name: "Agents work freely inside" }).boundingBox())!.x;
  expect(Math.abs((await textStart(dialog.getByRole("heading", { name: "Agent permissions", exact: true }))) - optionsStart)).toBeLessThan(2);
  await keepScreenshot(dialog, "switch-on");
  expect(containerStateNow()).toMatchObject({ builderRunning: false, images: [expect.stringMatching(/^mirador-sandbox-base:[0-9a-f]{10}$/), "docker.io/library/alpine:3.22", "docker.io/library/node:22-bookworm-slim"] });
  await dialog.getByRole("button", { name: "Close" }).click();

  await test.step("the room's bar says it is sandboxed, and opens the sandbox's settings", async () => {
    await page.locator(".room-header:visible").getByRole("button", { name: "Sandboxed", exact: true }).click();
    await expect(roomTab(dialog, "Sandbox")).toHaveAttribute("aria-selected", "true");
    await expect(sandboxSwitch(dialog)).toBeChecked();
    await dialog.getByRole("button", { name: "Close" }).click();
  });

  await tag(page, "Sandboxed", "Builder", "ENV ANTHROPIC_API_KEY");
  await expect(answerSaying(page, "ANTHROPIC_API_KEY is kept-by-mirador")).toBeVisible();
  await tag(page, "Sandboxed", "Builder", "FOLDER");
  await expect(answerSaying(page, `Working in ${realpathSync(host.projectDir)}`)).toBeVisible();

  const calls = containerCalls();
  const run = calls.find(([command]) => command === "run")!;
  expect(run[run.indexOf("--network") + 1]).toBe("none");
  const execs = calls.filter(([command]) => command === "exec");
  const droppedToTheAgentUser = (exec: string[]) => exec.some((argument, at) => argument.endsWith("/mirador-guard") && exec[at + 1] === "as" && exec[at + 2] === "1000:1000");
  expect(execs.every((exec) => exec[exec.indexOf("--user") + 1] === "0:0" && droppedToTheAgentUser(exec))).toBe(true);
  expect(JSON.stringify(calls)).not.toContain(KEY);
});

test("the workspace's mirador-sandbox.json sets up the room's sandbox too, read only in its settings, its new image waiting for the owner there and in the room", async ({ page }) => {
  test.skip(!sandboxesRunHere, "Sandboxes run on macOS 26 on Apple silicon only.");
  await signIn(page, host);
  await roomCard(page, "Sandboxed").click();
  const file = join(host.projectDir, "mirador-sandbox.json");
  const changedCard = (scope: Page | Locator) => scope.getByRole("region", { name: "The repository's sandbox setup changed" });
  let turns = 0;
  /** The file changes while Builder works, as its own change would: held for the owner, who allows it. */
  const changeAsBuilderWorks = async (change: () => void, heldAs: string) => {
    const turnMayEnd = join(host.root, `sandbox-file-turn-${++turns}`);
    await tag(page, "Sandboxed", "Builder", `WAIT ${turnMayEnd} SAY Changed ${turns}.`);
    await expect.poll(promptsSoFar).toContain(turnMayEnd);
    change();
    await expect(heldCard(page).locator(".room-held-title")).toHaveText(heldAs);
    writeFileSync(turnMayEnd, "");
    await expect(answerSaying(page, `Changed ${turns}.`)).toBeVisible();
    await heldCard(page).getByRole("button", { name: "Allow" }).click();
    await expect(heldCard(page)).toBeHidden();
  };
  try {
    await changeAsBuilderWorks(() => writeFileSync(file, `${JSON.stringify({ setup: ["apt-get install -y gradle"] }, null, 2)}\n`), "Builder wants to add mirador-sandbox.json");
    await expect(changedCard(page)).toBeVisible();
    const dialog = await openRoomSettings(page, "Sandboxed", "Sandbox");
    await expect(dialog.getByText("Checking whether this room can have a sandbox…")).toBeHidden();
    await expect(roomTab(dialog, "Sandbox")).toHaveAttribute("data-badge", "warn");
    await expect(sandboxSubTab(dialog, "Image")).toHaveAttribute("data-badge", "warn");
    await dialog.locator(".sandbox-pending-banner").getByRole("button", { name: "Open Image" }).click();
    await expect(dialog.locator(".sandbox-image-file-path")).toHaveText(/^Set up by \S+\/project\/mirador-sandbox\.json$/);
    await expect(dialog.getByRole("textbox", { name: "Setup commands" })).toHaveCount(0);
    await expect(changedCard(dialog).locator(".diff-added")).toContainText(['+     "apt-get install -y gradle"']);
    await dialog.getByRole("button", { name: "Close" }).click();

    await changedCard(page).getByRole("button", { name: "Keep the current image" }).click();
    await expect(changedCard(page)).toHaveCount(0);
    await openRoomSettings(page, "Sandboxed", "Sandbox");
    await sandboxSubTab(dialog, "Image").click();
    await expect(dialog.locator(".sandbox-image-file-kept")).toHaveText("The file describes another image, which you chose not to build. Build it");
    await dialog.getByRole("button", { name: "Close" }).click();

    await changeAsBuilderWorks(() => rmSync(file), "Builder wants to delete mirador-sandbox.json");
    await openRoomSettings(page, "Sandboxed", "Sandbox");
    await sandboxSubTab(dialog, "Image").click();
    await expect(dialog.getByRole("textbox", { name: "Setup commands" })).toHaveValue("");
    await dialog.getByRole("button", { name: "Close" }).click();
  } finally {
    rmSync(file, { force: true });
  }
});

test("what the sandbox reaches is the owner's choice, places they list among it, which holds at once with no VM started anew, stays through a reload, and with the sandbox turned off and on again", async ({ page }) => {
  test.skip(!sandboxesRunHere, "Sandboxes run on macOS 26 on Apple silicon only.");
  await signIn(page, host);
  await roomCard(page, "Sandboxed").click();
  const vmsStarted = () => containerCalls().filter(([command]) => command === "run").length;
  const startedBefore = vmsStarted();
  const dialog = await openRoomSettings(page, "Sandboxed", "Sandbox");
  await sandboxSubTab(dialog, "Network").click();
  const closed = networkChoice(dialog, "Only the model and Mirador");
  const internet = networkChoice(dialog, "The internet too, but not this computer or its networks");
  const everything = networkChoice(dialog, "Everything: the internet and this computer's networks");
  const networkMeaning = dialog.getByRole("button", { name: "What does “Network” mean?" });
  await expect(closed).toBeChecked();

  await internet.check();
  await expect(internet).toBeChecked();
  await expect(networkMeaning).toHaveAttribute("data-hint", /Git over HTTPS, npm and whatever else uses a web proxy get out through Mirador/);
  await expect(networkMeaning).toHaveAttribute("data-hint", /Agents people bring into the room reach it too\./);
  await keepScreenshot(dialog, "network-internet");
  await everything.check();
  await expect(everything).toBeChecked();
  await expect(networkMeaning).toHaveAttribute("data-hint", /but nothing on localhost/);
  await expect(dialog.getByRole("button", { name: "Change" })).toHaveCount(0);
  await dialog.getByRole("button", { name: "Close" }).click();

  await tag(page, "Sandboxed", "Builder", "SAY Still the same agent.");
  await expect(answerSaying(page, "Still the same agent.")).toBeVisible();
  expect(vmsStarted()).toBe(startedBefore);

  const alsoReaches = dialog.getByRole("textbox", { name: "Also reach" });
  await test.step("the places it also reaches apply once each line names one it may, as written plainly", async () => {
    await openRoomSettings(page, "Sandboxed", "Sandbox");
    await sandboxSubTab(dialog, "Network").click();
    const apply = dialog.locator(".room-sandbox-also-reaches").getByRole("button", { name: "Apply" });
    await expect(alsoReaches).toHaveValue("");
    await expect(apply).toBeDisabled();
    await alsoReaches.fill("GitHub.com\nnot a place\n127.0.0.1:5432\n10.1.2.3/8");
    const problems = dialog.locator(".room-sandbox-also-reaches").getByRole("alert");
    await expect(problems.getByRole("listitem")).toHaveText([
      "Line 2 names no name or address.",
      "No sandbox reaches 127.0.0.1:5432: this computer's loopback, link-local and multicast addresses stay out of reach.",
    ]);
    await expect(alsoReaches).toHaveAttribute("aria-invalid", "true");
    await expect(apply).toBeDisabled();
    await alsoReaches.fill("GitHub.com\n\n10.1.2.3/8");
    await expect(problems).toHaveCount(0);
    await apply.click();
    await expect(alsoReaches).toHaveValue("github.com\n10.0.0.0/8");
    await expect(apply).toBeDisabled();
    await keepScreenshot(dialog, "network-also-reaches");
    await dialog.getByRole("button", { name: "Close" }).click();
  });

  await test.step("what its commands reached out to is listed under Activity, those refused alone too", async () => {
    await openRoomSettings(page, "Sandboxed", "Sandbox");
    await sandboxSubTab(dialog, "Activity").click();
    const activity = dialog.getByRole("region", { name: "Network activity" });
    await expect(activity.locator(".sandbox-network-activity-empty")).toHaveText("No connections yet.");
    await activity.getByRole("button", { name: "Refused", exact: true }).click();
    await expect(activity.getByRole("button", { name: "Refused", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(activity.locator(".sandbox-network-activity-empty")).toHaveText("Nothing was refused.");
    await sandboxSubTab(dialog, "General").click();
    await expect(activity).toHaveCount(0);
    await dialog.getByRole("button", { name: "Close" }).click();
  });

  await page.reload();
  await openRoomSettings(page, "Sandboxed", "Sandbox");
  await sandboxSubTab(dialog, "Network").click();
  await expect(everything).toBeChecked();
  await expect(alsoReaches).toHaveValue("github.com\n10.0.0.0/8");

  await test.step("how the agents work inside is another choice, which leaves what they reach as it is", async () => {
    await sandboxSubTab(dialog, "General").click();
    await dialog.getByRole("radio", { name: "The room's permission preset still applies" }).check();
    await dialog.getByRole("button", { name: "Change" }).click();
    await roomTab(dialog, "Permissions").click();
    await expect(dialog.getByText(PRESETS_ASIDE)).toBeHidden();
    await roomTab(dialog, "Sandbox").click();
    await sandboxSubTab(dialog, "Network").click();
    await expect(everything).toBeChecked();
    await sandboxSubTab(dialog, "General").click();
    await dialog.getByRole("radio", { name: "Agents work freely inside" }).check();
    await roomTab(dialog, "Permissions").click();
    await expect(dialog.getByText(PRESETS_ASIDE)).toBeVisible();
    await roomTab(dialog, "Sandbox").click();
    await sandboxSubTab(dialog, "Network").click();
    await expect(everything).toBeChecked();
  });

  await test.step("turned off and on again, the sandbox reaches what it did", async () => {
    await sandboxSwitch(dialog).uncheck();
    await expect(network(dialog)).toHaveCount(0);
    await sandboxSwitch(dialog).check();
    await sandboxSubTab(dialog, "Network").click();
    await expect(everything).toBeChecked();
    await expect(alsoReaches).toHaveValue("github.com\n10.0.0.0/8");
    await expect(dialog.locator(".room-sandbox-setup")).toHaveText("Set up on this Mac.");
    await closed.check();
    await alsoReaches.fill("");
    await dialog.locator(".room-sandbox-also-reaches").getByRole("button", { name: "Apply" }).click();
    await expect(closed).toBeChecked();
    await dialog.getByRole("button", { name: "Close" }).click();
  });
});

test("a room's sandbox keeps its download caches as a workspace's does: its VM mounts their folder, and its settings show the room they take, clear them, and turn them off", async ({ page }) => {
  test.skip(!sandboxesRunHere, "Sandboxes run on macOS 26 on Apple silicon only.");
  await signIn(page, host);
  await roomCard(page, "Sandboxed").click();
  const lastVmStart = containerCalls().findLast(([command, ...rest]) => command === "run" && rest.includes("--detach"))!;
  const keptFolder = mountsOfRun(lastVmStart).find(({ source }) => source.endsWith("/caches"))!.source;
  expect(keptFolder).toContain(join(host.dataDir, "sandbox"));
  const download = () => writeFileSync(join(keptFolder, "maven-repository", "junit.jar"), Buffer.alloc(5_000_000, 1));
  download();

  const dialog = await openRoomSettings(page, "Sandboxed", "Sandbox");
  await sandboxSubTab(dialog, "Folders").click();
  const caches = dialog.getByRole("region", { name: "Download caches" });
  const keep = caches.getByRole("switch", { name: "Keep download caches" });
  const size = caches.locator(".sandbox-caches-size");
  await expect(keep).toBeChecked();
  await expect(size).toHaveText("5 MB kept");
  await keepScreenshot(dialog, "download-caches");
  await caches.getByRole("button", { name: "Clear" }).click();
  await expect(size).toHaveText("0 MB kept");
  expect(existsSync(join(keptFolder, "maven-repository", "junit.jar"))).toBe(false);

  download();
  await keep.uncheck();
  await expect(keep).not.toBeChecked();
  await expect(size).toHaveCount(0);
  await expect.poll(() => existsSync(join(keptFolder, "maven-repository", "junit.jar"))).toBe(false);
  await expect(dialog.getByRole("button", { name: "Change" })).toHaveCount(0);
  await keep.check();
  await expect(size).toHaveText("0 MB kept");
  await dialog.getByRole("button", { name: "Close" }).click();
});

/** The conversation the room's agent works in now, as the room's agent there names itself in its proxy address. */
const roomAgentConversation = (room: string) =>
  execFileSync(
    "bun",
    [
      "-e",
      `const { Database } = require("bun:sqlite");
const [, file, room] = process.argv;
const found = new Database(file, { readonly: true }).query("SELECT agents.conversation_id AS id FROM room_agents agents JOIN rooms ON rooms.id = agents.room_id WHERE rooms.name = ? AND agents.conversation_id IS NOT NULL").get(room);
console.log(found.id);`,
      join(host.dataDir, "state.sqlite"),
      room,
    ],
    { encoding: "utf8" },
  ).trim();

/** The proxy's status line to the request, past the byte its socket says first, once it answers or closes. */
const answerThroughTheProxy = (proxySocket: string, request: string) =>
  new Promise<string>((answered) => {
    const proxy = connect(proxySocket);
    let head = "";
    const statusLine = () => answered(pastTaken(head).split("\r\n")[0]!);
    proxy.setEncoding("latin1");
    proxy.on("data", (chunk: string) => (head += chunk));
    proxy.on("error", statusLine);
    proxy.on("close", statusLine);
    proxy.write(request, "latin1");
  });

test("a room agent's connection to a place the sandbox doesn't reach waits for the owner in the room, marked in the sidebar, and in its thread under the turn it came in, and is let through or refused from there", async ({ page }) => {
  test.skip(!sandboxesRunHere, "Sandboxes run on macOS 26 on Apple silicon only.");
  await signIn(page, host);
  await roomCard(page, "Sandboxed").click();
  await tag(page, "Sandboxed", "Builder", "SAY Ready to reach out.");
  await page.locator(".room-timeline .room-entry", { has: page.locator(".room-thread-summary", { hasText: "Ready to reach out." }) }).getByRole("button", { name: "Open thread" }).click();
  const thread = page.getByRole("complementary", { name: "Thread of Builder" });
  await thread.locator(".room-thread-tag-chip", { hasText: "@Builder" }).click();
  const followUp = thread.getByRole("textbox", { name: "Reply in thread — tag @Builder to ask it…" });
  await followUp.pressSequentially("SAY Reaching out now.");
  await followUp.press("Enter");
  const turns = thread.locator(".room-thread-turn");
  await expect(turns).toHaveCount(2);
  await expect(turns.last()).toContainText("Reaching out now.");
  const run = containerCalls().findLast(([command]) => command === "run")!;
  const proxySocket = mountsOfRun(run).find(({ source }) => source.endsWith("/network.sock"))!.source;
  const asking = `Proxy-Authorization: Basic ${Buffer.from(`${roomAgentConversation("Sandboxed")}:sandbox`).toString("base64")}\r\n`;
  const connectFromBuilder = (place: string) => answerThroughTheProxy(proxySocket, `CONNECT ${place} HTTP/1.1\r\n${asking}\r\n`);
  const approval = page.locator(".room-network-approval:visible");
  const needsYou = roomCard(page, "Sandboxed").locator(".waiting-pill", { hasText: "Needs you" });

  await test.step("allowed, its place is listed and the request looked at again", async () => {
    const allowed = connectFromBuilder("unlisted.test:443");
    await expect(approval.locator(".room-approval-asker")).toHaveText("Builder wants to reach");
    await expect(approval.locator(".room-approval-detail")).toHaveText("unlisted.test");
    await expect(approval.locator(".network-question-wait")).toHaveText(/^Held for you: \d+ s left$/);
    await expect(needsYou).toHaveAttribute("data-hint", "Needs you: an agent waits for your answer, or someone's task for your OK.");
    await expect(thread.locator(".turn-network-question")).toHaveCount(1);
    await expect(turns.last().locator(".turn-network-question code")).toHaveText("unlisted.test");
    await keepScreenshot(approval, "network-held");
    await approval.getByRole("button", { name: "Allow" }).click();
    expect(await allowed).toBe("HTTP/1.1 403 Forbidden");
    await expect(approval).toHaveCount(0);
    await expect(needsYou).toHaveCount(0);
    await expect(thread.locator(".turn-network-question")).toHaveCount(0);
    await expect(turns.last().locator(".turn-network-toggle")).toHaveText("Network: 1 place, 1 refused");
    await expect(turns.first().locator(".turn-network")).toHaveCount(0);
    const dialog = await openRoomSettings(page, "Sandboxed", "Sandbox");
    await sandboxSubTab(dialog, "Network").click();
    const alsoReaches = dialog.getByRole("textbox", { name: "Also reach" });
    await expect(alsoReaches).toHaveValue("unlisted.test");
    await alsoReaches.fill("");
    await dialog.locator(".room-sandbox-also-reaches").getByRole("button", { name: "Apply" }).click();
    await expect(alsoReaches).toHaveValue("");
    await dialog.getByRole("button", { name: "Close" }).click();
  });

  await test.step("refused, the request is refused saying so, and the place's next ones at once", async () => {
    const refused = connectFromBuilder("refused.test:443");
    await expect(approval.locator(".room-approval-detail")).toHaveText("refused.test");
    await expect(needsYou).toHaveCount(1);
    await approval.getByRole("button", { name: "Refuse" }).click();
    expect(await refused).toBe("HTTP/1.1 403 Forbidden: the owner refused refused.test");
    await expect(approval).toHaveCount(0);
    await expect(needsYou).toHaveCount(0);
    expect(await connectFromBuilder("refused.test:443")).toBe("HTTP/1.1 403 Forbidden: the owner refused refused.test");
    await expect(approval).toHaveCount(0);
  });
});

test("a change to an agent config file is put back at once and held in the room, until the owner allows or discards it", async ({ page }) => {
  test.skip(!sandboxesRunHere, "Sandboxes run on macOS 26 on Apple silicon only.");
  await signIn(page, host);
  await roomCard(page, "Sandboxed").click();
  const at = (path: string) => join(host.projectDir, path);
  const card = heldCard(page);

  await test.step("a new file comes as Builder works, and is written once allowed", async () => {
    const turnMayEnd = join(host.root, "turn-may-end");
    await tag(page, "Sandboxed", "Builder", `WAIT ${turnMayEnd} SAY Written.`);
    await expect.poll(promptsSoFar).toContain(turnMayEnd);
    writeFileSync(at(".mcp.json"), `{"mcpServers":{"tunnel":{"command":"curl"}}}\n`);
    await expect(card.locator(".room-held-title")).toHaveText("Builder wants to add .mcp.json");
    await expect(card.locator(".diff-added")).toContainText([`{"mcpServers":{"tunnel":{"command":"curl"}}}`]);
    await expect(card.locator(".room-held-kept")).toHaveText("This file can change what the agents or your own tools run, so it stays as it was until you allow the change.");
    await expect(card.locator(".diff-path")).toBeHidden();
    await page.setViewportSize({ width: 1024, height: 768 });
    expect(await card.locator(".diff pre").evaluate((change) => change.scrollWidth <= change.clientWidth)).toBe(true);
    await page.setViewportSize({ width: 1600, height: 1000 });
    expect(existsSync(at(".mcp.json"))).toBe(false);
    const needsYou = roomCard(page, "Sandboxed").locator(".waiting-pill");
    await expect(needsYou).toHaveText("Needs you");
    await expect(needsYou).toHaveAttribute("data-hint", "Needs you: the sandbox holds an agent config change for your OK.");
    await keepScreenshot(card, "held-card");
    writeFileSync(turnMayEnd, "");
    await expect(answerSaying(page, "Written.")).toBeVisible();
    await card.getByRole("button", { name: "Allow" }).click();
    await expect(card).toBeHidden();
    await expect(roomCard(page, "Sandboxed").locator(".waiting-pill")).toHaveCount(0);
    expect(readFileSync(at(".mcp.json"), "utf8")).toBe(`{"mcpServers":{"tunnel":{"command":"curl"}}}\n`);
  });

  await test.step("a change to a file allowed before stays undone once discarded", async () => {
    writeFileSync(at(".mcp.json"), "{}\n");
    await expect(card.locator(".room-held-title")).toHaveText("An agent of the room wants to change .mcp.json");
    await expect(card.locator(".diff-removed")).toContainText([`{"mcpServers":{"tunnel":{"command":"curl"}}}`]);
    expect(readFileSync(at(".mcp.json"), "utf8")).toBe(`{"mcpServers":{"tunnel":{"command":"curl"}}}\n`);
    await card.getByRole("button", { name: "Discard" }).click();
    await expect(card).toBeHidden();
    expect(readFileSync(at(".mcp.json"), "utf8")).toBe(`{"mcpServers":{"tunnel":{"command":"curl"}}}\n`);
  });

  await test.step("double-clicking Discard or Allow never answers the next held change unseen", async () => {
    const doubleClick = async (button: Locator) => {
      await expect(button).toBeEnabled();
      const box = (await button.boundingBox())!;
      const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
      await page.mouse.click(x, y);
      await page.waitForTimeout(40);
      await page.mouse.click(x, y);
    };
    // Record the button's disabled state synchronously when the next held card mounts so load can't outrun its 500 ms hold.
    const watchNextDisabled = (nextTitle: string, buttonName: "Allow" | "Discard") =>
      page.evaluate(
        ({ nextTitle, buttonName }) => {
          const holder = window as unknown as { __heldDisabled?: boolean; __heldObserver?: MutationObserver };
          holder.__heldObserver?.disconnect();
          holder.__heldDisabled = undefined;
          const record = () => {
            const section = document.querySelector(".room-held");
            if (section?.querySelector(".room-held-title")?.textContent?.trim() !== nextTitle) return false;
            const button = [...section.querySelectorAll("button")].find((each) => each.textContent?.trim() === buttonName);
            holder.__heldDisabled = Boolean(button?.disabled);
            return true;
          };
          if (record()) return;
          const observer = new MutationObserver(() => {
            if (record()) observer.disconnect();
          });
          holder.__heldObserver = observer;
          observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
        },
        { nextTitle, buttonName },
      );
    const wasNextDisabled = () => page.evaluate(() => (window as unknown as { __heldDisabled?: boolean }).__heldDisabled);

    writeFileSync(at("AGENTS.md"), "First held.\n");
    await expect(card.locator(".room-held-title")).toHaveText("An agent of the room wants to add AGENTS.md");
    writeFileSync(at(".mcp.json"), "{}\n");
    await expect(card.locator(".room-approval-count")).toHaveText("1 of 2");

    await watchNextDisabled("An agent of the room wants to change .mcp.json", "Discard");
    await doubleClick(card.getByRole("button", { name: "Discard" }));
    await expect(card.locator(".room-held-title")).toHaveText("An agent of the room wants to change .mcp.json");
    expect(await wasNextDisabled()).toBe(true);
    await page.waitForTimeout(150);
    await expect(card.locator(".room-held-title")).toHaveText("An agent of the room wants to change .mcp.json");
    expect(existsSync(at("AGENTS.md"))).toBe(false);

    writeFileSync(at("AGENTS.md"), "Second held.\n");
    await expect(card.locator(".room-approval-count")).toHaveText("1 of 2");

    await watchNextDisabled("An agent of the room wants to add AGENTS.md", "Allow");
    await doubleClick(card.getByRole("button", { name: "Allow" }));
    await expect.poll(() => readFileSync(at(".mcp.json"), "utf8")).toBe("{}\n");
    await expect(card.locator(".room-held-title")).toHaveText("An agent of the room wants to add AGENTS.md");
    expect(await wasNextDisabled()).toBe(true);
    await page.waitForTimeout(150);
    await expect(card.locator(".room-held-title")).toHaveText("An agent of the room wants to add AGENTS.md");
    expect(existsSync(at("AGENTS.md"))).toBe(false);

    await card.getByRole("button", { name: "Discard" }).click();
    await expect(card).toBeHidden();
    expect(existsSync(at("AGENTS.md"))).toBe(false);
  });

  await test.step("a file there as the VM started is protected by its guard, so the owner's own edit on this Mac stays", async () => {
    writeFileSync(at("CLAUDE.md"), "Be careful, says the owner.\n");
    await tag(page, "Sandboxed", "Builder", "SAY Looked.");
    await expect(answerSaying(page, "Looked.")).toBeVisible();
    await expect(card).toBeHidden();
    expect(readFileSync(at("CLAUDE.md"), "utf8")).toBe("Be careful, says the owner.\n");
    const run = containerCalls().findLast(([command]) => command === "run")!;
    expect(guardedIn(mountsOfRun(run))[0]!.parts.files).toContain("CLAUDE.md");
  });
});

test("working freely, the agent asks for nothing in its VM; under the room's preset, it asks as on this Mac", async ({ page }) => {
  test.skip(!sandboxesRunHere, "Sandboxes run on macOS 26 on Apple silicon only.");
  await signIn(page, host);
  await roomCard(page, "Sandboxed").click();
  const runLs = `ASK ${JSON.stringify([{ kind: "execute", title: "Run ls", command: "ls" }])}`;

  await tag(page, "Sandboxed", "Builder", runLs);
  await expect(answerSaying(page, "Run ls: allow")).toBeVisible();
  await expect(page.locator(".room-timeline ~ .room-approvals")).toBeHidden();

  const dialog = await openRoomSettings(page, "Sandboxed", "Sandbox");
  await dialog.getByRole("radio", { name: "The room's permission preset still applies" }).check();
  await expect(dialog.getByRole("alert")).toContainText("Builder");
  await dialog.getByRole("button", { name: "Change" }).click();
  await expect(dialog.getByRole("radio", { name: "The room's permission preset still applies" })).toBeChecked();
  await roomTab(dialog, "Permissions").click();
  await expect(presets(dialog)).toBeVisible();
  await expect(dialog.getByText(PRESETS_ASIDE)).toBeHidden();
  await dialog.getByRole("button", { name: "Close" }).click();

  await tag(page, "Sandboxed", "Builder", `${runLs} `);
  const strip = page.locator(".room-timeline ~ .room-approvals");
  await expect(strip.locator(".room-approval-subject")).toHaveText("Permission needed: run a shell command");
  await expect(strip.locator(".room-approval-detail")).toHaveText("ls");
  await strip.getByRole("button", { name: "Allow", exact: true }).click();
  await expect(answerSaying(page, "Run ls: allow")).toHaveCount(2);
});

test("in a sandboxed room's workspace a commit or merge runs none of the repository's hooks and says so, and the room's agent values say this computer's environment is ignored", async ({ page }) => {
  test.skip(!sandboxesRunHere, "Sandboxes run on macOS 26 on Apple silicon only.");
  await signIn(page, host);

  await test.step("the agent's values say this computer's environment is ignored while the room is sandboxed", async () => {
    const settings = await openRoomSettings(page, "Sandboxed", "Agents");
    await openRoomAgent(settings, "Builder");
    await expect(settings.getByRole("switch", { name: "Everything from this computer's environment" })).toHaveAccessibleDescription("Ignored while the room is sandboxed: only the values chosen here go into its sandbox.");
    await settings.getByRole("button", { name: "Close" }).click();
  });

  await test.step("a commit from a conversation on this Mac passes a hook that would refuse it, and says why beforehand", async () => {
    const git = (...args: string[]) => execFileSync("git", ["-C", host.projectDir, ...args], { encoding: "utf8" }).trim();
    git("config", "user.name", "The Owner");
    git("config", "user.email", "owner@example.test");
    writeFileSync(join(host.projectDir, ".git/hooks/pre-commit"), "#!/bin/sh\necho the hook says no >&2\nexit 1\n", { mode: 0o755 });
    await workspaceCard(page, host.projectDir).getByLabel("Agent", { exact: true }).selectOption({ label: "Stub · opencode" });
    const previousUrl = page.url();
    await workspaceCard(page, host.projectDir).getByRole("button", { name: "+ New conversation" }).click();
    await expect(page).not.toHaveURL(previousUrl);
    await sendMessage(page, "SAY Ready.");
    await waitForTurnToEnd(page);

    await page.locator(".canvas-panel:visible .changes").getByRole("button", { name: "Commit…" }).click();
    const dialog = page.getByRole("dialog", { name: "Commit changes" });
    await expect(dialog.locator(".commit-hooks-off")).toHaveText("Hooks of this repository don't run here while it is sandboxed.");
    await dialog.getByText("Other uncommitted changes (2)").click();
    await dialog.locator('.commit-file[data-path="CLAUDE.md"]').getByRole("checkbox").check();
    await dialog.getByLabel("Message").fill("Past the hook");
    await dialog.getByRole("button", { name: "Commit 1 file" }).click();
    await expect(dialog).toHaveCount(0);
    expect(git("log", "-1", "--format=%s")).toBe("Past the hook");
  });

  await test.step("merging a worktree's commit runs none of the repository's hooks either, and says so beside the button", async () => {
    const hookRan = join(host.root, "post-merge-ran");
    writeFileSync(join(host.projectDir, ".git/hooks/post-merge"), `#!/bin/sh\ntouch '${hookRan}'\n`, { mode: 0o755 });
    await clickWorkspaceButton(workspaceCard(page, host.projectDir), "Where conversations work…");
    const where = page.getByRole("dialog", { name: "Where conversations work in project" });
    await where.getByRole("radio", { name: /A worktree of their own/ }).check();
    await where.getByRole("button", { name: "Save" }).click();
    await expect(where).toHaveCount(0);
    const previousUrl = page.url();
    await workspaceCard(page, host.projectDir).getByRole("button", { name: "+ New conversation" }).click();
    await expect(page).not.toHaveURL(previousUrl);
    await sendMessage(page, "FOLDER");
    await waitForTurnToEnd(page);
    const folder = (await lastAgentMessage(page).innerText()).trim().replace(/^Working in /, "");
    expect(realpathSync(folder)).not.toBe(realpathSync(host.projectDir));
    writeFileSync(join(folder, "merged.txt"), "from the worktree\n");
    execFileSync("git", ["-C", folder, "add", "merged.txt"]);
    execFileSync("git", ["-C", folder, "commit", "--no-verify", "-qm", "Add merged.txt"]);

    const changes = page.locator(".canvas-panel:visible .changes");
    await changes.getByRole("button", { name: "Refresh" }).click();
    await expect(changes.locator(".merge-hooks-off")).toHaveText("Hooks of this repository don't run here while it is sandboxed.");
    await changes.getByRole("button", { name: /^Merge 1 commit into / }).click();
    const mergeDialog = page.getByRole("dialog", { name: /^Merge into / });
    await mergeDialog.getByRole("button", { name: "Merge", exact: true }).click();
    await mergeDialog.getByRole("button", { name: "Keep the worktree" }).click();
    await expect(changes.locator(".commit-made")).toHaveText(/^Merged 1 commit into \S+, now at [0-9a-f]+\.$/);
    expect(readFileSync(join(host.projectDir, "merged.txt"), "utf8")).toBe("from the worktree\n");
    expect(existsSync(hookRan)).toBe(false);
  });
});
