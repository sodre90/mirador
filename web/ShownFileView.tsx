import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { pdfBytesMessage, pdfPage } from "../shared/pdf-page.ts";
import { MAX_SHOWN_TEXT_BYTES, shownFileUrl, type ShownFile } from "../shared/shown-file.ts";
import { CanvasFrame } from "./Canvas.tsx";
import { highlightLines } from "./highlight.ts";
import { hints } from "./hints.ts";
import { locale, t } from "./i18n/index.ts";
import { HighlightedText, MarkdownText } from "./Markdown.tsx";

const words = t.canvas.shownFile;

/** Colouring more code than this would hold the page up. */
const MOST_CHARACTERS_COLOURED = 200_000;
const KILOBYTE = 1000;

function sizeText(bytes: number) {
  const unit = bytes < KILOBYTE ? "byte" : bytes < KILOBYTE ** 2 ? "kilobyte" : "megabyte";
  const inUnit = bytes / { byte: 1, kilobyte: KILOBYTE, megabyte: KILOBYTE ** 2 }[unit];
  return new Intl.NumberFormat(locale, { style: "unit", unit, unitDisplay: unit === "byte" ? "long" : "short", maximumFractionDigits: unit === "byte" ? 0 : 1 }).format(inUnit);
}

const openings = new WeakMap<ShownFile, number>();
let openingsSoFar = 0;

/** A number of its own for each time a file is opened, as a file opened again keeps its grant. */
function openingOf(file: ShownFile) {
  const opening = openings.get(file) ?? ++openingsSoFar;
  openings.set(file, opening);
  return opening;
}

/** The file's bytes as the host has them now; null while they come, or why they did not. */
function useFileBytes({ conversationId, grant }: ShownFile) {
  const [bytes, setBytes] = useState<Blob | "failed" | null>(null);
  useEffect(() => {
    const leaving = new AbortController();
    fetch(shownFileUrl({ conversationId, grant }), { signal: leaving.signal })
      .then(async (response) => setBytes(response.ok ? await response.blob() : "failed"))
      .catch(() => leaving.signal.aborted || setBytes("failed"));
    return () => leaving.abort();
  }, [conversationId, grant]);
  return bytes;
}

function WithBytes({ file, children }: { file: ShownFile; children: (bytes: Blob) => ReactNode }) {
  const bytes = useFileBytes(file);
  if (bytes === null) return <div className="empty-state">{words.loading}</div>;
  if (bytes === "failed") return <div className="empty-state">{words.gone}</div>;
  return children(bytes);
}

function WithText({ bytes, children }: { bytes: Blob; children: (text: string) => ReactNode }) {
  const [text, setText] = useState<string | null>(null);
  useEffect(() => {
    let left = false;
    void bytes.text().then((read) => left || setText(read));
    return () => {
      left = true;
    };
  }, [bytes]);
  return text === null ? null : children(text);
}

function dataUrlOf(content: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(content);
  });
}

/** In an <img>, an SVG runs no script; opened by itself, one at a blob: URL would be a page of the app's origin, so it has a data: URL. */
const imageUrlOf = (image: Blob) => (image.type === "image/svg+xml" ? dataUrlOf(image) : Promise.resolve(URL.createObjectURL(image)));

function ImageView({ bytes, mimeType, name }: { bytes: Blob; mimeType: string; name: string }) {
  const [url, setUrl] = useState<string | null>(null);
  const [broken, setBroken] = useState(false);
  useEffect(() => {
    let left = false;
    const making = imageUrlOf(new Blob([bytes], { type: mimeType }));
    making.then((made) => left || setUrl(made)).catch(() => left || setBroken(true));
    return () => {
      left = true;
      making.then(URL.revokeObjectURL).catch(() => {});
    };
  }, [bytes, mimeType]);
  if (broken) return <div className="empty-state">{words.cannotShow}</div>;
  return <div className="shown-file-image">{url && <img src={url} alt={name} onError={() => setBroken(true)} />}</div>;
}

/** What Prism knows the file's language by: its extension, or its whole name where it has none, as Dockerfile. */
const languageNameOf = (fileName: string) => (fileName.includes(".") ? fileName.split(".").at(-1)! : fileName);

