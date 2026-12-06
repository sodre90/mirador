import { nextNumber, placeholder, type Attachment } from "./pasted-images.ts";

export interface DraftUploadState {
  uploadingNumbers: number[];
  problem: string | null;
}

export interface DraftUploadHandlers {
  upload: (file: File) => Promise<string>;
  discard: (attachments: Attachment[]) => void;
  readText: () => string;
  readAttachments: () => Attachment[];
  addAttachment: (attachment: Attachment) => void;
  removePlaceholder: (number: number) => void;
  formatError: (file: File, error: unknown) => string;
}

const EMPTY_STATE: DraftUploadState = { uploadingNumbers: [], problem: null };

interface DraftEntry {
  uploading: Set<number>;
  problem: string | null;
  snapshot: DraftUploadState;
  listeners: Set<() => void>;
}

/**
 * Tracks in-flight pasted-image uploads and late upload errors per draft key outside React state, so uploads keep
 * running across composer unmounts and remounts (room switches, dropped kept conversations, closed side chats), hold
 * Send and reserve numbers when reopened mid-upload, discard images whose placeholder was removed, and surface errors
 * that arrive while the composer was closed.
 */
export class DraftUploadStore {
  private readonly entries = new Map<string, DraftEntry>();

  stateOf(draftKey: string): DraftUploadState {
    return this.entries.get(draftKey)?.snapshot ?? EMPTY_STATE;
  }

  subscribe(draftKey: string, listener: () => void): () => void {
    const entry = this.entryOf(draftKey);
    entry.listeners.add(listener);
    return () => {
      entry.listeners.delete(listener);
      this.prune(draftKey, entry);
    };
  }

  clearProblem(draftKey: string) {
    const entry = this.entries.get(draftKey);
    if (!entry || entry.problem === null) return;
    entry.problem = null;
    this.notify(draftKey, entry);
  }

  /**
   * Reserves consecutive `[Image #n]` numbers across both saved attachments and uploads already in flight, notifies
   * mounted composers immediately, and returns the reserved numbers along with a `run()` starter to call once the
   * placeholders have been written into the draft text.
   */
  prepare(draftKey: string, files: File[], handlers: DraftUploadHandlers): { numbers: number[]; run: () => Promise<void> } {
    const entry = this.entryOf(draftKey);
    entry.problem = null;
    const reserved = files.map((file) => {
      const number = nextNumber([...handlers.readAttachments().map(({ number }) => number), ...entry.uploading]);
      entry.uploading.add(number);
      return { file, number };
    });
    this.notify(draftKey, entry);
    const run = async () => {
      await Promise.all(reserved.map(({ file, number }) => this.uploadOne(draftKey, entry, file, number, handlers)));
    };
    return { numbers: reserved.map(({ number }) => number), run };
  }

  private async uploadOne(draftKey: string, entry: DraftEntry, file: File, number: number, handlers: DraftUploadHandlers) {
    try {
      const imageId = await handlers.upload(file);
      const attachment: Attachment = { number, imageId };
      if (handlers.readText().includes(placeholder(number))) handlers.addAttachment(attachment);
      else handlers.discard([attachment]);
    } catch (error) {
      handlers.removePlaceholder(number);
      entry.problem = handlers.formatError(file, error);
    } finally {
      entry.uploading.delete(number);
      this.notify(draftKey, entry);
    }
  }

  private entryOf(draftKey: string): DraftEntry {
    let entry = this.entries.get(draftKey);
    if (!entry) {
      entry = { uploading: new Set(), problem: null, snapshot: EMPTY_STATE, listeners: new Set() };
      this.entries.set(draftKey, entry);
    }
    return entry;
  }

  private notify(draftKey: string, entry: DraftEntry) {
    const uploadingNumbers = [...entry.uploading].sort((a, b) => a - b);
    entry.snapshot = uploadingNumbers.length === 0 && entry.problem === null ? EMPTY_STATE : { uploadingNumbers, problem: entry.problem };
    entry.listeners.forEach((listener) => listener());
    this.prune(draftKey, entry);
  }

  private prune(draftKey: string, entry: DraftEntry) {
    if (entry.uploading.size === 0 && entry.problem === null && entry.listeners.size === 0) {
      this.entries.delete(draftKey);
    }
  }
}

export const draftUploads = new DraftUploadStore();
