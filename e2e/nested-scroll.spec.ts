import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { addWorkspace, reloadFromRestartedHost, signIn, startConversation } from "./helpers.ts";
import { TestHost } from "./test-host.ts";

const host = new TestHost();

test.describe.configure({ mode: "serial" });

test.beforeAll(() => host.start());
test.afterAll(async () => {
  await host.stop();
  await host.cleanUp();
});

const MAC_WKWEBVIEW_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)";
const WIDE_LINE = `const result = computeDetailedValue(${Array.from({ length: 16 }, (_, i) => `parameter${i}`).join(", ")});`;
const TALL_SHELL_OUTPUT = Array.from({ length: 45 }, (_, i) => `line ${i + 1}: verified check output ${"detail ".repeat(6)}`).join("\n");

const turn = [
  { type: "user-message", text: "Show wide code, a wide table, and a tall shell log." },
  {
    type: "acp",
    update: {
      sessionUpdate: "tool_call",
      toolCallId: "shell-1",
      title: "Run checks",
      kind: "execute",
      status: "failed",
      rawInput: { command: "bun test", description: "Run checks" },
      content: [{ type: "content", content: { type: "text", text: `Exit code 1\n${TALL_SHELL_OUTPUT}` } }],
    },
  },
  {
    type: "acp",
    update: {
      sessionUpdate: "agent_message_chunk",
      content: {
        type: "text",
        text: `Here is the block:\n\n\`\`\`ts\n${WIDE_LINE}\n\`\`\`\n\n| Col 1 | Col 2 | Col 3 | Col 4 | Col 5 | Col 6 |\n|---|---|---|---|---|---|\n| long_cell_value_alpha_1 | long_cell_value_beta_2 | long_cell_value_gamma_3 | long_cell_value_delta_4 | long_cell_value_epsilon_5 | long_cell_value_zeta_6 |\n`,
      },
    },
  },
  { type: "turn-end", stopReason: "end_turn" },
];

test("in WebKit, nested timeline blocks stay overflow hidden until hovered and keep their scroll position when unhovered", async ({ browser }) => {
  const context = await browser.newContext({ userAgent: MAC_WKWEBVIEW_UA, viewport: { width: 960, height: 800 } });
  const page = await context.newPage();
  try {
    await signIn(page, host);
    await expect(page.locator("html")).toHaveAttribute("data-nested-scroll", "on-hover");
    await addWorkspace(page, host.projectDir);
    const conversationId = await startConversation(page);

    await host.stop();
    execFileSync("bun", [join(import.meta.dirname, "seed-events.ts"), join(host.dataDir, "state.sqlite"), conversationId, JSON.stringify(turn)]);
    await host.start();
    await reloadFromRestartedHost(page);

    // Move the pointer clear of timeline blocks first so nothing starts hovered.
    await page.mouse.move(5, 5);

    const code = page.locator(".timeline-entry .markdown pre");
    const table = page.locator(".timeline-entry .markdown table");
    const shellCard = page.locator(".timeline-entry details.shell");
    await expect(code).toBeVisible();
    await expect(table).toBeVisible();
    await shellCard.locator("summary").click();
    await shellCard.getByRole("button", { name: /more lines/ }).click();
    const shellOutput = shellCard.locator(".shell-output");
    await expect(shellOutput).toBeVisible();
    await page.mouse.move(5, 5);

    await expect(code).toHaveCSS("overflow-x", "hidden");
    await expect(code).toHaveCSS("overflow-y", "hidden");
    await expect(table).toHaveCSS("overflow-x", "hidden");
    await expect(shellOutput).toHaveCSS("overflow-y", "hidden");

    expect(await code.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
    expect(await table.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
    expect(await shellOutput.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);

    // Hovering enables scrolling, and moving the pointer off keeps the scroll offset while releasing overflow:auto.
    await code.hover();
    await expect(code).toHaveCSS("overflow-x", "auto");
    await code.evaluate((el) => {
      el.scrollLeft = 80;
    });
    await page.mouse.move(5, 5);
    await expect(code).toHaveCSS("overflow-x", "hidden");
    expect(await code.evaluate((el) => Math.round(el.scrollLeft))).toBe(80);

    await table.hover();
    await expect(table).toHaveCSS("overflow-x", "auto");
    await page.mouse.move(5, 5);
    await expect(table).toHaveCSS("overflow-x", "hidden");

    await shellOutput.hover();
    await expect(shellOutput).toHaveCSS("overflow-y", "auto");
    await shellOutput.evaluate((el) => {
      el.scrollTop = 120;
    });
    await page.mouse.move(5, 5);
    await expect(shellOutput).toHaveCSS("overflow-y", "hidden");
    expect(await shellOutput.evaluate((el) => Math.round(el.scrollTop))).toBe(120);
  } finally {
    await context.close();
  }
});

test("in non-WebKit browsers, nested timeline blocks keep overflow auto without hovering", async ({ page }) => {
  await signIn(page, host);
  await expect(page.locator("html")).not.toHaveAttribute("data-nested-scroll", "on-hover");
  await page.locator("li[data-reorder-id]").first().click();
  const code = page.locator(".timeline-entry .markdown pre");
  await expect(code).toBeVisible();
  await page.mouse.move(5, 5);
  await expect(code).toHaveCSS("overflow-x", "auto");
});
