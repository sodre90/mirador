import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { isHostCommandLine } from "../desktop/src/core/host-command.ts";
import { FakeClaudeApi, fakeClaudeEnvironment } from "./fake-claude-api.ts";
import { addWorkspace, answerCanvasQuestion, sendMessage, signIn, startConversation, waitForTurnToEnd, turnOnYolo } from "./helpers.ts";
import { TestHost } from "./test-host.ts";

const api = new FakeClaudeApi();
const host = new TestHost({ copiesSource: true, environment: () => fakeClaudeEnvironment(api) });
// Claude Code refuses a foreground `sleep` in the command itself, so the long tool call runs a script that waits.
const SLOW_SCRIPT = "wait-then-print.sh";

test.describe.configure({ mode: "serial" });
test.beforeAll(async () => {
  api.limited = false;
  await api.start();
  await host.start();
  writeFileSync(join(host.projectDir, SLOW_SCRIPT), "echo waiting\nsleep 60\n");
});
test.afterAll(async () => {
  await host.stop();
  await host.cleanUp();
  api.stop();
});

function editSource(file: string, from: string, to: string) {
  const path = join(host.sourceDir, file);
  const source = readFileSync(path, "utf8");
  expect(source.split(from)).toHaveLength(2);
  writeFileSync(path, source.split(from).join(to));
}

const primaryModifier = async (page: Page) => ((await page.evaluate(() => navigator.userAgent.includes("Mac"))) ? "Meta" : "Control");

/** Windows has no ps, and the desktop app reads a host's command line through the system there. */
const commandLineOf = (pid: number) =>
  (process.platform === "win32"
    ? execFileSync("bun", [join(import.meta.dirname, "windows-command-line.ts"), String(pid)], { encoding: "utf8" })
    : execFileSync("ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8" })
  ).trim();

/** Windows has no re-execution: a host restarts there through what started it, as a new process. */
const restartKeepsThePid = process.platform !== "win32";

test("Cmd+R serves the UI as it is now; Cmd+Shift+R restarts the host in place, and a working agent continues afterwards", async ({ page }) => {
  const pageErrors: Error[] = [];
  page.on("pageerror", (error) => pageErrors.push(error));
  await signIn(page, host);
  await addWorkspace(page, host.projectDir);
  const hostCodeChanged = page.locator(".banner.host-code-changed");

  await test.step("an edit to the UI shows after Cmd+R, and the host keeps running its code", async () => {
    editSource("web/i18n/en/shell.ts", `noConversation: "No conversation selected"`, `noConversation: "No conversation selected, edited"`);
    const primary = await primaryModifier(page);
    await expect(async () => {
      await page.keyboard.press(`${primary}+R`);
      await expect(page.getByRole("heading", { name: "No conversation selected, edited" })).toBeVisible({ timeout: 5_000 });
    }, "the watcher hears about the edit a moment after it is written").toPass({ timeout: 40_000 });
    await expect(hostCodeChanged).toHaveCount(0);
  });

  await test.step("an edit to the host's code offers a restart", async () => {
    appendFileSync(join(host.sourceDir, "host/main.ts"), "\n// edited by the e2e test\n");
    await expect(hostCodeChanged).toContainText("The host's code changed since it started.");
  });

  await startConversation(page);
  await turnOnYolo(page);
  await sendMessage(page, `RUN sh ${SLOW_SCRIPT}`);
  await expect(page.locator(".timeline").locator(".tool-in_progress").first()).toBeVisible({ timeout: 30_000 });
  const composer = page.locator(".composer textarea");
  await composer.fill("queued before the restart");
  await composer.press("Enter");
  await expect(page.locator(".queue .queued-text")).toHaveText(["queued before the restart"]);

  await test.step("Cmd+Shift+R stops the turn and restarts the host with the same command line, in the same process where it can re-execute", async () => {
    const pid = host.pid!;
    expect(isHostCommandLine(commandLineOf(pid))).toBe(true);
    await page.keyboard.press(`${await primaryModifier(page)}+Shift+R`);
    await expect.poll(() => host.log.match(/Mirador is running/g)?.length, { timeout: 60_000 }).toBe(2);
    if (restartKeepsThePid) expect(host.pid).toBe(pid);
    expect(isHostCommandLine(commandLineOf(host.pid!))).toBe(true);
    await expect(hostCodeChanged).toHaveCount(0, { timeout: 60_000 });
    await expect(page.locator(".timeline")).toContainText("Turn ended: cancelled", { timeout: 60_000 });
  });

  await test.step("the agent continues where it left off, then the queued message goes out", async () => {
    await expect(page.locator(".message.user", { hasText: "Continue where you left off." })).toBeVisible({ timeout: 60_000 });
    await expect(page.locator(".message.user").last()).toHaveText("queued before the restart", { timeout: 60_000 });
    await waitForTurnToEnd(page);
    await expect(page.locator(".message.agent").last()).toHaveText("Answered: queued before the restart");
    expect(api.answered).toEqual(expect.arrayContaining(["Continue where you left off.", "queued before the restart"]));
    expect(api.userMessages.get("Continue where you left off.")).toContain("<mirador-restart>");
    expect(api.userMessages.get("Continue where you left off.")).toContain(SLOW_SCRIPT);
    expect(api.userMessages.get("queued before the restart")).not.toContain("<mirador-restart>");
    await expect(page.locator(".timeline .notice-line", { hasText: "Turn ended:" })).toHaveText(["Turn ended: cancelled"]);
    await expect(page.locator(".timeline .error-line")).toHaveCount(0);
    await expect(page.locator(".timeline")).not.toContainText("Could not resume");
    expect(pageErrors).toEqual([]);
    expect(host.log).not.toContain("page error:");
  });
});

