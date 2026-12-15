import type { CanvasItem } from "./model.ts";
import type { RoomInviteLetsIn, RoomRole } from "./rooms.ts";

/**
 * How much of the agent's work the readers of a shared conversation see: the prompts, the replies and the pages; those
 * and each step's title; or everything, the steps' contents too. Whatever looks like a secret is masked in each.
 */
export type ShareVisibility = "replies" | "steps" | "everything";

export const SHARE_VISIBILITIES: ShareVisibility[] = ["replies", "steps", "everything"];

export const DEFAULT_SHARE_VISIBILITY: ShareVisibility = "steps";

export const isShareVisibility = (value: unknown): value is ShareVisibility => SHARE_VISIBILITIES.includes(value as ShareVisibility);

/** What a room that shares one of the owner's conversations shares, and how; its people only read it. */
export interface ConversationShare {
  /** The conversation it shares; its readers know it by sharedConversationStandIn alone. */
  conversationId: string;
  visibility: ShareVisibility;
  /** When it stops, in epoch milliseconds; null while it lasts until the owner stops it. */
  expiresAt: number | null;
}

/**
 * What a room that shares one canvas page of the owner's conversation shares: that page alone, as it is, until when. Its
 * readers see the page and nothing else of the conversation, not even its title; to them it names the conversation by
 * sharedConversationStandIn.
 */
export interface PageShare {
  conversationId: string;
  /** The canvas page (a show item) it shares. */
  itemId: string;
  expiresAt: number | null;
}

/** Whether a room shares something of the owner's, a conversation or a page, so its people only read. */
export const isShareRoom = (room: { shares?: ConversationShare; sharesPage?: PageShare } | undefined) => room?.shares !== undefined || room?.sharesPage !== undefined;

/** Whether a share's name or title tells its readers anything: not as only the dot, ~ or mask a folder or a secret scrubs to. */
export const nameSaysSomething = (name: string) => /[\p{L}\p{N}\p{Extended_Pictographic}]/u.test(name);

/** How many read a share now, and how many wait at its door for the owner to let them in. */
export interface ShareCounts {
  readers: number;
  waiting: number;
}

/** How many read `room` and wait at its door; null when there is no share. */
export const shareCountsOf = (
  room: { id: string; people: unknown[] } | undefined,
  joiners: readonly { roomId: string }[],
): ShareCounts | null =>
  room ? { readers: room.people.length, waiting: joiners.filter(({ roomId }) => roomId === room.id).length } : null;

/** How many people read each canvas page the owner shares, and wait at its door, by the page. */
export const readersOfSharedPages = (
  rooms: readonly { id: string; sharesPage?: PageShare; people: unknown[] }[],
  joiners: readonly { roomId: string }[] = [],
) =>
  new Map(
    rooms.flatMap((room) =>
      room.sharesPage ? [[room.sharesPage.itemId, shareCountsOf(room, joiners)!] as const] : [],
    ),
  );

/** The conversation a room began as when its share became it: as far as its readers had read it, and as they read it. */
export interface ShareBecameRoom {
  conversationId: string;
  visibility: ShareVisibility;
  /** Its last event when the share became the room. */
  throughSeq: number;
  /** It as the room's own agents are told of it: scrubbed, at the share's visibility. */
  text: string;
  /**
   * Its title and pages as its readers saw them then, scrubbed; they read it from the room as it was. No title when the
   * scrubbed one says nothing, as one that was only the owner's folder.
   */
  title: string;
  pages: CanvasItem[];
  /** Whether the room shows it, read only, above its own messages, to the owner and everyone in the room, whenever they came. */
  inRoom: boolean;
}

/** The conversation a room began as, as a person who may read it knows it from the room. */
export interface RoomStartedFrom {
  title: string;
  /** Whether the room shows it above its own messages; otherwise only those who read the share open it from the room. */
  inRoom: boolean;
}

/** What the readers of a share know its conversation by, which names none of the owner's. */
export const sharedConversationStandIn = (roomId: string) => `${roomId}/shared`;

/** How long a share lasts from when the owner starts or changes it: a week, a month, or until they stop it. */
export type ShareLasting = "7-days" | "30-days" | "until-stopped";

export const SHARE_LASTINGS: ShareLasting[] = ["7-days", "30-days", "until-stopped"];

export const DEFAULT_SHARE_LASTING: ShareLasting = "30-days";

export const isShareLasting = (value: unknown): value is ShareLasting => SHARE_LASTINGS.includes(value as ShareLasting);

const DAY_MS = 24 * 60 * 60 * 1000;

const DAYS_LASTED: Record<Exclude<ShareLasting, "until-stopped">, number> = { "7-days": 7, "30-days": 30 };

/** When a share started or changed at `now` stops; null when it lasts until the owner stops it. */
export const shareExpiresAt = (lasting: ShareLasting, now: number) => (lasting === "until-stopped" ? null : now + DAYS_LASTED[lasting] * DAY_MS);

/**
 * When a share the owner saves at `now` stops: as the `lasting` they picked says, or, with none picked, when it stops
 * already; a new share with none picked lasts as `lastingByDefault` says.
 */
export const shareExpiresAfterSaving = (lasting: ShareLasting | null, current: Pick<ConversationShare, "expiresAt"> | undefined, lastingByDefault: ShareLasting, now: number) =>
  lasting === null && current ? current.expiresAt : shareExpiresAt(lasting ?? lastingByDefault, now);

/** The owner's pick of keeping a share lasting as it does. */
export const AS_IT_LASTS = "as-it-lasts";

export type ShareLastingPick = ShareLasting | typeof AS_IT_LASTS;

/**
 * What the owner may pick for how long a share lasts: the lengths for a new one; for one shared already, first what it
 * lasts now, then each length from now, its own too, as renewing it; but not until stopped again for a share that lasts so.
 */
export const shareLastingPicks = (current: Pick<ConversationShare, "expiresAt"> | undefined): ShareLastingPick[] =>
  current === undefined ? SHARE_LASTINGS : [AS_IT_LASTS, ...SHARE_LASTINGS.filter((each) => current.expiresAt !== null || each !== "until-stopped")];

/** How an invite lets its people in: as asked, but into a share only as readers. */
export const invitedInto = (room: { shares?: ConversationShare; sharesPage?: PageShare } | undefined, asked: { role: RoomRole; letsIn: RoomInviteLetsIn }): { role: RoomRole; letsIn: RoomInviteLetsIn } =>
  isShareRoom(room) ? { role: "guest", letsIn: asked.letsIn } : asked;

const LINK_READER_PREFIX = "link-reader:";

/** Ephemeral socket identity for an anonymous browser reading via a share's secret link; never stored in people or devices. */
export const linkReaderPersonId = (roomId: string) => `${LINK_READER_PREFIX}${roomId}`;

/** The share room id if `personId` is an ephemeral secret-link reader, or null for any stored person. */
export const linkReaderRoomIdOf = (personId: string): string | null =>
  personId.startsWith(LINK_READER_PREFIX) ? personId.slice(LINK_READER_PREFIX.length) : null;
