import type { Conversation } from "../shared/model.ts";
import { shownTitle } from "./shown-title.ts";

/** The conversation a fork came from, as the fork's header names it; `conversationId` is null once that one is deleted. */
export interface ForkOrigin {
  title: string;
  conversationId: string | null;
}

export function forkOriginOf({ forkOf }: Pick<Conversation, "forkOf">, conversations: readonly Conversation[]): ForkOrigin | null {
  if (!forkOf) return null;
  const origin = conversations.find(({ id }) => id === forkOf.conversationId);
  return origin ? { title: shownTitle(origin), conversationId: origin.id } : { title: shownTitle({ title: forkOf.title, titleSetByUser: false }), conversationId: null };
}
