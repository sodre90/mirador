import { expect, test, type Page } from "@playwright/test";
import { chmodSync, cpSync, existsSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { addWorkspace, answerCanvasQuestion, createProfile, lastAgentMessage, openSettings, sendMessage, signIn, startConversation, waitForTurnToEnd } from "./helpers.ts";
import { ScriptedModel, deepseekProgram, scriptedDeepseekEnvironment } from "./scripted-model.ts";
import { TestHost } from "./test-host.ts";

/** Short enough to outlast in a test, long enough for the user to answer in time when they do. */
const ASK_WAIT_MS = 10_000;
const dshExecutable = deepseekProgram();
const pathWithDsh = dshExecutable ? `${dirname(dshExecutable)}${delimiter}${process.env.PATH ?? ""}` : undefined;
const host = new TestHost({
  environment: {
    MIRADOR_DEEPSEEK_ASK_WAIT_MS: String(ASK_WAIT_MS),
    ...(pathWithDsh && { PATH: pathWithDsh }),
  },
});
const model = new ScriptedModel();
const PROFILE = "scripted DeepSeek";
const CANVAS_INSTRUCTIONS = "The user finds long terminal text and ASCII diagrams hard to read";
const CANVAS_USE_GUIDANCE = "Pages are much easier for the user to read than long terminal text";
const CANVAS_USE_LABEL = "Claude Code, pi, Codex, Copilot, Antigravity, Mistral Vibe and DeepSeek Harness use the canvas";
let page: Page;

test.describe.configure({ mode: "serial" });
test.skip(dshExecutable === null, "DeepSeek Harness e2e runs only where dsh is installed and runnable on Node 24+");
test.beforeAll(async ({ browser }) => {
  cpSync(join(import.meta.dirname, "..", "tests", "fixtures", "canvas-plugins", "board"), join(host.dataDir, "plugins", "board"), { recursive: true });
  await model.start();
  await host.start();
  page = await browser.newPage();
});
test.afterAll(async () => {
  await page.close();
  await host.stop();
  await host.cleanUp();
  model.stop();
});

test("a DeepSeek Harness conversation replies and shows a canvas page without asking permission", async () => {
  await signIn(page, host);
  await addWorkspace(page, host.projectDir);
  const dialog = await createProfile(page, PROFILE, scriptedDeepseekEnvironment(model, host.root), "", "DeepSeek Harness");
  await dialog.getByRole("button", { name: "Close" }).click();
  await page.getByLabel("Agent", { exact: true }).selectOption({ label: `${PROFILE} · DeepSeek Harness` });
  await startConversation(page, { withModels: false });
  await expect(page.locator(".chat-header:visible .conversation-settings-toggle")).toHaveAttribute("data-agent", "DeepSeek Harness");

  await sendMessage(page, "hello DeepSeek");
  await waitForTurnToEnd(page);
  await expect(lastAgentMessage(page)).toContainText("Echo: hello DeepSeek", { timeout: 60_000 });
  const systemPrompt = model.systemPromptInContext();
  expect(systemPrompt, "the canvas server's instructions reach the model in the system prompt").toContain(CANVAS_INSTRUCTIONS);
  expect(systemPrompt, "canvas use is Often by default").toContain(CANVAS_USE_GUIDANCE);

  await sendMessage(page, "SHOW Scripted page");
  await expect(page.frameLocator(".canvas-panel:visible .canvas-frame.show iframe").locator("h1")).toHaveText("Scripted page", { timeout: 60_000 });
  await waitForTurnToEnd(page);
  await expect(page.locator(".permission")).toHaveCount(0);
  await expect(page.locator(".timeline:visible .tool-title", { hasText: "canvas · show" })).toHaveCount(1);
});

test("a DeepSeek Harness canvas question waits for the user's answer, which comes back as the tool's result", async () => {
  await sendMessage(page, "ASK Pick a colour");
  await answerCanvasQuestion(page, "Red");
  await waitForTurnToEnd(page);
  await expect(lastAgentMessage(page)).toContainText("Tool result:", { timeout: 60_000 });
  await expect(lastAgentMessage(page)).toContainText("Red");
});

test("a DeepSeek Harness canvas question left unanswered past its MCP tool call limit is answered as the next message, also after a host restart", async () => {
  await sendMessage(page, "ASK Pick a late colour");
  await expect(lastAgentMessage(page)).toContainText("hasn't answered yet", { timeout: ASK_WAIT_MS + 60_000 });
  await waitForTurnToEnd(page);
  await expect(page.locator(".error-line")).toHaveCount(0);
  await host.restart();
  await expect(page.locator(".banner.connection")).toHaveCount(0, { timeout: 30_000 });
  await expect(page.locator(".canvas-outcome:visible")).toHaveText("needs your answer", { timeout: 30_000 });
  await answerCanvasQuestion(page, "Blue");
  await expect(lastAgentMessage(page)).toContainText('Echo: My answer to your question "Pick a late colour": Blue', { timeout: 60_000 });
});

test("a DeepSeek Harness shell command runs and returns its output", async () => {
  await sendMessage(page, "RUN echo e2e-dsh-$((6*7))");
  await waitForTurnToEnd(page);
  await expect(lastAgentMessage(page)).toContainText("Tool result:", { timeout: 60_000 });
  await expect(lastAgentMessage(page)).toContainText("e2e-dsh-42");
});

test("a canvas plugin's tool runs in a DeepSeek Harness conversation without asking permission", async () => {
  await sendMessage(page, 'CALL show_card {"title": "Plugin card", "text": "from the plugin"}');
  await expect(page.locator(".canvas-header:visible .canvas-title")).toHaveText("Plugin card", { timeout: 60_000 });
  await waitForTurnToEnd(page);
  await expect(page.locator(".permission:visible")).toHaveCount(0);
});

test("a DeepSeek Harness conversation continues after a host restart via session/resume", async () => {
  await startConversation(page, { withModels: false });
  await sendMessage(page, "remember the word zebrafish");
  await waitForTurnToEnd(page);
  await expect(lastAgentMessage(page)).toContainText("zebrafish", { timeout: 60_000 });

  await host.restart();
  await expect(page.locator(".banner.connection")).toHaveCount(0, { timeout: 30_000 });
  const before = model.requests.length;
  await sendMessage(page, "and what was the word");
  await waitForTurnToEnd(page);
  await expect(lastAgentMessage(page)).toContainText("and what was the word", { timeout: 60_000 });
  expect(JSON.stringify(model.requests.slice(before)), "the first turn is still in the model's context").toContain("zebrafish");
  await expect(page.locator(".error-line")).toHaveCount(0);
  await expect(page.locator(".message.user", { hasText: "remember the word zebrafish" })).toHaveCount(1);
  await expect(page.locator(".message.agent", { hasText: "Echo: remember the word zebrafish" })).toHaveCount(1);
});

test("a profile's DSH_PATH is the dsh that runs", async () => {
  test.skip(process.platform === "win32", "the stand-in is a shell script");
  const wrapper = join(host.root, "dsh-path-wrapper");
  const ran = join(host.root, "dsh-path-ran");
  writeFileSync(wrapper, `#!/bin/sh\ntouch "${ran}"\nexec "${dshExecutable}" "$@"\n`);
  chmodSync(wrapper, 0o755);
  const name = "DeepSeek by path";
  const dialog = await createProfile(page, name, `${scriptedDeepseekEnvironment(model, host.root)}\nDSH_PATH=${wrapper}`, "", "DeepSeek Harness");
  await dialog.getByRole("button", { name: "Close" }).click();
  await page.getByLabel("Agent", { exact: true }).selectOption({ label: `${name} · DeepSeek Harness` });
  await startConversation(page, { withModels: false });
  await sendMessage(page, "hello by path");
  await waitForTurnToEnd(page);
  await expect(lastAgentMessage(page)).toContainText("Echo: hello by path", { timeout: 60_000 });
  expect(existsSync(ran)).toBe(true);
});

test("with the canvas used as needed, DeepSeek Harness hears the canvas instructions without the canvas use guidance", async () => {
  const settings = await openSettings(page, "Canvas");
  await settings.getByLabel(CANVAS_USE_LABEL).selectOption({ label: "As needed" });
  await settings.getByRole("button", { name: "Close" }).click();
  try {
    await page.getByLabel("Agent", { exact: true }).selectOption({ label: `${PROFILE} · DeepSeek Harness` });
    await startConversation(page, { withModels: false });
    await sendMessage(page, "hello as needed");
    await waitForTurnToEnd(page);
    await expect(lastAgentMessage(page)).toContainText("hello as needed", { timeout: 60_000 });
    const systemPrompt = model.systemPromptInContext();
    expect(systemPrompt).toContain(CANVAS_INSTRUCTIONS);
    expect(systemPrompt).not.toContain(CANVAS_USE_GUIDANCE);
  } finally {
    const again = await openSettings(page, "Canvas");
    await again.getByLabel(CANVAS_USE_LABEL).selectOption({ label: "Often" });
    await again.getByRole("button", { name: "Close" }).click();
  }
});
