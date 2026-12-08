import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { addWorkspace, openSettings, reloadFromRestartedHost, signIn, startConversation } from "./helpers.ts";
import { TestHost } from "./test-host.ts";

const host = new TestHost();

test.beforeAll(() => host.start());
test.afterAll(async () => {
  await host.stop();
  await host.cleanUp();
});

/** A first line with nowhere to break but anywhere, so wrapped it runs right up to the Copy button's corner. */
const LONG_URL = `https://elb.example.com/v2/loadbalancers/${"a1b2c3d4".repeat(30)}`;
const LONG_LOG_LINE = `2026-12-08T13:59:02.114Z INFO  lb-controller ${Array.from({ length: 30 }, (_, index) => `listener-${index}=created`).join(" ")}`;
const PLAIN_CODE = [LONG_URL, LONG_LOG_LINE, "done"].join("\n");
const TS_CODE = [
  `//${"e5f6a7b8".repeat(30)}`,
  `const loadBalancer = await elb.createLoadBalancer({ name: "lb-36083", subnets: [${Array.from({ length: 20 }, (_, index) => `"subnet-${index}"`).join(", ")}] });`,
  "console.log(loadBalancer.arn);",
].join("\n");
/** Chromium on Windows puts text on the clipboard with Windows line breaks, as pasting there expects. */
const asCopied = (code: string) => (process.platform === "win32" ? code.replaceAll("\n", "\r\n") : code);
const reply = ["The load balancer logs:", "", "```", PLAIN_CODE, "```", "", "And the call that made it:", "", "```ts", TS_CODE, "```"].join("\n");

const turn = [
  { type: "user-message", text: "show me the load balancer creation logs" },
  { type: "acp", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: reply } } },
  { type: "turn-end", stopReason: "end_turn" },
];

const clipboard = (page: Page) => page.evaluate(() => navigator.clipboard.readText());
const scrollsSideways = (pre: Locator) => pre.evaluate((element) => element.scrollWidth > element.clientWidth);

/** Where the drawn text of each of the block's first two lines ends, from the boxes of its characters. */
const firstLinesEnds = (pre: Locator) =>
  pre.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element.querySelector("code")!);
    const boxes = [...range.getClientRects()].filter((box) => box.width > 0);
    const firstTop = Math.min(...boxes.map((box) => box.top));
    const lineHeight = parseFloat(getComputedStyle(element).lineHeight);
    const endOfLine = (line: number) =>
      Math.max(...boxes.filter((box) => Math.round((box.top - firstTop) / lineHeight) === line).map((box) => box.right));
    return [endOfLine(0), endOfLine(1)];
  });

async function copySelectionOf(page: Page, element: Locator) {
  await page.evaluate(() => navigator.clipboard.writeText(""));
  await element.evaluate((node) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    const selection = getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
  });
  await page.keyboard.press("ControlOrMeta+KeyC");
  await expect.poll(() => clipboard(page)).not.toBe("");
  return (await clipboard(page)).replace(/\r?\n$/, "");
}

