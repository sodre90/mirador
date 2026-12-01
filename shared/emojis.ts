import { EMOJI_CATEGORIES, EMOJIS_BY_CATEGORY, STANDARD_EMOJIS, type EmojiCategory, type StandardEmoji } from "./emoji-data.ts";
import { customEmojiToken, isRoomEmojiName, type RoomCustomEmoji } from "./room-emojis.ts";

export { EMOJI_CATEGORIES, EMOJIS_BY_CATEGORY, STANDARD_EMOJIS, type EmojiCategory, type StandardEmoji };

export const SKIN_TONES = ["", "\u{1F3FB}", "\u{1F3FC}", "\u{1F3FD}", "\u{1F3FE}", "\u{1F3FF}"] as const;
export type SkinTone = (typeof SKIN_TONES)[number];

export const isSkinTone = (value: unknown): value is SkinTone => SKIN_TONES.includes(value as SkinTone);

export const QUICK_REACT_EMOJIS = ["👍", "❤️", "😂", "🎉", "👀", "🚀"] as const;

export const MAX_REACTIONS_PER_MESSAGE_EMOJIS = 20;
export const MAX_REACTION_EMOJI_LENGTH = 40;

const SHORTCODE_TO_EMOJI = new Map<string, string>();
const EMOJI_BY_GLYPH = new Map<string, StandardEmoji>();

for (const item of STANDARD_EMOJIS) {
  EMOJI_BY_GLYPH.set(item.emoji, item);
  if (!SHORTCODE_TO_EMOJI.has(item.name)) SHORTCODE_TO_EMOJI.set(item.name, item.emoji);
  for (const alias of item.aliases) {
    if (!SHORTCODE_TO_EMOJI.has(alias)) SHORTCODE_TO_EMOJI.set(alias, item.emoji);
  }
}

/** Applies a Fitzpatrick skin tone modifier to a base emoji that supports skin tones. */
export function applySkinTone(emoji: string, tone: SkinTone, supportsSkinTone?: boolean): string {
  if (!tone) return emoji;
  const supported = supportsSkinTone ?? EMOJI_BY_GLYPH.get(emoji)?.skinTone ?? false;
  if (!supported) return emoji;
  const zwj = emoji.indexOf("\u200D");
  if (zwj > 0) {
    const first = emoji.slice(0, zwj).replace(/\uFE0F$/, "");
    return `${first}${tone}${emoji.slice(zwj)}`;
  }
  return `${emoji.replace(/\uFE0F$/, "")}${tone}`;
}

/** Resolves a standard shortcode (`"thumbsup"`, `":thumbsup:"`, `":+1:"`) to its Unicode emoji, or null. */
export function standardEmojiForShortcode(raw: string): string | null {
  const trimmed = raw.trim().toLowerCase();
  const stripped = trimmed.startsWith(":") && trimmed.endsWith(":") && trimmed.length > 2 ? trimmed.slice(1, -1) : trimmed;
  return SHORTCODE_TO_EMOJI.get(stripped) ?? null;
}

const CUSTOM_TOKEN_EXACT = /^:([a-z0-9][a-z0-9_-]{0,31}):$/;

/** If `value` is a `:custom_name:` token, returns the inner name; otherwise null. */
export function customEmojiNameInToken(value: string): string | null {
  const match = CUSTOM_TOKEN_EXACT.exec(value);
  return match ? match[1]! : null;
}

const graphemeSegmenter = new Intl.Segmenter("en", { granularity: "grapheme" });
const HAS_PICTOGRAPH = /\p{Extended_Pictographic}/u;
const FLAG_PAIR = /^\p{Regional_Indicator}{2}$/u;
const KEYCAP = /^[0-9#*]\uFE0F?\u20E3$/u;

/** True when `value` is a single Unicode emoji grapheme cluster (including skin tones, ZWJ sequences, flags, and keycaps). */
export function isSingleUnicodeEmoji(value: string): boolean {
  if (!value || value.length > MAX_REACTION_EMOJI_LENGTH || /\s/.test(value)) return false;
  let count = 0;
  for (const _ of graphemeSegmenter.segment(value)) {
    count += 1;
    if (count > 1) return false;
  }
  if (count !== 1) return false;
  return HAS_PICTOGRAPH.test(value) || FLAG_PAIR.test(value) || KEYCAP.test(value);
}

/**
 * Validates and normalizes an emoji reaction: accepts a single Unicode emoji, a standard `:shortcode:` (resolved to Unicode),
 * or a custom `:name:` token present in `customEmojiNames` (when provided). Returns null when invalid.
 */
export function normalizeReactionEmoji(raw: string, customEmojiNames?: ReadonlySet<string>): string | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_REACTION_EMOJI_LENGTH) return null;
  const customName = customEmojiNameInToken(trimmed);
  if (customName !== null) {
    if (customEmojiNames !== undefined && customEmojiNames.has(customName)) return customEmojiToken(customName);
    const standard = standardEmojiForShortcode(customName);
    if (standard) return standard;
    if (customEmojiNames === undefined && isRoomEmojiName(customName)) return customEmojiToken(customName);
    return null;
  }
  if (isSingleUnicodeEmoji(trimmed)) return trimmed;
  if (/^[a-z0-9_+-]{1,32}$/i.test(trimmed)) {
    return standardEmojiForShortcode(trimmed);
  }
  return null;
}

