/**
 * How much of the agent's work the readers of a shared conversation see: the prompts, the replies and the pages; those
 * and each step's title; or everything, the steps' contents too. Whatever looks like a secret is masked in each.
 */
export type ShareVisibility = "replies" | "steps" | "everything";

export const SHARE_VISIBILITIES: ShareVisibility[] = ["replies", "steps", "everything"];

export const DEFAULT_SHARE_VISIBILITY: ShareVisibility = "steps";

export const isShareVisibility = (value: unknown): value is ShareVisibility => SHARE_VISIBILITIES.includes(value as ShareVisibility);
