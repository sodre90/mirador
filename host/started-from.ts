import { HostProblemError } from "../shared/host-problems.ts";
import type { CanvasItem, Conversation, StoredEvent } from "../shared/model.ts";
import type { ClientMessage, ServerMessage } from "../shared/protocol.ts";
import { nameSaysSomething, sharedConversationStandIn, type ShareBecameRoom, type ShareVisibility } from "../shared/shares.ts";
import { pageHistoryBefore, readersPageBefore, type HistoryPages } from "./low-data.ts";
import { conversationSeen } from "./person-view.ts";
import { canvasItemWithAssetsAt, frozenEventsSeen, scrubbed, sharedCanvasItemSeen, sharedConversationText, sharedEventsSeen, type CanvasAssetsMoved, type Scrubbing } from "./shared-view.ts";
import type { Store } from "./store.ts";

type StartedFromAsked = Extract<ClientMessage, { type: "room.started-from.load" }>;

/**
 * The conversation a share stops sharing as it becomes a room, as far and as its readers read it: as text for the room's
 * own agents, and by its title and pages for the readers, who may still read it from the room, and, `inRoom`, everyone
 * in the room above its messages.
 */
export function shareBecomingRoom(
  roomId: string,
  conversation: Conversation,
  events: StoredEvent[],
  pages: CanvasItem[],
  visibility: ShareVisibility,
  scrubbing: Scrubbing,
  inRoom: boolean,
): ShareBecameRoom {
  const standIn = sharedConversationStandIn(roomId);
  const title = scrubbed(conversation.title, scrubbing).trim();
  return {
    conversationId: conversation.id,
    visibility,
    throughSeq: events.at(-1)?.seq ?? 0,
    text: sharedConversationText(events, visibility, scrubbing),
    title: nameSaysSomething(title) ? title : "",
    pages: pages.flatMap((item) => {
      const seen = sharedCanvasItemSeen(item, scrubbing);
      return seen ? [{ ...seen, conversationId: standIn }] : [];
    }),
    inRoom,
  };
}

/**
 * A part of the conversation a room began as, for a person who may read it: by the share's stand-in, frozen as
 * the room began, at the share's visibility and scrubbed, its newest part with its title and pages as they were then.
 * A message still being written then is left out of any part that reaches it, as a reader who came then would not have
 * read it whole yet.
 */
export function startedFromPart(
  store: HistoryPages & Pick<Store, "startedFromReadBy" | "startedFromPages" | "findConversation">,
  scrubbingOf: (conversation: Conversation) => Scrubbing,
  personId: string,
  assets: CanvasAssetsMoved,
  { requestId, roomId, beforeSeq }: StartedFromAsked,
): ServerMessage {
  const startedFrom = store.startedFromReadBy(roomId, personId);
  if (!startedFrom) throw new HostProblemError({ code: "only-the-owner" });
  const conversation = store.findConversation(startedFrom.conversationId);
  if (!conversation) throw new HostProblemError({ code: "conversation-gone" });
  const afterTheRoomBegan = startedFrom.throughSeq + 1;
  const reachesWhereTheRoomBegan = beforeSeq === undefined || beforeSeq >= afterTheRoomBegan;
  const { events, hasEarlier } = reachesWhereTheRoomBegan ? pageHistoryBefore(store, conversation.id, afterTheRoomBegan) : readersPageBefore(store, conversation.id, beforeSeq);
  const scrubbing = scrubbingOf(conversation);
  const seen = reachesWhereTheRoomBegan
    ? frozenEventsSeen(events, startedFrom.visibility, scrubbing)
    : sharedEventsSeen(events, startedFrom.visibility, scrubbing);
  if (beforeSeq !== undefined) return { type: "room.started-from.earlier", requestId, roomId, beforeSeq, events: seen, hasEarlier };
  const frozen: Conversation = {
    ...conversationSeen(conversation, sharedConversationStandIn(roomId)),
    roomId,
    title: startedFrom.title,
    status: "idle",
    activity: null,
    updatedAt: events.at(-1)?.at ?? conversation.createdAt,
  };
  return {
    type: "room.started-from",
    requestId,
    roomId,
    conversation: frozen,
    events: seen,
    canvas: store.startedFromPages(roomId).map((item) => canvasItemWithAssetsAt(item, assets.owners, assets.readers)),
    hasEarlier,
  };
}
