import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { loadavg } from "node:os";
import { expect, test, type Frame, type FrameLocator, type Locator, type Page } from "@playwright/test";
import type { DesktopMenu, DesktopMenuMessage } from "../shared/desktop-menu.ts";
import type {} from "../web/desktop-bridge.ts";
import type { TestHost } from "./test-host.ts";

/** A path as the agent's Bash takes it: Git Bash reads a backslash as an escape, so on Windows the path is written with slashes. */
export const bashPath = (path: string) => path.replaceAll("\\", "/");

/** Presses on the item and moves to just inside the top or bottom edge of the target, leaving the button down. */
export async function dragOnto(page: Page, item: Locator, target: Locator, edge: "top" | "bottom") {
  const from = (await item.boundingBox())!;
  const to = (await target.boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width / 2, edge === "top" ? to.y + 3 : to.y + to.height - 3, { steps: 10 });
}

/** Listens to the host the way the desktop app does, printing a line per event; it ends with this process, as its stdin closes. */
export const startDesktopNotifier = (origin: string, token: string, builtFromCode?: string) =>
  spawn("bun", ["e2e/desktop-notifier.ts", origin, token, ...(builtFromCode === undefined ? [] : [builtFromCode])], { stdio: ["pipe", "pipe", "inherit"] });

