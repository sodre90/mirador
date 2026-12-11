import { expect, type Locator, test } from "@playwright/test";
import { addWorkspace, answerCanvasQuestion, callCanvasTool, openCanvasHistory, openFromCanvasHistory, primaryModifier, signIn, startConversation } from "./helpers.ts";
import { TestHost } from "./test-host.ts";

const host = new TestHost();

test.describe.configure({ mode: "serial" });

test.beforeAll(() => host.start());
test.afterAll(async () => {
  await host.stop();
  await host.cleanUp();
});

test("several questions come one page at a time, can be changed on a review page, and are answered together", async ({ page }) => {
  await signIn(page, host);
  await addWorkspace(page, host.projectDir);
  const conversationId = await startConversation(page);
  const ask = page.locator(".ask");
  const next = ask.getByRole("button", { name: "Next" });
  const toolResult = callCanvasTool(host, conversationId, "ask", {
    questions: [
      { question: "Which color?", options: [{ label: "Red" }, { label: "Blue" }] },
      { question: "Which size?", options: [{ label: "Small" }, { label: "Large" }] },
    ],
  });

  await expect(ask.getByRole("heading", { name: "Which color?" })).toBeVisible();
  await expect(ask).toContainText("Question 1 of 2");
  await expect(ask.getByRole("button", { name: "Back" })).toBeDisabled();
  await expect(next).toBeDisabled();
  await ask.getByRole("radio", { name: "Red", exact: true }).check();
  await next.click();

  await expect(ask.getByRole("heading", { name: "Which size?" })).toBeVisible();
  await expect(ask).toContainText("Question 2 of 2");
  await expect(ask.getByRole("button", { name: "Submit" })).toHaveCount(0);

  await test.step("leaving the conversation and coming back keeps the page and the answers", async () => {
    await startConversation(page);
    await page.goto(`${host.origin}/#/c/${conversationId}`);
    await expect(ask.getByRole("heading", { name: "Which size?" })).toBeVisible();
    await ask.getByRole("button", { name: "Back" }).click();
    await expect(ask.getByRole("radio", { name: "Red", exact: true })).toBeChecked();
    await next.click();
  });

  await test.step("Shift+Enter starts a new line of your own answer, and Enter goes on to the next page", async () => {
    const ownAnswer = ask.getByRole("textbox", { name: "Your own answer" });
    await expect(ask.getByRole("textbox", { name: /note/i }), "no second free-text box while no listed option is picked").toHaveCount(0);
    await ownAnswer.pressSequentially("Huge");
    await ownAnswer.press("Shift+Enter");
    await ownAnswer.pressSequentially("and round");
    await expect(ownAnswer).toHaveValue("Huge\nand round");
    await expect(ownAnswer).toHaveAttribute("rows", "2");
    await ownAnswer.press("Enter");
  });

  await test.step("the review page lists every answer, and Change goes back to its question", async () => {
    await expect(ask).toContainText("Review your answers");
    await expect(ask.locator(".ask-review li")).toHaveText([/Which color\?\s*Red/, /Which size\?\s*Huge\s*and round/]);
    expect(await ask.locator(".ask-review strong").last().innerText()).toBe("Huge\nand round");
    await ask.locator(".ask-review li").first().getByRole("button", { name: "Change" }).click();
    await ask.getByRole("radio", { name: "Blue", exact: true }).check();
    await ask.getByRole("textbox", { name: /note/i }).fill("fits the wall");
    await next.click();
    await next.click();
    await expect(ask.locator(".ask-review li").first()).toContainText("Blue — “fits the wall”");
  });

  await test.step("a note for all the answers is written on the review page and stays there", async () => {
    const closingNote = ask.getByRole("textbox", { name: "Note for the agent on all the answers" });
    await closingNote.fill("Keep it short");
    await ask.locator(".ask-review li").first().getByRole("button", { name: "Change" }).click();
    await next.click();
    await next.click();
    await expect(closingNote).toHaveValue("Keep it short");
    await ask.getByRole("button", { name: "Submit" }).click();
  });

  expect(await toolResult).toBe(
    [
      "The user answered 2 questions:",
      "1. Which color?",
      "   The user chose: Blue",
      "   Their note: fits the wall",
      "2. Which size?",
      "   The user chose: Huge\nand round",
      "Their note on all the answers: Keep it short",
    ].join("\n"),
  );
  await expect(page.locator(".settled-note")).toHaveText("✓ Answer sent: “Blue · Huge and round”");

  await test.step("in the canvas history each question shows with its options and the answer marked, the user's own words and notes too", async () => {
    await openFromCanvasHistory(page, "2 questions: Which color?");
    await expect(ask.locator(".ask-answer")).toContainText("You answered 2 questions");
    await expect(ask.locator(".ask-answer")).toContainText("Note on all the answers: “Keep it short”");
    const questions = ask.locator(".ask-question");
    await expect(questions).toHaveCount(2);
    const [color, size] = [questions.nth(0), questions.nth(1)];
    await expect(color).toContainText("Question 1 of 2");
    await expect(color.getByRole("heading", { name: "Which color?" })).toBeVisible();
    await expect(color.getByRole("radio", { name: "Blue", exact: true })).toBeChecked();
    await expect(color.getByRole("radio", { name: "Blue", exact: true })).toBeDisabled();
    await expect(color.getByRole("radio", { name: "Red", exact: true })).not.toBeChecked();
    await expect(color.locator(".ask-question-note")).toHaveText("Your note: “fits the wall”");
    await expect(size).toContainText("Question 2 of 2");
    await expect(size.getByRole("heading", { name: "Which size?" })).toBeVisible();
    await expect(size.getByRole("radio", { name: "Large" })).not.toBeChecked();
    await expect(size.getByRole("radio", { name: "Your own answer" })).toBeChecked();
    expect(await size.locator(".ask-own-answer-text").innerText()).toBe("Huge\nand round");
    await expect(size.locator(".ask-question-note")).toHaveCount(0);
  });
});

