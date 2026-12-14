import { cpSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { SPENDING_PROFILE } from "../tests/fixtures/statusline-plugins/spend/host.ts";
import { contrastRatio } from "../web/readable-color.ts";
import { FakeClaudeApi, subscriptionEnvironment } from "./fake-claude-api.ts";
import { addWorkspace, chooseInSettings, conversationSettings, createProfile, sendMessage, signIn, signInWithWorkspace, startConversation, waitForTurnToEnd } from "./helpers.ts";
import { ScriptedModel, scriptedOpencodeEnvironment } from "./scripted-model.ts";
import { TestHost } from "./test-host.ts";

const host = new TestHost({ runsUserStatusLine: true });
const api = new FakeClaudeApi();
const model = new ScriptedModel();

/**
 * Claude settings of the test's own, whose statusline prints what Claude Code's JSON and the profile environment gave it.
 * The script's path is quoted: on Windows Git Bash runs the command, and reads a backslash as an escape.
 */
function claudeSettingsWithStatusline() {
  const configDir = join(host.root, "claude-config");
  mkdirSync(configDir, { recursive: true });
  const script = join(configDir, "statusline.ts");
  writeFileSync(
    script,
    [
      "const input = JSON.parse(await Bun.stdin.text());",
      "const used = input.context_window.used_percentage ?? 'none';",
      "const effort = input.effort?.level ?? 'none';",
      "console.log(`\\x1b[1;32mstatus\\x1b[0m effort ${effort} context ${used} ${process.env.STATUSLINE_MARKER} cols ${process.env.COLUMNS}`);",
    ].join("\n"),
  );
  writeFileSync(join(configDir, "settings.json"), JSON.stringify({ statusLine: { type: "command", command: `bun '${script}'` } }));
  return configDir;
}

const statuslineEnvironment = () => `CLAUDE_CONFIG_DIR=${claudeSettingsWithStatusline()}\nSTATUSLINE_MARKER=from-the-profile`;

async function startConversationOn(page: Page, profile: string, agent: string) {
  await page.getByLabel("Agent", { exact: true }).selectOption({ label: `${profile} · ${agent}` });
  return startConversation(page);
}

test.beforeAll(async () => {
  api.limited = false;
  cpSync(join(import.meta.dirname, "..", "tests", "fixtures", "statusline-plugins", "spend"), join(host.dataDir, "plugins", "spend"), { recursive: true });
  await Promise.all([api.start(), model.start()]);
  await host.start();
});
test.afterAll(async () => {
  await host.stop();
  await host.cleanUp();
  api.stop();
  model.stop();
});

test("in a Claude Code conversation, the statusline command from the profile's Claude settings replaces the built-in statusline, and the user can switch back", async ({ page }) => {
  await signIn(page, host);
  await addWorkspace(page, host.projectDir);
  const dialog = await createProfile(page, "statusline claude", `${subscriptionEnvironment(api)}\n${statuslineEnvironment()}`);
  await dialog.getByRole("button", { name: "Close" }).click();
  const first = await startConversationOn(page, "statusline claude", "Claude Code");

  const statusline = page.getByRole("region", { name: "Statusline" });
  const printed = statusline.locator(".statusline-terminal");
  await expect(printed).toHaveAttribute("aria-label", /context none from-the-profile cols \d+$/);

  await test.step("the strip follows the theme, and on the light one a colour made for dark terminals is darkened until it reads", async () => {
    const green = printed.getByText("status", { exact: true });
    const shown = async () => ({
      color: await green.evaluate((node) => getComputedStyle(node).color),
      background: await printed.evaluate((node) => getComputedStyle(node).backgroundColor),
    });
    const onLight = await shown();
    expect(onLight.background).toBe("rgb(243, 244, 246)");
    expect(contrastRatio(onLight.color, onLight.background)!).toBeGreaterThanOrEqual(4.5);

    await chooseInSettings(page, "Theme", "Dark");
    await expect(printed).toHaveCSS("background-color", "rgb(27, 28, 34)");
    await expect(green).toHaveCSS("color", "rgb(152, 195, 121)");
    await chooseInSettings(page, "Theme", "Light");
  });

  await sendMessage(page, "hello");
  await waitForTurnToEnd(page);
  await expect(printed).toHaveAttribute("aria-label", /context \d+ from-the-profile/);

  await test.step("the command gets the effort chosen in the conversation, and none while it is left on Default, as Claude Code sends none then", async () => {
    const effort = (await conversationSettings(page)).getByLabel("Effort", { exact: true });
    await effort.selectOption("high");
    await expect(printed).toHaveAttribute("aria-label", /effort high context/);
    await effort.selectOption("default");
    await expect(printed).toHaveAttribute("aria-label", /effort none context/);
    await effort.selectOption("low");
    await expect(printed).toHaveAttribute("aria-label", /effort low context/);
    await page.keyboard.press("Escape");
  });

  await expect(statusline.locator(".statusline-content").getByRole("button", { name: "Built-in" }), "beside the printed strip, not in it").toHaveCount(0);
  await statusline.getByRole("button", { name: "Built-in" }).click();
  await expect(printed).toHaveCount(0);
  await expect(statusline.locator(".context-meter")).toBeVisible();
  await expect(statusline.locator(".statusline-chips").getByRole("button", { name: "Your statusline" }), "the switch back is the bar's last item").toBeVisible();
  await page.reload();
  await expect(statusline.locator(".context-meter")).toBeVisible();
  await statusline.getByRole("button", { name: "Your statusline" }).click();
  await expect(printed).toHaveAttribute("aria-label", /context \d+ from-the-profile/);

  await test.step("coming back to a conversation shows its statusline at once, not the built-in one until the command has run again", async () => {
    await startConversation(page);
    await expect(printed).toHaveAttribute("aria-label", /context none from-the-profile/);
    await expect(statusline.locator(".statusline-chips")).toHaveCount(0);
    await page.evaluate(() => {
      const watched = window as unknown as { builtInShown: boolean };
      watched.builtInShown = false;
      new MutationObserver(() => {
        if (document.querySelector(".statusline-chips")) watched.builtInShown = true;
      }).observe(document.body, { childList: true, subtree: true });
    });
    await page.locator(`li[data-reorder-id="${first}"]`).click();
    await expect(printed).toHaveAttribute("aria-label", /context \d+ from-the-profile/);
    expect(await page.evaluate(() => (window as unknown as { builtInShown: boolean }).builtInShown)).toBe(false);
  });
});

test("a Claude Code conversation's statusline counts down its prompt cache, beside the command's output too, and says when it ran out", async ({ page }) => {
  api.cacheWritten = "ephemeral_1h_input_tokens";
  await page.clock.install();
  await signIn(page, host);
  const dialog = await createProfile(page, "cache claude", `${subscriptionEnvironment(api)}\n${statuslineEnvironment()}`);
  await dialog.getByRole("button", { name: "Close" }).click();
  await startConversationOn(page, "cache claude", "Claude Code");
  const statusline = page.getByRole("region", { name: "Statusline" });
  const cache = statusline.locator(".prompt-cache");
  await expect(statusline.locator(".statusline-terminal")).toBeVisible();
  await expect(cache, "nothing to count down before the first request").toHaveCount(0);

  await sendMessage(page, "hello");
  await waitForTurnToEnd(page);
  await expect(statusline.locator(".statusline-plugins .prompt-cache")).toHaveText(/^Cache (1h 0m|59m)$/);
  await expect(cache).toHaveAttribute("data-hint", /keeps this conversation so far for 1h after each request/);

  await test.step("where the command's output and the chips beside it don't fit one row, the chips move under the output rather than break its line, and the switch still closes the bar", async () => {
    const viewport = page.viewportSize()!;
    await page.setViewportSize({ width: 1280, height: viewport.height });
    const layout = () =>
      statusline.evaluate((strip) => {
        const box = (selector: string) => strip.querySelector(selector)!.getBoundingClientRect();
        const lineHeight = parseFloat(getComputedStyle(strip.querySelector(".statusline-terminal")!).lineHeight);
        return {
          printedLines: Math.round(box(".statusline-line").height / lineHeight),
          chipsUnderPrinted: box(".prompt-cache").top >= box(".statusline-terminal").bottom,
          switchClosesBar: Math.abs(box(":scope > .statusline-switch").right - strip.getBoundingClientRect().right) < 1,
        };
      });
    await expect.poll(layout).toEqual({ printedLines: 1, chipsUnderPrinted: true, switchClosesBar: true });
    await page.setViewportSize(viewport);
  });

  await statusline.getByRole("button", { name: "Built-in" }).click();
  await expect(statusline.locator(".statusline-chips .prompt-cache")).toHaveText(/^Cache (1h 0m|59m)$/);

  await page.clock.fastForward("00:20:00");
  await expect(cache).toHaveText(/^Cache (40m|39m)$/);
  await page.clock.fastForward("00:41:00");
  await expect(cache).toHaveText("Cache cold");
  await expect(cache).toHaveAttribute("data-hint", /^The prompt cache ran out/);
  await statusline.getByRole("button", { name: "Your statusline" }).click();
  api.cacheWritten = null;
});

/** The statusline's items whose box reaches past either of its edges, by class. */
const itemsPastTheEdge = (statusline: Locator) =>
  statusline.evaluate((strip) => {
    const { left, right } = strip.getBoundingClientRect();
    return [...strip.querySelectorAll(".chip, .plugin-chips, .plugin-chip, .statusline-switch, .statusline-terminal")]
      .filter((item) => item.getBoundingClientRect().left < left - 1 || item.getBoundingClientRect().right > right + 1)
      .map((item) => item.className);
  });

const linesOfChips = (strip: Locator) => strip.locator(".plugin-chip").evaluateAll((chips) => new Set(chips.map((chip) => Math.round(chip.getBoundingClientRect().top))).size);

test("a plugin's chips wider than the statusline stay inside it, beside the command's output and on the built-in bar alike, its strip wrapping where even it alone doesn't fit", async ({ page }) => {
  api.cacheWritten = "ephemeral_1h_input_tokens";
  await signIn(page, host);
  const dialog = await createProfile(page, SPENDING_PROFILE, `${subscriptionEnvironment(api)}\n${statuslineEnvironment()}`);
  await dialog.getByRole("button", { name: "Close" }).click();
  await startConversationOn(page, SPENDING_PROFILE, "Claude Code");
  const statusline = page.getByRole("region", { name: "Statusline" });
  const spend = statusline.getByRole("group", { name: "Spend" });
  await sendMessage(page, "hello");
  await waitForTurnToEnd(page);
  await expect(statusline.locator(".statusline-terminal")).toBeVisible();
  await expect(statusline.locator(".prompt-cache")).toBeVisible();
  await expect(spend.locator(".plugin-chip")).toHaveText(["Today $13.89", "Week $13.89", "Month $194.00", "Session $19.63"]);

  const staysInsideNarrowChatColumns = async () => {
    const viewport = page.viewportSize()!;
    await expect.poll(() => linesOfChips(spend), "the strip fits a wide chat column on one line").toBe(1);
    await page.setViewportSize({ width: 1280, height: viewport.height });
    await expect.poll(() => itemsPastTheEdge(statusline)).toEqual([]);
    await page.setViewportSize({ width: 1000, height: viewport.height });
    await expect.poll(() => itemsPastTheEdge(statusline)).toEqual([]);
    await expect.poll(() => linesOfChips(spend), "the strip alone is wider than the row here").toBeGreaterThan(1);
    await page.setViewportSize(viewport);
  };
  await test.step("beside the command's output", staysInsideNarrowChatColumns);
  await statusline.getByRole("button", { name: "Built-in" }).click();
  await test.step("on the built-in bar", staysInsideNarrowChatColumns);
  api.cacheWritten = null;
});

test("an opencode conversation keeps the built-in statusline, with its context once a turn ends, even where Claude settings name a statusline command", async ({ page }) => {
  await signIn(page, host);
  const dialog = await createProfile(page, "statusline opencode", `${scriptedOpencodeEnvironment(model, host.root)}\n${statuslineEnvironment()}`, "", "opencode");
  await dialog.getByRole("button", { name: "Close" }).click();
  await startConversationOn(page, "statusline opencode", "opencode");

  const statusline = page.getByRole("region", { name: "Statusline" });
  await expect(statusline.locator(".statusline-chips")).toBeVisible();
  await sendMessage(page, "hello");
  await waitForTurnToEnd(page);
  await expect(statusline.locator(".context-meter")).toContainText("/ 100k");
  await expect(statusline.locator(".statusline-single-row")).toBeVisible();
  await expect(statusline.locator(".profile-chip")).toContainText("statusline opencode");
  await expect(statusline.locator(".model-chip"), "model already shows in the header above").toHaveCount(0);
  await expect(statusline.locator(".statusline-terminal")).toHaveCount(0);
  await expect(statusline.getByRole("button", { name: "Your statusline" })).toHaveCount(0);
  await expect(statusline.getByRole("button", { name: "Built-in" })).toHaveCount(0);

  const viewport = page.viewportSize()!;
  await page.setViewportSize({ width: 390, height: viewport.height });
  const mobileBar = statusline.locator(".statusline-mobile-bar");
  await expect(mobileBar).toBeVisible();
  await mobileBar.click();
  const sheet = page.getByRole("dialog", { name: "Session status" });
  await expect(sheet).toBeVisible();
  await expect(sheet.locator(".model-chip")).toContainText("Scripted");
  await expect(sheet.locator(".profile-chip")).toContainText("statusline opencode");
  await expect(sheet.locator(".context-meter")).toContainText("/ 100k");
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  await page.setViewportSize(viewport);
});

test("a status line asked for just after its conversation was deleted brings no error", async ({ page }) => {
  await signIn(page, host);
  const deletedConversationId = crypto.randomUUID();
  const replies = await page.evaluate(async (conversationId) => {
    const socket = new WebSocket(`${location.origin.replace(/^http/, "ws")}/ws`);
    await new Promise((opened) => (socket.onopen = opened));
    const received: string[] = [];
    const answeredLater = new Promise((answered) => {
      socket.onmessage = ({ data }) => {
        const { type } = JSON.parse(data);
        received.push(type);
        if (type === "fs.completions") answered(null);
      };
    });
    socket.send(JSON.stringify({ type: "statusline.render", requestId: "status", conversationId, columns: 80, runCommand: false }));
    socket.send(JSON.stringify({ type: "fs.complete", requestId: "later", prefix: "/" }));
    await answeredLater;
    socket.close();
    return received;
  }, deletedConversationId);
  expect(replies).not.toContain("error");
});

test("subagent usage asked for just after its conversation was deleted brings no error", async ({ page }) => {
  await signIn(page, host);
  const deletedConversationId = crypto.randomUUID();
  const replies = await page.evaluate(async (conversationId) => {
    const socket = new WebSocket(`${location.origin.replace(/^http/, "ws")}/ws`);
    await new Promise((opened) => (socket.onopen = opened));
    const received: string[] = [];
    const answeredLater = new Promise((answered) => {
      socket.onmessage = ({ data }) => {
        const { type } = JSON.parse(data);
        received.push(type);
        if (type === "fs.completions") answered(null);
      };
    });
    socket.send(JSON.stringify({ type: "subagent-usage.get", requestId: "usage", conversationId, toolCallIds: ["toolu_1"] }));
    socket.send(JSON.stringify({ type: "fs.complete", requestId: "later", prefix: "/" }));
    await answeredLater;
    socket.close();
    return received;
  }, deletedConversationId);
  expect(replies).not.toContain("error");
});

test("when the user's statusline command fails, the built-in bar takes over with the warning mark beside the switch at its end", async ({ page }) => {
  const failingConfigDir = join(host.root, "claude-config-failing-statusline");
  mkdirSync(failingConfigDir, { recursive: true });
  writeFileSync(
    join(failingConfigDir, "settings.json"),
    JSON.stringify({ statusLine: { type: "command", command: `bun -e 'console.error("broken statusline"); process.exit(1)'` } }),
  );
  await signInWithWorkspace(page, host);
  const dialog = await createProfile(page, "broken statusline claude", `${subscriptionEnvironment(api)}\nCLAUDE_CONFIG_DIR=${failingConfigDir}`);
  await dialog.getByRole("button", { name: "Close" }).click();
  await startConversationOn(page, "broken statusline claude", "Claude Code");

  const statusline = page.getByRole("region", { name: "Statusline" });
  const chips = statusline.locator(".statusline-chips");
  const switchSlot = chips.locator(".statusline-switch");
  const warning = switchSlot.getByRole("img", { name: "Statusline command failed" });

  await expect(statusline.locator(".statusline-terminal")).toHaveCount(0);
  await expect(chips).toBeVisible();
  await expect(warning, "the warning sits with the switch inside the built-in bar").toBeVisible();
  await expect(warning).toHaveText("⚠");
  await expect(warning).toHaveAttribute("data-hint", /broken statusline/);
  await expect(switchSlot.getByRole("button", { name: "Built-in" })).toBeVisible();
  await expect(statusline.locator(":scope > .statusline-switch"), "not standing outside the built-in bar").toHaveCount(0);
  const lastInBar = await chips.evaluate((node) => {
    const switchEl = node.querySelector(".statusline-switch");
    return Boolean(switchEl && switchEl === switchEl.parentElement?.lastElementChild);
  });
  expect(lastInBar, "the switch + warning sits at the end of the built-in bar's closing group").toBe(true);

  await switchSlot.getByRole("button", { name: "Built-in" }).click();
  await expect(warning).toHaveCount(0);
  await expect(switchSlot.getByRole("button", { name: "Your statusline" })).toBeVisible();

  await switchSlot.getByRole("button", { name: "Your statusline" }).click();
  await expect(warning).toBeVisible();
});
