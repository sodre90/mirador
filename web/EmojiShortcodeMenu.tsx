import { flushSync } from "react-dom";
import { useMemo, useState, type KeyboardEvent, type RefObject } from "react";
import { emojiShortcodeAt, searchEmojis, withEmojiShortcode, type EmojiSearchMatch } from "../shared/emojis.ts";
import type { RoomCustomEmoji } from "../shared/room-emojis.ts";
import { t } from "./i18n/index.ts";
import { readEmojiSkinTone, rememberRecentEmoji, roomEmojiAddress } from "./room-emojis.ts";
import { SuggestionList, suggestionAttributes, suggestionKey, usePickedSuggestion } from "./SuggestionList.tsx";

const LIST_ID = "emoji-shortcodes";
const MAX_SUGGESTIONS = 8;

const keyOfMatch = (match: EmojiSearchMatch) => (match.kind === "custom" ? `custom:${match.emoji.id}` : `std:${match.item.name}`);

/**
 * Suggests Unicode and room custom emojis as the user types `:shortcode` in a composer:
 * ↑/↓ pick, Tab or Enter inserts, Esc puts the list away.
 */
export function useEmojiShortcodeMenu({
  text,
  caret,
  setText,
  setCaret,
  textarea,
  roomId,
  customEmojis = [],
}: {
  text: string;
  caret: number;
  setText: (text: string) => void;
  setCaret: (caret: number) => void;
  textarea: RefObject<HTMLTextAreaElement | null>;
  roomId?: string;
  customEmojis?: readonly RoomCustomEmoji[];
}) {
  const shortcode = emojiShortcodeAt(text, caret);
  const query = shortcode?.query ?? null;
  const skinTone = query !== null ? readEmojiSkinTone() : "";
  const suggestions = useMemo(
    () => (query === null ? [] : searchEmojis(query, { customEmojis, skinTone, limit: MAX_SUGGESTIONS })),
    [query, customEmojis, skinTone],
  );
  const [dismissedAt, setDismissedAt] = useState<string | null>(null);
  const { pickedIndex, move } = usePickedSuggestion(suggestions.length, query);
  const open = suggestions.length > 0 && dismissedAt !== text;

  const take = (match: EmojiSearchMatch) => {
    const inserted = match.kind === "custom" ? match.token : match.glyph;
    rememberRecentEmoji(inserted);
    const next = withEmojiShortcode(text, caret, inserted);
    flushSync(() => {
      setText(next.text);
      setCaret(next.caret);
    });
    textarea.current?.focus();
    textarea.current?.setSelectionRange(next.caret, next.caret);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    const key = open ? suggestionKey(event) : null;
    if (!key) return false;
    if (key === "next") move(1);
    else if (key === "previous") move(-1);
    else if (key === "dismiss") setDismissedAt(text);
    else take(suggestions[pickedIndex]!);
    event.preventDefault();
    return true;
  };

  const menu = open ? (
    <SuggestionList
      id={LIST_ID}
      label={t.emojis.shortcodeMenu}
      className="emoji-shortcodes"
      items={suggestions}
      keyOf={keyOfMatch}
      pickedIndex={pickedIndex}
      onPick={take}
    >
      {(match) =>
        match.kind === "custom" && roomId ? (
          <span className="emoji-suggestion">
            <img className="emoji-suggestion-img" src={roomEmojiAddress(roomId, match.emoji.id)} alt={match.token} />
            <span className="emoji-suggestion-code">{match.token}</span>
          </span>
        ) : match.kind === "standard" ? (
          <span className="emoji-suggestion">
            <span className="emoji-suggestion-glyph">{match.glyph}</span>
            <span className="emoji-suggestion-code">:{match.item.name}:</span>
          </span>
        ) : null
      }
    </SuggestionList>
  ) : null;

  return { open, onKeyDown, textareaAttributes: suggestionAttributes(LIST_ID, open, pickedIndex), menu };
}