test("a question offers Something else even when the agent passes allowOther: false, and the typed answer goes back", async ({ page }) => {
  await signIn(page, host);
  await page.goto(host.origin);
  const conversationId = await startConversation(page);
  const ask = page.locator(".ask");
  const ownAnswer = ask.getByRole("textbox", { name: "Your own answer" });
  const toolResult = callCanvasTool(host, conversationId, "ask", { question: "How big?", options: [{ label: "Small" }, { label: "Big" }], allowOther: false });

  await expect(ask.getByRole("radio", { name: "Something else" })).toBeVisible();
  await ownAnswer.pressSequentially("Huge");
  await ownAnswer.press("Enter");
  expect(await toolResult).toBe("The user chose: Huge");
});

test("your own answer to one question can run over several lines with Shift+Enter, and Enter sends it", async ({ page }) => {
  await signIn(page, host);
  await page.goto(host.origin);
  const conversationId = await startConversation(page);
  const ask = page.locator(".ask");
  const toolResult = callCanvasTool(host, conversationId, "ask", { question: "What should it say?", options: [{ label: "Hello" }, { label: "Goodbye" }] });
  const ownAnswer = ask.getByRole("textbox", { name: "Your own answer" });

  await test.step("the field takes the row beside its radio button", async () => {
    const row = (await ask.locator(".ask-other").boundingBox())!;
    const field = (await ownAnswer.boundingBox())!;
    expect(field.x - row.x).toBeLessThan(40);
    expect(field.x + field.width).toBeCloseTo(row.x + row.width, 0);
  });

  await ownAnswer.pressSequentially("First line");
  await ownAnswer.press("Shift+Enter");
  await ownAnswer.pressSequentially("Second line");
  await expect(ask.getByRole("radio", { name: "Something else" })).toBeChecked();
  await expect(ownAnswer).toHaveValue("First line\nSecond line");
  await ownAnswer.press("Enter");

  expect(await toolResult).toBe("The user chose: First line\nSecond line");
  await openFromCanvasHistory(page, "What should it say?");
  expect(await ask.locator(".ask-answer strong").innerText()).toBe("First line\nSecond line");
  await expect(ask.getByRole("radio", { name: "Your own answer" })).toBeChecked();
  await expect(ask.getByRole("radio", { name: "Hello" })).not.toBeChecked();
  expect(await ask.locator(".ask-own-answer-text").innerText()).toBe("First line\nSecond line");
});

test("Enter in the note sends the answer with it, and with nothing picked it neither sends nor starts a line", async ({ page }) => {
  await signIn(page, host);
  await page.goto(host.origin);
  const conversationId = await startConversation(page);
  const ask = page.locator(".ask");
  const toolResult = callCanvasTool(host, conversationId, "ask", { question: "Ship it?", options: [{ label: "Yes" }, { label: "No" }] });
  const note = ask.getByRole("textbox", { name: /note/i });

  await test.step("with no option picked, the optional note stays hidden so only Something else shows", async () => {
    await expect(note).toHaveCount(0);
    await expect(ask.getByRole("textbox", { name: "Your own answer" })).toBeVisible();
  });

  await test.step("picking an option reveals the note, where Shift+Enter adds a line and Enter sends the answer with it", async () => {
    await ask.getByRole("radio", { name: "Yes" }).check();
    await expect(note).toBeVisible();
    await note.pressSequentially("after the weekend");
    await note.press("Shift+Enter");
    await note.pressSequentially("with the docs");
    await expect(note).toHaveValue("after the weekend\nwith the docs");
    await note.press("Enter");
  });

  expect(await toolResult).toBe("The user chose: Yes\nTheir note: after the weekend\nwith the docs");
});

