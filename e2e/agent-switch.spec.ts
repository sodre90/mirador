import { execFileSync } from "node:child_process";
import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { addWorkspace, clickWorkspaceButton, createProfile, sendMessage, signIn, signInWithWorkspace, startConversation, waitForTurnToEnd, conversationSettings } from "./helpers.ts";
import { forgetPiAcpSessionsUnder, piProgram, ScriptedModel, scriptedOpencodeEnvironment, scriptedPiEnvironment } from "./scripted-model.ts";
import { TestHost } from "./test-host.ts";

const host = new TestHost();
const model = new ScriptedModel();

test.beforeAll(async () => {
  mkdirSync(host.projectDir, { recursive: true });
  await model.start();
  await host.start();
});
test.afterAll(async () => {
  await host.stop();
  forgetPiAcpSessionsUnder(realpathSync(host.root));
  forgetPiAcpSessionsUnder(host.root);
  await host.cleanUp();
  model.stop();
});

test("an empty conversation moves to another agent's profile, and once it has begun offers those with the conversation as text", async ({ page }) => {
  await signIn(page, host);
  await addWorkspace(page, host.projectDir);
  const profiles = await createProfile(page, "Radiance", scriptedOpencodeEnvironment(model, host.root), "", "opencode");
  await profiles.getByRole("button", { name: "Close" }).click();
  await startConversation(page);
  const agent = page.locator(".chat-header:visible .conversation-settings-toggle");
  const profile = async () => (await conversationSettings(page)).getByLabel("Profile", { exact: true });
  await expect(agent).toHaveAttribute("data-agent", "Claude Code");

  await test.step("before the first message, an opencode profile can be picked, and the conversation runs on opencode from then on", async () => {
    await expect((await profile()).locator("optgroup")).toHaveAttribute("label", "Other agents");
    await expect((await profile()).locator("option", { hasText: "Radiance · opencode" })).toHaveJSProperty("disabled", false);
    await (await profile()).selectOption({ label: "Radiance · opencode" });
    await expect(agent).toHaveAttribute("data-agent", "opencode");
    await expect(page.locator(".timeline:visible")).toContainText("Now using opencode, with the profile “Radiance”");
    const composer = page.locator(".composer textarea");
    await composer.fill("/");
    await expect(page.getByRole("listbox", { name: "Slash commands" }).locator(".slash-command-name", { hasText: /^\/review$/ })).toBeVisible({ timeout: 60_000 });
    await composer.fill("");
    await sendMessage(page, "hello from opencode");
    await expect(page.locator(".message.agent:visible").last()).toContainText("hello from opencode");
    await waitForTurnToEnd(page);
  });

  await test.step("after a reload it still runs on opencode, and the Claude Code profile is offered with the conversation as text", async () => {
    await page.reload();
    await expect(agent).toHaveAttribute("data-agent", "opencode");
    await expect((await profile()).locator("option:checked")).toHaveText("Radiance");
    await expect((await profile()).locator("optgroup")).toHaveAttribute("label", "Other agents, given the conversation so far as text");
    await expect((await profile()).locator("option", { hasText: /^Claude Code$/ })).toHaveJSProperty("disabled", false);
  });
});

test("a begun conversation moves to another opencode profile in another session folder, which starts afresh and hears the conversation so far as text", async ({ page }) => {
  await signInWithWorkspace(page, host);
  const cedar = await createProfile(page, "Cedar", scriptedOpencodeEnvironment(model, join(host.root, "opencode-cedar")), "", "opencode");
  await cedar.getByRole("button", { name: "Close" }).click();
  const fern = await createProfile(page, "Fern", scriptedOpencodeEnvironment(model, join(host.root, "opencode-fern")), "", "opencode");
  await fern.getByRole("button", { name: "Close" }).click();
  await startConversation(page);
  const agent = page.locator(".chat-header:visible .conversation-settings-toggle");
  const profile = async () => (await conversationSettings(page)).getByLabel("Profile", { exact: true });
  await (await profile()).selectOption({ label: "Cedar · opencode" });
  await expect(agent).toHaveAttribute("data-agent", "opencode");
  await sendMessage(page, "remember the word heliotrope");
  await expect(page.locator(".message.agent:visible").last()).toContainText("Echo: remember the word heliotrope");
  await waitForTurnToEnd(page);

  await test.step("the same agent's other profile in another session folder starts a fresh session, and the timeline says it gets the conversation as text", async () => {
    await (await profile()).selectOption({ label: "Fern" });
    await expect(agent).toHaveAttribute("data-agent", "opencode");
    await expect(page.locator(".timeline:visible")).toContainText("Now using the profile “Fern”, in a fresh session that gets the conversation so far as text.");
  });

  await test.step("its first message holds the conversation on Cedar, while the timeline shows only what the user wrote", async () => {
    await sendMessage(page, "which word was it");
    await waitForTurnToEnd(page);
    const handovers = () => model.userMessagesInContext().filter((text) => text.includes("<mirador-handover>"));
    expect(handovers()).toHaveLength(1);
    expect(handovers()[0]).toContain("User: remember the word heliotrope\n\nAssistant: Echo: remember the word heliotrope");
    await expect(page.locator(".timeline:visible .message.user").last()).toHaveText("which word was it");
  });

  await test.step("the next message goes without the brief", async () => {
    await sendMessage(page, "thanks");
    await waitForTurnToEnd(page);
    const handovers = () => model.userMessagesInContext().filter((text) => text.includes("<mirador-handover>"));
    expect(handovers()).toHaveLength(1);
  });
});

