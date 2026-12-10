import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { FakeClaudeApi, subscriptionEnvironment } from "./fake-claude-api.ts";
import { addWorkspace, createProfile, eventsInOrderOn, openProfiles, sendMessage, signIn, startConversation, waitForTurnToEnd, turnOnYolo, startInManualMode } from "./helpers.ts";
import { TestHost } from "./test-host.ts";

const host = new TestHost();
const api = new FakeClaudeApi();
const PROFILE = "fake claude";
const claudeConfigDir = join(host.root, "claude-config");
const SUBAGENT_COMMAND = "sleep 15; echo slept";
const STEERED = "How is it going?";
const WHILE_WAITING = "Anything I can do meanwhile?";
const WHILE_IN_FOREGROUND = "Can I ask you something meanwhile?";
const NO_BACKGROUND_TASKS_PROFILE = "no background tasks";
const NO_BACKGROUND_TASKS_SETTINGS_PROFILE = "no background tasks settings";
const settingsNoBackgroundDir = join(host.root, "claude-config-no-bg");
const SUBAGENTS_TASK = "Tell me what the repo holds.";
const WHILE_SUBAGENT_WRITES = "Is it done yet?";
const LONG_ENOUGH_TO_SCROLL = Array.from({ length: 30 }, (_, line) => `Detail ${line + 1} of what I want to know.`).join("\n\n");
const COMMAND_TO_APPROVE = "rm -rf scratch; sleep 1; echo removed";

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  api.limited = false;
  await api.start();
  mkdirSync(claudeConfigDir, { recursive: true });
  mkdirSync(settingsNoBackgroundDir, { recursive: true });
  writeFileSync(join(settingsNoBackgroundDir, "settings.json"), JSON.stringify({ env: { CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1" } }));
  await host.start();
});
test.afterAll(async () => {
  await host.stop();
  await host.cleanUp();
  api.stop();
});

test.afterEach(() => {
  api.subagentWhenNotified = null;
  api.answerEndedCommands();
});

/** A failure carries the Agent call's updates as the host stored them: whether Claude Code launched it in the background, and what it said of its subagent since. */
async function tellingTheStoredAgentUpdates(steps: () => Promise<void>) {
  try {
    await steps();
  } catch (error) {
    const stored = execFileSync("bun", [join(import.meta.dirname, "agent-tool-updates.ts"), join(host.dataDir, "state.sqlite")], { encoding: "utf8" });
    throw new Error(`${(error as Error).message}\nThe Agent call's updates as the host stored them: ${stored}`);
  }
}

test("while only a background subagent works, a message joins the turn and the agent answers it, and the subagent shows done once it ends, before its turn does", async ({ page }) => {
  const eventsInOrder = eventsInOrderOn(page);
  await signIn(page, host);
  await addWorkspace(page, host.projectDir);
  const dialog = await createProfile(page, PROFILE, `${subscriptionEnvironment(api)}\nCLAUDE_CONFIG_DIR=${claudeConfigDir}`);
  await startInManualMode(dialog);
  await dialog.getByRole("button", { name: "Close" }).click();
  await page.getByLabel("Agent", { exact: true }).selectOption({ label: `${PROFILE} · Claude Code` });
  await startConversation(page);
  await turnOnYolo(page);

  const card = page.locator(".timeline .tool.subagent");
  const command = card.locator(".subagent-work .shell", { hasText: "sleep 15" });
  const badge = page.locator(".chat-header .badge");
  const chip = page.locator(".chat-header .subagents-running");
  await tellingTheStoredAgentUpdates(async () => {
    await sendMessage(page, `SUBAGENT RUN ${SUBAGENT_COMMAND}`);
    await expect(card.locator(".subagent-facts")).toContainText("in the background", { timeout: 60_000 });
    await card.locator(":scope > summary").click();
    await expect(command).toHaveClass(/tool-in_progress/, { timeout: 60_000 });
    await expect(chip).toHaveText("◐ 1 subagent running");

    await test.step("a message joins the turn while the subagent's command runs, and the command runs on", async () => {
      const composer = page.locator(".composer textarea");
      await composer.fill(STEERED);
      await composer.press("Enter");
      await expect(page.locator(".timeline .message.agent", { hasText: `Answered: ${STEERED}` })).toBeVisible({ timeout: 10_000 });
      await expect(command, "the agent answered while the subagent's command still ran").toHaveClass(/tool-in_progress/);
      await expect(page.locator(".queue")).toHaveCount(0);
      await expect(badge, "claude-agent-acp holds the turn open for the subagent").toHaveText("running");
      await expect(command).toHaveClass(/tool-completed/, { timeout: 60_000 });
      await expect(command, "the command ran to its end, not moved to the background by the message").toContainText("slept");
    });

    await test.step("the subagent is done once it ends, while the turn still runs", async () => {
      await expect.poll(() => api.endedCommandsWaiting, { timeout: 30_000 }).toBe(1);
      await expect(card).toHaveClass(/subagent-done/);
      await expect(chip).toHaveCount(0);
      await expect(badge).toHaveText("running");
    });

    api.answerEndedCommands();
    await waitForTurnToEnd(page);
    await expect(card).toHaveClass(/subagent-done/);
    expect(eventsInOrder).toEqual([`SUBAGENT RUN ${SUBAGENT_COMMAND}`, STEERED, "turn-end"]);
  });
});

test("a message sent while a subagent works in the foreground joins the turn at once: the subagent goes on in the background, and the turn ends after it", async ({ page }) => {
  const eventsInOrder = eventsInOrderOn(page);
  await signIn(page, host);
  await page.goto(host.origin);
  await page.getByLabel("Agent", { exact: true }).selectOption({ label: `${PROFILE} · Claude Code` });
  await startConversation(page);
  await turnOnYolo(page);

  const card = page.locator(".timeline .tool.subagent");
  const facts = card.locator(".subagent-facts");
  const command = card.locator(".subagent-work .shell", { hasText: "sleep 15" });
  const badge = page.locator(".chat-header .badge");
  await tellingTheStoredAgentUpdates(async () => {
    await sendMessage(page, `FOREGROUND SUBAGENT RUN ${SUBAGENT_COMMAND}`);
    await card.locator(":scope > summary").click({ timeout: 60_000 });
    await expect(command).toHaveClass(/tool-in_progress/, { timeout: 60_000 });
    await expect(facts, "the agent waits for its subagent").not.toContainText("in the background");

    const composer = page.locator(".composer textarea");
    await composer.fill(WHILE_IN_FOREGROUND);
    await composer.press("Enter");
    await expect(page.locator(".timeline .message.agent", { hasText: WHILE_IN_FOREGROUND }), "Claude Code tells the agent the message came while it worked").toBeVisible({ timeout: 10_000 });
    await expect(page.locator(".queue")).toHaveCount(0);
    await expect(command, "the agent answered while the subagent's command still ran").toHaveClass(/tool-in_progress/);
    await expect(facts).toContainText("in the background");
    await expect(page.locator(".chat-header .subagents-running")).toHaveText("◐ 1 subagent running");
    await expect(badge, "claude-agent-acp holds the turn open for the subagent").toHaveText("running");

    await expect(command).toHaveClass(/tool-completed/, { timeout: 60_000 });
    await expect(command, "the command ran to its end").toContainText("slept");
    await expect.poll(() => api.endedCommandsWaiting, { timeout: 30_000 }).toBe(1);
    await expect(card).toHaveClass(/subagent-done/);
    await expect(badge).toHaveText("running");
    api.answerEndedCommands();
    await waitForTurnToEnd(page);
    expect(eventsInOrder).toEqual([`FOREGROUND SUBAGENT RUN ${SUBAGENT_COMMAND}`, WHILE_IN_FOREGROUND, "turn-end"]);
  });
});

test("with Claude Code's background tasks off, a message sent while a subagent works in the foreground waits for it rather than stopping it, and goes in once it has answered", async ({ page }) => {
  await signIn(page, host);
  await page.goto(host.origin);
  const dialog = await createProfile(page, NO_BACKGROUND_TASKS_PROFILE, `${subscriptionEnvironment(api)}\nCLAUDE_CONFIG_DIR=${claudeConfigDir}\nCLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1`);
  await startInManualMode(dialog);
  await dialog.getByRole("button", { name: "Close" }).click();
  await page.getByLabel("Agent", { exact: true }).selectOption({ label: `${NO_BACKGROUND_TASKS_PROFILE} · Claude Code` });
  await startConversation(page);
  await turnOnYolo(page);

  const card = page.locator(".timeline .tool.subagent");
  const queue = page.locator(".queue");
  await tellingTheStoredAgentUpdates(async () => {
    try {
      api.hold();
      await sendMessage(page, `FOREGROUND SUBAGENT ${SUBAGENTS_TASK}`);
      await expect.poll(() => api.held, { timeout: 60_000 }).toContain(`FOREGROUND SUBAGENT ${SUBAGENTS_TASK}`);
      api.answerHeld();
      api.hold();
      await expect.poll(() => api.held, { timeout: 60_000 }).toContain(SUBAGENTS_TASK);
      await expect(card).toHaveClass(/subagent-running/);

      const composer = page.locator(".composer textarea");
      await composer.fill(WHILE_SUBAGENT_WRITES);
      await composer.press("Enter");
      await expect(queue, "the message waits for the subagent").toContainText(WHILE_SUBAGENT_WRITES);
      await page.waitForTimeout(3_000);
      await expect(card, "a message steered in would have stopped the subagent within half a second").toHaveClass(/subagent-running/);
      await expect(queue).toContainText(WHILE_SUBAGENT_WRITES);
    } finally {
      api.answerHeld();
    }
    await expect(card).toHaveClass(/subagent-done/, { timeout: 30_000 });
    await expect(page.locator(".timeline .message.agent", { hasText: WHILE_SUBAGENT_WRITES })).toBeVisible({ timeout: 30_000 });
    await waitForTurnToEnd(page);
    await expect(queue).toHaveCount(0);
    await expect(card).toHaveClass(/subagent-done/);
  });
});

test("with Claude Code's background tasks turned off in settings.json, a message sent while a subagent works in the foreground also waits for it", async ({ page }) => {
  await signIn(page, host);
  await page.goto(host.origin);
  const dialog = await createProfile(page, NO_BACKGROUND_TASKS_SETTINGS_PROFILE, `${subscriptionEnvironment(api)}\nCLAUDE_CONFIG_DIR=${settingsNoBackgroundDir}`);
  await startInManualMode(dialog);
  await dialog.getByRole("button", { name: "Close" }).click();
  await page.getByLabel("Agent", { exact: true }).selectOption({ label: `${NO_BACKGROUND_TASKS_SETTINGS_PROFILE} · Claude Code` });
  await startConversation(page);
  await turnOnYolo(page);

  const card = page.locator(".timeline .tool.subagent");
  const queue = page.locator(".queue");
  await tellingTheStoredAgentUpdates(async () => {
    try {
      api.hold();
      await sendMessage(page, `FOREGROUND SUBAGENT ${SUBAGENTS_TASK}`);
      await expect.poll(() => api.held, { timeout: 60_000 }).toContain(`FOREGROUND SUBAGENT ${SUBAGENTS_TASK}`);
      api.answerHeld();
      api.hold();
      await expect.poll(() => api.held, { timeout: 60_000 }).toContain(SUBAGENTS_TASK);
      await expect(card).toHaveClass(/subagent-running/);

      const composer = page.locator(".composer textarea");
      await composer.fill(WHILE_SUBAGENT_WRITES);
      await composer.press("Enter");
      await expect(queue, "the message waits for the subagent").toContainText(WHILE_SUBAGENT_WRITES);
      await page.waitForTimeout(3_000);
      await expect(card, "a message steered in would have stopped the subagent within half a second").toHaveClass(/subagent-running/);
      await expect(queue).toContainText(WHILE_SUBAGENT_WRITES);
    } finally {
      api.answerHeld();
    }
    await expect(card).toHaveClass(/subagent-done/, { timeout: 30_000 });
    await expect(page.locator(".timeline .message.agent", { hasText: WHILE_SUBAGENT_WRITES })).toBeVisible({ timeout: 30_000 });
    await waitForTurnToEnd(page);
    await expect(queue).toHaveCount(0);
    await expect(card).toHaveClass(/subagent-done/);
  });
});

test("a message joins the turn also while a background subagent waits for permission, its request shows above the message box once scrolled away, and the subagent goes on once it gets it", async ({ page }) => {
  await signIn(page, host);
  await page.goto(host.origin);
  await page.getByLabel("Agent", { exact: true }).selectOption({ label: `${PROFILE} · Claude Code` });
  await startConversation(page);
  const permission = page.locator(".timeline .permission.pending");
  const card = page.locator(".timeline .tool.subagent");
  const command = card.locator(".subagent-work .shell", { hasText: "rm -rf scratch" });
  await sendMessage(page, `SUBAGENT RUN ${COMMAND_TO_APPROVE}`);
  await expect(permission).toBeVisible({ timeout: 60_000 });

  const dock = page.getByRole("status", { name: "Approvals waiting" });
  await expect(dock, "nothing above the message box while the request is in sight").toHaveCount(0);

  const composer = page.locator(".composer textarea");
  await composer.fill(`${WHILE_WAITING}\n\n${LONG_ENOUGH_TO_SCROLL}`);
  await composer.press("Enter");
  await expect(page.locator(".timeline .message.agent", { hasText: `Answered: ${WHILE_WAITING}` })).toBeVisible({ timeout: 10_000 });
  await expect(permission, "the subagent still waits for its answer").toBeVisible();

  await test.step("the request scrolled away shows above the message box, and leads back to it", async () => {
    await expect(permission).not.toBeInViewport();
    await expect(dock.getByRole("button")).toHaveCount(1);
    await expect(dock.locator(".approval-subject")).toHaveText(/^Permission needed: (Run )?rm -rf scratch; sleep 1; echo removed$/);
    await expect(dock.locator(".approval-facts")).toHaveText(/^asked by Scripted subagent · waiting \d+ s$/);
    await dock.getByRole("button").click();
    await expect(permission).toBeInViewport();
    await expect(dock).toHaveCount(0);
  });

  await permission.locator("button.option-allow_once").click();
  await card.locator(":scope > summary").click();
  await expect(command).toHaveClass(/tool-completed/, { timeout: 60_000 });
  await expect(command).toContainText("removed");
  await expect.poll(() => api.endedCommandsWaiting, { timeout: 30_000 }).toBe(1);
  api.answerEndedCommands();
  await waitForTurnToEnd(page);
});

test("a subagent Claude Code starts between your turns shows running while the conversation is idle and through your next turn, and done once it ends", async ({ page }) => {
  await signIn(page, host);
  await page.goto(host.origin);
  await page.getByLabel("Agent", { exact: true }).selectOption({ label: `${PROFILE} · Claude Code` });
  await startConversation(page);
  await turnOnYolo(page);

  const card = page.locator(".timeline .tool.subagent");
  const badge = page.locator(".chat-header .badge");
  const chip = page.locator(".chat-header .subagents-running");
  await tellingTheStoredAgentUpdates(async () => {
    api.subagentWhenNotified = "sleep 20; echo slept";
    await sendMessage(page, "BACKGROUND sleep 8; echo ready");
    await waitForTurnToEnd(page);

    await test.step("the subagent started by Claude Code's own turn shows running while nothing is asked of it", async () => {
      await expect(card).toHaveCount(1, { timeout: 60_000 });
      await expect(chip).toHaveText("◐ 1 subagent running");
      await expect(card).not.toHaveClass(/subagent-done/);
      await expect(badge).not.toHaveText("running");
    });

    await test.step("it still shows running through a short turn of the user's", async () => {
      await sendMessage(page, "?");
      await expect(page.locator(".timeline .message.agent", { hasText: "Answered: ?" })).toBeVisible({ timeout: 30_000 });
      await waitForTurnToEnd(page);
      await expect(card).not.toHaveClass(/subagent-done/);
      await expect(chip).toHaveText("◐ 1 subagent running");
    });

    await expect(card).toHaveClass(/subagent-done/, { timeout: 60_000 });
    await expect.poll(() => api.endedCommandsWaiting, { timeout: 30_000 }).toBe(1);
    api.answerEndedCommands();
  });
});

test("saving the profile restarts Claude Code, and a subagent it started between your turns shows stopped, not running, once the agent is restarted", async ({ page }) => {
  await signIn(page, host);
  await page.goto(host.origin);
  await page.getByLabel("Agent", { exact: true }).selectOption({ label: `${PROFILE} · Claude Code` });
  await startConversation(page);
  await turnOnYolo(page);

  const card = page.locator(".timeline .tool.subagent");
  const chip = page.locator(".chat-header .subagents-running");
  await tellingTheStoredAgentUpdates(async () => {
    api.subagentWhenNotified = "sleep 20; echo slept";
    await sendMessage(page, "BACKGROUND sleep 8; echo ready");
    await waitForTurnToEnd(page);
    await expect(card).toHaveCount(1, { timeout: 60_000 });
    await expect(chip).toHaveText("◐ 1 subagent running");

    const dialog = await openProfiles(page);
    await dialog.locator(".profile-list li", { hasText: PROFILE }).click();
    await dialog.getByRole("button", { name: "Edit environment" }).click();
    const field = dialog.getByLabel("Environment", { exact: true });
    await field.fill(`${await field.inputValue()}\nFAKE_RESTART_MARK=1`);
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(dialog.getByText("Saved")).toBeVisible();
    await dialog.getByRole("button", { name: "Close" }).click();

    await expect(chip, "the restart ends the subagent's task with the process").toHaveCount(0);
    await expect(card).toHaveClass(/subagent-stopped/);
    await expect(card).not.toHaveClass(/subagent-running/);
  });
});