test("Enter in the note of one of several questions goes on to the next question", async ({ page }) => {
  await signIn(page, host);
  await page.goto(host.origin);
  const conversationId = await startConversation(page);
  const ask = page.locator(".ask");
  const toolResult = callCanvasTool(host, conversationId, "ask", {
    questions: [
      { question: "Which color?", options: [{ label: "Red" }, { label: "Blue" }] },
      { question: "Which size?", options: [{ label: "Small" }, { label: "Large" }] },
    ],
  });
  const note = ask.getByRole("textbox", { name: /note/i });

  await ask.getByRole("radio", { name: "Red", exact: true }).check();
  await note.pressSequentially("matches the sofa");
  await note.press("Enter");
  await expect(ask.getByRole("heading", { name: "Which size?" })).toBeVisible();

  await ask.getByRole("radio", { name: "Large" }).check();
  await ask.getByRole("button", { name: "Next" }).click();
  await ask.getByRole("button", { name: "Submit" }).click();
  expect(await toolResult).toBe(
    ["The user answered 2 questions:", "1. Which color?", "   The user chose: Red", "   Their note: matches the sofa", "2. Which size?", "   The user chose: Large"].join("\n"),
  );
});

test("an answer in the canvas bar and history shows whole up to a cap, past which it is cut, and a long title gives way to it first", async ({ page }) => {
  await signIn(page, host);
  await page.goto(host.origin);
  const conversationId = await startConversation(page);
  const ask = page.locator(".ask");
  await callCanvasTool(host, conversationId, "show", { title: "Review summary", html: "<p>Overview</p>" });
  const longAnswers = ["Close it: I have seen it work on the menu bar", "Close it: the wheel scrolls less after a resize", "Keep it open until the owner checks it by hand"];
  const toolResult = callCanvasTool(host, conversationId, "ask", {
    questions: longAnswers.map((answer, index) => ({ question: `Bead ${index + 1}?`, options: [{ label: answer }, { label: "Keep" }] })),
  });
  for (const answer of longAnswers) {
    await ask.getByRole("radio", { name: answer }).check();
    await ask.getByRole("button", { name: "Next" }).click();
  }
  await ask.getByRole("button", { name: "Submit" }).click();
  await toolResult;

  const fullyShown = (locator: Locator) =>
    locator.evaluate((element) => {
      const text = document.createRange();
      text.selectNodeContents(element);
      return text.getBoundingClientRect().width <= element.getBoundingClientRect().width;
    });
  const history = await openCanvasHistory(page);
  const longAnswerEntry = history.locator(".history-entry", { hasText: "3 questions: Bead 1?" });
  await expect(longAnswerEntry.locator(".entry-outcome")).toHaveAttribute("title", `→ ${longAnswers.join(" · ")}`);
  expect(
    await history.evaluate((list) => ({
      scrollsSideways: list.scrollWidth > list.clientWidth,
      scrollsDown: list.scrollHeight > list.clientHeight,
    })),
  ).toEqual({ scrollsSideways: false, scrollsDown: false });
  expect(await fullyShown(longAnswerEntry.locator(".entry-title")), "a long answer in history leaves the title in view").toBe(true);
  expect(await fullyShown(longAnswerEntry.locator(".entry-outcome")), "the long answer in history is cut at its cap").toBe(false);
  await longAnswerEntry.click();

  const bar = page.locator(".canvas-header");
  const rightEdge = async (locator: Locator) => {
    const box = (await locator.boundingBox())!;
    return box.x + box.width;
  };
  const outcome = bar.locator(".canvas-outcome");
  const everyButtonFits = async () => {
    for (const button of [/History \(/, "More", "Hide"]) {
      expect(await rightEdge(bar.getByRole("button", { name: button }))).toBeLessThanOrEqual(await rightEdge(bar));
    }
  };
  await expect(outcome).toHaveAttribute("title", `→ ${longAnswers.join(" · ")}`);
  await everyButtonFits();
  expect(await fullyShown(bar.locator(".canvas-title"))).toBe(true);
  expect(await fullyShown(outcome), "the long answer is cut at its cap").toBe(false);

  const longTitle = "Multiple MCP servers would work, but there is a lighter route that keeps one canvas server for every agent. Which should I build?";
  const shortAnswer = callCanvasTool(host, conversationId, "ask", { question: longTitle, options: [{ label: "System prompt" }, { label: "Multiple MCP servers" }] });
  await answerCanvasQuestion(page, "System prompt");
  await shortAnswer;
  const reopenedHistory = await openCanvasHistory(page);
  const longTitleEntry = reopenedHistory.locator(".history-entry", { hasText: "Multiple MCP servers would work" });
  expect(await reopenedHistory.evaluate((list) => list.scrollWidth > list.clientWidth)).toBe(false);
  expect(await fullyShown(longTitleEntry.locator(".entry-outcome")), "a short answer in history shows whole").toBe(true);
  expect(await fullyShown(longTitleEntry.locator(".entry-title")), "a long title in history gives way to a short answer").toBe(false);
  await longTitleEntry.click();

  await expect(outcome).toHaveText("→ System prompt");
  await everyButtonFits();
  expect(await fullyShown(outcome), "a short answer shows whole").toBe(true);
  expect(await fullyShown(bar.locator(".canvas-title")), "the long title gives way").toBe(false);
});

test("the ask tool advertises one question or several, tells the agent to ask several with questions, and neither form is required alone", async ({ page }) => {
  await signIn(page, host);
  await page.goto(host.origin);
  const conversationId = await startConversation(page);
  const response = await fetch(`${host.origin}/mcp/${conversationId}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${host.canvasTokenOf(conversationId)}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2025-11-25",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });
  const body = await response.text();
  const message = JSON.parse(
    body
      .split("\n")
      .find((line) => line.startsWith("data: "))
      ?.slice("data: ".length) ?? body,
  );
  const ask = message.result.tools.find(({ name }: { name: string }) => name === "ask");
  expect(Object.keys(ask.inputSchema.properties)).toEqual(expect.arrayContaining(["question", "options", "questions"]));
  expect(ask.inputSchema.required ?? []).toEqual([]);
  expect(ask.inputSchema.properties.questions.items.required).toEqual(expect.arrayContaining(["question", "options"]));
  expect(ask.inputSchema.properties.questions).toMatchObject({ maxItems: 10 });
  expect(ask.description).toContain("When you have two or more things to ask, pass questions");
  expect(ask.description).toContain("never offer options such as \"Accept all\"");

  expect(await callCanvasTool(host, conversationId, "ask", { question: "Only a question" })).toContain("Give question and at least two options, or questions");
});

test("a call that also fills in a single question's fields, as GPT does, asks the questions, with a page given beside them on the first", async ({ page }) => {
  await signIn(page, host);
  await page.goto(host.origin);
  const conversationId = await startConversation(page);
  const ask = page.locator(".ask");
  const color = { question: "Which color?", html: "", optionWidth: 300, options: [{ label: "Red", html: "", recommended: false }, { label: "Blue" }] };
  const toolResult = callCanvasTool(host, conversationId, "ask", {
    ...color,
    html: "<p>The wall is white</p>",
    questions: [color, { question: "Which size?", options: [{ label: "Small" }, { label: "Large" }] }],
  });

  await expect(ask).toContainText("Question 1 of 2");
  await expect(page.locator(".ask-context iframe").contentFrame().getByText("The wall is white")).toBeVisible();
  await ask.getByRole("radio", { name: "Red", exact: true }).check();
  await ask.getByRole("button", { name: "Next" }).click();
  await ask.getByRole("radio", { name: "Large" }).check();
  await ask.getByRole("button", { name: "Next" }).click();
  await ask.getByRole("button", { name: "Submit" }).click();
  expect(await toolResult).toBe(["The user answered 2 questions:", "1. Which color?", "   The user chose: Red", "2. Which size?", "   The user chose: Large"].join("\n"));
});

/** Bun closes a request that goes quiet for longer than its 10 s default, unless the listener says otherwise. */
const LONGER_THAN_BUNS_IDLE_TIMEOUT_MS = 12_000;

test("an answer the user takes their time over still reaches the agent", async ({ page }) => {
  await signIn(page, host);
  await page.goto(host.origin);
  const conversationId = await startConversation(page);
  const ask = page.locator(".ask");
  const toolResult = callCanvasTool(host, conversationId, "ask", { question: "Ship it?", options: [{ label: "Yes" }, { label: "No" }] });
  await ask.getByRole("radio", { name: "Yes" }).check();
  await page.waitForTimeout(LONGER_THAN_BUNS_IDLE_TIMEOUT_MS);
  await ask.getByRole("button", { name: "Submit" }).click();
  expect(await toolResult).toBe("The user chose: Yes");
});

test("the option the agent recommends shows a Recommended tag, and recommending two where one is picked is refused", async ({ page }) => {
  await signIn(page, host);
  await page.goto(host.origin);
  const conversationId = await startConversation(page);
  const twoRecommended = { question: "Which?", options: [{ label: "A", recommended: true }, { label: "B", recommended: true }] };
  const refusal = "Recommend at most one option of a question the user picks one option of; only a question with multiple can recommend several.";
  expect(await callCanvasTool(host, conversationId, "ask", twoRecommended)).toBe(refusal);
  expect(await callCanvasTool(host, conversationId, "ask", { questions: [{ ...twoRecommended, multiple: true }, twoRecommended] }), "each question by its own multiple").toBe(refusal);

  const ask = page.locator(".ask");
  const toolResult = callCanvasTool(host, conversationId, "ask", { question: "Which database?", options: [{ label: "SQLite" }, { label: "Postgres", recommended: true }] });
  const options = ask.locator(".ask-option");
  await expect(options.nth(1).locator(".ask-option-recommended")).toHaveText("Recommended");
  await expect(options.nth(0).locator(".ask-option-recommended")).toHaveCount(0);
  await ask.getByRole("radio", { name: "Postgres", exact: true }).check();
  await ask.getByRole("button", { name: "Submit" }).click();
  expect(await toolResult, "the tag isn't part of the answer").toBe("The user chose: Postgres");
});

test("a Recommended tag stays beside a label that fits on one line, and goes under a longer one, which keeps the option's whole width", async ({ page }) => {
  await signIn(page, host);
  await page.goto(host.origin);
  const conversationId = await startConversation(page);
  const ask = page.locator(".ask");
  const longLabel = "Desktop updater: tell failures from refusals, and keep the desktop app's warnings in a log";
  const toolResult = callCanvasTool(host, conversationId, "ask", {
    question: "Which first?",
    multiple: true,
    options: [{ label: longLabel, recommended: true }, { label: "Short", recommended: true }, { label: "Later" }],
  });
  const boxesOf = (label: string) => {
    const option = ask.locator(".ask-option").filter({ has: page.getByRole("checkbox", { name: label, exact: true }) });
    return Promise.all([".ask-option-title", ".ask-option-label", ".ask-option-recommended"].map(async (part) => (await option.locator(part).boundingBox())!));
  };
  await expect(ask.locator(".ask-option-recommended")).toHaveCount(2);

  const [longTitle, longLabelBox, longTag] = await boxesOf(longLabel);
  expect(longLabelBox.width, "the long label isn't squeezed beside its tag").toBeCloseTo(longTitle.width, 0);
  expect(longTag.y, "its tag goes under it").toBeGreaterThanOrEqual(longLabelBox.y + longLabelBox.height);
  const [, shortLabelBox, shortTag] = await boxesOf("Short");
  expect(shortTag.y, "a short label keeps its tag on its line").toBeLessThan(shortLabelBox.y + shortLabelBox.height);

  await ask.getByRole("checkbox", { name: "Short", exact: true }).check();
  await ask.getByRole("button", { name: "Submit" }).click();
  expect(await toolResult).toBe('The user chose: "Short"');
});

test("a question that takes several shows checkboxes, and the answer lists every option ticked", async ({ page }) => {
  await signIn(page, host);
  await page.goto(host.origin);
  const conversationId = await startConversation(page);
  const ask = page.locator(".ask");
  const toolResult = callCanvasTool(host, conversationId, "ask", {
    question: "Which of these apply?",
    options: [{ label: "Red" }, { label: "Blue" }, { label: "Green" }],
    multiple: true,
  });

  await expect(ask.getByRole("radio")).toHaveCount(0);
  await expect(ask.getByText("Tick one or more options to answer")).toBeVisible();
  await expect(ask.getByRole("button", { name: "Submit" })).toBeDisabled();
  await expect(ask.getByRole("checkbox", { name: "Red", exact: true }), "styled as the radio buttons are").toHaveCSS("margin", "0px");
  await ask.getByRole("checkbox", { name: "Green", exact: true }).check();
  await ask.getByRole("checkbox", { name: "Red", exact: true }).check();
  await ask.getByRole("checkbox", { name: "Blue", exact: true }).check();
  await ask.getByRole("checkbox", { name: "Blue", exact: true }).uncheck();
  await ask.getByRole("button", { name: "Submit" }).click();

  expect(await toolResult).toBe('The user chose: "Red", "Green"');
  await openFromCanvasHistory(page, "Which of these apply?");
  await expect(ask.getByRole("checkbox", { name: "Red", exact: true })).toBeChecked();
  await expect(ask.getByRole("checkbox", { name: "Green", exact: true })).toBeChecked();
  await expect(ask.getByRole("checkbox", { name: "Blue", exact: true })).not.toBeChecked();
  await expect(ask.locator(".ask-own-answer")).toHaveCount(0);
});

test("a question that takes several tags every option the agent recommends, alone or among several questions, and ticks none of them by itself", async ({ page }) => {
  await signIn(page, host);
  await page.goto(host.origin);
  const conversationId = await startConversation(page);
  const ask = page.locator(".ask");
  const tagsOfOptions = ask.locator(".ask-option").locator(".ask-option-head");
  const parts = { question: "Which parts?", multiple: true, options: [{ label: "Host", recommended: true }, { label: "Phone" }, { label: "Website", recommended: true }] };

  await test.step("a question on its own", async () => {
    const toolResult = callCanvasTool(host, conversationId, "ask", parts);
    await expect(tagsOfOptions).toHaveText(["HostRecommended1", "Phone2", "WebsiteRecommended3"]);
    await expect(ask.getByRole("checkbox", { checked: true })).toHaveCount(0);
    await ask.getByRole("checkbox", { name: "Website", exact: true }).check();
    await ask.getByRole("button", { name: "Submit" }).click();
    expect(await toolResult, "the tag isn't part of the answer").toBe('The user chose: "Website"');
  });

  await test.step("one of several questions", async () => {
    const toolResult = callCanvasTool(host, conversationId, "ask", { questions: [parts, { question: "When?", options: [{ label: "Today", recommended: true }, { label: "Tomorrow" }] }] });
    await expect(tagsOfOptions).toHaveText(["HostRecommended1", "Phone2", "WebsiteRecommended3"]);
    await ask.getByRole("checkbox", { name: "Host", exact: true }).check();
    await ask.getByRole("checkbox", { name: "Website", exact: true }).check();
    await ask.getByRole("button", { name: "Next" }).click();
    await expect(tagsOfOptions).toHaveText(["TodayRecommended1", "Tomorrow2"]);
    await ask.getByRole("radio", { name: "Today", exact: true }).check();
    await ask.getByRole("button", { name: "Next" }).click();
    await ask.getByRole("button", { name: "Submit" }).click();
    expect(await toolResult).toContain('1. Which parts?\n   The user chose: "Host", "Website"');
  });
});

test("a question that takes several keeps the ticked options and your own words apart, whatever punctuation they hold", async ({ page }) => {
  await signIn(page, host);
  await page.goto(host.origin);
  const conversationId = await startConversation(page);
  const ask = page.locator(".ask");
  const toolResult = callCanvasTool(host, conversationId, "ask", {
    question: "Which fixes?",
    options: [{ label: "Cache" }, { label: "Cache; with a TTL" }, { label: "Neither" }],
    multiple: true,
  });

  await ask.getByRole("checkbox", { name: "Cache; with a TTL", exact: true }).check();
  await ask.getByRole("textbox", { name: "Your own answer" }).fill("Neither; or both");
  await ask.getByRole("button", { name: "Submit" }).click();

  expect(await toolResult).toBe('The user chose: "Cache; with a TTL"\nIn their own words: Neither; or both');
  await openFromCanvasHistory(page, "Which fixes?");
  await expect(ask.getByRole("checkbox", { name: "Cache; with a TTL", exact: true })).toBeChecked();
  await expect(ask.getByRole("checkbox", { name: "Cache", exact: true })).not.toBeChecked();
  await expect(ask.getByRole("checkbox", { name: "Neither", exact: true })).not.toBeChecked();
  await expect(ask.getByRole("checkbox", { name: "Your own answer" })).toBeChecked();
  await expect(ask.locator(".ask-own-answer-text")).toHaveText("Neither; or both");
  await expect(ask.getByRole("radio")).toHaveCount(0);
});

test("your own words beside ticked options, unticked again, stay out of the answer as Tab moves past their field", async ({ page }) => {
  await signIn(page, host);
  await page.goto(host.origin);
  const conversationId = await startConversation(page);
  const ask = page.locator(".ask");
  const somethingElse = ask.getByRole("checkbox", { name: "Something else" });
  const ownAnswer = ask.getByRole("textbox", { name: "Your own answer" });
  const toolResult = callCanvasTool(host, conversationId, "ask", { question: "Which apply?", options: [{ label: "Red" }, { label: "Blue" }], multiple: true });

  await ask.getByRole("checkbox", { name: "Red", exact: true }).check();
  await ownAnswer.focus();
  await expect(somethingElse, "moving into the field ticks nothing").not.toBeChecked();
  await ownAnswer.pressSequentially("purple");
  await expect(somethingElse).toBeChecked();
  await ownAnswer.press("Shift+Tab");
  await page.keyboard.press("Space");
  await expect(somethingElse).not.toBeChecked();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(ask.getByRole("textbox", { name: /note/i })).toBeFocused();
  await expect(somethingElse).not.toBeChecked();
  await expect(ask.locator(".ask-selection")).toHaveText("Your answer: Red");
  await ask.getByRole("button", { name: "Submit" }).click();

  expect(await toolResult).toBe('The user chose: "Red"');
});

test("an option picked stays picked as Tab moves past the field for your own answer on to the note", async ({ page }) => {
  await signIn(page, host);
  await page.goto(host.origin);
  const conversationId = await startConversation(page);
  const ask = page.locator(".ask");
  const red = ask.getByRole("radio", { name: "Red", exact: true });
  const toolResult = callCanvasTool(host, conversationId, "ask", { question: "Which colour?", options: [{ label: "Red" }, { label: "Blue" }] });

  await red.check();
  await red.focus();
  await page.keyboard.press("Tab");
  await expect(ask.getByRole("textbox", { name: "Your own answer" })).toBeFocused();
  await expect(ask.getByRole("radio", { name: "Something else" }), "moving into the field chooses nothing").not.toBeChecked();
  await page.keyboard.press("Tab");
  await expect(ask.getByRole("textbox", { name: /note/i })).toBeFocused();
  await page.keyboard.type("warm");
  await expect(red).toBeChecked();
  await expect(ask.locator(".ask-selection")).toHaveText("Your answer: Red");
  await ask.getByRole("button", { name: "Submit" }).click();

  expect(await toolResult).toBe("The user chose: Red\nTheir note: warm");
});

test("of several questions one can take several, whose answer the review page and the history show beside the others'", async ({ page }) => {
  await signIn(page, host);
  await page.goto(host.origin);
  const conversationId = await startConversation(page);
  const ask = page.locator(".ask");
  const next = ask.getByRole("button", { name: "Next" });
  const toolResult = callCanvasTool(host, conversationId, "ask", {
    questions: [
      { question: "Which colours?", options: [{ label: "Red" }, { label: "Blue" }, { label: "Green" }], multiple: true },
      { question: "Which size?", options: [{ label: "Small" }, { label: "Large" }] },
    ],
  });

  await expect(next).toBeDisabled();
  await ask.getByRole("checkbox", { name: "Green", exact: true }).check();
  await ask.getByRole("checkbox", { name: "Red", exact: true }).check();
  await ask.getByRole("textbox", { name: /note/i }).fill("bright");
  await next.click();
  await ask.getByRole("radio", { name: "Large", exact: true }).check();
  await next.click();
  await expect(ask.locator(".ask-review")).toContainText("Which colours? Red; Green — “bright”");
  await ask.getByRole("button", { name: "Submit" }).click();

  expect(await toolResult).toBe('The user answered 2 questions:\n1. Which colours?\n   The user chose: "Red", "Green"\n   Their note: bright\n2. Which size?\n   The user chose: Large');
  await openFromCanvasHistory(page, "2 questions: Which colours?");
  await expect(ask.getByRole("checkbox", { checked: true })).toHaveCount(2);
  await expect(ask.getByRole("checkbox", { name: "Blue", exact: true })).not.toBeChecked();
  await expect(ask.getByRole("radio", { name: "Large", exact: true })).toBeChecked();
});

test("several questions are answered from the keyboard alone: each takes focus, Enter goes on and submits, and Next stays in reach to say what is missing", async ({ page }) => {
  await signIn(page, host);
  await page.goto(host.origin);
  const conversationId = await startConversation(page);
  const ask = page.locator(".ask");
  const next = ask.getByRole("button", { name: "Next" });
  const toolResult = callCanvasTool(host, conversationId, "ask", {
    questions: [
      { question: "Which color?", options: [{ label: "Red" }, { label: "Blue", recommended: true }] },
      { question: "Which sizes?", options: [{ label: "Small" }, { label: "Large" }], multiple: true },
    ],
  });

  await test.step("the question takes focus on its recommended option, without picking it", async () => {
    await expect(ask.getByRole("radio", { name: "Blue", exact: true })).toBeFocused();
    await expect(ask.getByRole("radio", { name: "Blue", exact: true })).not.toBeChecked();
  });

  await test.step("Tab goes straight from the options to Your own answer and Next, while ArrowDown still reaches Something else", async () => {
    const somethingElseRadio = ask.getByRole("radio", { name: "Something else", exact: true });
    await page.keyboard.press("Tab");
    await expect(ask.getByLabel("Your own answer", { exact: true })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(next).toBeFocused();
    await expect(next).toHaveAccessibleDescription("Pick an option to answer");
    await expect(ask.getByRole("alert")).toHaveCount(0);
    await page.keyboard.press("Enter");
    await expect(ask.getByRole("alert")).toHaveText("Pick an option to answer");
    await expect(ask.getByRole("heading", { name: "Which color?" })).toBeVisible();

    await page.keyboard.press(`${await primaryModifier(page)}+Shift+ArrowRight`);
    await expect(ask.getByRole("radio", { name: "Blue", exact: true })).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(somethingElseRadio).toBeChecked();
    await expect(somethingElseRadio).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await expect(ask.getByRole("radio", { name: "Blue", exact: true })).toBeChecked();
  });

  await test.step("the canvas shortcut comes back to the options, where an arrow key picks and Enter goes on", async () => {
    await page.keyboard.press(`${await primaryModifier(page)}+Shift+ArrowRight`);
    await expect(ask.getByRole("radio", { name: "Blue", exact: true })).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await expect(ask.getByRole("radio", { name: "Red", exact: true })).toBeChecked();
    await expect(ask.getByRole("alert")).toHaveCount(0);
    await page.keyboard.press("Enter");
    await expect(ask.getByRole("heading", { name: "Which sizes?" })).toBeVisible();
  });

  await test.step("the next question takes focus on its first option, Space ticks and Enter goes on to the review page", async () => {
    await expect(ask.getByRole("checkbox", { name: "Small", exact: true })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(ask.getByRole("alert")).toHaveText("Tick one or more options to answer");
    await page.keyboard.press("Space");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Space");
    await page.keyboard.press("Enter");
    await expect(ask).toContainText("Review your answers");
  });

  await test.step("on the review page Submit has focus, so Enter sends the answers", async () => {
    await expect(ask.getByRole("button", { name: "Submit" })).toBeFocused();
    await page.keyboard.press("Enter");
  });

  expect(await toolResult).toBe('The user answered 2 questions:\n1. Which color?\n   The user chose: Red\n2. Which sizes?\n   The user chose: "Small", "Large"');
});

test("a question leaves focus in a message being typed, and takes it on the answer already chosen when the canvas is focused", async ({ page }) => {
  await signIn(page, host);
  await page.goto(host.origin);
  const conversationId = await startConversation(page);
  const ask = page.locator(".ask");
  const draft = page.locator(".composer:visible textarea");
  await draft.pressSequentially("half a thou");
  const toolResult = callCanvasTool(host, conversationId, "ask", { question: "Ship it?", options: [{ label: "Yes" }, { label: "No" }] });

  await expect(ask.getByRole("heading", { name: "Ship it?" })).toBeVisible();
  await page.keyboard.type("ght");
  await expect(draft).toHaveValue("half a thought");
  await expect(draft).toBeFocused();

  await ask.getByRole("radio", { name: "No", exact: true }).check();
  await page.locator(".sidebar h1").click();
  await page.keyboard.press(`${await primaryModifier(page)}+Shift+ArrowRight`);
  await expect(ask.getByRole("radio", { name: "No", exact: true })).toBeFocused();
  await page.keyboard.press("Enter");
  expect(await toolResult).toBe("The user chose: No");
});

test("the number on each option is the key that picks or ticks it, anywhere in the question but a text field", async ({ page }) => {
  await signIn(page, host);
  await page.goto(host.origin);
  const conversationId = await startConversation(page);
  const ask = page.locator(".ask");
  const toolResult = callCanvasTool(host, conversationId, "ask", {
    questions: [
      { question: "Which color?", options: [{ label: "Red" }, { label: "Blue", recommended: true }, { label: "Green" }] },
      { question: "Which sizes?", options: [{ label: "Small" }, { label: "Medium" }, { label: "Large" }], multiple: true },
    ],
  });

  await test.step("a number key picks its option, and one no option has does nothing", async () => {
    await expect(ask.getByRole("radio", { name: "Blue", exact: true })).toBeFocused();
    await expect(ask.locator(".ask-option-key")).toHaveText(["1", "2", "3"]);
    await page.keyboard.press("3");
    await expect(ask.getByRole("radio", { name: "Green", exact: true })).toBeChecked();
    await expect(ask.getByRole("radio", { name: "Green", exact: true })).toBeFocused();
    await page.keyboard.press("4");
    await page.keyboard.press("1");
    await expect(ask.getByRole("radio", { name: "Red", exact: true })).toBeChecked();
  });

  await test.step("in a text field the number is typed", async () => {
    const note = ask.getByRole("textbox", { name: /note/i });
    await note.focus();
    await page.keyboard.type("2 coats");
    await expect(note).toHaveValue("2 coats");
    await expect(ask.getByRole("radio", { name: "Red", exact: true })).toBeChecked();
    await page.keyboard.press("Enter");
  });

  await test.step("where several can be ticked, a number key ticks its option and unticks it again", async () => {
    await expect(ask.getByRole("checkbox", { name: "Small", exact: true })).toBeFocused();
    await page.keyboard.press("1");
    await page.keyboard.press("3");
    await page.keyboard.press("2");
    await page.keyboard.press("1");
    await expect(ask.getByRole("checkbox", { checked: true })).toHaveCount(2);
    await page.keyboard.press("Enter");
    await expect(ask.locator(".ask-review")).toContainText("Which sizes? Medium; Large");
    await page.keyboard.press("Enter");
  });

  expect(await toolResult).toBe('The user answered 2 questions:\n1. Which color?\n   The user chose: Red\n   Their note: 2 coats\n2. Which sizes?\n   The user chose: "Medium", "Large"');
  await openFromCanvasHistory(page, "2 questions: Which color?");
  await expect(ask.getByRole("radio", { name: "Red", exact: true })).toBeChecked();
  await expect(ask.locator(".ask-option-key"), "an answered question shows no keys").toHaveCount(0);
});
