import { useCallback, useSyncExternalStore, type ClipboardEvent, type Dispatch, type DragEvent, type RefObject, type SetStateAction } from "react";
import type { ImageContent } from "@agentclientprotocol/sdk/unstable";
import { carriedImageSource, imageUrl } from "../shared/images.ts";
import { draftUploads } from "./composer-uploads.ts";
import { goesInAsImage } from "./dropped-files.ts";
import { addDraftAttachment, changeDraftText, readDraftAttachments, readDraftText, useDraftAttachments } from "./drafts.ts";
import { useImagePreview } from "./ImagePreview.tsx";
import { insertAtCaret } from "./insert-at-caret.ts";
import {
  discardImages,
  discardRoomImages,
  imageFilesIn,
  imagesToPaste,
  placeholder,
  referencedAttachments,
  restoredDraft,
  uploadImage,
  uploadRoomImage,
  withoutPlaceholder,
  type Attachment,
} from "./pasted-images.ts";
import { t } from "./i18n/index.ts";

const carriesFiles = (event: DragEvent) => event.dataTransfer.types.includes("Files");

function useDraftUploadState(draftKey: string) {
  const subscribe = useCallback((onStoreChange: () => void) => draftUploads.subscribe(draftKey, onStoreChange), [draftKey]);
  return useSyncExternalStore(subscribe, () => draftUploads.stateOf(draftKey));
}

const formatAttachError = (file: File, error: unknown) =>
  t.chat.images.couldNotAttach(file.name || t.chat.images.theImage, error instanceof Error ? error.message : String(error));

/** Images pasted or dropped into the message box: each goes in as `[Image #n]` at the caret, as in Claude Code. */
export function useComposerImages(
  conversationId: string,
  text: string,
  setText: Dispatch<SetStateAction<string>>,
  textarea: RefObject<HTMLTextAreaElement | null>,
) {
  const [attachments, setAttachments] = useDraftAttachments(conversationId);
  const { uploadingNumbers, problem } = useDraftUploadState(conversationId);

  const attach = (files: File[]) => {
    const { numbers, run } = draftUploads.prepare(conversationId, files, {
      upload: (file) => uploadImage(conversationId, file),
      discard: (unused) => discardImages(conversationId, unused),
      readText: () => readDraftText(conversationId),
      readAttachments: () => readDraftAttachments(conversationId),
      addAttachment: (attachment) => addDraftAttachment(conversationId, attachment),
      removePlaceholder: (number) => changeDraftText(conversationId, (current) => withoutPlaceholder(current, number)),
      formatError: formatAttachError,
    });
    insertAtCaret(textarea.current, setText, numbers.map((number) => `${placeholder(number)} `).join(""));
    void run();
  };

  return {
    attachments,
    referenced: referencedAttachments(text, attachments),
    uploadingNumbers,
    uploading: uploadingNumbers.length > 0,
    problem,
    onPaste(event: ClipboardEvent<HTMLTextAreaElement>) {
      const images = imagesToPaste(event.clipboardData.getData("text/plain"), imageFilesIn(event.clipboardData));
      if (images.length === 0) return;
      event.preventDefault();
      attach(images);
    },
    onDragOver(event: DragEvent) {
      if (carriesFiles(event)) event.preventDefault();
    },
    onDrop(event: DragEvent) {
      if (!carriesFiles(event)) return;
      event.preventDefault();
      const images = imageFilesIn(event.dataTransfer).filter(goesInAsImage);
      if (images.length > 0) attach(images);
    },
    /** Images picked with the attach button. */
    onPicked(images: File[]) {
      if (images.length > 0) attach(images);
    },
    detach(attachment: Attachment) {
      setText((current) => withoutPlaceholder(current, attachment.number));
      setAttachments((current) => current.filter(({ imageId }) => imageId !== attachment.imageId));
      discardImages(conversationId, [attachment]);
    },
    restore(queuedText: string, imageIds: string[]) {
      const current = readDraftAttachments(conversationId);
      const reserved = [...current, ...draftUploads.stateOf(conversationId).uploadingNumbers.map((number) => ({ number, imageId: "" }))];
      const restored = restoredDraft(queuedText, imageIds, reserved);
      setAttachments([...current, ...restored.attachments]);
      return restored.text;
    },
    replace(replacements: Attachment[]) {
      setAttachments(replacements);
    },
    /** The message went out: images pasted but left out of it go. */
    clearAfterSending() {
      const current = readDraftAttachments(conversationId);
      const sent = referencedAttachments(text, current);
      discardImages(conversationId, current.filter((attachment) => !sent.includes(attachment)));
      draftUploads.clearProblem(conversationId);
      setAttachments([]);
    },
  };
}

