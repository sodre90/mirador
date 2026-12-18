import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { addWorkspace, answerCanvasQuestion, sendMessage, signIn, startConversation, waitForTurnToEnd } from "./helpers.ts";
import { FakeClaudeApi, fakeClaudeEnvironment } from "./fake-claude-api.ts";
import { TestHost } from "./test-host.ts";

const api = new FakeClaudeApi();
const host = new TestHost({ environment: () => fakeClaudeEnvironment(api) });
let page: Page;

test.describe.configure({ mode: "serial" });

test.beforeAll(async ({ browser }) => {
  api.limited = false;
  await api.start();
  await host.start();
  page = await browser.newPage();
});

test.afterAll(async () => {
  await page.close();
  await host.stop();
  await host.cleanUp();
  api.stop();
});

/** The notes Claude Code keeps beside tool results for its auto mode classifier, from every transcript of the test host's sessions. */
function classifierNotes(): string[] {
  const projects = join(host.claudeConfigDir, "projects");
  const transcripts = readdirSync(projects, { recursive: true, encoding: "utf8" }).filter((path) => path.endsWith(".jsonl"));
  return transcripts.flatMap((path) =>
    readFileSync(join(projects, path), "utf8")
      .split("\n")
      .filter(Boolean)
      .flatMap((line) => {
        const note = (JSON.parse(line) as { hostClassifierContext?: unknown }).hostClassifierContext;
        return typeof note === "string" ? [note] : [];
      }),
  );
}

test("an answer the user gives while Claude Code waits reaches its auto mode classifier as the host's note, and not the agent", async () => {
  await signIn(page, host);
  await addWorkspace(page, host.projectDir);
  await startConversation(page);
  await sendMessage(page, 'CALL mcp__canvas__ask {"question": "What next with the commit?", "options": [{"label": "Push it to origin main"}, {"label": "Leave it"}]}');
  await answerCanvasQuestion(page, "Push it to origin main");
  await waitForTurnToEnd(page);

  await expect.poll(classifierNotes, { timeout: 30_000 }).toEqual([
    'The user answered this question themselves in the Mirador canvas while the agent waited; the agent did not choose for them. Question: "What next with the commit?". Answer: "Push it to origin main".',
  ]);
  expect(api.history.flat().join("\n")).not.toContain("the agent did not choose for them");
});
