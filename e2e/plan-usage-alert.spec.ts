import { expect, test, type Page } from "@playwright/test";
import { FakeClaudeApi, subscriptionEnvironment } from "./fake-claude-api.ts";
import { addWorkspace, createProfile, reloadFromRestartedHost, sendMessage, signIn, startConversation, waitForTurnToEnd } from "./helpers.ts";
import { TestHost } from "./test-host.ts";

const host = new TestHost();
const api = new FakeClaudeApi();
const PROFILE = "subscription";
const HOUR = 60 * 60;
const ALERT_PREFIX = "Plan usage alert from Mirador:";

test.beforeAll(async () => {
  await api.start();
  await host.start();
});
test.afterAll(async () => {
  await host.stop();
  await host.cleanUp();
  api.stop();
});

function reportFiveHour(fraction: number) {
  const now = Math.floor(Date.now() / 1000);
  api.planUsage = { fiveHour: fraction, fiveHourResetsAt: now + 2 * HOUR, sevenDay: 0.1, sevenDayResetsAt: now + 3 * 24 * HOUR };
}

const open = (page: Page, conversationId: string) => page.evaluate((id) => void (location.hash = `#/c/${id}`), conversationId);

test("an agent's plan usage alert tells only its own conversation once any conversation of the profile reaches the percent, at once or with the next message, and survives a restart", async ({ page }) => {
  test.setTimeout(480_000);
  api.limited = false;
  reportFiveHour(0.3);
  await signIn(page, host);
  await addWorkspace(page, host.projectDir);
  const profiles = await createProfile(page, PROFILE, `${subscriptionEnvironment(api)}\nENABLE_TOOL_SEARCH=false`);
  await profiles.getByRole("button", { name: "Close" }).click();
  await page.getByLabel("Agent", { exact: true }).selectOption({ label: `${PROFILE} · Claude Code` });
  const conversationA = await startConversation(page);
  const alerts = page.getByRole("region", { name: "Plan usage alerts" });
  const timeline = page.locator(".timeline:visible");

  const conversationB = await test.step("both conversations of the profile have answered, so the readings are known", async () => {
    await sendMessage(page, "hello from A");
    await waitForTurnToEnd(page);
    const b = await startConversation(page);
    await sendMessage(page, "hello from B");
    await waitForTurnToEnd(page);
    // Claude Code reports the usage only when it changed, and claude-agent-acp passes on none before a session's first answer.
    reportFiveHour(0.31);
    await sendMessage(page, "again from B");
    await waitForTurnToEnd(page);
    await open(page, conversationA);
    await expect(page.locator(".chat-header:visible .badge")).toHaveText("idle");
    return b;
  });

  const pushFiveHourTo = async (fraction: number) => {
    await open(page, conversationB);
    reportFiveHour(fraction);
    await sendMessage(page, `now ${fraction}`);
    await waitForTurnToEnd(page);
    await open(page, conversationA);
  };
  const expectBHearsNothing = async () => {
    const requestsOfB = api.history.filter((messages) => messages.some((message) => message.includes("hello from B")));
    expect(requestsOfB.length).toBeGreaterThan(0);
    expect(requestsOfB.flat().join("\n")).not.toContain(ALERT_PREFIX);
    await open(page, conversationB);
    await expect(page.locator(".timeline:visible .message.user", { hasText: "hello from B" })).toBeVisible();
    await expect(page.locator(".timeline:visible").getByText(ALERT_PREFIX)).toHaveCount(0);
    await open(page, conversationA);
  };
  const askA = async (text: string) => {
    const before = api.callResults.length;
    await sendMessage(page, text);
    await waitForTurnToEnd(page);
    expect(api.callResults.length).toBe(before + 1);
    return api.callResults.at(-1)!;
  };

  await test.step("arming an alert shows it, with the agent's own words kept for when it fires", async () => {
    const result = await askA('CALL mcp__canvas__plan_usage_alert {"percent": 50, "whenIdle": "wake", "message": "WRAP-UP-A"}');
    expect(result).toContain("Armed");
    await expect(alerts.getByText("Tells the agent when the 5-hour limit reaches 50%")).toBeVisible();
    await expect(alerts.getByRole("button", { name: "Stop" })).toBeVisible();
  });

  await test.step("an alert at a percent the limit has already passed is refused", async () => {
    const result = await askA('CALL mcp__canvas__plan_usage_alert {"window": "sevenDay", "percent": 5}');
    expect(result).toContain("already at");
    await expect(alerts.getByText(/the weekly limit reaches/)).toHaveCount(0);
  });

  await test.step("another conversation's reading past the percent wakes the one that armed it, once", async () => {
    await pushFiveHourTo(0.55);
    await expect(timeline.getByText("The 5-hour limit reached 55%: the agent was told")).toBeVisible({ timeout: 120_000 });
    await expect(alerts).toHaveCount(0);
    await waitForTurnToEnd(page);
    const told = api.history.findLast((messages) => messages.some((message) => message.includes(ALERT_PREFIX)));
    expect(told?.join("\n")).toContain("WRAP-UP-A");
    await expect(timeline.locator(".message.user", { hasText: ALERT_PREFIX })).toHaveCount(1);
    await expectBHearsNothing();
  });

  await test.step("an alert for the next message waits while the conversation is idle, also across a host restart", async () => {
    const result = await askA('CALL mcp__canvas__plan_usage_alert {"percent": 60}');
    expect(result).toContain("Armed");
    await expect(alerts.getByText("Tells the agent when the 5-hour limit reaches 60%")).toBeVisible();
    const turnsBefore = await timeline.locator(".message.user").count();
    await pushFiveHourTo(0.65);
    await expect(timeline.getByText("The 5-hour limit reached 65%: the agent hears of it with the next message it gets").first()).toBeVisible({ timeout: 120_000 });
    await expect(alerts.getByText("The 5-hour limit reached 65%: the agent hears of it with the next message it gets")).toBeVisible();
    await expect(page.locator(".chat-header:visible .badge")).toHaveText("idle");
    await expect(timeline.locator(".message.user")).toHaveCount(turnsBefore);

    await host.restart();
    await reloadFromRestartedHost(page);
    await open(page, conversationA);
    await expect(alerts.getByText("The 5-hour limit reached 65%: the agent hears of it with the next message it gets")).toBeVisible({ timeout: 60_000 });
    await expectBHearsNothing();
  });

  await test.step("the next message carries the held alert", async () => {
    await sendMessage(page, "carry on");
    await waitForTurnToEnd(page);
    const carried = api.history.findLast((messages) => messages.some((message) => message.includes("carry on")));
    const text = carried?.join("\n") ?? "";
    expect(text).toContain(ALERT_PREFIX);
    expect(text).toContain("65%");
    await expect(alerts).toHaveCount(0);
  });

  await test.step("Stop takes an armed alert away and says so", async () => {
    const result = await askA('CALL mcp__canvas__plan_usage_alert {"percent": 90}');
    expect(result).toContain("Armed");
    await expect(alerts.getByText("Tells the agent when the 5-hour limit reaches 90%")).toBeVisible();
    await alerts.getByRole("button", { name: "Stop" }).click();
    await expect(timeline.getByText("Stopped the alert at 90% of the 5-hour limit")).toBeVisible();
    await expect(alerts).toHaveCount(0);
  });
});