/** Images pasted or dropped into a room's message box: each goes in as `[Image #n]` at the caret, as in a chat. */
export function useRoomComposerImages(
  roomId: string,
  draftKey: string,
  text: string,
  setText: Dispatch<SetStateAction<string>>,
  textarea: RefObject<HTMLTextAreaElement | null>,
  onTextChanged?: (nextText: string, nextCaret: number) => void,
) {
  const [attachments, setAttachments] = useDraftAttachments(draftKey);
  const { uploadingNumbers, problem } = useDraftUploadState(draftKey);

  const attach = (files: File[]) => {
    const { numbers, run } = draftUploads.prepare(draftKey, files, {
      upload: (file) => uploadRoomImage(roomId, file),
      discard: (unused) => discardRoomImages(roomId, unused),
      readText: () => readDraftText(draftKey),
      readAttachments: () => readDraftAttachments(draftKey),
      addAttachment: (attachment) => addDraftAttachment(draftKey, attachment),
      removePlaceholder: (number) => changeDraftText(draftKey, (current) => withoutPlaceholder(current, number)),
      formatError: formatAttachError,
    });
    const insertion = numbers.map((number) => `${placeholder(number)} `).join("");
    const box = textarea.current;
    const [start, end] = box ? [box.selectionStart, box.selectionEnd] : [text.length, text.length];
    const nextText = text.slice(0, start) + insertion + text.slice(end);
    const nextCaret = start + insertion.length;
    insertAtCaret(box, setText, insertion);
    onTextChanged?.(nextText, nextCaret);
    void run();
  };

  return {
    attachments,
    referenced: referencedAttachments(text, attachments),
    uploadingNumbers,
    uploading: uploadingNumbers.length > 0,
    problem,
    attach,
    detach(attachment: Attachment) {
      const nextText = withoutPlaceholder(text, attachment.number);
      setText(nextText);
      onTextChanged?.(nextText, Math.min(textarea.current?.selectionStart ?? nextText.length, nextText.length));
      setAttachments((current) => current.filter(({ imageId }) => imageId !== attachment.imageId));
      discardRoomImages(roomId, [attachment]);
    },
    clearAfterSending() {
      const current = readDraftAttachments(draftKey);
      const sent = referencedAttachments(text, current);
      discardRoomImages(roomId, current.filter((attachment) => !sent.includes(attachment)));
      draftUploads.clearProblem(draftKey);
      setAttachments([]);
    },
  };
}

export function PastedImages({
  conversationId,
  srcOf,
  attachments,
  uploadingNumbers,
  onRemove,
}: {
  conversationId?: string;
  srcOf?: (imageId: string) => string;
  attachments: Attachment[];
  uploadingNumbers: number[];
  onRemove: (attachment: Attachment) => void;
}) {
  const [preview, open] = useImagePreview();
  if (attachments.length === 0 && uploadingNumbers.length === 0) return null;
  const resolveSrc = srcOf ?? ((imageId: string) => imageUrl(conversationId!, imageId));
  return (
    <>
      <ul className="pasted-images" aria-label={t.chat.images.pasted}>
      {attachments.map((attachment) => (
        <li key={attachment.imageId}>
          <button type="button" className="thumbnail" aria-label={t.chat.images.show(attachment.number)} onClick={() => open(resolveSrc(attachment.imageId))}>
            <img src={resolveSrc(attachment.imageId)} alt="" />
          </button>
          <span className="pasted-image-label">{placeholder(attachment.number)}</span>
          <button type="button" className="icon" aria-label={t.chat.images.remove(attachment.number)} onClick={() => onRemove(attachment)}>
            ✕
          </button>
        </li>
      ))}
      {uploadingNumbers.map((number) => (
        <li key={`uploading-${number}`} className="uploading">
          <span className="upload-spinner" aria-hidden="true" />
          <span className="pasted-image-label">{placeholder(number)}</span>
          {t.chat.images.uploading}
        </li>
      ))}
      </ul>
      {preview}
    </>
  );
}

/** Pasted images, by their id, and images the agent's updates carried. */
export function MessageImages({
  conversationId,
  srcOf,
  imageIds = [],
  carried = [],
}: {
  conversationId?: string;
  srcOf?: (imageId: string) => string;
  imageIds?: string[];
  carried?: ImageContent[];
}) {
  const [preview, open] = useImagePreview();
  const resolveSrc = srcOf ?? ((imageId: string) => imageUrl(conversationId!, imageId));
  const sources = [...imageIds.map((imageId) => resolveSrc(imageId)), ...carried.flatMap((image) => carriedImageSource(image) ?? [])];
  if (sources.length === 0) return null;
  return (
    <div className="message-images">
      {sources.map((source, index) => (
        <button key={index} type="button" className="thumbnail" aria-label={`Show image ${index + 1}`} onClick={() => open(source)}>
          <img src={source} alt="" />
        </button>
      ))}
      {preview}
    </div>
  );
}
