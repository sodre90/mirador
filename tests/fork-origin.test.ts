import { expect, test } from "bun:test";
import { UNTITLED, type Conversation } from "../shared/model.ts";
import { forkOriginOf } from "../web/fork-origin.ts";
import { t } from "../web/i18n/index.ts";

const conversation = (id: string, title: string, changes: Partial<Conversation> = {}) => ({ id, title, titleSetByUser: false, ...changes }) as Conversation;

test("a conversation that isn't a fork names no origin", () => {
  expect(forkOriginOf(conversation("c1", "Plan the trip"), [])).toBeNull();
});

test("a fork names its original as it is titled now, to open it", () => {
  const original = conversation("c1", "Plan the summer trip");
  const fork = conversation("c2", "Book the hotels", { forkOf: { conversationId: "c1", title: "Plan the trip" } });
  expect(forkOriginOf(fork, [original, fork])).toEqual({ title: "Plan the summer trip", conversationId: "c1" });
});

test("a fork whose original was deleted names it by its title at the fork, with nothing to open", () => {
  const fork = conversation("c2", "Book the hotels", { forkOf: { conversationId: "c1", title: "Plan the trip" } });
  expect(forkOriginOf(fork, [fork])).toEqual({ title: "Plan the trip", conversationId: null });
  const ofUntitled = conversation("c3", "Fork", { forkOf: { conversationId: "c1", title: UNTITLED } });
  expect(forkOriginOf(ofUntitled, [ofUntitled])?.title).toBe(t.shell.conversationTitle.untitled);
});