function NumberedTextView({ text, name, line }: { text: string; name: string; line: number }) {
  const targetRef = useRef<HTMLDivElement>(null);
  const normalized = text.replace(/\r\n/g, "\n");
  const content = normalized.endsWith("\n") ? normalized.slice(0, -1) : normalized;
  const coloured = content.length <= MOST_CHARACTERS_COLOURED;
  const rawLines = useMemo(() => content.split("\n"), [content]);
  const highlighted = useMemo(() => (coloured ? highlightLines(content, languageNameOf(name)) : null), [coloured, content, name]);
  const targetLine = Math.min(Math.max(1, line), rawLines.length);
  const numberWidth = `${Math.max(3, String(rawLines.length).length)}ch`;
  useEffect(() => {
    targetRef.current?.scrollIntoView({ block: "center" });
  }, [targetLine, content]);
  return (
    <div className="shown-file-text shown-file-lines highlighted-code" style={{ "--line-number-width": numberWidth } as CSSProperties} tabIndex={0}>
      {rawLines.map((raw, index) => {
        const number = index + 1;
        const isTarget = number === targetLine;
        const spans = highlighted?.[index];
        return (
          <div key={number} ref={isTarget ? targetRef : undefined} className={`shown-file-line${isTarget ? " target" : ""}`} data-line={number}>
            <span className="shown-file-line-number" aria-hidden="true">
              {number}
            </span>
            <span className="shown-file-line-code">
              {spans
                ? spans.map(({ text: spanText, type }, spanIndex) =>
                    type ? (
                      <span key={spanIndex} className={`token ${type}`}>
                        {spanText}
                      </span>
                    ) : (
                      spanText
                    ),
                  )
                : raw}
              {"\n"}
            </span>
          </div>
        );
      })}
    </div>
  );
}

function TextView({ text, name, line }: { text: string; name: string; line?: number }) {
  if (line !== undefined) return <NumberedTextView text={text} name={name} line={line} />;
  const coloured = text.length <= MOST_CHARACTERS_COLOURED;
  return (
    <pre className="shown-file-text highlighted-code" tabIndex={0}>
      {coloured ? <HighlightedText code={text} language={languageNameOf(name)} /> : text}
    </pre>
  );
}

/** The same for every file: a page of the workspace's own is told nothing of where it is shown. */
const FRAME_ID = "shown-file";

function PdfView({ bytes, assetsOrigin }: { bytes: Blob; assetsOrigin: string }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const page = useMemo(() => pdfPage(assetsOrigin, FRAME_ID, { ...words.pdf, pageOf: words.pdf.pageOf("{page}", "{pages}") }), [assetsOrigin]);
  const handOver = async () => {
    const content = await bytes.arrayBuffer();
    frame.current?.contentWindow?.postMessage(pdfBytesMessage(content), "*", [content]);
  };
  return (
    <CanvasFrame
      frameId={FRAME_ID}
      html={page}
      assetsOrigin={assetsOrigin}
      className="show"
      listsErrors={false}
      frameRef={frame}
      onMessage={(message) => {
        if (message.kind === "pdf-ready") void handOver();
      }}
    />
  );
}

function FileContent({ file, assetsOrigin }: { file: ShownFile; assetsOrigin: string }) {
  const { view } = file;
  if (view.kind === "download") return <div className="empty-state">{words.downloadOnly[view.because]}</div>;
  return (
    <WithBytes file={file}>
      {(bytes) => {
        if (view.kind === "image") return <ImageView bytes={bytes} mimeType={view.mimeType} name={file.name} />;
        if (view.kind === "pdf") return <PdfView bytes={bytes} assetsOrigin={assetsOrigin} />;
        if (bytes.size > MAX_SHOWN_TEXT_BYTES) return <div className="empty-state">{words.downloadOnly["too-large"]}</div>;
        return (
          <WithText bytes={bytes}>
            {(text) => {
              if (file.line !== undefined) return <TextView text={text} name={file.name} line={file.line} />;
              if (view.kind === "html") return <CanvasFrame frameId={FRAME_ID} html={text} assetsOrigin={assetsOrigin} className="show" followsTextSize listsErrors={false} />;
              if (view.kind === "markdown")
                return (
                  <div className="shown-file-markdown">
                    <MarkdownText text={text} />
                  </div>
                );
              return <TextView text={text} name={file.name} />;
            }}
          </WithText>
        );
      }}
    </WithBytes>
  );
}

/** A file a link leads to, on a page of another computer than the host's. Hidden rather than taken away behind another tab, so it keeps its place. */
export function ShownFileView({ file, shown = true, assetsOrigin, onClose }: { file: ShownFile; shown?: boolean; assetsOrigin: string; onClose: () => void }) {
  return (
    <section className="shown-file" aria-label={file.name} hidden={!shown}>
      <div className="shown-file-bar">
        <span className="shown-file-name" title={file.line !== undefined ? `${file.path}:${file.line}` : file.path}>
          {file.line !== undefined ? `${file.name}:${file.line}` : file.name}
        </span>
        <span className="shown-file-size">{sizeText(file.size)}</span>
        <span className="spacer" />
        <a className="shown-file-download" href={shownFileUrl(file)} download={file.name} data-hint={hints.shownFileDownload}>
          {words.download}
        </a>
        <button type="button" onClick={onClose}>
          {words.close}
        </button>
      </div>
      <FileContent key={openingOf(file)} file={file} assetsOrigin={assetsOrigin} />
    </section>
  );
}
