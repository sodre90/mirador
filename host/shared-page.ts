import { HostProblemError } from "../shared/host-problems.ts";
import type { Conversation, ShowItem } from "../shared/model.ts";
import type { ClientMessage, ServerMessage } from "../shared/protocol.ts";
import { linkReaderRoomIdOf, sharedConversationStandIn } from "../shared/shares.ts";
import { isReadable } from "./person-view.ts";
import { canvasItemWithAssetsAt, sharedCanvasItemSeen, type CanvasAssetsMoved, type Scrubbing } from "./shared-view.ts";
import type { Store } from "./store.ts";

type SharedPageAsked = Extract<ClientMessage, { type: "room.shared-page.load" }>;

/**
 * The page a room shares, for a person in it while the share lasts: the show item alone, scrubbed as shared pages are,
 * loading its libraries where the reader's page does, by the room's stand-in; none once the page or its conversation is gone.
 */
export function sharedPagePart(
  store: Pick<Store, "findRoom" | "findCanvasItem" | "findConversation"> & Partial<Pick<Store, "shareLinkSecretOf">>,
  scrubbingOf: (conversation: Conversation) => Scrubbing,
  personId: string,
  assets: CanvasAssetsMoved,
  { requestId, roomId }: SharedPageAsked,
): ServerMessage {
  const room = store.findRoom(roomId);
  const share = room?.sharesPage;
  const admitted =
    room !== undefined &&
    (room.people.some((person) => person.personId === personId) ||
      (linkReaderRoomIdOf(personId) === room.id && (store.shareLinkSecretOf?.(room.id) ?? null) !== null));
  if (!share || !admitted) throw new HostProblemError({ code: "only-the-owner" });
  const answer = (item: ShowItem | null): ServerMessage => ({ type: "room.shared-page", requestId, roomId, item });
  const item = store.findCanvasItem(share.itemId);
  const conversation = store.findConversation(share.conversationId);
  if (!isReadable(share) || item?.kind !== "show" || item.conversationId !== share.conversationId || !conversation) return answer(null);
  const seen = sharedCanvasItemSeen(item, scrubbingOf(conversation));
  if (seen?.kind !== "show") return answer(null);
  return answer({ ...(canvasItemWithAssetsAt(seen, assets.owners, assets.readers) as ShowItem), conversationId: sharedConversationStandIn(roomId) });
}