async function canvasRequest(host: TestHost, conversationId: string, method: string, params: Record<string, unknown>) {
  const response = await fetch(`${host.origin}/mcp/${conversationId}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${host.canvasTokenOf(conversationId)}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2025-11-25",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const body = await response.text();
  const payload = body
    .split("\n")
    .find((line) => line.startsWith("data: "))
    ?.slice("data: ".length);
  return JSON.parse(payload ?? body);
}

export async function callCanvasTool(host: TestHost, conversationId: string, name: string, args: Record<string, unknown>) {
  const message = await canvasRequest(host, conversationId, "tools/call", { name, arguments: args });
  return message.result.content[0].text as string;
}

/** The tools the canvas server lists for the conversation's agent, by name. */
export async function canvasToolNames(host: TestHost, conversationId: string) {
  const message = await canvasRequest(host, conversationId, "tools/list", {});
  return (message.result.tools as { name: string }[]).map(({ name }) => name);
}

/** Waits for the page to paint twice, e.g. after an overlay covers a sandboxed iframe in its own process. */
export async function untilPagePainted(page: Page) {
  await page.evaluate(() => new Promise((painted) => requestAnimationFrame(() => requestAnimationFrame(painted))));
}

/**
 * Waits for a canvas frame and the page around it to paint twice. The sandboxed frame runs in a process of its own, and
 * the browser sends it a click by what it last painted: a click right after its content first draws can go nowhere.
 */
export async function untilFramePainted(page: Page, iframe: Locator) {
  const twoFramesPainted = () => new Promise((painted) => requestAnimationFrame(() => requestAnimationFrame(painted)));
  const frame = await (await iframe.elementHandle())?.contentFrame();
  await frame?.evaluate(twoFramesPainted);
  await untilPagePainted(page);
}

export async function signIn(page: Page, host: TestHost, triesLeft = 8) {
  try {
    await page.goto(host.authUrl);
  } catch (error) {
    if (triesLeft === 1 || !RELOAD_CUT_SHORT.some((message) => String(error).includes(message))) throw error;
    test.info().annotations.push({ type: "sign-in cut short", description: "the page's own reload, on reaching the restarted host, cut the spec's short" });
    await new Promise((done) => setTimeout(done, RELOAD_RETRY_MS));
    return signIn(page, host, triesLeft - 1);
  }
  await expect(page.getByText("No conversation selected").or(page.getByRole("heading", { name: "Set up a profile to start" }))).toBeVisible();
}

/** How Chromium fails a reload another one cut short: as an aborted load, or with the page it ran on already replaced. */
const RELOAD_CUT_SHORT = ["net::ERR_ABORTED", "Not attached to an active page", "interrupted by another navigation"];
/** Pause between retries so Chromium finishes swapping the page's active target instead of exhausting every try in one swap. */
const RELOAD_RETRY_MS = 250;

/**
 * Loads the page again from a host the spec just restarted. The page also loads again by itself once it reaches a
 * restarted host, which may serve newer code, and that cuts a reload in flight short, at times the next one too.
 */
export async function reloadFromRestartedHost(page: Page, triesLeft = 8) {
  try {
    await page.reload();
  } catch (error) {
    if (triesLeft === 1 || !RELOAD_CUT_SHORT.some((message) => String(error).includes(message))) throw error;
    test.info().annotations.push({ type: "reload cut short", description: "the page's own reload, on reaching the restarted host, cut the spec's short" });
    await new Promise((done) => setTimeout(done, RELOAD_RETRY_MS));
    await reloadFromRestartedHost(page, triesLeft - 1);
  }
}

export async function addWorkspace(page: Page, directory: string, profile?: string) {
  await page.getByRole("button", { name: "+ Add a project directory" }).click();
  await enterWorkspaceDirectory(page, directory, profile);
}

/**
 * Signs in and adds the host's project folder, unless a test before on the same host added it. A test that failed
 * leaves the next on a fresh host, so a spec's tests can't count on the one that added it.
 */
export async function signInWithWorkspace(page: Page, host: TestHost) {
  await signIn(page, host);
  const [newConversation, addProject] = [page.getByRole("button", { name: "+ New conversation" }), page.getByRole("button", { name: "+ Add a project directory" })];
  await expect(newConversation.or(addProject)).toBeVisible();
  if (await addProject.isVisible()) await addWorkspace(page, host.projectDir);
}

async function enterWorkspaceDirectory(page: Page, directory: string, profile: string | undefined) {
  const input = page.getByLabel("Workspace directory");
  await input.fill(directory);
  await input.press("Enter");
  await pickProfileIfAsked(page, directory, profile);
  await expect(workspaceCard(page, directory)).toBeVisible();
}

/** With more than one profile, Enter on the folder asks which one its conversations start on: the one named, else the first. */
export async function pickProfileIfAsked(page: Page, directory: string, profile?: string) {
  const profiles = page.getByRole("listbox", { name: "Profile of the new workspace" });
  await expect(workspaceCard(page, directory).or(profiles).first()).toBeVisible();
  if (await profiles.isVisible()) {
    await (profile ? profiles.getByRole("option", { name: profile, exact: true }) : profiles.getByRole("option").first()).click();
  }
}

/** A Windows path's backslashes would start CSS escapes: in "C:\Users\…\AppData", \A is a line feed. */
const cssString = (text: string) => `"${text.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;

export const workspaceCard = (scope: Page | FrameLocator, directory: string) =>
  scope.locator(".workspace", { has: scope.locator(`.workspace-name[title=${cssString(directory)}]`) });

/** Opens a workspace card's "⋯" menu and clicks an entry such as "Continue a session…", "Where conversations work…" or "Sandbox…". */
export async function clickWorkspaceButton(card: Locator, name: string) {
  const menu = await openWorkspaceMenu(card);
  await menu.getByRole("menuitem", { name, exact: true }).click();
}

/** Opens a workspace card's "⋯" menu, re-hovering if a banner appearing above it in the sidebar shifts the card. */
export async function openWorkspaceMenu(card: Locator) {
  const page = card.page();
  const toggle = card.locator(":scope > header .workspace-menu-toggle");
  await expect(async () => {
    await card.locator(":scope > header").hover();
    await toggle.click({ timeout: 2_000 });
  }).toPass();
  const menu = page.getByRole("menu");
  await expect(menu).toBeVisible();
  return menu;
}

/** Remove is asked twice inside the workspace's "⋯" menu: the first click arms, the second confirms. */
export async function removeWorkspace(card: Locator) {
  const menu = await openWorkspaceMenu(card);
  await menu.getByRole("menuitem", { name: "Remove workspace", exact: true }).click();
  await menu.getByRole("menuitem", { name: "Confirm: Remove workspace" }).click();
}

/** With the sidebar's button, which shows whether or not there are workspaces already. */
export async function addWorkspaceFromSidebar(page: Page, directory: string, profile?: string) {
  await page.getByRole("button", { name: "Add workspace" }).click();
  await enterWorkspaceDirectory(page, directory, profile);
}

/** Settings opens at Appearance; another page is chosen from its list on the left. */
export async function openSettings(page: Page, pageName = "Appearance") {
  await page.getByRole("button", { name: "Settings…" }).click();
  const settings = page.getByRole("dialog", { name: "Settings" });
  await settings.getByRole("tab", { name: pageName }).click();
  return settings;
}

/** Settings › Conversations: how many conversations each workspace lists before it folds the rest under More. */
export async function listConversationsPerWorkspace(page: Page, choice: "5" | "8" | "12" | "All") {
  const settings = await openSettings(page, "Conversations");
  await settings.locator("select.conversations-shown").selectOption({ label: choice });
  await settings.getByRole("button", { name: "Close" }).click();
}

/** The Plugins dialog, from the sidebar's Plugins… */
export async function openPlugins(page: Page) {
  await page.getByRole("button", { name: "Plugins…" }).click();
  return page.getByRole("dialog", { name: "Plugins" });
}

/** A plugin's tile in the Plugins dialog's Installed or Discover list. */
export const pluginTile = (plugins: Locator, section: "Installed" | "Discover", title: string) =>
  plugins.getByRole("list", { name: section, exact: true }).getByRole("listitem", { name: title, exact: true });

/** Opens an installed plugin's own view by clicking its tile, which starts nothing. */
export async function openPluginDetail(plugins: Locator, title: string) {
  await pluginTile(plugins, "Installed", title).getByRole("button", { name: title, exact: true }).click();
  return plugins.getByRole("region", { name: title });
}

type VoiceSectionName = "Voice on this Mac" | "When you speak" | "Translating and summing up" | "When the agent replies" | "Models on this Mac";

/** One of the sections of Settings → Voice; a change there saves at once and says so in the section. */
export const voiceSection = (settings: Locator, name: VoiceSectionName) => settings.getByRole("group", { name, exact: true });

/** Points a voice service at an OpenAI-style server of the user's own, whose typed fields save together with the section's Save. */
export async function useOwnVoiceServer(
  section: Locator,
  choice: "Speech recognition" | "Voice model" | "Read aloud",
  { url, model, apiKey = "", voice = "" }: { url: string; model: string; apiKey?: string; voice?: string },
) {
  await section.getByLabel(choice).selectOption({ label: "With a server of your own" });
  await section.getByLabel("Address").fill(url);
  await section.getByLabel("API key").fill(apiKey);
  await section.getByLabel("Model", { exact: true }).fill(model);
  if (voice) await section.getByLabel("Voice", { exact: true }).fill(voice);
  await section.getByRole("button", { name: "Save" }).click();
  await expect(section.getByRole("status")).toHaveText("Saved.");
}

/**
 * Presses Dictate, with a click unless `press` says another way, and waits until the box holds what the voice server heard.
 * When it doesn't, the error says where dictation stopped and what it went through, the problem it showed, how many
 * recordings reached the voice server and how busy the machine was: the release gate keeps only the error's text in its
 * bead, and this failure has come and gone with the machine rather than the code.
 */
export async function dictateInto(composer: Locator, expected: string, transcriptions: () => number, press = (dictate: Locator) => dictate.click()) {
  const before = transcriptions();
  const dictate = composer.getByRole("button", { name: "Dictate" });
  const phasesSoFar = await watchPhasesOf(dictate);
  await press(dictate);
  try {
    await expect(composer.locator("textarea")).toHaveValue(expected, { timeout: 30_000 });
  } catch (error) {
    throw new Error(`${await whyDictationStopped(composer.page(), dictate, transcriptions() - before, await phasesSoFar())}\n${(error as Error).message}`);
  }
}

type WatchedButton = HTMLElement & { phasesSeen?: string[] };

/** The phases the Dictate button goes through from now on, with when: whether it ever listened, for how long, and whether it left the page. */
async function watchPhasesOf(dictate: Locator) {
  const button = await dictate.elementHandle();
  await button?.evaluate((element: WatchedButton) => {
    const startedAt = performance.now();
    const phaseNow = () => element.className.match(/\bdictate-(\w+)/)?.[1] ?? "unknown";
    let phase = phaseNow();
    element.phasesSeen = [`${phase} at 0 ms`];
    new MutationObserver(() => {
      if (phaseNow() === phase) return;
      phase = phaseNow();
      element.phasesSeen!.push(`${phase} at ${Math.round(performance.now() - startedAt)} ms`);
    }).observe(element, { attributes: true, attributeFilter: ["class"] });
  });
  return async () =>
    (await button
      ?.evaluate((element: WatchedButton) => `${element.phasesSeen!.join(", ")}${element.isConnected ? "" : ", then the button left the page"}`)
      .catch(() => null)) ?? "unknown";
}

async function whyDictationStopped(page: Page, dictate: Locator, transcriptions: number, phasesSeen: string) {
  const phase = (await dictate.getAttribute("class", { timeout: 1_000 }).catch(() => null))?.match(/\bdictate-(\w+)/)?.[1] ?? "unknown";
  const status = await page.locator(".dictation-status:visible").first().textContent({ timeout: 1_000 }).catch(() => null);
  const problem = await page.locator(".composer-problem:visible").first().textContent({ timeout: 1_000 }).catch(() => null);
  return [
    `Dictation never filled in the box: it is ${phase} (${phasesSeen}), its status ${status === null ? "shows nothing" : `says "${status}"`},`,
    `its problem ${problem === null ? "shows nothing" : `says "${problem}"`},`,
    `and the voice server got ${transcriptions} transcription request${transcriptions === 1 ? "" : "s"} since the click.`,
    machineLoad(),
  ].join(" ");
}

/** Windows has no load average: Node gives it as 0. */
function machineLoad() {
  if (process.platform === "win32") return "The machine's load isn't known on Windows.";
  const [lastMinute, lastFiveMinutes] = loadavg();
  return `The machine's load: ${lastMinute!.toFixed(1)} over the last minute and ${lastFiveMinutes!.toFixed(1)} over five.`;
}

/** One of the pictures in a choice of Settings, e.g. Light under Theme. */
export async function chooseInSettings(page: Page, label: string, option: string, pageName = "Appearance") {
  const settings = await openSettings(page, pageName);
  await settings.getByRole("radiogroup", { name: label, exact: true }).getByRole("radio", { name: option }).click();
  await settings.getByRole("button", { name: "Close" }).click();
}

/** The open conversation's settings, opened from its bar unless they already are. */
export async function conversationSettings(page: Page) {
  const settings = page.getByRole("dialog", { name: "This conversation's settings" });
  if (!(await settings.isVisible())) await page.locator(".chat-header:visible .conversation-settings-toggle").click();
  await expect(settings).toBeVisible();
  return settings;
}

/** The choice a conversation's plugin menu follows from its profile, empty while the conversation has a choice of its own. */
export const choiceFromTheProfile = (menu: Locator) => menu.locator('optgroup[label="From the profile"] option:checked');

/** The choice a conversation made itself in a plugin menu, empty while it follows its profile. */
export const choiceOfThisConversation = (menu: Locator) => menu.locator('optgroup[label="This conversation only"] option:checked');

/** Picks a choice of the conversation's own in a plugin menu: its label can also be the one the profile gives, above it. */
export async function chooseForThisConversation(menu: Locator, label: string) {
  const exactly = new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`);
  const value = await menu.locator('optgroup[label="This conversation only"] > option').filter({ hasText: exactly }).getAttribute("value");
  if (value === null) throw new Error(`${label} isn't among the conversation's own choices`);
  await menu.selectOption({ value });
}

/** Goes back to the profile's choice through the menu itself, as the × beside an overridden menu does. */
export async function chooseFromTheProfile(menu: Locator) {
  const value = await menu.locator('optgroup[label="From the profile"] > option').getAttribute("value");
  await menu.selectOption({ value: value! });
}

/** A plugin's side panel inside the open conversation's settings, opened from its plugin row unless already open. */
export async function conversationPluginSettings(page: Page, pluginTitle: string) {
  const settings = await conversationSettings(page);
  const panel = settings.getByRole("region", { name: `${pluginTitle} settings` });
  if (!(await panel.isVisible())) {
    await settings.locator(".conversation-plugin-row", { has: page.locator(".conversation-plugin-title", { hasText: pluginTitle }) }).click();
    await expect(panel).toBeVisible();
  }
  return panel;
}

/** Turns YOLO on in the open conversation and closes its settings again, for the bar to show it. */
export async function turnOnYolo(page: Page) {
  const yolo = (await conversationSettings(page)).getByLabel("YOLO", { exact: true });
  await yolo.click();
  await expect(yolo).toBeChecked();
  await page.keyboard.press("Escape");
  await expect(page.locator(".chat-header:visible .yolo-on")).toBeVisible();
}

/** `withModels` false for an agent that offers no model choice, such as Copilot on a bring-your-own-key provider. */
export async function startConversation(page: Page, { withModels = true } = {}) {
  const previousUrl = page.url();
  await page.getByRole("button", { name: "+ New conversation" }).click();
  await expect(page).not.toHaveURL(previousUrl);
  await expect(page.locator(".chat-header:visible h2")).toHaveText("New conversation");
  // An agent's very first start on a loaded Windows runner was seen to take over a minute before it listed its models.
  if (withModels) await expect(page.locator(".chat-header:visible .settings-model")).toBeAttached({ timeout: process.platform === "win32" ? 120_000 : 60_000 });
  return page.url().match(/#\/c\/(.+)$/)![1]!;
}

/** The view of the code review plugin's review or tour on the canvas, in its frame. */
export const walkthroughView = (page: Page) => page.frameLocator(".canvas-panel:visible .canvas-body > .canvas-frame.plugin iframe");

/** `text` to match as it is in a regular expression, as a Windows path with its backslashes: Playwright's Node has no RegExp.escape. */
export const literally = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export const primaryModifier = async (page: Page) => ((await page.evaluate(() => navigator.userAgent.includes("Mac"))) ? "Meta" : "Control");

/**
 * Sends a message and waits until the host has it, in the timeline or the queue, so a turn it starts already shows as
 * running. At least one more: what the message sets off may add one of its own first, as a script's mirador message does.
 */
/**
 * Forks in the fork dialog that a fork button or menu entry opened: under the name it suggests or `name`, and with
 * `focus`, starting from the agent's summary kept to it.
 */
export async function confirmFork(page: Page, { name, focus }: { name?: string; focus?: string } = {}) {
  const dialog = page.getByRole("dialog", { name: /^(Fork conversation|Fork from here)$/ });
  await expect(dialog.getByLabel("Name")).toHaveValue(/^Fork: /);
  if (name !== undefined) await dialog.getByLabel("Name").fill(name);
  if (focus !== undefined) {
    await dialog.getByLabel("Start from a summary").check();
    await dialog.getByLabel("Focus").fill(focus);
  }
  await dialog.getByLabel("Name").press("Enter");
  await expect(dialog).toBeHidden();
}

export async function sendMessage(page: Page, text: string) {
  const composer = page.locator(".composer:visible textarea");
  await expect(composer).toBeEditable();
  await expect(page.locator(".composer:visible .send")).toBeVisible({ timeout: 120_000 });
  const taken = page.locator(".timeline:visible .message.user, .queue:visible .queued-text");
  const takenBefore = await taken.count();
  await composer.fill(text);
  await composer.press("Enter");
  await expect.poll(() => taken.count()).toBeGreaterThan(takenBefore);
}

/** A new conversation is starting while its agent session opens and shows no Send button, which `sendMessage` waits for: Enter sends. */
export async function sendWhileSessionOpens(page: Page, text: string) {
  await expect(page.locator(".chat-header:visible .badge")).toHaveText("starting");
  const composer = page.locator(".composer:visible textarea");
  await composer.fill(text);
  await composer.press("Enter");
  await expect(page.locator(".timeline:visible .message.user", { hasText: text })).toHaveCount(1);
}

/** The user messages and turn ends the page hears about, in the order they come. */
export function eventsInOrderOn(page: Page) {
  const events: string[] = [];
  page.on("websocket", (socket) =>
    socket.on("framereceived", ({ payload }) => {
      const event = JSON.parse(String(payload)).event?.event;
      if (event?.type === "turn-end") events.push("turn-end");
      if (event?.type === "user-message") events.push(event.text);
    }),
  );
  return events;
}

/** The agent session of the conversation the page last heard of starting one, as the host names it to the page. */
export function agentSessionIdOn(page: Page) {
  let sessionId: string | null = null;
  page.on("websocket", (socket) =>
    socket.on("framereceived", ({ payload }) => {
      const message = JSON.parse(String(payload));
      sessionId = message.type === "conversation.upserted" ? (message.conversation.acpSessionId ?? sessionId) : sessionId;
    }),
  );
  return () => sessionId;
}

/** Stops the running turn with Esc in the message box, which by default asks for a second press, so the two go back to back. */
export async function stopWithEsc(composer: Locator) {
  await composer.press("Escape");
  await composer.press("Escape");
}

/** `timeout` is set for a turn on a real model, which on a shared runner can take minutes. */
export async function waitForTurnToEnd(page: Page, timeout = 180_000) {
  try {
    await expect(page.locator(".chat-header:visible .badge")).toHaveText("idle", { timeout });
  } catch (error) {
    const timeline = await page
      .locator(".timeline:visible")
      .innerText()
      .then((text) => text.trim().replace(/\s+/g, " ").slice(-600))
      .catch(() => "");
    if (!timeline || !(error instanceof Error)) throw error;
    error.message = `${error.message}\n\nVisible timeline tail: ${timeline}`;
    throw error;
  }
}

export function lastAgentMessage(page: Page) {
  return page.locator(".timeline:visible .message.agent").last();
}

export async function openProfiles(page: Page) {
  await page.getByRole("button", { name: "Profiles…" }).click();
  return page.getByRole("dialog", { name: "Profiles" });
}

/** The profile editor's fields sit on tabs: Launch (name, colour, environment, pre-launch command), Defaults (model, mode, effort, questions, YOLO) and Plugins. */
export async function openProfileTab(profileEditor: Locator, tab: "Launch" | "Defaults" | "Plugins") {
  await profileEditor.getByRole("tab", { name: tab }).click();
}

/** A plugin's row on the profile editor's Plugins tab, opened to show its settings and tools. */
export async function openPluginRow(profileEditor: Locator, title: string) {
  const row = profileEditor.getByRole("group", { name: title, exact: true });
  const disclose = row.getByRole("button", { expanded: false });
  if (await disclose.isVisible()) await disclose.click();
  await expect(row.getByRole("button", { expanded: true })).toBeVisible();
  return row;
}

export async function createProfile(page: Page, name: string, environment: string, prelaunch = "", agent = "Claude Code") {
  const dialog = await openProfiles(page);
  await dialog.locator(".profile-list li", { hasText: "+ New profile" }).click();
  await openProfileTab(dialog, "Launch");
  await dialog.getByLabel("Profile name").fill(name);
  await dialog.getByLabel("Profile agent").selectOption({ label: agent });
  await dialog.getByLabel("Environment", { exact: true }).fill(environment);
  await dialog.getByLabel("Pre-launch command").fill(prelaunch);
  await dialog.getByRole("button", { name: "Create profile" }).click();
  await expect(dialog.locator(".profile-list li.selected")).toHaveText(`${name}${agent}`);
  return dialog;
}

/** Claude Code starts in Auto, which runs tools without asking, and refuses them where its safety check can't run. */
export async function startInManualMode(profileEditor: Locator) {
  await openProfileTab(profileEditor, "Defaults");
  await profileEditor.getByLabel("Profile mode", { exact: true }).selectOption("default", { timeout: 60_000 });
  await profileEditor.getByRole("button", { name: "Save" }).click();
  await expect(profileEditor.locator(".saved")).toHaveText("Saved");
}

export async function answerCanvasQuestion(page: Page, label: string) {
  const ask = page.locator(".ask");
  await ask.getByRole("radio", { name: label, exact: true }).check({ timeout: 240_000 });
  await ask.getByRole("button", { name: "Submit" }).click();
}

export const canvasMoreMenu = (page: Page) => page.getByRole("menu", { name: "More of the canvas bar" });

/** The ⋯ menu's find entry as it reads, with its keys at the end. */
export const findOnPageEntryText = async (page: Page) => `Find on this page${(await primaryModifier(page)) === "Meta" ? "⌘F" : "Ctrl+F"}`;

/** The canvas bar's ⋯ menu, which holds what is done with what the canvas shows: find, export, its own window and clear, and what a narrow bar folds. */
export async function openCanvasMore(page: Page) {
  await page.locator(".canvas-header:visible").getByRole("button", { name: "More" }).click();
  const menu = canvasMoreMenu(page);
  await expect(menu).toBeVisible();
  // The menu sits over a sandboxed iframe in its own process; let the page paint it before a click lands on it.
  await untilPagePainted(page);
  return menu;
}

export async function chooseFromCanvasMore(page: Page, entry: string) {
  const menu = await openCanvasMore(page);
  await menu.getByRole("menuitem", { name: entry, exact: true }).or(menu.getByRole("menuitemcheckbox", { name: entry, exact: true })).click();
}

export async function openCanvasHistory(page: Page) {
  const toggle = page.locator(".history-toggle:visible");
  if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
  return page.getByRole("list", { name: "Canvas history" });
}

export async function openFromCanvasHistory(page: Page, title: string) {
  const history = await openCanvasHistory(page);
  await history.locator(".history-entry", { hasText: title }).click();
}

/** What ⌘V does with a screenshot on the clipboard: a paste event that carries the image as a file. */
export async function pasteImage(target: Locator, { width, height, color = "#5b5bd6" }: { width: number; height: number; color?: string }) {
  await target.evaluate(
    async (element, image) => {
      const canvas = new OffscreenCanvas(image.width, image.height);
      const context = canvas.getContext("2d")!;
      context.fillStyle = image.color;
      context.fillRect(0, 0, image.width, image.height);
      const transfer = new DataTransfer();
      transfer.items.add(new File([await canvas.convertToBlob({ type: "image/png" })], "screenshot.png", { type: "image/png" }));
      element.dispatchEvent(new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true }));
    },
    { width, height, color },
  );
}

/** Pastes HTML on the element as the browser does when copying from a web page or an editor, with `text` as the plain version, by default the HTML's text. */
export async function pasteHtml(target: Locator, html: string, text?: string) {
  await target.evaluate(
    (element, { html, text }) => {
      const transfer = new DataTransfer();
      transfer.setData("text/html", html);
      transfer.setData("text/plain", text ?? new DOMParser().parseFromString(html, "text/html").body.textContent ?? "");
      element.dispatchEvent(new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true }));
    },
    { html, text },
  );
}

/** Pastes plain text on the element, as copying from a terminal does. */
export async function pasteText(target: Locator, text: string) {
  await target.evaluate((element, pasted) => {
    const transfer = new DataTransfer();
    transfer.setData("text/plain", pasted);
    element.dispatchEvent(new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true }));
  }, text);
}

/** Drops files on the element as the browser does from the Finder: a PNG for each name without text, else a text file of the type given. */
export async function dropFiles(target: Locator, files: { name: string; text?: string; type?: string }[]) {
  await target.evaluate(async (element, dropped) => {
    const transfer = new DataTransfer();
    for (const { name, text, type = "text/plain" } of dropped) {
      if (text === undefined) {
        const canvas = new OffscreenCanvas(40, 30);
        canvas.getContext("2d")!.fillRect(0, 0, 40, 30);
        transfer.items.add(new File([await canvas.convertToBlob({ type: "image/png" })], name, { type: "image/png" }));
      } else {
        transfer.items.add(new File([text], name, { type }));
      }
    }
    element.dispatchEvent(new DragEvent("drop", { dataTransfer: transfer, bubbles: true, cancelable: true }));
  }, files);
}

/** The match the find bar is on: its text, the entry it is in, and whether it shows in its conversation's view. */
export const currentMatch = (page: Page) =>
  page.evaluate(() => {
    const [range] = [...(CSS.highlights.get("find-current") ?? [])] as Range[];
    if (!range) return null;
    const entry = range.startContainer.parentElement!.closest(".timeline-entry")!;
    const view = entry.closest(".timeline")!.getBoundingClientRect();
    const match = range.getBoundingClientRect();
    return { text: range.toString(), entry: entry.textContent, inView: match.height > 0 && match.top >= view.top && match.bottom <= view.bottom };
  });

type WithKeptHighlights = Window & typeof globalThis & { keptHighlights?: (Highlight | undefined)[] };

/**
 * Keeps the named highlights of the document `body` is in, for `keptHighlightsWiped` to tell whether a later search
 * emptied them, or dropped them with their ranges still in, which the desktop app's WebKit leaves painted.
 */
export const keepHighlights = (body: Locator, names: string[]) =>
  body.evaluate((element, names) => {
    const view = (element.ownerDocument.defaultView ?? window) as WithKeptHighlights;
    view.keptHighlights = names.map((name) => view.CSS.highlights.get(name));
  }, names);

export const keptHighlightsWiped = (body: Locator) =>
  body.evaluate((element) => {
    const view = (element.ownerDocument.defaultView ?? window) as WithKeptHighlights;
    const kept = view.keptHighlights ?? [];
    return kept.length > 0 && kept.every((highlight) => highlight?.size === 0);
  });

interface RecordedNotification {
  title: string;
  body?: string;
  tag?: string;
  closed: boolean;
  onclick: (() => void) | null;
}

type WithRecordedNotifications = { recordedNotifications: RecordedNotification[] };

/** Stands in for the browser's notifications, already allowed, keeping each one shown. */
export async function allowNotifications(page: Page) {
  await page.addInitScript(() => {
    const recorded: unknown[] = [];
    class RecordingNotification {
      static permission = "granted";
      static requestPermission = async () => "granted";
      onclick = null;
      closed = false;
      body?: string;
      tag?: string;

      constructor(
        readonly title: string,
        options: NotificationOptions = {},
      ) {
        this.body = options.body;
        this.tag = options.tag;
        recorded.push(this);
      }

      close() {
        this.closed = true;
      }
    }
    Object.assign(window, { Notification: RecordingNotification, recordedNotifications: recorded });
  });
}

export const notificationsShown = (scope: Page | Frame) =>
  scope.evaluate(() => (window as unknown as WithRecordedNotifications).recordedNotifications.map(({ title, body, tag, closed }) => ({ title, body, tag, closed })));

/** Clicks the latest notification with this body, where other notifications may come after it. */
export const clickNotification = (page: Page, body: string) =>
  page.evaluate((body) => (window as unknown as WithRecordedNotifications).recordedNotifications.findLast((notification) => notification.body === body)!.onclick!(), body);

/** A file git checked out, as written: Git for Windows checks text files out with CRLF line ends. */
export const checkedOutText = (path: string) => readFileSync(path, "utf8").replaceAll("\r\n", "\n");

/** Stands in for Electrobun's page-to-app bridge (injected into the top window alone, not subframes), answering menu and nonce requests. */
export async function actAsDesktopApp(page: Page, menu: DesktopMenu) {
  await page.addInitScript((menu) => {
    if (window.parent !== window) return;
    const sent: DesktopMenuMessage[] = [];
    Object.assign(window, { sentToDesktopApp: sent });
    window.__electrobunSendToHost = (message) => {
      sent.push(message);
      if (message.type === "desktop-menu-request" && message.nonce === menu.nonce) setTimeout(() => window.dispatchEvent(new CustomEvent("mirador:desktop-menu", { detail: menu })));
      if (message.type === "desktop-nonce-request") setTimeout(() => window.dispatchEvent(new CustomEvent("mirador:desktop-nonce", { detail: menu.nonce })));
    };
  }, menu);
  return () => page.evaluate(() => (window as unknown as { sentToDesktopApp: DesktopMenuMessage[] }).sentToDesktopApp);
}

/** ⌘W as the macOS desktop app passes it to the page. */
export const pressCommandWInTheApp = (page: Page) => page.evaluate(() => window.dispatchEvent(new CustomEvent("mirador:desktop-close")));

/** What the macOS app's Settings… menu item, ⌘, runs in its window's page. */
export const pressCommandCommaInTheApp = (page: Page) => page.evaluate(() => window.dispatchEvent(new CustomEvent("mirador:desktop-settings")));

/** The paragraphs a "What does this mean?" marker in the scope, or the "?" beside the named setting, tells in its hover hint, which is put away again after. */
export async function whatItMeans(page: Page, scope: Locator, setting?: string) {
  await scope.getByRole("button", { name: setting ? `What does “${setting}” mean?` : "What does this mean?" }).hover();
  const hint = page.locator(".hint-bubble.long");
  await expect(hint).toBeVisible();
  const paragraphs = await hint.locator("p").allInnerTexts();
  await page.mouse.move(0, 0);
  await expect(hint).toBeHidden();
  return paragraphs;
}

/** A room's card in the sidebar, by its name alone. */
export const roomCard = (scope: Page | FrameLocator, name: string) =>
  scope.locator(".sidebar .rooms li.room-card").filter({ has: scope.locator(".room-card-name", { hasText: new RegExp(`^${literally(name)}$`) }) });

/** Opens the New room dialog from the Rooms section's "+", through its menu where the page offers joining a room too. */
export async function openNewRoom(scope: Page | FrameLocator) {
  const add = scope.locator(".sidebar .rooms > header button.workspace-new");
  const opensMenu = (await add.getAttribute("aria-haspopup")) === "menu";
  await add.click();
  if (opensMenu) await scope.getByRole("menuitem", { name: "New room" }).click();
  return scope.getByRole("dialog", { name: "New room" });
}

/** Makes a room with exactly these agents, each found by name in the agent search, and opens it. */
export async function createRoom(scope: Page | FrameLocator, name: string, agents: string[], { workspace, preset }: { workspace?: string; preset?: string } = {}) {
  const dialog = await openNewRoom(scope);
  await dialog.getByLabel("Room name").fill(name);
  const chosen = dialog.getByRole("list", { name: "Agents" }).getByRole("button", { name: /^Remove / });
  while ((await chosen.count()) > 0) await chosen.first().click();
  const search = dialog.getByRole("combobox", { name: "Find an agent" });
  for (const agent of agents) {
    await search.fill(agent);
    await search.press("Enter");
  }
  await expect(dialog.getByRole("list", { name: "Agents" }).locator(".room-agent-chip-name")).toHaveText(agents);
  if (workspace) await dialog.getByRole("combobox", { name: /^Workspace/ }).selectOption({ label: workspace });
  if (preset) {
    await dialog.getByText("More options").click();
    await dialog.getByLabel(preset).check();
  }
  await dialog.getByRole("button", { name: "Create room" }).click();
  await expect(scope.getByRole("heading", { name: `# ${name}` })).toBeVisible();
}

/** Opens the menu of the ⋯ a room's card shows while pointed at. */
export async function openRoomMenu(scope: Page | FrameLocator, room: string) {
  const card = roomCard(scope, room);
  await card.hover();
  await card.getByRole("button", { name: `More for ${room}` }).click();
  return scope.getByRole("menu", { name: `More for ${room}` });
}

/** Opens a room's settings from its card's menu, at a page of them when given. */
export async function openRoomSettings(scope: Page | FrameLocator, room: string, tab?: "General" | "People" | "Agents" | "Plugins" | "Permissions" | "Sandbox" | "Usage") {
  const menu = await openRoomMenu(scope, room);
  await menu.getByRole("menuitem", { name: "Room settings" }).click();
  const dialog = scope.getByRole("dialog", { name: "Room settings" });
  if (tab) await dialog.getByRole("tablist", { name: "Room settings" }).getByRole("tab", { name: tab, exact: true }).click();
  return dialog;
}

/** Opens an agent's own page from its row in a room's settings. */
export async function openRoomAgent(settings: Locator, agent: string) {
  await settings.getByRole("button", { name: `Settings of ${agent}` }).click();
  await expect(settings.getByRole("heading", { name: agent })).toBeVisible();
}

/** Names this machine as the machines that join it see it, in Settings → Devices. */
export async function nameMachine(page: Page, name: string) {
  const settings = await openSettings(page, "Devices");
  await settings.locator("input.machine-name").fill(name);
  await settings.locator("input.machine-name").press("Enter");
  await settings.getByRole("button", { name: "Close" }).click();
}

/** A host's address for the machines that join it: its own port and the one after for its canvas, as a proxy in front of it would give. */
export const reachedAtOwnPort = (port: number) => ({ MIRADOR_PUBLIC_ORIGIN: `http://127.0.0.1:${port}`, MIRADOR_PUBLIC_CANVAS_ORIGIN: `http://127.0.0.1:${port + 1}` });

/** Names the signed-in user in Settings, as the rooms they join call them. */
export async function nameOwnProfile(page: Page, name: string) {
  const settings = await openSettings(page);
  await settings.getByLabel("Name", { exact: true }).fill(name);
  await settings.getByLabel("Name", { exact: true }).press("Enter");
  await settings.getByRole("button", { name: "Close" }).click();
}

/** Makes an invite into the room from its bar, with the role, how many it lets in, when and for how long when given, and reads its one text under "Show invite". */
export async function inviteIntoRoom(
  page: Page,
  room: string,
  { role, howMany, theyComeIn, worksFor }: { role?: "Approver" | "Collaborator" | "Member" | "Guest"; howMany?: string; theyComeIn?: "After my OK" | "At once"; worksFor?: string } = {},
) {
  await roomCard(page, room).click();
  const dialog = await openInviteDialog(page, room);
  if (role) await dialog.getByRole("radio", { name: role }).check();
  if (howMany) await dialog.getByLabel("How many people").selectOption({ label: howMany });
  if (theyComeIn) await dialog.getByLabel("They come in").selectOption({ label: theyComeIn });
  if (worksFor) await dialog.getByLabel("The invite works for").selectOption({ label: worksFor });
  const text = await copiedInvite(dialog);
  await dialog.getByRole("button", { name: "Done" }).click();
  return text;
}

/** Opens the dialog that makes an invite into the room that is open, from the room's bar. */
export async function openInviteDialog(page: Page, room: string) {
  await page.locator(".room-header").getByRole("button", { name: "Invite someone" }).click();
  return page.getByRole("dialog", { name: `Invite to ${room}` });
}

/** Copies the invite dialog's invite and reads it under "Show invite", which a page that can't copy has opened already. */
export async function copiedInvite(dialog: Locator) {
  const miradorTab = dialog.getByRole("tab", { name: /^With Mirador/ });
  const copyButton = dialog.getByRole("button", { name: "Copy invite" });
  await expect(miradorTab.or(copyButton).first()).toBeVisible();
  // The dialog can sit over a sandboxed canvas or remote-machine iframe in its own process.
  await untilPagePainted(dialog.page());
  if ((await miradorTab.count()) > 0 && (await miradorTab.getAttribute("aria-selected")) !== "true") await miradorTab.click();
  await copyButton.click();
  await expect(dialog.getByText("They paste it in their Mirador under Rooms → Join a room.")).toBeVisible({ timeout: 60_000 });
  const show = dialog.getByRole("button", { name: "Show invite" });
  if ((await show.getAttribute("aria-expanded")) !== "true") await show.click();
  return dialog.getByRole("textbox", { name: "Invite" }).inputValue();
}

/** Joins someone else's room from the Rooms section's "+", with the invite they sent, by `name` where the joiner has none yet. */
export async function joinRoom(page: Page, invite: string, name?: string) {
  await page.locator(".sidebar .rooms > header button.workspace-new").click();
  await page.getByRole("menuitem", { name: "Join a room" }).click();
  const dialog = page.getByRole("dialog", { name: "Join a room" });
  await dialog.getByLabel("Paste the invite").fill(invite);
  if (name) await dialog.getByLabel("Your name").fill(name);
  await untilPagePainted(page);
  await dialog.getByRole("button", { name: "Join", exact: true }).click();
  return dialog;
}

/** The popover lies inside the window and everything in it inside its box, with nothing to scroll sideways to. */
export async function expectPopoverFits(popover: Locator) {
  await expect
    .poll(() =>
      popover.evaluate((element) => {
        const box = element.getBoundingClientRect();
        const sticksOut = (rect: DOMRect) => rect.left < box.left - 0.5 || rect.right > box.right + 0.5 || rect.top < box.top - 0.5 || rect.bottom > box.bottom + 0.5;
        const outside = [...element.querySelectorAll("*")].filter((each) => {
          const rect = each.getBoundingClientRect();
          return rect.width > 0 && rect.height > 0 && sticksOut(rect);
        });
        return {
          sideways: element.scrollWidth - element.clientWidth,
          scrolledBy: element.scrollLeft,
          outside: outside.map((each) => each.outerHTML.slice(0, 80)),
          inWindow: box.left >= 0 && box.top >= 0 && box.right <= window.innerWidth && box.bottom <= window.innerHeight,
        };
      }),
    )
    .toEqual({ sideways: 0, scrolledBy: 0, outside: [], inWindow: true });
}

/** Asks the fake agent for a canvas page that loads d3 from `canvasOrigin` and three through the import map, as agents are told to, and shows the versions it got. */
export const canvasPageLoadingLibrariesFrom = (canvasOrigin: string) =>
  `CANVAS show ${JSON.stringify({
    title: "Chart",
    html: `<p id="chart">no d3</p><p id="scene">no three</p><script src="${canvasOrigin}/d3.min.js"></script><script>document.getElementById("chart").textContent = "d3 " + d3.version</script><script type="module">import * as THREE from "three"; document.getElementById("scene").textContent = "three " + THREE.REVISION;</script>`,
  })}`;