test("Wrap long lines in code blocks breaks a code block's long lines to fit, while Copy and a copied selection keep the lines as written", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await signIn(page, host);
  await addWorkspace(page, host.projectDir);
  const conversationId = await startConversation(page);
  await host.stop();
  execFileSync("bun", [join(import.meta.dirname, "seed-events.ts"), join(host.dataDir, "state.sqlite"), conversationId, JSON.stringify(turn)]);
  await host.start();
  await reloadFromRestartedHost(page);

  const blocks = [PLAIN_CODE, TS_CODE].map((code, index) => {
    const block = page.locator(".message.agent").first().locator(".copyable-code").nth(index);
    return { code, block, pre: block.locator("pre"), copy: block.locator(".code-copy") };
  });
  const [plain, highlighted] = blocks;
  const toggle = page.getByLabel("Wrap long lines in code blocks");
  await expect(plain.pre).toContainText("listener-29=created");
  await expect(highlighted.pre.locator(".token.keyword", { hasText: "const" })).toHaveCount(1);

  const heightsUnwrapped = await test.step("by default a long line scrolls sideways", async () => {
    expect(await page.evaluate(() => document.documentElement.dataset.codeWrap)).toBe("scroll");
    for (const { pre } of blocks) expect(await scrollsSideways(pre)).toBe(true);
    return Promise.all(blocks.map(async ({ pre }) => (await pre.boundingBox())!.height));
  });

  await test.step("switched on in Settings › Transcript, the lines break to fit the conversation, colored code too", async () => {
    await openSettings(page, "Transcript");
    await expect(toggle).not.toBeChecked();
    await toggle.check();
    await page.keyboard.press("Escape");
    for (const [index, { pre }] of blocks.entries()) {
      await expect.poll(() => scrollsSideways(pre)).toBe(false);
      const lineHeight = await pre.evaluate((element) => parseFloat(getComputedStyle(element).lineHeight));
      expect((await pre.boundingBox())!.height).toBeGreaterThan(heightsUnwrapped[index] + 2 * lineHeight);
    }
    await expect(highlighted.pre.locator(".token.keyword", { hasText: "const" })).toHaveCount(1);
  });

  await test.step("the first line ends before the Copy button, which would otherwise cover its end with no scrolling to uncover it", async () => {
    for (const { block, pre, copy } of blocks) {
      await block.hover();
      await expect(copy).toHaveCSS("opacity", "1");
      const button = (await copy.boundingBox())!;
      const [firstEnd, secondEnd] = await firstLinesEnds(pre);
      expect(firstEnd).toBeLessThanOrEqual(button.x);
      expect(button.x - firstEnd, "room reserved matches Copy/Copied rather than the longer error label").toBeLessThan(button.width);
      expect(secondEnd, "the next line, below the button, runs on under its column").toBeGreaterThan(button.x + button.width / 2);
    }
  });

  await test.step("Copy takes each block as the agent wrote it, without the breaks the display adds", async () => {
    for (const { code, block, copy } of blocks) {
      await page.evaluate(() => navigator.clipboard.writeText(""));
      await block.hover();
      await copy.click();
      await expect.poll(() => clipboard(page)).toBe(asCopied(code));
    }
  });

  await test.step("so does copying a selection of a block", async () => {
    for (const { code, pre } of blocks) expect(await copySelectionOf(page, pre.locator("code"))).toBe(asCopied(code));
  });

  await test.step("the choice outlasts a reload, and switched off the lines scroll again", async () => {
    await page.reload();
    await expect(plain.pre).toContainText("listener-29=created");
    expect(await scrollsSideways(plain.pre)).toBe(false);
    await openSettings(page, "Transcript");
    await expect(toggle).toBeChecked();
    await toggle.uncheck();
    await page.keyboard.press("Escape");
    await expect.poll(() => scrollsSideways(plain.pre)).toBe(true);
    await page.evaluate(() => navigator.clipboard.writeText(""));
    await plain.block.hover();
    await plain.copy.click();
    await expect.poll(() => clipboard(page)).toBe(asCopied(PLAIN_CODE));
  });
});

test("in a narrow window the setting's longer translations wrap within Settings rather than run past its edge", async ({ page }) => {
  await signIn(page, host);
  await page.evaluate(() => localStorage.setItem("mirador-language", "es"));
  await page.reload();
  await page.getByRole("button", { name: "Configuración…" }).click();
  const settings = page.getByRole("dialog");
  await settings.getByRole("tab", { name: "Transcripción" }).click();
  await page.setViewportSize({ width: 340, height: 700 });
  const pageArea = settings.locator(".settings-page");
  const label = settings.locator("label", { hasText: "Ajustar las líneas largas en los bloques de código" });
  await label.scrollIntoViewIfNeeded();
  await expect(label).toBeVisible();
  const labelBox = (await label.boundingBox())!;
  const areaRight = await pageArea.evaluate((area) => area.getBoundingClientRect().left + area.clientLeft + area.clientWidth);
  expect(labelBox.x + labelBox.width).toBeLessThanOrEqual(areaRight);
  const words = await label.evaluate((element) => [element.scrollWidth - element.clientWidth, element.getBoundingClientRect().height]);
  expect(words[0], "nothing of the label runs past its own box").toBeLessThanOrEqual(0);
  const checkbox = (await label.locator("input").boundingBox())!;
  expect(words[1], "the words take more than one line").toBeGreaterThan(checkbox.height * 2);
  expect(checkbox.width, "the checkbox keeps its size beside the wrapped words").toBeGreaterThan(10);
});
