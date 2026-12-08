import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { commandShell, findGitBash, findPowerShell, shellInvocation } from "../host/command-shell.ts";
import { addWorkspace, addWorkspaceFromSidebar, callCanvasTool, checkedOutText, clickWorkspaceButton, createProfile, lastAgentMessage, removeWorkspace as removeWorkspaceCard, sendMessage, signIn, waitForTurnToEnd, workspaceCard } from "./helpers.ts";
import { foldersOnPath, programIn, scratchPath, TestHost, writeBunProgram } from "./test-host.ts";

const home = scratchPath("worktrees-home");
const notARepository = scratchPath("worktrees-plain");
const host = new TestHost({ fakePrograms: true, environment: { HOME: home, ...(process.platform === "win32" && { USERPROFILE: home }) } });
const appFile = join(host.projectDir, "src", "app.ts");
const secrets = "TOKEN=kept out of git\n";

/** Windows spells the temp folder's path both by its short 8.3 name and its long one, so compare what the disk says. */
const canonicalPath = (path: string) => (process.platform === "win32" ? realpathSync.native(path).toLowerCase() : realpathSync(path));

const gitIn = (directory: string, ...args: string[]) => execFileSync("git", ["-C", directory, ...args], { encoding: "utf8" }).trim();
const git = (...args: string[]) => gitIn(host.projectDir, ...args);
const branches = () => git("branch", "--format=%(refname:short)").split("\n");

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  mkdirSync(home, { recursive: true });
  mkdirSync(notARepository, { recursive: true });
  writeBunProgram(host.fakeProgramsDir, "opencode", join(import.meta.dirname, "fake-acp-agent.ts"), { FAKE_ACP_PROMPTS: join(host.root, "prompts") });
  mkdirSync(join(host.projectDir, "src"), { recursive: true });
  writeFileSync(appFile, "first\n");
  writeFileSync(join(host.projectDir, ".gitignore"), ".env\n");
  git("init", "-q", "--initial-branch=main");
  git("config", "user.name", "The Owner");
  git("config", "user.email", "owner@example.test");
  git("add", "-A");
  git("commit", "-qm", "base");
  writeFileSync(join(host.projectDir, ".env"), secrets);
  cpSync(join(import.meta.dirname, "..", "tests", "fixtures", "apps", "counter"), join(host.dataDir, "plugins", "counter"), { recursive: true });
  await host.start();
});
test.afterAll(async () => {
  await host.stop();
  await host.cleanUp();
  rmSync(home, { recursive: true, force: true });
  rmSync(notARepository, { recursive: true, force: true });
});

const openWorktrees = (page: Page, directory: string) => clickWorkspaceButton(workspaceCard(page, directory), "Where conversations work…");
const worktreesDialog = (page: Page, workspace: string) => page.getByRole("dialog", { name: `Where conversations work in ${workspace}` });
/** The dialog shows the choice as it was when it opened, so it is opened again until the saved one has arrived. */
async function expectNewConversationsIn(page: Page, directory: string, place: RegExp) {
  const dialog = page.getByRole("dialog", { name: /^Where conversations work in / });
  await expect(async () => {
    await openWorktrees(page, directory);
    const chosen = await dialog.getByRole("radio", { name: place }).isChecked();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    expect(chosen).toBe(true);
  }).toPass();
}

const selectedRow = (page: Page) => page.locator(".workspace li.selected");
const deleteQuestion = (page: Page) => page.getByRole("alertdialog", { name: "Delete the conversation and its worktree?" });
const commitDialog = (page: Page) => page.getByRole("dialog", { name: "Commit changes" });
const mergeDialog = (page: Page) => page.getByRole("dialog", { name: "Merge into main" });
const mergeButton = (dialog: Locator) => dialog.getByRole("button", { name: "Merge", exact: true });

async function expectRightNextTo(prompt: Locator, sidebarEntry: Locator) {
  const [promptBox, entryBox] = await Promise.all([prompt.boundingBox(), sidebarEntry.boundingBox()]);
  const gapBelow = Math.abs(promptBox!.y - (entryBox!.y + entryBox!.height));
  const gapAbove = Math.abs(entryBox!.y - (promptBox!.y + promptBox!.height));
  expect(Math.min(gapBelow, gapAbove)).toBeLessThan(10);
  expect(promptBox!.x).toBeLessThan(entryBox!.x + entryBox!.width);
  expect(promptBox!.x + promptBox!.width).toBeGreaterThan(entryBox!.x);
}

