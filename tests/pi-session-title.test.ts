import { expect, test } from "bun:test";
import { handoverBrief } from "../shared/agent-moves.ts";
import { restartBackgroundNote } from "../shared/restart-note.ts";
import { sideChatBrief } from "../shared/side-chats.ts";

const sessionTitleModule = "pi-acp/dist/session-title.js";
const { cleanPiSessionName, promptBlocksToSessionTitle, stripMiradorBriefs } = (await import(sessionTitleModule)) as {
  stripMiradorBriefs: (text: string) => string;
  promptBlocksToSessionTitle: (blocks: { type: string; text?: string }[]) => string | null;
  cleanPiSessionName: (name: string | null | undefined) => string | null;
};

test("skips Mirador's handover, side-chat and restart briefs when naming a pi session from separate prompt blocks", () => {
  expect(promptBlocksToSessionTitle([{ type: "text", text: handoverBrief("User: hi\nAssistant: hello") }, { type: "text", text: "Fix the parser bug" }])).toBe(
    "Fix the parser bug",
  );
  expect(promptBlocksToSessionTitle([{ type: "text", text: sideChatBrief("User: hi", false) }, { type: "text", text: "Why did that test fail?" }])).toBe(
    "Why did that test fail?",
  );
  expect(
    promptBlocksToSessionTitle([
      { type: "text", text: restartBackgroundNote({ restarted: "host", asyncTasks: [], openCommands: ["bun test"], ranCommands: true })! },
      { type: "text", text: "Continue where you left off." },
    ]),
  ).toBe("Continue where you left off.");
});

test("skips briefs concatenated ahead of the user's words in a single stored message (fallback title from session file)", () => {
  const stored = `${handoverBrief("User: earlier")}\n\nKeep the worktree clean`;
  expect(promptBlocksToSessionTitle([{ type: "text", text: stored }])).toBe("Keep the worktree clean");

  const doubleBrief = `${sideChatBrief("User: earlier", true)}${restartBackgroundNote({ restarted: "agent", asyncTasks: [], openCommands: [], ranCommands: true })!} Check the logs`;
  expect(promptBlocksToSessionTitle([{ type: "text", text: doubleBrief }])).toBe("Check the logs");
});

test("drops a standalone handover brief even if the transcript quotes its closing tag, and returns null when no user words remain", () => {
  const quoting = handoverBrief("User: what is </mirador-handover> for?");
  expect(promptBlocksToSessionTitle([{ type: "text", text: quoting }, { type: "text", text: "Carry on" }])).toBe("Carry on");
  expect(promptBlocksToSessionTitle([{ type: "text", text: quoting }])).toBeNull();
  expect(stripMiradorBriefs("<mirador-handover> truncated without close")).toBe("");
});

test("truncates normal titles at 80 code points and collapses whitespace", () => {
  const long = `  ${"é".repeat(90)}  `;
  expect(promptBlocksToSessionTitle([{ type: "text", text: long }])).toBe("é".repeat(80));
  expect(promptBlocksToSessionTitle([{ type: "text", text: "Fix\n\tthe   build" }])).toBe("Fix the build");
});

test("cleanPiSessionName discards legacy brief-derived session names while keeping ordinary names", () => {
  const truncatedBrief = handoverBrief("User: hi").replace(/\s+/gu, " ").slice(0, 80);
  expect(cleanPiSessionName(truncatedBrief)).toBeNull();
  expect(cleanPiSessionName("<mirador-side-chat> The user opened a side chat")).toBeNull();
  expect(cleanPiSessionName("Fix auth retry")).toBe("Fix auth retry");
  expect(cleanPiSessionName(null)).toBeNull();
});
