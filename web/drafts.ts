import { useCallback, useMemo, useRef, useSyncExternalStore, type Dispatch, type SetStateAction } from "react";
import type { RoomGif } from "../shared/room-gifs.ts";
import type { Attachment } from "./pasted-images.ts";

/** Someone else's machine runs in an opaque origin, which can't use localStorage: there drafts last as long as its page. */
const keptWithThePage = new Map<string, string>();

function stored(key: string) {
  if (keptWithThePage.has(key)) return keptWithThePage.get(key)!;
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
    keptWithThePage.delete(key);
  } catch {
    if (encoded === null) keptWithThePage.delete(key);
    else keptWithThePage.set(key, encoded);
  }
}

/** The message boxes showing each kept draft, which read it again when it changes from elsewhere. */
const readersOf = new Map<string, Set<() => void>>();

function readingChangesOf(key: string, readAgain: () => void) {
  const readers = readersOf.get(key) ?? new Set();
  readersOf.set(key, readers.add(readAgain));
  return () => {
    readers.delete(readAgain);
    if (readers.size === 0) readersOf.delete(key);
  };
}

function useStoredDraft<T>(key: string, decode: (stored: string | null) => T, encode: (value: T) => string | null) {
  const subscribe = useCallback((onStoreChange: () => void) => readingChangesOf(key, onStoreChange), [key]);
  const raw = useSyncExternalStore(subscribe, () => stored(key));
  const draft = useMemo(() => decode(raw), [raw]);
  const latestKey = useRef(key);
  latestKey.current = key;
  const latestDecode = useRef(decode);
  latestDecode.current = decode;
  const latestEncode = useRef(encode);
  latestEncode.current = encode;
  const setDraft: Dispatch<SetStateAction<T>> = useCallback((update) => {
    const current = latestDecode.current(stored(latestKey.current));
    const next = typeof update === "function" ? (update as (previous: T) => T)(current) : update;
    const encoded = latestEncode.current(next);
    if (encoded === stored(latestKey.current)) return;
    store(latestKey.current, encoded);
    readersOf.get(latestKey.current)?.forEach((readAgain) => readAgain());
  }, []);
  return [draft, setDraft] as const;
}

/** A change to a kept draft from outside its message box, as from an upload that ended after the box closed. */
function changeStoredDraft<T>(key: string, decode: (stored: string | null) => T, encode: (value: T) => string | null, change: (draft: T) => T) {
  store(key, encode(change(decode(stored(key)))));
  readersOf.get(key)?.forEach((readAgain) => readAgain());
}

const textKey = (draftKey: string) => `mirador-draft-${draftKey}`;
const decodedText = (text: string | null) => text ?? "";
const encodedText = (text: string) => text || null;

/** What the user typed but hasn't sent, kept per conversation so switching away and back loses nothing. */
export const useDraft = (conversationId: string) => useStoredDraft(textKey(conversationId), decodedText, encodedText);

export const readDraftText = (draftKey: string) => decodedText(stored(textKey(draftKey)));

export const changeDraftText = (draftKey: string, change: (text: string) => string) => changeStoredDraft(textKey(draftKey), decodedText, encodedText, change);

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

const attachmentsKey = (draftKey: string) => `mirador-draft-images-${draftKey}`;
const decodedAttachments = decodedJson<Attachment[]>([]);

/** The images pasted into that unsent text. */
export const useDraftAttachments = (conversationId: string) => useStoredDraft(attachmentsKey(conversationId), decodedAttachments, encodedList);

export const readDraftAttachments = (draftKey: string) => decodedAttachments(stored(attachmentsKey(draftKey)));

export const addDraftAttachment = (draftKey: string, attachment: Attachment) =>
  changeStoredDraft(attachmentsKey(draftKey), decodedAttachments, encodedList, (attachments) => [...attachments, attachment]);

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