async function startNewConversation(page: Page, directory: string) {
  const previousUrl = page.url();
  await workspaceCard(page, directory).getByRole("button", { name: "+ New conversation" }).click();
  await expect(page).not.toHaveURL(previousUrl);
}

/** The folder the agent's session started in, as the fake agent says it. */
async function agentFolder(page: Page) {
  await expect(page.locator(".chat-header:visible .badge")).toHaveText("idle", { timeout: 60_000 });
  await sendMessage(page, "FOLDER");
  await waitForTurnToEnd(page);
  await expect(lastAgentMessage(page)).toContainText("Working in ");
  return (await lastAgentMessage(page).innerText()).trim().replace(/^Working in /, "");
}

async function deleteSelectedConversation(page: Page) {
  const deleteButton = selectedRow(page).getByRole("button", { name: "Delete conversation" });
  await selectedRow(page).hover();
  await deleteButton.click();
  await expect(deleteButton).toHaveText("Delete?");
  await deleteButton.click();
}

test("a workspace set to start conversations in worktrees gives each its own, set up by its command, and leaves the project folder alone", async ({ page }) => {
  await signIn(page, host);
  await addWorkspace(page, host.projectDir);
  const profiles = await createProfile(page, "worktrees", "", "", "opencode");
  await profiles.getByRole("button", { name: "Close" }).click();
  await page.getByLabel("Agent", { exact: true }).selectOption({ label: "worktrees · opencode" });

  await test.step("the workspace's new conversations start in worktrees, each set up by a command", async () => {
    await openWorktrees(page, host.projectDir);
    const dialog = worktreesDialog(page, "project");
    await expect(dialog.getByRole("radio", { name: /The project folder/ })).toBeChecked();
    await dialog.getByRole("radio", { name: /A worktree of their own/ }).check();
    await dialog.getByLabel("Setup command for a new worktree").fill('cp "$MIRADOR_WORKSPACE/.env" .env && echo set up here');
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(dialog).toHaveCount(0);
    await expectNewConversationsIn(page, host.projectDir, /A worktree of their own/);
  });

  await startNewConversation(page, host.projectDir);
  const setupCard = page.locator(".timeline:visible .user-command", { hasText: "echo set up here" });
  await expect(setupCard).toContainText("Not sent to the agent", { timeout: 60_000 });

  const folder = await agentFolder(page);
  const worktreesFolder = join(canonicalPath(host.dataDir), "worktrees");
  expect(canonicalPath(folder).startsWith(join(worktreesFolder, "project-")), `${folder} is in ${worktreesFolder}`).toBe(true);
  expect(readFileSync(join(folder, ".env"), "utf8"), "the setup command copied what git ignores").toBe(secrets);
  const branch = gitIn(folder, "branch", "--show-current");
  expect(branch).toMatch(/^mirador\/[0-9a-f]{8}$/);
  await expect(selectedRow(page).locator(".worktree-mark")).toHaveAttribute("aria-label", `Works in a worktree of its own, on the branch ${branch}`);

  await test.step("the agent's edits and the commit from Changes go to the worktree's branch, not the project folder", async () => {
    await sendMessage(page, `WRITE ${JSON.stringify([{ edit: join(folder, "src", "app.ts"), content: "changed in the worktree\n" }])}`);
    await waitForTurnToEnd(page);
    expect(readFileSync(appFile, "utf8")).toBe("first\n");
    expect(git("status", "--porcelain")).toBe("");

    await page.locator(".canvas-panel:visible .changes").getByRole("button", { name: "Commit…" }).click();
    await expect(commitDialog(page)).toContainText(`The commit goes on ${branch}, as you.`);
    await expect(commitDialog(page).getByRole("list", { name: "This conversation's changes" }).locator(".changed-path")).toHaveText(["src/app.ts"]);
    await commitDialog(page).getByLabel("Message").fill("Change the first line in the worktree");
    await commitDialog(page).getByRole("button", { name: "Commit 1 file" }).click();
    await expect(commitDialog(page)).toHaveCount(0);
    expect(git("log", "-1", "--format=%s", branch)).toBe("Change the first line in the worktree");
    expect(git("log", "-1", "--format=%s", "main")).toBe("base");
    expect(git("branch", "--show-current")).toBe("main");
  });

  await test.step("commands run in the worktree too", async () => {
    const composer = page.locator(".composer:visible textarea");
    await composer.fill("!pwd");
    await composer.press("Enter");
    await expect(page.locator(".timeline:visible .user-command", { hasText: "pwd" }).last()).toContainText(folder.slice(folder.indexOf("/worktrees/")));
  });

  await test.step("deleting the conversation asks first while its worktree holds uncommitted files, and keeps the branch with its commit", async () => {
    writeFileSync(join(folder, "scratch.txt"), "not committed\n");
    const root = gitIn(folder, "rev-parse", "--show-toplevel");
    await deleteSelectedConversation(page);
    await expect(deleteQuestion(page)).toContainText("Its worktree holds 1 uncommitted file, which is deleted with it.");
    await expect(deleteQuestion(page)).toContainText(`Commits made there stay, on the branch ${branch}.`);
    await expectRightNextTo(deleteQuestion(page), selectedRow(page));
    await deleteQuestion(page).getByRole("button", { name: "Cancel" }).click();
    await expect(deleteQuestion(page)).toHaveCount(0);
    await expect(selectedRow(page)).toHaveCount(1);
    expect(existsSync(join(folder, "scratch.txt"))).toBe(true);

    await deleteSelectedConversation(page);
    await deleteQuestion(page).getByRole("button", { name: "Delete both" }).click();
    await expect(page.locator(".workspace li", { hasText: "FOLDER" })).toHaveCount(0);
    await expect.poll(() => existsSync(root)).toBe(false);
    expect(branches()).toEqual(["main", branch]);
  });
});

