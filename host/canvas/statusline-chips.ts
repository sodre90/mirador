import { statuslineChipLevels, type ContextHint, type ConversationSpend, type SpendEntry, type StatuslineChip } from "../../shared/canvas-plugins.ts";

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

const isCost = (value: unknown): value is NonNullable<StatuslineChip["cost"]> =>
  isObject(value) && typeof value.amount === "number" && Number.isFinite(value.amount) && value.amount >= 0 && typeof value.currency === "string" && /^[A-Z]{3}$/.test(value.currency);

const spendEntryOf = (value: unknown): SpendEntry | null => {
  if (!isObject(value) || typeof value.at !== "number" || !Number.isFinite(value.at)) return null;
  const at = value.at;
  return isCost(value) ? { at, amount: value.amount, currency: value.currency } : null;
};

function chipOf(value: unknown): StatuslineChip | null {
  if (!isObject(value) || typeof value.text !== "string" || !value.text.trim()) return null;
  const { text, hint, level, stale, cost, opensWindow } = value;
  return {
    text,
    ...(typeof hint === "string" && hint && { hint }),
    ...(statuslineChipLevels.includes(level as never) && { level: level as StatuslineChip["level"] }),
    ...(stale === true && { stale: true }),
    ...(isCost(cost) && { cost: { amount: cost.amount, currency: cost.currency } }),
    ...(opensWindow === true && { opensWindow: true as const }),
    ...(isObject(opensWindow) && "action" in opensWindow && { opensWindow: { action: opensWindow.action } }),
  };
}

/** The chips a plugin's statusline hook gave that Mirador can draw, with only what it draws of them; a chip without text is left out. */
export function validStatuslineChips(given: unknown): StatuslineChip[] {
  if (!Array.isArray(given)) throw new Error("statusline() must return an array of chips, each with its text.");
  return given.flatMap((each) => chipOf(each) ?? []);
}

/** What Mirador shows of a plugin's advice on the context: null for none, or for advice without text. */
export function validContextHint(given: unknown): ContextHint | null {
  if (given === null || given === undefined) return null;
  if (!isObject(given) || typeof given.text !== "string") throw new Error("contextHint() must return null or a hint with its text.");
  if (!given.text.trim()) return null;
  return { text: given.text, ...(given.action === "compact" && { action: "compact" as const }) };
}

/** What Mirador uses of a plugin's conversation spend: null when the plugin gives none or neither entries nor a valid total. */
export function validConversationSpend(given: unknown): ConversationSpend | null {
  if (given === null || given === undefined) return null;
  if (!isObject(given)) throw new Error("conversationSpend() must return null or an object with entries or total.");
  const entries = Array.isArray(given.entries) ? given.entries.flatMap((each) => spendEntryOf(each) ?? []) : undefined;
  const total = isCost(given.total) ? { amount: given.total.amount, currency: given.total.currency } : undefined;
  if (entries === undefined && total === undefined) return null;
  return { ...(entries !== undefined && { entries }), ...(total !== undefined && { total }) };
}