const QUEUED_MESSAGE = "queued before the outside restart";

test("a host stopped from outside, like the tray's Restart, keeps the queued messages and sends them once it is back", async ({ page }) => {
  await signIn(page, host);
  await startConversation(page);
  await turnOnYolo(page);
  await sendMessage(page, `RUN sh ${SLOW_SCRIPT}`);
  await expect(page.locator(".timeline").locator(".tool-in_progress").first()).toBeVisible({ timeout: 30_000 });
  const composer = page.locator(".composer textarea");
  await composer.fill(QUEUED_MESSAGE);
  await composer.press("Enter");
  await expect(page.locator(".queue .queued-text")).toHaveText([QUEUED_MESSAGE]);

  await host.restart();
  await expect(page.locator(".message.user").last()).toHaveText(QUEUED_MESSAGE, { timeout: 60_000 });
  await expect(page.locator(".queue .queued-text")).toHaveCount(0);
  await waitForTurnToEnd(page);
  await expect(page.locator(".message.agent").last()).toHaveText(`Answered: ${QUEUED_MESSAGE}`);
  expect(api.userMessages.get(QUEUED_MESSAGE)).toContain("<mirador-restart>");
  expect(api.userMessages.get(QUEUED_MESSAGE)).toContain(SLOW_SCRIPT);
});

const QUESTION = "Which fix?";
const ANSWER = `My answer to your question "${QUESTION}": Patch`;

test("a turn waiting on a question when the host restarts keeps the question open, and its answer takes the turn on", async ({ page }) => {
  await signIn(page, host);
  await startConversation(page);
  await sendMessage(page, `CALL mcp__canvas__ask ${JSON.stringify({ question: QUESTION, options: [{ label: "Restart" }, { label: "Patch" }] })}`);
  const outcome = page.locator(".canvas-outcome:visible");
  await expect(outcome).toHaveText("needs your answer", { timeout: 60_000 });

  await test.step("the restart stops the turn, and Claude Code's failed call leaves the question open", async () => {
    const hostStarts = () => host.log.match(/Mirador is running/g)?.length ?? 0;
    const startsBefore = hostStarts();
    await page.keyboard.press(`${await primaryModifier(page)}+Shift+R`);
    await expect.poll(hostStarts, { timeout: 60_000 }).toBe(startsBefore + 1);
    await expect(page.locator(".timeline:visible")).toContainText("Turn ended: cancelled", { timeout: 60_000 });
    await expect(outcome).toHaveText("needs your answer");
  });

  await test.step("answering it is the message the agent goes on with, with no continue past it", async () => {
    await answerCanvasQuestion(page, "Patch");
    await expect(page.locator(".timeline:visible .message.user").last()).toHaveText(ANSWER, { timeout: 60_000 });
    await waitForTurnToEnd(page);
    await expect(page.locator(".timeline:visible .message.agent").last()).toHaveText(`Answered: ${ANSWER}`);
    expect(api.userMessages.get(ANSWER)).not.toContain("<mirador-restart>");
    await expect(page.locator(".timeline:visible .message.user", { hasText: "Continue where you left off." })).toHaveCount(0);
  });
});

test("a pull that changes the host's code leaves the page the running host goes with, until the host restarts", async ({ page }) => {
  await signIn(page, host);
  const workspacesHeading = (name: string) => page.getByRole("heading", { level: 1, name, exact: true });
  await expect(workspacesHeading("Workspaces")).toBeVisible();
  const hostStarts = () => host.log.match(/Mirador is running/g)?.length ?? 0;
  const startsBefore = hostStarts();

  await test.step("the pull writes the UI's files before the host's, and the page is not built from them", async () => {
    editSource("web/i18n/en/shell.ts", `workspaces: "Workspaces",`, `workspaces: "Workspaces, pulled",`);
    appendFileSync(join(host.sourceDir, "host/main.ts"), "\n// pulled by the e2e test\n");
    await expect(page.locator(".banner.host-code-changed")).toContainText("The host's code changed since it started.");
    await expect.poll(() => host.log, { timeout: 30_000 }).toContain("the page waits for the host to restart");
    await page.reload();
    await expect(workspacesHeading("Workspaces")).toBeVisible();
  });

  await test.step("the restarted host serves the page from the pulled code", async () => {
    await page.keyboard.press(`${await primaryModifier(page)}+Shift+R`);
    await expect.poll(hostStarts, { timeout: 60_000 }).toBe(startsBefore + 1);
    await expect(async () => {
      await page.reload();
      await expect(workspacesHeading("Workspaces, pulled")).toBeVisible({ timeout: 5_000 });
    }).toPass({ timeout: 60_000 });
  });
});