test("an app a worktree conversation opens works on the worktree's file, apart from the project folder's copy", async ({ page }) => {
  await signIn(page, host);
  await startNewConversation(page, host.projectDir);
  const conversationId = page.url().match(/#\/c\/(.+)$/)![1]!;
  const folder = await agentFolder(page);
  writeFileSync(join(folder, "counter.json"), JSON.stringify({ count: 1 }));
  writeFileSync(join(host.projectDir, "counter.json"), JSON.stringify({ count: 9 }));

  await test.step("app_open reads the worktree's copy, and its tab shows it", async () => {
    const opened = await callCanvasTool(host, conversationId, "app_open", { app: "counter", file: "counter.json" });
    expect(opened).toContain("Counter is open on counter.json");
    expect(opened).toContain("The count is 1.");
    await expect(page.locator(".canvas-header:visible .canvas-title")).toHaveText("Counter");
    await expect(page.frameLocator(".canvas-panel:visible .canvas-frame.app iframe").locator("#count")).toHaveText("1");
  });

  await test.step("the agent's operation changes the worktree's file, not the project folder's", async () => {
    expect(await callCanvasTool(host, conversationId, "apply", { op: { op: "add", by: 1 } })).toBe("counter.json: Added 1; the count is 2.");
    expect(JSON.parse(readFileSync(join(folder, "counter.json"), "utf8"))).toEqual({ count: 2 });
    expect(JSON.parse(readFileSync(join(host.projectDir, "counter.json"), "utf8"))).toEqual({ count: 9 });
    await expect(page.frameLocator(".canvas-panel:visible .canvas-frame.app iframe").locator("#count")).toHaveText("2");
  });
});

test("a worktree conversation's commits merge into the project folder's branch from Changes or by its agent, rebased when main moved on, never over edits waiting there", async ({ page }) => {
  await signIn(page, host);
  await startNewConversation(page, host.projectDir);
  const conversationId = page.url().match(/#\/c\/(.+)$/)![1]!;
  const folder = await agentFolder(page);
  const changes = page.locator(".canvas-panel:visible .changes");
  const refresh = () => changes.getByRole("button", { name: "Refresh" }).click();
  const projectFile = (path: string) => checkedOutText(join(host.projectDir, path));
  const commitInWorktree = (path: string, content: string, subject: string) => {
    writeFileSync(join(folder, path), content);
    gitIn(folder, "add", path);
    gitIn(folder, "commit", "-qm", subject);
  };
  const statusBefore = git("status", "--porcelain");

  await test.step("a commit made in the worktree merges into main from Changes, and the project folder's files move along", async () => {
    commitInWorktree("merged.txt", "from the worktree\n", "Add merged.txt");
    await refresh();
    await changes.getByRole("button", { name: "Merge 1 commit into main…" }).click();
    const dialog = mergeDialog(page);
    await expect(dialog.getByRole("listitem")).toHaveText(["Add merged.txt"]);
    await expect(dialog.getByRole("radio")).toHaveCount(0);
    await mergeButton(dialog).click();
    await expect(dialog.getByRole("status")).toHaveText(/^Merged 1 commit into main, now at [0-9a-f]+\.$/);
    await dialog.getByRole("button", { name: "Keep the worktree" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(changes.locator(".commit-made")).toHaveText(/^Merged 1 commit into main, now at [0-9a-f]+\.$/);
    expect(existsSync(folder)).toBe(true);
    expect(projectFile("merged.txt")).toBe("from the worktree\n");
    expect(git("log", "-1", "--format=%s", "main")).toBe("Add merged.txt");
    expect(git("status", "--porcelain")).toBe(statusBefore);
    await expect(changes.getByRole("button", { name: /^Merge / })).toHaveCount(0);
  });

  await test.step("an edit waiting in the project folder keeps a commit to the same file from merging, and nothing moves", async () => {
    writeFileSync(join(host.projectDir, "merged.txt"), "edited in the project folder\n");
    commitInWorktree("merged.txt", "changed again in the worktree\n", "Change merged.txt");
    await refresh();
    await changes.getByRole("button", { name: "Merge 1 commit into main…" }).click();
    const dialog = mergeDialog(page);
    await mergeButton(dialog).click();
    await expect(dialog.getByRole("alert")).toHaveText(
      "Nothing was merged: these commits change files with uncommitted edits in the project folder: merged.txt. Commit those edits or set them aside there, then merge into main again.",
    );
    await expect(dialog.getByRole("button", { name: "Ask the agent to resolve them" })).toHaveCount(0);
    await dialog.getByRole("button", { name: "Cancel" }).click();
    expect(projectFile("merged.txt")).toBe("edited in the project folder\n");
    expect(git("log", "-1", "--format=%s", "main")).toBe("Add merged.txt");
    git("checkout", "--", "merged.txt");
  });

  await test.step("the agent merges with its land tool, its commit rebased onto what main gained meanwhile", async () => {
    writeFileSync(join(host.projectDir, "elsewhere.txt"), "merged elsewhere\n");
    git("add", "elsewhere.txt");
    git("commit", "-qm", "Add elsewhere.txt");

    const answer = await callCanvasTool(host, conversationId, "land", {});

    expect(answer).toContain("- Change merged.txt");
    expect(answer).toContain("They were rebased onto what main gained meanwhile");
    expect(projectFile("merged.txt")).toBe("changed again in the worktree\n");
    expect(gitIn(folder, "rev-parse", "HEAD")).toBe(git("rev-parse", "main"));
    expect(checkedOutText(join(folder, "elsewhere.txt"))).toBe("merged elsewhere\n");
  });

  await test.step("the conversation's changes still list after its commits were rebased", async () => {
    await changes.getByRole("button", { name: "This session" }).click();
    await refresh();
    await expect(changes.locator(".changes-none", { hasText: "Loading…" })).toHaveCount(0);
    await expect(changes.locator(".review-empty")).toHaveCount(0);
  });
});

test("merging asks whether to keep the commits or squash them, as the workspace did last, hands conflicts to the agent, and offers to remove the worktree afterwards", async ({ page }) => {
  await signIn(page, host);
  await startNewConversation(page, host.projectDir);
  const folder = await agentFolder(page);
  const worktreeBranch = gitIn(folder, "branch", "--show-current");
  const changes = page.locator(".canvas-panel:visible .changes");
  const refresh = () => changes.getByRole("button", { name: "Refresh" }).click();
  const dialog = mergeDialog(page);
  const commitInWorktree = (path: string, content: string, subject: string) => {
    writeFileSync(join(folder, path), content);
    gitIn(folder, "add", path);
    gitIn(folder, "commit", "-qm", subject);
  };
  const commitsOnMain = () => Number(git("rev-list", "--count", "main"));

  await test.step("two commits squash into one with a message of the user's, started from their subjects", async () => {
    commitInWorktree("squashed.txt", "a first try\n", "Add squashed.txt");
    commitInWorktree("squashed.txt", "as it should be\n", "Fix squashed.txt");
    const before = commitsOnMain();
    await refresh();
    await changes.getByRole("button", { name: "Merge 2 commits into main…" }).click();
    await expect(dialog.getByRole("listitem")).toHaveText(["Add squashed.txt", "Fix squashed.txt"]);
    await expect(dialog.getByRole("radio", { name: "The 2 commits as they are" })).toBeChecked();
    await expect(dialog.getByLabel("Its message")).toHaveCount(0);

    await dialog.getByRole("radio", { name: "One commit" }).check();
    await expect(dialog.getByLabel("Its message")).toHaveValue("Add squashed.txt\n\n- Fix squashed.txt");
    await dialog.getByLabel("Its message").fill("Add squashed.txt as it should be");
    await mergeButton(dialog).click();

    await expect(dialog.getByRole("status")).toHaveText(/^Merged 1 commit into main, now at [0-9a-f]+\.$/);
    expect(commitsOnMain()).toBe(before + 1);
    expect(git("log", "-1", "--format=%s", "main")).toBe("Add squashed.txt as it should be");
    expect(checkedOutText(join(host.projectDir, "squashed.txt"))).toBe("as it should be\n");
    await dialog.getByRole("button", { name: "Keep the worktree" }).click();
  });

  await test.step("the next merge starts on squashing, and a rebase that conflicts can go to the agent to resolve", async () => {
    writeFileSync(join(host.projectDir, "squashed.txt"), "changed on main\n");
    git("commit", "-qam", "Change squashed.txt on main");
    commitInWorktree("squashed.txt", "changed in the worktree\n", "Change squashed.txt");
    commitInWorktree("squashed.txt", "changed in the worktree again\n", "Change squashed.txt again");
    const mainBefore = git("rev-parse", "main");
    const worktreeBefore = gitIn(folder, "rev-parse", "HEAD");
    await refresh();
    await changes.getByRole("button", { name: "Merge 2 commits into main…" }).click();
    await expect(dialog.getByRole("radio", { name: "One commit" })).toBeChecked();
    await expect(dialog).toContainText("main gained 1 commit meanwhile, so they are rebased onto it first.");
    await mergeButton(dialog).click();

    await expect(dialog.getByRole("alert")).toHaveText("Nothing was merged: rebasing onto main conflicts in squashed.txt. The worktree is back as it was.");
    expect(git("rev-parse", "main")).toBe(mainBefore);
    expect(gitIn(folder, "rev-parse", "HEAD")).toBe(worktreeBefore);

    await dialog.getByRole("button", { name: "Ask the agent to resolve them" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.locator(".timeline:visible .message.user").last()).toContainText("Rebase your commits onto main and resolve the conflicts");
    await expect.poll(() => readFileSync(join(host.root, "prompts"), "utf8")).toContain("conflicts in these files:\n- squashed.txt\n");
    await waitForTurnToEnd(page);
  });

  await test.step("once merged, the worktree and its branch go when asked, with the uncommitted file the offer warned of, and the conversation stays", async () => {
    gitIn(folder, "reset", "-q", "--hard", "main");
    commitInWorktree("squashed.txt", "settled\n", "Settle squashed.txt");
    writeFileSync(join(folder, "scratch.txt"), "never committed\n");
    await refresh();
    await changes.getByRole("button", { name: "Merge 1 commit into main…" }).click();
    await mergeButton(dialog).click();
    await expect(dialog.getByRole("status")).toHaveText(/^Merged 1 commit into main, now at [0-9a-f]+\.$/);
    await expect(dialog).toContainText("Remove this worktree and its branch? The conversation stays, and gets a new worktree from main when you go on with it. The worktree holds 1 uncommitted file, which is deleted with it.");
    expect(branches()).toContain(worktreeBranch);

    await dialog.getByRole("button", { name: "Remove worktree and branch" }).click();

    await expect(dialog).toHaveCount(0);
    await expect(changes.locator(".commit-made")).toHaveText(/^Merged 1 commit into main, now at [0-9a-f]+\. The worktree and its branch were removed\.$/);
    expect(existsSync(folder)).toBe(false);
    expect(branches()).not.toContain(worktreeBranch);
    expect(git("log", "-1", "--format=%s", "main")).toBe("Settle squashed.txt");
    await expect(changes.locator(".review-empty")).toHaveCount(0);
  });

  await test.step("going on with the conversation gives it a new worktree from main", async () => {
    expect(await agentFolder(page)).toBe(folder);
    expect(checkedOutText(join(folder, "squashed.txt"))).toBe("settled\n");
    expect(existsSync(join(folder, "scratch.txt"))).toBe(false);
    expect(gitIn(folder, "rev-parse", "HEAD")).toBe(git("rev-parse", "main"));
  });
});

test("one conversation starts in the other place, a clean worktree goes without asking, and a folder without a repository gets no worktrees", async ({ page }) => {
  await signIn(page, host);

  await test.step("the dialog starts one conversation in the project folder, which keeps starting them in worktrees", async () => {
    await openWorktrees(page, host.projectDir);
    await worktreesDialog(page, "project").getByRole("button", { name: "Start one in the project folder now" }).click();
    expect(canonicalPath(await agentFolder(page))).toBe(canonicalPath(host.projectDir));
    await expect(selectedRow(page).locator(".worktree-mark")).toHaveCount(0);
    await expectNewConversationsIn(page, host.projectDir, /A worktree of their own/);
  });

  await test.step("a worktree with nothing uncommitted goes with its conversation, branch and all", async () => {
    await startNewConversation(page, host.projectDir);
    const folder = await agentFolder(page);
    const branch = gitIn(folder, "branch", "--show-current");
    expect(branches()).toContain(branch);
    await deleteSelectedConversation(page);
    await expect(deleteQuestion(page)).toHaveCount(0);
    await expect.poll(() => existsSync(folder)).toBe(false);
    await expect.poll(branches).not.toContain(branch);
  });

  await test.step("a folder that is no git repository refuses worktrees, and starts none", async () => {
    await addWorkspaceFromSidebar(page, notARepository);
    const refusal = page.locator(".notices .notice", { hasText: "gets its own worktree only in a git repository with a commit" });
    await openWorktrees(page, notARepository);
    const dialog = page.getByRole("dialog", { name: /^Where conversations work in mirador-e2e-worktrees-plain/ });
    await dialog.getByRole("radio", { name: /A worktree of their own/ }).check();
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(refusal).toBeVisible();
    await expectNewConversationsIn(page, notARepository, /The project folder/);
    await refusal.click();

    await openWorktrees(page, notARepository);
    await dialog.getByRole("button", { name: "Start one in a worktree now" }).click();
    await expect(refusal).toBeVisible();
    await expect(workspaceCard(page, notARepository).locator("li")).toHaveCount(0);
  });
});

/** A setup command, run by the Node.js Playwright runs on, that waits for `gate` to be there, so a test can act while a worktree is still being set up. */
function setupWaitingFor(gate: string) {
  const script = join(host.root, "setup-waits.mjs");
  writeFileSync(script, `import { existsSync } from "node:fs";\nconst wait = setInterval(() => existsSync(${JSON.stringify(gate)}) && clearInterval(wait), 50);\n`);
  const which = (name: string) => programIn(foldersOnPath(), name) ?? null;
  const setupShell = commandShell(() => "/bin/sh", process.env, {
    windows: {
      gitBash: (environment) => findGitBash(environment, existsSync, which),
      powershell: (environment) => findPowerShell(environment, which),
    },
  });
  return shellInvocation(setupShell, [process.execPath, script]);
}

async function setSetupCommand(page: Page, command: string) {
  await openWorktrees(page, host.projectDir);
  const dialog = worktreesDialog(page, "project");
  const previous = await dialog.getByLabel("Setup command for a new worktree").inputValue();
  await dialog.getByLabel("Setup command for a new worktree").fill(command);
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toHaveCount(0);
  return previous;
}

test("a terminal asked for while its conversation's worktree is still being set up opens in it once that ends, one shell however often it was asked for", async ({ page }) => {
  const gate = join(host.root, "setup-gate");
  rmSync(gate, { force: true });
  await signIn(page, host);
  const setup = setupWaitingFor(gate);
  const previousSetup = await setSetupCommand(page, setup);
  try {
    await startNewConversation(page, host.projectDir);
    await expect(page.locator(".timeline:visible .user-command", { hasText: "setup-waits.mjs" })).toBeVisible({ timeout: 60_000 });
    const terminalTabs = page.locator(".terminal-pane").getByRole("tab");
    await page.getByRole("button", { name: "Show terminal" }).click();
    // Wait until the first attach listed empty tabs and sent its terminal.open before hiding and re-showing.
    await expect(page.locator(".terminal-pane").getByRole("button", { name: "Start a shell" })).toBeVisible();
    await page.getByRole("button", { name: "Hide terminal" }).click();
    await page.getByRole("button", { name: "Show terminal" }).click();
    await expect(page.locator(".terminal-pane").getByRole("button", { name: "Start a shell" })).toBeVisible();
    await page.waitForTimeout(500);
    await expect(page.getByText(/so a terminal can't open in it/)).toHaveCount(0);
    await expect(terminalTabs, "no shell starts before the setup command ends").toHaveCount(0);

    writeFileSync(gate, "");
    await expect(terminalTabs).toHaveCount(1, { timeout: 30_000 });
    await page.waitForTimeout(500);
    await expect(terminalTabs, "the shells asked for meanwhile are one").toHaveCount(1);
    await page.locator(".terminal-pane .xterm").click();
    await page.keyboard.type("pwd");
    await page.keyboard.press("Enter");
    const folder = await agentFolder(page);
    const root = gitIn(folder, "rev-parse", "--show-toplevel");
    await expect(page.locator(".terminal-pane .xterm-rows")).toContainText(basename(root));

    await page.getByRole("button", { name: "Hide terminal" }).click();
    await deleteSelectedConversation(page);
    await expect.poll(() => existsSync(root)).toBe(false);
  } finally {
    writeFileSync(gate, "");
    await setSetupCommand(page, previousSetup);
  }
});

test("deleting a workspace's older conversations together asks in the same prompt before their worktrees' uncommitted files go", async ({ page }) => {
  await signIn(page, host);
  await startNewConversation(page, host.projectDir);
  const conversationId = page.url().match(/#\/c\/(.+)$/)![1]!;
  const folder = await agentFolder(page);
  writeFileSync(join(folder, "scratch.txt"), "not committed\n");
  const workspace = workspaceCard(page, host.projectDir);
  const row = workspace.locator(`li[data-reorder-id="${conversationId}"]`);
  const older = workspace.locator(".older-group");
  const question = page.getByRole("alertdialog", { name: /^Delete the (?:\d+ )?older conversations? in / });
  const deleteOlder = async () => {
    await older.locator(".older-heading").hover();
    await older.getByRole("button", { name: "Delete older conversations…" }).click();
    await question.getByRole("button", { name: /^Delete \d+ conversations?$/ }).click();
  };
  await page.clock.setFixedTime(Date.now() + 8 * 24 * 60 * 60 * 1000);
  await selectedRow(page).click();

  await test.step("Cancel keeps them all, with the uncommitted file", async () => {
    await deleteOlder();
    await expect(question).toContainText(/Their worktrees hold \d+ uncommitted files?, which (?:is|are) deleted with them\./);
    await expectRightNextTo(question, older.locator(".older-heading"));
    await expect(question.getByRole("button", { name: "Cancel" })).toBeFocused();
    await question.getByRole("button", { name: "Cancel" }).click();
    await expect(question).toHaveCount(0);
    await expect(older.locator(`li[data-reorder-id="${conversationId}"]`)).toHaveCount(1);
    expect(existsSync(join(folder, "scratch.txt"))).toBe(true);
  });

  await test.step("Delete anyway deletes them all with their worktrees, and leaves the workspace", async () => {
    await deleteOlder();
    await question.getByRole("button", { name: "Delete anyway" }).click();
    await expect(question).toHaveCount(0);
    await expect(row).toHaveCount(0);
    await expect(workspace).toHaveCount(1);
    await expect.poll(() => existsSync(folder)).toBe(false);
  });
});

test("deleting the other conversations from a row's menu asks in the same prompt before their worktrees' uncommitted files go", async ({ page }) => {
  await signIn(page, host);
  await startNewConversation(page, host.projectDir);
  const withFiles = page.url().match(/#\/c\/(.+)$/)![1]!;
  const folder = await agentFolder(page);
  writeFileSync(join(folder, "scratch.txt"), "not committed\n");
  await startNewConversation(page, host.projectDir);
  const workspace = workspaceCard(page, host.projectDir);
  const prompt = page.getByRole("alertdialog");

  await selectedRow(page).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Delete other conversations…" }).click();
  await expect(prompt.getByRole("listitem")).not.toHaveCount(0);
  await prompt.getByRole("button", { name: /^Delete \d+ conversations?$/ }).click();
  await expect(prompt).toContainText(/Their worktrees hold \d+ uncommitted files?, which (?:is|are) deleted with them\./);
  await expect(prompt.getByRole("button", { name: "Cancel" })).toBeFocused();
  await expect(page.getByRole("alertdialog")).toHaveCount(1);
  await prompt.getByRole("button", { name: "Delete anyway" }).click();
  await expect(prompt).toHaveCount(0);
  await expect(workspace.locator(`li[data-reorder-id="${withFiles}"]`)).toHaveCount(0);
  await expect.poll(() => existsSync(folder)).toBe(false);
  await expect(selectedRow(page)).toHaveCount(1);
});

test("removing a workspace asks before its worktrees' uncommitted files go, and a workspace with none asks nothing", async ({ page }) => {
  await signIn(page, host);
  await startNewConversation(page, host.projectDir);
  const folder = await agentFolder(page);
  const branch = gitIn(folder, "branch", "--show-current");
  writeFileSync(join(folder, "scratch.txt"), "not committed\n");

  const removeWorkspace = (directory: string) => removeWorkspaceCard(workspaceCard(page, directory));
  const question = page.getByRole("alertdialog", { name: "Remove the workspace and its worktrees?" });

  await test.step("Cancel keeps the workspace, its worktree and the uncommitted file", async () => {
    await removeWorkspace(host.projectDir);
    await expect(question).toContainText(/Its worktrees hold at least \d+ uncommitted files?, which (?:is|are) deleted with them\./);
    await expectRightNextTo(question, workspaceCard(page, host.projectDir).locator(":scope > header"));
    await expect(question.getByRole("button", { name: "Cancel" })).toBeFocused();
    await question.getByRole("button", { name: "Cancel" }).click();
    await expect(question).toHaveCount(0);
    await expect(workspaceCard(page, host.projectDir)).toHaveCount(1);
    expect(existsSync(join(folder, "scratch.txt"))).toBe(true);
  });

  await test.step("Remove anyway deletes the workspace and its worktree, and leaves the project folder with its branch", async () => {
    await removeWorkspace(host.projectDir);
    await question.getByRole("button", { name: "Remove anyway" }).click();
    await expect(workspaceCard(page, host.projectDir)).toHaveCount(0);
    await expect.poll(() => existsSync(folder)).toBe(false);
    expect(existsSync(host.projectDir)).toBe(true);
    expect(branches()).toContain("main");
    await expect.poll(branches).not.toContain(branch);
  });

  await test.step("a workspace with no worktrees goes on the second click, without a prompt", async () => {
    await removeWorkspace(notARepository);
    await expect(workspaceCard(page, notARepository)).toHaveCount(0);
    await expect(question).toHaveCount(0);
  });
});
