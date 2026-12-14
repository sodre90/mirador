import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CanvasService } from "../host/canvas/service.ts";
import { loadConfig } from "../host/config.ts";
import { ConversationService } from "../host/conversations.ts";
import { Hub } from "../host/hub.ts";
import { Store } from "../host/store.ts";
import { SystemNotifications } from "../host/system-notifications.ts";
import type { AskItem } from "../shared/model.ts";

const scratch = mkdtempSync(join(tmpdir(), "mirador-written-past-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** A conversation whose answers come as the next message, with its canvas, on an agent that fails at once, so each message ends its turn quickly. */
function conversationWithItsCanvas() {
  const project = join(scratch, `project-${crypto.randomUUID()}`);
  mkdirSync(project);
  const store = new Store(":memory:");
  store.saveProfile({ id: "p1", name: "failing", harness: "claude", environment: "CLAUDE_CODE_EXECUTABLE=/usr/bin/false", prelaunch: "", model: null, mode: null, effort: null, bypassPermissions: false, askMode: "next-message", color: null, pluginsOff: [], createdAt: 1 });
  store.insertWorkspace({ id: "w1", name: "project", path: project, defaultLaunch: { harness: "claude", profileId: "p1" }, createdAt: 1 });
  const config = loadConfig({ MIRADOR_DATA_DIR: join(scratch, `data-${crypto.randomUUID()}`) });
  const notifications = new SystemNotifications(store, new Hub());
  const conversations = new ConversationService(store, new Hub(), config, {} as never, {} as never, {} as never, notifications);
  const canvas = new CanvasService(store, new Hub(), conversations, notifications, ["http://127.0.0.1:4601"]);
  conversations.seesAnswersAwaitedWith((itemId) => canvas.hasWaiter(itemId));
  conversations.closesQuestionsWrittenPastWith((conversationId) => canvas.closeAsksWrittenPast(conversationId));
  const { id } = conversations.create("w1", { harness: "claude", profileId: "p1" });
  const runtime = (conversations as any).runtime(id);
  const ask = (question: string) => canvas.openAsk(id, { question, options: [{ label: "Yes" }, { label: "No" }] });
  const statusOf = (item: AskItem) => store.findCanvasItem(item.id)?.status;
  const userMessages = () => store.listEvents(id).flatMap(({ event }) => (event.type === "user-message" ? [event] : []));
  const turnsEnded = async () => {
    while (runtime.running || runtime.queuedMessages.length > 0) await Bun.sleep(5);
  };
  return { store, conversations, canvas, id, runtime, ask, statusOf, userMessages, turnsEnded };
}

test("a message the user sends takes back the question asked before it, which then needs nobody", async () => {
  const { conversations, id, ask, statusOf, turnsEnded } = conversationWithItsCanvas();
  const question = ask("Which branch?");
  expect(conversations.get(id).waitingFor).toBe("question");
  await Bun.sleep(5);

  await conversations.send(id, "Use the main branch.", [], { authorId: "ada" });

  expect(statusOf(question)).toBe("cancelled");
  expect(conversations.get(id).pendingRequest).toBeNull();
  await turnsEnded();
  void conversations.shutdown();
});

test("a question asked after a message was queued is still open and needs the user once the queue goes out", async () => {
  const { conversations, id, runtime, ask, statusOf, userMessages, turnsEnded } = conversationWithItsCanvas();
  runtime.running = true;
  await conversations.send(id, "Next, update the docs.", [], { authorId: "ada", afterTurn: true });
  await Bun.sleep(5);
  const question = ask("Which branch?");

  runtime.running = false;
  (conversations as any).sendNextQueuedMessage(id);
  await turnsEnded();

  expect(userMessages()).toEqual([expect.objectContaining({ text: "Next, update the docs.", writtenAt: expect.any(Number) })]);
  expect(statusOf(question)).toBe("waiting");
  expect(conversations.get(id).waitingFor).toBe("question");
  void conversations.shutdown();
});

test("answering a question leaves open an older one only a script's message passed, which then needs the user", async () => {
  const { conversations, canvas, id, ask, statusOf, userMessages, turnsEnded } = conversationWithItsCanvas();
  const older = ask("Which branch?");
  await Bun.sleep(5);
  await conversations.send(id, "The tests finished.", [], { fromScript: true, fromMirador: true });
  await turnsEnded();
  await Bun.sleep(5);
  const newer = ask("Which name?");

  canvas.answer(newer.id, { label: "Yes" }, undefined, "ada");
  while (!userMessages().some((message) => message.answersQuestion === newer.id)) await Bun.sleep(5);
  await turnsEnded();

  expect(statusOf(newer)).toBe("answered");
  expect(statusOf(older)).toBe("waiting");
  expect(conversations.get(id).pendingRequest).toEqual(expect.objectContaining({ itemId: older.id }));
  void conversations.shutdown();
});

test("Mirador's continue at a usage limit's reset carries on the turn that asked a question, which stays open", async () => {
  const { conversations, id, runtime, ask, statusOf, userMessages, turnsEnded } = conversationWithItsCanvas();
  const question = ask("Which branch?");
  await Bun.sleep(5);
  runtime.usageLimit = { wait: { resetsAt: null, continuesAt: null } };

  conversations.continueAfterUsageLimit(id, { automatically: true });
  while (userMessages().length === 0) await Bun.sleep(5);
  await turnsEnded();

  expect(userMessages()).toEqual([expect.objectContaining({ text: "Continue where you left off.", continuesTurn: true })]);
  expect(statusOf(question)).toBe("waiting");
  expect(conversations.get(id).waitingFor).toBe("question");
  void conversations.shutdown();
});

test("trying again after an error carries on the turn that asked a question, which stays open", async () => {
  const { store, conversations, id, ask, statusOf, userMessages, turnsEnded } = conversationWithItsCanvas();
  const question = ask("Which branch?");
  await Bun.sleep(5);
  const failure = store.appendEvent(id, { type: "error", message: "The agent is overloaded.", continuable: true, endsTurn: true });

  conversations.tryAgainAfterError(id, failure.seq, "ada");
  while (userMessages().length === 0) await Bun.sleep(5);
  await turnsEnded();

  expect(userMessages()).toEqual([expect.objectContaining({ text: "Continue where you left off.", authorId: "ada", continuesTurn: true })]);
  expect(statusOf(question)).toBe("waiting");
  expect(conversations.get(id).waitingFor).toBe("question");
  void conversations.shutdown();
});

test("when the user last wrote in chat goes by when they wrote, leaves out answers and scripts' messages, and reads the same again", () => {
  const { store, conversations, id } = conversationWithItsCanvas();
  const pages = 2 * 20;
  for (let at = 0; at < pages; at++) store.appendEvent(id, { type: "user-message", text: `Message ${at}.`, authorId: "ada" });
  const last = store.appendEvent(id, { type: "user-message", text: "Use the main branch.", authorId: "ada" });
  store.appendEvent(id, { type: "user-message", text: "Written before the others, sent after them.", authorId: "ada", writtenAt: 1 });
  store.appendEvent(id, { type: "user-message", text: 'My answer to your question "Which name?": Yes', authorId: "ada", answersQuestion: "another-question" });
  for (let at = 0; at < pages; at++) store.appendEvent(id, { type: "user-message", text: "The tests finished.", fromScript: true });

  expect(store.userWroteInChatAt(id)).toBe(last.at);
  expect(store.userWroteInChatAt(id)).toBe(last.at);
  void conversations.shutdown();
});
