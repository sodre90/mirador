import { flushSync } from "react-dom";
import { useMemo, useState, type KeyboardEvent, type RefObject } from "react";
import { roomReferenceAt, searchRoomReferences, withRoomReference, type RoomReferenceSuggestion } from "../shared/room-references.ts";
import { t } from "./i18n/index.ts";
import { LineIcon } from "./LineIcon.tsx";
import { SuggestionList, suggestionAttributes, suggestionKey, usePickedSuggestion } from "./SuggestionList.tsx";

const LIST_ID = "room-references";
const MAX_SUGGESTIONS = 8;

const keyOfSuggestion = (item: RoomReferenceSuggestion) =>
  item.kind === "thread" ? `thread:${item.threadId ?? item.seq}` : `msg:${item.seq}`;

/**
 * Suggests room messages (`#118`) and threads (`thread #118`) as the user types `#` in a room or thread composer:
 * ↑/↓ pick, Tab or Enter inserts, Esc puts the list away.
 */
export function useRoomReferenceMenu({
  text,
  caret,
  setText,
  setCaret,
  textarea,
  candidates,
}: {
  text: string;
  caret: number;
  setText: (text: string) => void;
  setCaret: (caret: number) => void;
  textarea: RefObject<HTMLTextAreaElement | null>;
  candidates: readonly RoomReferenceSuggestion[];
}) {
  const found = roomReferenceAt(text, caret);
  const query = found?.query ?? null;
  const suggestions = useMemo(
    () => (query === null ? [] : searchRoomReferences(query, candidates, MAX_SUGGESTIONS)),
    [query, candidates],
  );
  const [dismissedAt, setDismissedAt] = useState<string | null>(null);
  const { pickedIndex, move } = usePickedSuggestion(suggestions.length, query);
  const alreadyExactOnly = query !== null && suggestions.length === 1 && suggestions[0]!.token.toLowerCase() === `#${query.toLowerCase()}`;
  const open = suggestions.length > 0 && !alreadyExactOnly && dismissedAt !== text;

  const take = (item: RoomReferenceSuggestion) => {
    const next = withRoomReference(text, caret, item.token);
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
      label={t.rooms.referenceMenu}
      className="room-reference-suggestions"
      items={suggestions}
      keyOf={keyOfSuggestion}
      pickedIndex={pickedIndex}
      onPick={take}
    >
      {(item) => (
        <span className={`room-ref-suggestion${item.kind === "thread" ? " is-thread" : ""}`}>
          <span className="room-ref-suggestion-token">
            {item.kind === "thread" && <LineIcon shape="thread" />}
            {item.token}
          </span>
          <span className="room-ref-suggestion-label">{item.label}</span>
          {item.snippet && <span className="room-ref-suggestion-snippet">{item.snippet}</span>}
          {item.kind === "thread" && item.messageCount !== undefined && (
            <span className="room-ref-suggestion-meta">{t.rooms.threadMessages(item.messageCount)}</span>
          )}
          {item.kind === "message" && item.inThreadSeq !== undefined && (
            <span className="room-ref-suggestion-meta">{t.rooms.inThreadBadge(item.inThreadSeq)}</span>
          )}
        </span>
      )}
    </SuggestionList>
  ) : null;

  return { open, onKeyDown, textareaAttributes: suggestionAttributes(LIST_ID, open, pickedIndex), menu };
}
