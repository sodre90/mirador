import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { addWorkspace, createProfile, lastAgentMessage, openCanvasHistory, sendMessage, signIn, startConversation, waitForTurnToEnd } from "./helpers.ts";
import { TestHost, writeBunProgram } from "./test-host.ts";

/**
 * Codex asks its questions as a form, and marks a field secret when the answer is one: a token, a password. A canvas
 * answer is kept with the conversation and shown in it, so a form with such a field used to be declined. It is asked
 * now, with a field that hides what is typed, and its answer goes back to the agent as the form's content while the
 * conversation keeps and shows only dots in its place.
 *
 * `opencode` here is the fake agent, asking the form Codex would with `ASK FORM`; it writes what the form came back
 * with to a file, and says nothing of it in its reply.
 */
const host = new TestHost({ fakePrograms: true });
const formAnswers = () => join(host.root, "form-answers");
const SECRET = "s3cret-token-4217";
const DOTS = "••••••";
const SECRET_FIELD = "Your answer, which goes to the agent and stays out of the conversation";

const secretField = (title: string) => ({ type: "string", title, _meta: { codex: { isOther: false, isSecret: true } } });

/** The files the host keeps that hold `text`, the database and its write-ahead log among them, read as bytes. */
function hostFilesHolding(text: string) {
  const files = readdirSync(host.dataDir, { recursive: true, encoding: "utf8", withFileTypes: true }).filter((entry) => entry.isFile());
  return files.filter((entry) => readFileSync(join(entry.parentPath, entry.name)).includes(text)).map((entry) => entry.name);
}

test.beforeAll(async () => {
  writeBunProgram(host.fakeProgramsDir, "opencode", join(import.meta.dirname, "fake-acp-agent.ts"), { FAKE_ACP_PROMPTS: join(host.root, "prompts"), FAKE_ACP_FORM_ANSWERS: formAnswers() });
  await host.start();
});
test.afterAll(async () => {
  await host.stop();
  await host.cleanUp();
});

test("a form's secret field is typed out of sight, reaches the agent, and is neither kept nor shown", async ({ page }) => {
  await signIn(page, host);
  await addWorkspace(page, host.projectDir);
  const saved = await createProfile(page, "asking", "", "", "opencode");
  await saved.getByRole("button", { name: "Close" }).click();
  await page.getByLabel("Agent", { exact: true }).selectOption({ label: "asking · opencode" });
  await startConversation(page, { withModels: false });
  const ask = page.locator(".ask:visible");

  await sendMessage(page, `ASK FORM ${JSON.stringify({ token: secretField("Your API token") })}`);

  await test.step("the question takes its answer in a field that hides it, and shows dots for what was typed", async () => {
    await expect(ask.getByRole("heading", { name: "Your API token" })).toBeVisible({ timeout: 60_000 });
    await expect(ask.getByLabel(SECRET_FIELD)).toHaveAttribute("type", "password");
    await expect(ask.getByPlaceholder("Optional note for the agent")).toHaveCount(0);
    await ask.getByLabel(SECRET_FIELD).fill(SECRET);
    await expect(ask.locator(".ask-selection")).toHaveText(`Your answer: ${DOTS}`);
    await expect(ask).not.toContainText(SECRET);
  });

  await test.step("the agent gets what was typed as the form's content", async () => {
    await ask.getByLabel(SECRET_FIELD).press("Enter");
    await waitForTurnToEnd(page);
    await expect(lastAgentMessage(page)).toContainText("Form: accept");
    expect(JSON.parse(readFileSync(formAnswers(), "utf8"))).toEqual({ action: "accept", content: { token: SECRET } });
  });

  await test.step("the conversation shows dots for the answer, also after a reload, and the host keeps it nowhere", async () => {
    await expect((await openCanvasHistory(page)).locator(".history-entry", { hasText: "Your API token" })).toContainText(DOTS);
    await page.reload();
    await expect((await openCanvasHistory(page)).locator(".history-entry", { hasText: "Your API token" })).toContainText(DOTS, { timeout: 60_000 });
    expect(await page.content()).not.toContain(SECRET);
    expect(hostFilesHolding("Your API token"), "the question itself is kept").not.toEqual([]);
    expect(hostFilesHolding(SECRET)).toEqual([]);
  });

  await test.step("a form of several questions keeps its other answers, and dots for the secret one", async () => {
    await startConversation(page, { withModels: false });
    const region = { type: "string", title: "Which region?", enum: ["eu", "us"] };
    await sendMessage(page, `ASK FORM ${JSON.stringify({ region, token: secretField("Your API token") })}`);
    await ask.getByRole("radio", { name: "eu", exact: true }).check({ timeout: 60_000 });
    await ask.getByRole("button", { name: "Next" }).click();
    await ask.getByLabel(SECRET_FIELD).fill(SECRET);
    await ask.getByRole("button", { name: "Next" }).click();
    await expect(ask.locator(".ask-review")).toContainText(`Your API token ${DOTS}`);
    await expect(ask).not.toContainText(SECRET);

    await ask.getByRole("button", { name: "Submit" }).click();
    await waitForTurnToEnd(page);
    expect(JSON.parse(readFileSync(formAnswers(), "utf8"))).toEqual({ action: "accept", content: { region: "eu", token: SECRET } });
    await expect((await openCanvasHistory(page)).locator(".history-entry", { hasText: "Which region?" })).toContainText(`eu · ${DOTS}`);
    expect(await page.content()).not.toContain(SECRET);
    expect(hostFilesHolding(SECRET)).toEqual([]);
  });
});
