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
