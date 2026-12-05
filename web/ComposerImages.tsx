import { useEffect, useRef, useState, type ClipboardEvent, type Dispatch, type DragEvent, type RefObject, type SetStateAction } from "react";
import type { ImageContent } from "@agentclientprotocol/sdk/unstable";
import { carriedImageSource, imageUrl } from "../shared/images.ts";
import { addDraftAttachment, changeDraftText, useDraftAttachments } from "./drafts.ts";
import { useImagePreview } from "./ImagePreview.tsx";
import { insertAtCaret } from "./insert-at-caret.ts";
import {
  discardImages,
  discardRoomImages,
  imageFilesIn,
  imagesToPaste,
  nextNumber,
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

/** Images pasted or dropped into the message box: each goes in as `[Image #n]` at the caret, as in Claude Code. */
export function useComposerImages(
  conversationId: string,
  text: string,
  setText: Dispatch<SetStateAction<string>>,
  textarea: RefObject<HTMLTextAreaElement | null>,
) {
  const [attachments, setAttachments] = useDraftAttachments(conversationId);
  const latest = useRef(attachments);
  latest.current = attachments;
  const uploading = useRef(new Set<number>());
  const [uploadingNumbers, setUploadingNumbers] = useState<number[]>([]);
  const showUploads = () => setUploadingNumbers([...uploading.current].sort((a, b) => a - b));
  const [problem, setProblem] = useState<string | null>(null);

  const reserveNumber = () => {
    const number = nextNumber([...latest.current.map(({ number }) => number), ...uploading.current]);
    uploading.current.add(number);
    return number;
  };

  const upload = async (file: File, number: number) => {
    try {
      const imageId = await uploadImage(conversationId, file);
      latest.current = [...latest.current, { number, imageId }];
      setAttachments(latest.current);
    } catch (error) {
      setText((current) => withoutPlaceholder(current, number));
      setProblem(t.chat.images.couldNotAttach(file.name || t.chat.images.theImage, error instanceof Error ? error.message : String(error)));
    } finally {
      uploading.current.delete(number);
      showUploads();
    }
  };

  const attach = (files: File[]) => {
    setProblem(null);
    const pasted = files.map((file) => ({ file, number: reserveNumber() }));
    showUploads();
    insertAtCaret(textarea.current, setText, pasted.map(({ number }) => `${placeholder(number)} `).join(""));
    pasted.forEach(({ file, number }) => void upload(file, number));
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
      const images = imageFilesIn(event.dataTransfer);
      if (images.length > 0) attach(images);
    },
    detach(attachment: Attachment) {
      setText((current) => withoutPlaceholder(current, attachment.number));
      setAttachments((current) => current.filter(({ imageId }) => imageId !== attachment.imageId));
      discardImages(conversationId, [attachment]);
    },
    restore(queuedText: string, imageIds: string[]) {
      const restored = restoredDraft(queuedText, imageIds, latest.current);
      latest.current = [...latest.current, ...restored.attachments];
      setAttachments(latest.current);
      return restored.text;
    },
    replace(replacements: Attachment[]) {
      latest.current = replacements;
      setAttachments(replacements);
    },
    /** The message went out: images pasted but left out of it go. */
    clearAfterSending() {
      const sent = referencedAttachments(text, latest.current);
      discardImages(conversationId, latest.current.filter((attachment) => !sent.includes(attachment)));
      setProblem(null);
      setAttachments([]);
    },
  };
}

/** Whether the component is still on the page: false once it has gone. */
function useShown() {
  const shown = useRef(false);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);
  return shown;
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
  const latest = useRef(attachments);
  latest.current = attachments;
  const uploading = useRef(new Set<number>());
  const [uploadingNumbers, setUploadingNumbers] = useState<number[]>([]);
  const showUploads = () => setUploadingNumbers([...uploading.current].sort((a, b) => a - b));
  const [problem, setProblem] = useState<string | null>(null);

  const reserveNumber = () => {
    const number = nextNumber([...latest.current.map(({ number }) => number), ...uploading.current]);
    uploading.current.add(number);
    return number;
  };

  const shown = useShown();

  /** An upload that ends after the room's box closed goes to the draft the box kept, for its next opening to show. */
  const keepAttachment = (attachment: Attachment) => {
    if (!shown.current) return addDraftAttachment(draftKey, attachment);
    latest.current = [...latest.current, attachment];
    setAttachments(latest.current);
  };

  const dropPlaceholder = (number: number) => {
    if (shown.current) setText((current) => withoutPlaceholder(current, number));
    else changeDraftText(draftKey, (current) => withoutPlaceholder(current, number));
  };

  const upload = async (file: File, number: number) => {
    try {
      keepAttachment({ number, imageId: await uploadRoomImage(roomId, file) });
    } catch (error) {
      dropPlaceholder(number);
      setProblem(t.chat.images.couldNotAttach(file.name || t.chat.images.theImage, error instanceof Error ? error.message : String(error)));
    } finally {
      uploading.current.delete(number);
      showUploads();
    }
  };

  const attach = (files: File[]) => {
    setProblem(null);
    const pasted = files.map((file) => ({ file, number: reserveNumber() }));
    showUploads();
    const insertion = pasted.map(({ number }) => `${placeholder(number)} `).join("");
    const box = textarea.current;
    const [start, end] = box ? [box.selectionStart, box.selectionEnd] : [text.length, text.length];
    const nextText = text.slice(0, start) + insertion + text.slice(end);
    const nextCaret = start + insertion.length;
    insertAtCaret(box, setText, insertion);
    onTextChanged?.(nextText, nextCaret);
    pasted.forEach(({ file, number }) => void upload(file, number));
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
      latest.current = latest.current.filter(({ imageId }) => imageId !== attachment.imageId);
      setAttachments(latest.current);
      discardRoomImages(roomId, [attachment]);
    },
    clearAfterSending() {
      const sent = referencedAttachments(text, latest.current);
      discardRoomImages(roomId, latest.current.filter((attachment) => !sent.includes(attachment)));
      setProblem(null);
      latest.current = [];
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
