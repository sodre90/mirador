import { useEffect, useState } from "react";
import type { RoomGif } from "../shared/room-gifs.ts";
import type { Attachment } from "./pasted-images.ts";

/** Someone else's machine runs in an opaque origin, which can't use localStorage: there drafts last as long as its page. */
const keptWithThePage = new Map<string, string>();

function stored(key: string) {
  try {
    return localStorage.getItem(key);
  } catch {
    return keptWithThePage.get(key) ?? null;
  }
}

function store(key: string, encoded: string | null) {
  try {
    if (encoded === null) localStorage.removeItem(key);
    else localStorage.setItem(key, encoded);
  } catch {
    if (encoded === null) keptWithThePage.delete(key);
    else keptWithThePage.set(key, encoded);
  }
}

function useStoredDraft<T>(key: string, decode: (stored: string | null) => T, encode: (value: T) => string | null) {
  const [draft, setDraft] = useState(() => decode(stored(key)));
  useEffect(() => store(key, encode(draft)), [key, draft]);
  return [draft, setDraft] as const;
}

/** What the user typed but hasn't sent, kept per conversation so switching away and back loses nothing. */
export const useDraft = (conversationId: string) =>
  useStoredDraft(`mirador-draft-${conversationId}`, (text) => text ?? "", (text) => text || null);

const decodedJson =
  <T>(fallback: T) =>
  (json: string | null): T => {
    try {
      return json ? (JSON.parse(json) as T) : fallback;
    } catch {
      return fallback;
    }
  };

const encodedList = <T>(list: T[]) => (list.length > 0 ? JSON.stringify(list) : null);

/** The images pasted into that unsent text. */
export const useDraftAttachments = (conversationId: string) => useStoredDraft(`mirador-draft-images-${conversationId}`, decodedJson<Attachment[]>([]), encodedList);

export interface DraftTag {
  profileId: string;
  name: string;
}

/** The agents picked from the @ menu in a room's unsent text: only they are tagged when it goes out, not every name it spells. */
export const useDraftTags = (draftKey: string) => useStoredDraft(`mirador-draft-tags-${draftKey}`, decodedJson<DraftTag[]>([]), encodedList);

/** The GIF staged to go out with a room's unsent text. */
export const useDraftGif = (draftKey: string) =>
  useStoredDraft(`mirador-draft-gif-${draftKey}`, decodedJson<RoomGif | null>(null), (gif) => (gif ? JSON.stringify(gif) : null));

export const joinDrafts = (...texts: string[]) => texts.filter((text) => text.trim()).join("\n\n");