/** A running opencode keeps its database open, which Windows won't let a test delete, so the sessions go from it instead. */
const forgetOpencodeSessions = (root: string) =>
  execFileSync("bun", [join(import.meta.dirname, "forget-opencode-sessions.ts"), join(root, "opencode-data", "opencode", "opencode.db")]);

test("a profile switch in the same session folder whose agent cannot resume starts a fresh session that gets the conversation so far as text", async ({ page }) => {
  await signInWithWorkspace(page, host);
  const root = join(host.root, "opencode-lost");
  const hickory = await createProfile(page, "Hickory", scriptedOpencodeEnvironment(model, root), "", "opencode");
  await hickory.getByRole("button", { name: "Close" }).click();
  const larch = await createProfile(page, "Larch", scriptedOpencodeEnvironment(model, root), "", "opencode");
  await larch.getByRole("button", { name: "Close" }).click();
  await startConversation(page);
  const agent = page.locator(".chat-header:visible .conversation-settings-toggle");
  const profile = async () => (await conversationSettings(page)).getByLabel("Profile", { exact: true });
  await (await profile()).selectOption({ label: "Hickory · opencode" });
  await sendMessage(page, "remember the word marigold");
  await expect(page.locator(".message.agent:visible").last()).toContainText("Echo: remember the word marigold");
  await waitForTurnToEnd(page);

  await test.step("the session is gone from the profile's store, so the switch starts fresh", async () => {
    forgetOpencodeSessions(root);
    await (await profile()).selectOption({ label: "Larch" });
    await expect(agent).toHaveAttribute("data-agent", "opencode");
    await expect(page.locator(".timeline:visible")).toContainText("Could not resume the previous agent session");
  });

  await test.step("its first message carries the conversation so far as text", async () => {
    await sendMessage(page, "which word was it");
    await waitForTurnToEnd(page);
    const handovers = () => model.userMessagesInContext().filter((text) => text.includes("<mirador-handover>"));
    expect(handovers()).toHaveLength(1);
    expect(handovers()[0]).toContain("previous session could not be reopened");
    expect(handovers()[0]).toContain("User: remember the word marigold\n\nAssistant: Echo: remember the word marigold");
    await expect(page.locator(".timeline:visible .message.user").last()).toHaveText("which word was it");
  });
});

test("a begun conversation moves to another agent, whose first message carries the conversation so far as text", async ({ page }) => {
  test.skip(piProgram() === null, "pi is not installed");
  await signInWithWorkspace(page, host);
  const opencodeProfiles = await createProfile(page, "Moss", scriptedOpencodeEnvironment(model, host.root), "", "opencode");
  await opencodeProfiles.getByRole("button", { name: "Close" }).click();
  const piProfiles = await createProfile(page, "Pebble", scriptedPiEnvironment(model, host.root), "", "pi");
  await piProfiles.getByRole("button", { name: "Close" }).click();
  await startConversation(page);
  const agent = page.locator(".chat-header:visible .conversation-settings-toggle");
  const profile = async () => (await conversationSettings(page)).getByLabel("Profile", { exact: true });
  await (await profile()).selectOption({ label: "Moss · opencode" });
  await expect(agent).toHaveAttribute("data-agent", "opencode");
  await sendMessage(page, "remember the word heliotrope");
  await expect(page.locator(".message.agent:visible").last()).toContainText("Echo: remember the word heliotrope");
  await waitForTurnToEnd(page);
  const handovers = () => model.userMessagesInContext().filter((text) => text.includes("<mirador-handover>"));
  const title = page.locator(".sidebar li.selected .conversation-title");
  await expect(title).toHaveText("remember the word heliotrope");

  await test.step("pi's profile moves it to pi, which the timeline says gets the conversation as text", async () => {
    await (await profile()).selectOption({ label: "Pebble · pi" });
    await expect(agent).toHaveAttribute("data-agent", "pi");
    await expect(page.locator(".timeline:visible")).toContainText("Now using pi, with the profile “Pebble”. It gets the conversation so far as text.");
  });

  await test.step("pi's first message holds the conversation on opencode, while the timeline shows only what the user wrote", async () => {
    await sendMessage(page, "which word was it");
    await waitForTurnToEnd(page);
    expect(handovers()).toHaveLength(1);
    expect(handovers()[0]).toContain("User: remember the word heliotrope\n\nAssistant: Echo: remember the word heliotrope");
    await expect(page.locator(".timeline:visible .message.user").last()).toHaveText("which word was it");
  });

  await test.step("the conversation keeps its title, rather than the one pi gives its session after the brief", async () => {
    await expect(title).toHaveText("remember the word heliotrope");
  });

  await test.step("the next message goes without it", async () => {
    await sendMessage(page, "thanks");
    await waitForTurnToEnd(page);
    expect(model.userMessagesInContext().at(-1)).toContain("thanks");
    expect(handovers()).toHaveLength(1);
    await expect(title).toHaveText("remember the word heliotrope");
  });

  await test.step("pi named its own session after the user's words, not the handover brief", async () => {
    await page.getByLabel("Agent", { exact: true }).selectOption({ label: "Pebble · pi" });
    await clickWorkspaceButton(page.locator(".workspace"), "Continue a session…");
    const sessions = page.getByRole("dialog", { name: "Continue a session" }).locator(".session-list");
    await expect(sessions).toContainText("which word was it", { timeout: 30_000 });
    await expect(sessions).not.toContainText("<mirador-handover>");
    await page.keyboard.press("Escape");
  });
});
