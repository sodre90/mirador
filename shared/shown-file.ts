/** The longest text a page shows; a longer one is only a download. */
export const MAX_SHOWN_TEXT_BYTES = 1024 * 1024;

/** Why a file a link leads to is only offered as a download. */
export type DownloadReason = "program" | "too-large" | "no-view";

/** How the canvas shows a file a link leads to. */
export type ShownFileView =
  | { kind: "text" }
  | { kind: "markdown" }
  | { kind: "html" }
  | { kind: "pdf" }
  | { kind: "image"; mimeType: string }
  | { kind: "download"; because: DownloadReason };

/** A file a link of the conversation leads to, for the canvas of a page on another computer than the host's; `grant` is what its bytes are asked for with. */
export interface ShownFile {
  conversationId: string;
  name: string;
  path: string;
  size: number;
  view: ShownFileView;
  grant: string;
  /** 1-based line to highlight and scroll to when opened via "Open in editor" from another computer. */
  line?: number;
}

export const shownFileUrl = ({ conversationId, grant }: Pick<ShownFile, "conversationId" | "grant">) => `/conversations/${encodeURIComponent(conversationId)}/files/${encodeURIComponent(grant)}`;
