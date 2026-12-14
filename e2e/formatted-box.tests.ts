import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { addWorkspace, createProfile, createRoom, dropFiles, openSettings, pasteHtml, pasteImage, pasteText, primaryModifier, signIn, waitForTurnToEnd } from "./helpers.ts";
import { TestHost, writeBunProgram } from "./test-host.ts";

const COMMANDS = [
  { name: "review", description: "Review the changes", input: null },
  { name: "compact", description: "Compact the context", input: { hint: "what to keep" } },
];

/** Keeps the page from drawing a frame, as a busy machine may, until releaseFrames: what waits for one runs late. */
const holdFrames = (page: Page) =>
  page.evaluate(() => {
    const held: FrameRequestCallback[] = [];
    const draw = window.requestAnimationFrame;
    Object.assign(window, {
      releaseHeldFrames: () => {
        window.requestAnimationFrame = draw;
        held.forEach((callback) => callback(performance.now()));
      },
    });
    window.requestAnimationFrame = (callback) => held.push(callback);
  });

const releaseFrames = (page: Page) => page.evaluate(() => (window as unknown as { releaseHeldFrames(): void }).releaseHeldFrames());

/** Pastes the text and presses Enter before the page has drawn it, as a fast hand on a busy machine may. */
const pasteAndPressEnterAtOnce = (target: Locator, text: string) =>
  target.evaluate(async (element, pasted) => {
    const transfer = new DataTransfer();
    transfer.setData("text/plain", pasted);
    element.dispatchEvent(new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true }));
    await Promise.resolve();
    element.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true, cancelable: true }));
  }, text);