/** A `:shortcode` being typed at the caret: where the `:` starts and the query after it (2+ chars). */
export function emojiShortcodeAt(text: string, caret: number): { start: number; query: string } | null {
  const before = text.slice(0, caret);
  const match = /(?:^|[\s([{"']):([a-z0-9_+-]{2,32})$/i.exec(before);
  if (!match) return null;
  const query = match[1]!;
  return { start: before.length - query.length - 1, query: query.toLowerCase() };
}

/** Replaces the `:shortcode` at the caret with `insertion` (Unicode emoji or `:custom:` token) and places the caret after it. */
export function withEmojiShortcode(text: string, caret: number, insertion: string): { text: string; caret: number } {
  const found = emojiShortcodeAt(text, caret);
  if (!found) return { text, caret };
  const before = text.slice(0, found.start);
  const afterRaw = text.slice(caret);
  const after = afterRaw.startsWith(":") ? afterRaw.slice(1) : afterRaw;
  const needsSpace = after === "" || !/^[\s.,!?;:)\]}]/.test(after);
  const inserted = needsSpace ? `${insertion} ` : insertion;
  return { text: before + inserted + after, caret: before.length + inserted.length };
}

export type EmojiSearchMatch =
  | { kind: "custom"; emoji: RoomCustomEmoji; token: string }
  | { kind: "standard"; item: StandardEmoji; glyph: string };

function scoreTextMatch(query: string, primary: string, aliases: readonly string[], keywords: readonly string[]): number {
  if (primary === query) return 100;
  if (aliases.includes(query)) return 95;
  if (primary.startsWith(query)) return 80;
  if (aliases.some((alias) => alias.startsWith(query))) return 75;
  if (primary.includes(query)) return 60;
  if (aliases.some((alias) => alias.includes(query))) return 55;
  if (keywords.some((keyword) => keyword.startsWith(query))) return 45;
  if (keywords.some((keyword) => keyword.includes(query))) return 35;
  return 0;
}

/** Searches custom room emojis and standard Unicode emojis, ranked by relevance. */
export function searchEmojis(
  rawQuery: string,
  options: { customEmojis?: readonly RoomCustomEmoji[]; skinTone?: SkinTone; limit?: number } = {},
): EmojiSearchMatch[] {
  const query = rawQuery.trim().toLowerCase().replace(/^:+|:+$/g, "");
  const { customEmojis = [], skinTone = "", limit = 48 } = options;
  if (!query) {
    const results: EmojiSearchMatch[] = [];
    for (const emoji of customEmojis) {
      results.push({ kind: "custom", emoji, token: customEmojiToken(emoji.name) });
      if (results.length >= limit) return results;
    }
    for (const item of STANDARD_EMOJIS) {
      results.push({ kind: "standard", item, glyph: applySkinTone(item.emoji, skinTone, item.skinTone) });
      if (results.length >= limit) return results;
    }
    return results;
  }

  const scored: { score: number; match: EmojiSearchMatch }[] = [];
  for (const emoji of customEmojis) {
    const score = scoreTextMatch(query, emoji.name, [], []);
    if (score > 0) scored.push({ score: score + 2, match: { kind: "custom", emoji, token: customEmojiToken(emoji.name) } });
  }
  for (const item of STANDARD_EMOJIS) {
    const score = scoreTextMatch(query, item.name, item.aliases, item.keywords);
    if (score > 0) {
      scored.push({ score, match: { kind: "standard", item, glyph: applySkinTone(item.emoji, skinTone, item.skinTone) } });
    }
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit).map(({ match }) => match);
}

const CUSTOM_TOKEN_GLOBAL = /:([a-z0-9][a-z0-9_-]{0,31}):/g;

export type TextOrCustomEmoji = { kind: "text"; text: string } | { kind: "emoji"; emoji: RoomCustomEmoji };

/** Splits text on `:custom_name:` tokens present in `customEmojis`, leaving unknown `:words:` untouched. */
export function splitCustomEmojiTokens(text: string, customEmojis: ReadonlyMap<string, RoomCustomEmoji>): TextOrCustomEmoji[] {
  if (customEmojis.size === 0 || !text.includes(":")) return [{ kind: "text", text }];
  const pieces: TextOrCustomEmoji[] = [];
  let cursor = 0;
  for (const match of text.matchAll(CUSTOM_TOKEN_GLOBAL)) {
    const found = customEmojis.get(match[1]!);
    if (!found) continue;
    const index = match.index!;
    if (index > cursor) pieces.push({ kind: "text", text: text.slice(cursor, index) });
    pieces.push({ kind: "emoji", emoji: found });
    cursor = index + match[0].length;
  }
  if (pieces.length === 0) return [{ kind: "text", text }];
  if (cursor < text.length) pieces.push({ kind: "text", text: text.slice(cursor) });
  return pieces;
}