/** The formatted message box's tests, run by one spec per browser: the desktop app is WebKit, where a contenteditable differs most. */
export function formattedBoxTests() {
  const host = new TestHost({ fakePrograms: true });
  const promptsFile = join(host.root, "prompts");

  test.describe.configure({ mode: "serial" });
  let page: Page;

  test.beforeAll(async ({ browser }) => {
    writeBunProgram(host.fakeProgramsDir, "opencode", join(import.meta.dirname, "fake-acp-agent.ts"), {
      FAKE_ACP_PROMPTS: promptsFile,
      FAKE_ACP_COMMANDS: JSON.stringify(COMMANDS),
    });
    writeFileSync(promptsFile, "");
    mkdirSync(join(host.projectDir, "src", "server"), { recursive: true });
    writeFileSync(join(host.projectDir, "src", "server", "routes.ts"), "");
    await host.start();
    page = await browser.newPage();
    await page.addInitScript(() => localStorage.setItem("mirador-message-box", "formatted"));
    await signIn(page, host);
    await addWorkspace(page, host.projectDir);
    const profiles = await createProfile(page, "formatted", "", "", "opencode");
    await profiles.getByRole("button", { name: "Close" }).click();
    await page.getByLabel("Agent", { exact: true }).selectOption({ label: "formatted · opencode" });
    await page.getByRole("button", { name: "+ New conversation" }).click();
  });
  test.afterAll(async () => {
    await page.close();
    await host.stop();
    await host.cleanUp();
  });

  const box = () => page.locator(".composer:visible .formatted-box");
  const promptsSoFar = () => readFileSync(promptsFile, "utf8");
  /** The box's text and selection as the composer reads them: the markdown the agent gets, with offsets into it. */
  const boxValue = (ofBox = box()) => ofBox.evaluate((element) => (element as unknown as HTMLTextAreaElement).value);
  /** The kind of marker drawn before each list item in the box: a number, a bullet, or none. */
  const markers = () =>
    box()
      .locator("li")
      .evaluateAll((items) =>
        items.map((item) => {
          const content = getComputedStyle(item, "::before").content;
          return content.includes("counter(") ? "number" : content === '"•"' ? "bullet" : "none";
        }),
      );
  const boxCaret = () => box().evaluate((element) => (element as unknown as HTMLTextAreaElement).selectionStart);
  /** Presses ↑, as a person would to get to the top, until the caret reads `start`: each press has to move it, a few presses at most. */
  async function pressUpTo(start: number) {
    for (let press = 0; press < 4 && (await boxCaret()) !== start; press++) {
      const before = await boxCaret();
      await page.keyboard.press("ArrowUp");
      await expect.poll(boxCaret).not.toBe(before);
    }
    await expect.poll(boxCaret).toBe(start);
  }
  /** Lexical keeps the format it gave the caret for 200 ms; this keeps it until the box lets go of it, as if every key that follows came at once. */
  const keepCaretFormatAsIfKeysCameAtOnce = () =>
    box().evaluate((element) => {
      const editor = (element as unknown as { __lexicalEditor: { _inputState: { collapsedSelectionFormat: { timeStamp: number } } } }).__lexicalEditor;
      editor._inputState.collapsedSelectionFormat.timeStamp = Infinity;
    });
  const boxSelected = () => box().evaluate((element) => {
    const { value, selectionStart, selectionEnd } = element as unknown as HTMLTextAreaElement;
    return value.slice(selectionStart, selectionEnd);
  });

  /** Sends what is in the box with the keys given, and expects the agent to get exactly `sent`, and the box to be empty after. */
  async function expectSent(sent: string, keys = "Enter") {
    const before = promptsSoFar().length;
    await box().press(keys);
    await expect.poll(() => promptsSoFar().slice(before)).toContain(sent);
    expect(promptsSoFar().slice(before)).not.toContain(`${sent}\n\n`);
    await waitForTurnToEnd(page);
    await expect(box()).toHaveText("");
    await expect(box().locator("li, blockquote, code, .box-code-block")).toHaveCount(0);
  }

  test("a pair formats as its closing marker is typed, its markers go, and the agent gets the markdown", async () => {
    await box().click();
    await page.keyboard.type("Say **bold** and *it* and ~~old~~ and `web/Chat.tsx` then more");
    await expect(box().locator(".box-bold")).toHaveText("bold");
    await expect(box().locator(".box-italic")).toHaveText("it");
    await expect(box().locator(".box-strike")).toHaveText("old");
    await expect(box().locator(".box-code")).toHaveText("web/Chat.tsx");
    await expect(box()).toHaveText("Say bold and it and old and web/Chat.tsx then more");
    await expectSent("Say **bold** and *it* and ~~old~~ and `web/Chat.tsx` then more");
  });

  test("globs, sums and names with stars stay as typed", async () => {
    await page.keyboard.type("src/**/*.ts and 2 * 3 * 4 and *args");
    await expect(box().locator(".box-bold, .box-italic")).toHaveCount(0);
    await expectSent("src/**/*.ts and 2 * 3 * 4 and *args");
  });

  test("the shortcuts format a selection", async () => {
    await page.keyboard.type("make this loud");
    for (let step = 0; step < 4; step++) await page.keyboard.press("Shift+ArrowLeft");
    await page.keyboard.press("ControlOrMeta+b");
    await expect(box().locator(".box-bold")).toHaveText("loud");
    await page.keyboard.press("End");
    await page.keyboard.press("ControlOrMeta+b");
    await page.keyboard.type(" and ");
    await page.keyboard.press("ControlOrMeta+e");
    await page.keyboard.type("ls");
    await expect(box().locator(".box-code")).toHaveText("ls");
    await expectSent("make this **loud** and `ls`");
  });

  test("→ at the end of inline code steps out of it, so what is typed next is plain", async () => {
    await page.keyboard.type("run ");
    await page.keyboard.press("ControlOrMeta+e");
    await page.keyboard.type("ls");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.type(" now, `pwd`");
    // Back into the code and out to its end, where code turns back on.
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.type(" then");
    await expect(box().locator(".box-code")).toHaveText(["ls", "pwd"]);
    await expectSent("run `ls` now, `pwd` then");

    // With text after inline code, Shift+→ still selects, a first → stays put to leave code, and a second → moves past the space.
    await page.keyboard.type("run `ls` now");
    for (let step = 0; step < " now".length + 1; step++) await page.keyboard.press("ArrowLeft");
    await expect.poll(boxCaret).toBe("run `l".length);
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Shift+ArrowRight");
    await expect.poll(() => page.evaluate(() => getSelection()?.toString())).toBe(" ");
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowLeft");
    await expect.poll(boxCaret).toBe("run `l".length);
    await page.keyboard.press("ArrowRight");
    await expect.poll(boxCaret).toBe("run `ls".length);
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.type("and ");
    await expectSent("run `ls` and now");

    // Inside a code block, → still moves on even after pasted inline <code> HTML.
    await page.keyboard.type("```");
    await pasteHtml(box(), '<code data-stringify-type="code">x()</code><span> z</span>', "x() z");
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.type("!");
    await expectSent("```\nx() !z\n```", "ControlOrMeta+Enter");
  });

  test("a caret brought back to the end of inline code from inside it writes code, however soon after the closing backtick", async () => {
    await page.keyboard.type("run `ls`");
    await keepCaretFormatAsIfKeysCameAtOnce();
    await page.keyboard.type(" now");
    for (let step = 0; step < " now".length + 1; step++) await page.keyboard.press("ArrowLeft");
    await expect.poll(boxCaret).toBe("run `l".length);
    await page.keyboard.press("ArrowRight");
    await expect.poll(boxCaret).toBe("run `ls".length);
    await page.keyboard.type("x");
    await expect(box().locator(".box-code")).toHaveText("lsx");
    await expectSent("run `lsx` now");
  });

  test("Shift+Enter starts a new line, and Enter sends", async () => {
    await page.keyboard.type("first");
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.type("second");
    await expectSent("first\nsecond");
  });

  test("- starts a list, where Enter adds an item and ⌘Enter sends", async () => {
    await page.keyboard.type("- one");
    await expect(box().locator("ul > li")).toHaveText(["one"]);
    await page.keyboard.press("Enter");
    await page.keyboard.type("two");
    await expect(box().locator("ul > li")).toHaveText(["one", "two"]);
    await expectSent("- one\n- two", "ControlOrMeta+Enter");
  });

  test("``` starts a code block, where Enter adds a line and ⌘Enter sends", async () => {
    await page.keyboard.type("```");
    await expect(box().locator(".box-code-block")).toHaveCount(1);
    await page.keyboard.type("ls -la");
    await page.keyboard.press("Enter");
    await page.keyboard.type("pwd");
    await expectSent("```\nls -la\npwd\n```", "ControlOrMeta+Enter");
  });

  test("> starts a quote, and Enter sends it", async () => {
    await page.keyboard.type("> quoted words");
    await expect(box().locator(".box-quote")).toHaveText("quoted words");
    await expectSent("> quoted words");
  });

  test("Settings switches between the boxes, and a draft carries over as the same markdown", async () => {
    const chooseBox = async (label: string) => {
      const settings = await openSettings(page, "Conversations");
      await settings.getByLabel("Box").selectOption({ label });
      await settings.getByRole("button", { name: "Close" }).click();
    };
    await page.keyboard.type("keep **this** draft");
    await chooseBox("Plain text");
    await expect(page.locator(".composer:visible textarea")).toHaveValue("keep **this** draft");
    await expect(box()).toHaveCount(0);
    await chooseBox("Formats as you type");
    await expect(box().locator(".box-bold")).toHaveText("this");
    await expectSent("keep **this** draft");
  });

  test("@ suggests paths, and the one picked goes in at the caret", async () => {
    await page.keyboard.type("look at **this** and @rout");
    const menu = page.getByRole("listbox", { name: "Paths" });
    await expect(menu.locator('[aria-selected="true"]')).toHaveText("src/server/routes.ts");
    await page.keyboard.press("Enter");
    await expect(menu).toBeHidden();
    await expect.poll(boxValue).toBe("look at **this** and @src/server/routes.ts ");
    await expect(box().locator(".box-bold")).toHaveText("this");
    await page.keyboard.type("now");
    await expectSent("look at **this** and @src/server/routes.ts now");
  });

  test("what is typed straight after a pick, while the page is slow to draw, goes on after the path", async () => {
    await page.keyboard.type("see @rout");
    await expect(page.getByRole("listbox", { name: "Paths" }).locator('[aria-selected="true"]')).toHaveText("src/server/routes.ts");
    await holdFrames(page);
    await page.keyboard.press("Enter");
    await page.keyboard.type("no");
    await releaseFrames(page);
    await page.keyboard.type("w");
    await expectSent("see @src/server/routes.ts now");
  });

  test("/ suggests the agent's commands: Enter writes out the one picked, and runs one typed in full", async () => {
    const menu = page.getByRole("listbox", { name: "Slash commands" });
    await page.keyboard.type("/rev");
    await expect(menu.locator('[aria-selected="true"] .slash-command-name')).toHaveText("/review");
    await page.keyboard.press("Enter");
    await expect.poll(boxValue).toBe("/review ");
    await expectSent("/review");
    await page.keyboard.type("/comp");
    await expect(menu.locator('[aria-selected="true"] .slash-command-name')).toHaveText("/compact");
    await page.keyboard.press("Enter");
    await expect.poll(boxValue).toBe("/compact ");
    await page.keyboard.type("the plan");
    await expectSent("/compact the plan");
  });

  test("⌘J puts a template in at the caret with its value to fill in selected", async () => {
    await page.keyboard.type("Please: ");
    await page.keyboard.press(`${await primaryModifier(page)}+KeyJ`);
    const finder = page.getByRole("dialog", { name: "Find a prompt template" });
    await finder.getByLabel("Find a template").fill("Deep PR");
    await finder.getByLabel("Find a template").press("Enter");
    await expect(finder).toHaveCount(0);
    await expect.poll(boxSelected).toBe("{{Pull request}}");
    await page.keyboard.type("the open pull request");
    await expect.poll(boxValue).toMatch(/^Please: Review the open pull request in depth,.*\n\nThen give me a summary/s);
    await expectSent("Please: Review the open pull request in depth, and check out the code");
  });

  test("↑ brings back the message sent before, formatted as it was", async () => {
    await page.keyboard.type("recall **this** one");
    await expectSent("recall **this** one");
    await page.keyboard.press("ArrowUp");
    await expect(box().locator(".box-bold")).toHaveText("this");
    await expect.poll(boxValue).toBe("recall **this** one");
    await expectSent("recall **this** one");
  });

  test("from the end of a message brought back ↑ steps on, and once the caret moves ↑ takes it to the start, past opening markers, then steps on", async () => {
    await page.keyboard.type("an older one");
    await expectSent("an older one");
    await page.keyboard.type("**first** line");
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.type("ends **bold**");
    const twoLines = await boxValue();
    expect(twoLines).toMatch(/^\*\*first\*\* line\n+ends \*\*bold\*\*$/);
    await expectSent(twoLines);

    await page.keyboard.press("ArrowUp");
    await expect.poll(boxValue).toBe(twoLines);
    await page.keyboard.press("ArrowUp");
    await expect.poll(boxValue).toBe("an older one");
    await page.keyboard.press("ArrowDown");
    await expect.poll(boxValue).toBe(twoLines);

    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowUp");
    await expect.poll(boxCaret).toBeLessThanOrEqual("**first** line".length);
    expect(await boxValue()).toBe(twoLines);
    await pressUpTo("**".length);
    expect(await boxValue()).toBe(twoLines);
    await page.keyboard.press("ArrowUp");
    await expect.poll(boxValue).toBe("an older one");

    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await expect.poll(boxValue).toBe("");
    await page.keyboard.type("**draft** here");
    await pressUpTo("**".length);
    await page.keyboard.press("ArrowUp");
    await expect.poll(boxValue).toBe(twoLines);
    await page.keyboard.press("ArrowDown");
    await expect.poll(boxValue).toBe("**draft** here");
    await expectSent("**draft** here");
  });

  test("↑ steps on from the start of a message brought back that opens with a link", async () => {
    const linked = "[docs](https://x.dev) first";
    await page.keyboard.type("before the link");
    await expectSent("before the link");
    await page.keyboard.type(linked);
    await expectSent(linked);

    await page.keyboard.press("ArrowUp");
    await expect.poll(boxValue).toBe(linked);
    await expect(box().locator("a")).toHaveText("docs");
    await page.keyboard.press("ArrowLeft");
    // No wait between: the second ↑ comes before the box learns, at the selectionchange, that the first took the caret to the start.
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("ArrowUp");
    await expect.poll(boxValue).toBe("before the link");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await expect.poll(boxValue).toBe("");
  });

  test("a pasted image and a dropped file go in at the caret", async () => {
    await page.keyboard.type("see ");
    await pasteImage(box(), { width: 40, height: 30 });
    await expect.poll(boxValue).toBe("see [Image #1] ");
    await page.keyboard.type("and ");
    await dropFiles(box(), [{ name: "server.log", text: "listening\n" }]);
    await expect.poll(boxValue).toMatch(/^see \[Image #1\] and \S*server\.log $/);
    await expect(page.locator(".pasted-images .thumbnail")).toHaveCount(1);
    await expectSent("see [Image #1] and ");
  });

  test("undo takes back what was typed, but not past a message sent or text the composer put in", async () => {
    await page.keyboard.type("sent once");
    await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(boxValue).not.toBe("sent once");
    await page.keyboard.type("sent once");
    await expectSent("sent once");
    await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(boxValue).toBe("");
    await page.keyboard.press("ArrowUp");
    await expect.poll(boxValue).toBe("sent once");
    await page.keyboard.type(" more");
    await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(boxValue).toBe("sent once");
    await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(boxValue).toBe("sent once");
    await expectSent("sent once");
  });

  test("text pasted from Slack keeps its bold, italic, strikethrough, code, links, quotes, lists and code blocks", async () => {
    await page.keyboard.type("from Slack: ");
    await pasteHtml(
      box(),
      '<b data-stringify-type="bold">bold</b> and <i data-stringify-type="italic">it</i> and <s data-stringify-type="strike">old</s> and <code data-stringify-type="code">x()</code> and <a href="https://x.dev">docs</a>',
    );
    await expect(box().locator(".box-bold")).toHaveText("bold");
    await expect.poll(boxValue).toBe("from Slack: **bold** and *it* and ~~old~~ and `x()` and [docs](https://x.dev)");
    await expectSent("from Slack: **bold** and *it* and ~~old~~ and `x()` and [docs](https://x.dev)");

    await pasteHtml(
      box(),
      '<blockquote>said so</blockquote><ul data-stringify-type="unordered-list"><li>one</li><li>two</li></ul><pre class="c-mrkdwn__pre">npm test</pre>',
    );
    await expect.poll(boxValue).toBe("> said so\n- one\n- two\n```\nnpm test\n```");
    await expectSent("> said so\n- one\n- two\n```\nnpm test\n```", "ControlOrMeta+Enter");
  });

  test("a pasted heading or table goes in as its text, as Slack has neither", async () => {
    await pasteHtml(box(), "<h2>Plan</h2><table><tr><td>a</td><td>b</td></tr></table>", "Plan\na\tb");
    await expect.poll(boxValue).toBe("Plan\na\tb");
    await expectSent("Plan\na\tb");
  });

  test("lines pasted into a list item reach the agent as lines of that item", async () => {
    await page.keyboard.type("- a");
    await expect(box().locator("li")).toHaveCount(1);
    await pasteHtml(box(), "<div>x</div><div>y</div>", "x\ny");
    await expect.poll(boxValue).toBe("- ax\n  y");
    await expect(box().locator("li")).toHaveCount(1);
    await expectSent("- ax\n  y", "ControlOrMeta+Enter");
  });

  test("code pasted from an editor or a terminal arrives as it was copied", async () => {
    const code = "function f(a, b) {\n    return a * b; // some_var `x\n\tindented   \n\n}";
    await pasteText(box(), code);
    await expect.poll(boxValue).toBe(code);
    await expectSent(code);

    const editorLines = code
      .split("\n")
      .map((line) => `<div>${line ? `<span style="color: #569cd6">${line.replaceAll("\t", "&nbsp;&nbsp;&nbsp;&nbsp;").replaceAll(" ", "&nbsp;")}</span>` : "<br>"}</div>`);
    await page.keyboard.type("Look: ");
    await pasteHtml(box(), `<div style="white-space: pre; font-family: Menlo">${editorLines.join("")}</div>`, code);
    await expect.poll(boxValue).toBe(`Look: ${code}`);
    await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(boxValue).toBe("Look: ");
    await pasteHtml(box(), `<div style="white-space: pre; font-family: Menlo">${editorLines.join("")}</div>`, code);
    await expectSent(`Look: ${code}`);
  });

  test("formatted HTML pasted from a docs page turns &nbsp; into ordinary spaces instead of U+00A0", async () => {
    const html = "<p>See <code>a&nbsp;&nbsp;b</code> and <b>bold&nbsp;text</b></p><pre><code>function f() {\n&nbsp;&nbsp;return&nbsp;1;\n}</code></pre>";
    await pasteHtml(box(), html, "See a  b and bold text\nfunction f() {\n  return 1;\n}");
    await expect.poll(boxValue).not.toContain("\u00A0");
    const sent = await boxValue();
    expect(sent).toContain("`a  b`");
    expect(sent).toContain("**bold text**");
    expect(sent).toContain("  return 1;");
    await expectSent(sent, "ControlOrMeta+Enter");
  });

  test("Enter pressed before the page shows a paste still sends what was pasted", async () => {
    await page.keyboard.type("Look: ");
    const before = promptsSoFar().length;
    await pasteAndPressEnterAtOnce(box(), "pasted");
    await expect.poll(() => promptsSoFar().slice(before)).toContain("Look: pasted");
    await waitForTurnToEnd(page);
    await expect(box()).toHaveText("");
  });

  test("Enter pressed before the page shows a paste into an empty box empties it", async () => {
    const before = promptsSoFar().length;
    await pasteAndPressEnterAtOnce(box(), "pasted alone");
    await expect.poll(() => promptsSoFar().slice(before)).toContain("pasted alone");
    await waitForTurnToEnd(page);
    await expect(box()).toHaveText("");
    expect(await boxValue()).toBe("");
  });

  test("in a code block, Enter and Shift+Enter each add a line, however many are empty, and ↓ at its end steps out of it", async () => {
    await page.keyboard.type("```");
    await page.keyboard.type("abc");
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.type("def");
    for (let line = 0; line < 3; line++) await page.keyboard.press("Shift+Enter");
    await page.keyboard.type("x");
    for (let line = 0; line < 3; line++) await page.keyboard.press("Enter");
    await page.keyboard.type("y");
    await expect.poll(boxValue).toBe("```\nabc\ndef\n\n\nx\n\n\ny\n```");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.type("after");
    await expect(box().locator(".box-code-block")).not.toContainText("after");
    await expectSent("```\nabc\ndef\n\n\nx\n\n\ny\n```\nafter");
  });

  test("Aa shows the formatting buttons, which format the selection or what is typed next, and tell what to type instead", async () => {
    const bar = page.getByRole("toolbar", { name: "Formatting" });
    await expect(bar).toHaveCount(0);
    await page.getByRole("button", { name: "Formatting" }).click();
    await expect(bar).toBeVisible();

    await page.keyboard.type("make this bold");
    for (let step = 0; step < "bold".length; step++) await page.keyboard.press("Shift+ArrowLeft");
    await bar.getByRole("button", { name: "Bold" }).click();
    await expect.poll(boxValue).toBe("make this **bold**");
    await expect(bar.getByRole("button", { name: "Bold" })).toHaveAttribute("aria-pressed", "true");
    await page.keyboard.press("End");
    await bar.getByRole("button", { name: "Bold" }).click();
    await bar.getByRole("button", { name: "Italic" }).click();
    await page.keyboard.type(" now");
    await expect.poll(boxValue).toBe("make this **bold** *now*");

    await bar.getByRole("button", { name: "Bold" }).hover();
    await expect(page.getByRole("tooltip")).toContainText("Bold, or type **text**");
    await expect(page.getByRole("tooltip")).toContainText(`${(await primaryModifier(page)) === "Meta" ? "⌘" : "Ctrl+"}B`);
    await expectSent("make this **bold** *now*");
  });

  test("the block buttons turn the lines selected into a list, a quote or a code block, and back", async () => {
    const bar = page.getByRole("toolbar", { name: "Formatting" });
    await page.keyboard.type("one");
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.type("two");
    await page.keyboard.press("ControlOrMeta+a");
    await bar.getByRole("button", { name: "Bulleted list" }).click();
    await expect.poll(boxValue).toBe("- one\n- two");
    await expect(box().locator("li")).toHaveCount(2);
    await expect(bar.getByRole("button", { name: "Bulleted list" })).toHaveAttribute("aria-pressed", "true");
    await bar.getByRole("button", { name: "Numbered list" }).click();
    await expect.poll(boxValue).toBe("1. one\n2. two");
    await expect.poll(() => markers()).toEqual(["number", "number"]);
    await bar.getByRole("button", { name: "Numbered list" }).click();
    await expect.poll(boxValue).toBe("one\ntwo");
    await bar.getByRole("button", { name: "Code block" }).click();
    await expect.poll(boxValue).toBe("```\none\ntwo\n```");
    await expect(box().locator(".box-code-block")).toHaveCount(1);

    for (const name of ["Bold", "Italic", "Link", "Quote", "Bulleted list"]) await expect(bar.getByRole("button", { name })).toBeDisabled();
    await page.keyboard.press("End");
    await page.keyboard.press("ControlOrMeta+b");
    await page.keyboard.type("!");
    await expect(box().locator(".box-bold")).toHaveCount(0);
    await bar.getByRole("button", { name: "Code block" }).click();
    await expect.poll(boxValue).toBe("one\ntwo!");
    await bar.getByRole("button", { name: "Quote" }).click();
    await expect.poll(boxValue).toBe("one\n> two!");
    await expectSent("one\n> two!");
  });

  test("Link asks for the address of the selected text, and an empty address unlinks it", async () => {
    const bar = page.getByRole("toolbar", { name: "Formatting" });
    await page.keyboard.type("read the docs");
    for (let step = 0; step < "docs".length; step++) await page.keyboard.press("Shift+ArrowLeft");
    await bar.getByRole("button", { name: "Link" }).click();
    await page.getByLabel("Link address").fill("https://x.dev");
    await page.getByLabel("Link address").press("Enter");
    await expect.poll(boxValue).toBe("read the [docs](https://x.dev)");
    await expect(box().locator("a")).toHaveText("docs");
    await expect(box()).toBeFocused();

    await page.keyboard.press("ArrowLeft");
    await bar.getByRole("button", { name: "Link" }).click();
    await expect(page.getByLabel("Link address")).toHaveValue("https://x.dev");
    await page.getByLabel("Link address").fill("");
    await page.getByLabel("Link address").press("Enter");
    await expect.poll(boxValue).toBe("read the docs");

    await page.keyboard.press("End");
    await page.keyboard.type(" at ");
    await bar.getByRole("button", { name: "Link" }).click();
    await page.getByLabel("Link address").fill("https://y.dev");
    await page.getByLabel("Link address").press("Escape");
    await expect(page.getByLabel("Link address")).toHaveCount(0);
    await bar.getByRole("button", { name: "Link" }).click();
    await page.getByLabel("Link address").fill("https://y.dev");
    await page.getByLabel("Link address").press("Enter");
    await expect.poll(boxValue).toBe("read the docs at [https://y.dev](https://y.dev)");
    await expectSent("read the docs at [https://y.dev](https://y.dev)");
  });

  test("Aa hides the buttons, and Settings can keep them shown, the choice Aa makes", async () => {
    const bar = page.getByRole("toolbar", { name: "Formatting" });
    await page.getByRole("button", { name: "Formatting" }).click();
    await expect(bar).toHaveCount(0);
    const settings = await openSettings(page, "Conversations");
    await expect(settings.getByLabel("Formatting buttons")).toHaveValue("hidden");
    await settings.getByLabel("Formatting buttons").selectOption({ label: "Shown" });
    await settings.getByRole("button", { name: "Close" }).click();
    await expect(bar).toBeVisible();
    await expect(page.getByRole("button", { name: "Formatting" })).toHaveAttribute("aria-pressed", "true");
    await page.getByRole("button", { name: "Formatting" }).click();
    await expect(bar).toHaveCount(0);
  });

  test("in a narrow chat column the formatting buttons and the composer's buttons wrap, all inside the box", async () => {
    const viewport = page.viewportSize()!;
    await page.setViewportSize({ width: 800, height: viewport.height });
    const composer = page.locator(".composer:visible");
    const buttonsPastTheBox = () =>
      composer.evaluate((box) => {
        const edges = box.getBoundingClientRect();
        return [...box.querySelectorAll(".format-bar button, .composer-actions button")]
          .filter((button) => button.getBoundingClientRect().left < edges.left || button.getBoundingClientRect().right > edges.right)
          .map((button) => button.getAttribute("aria-label") ?? button.textContent);
      });
    expect(await buttonsPastTheBox(), "the composer's buttons, Aa among them").toEqual([]);

    await page.getByRole("button", { name: "Formatting" }).click();
    const bar = page.getByRole("toolbar", { name: "Formatting" });
    const topOf = async (button: Locator) => (await button.boundingBox())!.y;
    expect(await topOf(bar.getByRole("button", { name: "Code block" })), "the formatting buttons take a second line").toBeGreaterThan(await topOf(bar.getByRole("button", { name: "Bold" })));
    expect(await topOf(composer.getByRole("button", { name: "Send" })), "and so do the composer's").toBeGreaterThan(await topOf(page.getByRole("button", { name: "Formatting" })));
    expect(await buttonsPastTheBox(), "and the formatting buttons").toEqual([]);
    await page.getByRole("button", { name: "Formatting" }).click();
    await page.setViewportSize(viewport);
  });

  test("a list just started shows its marker before anything is typed in it", async () => {
    await page.keyboard.type("1. ");
    await expect.poll(() => markers()).toEqual(["number"]);
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.press("Backspace");
    await page.keyboard.press("Backspace");
    await page.keyboard.type("- ");
    await expect.poll(() => markers()).toEqual(["bullet"]);
    await page.keyboard.type("item");
    await expectSent("- item", "ControlOrMeta+Enter");
  });

  test("the box focused while hidden, as a full-screen canvas hides the chat, keeps the page and its draft", async () => {
    await page.keyboard.type("draft");
    const composer = (await page.locator(".composer:visible").elementHandle())!;
    await composer.evaluate((element) => {
      (document.activeElement as HTMLElement | null)?.blur();
      element.style.display = "none";
      (element.querySelector(".formatted-box") as HTMLElement).focus();
    });
    await composer.evaluate((element) => (element.style.display = ""));
    await expect(page.getByRole("heading", { name: "Something went wrong on this page" })).toHaveCount(0);
    expect(await boxValue()).toBe("draft");
    await box().click();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.press("Backspace");
  });

  test("a room's box and its threads' format too, with Aa, tags and lists, and its agent gets the markdown", async () => {
    await createRoom(page, "Launch", ["formatted"]);
    const roomBox = page.getByRole("textbox", { name: "Write in Launch, @ tags an agent…" });
    const entries = page.locator(".room-timeline:visible .room-entry");
    const bar = page.getByRole("toolbar", { name: "Formatting" });

    await test.step("what is typed formats there and then, and shows so once sent", async () => {
      await roomBox.click();
      await page.keyboard.type("Ship **today**");
      await expect(roomBox.locator(".box-bold")).toHaveText("today");
      await page.keyboard.press("Enter");
      await expect(entries.locator(".message.user strong")).toHaveText(["today"]);
      await expect(roomBox).toHaveText("");
    });

    await test.step("Enter adds an item to a list, and ⌘Enter sends it", async () => {
      await page.keyboard.type("- one");
      await page.keyboard.press("Enter");
      await page.keyboard.type("two");
      await expect(roomBox.locator("li")).toHaveText(["one", "two"]);
      await page.keyboard.press("ControlOrMeta+Enter");
      await expect(entries.last().locator(".message.user li")).toHaveText(["one", "two"]);
      await expect(roomBox.locator("li")).toHaveCount(0);
    });

    await test.step("Enter pressed before the page shows a paste sends what was pasted", async () => {
      await page.keyboard.type("Look: ");
      await pasteAndPressEnterAtOnce(roomBox, "pasted");
      await expect(entries.last().locator(".message.user")).toHaveText("Look: pasted");
      await expect(roomBox).toHaveText("");
    });

    await test.step("also into an empty box, which it empties", async () => {
      await pasteAndPressEnterAtOnce(roomBox, "pasted alone");
      await expect(entries.last().locator(".message.user")).toHaveText("pasted alone");
      await expect(roomBox).toHaveText("");
    });

    await test.step("Home and End move to the start and end of the line", async () => {
      await page.keyboard.type("middle");
      await page.keyboard.press("Home");
      await page.keyboard.type("start ");
      await page.keyboard.press("End");
      await page.keyboard.type(" end");
      await expect.poll(() => boxValue(roomBox)).toBe("start middle end");
      await page.keyboard.press("ControlOrMeta+a");
      await page.keyboard.press("Backspace");
    });

    await test.step("Aa shows the formatting buttons over the box", async () => {
      await expect(bar).toHaveCount(0);
      await page.getByRole("button", { name: "Formatting" }).click();
      await expect(bar).toBeVisible();
      await page.keyboard.type("make it loud");
      for (let step = 0; step < "loud".length; step++) await page.keyboard.press("Shift+ArrowLeft");
      await bar.getByRole("button", { name: "Bold" }).click();
      await expect.poll(() => boxValue(roomBox)).toBe("make it **loud**");
      await page.keyboard.press("ControlOrMeta+a");
      await page.keyboard.press("Backspace");
    });

    await test.step("a tag picked among the formats keeps them, and its agent gets the markdown", async () => {
      const before = promptsSoFar().length;
      await page.keyboard.type("**now** @for");
      await expect(page.getByRole("listbox", { name: "Agents and people of the room" }).getByRole("option", { name: "@formatted" })).toBeVisible();
      await page.keyboard.press("Enter");
      await expect.poll(() => boxValue(roomBox)).toBe("**now** @formatted ");
      await page.keyboard.type("SAY Done");
      await page.keyboard.press("Enter");
      await expect(entries.last().locator(".room-thread-summary")).toContainText("Done");
      expect(promptsSoFar().slice(before)).toContain("> **now** @formatted SAY Done");
      await expect(roomBox).toHaveText("");
    });

    await test.step("the room's latest message stays in sight as the box grows with its lines", async () => {
      const size = page.viewportSize()!;
      await page.setViewportSize({ ...size, height: 520 });
      const latest = entries.last();
      await latest.scrollIntoViewIfNeeded();
      await roomBox.click();
      const emptyBox = (await roomBox.boundingBox())!.height;
      for (let line = 1; line < 8; line++) {
        await page.keyboard.type(`line ${line}`);
        await page.keyboard.press("Shift+Enter");
      }
      await expect.poll(async () => (await roomBox.boundingBox())!.height).toBeGreaterThan(emptyBox * 2);
      await expect(latest).toBeInViewport({ ratio: 1 });
      await page.keyboard.press("ControlOrMeta+a");
      await page.keyboard.press("Backspace");
      await page.setViewportSize(size);
    });

    await test.step("a thread's box formats too, with room for its buttons", async () => {
      await entries.last().getByRole("button", { name: "Open thread" }).click();
      const thread = page.getByRole("complementary", { name: "Thread of formatted" });
      const followUp = thread.getByRole("textbox", { name: "Reply in thread — tag @formatted to ask it…" });
      expect(await thread.getByRole("toolbar", { name: "Formatting" }).evaluate((buttons) => buttons.scrollWidth <= buttons.clientWidth)).toBe(true);
      const before = promptsSoFar().length;
      await thread.locator(".room-thread-tag-chip", { hasText: "@formatted" }).click();
      await page.keyboard.type("`this` SAY Noted too");
      await expect(followUp.locator(".box-code")).toHaveText("this");
      await page.keyboard.press("Enter");
      await expect(thread.locator(".message.agent")).toHaveText(["Done", "Noted too"]);
      expect(promptsSoFar().slice(before)).toContain("> @formatted `this` SAY Noted too");
      await thread.getByRole("button", { name: "Close thread" }).click();
    });
  });

  test("an empty room's agent is tagged where the caret is in what is written", async () => {
    await createRoom(page, "Quiet", ["formatted"]);
    const roomBox = page.getByRole("textbox", { name: "Write in Quiet, @ tags an agent…" });
    await roomBox.click();
    await page.keyboard.type("**first** then");
    await page.getByRole("region", { name: "Nothing written yet" }).getByRole("button", { name: "@formatted" }).click();
    await expect.poll(() => boxValue(roomBox)).toBe("**first** then @formatted ");
    await expect(roomBox).toBeFocused();
    await page.keyboard.type("go");
    await expect.poll(() => boxValue(roomBox)).toBe("**first** then @formatted go");
  });
}
